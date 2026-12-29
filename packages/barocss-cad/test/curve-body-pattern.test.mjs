import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  checkOutput,
  evaluateCadPart,
  massPropertiesOf,
  planCurveBodyPattern,
} from '../dist/index.js';

const partDoc = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len3 = v => Math.hypot(v[0], v[1], v[2]);
const det3 = m => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);

// Cubic S-curve in XY with an inflection point at u = 0.5: (0,0) -> (35,40) -> (65,-40) -> (100,0).
const S_CURVE = {
  degree: 3,
  knots: [0, 0, 0, 0, 1, 1, 1, 1],
  controlPoints: [
    [0, 0, 0],
    [35, 45, 0],
    [65, -45, 0],
    [100, 0, 0],
  ],
  weights: [1, 1, 1, 1],
};

// Exact 4-span rational quadratic NURBS circle of radius R in XY plane centered at (0, 0, 0).
function circleCurve(R) {
  const w = Math.SQRT1_2;
  return {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
    controlPoints: [
      [R, 0, 0], [R, R, 0], [0, R, 0],
      [-R, R, 0], [-R, 0, 0],
      [-R, -R, 0], [0, -R, 0],
      [R, -R, 0], [R, 0, 0],
    ],
    weights: [1, w, 1, w, 1, w, 1, w, 1],
  };
}

// Smooth 3D cubic B-spline approximation of a 1-turn helix (radius R, pitch H).
function helixCurve(R, H, segments = 12) {
  // Fit cubic B-spline control points along helix samples; exact enough for smooth 3D torsion testing.
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const t = (i / segments) * 2 * Math.PI;
    pts.push([R * Math.cos(t), R * Math.sin(t), (i / segments) * H]);
  }
  const n = pts.length;
  const p = 3;
  const knots = [0, 0, 0, 0];
  const interior = n - p - 1;
  for (let i = 1; i <= interior; i++) knots.push(i / (interior + 1));
  knots.push(1, 1, 1, 1);
  return {
    degree: p,
    knots,
    controlPoints: pts,
    weights: pts.map(() => 1),
  };
}

test('S-curve spline: RMF follow-tangent has zero inflection flip, exact arc-length spacing, and bankDeg twist', () => {
  const fail = (code, msg) => { throw new Error(`[${code}] ${msg}`); };
  const plan = planCurveBodyPattern({
    curves: [S_CURVE],
    spacingMode: 'count',
    count: 11,
    orientation: 'follow-tangent',
    seedCenter: [0, 0, 0],
  }, fail);

  assert.equal(plan.closed, false);
  assert.equal(plan.stations.length, 11);
  assert.ok(plan.totalLength > 100 && plan.totalLength < 150, `expected S-curve arc length in (100, 150), got ${plan.totalLength}`);

  // Equal arc-length spacing across all 11 stations.
  const expectedStep = plan.totalLength / 10;
  for (let i = 0; i < plan.stations.length; i++) {
    const st = plan.stations[i];
    assert.ok(Math.abs(st.arcLength - i * expectedStep) < 1e-8, `station ${i} arc-length error`);
    assert.ok(Math.abs(det3(st.matrix) - 1) < 1e-12, `station ${i} rotation det must be +1`);
    assert.ok(Math.abs(dot3(st.tangent, st.normal)) < 1e-12, `station ${i} tangent/normal orthogonal`);
    // On a planar XY S-curve with inflection, RMF normal stays +Z everywhere (zero Frenet 180° flip!).
    assert.ok(Math.abs(st.normal[2] - 1) < 1e-12, `station ${i} RMF normal must remain +Z without flipping at inflection: ${st.normal}`);
    if (i > 0) {
      assert.ok(dot3(plan.stations[i - 1].normal, st.normal) > 0.999999, `no flip between stations ${i - 1} and ${i}`);
    }
  }

  // Verify start/end tangent directions match cubic Bezier endpoint tangents P1 - P0 and P3 - P2.
  const tStartExpected = [35 / Math.hypot(35, 45), 45 / Math.hypot(35, 45), 0];
  const tEndExpected = [35 / Math.hypot(35, 45), 45 / Math.hypot(35, 45), 0];
  assert.ok(dot3(plan.stations[0].tangent, tStartExpected) > 1 - 1e-12);
  assert.ok(dot3(plan.stations[10].tangent, tEndExpected) > 1 - 1e-12);

  // Verify bankDeg rotates normal & binormal about tangent by exact angle.
  const banked = planCurveBodyPattern({
    curves: [S_CURVE],
    spacingMode: 'count',
    count: 5,
    orientation: 'follow-tangent',
    bankDeg: 45,
    seedCenter: [0, 0, 0],
  }, fail);
  for (const st of banked.stations) {
    assert.ok(Math.abs(st.normal[2] - Math.SQRT1_2) < 1e-12, `45° bank must tilt Z normal to cos(45°), got ${st.normal[2]}`);
    assert.ok(Math.abs(st.binormal[2] - Math.SQRT1_2) < 1e-12, `45° bank must tilt Y binormal to sin(45°), got ${st.binormal[2]}`);
    assert.ok(Math.abs(det3(st.matrix) - 1) < 1e-12);
  }
});

