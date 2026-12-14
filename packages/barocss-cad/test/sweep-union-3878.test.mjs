import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  outputOf,
  tessellateBrep,
} from '../dist/index.js';
import { parseClosedPlanarLineArcPath } from '../dist/brep/exact-closed-planar-sweep.js';

const R = 25;
const PIPE_R = 4;
const RECT_W = 8;
const RECT_H = 6;

// Exact closed-form Pappus volumes for circular path R = 25, Pipe Ø8 (r = 4), Rect 8×6 (or 6×8):
// Symmetric cross-sections have centroid at r = R, so V = 2 * pi * R * A.
const CAP_AREA = PIPE_R * PIPE_R * Math.acos(3 / 4) - 3 * Math.sqrt(PIPE_R * PIPE_R - 9);
const A_UNION = RECT_W * RECT_H + 2 * CAP_AREA;
const A_INTERSECT = Math.PI * PIPE_R * PIPE_R - 2 * CAP_AREA;
const A_PIPE_MINUS_RECT = 2 * CAP_AREA;
const V_UNION_EXACT = 2 * Math.PI * R * A_UNION;
const V_INTERSECT_EXACT = 2 * Math.PI * R * A_INTERSECT;
const V_DIFF_EXACT = 2 * Math.PI * R * A_PIPE_MINUS_RECT;

function makeDeg2CirclePath(radius = R, phaseDeg = 0, basis = { e1: [1, 0, 0], e2: [0, 1, 0], origin: [0, 0, 0] }) {
  const rad = (phaseDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const { e1, e2, origin } = basis;
  const map = ([x, y]) => {
    const rx = c * x - s * y;
    const ry = s * x + c * y;
    return [
      origin[0] + rx * e1[0] + ry * e2[0],
      origin[1] + rx * e1[1] + ry * e2[1],
      origin[2] + rx * e1[2] + ry * e2[2],
    ];
  };
  const w = Math.SQRT1_2;
  const raw = [
    [radius, 0], [radius, radius], [0, radius], [-radius, radius],
    [-radius, 0], [-radius, -radius], [0, -radius], [radius, -radius], [radius, 0],
  ];
  const controlPoints = raw.map(map);
  const startTan = map([0, 1]).map((v, i) => v - origin[i]);
  const startRad = map([-1, 0]).map((v, i) => v - origin[i]);
  return {
    path: {
      degree: 2,
      knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
      controlPoints,
      weights: [1, w, 1, w, 1, w, 1, w, 1],
    },
    plane: {
      origin: controlPoints[0],
      normal: startTan,
      xAxis: startRad,
    },
  };
}

/**
 * Exact rational degree-elevation of a 4-quarter circular path from degree 2 (1, wq, 1)
 * to degree 3 (1, (1+2wq)/3, (1+2wq)/3, 1), matching 3D skeleton path exports.
 */
function elevateQuadToCubicPath(quadPath, weightGauge = 1) {
  const { controlPoints: qP, weights: qW, knots: qK } = quadPath;
  const spanCount = (qP.length - 1) / 2;
  const controlPoints = [qP[0]];
  const weights = [weightGauge];
  const knots = [qK[2], qK[2], qK[2], qK[2]];
  for (let s = 0; s < spanCount; s++) {
    const p0 = qP[2 * s];
    const p1 = qP[2 * s + 1];
    const p2 = qP[2 * s + 2];
    const wq = qW[2 * s + 1] / qW[2 * s];
    const denom = 1 + 2 * wq;
    const wMid = (denom / 3) * weightGauge;
    const c1 = [
      (p0[0] + 2 * wq * p1[0]) / denom,
      (p0[1] + 2 * wq * p1[1]) / denom,
      (p0[2] + 2 * wq * p1[2]) / denom,
    ];
    const c2 = [
      (p2[0] + 2 * wq * p1[0]) / denom,
      (p2[1] + 2 * wq * p1[1]) / denom,
      (p2[2] + 2 * wq * p1[2]) / denom,
    ];
    controlPoints.push(c1, c2, p2);
    weights.push(wMid, wMid, weightGauge);
    const kEnd = qK[2 * s + 3];
    if (s === spanCount - 1) {
      knots.push(kEnd, kEnd, kEnd, kEnd);
    } else {
      knots.push(kEnd, kEnd, kEnd);
    }
  }
  return { degree: 3, knots, controlPoints, weights };
}

function makeDeg3CirclePath(radius = R, phaseDeg = 0, basis = { e1: [1, 0, 0], e2: [0, 1, 0], origin: [0, 0, 0] }, weightGauge = 1) {
  const deg2 = makeDeg2CirclePath(radius, phaseDeg, basis);
  return {
    path: elevateQuadToCubicPath(deg2.path, weightGauge),
    plane: deg2.plane,
  };
}

function makeDeg3SlotPath(halfLen = 20, arcR = 10) {
  const wq = Math.SQRT1_2;
  const denom = 1 + 2 * wq;
  const wMid = denom / 3;
  const lineSpan = (a, b) => ({
    c1: [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3],
    c2: [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3],
    p3: b,
    w1: 1,
    w2: 1,
  });
  const arcSpan = (p0, q1, p2) => ({
    c1: [(p0[0] + 2 * wq * q1[0]) / denom, (p0[1] + 2 * wq * q1[1]) / denom, (p0[2] + 2 * wq * q1[2]) / denom],
    c2: [(p2[0] + 2 * wq * q1[0]) / denom, (p2[1] + 2 * wq * q1[1]) / denom, (p2[2] + 2 * wq * q1[2]) / denom],
    p3: p2,
    w1: wMid,
    w2: wMid,
  });
  const p0 = [halfLen, arcR, 0];
  const p1 = [-halfLen, arcR, 0];
  const p2 = [-halfLen - arcR, 0, 0];
  const p3 = [-halfLen, -arcR, 0];
  const p4 = [halfLen, -arcR, 0];
  const p5 = [halfLen + arcR, 0, 0];
  const spans = [
    lineSpan(p0, p1),
    arcSpan(p1, [-halfLen - arcR, arcR, 0], p2),
    arcSpan(p2, [-halfLen - arcR, -arcR, 0], p3),
    lineSpan(p3, p4),
    arcSpan(p4, [halfLen + arcR, -arcR, 0], p5),
    arcSpan(p5, [halfLen + arcR, arcR, 0], p0),
  ];
  const controlPoints = [p0];
  const weights = [1];
  const knots = [0, 0, 0, 0];
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    controlPoints.push(sp.c1, sp.c2, sp.p3);
    weights.push(sp.w1, sp.w2, 1);
    const u = (i + 1) / spans.length;
    if (i === spans.length - 1) knots.push(1, 1, 1, 1);
    else knots.push(u, u, u);
  }
  return {
    path: { degree: 3, knots, controlPoints, weights },
    plane: { origin: p0, normal: [-1, 0, 0], xAxis: [0, -1, 0] },
  };
}

