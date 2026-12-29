import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, curveDomain, evaluateCadPart, evaluateCurve, exportStep, finishBrepEdges, importStep, massPropertiesOf, outputOf, transformBrep } from '../dist/index.js';

const BASE_POINTS = [[0, 0], [60, 0], [60, 20], [25, 20], [25, 50], [0, 50]];
const TOP_LOOP_EDGES = [
  'b.side0|b.top',
  'b.side1|b.top',
  'b.side2|b.top',
  'b.side3|b.top',
  'b.side4|b.top',
  'b.side5|b.top',
];

function rotatePoints(pts, deg) {
  const th = deg * Math.PI / 180;
  const c = Math.cos(th), s = Math.sin(th);
  return pts.map(([x, y]) => [x * c - y * s, x * s + y * c]);
}

function scalePoints(pts, factor) {
  return pts.map(([x, y]) => [x * factor, y * factor]);
}

function exactLShapeTopLoopFilletVolume(radius, scale = 1, height = 20) {
  const perimeter = 220 * scale;
  const area = 1950 * scale * scale;
  const blockVolume = area * height;
  const intD = radius * radius * (1 - Math.PI / 4);
  const intD2 = radius * radius * radius * (5 / 3 - Math.PI / 2);
  // 5 convex 90-degree corners overlap (-d^2 each); 1 reflex 90-degree corner sweeps a quarter-disc (+(pi/4)*d^2).
  const removed = perimeter * intD - (5 - Math.PI / 4) * intD2;
  return blockVolume - removed;
}

function assertLShapeFillet({ points, height, radius, scale = 1, label }) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'polygon', points },
      { id: 'b', kind: 'extrude', sketch: 's', height },
      { id: 'f', kind: 'fillet', target: 'b', radius, edges: TOP_LOOP_EDGES },
    ],
  });
  const out = outputOf(snap, 'f');
  const report = checkBrep(out.brep, { strict: true });
  assert.equal(report.valid, true, `${label}: strict checkBrep failed: ${JSON.stringify(report.issues)}`);
  assert.equal(out.brep.bodies.length, 1, `${label}: expected 1 body`);
  assert.equal(report.topology[0]?.shells, 1, `${label}: expected 1 shell`);
  assert.equal(report.topology[0]?.genus, 0, `${label}: expected genus 0`);
  const actualVolume = massPropertiesOf(out).volume;
  const expectedVolume = exactLShapeTopLoopFilletVolume(radius, scale, height);
  const relErr = Math.abs(actualVolume - expectedVolume) / expectedVolume;
  assert.ok(relErr <= 1e-7, `${label}: volume ${actualVolume} vs exact ${expectedVolume} (relErr=${relErr})`);
}

test('L-shape closed top-loop fillet (#1196): succeeds across radius sweep R in [0.5, 8.0] with strict B-rep and exact volume', () => {
  const radii = [0.5, 1.0, 1.5, 2.0, 2.5, 2.9, 3.0, 3.1, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5, 8.0];
  for (const radius of radii) {
    assertLShapeFillet({
      points: BASE_POINTS,
      height: 20,
      radius,
      scale: 1,
      label: `base R=${radius}`,
    });
  }
});

test('L-shape closed top-loop fillet (#1196): succeeds for rotated and scaled variants with strict B-rep and exact volume', () => {
  const cases = [
    { label: 'rot37 R=3.0', points: rotatePoints(BASE_POINTS, 37), height: 20, radius: 3.0, scale: 1 },
    { label: 'rot37 R=4.5', points: rotatePoints(BASE_POINTS, 37), height: 20, radius: 4.5, scale: 1 },
    { label: 'rot37 R=8.0', points: rotatePoints(BASE_POINTS, 37), height: 20, radius: 8.0, scale: 1 },
    { label: 'rot90 R=3.0', points: rotatePoints(BASE_POINTS, 90), height: 20, radius: 3.0, scale: 1 },
    { label: 'rot90 R=4.5', points: rotatePoints(BASE_POINTS, 90), height: 20, radius: 4.5, scale: 1 },
    { label: 'rot90 R=8.0', points: rotatePoints(BASE_POINTS, 90), height: 20, radius: 8.0, scale: 1 },
    { label: 'rot180 R=3.0', points: rotatePoints(BASE_POINTS, 180), height: 20, radius: 3.0, scale: 1 },
    { label: 'rot270 R=3.0', points: rotatePoints(BASE_POINTS, 270), height: 20, radius: 3.0, scale: 1 },
    { label: 'scale0.1 R=0.3', points: scalePoints(BASE_POINTS, 0.1), height: 2, radius: 0.3, scale: 0.1 },
    { label: 'scale0.1 R=0.45', points: scalePoints(BASE_POINTS, 0.1), height: 2, radius: 0.45, scale: 0.1 },
    { label: 'scale0.1 R=0.8', points: scalePoints(BASE_POINTS, 0.1), height: 2, radius: 0.8, scale: 0.1 },
    { label: 'scale10 R=30', points: scalePoints(BASE_POINTS, 10), height: 200, radius: 30, scale: 10 },
    { label: 'scale10 R=45', points: scalePoints(BASE_POINTS, 10), height: 200, radius: 45, scale: 10 },
    { label: 'scale10 R=80', points: scalePoints(BASE_POINTS, 10), height: 200, radius: 80, scale: 10 },
  ];
  for (const c of cases) assertLShapeFillet(c);
});

