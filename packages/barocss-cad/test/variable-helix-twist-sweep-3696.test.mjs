import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSketch3DArcCurve,
  buildSketch3DSplineCurve,
  buildTwistLawSweepSolid,
  buildVariableHelixCurves,
  checkBrep,
  evaluateSurface,
  lineCurve,
} from '../dist/index.js';

function makeCylinderGuideSurface(id, radius, height) {
  const w = Math.SQRT1_2;
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[radius, 0, 0], [radius, 0, height]],
      [[radius, radius, 0], [radius, radius, height]],
      [[0, radius, 0], [0, radius, height]],
    ],
    weights: [
      [1, 1],
      [w, w],
      [1, 1],
    ],
  };
}

function makePlaneGuideSurface(id, halfSize, z = 0) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[-halfSize, -halfSize, z], [-halfSize, halfSize, z]],
      [[halfSize, -halfSize, z], [halfSize, halfSize, z]],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

test('Fix 1: CW polygon profile is normalized to CCW with outward normals and degenerate polygon is rejected (#3696)', () => {
  const spine = lineCurve('cw_spine', [0, 0, 0], [0, 0, 60]);

  const cwRes = buildTwistLawSweepSolid({
    id: 'cw_poly_sweep',
    spineCurve: spine,
    profile: {
      kind: 'polygon',
      points: [
        [0, 0],
        [0, 10],
        [10, 10],
        [10, 0],
      ],
    },
    twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: 45 },
    frameMode: 'rmf',
    stationCount: 16,
    capped: true,
  });

  assert.equal(cwRes.valid, true, `CW polygon sweep strict check failed: ${JSON.stringify(cwRes.checkReport)}`);
  assert.equal(checkBrep(cwRes.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(cwRes.volumeEstimateMM3 - 6000) < 1e-2);

  // Verify sidewall outward normals agree with outward direction from profile centroid
  const wallFaces = cwRes.brep.faces.filter((f) => f.id.includes('/wall_0_'));
  assert.equal(wallFaces.length, 4);
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const f of wallFaces) {
    const p = evaluateSurface(f.surface, 0.5, 0.5);
    cx += p[0] / 4;
    cy += p[1] / 4;
    cz += p[2] / 4;
  }
  for (const f of wallFaces) {
    const p = evaluateSurface(f.surface, 0.5, 0.5);
    const pu = evaluateSurface(f.surface, 0.5 + 1e-4, 0.5);
    const pv = evaluateSurface(f.surface, 0.5, 0.5 + 1e-4);
    const du = [pu[0] - p[0], pu[1] - p[1], pu[2] - p[2]];
    const dv = [pv[0] - p[0], pv[1] - p[1], pv[2] - p[2]];
    const n = [
      du[1] * dv[2] - du[2] * dv[1],
      du[2] * dv[0] - du[0] * dv[2],
      du[0] * dv[1] - du[1] * dv[0],
    ];
    const radial = [p[0] - cx, p[1] - cy, p[2] - cz];
    const outwardDot = n[0] * radial[0] + n[1] * radial[1] + n[2] * radial[2];
    assert.ok(outwardDot > 0, `Sidewall ${f.id} normal points INWARD (dot=${outwardDot})`);
  }

  // Degenerate / collinear polygon must throw [INVALID_INPUT]
  assert.throws(
    () =>
      buildTwistLawSweepSolid({
        id: 'degen_poly',
        spineCurve: spine,
        profile: {
          kind: 'polygon',
          points: [
            [0, 0],
            [5, 0],
            [10, 0],
          ],
        },
        twistLaw: { kind: 'constant', angleDeg: 0 },
      }),
    /\[INVALID_INPUT\]/,
  );
});

