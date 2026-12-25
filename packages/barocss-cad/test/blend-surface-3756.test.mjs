import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blendSurfaceSheet,
  BlendSurfaceError,
  buildBrep,
  checkBrep,
  curveDomain,
  evaluateCadPart,
  evaluateCurve,
  evaluateSurface,
  lineCurve,
  ruledSurface,
  surfaceDomain,
} from '../dist/index.js';

function planeSurface(id, origin, uVec, vVec) {
  const p00 = origin;
  const p10 = [origin[0] + uVec[0], origin[1] + uVec[1], origin[2] + uVec[2]];
  const p01 = [origin[0] + vVec[0], origin[1] + vVec[1], origin[2] + vVec[2]];
  const p11 = [p10[0] + vVec[0], p10[1] + vVec[1], p10[2] + vVec[2]];
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p00, p01], [p10, p11]],
    weights: [[1, 1], [1, 1]],
  };
}

const evalOut = (features, id) => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
  const out = res.outputs.find(o => o.id === id);
  assert.ok(out, `expected output "${id}", got [${res.outputs.map(o => o.id).join(', ')}]`);
  return out;
};

const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len3 = v => Math.hypot(v[0], v[1], v[2]);
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit3 = v => {
  const l = len3(v);
  return l > 1e-15 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
};

function surfaceNormalAt(surface, u, v) {
  const dom = surfaceDomain(surface);
  const hu = 1e-5 * (dom.u[1] - dom.u[0]);
  const hv = 1e-5 * (dom.v[1] - dom.v[0]);
  const u0 = Math.max(dom.u[0], u - hu);
  const u1 = Math.min(dom.u[1], u + hu);
  const v0 = Math.max(dom.v[0], v - hv);
  const v1 = Math.min(dom.v[1], v + hv);
  const su = sub3(evaluateSurface(surface, u1, v), evaluateSurface(surface, u0, v));
  const sv = sub3(evaluateSurface(surface, u, v1), evaluateSurface(surface, u, v0));
  return unit3(cross3(su, sv));
}

function pointToSegmentDist(p, a, b) {
  const ab = sub3(b, a);
  const l2 = dot3(ab, ab);
  if (l2 <= 1e-18) return len3(sub3(p, a));
  const t = Math.max(0, Math.min(1, dot3(sub3(p, a), ab) / l2));
  const proj = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
  return len3(sub3(p, proj));
}

/** Max Hausdorff-style distance from sampled points on blend boundary curves to a set of straight source segments. */
function maxCurveToSegmentsError(curves, segments, samplesPerCurve = 25) {
  let maxErr = 0;
  for (const c of curves) {
    const [t0, t1] = curveDomain(c);
    for (let i = 0; i <= samplesPerCurve; i++) {
      const p = evaluateCurve(c, t0 + ((t1 - t0) * i) / samplesPerCurve);
      let best = Infinity;
      for (const [a, b] of segments) {
        const d = pointToSegmentDist(p, a, b);
        if (d < best) best = d;
      }
      if (best > maxErr) maxErr = best;
    }
  }
  return maxErr;
}

/** Build a clean open rectangular sheet B-rep on plane Z = zVal covering [x0, x1] x [y0, y1]. */
function makePlanarSheet(id, x0, x1, y0, y1, zVal) {
  const surf = planeSurface(`${id}_s`, [x0, y0, zVal], [x1 - x0, 0, 0], [0, y1 - y0, 0]);
  const p00 = [x0, y0, zVal];
  const p10 = [x1, y0, zVal];
  const p11 = [x1, y1, zVal];
  const p01 = [x0, y1, zVal];
  return buildBrep({
    source: { family: 'test', id },
    vertices: [
      { id: `${id}_v0`, point: p00 },
      { id: `${id}_v1`, point: p10 },
      { id: `${id}_v2`, point: p11 },
      { id: `${id}_v3`, point: p01 },
    ],
    edges: [
      { id: `${id}_e0`, name: `${id}.bottom`, curve: lineCurve(`${id}_c0`, p00, p10), vertices: [`${id}_v0`, `${id}_v1`] },
      { id: `${id}_e1`, name: `${id}.right`, curve: lineCurve(`${id}_c1`, p10, p11), vertices: [`${id}_v1`, `${id}_v2`] },
      { id: `${id}_e2`, name: `${id}.top`, curve: lineCurve(`${id}_c2`, p11, p01), vertices: [`${id}_v2`, `${id}_v3`] },
      { id: `${id}_e3`, name: `${id}.left`, curve: lineCurve(`${id}_c3`, p01, p00), vertices: [`${id}_v3`, `${id}_v0`] },
    ],
    bodies: [{
      id: `${id}_body`,
      kind: 'sheet',
      shells: [{
        id: `${id}_shell`,
        closed: false,
        faces: [{
          id: `${id}_f0`,
          name: `${id}.face`,
          surface: surf,
          sense: 'forward',
          loops: [{
            kind: 'outer',
            uses: [
              { edge: `${id}_e0`, sense: 'forward' },
              { edge: `${id}_e1`, sense: 'forward' },
              { edge: `${id}_e2`, sense: 'forward' },
              { edge: `${id}_e3`, sense: 'forward' },
            ],
          }],
        }],
      }],
    }],
  });
}