function rotMat(ax, ay, az, deg) {
  const len = Math.hypot(ax, ay, az);
  const x = ax / len, y = ay / len, z = az / len;
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}

function faceEdges(brep, face) {
  return [...new Set(
    brep.loops
      .filter(l => l.face === face.id)
      .flatMap(l => l.coedges.map(cid => brep.coedges.find(c => c.id === cid).edge)),
  )];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function mulMatVec(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function assertStrictSolidParity(brep, label, expectedVol, expectedTopNormal, relTol = 1e-7, topFaceName = null) {
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `${label}: strict checkBrep failed: ${JSON.stringify(report.issues)}`);
  assert.equal(brep.bodies.length, 1, `${label}: expected 1 body`);
  assert.equal(report.topology[0]?.shells, 1, `${label}: expected 1 shell`);
  assert.equal(report.topology[0]?.genus, 0, `${label}: expected genus 0`);
  const actualVol = brepMassProperties(brep, 1).volume;
  const relErr = Math.abs(actualVol - expectedVol) / Math.max(1, Math.abs(expectedVol));
  assert.ok(relErr <= relTol, `${label}: vol=${actualVol} vs expected=${expectedVol} (relErr=${relErr})`);
  if (expectedTopNormal && topFaceName) {
    const tf = brep.faces.find(f => f.name === topFaceName);
    assert.ok(tf?.analytic?.kind === 'plane', `${label}: missing planar top face ${topFaceName}`);
    const alignment = dot3(tf.analytic.normal, expectedTopNormal);
    assert.ok(alignment >= 1 - 1e-9, `${label}: signed normal dot=${alignment} (expected >= 1 - 1e-9)`);
  }
}

test('3D rotated, off-origin, and tilted-plane L/T/U closed top-loop fillets stay watertight with exact mitre volume', () => {
  const shapes = [
    ['L', [[0, 0], [40, 0], [40, 20], [20, 20], [20, 40], [0, 40]], 20],
    ['T', [[0, 0], [40, 0], [40, 12], [26, 12], [26, 32], [14, 32], [14, 12], [0, 12]], 15],
    ['U', [[0, 0], [40, 0], [40, 30], [28, 30], [28, 10], [12, 10], [12, 30], [0, 30]], 18],
  ];
  const transforms = [
    ['rot35_off200', rotMat(1, 1, 0, 35), [200, -150, 80]],
    ['rot45z_off400', rotMat(0, 0, 1, 45), [400, -300, 200]],
    ['rot67_off1000', rotMat(1, -2, 0.5, 67), [1000, -750, 400]],
  ];

  for (const [sname, pts, h] of shapes) {
    const base = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 's', kind: 'sketch', profile: 'polygon', points: pts, closed: true },
        { id: 'b', kind: 'extrude', sketch: 's', height: h },
      ],
    }).outputs.at(-1).brep;
    const topOrig = base.faces.find(f => f.name === 'b.top');
    const refVol = brepMassProperties(finishBrepEdges(base, faceEdges(base, topOrig), 2, 'fillet', 'ref'), 1).volume;

    for (const [tag, matrix, offset] of transforms) {
      const tb = transformBrep(base, { matrix, offset }, '_t');
      const tf = tb.faces[base.faces.indexOf(topOrig)];
      const res = finishBrepEdges(tb, faceEdges(tb, tf), 2, 'fillet', 'ft');
      assertStrictSolidParity(res, `${sname}_${tag}`, refVol, mulMatVec(matrix, [0, 0, 1]), 1e-7, tf.name);
    }
  }

  // Tilted off-origin sketch plane (non-axis-aligned normal [-0.8, 0, 0.6]).
  const tiltedPlane = { origin: [15, -7, 12], normal: [-0.8, 0, 0.6], xAxis: [0.6, 0, 0.8] };
  const tiltedBase = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', plane: tiltedPlane, profile: 'polygon', points: BASE_POINTS, closed: true },
      { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
      { id: 'f', kind: 'fillet', target: 'b', radius: 2, edges: TOP_LOOP_EDGES },
    ],
  });
  const tiltedOut = outputOf(tiltedBase, 'f').brep;
  assertStrictSolidParity(
    tiltedOut,
    'L_tilted_plane',
    exactLShapeTopLoopFilletVolume(2, 1, 20),
    tiltedPlane.normal,
    1e-7,
    'b.top',
  );
});

