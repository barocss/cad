import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  emptyCadPart,
  offsetSurfaceSheet,
} from '../dist/index.js';

function brepBounds(brep) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const v of brep.vertices) {
    for (let k = 0; k < 3; k++) {
      if (v.point[k] < min[k]) min[k] = v.point[k];
      if (v.point[k] > max[k]) max[k] = v.point[k];
    }
  }
  for (const f of brep.faces) {
    const cps = f.surface?.controlPoints;
    if (!cps) continue;
    for (const row of cps) {
      for (const p of row) {
        for (let k = 0; k < 3; k++) {
          if (p[k] < min[k]) min[k] = p[k];
          if (p[k] > max[k]) max[k] = p[k];
        }
      }
    }
  }
  return { min, max };
}

function part(features) {
  return { ...emptyCadPart(), features };
}

test('offset-surface offsets a planar holed face along outward normal preserving inner hole loop', () => {
  const res = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 10 },
    { id: 'bored', kind: 'hole', target: 'plate', center: [30, 20], radius: 8 },
    { id: 'off', kind: 'offset-surface', target: 'bored', faces: ['plate.top'], distance: 5 },
  ]));

  const offOut = res.outputs.find(o => o.id === 'off');
  assert.ok(offOut, 'expected off output');
  assert.equal(checkBrep(offOut.brep, { strict: true }).valid, true);
  assert.equal(offOut.brep.bodies[0].kind, 'sheet');
  assert.equal(offOut.brep.faces.length, 1);
  assert.equal(offOut.brep.faces[0].loops.length, 2, 'must preserve outer + inner hole trim loops');
  assert.equal(offOut.offsetSurface?.exact, true);
  assert.equal(offOut.offsetSurface?.distance, 5);

  const bounds = brepBounds(offOut.brep);
  assert.ok(Math.abs(bounds.min[2] - 15) < 1e-6 && Math.abs(bounds.max[2] - 15) < 1e-6, `expected z=15, got [${bounds.min[2]}, ${bounds.max[2]}]`);
  assert.ok(Math.abs(bounds.min[0] - 0) < 1e-6 && Math.abs(bounds.max[0] - 60) < 1e-6);
});

test('offset-surface distance=0 copies multiple adjacent faces into one stitched open sheet', () => {
  const res = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'copy', kind: 'offset-surface', target: 'box', faces: ['box.top', 'box.side0'], distance: 0 },
  ]));

  const copyOut = res.outputs.find(o => o.id === 'copy');
  assert.ok(copyOut, 'expected copy output');
  assert.equal(checkBrep(copyOut.brep, { strict: true }).valid, true);
  assert.equal(copyOut.brep.faces.length, 2);
  // Two rectangular faces sharing 1 common edge => 7 unique edges (not 8)
  assert.equal(copyOut.brep.edges.length, 7, 'zero-distance copy of adjacent faces should share their common edge');
  assert.equal(copyOut.offsetSurface?.distance, 0);
  assert.equal(copyOut.offsetSurface?.exact, true);
});

test('offset-surface flips direction cleanly when flip=true', () => {
  const res = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
    { id: 'inward', kind: 'offset-surface', target: 'box', faces: ['box.top'], distance: 4, flip: true },
  ]));

  const inwardOut = res.outputs.find(o => o.id === 'inward');
  assert.ok(inwardOut);
  assert.equal(checkBrep(inwardOut.brep, { strict: true }).valid, true);
  const bounds = brepBounds(inwardOut.brep);
  assert.ok(Math.abs(bounds.min[2] - 6) < 1e-6 && Math.abs(bounds.max[2] - 6) < 1e-6, `expected z=6, got ${bounds.min[2]}`);
});

test('offset-surface offsets cylindrical wall analytically and refuses folding inward offset', () => {
  const baseRes = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'cyl', kind: 'extrude', sketch: 'sk', height: 20 },
  ]));
  const cylBrep = baseRes.outputs[0].brep;
  const sideFace = cylBrep.faces.find(f => f.analytic?.kind === 'cylinder');
  assert.ok(sideFace?.name, 'expected cylindrical side face');

  const outPlus = offsetSurfaceSheet({ brep: cylBrep, faces: [sideFace.name], distance: 5 });
  assert.equal(checkBrep(outPlus.brep, { strict: true }).valid, true);
  const bPlus = brepBounds(outPlus.brep);
  assert.ok(Math.abs(bPlus.max[0] - 20) < 1e-5, `expected outer cylinder R=20, got ${bPlus.max[0]}`);
  assert.equal(outPlus.report.exact, true);

  const outMinus = offsetSurfaceSheet({ brep: cylBrep, faces: [sideFace.name], distance: -5 });
  assert.equal(checkBrep(outMinus.brep, { strict: true }).valid, true);
  const bMinus = brepBounds(outMinus.brep);
  assert.ok(Math.abs(bMinus.max[0] - 10) < 1e-5, `expected inner cylinder R=10, got ${bMinus.max[0]}`);

  assert.throws(
    () => offsetSurfaceSheet({ brep: cylBrep, faces: [sideFace.name], distance: -20 }),
    /OFFSET_FOLDS/,
  );
});

test('offset-surface composes cleanly with thicken into a closed offset cover solid', () => {
  const res = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
    { id: 'off', kind: 'offset-surface', target: 'box', faces: ['box.top'], distance: 4 },
    { id: 'cover', kind: 'thicken', target: 'off', thickness: 2, side: 'normal' },
  ]));

  const coverOut = res.outputs.find(o => o.id === 'cover');
  assert.ok(coverOut, 'expected thickened cover output');
  assert.equal(checkBrep(coverOut.brep, { strict: true }).valid, true);
  assert.equal(coverOut.brep.bodies[0].kind, 'solid');
  const bounds = brepBounds(coverOut.brep);
  assert.ok(Math.abs(bounds.min[2] - 14) < 1e-4 && Math.abs(bounds.max[2] - 16) < 1e-4, `expected z in [14, 16], got [${bounds.min[2]}, ${bounds.max[2]}]`);
});
