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
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createMcpDispatcher,
  type JsonRpcRequest,
  type McpDispatcher,
  type McpOptions,
} from './mcp.ts';
import { writeAtomicBytes } from './refusal.ts';

export const SESSION_DESCRIPTOR_SCHEMA = 'barocss-cad-session' as const;
export const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB
export const DEFAULT_IDLE_TTL_MS = 30 * 60 * 1000; // 30 minutes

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

export function defaultSessionDescriptorPath(): string {
  return join(tmpdir(), 'barocss-cad-session.json');
}

export function isLoopbackBindHost(host: string): boolean {
  return LOOPBACK_BIND_HOSTS.has(host.trim().toLowerCase());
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
    return rest === '' || /^:\d{1,5}$/.test(rest);
  }
  const colon = trimmed.indexOf(':');
  const hostPart = colon >= 0 ? trimmed.slice(0, colon) : trimmed;
  const portPart = colon >= 0 ? trimmed.slice(colon + 1) : '';
  if (hostPart !== '127.0.0.1' && hostPart !== 'localhost') return false;
  return portPart === '' || /^\d{1,5}$/.test(portPart);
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
  const token = options.token && options.token.trim().length > 0
    ? options.token.trim()
    : randomBytes(32).toString('hex');
  const idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const descriptorPath = options.descriptorPath ? resolve(options.descriptorPath) : null;

  const dispatcher: McpDispatcher = await createMcpDispatcher(options);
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

        let rpc: JsonRpcRequest;
        try {
          rpc = JSON.parse(rawBody) as JsonRpcRequest;
        } catch {
          sendJsonResponse(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          });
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
            activeSessionId = `ms_${randomBytes(8).toString('hex')}`;
            const now = Date.now();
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
    if (descriptorPath && existsSync(descriptorPath)) {
      try {
        const raw = JSON.parse(readFileSync(descriptorPath, 'utf8')) as { sessionId?: unknown };
        if (raw.sessionId === rootSessionId) {
          unlinkSync(descriptorPath);
        }
      } catch {
        // Ignore cleanup errors on already-removed or replaced descriptor.
      }
    }
  }

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const hostLiteral = host.includes(':') ? `[${host}]` : host;
  const url = `http://${hostLiteral}:${actualPort}`;
  const mcpUrl = `${url}/mcp`;

  if (descriptorPath) {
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

/** Read a persisted session daemon descriptor from disk if present and valid. */
export function readSessionDescriptor(descriptorPath = defaultSessionDescriptorPath()): SessionDescriptor | null {
  const abs = resolve(descriptorPath);
  if (!existsSync(abs)) return null;
  try {
    const parsed = JSON.parse(readFileSync(abs, 'utf8')) as Partial<SessionDescriptor>;
    if (
      parsed.schema === SESSION_DESCRIPTOR_SCHEMA &&
      parsed.schemaVersion === 1 &&
      typeof parsed.url === 'string' &&
      typeof parsed.token === 'string' &&
      typeof parsed.sessionId === 'string'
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
    // Stale descriptor pointing to a dead process: clean it up safely.
    try { unlinkSync(resolve(descriptorPath)); } catch { /* ignore */ }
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