function buildSweepBoolean({
  pipeSetup,
  rectSetup,
  rectW = RECT_W,
  rectH = RECT_H,
  pipeRadius = PIPE_R,
  pipeWall = 0,
  op = 'union',
  order = 'pipe-first',
}) {
  const pipeSketch = pipeWall > 0
    ? {
        id: 'sk_pipe',
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: pipeRadius,
        plane: pipeSetup.plane,
        holes: [[
          { kind: 'arc', start: [pipeRadius - pipeWall, 0], center: [0, 0], direction: 'cw' },
          { kind: 'arc', start: [-(pipeRadius - pipeWall), 0], center: [0, 0], direction: 'cw' },
        ]],
      }
    : {
        id: 'sk_pipe',
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: pipeRadius,
        plane: pipeSetup.plane,
      };
  const rectSketch = {
    id: 'sk_rect',
    kind: 'sketch',
    profile: 'rectangle',
    min: [-rectW / 2, -rectH / 2],
    max: [rectW / 2, rectH / 2],
    plane: rectSetup.plane,
  };
  const target = order === 'pipe-first' ? 'pipe' : 'rect';
  const tool = order === 'pipe-first' ? 'rect' : 'pipe';
  const part = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      pipeSketch,
      { id: 'pipe', kind: 'sweep-curve', sketch: 'sk_pipe', path: pipeSetup.path },
      rectSketch,
      { id: 'rect', kind: 'sweep-curve', sketch: 'sk_rect', path: rectSetup.path },
      { id: 'combined', kind: op, target, tool },
    ],
  };
  const snap = evaluateCadPart(part);
  return outputOf(snap, 'combined').brep;
}

