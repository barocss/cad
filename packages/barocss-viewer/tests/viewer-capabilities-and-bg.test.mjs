import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '../../..');

async function loadViewerMod(t) {
  const temp = await mkdtemp(join(tmpdir(), 'barocss-viewer-cap-bg-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const outfile = join(temp, 'viewer.mjs');
  await build({
    entryPoints: [resolve(root, 'packages/barocss-viewer/src/index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
  });
  return import(`file://${outfile}`);
}

test('@barocss/viewer re-exports SSR-safe detectGpuCapabilities & probeGpuCapabilities (#2883)', async t => {
  const mod = await loadViewerMod(t);
  assert.equal(typeof mod.detectGpuCapabilities, 'function');
  assert.equal(typeof mod.probeGpuCapabilities, 'function');
  const cap = mod.detectGpuCapabilities({});
  assert.equal(cap.recommendedBackend, '2d-hlr');
  const probed = await mod.probeGpuCapabilities({
    env: { navigator: { gpu: { requestAdapter: async () => null } }, WebGL2RenderingContext: {} },
  });
  assert.equal(probed.recommendedBackend, 'webgl2');
});
