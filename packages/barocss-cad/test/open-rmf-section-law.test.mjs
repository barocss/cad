import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  exportStep,
  loadCadPart,
  massPropertiesOf,
  saveCadPart,
} from '../dist/index.js';

// Nonplanar open degree-3 cubic NURBS rail (smooth S-curve climbing in X, Y, Z).
const openCubicRail = {
  degree: 3,
  knots: [0, 0, 0, 0, 1, 1, 1, 1],
  controlPoints: [
    [0, 0, 0],
    [30, 0, 10],
    [60, 28, 35],
    [90, 28, 60],
  ],
  weights: [1, 1, 1, 1],
};

function openSweepDoc(sectionLaw, half = 3) {
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sec',
        kind: 'sketch',
        profile: 'rectangle',
        min: [-half, -half],
        max: [half, half],
        plane: { origin: [0, 0, 0], normal: [30, 0, 10], xAxis: [0, 1, 0] },
      },
      {
        id: 'sw',
        kind: 'sweep-curve',
        sketch: 'sec',
        mode: 'exact',
        path: openCubicRail,
        ...(sectionLaw ? { sectionLaw } : {}),
      },
    ],
  };
}

test('open 3D cubic NURBS sweep supports smooth twist and taper sectionLaw with strict B-rep & STEP export', () => {
  const baseline = evaluateCadPart(openSweepDoc(undefined)).outputs[0];
  const baseVol = massPropertiesOf(baseline, 1).volume;

  const twistedTapered = evaluateCadPart(openSweepDoc({ twist: 45, scale: 0.7 }));
  const out = twistedTapered.outputs[0];
  const check = checkBrep(out.brep, { strict: true });
  assert.ok(check.valid, check.issues.join(', '));
  assert.equal(check.topology[0]?.genus, 0);
  assert.ok(out.sweepFit.sampledDeviationMM <= out.sweepFit.fitTargetMM);

  // Taper to 0.7 linearly: integral of (1 - 0.3u)^2 from 0 to 1 is (1 + 0.7 + 0.49)/3 = 0.73.
  const taperedVol = massPropertiesOf(out, 1).volume;
  const ratio = taperedVol / baseVol;
  assert.ok(ratio > 0.68 && ratio < 0.78, `expected tapered volume ratio ~0.73, got ${ratio}`);

  // Opposite twist + flare (scale > 1) also builds strict native B-rep and exports to STEP.
  const flared = evaluateCadPart(openSweepDoc({ twist: -30, scale: 1.25 })).outputs[0];
  const flaredCheck = checkBrep(flared.brep, { strict: true });
  assert.ok(flaredCheck.valid, flaredCheck.issues.join(', '));
  assert.ok(massPropertiesOf(flared, 1).volume > baseVol * 1.15);

  const step = exportStep(out.brep, { name: 'open-twisted-sweep' });
  assert.ok(step.includes('ISO-10303-21;') && step.includes('ADVANCED_BREP_SHAPE_REPRESENTATION'));

  // Serialization round-trip preserves sectionLaw and exact B-rep.
  const reopened = loadCadPart(saveCadPart(twistedTapered));
  assert.deepEqual(reopened.document.features[1].sectionLaw, { twist: 45, scale: 0.7 });
  assert.deepEqual(reopened.outputs[0].brep, out.brep);
});

test('open 3D cubic NURBS sweep refuses invalid or clearance-violating sectionLaw', () => {
  for (const law of [{ twist: 181, scale: 1 }, { twist: -181, scale: 1 }, { twist: 0, scale: 0 }, { twist: 0, scale: -1 }]) {
    assert.throws(() => evaluateCadPart(openSweepDoc(law)), err => err.code === 'SWEEP_SECTION_LAW');
  }
  assert.throws(
    () => evaluateCadPart(openSweepDoc({ twist: 0, scale: 50 })),
    err => err.code === 'OPEN_SWEEP_CLEARANCE',
  );
});

