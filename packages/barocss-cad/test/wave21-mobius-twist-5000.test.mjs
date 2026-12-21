import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSketch3DArcCurve,
  buildTwistLawSweepSolid,
  checkBrep,
  evaluateCurve,
  curveDomain,
} from '../dist/index.js';

function makeClosedCircleSpine(id, radius = 25) {
  return buildSketch3DArcCurve({
    id,
    kind: 'arc',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    startPoint: [radius, 0, 0],
    sweepAngleDeg: 360,
  });
}

function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function minSpanMidpointDiagonal(brep, stationCount) {
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  let minDiag = Infinity;
  for (let i = 0; i < stationCount; i++) {
    const mids = [];
    for (let k = 0; k < 4; k++) {
      const edge = edgeById.get(`el_${i}_${k}`);
      assert.ok(edge, `Missing longitudinal edge el_${i}_${k}`);
      const [u0, u1] = curveDomain(edge.curve);
      mids.push(evaluateCurve(edge.curve, 0.5 * (u0 + u1)));
    }
    const d02 = dist3(mids[0], mids[2]);
    const d13 = dist3(mids[1], mids[3]);
    minDiag = Math.min(minDiag, d02, d13);
  }
  return minDiag;
}

test('closed-spine 180° Möbius twist on centered 8x2 rectangle passes strict checkBrep with zero snap-back pinch (#5000)', () => {
  const spine = makeClosedCircleSpine('mobius_circle_r25', 25);
  const stationCount = 48;
  const res = buildTwistLawSweepSolid({
    id: 'mobius_rect_180',
    spineCurve: spine,
    profile: { kind: 'rectangle', widthMM: 8, heightMM: 2 },
    twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: 180 },
    frameMode: 'rmf',
    stationCount,
    capped: true,
  });

  assert.equal(res.valid, true, `Expected strict valid Möbius B-Rep: ${JSON.stringify(res.checkReport)}`);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.totalTwistDeg, 180);

  // Diagonal of 8x2 rectangle is sqrt(64 + 4) ≈ 8.246 mm.
  // Every span midpoint (including closing span i = stationCount - 1) must stay >= 8.0 mm (no snap-back pinch).
  const minDiag = minSpanMidpointDiagonal(res.brep, stationCount);
  assert.ok(minDiag >= 8.0, `Expected constant cross-section diagonal >= 8.0 mm at every span midpoint, got ${minDiag}`);
});

test('closed-spine 90° twist on centered 6x6 square passes strict checkBrep with cyclic shift=1 (#5000)', () => {
  const spine = makeClosedCircleSpine('square_twist_r25', 25);
  const stationCount = 36;
  const res = buildTwistLawSweepSolid({
    id: 'closed_square_90',
    spineCurve: spine,
    profile: { kind: 'rectangle', widthMM: 6, heightMM: 6 },
    twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: 90 },
    frameMode: 'rmf',
    stationCount,
    capped: true,
  });

  assert.equal(res.valid, true, `Expected strict valid 90° closed square sweep: ${JSON.stringify(res.checkReport)}`);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.totalTwistDeg, 90);

  const minDiag = minSpanMidpointDiagonal(res.brep, stationCount);
  assert.ok(minDiag >= 8.0, `Expected 6x6 square diagonal >= 8.0 mm at every span midpoint, got ${minDiag}`);
});

test('closed-spine asymmetric profile with 180° twist refuses cleanly with INPUT error (#5000)', () => {
  const spine = makeClosedCircleSpine('asym_spine_r25', 25);
  assert.throws(
    () =>
      buildTwistLawSweepSolid({
        id: 'asym_tri_180',
        spineCurve: spine,
        profile: {
          kind: 'polygon',
          points: [
            [0, 0],
            [6, 0],
            [1, 4],
          ],
        },
        twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: 180 },
        stationCount: 24,
      }),
    /INVALID_INPUT|INPUT/,
  );
});

test('closed-spine sweep with startScale !== endScale refuses cleanly with INPUT error (#5000)', () => {
  const spine = makeClosedCircleSpine('scale_mismatch_r25', 25);
  assert.throws(
    () =>
      buildTwistLawSweepSolid({
        id: 'closed_scale_mismatch',
        spineCurve: spine,
        profile: { kind: 'rectangle', widthMM: 6, heightMM: 6 },
        twistLaw: { kind: 'constant', angleDeg: 0 },
        startScale: 1,
        endScale: 2,
        stationCount: 24,
      }),
    /INVALID_INPUT|INPUT/,
  );
});