test('1. Open 90-deg L-chains (20+20 mm & asymmetric 30+10 mm) split at G0 corner with < 1e-3 mm boundary error (#3756)', () => {
  // Symmetric 20 + 20 mm open L-chains separated in Z & offset outward so G1/G2 arch cleanly
  const sheetA = makePlanarSheet('shA', 0, 20, 0, 20, 0);
  const sheetB = makePlanarSheet('shB', -10, 30, -10, 30, 18);

  for (const continuity of ['g0', 'g1', 'g2']) {
    const res = blendSurfaceSheet({
      id: `l_blend_${continuity}`,
      sideA: { brep: sheetA, edges: ['shA.bottom', 'shA.right'] },
      sideB: { brep: sheetB, edges: ['shB.bottom', 'shB.right'] },
      continuity,
      bulge1: 0.8,
      bulge2: 0.8,
    });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `strict B-rep valid (${continuity}): ${chk.issues.map(i => i.message).join('; ')}`);
    assert.equal(res.report.closedLoop, false);
    assert.equal(res.report.faceCount, 2, `L-chain must split into 2 strips at 90° corner (${continuity})`);

    const eu0 = res.brep.edges.filter(e => e.id.includes('_eu0_')).map(e => e.curve);
    const eu1 = res.brep.edges.filter(e => e.id.includes('_eu1_')).map(e => e.curve);
    assert.equal(eu0.length, 2);
    assert.equal(eu1.length, 2);

    const errA = maxCurveToSegmentsError(eu0, [
      [[0, 0, 0], [20, 0, 0]],
      [[20, 0, 0], [20, 20, 0]],
    ]);
    const errB = maxCurveToSegmentsError(eu1, [
      [[-10, -10, 18], [30, -10, 18]],
      [[30, -10, 18], [30, 30, 18]],
    ]);
    assert.ok(errA < 1e-3, `Side A L-chain max boundary error ${errA} mm must be < 1e-3 mm (${continuity})`);
    assert.ok(errB < 1e-3, `Side B L-chain max boundary error ${errB} mm must be < 1e-3 mm (${continuity})`);
    if (continuity !== 'g0') {
      assert.ok(res.report.maxG1AngleDeg < 1.0, `G1 error small (${res.report.maxG1AngleDeg}°) for ${continuity}`);
    }
  }

  // Asymmetric 30 + 10 mm L-chain on Side A paired with 20 + 20 mm L-chain on Side B (different arc-length corner fractions!)
  const asymA = makePlanarSheet('asymA', 0, 30, 0, 10, 0);
  const asymB = makePlanarSheet('asymB', 0, 20, 0, 20, 15);
  const asymRes = blendSurfaceSheet({
    id: 'l_asym',
    sideA: { brep: asymA, edges: ['asymA.bottom', 'asymA.right'] },
    sideB: { brep: asymB, edges: ['asymB.bottom', 'asymB.right'] },
    continuity: 'g1',
  });
  assert.equal(checkBrep(asymRes.brep, { strict: true }).valid, true);
  assert.equal(asymRes.report.faceCount, 2);
  const asymErrA = maxCurveToSegmentsError(
    asymRes.brep.edges.filter(e => e.id.includes('_eu0_')).map(e => e.curve),
    [[[0, 0, 0], [30, 0, 0]], [[30, 0, 0], [30, 10, 0]]],
  );
  const asymErrB = maxCurveToSegmentsError(
    asymRes.brep.edges.filter(e => e.id.includes('_eu1_')).map(e => e.curve),
    [[[0, 0, 15], [20, 0, 15]], [[20, 0, 15], [20, 20, 15]]],
  );
  assert.ok(asymErrA < 1e-3, `Asymmetric L Side A error ${asymErrA} mm < 1e-3 mm`);
  assert.ok(asymErrB < 1e-3, `Asymmetric L Side B error ${asymErrB} mm < 1e-3 mm`);
});

