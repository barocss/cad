#!/usr/bin/env node
// Starts the unified BaroCSS CAD Desktop sidecar daemon (Cloud/PLM vault + CORS-free AI Proxy + Local MCP HTTP).
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const port = Number(process.env.BAROCSS_DESKTOP_DAEMON_PORT ?? 52023);
const host = process.env.BAROCSS_DESKTOP_DAEMON_HOST ?? '127.0.0.1';
const dataDir = process.env.BAROCSS_DESKTOP_DATA_DIR || undefined;

const out = mkdtempSync(join(tmpdir(), 'barocss-desktop-daemon-'));
try {
  await build({
    entryPoints: { daemon: join(root, 'server/desktopDaemon.ts') },
    outdir: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outExtension: { '.js': '.mjs' },
    logLevel: 'silent',
  });
  const { startDesktopDaemon } = await import(pathToFileURL(join(out, 'daemon.mjs')).href);
  const handle = await startDesktopDaemon({ host, port, dataDir });
  console.log(JSON.stringify({
    ok: true,
    url: handle.url,
    mcpUrl: `${handle.url}/mcp`,
    cloudApiUrl: `${handle.url}/api/v1`,
    discoveryPath: handle.discoveryPath,
  }));

  const shutdown = async () => {
    await handle.close();
    rmSync(out, { recursive: true, force: true });
    process.exit(0);
  };
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
} catch (error) {
  rmSync(out, { recursive: true, force: true });
  console.error(error);
  process.exit(1);
}