function assertCleanManifoldMesh(brep, expectedVolume, label) {
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `${label}: strict B-rep check failed: ${report.issues.join('; ')}`);

  const volume = brepMassProperties(brep, 1).volume;
  assert.ok(
    Math.abs(volume - expectedVolume) < 1e-3,
    `${label}: volume ${volume.toFixed(6)} deviates from exact ${expectedVolume.toFixed(6)}`,
  );

  const mesh = tessellateBrep(brep);
  const { positions, normals, indices } = mesh;
  assert.ok(indices.length >= 3, `${label}: empty tessellation`);

  let flippedNormals = 0;
  const planarTris = [];
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t];
    const i1 = indices[t + 1];
    const i2 = indices[t + 2];
    const ax = positions[3 * i0], ay = positions[3 * i0 + 1], az = positions[3 * i0 + 2];
    const bx = positions[3 * i1], by = positions[3 * i1 + 1], bz = positions[3 * i1 + 2];
    const cx = positions[3 * i2], cy = positions[3 * i2 + 1], cz = positions[3 * i2 + 2];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const len2x = Math.hypot(nx, ny, nz);
    if (len2x < 1e-10) continue;
    const tnx = nx / len2x, tny = ny / len2x, tnz = nz / len2x;
    const dotN = tnx * normals[3 * i0] + tny * normals[3 * i0 + 1] + tnz * normals[3 * i0 + 2];
    if (dotN < -1e-4) flippedNormals++;
    if (Math.abs(tnz) > 0.995) {
      planarTris.push({
        c: [(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3],
        n: [tnx, tny, tnz],
        a: [ax, ay, az],
        b: [bx, by, bz],
        d: [cx, cy, cz],
      });
    }
  }
  assert.equal(flippedNormals, 0, `${label}: detected ${flippedNormals} inverted-normal triangles`);

  // Ensure zero overlapping coplanar triangles (Z-fighting check) on planar annular faces.
  let coplanarOverlaps = 0;
  for (let i = 0; i < planarTris.length; i++) {
    const A = planarTris[i];
    for (let j = i + 1; j < planarTris.length; j++) {
      const B = planarTris[j];
      if (Math.abs(A.c[2] - B.c[2]) > 0.02) continue;
      const [px, py] = A.c;
      const [[x0, y0], [x1, y1], [x2, y2]] = [B.a, B.b, B.d];
      const d1 = (px - x1) * (y0 - y1) - (x0 - x1) * (py - y1);
      const d2 = (px - x2) * (y1 - y2) - (x1 - x2) * (py - y2);
      const d3 = (px - x0) * (y2 - y0) - (x2 - x0) * (py - y0);
      const hasNeg = d1 < -1e-5 || d2 < -1e-5 || d3 < -1e-5;
      const hasPos = d1 > 1e-5 || d2 > 1e-5 || d3 > 1e-5;
      if (!(hasNeg && hasPos)) coplanarOverlaps++;
    }
  }
  assert.equal(coplanarOverlaps, 0, `${label}: detected ${coplanarOverlaps} overlapping coplanar triangles`);
}

test('Pipe Ø8 ∪ Sweep 8×6 and 6×8 on degree-3 rational circular paths stay exact analytic and Z-fighting-free (#3878)', () => {
  const c3 = makeDeg3CirclePath(R, 0);
  const c3ScaledGauge = makeDeg3CirclePath(R, 0, undefined, 2.5);

  const u86 = buildSweepBoolean({ pipeSetup: c3, rectSetup: c3, rectW: 8, rectH: 6, op: 'union', order: 'pipe-first' });
  assertCleanManifoldMesh(u86, V_UNION_EXACT, 'deg3 8x6 pipe-first');
  assert.equal(u86.faces.length, 24, 'expected exact analytic torus/cylinder/plane faces instead of 36 cubic NURBS patches');

  const u86Rev = buildSweepBoolean({ pipeSetup: c3, rectSetup: c3, rectW: 8, rectH: 6, op: 'union', order: 'rect-first' });
  assertCleanManifoldMesh(u86Rev, V_UNION_EXACT, 'deg3 8x6 rect-first');

  const u68 = buildSweepBoolean({ pipeSetup: c3, rectSetup: c3ScaledGauge, rectW: 6, rectH: 8, op: 'union', order: 'pipe-first' });
  assertCleanManifoldMesh(u68, V_UNION_EXACT, 'deg3 6x8 (gauge 2.5)');
  assert.equal(u68.faces.length, 26);
});

