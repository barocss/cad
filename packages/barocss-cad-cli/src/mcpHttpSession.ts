/**
 * Shared Warm Session MCP — Hardened Loopback Streamable HTTP + Session Daemon (`barocss/cad#3607`).
 *
 * Keeps a parametric CAD document / assembly warm in RAM so multiple concurrent MCP clients,
 * agents, and CLI scripts can attach to the same session with:
 * 1. **Loopback-only binding** (`127.0.0.1` / `::1`) — remote internet exposure is explicitly out of
 *    scope here and must be mediated through a dedicated `cad-cloud` gateway.
 * 2. **Mandatory Bearer Token** (CSPRNG 256-bit hex, constant-time `timingSafeEqual` verification,
 *    `401 Unauthorized` on missing/invalid token).
 * 3. **DNS Rebinding & Origin Guard** (`403 Forbidden` on forged `Host` or non-loopback `Origin`,
 *    `413 Payload Too Large` on oversized request bodies).
 * 4. **FIFO Serialization & `document.revision` Optimistic Conflict Detection** (concurrent mutations
 *    serialize strictly in FIFO order; stale `expectedRevision` / `If-Match` returns `409 Conflict`
 *    with `REVISION_CONFLICT` without overwriting the document).
 * 5. **100% Tool Surface Parity with `stdio` Mode** (routes directly into `createMcpDispatcher`).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  createMcpDispatcher,
  type JsonRpcRequest,
  type McpDispatcher,
  type McpOptions,
} from './mcp.ts';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  evaluateSinglePass,
  type EvalExportTargets,
  type EvaluateSinglePassResult,
} from './evalLoop.ts';
import { resolveScopedFilePath } from './mcpHardening.ts';
import { CliRefusalError, toCliRefusal, writeAtomicBytes } from './refusal.ts';

export const SESSION_DESCRIPTOR_SCHEMA = 'barocss-cad-session' as const;
export const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB
export const DEFAULT_IDLE_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const MAX_SESSIONS = 64;
export const MAX_FIFO_QUEUE_DEPTH = 64;

const LOOPBACK_BIND_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export interface WarmSessionServerOptions extends McpOptions {
  /** Loopback bind address (default `'127.0.0.1'`). Non-loopback hosts are refused. */
  readonly host?: string;
  /** TCP port (`0` selects an ephemeral OS port; CLI `session serve` defaults to `4380`). */
  readonly port?: number;
  /** Optional explicit Bearer token (auto-generated 64-hex CSPRNG if omitted). */
  readonly token?: string;
  /** Optional `0o600` descriptor file path for session daemon discovery (`status`/`stop`/attach). */
  readonly descriptorPath?: string;
  /** Idle TTL in milliseconds for client session IDs (default 30 min). */
  readonly idleTtlMs?: number;
  /** Maximum JSON request body size in bytes (default 4 MiB). */
  readonly maxBodyBytes?: number;
  /** Maximum concurrent tracked MCP client sessions (default `MAX_SESSIONS = 64`). */
  readonly maxSessions?: number;
  /** Maximum pending FIFO request queue depth before returning `503` backpressure (default `MAX_FIFO_QUEUE_DEPTH = 64`). */
  readonly maxFifoQueueDepth?: number;
  /** Optional pre-built `McpDispatcher` instance (defaults to creating one via `createMcpDispatcher`). */
  readonly dispatcher?: McpDispatcher;
}

export interface SessionDescriptor {
  readonly schema: typeof SESSION_DESCRIPTOR_SCHEMA;
  readonly schemaVersion: 1;
  readonly pid: number;
  readonly url: string;
  readonly mcpUrl: string;
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly sessionId: string;
  readonly docPath: string | null;
  readonly workspaceDir: string | null;
  readonly startedAt: string;
}

export interface WarmSessionHandle {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly mcpUrl: string;
  readonly token: string;
  readonly sessionId: string;
  readonly descriptorPath: string | null;
  readonly getState: () => {
    readonly revision: string;
    readonly documentRevision: number;
    readonly activeSessions: number;
    readonly queueDepth: number;
    readonly totalRequests: number;
  };
  readonly close: () => Promise<void>;
}

interface ClientSessionEntry {
  readonly id: string;
  readonly createdAt: number;
  lastAccessAt: number;
}