test('Acute-notch concave fillets stay manifold across <60 deg notch angles, radii, and far off-origin rotations', () => {
  // Concave V-notch apexY sweep covers ~44.6 deg through ~71.6 deg (critical wedge crossing occurs below 60 deg).
  for (const apexY of [12, 14, 16, 18, 20]) {
    const pts = [[0, 0], [40, 0], [40, 30], [25, 30], [20, apexY], [10, 30], [0, 30]];
    const base = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 's', kind: 'sketch', profile: 'polygon', points: pts, closed: true },
        { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
      ],
    }).outputs.at(-1).brep;
    const baseVol = brepMassProperties(base, 1).volume;
    const topF = base.faces.find(f => f.name === 'b.top');
    const notchPair = ['b.side3|b.top', 'b.side4|b.top'];
    for (const r of [0.5, 1, 2, 3]) {
      const res = finishBrepEdges(base, notchPair, r, 'fillet', `fn_${apexY}_${String(r).replace('.', 'p')}`);
      const report = checkBrep(res, { strict: true });
      assert.equal(report.valid, true, `apexY=${apexY} r=${r} notch-pair failed: ${JSON.stringify(report.issues)}`);
      assert.ok(brepMassProperties(res, 1).volume < baseVol, `apexY=${apexY} r=${r}: fillet must remove positive material`);
    }
    if (apexY === 12) {
      const topEdges = faceEdges(base, topF);
      const originRef = finishBrepEdges(base, topEdges, 2, 'fillet', 'ref');
      const refVol = brepMassProperties(originRef, 1).volume;
      assertStrictSolidParity(originRef, 'acute_apex12_origin', refVol, [0, 0, 1], 1e-9, 'b.top');

      // STEP round-trip on origin acute top-loop fillet.
      const rtOrigin = importStep(exportStep(originRef, { name: 'acute_origin' }));
      assertStrictSolidParity(rtOrigin, 'acute_apex12_origin_step_rt', refVol, [0, 0, 1], 1e-5, 'b.top');

      // Far off-origin skewed rotation tests analytic plane normals + exact horn torus alignment + pole Hermite hull guard.
      const R = rotMat(1, -2, 0.5, 67);
      const expectedTopN = mulMatVec(R, [0, 0, 1]);
      for (const off of [[400, -300, 200], [1200, -900, 480], [1200, -900, 500], [2400, -1800, 960], [5000, -3000, 2000]]) {
        const tb = transformBrep(base, { matrix: R, offset: off }, '_t');
        const tf = tb.faces[base.faces.indexOf(topF)];
        const res = finishBrepEdges(tb, faceEdges(tb, tf), 2, 'fillet', 'ft');
        assertStrictSolidParity(res, `acute_rot67_${off.join('_')}`, refVol, expectedTopN, 1e-7, tf.name);

        // Verify the horn-torus corner patch stays coplanar with the rotated top face to sub-nanometre precision.
        const torFace = res.faces.find(f => f.analytic?.kind === 'torus');
        assert.ok(torFace, `acute_rot67_${off.join('_')}: expected analytic torus corner face`);
        const tor = torFace.analytic;
        const axisAlign = Math.abs(dot3(tor.axis, tf.analytic.normal));
        const planeGap = Math.abs(
          dot3([
            tor.center[0] - tf.analytic.origin[0],
            tor.center[1] - tf.analytic.origin[1],
            tor.center[2] - tf.analytic.origin[2],
          ], tf.analytic.normal) + tor.minorRadius,
        );
        assert.ok(axisAlign >= 1 - 1e-12, `acute_rot67_${off.join('_')}: torus axis misalignment ${1 - axisAlign}`);
        assert.ok(planeGap <= 1e-9, `acute_rot67_${off.join('_')}: torus tangent plane gap ${planeGap} mm`);

        if (off[2] === 500) {
          const rtFar = importStep(exportStep(res, { name: 'acute_rot67_500' }));
          assertStrictSolidParity(rtFar, 'acute_rot67_500_step_rt', refVol, expectedTopN, 1e-5, tf.name);
        }
      }
    }
  }

  // Exact symmetric 60-degree V-notch (CCW and CW) at far off-origin rotations: verifies straight fillet strips
  // remain recognized as exact analytic cylinders at coordScale ~ 5000-10000 mm rather than degrading to NURBS.
  const depth60 = 18;
  const hw60 = depth60 * Math.tan(Math.PI / 6);
  const ccw60 = [[0, 0], [80, 0], [80, 50], [40 + hw60, 50], [40, 50 - depth60], [40 - hw60, 50], [0, 50]];
  const R60 = rotMat(35, -50, 72, 61);
  const expectedTopN60 = mulMatVec(R60, [0, 0, 1]);
  for (const [wind, pts] of [['CCW', ccw60], ['CW', ccw60.slice().reverse()]]) {
    const base60 = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 's', kind: 'sketch', profile: 'polygon', points: pts, closed: true },
        { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
      ],
    }).outputs.at(-1).brep;
    const top60 = base60.faces.find(f => f.name === 'b.top');
    const ref60 = finishBrepEdges(base60, faceEdges(base60, top60), 1.5, 'fillet', 'ref');
    const refVol60 = brepMassProperties(ref60, 1).volume;
    assertStrictSolidParity(ref60, `notch60_${wind}_origin`, refVol60, [0, 0, 1], 1e-9, 'b.top');
    for (const off of [[1000, -600, 400], [5000, -3000, 2000], [10000, -6000, 4000]]) {
      const tb = transformBrep(base60, { matrix: R60, offset: off }, '_t');
      const tf = tb.faces[base60.faces.indexOf(top60)];
      const res = finishBrepEdges(tb, faceEdges(tb, tf), 1.5, 'fillet', 'ft');
      assertStrictSolidParity(res, `notch60_${wind}_${off.join('_')}`, refVol60, expectedTopN60, 1e-7, tf.name);
      const filletKinds = res.faces.filter(f => f.name?.startsWith('ft.face')).map(f => f.analytic?.kind ?? 'nurbs');
      assert.equal(filletKinds.includes('nurbs'), false, `notch60_${wind}_${off.join('_')}: expected all exact analytic fillet faces, got ${JSON.stringify(filletKinds)}`);
    }
  }
});

