import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepEnclosingBounds,
  curveBounds,
  evaluateCurve,
  evaluateSurface,
  surfaceBounds,
  surfacePatch,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { extrudeProfileWithHoles } from '../dist/brep/index.js';

function assertEnclosesSamples(curve, bounds, numSamples = 10000, tol = 0) {
  const t0 = curve.knots[curve.degree];
  const t1 = curve.knots[curve.knots.length - curve.degree - 1];
  for (let i = 0; i <= numSamples; i++) {
    const t = t0 + ((t1 - t0) * i) / numSamples;
    const p = evaluateCurve(curve, t);
    for (let k = 0; k < 3; k++) {
      assert.ok(bounds.min[k] <= p[k] + tol, `min[${k}]=${bounds.min[k]} should enclose sample[${k}]=${p[k]} at t=${t}`);
      assert.ok(bounds.max[k] >= p[k] - tol, `max[${k}]=${bounds.max[k]} should enclose sample[${k}]=${p[k]} at t=${t}`);
    }
  }
}

function rationalArcQuarter(radius = 10) {
  const w = Math.SQRT1_2;
  return {
    kind: 'curve',
    id: 'arc-q1',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[radius, 0, 0], [radius, radius, 0], [0, radius, 0]],
    weights: [1, w, 1],
  };
}

function fullCircleNurbs(center = [0, 0, 0], radius = 10, angleOffset = 0) {
  const pts = [];
  const weights = [];
  const half = Math.PI / 4;
  const wMid = Math.cos(half);
  const wOuter = 1 / wMid;
  for (let q = 0; q < 4; q++) {
    const a0 = angleOffset + q * (Math.PI / 2);
    const a2 = angleOffset + (q + 1) * (Math.PI / 2);
    const am = 0.5 * (a0 + a2);
    if (q === 0) {
      pts.push([center[0] + radius * Math.cos(a0), center[1] + radius * Math.sin(a0), center[2]]);
      weights.push(1);
    }
    pts.push([center[0] + radius * wOuter * Math.cos(am), center[1] + radius * wOuter * Math.sin(am), center[2]]);
    weights.push(wMid);
    pts.push([center[0] + radius * Math.cos(a2), center[1] + radius * Math.sin(a2), center[2]]);
    weights.push(1);
  }
  return {
    kind: 'curve',
    id: 'circle',
    degree: 2,
    knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    controlPoints: pts,
    weights,
  };
}

test('curveBounds computes exact quadratic Bezier apex for #1290', () => {
  const curve = {
    kind: 'curve',
    id: 'a',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0, 0], [10, 15, 0], [20, 0, 0]],
    weights: [1, 1, 1],
  };
  const b = curveBounds(curve);
  assert.deepEqual(b.min, [0, 0, 0]);
  assert.deepEqual(b.max, [20, 7.5, 0]);
  assertEnclosesSamples(curve, b);
});

test('curveBounds handles large far-from-origin coordinates without cancellation drift', () => {
  const ox = 5e5, oy = -5e5, oz = 2.5e5;
  const curve = {
    kind: 'curve',
    id: 'shifted',
    degree: 2,
    knots: [2, 2, 2, 6, 6, 6],
    controlPoints: [[ox, oy, oz], [ox + 10, oy + 15, oz], [ox + 20, oy, oz]],
    weights: [1, 1, 1],
  };
  const b = curveBounds(curve);
  assert.ok(Math.abs(b.max[1] - (oy + 7.5)) <= 1e-9);
  assertEnclosesSamples(curve, b, 2000, 1e-12);
});

