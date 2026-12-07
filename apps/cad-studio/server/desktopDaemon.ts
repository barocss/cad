// Unified BaroCSS CAD Local Desktop Daemon (Tauri v2 Sidecar & Local Web Companion).
// Combines on one localhost server (`127.0.0.1:52023` by default):
//   1. Health & Discovery (`GET /health`, `GET /api/desktop/info`) + `~/.barocss/mcp-bridge.json`
//   2. CORS-free Local AI Proxy (`POST /api/ai-proxy/chat`, `GET /api/ai-proxy/models`) supporting
//      Anthropic, OpenAI, Google Gemini, OpenRouter, and local Ollama / LM Studio (`/v1/models`)
//   3. Local Cloud/PLM Vault API (`/api/v1/*`) mounted directly onto persistent disk storage
//   4. Local JSON-RPC 2.0 MCP HTTP endpoint (`POST /mcp`) for external AI clients (Claude Code, Codex, Cursor)
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { startCloudPlmServer, type CloudPlmServerHandle } from './cloudPlmServer';

export interface DesktopDaemonOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  discoveryPath?: string | null;
  authToken?: string;
  fetchImpl?: typeof fetch;
}

export interface DesktopDiscoveryRecord {
  schema: 'barocss-desktop-bridge';
  version: 1;
  pid: number;
  url: string;
  mcpUrl: string;
  cloudApiUrl: string;
  aiProxyUrl: string;
  startedAt: string;
}

export interface DesktopDaemonHandle {
  server: Server;
  host: string;
  port: number;
  url: string;
  discoveryPath: string | null;
  cloudHandle: CloudPlmServerHandle;
  close(): Promise<void>;
}

const ALLOWED_PROXY_HOSTS = new Set([
  'api.anthropic.com',
  'api.openai.com',
  'generativelanguage.googleapis.com',
  'openrouter.ai',
  '127.0.0.1',
  'localhost',
  '[::1]',
]);

export function isAllowedAiProxyTarget(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return ALLOWED_PROXY_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(`${JSON.stringify(body)}\n`);
}