test('Mixed degree-2 (2D sketch circle) and degree-3 (3D skeleton circle) sweep unions succeed strictly (#3878)', () => {
  const c2 = makeDeg2CirclePath(R, 0);
  const c3 = makeDeg3CirclePath(R, 0);

  for (const [label, pipeSetup, rectSetup, rectW, rectH] of [
    ['deg2 U deg3 8x6', c2, c3, 8, 6],
    ['deg3 U deg2 8x6', c3, c2, 8, 6],
    ['deg2 U deg3 6x8', c2, c3, 6, 8],
    ['deg3 U deg2 6x8', c3, c2, 6, 8],
  ]) {
    const brep = buildSweepBoolean({ pipeSetup, rectSetup, rectW, rectH, op: 'union' });
    assertCleanManifoldMesh(brep, V_UNION_EXACT, label);
  }
});

test('Seam phase-offset and tilted SO(3) degree-3 circular sweep unions succeed with exact volume (#3878)', () => {
  const c0 = makeDeg3CirclePath(R, 0);
  for (const phaseDeg of [30, 45, 90, 180]) {
    const cPhase = makeDeg3CirclePath(R, phaseDeg);
    const u86 = buildSweepBoolean({ pipeSetup: c0, rectSetup: cPhase, rectW: 8, rectH: 6, op: 'union' });
    assertCleanManifoldMesh(u86, V_UNION_EXACT, `deg3 phase=${phaseDeg} 8x6`);
    const u68 = buildSweepBoolean({ pipeSetup: c0, rectSetup: cPhase, rectW: 6, rectH: 8, op: 'union' });
    assertCleanManifoldMesh(u68, V_UNION_EXACT, `deg3 phase=${phaseDeg} 6x8`);
  }

  const tiltedBasis = {
    e1: [1 / Math.SQRT2, -1 / Math.SQRT2, 0],
    e2: [1 / Math.sqrt(6), 1 / Math.sqrt(6), -2 / Math.sqrt(6)],
    origin: [7, -11, 5],
  };
  const cTilt = makeDeg3CirclePath(R, 0, tiltedBasis);
  assertCleanManifoldMesh(
    buildSweepBoolean({ pipeSetup: cTilt, rectSetup: cTilt, rectW: 8, rectH: 6, op: 'union' }),
    V_UNION_EXACT,
    'deg3 tilted 8x6',
  );
  assertCleanManifoldMesh(
    buildSweepBoolean({ pipeSetup: cTilt, rectSetup: cTilt, rectW: 6, rectH: 8, op: 'union' }),
    V_UNION_EXACT,
    'deg3 tilted 6x8',
  );
});

test('Degree-3 closed planar line+arc slot sweeps union with exact analytic volume (#3878)', () => {
  const slot = makeDeg3SlotPath(20, 10);
  const vSlotExact = (80 + 2 * Math.PI * 10) * A_UNION;
  assertCleanManifoldMesh(
    buildSweepBoolean({ pipeSetup: slot, rectSetup: slot, rectW: 8, rectH: 6, op: 'union' }),
    vSlotExact,
    'deg3 slot 8x6',
  );
  assertCleanManifoldMesh(
    buildSweepBoolean({ pipeSetup: slot, rectSetup: slot, rectW: 6, rectH: 8, op: 'union' }),
    vSlotExact,
    'deg3 slot 6x8',
  );
});