test('#5911: 180-degree tangent-cusp mirror-seam closed top-loop fillet succeeds across radii and SE(3) frames', () => {
  // Build a mirrored rounded half-profile whose corner_r=4 arcs meet tangentially at x=0 (180-deg antipodal cusp).
  const halfPts = [[0, -20], [32, -16], [36, 0], [28, 22], [0, 24]];
  const cornerR = 4;
  const segs = [];
  for (let i = 0; i < halfPts.length; i++) {
    const pPrev = halfPts[(i + halfPts.length - 1) % halfPts.length];
    const pCur = halfPts[i];
    const pNext = halfPts[(i + 1) % halfPts.length];
    const v1 = [pPrev[0] - pCur[0], pPrev[1] - pCur[1]];
    const v2 = [pNext[0] - pCur[0], pNext[1] - pCur[1]];
    const l1 = Math.hypot(v1[0], v1[1]), l2 = Math.hypot(v2[0], v2[1]);
    const u1 = [v1[0] / l1, v1[1] / l1], u2 = [v2[0] / l2, v2[1] / l2];
    const cosA = Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1]));
    const halfAng = Math.acos(cosA) / 2;
    const d = cornerR / Math.tan(halfAng);
    const tIn = [pCur[0] + u1[0] * d, pCur[1] + u1[1] * d];
    const tOut = [pCur[0] + u2[0] * d, pCur[1] + u2[1] * d];
    const bis = [u1[0] + u2[0], u1[1] + u2[1]];
    const bl = Math.hypot(bis[0], bis[1]);
    const cDist = cornerR / Math.sin(halfAng);
    const ctr = [pCur[0] + (bis[0] / bl) * cDist, pCur[1] + (bis[1] / bl) * cDist];
    segs.push({ kind: 'arc', start: tIn, center: ctr, direction: 'ccw' });
    segs.push({ kind: 'line', start: tOut });
  }
  const baseSym = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', segments: segs },
      { id: 'hr', kind: 'extrude', sketch: 'sk', height: 18 },
      { id: 'hl', kind: 'mirror', target: 'hr', plane: { origin: [0, 0, 0], normal: [1, 0, 0] }, keep: true },
    ],
  }).outputs.at(-1).brep;
  const baseVol = brepMassProperties(baseSym, 1).volume;
  const topFace = baseSym.faces.find(f => f.name === 'hr.top');
  assert.ok(topFace, 'expected hr.top on mirrored solid');

  // Sweep radii r = 1.0, 2.0, 2.5 mm: strict watertight B-Rep + exact closed-form volume reduction (1 - pi/4)*r^2*P
  let vol25 = 0;
  for (const r of [1.0, 2.0, 2.5]) {
    const res = finishBrepEdges(baseSym, faceEdges(baseSym, topFace), r, 'fillet', `sym_r${String(r).replace('.', '_')}`);
    const v = brepMassProperties(res, 1).volume;
    const expectedDelta = (1 - Math.PI / 4) * r * r * 204;
    assert.ok(Math.abs((baseVol - v) - expectedDelta) < 0.05 * expectedDelta, `r=${r} delta=${baseVol - v} vs ~${expectedDelta}`);
    assertStrictSolidParity(res, `sym_cusp_r${r}`, v, [0, 0, 1], 1e-8, 'hr.top');
    if (r === 2.5) vol25 = v;
  }

  // Rotated + off-origin SE(3) invariance on the 180-deg cusp fillet
  const R = rotMat(25, -15, 35, 42);
  const expectedTopN = mulMatVec(R, [0, 0, 1]);
  const tb = transformBrep(baseSym, { matrix: R, offset: [15, -20, 30] }, '_t');
  const tf = tb.faces[baseSym.faces.indexOf(topFace)];
  const resRot = finishBrepEdges(tb, faceEdges(tb, tf), 2.5, 'fillet', 'sym_rot');
  assertStrictSolidParity(resRot, 'sym_cusp_rot', vol25, expectedTopN, 1e-6, tf.name);

  // Oversized radius (> corner_r=4) refuses cleanly without corrupting B-Rep
  assert.throws(
    () => finishBrepEdges(baseSym, faceEdges(baseSym, topFace), 5.0, 'fillet', 'sym_too_big'),
    err => err instanceof Error && /RADIUS|CONTACT|CAPABILITY|PARAMETER/i.test(err.message),
  );
});