function isRegularNonSymlinkFile(absPath: string): boolean {
  try {
    const st = lstatSync(absPath);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Returns the user-private (`0o700`) runtime directory for warm session descriptors (#3656). */
export function defaultSessionRuntimeDir(): string {
  const xdg = process.env.XDG_RUNTIME_DIR?.trim();
  if (xdg) {
    return join(resolve(xdg), 'barocss-cad');
  }
  const uidPart =
    typeof process.getuid === 'function'
      ? `uid-${process.getuid()}`
      : `user-${(userInfo().username || 'local').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  return join(tmpdir(), `barocss-cad-${uidPart}`);
}

export function defaultSessionDescriptorPath(): string {
  return join(defaultSessionRuntimeDir(), 'session.json');
}

function ensurePrivateSessionParentDir(descriptorPath: string): void {
  const parentDir = dirname(descriptorPath);
  const privateDir = resolve(defaultSessionRuntimeDir());
  const isPrivateRuntimeDir = resolve(parentDir) === privateDir;
  if (existsSync(parentDir)) {
    const st = lstatSync(parentDir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new RangeError(`Session descriptor directory "${parentDir}" must be a real directory, not a symlink.`);
    }
    if (isPrivateRuntimeDir) {
      try { chmodSync(parentDir, 0o700); } catch { /* ignore on platforms without POSIX chmod */ }
    }
    return;
  }
  mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  if (isPrivateRuntimeDir) {
    try { chmodSync(parentDir, 0o700); } catch { /* ignore on platforms without POSIX chmod */ }
  }
}

/** Validates that a persisted session descriptor URL uses `http:` strictly on a loopback host (#3656). */
export function isAllowedLoopbackSessionUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:') return false;
    if (parsed.username !== '' || parsed.password !== '') return false;
    if (parsed.search !== '' || parsed.hash !== '') return false;
    return LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isLoopbackBindHost(host: string): boolean {
  return LOOPBACK_BIND_HOSTS.has(host.trim().toLowerCase());
}

function isValidPortString(rawPort: string): boolean {
  if (!/^[1-9]\d{0,4}$/.test(rawPort)) return false;
  const port = Number(rawPort);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/** Validates HTTP `Host` header strictly against loopback hosts (DNS rebinding guard). */
export function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return false;
  // IPv6 literal `[::1]` or `[::1]:port`
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    if (close < 0) return false;
    const hostPart = trimmed.slice(0, close + 1);
    const rest = trimmed.slice(close + 1);
    if (hostPart !== '[::1]') return false;
    return rest === '' || (rest.startsWith(':') && isValidPortString(rest.slice(1)));
  }
  const colon = trimmed.indexOf(':');
  const hostPart = colon >= 0 ? trimmed.slice(0, colon) : trimmed;
  if (hostPart !== '127.0.0.1' && hostPart !== 'localhost') return false;
  if (colon < 0) return true;
  return isValidPortString(trimmed.slice(colon + 1));
}

/** Validates optional HTTP `Origin` header strictly against loopback origins. */
export function isAllowedLoopbackOriginHeader(originHeader: string | undefined): boolean {
  if (originHeader === undefined) return true;
  const trimmed = originHeader.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Constant-time Bearer token check using SHA-256 digests so token length never leaks. */
export function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || typeof authHeader !== 'string') return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const providedDigest = createHash('sha256').update(match[1].trim(), 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expectedToken, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function sendJsonResponse(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(payload);
}

function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      total += chunk.byteLength;
      if (total > maxBytes) {
        aborted = true;
        rejectBody(Object.assign(new Error(`Request body exceeds ${maxBytes} byte limit.`), { statusCode: 413 }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!aborted) {
        resolveBody(Buffer.concat(chunks).toString('utf8'));
      }
    });
    req.on('error', err => {
      if (!aborted) rejectBody(err);
    });
  });
}

function extractExpectedRevision(req: IncomingMessage, rpc: JsonRpcRequest): string | number | undefined {
  const headerRev =
    (typeof req.headers['x-barocss-expected-revision'] === 'string' && req.headers['x-barocss-expected-revision'].trim()) ||
    (typeof req.headers['if-match'] === 'string' && req.headers['if-match'].trim().replace(/^"|"$/g, '')) ||
    undefined;
  if (headerRev && headerRev !== '*') {
    return /^\d+$/.test(headerRev) ? Number(headerRev) : headerRev;
  }
  const params = rpc.params;
  if (params && typeof params === 'object') {
    if (typeof params.expectedRevision === 'string' || typeof params.expectedRevision === 'number') {
      return params.expectedRevision;
    }
    const args = (params as { arguments?: unknown }).arguments;
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      const argRev = (args as { expectedRevision?: unknown }).expectedRevision;
      if (typeof argRev === 'string' || typeof argRev === 'number') {
        return argRev;
      }
    }
  }
  return undefined;
}

function revisionMatches(
  expected: string | number,
  currentHexRevision: string,
  currentDocRevision: number,
): boolean {
  if (typeof expected === 'number') {
    return expected === currentDocRevision;
  }
  if (expected === currentHexRevision) return true;
  if (/^\d+$/.test(expected) && Number(expected) === currentDocRevision) return true;
  return false;
}

function resolvePositiveFiniteOption(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`Warm MCP session option "${name}" must be a positive finite number (got ${String(value)}).`);
  }
  return value;
}

/**
 * Start a hardened loopback Streamable HTTP warm MCP session server.
 */
export async function startWarmMcpHttpSession(
  options: WarmSessionServerOptions = {},
): Promise<WarmSessionHandle> {
  const host = (options.host ?? '127.0.0.1').trim();
  if (!isLoopbackBindHost(host)) {
    throw new RangeError(
      `Refusing non-loopback bind host "${host}". Warm MCP sessions are strictly loopback-only (127.0.0.1 / ::1); remote access must go through a cad-cloud gateway.`,
    );
  }
  const port = options.port ?? 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`Warm MCP session option "port" must be an integer in 0..65535 (got ${String(port)}).`);
  }
  const token = options.token && options.token.trim().length > 0
    ? options.token.trim()
    : randomBytes(32).toString('hex');
  const idleTtlMs = resolvePositiveFiniteOption(options.idleTtlMs, DEFAULT_IDLE_TTL_MS, 'idleTtlMs');
  const maxBodyBytes = Math.max(1, Math.floor(resolvePositiveFiniteOption(options.maxBodyBytes, DEFAULT_MAX_BODY_BYTES, 'maxBodyBytes')));
  const maxSessions = Math.max(1, Math.floor(resolvePositiveFiniteOption(options.maxSessions, MAX_SESSIONS, 'maxSessions')));
  const maxFifoQueueDepth = Math.max(
    1,
    Math.floor(resolvePositiveFiniteOption(options.maxFifoQueueDepth, MAX_FIFO_QUEUE_DEPTH, 'maxFifoQueueDepth')),
  );
  const descriptorPath = options.descriptorPath ? resolve(options.descriptorPath) : null;

  const ownsDispatcher = !options.dispatcher;
  const dispatcher: McpDispatcher = options.dispatcher ?? await createMcpDispatcher(options);
  const rootSessionId = `ms_${randomBytes(8).toString('hex')}`;
  const startedAt = new Date().toISOString();
  const startedAtMs = Date.now();
  let documentRevision = 0;
  let totalRequests = 0;
  let queueDepth = 0;
  let fifoChain: Promise<void> = Promise.resolve();
  let closed = false;

  const sessions = new Map<string, ClientSessionEntry>([
    [rootSessionId, { id: rootSessionId, createdAt: startedAtMs, lastAccessAt: startedAtMs }],
  ]);

  function pruneExpiredSessions(now = Date.now()): void {
    for (const [id, entry] of sessions.entries()) {
      if (id === rootSessionId) continue;
      if (now - entry.lastAccessAt > idleTtlMs) {
        sessions.delete(id);
      }
    }
  }

  function enqueueFifo<T>(work: () => Promise<T>): Promise<T> {
    queueDepth += 1;
    const next = fifoChain.then(work, work);
    fifoChain = next.then(
      () => { queueDepth = Math.max(0, queueDepth - 1); },
      () => { queueDepth = Math.max(0, queueDepth - 1); },
    );
    return next;
  }

  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      // 1. DNS Rebinding & Origin Guard (403 Forbidden)
      if (!isAllowedLoopbackHostHeader(req.headers.host)) {
        sendJsonResponse(res, 403, {
          ok: false,
          refusal: {
            code: 'DNS_REBINDING_BLOCKED',
            message: `Forbidden Host header "${String(req.headers.host ?? '')}": loopback hosts only.`,
          },
        });
        return;
      }
      const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isAllowedLoopbackOriginHeader(originHeader)) {
        sendJsonResponse(res, 403, {
          ok: false,
          refusal: {
            code: 'ORIGIN_BLOCKED',
            message: `Forbidden Origin header "${String(originHeader ?? '')}": loopback origins only.`,
          },
        });
        return;
      }

      // 2. Mandatory Constant-Time Bearer Token Auth (401 Unauthorized)
      const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      if (!verifyBearerToken(authHeader, token)) {
        sendJsonResponse(
          res,
          401,
          {
            ok: false,
            refusal: {
              code: 'UNAUTHORIZED',
              message: 'Missing or invalid Bearer token.',
            },
          },
          { 'WWW-Authenticate': 'Bearer realm="barocss-cad-session"' },
        );
        return;
      }

      pruneExpiredSessions();
      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host}`);
      const pathname = reqUrl.pathname;

      // 3. Health / Status Endpoint
      if (req.method === 'GET' && (pathname === '/health' || pathname === '/session/status')) {
        const state = dispatcher.getSessionState();
        sendJsonResponse(res, 200, {
          ok: true,
          pid: process.pid,
          sessionId: rootSessionId,
          revision: state.revision,
          documentRevision,
          docPath: state.docPath,
          workspaceDir: state.workspaceDir,
          activeSessions: sessions.size,
          queueDepth,
          totalRequests,
          uptimeMs: Date.now() - startedAtMs,
        }, {
          'Mcp-Session-Id': rootSessionId,
          'X-Barocss-Document-Revision': String(documentRevision),
          ETag: `"${state.revision}"`,
        });
        return;
      }

      // 4. Graceful Shutdown Endpoint (used by `barocss-cad session stop`)
      if (req.method === 'POST' && pathname === '/session/shutdown') {
        sendJsonResponse(res, 200, { ok: true, stopping: true, sessionId: rootSessionId });
        setImmediate(() => {
          void shutdownServer();
        });
        return;
      }

      // 5. Detach Client Session (`DELETE /mcp`)
      if (req.method === 'DELETE' && pathname === '/mcp') {
        const clientSessionId =
          typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';
        if (clientSessionId && clientSessionId !== rootSessionId) {
          sessions.delete(clientSessionId);
        }
        sendJsonResponse(res, 200, { ok: true, detached: true, sessionId: clientSessionId || rootSessionId });
        return;
      }

      // 5.5. Fast Single-Pass Warm Eval Endpoint (`POST /eval`, `#4927`)
      // Protected by the same Host/Origin 403, Bearer 401, body limit 413, FIFO backpressure 503,
      // and workspace file-scope sandbox guards as `POST /mcp`.
      if (req.method === 'POST' && pathname === '/eval') {
        let rawBody: string;
        try {
          rawBody = await readBoundedBody(req, maxBodyBytes);
        } catch (err) {
          const code = (err as { statusCode?: number }).statusCode === 413 ? 413 : 400;
          sendJsonResponse(res, code, {
            ok: false,
            refusal: {
              code: code === 413 ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST',
              message: err instanceof Error ? err.message : String(err),
            },
          });
          return;
        }
        let parsedBody: unknown;
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          sendJsonResponse(res, 400, {
            ok: false,
            refusal: { code: 'BAD_REQUEST', message: 'Invalid JSON payload for /eval.' },
          });
          return;
        }
        if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
          sendJsonResponse(res, 400, {
            ok: false,
            refusal: { code: 'BAD_REQUEST', message: 'POST /eval requires a JSON object body.' },
          });
          return;
        }
        if (closed) {
          sendJsonResponse(
            res,
            503,
            { ok: false, refusal: { code: 'SESSION_CLOSED', message: 'Warm session server is shutting down.' } },
            { 'Retry-After': '1' },
          );
          return;
        }
        if (queueDepth >= maxFifoQueueDepth) {
          sendJsonResponse(
            res,
            503,
            {
              ok: false,
              refusal: {
                code: 'FIFO_QUEUE_OVERLOADED',
                message: `Warm session FIFO queue depth limit reached (${queueDepth}/${maxFifoQueueDepth}). Retry shortly.`,
              },
            },
            { 'Retry-After': '1' },
          );
          return;
        }

        const evalPayload = parsedBody as Record<string, unknown>;
        const findForbiddenKey = (value: unknown, path = 'body'): string | null => {
          if (value === null || typeof value !== 'object') return null;
          if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i++) {
              const hit = findForbiddenKey(value[i], `${path}[${i}]`);
              if (hit) return hit;
            }
            return null;
          }
          for (const key of Object.getOwnPropertyNames(value)) {
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
              return `${path}.${key}`;
            }
            const hit = findForbiddenKey((value as Record<string, unknown>)[key], `${path}.${key}`);
            if (hit) return hit;
          }
          return null;
        };
        const badKeyPath = findForbiddenKey(evalPayload);
        if (badKeyPath) {
          sendJsonResponse(res, 400, {
            ok: false,
            refusal: {
              code: 'INVALID_INPUT',
              message: `Forbidden prototype-polluting key at ${badKeyPath}.`,
            },
          });
          return;
        }
        if (evalPayload.source !== undefined && typeof evalPayload.source !== 'string') {
          sendJsonResponse(res, 400, {
            ok: false,
            refusal: { code: 'INVALID_INPUT', message: '`source` must be a string.' },
          });
          return;
        }
        if (evalPayload.allowAssembly !== undefined && typeof evalPayload.allowAssembly !== 'boolean') {
          sendJsonResponse(res, 400, {
            ok: false,
            refusal: { code: 'INVALID_INPUT', message: '`allowAssembly` must be a boolean.' },
          });
          return;
        }
        if (evalPayload.allowInterference !== undefined && typeof evalPayload.allowInterference !== 'boolean') {
          sendJsonResponse(res, 400, {
            ok: false,
            refusal: { code: 'INVALID_INPUT', message: '`allowInterference` must be a boolean.' },
          });
          return;
        }

        const stateSnap = dispatcher.getSessionState();
        const allowedDirs = [
          ...(options.allowedDirs ?? []),
          ...(stateSnap.workspaceDir ? [stateSnap.workspaceDir] : []),
        ];
        let safeExports: EvalExportTargets | undefined;
        if (evalPayload.exports !== undefined) {
          if (!evalPayload.exports || typeof evalPayload.exports !== 'object' || Array.isArray(evalPayload.exports)) {
            sendJsonResponse(res, 400, {
              ok: false,
              refusal: { code: 'INVALID_INPUT', message: '`exports` must be a plain object.' },
            });
            return;
          }
          const rawEx = evalPayload.exports as Record<string, unknown>;
          const allowedExportKeys = new Set(['out', 'step', 'stl', 'glb', 'drawingSvg']);
          for (const k of Object.keys(rawEx)) {
            if (!allowedExportKeys.has(k)) {
              sendJsonResponse(res, 400, {
                ok: false,
                refusal: {
                  code: 'INVALID_INPUT',
                  message: `Unknown export target key "${k}". Expected one of: out, step, stl, glb, drawingSvg.`,
                },
              });
              return;
            }
          }
          if (allowedDirs.length === 0) {
            sendJsonResponse(res, 403, {
              ok: false,
              refusal: {
                code: 'FILE_SCOPE_DENIED',
                message: 'Refusing POST /eval export writes when warm session has no configured workspaceDir or allowedDirs.',
              },
            });
            return;
          }
          const policy = { allowedDirs, denyHidden: true };
          const resolvedExports: Record<string, string> = {};
          try {
            for (const key of ['out', 'step', 'stl', 'glb', 'drawingSvg'] as const) {
              const v = rawEx[key];
              if (v === undefined) continue;
              if (typeof v !== 'string' || !v.trim()) {
                throw new CliRefusalError({ code: 'INVALID_INPUT', message: `exports.${key} must be a non-empty string.` });
              }
              resolvedExports[key] = resolveScopedFilePath(v, policy, stateSnap.workspaceDir);
            }
          } catch (err) {
            const ref = toCliRefusal(err, 'FILE_SCOPE_DENIED');
            const status =
              ref.code === 'FILE_SCOPE_DENIED'
              || ref.code === 'HIDDEN_PATH_DENIED'
              || ref.code === 'SYMLINK_ESCAPE_DENIED'
                ? 403
                : 400;
            sendJsonResponse(res, status, { ok: false, refusal: ref });
            return;
          }
          safeExports = resolvedExports as EvalExportTargets;
        }

        const evalOutcome = await enqueueFifo(async () => {
          totalRequests += 1;
          try {
            const resEval = await evaluateSinglePass({
              ...(typeof evalPayload.source === 'string' ? { source: evalPayload.source } : {}),
              ...(evalPayload.doc !== undefined ? { doc: evalPayload.doc as StudioDoc } : {}),
              ...(typeof evalPayload.allowAssembly === 'boolean' ? { allowAssembly: evalPayload.allowAssembly } : {}),
              ...(typeof evalPayload.allowInterference === 'boolean' ? { allowInterference: evalPayload.allowInterference } : {}),
              ...(safeExports ? { exports: safeExports } : {}),
              routedVia: 'warm-session',
            });
            return {
              httpStatus: 200,
              body: {
                ok: true,
                bodies: resEval.bodies,
                hints: resEval.hints,
                verdict: resEval.verdict,
                ndjson: resEval.ndjson,
              },
            };
          } catch (err) {
            const ref = toCliRefusal(err, 'EVAL_FAILED');
            return { httpStatus: 400, body: { ok: false, refusal: ref } };
          }
        });
        sendJsonResponse(res, evalOutcome.httpStatus, evalOutcome.body, {
          'Mcp-Session-Id': rootSessionId,
          'X-Barocss-Routed-Via': 'warm-session',
        });
        return;
      }

      // 6. Streamable HTTP MCP Endpoint (`POST /mcp`)
      if (req.method === 'POST' && pathname === '/mcp') {
        let rawBody: string;
        try {
          rawBody = await readBoundedBody(req, maxBodyBytes);
        } catch (err) {
          const code = (err as { statusCode?: number }).statusCode === 413 ? 413 : 400;
          sendJsonResponse(res, code, {
            ok: false,
            refusal: {
              code: code === 413 ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST',
              message: err instanceof Error ? err.message : String(err),
            },
          });
          return;
        }

        let parsedRpc: unknown;
        try {
          parsedRpc = JSON.parse(rawBody);
        } catch {
          sendJsonResponse(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          });
          return;
        }
        if (
          !parsedRpc
          || typeof parsedRpc !== 'object'
          || Array.isArray(parsedRpc)
          || typeof (parsedRpc as { method?: unknown }).method !== 'string'
        ) {
          const rawId =
            parsedRpc && typeof parsedRpc === 'object' && !Array.isArray(parsedRpc) && 'id' in parsedRpc
              ? (parsedRpc as { id?: unknown }).id
              : null;
          sendJsonResponse(res, 400, {
            jsonrpc: '2.0',
            id: typeof rawId === 'string' || typeof rawId === 'number' ? rawId : null,
            error: { code: -32600, message: 'Invalid Request' },
          });
          return;
        }
        const rpc = parsedRpc as JsonRpcRequest;

        if (closed) {
          sendJsonResponse(
            res,
            503,
            {
              ok: false,
              refusal: {
                code: 'SESSION_CLOSED',
                message: 'Warm session server is shutting down.',
              },
            },
            { 'Retry-After': '1' },
          );
          return;
        }

        // Enforce FIFO backpressure BEFORE registering any new session slot on `initialize` (#3847).
        if (queueDepth >= maxFifoQueueDepth) {
          sendJsonResponse(
            res,
            503,
            {
              ok: false,
              refusal: {
                code: 'FIFO_QUEUE_OVERLOADED',
                message: `Warm session FIFO queue depth limit reached (${queueDepth}/${maxFifoQueueDepth}). Retry shortly.`,
              },
            },
            { 'Retry-After': '1' },
          );
          return;
        }

        const headerSessionId =
          typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';
        let activeSessionId: string;

        if (rpc.method === 'initialize') {
          if (headerSessionId && sessions.has(headerSessionId)) {
            activeSessionId = headerSessionId;
            sessions.get(headerSessionId)!.lastAccessAt = Date.now();
          } else {
            const now = Date.now();
            pruneExpiredSessions(now);
            if (sessions.size >= maxSessions) {
              sendJsonResponse(
                res,
                503,
                {
                  ok: false,
                  refusal: {
                    code: 'SESSION_LIMIT_EXCEEDED',
                    message: `Warm session limit reached (${sessions.size}/${maxSessions}). Detach or wait for idle sessions to expire.`,
                  },
                },
                { 'Retry-After': '1' },
              );
              return;
            }
            activeSessionId = `ms_${randomBytes(8).toString('hex')}`;
            sessions.set(activeSessionId, { id: activeSessionId, createdAt: now, lastAccessAt: now });
          }
        } else if (headerSessionId) {
          const entry = sessions.get(headerSessionId);
          if (!entry || (headerSessionId !== rootSessionId && Date.now() - entry.lastAccessAt > idleTtlMs)) {
            sessions.delete(headerSessionId);
            sendJsonResponse(res, 404, {
              ok: false,
              refusal: {
                code: 'SESSION_EXPIRED',
                message: `Unknown or expired Mcp-Session-Id "${headerSessionId}". Call initialize to attach a session.`,
              },
            });
            return;
          }
          entry.lastAccessAt = Date.now();
          activeSessionId = headerSessionId;
        } else {
          activeSessionId = rootSessionId;
          sessions.get(rootSessionId)!.lastAccessAt = Date.now();
        }

        // Strict FIFO serialization of all operations on the shared in-RAM document
        const outcome = await enqueueFifo(async () => {
          totalRequests += 1;
          const stateBefore = dispatcher.getSessionState();
          const expectedRev = extractExpectedRevision(req, rpc);
          if (
            expectedRev !== undefined &&
            !revisionMatches(expectedRev, stateBefore.revision, documentRevision)
          ) {
            return {
              httpStatus: 409,
              body: {
                jsonrpc: '2.0',
                id: rpc.id ?? null,
                result: {
                  isError: true,
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        ok: false,
                        refusal: {
                          code: 'REVISION_CONFLICT',
                          message: `Document revision conflict: expected "${String(expectedRev)}", current revision is "${stateBefore.revision}" (documentRevision=${documentRevision}).`,
                          details: {
                            expectedRevision: expectedRev,
                            currentRevision: stateBefore.revision,
                            currentDocumentRevision: documentRevision,
                          },
                        },
                      }),
                    },
                  ],
                  structuredContent: {
                    ok: false,
                    refusal: {
                      code: 'REVISION_CONFLICT',
                      message: `Document revision conflict: expected "${String(expectedRev)}", current revision is "${stateBefore.revision}" (documentRevision=${documentRevision}).`,
                      details: {
                        expectedRevision: expectedRev,
                        currentRevision: stateBefore.revision,
                        currentDocumentRevision: documentRevision,
                      },
                    },
                  },
                },
              },
              revision: stateBefore.revision,
              docRev: documentRevision,
            };
          }

          // Strip numeric `expectedRevision` from tool arguments before forwarding to stdio dispatcher
          // (stdio expects 16-hex string when present on tool args, while HTTP also supports numeric monotonic revisions).
          let forwardedRpc = rpc;
          if (
            typeof expectedRev === 'number' &&
            rpc.params &&
            typeof rpc.params === 'object' &&
            'arguments' in rpc.params &&
            rpc.params.arguments &&
            typeof rpc.params.arguments === 'object' &&
            !Array.isArray(rpc.params.arguments) &&
            typeof (rpc.params.arguments as Record<string, unknown>).expectedRevision === 'number'
          ) {
            const restArgs = { ...(rpc.params.arguments as Record<string, unknown>) };
            delete restArgs.expectedRevision;
            forwardedRpc = {
              ...rpc,
              params: {
                ...rpc.params,
                arguments: restArgs,
              },
            };
          }

          const response = await dispatcher.handleMessage(forwardedRpc);
          const stateAfter = dispatcher.getSessionState();
          if (stateAfter.revision !== stateBefore.revision) {
            documentRevision += 1;
          }
          return {
            httpStatus: response === null ? 202 : 200,
            body: response ?? { ok: true, accepted: true },
            revision: stateAfter.revision,
            docRev: documentRevision,
          };
        });

        sendJsonResponse(res, outcome.httpStatus, outcome.body, {
          'Mcp-Session-Id': activeSessionId,
          'X-Barocss-Document-Revision': String(outcome.docRev),
          ETag: `"${outcome.revision}"`,
        });
        return;
      }

      sendJsonResponse(res, 404, {
        ok: false,
        refusal: { code: 'NOT_FOUND', message: `Unsupported route ${req.method} ${pathname}` },
      });
    } catch (err) {
      sendJsonResponse(res, 500, {
        ok: false,
        refusal: {
          code: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  });

  async function shutdownServer(): Promise<void> {
    if (closed) return;
    closed = true;
    await fifoChain;
    server.closeIdleConnections?.();
    await new Promise<void>(resolveClose => {
      server.close(() => resolveClose());
    });
    dispatcher.dispose();
    if (descriptorPath && isRegularNonSymlinkFile(descriptorPath)) {
      try {
        const raw = JSON.parse(readFileSync(descriptorPath, 'utf8')) as { sessionId?: unknown };
        if (raw.sessionId === rootSessionId && isRegularNonSymlinkFile(descriptorPath)) {
          unlinkSync(descriptorPath);
        }
      } catch {
        // Ignore cleanup errors on already-removed or replaced descriptor.
      }
    }
  }

  let actualPort = port;
  let url = '';
  let mcpUrl = '';
  let listening = false;
  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(port, host, () => {
        server.removeListener('error', rejectListen);
        listening = true;
        resolveListen();
      });
    });

    const addr = server.address();
    actualPort = typeof addr === 'object' && addr ? addr.port : port;
    const hostLiteral = host.includes(':') ? `[${host}]` : host;
    url = `http://${hostLiteral}:${actualPort}`;
    mcpUrl = `${url}/mcp`;

    if (descriptorPath) {
      ensurePrivateSessionParentDir(descriptorPath);
      const state = dispatcher.getSessionState();
      const descriptor: SessionDescriptor = {
        schema: SESSION_DESCRIPTOR_SCHEMA,
        schemaVersion: 1,
        pid: process.pid,
        url,
        mcpUrl,
        host,
        port: actualPort,
        token,
        sessionId: rootSessionId,
        docPath: state.docPath,
        workspaceDir: state.workspaceDir,
        startedAt,
      };
      writeAtomicBytes(descriptorPath, `${JSON.stringify(descriptor, null, 2)}\n`);
    }
  } catch (err) {
    closed = true;
    if (listening || server.listening) {
      server.closeIdleConnections?.();
      await new Promise<void>(resolveClose => {
        server.close(() => resolveClose());
      });
    }
    if (ownsDispatcher) {
      try {
        dispatcher.dispose();
      } catch {
        // Best-effort cleanup on startup failure.
      }
    }
    throw err;
  }

  return {
    host,
    port: actualPort,
    url,
    mcpUrl,
    token,
    sessionId: rootSessionId,
    descriptorPath,
    getState: () => ({
      revision: dispatcher.getSessionState().revision,
      documentRevision,
      activeSessions: sessions.size,
      queueDepth,
      totalRequests,
    }),
    close: shutdownServer,
  };
}

