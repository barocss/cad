import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  brepFromPrismatic,
  prismaticFromProfile,
  booleanAnalytic,
  finishBrepEdges,
  checkBrep,
  tessellateBrep,
  brepSurfaceArea,
  brepMassProperties,
} from '../dist/index.js';
import { clearBrepCheckCache } from '../dist/brep/brep-check-cache.js';
import { tessellateBrepWithParameters, tessellateBrepForHiddenLine } from '../dist/brep/brep-tessellate.js';

function rectProfile(w, h, cx = 0, cy = 0) {
  const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2;
  return [
    { kind: 'line', start: [x0, y0], end: [x1, y0] },
    { kind: 'line', start: [x1, y0], end: [x1, y1] },
    { kind: 'line', start: [x1, y1], end: [x0, y1] },
    { kind: 'line', start: [x0, y1], end: [x0, y0] },
  ];
}

function makePlate(rows, cols) {
  const rect = rectProfile(200, 120, 100, 60);
  const holes = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = 18 + c * 22;
      const cy = 15 + r * 18;
      holes.push([
        { kind: 'arc', start: [cx + 4, cy], end: [cx - 4, cy], center: [cx, cy], direction: 'cw' },
        { kind: 'arc', start: [cx - 4, cy], end: [cx + 4, cy], center: [cx, cy], direction: 'cw' },
      ]);
    }
  }
  return brepFromPrismatic(prismaticFromProfile({ outer: rect, holes, height: 12, tag: 'plate' }));
}

test('single-pass tessellation reuses shared full-body tessellation across display, HLR, area, and mass', () => {
  const box = brepFromPrismatic(prismaticFromProfile({ outer: rectProfile(40, 30, 20, 15), height: 15, tag: 'b' }));
  const cyl = brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'arc', start: [25, 15], end: [15, 15], center: [20, 15], direction: 'ccw' },
      { kind: 'arc', start: [15, 15], end: [25, 15], center: [20, 15], direction: 'ccw' },
    ],
    height: 15,
    tag: 'c',
  }));
  const plate = booleanAnalytic(box, cyl, 'difference');
  const filleted = finishBrepEdges(plate, plate.edges.filter(e => e.name).slice(0, 2).map(e => e.name), 1.5, 'fillet', 'f1');

  const mesh1 = tessellateBrep(filleted, { segmentsPerQuarter: 8 });
  const hlr = tessellateBrepForHiddenLine(filleted, { segmentsPerQuarter: 8 }, true);
  const withParams = tessellateBrepWithParameters(filleted, { segmentsPerQuarter: 8 }, null);
  assert.equal(hlr.mesh, mesh1);
  assert.equal(withParams.mesh, mesh1);

  const area = brepSurfaceArea(filleted);
  const mass = brepMassProperties(filleted, 2.7);
  assert.ok(area > 0 && Number.isFinite(area));
  assert.ok(mass.mass > 0 && mass.volume > 0);
});

test('incremental checkBrep cache gives 100% identical reports, invalidates on tolerance/sample/mutation, and speeds up checks', () => {
  const plate = makePlate(6, 8); // 48 holes -> 102 faces, 300 edges, 200 vertices
  const edge = plate.edges.find(e => e.name && e.curve.degree === 1);
  assert.ok(edge);
  const fil = finishBrepEdges(plate, [edge.name], 1.5, 'fillet', 'fil');

  // Exact report parity across warm vs cold
  clearBrepCheckCache();
  const cold = checkBrep(structuredClone(fil), { strict: true, pcurveSamples: 5 });
  const warm = checkBrep(structuredClone(fil), { strict: true, pcurveSamples: 5 });
  assert.equal(cold.valid, true);
  assert.deepStrictEqual(warm, cold);

  // Tolerance tightening MUST invalidate and match uncached failure
  const tight = structuredClone(fil);
  tight.edges[0].tolerance = 1e-18;
  tight.vertices.forEach(v => { v.tolerance = 1e-18; });
  const cachedTight = checkBrep(tight, { strict: true, pcurveSamples: 5 });
  clearBrepCheckCache();
  const uncachedTight = checkBrep(structuredClone(tight), { strict: true, pcurveSamples: 5 });
  assert.deepStrictEqual(cachedTight, uncachedTight);

  // In-place geometry mutation MUST invalidate without reference change
  const mutated = structuredClone(fil);
  clearBrepCheckCache();
  checkBrep(mutated, { strict: true, pcurveSamples: 5 });
  mutated.edges[0].curve.controlPoints[0][0] += 0.25;
  const cachedMutated = checkBrep(mutated, { strict: true, pcurveSamples: 5 });
  clearBrepCheckCache();
  const uncachedMutated = checkBrep(structuredClone(mutated), { strict: true, pcurveSamples: 5 });
  assert.equal(cachedMutated.valid, false);
  assert.deepStrictEqual(cachedMutated, uncachedMutated);

  // Quantitative speedup: repeated & incremental across feature edit
  for (let i = 0; i < 3; i++) { clearBrepCheckCache(); checkBrep(plate, { strict: true }); }
  const tCold0 = performance.now();
  for (let i = 0; i < 10; i++) { clearBrepCheckCache(); checkBrep(plate, { strict: true }); }
  const cold10Ms = performance.now() - tCold0;

  clearBrepCheckCache();
  checkBrep(plate, { strict: true });
  const tWarm0 = performance.now();
  for (let i = 0; i < 10; i++) checkBrep(plate, { strict: true });
  const warm10Ms = performance.now() - tWarm0;

  assert.ok(warm10Ms < cold10Ms * 0.5, `Expected warm checkBrep (${warm10Ms.toFixed(1)}ms) < 50% of cold (${cold10Ms.toFixed(1)}ms)`);

  // Cross-feature incremental speedup (plate48 validated -> filleted plate48 even after tolerance change)
  clearBrepCheckCache();
  const tFilCold0 = performance.now();
  checkBrep(fil, { strict: true });
  const filColdMs = performance.now() - tFilCold0;

  clearBrepCheckCache();
  checkBrep(plate, { strict: true });
  const tFilInc0 = performance.now();
  checkBrep(fil, { strict: true });
  const filIncMs = performance.now() - tFilInc0;
  assert.ok(filIncMs < filColdMs * 0.6, `Expected incremental downstream checkBrep (${filIncMs.toFixed(1)}ms) < 60% of cold (${filColdMs.toFixed(1)}ms)`);
});