test('#5996: G2 squircle multi-arc bezel (near-tangent 0.086-deg + shallow 8.6-deg corners) top-loop fillet succeeds across radii and SE(3) frames', () => {
  // Exact symmetric 20-segment G2 squircle corner profile (60x40, r=8, g2=80):
  // 4 straight walls + 4 corners of 4 circular arcs (R=40.08 -> 6.53 -> 6.53 -> 40.08)
  // meeting straight walls at 0.086 deg and adjacent arcs at 8.59 deg.
  const arcCorner = (sx, sy) => {
    const pts = [
      [30, 8.672],
      [29.56001580669843, 14.534952063329712],
      [27.572501002474105, 17.572501002474105],
      [24.534952063329712, 19.56001580669843],
      [18.672, 20],
    ];
    const centers = [
      [-10.082417527317581, 8.612007415393215],
      [23.313181608900763, 12.616557911647336],
      [22.616557911647604, 13.313181608901171],
      [18.612007415393215, -20.08241752731758],
    ];
    const mapped = pts.map(([x, y]) => [sx * x, sy * y]);
    const ccwPts = sx * sy > 0 ? mapped : [...mapped].reverse();
    const out = [];
    for (let i = 0; i < 4; i++) {
      const idx = sx * sy > 0 ? i : 3 - i;
      out.push({
        kind: 'arc',
        start: ccwPts[i],
        center: [sx * centers[idx][0], sy * centers[idx][1]],
        direction: 'ccw',
      });
    }
    return out;
  };
  const segments = [
    ...arcCorner(1, 1),
    { kind: 'line', start: [18.672, 20] },
    ...arcCorner(-1, 1),
    { kind: 'line', start: [-30, 8.672] },
    ...arcCorner(-1, -1),
    { kind: 'line', start: [-18.672, -20] },
    ...arcCorner(1, -1),
    { kind: 'line', start: [30, -8.672] },
  ];
  const baseSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', segments },
      { id: 'bezel', kind: 'extrude', sketch: 'sk', height: 8 },
    ],
  });
  const bezel = outputOf(baseSnap, 'bezel').brep;
  assert.equal(checkBrep(bezel, { strict: true }).valid, true);
  const baseVol = brepMassProperties(bezel, 1).volume;
  const topFace = bezel.faces.find(f => f.name === 'bezel.top');
  const topEdges = faceEdges(bezel, topFace);
  assert.equal(topEdges.length, 20);

  let vol1 = 0;
  for (const r of [0.5, 1.0, 2.0, 3.0]) {
    const filleted = finishBrepEdges(bezel, topEdges, r, 'fillet', `g2_r${String(r).replace('.', '_')}`);
    const rep = checkBrep(filleted, { strict: true });
    assert.equal(rep.valid, true, `r=${r} strict B-Rep failed: ${JSON.stringify(rep.issues)}`);
    const vol = brepMassProperties(filleted, 1).volume;
    assert.ok(vol < baseVol && vol > baseVol - 200 * r * r * (1 - Math.PI / 4) * 1.15, `r=${r} unexpected vol=${vol} vs base=${baseVol}`);
    // Verify STEP round-trip preserves exact volume (< 1e-6)
    const step = exportStep(filleted);
    const imp = importStep(step);
    const rtBrep = imp.brep ?? imp.solids?.[0] ?? imp;
    if (rtBrep?.faces) {
      const rtVol = brepMassProperties(rtBrep, 1).volume;
      assert.ok(Math.abs(rtVol - vol) / vol < 1e-6, `r=${r} STEP RT err: ${Math.abs(rtVol - vol) / vol}`);
    }
    if (r === 1.0) vol1 = vol;
  }

  // SE(3) translated + rotated frame invariance
  const R = rotMat(18, -12, 27, 45);
  const rotBezel = transformBrep(bezel, { matrix: R, offset: [25, -15, 12] }, '_rot');
  const rotTop = rotBezel.faces[bezel.faces.indexOf(topFace)];
  const rotFilleted = finishBrepEdges(rotBezel, faceEdges(rotBezel, rotTop), 1.0, 'fillet', 'g2_rot');
  assert.equal(checkBrep(rotFilleted, { strict: true }).valid, true);
  const rotVol = brepMassProperties(rotFilleted, 1).volume;
  assert.ok(Math.abs(rotVol - vol1) / vol1 < 1e-6, `SE(3) vol mismatch: ${rotVol} vs ${vol1}`);
});