/** Read a persisted session daemon descriptor from disk if present, regular non-symlink, and loopback-only. */
export function readSessionDescriptor(descriptorPath = defaultSessionDescriptorPath()): SessionDescriptor | null {
  const abs = resolve(descriptorPath);
  if (!isRegularNonSymlinkFile(abs)) return null;
  try {
    const parsed = JSON.parse(readFileSync(abs, 'utf8')) as Partial<SessionDescriptor>;
    if (
      parsed.schema === SESSION_DESCRIPTOR_SCHEMA &&
      parsed.schemaVersion === 1 &&
      typeof parsed.url === 'string' &&
      isAllowedLoopbackSessionUrl(parsed.url) &&
      (parsed.mcpUrl === undefined || isAllowedLoopbackSessionUrl(parsed.mcpUrl)) &&
      typeof parsed.token === 'string' &&
      parsed.token.length > 0 &&
      typeof parsed.sessionId === 'string' &&
      parsed.sessionId.length > 0
    ) {
      return parsed as SessionDescriptor;
    }
    return null;
  } catch {
    return null;
  }
}

/** Probe a running session daemon described on disk via authenticated `GET /health`. */
export async function probeWarmSessionDaemon(
  descriptorPath = defaultSessionDescriptorPath(),
): Promise<{ readonly running: true; readonly descriptor: SessionDescriptor; readonly health: Record<string, unknown> } | { readonly running: false; readonly reason: string }> {
  const desc = readSessionDescriptor(descriptorPath);
  if (!desc) {
    return { running: false, reason: 'No active session descriptor found.' };
  }
  try {
    const res = await fetch(`${desc.url}/health`, {
      headers: { Authorization: `Bearer ${desc.token}` },
    });
    if (!res.ok) {
      return { running: false, reason: `Session health returned HTTP ${res.status}.` };
    }
    const health = (await res.json()) as Record<string, unknown>;
    return { running: true, descriptor: desc, health };
  } catch (err) {
    return { running: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Request graceful shutdown of a running session daemon via authenticated `POST /session/shutdown`. */
export async function stopWarmSessionDaemon(
  descriptorPath = defaultSessionDescriptorPath(),
): Promise<{ readonly ok: boolean; readonly stopped: boolean; readonly message: string }> {
  const desc = readSessionDescriptor(descriptorPath);
  if (!desc) {
    return { ok: true, stopped: false, message: 'No running session daemon descriptor found.' };
  }
  try {
    const res = await fetch(`${desc.url}/session/shutdown`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${desc.token}` },
    });
    if (res.ok) {
      return { ok: true, stopped: true, message: `Stopped warm session ${desc.sessionId} at ${desc.url}.` };
    }
    return { ok: false, stopped: false, message: `Shutdown request returned HTTP ${res.status}.` };
  } catch (err) {
    // Stale descriptor pointing to a dead process: clean it up safely (never unlink symlinks).
    const abs = resolve(descriptorPath);
    try {
      if (isRegularNonSymlinkFile(abs)) {
        unlinkSync(abs);
      }
    } catch { /* ignore */ }
    return {
      ok: true,
      stopped: false,
      message: `Cleaned stale session descriptor (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
}

/**
 * Attach to a running warm session daemon if healthy, or start a new loopback headless session
 * automatically (`#3607` client-side attach-or-start convention).
 */
export async function connectOrStartWarmSession(
  options: WarmSessionServerOptions = {},
): Promise<
  | { readonly reused: true; readonly descriptor: SessionDescriptor; readonly health: Record<string, unknown> }
  | { readonly reused: false; readonly handle: WarmSessionHandle; readonly descriptor: SessionDescriptor }
> {
  const descriptorPath = resolve(options.descriptorPath ?? defaultSessionDescriptorPath());
  const probed = await probeWarmSessionDaemon(descriptorPath);
  if (probed.running) {
    return { reused: true, descriptor: probed.descriptor, health: probed.health };
  }
  const handle = await startWarmMcpHttpSession({ ...options, descriptorPath });
  const descriptor = readSessionDescriptor(descriptorPath)!;
  return { reused: false, handle, descriptor };
}

export interface WarmEvalClientRequest {
  readonly source?: string;
  readonly doc?: StudioDoc;
  readonly allowAssembly?: boolean;
  readonly allowInterference?: boolean;
  readonly exports?: EvalExportTargets;
}

export interface WarmEvalClientOptions {
  readonly descriptorPath?: string;
  readonly timeoutMs?: number;
}

/**
 * Attempts to route a single-pass `barocss-cad eval` request through an active local
 * `session serve` warm daemon (`POST /eval`) for low-latency (`< 15 ms`) repeat evaluations.
 * Falls back transparently (`{ routed: false }`) when no daemon is active, unreachable, or
 * when requested export targets fall outside the daemon's sandboxed `workspaceDir`.
 */
export async function tryEvalViaWarmSession(
  request: WarmEvalClientRequest,
  options: WarmEvalClientOptions = {},
): Promise<
  | {
      readonly routed: true;
      readonly bodies: EvaluateSinglePassResult['bodies'];
      readonly hints: EvaluateSinglePassResult['hints'];
      readonly verdict: EvaluateSinglePassResult['verdict'];
      readonly ndjson: string;
      readonly roundTripMs: number;
    }
  | { readonly routed: false; readonly reason: string }
> {
  const descPath =
    options.descriptorPath
    ?? process.env.BAROCSS_SESSION_STATE?.trim()
    ?? defaultSessionDescriptorPath();
  const desc = readSessionDescriptor(descPath);
  if (!desc) {
    return { routed: false, reason: 'No active warm session descriptor found.' };
  }

  // Respect daemon workspaceDir sandbox before routing export-writing requests
  if (request.exports) {
    if (!desc.workspaceDir) {
      return { routed: false, reason: 'Warm session has no workspaceDir configured for scoped export writes.' };
    }
    const policy = { allowedDirs: [desc.workspaceDir], denyHidden: true };
    for (const key of ['out', 'step', 'stl', 'glb', 'drawingSvg'] as const) {
      const target = request.exports[key];
      if (!target) continue;
      try {
        resolveScopedFilePath(target, policy, desc.workspaceDir);
      } catch {
        return { routed: false, reason: `Export path "${target}" lies outside warm session workspace sandbox.` };
      }
    }
  }

  const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : 5_000;
  const start = performance.now();
  try {
    const res = await fetch(`${desc.url}/eval`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${desc.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { routed: false, reason: `Warm session /eval returned HTTP ${res.status}.` };
    }
    const payload = (await res.json()) as {
      ok?: boolean;
      bodies?: EvaluateSinglePassResult['bodies'];
      hints?: EvaluateSinglePassResult['hints'];
      verdict?: EvaluateSinglePassResult['verdict'];
      ndjson?: string;
    };
    if (!payload.ok || !Array.isArray(payload.bodies) || !Array.isArray(payload.hints) || !payload.verdict || typeof payload.ndjson !== 'string') {
      return { routed: false, reason: 'Warm session /eval returned malformed response.' };
    }
    return {
      routed: true,
      bodies: payload.bodies,
      hints: payload.hints,
      verdict: payload.verdict,
      ndjson: payload.ndjson,
      roundTripMs: Number((performance.now() - start).toFixed(3)),
    };
  } catch (err) {
    return { routed: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
