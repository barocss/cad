// Unit & integration tests for Plane Along Path (RMF frame orthogonality, arc-length <= 1e-4 mm,
// straight line, circular arc, S-curve spline inflection, 3D helix, B-rep edges, sketch/extrude/hole).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePlaneAlongPath,
  measureCurveArcLength,
  PlaneAlongPathError,
  evaluateCadPart,
  evaluateCurve,
  evaluateCurveD1,
  checkBrep,
  massPropertiesOf,
  faceGeometry,
  CadPartError,
} from '../dist/index.js';

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = a => Math.hypot(a[0], a[1], a[2]);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function assertOrthonormalRightHanded(frame, label = '') {
  const { normal, xAxis, yAxis } = frame;
  assert.ok(Math.abs(len(normal) - 1) <= 1e-11, `${label} |normal| = ${len(normal)}`);
  assert.ok(Math.abs(len(xAxis) - 1) <= 1e-11, `${label} |xAxis| = ${len(xAxis)}`);
  assert.ok(Math.abs(len(yAxis) - 1) <= 1e-11, `${label} |yAxis| = ${len(yAxis)}`);
  assert.ok(Math.abs(dot(normal, xAxis)) <= 1e-11, `${label} N.X = ${dot(normal, xAxis)}`);
  assert.ok(Math.abs(dot(normal, yAxis)) <= 1e-11, `${label} N.Y = ${dot(normal, yAxis)}`);
  assert.ok(Math.abs(dot(xAxis, yAxis)) <= 1e-11, `${label} X.Y = ${dot(xAxis, yAxis)}`);
  const handed = dot(cross(xAxis, yAxis), normal);
  assert.ok(Math.abs(handed - 1) <= 1e-11, `${label} (X x Y).N = ${handed}`);
}

/** Exact degree-2 rational circular arc in XY plane of radius R from 0 to pi/2 (or pi). */
function quarterArcCurve(R = 50, semicircle = false) {
  const w = Math.SQRT1_2;
  if (!semicircle) {
    return {
      kind: 'curve',
      id: 'arc_quarter',
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[R, 0, 0], [R, R, 0], [0, R, 0]],
      weights: [1, w, 1],
    };
  }
  return {
    kind: 'curve',
    id: 'arc_semi',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 2],
    controlPoints: [[R, 0, 0], [R, R, 0], [0, R, 0], [-R, R, 0], [-R, 0, 0]],
    weights: [1, w, 1, w, 1],
  };
}

/** Smooth cubic Bezier S-curve in XY with an exact inflection point at u = 0.5. */
function sCurveCubic() {
  return {
    kind: 'curve',
    id: 's_curve',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [20, 40, 0],
      [60, -40, 0],
      [80, 0, 0],
    ],
    weights: [1, 1, 1, 1],
  };
}

/** Multi-span C1/G1 cubic Hermite-style NURBS 3D helix approximating (R cos theta, R sin theta, pitch*theta/(2pi)). */
function helix3DCurve(R = 25, pitch = 40, turns = 1, segmentsPerTurn = 8) {
  const n = Math.round(turns * segmentsPerTurn);
  const totalAngle = turns * 2 * Math.PI;
  const dTheta = totalAngle / n;
  // Standard cubic Hermite-to-Bezier per segment with exact tangent matching.
  const controlPoints = [];
  const knots = [0, 0, 0, 0];
  const dzPerRad = pitch / (2 * Math.PI);
  for (let i = 0; i < n; i++) {
    const a0 = i * dTheta;
    const a1 = (i + 1) * dTheta;
    const p0 = [R * Math.cos(a0), R * Math.sin(a0), dzPerRad * a0];
    const p3 = [R * Math.cos(a1), R * Math.sin(a1), dzPerRad * a1];
    const t0 = [-R * Math.sin(a0), R * Math.cos(a0), dzPerRad];
    const t1 = [-R * Math.sin(a1), R * Math.cos(a1), dzPerRad];
    const k = dTheta / 3;
    const p1 = [p0[0] + k * t0[0], p0[1] + k * t0[1], p0[2] + k * t0[2]];
    const p2 = [p3[0] - k * t1[0], p3[1] - k * t1[1], p3[2] - k * t1[2]];
    if (i === 0) controlPoints.push(p0);
    controlPoints.push(p1, p2, p3);
    if (i < n - 1) knots.push(i + 1, i + 1, i + 1);
    else knots.push(n, n, n, n);
  }
  return {
    kind: 'curve',
    id: 'helix_3d',
    degree: 3,
    knots,
    controlPoints,
    weights: controlPoints.map(() => 1),
  };
}

