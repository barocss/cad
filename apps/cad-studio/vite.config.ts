import { defineConfig, type Connect, type Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { connect } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

const repo = resolve(import.meta.dirname, '../..');
// The chat server (`pnpm chat`, scripts/chat-server.mjs) runs the claude CLI for the chat panel.
// The Host is kept (no changeOrigin): the chat server accepts only requests whose Origin or Host is the studio's.
const chatPort = Number(process.env.CAD_STUDIO_CHAT_PORT ?? 52021);
const chat = { target: `http://127.0.0.1:${chatPort}`, changeOrigin: false };

// Without the chat server the proxy answers 502, which the browser logs as an error each time the chat
// panel asks: the dev server answers the status request itself when nothing listens there.
const listening = () => new Promise<boolean>(done => {
  const socket = connect(chatPort, '127.0.0.1'), end = (up: boolean) => { socket.destroy(); done(up); };
  socket.once('connect', () => end(true)); socket.once('error', () => end(false)); socket.setTimeout(500, () => end(false));
});
// (So too the team libraries' list, LIB4: none without the chat server.)
const chatOff: Connect.NextHandleFunction = (req, res, next) => {
  const path = req.url?.split('?')[0];
  if (path !== '/api/chat/status' && !(path === '/api/chat/libraries' && req.method === 'GET')) return next();
  void listening().then(up => {
    if (up) return next();
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(path === '/api/chat/status' ? { enabled: false } : { libraries: [], note: 'No chat server: no team libraries.' }));
  });
};
const chatStatusOff: Plugin = { name: 'cad-studio-chat-status-off', configureServer: s => { s.middlewares.use(chatOff); }, configurePreviewServer: s => { s.middlewares.use(chatOff); } };

// Bi-Directional Live MCP Document Bridge: when `CAD_STUDIO_MCP_DOC=<abs-path.bcad>` is set,
// streams atomic `.bcad` saves from `barocss-cad mcp --doc <path>` into CAD Studio over SSE (< 50 ms)
// AND accepts manual `.bcad` write-backs + 3D viewport selection sync (`/api/mcp-live-selection`).
const mcpDocPath = process.env.CAD_STUDIO_MCP_DOC ? resolve(process.env.CAD_STUDIO_MCP_DOC) : null;
const mcpSelectionSidecarPath = mcpDocPath ? join(dirname(mcpDocPath), '.barocss-selection.json') : null;
let mcpLatestSelection: Record<string, unknown> | null = (() => {
  if (!mcpSelectionSidecarPath || !existsSync(mcpSelectionSidecarPath)) return null;
  try { return JSON.parse(readFileSync(mcpSelectionSidecarPath, 'utf8')) as Record<string, unknown>; } catch { return null; }
})();
const mcpSseClients = new Set<ServerResponse>();
let mcpWatcher: FSWatcher | null = null;
let mcpLastBroadcastStamp: string | null = null;
let mcpWatchDebounce: ReturnType<typeof setTimeout> | null = null;

function readMcpStatus() {
  if (!mcpDocPath) {
    return { active: false, ready: false, bidirectional: false, sse: false, fileName: null, stamp: null, selectionUpdatedAt: null };
  }
  const fileName = basename(mcpDocPath);
  let st: ReturnType<typeof statSync> | null = null;
  try { st = statSync(mcpDocPath); } catch { st = null; }
  const selectionUpdatedAt = typeof mcpLatestSelection?.updatedAt === 'string' ? mcpLatestSelection.updatedAt : null;
  if (!st) {
    return { active: true, ready: false, bidirectional: true, sse: true, fileName, stamp: null, selectionUpdatedAt };
  }
  return {
    active: true,
    ready: true,
    bidirectional: true,
    sse: true,
    fileName,
    mtimeMs: st.mtimeMs,
    sizeBytes: st.size,
    stamp: `${Math.round(st.mtimeMs)}:${st.size}`,
    selectionUpdatedAt,
  };
}

function broadcastMcpSse(event: string, payload: unknown): void {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of mcpSseClients) {
    if (client.destroyed || client.writableEnded) {
      mcpSseClients.delete(client);
      continue;
    }
    client.write(frame);
  }
}