test('Eliminated interior/exterior tangent touches in selfTouch succeed while genuine non-manifold pinches stay refused (#3878)', () => {
  const c2 = makeDeg2CirclePath(R, 0);
  const c3 = makeDeg3CirclePath(R, 0);

  // Hollow Pipe Ø8 (wall=1, inner bore r=3 tangent to z=±3 of Sweep 8×6): engulfed strictly inside union solid!
  assertCleanManifoldMesh(
    buildSweepBoolean({ pipeSetup: c2, rectSetup: c2, rectW: 8, rectH: 6, pipeWall: 1, op: 'union' }),
    V_UNION_EXACT,
    'deg2 hollow(w=1) U 8x6',
  );
  assertCleanManifoldMesh(
    buildSweepBoolean({ pipeSetup: c3, rectSetup: c3, rectW: 8, rectH: 6, pipeWall: 1, op: 'union' }),
    V_UNION_EXACT,
    'deg3 hollow(w=1) U 8x6',
  );

  // Pipe Ø8 - Sweep 6×8: tangent circle (r=25, z=±4) is eliminated strictly outside both remaining crescent rings!
  assertCleanManifoldMesh(
    buildSweepBoolean({ pipeSetup: c2, rectSetup: c2, rectW: 6, rectH: 8, op: 'difference', order: 'pipe-first' }),
    V_DIFF_EXACT,
    'deg2 pipe - 6x8',
  );
  assertCleanManifoldMesh(
    buildSweepBoolean({ pipeSetup: c3, rectSetup: c3, rectW: 6, rectH: 8, op: 'difference', order: 'pipe-first' }),
    V_DIFF_EXACT,
    'deg3 pipe - 6x8',
  );

  // Intersect also preserves exact analytical volume.
  assertCleanManifoldMesh(
    buildSweepBoolean({ pipeSetup: c3, rectSetup: c3, rectW: 8, rectH: 6, op: 'intersect' }),
    V_INTERSECT_EXACT,
    'deg3 8x6 intersect',
  );

  // Adversarial preservation: Box (z ∈ [-3, 3]) MINUS tangent horizontal Cylinder (r = 3, z ∈ [-3, 3])
  // touches the surviving boundary at (0, 0, ±3) -> selfTouch MUST remain strictly refused!
  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 'sk_box',
          kind: 'sketch',
          profile: 'rectangle',
          min: [-10, -10],
          max: [10, 10],
          plane: { origin: [0, 0, -3], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        },
        { id: 'box', kind: 'extrude', sketch: 'sk_box', height: 6 },
        {
          id: 'sk_cyl',
          kind: 'sketch',
          profile: 'circle',
          center: [0, 0],
          radius: 3,
          plane: { origin: [-15, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
        },
        { id: 'cyl', kind: 'extrude', sketch: 'sk_cyl', height: 30 },
        { id: 'pinched', kind: 'difference', target: 'box', tool: 'cyl' },
      ],
    }),
    /boundary touches itself|manifold/i,
    'genuine non-manifold boundary pinch (Box6 - tangent Cyl Ø6) must remain strictly refused',
  );
});

test('parseClosedPlanarLineArcPath rejects non-circular cubic splines, asymmetric weights, non-planar and non-finite paths (#3878)', () => {
  const validCubic = makeDeg3CirclePath(R, 0).path;
  assert.ok(parseClosedPlanarLineArcPath({ kind: 'curve', id: 'ok', ...validCubic }));

  // Non-rational cubic Bezier circle approximation (weights = 1, curved poles) must return null.
  const k = (R * 4 * (Math.SQRT2 - 1)) / 3;
  const nonRationalCircle = {
    kind: 'curve',
    id: 'bez_circle',
    degree: 3,
    knots: [0, 0, 0, 0, 0.25, 0.25, 0.25, 0.5, 0.5, 0.5, 0.75, 0.75, 0.75, 1, 1, 1, 1],
    controlPoints: [
      [R, 0, 0], [R, k, 0], [k, R, 0], [0, R, 0],
      [-k, R, 0], [-R, k, 0], [-R, 0, 0],
      [-R, -k, 0], [-k, -R, 0], [0, -R, 0],
      [k, -R, 0], [R, -k, 0], [R, 0, 0],
    ],
    weights: Array(13).fill(1),
  };
  assert.equal(parseClosedPlanarLineArcPath(nonRationalCircle), null);

  // Asymmetric interior weights (w1 !== w2) must return null.
  const badWeights = { ...validCubic, weights: validCubic.weights.map((w, i) => (i === 1 ? w * 1.05 : w)) };
  assert.equal(parseClosedPlanarLineArcPath({ kind: 'curve', id: 'bad_w', ...badWeights }), null);

  // Distorted interior control point (Q1_a !== Q1_b) must return null.
  const badPole = {
    ...validCubic,
    controlPoints: validCubic.controlPoints.map((p, i) => (i === 1 ? [p[0] + 0.5, p[1], p[2]] : p)),
  };
  assert.equal(parseClosedPlanarLineArcPath({ kind: 'curve', id: 'bad_p', ...badPole }), null);

  // Non-finite coordinate or knot must return null.
  const nanCoord = {
    ...validCubic,
    controlPoints: validCubic.controlPoints.map((p, i) => (i === 2 ? [Number.NaN, p[1], p[2]] : p)),
  };
  assert.equal(parseClosedPlanarLineArcPath({ kind: 'curve', id: 'nan_p', ...nanCoord }), null);
  const nanKnot = { ...validCubic, knots: validCubic.knots.map((v, i) => (i === 4 ? Number.NaN : v)) };
  assert.equal(parseClosedPlanarLineArcPath({ kind: 'curve', id: 'nan_k', ...nanKnot }), null);
});