/** High-density numerical Simpson arc-length oracle for independent verification. */
function numericalArcLength(curve, uStart, uEnd, steps = 4000) {
  const h = (uEnd - uStart) / steps;
  let sum = 0;
  for (let i = 0; i < steps; i++) {
    const a = uStart + i * h;
    const b = a + h;
    const m = 0.5 * (a + b);
    const va = len(evaluateCurveD1(curve, a + 1e-9 * h).derivative);
    const vm = len(evaluateCurveD1(curve, m).derivative);
    const vb = len(evaluateCurveD1(curve, b - 1e-9 * h).derivative);
    sum += (h / 6) * (va + 4 * vm + vb);
  }
  return sum;
}

test('straight 3D diagonal line: exact arc-length, ratio, distanceMm, fromEnd, flip, and orthogonality', () => {
  const line = {
    kind: 'curve',
    id: 'diag_line',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[10, -20, 5], [70, 60, 5]], // length = hypot(60, 80, 0) = 100 mm
    weights: [1, 1],
  };

  const mid = evaluatePlaneAlongPath(line, { t: 0.5 });
  assertOrthonormalRightHanded(mid, 'line mid');
  assert.ok(Math.abs(mid.totalLength - 100) <= 1e-10);
  assert.ok(Math.abs(mid.arcLength - 50) <= 1e-10);
  assert.ok(dist(mid.origin, [40, 20, 5]) <= 1e-10);
  assert.ok(dist(mid.normal, [0.6, 0.8, 0]) <= 1e-12);

  // Exact distanceMm from start and from end.
  const at30 = evaluatePlaneAlongPath(line, { distanceMm: 30 });
  const at70FromEnd = evaluatePlaneAlongPath(line, { distanceMm: 70, fromEnd: true });
  assertOrthonormalRightHanded(at30, 'line d=30');
  assertOrthonormalRightHanded(at70FromEnd, 'line d=70 fromEnd');
  assert.ok(dist(at30.origin, [28, 4, 5]) <= 1e-10);
  assert.ok(dist(at30.origin, at70FromEnd.origin) <= 1e-10);
  assert.ok(Math.abs(at30.arcLength - 30) <= 1e-10);
  assert.ok(Math.abs(at70FromEnd.arcLength - 30) <= 1e-10);

  // Flip reverses normal and xAxis while preserving yAxis and right-handedness.
  const flipped = evaluatePlaneAlongPath(line, { t: 0.5, flip: true });
  assertOrthonormalRightHanded(flipped, 'line flipped');
  assert.ok(dist(flipped.origin, mid.origin) <= 1e-12);
  assert.ok(Math.abs(dot(flipped.normal, mid.normal) + 1) <= 1e-12);
  assert.ok(Math.abs(dot(flipped.xAxis, mid.xAxis) + 1) <= 1e-12);
  assert.ok(Math.abs(dot(flipped.yAxis, mid.yAxis) - 1) <= 1e-12);
});