test('curveBounds handles cubic S-curve, rational quadratic circular arcs, and multi-span weighted NURBS', () => {
  const sCurve = {
    kind: 'curve',
    id: 's',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [0, 20, 0], [20, -10, 0], [20, 0, 0]],
    weights: [1, 1, 1, 1],
  };
  const bs = curveBounds(sCurve);
  assertEnclosesSamples(sCurve, bs, 20000);
  // Ensure tight against control-hull (maxY < 20, minY > -10) while enclosing exact analytical peak/trough.
  assert.ok(bs.max[1] < 10 && bs.max[1] > 4);
  assert.ok(bs.min[1] < -0.5 && bs.min[1] > -5);

  // Tilted 37-degree rotated full circle (extrema occur strictly inside spans, not on knots).
  const circle = fullCircleNurbs([5, -3, 2], 12, 0.6435011);
  const bc = curveBounds(circle);
  assert.ok(Math.abs(bc.min[0] - (5 - 12)) < 1e-11);
  assert.ok(Math.abs(bc.max[0] - (5 + 12)) < 1e-11);
  assert.ok(Math.abs(bc.min[1] - (-3 - 12)) < 1e-11);
  assert.ok(Math.abs(bc.max[1] - (-3 + 12)) < 1e-11);
  assert.ok(Math.abs(bc.min[2] - 2) < 1e-12 && Math.abs(bc.max[2] - 2) < 1e-12);
  assertEnclosesSamples(circle, bc, 20000, 1e-13);

  // Multi-span rational cubic NURBS with sharp internal peak driven by heterogeneous weights.
  const weightedCubic = {
    kind: 'curve',
    id: 'w-cubic',
    degree: 3,
    knots: [0, 0, 0, 0, 0.4, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [4, 24, 2], [10, -8, -4], [16, 18, 6], [20, 0, 0]],
    weights: [1, 5, 0.4, 3.5, 1],
  };
  const bw = curveBounds(weightedCubic);
  assertEnclosesSamples(weightedCubic, bw, 30000, 1e-12);
  let sampleMaxY = -Infinity;
  let sampleMaxT = 0;
  for (let i = 0; i <= 10000; i++) {
    const t = i / 10000;
    const y = evaluateCurve(weightedCubic, t)[1];
    if (y > sampleMaxY) { sampleMaxY = y; sampleMaxT = t; }
  }
  let refinedMaxY = sampleMaxY;
  for (let i = -1000; i <= 1000; i++) {
    const t = Math.max(0, Math.min(1, sampleMaxT + i * 1e-7));
    refinedMaxY = Math.max(refinedMaxY, evaluateCurve(weightedCubic, t)[1]);
  }
  assert.ok(bw.max[1] >= refinedMaxY - 1e-13 && Math.abs(bw.max[1] - refinedMaxY) < 1e-10);

  // Quarter circular arc extrema sit at endpoints.
  const qArc = rationalArcQuarter(10);
  const bq = curveBounds(qArc);
  assert.ok(Math.abs(bq.min[0]) < 1e-12 && Math.abs(bq.max[0] - 10) < 1e-12);
  assert.ok(Math.abs(bq.min[1]) < 1e-12 && Math.abs(bq.max[1] - 10) < 1e-12);
});

test('surfaceBounds tightly encloses interior peaks of freeform NURBS patches', () => {
  // Bicubic tent/bump patch whose exact max Z is 9/16 * 16 = 9 (strictly less than control pole z = 16).
  const pts = [];
  const ws = [];
  const xs = [0, 10 / 3, 20 / 3, 10];
  const ys = [0, 10 / 3, 20 / 3, 10];
  for (let i = 0; i < 4; i++) {
    const row = [];
    const wRow = [];
    for (let j = 0; j < 4; j++) {
      const interior = i > 0 && i < 3 && j > 0 && j < 3;
      row.push([xs[i], ys[j], interior ? 16 : 0]);
      wRow.push(1);
    }
    pts.push(row);
    ws.push(wRow);
  }
  const bump = {
    kind: 'surface',
    id: 'bump',
    degreeU: 3,
    degreeV: 3,
    knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: pts,
    weights: ws,
  };
  const b = surfaceBounds(bump);
  assert.ok(Math.abs(b.min[0]) < 1e-12 && Math.abs(b.max[0] - 10) < 1e-12);
  assert.ok(Math.abs(b.min[1]) < 1e-12 && Math.abs(b.max[1] - 10) < 1e-12);
  assert.ok(Math.abs(b.min[2]) < 1e-12);
  assert.ok(b.max[2] >= 9 - 1e-12, `expected zMax >= 9, got ${b.max[2]}`);
  assert.ok(b.max[2] < 9 + 1e-9, `expected tight zMax ~ 9 without control-hull inflation to 16, got ${b.max[2]}`);

  for (let iu = 0; iu <= 40; iu++) {
    for (let iv = 0; iv <= 40; iv++) {
      const p = evaluateSurface(bump, iu / 40, iv / 40);
      assert.ok(b.max[2] >= p[2] - 1e-12);
    }
  }
});

test('brepEnclosingBounds encloses #1290 planar quadratic patch without mesh undershoot or padded-plane inflation', () => {
  const quad = {
    kind: 'curve',
    id: 'a',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0, 0], [10, 15, 0], [20, 0, 0]],
    weights: [1, 1, 1],
  };
  const closing = {
    kind: 'curve',
    id: 'b',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[20, 0, 0], [0, 0, 0]],
    weights: [1, 1],
  };
  const patched = surfacePatch({ curves: [quad, closing], id: 'patch-1290' });
  const bounds = brepEnclosingBounds(patched.brep);
  assert.deepEqual(bounds.min, [0, 0, 0]);
  assert.deepEqual(bounds.max, [20, 7.5, 0]);

  // Confirm chordal tessellation alone underestimated 7.5 while brepEnclosingBounds catches it.
  const mesh = tessellateBrep(patched.brep, { segmentsPerQuarter: 8 });
  let meshMaxY = -Infinity;
  for (let i = 1; i < mesh.positions.length; i += 3) meshMaxY = Math.max(meshMaxY, mesh.positions[i]);
  assert.ok(meshMaxY < 7.5, `expected coarse tessellation maxY < 7.5, got ${meshMaxY}`);
});