test('S-curve body pattern evaluates valid B-rep in follow-tangent vs keep-orientation and one vs separate modes', () => {
  const baseFeatures = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-4, -1.5], max: [4, 1.5] },
    { id: 'clip', kind: 'extrude', sketch: 'sk', height: 2 },
  ];
  const seedVol = 8 * 3 * 2; // 48 mm³

  // 1) Follow-tangent, separate bodies
  const followSep = evaluateCadPart(partDoc([
    ...baseFeatures,
    {
      id: 'pat', kind: 'curve-body-pattern', target: 'clip',
      path: S_CURVE, spacingMode: 'count', count: 7,
      orientation: 'follow-tangent', result: 'separate',
    },
  ]));
  assert.equal(followSep.outputs.length, 7);
  for (const out of followSep.outputs) {
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(checkOutput(out).valid, true);
    assert.ok(Math.abs(massPropertiesOf(out).volume - seedVol) < 1e-6);
  }

  // 2) Keep-orientation, one unioned body
  const keepOne = evaluateCadPart(partDoc([
    ...baseFeatures,
    {
      id: 'pat', kind: 'curve-body-pattern', target: 'clip',
      path: S_CURVE, spacingMode: 'count', count: 7,
      orientation: 'keep-orientation', result: 'one',
    },
  ]));
  assert.equal(keepOne.outputs.length, 1);
  assert.equal(checkOutput(keepOne.outputs[0]).valid, true);
  assert.equal(keepOne.outputs[0].bodyCount, 7);
  assert.ok(Math.abs(massPropertiesOf(keepOne.outputs[0]).volume - 7 * seedVol) < 1e-5);

  // 3) Follow-tangent copies are genuinely rotated compared to keep-orientation copies at mid-curve.
  const keepSep = evaluateCadPart(partDoc([
    ...baseFeatures,
    {
      id: 'pat', kind: 'curve-body-pattern', target: 'clip',
      path: S_CURVE, spacingMode: 'count', count: 7,
      orientation: 'keep-orientation', result: 'separate',
    },
  ]));
  const midFollow = massPropertiesOf(followSep.outputs[3]);
  const midKeep = massPropertiesOf(keepSep.outputs[3]);
  // Same center position, different inertia tensor because follow-tangent rotated the elongated bar!
  assert.ok(Math.hypot(
    midFollow.centroid[0] - midKeep.centroid[0],
    midFollow.centroid[1] - midKeep.centroid[1],
    midFollow.centroid[2] - midKeep.centroid[2],
  ) < 1e-6);
  const inertiaDiff = Math.abs(midFollow.inertia[0][1] - midKeep.inertia[0][1]);
  assert.ok(inertiaDiff > 0.05, `follow-tangent mid copy should rotate elongated bar (Ixy diff=${inertiaDiff})`);
});