test('circular arc (quarter & semicircle): arc-length accuracy <= 1e-4 mm and exact tangent normal', () => {
  const R = 50;
  const arc = quarterArcCurve(R, true); // length = pi * R
  const expectedLength = Math.PI * R;
  const table = measureCurveArcLength(arc);
  assert.ok(Math.abs(table.totalLength - expectedLength) <= 1e-7, `arc length error: ${Math.abs(table.totalLength - expectedLength)}`);

  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const res = evaluatePlaneAlongPath(arc, { t });
    assertOrthonormalRightHanded(res, `arc t=${t}`);
    const theta = t * Math.PI;
    const expectedOrigin = [R * Math.cos(theta), R * Math.sin(theta), 0];
    const expectedTangent = [-Math.sin(theta), Math.cos(theta), 0];
    assert.ok(dist(res.origin, expectedOrigin) <= 1e-6, `origin err at t=${t}: ${dist(res.origin, expectedOrigin)}`);
    assert.ok(dist(res.normal, expectedTangent) <= 1e-8, `normal err at t=${t}: ${dist(res.normal, expectedTangent)}`);
    assert.ok(Math.abs(res.arcLength - t * expectedLength) <= 1e-7);
    // Horizontal arc: RMF keeps Y aligned with +Z everywhere without twist!
    assert.ok(Math.abs(dot(res.yAxis, [0, 0, 1]) - 1) <= 1e-10, `arc RMF Y drift at t=${t}`);
  }

  // Exact distanceMm and fromEnd parity.
  const d = 40;
  const fromStart = evaluatePlaneAlongPath(arc, { distanceMm: d });
  const fromEnd = evaluatePlaneAlongPath(arc, { distanceMm: expectedLength - d, fromEnd: true });
  assert.ok(dist(fromStart.origin, fromEnd.origin) <= 1e-6);
  const thetaD = d / R;
  assert.ok(dist(fromStart.origin, [R * Math.cos(thetaD), R * Math.sin(thetaD), 0]) <= 1e-6);
});

test('S-curve cubic spline: RMF stays twist-free across inflection point with zero 180° flip', () => {
  const curve = sCurveCubic();
  const oracleTotal = numericalArcLength(curve, 0, 1);
  const frames = [];
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    const f = evaluatePlaneAlongPath(curve, { t });
    assertOrthonormalRightHanded(f, `s-curve t=${t}`);
    frames.push(f);
  }
  assert.ok(Math.abs(frames[20].totalLength - oracleTotal) <= 1e-4, `S-curve totalLength error: ${Math.abs(frames[20].totalLength - oracleTotal)}`);

  // Verify smooth continuity across inflection point (t = 0.5): adjacent X and Y axes never flip!
  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1];
    const cur = frames[i];
    assert.ok(dot(prev.xAxis, cur.xAxis) > 0.9, `RMF X flipped between step ${i - 1} and ${i}: dot=${dot(prev.xAxis, cur.xAxis)}`);
    assert.ok(dot(prev.yAxis, cur.yAxis) > 0.99, `RMF Y flipped between step ${i - 1} and ${i}: dot=${dot(prev.yAxis, cur.yAxis)}`);
    // Check actual arc-length from 0 to parameter matches requested arcLength <= 1e-4 mm.
    const measured = numericalArcLength(curve, 0, cur.parameter, 1000);
    assert.ok(Math.abs(measured - cur.arcLength) <= 1e-4, `S-curve arcLength err at t=${cur.ratio}: ${Math.abs(measured - cur.arcLength)}`);
  }
});

test('3D helix: arc-length <= 1e-4 mm, orthonormal RMF frames, and smooth 3D transport', () => {
  const R = 25, pitch = 40;
  const helix = helix3DCurve(R, pitch, 1, 8);
  const exactCurveLen = measureCurveArcLength(helix).totalLength;
  const analyticHelixLen = Math.hypot(2 * Math.PI * R, pitch);
  // The 8-segment cubic Hermite helix approximates the analytic helix within < 0.05 mm;
  // check exact quadrature on the NURBS curve itself against fine numerical integration <= 1e-4 mm.
  const oracleLen = numericalArcLength(helix, 0, 8, 4000);
  assert.ok(Math.abs(exactCurveLen - oracleLen) <= 1e-4, `helix quadrature err: ${Math.abs(exactCurveLen - oracleLen)}`);
  assert.ok(Math.abs(exactCurveLen - analyticHelixLen) < 0.1);

  const stations = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const f = evaluatePlaneAlongPath(helix, { t });
    assertOrthonormalRightHanded(f, `helix t=${t}`);
    // Verify origin lies on evaluated NURBS curve at returned parameter.
    const pCurve = evaluateCurve(helix, f.parameter);
    assert.ok(dist(f.origin, pCurve) <= 1e-9);
    stations.push(f);
  }
  for (let i = 1; i < stations.length; i++) {
    assert.ok(dot(stations[i - 1].xAxis, stations[i].xAxis) > 0.85, `helix RMF X jump at step ${i}`);
    assert.ok(dot(stations[i - 1].yAxis, stations[i].yAxis) > 0.85, `helix RMF Y jump at step ${i}`);
  }

  // Exact distanceMm station along 3D helix.
  const d = 50;
  const atD = evaluatePlaneAlongPath(helix, { distanceMm: d });
  assertOrthonormalRightHanded(atD, 'helix d=50');
  const checkS = numericalArcLength(helix, 0, atD.parameter, 2000);
  assert.ok(Math.abs(checkS - d) <= 1e-4, `helix distanceMm=50 error: ${Math.abs(checkS - d)}`);
});