test('straight vertical rail (L=35mm, k=0) with Twist=180 deg and Scale=2.0x..3.0x succeeds with exact frustum volume (#5301)', () => {
  const straightRail = {
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [0, 0, 35 / 3],
      [0, 0, (2 * 35) / 3],
      [0, 0, 35],
    ],
    weights: [1, 1, 1, 1],
  };
  const makeDoc = (twist, scale, rail = straightRail, plane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }) => ({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sec', kind: 'sketch', profile: 'rectangle', min: [-4, -4], max: [4, 4], plane },
      { id: 'sw', kind: 'sweep-curve', sketch: 'sec', mode: 'exact', path: rail, sectionLaw: { twist, scale } },
    ],
  });

  // Exact frustum volume of 8x8 square scaling linearly from 1 to s over L = 35 mm:
  // V = L * A0 * (1 + s + s^2) / 3, where A0 = 64 mm^2.
  for (const [twist, scale] of [[180, 2.0], [180, 3.0], [-180, 2.0]]) {
    const out = evaluateCadPart(makeDoc(twist, scale)).outputs[0];
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `twist=${twist}, scale=${scale} strict check failed: ${chk.issues.join('; ')}`);
    assert.equal(out.brep.bodies[0].kind, 'solid');
    assert.equal(out.brep.shells[0].closed, true);
    const expectedVol = (35 * 64 * (1 + scale + scale * scale)) / 3;
    const actualVol = massPropertiesOf(out, 1).volume;
    assert.ok(
      Math.abs(actualVol - expectedVol) / expectedVol < 2e-3,
      `twist=${twist}, scale=${scale}: expected frustum vol=${expectedVol.toFixed(2)}, got ${actualVol.toFixed(2)}`,
    );
  }

  // Tilted off-origin straight rail (Pillar 2: skew normal [-0.8, 0, 0.6], origin != [0,0,0])
  const p0 = [12, -7, 5];
  const dir = [-0.8, 0, 0.6];
  const ptAt = (f) => [p0[0] + dir[0] * 35 * f, p0[1] + dir[1] * 35 * f, p0[2] + dir[2] * 35 * f];
  const tiltedRail = {
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [ptAt(0), ptAt(1 / 3), ptAt(2 / 3), ptAt(1)],
    weights: [1, 1, 1, 1],
  };
  const tiltedOut = evaluateCadPart(
    makeDoc(180, 2.0, tiltedRail, { origin: p0, normal: dir, xAxis: [0, 1, 0] }),
  ).outputs[0];
  assert.equal(checkBrep(tiltedOut.brep, { strict: true }).valid, true);
  const tiltedExpected = (35 * 64 * (1 + 2 + 4)) / 3;
  assert.ok(Math.abs(massPropertiesOf(tiltedOut, 1).volume - tiltedExpected) / tiltedExpected < 2e-3);
});

test('#5423: open degree-2 quadratic 3D spline and 3-span C1 triple-knot cubic 3D spline support Twist=180 deg and Scale=0.5x', () => {
  // 1. 3-point degree-2 quadratic NURBS rail (elevated exactly to degree 3).
  const deg2Doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sec', kind: 'sketch', profile: 'rectangle', min: [-1, -1], max: [1, 1] },
      {
        id: 'sw',
        kind: 'sweep-curve',
        sketch: 'sec',
        mode: 'exact',
        path: { degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [18, 12, 15], [36, 2, 35]], weights: [1, 1, 1] },
        sectionLaw: { twist: 180, scale: 0.5 },
      },
    ],
  };
  const deg2Out = evaluateCadPart(deg2Doc).outputs[0];
  assert.equal(checkBrep(deg2Out.brep, { strict: true }).valid, true);
  const deg2Vol = massPropertiesOf(deg2Out, 1).volume;
  assert.ok(deg2Vol > 100 && deg2Vol < 140, `expected deg2 swept volume ~120, got ${deg2Vol}`);

  // 2. 4-point 3-span nonplanar C1 triple-knot cubic 3D spline with Twist=180 deg and Scale=0.5x.
  const cubic3SpanDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sec', kind: 'sketch', profile: 'rectangle', min: [-1, -1], max: [1, 1] },
      {
        id: 'sw',
        kind: 'sweep-curve',
        sketch: 'sec',
        mode: 'exact',
        path: {
          degree: 3,
          knots: [0, 0, 0, 0, 1 / 3, 1 / 3, 1 / 3, 2 / 3, 2 / 3, 2 / 3, 1, 1, 1, 1],
          controlPoints: [
            [0, 0, 0], [7, 3, 4], [13, 12, 8],
            [20, 10, 12], [27, 8, 16], [35, -6, 25],
            [42, -4, 28], [49, -2, 31], [57, 8, 24],
            [64, 12, 20],
          ],
          weights: Array(10).fill(1),
        },
        sectionLaw: { twist: 180, scale: 0.5 },
      },
    ],
  };
  const cubic3Out = evaluateCadPart(cubic3SpanDoc).outputs[0];
  assert.equal(checkBrep(cubic3Out.brep, { strict: true }).valid, true);
  const cubic3Vol = massPropertiesOf(cubic3Out, 1).volume;
  assert.ok(cubic3Vol > 170 && cubic3Vol < 230, `expected 3-span cubic swept volume ~198.5, got ${cubic3Vol}`);
});