function ensureMcpWatcher(): void {
  if (!mcpDocPath || mcpWatcher) return;
  const watchDir = dirname(mcpDocPath);
  try {
    mkdirSync(watchDir, { recursive: true });
    const targetBase = basename(mcpDocPath);
    mcpLastBroadcastStamp = readMcpStatus().stamp;
    mcpWatcher = watch(watchDir, (_eventType, filename) => {
      if (filename && filename !== targetBase && !String(filename).endsWith('.bcad')) return;
      if (mcpWatchDebounce) clearTimeout(mcpWatchDebounce);
      mcpWatchDebounce = setTimeout(() => {
        const next = readMcpStatus();
        if (next.stamp && next.stamp !== mcpLastBroadcastStamp) {
          mcpLastBroadcastStamp = next.stamp;
          broadcastMcpSse('doc-updated', next);
        }
      }, 20);
    });
  } catch {
    mcpWatcher = null;
  }
}

function readReqBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer | string) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });
}

function writeAtomicSync(targetPath: string, data: Buffer | string): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, targetPath);
}

const mcpLiveMiddleware: Connect.NextHandleFunction = (req, res, next) => {
  const path = req.url?.split('?')[0];
  if (
    path !== '/api/mcp-live-doc/status' &&
    path !== '/api/mcp-live-doc/stream' &&
    path !== '/api/mcp-live-doc' &&
    path !== '/api/mcp-live-selection'
  ) {
    return next();
  }
  const method = (req.method ?? 'GET').toUpperCase();
  res.setHeader('cache-control', 'no-store');

  if (path === '/api/mcp-live-doc/status' && method === 'GET') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(readMcpStatus()));
    return;
  }

  if (path === '/api/mcp-live-selection') {
    if (method === 'GET') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, active: Boolean(mcpDocPath), selection: mcpLatestSelection }));
      return;
    }
    if (method === 'POST') {
      void readReqBody(req).then(buf => {
        try {
          const parsed = JSON.parse(buf.toString('utf8')) as Record<string, unknown>;
          mcpLatestSelection = {
            fileName: typeof parsed.fileName === 'string' ? parsed.fileName : (mcpDocPath ? basename(mcpDocPath) : null),
            bodies: Array.isArray(parsed.bodies) ? parsed.bodies : [],
            faces: Array.isArray(parsed.faces) ? parsed.faces : [],
            edges: Array.isArray(parsed.edges) ? parsed.edges : [],
            instances: Array.isArray(parsed.instances) ? parsed.instances : [],
            direct: Array.isArray(parsed.direct) ? parsed.direct : [],
            updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
          };
          if (mcpSelectionSidecarPath) {
            writeAtomicSync(mcpSelectionSidecarPath, `${JSON.stringify(mcpLatestSelection, null, 2)}\n`);
          }
          broadcastMcpSse('selection-updated', mcpLatestSelection);
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: true, selection: mcpLatestSelection }));
        } catch {
          res.statusCode = 400;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'Invalid selection JSON.' }));
        }
      });
      return;
    }
  }

  if (!mcpDocPath) {
    res.statusCode = 404;
    res.end('MCP live doc bridge is not configured.');
    return;
  }

  if (path === '/api/mcp-live-doc/stream' && method === 'GET') {
    ensureMcpWatcher();
    res.statusCode = 200;
    res.setHeader('content-type', 'text/event-stream; charset=utf-8');
    res.setHeader('cache-control', 'no-cache, no-store, must-revalidate');
    res.setHeader('connection', 'keep-alive');
    res.flushHeaders?.();
    mcpSseClients.add(res);
    res.write(`event: status\ndata: ${JSON.stringify(readMcpStatus())}\n\n`);
    if (mcpLatestSelection) {
      res.write(`event: selection-updated\ndata: ${JSON.stringify(mcpLatestSelection)}\n\n`);
    }
    req.on('close', () => { mcpSseClients.delete(res); });
    return;
  }

  if (path === '/api/mcp-live-doc' && method === 'POST') {
    void readReqBody(req).then(buf => {
      if (!buf.length) {
        res.statusCode = 400;
        res.end('Empty .bcad document payload.');
        return;
      }
      try {
        writeAtomicSync(mcpDocPath, buf);
        const status = readMcpStatus();
        mcpLastBroadcastStamp = status.stamp;
        broadcastMcpSse('doc-updated', status);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, ...status }));
      } catch {
        res.statusCode = 500;
        res.end('Failed to save MCP document.');
      }
    });
    return;
  }

  const fileName = basename(mcpDocPath);
  let st: ReturnType<typeof statSync> | null = null;
  try { st = statSync(mcpDocPath); } catch { st = null; }
  if (!st) {
    res.statusCode = 404;
    res.end('Waiting for MCP document to be written.');
    return;
  }
  try {
    const bytes = readFileSync(mcpDocPath);
    res.setHeader('content-type', 'application/octet-stream');
    res.setHeader('x-mcp-filename', encodeURIComponent(fileName));
    res.setHeader('x-mcp-stamp', `${Math.round(st.mtimeMs)}:${st.size}`);
    res.end(bytes);
  } catch {
    res.statusCode = 500;
    res.end('Failed to read MCP document.');
  }
};
const mcpLiveBridge: Plugin = {
  name: 'cad-studio-mcp-live-bridge',
  configureServer: s => {
    ensureMcpWatcher();
    s.middlewares.use(mcpLiveMiddleware);
  },
  configurePreviewServer: s => {
    ensureMcpWatcher();
    s.middlewares.use(mcpLiveMiddleware);
  },
};