test('Closed circular loop: exact circumference, seam deduplication, offsets, fixed spacing, and ratios', () => {
  const R = 30;
  const circle = circleCurve(R);
  const expectedLen = 2 * Math.PI * R;
  const fail = (code, msg) => { throw new Error(`[${code}] ${msg}`); };

  // Full closed loop with zero offsets: 6 copies evenly spaced at 60° (no duplicate at seam!).
  const full = planCurveBodyPattern({
    curves: [circle], spacingMode: 'count', count: 6, orientation: 'follow-tangent',
  }, fail);
  assert.equal(full.closed, true);
  assert.ok(Math.abs(full.totalLength - expectedLen) < 1e-7, `circle length ${full.totalLength} vs ${expectedLen}`);
  assert.equal(full.stations.length, 6);
  for (let k = 0; k < 6; k++) {
    const theta = (2 * Math.PI * k) / 6;
    const st = full.stations[k];
    assert.ok(Math.hypot(st.point[0] - R * Math.cos(theta), st.point[1] - R * Math.sin(theta), st.point[2]) < 1e-6);
    assert.ok(Math.hypot(st.tangent[0] - -Math.sin(theta), st.tangent[1] - Math.cos(theta), st.tangent[2]) < 1e-6);
  }

  // Offsets on closed loop: sub-arc [20, L - 20] divided into 4 stations inclusive.
  const subArc = planCurveBodyPattern({
    curves: [circle], spacingMode: 'count', count: 4, startOffset: 20, endOffset: 20, orientation: 'follow-tangent',
  }, fail);
  assert.ok(Math.abs(subArc.stations[0].arcLength - 20) < 1e-8);
  assert.ok(Math.abs(subArc.stations[3].arcLength - (expectedLen - 20)) < 1e-7);

  // Fixed spacing mode (auto-fill without explicit count).
  const spaced = planCurveBodyPattern({
    curves: [circle], spacingMode: 'spacing', spacing: 40, orientation: 'follow-tangent',
  }, fail);
  assert.equal(spaced.stations.length, Math.floor(expectedLen / 40) + 1);
  assert.ok(Math.abs(spaced.stations[2].arcLength - 80) < 1e-8);

  // Ratios mode.
  const ratios = planCurveBodyPattern({
    curves: [circle], spacingMode: 'ratios', ratios: [0, 0.25, 0.5, 0.75], orientation: 'follow-tangent',
  }, fail);
  assert.equal(ratios.stations.length, 4);
  assert.ok(Math.hypot(ratios.stations[1].point[0], ratios.stations[1].point[1] - R, ratios.stations[1].point[2]) < 1e-6);
  assert.ok(Math.hypot(ratios.stations[2].point[0] + R, ratios.stations[2].point[1], ratios.stations[2].point[2]) < 1e-6);
});

test('3D helix: smooth continuous RMF without flips and valid 3D patterned bodies', () => {
  const helix = helixCurve(25, 60, 16);
  const fail = (code, msg) => { throw new Error(`[${code}] ${msg}`); };
  const plan = planCurveBodyPattern({
    curves: [helix], spacingMode: 'count', count: 15, orientation: 'follow-tangent',
  }, fail);
  assert.equal(plan.stations.length, 15);
  for (let i = 0; i < plan.stations.length; i++) {
    const st = plan.stations[i];
    assert.ok(Math.abs(len3(st.tangent) - 1) < 1e-12);
    assert.ok(Math.abs(len3(st.normal) - 1) < 1e-12);
    assert.ok(Math.abs(dot3(st.tangent, st.normal)) < 1e-12);
    assert.ok(Math.abs(det3(st.matrix) - 1) < 1e-12);
    if (i > 0) {
      // Consecutive normals vary smoothly along 3D torsion with no sudden flip.
      assert.ok(dot3(plan.stations[i - 1].normal, st.normal) > 0.85, `3D helix RMF jump at ${i}`);
    }
  }

  // Evaluate real 3D solid copies along the helix.
  const snap = evaluateCadPart(partDoc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-2, -1], max: [2, 1] },
    { id: 'pin', kind: 'extrude', sketch: 'sk', height: 2 },
    {
      id: 'pat', kind: 'curve-body-pattern', target: 'pin',
      path: helix, spacingMode: 'count', count: 8,
      orientation: 'follow-tangent', bank: 15, result: 'separate',
    },
  ]));
  assert.equal(snap.outputs.length, 8);
  for (const out of snap.outputs) {
    assert.equal(checkOutput(out).valid, true);
    assert.ok(Math.abs(massPropertiesOf(out).volume - 16) < 1e-6);
  }
});