test('evaluateCadPart: plane-along-path on B-rep edge (straight & circular) + sketch -> extrude -> hole', () => {
  // 1. Build a cylinder so we have exact circular B-rep rim edges.
  const baseDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 },
      { id: 'cyl', kind: 'extrude', sketch: 's0', height: 20 },
    ],
  };
  const baseSnap = evaluateCadPart(baseDoc);
  const cylBrep = baseSnap.outputs[0].brep;
  // Pick a curved rim edge on the top cap of the cylinder.
  const rimEdge = cylBrep.edges.find(e => e.curve.degree === 2 && e.name);
  assert.ok(rimEdge && rimEdge.name, 'expected a named curved B-rep edge on cylinder');

  // 2. Place a plane-along-path at t=0.5 on that B-rep edge, sketch a rectangle on it, extrude, and drill a through hole.
  const fullDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { h: 12 },
    features: [
      ...baseDoc.features,
      { id: 'pEdge', kind: 'plane-along-path', path: { target: 'cyl', edge: rimEdge.name }, t: 0.5 },
      { id: 'skOnPath', kind: 'sketch', profile: 'rectangle', min: [-6, -4], max: [6, 4], planeRef: 'pEdge' },
      { id: 'boss', kind: 'extrude', sketch: 'skOnPath', height: { parameter: 'h' } },
      { id: 'bossHole', kind: 'hole', target: 'boss', center: [0, 0], radius: 2, planeRef: 'pEdge' },
    ],
  };

  const snap = evaluateCadPart(fullDoc);
  // Original cylinder + drilled boss are both outputs (plane-along-path does NOT consume cyl).
  assert.equal(snap.outputs.length, 2);
  const bossOut = snap.outputs.find(o => o.id === 'bossHole');
  assert.ok(bossOut, 'expected bossHole output');
  assert.ok(checkBrep(bossOut.brep, { strict: true }).valid, 'drilled oblique boss B-rep must be strictly valid');

  // Exact volume = 12 * 8 * 12 - pi * 2^2 * 12 = 1152 - 48*pi.
  const expectedVol = 12 * 8 * 12 - Math.PI * 4 * 12;
  const mass = massPropertiesOf(bossOut, 2.7);
  assert.ok(Math.abs(mass.volume - expectedVol) <= 0.5, `volume ${mass.volume} vs expected ${expectedVol}`);

  // Verify the extruded boss cap normal aligns with the plane-along-path tangent normal!
  const expectedPlane = evaluatePlaneAlongPath(rimEdge.curve, { t: 0.5 });
  const topCap = bossOut.brep.faces.find(f => f.name === 'boss.top');
  assert.ok(topCap, 'expected boss.top face');
  const gTop = faceGeometry(topCap);
  assert.equal(gTop.kind, 'plane');
  assert.ok(Math.abs(dot(gTop.n, expectedPlane.normal) - 1) <= 1e-6, 'boss.top normal must match plane-along-path tangent');
});

