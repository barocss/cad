// Focused MatCap shading source regression (#2870); no browser or GPU required.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const temp = await mkdtemp(join(tmpdir(), 'matcap-shading-2870-'));
let MATCAP_SURFACE_SHADERS, surfaceWGSL;
try {
  const outfile = join(temp, 'source.mjs');
  await build({
    stdin: {
      contents: "export { MATCAP_SURFACE_SHADERS } from './material/technical-shading-wgsl.ts'; export { surfaceWGSL } from './viewer/shaders/surface.ts';",
      resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
      loader: 'ts',
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
  });
  ({ MATCAP_SURFACE_SHADERS, surfaceWGSL } = await import(pathToFileURL(outfile).href));
} finally {
  await rm(temp, { recursive: true, force: true });
}

const PRESETS = ['studio-clay', 'brushed-steel', 'ceramic-white', 'anodized-aluminum'];

test('#2870: MATCAP_SURFACE_SHADERS exposes all 4 camera-tracked presets with valid surfaceWGSL integration', () => {
  for (const preset of PRESETS) {
    const shader = MATCAP_SURFACE_SHADERS[preset];
    assert.ok(shader, `missing MATCAP_SURFACE_SHADERS['${preset}']`);
    assert.equal(shader.expression, 'barocssMatCapColor(world, normal)');
    assert.ok(shader.declarations.includes('fn barocssMatCapViewNormal('));
    assert.ok(shader.declarations.includes('fn barocssMatCapColor('));
    const wgsl = surfaceWGSL(shader);
    assert.ok(wgsl.includes('fn barocssMatCapViewNormal('), `${preset}: declarations injected into surfaceWGSL`);
    assert.ok(wgsl.includes('barocssMatCapColor(world, normal)'), `${preset}: expression injected into surfaceWGSL`);
  }
  const bodies = new Set(PRESETS.map(p => MATCAP_SURFACE_SHADERS[p].declarations));
  assert.equal(bodies.size, PRESETS.length, 'all 4 MatCap presets must have distinct WGSL shaders');
});
