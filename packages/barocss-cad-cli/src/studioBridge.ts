import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  watch,
  type FSWatcher,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  isAllowedLoopbackHostHeader,
  isAllowedLoopbackOriginHeader,
  isLoopbackBindHost,
} from './mcpHttpSession.ts';
import { writeAtomicBytes } from './refusal.ts';

export interface StudioSelectionSnapshot {
  fileName: string | null;
  bodies: number[];
  faces: string[];
  edges: string[];
  instances: string[];
  direct: string[];
  updatedAt: string;
}

export interface StudioBridgeStatus {
  active: boolean;
  ready: boolean;
  bidirectional: boolean;
  sse: boolean;
  fileName: string | null;
  docPath: string | null;
  workspaceDir: string | null;
  stamp: string | null;
  mtimeMs?: number;
  sizeBytes?: number;
  selectionUpdatedAt: string | null;
}

export interface StudioBridgeOptions {
  /** Path to the `.bcad` file to watch and synchronize. */
  docPath?: string;
  /** Optional workspace directory containing `.bcad` files. */
  workspaceDir?: string;
  /** Bind host (defaults to `127.0.0.1`). */
  host?: string;
  /** Bind port (`0` for ephemeral port; defaults to `52024`). */
  port?: number;
  /** Optional static CAD Studio `dist/` directory to serve on `/`. */
  staticDir?: string;
  /** Optional selection sidecar file path (defaults to `<docDir>/.barocss-selection.json`). */
  selectionFilePath?: string;
  /** Maximum concurrent SSE client connections before returning `503` (default `MAX_STUDIO_BRIDGE_SSE_CLIENTS = 32`). */
  maxSseClients?: number;
}

export interface StudioBridgeHandle {
  server: Server;
  host: string;
  port: number;
  url: string;
  docPath: string | null;
  workspaceDir: string | null;
  selectionFilePath: string | null;
  getStatus(): StudioBridgeStatus;
  getSelection(): StudioSelectionSnapshot | null;
  close(): Promise<void>;
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const MAX_BODY_BYTES = 64 * 1024 * 1024;
export const MAX_STUDIO_BRIDGE_SSE_CLIENTS = 32;

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function defaultSelectionSidecarPath(docPath: string | null, workspaceDir: string | null): string | null {
  if (docPath) return join(dirname(resolve(docPath)), '.barocss-selection.json');
  if (workspaceDir) return join(resolve(workspaceDir), '.barocss-selection.json');
  return null;
}

/** Reads the latest Studio viewport selection snapshot from a local sidecar JSON file if present. */
export function readSidecarSelection(sidecarPath: string | null): StudioSelectionSnapshot | null {
  if (!sidecarPath || !existsSync(sidecarPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(sidecarPath, 'utf8')) as Partial<StudioSelectionSnapshot>;
    return normalizeSelectionPayload(raw);
  } catch {
    return null;
  }
}

export function normalizeSelectionPayload(raw: unknown): StudioSelectionSnapshot {
  const obj = typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const toStrArray = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  const toNumArray = (v: unknown): number[] =>
    Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : [];
  return {
    fileName: typeof obj.fileName === 'string' ? obj.fileName : null,
    bodies: toNumArray(obj.bodies),
    faces: toStrArray(obj.faces),
    edges: toStrArray(obj.edges),
    instances: toStrArray(obj.instances),
    direct: toStrArray(obj.direct),
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : new Date().toISOString(),
  };
}

function readRequestBuffer(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolveBuf, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error(`Request payload exceeds ${maxBytes} bytes.`), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolveBuf(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(`${JSON.stringify(body)}\n`);
}

function readDocStat(docPath: string | null): { stamp: string; mtimeMs: number; sizeBytes: number } | null {
  if (!docPath) return null;
  try {
    const st = statSync(docPath);
    return {
      stamp: `${Math.round(st.mtimeMs)}:${st.size}`,
      mtimeMs: st.mtimeMs,
      sizeBytes: st.size,
    };
  } catch {
    return null;
  }
}

/**
 * Starts the standalone Bi-Directional Live CAD Studio MCP Bridge server.
 * Supports:
 * - `GET /api/mcp-live-doc/status`: bridge & file status
 * - `GET /api/mcp-live-doc/stream`: instant SSE push on `.bcad` or selection updates (< 50 ms)
 * - `GET /api/mcp-live-doc`: stream current `.bcad` document bytes
 * - `POST /api/mcp-live-doc`: atomic write-back from Studio manual edits
 * - `GET|POST /api/mcp-live-selection`: live Studio 3D viewport selection sync for MCP agents
 * - `GET /api/mcp-live-workspace`: list `.bcad` files in workspace
 * - Optional static Studio bundle serving (`staticDir`)
 */
export async function startStudioBridgeServer(options: StudioBridgeOptions = {}): Promise<StudioBridgeHandle> {
  const host = (options.host ?? '127.0.0.1').trim();
  if (!isLoopbackBindHost(host)) {
    throw new RangeError(
      `Refusing non-loopback bind host "${host}". Live Studio bridge is strictly loopback-only (127.0.0.1 / localhost / ::1).`,
    );
  }
  const requestedPort = options.port ?? 52024;
  const docPath = options.docPath ? resolve(options.docPath) : null;
  const workspaceDir = options.workspaceDir
    ? resolve(options.workspaceDir)
    : docPath
      ? dirname(docPath)
      : null;
  const staticDir = options.staticDir ? resolve(options.staticDir) : null;
  const maxSseClients =
    typeof options.maxSseClients === 'number' && Number.isInteger(options.maxSseClients) && options.maxSseClients > 0
      ? options.maxSseClients
      : MAX_STUDIO_BRIDGE_SSE_CLIENTS;
  const selectionFilePath = options.selectionFilePath
    ? resolve(options.selectionFilePath)
    : defaultSelectionSidecarPath(docPath, workspaceDir);

  let latestSelection: StudioSelectionSnapshot | null = readSidecarSelection(selectionFilePath);
  let lastBroadcastStamp: string | null = readDocStat(docPath)?.stamp ?? null;

  const sseClients = new Set<ServerResponse>();

  const buildStatus = (): StudioBridgeStatus => {
    const st = readDocStat(docPath);
    return {
      active: Boolean(docPath || workspaceDir),
      ready: Boolean(st),
      bidirectional: Boolean(docPath),
      sse: true,
      fileName: docPath ? basename(docPath) : null,
      docPath,
      workspaceDir,
      stamp: st?.stamp ?? null,
      ...(st ? { mtimeMs: st.mtimeMs, sizeBytes: st.sizeBytes } : {}),
      selectionUpdatedAt: latestSelection?.updatedAt ?? null,
    };
  };

  const broadcastSse = (event: string, payload: unknown): void => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      if (client.destroyed || client.writableEnded) {
        sseClients.delete(client);
        continue;
      }
      client.write(frame);
    }
  };