test('refusal cases: out-of-range t, distanceMm, missing/both modes, degenerate curve', () => {
  const line = {
    kind: 'curve',
    id: 'l1',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[0, 0, 0], [10, 0, 0]],
    weights: [1, 1],
  };
  assert.throws(() => evaluatePlaneAlongPath(line, {}), e => e instanceof PlaneAlongPathError && e.code === 'INPUT');
  assert.throws(() => evaluatePlaneAlongPath(line, { t: 0.5, distanceMm: 5 }), e => e instanceof PlaneAlongPathError && e.code === 'INPUT');
  assert.throws(() => evaluatePlaneAlongPath(line, { t: -0.1 }), e => e instanceof PlaneAlongPathError && e.code === 'RANGE');
  assert.throws(() => evaluatePlaneAlongPath(line, { t: 1.01 }), e => e instanceof PlaneAlongPathError && e.code === 'RANGE');
  assert.throws(() => evaluatePlaneAlongPath(line, { distanceMm: -1 }), e => e instanceof PlaneAlongPathError && e.code === 'RANGE');
  assert.throws(() => evaluatePlaneAlongPath(line, { distanceMm: 15 }), e => e instanceof PlaneAlongPathError && e.code === 'RANGE');

  const zeroLine = { ...line, controlPoints: [[5, 5, 5], [5, 5, 5]] };
  assert.throws(() => evaluatePlaneAlongPath(zeroLine, { t: 0.5 }), e => e instanceof PlaneAlongPathError && e.code === 'DEGENERATE');

  // CadPartFeature refusals
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 'p1', kind: 'plane-along-path', path: { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [10, 0, 0]], weights: [1, 1] }, t: 1.5 }],
  }), e => e instanceof CadPartError && e.code === 'PARAMETER');
});

test('issue #1243: translated and scaled knot domains match K=0 world origins across distance, ratio, and fromEnd', () => {
  const makeLine = (id, K, S = 1) => ({
    kind: 'curve',
    id,
    degree: 1,
    knots: [K, K, K + S, K + S],
    controlPoints: [[0, 0, 0], [6000, 0, 0]],
    weights: [1, 1],
  });
  const baseLine = makeLine('line_k0', 0, 1);

  const translatedVariants = [
    ['K=1e9', makeLine('line_1e9', 1e9, 1)],
    ['K=-1e9', makeLine('line_neg1e9', -1e9, 1)],
    ['K=1e9,S=1000', makeLine('line_1e9_s1000', 1e9, 1000)],
    ['K=0,S=1e-6', makeLine('line_0_s1e_6', 0, 1e-6)],
  ];

  // Near-start (0.5 mm), middle (3000 mm), near-end (5999.5 mm), and ratio (0.2) across all modes.
  const stationCases = [
    { label: 'near-start distanceMm=0.5', opts: { distanceMm: 0.5 }, expectedX: 0.5 },
    { label: 'middle distanceMm=3000', opts: { distanceMm: 3000 }, expectedX: 3000 },
    { label: 'near-end distanceMm=5999.5', opts: { distanceMm: 5999.5 }, expectedX: 5999.5 },
    { label: 'near-start ratio t=0.5/6000', opts: { t: 0.5 / 6000 }, expectedX: 0.5 },
    { label: 'ratio t=0.2', opts: { t: 0.2 }, expectedX: 1200 },
    { label: 'middle ratio t=0.5', opts: { t: 0.5 }, expectedX: 3000 },
    { label: 'near-end ratio t=5999.5/6000', opts: { t: 5999.5 / 6000 }, expectedX: 5999.5 },
    { label: 'near-start fromEnd distanceMm=5999.5', opts: { distanceMm: 5999.5, fromEnd: true }, expectedX: 0.5 },
    { label: 'near-end fromEnd distanceMm=0.5', opts: { distanceMm: 0.5, fromEnd: true }, expectedX: 5999.5 },
    { label: 'near-start fromEnd t=5999.5/6000', opts: { t: 5999.5 / 6000, fromEnd: true }, expectedX: 0.5 },
    { label: 'near-end fromEnd t=0.5/6000', opts: { t: 0.5 / 6000, fromEnd: true }, expectedX: 5999.5 },
  ];

  for (const { label, opts, expectedX } of stationCases) {
    const ref = evaluatePlaneAlongPath(baseLine, opts);
    assert.ok(Math.abs(ref.origin[0] - expectedX) <= 1e-9, `K=0 ${label}: originX=${ref.origin[0]}`);
    for (const [tag, curve] of translatedVariants) {
      const got = evaluatePlaneAlongPath(curve, opts);
      assertOrthonormalRightHanded(got, `${tag} ${label}`);
      assert.ok(dist(got.origin, ref.origin) <= 1e-9, `${tag} ${label} origin=${got.origin} vs ref=${ref.origin}`);
      assert.ok(dist(got.normal, ref.normal) <= 1e-12, `${tag} ${label} normal mismatch`);
      assert.ok(dist(got.xAxis, ref.xAxis) <= 1e-12, `${tag} ${label} xAxis mismatch`);
      assert.ok(dist(got.yAxis, ref.yAxis) <= 1e-12, `${tag} ${label} yAxis mismatch`);
      assert.ok(Math.abs(got.arcLength - expectedX) <= 1e-9, `${tag} ${label} arcLength=${got.arcLength}`);
      const uMin = curve.knots[curve.degree];
      const uMax = curve.knots[curve.controlPoints.length];
      assert.ok(got.parameter > uMin && got.parameter < uMax, `${tag} ${label} parameter must stay interior`);
    }
  }

  // Curved multi-span semicircle arc translated & scaled (K=1e9, S=10) preserves world RMF frames.
  const baseArc = quarterArcCurve(50, true);
  const shiftedArc = { ...baseArc, id: 'arc_1e9_s10', knots: baseArc.knots.map(k => 1e9 + k * 10) };
  const totalArcLen = measureCurveArcLength(baseArc).totalLength;
  for (const opts of [
    { distanceMm: 0.5 },
    { t: 0.5 },
    { distanceMm: 0.5, fromEnd: true },
    { distanceMm: totalArcLen - 0.5 },
  ]) {
    const ref = evaluatePlaneAlongPath(baseArc, opts);
    const got = evaluatePlaneAlongPath(shiftedArc, opts);
    assert.ok(dist(got.origin, ref.origin) <= 1e-9, `shiftedArc origin diff: ${dist(got.origin, ref.origin)}`);
    assert.ok(dist(got.normal, ref.normal) <= 1e-12);
    assert.ok(dist(got.xAxis, ref.xAxis) <= 1e-12);
    assert.ok(dist(got.yAxis, ref.yAxis) <= 1e-12);
  }
});

