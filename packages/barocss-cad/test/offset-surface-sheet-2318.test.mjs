import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  emptyCadPart,
  loftSurfaceSheet,
  offsetSurfaceSheet,
  tessellateBrep,
  trimSurfaceSheet,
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

test('offset-surface offsets lofted NURBS sheets (open, multi-face rect-to-circle, and trimmed non-iso) at +5/+4/+1/-1/-4/-5 mm with strict B-rep & tessellation', () => {
  const c1 = { kind: 'curve', id: 'c1', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-20, 0, 0], [-7, 14, 0], [7, 14, 0], [20, 0, 0]], weights: [1, 1, 1, 1] };
  const c2 = { kind: 'curve', id: 'c2', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-25, 6, 30], [-8, -10, 30], [8, -10, 30], [25, 6, 30]], weights: [1, 1, 1, 1] };
  const c3 = { kind: 'curve', id: 'c3', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-18, 2, 60], [-6, 12, 60], [6, 12, 60], [18, 2, 60]], weights: [1, 1, 1, 1] };
  const smoothLoft = loftSurfaceSheet({ id: 'sloft', sections: [[c1], [c2], [c3]], smooth: true }).brep;

  for (const d of [5, 4, 1, -1, -4, -5]) {
    const res = offsetSurfaceSheet({ id: `off_s_${d}`, brep: smoothLoft, faces: [smoothLoft.faces[0].name], distance: d });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `smoothLoft offset d=${d} strict failed: ${chk.issues.join('; ')}`);
    assert.ok(chk.maximumEdgeSurfaceGap < 1e-6, `expected exact iso boundary gap < 1e-6, got ${chk.maximumEdgeSurfaceGap}`);
    const mesh = tessellateBrep(res.brep);
    assert.ok(mesh.indices.length > 0, `smoothLoft offset d=${d} must tessellate`);
  }

  // Multi-face rect-to-circle-to-rect loft via CadPart (1, 4, 5 outward & -1 inward; -4/-5 correctly refuse OFFSET_FOLDS)
  const partLoft = evaluateCadPart(part([
    { id: 's1', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [-20, -15], max: [20, 15] },
    { id: 's2', kind: 'sketch', plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 18 },
    { id: 's3', kind: 'sketch', plane: { origin: [0, 0, 60], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [-12, -12], max: [12, 12] },
    { id: 'loft', kind: 'surface-loft', sections: ['s1', 's2', 's3'], smooth: true },
  ])).outputs[0].brep;
  const partFaces = partLoft.faces.map(f => f.name);
  for (const d of [5, 4, 1, -1]) {
    const res = offsetSurfaceSheet({ id: `off_p_${d}`, brep: partLoft, faces: partFaces, distance: d });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `partLoft offset d=${d} strict failed: ${chk.issues.join('; ')}`);
    assert.equal(res.brep.faces.length, 4);
    assert.ok(tessellateBrep(res.brep).indices.length > 0);
  }
  assert.throws(() => offsetSurfaceSheet({ id: 'off_fold', brep: partLoft, faces: partFaces, distance: -5 }), /OFFSET_FOLDS/);

  // Trimmed curved NURBS sheet (diagonal non-isoparametric trimmed edge -> higher-DOF refit path)
  const trimmed = trimSurfaceSheet({
    id: 'trim_diag',
    target: smoothLoft,
    tool: { kind: 'plane', origin: [0, 0, 25], normal: [0.6, 0, 0.8] },
    keep: 'positive',
  }).brep;
  const offTrim = offsetSurfaceSheet({ id: 'off_trim', brep: trimmed, faces: [trimmed.faces[0].name], distance: 3 });
  assert.equal(checkBrep(offTrim.brep, { strict: true }).valid, true);
  assert.ok(tessellateBrep(offTrim.brep).indices.length > 0);
});