function readBodyText(req: IncomingMessage, maxBytes = 8 * 1024 * 1024): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        rejectBody(new Error('Request payload exceeds limit.'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

function readBodyBuffer(req: IncomingMessage, maxBytes = 32 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        rejectBody(new Error('Request payload exceeds limit.'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });
}

export async function startDesktopDaemon(options: DesktopDaemonOptions = {}): Promise<DesktopDaemonHandle> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 52023;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const dataDir = resolve(options.dataDir ?? join(homedir(), '.barocss', 'desktop-vault'));
  const discoveryPath =
    options.discoveryPath === null
      ? null
      : resolve(options.discoveryPath ?? join(homedir(), '.barocss', 'mcp-bridge.json'));

  const cloudHandle = await startCloudPlmServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    ...(options.authToken ? { authToken: options.authToken } : {}),
  });

  const startedAt = new Date().toISOString();

  const server = createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const urlObj = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${requestedPort}`}`);
    const pathname = urlObj.pathname;

    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'access-control-allow-headers',
      'content-type, authorization, x-api-key, anthropic-version, if-match, if-none-match',
    );

    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const actualAddr = server.address();
    const actualPort = typeof actualAddr === 'object' && actualAddr ? actualAddr.port : requestedPort;
    const baseUrl = `http://${host}:${actualPort}`;

    if ((pathname === '/health' || pathname === '/api/desktop/info') && method === 'GET') {
      writeJson(res, 200, {
        ok: true,
        schema: 'barocss-desktop-daemon',
        version: 1,
        pid: process.pid,
        url: baseUrl,
        mcpUrl: `${baseUrl}/mcp`,
        cloudApiUrl: `${baseUrl}/api/v1`,
        aiProxyUrl: `${baseUrl}/api/ai-proxy`,
        discoveryPath,
        startedAt,
      });
      return;
    }

    // Live model discovery proxy (e.g. Ollama `http://127.0.0.1:11434/v1/models` or LM Studio)
    if (pathname === '/api/ai-proxy/models' && method === 'GET') {
      const targetBase = (urlObj.searchParams.get('baseUrl') ?? 'http://127.0.0.1:11434/v1').replace(/\/+$/, '');
      const modelsUrl = targetBase.endsWith('/models') ? targetBase : `${targetBase}/models`;
      if (!isAllowedAiProxyTarget(modelsUrl)) {
        writeJson(res, 403, { ok: false, error: `Target host not allowed by local AI proxy: ${targetBase}` });
        return;
      }
      try {
        const headers: Record<string, string> = { accept: 'application/json' };
        if (typeof req.headers.authorization === 'string' && req.headers.authorization) {
          headers.authorization = req.headers.authorization;
        }
        const upstream = await fetchFn(modelsUrl, { headers });
        if (!upstream.ok) {
          writeJson(res, upstream.status, { ok: false, error: `Upstream returned HTTP ${upstream.status}` });
          return;
        }
        const json = (await upstream.json()) as {
          data?: Array<{ id?: string; owned_by?: string }>;
          models?: Array<{ id?: string; name?: string }>;
        };
        const list = Array.isArray(json.data)
          ? json.data
              .filter(item => typeof item?.id === 'string' && item.id.length > 0)
              .map(item => ({ id: item.id!, ownedBy: item.owned_by ?? 'local' }))
          : Array.isArray(json.models)
            ? json.models
                .filter(item => typeof (item?.id ?? item?.name) === 'string')
                .map(item => ({ id: (item.id ?? item.name)!, ownedBy: 'ollama' }))
            : [];
        writeJson(res, 200, { ok: true, baseUrl: targetBase, models: list });
      } catch (error) {
        writeJson(res, 502, {
          ok: false,
          error: error instanceof Error ? error.message : 'Failed to reach local model server.',
          models: [],
        });
      }
      return;
    }

    // CORS-free AI provider forwarding endpoint
    if (pathname === '/api/ai-proxy/chat' && method === 'POST') {
      try {
        const raw = await readBodyText(req);
        const parsed = JSON.parse(raw) as {
          targetUrl?: string;
          headers?: Record<string, string>;
          payload?: unknown;
        };
        if (typeof parsed.targetUrl !== 'string' || !isAllowedAiProxyTarget(parsed.targetUrl)) {
          writeJson(res, 403, { ok: false, error: 'Disallowed or missing targetUrl for AI proxy.' });
          return;
        }
        const upstreamHeaders: Record<string, string> = { 'content-type': 'application/json' };
        if (parsed.headers && typeof parsed.headers === 'object') {
          for (const [k, v] of Object.entries(parsed.headers)) {
            if (typeof v === 'string') upstreamHeaders[k] = v;
          }
        }
        const upstream = await fetchFn(parsed.targetUrl, {
          method: 'POST',
          headers: upstreamHeaders,
          body: JSON.stringify(parsed.payload ?? {}),
        });
        const text = await upstream.text();
        res.statusCode = upstream.status;
        res.setHeader('content-type', upstream.headers.get('content-type') ?? 'application/json; charset=utf-8');
        res.end(text);
      } catch (error) {
        writeJson(res, 502, {
          ok: false,
          error: error instanceof Error ? error.message : 'AI proxy request failed.',
        });
      }
      return;
    }

    // Lightweight local desktop MCP HTTP endpoint (JSON-RPC 2.0)
    if (pathname === '/mcp' && method === 'POST') {
      try {
        const raw = await readBodyText(req);
        const rpc = JSON.parse(raw) as { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
        const id = rpc.id ?? null;
        if (rpc.method === 'initialize') {
          writeJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'barocss-cad-desktop-mcp', version: '0.1.0' },
            },
          });
          return;
        }
        if (rpc.method === 'tools/list') {
          writeJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: {
              tools: [
                {
                  name: 'desktop_status',
                  description: 'Return active BaroCSS CAD desktop daemon URLs and local vault status.',
                  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                },
                {
                  name: 'vault_libraries_list',
                  description: 'List local desktop standard-parts libraries stored in the bundled vault.',
                  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                },
              ],
            },
          });
          return;
        }
        if (rpc.method === 'tools/call') {
          const toolName = rpc.params?.name;
          if (toolName === 'desktop_status') {
            const payload = { ok: true, url: baseUrl, cloudApiUrl: `${baseUrl}/api/v1`, dataDir };
            writeJson(res, 200, {
              jsonrpc: '2.0',
              id,
              result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload, isError: false },
            });
            return;
          }
          if (toolName === 'vault_libraries_list') {
            const up = await fetchFn(`${cloudHandle.baseUrl}/libraries`);
            const data = await up.json();
            writeJson(res, 200, {
              jsonrpc: '2.0',
              id,
              result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false },
            });
            return;
          }
          writeJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: `Unknown tool: ${String(toolName)}` }) }], isError: true },
          });
          return;
        }
        writeJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${String(rpc.method)}` } });
      } catch {
        writeJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
      return;
    }

    // Proxy `/api/v1/*` directly to bundled local Cloud/PLM server
    if (pathname.startsWith('/api/v1')) {
      try {
        const suffix = `${pathname.slice('/api/v1'.length)}${urlObj.search}`;
        const target = `${cloudHandle.baseUrl}${suffix}`;
        const forwardHeaders: Record<string, string> = {};
        for (const h of ['content-type', 'authorization', 'if-match', 'if-none-match', 'accept']) {
          const val = req.headers[h];
          if (typeof val === 'string') forwardHeaders[h] = val;
        }
        const body = method === 'GET' || method === 'HEAD' ? undefined : await readBodyBuffer(req);
        const upstream = await fetchFn(target, {
          method,
          headers: forwardHeaders,
          ...(body && body.length ? { body: new Uint8Array(body) } : {}),
        });
        res.statusCode = upstream.status;
        const ct = upstream.headers.get('content-type');
        if (ct) res.setHeader('content-type', ct);
        const etag = upstream.headers.get('etag');
        if (etag) res.setHeader('etag', etag);
        const arr = await upstream.arrayBuffer();
        res.end(Buffer.from(arr));
      } catch (error) {
        writeJson(res, 502, { ok: false, error: error instanceof Error ? error.message : 'Local vault proxy error.' });
      }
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
  const url = `http://${host}:${actualPort}`;

  if (discoveryPath) {
    mkdirSync(dirname(discoveryPath), { recursive: true });
    const record: DesktopDiscoveryRecord = {
      schema: 'barocss-desktop-bridge',
      version: 1,
      pid: process.pid,
      url,
      mcpUrl: `${url}/mcp`,
      cloudApiUrl: `${url}/api/v1`,
      aiProxyUrl: `${url}/api/ai-proxy`,
      startedAt,
    };
    writeFileSync(discoveryPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  }

  return {
    server,
    host,
    port: actualPort,
    url,
    discoveryPath,
    cloudHandle,
    async close() {
      if (discoveryPath && existsSync(discoveryPath)) {
        try { rmSync(discoveryPath, { force: true }); } catch { /* ignore */ }
      }
      await new Promise<void>(resolveClose => server.close(() => resolveClose()));
      await cloudHandle.close();
    },
  };
}
