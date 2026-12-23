import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, CadPartError, massPropertiesOf, BrepError, brepMassProperties, booleanAnalytic } from '../dist/index.js';
import { sweepSolid } from '../dist/brep/sweep-solid.js';
import { trySmoothSweepSolid } from '../dist/features/smooth-sweep-solid.js';

const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const w = Math.SQRT1_2;
// A quarter circle of radius 20 about the origin in the XZ plane, from (20, 0, 0) up to (0, 0, 20).
const QUARTER = { degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[20, 0, 0], [20, 0, 20], [0, 0, 20]], weights: [1, w, 1] };
const LINE = { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 10]], weights: [1, 1] };

test('a circle swept along a quarter turn: a bent rod, its volume by Pappus (the area times the centre’s path)', () => {
  const part = evaluateCadPart(D([{ id: 's', kind: 'sketch', profile: 'circle', center: [50, 50], radius: 2 }, { id: 'w', kind: 'sweep-curve', sketch: 's', path: QUARTER }]));
  const o = part.outputs[0]; assert.deepEqual(checkBrep(o.brep).issues, []);
  const v = massPropertiesOf(o).volume, want = Math.PI * 4 * (Math.PI / 2 * 20);
  assert.ok(Math.abs(v - want) / want < 0.01, `${v} vs ${want}`);
  // It starts on the path's start, square to it: the start cap lies in the plane z = 0 round (20, 0).
  const box = o.brep.vertices.reduce((b, x) => ({ min: b.min.map((m, k) => Math.min(m, x.point[k])), max: b.max.map((m, k) => Math.max(m, x.point[k])) }), { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
  assert.ok(Math.abs(box.min[2]) < 1e-9 && Math.abs(box.max[0] - 22) < 0.01 && Math.abs(box.max[2] - 22) < 0.01, JSON.stringify(box));
});

test('a ring swept straight is a tube: its hole runs through; a closed path produces a hollow torus and a bad curve is refused', () => {
  const ring = { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2, holes: [[{ kind: 'arc', start: [1, 0], center: [0, 0], direction: 'ccw' }]] };
  const tube = evaluateCadPart(D([ring, { id: 'w', kind: 'sweep-curve', sketch: 's', path: LINE }])).outputs[0];
  const v = massPropertiesOf(tube).volume, want = Math.PI * 3 * 10;
  assert.ok(Math.abs(v - want) / want < 0.02, `${v} vs ${want}`);
  const closed = { degree: 2, knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4], controlPoints: [[10, 0, 0], [10, 10, 0], [0, 10, 0], [-10, 10, 0], [-10, 0, 0], [-10, -10, 0], [0, -10, 0], [10, -10, 0], [10, 0, 0]], weights: [1, w, 1, w, 1, w, 1, w, 1] };
  const closedRing = evaluateCadPart(D([ring, { id: 'w', kind: 'sweep-curve', sketch: 's', path: closed }])).outputs[0];
  assert.equal(closedRing.representation, 'curved');
  assert.equal(checkBrep(closedRing.brep, { strict: true }).valid, true);
  const vClosed = massPropertiesOf(closedRing).volume, wantClosed = Math.PI * 3 * (2 * Math.PI * 10);
  assert.ok(Math.abs(vClosed - wantClosed) / wantClosed < 1e-4, `${vClosed} vs ${wantClosed}`);
  assert.throws(() => evaluateCadPart(D([ring, { id: 'w', kind: 'sweep-curve', sketch: 's', path: { degree: 1, knots: [0, 1], controlPoints: [[0, 0, 0]], weights: [1] } }])), e => e instanceof CadPartError && e.code === 'INPUT');
});

test('a tight bend whose profile exceeds the path radius of curvature is refused instead of folding through itself', () => {
  // Circle radius 25 > arc radius 20 -> inner wall folds backward
  const bigCircle = { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 25 };
  assert.throws(
    () => evaluateCadPart(D([bigCircle, { id: 'w', kind: 'sweep-curve', sketch: 's', path: QUARTER }])),
    e => e instanceof CadPartError && e.code === 'GEOMETRY' && /bends too tightly/i.test(e.message),
  );
  // Rectangle 50x50 (half-diagonal ~35 > 20) along QUARTER arc is also refused
  const bigRect = { id: 'r', kind: 'sketch', profile: 'rectangle', min: [-25, -25], max: [25, 25] };
  assert.throws(
    () => evaluateCadPart(D([bigRect, { id: 'w', kind: 'sweep-curve', sketch: 'r', path: QUARTER }])),
    e => e instanceof CadPartError && e.code === 'GEOMETRY' && /bends too tightly/i.test(e.message),
  );
});

test('#5094: sweepSolid and trySmoothSweepSolid derive deterministic orthonormal frames when xAxis/yAxis are omitted', () => {
  const sq = [[-2, -2], [2, -2], [2, 2], [-2, 2]];
  const zLine = { id: 'z_line', kind: 'curve', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 25]], weights: [1, 1] };
  const xLine = { id: 'x_line', kind: 'curve', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [30, 0, 0]], weights: [1, 1] };
  const lCornerPath = { id: 'l_path', kind: 'curve', degree: 1, knots: [0, 0, 0.5, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 20], [20, 0, 20]], weights: [1, 1, 1] };

  for (const [path, expectedVol] of [[zLine, 16 * 25], [xLine, 16 * 30]]) {
    const swept = sweepSolid({ id: 'sw_no_axes', outer: sq, path });
    assert.equal(checkBrep(swept).valid, true);
    const vol = brepMassProperties(swept, 1).volume;
    assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-3, `expected ${expectedVol}, got ${vol}`);
  }

  const cornerSwept = sweepSolid({ id: 'sw_corner_no_axes', outer: sq, path: lCornerPath });
  assert.equal(checkBrep(cornerSwept).valid, true);
  assert.ok(brepMassProperties(cornerSwept, 1).volume > 500);

  const quarterArc = { id: 'q_arc', kind: 'curve', degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[20, 0, 0], [20, 0, 20], [0, 0, 20]], weights: [1, w, 1] };
  const smoothProfile = [
    { kind: 'line', start: [-1.5, -1.5] },
    { kind: 'line', start: [1.5, -1.5] },
    { kind: 'line', start: [1.5, 1.5] },
    { kind: 'line', start: [-1.5, 1.5] },
  ];
  const smoothBrep = trySmoothSweepSolid({ id: 'sm_no_axes', outer: smoothProfile, path: quarterArc });
  assert.ok(smoothBrep, 'trySmoothSweepSolid should succeed when xAxis/yAxis are omitted');
  assert.equal(checkBrep(smoothBrep, { strict: true }).valid, true);

  assert.throws(
    () => sweepSolid({ outer: sq, path: zLine, xAxis: [NaN, 0, 0] }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => sweepSolid({ outer: sq, path: null }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});

test('#5093: sequential union of 4 curved hollow sweepSolid runners stays strictly manifold without degenerate 1-use STITCH_OPEN_EDGE', () => {
  const circlePts = (r, n = 12) => Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  const makeRunner = (sx, i) => sweepSolid({
    outer: circlePts(9, 12),
    holes: [circlePts(6.5, 12)],
    path: {
      kind: 'curve',
      id: `run_p${i}`,
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [
        [sx, 0, 4],
        [sx * 0.85, 0, 26],
        [sx * 0.3, 0, 44],
        [sx * 0.12, 0, 62],
      ],
      weights: [1, 1, 1, 1],
    },
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
    id: `run_${i}`,
  });

  const runners = [-45, -15, 15, 45].map((sx, i) => makeRunner(sx, i));
  const singleVols = runners.map(r => brepMassProperties(r, 1).volume);
  const sumVol = singleVols.reduce((a, b) => a + b, 0);
  let merged = runners[0];
  for (let i = 1; i < runners.length; i++) {
    merged = booleanAnalytic(merged, runners[i], 'union', { id: `run_u${i}` });
    const chk = checkBrep(merged, { strict: true });
    assert.equal(chk.valid, true, `#5093 union ${i} strict check failed: ${chk.issues.join('; ')}`);
    assert.equal(chk.counts.bodies, 1, `#5093 union ${i} bodies`);
    assert.ok(chk.counts.shells >= 1, `#5093 union ${i} shells`);
  }
  const finalVol = brepMassProperties(merged, 1).volume;
  assert.ok(finalVol > Math.max(...singleVols) && finalVol < sumVol, `#5093 merged volume ${finalVol} out of bounds (${Math.max(...singleVols)}..${sumVol})`);
});