test('brepEnclosingBounds keeps rectangular patch exact and encloses cylinders and curved 3D patches', () => {
  const rect = surfacePatch({
    curves: [
      { kind: 'curve', id: 'e0', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [30, 0, 0]], weights: [1, 1] },
      { kind: 'curve', id: 'e1', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[30, 0, 0], [30, 20, 0]], weights: [1, 1] },
      { kind: 'curve', id: 'e2', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[30, 20, 0], [0, 20, 0]], weights: [1, 1] },
      { kind: 'curve', id: 'e3', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 20, 0], [0, 0, 0]], weights: [1, 1] },
    ],
    id: 'rect-patch',
  });
  const rectBounds = brepEnclosingBounds(rect.brep);
  assert.deepEqual(rectBounds.min, [0, 0, 0]);
  assert.deepEqual(rectBounds.max, [30, 20, 0]);

  // Extruded cylinder rotated by 37 degrees around X (axis-tilted curved rim + meridian).
  const cyl = extrudeProfileWithHoles({
    outer: [
      { kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [-10, 0], center: [0, 0], direction: 'ccw' },
    ],
    height: 20,
    from: 0,
  });
  const uprightBounds = brepEnclosingBounds(cyl);
  assert.ok(Math.abs(uprightBounds.min[0] + 10) < 1e-11);
  assert.ok(Math.abs(uprightBounds.max[0] - 10) < 1e-11);
  assert.ok(Math.abs(uprightBounds.min[1] + 10) < 1e-11);
  assert.ok(Math.abs(uprightBounds.max[1] - 10) < 1e-11);
  assert.ok(Math.abs(uprightBounds.min[2]) < 1e-12 && Math.abs(uprightBounds.max[2] - 20) < 1e-12);

  const th = 0.6435011;
  const c = Math.cos(th), s = Math.sin(th);
  const rotated = transformBrep(cyl, {
    matrix: [
      1, 0, 0,
      0, c, -s,
      0, s, c,
    ],
  });
  const rotBounds = brepEnclosingBounds(rotated);
  const minYExp = -10 * c - 20 * s;
  const maxYExp = 10 * c;
  const minZExp = -10 * s;
  const maxZExp = 10 * s + 20 * c;
  assert.ok(rotBounds.min[0] <= -10 + 1e-11 && Math.abs(rotBounds.min[0] + 10) < 1e-9);
  assert.ok(rotBounds.max[0] >= 10 - 1e-11 && Math.abs(rotBounds.max[0] - 10) < 1e-9);
  assert.ok(rotBounds.min[1] <= minYExp + 1e-11 && Math.abs(rotBounds.min[1] - minYExp) < 1e-9);
  assert.ok(rotBounds.max[1] >= maxYExp - 1e-11 && Math.abs(rotBounds.max[1] - maxYExp) < 1e-9);
  assert.ok(rotBounds.min[2] <= minZExp + 1e-11 && Math.abs(rotBounds.min[2] - minZExp) < 1e-9);
  assert.ok(rotBounds.max[2] >= maxZExp - 1e-11 && Math.abs(rotBounds.max[2] - maxZExp) < 1e-9);

  // Non-planar 3D surface patch bounded by curved arch edges.
  const archPatch = surfacePatch({
    curves: [
      { kind: 'curve', id: 'c0', degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [10, 0, 8], [20, 0, 0]], weights: [1, 1, 1] },
      { kind: 'curve', id: 'c1', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[20, 0, 0], [20, 20, 0]], weights: [1, 1] },
      { kind: 'curve', id: 'c2', degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[20, 20, 0], [10, 20, 8], [0, 20, 0]], weights: [1, 1, 1] },
      { kind: 'curve', id: 'c3', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 20, 0], [0, 0, 0]], weights: [1, 1] },
    ],
    id: 'arch-patch',
  });
  const archBounds = brepEnclosingBounds(archPatch.brep);
  assert.ok(archBounds.min[0] <= 0 && Math.abs(archBounds.min[0]) < 1e-11);
  assert.ok(archBounds.min[1] <= 0 && Math.abs(archBounds.min[1]) < 1e-11);
  assert.ok(archBounds.min[2] <= 0 && Math.abs(archBounds.min[2]) < 1e-5);
  assert.ok(archBounds.max[0] >= 20 && Math.abs(archBounds.max[0] - 20) < 1e-11);
  assert.ok(archBounds.max[1] >= 20 && Math.abs(archBounds.max[1] - 20) < 1e-11);
  assert.ok(archBounds.max[2] >= 4 && Math.abs(archBounds.max[2] - 4) < 1e-6);
});
