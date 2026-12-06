// Starts the persistent Cloud ProjectStore, Share & Team Libraries REST server (server/cloudPlmServer.ts).
//   pnpm --filter @barocss/cad-studio-app run cloud
//   Env: CAD_STUDIO_CLOUD_PORT (default 52022), CAD_STUDIO_CLOUD_DIR (default .barocss-cloud),
//        CAD_STUDIO_CLOUD_TOKEN (optional Bearer token), CAD_STUDIO_CLOUD_CORS (default *)
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const out = mkdtempSync(join(tmpdir(), 'cad-studio-cloud-server-'));
await build({
  entryPoints: { cloudPlmServer: join(root, 'server/cloudPlmServer.ts') },
  outdir: out,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outExtension: { '.js': '.mjs' },
  logLevel: 'warning',
});

const { startCloudPlmServer } = await import(pathToFileURL(join(out, 'cloudPlmServer.mjs')).href);
const port = Number(process.env.CAD_STUDIO_CLOUD_PORT ?? 52022);
const dataDir = resolve(process.env.CAD_STUDIO_CLOUD_DIR ?? join(root, '.barocss-cloud'));
const requiredToken = process.env.CAD_STUDIO_CLOUD_TOKEN || undefined;
const corsOrigin = process.env.CAD_STUDIO_CLOUD_CORS || '*';

const handle = await startCloudPlmServer({ port, dataDir, requiredToken, corsOrigin });
console.log(`barocss cloud-plm server listening on ${handle.baseUrl} (data: ${handle.dataDir})`);