test('section-law open RMF sweep supports general simple closed line/arc profiles (non-square rect, circle, L/U, CW, slender 10:1, curved rail, negative refusals)', () => {
  const makeStraight = (lengthMM, origin = [0, 0, 0], dir = [0, 0, 1]) => {
    const pAt = (f) => [origin[0] + dir[0] * lengthMM * f, origin[1] + dir[1] * lengthMM * f, origin[2] + dir[2] * lengthMM * f];
    return { degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [pAt(0), pAt(1 / 3), pAt(2 / 3), pAt(1)], weights: [1, 1, 1, 1] };
  };
  const polySegs = (pts) => pts.map(([x, y]) => ({ kind: 'line', start: [x, y] }));
  const evalSegs = (segments, path, sectionLaw, extra = {}) => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sec', kind: 'sketch', profile: 'loop', segments, ...extra.sketch },
      { id: 'sw', kind: 'sweep-curve', sketch: 'sec', mode: 'exact', path, sectionLaw },
    ],
  }).outputs[0];

  const frustumVol = (area0, lengthMM, s) => (lengthMM * area0 * (1 + s + s * s)) / 3;
  const assertClosedForm = (label, segments, area0, lengthMM, law, extra = {}) => {
    const out = evalSegs(segments, extra.path ?? makeStraight(lengthMM), law, extra);
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `${label}: ${chk.issues.join('; ')}`);
    assert.equal(chk.topology[0]?.genus, 0, `${label} genus`);
    assert.ok(out.sweepFit.sampledDeviationMM <= out.sweepFit.fitTargetMM, `${label} fit`);
    const vol = massPropertiesOf(out, 1).volume;
    const expected = frustumVol(area0, lengthMM, law.scale);
    assert.ok(Math.abs(vol - expected) / expected < 1e-4, `${label} vol=${vol} vs expected=${expected}`);
    // Verify signed outward face normals on both start (-dir) and end (+dir) caps.
    const dir = extra.dir ?? [0, 0, 1];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const startCap = out.brep.faces.find((f) => f.name.endsWith('.start'));
    const endCap = out.brep.faces.find((f) => f.name.endsWith('.end'));
    assert.ok(startCap && endCap, `${label} caps missing`);
    // Plane bilinear cap normal checks via sense-adjusted surface partial cross product at (0.5, 0.5).
    const capNormal = (face) => {
      const s = face.surface;
      const [[p00, p01], [p10]] = s.controlPoints;
      const u = [p10[0] - p00[0], p10[1] - p00[1], p10[2] - p00[2]];
      const v = [p01[0] - p00[0], p01[1] - p00[1], p01[2] - p00[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const m = Math.hypot(...n) || 1;
      const sg = face.sense === 'reversed' ? -1 : 1;
      return [(sg * n[0]) / m, (sg * n[1]) / m, (sg * n[2]) / m];
    };
    assert.ok(dot(capNormal(startCap), [-dir[0], -dir[1], -dir[2]]) >= 1 - 1e-6, `${label} start cap normal inverted`);
    assert.ok(dot(capNormal(endCap), dir) >= 1 - 1e-6, `${label} end cap normal inverted`);
    return out;
  };

  // Non-square rect (CCW & CW) + negative twist + flare + tilted off-origin rail
  const rectCcw = polySegs([[-8, -5], [8, -5], [8, 5], [-8, 5]]);
  const rectCw = polySegs([[-8, 5], [8, 5], [8, -5], [-8, -5]]);
  assertClosedForm('rect_twist_scale', rectCcw, 160, 60, { twist: 90, scale: 0.6 });
  assertClosedForm('rect_cw_neg_flare', rectCw, 160, 60, { twist: -90, scale: 1.4 });
  const tiltDir = [-0.8, 0, 0.6];
  const tiltOrigin = [12, -7, 5];
  assertClosedForm('rect_tilted', rectCcw, 160, 60, { twist: 90, scale: 0.6 }, {
    path: makeStraight(60, tiltOrigin, tiltDir),
    dir: tiltDir,
    sketch: { plane: { origin: tiltOrigin, normal: tiltDir, xAxis: [0, 1, 0] } },
  });

  // Full circle (1-arc CCW & CW with single sideTag) & explicit 2-semicircle circle
  const circle1Ccw = [{ kind: 'arc', start: [8, 0], center: [0, 0], direction: 'ccw' }];
  const circle1Cw = [{ kind: 'arc', start: [8, 0], center: [0, 0], direction: 'cw' }];
  const circle2 = [
    { kind: 'arc', start: [8, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-8, 0], center: [0, 0], direction: 'ccw' },
  ];
  assertClosedForm('circle1_ccw', circle1Ccw, Math.PI * 64, 60, { twist: 90, scale: 0.6 }, { sketch: { sideTags: { outer: ['rim'] } } });
  assertClosedForm('circle1_cw', circle1Cw, Math.PI * 64, 60, { twist: -90, scale: 0.6 });
  assertClosedForm('circle2', circle2, Math.PI * 64, 60, { twist: 90, scale: 0.6 });

  // Non-convex L-shape (centroid outside), CW L-shape, non-star U-shape (8 sides), slender 10:1 rect
  const lCcw = polySegs([[-8, -8], [8, -8], [8, -2], [-2, -2], [-2, 8], [-8, 8]]);
  const lCw = polySegs([[-8, 8], [-2, 8], [-2, -2], [8, -2], [8, -8], [-8, -8]]);
  const uShape = polySegs([[-10, -8], [10, -8], [10, 8], [6, 8], [6, -4], [-6, -4], [-6, 8], [-10, 8]]);
  const slender = polySegs([[-25, -2.5], [25, -2.5], [25, 2.5], [-25, 2.5]]);
  assertClosedForm('lshape_ccw', lCcw, 156, 60, { twist: 90, scale: 0.6 });
  assertClosedForm('lshape_cw', lCw, 156, 60, { twist: 90, scale: 0.6 });
  assertClosedForm('ushape', uShape, 176, 60, { twist: 45, scale: 0.8 });
  assertClosedForm('slender_10_1', slender, 250, 120, { twist: 90, scale: 0.6 });

  // Curved 3D cubic rail with non-square rect, 2-vertex full circle (exercises endVertices.length >= 2 join!), and slot
  const curvedCircle = evalSegs(circle1Ccw, openCubicRail, { twist: 90, scale: 0.7 }, {
    sketch: { plane: { origin: [0, 0, 0], normal: [30, 0, 10], xAxis: [0, 1, 0] } },
  });
  assert.equal(checkBrep(curvedCircle.brep, { strict: true }).valid, true);
  // Multi-span curved 3D rail with 1-arc circle (split solid join with 2 vertices at interior knot)
  const multiSpanRail = {
    degree: 3,
    knots: [0, 0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [15, 0, 8], [30, 10, 16], [45, 15, 25], [60, 20, 34], [75, 15, 45], [90, 10, 55]],
    weights: Array(7).fill(1),
  };
  const multiSpanCircle = evalSegs(
    [{ kind: 'arc', start: [4, 0], center: [0, 0], direction: 'ccw' }],
    multiSpanRail,
    { twist: 90, scale: 0.7 },
    { sketch: { plane: { origin: [0, 0, 0], normal: [15, 0, 8], xAxis: [0, 1, 0] } } },
  );
  assert.equal(checkBrep(multiSpanCircle.brep, { strict: true }).valid, true);
  assert.ok(massPropertiesOf(multiSpanCircle, 1).volume > 3000);

  // 12-side contoured line+arc profile (previously refused at > 8 sides) sweeps cleanly along a 3D cubic rail
  const contoured12 = [];
  const octR = 6;
  const chamferAng = Math.PI / 6; // 6 straight + 6 arc = 12 sides
  for (let i = 0; i < 6; i++) {
    const a0 = (2 * Math.PI * i) / 6;
    const a1 = a0 + chamferAng;
    contoured12.push(
      { kind: 'line', start: [octR * Math.cos(a0), octR * Math.sin(a0)] },
      { kind: 'arc', start: [octR * Math.cos(a1), octR * Math.sin(a1)], center: [0, 0], direction: 'ccw' },
    );
  }
  const swept12 = evalSegs(contoured12, openCubicRail, { twist: 30, scale: 0.85 }, {
    sketch: { plane: { origin: [0, 0, 0], normal: [30, 0, 10], xAxis: [0, 1, 0] } },
  });
  assert.equal(checkBrep(swept12.brep, { strict: true }).valid, true);
  assert.equal(swept12.brep.faces.length, 14, 'expected 12 side faces + 2 end caps');

  // Negative refusals: > 64 sides, self-intersecting bowtie, degenerate zero-radius arc, holes
  const sixtyFiveSides = polySegs(Array.from({ length: 65 }, (_, i) => [5 * Math.cos((2 * Math.PI * i) / 65), 5 * Math.sin((2 * Math.PI * i) / 65)]));
  const bowtie = polySegs([[-5, -5], [5, 5], [5, -5], [-5, 5]]);
  assert.throws(() => evalSegs(sixtyFiveSides, makeStraight(40), { twist: 45, scale: 0.8 }), (e) => e.code === 'OPEN_SWEEP_PROFILE');
  assert.throws(() => evalSegs(bowtie, makeStraight(40), { twist: 45, scale: 0.8 }), (e) => e.code === 'OPEN_SWEEP_PROFILE');
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sec', kind: 'sketch', profile: 'loop', segments: rectCcw, holes: [polySegs([[-2, -2], [2, -2], [2, 2], [-2, 2]])] },
      { id: 'sw', kind: 'sweep-curve', sketch: 'sec', mode: 'exact', path: makeStraight(40), sectionLaw: { twist: 45, scale: 0.8 } },
    ],
  }), (e) => e.code === 'OPEN_SWEEP_PROFILE');
});