  let watchDebounce: ReturnType<typeof setTimeout> | null = null;
  let watcher: FSWatcher | null = null;

  const checkDocChangedAndBroadcast = (force = false): void => {
    const st = readDocStat(docPath);
    const nextStamp = st?.stamp ?? null;
    if (!force && nextStamp === lastBroadcastStamp) return;
    lastBroadcastStamp = nextStamp;
    broadcastSse('doc-updated', buildStatus());
  };

  if (docPath) {
    const watchDir = dirname(docPath);
    mkdirSync(watchDir, { recursive: true });
    const targetBase = basename(docPath);
    try {
      watcher = watch(watchDir, (_eventType, filename) => {
        if (filename && filename !== targetBase && !String(filename).endsWith('.bcad')) return;
        if (watchDebounce) clearTimeout(watchDebounce);
        watchDebounce = setTimeout(() => {
          checkDocChangedAndBroadcast(false);
        }, 20);
      });
    } catch {
      watcher = null;
    }
  }

  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      if (!client.destroyed && !client.writableEnded) {
        client.write(': ping\n\n');
      }
    }
  }, 15_000);
  heartbeat.unref?.();

  const server = createServer(async (req, res) => {
    // Enforce loopback Host & Origin guard (DNS rebinding & cross-origin isolation, #3671)
    if (!isAllowedLoopbackHostHeader(req.headers.host)) {
      writeJson(res, 403, {
        ok: false,
        code: 'FORBIDDEN_HOST',
        error: 'Studio bridge accepts loopback Host headers only.',
      });
      return;
    }

    const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : undefined;
    if (rawOrigin !== undefined && !isAllowedLoopbackOriginHeader(rawOrigin)) {
      writeJson(res, 403, {
        ok: false,
        code: 'FORBIDDEN_ORIGIN',
        error: 'Studio bridge accepts loopback Origin headers only.',
      });
      return;
    }

    res.setHeader('vary', 'Origin');
    if (rawOrigin) {
      res.setHeader('access-control-allow-origin', rawOrigin);
    }
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type, x-mcp-filename, x-mcp-stamp');

    const urlObj = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${requestedPort}`}`);
    const pathname = urlObj.pathname;
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (pathname === '/api/mcp-live-doc/status' && method === 'GET') {
      writeJson(res, 200, buildStatus());
      return;
    }

    if (pathname === '/api/mcp-live-doc/stream' && method === 'GET') {
      for (const client of sseClients) {
        if (client.destroyed || client.writableEnded) {
          sseClients.delete(client);
        }
      }
      if (sseClients.size >= maxSseClients) {
        writeJson(res, 503, {
          ok: false,
          code: 'SSE_CAPACITY_EXCEEDED',
          error: `Studio bridge SSE client limit (${maxSseClients}) reached.`,
        });
        return;
      }
      res.statusCode = 200;
      res.setHeader('content-type', 'text/event-stream; charset=utf-8');
      res.setHeader('cache-control', 'no-cache, no-store, must-revalidate');
      res.setHeader('connection', 'keep-alive');
      res.flushHeaders?.();
      sseClients.add(res);
      res.write(`event: status\ndata: ${JSON.stringify(buildStatus())}\n\n`);
      if (latestSelection) {
        res.write(`event: selection-updated\ndata: ${JSON.stringify(latestSelection)}\n\n`);
      }
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (pathname === '/api/mcp-live-doc' && method === 'GET') {
      const st = readDocStat(docPath);
      if (!docPath || !st) {
        writeJson(res, 404, { ok: false, error: 'Waiting for MCP document to be written.' });
        return;
      }
      try {
        const bytes = readFileSync(docPath);
        res.statusCode = 200;
        res.setHeader('content-type', 'application/octet-stream');
        res.setHeader('cache-control', 'no-store');
        res.setHeader('x-mcp-filename', encodeURIComponent(basename(docPath)));
        res.setHeader('x-mcp-stamp', st.stamp);
        res.end(bytes);
      } catch {
        writeJson(res, 500, { ok: false, error: 'Failed to read MCP document.' });
      }
      return;
    }

    if (pathname === '/api/mcp-live-doc' && method === 'POST') {
      if (!docPath) {
        writeJson(res, 400, { ok: false, error: 'No target document bound to Studio bridge.' });
        return;
      }
      try {
        const body = await readRequestBuffer(req);
        if (!body.length) {
          writeJson(res, 400, { ok: false, error: 'Empty .bcad document payload.' });
          return;
        }
        writeAtomicBytes(docPath, body);
        const st = readDocStat(docPath);
        lastBroadcastStamp = st?.stamp ?? null;
        const status = buildStatus();
        broadcastSse('doc-updated', status);
        writeJson(res, 200, { ok: true, ...status });
      } catch (error) {
        const status = (error as { statusCode?: number })?.statusCode === 413 ? 413 : 500;
        writeJson(res, status, {
          ok: false,
          ...(status === 413 ? { code: 'PAYLOAD_TOO_LARGE' } : {}),
          error: error instanceof Error ? error.message : 'Failed to save document.',
        });
      }
      return;
    }

    if (pathname === '/api/mcp-live-selection' && method === 'GET') {
      writeJson(res, 200, {
        ok: true,
        active: Boolean(docPath || workspaceDir),
        selection: latestSelection,
      });
      return;
    }

    if (pathname === '/api/mcp-live-selection' && method === 'POST') {
      try {
        const raw = await readRequestBuffer(req, 1024 * 1024);
        const parsed = JSON.parse(raw.toString('utf8')) as unknown;
        latestSelection = normalizeSelectionPayload(parsed);
        if (selectionFilePath) {
          writeAtomicBytes(selectionFilePath, `${JSON.stringify(latestSelection, null, 2)}\n`);
        }
        broadcastSse('selection-updated', latestSelection);
        writeJson(res, 200, { ok: true, selection: latestSelection });
      } catch (error) {
        const status = (error as { statusCode?: number })?.statusCode === 413 ? 413 : 400;
        writeJson(res, status, {
          ok: false,
          ...(status === 413 ? { code: 'PAYLOAD_TOO_LARGE' } : {}),
          error: error instanceof Error ? error.message : 'Invalid selection payload.',
        });
      }
      return;
    }

    if (pathname === '/api/mcp-live-workspace' && method === 'GET') {
      const files: Array<{ name: string; path: string; sizeBytes: number; mtimeMs: number; active: boolean }> = [];
      if (workspaceDir && existsSync(workspaceDir)) {
        const workspaceReal = realpathSync(workspaceDir);
        for (const entry of readdirSync(workspaceDir)) {
          if (!entry.toLowerCase().endsWith('.bcad')) continue;
          const full = join(workspaceDir, entry);
          try {
            const fullReal = realpathSync(full);
            if (!isInsideRoot(workspaceReal, fullReal)) continue;
            const st = statSync(fullReal);
            if (!st.isFile()) continue;
            files.push({
              name: entry,
              path: full,
              sizeBytes: st.size,
              mtimeMs: st.mtimeMs,
              active: docPath === full,
            });
          } catch {
            // Skip unreadable or broken entries.
          }
        }
        files.sort((a, b) => a.name.localeCompare(b.name));
      }
      writeJson(res, 200, { ok: true, workspaceDir, activeDocPath: docPath, files });
      return;
    }

    // Optional static CAD Studio bundle serving (standalone `barocss-cad studio` without Vite)
    if (staticDir && existsSync(staticDir) && method === 'GET') {
      const staticRootReal = realpathSync(staticDir);
      const rawUrlPath = (req.url ?? '/').split(/[?#]/, 1)[0] || '/';
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(rawUrlPath);
      } catch {
        writeJson(res, 400, { ok: false, code: 'BAD_PATH', error: 'Malformed URL path encoding.' });
        return;
      }
      if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        writeJson(res, 403, { ok: false, code: 'FORBIDDEN_PATH', error: 'Requested path escapes static root.' });
        return;
      }
      const rel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
      const candidate = resolve(staticRootReal, rel);
      if (!isInsideRoot(staticRootReal, candidate)) {
        writeJson(res, 403, { ok: false, code: 'FORBIDDEN_PATH', error: 'Requested path escapes static root.' });
        return;
      }

      let candidateEntryExists = false;
      try {
        lstatSync(candidate);
        candidateEntryExists = true;
      } catch {
        candidateEntryExists = false;
      }

      let fileToServe: string | null = null;
      if (candidateEntryExists) {
        let candidateReal: string;
        try {
          candidateReal = realpathSync(candidate);
        } catch {
          writeJson(res, 403, { ok: false, code: 'FORBIDDEN_PATH', error: 'Requested path escapes static root.' });
          return;
        }
        if (!isInsideRoot(staticRootReal, candidateReal)) {
          writeJson(res, 403, { ok: false, code: 'FORBIDDEN_PATH', error: 'Requested path escapes static root.' });
          return;
        }
        if (statSync(candidateReal).isFile()) {
          fileToServe = candidateReal;
        }
      }

      if (!fileToServe) {
        const indexPath = join(staticRootReal, 'index.html');
        if (existsSync(indexPath)) {
          try {
            const indexReal = realpathSync(indexPath);
            if (isInsideRoot(staticRootReal, indexReal) && statSync(indexReal).isFile()) {
              fileToServe = indexReal;
            }
          } catch {
            fileToServe = null;
          }
        }
      }

      if (fileToServe) {
        const ext = extname(fileToServe).toLowerCase();
        res.statusCode = 200;
        res.setHeader('content-type', MIME_BY_EXT[ext] ?? 'application/octet-stream');
        res.end(readFileSync(fileToServe));
        return;
      }
    }

    if (pathname === '/' && method === 'GET') {
      const displayTarget = escapeHtml(docPath ? basename(docPath) : workspaceDir ?? '(none)');
      res.statusCode = 200;
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(
        `<!doctype html><html><head><meta charset="utf-8"><title>BaroCSS CAD Live Studio Bridge</title></head>` +
          `<body style="font-family:system-ui,sans-serif;padding:24px;max-width:640px">` +
          `<h1>BaroCSS CAD Live Studio Bridge</h1>` +
          `<p>Bridge active for <code>${displayTarget}</code>.</p>` +
          `<p>SSE stream: <code>/api/mcp-live-doc/stream</code> · Selection sync: <code>/api/mcp-live-selection</code></p>` +
          `</body></html>`,
      );
      return;
    }

    writeJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(requestedPort, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;

  return {
    server,
    host,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    docPath,
    workspaceDir,
    selectionFilePath,
    getStatus: buildStatus,
    getSelection: () => latestSelection,
    async close() {
      clearInterval(heartbeat);
      if (watchDebounce) clearTimeout(watchDebounce);
      watcher?.close();
      for (const client of sseClients) {
        client.end();
      }
      sseClients.clear();
      await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    },
  };
}
