import { defineConfig, type Connect, type Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { basename, resolve } from 'node:path';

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

// Live MCP Document Bridge: when `CAD_STUDIO_MCP_DOC=<abs-path.bcad>` is set,
// streams atomic `.bcad` saves from `scripts/cad-mcp.mjs --doc <path>` directly
// into the open CAD Studio browser viewport without manual File -> Open clicks.
const mcpDocPath = process.env.CAD_STUDIO_MCP_DOC ? resolve(process.env.CAD_STUDIO_MCP_DOC) : null;
const mcpLiveMiddleware: Connect.NextHandleFunction = (req, res, next) => {
  const path = req.url?.split('?')[0];
  if (path !== '/api/mcp-live-doc/status' && path !== '/api/mcp-live-doc') return next();
  res.setHeader('cache-control', 'no-store');
  if (!mcpDocPath) {
    if (path === '/api/mcp-live-doc/status') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ active: false, ready: false, fileName: null }));
      return;
    }
    res.statusCode = 404;
    res.end('MCP live doc bridge is not configured.');
    return;
  }
  const fileName = basename(mcpDocPath);
  let st: ReturnType<typeof statSync> | null = null;
  try { st = statSync(mcpDocPath); } catch { st = null; }
  if (path === '/api/mcp-live-doc/status') {
    res.setHeader('content-type', 'application/json');
    if (!st) {
      res.end(JSON.stringify({ active: true, ready: false, fileName, stamp: null }));
      return;
    }
    res.end(JSON.stringify({
      active: true,
      ready: true,
      fileName,
      mtimeMs: st.mtimeMs,
      sizeBytes: st.size,
      stamp: `${Math.round(st.mtimeMs)}:${st.size}`,
    }));
    return;
  }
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
  configureServer: s => { s.middlewares.use(mcpLiveMiddleware); },
  configurePreviewServer: s => { s.middlewares.use(mcpLiveMiddleware); },
};

// Workspace CAD library packages declare `"sideEffects": false` in their package.json manifests,
// allowing Rolldown/Vite to tree-shake unused kernel, physics, drawing, and chat-tool exports out of
// both the main bundle and every worker bundle.
const workspaceTreeshake = true;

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
    rolldownOptions: { treeshake: workspaceTreeshake },
  },
});
