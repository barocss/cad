import assert from 'node:assert/strict';
import test from 'node:test';
import { booleanAnalytic } from '@barocss/cad';
import { createBoxBrep, createCylinderBrep } from '@barocss/cad/api';
import {
  ArenaStudioRenderer,
  renderStudioPreview,
  renderStudioPreviewRgba,
  renderStudioTurntableStrip,
  studioPreviewMeshesFromBreps,
} from '../src/index.js';

const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];

test('renderStudioPreview renders deterministic dark & light studio PBR PNGs from B-Rep solids', async () => {
  const box = createBoxBrep(40, 30, 12);
  const bore = createCylinderBrep(7, 20, { center: [20, 15, -4] });
  const bracket = booleanAnalytic(box, bore, 'difference');

  const meshes = studioPreviewMeshesFromBreps([bracket]);
  assert.equal(meshes.length, 1);
  assert.ok((meshes[0].faceRanges?.length ?? 0) >= 7);

  const darkA = await renderStudioPreview(meshes, { width: 320, height: 240, ssaa: 2, theme: 'dark' });
  const darkB = await renderStudioPreview(meshes, { width: 320, height: 240, ssaa: 2, theme: 'dark' });
  assert.deepEqual([...darkA.png.subarray(0, 8)], PNG_MAGIC);
  assert.equal(darkA.width, 320);
  assert.equal(darkA.height, 240);
  assert.ok(darkA.triangles > 10);
  assert.ok(darkA.visiblePixels > 2000);
  // Exact byte-for-byte determinism across runs
  assert.deepEqual(darkA.png, darkB.png);

  const light = await renderStudioPreview(meshes, { width: 320, height: 240, ssaa: 1, theme: 'light' });
  assert.deepEqual([...light.png.subarray(0, 8)], PNG_MAGIC);
  assert.ok(light.visiblePixels > 2000);

  // Corner pixel reflects dark vs light studio backdrop
  const darkRgba = renderStudioPreviewRgba(meshes, { width: 120, height: 90, ssaa: 1, theme: 'dark' });
  const lightRgba = renderStudioPreviewRgba(meshes, { width: 120, height: 90, ssaa: 1, theme: 'light' });
  assert.ok(darkRgba.rgba[0] < 45, `expected dark backdrop R < 45, got ${darkRgba.rgba[0]}`);
  assert.ok(lightRgba.rgba[0] > 210, `expected light backdrop R > 210, got ${lightRgba.rgba[0]}`);
});

test('ArenaStudioRenderer reuses arena across multi-body exploded turntable frames', async () => {
  const base = createBoxBrep(36, 36, 8);
  const post = createCylinderBrep(6, 24, { center: [18, 18, 8] });
  const meshes = studioPreviewMeshesFromBreps([base, post]);

  const renderer = new ArenaStudioRenderer(160, 120, 1);
  const f0 = renderer.render(meshes, { azimuth: 0, explode: 0 });
  const f1 = renderer.render(meshes, { azimuth: Math.PI * 0.5, explode: 0.6 });
  assert.ok(f0.visiblePixels > 800);
  assert.ok(f1.visiblePixels > 600);
  assert.notDeepEqual(f0.rgba, f1.rgba);

  const strip = await renderStudioTurntableStrip(meshes, {
    width: 160,
    height: 120,
    frames: 6,
    columns: 3,
    ssaa: 1,
    explode: 0.35,
  });
  assert.deepEqual([...strip.png.subarray(0, 8)], PNG_MAGIC);
  assert.equal(strip.width, 480);
  assert.equal(strip.height, 240);
  assert.equal(strip.frames, 6);
  assert.equal(strip.columns, 3);
  assert.equal(strip.rows, 2);
  assert.ok(strip.triangles > 20);
});