test('#6019: arc-via curved lever extrude fillet edges=all succeeds across full, partial-vertical, D-bracket, and SE(3) frames', () => {
  const arc3pt = (a, v, b) => {
    const [ax, ay] = a, [vx, vy] = v, [bx, by] = b;
    const d = 2 * (ax * (vy - by) + vx * (by - ay) + bx * (ay - vy));
    const ux = ((ax * ax + ay * ay) * (vy - by) + (vx * vx + vy * vy) * (by - ay) + (bx * bx + by * by) * (ay - vy)) / d;
    const uy = ((ax * ax + ay * ay) * (bx - vx) + (vx * vx + vy * vy) * (ax - bx) + (bx * bx + by * by) * (vx - ax)) / d;
    const c = (vx - ax) * (by - vy) - (vy - ay) * (bx - vx);
    return { center: [ux, uy], direction: c > 0 ? 'ccw' : 'cw' };
  };
  const a1 = arc3pt([54, 230], [82, 246], [104, 268]);
  const a2 = arc3pt([98, 276], [74, 255], [46, 242]);
  const xzPlane = { origin: [0, -5, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
  const leverFeatures = [
    {
      id: 'arm_sk', kind: 'sketch', profile: 'loop', plane: xzPlane, segments: [
        { kind: 'line', start: [24, 224] },
        { kind: 'arc', start: [54, 230], center: a1.center, direction: a1.direction },
        { kind: 'line', start: [104, 268] },
        { kind: 'arc', start: [98, 276], center: a2.center, direction: a2.direction },
        { kind: 'line', start: [46, 242] },
        { kind: 'line', start: [22, 237] },
      ],
    },
    { id: 'lever_arm', kind: 'extrude', sketch: 'arm_sk', height: 10 },
  ];
  const base = outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: leverFeatures }), 'lever_arm').brep;
  const baseVol = brepMassProperties(base, 1).volume;
  const all18 = base.edges.map(e => e.name);
  assert.equal(all18.length, 18);

  // 1. Direct single-feature all-18-edge fillet at r=1.6
  const full18 = finishBrepEdges(base, all18, 1.6, 'fillet', 'f_all18');
  const chk18 = checkBrep(full18, { strict: true });
  assert.equal(chk18.valid, true, `18-edge strict failed: ${chk18.issues.join('; ')}`);
  const vol18 = brepMassProperties(full18, 1).volume;
  assert.ok(vol18 < baseVol && Math.abs(vol18 - 10946.8315) < 0.05, `unexpected 18-edge vol=${vol18}`);
  const rt18 = importStep(exportStep(full18));
  assert.ok(Math.abs(brepMassProperties(rt18, 1).volume - vol18) / vol18 < 1e-6);

  // 2. Partial-vertical (4 sharp verticals + all 12 top/bottom caps = 16 edges, leaving 10.7 deg convex + 5.1 deg concave unrounded)
  const edges16 = all18.filter(n => n !== 'lever_arm.side0|lever_arm.side1' && n !== 'lever_arm.side3|lever_arm.side4');
  assert.equal(edges16.length, 16);
  const full16 = finishBrepEdges(base, edges16, 1.6, 'fillet', 'f_all16');
  const chk16 = checkBrep(full16, { strict: true });
  assert.equal(chk16.valid, true, `16-edge strict failed: ${chk16.issues.join('; ')}`);
  const vol16 = brepMassProperties(full16, 1).volume;
  assert.ok(vol16 < baseVol && Math.abs(vol16 - vol18) / vol18 < 1e-4, `16-edge vol=${vol16} vs 18-edge=${vol18}`);
  const rt16 = importStep(exportStep(full16));
  assert.ok(Math.abs(brepMassProperties(rt16, 1).volume - vol16) / vol16 < 1e-6);

  // 3. SE(3) rotated + translated frame invariance
  const R = rotMat(22, -14, 31, 35);
  const rotLever = transformBrep(base, { matrix: R, offset: [-30, 18, -40] }, '_rot');
  const rotOut = finishBrepEdges(rotLever, rotLever.edges.map(e => e.name), 1.6, 'fillet', 'f_rot');
  assert.equal(checkBrep(rotOut, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(rotOut, 1).volume - vol18) / vol18 < 1e-6);

  // 4. All-convex non-tangent arc+line bracket edges=all with equal spherical corners
  const dSolid = outputOf(evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      {
        id: 'd_sk', kind: 'sketch', profile: 'loop', segments: [
          { kind: 'line', start: [0, -12] },
          { kind: 'arc', start: [20, -12], center: [14, 0], direction: 'ccw' },
          { kind: 'line', start: [20, 12] },
          { kind: 'line', start: [0, 12] },
        ],
      },
      { id: 'd_body', kind: 'extrude', sketch: 'd_sk', height: 10 },
    ],
  }), 'd_body').brep;
  const dFilleted = finishBrepEdges(dSolid, dSolid.edges.map(e => e.name), 1.5, 'fillet', 'f_d');
  assert.equal(checkBrep(dFilleted, { strict: true }).valid, true);
  assert.ok(brepMassProperties(dFilleted, 1).volume < brepMassProperties(dSolid, 1).volume);

  // 5. Oversize refusal: r=6.0 > h/2=5.0 must refuse cleanly
  assert.throws(() => finishBrepEdges(base, all18, 6.0, 'fillet', 'f_over'), /RADIUS_EXCEEDS_FACE|CONTACT_LEAVES_FACE|too large/);

  // 6. Critic counterexample A: orthogonal curved caps sharing a 3-edge corner must not create an afterOf 2-cycle
  const box = outputOf(evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
    ],
  }), 'b').brep;
  const b1r = finishBrepEdges(box, ['b.bottom|b.side0'], 4, 'fillet', 'r1');
  const b2r = finishBrepEdges(b1r, ['b.side2|b.side3'], 4, 'fillet', 'r2');
  const ceAEdges = [
    'b.side1|r1.face', 'b.bottom|b.side1', 'b.side0|b.side1', 'b.side1|b.top', 'b.side1|b.side2',
    'b.top|r2.face', 'b.side0|b.top', 'b.side2|b.top', 'b.side3|b.top', 'b.side0|b.side3',
  ];
  const ceAOut = finishBrepEdges(b2r, ceAEdges, 1.0, 'fillet', 'f_cea');
  assert.equal(checkBrep(ceAOut, { strict: true }).valid, true);
  assert.ok(brepMassProperties(ceAOut, 1).volume < brepMassProperties(b2r, 1).volume);

  // 7. Critic counterexample B: mixed-convexity curved cap (40x30x10 plate + flush semicircular boss at y=0)
  // must never introduce a DAG 2-cycle ("odd one out at one corner and not at another") against mixed-convexity waves
  const bossSolid = outputOf(evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [-20, 0], max: [20, 30] },
      { id: 'plate', kind: 'extrude', sketch: 'ps', height: 10 },
      {
        id: 'bs', kind: 'sketch', profile: 'loop', plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] }, segments: [
          { kind: 'line', start: [-8, 0] },
          { kind: 'arc', start: [8, 0], center: [0, 0], direction: 'ccw' },
        ],
      },
      { id: 'boss', kind: 'extrude', sketch: 'bs', height: 10 },
      { id: 'u', kind: 'union', target: 'plate', tool: 'boss' },
    ],
  }), 'u').brep;
  const bossVol = brepMassProperties(bossSolid, 1).volume;
  const ceBOut = finishBrepEdges(
    bossSolid,
    ['boss.side1|plate.side0#2#2', 'plate.side0#3|plate.top', 'boss.side1|plate.top'],
    0.5,
    'fillet',
    'f_ceb',
  );
  assert.equal(checkBrep(ceBOut, { strict: true }).valid, true);
  assert.ok(brepMassProperties(ceBOut, 1).volume < bossVol);
  const ceBTopOut = finishBrepEdges(
    bossSolid,
    [
      'plate.side0#1|plate.top', 'plate.side0#3|plate.top', 'plate.side1|plate.top',
      'plate.side2|plate.top', 'plate.side3|plate.top', 'boss.side1|plate.top',
      'boss.side1|plate.side0#2#1', 'boss.side1|plate.side0#2#2',
    ],
    0.5,
    'fillet',
    'f_ceb_top',
  );
  assert.equal(checkBrep(ceBTopOut, { strict: true }).valid, true);
  assert.ok(brepMassProperties(ceBTopOut, 1).volume < brepMassProperties(ceBOut, 1).volume);

  // 8. Critic counterexample C: partial top-loop selection excluding side0|top and side3|top must NOT silently
  // include the unselected Wave-0 corner arc at (0, -12, 10) or carve an unwanted corner sphere
  const partialTopEdges = dSolid.edges.map(e => e.name).filter(
    n => n !== 'd_body.side0|d_body.top' && n !== 'd_body.side3|d_body.top' && !n.includes('.bottom'),
  );
  const fullTopEdges = dSolid.edges.map(e => e.name).filter(n => !n.includes('.bottom'));
  const ceCOut = finishBrepEdges(dSolid, partialTopEdges, 1.5, 'fillet', 'f_cec');
  const ceCFull = finishBrepEdges(dSolid, fullTopEdges, 1.5, 'fillet', 'f_cec_full');
  assert.equal(checkBrep(ceCOut, { strict: true }).valid, true);
  const keptSharpCornerArc = ceCOut.edges.find(e => e.name?.includes('d_body.top') && e.name?.includes('f_cec.face') && (() => {
    const [t0, t1] = curveDomain(e.curve);
    const mid = evaluateCurve(e.curve, 0.5 * (t0 + t1));
    return mid[0] < 3 && mid[1] < -9 && Math.abs(mid[2] - 10) < 1e-4;
  })());
  assert.ok(keptSharpCornerArc, 'unselected corner arc at (0, -12, 10) must remain sharp on d_body.top');
  assert.ok(
    brepMassProperties(ceCOut, 1).volume > brepMassProperties(ceCFull, 1).volume + 15,
    'partial selection must preserve strictly more volume than full top-loop fillet',
  );
});