test('Fix 2: guide-surface mode uses Gauss-Newton closest-point refinement & avoids 180° bowtie flips across gN || T (#3696)', () => {
  // 2a) Curved cylinder guide surface with smooth 90° helical spine lying on the cylinder
  const cyl = makeCylinderGuideSurface('guide_cyl', 20, 40);
  const spinePts = [];
  for (let i = 0; i <= 12; i++) {
    const a = (Math.PI / 2) * (i / 12);
    spinePts.push([20 * Math.cos(a), 20 * Math.sin(a), 5 + 30 * (i / 12)]);
  }
  const cylSpine = buildSketch3DSplineCurve({
    id: 'cyl_guide_spine',
    kind: 'spline',
    points: spinePts,
  });

  const cylSweep = buildTwistLawSweepSolid({
    id: 'cyl_guide_sweep',
    spineCurve: cylSpine,
    profile: { kind: 'rectangle', widthMM: 4, heightMM: 2 },
    twistLaw: { kind: 'constant', angleDeg: 0 },
    frameMode: 'guide-surface',
    guideSurface: cyl,
    stationCount: 32,
    capped: true,
  });
  assert.equal(cylSweep.valid, true, `Cylinder guide sweep invalid: ${JSON.stringify(cylSweep.checkReport)}`);

  // Check smoothness of station-to-station profile orientation (no 11-45° grid jumps)
  const vMap = new Map(cylSweep.brep.vertices.map((v) => [v.id, v.point]));
  let maxStepAngleDeg = 0;
  let prevEdgeDir = null;
  for (let i = 0; i < 32; i++) {
    const p0 = vMap.get(`v_${i}_0`);
    const p1 = vMap.get(`v_${i}_1`);
    const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const dLen = Math.hypot(d[0], d[1], d[2]);
    const u = [d[0] / dLen, d[1] / dLen, d[2] / dLen];
    if (prevEdgeDir) {
      const cosA = Math.max(-1, Math.min(1, u[0] * prevEdgeDir[0] + u[1] * prevEdgeDir[1] + u[2] * prevEdgeDir[2]));
      const angDeg = (Math.acos(cosA) * 180) / Math.PI;
      if (angDeg > maxStepAngleDeg) maxStepAngleDeg = angDeg;
    }
    prevEdgeDir = u;
  }
  assert.ok(maxStepAngleDeg < 6, `Expected smooth guide-surface sweep (< 6°/step), got ${maxStepAngleDeg.toFixed(2)}°`);

  // 2b) Spine whose tangent passes directly through vertical +Z (parallel to XY guide plane normal!)
  const archSpine = buildSketch3DSplineCurve({
    id: 'arch_vertical_tangent',
    kind: 'spline',
    points: [
      [-10, 0, 0],
      [0, 0, 10],
      [0, 0, 20],
      [10, 0, 30],
    ],
    startTangent: [1, 0, 0.5],
    endTangent: [1, 0, 0.5],
  });
  const xyGuide = makePlaneGuideSurface('xy_guide', 40, 0);
  const archSweep = buildTwistLawSweepSolid({
    id: 'arch_guide_sweep',
    spineCurve: archSpine,
    profile: { kind: 'rectangle', widthMM: 3, heightMM: 1.5 },
    twistLaw: { kind: 'constant', angleDeg: 0 },
    frameMode: 'guide-surface',
    guideSurface: xyGuide,
    stationCount: 36,
    capped: true,
  });
  assert.equal(archSweep.valid, true, `Arch guide sweep invalid: ${JSON.stringify(archSweep.checkReport)}`);

  // Verify zero 180° bowtie flip: consecutive profile U-axes maintain positive alignment
  const aMap = new Map(archSweep.brep.vertices.map((v) => [v.id, v.point]));
  let minDot = 1;
  let prevU = null;
  for (let i = 0; i < 36; i++) {
    const p0 = aMap.get(`v_${i}_0`);
    const p1 = aMap.get(`v_${i}_1`);
    const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const l = Math.hypot(d[0], d[1], d[2]);
    const u = [d[0] / l, d[1] / l, d[2] / l];
    if (prevU) {
      const dt = u[0] * prevU[0] + u[1] * prevU[1] + u[2] * prevU[2];
      if (dt < minDot) minDot = dt;
    }
    prevU = u;
  }
  assert.ok(minDot > 0.7, `Detected frame flip across gN || T! min consecutive dot = ${minDot}`);
});