test('issue #1243: exact endpoint preservation and refusal on unrepresentable knot domains', () => {
  const lineWith = (K, S = 1) => ({
    kind: 'curve',
    id: `line_${K}_${String(S).replace(/[^A-Za-z0-9_-]/g, '_')}`,
    degree: 1,
    knots: [K, K, K + S, K + S],
    controlPoints: [[0, 0, 0], [6000, 0, 0]],
    weights: [1, 1],
  });

  // Truly exact endpoint behavior preserved across K=0, K=1e9, and coarse K=1e15.
  for (const curve of [lineWith(0, 1), lineWith(1e9, 1), lineWith(1e15, 1)]) {
    const uMin = curve.knots[curve.degree];
    const uMax = curve.knots[curve.controlPoints.length];
    for (const startOpts of [{ t: 0 }, { distanceMm: 0 }, { t: 1, fromEnd: true }, { distanceMm: 6000, fromEnd: true }]) {
      const res = evaluatePlaneAlongPath(curve, startOpts);
      assert.equal(res.parameter, uMin);
      assert.ok(dist(res.origin, [0, 0, 0]) <= 1e-12);
    }
    for (const endOpts of [{ t: 1 }, { distanceMm: 6000 }, { t: 0, fromEnd: true }, { distanceMm: 0, fromEnd: true }]) {
      const res = evaluatePlaneAlongPath(curve, endOpts);
      assert.equal(res.parameter, uMax);
      assert.ok(dist(res.origin, [6000, 0, 0]) <= 1e-12);
    }
  }

  // Unrepresentable interior stations refuse explicitly with DEGENERATE diagnostic instead of snapping to 0 or 6000.
  for (const badCurve of [
    lineWith(1e10, 1),
    lineWith(1e12, 1),
    lineWith(1e15, 1),
    lineWith(1e9, 1e-4),
  ]) {
    for (const badOpts of [{ distanceMm: 0.5 }, { distanceMm: 5999.5 }, { distanceMm: 0.5, fromEnd: true }, { t: 0.2 }]) {
      assert.throws(
        () => evaluatePlaneAlongPath(badCurve, badOpts),
        e => e instanceof PlaneAlongPathError && e.code === 'DEGENERATE',
        `expected DEGENERATE refusal for ${badCurve.id} ${JSON.stringify(badOpts)}`,
      );
    }
  }

  // Interior knot collapsing during affine domain normalization refuses cleanly.
  const collapsedSpan = {
    kind: 'curve',
    id: 'collapsed_span',
    degree: 1,
    knots: [-1e16, -1e16, 0, 1, 1],
    controlPoints: [[0, 0, 0], [3000, 0, 0], [6000, 0, 0]],
    weights: [1, 1, 1],
  };
  assert.throws(
    () => evaluatePlaneAlongPath(collapsedSpan, { distanceMm: 0.5 }),
    e => e instanceof PlaneAlongPathError && e.code === 'DEGENERATE',
  );

  // evaluateCadPart surfaces refusal cleanly as CadPartError GEOMETRY instead of silent bad placement.
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'pBad', kind: 'plane-along-path', path: { degree: 1, knots: [1e15, 1e15, 1e15 + 1, 1e15 + 1], controlPoints: [[0, 0, 0], [6000, 0, 0]], weights: [1, 1] }, distanceMm: 0.5 },
    ],
  }), e => e instanceof CadPartError && e.code === 'GEOMETRY');
});