test('2. Non-square 40x20 mm closed rectangle loop (shuffled/rotated edge order & rect-to-square) preserves exact corners with zero mid-edge seams (#3756)', () => {
  const baseFeatures = [
    {
      id: 'skA',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [0, 0],
      max: [40, 20],
    },
    { id: 'boxA', kind: 'extrude', sketch: 'skA', height: 8 },
    {
      id: 'skB',
      kind: 'sketch',
      plane: { origin: [0, 0, 24], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [-10, -5],
      max: [50, 25],
    },
    { id: 'boxB', kind: 'extrude', sketch: 'skB', height: 8 },
  ];
  const outA = evalOut(baseFeatures, 'boxA');
  const outB = evalOut(baseFeatures, 'boxB');

  const topEdgesA = outA.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 8) < 1e-3))
    .map(e => e.name);
  const botEdgesB = outB.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 24) < 1e-3))
    .map(e => e.name);
  assert.equal(topEdgesA.length, 4);
  assert.equal(botEdgesB.length, 4);

  // Pass edges in intentionally rotated/shuffled order and WITHOUT referenceFace!
  const shuffledA = [topEdgesA[2], topEdgesA[0], topEdgesA[3], topEdgesA[1]];
  const shuffledB = [botEdgesB[1], botEdgesB[3], botEdgesB[0], botEdgesB[2]];

  const res = blendSurfaceSheet({
    id: 'rect40x20',
    sideA: { brep: outA.brep, edges: shuffledA },
    sideB: { brep: outB.brep, edges: shuffledB },
    continuity: 'g1',
  });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-rep valid: ${chk.issues.map(i => i.message).join('; ')}`);
  assert.equal(res.report.closedLoop, true);
  assert.equal(res.report.faceCount, 4);
  assert.ok(res.report.maxG1AngleDeg < 1.0, `40x20 rect G1 error < 1° (got ${res.report.maxG1AngleDeg}°)`);

  const rectASegs = [
    [[0, 0, 8], [40, 0, 8]],
    [[40, 0, 8], [40, 20, 8]],
    [[40, 20, 8], [0, 20, 8]],
    [[0, 20, 8], [0, 0, 8]],
  ];
  const rectBSegs = [
    [[-10, -5, 24], [50, -5, 24]],
    [[50, -5, 24], [50, 25, 24]],
    [[50, 25, 24], [-10, 25, 24]],
    [[-10, 25, 24], [-10, -5, 24]],
  ];
  const errA = maxCurveToSegmentsError(res.brep.edges.filter(e => e.id.includes('_eu0_')).map(e => e.curve), rectASegs);
  const errB = maxCurveToSegmentsError(res.brep.edges.filter(e => e.id.includes('_eu1_')).map(e => e.curve), rectBSegs);
  assert.ok(errA < 1e-3, `40x20 rect Side A boundary error ${errA} mm < 1e-3 mm`);
  assert.ok(errB < 1e-3, `60x30 rect Side B boundary error ${errB} mm < 1e-3 mm`);

  // Verify every V-seam vertex on Side A lies strictly on one of the 4 actual rectangle corners (no mid-edge seams!).
  const cornersA = [[0, 0, 8], [40, 0, 8], [40, 20, 8], [0, 20, 8]];
  const v0Verts = res.brep.vertices.filter(v => v.id.includes('_v0_'));
  assert.equal(v0Verts.length, 4);
  for (const v of v0Verts) {
    const minCornerDist = Math.min(...cornersA.map(c => len3(sub3(v.point, c))));
    assert.ok(minCornerDist < 1e-4, `Seam vertex ${v.id} at [${v.point}] must sit on a true corner (dist=${minCornerDist})`);
  }

  // Also test 40x20 rectangle -> 20x20 square (mismatched corner arc-length fractions [0,1/3,1/2,5/6] vs [0,1/4,1/2,3/4])
  const sqB = makePlanarSheet('sqB', 10, 30, 0, 20, 24);
  const rectToSq = blendSurfaceSheet({
    id: 'rect_to_sq',
    sideA: { brep: outA.brep, edges: topEdgesA },
    sideB: { brep: sqB, edges: ['sqB.right', 'sqB.top', 'sqB.left', 'sqB.bottom'] },
    continuity: 'g1',
  });
  assert.equal(checkBrep(rectToSq.brep, { strict: true }).valid, true);
  assert.equal(rectToSq.report.faceCount, 4);
  const r2sErrA = maxCurveToSegmentsError(rectToSq.brep.edges.filter(e => e.id.includes('_eu0_')).map(e => e.curve), rectASegs);
  const r2sErrB = maxCurveToSegmentsError(rectToSq.brep.edges.filter(e => e.id.includes('_eu1_')).map(e => e.curve), [
    [[10, 0, 24], [30, 0, 24]],
    [[30, 0, 24], [30, 20, 24]],
    [[30, 20, 24], [10, 20, 24]],
    [[10, 20, 24], [10, 0, 24]],
  ]);
  assert.ok(r2sErrA < 1e-3, `rect-to-square Side A error ${r2sErrA} mm < 1e-3 mm`);
  assert.ok(r2sErrB < 1e-3, `rect-to-square Side B error ${r2sErrB} mm < 1e-3 mm`);
});

test('3. Smooth closed circular loops enforce C2/G1 continuity across all 4 strip seams ev_0..3 (#3756)', () => {
  const baseFeatures = [
    {
      id: 'sk1',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'circle',
      center: [0, 0],
      radius: 10,
    },
    { id: 'c1', kind: 'surface-extrude', sketch: 'sk1', distance: 12 },
    {
      id: 'sk2',
      kind: 'sketch',
      plane: { origin: [0, 0, 28], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'circle',
      center: [0, 0],
      radius: 18,
    },
    { id: 'c2', kind: 'surface-extrude', sketch: 'sk2', distance: 12 },
  ];
  const b1 = evalOut(baseFeatures, 'c1');
  const b2 = evalOut(baseFeatures, 'c2');
  const topEdges1 = b1.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 12) < 1e-3))
    .map(e => e.name)
    .filter(Boolean);
  const botEdges2 = b2.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 28) < 1e-3))
    .map(e => e.name)
    .filter(Boolean);

  const collar = blendSurfaceSheet({
    id: 'smooth_collar',
    sideA: { brep: b1.brep, edges: topEdges1 },
    sideB: { brep: b2.brep, edges: botEdges2 },
    continuity: 'g2',
  });
  assert.equal(checkBrep(collar.brep, { strict: true }).valid, true);
  assert.equal(collar.report.closedLoop, true);
  assert.equal(collar.report.faceCount, 4);
  assert.ok(collar.report.maxG1AngleDeg < 1.0, `Circular G2 collar maxG1AngleDeg=${collar.report.maxG1AngleDeg}° < 1°`);

  // Measure normal discontinuity across every strip seam ev_0..3 at multiple v stations!
  let maxSeamJumpDeg = 0;
  for (let i = 0; i < 4; i++) {
    const fCur = collar.brep.faces[i].surface;
    const fNext = collar.brep.faces[(i + 1) % 4].surface;
    for (const v of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const nLeft = surfaceNormalAt(fCur, 1 - 1e-5, v);
      const nRight = surfaceNormalAt(fNext, 1e-5, v);
      const cDot = Math.max(-1, Math.min(1, dot3(nLeft, nRight)));
      const deg = (Math.acos(cDot) * 180) / Math.PI;
      if (deg > maxSeamJumpDeg) maxSeamJumpDeg = deg;
    }
  }
  assert.ok(maxSeamJumpDeg < 0.25, `Smooth closed-loop seam normal jump ${maxSeamJumpDeg.toFixed(4)}° must be < 0.25°`);

  // Verify circular boundary radius accuracy < 1e-3 mm on both rims
  let maxRadErrA = 0;
  let maxRadErrB = 0;
  for (const e of collar.brep.edges) {
    if (!e.id.includes('_eu0_') && !e.id.includes('_eu1_')) continue;
    const isA = e.id.includes('_eu0_');
    const [t0, t1] = curveDomain(e.curve);
    for (let k = 0; k <= 20; k++) {
      const p = evaluateCurve(e.curve, t0 + ((t1 - t0) * k) / 20);
      const r = Math.hypot(p[0], p[1]);
      if (isA) maxRadErrA = Math.max(maxRadErrA, Math.abs(r - 10));
      else maxRadErrB = Math.max(maxRadErrB, Math.abs(r - 18));
    }
  }
  assert.ok(maxRadErrA < 1e-3, `Circle A radial error ${maxRadErrA} mm < 1e-3 mm`);
  assert.ok(maxRadErrB < 1e-3, `Circle B radial error ${maxRadErrB} mm < 1e-3 mm`);
});

test('4. Mixed corner counts: 40x20 rectangle to smooth circle & 3-edge U-chain to 2-edge L-chain (#3756)', () => {
  const features = [
    {
      id: 'skR',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [-20, -10],
      max: [20, 10],
    },
    { id: 'boxR', kind: 'extrude', sketch: 'skR', height: 6 },
    {
      id: 'skC',
      kind: 'sketch',
      plane: { origin: [0, 0, 26], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'circle',
      center: [0, 0],
      radius: 16,
    },
    { id: 'cylC', kind: 'surface-extrude', sketch: 'skC', distance: 10 },
  ];
  const bR = evalOut(features, 'boxR');
  const bC = evalOut(features, 'cylC');
  const rectEdges = bR.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 6) < 1e-3))
    .map(e => e.name);
  const circEdges = bC.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 26) < 1e-3))
    .map(e => e.name)
    .filter(Boolean);

  const r2c = blendSurfaceSheet({
    id: 'rect_to_circle',
    sideA: { brep: bR.brep, edges: rectEdges },
    sideB: { brep: bC.brep, edges: circEdges },
    continuity: 'g1',
  });
  assert.equal(checkBrep(r2c.brep, { strict: true }).valid, true);
  assert.equal(r2c.report.closedLoop, true);
  assert.equal(r2c.report.faceCount, 4);

  const errRect = maxCurveToSegmentsError(
    r2c.brep.edges.filter(e => e.id.includes('_eu0_')).map(e => e.curve),
    [
      [[-20, -10, 6], [20, -10, 6]],
      [[20, -10, 6], [20, 10, 6]],
      [[20, 10, 6], [-20, 10, 6]],
      [[-20, 10, 6], [-20, -10, 6]],
    ],
  );
  assert.ok(errRect < 1e-3, `rect-to-circle Side A error ${errRect} mm < 1e-3 mm`);

  // Open U-chain (3 edges, 2 corners) to L-chain (2 edges, 1 corner)
  const uSheet = makePlanarSheet('uSh', 0, 20, 0, 20, 0);
  const lSheet = makePlanarSheet('lSh', 0, 20, 0, 20, 16);
  const u2l = blendSurfaceSheet({
    id: 'u_to_l',
    sideA: { brep: uSheet, edges: ['uSh.bottom', 'uSh.right', 'uSh.top'] },
    sideB: { brep: lSheet, edges: ['lSh.bottom', 'lSh.right'] },
    continuity: 'g1',
  });
  assert.equal(checkBrep(u2l.brep, { strict: true }).valid, true);
  assert.equal(u2l.report.closedLoop, false);
  const errU = maxCurveToSegmentsError(
    u2l.brep.edges.filter(e => e.id.includes('_eu0_')).map(e => e.curve),
    [[[0, 0, 0], [20, 0, 0]], [[20, 0, 0], [20, 20, 0]], [[20, 20, 0], [0, 20, 0]]],
  );
  const errL = maxCurveToSegmentsError(
    u2l.brep.edges.filter(e => e.id.includes('_eu1_')).map(e => e.curve),
    [[[0, 0, 16], [20, 0, 16]], [[20, 0, 16], [20, 20, 16]]],
  );
  assert.ok(errU < 1e-3, `U-to-L Side A error ${errU} mm < 1e-3 mm`);
  assert.ok(errL < 1e-3, `U-to-L Side B error ${errL} mm < 1e-3 mm`);
});

test('5. Omitting referenceFace prioritizes sharedFaceId and DP normal/outward continuity without 90-deg tangent jumps (#3756)', () => {
  // (5a) Construct an adversarial 2-edge L-chain on a 3-face corner where brep.faces puts
  // wallX BEFORE top, and wallY AFTER top — so naive faceOpts[0] picks wallX (vertical) on edge0 and top (horizontal) on edge1!
  const p00 = [0, 0, 10], p20 = [20, 0, 10], p22 = [20, 20, 10], p02 = [0, 20, 10];
  const q00 = [0, 0, 0], q20 = [20, 0, 0], q22 = [20, 20, 0];
  const advCorner = buildBrep({
    source: { family: 'test', id: 'adv_corner' },
    vertices: [
      { id: 'v00', point: p00 }, { id: 'v20', point: p20 }, { id: 'v22', point: p22 }, { id: 'v02', point: p02 },
      { id: 'q00', point: q00 }, { id: 'q20', point: q20 }, { id: 'q22', point: q22 },
    ],
    edges: [
      { id: 'e_bot', name: 'e_bot', curve: lineCurve('c_bot', p00, p20), vertices: ['v00', 'v20'] },
      { id: 'e_rgt', name: 'e_rgt', curve: lineCurve('c_rgt', p20, p22), vertices: ['v20', 'v22'] },
      { id: 'e_top', name: 'e_top', curve: lineCurve('c_top', p22, p02), vertices: ['v22', 'v02'] },
      { id: 'e_lft', name: 'e_lft', curve: lineCurve('c_lft', p02, p00), vertices: ['v02', 'v00'] },
      { id: 'e_d0', name: 'e_d0', curve: lineCurve('c_d0', q00, p00), vertices: ['q00', 'v00'] },
      { id: 'e_d1', name: 'e_d1', curve: lineCurve('c_d1', q20, p20), vertices: ['q20', 'v20'] },
      { id: 'e_d2', name: 'e_d2', curve: lineCurve('c_d2', q22, p22), vertices: ['q22', 'v22'] },
      { id: 'e_q0', name: 'e_q0', curve: lineCurve('c_q0', q00, q20), vertices: ['q00', 'q20'] },
      { id: 'e_q1', name: 'e_q1', curve: lineCurve('c_q1', q20, q22), vertices: ['q20', 'q22'] },
    ],
    bodies: [{
      id: 'b_adv',
      kind: 'sheet',
      shells: [{
        id: 's_adv',
        closed: false,
        faces: [
          // wallFront is face[0] (touches e_bot only, vertical normal -Y)
          {
            id: 'f_front',
            name: 'wallFront',
            surface: planeSurface('s_front', q00, [20, 0, 0], [0, 0, 10]),
            sense: 'forward',
            loops: [{
              kind: 'outer',
              uses: [
                { edge: 'e_q0', sense: 'forward' },
                { edge: 'e_d1', sense: 'forward' },
                { edge: 'e_bot', sense: 'reversed' },
                { edge: 'e_d0', sense: 'reversed' },
              ],
            }],
          },
          // top is face[1] (shared by BOTH e_bot and e_rgt, horizontal normal +Z!)
          {
            id: 'f_top',
            name: 'topFace',
            surface: planeSurface('s_top', p00, [20, 0, 0], [0, 20, 0]),
            sense: 'forward',
            loops: [{
              kind: 'outer',
              uses: [
                { edge: 'e_bot', sense: 'forward' },
                { edge: 'e_rgt', sense: 'forward' },
                { edge: 'e_top', sense: 'forward' },
                { edge: 'e_lft', sense: 'forward' },
              ],
            }],
          },
          // wallRight is face[2] (touches e_rgt only, vertical normal +X)
          {
            id: 'f_right',
            name: 'wallRight',
            surface: planeSurface('s_right', q20, [0, 20, 0], [0, 0, 10]),
            sense: 'forward',
            loops: [{
              kind: 'outer',
              uses: [
                { edge: 'e_q1', sense: 'forward' },
                { edge: 'e_d2', sense: 'forward' },
                { edge: 'e_rgt', sense: 'reversed' },
                { edge: 'e_d1', sense: 'reversed' },
              ],
            }],
          },
        ],
      }],
    }],
  });
  assert.equal(checkBrep(advCorner, { strict: true }).valid, true);

  const targetSheet = makePlanarSheet('tgt5a', -10, 30, -10, 30, 24);
  const res5a = blendSurfaceSheet({
    id: 'shared_face_blend',
    sideA: { brep: advCorner, edges: ['e_bot', 'e_rgt'] }, // NO referenceFace!
    sideB: { brep: targetSheet, edges: ['tgt5a.bottom', 'tgt5a.right'] },
    continuity: 'g1',
  });
  assert.equal(checkBrep(res5a.brep, { strict: true }).valid, true);
  assert.equal(res5a.report.faceCount, 2);
  assert.ok(res5a.report.maxG1AngleDeg < 1.0, `sharedFaceId G1 error < 1° (got ${res5a.report.maxG1AngleDeg}°)`);
  // Both blend faces MUST leave horizontally along topFace (|Sv.z| ≈ 0 at v = 0, NOT vertical wallFront +Z!)
  for (const f of res5a.brep.faces) {
    const p0 = evaluateSurface(f.surface, 0.5, 0);
    const p1 = evaluateSurface(f.surface, 0.5, 1e-3);
    const sv = unit3(sub3(p1, p0));
    assert.ok(Math.abs(sv[2]) < 1e-2, `Face ${f.name} must leave horizontally along shared topFace, got Sv=[${sv}]`);
  }

  // (5b) Multi-face body with NO single globally shared face (topLeft + topRight coplanar split),
  // where naive faceOpts[0] alternates [wallLeft (vertical), topRight (horizontal)] -> DP must pick [topLeft, topRight]!
  const splitBody = buildBrep({
    source: { family: 'test', id: 'split_top' },
    vertices: [
      { id: 't0', point: [0, 0, 10] }, { id: 't1', point: [15, 0, 10] }, { id: 't2', point: [30, 0, 10] },
      { id: 't3', point: [30, 15, 10] }, { id: 't4', point: [15, 15, 10] }, { id: 't5', point: [0, 15, 10] },
      { id: 'b0', point: [0, 0, 0] }, { id: 'b1', point: [15, 0, 0] }, { id: 'b2', point: [30, 0, 0] },
    ],
    edges: [
      { id: 'e_l', name: 'e_l', curve: lineCurve('cl', [0, 0, 10], [15, 0, 10]), vertices: ['t0', 't1'] },
      { id: 'e_r', name: 'e_r', curve: lineCurve('cr', [15, 0, 10], [30, 0, 10]), vertices: ['t1', 't2'] },
      { id: 'e_mid', name: 'e_mid', curve: lineCurve('cm', [15, 0, 10], [15, 15, 10]), vertices: ['t1', 't4'] },
      { id: 'e_rt', name: 'e_rt', curve: lineCurve('crt', [30, 0, 10], [30, 15, 10]), vertices: ['t2', 't3'] },
      { id: 'e_tr', name: 'e_tr', curve: lineCurve('ctr', [30, 15, 10], [15, 15, 10]), vertices: ['t3', 't4'] },
      { id: 'e_tl', name: 'e_tl', curve: lineCurve('ctl', [15, 15, 10], [0, 15, 10]), vertices: ['t4', 't5'] },
      { id: 'e_lf', name: 'e_lf', curve: lineCurve('clf', [0, 15, 10], [0, 0, 10]), vertices: ['t5', 't0'] },
      { id: 'e_bl', name: 'e_bl', curve: lineCurve('cbl', [0, 0, 0], [15, 0, 0]), vertices: ['b0', 'b1'] },
      { id: 'e_br', name: 'e_br', curve: lineCurve('cbr', [15, 0, 0], [30, 0, 0]), vertices: ['b1', 'b2'] },
      { id: 'e_v0', name: 'e_v0', curve: lineCurve('cv0', [0, 0, 0], [0, 0, 10]), vertices: ['b0', 't0'] },
      { id: 'e_v1', name: 'e_v1', curve: lineCurve('cv1', [15, 0, 0], [15, 0, 10]), vertices: ['b1', 't1'] },
      { id: 'e_v2', name: 'e_v2', curve: lineCurve('cv2', [30, 0, 0], [30, 0, 10]), vertices: ['b2', 't2'] },
    ],
    bodies: [{
      id: 'b_split',
      kind: 'sheet',
      shells: [{
        id: 's_split',
        closed: false,
        faces: [
          // wallL FIRST so e_l has faceOpts = [wallL, topL]
          {
            id: 'f_wallL',
            name: 'wallL',
            surface: planeSurface('s_wl', [0, 0, 0], [15, 0, 0], [0, 0, 10]),
            sense: 'forward',
            loops: [{
              kind: 'outer',
              uses: [
                { edge: 'e_bl', sense: 'forward' },
                { edge: 'e_v1', sense: 'forward' },
                { edge: 'e_l', sense: 'reversed' },
                { edge: 'e_v0', sense: 'reversed' },
              ],
            }],
          },
          // topL
          {
            id: 'f_topL',
            name: 'topL',
            surface: planeSurface('s_tl', [0, 0, 10], [15, 0, 0], [0, 15, 0]),
            sense: 'forward',
            loops: [{
              kind: 'outer',
              uses: [
                { edge: 'e_l', sense: 'forward' },
                { edge: 'e_mid', sense: 'forward' },
                { edge: 'e_tl', sense: 'forward' },
                { edge: 'e_lf', sense: 'forward' },
              ],
            }],
          },
          // topR BEFORE wallR so e_r has faceOpts = [topR, wallR]
          {
            id: 'f_topR',
            name: 'topR',
            surface: planeSurface('s_tr', [15, 0, 10], [15, 0, 0], [0, 15, 0]),
            sense: 'forward',
            loops: [{
              kind: 'outer',
              uses: [
                { edge: 'e_r', sense: 'forward' },
                { edge: 'e_rt', sense: 'forward' },
                { edge: 'e_tr', sense: 'forward' },
                { edge: 'e_mid', sense: 'reversed' },
              ],
            }],
          },
          {
            id: 'f_wallR',
            name: 'wallR',
            surface: planeSurface('s_wr', [15, 0, 0], [15, 0, 0], [0, 0, 10]),
            sense: 'forward',
            loops: [{
              kind: 'outer',
              uses: [
                { edge: 'e_br', sense: 'forward' },
                { edge: 'e_v2', sense: 'forward' },
                { edge: 'e_r', sense: 'reversed' },
                { edge: 'e_v1', sense: 'reversed' },
              ],
            }],
          },
        ],
      }],
    }],
  });
  assert.equal(checkBrep(splitBody, { strict: true }).valid, true);

  // Target sheet at Y = -20..-5, Z = 10 (coplanar bridge)
  const tgt5b = makePlanarSheet('tgt5b', 0, 30, -25, -10, 10);
  const res5b = blendSurfaceSheet({
    id: 'dp_continuity_blend',
    sideA: { brep: splitBody, edges: ['e_l', 'e_r'] }, // No sharedFaceId, no referenceFace!
    sideB: { brep: tgt5b, edges: ['tgt5b.top'] },
    continuity: 'g1',
  });
  assert.equal(checkBrep(res5b.brep, { strict: true }).valid, true);
  assert.ok(res5b.report.maxG1AngleDeg < 1.0, `DP continuity maxG1AngleDeg=${res5b.report.maxG1AngleDeg}° < 1°`);
  // Verify outward departure direction is consistent across BOTH halves of the chain (no 90° flip between e_l and e_r!)
  const s0 = res5b.brep.faces[0].surface;
  const svLeft = unit3(sub3(evaluateSurface(s0, 0.2, 1e-3), evaluateSurface(s0, 0.2, 0)));
  const svRight = unit3(sub3(evaluateSurface(s0, 0.8, 1e-3), evaluateSurface(s0, 0.8, 0)));
  assert.ok(dot3(svLeft, svRight) > 0.999, `Consistent departure tangent across multi-face chain: left=[${svLeft}], right=[${svRight}]`);
});

test('6. Signed multi-sample G1 measurement detects Side B mismatch and 180-deg normal inversions honestly (#3756)', () => {
  const plateA = makePlanarSheet('pA', 0, 20, -12, 0, 0);
  const plateB = makePlanarSheet('pB', 0, 20, 12, 24, 0);

  // Baseline smooth G1 bridge: Side A + Side B both match (0°)
  const smooth = blendSurfaceSheet({
    id: 'g1_clean',
    sideA: { brep: plateA, edges: ['pA.top'] },
    sideB: { brep: plateB, edges: ['pB.bottom'] },
    continuity: 'g1',
  });
  assert.equal(checkBrep(smooth.brep, { strict: true }).valid, true);
  assert.ok(smooth.report.maxG1AngleDeg < 0.5, `Clean G1 bridge angle=${smooth.report.maxG1AngleDeg}° < 0.5°`);

  // Side B 180-deg flip ONLY (Side A remains 0°): MUST report ~180°, NEVER 0°!
  const flippedB = blendSurfaceSheet({
    id: 'g1_flip_b',
    sideA: { brep: plateA, edges: ['pA.top'] },
    sideB: { brep: plateB, edges: ['pB.bottom'] },
    continuity: 'g1',
    flipB: true,
  });
  assert.equal(checkBrep(flippedB.brep, { strict: true }).valid, true);
  assert.ok(
    flippedB.report.maxG1AngleDeg > 170,
    `flipB=true MUST be detected on Side B as ~180° inversion (got ${flippedB.report.maxG1AngleDeg}°)`,
  );

  // Side A 180-deg flip ONLY: MUST report ~180°, NOT masked to 0° by Math.abs(dot)!
  const flippedA = blendSurfaceSheet({
    id: 'g1_flip_a',
    sideA: { brep: plateA, edges: ['pA.top'] },
    sideB: { brep: plateB, edges: ['pB.bottom'] },
    continuity: 'g1',
    flipA: true,
  });
  assert.equal(checkBrep(flippedA.brep, { strict: true }).valid, true);
  assert.ok(
    flippedA.report.maxG1AngleDeg > 170,
    `flipA=true MUST be detected on Side A as ~180° inversion (got ${flippedA.report.maxG1AngleDeg}°)`,
  );

  // Parameter guard: non-finite / non-positive tolerance rejected cleanly
  for (const badTol of [0, -1e-3, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => blendSurfaceSheet({
        sideA: { brep: plateA, edges: ['pA.top'] },
        sideB: { brep: plateB, edges: ['pB.bottom'] },
        tolerance: badTol,
      }),
      BlendSurfaceError,
    );
  }
});

test('7. Tilted off-origin 10:1 slender rectangle (100x10 mm) & reversed circle-to-rect Case 3 (#3756)', () => {
  // Off-origin tilted frame: origin=[15, -20, 12], normal=[-0.6, 0, 0.8], xAxis=[0.8, 0, 0.6], yAxis=[0, 1, 0]
  const features = [
    {
      id: 'skTiltA',
      kind: 'sketch',
      plane: { origin: [15, -20, 12], normal: [-0.6, 0, 0.8], xAxis: [0.8, 0, 0.6] },
      profile: 'rectangle',
      min: [0, 0],
      max: [100, 10],
    },
    { id: 'boxTiltA', kind: 'extrude', sketch: 'skTiltA', height: 6 },
    {
      id: 'skTiltB',
      kind: 'sketch',
      plane: { origin: [15 - 0.6 * 24, -20, 12 + 0.8 * 24], normal: [-0.6, 0, 0.8], xAxis: [0.8, 0, 0.6] },
      profile: 'rectangle',
      min: [-5, -5],
      max: [105, 15],
    },
    { id: 'boxTiltB', kind: 'extrude', sketch: 'skTiltB', height: 6 },
  ];
  const outA = evalOut(features, 'boxTiltA');
  const outB = evalOut(features, 'boxTiltB');

  // Identify top face edges of boxTiltA (plane dot(p - (origin + 6*n), n) ≈ 0)
  const n = [-0.6, 0, 0.8];
  const oA = [15 - 0.6 * 6, -20, 12 + 0.8 * 6];
  const oB = [15 - 0.6 * 24, -20, 12 + 0.8 * 24];
  const onPlane = (e, o) => e.curve.controlPoints.every(p => Math.abs(dot3(sub3(p, o), n)) < 1e-3);
  const edgesA = outA.brep.edges.filter(e => onPlane(e, oA)).map(e => e.name);
  const edgesB = outB.brep.edges.filter(e => onPlane(e, oB)).map(e => e.name);
  assert.equal(edgesA.length, 4);
  assert.equal(edgesB.length, 4);

  const res = blendSurfaceSheet({
    id: 'tilted_slender',
    sideA: { brep: outA.brep, edges: edgesA },
    sideB: { brep: outB.brep, edges: edgesB },
    continuity: 'g1',
  });
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.report.closedLoop, true);
  assert.equal(res.report.faceCount, 4);
  assert.ok(res.report.maxG1AngleDeg < 1.0, `Tilted 10:1 slender rect G1=${res.report.maxG1AngleDeg}° < 1°`);

  // Verify exact boundary reproduction on tilted 100x10 rectangle
  const xAx = [0.8, 0, 0.6];
  const yAx = [0, 1, 0];
  const ptOn = (o, u, v) => [
    o[0] + xAx[0] * u + yAx[0] * v,
    o[1] + xAx[1] * u + yAx[1] * v,
    o[2] + xAx[2] * u + yAx[2] * v,
  ];
  const segsA = [
    [ptOn(oA, 0, 0), ptOn(oA, 100, 0)],
    [ptOn(oA, 100, 0), ptOn(oA, 100, 10)],
    [ptOn(oA, 100, 10), ptOn(oA, 0, 10)],
    [ptOn(oA, 0, 10), ptOn(oA, 0, 0)],
  ];
  const errA = maxCurveToSegmentsError(res.brep.edges.filter(e => e.id.includes('_eu0_')).map(e => e.curve), segsA);
  assert.ok(errA < 1e-3, `Tilted 10:1 slender rect Side A error ${errA} mm < 1e-3 mm`);

  // Reversed Case 3: smooth circle on Side A -> 40x20 rectangle on Side B
  const circRectFeatures = [
    {
      id: 'skC',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'circle',
      center: [0, 0],
      radius: 16,
    },
    { id: 'cylA', kind: 'surface-extrude', sketch: 'skC', distance: 10 },
    {
      id: 'skR',
      kind: 'sketch',
      plane: { origin: [0, 0, 26], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [-20, -10],
      max: [20, 10],
    },
    { id: 'boxB', kind: 'extrude', sketch: 'skR', height: 6 },
  ];
  const cA = evalOut(circRectFeatures, 'cylA');
  const rB = evalOut(circRectFeatures, 'boxB');
  const cEdges = cA.brep.edges.filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 10) < 1e-3)).map(e => e.name).filter(Boolean);
  const rEdges = rB.brep.edges.filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 26) < 1e-3)).map(e => e.name);
  const c2r = blendSurfaceSheet({
    id: 'circle_to_rect',
    sideA: { brep: cA.brep, edges: cEdges },
    sideB: { brep: rB.brep, edges: rEdges },
    continuity: 'g1',
  });
  assert.equal(checkBrep(c2r.brep, { strict: true }).valid, true);
  assert.equal(c2r.report.faceCount, 4);
  const errRectB = maxCurveToSegmentsError(
    c2r.brep.edges.filter(e => e.id.includes('_eu1_')).map(e => e.curve),
    [
      [[-20, -10, 26], [20, -10, 26]],
      [[20, -10, 26], [20, 10, 26]],
      [[20, 10, 26], [-20, 10, 26]],
      [[-20, 10, 26], [-20, -10, 26]],
    ],
  );
  assert.ok(errRectB < 1e-3, `circle-to-rect Side B error ${errRectB} mm < 1e-3 mm`);
});

test('8. Single-corner closed teardrop loop exercises multi-strip smooth-run Boehm splitting with C2 interior seams (#3756)', () => {
  // Build a single-edge closed cubic Bézier teardrop at Z = zVal with a sharp G0 apex at (0, 0, zVal)
  const makeTeardropBrep = (id, scaleXY, zVal) => {
    const p0 = [0, 0, zVal];
    const p1 = [20 * scaleXY, 15 * scaleXY, zVal];
    const p2 = [20 * scaleXY, -15 * scaleXY, zVal];
    const curve = {
      kind: 'curve',
      id: `${id}_c`,
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [p0, p1, p2, p0],
      weights: [1, 1, 1, 1],
    };
    const surf = planeSurface(`${id}_s`, [-25 * scaleXY, -25 * scaleXY, zVal], [50 * scaleXY, 0, 0], [0, 50 * scaleXY, 0]);
    return buildBrep({
      source: { family: 'test', id },
      vertices: [{ id: `${id}_v0`, point: p0 }],
      edges: [{ id: `${id}_e0`, name: `${id}.loop`, curve, vertices: [`${id}_v0`, `${id}_v0`] }],
      bodies: [{
        id: `${id}_body`,
        kind: 'sheet',
        shells: [{
          id: `${id}_shell`,
          closed: false,
          faces: [{
            id: `${id}_f0`,
            name: `${id}.face`,
            surface: surf,
            sense: 'forward',
            loops: [{ kind: 'outer', uses: [{ edge: `${id}_e0`, sense: 'forward' }] }],
          }],
        }],
      }],
    });
  };

  const tdA = makeTeardropBrep('tdA', 1.0, 0);
  const tdB = makeTeardropBrep('tdB', 1.3, 18);
  const res = blendSurfaceSheet({
    id: 'teardrop_blend',
    sideA: { brep: tdA, edges: ['tdA.loop'] },
    sideB: { brep: tdB, edges: ['tdB.loop'] },
    continuity: 'g0',
  });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `teardrop strict B-rep valid: ${chk.issues.map(i => i.message).join('; ')}`);
  assert.equal(res.report.closedLoop, true);
  assert.equal(res.report.faceCount, 4);

  // Verify the 3 smooth interior seams (between faces 0-1, 1-2, 2-3) have < 0.25° normal jump!
  let maxInteriorSeamDeg = 0;
  for (let i = 0; i < 3; i++) {
    const fCur = res.brep.faces[i].surface;
    const fNext = res.brep.faces[i + 1].surface;
    for (const v of [0.2, 0.5, 0.8]) {
      const nL = surfaceNormalAt(fCur, 1 - 1e-5, v);
      const nR = surfaceNormalAt(fNext, 1e-5, v);
      const deg = (Math.acos(Math.max(-1, Math.min(1, dot3(nL, nR)))) * 180) / Math.PI;
      if (deg > maxInteriorSeamDeg) maxInteriorSeamDeg = deg;
    }
  }
  assert.ok(maxInteriorSeamDeg < 0.25, `Teardrop smooth-run interior seam jump ${maxInteriorSeamDeg.toFixed(4)}° < 0.25°`);

  // Verify apex corner vertex sits accurately at (0, 0, 0) on Side A and (0, 0, 18) on Side B
  const vA0 = res.brep.vertices.find(v => v.id === 'teardrop_blend_v0_0');
  const vB0 = res.brep.vertices.find(v => v.id === 'teardrop_blend_v1_0');
  assert.ok(vA0 && len3(sub3(vA0.point, [0, 0, 0])) < 1e-4, `Apex A exact at origin, got [${vA0?.point}]`);
  assert.ok(vB0 && len3(sub3(vB0.point, [0, 0, 18])) < 1e-4, `Apex B exact at (0,0,18), got [${vB0?.point}]`);
});

test('9. Chamfered 5-corner <-> 4-corner closed & open Case 3 merges preserve strict b-monotonicity without wrap-around or fold-back (#3756)', () => {
  const makePolygonSheet = (id, pts2d, zVal) => {
    const xs = pts2d.map(p => p[0]);
    const ys = pts2d.map(p => p[1]);
    const minX = Math.min(...xs) - 5;
    const minY = Math.min(...ys) - 5;
    const maxX = Math.max(...xs) + 5;
    const maxY = Math.max(...ys) + 5;
    const surf = planeSurface(`${id}_s`, [minX, minY, zVal], [maxX - minX, 0, 0], [0, maxY - minY, 0]);
    const n = pts2d.length;
    const pts3 = pts2d.map(([x, y]) => [x, y, zVal]);
    const vertices = pts3.map((p, i) => ({ id: `${id}_v${i}`, point: p }));
    const edges = pts3.map((p, i) => {
      const nxt = pts3[(i + 1) % n];
      return {
        id: `${id}_e${i}`,
        name: `${id}.e${i}`,
        curve: lineCurve(`${id}_c${i}`, p, nxt),
        vertices: [`${id}_v${i}`, `${id}_v${(i + 1) % n}`],
      };
    });
    return buildBrep({
      source: { family: 'test', id },
      vertices,
      edges,
      bodies: [{
        id: `${id}_body`,
        kind: 'sheet',
        shells: [{
          id: `${id}_shell`,
          closed: false,
          faces: [{
            id: `${id}_f0`,
            name: `${id}.face`,
            surface: surf,
            sense: 'forward',
            loops: [{
              kind: 'outer',
              uses: edges.map(e => ({ edge: e.id, sense: 'forward' })),
            }],
          }],
        }],
      }],
    });
  };

  const curveArcLength = c => {
    const [t0, t1] = curveDomain(c);
    let total = 0;
    let prev = evaluateCurve(c, t0);
    for (let i = 1; i <= 32; i++) {
      const p = evaluateCurve(c, t0 + ((t1 - t0) * i) / 32);
      total += len3(sub3(p, prev));
      prev = p;
    }
    return total;
  };

  // (9a) Closed 5-corner chamfered 100x100 square (0.2 mm chamfer at corner (100,0)) -> 4-corner 100.3x100 rect
  // Side A corners: (0,0), (99.8,0), (100,0.2), (100,100), (0,100) => s ≈ 0, 0.2496, 0.2503, 0.5, 0.75
  // Side B corners: (0,0), (100.3,0), (100.3,100), (0,100) => s ≈ 0, 0.25037, 0.5000, 0.75037
  const chamf5Pts = [[0, 0], [99.8, 0], [100, 0.2], [100, 100], [0, 100]];
  const sq4Pts = [[0, 0], [100.3, 0], [100.3, 100], [0, 100]];
  const chamf5Brep = makePolygonSheet('ch5', chamf5Pts, 0);
  const sq4Brep = makePolygonSheet('sq4', sq4Pts, 20);

  const res5to4 = blendSurfaceSheet({
    id: 'chamf5_to_sq4',
    sideA: { brep: chamf5Brep, edges: ['ch5.e0', 'ch5.e1', 'ch5.e2', 'ch5.e3', 'ch5.e4'] },
    sideB: { brep: sq4Brep, edges: ['sq4.e0', 'sq4.e1', 'sq4.e2', 'sq4.e3'] },
    continuity: 'g0',
  });
  assert.equal(checkBrep(res5to4.brep, { strict: true }).valid, true);
  assert.equal(res5to4.report.closedLoop, true);
  assert.equal(res5to4.report.faceCount, 5);
  const eu1_5to4 = res5to4.brep.edges.filter(e => e.id.includes('_eu1_')).map(e => e.curve);
  const totalLenB_5to4 = eu1_5to4.reduce((acc, c) => acc + curveArcLength(c), 0);
  assert.ok(
    Math.abs(totalLenB_5to4 - 400.6) < 0.2,
    `5->4 Side B total arc length must equal true perimeter 400.6 mm (no 360° wrap-around!), got ${totalLenB_5to4.toFixed(3)} mm`,
  );
  const segsChamf5 = chamf5Pts.map((p, i) => {
    const q = chamf5Pts[(i + 1) % 5];
    return [[p[0], p[1], 0], [q[0], q[1], 0]];
  });
  const segsSq4 = sq4Pts.map((p, i) => {
    const q = sq4Pts[(i + 1) % 4];
    return [[p[0], p[1], 20], [q[0], q[1], 20]];
  });
  assert.ok(maxCurveToSegmentsError(res5to4.brep.edges.filter(e => e.id.includes('_eu0_')).map(e => e.curve), segsChamf5) < 1e-3);
  assert.ok(maxCurveToSegmentsError(eu1_5to4, segsSq4) < 1e-3);

  // (9b) Reversed: 4-corner square on Side A -> 5-corner chamfered square on Side B
  // Tests two cB chamfer corners within 1e-3 of the same cA corner without overwriting/dropping either corner!
  const res4to5 = blendSurfaceSheet({
    id: 'sq4_to_chamf5',
    sideA: { brep: sq4Brep, edges: ['sq4.e0', 'sq4.e1', 'sq4.e2', 'sq4.e3'] },
    sideB: { brep: chamf5Brep, edges: ['ch5.e0', 'ch5.e1', 'ch5.e2', 'ch5.e3', 'ch5.e4'] },
    continuity: 'g0',
  });
  assert.equal(checkBrep(res4to5.brep, { strict: true }).valid, true);
  assert.equal(res4to5.report.faceCount, 5);
  const eu1_4to5 = res4to5.brep.edges.filter(e => e.id.includes('_eu1_')).map(e => e.curve);
  const totalLenB_4to5 = eu1_4to5.reduce((acc, c) => acc + curveArcLength(c), 0);
  const expectedChamfPerim = 99.8 + Math.hypot(0.2, 0.2) + 99.8 + 100 + 100;
  assert.ok(
    Math.abs(totalLenB_4to5 - expectedChamfPerim) < 0.2,
    `4->5 Side B total arc length must equal ${expectedChamfPerim.toFixed(3)} mm, got ${totalLenB_4to5.toFixed(3)} mm`,
  );
  assert.ok(maxCurveToSegmentsError(eu1_4to5, segsChamf5) < 1e-3);

  // (9c) Open chamfered 3-segment L-chain (cA=[0.4995, 0.5005]) -> 2-segment asymmetric L-chain (cB=[0.5008])
  // Verifies zero fold-back strip on open Case 3!
  const openA = makePolygonSheet('opA', [[0, 0], [19.98, 0], [20, 0.02], [20, 20], [0, 20]], 0);
  const openB = makePolygonSheet('opB', [[0, 0], [20.06, 0], [20.06, 19.94], [0, 19.94]], 15);
  const resOpen = blendSurfaceSheet({
    id: 'open_chamf_3to2',
    sideA: { brep: openA, edges: ['opA.e0', 'opA.e1', 'opA.e2'] },
    sideB: { brep: openB, edges: ['opB.e0', 'opB.e1'] },
    continuity: 'g0',
  });
  assert.equal(checkBrep(resOpen.brep, { strict: true }).valid, true);
  assert.equal(resOpen.report.closedLoop, false);
  const eu1_open = resOpen.brep.edges.filter(e => e.id.includes('_eu1_')).map(e => e.curve);
  const totalLenB_open = eu1_open.reduce((acc, c) => acc + curveArcLength(c), 0);
  assert.ok(
    Math.abs(totalLenB_open - 40.0) < 0.05,
    `Open 3->2 Side B total arc length must equal 40.0 mm (zero fold-back!), got ${totalLenB_open.toFixed(4)} mm`,
  );
  assert.ok(maxCurveToSegmentsError(eu1_open, [
    [[0, 0, 15], [20.06, 0, 15]],
    [[20.06, 0, 15], [20.06, 19.94, 15]],
  ]) < 1e-3);
});

test('10. #5317: adjacent sheets sharing a coincident boundary edge auto-extract opposing non-touching chains for valid G1 blend', () => {
  const R = 15, H = 30, w = Math.SQRT1_2;
  const makeArc = (id, z) => ({
    kind: 'curve', id, degree: 2,
    knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    controlPoints: [[R, 0, z], [R, R, z], [0, R, z], [-R, R, z], [-R, 0, z]],
    weights: [1, w, 1, w, 1],
  });
  const arc = makeArc('a0', 0);
  const surf = {
    kind: 'surface', id: 's0', degreeU: 2, degreeV: 1,
    knotsU: [...arc.knots], knotsV: [0, 0, 1, 1],
    controlPoints: arc.controlPoints.map(p => [p, [p[0], p[1], H]]),
    weights: arc.weights.map(wt => [wt, wt]),
  };
  const semi = buildBrep({
    source: { family: 'test', id: 'semi5317' },
    vertices: [
      { id: 'v0', point: [R, 0, 0] }, { id: 'v1', point: [-R, 0, 0] },
      { id: 'v2', point: [-R, 0, H] }, { id: 'v3', point: [R, 0, H] },
    ],
    edges: [
      { id: 'e0', name: 'e0', curve: arc, vertices: ['v0', 'v1'] },
      { id: 'e1', name: 'e1', curve: lineCurve('e1', [-R, 0, 0], [-R, 0, H]), vertices: ['v1', 'v2'] },
      { id: 'e2', name: 'e2', curve: makeArc('e2', H), vertices: ['v3', 'v2'] },
      { id: 'e3', name: 'e3', curve: lineCurve('e3', [R, 0, 0], [R, 0, H]), vertices: ['v0', 'v3'] },
    ],
    bodies: [{ id: 'b0', kind: 'sheet', shells: [{ id: 'sh0', closed: false, faces: [{
      id: 'f0', name: 'f0', surface: surf, sense: 'forward',
      loops: [{ kind: 'outer', uses: [
        { edge: 'e0', sense: 'forward' }, { edge: 'e1', sense: 'forward' },
        { edge: 'e2', sense: 'reversed' }, { edge: 'e3', sense: 'reversed' },
      ] }],
    }] }] }],
  });
  const ruled = ruledSurface({ id: 'r5317', chain: { brep: semi, edges: ['e1'] }, directionMode: 'tangent', length: 18.5 });
  const bl = blendSurfaceSheet({
    id: 'bl5317',
    sideA: { brep: semi, edges: ['e0', 'e1', 'e2', 'e3'] },
    sideB: { brep: ruled.brep, edges: ruled.brep.edges.map(e => e.name) },
    continuity: 'g1',
  });
  assert.equal(checkBrep(bl.brep, { strict: true }).valid, true);
  assert.equal(bl.report.closedLoop, false);
  assert.ok(bl.report.maxG1AngleDeg < 1.0, `expected G1 < 1 deg, got ${bl.report.maxG1AngleDeg}`);
});