test('Fix 3: closed spine merges seam with zero internal caps + 3D RMF holonomy closure & allows stationCount > 96 (#3696)', () => {
  // 3a) Closed 360° circle spine (planar torus)
  const circleSpine = buildSketch3DArcCurve({
    id: 'torus_circle',
    kind: 'arc',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    startPoint: [20, 0, 0],
    sweepAngleDeg: 360,
  });

  const closedRes = buildTwistLawSweepSolid({
    id: 'closed_torus_sweep',
    spineCurve: circleSpine,
    profile: { kind: 'rectangle', widthMM: 4, heightMM: 4 },
    twistLaw: { kind: 'constant', angleDeg: 0 },
    frameMode: 'rmf',
    stationCount: 48,
    capped: true,
  });

  assert.equal(closedRes.valid, true, `Closed circle sweep strict check failed: ${JSON.stringify(closedRes.checkReport)}`);
  assert.equal(checkBrep(closedRes.brep, { strict: true }).valid, true);
  // Zero internal caps, zero duplicate seam vertices/edges
  assert.equal(closedRes.brep.faces.filter((f) => f.id.includes('/cap_')).length, 0);
  assert.equal(closedRes.brep.vertices.length, 48 * 4);
  assert.equal(closedRes.brep.edges.length, 48 * 8);
  assert.equal(closedRes.brep.faces.length, 48 * 4);
  assert.equal(closedRes.brep.bodies[0].kind, 'solid');
  assert.equal(closedRes.brep.shells[0].closed, true);

  // Every edge must be shared by exactly 2 coedges (forward + reversed)
  const edgeSenses = new Map();
  for (const ce of closedRes.brep.coedges) {
    const arr = edgeSenses.get(ce.edge) ?? [];
    arr.push(ce.sense);
    edgeSenses.set(ce.edge, arr);
  }
  for (const [eid, senses] of edgeSenses) {
    assert.deepEqual(senses.slice().sort(), ['forward', 'reversed'], `Non-manifold edge ${eid}`);
  }

  // Pappus centroid volume = 2*pi*20 * 16 = 640*pi ~= 2010.62 mm^3
  const expectedVol = 2 * Math.PI * 20 * 16;
  assert.ok(
    Math.abs(closedRes.volumeEstimateMM3 - expectedVol) / expectedVol < 0.01,
    `Expected closed torus volume ~${expectedVol.toFixed(1)}, got ${closedRes.volumeEstimateMM3.toFixed(1)}`,
  );

  // 3b) Closed 3D non-planar wavy loop (non-zero 3D RMF holonomy!)
  const wavyPts = [];
  const nWavy = 12;
  for (let i = 0; i < nWavy; i++) {
    const a = (2 * Math.PI * i) / nWavy;
    wavyPts.push([25 * Math.cos(a), 25 * Math.sin(a), 8 * Math.sin(2 * a) + 3 * Math.cos(3 * a)]);
  }
  const wavyClosedSpine = buildSketch3DSplineCurve({
    id: 'wavy_closed_3d',
    kind: 'spline',
    points: wavyPts,
    closed: true,
  });
  const wavyRes = buildTwistLawSweepSolid({
    id: 'wavy_closed_sweep',
    spineCurve: wavyClosedSpine,
    profile: { kind: 'rectangle', widthMM: 3, heightMM: 2 },
    twistLaw: { kind: 'constant', angleDeg: 0 },
    frameMode: 'rmf',
    stationCount: 48,
  });
  assert.equal(wavyRes.valid, true, `3D wavy closed sweep strict check failed: ${JSON.stringify(wavyRes.checkReport)}`);
  assert.equal(wavyRes.brep.faces.filter((f) => f.id.includes('/cap_')).length, 0);

  // Verify seam-closure smoothness: edge length between ring 47 and ring 0 matches neighbor steps
  const wMap = new Map(wavyRes.brep.vertices.map((v) => [v.id, v.point]));
  let maxSeamJump = 0;
  let avgStepLen = 0;
  for (let k = 0; k < 4; k++) {
    const pLast = wMap.get(`v_47_${k}`);
    const pFirst = wMap.get(`v_0_${k}`);
    const pSecond = wMap.get(`v_1_${k}`);
    const dSeam = Math.hypot(pFirst[0] - pLast[0], pFirst[1] - pLast[1], pFirst[2] - pLast[2]);
    const dStep = Math.hypot(pSecond[0] - pFirst[0], pSecond[1] - pFirst[1], pSecond[2] - pFirst[2]);
    if (dSeam > maxSeamJump) maxSeamJump = dSeam;
    avgStepLen += dStep / 4;
  }
  assert.ok(
    maxSeamJump < avgStepLen * 2.0,
    `3D closed seam twist jump detected: seam=${maxSeamJump.toFixed(3)} vs step=${avgStepLen.toFixed(3)}`,
  );

  // 3c) Multi-turn helix with stationCount = 200 is NOT clamped to 96
  const multiHelix = buildVariableHelixCurves({
    id: 'helix_6turn',
    turns: 6,
    radiusLaw: { kind: 'constant', radiusMM: 12 },
    pitchLaw: { kind: 'constant', pitchMM: 8 },
    samplesPerTurn: 16,
  });
  const hiRes = buildTwistLawSweepSolid({
    id: 'helix_200_stations',
    spineCurve: multiHelix.starts[0].curve,
    profile: { kind: 'circle', radiusMM: 1.5, segments: 6 },
    twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: 720 },
    frameMode: 'rmf',
    stationCount: 200,
    capped: true,
  });
  assert.equal(hiRes.stationCount, 200, `Expected stationCount 200 (not clamped to 96), got ${hiRes.stationCount}`);
  assert.equal(hiRes.valid, true, `High-res 6-turn helix sweep invalid: ${JSON.stringify(hiRes.checkReport)}`);
  assert.equal(hiRes.totalTwistDeg, 720);
});