test('issue #1243: evaluateCadPart Sketch -> Extrude on K=1e9 near-start (0.5 mm) and near-end (5999.5 mm) planes', () => {
  const path1e9 = {
    degree: 1,
    knots: [1e9, 1e9, 1e9 + 1, 1e9 + 1],
    controlPoints: [[0, 0, 0], [6000, 0, 0]],
    weights: [1, 1],
  };
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'pStart', kind: 'plane-along-path', path: path1e9, distanceMm: 0.5 },
      { id: 'skStart', kind: 'sketch', profile: 'rectangle', min: [-2, -2], max: [2, 2], planeRef: 'pStart' },
      { id: 'boxStart', kind: 'extrude', sketch: 'skStart', height: 4 },
      { id: 'pEnd', kind: 'plane-along-path', path: path1e9, distanceMm: 0.5, fromEnd: true },
      { id: 'skEnd', kind: 'sketch', profile: 'rectangle', min: [-2, -2], max: [2, 2], planeRef: 'pEnd' },
      { id: 'boxEnd', kind: 'extrude', sketch: 'skEnd', height: 4 },
    ],
  });
  assert.equal(snap.outputs.length, 2);

  const boxStart = snap.outputs.find(o => o.id === 'boxStart');
  const boxEnd = snap.outputs.find(o => o.id === 'boxEnd');
  assert.ok(boxStart && boxEnd);

  const xsStart = boxStart.brep.vertices.map(v => v.point[0]);
  assert.ok(Math.abs(Math.min(...xsStart) - 0.5) <= 1e-6, `boxStart minX=${Math.min(...xsStart)}`);
  assert.ok(Math.abs(Math.max(...xsStart) - 4.5) <= 1e-6, `boxStart maxX=${Math.max(...xsStart)}`);
  assert.ok(Math.abs(massPropertiesOf(boxStart, 1).volume - 64) <= 1e-4);

  const xsEnd = boxEnd.brep.vertices.map(v => v.point[0]);
  assert.ok(Math.abs(Math.min(...xsEnd) - 5999.5) <= 1e-6, `boxEnd minX=${Math.min(...xsEnd)}`);
  assert.ok(Math.abs(Math.max(...xsEnd) - 6003.5) <= 1e-6, `boxEnd maxX=${Math.max(...xsEnd)}`);
  assert.ok(Math.abs(massPropertiesOf(boxEnd, 1).volume - 64) <= 1e-4);
});