// Workspace CAD library packages declare `"sideEffects": false` in their package.json manifests,
// allowing Rolldown/Vite to tree-shake unused kernel, physics, drawing, and chat-tool exports out of
// both the main bundle and every worker bundle.
const workspaceTreeshake = true;

const CODE_SPLIT_GROUPS = [
  { name: 'vendor-react', test: /node_modules\/(?:react|react-dom|scheduler)\//, priority: 40 },
  { name: 'vendor-radix', test: /node_modules\/(?:@radix-ui|cmdk|react-resizable-panels|react-remove-scroll|use-sidecar|aria-hidden|floating-ui)\//, priority: 35 },
  { name: 'vendor-ai', test: /node_modules\/(?:ai|@ai-sdk|swr)\//, priority: 30 },
  { name: 'vendor-icons', test: /node_modules\/lucide-react\//, priority: 25 },
  { name: 'vendor-zod', test: /node_modules\/zod\//, priority: 20 },
  { name: 'cad-gpu', test: /(?:packages\/barocss-gpu|node_modules\/@barocss\/gpu)\//, priority: 15 },
];

const EAGER_PRELOAD_ALLOWLIST = /^(?:assets\/)?(?:index|vendor-react|vendor-radix|vendor-icons|cad-gpu|rolldown-runtime)-/;

export default defineConfig({
  base: process.env.VITE_BASE || '/',
  // (G12b: Tailwind v4 for the shadcn/ui components; `@/` is src/, as components.json has it.)
  plugins: [tailwindcss(), chatStatusOff, mcpLiveBridge],
  // Linked workspace dependencies must share the app's React dispatcher.
  resolve: { alias: [{ find: /^@\//, replacement: resolve(import.meta.dirname, 'src') + '/' }], dedupe: ['react', 'react-dom'] },
  worker: { format: 'es', rolldownOptions: { treeshake: workspaceTreeshake } },
  server: { host: '127.0.0.1', port: 52020, strictPort: true, fs: { allow: [repo] }, proxy: { '/api/chat': chat } },
  preview: { proxy: { '/api/chat': chat } },
  build: {
    target: 'es2022', outDir: 'dist',
    chunkSizeWarningLimit: 1200,
    modulePreload: {
      polyfill: true,
      resolveDependencies: (_filename, deps, { hostType }) => (
        hostType === 'html'
          ? deps.filter(dep => EAGER_PRELOAD_ALLOWLIST.test(dep))
          : deps
      ),
    },
    rolldownOptions: {
      treeshake: workspaceTreeshake,
      output: {
        codeSplitting: {
          minSize: 24_000,
          groups: CODE_SPLIT_GROUPS,
        },
      },
      onwarn(warning, defaultHandler) {
        // Suppress harmless third-party React Server Components `"use client"` directives from Radix/SWR in client bundles.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && /use client/i.test(warning.message)) return;
        defaultHandler(warning);
      },
    },
  },
});