test('B-rep edge with surface-normal orientation aligns Z to host face normal and X to edge tangent without consuming guide body', () => {
  // Cylindrical drum (radius 30, height 20) + small clip (6x2x2) patterned along the cylinder's top circular rim edge.
  const baseSnap = evaluateCadPart(partDoc([
    { id: 'cyl_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 },
    { id: 'drum', kind: 'extrude', sketch: 'cyl_sk', height: 20 },
  ]));
  const drumBrep = baseSnap.outputs[0].brep;
  // Find the top circular rim edge(s) and cylindrical side face name.
  const topRimEdges = drumBrep.edges.filter(e => {
    const z0 = e.curve.controlPoints[0][2];
    const z1 = e.curve.controlPoints[e.curve.controlPoints.length - 1][2];
    return Math.abs(z0 - 20) < 1e-6 && Math.abs(z1 - 20) < 1e-6;
  });
  assert.ok(topRimEdges.length >= 1, 'cylinder must have top rim edge(s)');
  const rimEdgeNames = [...new Set(topRimEdges.map(e => e.name))];
  const sideFace = drumBrep.faces.find(f => f.name && f.name.includes('side'));
  const topFace = drumBrep.faces.find(f => f.name && f.name.includes('top'));
  assert.ok(sideFace?.name && topFace?.name);

  // 1) Align Z to the planar top face normal (+Z) along the circular rim.
  const onTop = evaluateCadPart(partDoc([
    { id: 'cyl_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 },
    { id: 'drum', kind: 'extrude', sketch: 'cyl_sk', height: 20 },
    { id: 'clip_sk', kind: 'sketch', profile: 'rectangle', min: [-3, -1], max: [3, 1] },
    { id: 'clip', kind: 'extrude', sketch: 'clip_sk', height: 2 },
    {
      id: 'pat', kind: 'curve-body-pattern', target: 'clip',
      edgeRef: { target: 'drum', edges: rimEdgeNames, face: topFace.name },
      spacingMode: 'count', count: 6,
      orientation: 'surface-normal', result: 'separate',
    },
  ]));
  // Guide body 'drum' MUST remain unconsumed + 6 separate clip copies = 7 outputs!
  assert.equal(onTop.outputs.length, 7);
  const clipOutputs = onTop.outputs.filter(o => o.feature === 'pat');
  assert.equal(clipOutputs.length, 6);
  for (const out of clipOutputs) {
    assert.equal(checkOutput(out).valid, true);
    const mp = massPropertiesOf(out);
    assert.ok(Math.abs(mp.volume - 24) < 1e-5);
    assert.ok(Math.abs(Math.hypot(mp.centroid[0], mp.centroid[1]) - 30) < 1e-5, 'clip center lies on R=30 rim');
    assert.ok(Math.abs(mp.centroid[2] - 20) < 1e-5, 'clip center lies at Z=20 rim');
  }

  // 2) Align Z to the curved cylindrical side face outward radial normal, with 30° bank twist.
  const fail = (code, msg) => { throw new Error(`[${code}] ${msg}`); };
  const radialPlan = planCurveBodyPattern({
    brepEdge: { brep: drumBrep, edges: rimEdgeNames, face: sideFace.name },
    spacingMode: 'count', count: 8,
    orientation: 'surface-normal',
  }, fail);
  assert.equal(radialPlan.stations.length, 8);
  for (const st of radialPlan.stations) {
    // Radial outward normal at (x, y, 20) is (x/30, y/30, 0).
    const expectedRadial = [st.point[0] / 30, st.point[1] / 30, 0];
    assert.ok(dot3(st.normal, expectedRadial) > 1 - 1e-6, `host cylindrical face normal should be outward radial: ${st.normal} vs ${expectedRadial}`);
    assert.ok(Math.abs(dot3(st.tangent, st.normal)) < 1e-12);
    assert.ok(Math.abs(det3(st.matrix) - 1) < 1e-12);
  }
});

test('#5836: open loop sketches with NURBS spline segments are admitted in evaluateCadPart for surface-loft + thicken and refuse malformed NURBS', () => {
  const makeSection = (id, x, w, h) => ({
    id,
    kind: 'sketch',
    profile: 'loop',
    closed: false,
    plane: { origin: [x, 0, 0], xAxis: [0, 1, 0], normal: [1, 0, 0] },
    segments: [
      {
        kind: 'nurbs',
        start: [-w, 0],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[-w, 0], [-w * 0.5, h * 0.8], [-w * 0.2, h], [0, h]],
        weights: [1, 1, 1, 1],
      },
      {
        kind: 'nurbs',
        start: [0, h],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[0, h], [w * 0.2, h], [w * 0.5, h * 0.8], [w, 0]],
        weights: [1, 1, 1, 1],
      },
    ],
  });
  const snap = evaluateCadPart(partDoc([
    makeSection('s0', -40, 24, 12),
    makeSection('s1', 0, 32, 22),
    makeSection('s2', 40, 20, 8),
    { id: 'hood_s', kind: 'surface-loft', sections: ['s0', 's1', 's2'], smooth: true },
    { id: 'hood', kind: 'thicken', target: 'hood_s', thickness: 2.4, side: 'reverse' },
  ]));
  assert.equal(snap.outputs.length, 1);
  assert.equal(checkOutput(snap.outputs[0]).valid, true);
  assert.ok(massPropertiesOf(snap.outputs[0]).volume > 10000);

  // Non-finite NURBS control point in open loop must be refused cleanly (Pillar 3).
  assert.throws(
    () => evaluateCadPart(partDoc([
      {
        id: 'bad_open',
        kind: 'sketch',
        profile: 'loop',
        closed: false,
        segments: [
          {
            kind: 'nurbs',
            start: [0, 0],
            degree: 3,
            knots: [0, 0, 0, 0, 1, 1, 1, 1],
            controlPoints: [[0, 0], [NaN, 10], [10, 10], [20, 0]],
          },
        ],
      },
    ])),
    /finite|NaN|number/i,
  );
});
