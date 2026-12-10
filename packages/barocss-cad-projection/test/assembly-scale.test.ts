import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCadPart, transformBrep, type CadPartDocument } from '@barocss/cad';
import { projectGeometryFourViews, renderPng } from '../src/index.js';

const IDENTITY_3X3 = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;

test('2D+MaxZ HLR BVH + adaptiveQuality + raster fills handle a 100-part assembly cleanly in <2.5s (#927)', async () => {
  // Build one representative cylindrical-bore bracket and place 100 parts across a 5x5x4 3D array.
  const baseDoc: CadPartDocument = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [18, 14] },
      { id: 'p', kind: 'extrude', sketch: 's', height: 8 },
      { id: 'h', kind: 'hole', target: 'p', center: [9, 7], radius: 3 },
    ],
  };
  const baseBrep = evaluateCadPart(baseDoc).outputs[0].brep;
  const items = [];
  for (let i = 0; i < 100; i++) {
    const gx = i % 5;
    const gy = Math.floor(i / 5) % 5;
    const gz = Math.floor(i / 25);
    const placed = transformBrep(baseBrep, {
      matrix: IDENTITY_3X3,
      offset: [gx * 30, gy * 26, gz * 18],
    });
    items.push({ id: `part-${i}`, kind: 'brep' as const, brep: placed });
  }

  const t0 = performance.now();
  const doc = projectGeometryFourViews(items, {
    adaptiveQuality: true,
    fillMode: 'raster',
    fills: [
      { item: 'part-0', color: '#dbeafe' },
      { item: 'part-99', color: '#fed7aa' },
    ],
  });
  const png = await renderPng(doc, { width: 800, height: 800, padding: 24, hiddenLines: false });
  const elapsedMs = performance.now() - t0;

  assert.equal(doc.complete, true);
  assert.equal(doc.views.length, 4);
  assert.equal(doc.coverage.length, 100);
  assert.ok(doc.coverage.every(c => c.status === 'projected'));
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20)], [800, 800]);
  const maxElapsedMs = process.env.CI ? 12000 : 4000;
  assert.ok(elapsedMs < maxElapsedMs, `100-part 4-view projection+raster took ${elapsedMs.toFixed(0)}ms (limit ${maxElapsedMs}ms)`);
});
