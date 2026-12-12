import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTwistFreeSync,
  productionLoftSolid,
  productionSweepSolid,
  extrudeProfileWithHoles,
  BrepError,
} from '../dist/index.js';

function rectProfile(w, d) {
  const hw = w / 2;
  const hd = d / 2;
  return [
    { kind: 'line', start: [-hw, -hd] },
    { kind: 'line', start: [hw, -hd] },
    { kind: 'line', start: [hw, hd] },
    { kind: 'line', start: [-hw, hd] },
  ];
}

function circleProfile(r, cx = 0, cy = 0) {
  return [
    { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
  ];
}

function makeCubicCurve(id, pts) {
  return {
    kind: 'curve',
    id,
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: pts,
    weights: [1, 1, 1, 1],
  };
}

function makeAdjacentCylinder(id, r = 10, h = 15) {
  const raw = extrudeProfileWithHoles({
    id,
    height: h,
    outer: circleProfile(r),
  });
  return {
    ...raw,
    faces: raw.faces.map((f, i) => ({
      ...f,
      name: f.name ?? (f.id.split('/').pop() ?? `face_${i}`),
    })),
  };
}

function findCylinderWallName(brep) {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertById = new Map(brep.vertices.map(v => [v.id, v]));
  for (const f of brep.faces) {
    const zs = [];
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid).coedges) {
        const ed = edgeById.get(coById.get(cid).edge);
        zs.push(vertById.get(ed.vertices[0]).point[2], vertById.get(ed.vertices[1]).point[2]);
      }
    }
    if (Math.max(...zs) - Math.min(...zs) > 1) return f.name ?? f.id;
  }
  return brep.faces[0].name ?? brep.faces[0].id;
}

// =========================================================================
// Pillar 1: Start/End Continuity & Weighting (Normal, Direction, G1, G2)
// =========================================================================

test('Pillar 1a: Normal-to-profile continuity with adjustable magnitude weights changes loft fullness', () => {
  const sections = [
    { profile: rectProfile(30, 20), z: 0 },
    { profile: circleProfile(8), z: 30 },
  ];

  const soft = productionLoftSolid({
    id: 'loft_norm_soft',
    sections,
    startCondition: { kind: 'normal-to-profile', weight: 0.4 },
    endCondition: { kind: 'normal-to-profile', weight: 0.4 },
  });
  const full = productionLoftSolid({
    id: 'loft_norm_full',
    sections,
    startCondition: { kind: 'normal-to-profile', weight: 1.8 },
    endCondition: { kind: 'normal-to-profile', weight: 1.8 },
  });

  assert.equal(soft.check.valid, true, `soft invalid: ${soft.check.issues.join('; ')}`);
  assert.equal(full.check.valid, true, `full invalid: ${full.check.issues.join('; ')}`);
  assert.equal(soft.startContinuity, 'normal-to-profile');
  assert.equal(full.startWeight, 1.8);
  assert.ok(soft.maxStartG1ErrorDeg < 5, `Expected near-normal departure, got ${soft.maxStartG1ErrorDeg} deg`);
  assert.ok(Math.abs(full.volumeMM3 - soft.volumeMM3) > 10, 'Weight adjustment must measurably alter loft volume');
});

test('Pillar 1b: Direction-vector continuity guides angled departure cleanly', () => {
  const res = productionLoftSolid({
    id: 'loft_dir',
    sections: [
      { profile: circleProfile(12), z: 0 },
      { profile: circleProfile(8), z: 25 },
    ],
    startCondition: { kind: 'direction-vector', direction: [0.3, 0, 1], weight: 1.0 },
    endCondition: { kind: 'direction-vector', direction: [-0.2, 0, 1], weight: 0.9 },
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.startContinuity, 'direction-vector');
  assert.equal(res.endContinuity, 'direction-vector');
  assert.ok(res.maxStartG1ErrorDeg < 12);
  assert.ok(res.volumeMM3 > 0);
});

test('Pillar 1c: Tangent (G1) and Curvature (G2) continuity to adjacent cylindrical face', () => {
  const baseCyl = makeAdjacentCylinder('adj_cyl', 10, 15);
  const wallName = findCylinderWallName(baseCyl);

  const g1 = productionLoftSolid({
    id: 'loft_g1',
    sections: [
      { profile: circleProfile(10), z: 15 },
      { profile: circleProfile(6), z: 40 },
    ],
    startCondition: { kind: 'tangent-to-face', brep: baseCyl, faceName: wallName, weight: 1.0 },
    endCondition: { kind: 'normal-to-profile', weight: 0.8 },
  });

  const g2 = productionLoftSolid({
    id: 'loft_g2',
    sections: [
      { profile: circleProfile(10), z: 15 },
      { profile: circleProfile(6), z: 40 },
    ],
    startCondition: { kind: 'curvature-to-face', brep: baseCyl, faceName: wallName, weight: 1.0, curvatureScale: 1.0 },
    endCondition: { kind: 'normal-to-profile', weight: 0.8 },
  });

  assert.equal(g1.check.valid, true, `G1 check failed: ${g1.check.issues.join('; ')}`);
  assert.equal(g2.check.valid, true, `G2 check failed: ${g2.check.issues.join('; ')}`);
  assert.equal(g1.startContinuity, 'tangent-to-face');
  assert.equal(g2.startContinuity, 'curvature-to-face');
  assert.ok(g1.maxStartG1ErrorDeg < 5, `G1 error too large: ${g1.maxStartG1ErrorDeg}`);
  assert.ok(g2.maxStartG1ErrorDeg < 5, `G2 start G1 error too large: ${g2.maxStartG1ErrorDeg}`);
  assert.ok(Number.isFinite(g2.maxStartG2Error));
  assert.ok(g2.volumeMM3 > 0);
});

// =========================================================================
// Pillar 2: Point-to-Profile Apex, Multi-Guide Rails & Centerline Loft / Sweep
// =========================================================================

test('Pillar 2a: Point-to-profile dome / nose cone loft with singular apex end section', () => {
  const res = productionLoftSolid({
    id: 'nose_cone',
    sections: [
      { profile: circleProfile(15), z: 0 },
      { profile: circleProfile(10), z: 15 },
      { kind: 'point', point: [0, 0, 35] },
    ],
    startCondition: { kind: 'normal-to-profile', weight: 0.8 },
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.hasApexStart, false);
  assert.equal(res.hasApexEnd, true);
  assert.equal(res.sectionCount, 3);
  assert.ok(res.volumeMM3 > 5000 && res.volumeMM3 < 20000, `Unexpected nose cone volume: ${res.volumeMM3}`);
});

test('Pillar 2b: Multi-guide rail loft conforms tightly to 3D guide rails', () => {
  const guideRight = makeCubicCurve('g_right', [
    [15, 0, 0],
    [22, 0, 10],
    [18, 0, 20],
    [10, 0, 30],
  ]);
  const guideLeft = makeCubicCurve('g_left', [
    [-15, 0, 0],
    [-22, 0, 10],
    [-18, 0, 20],
    [-10, 0, 30],
  ]);

  const res = productionLoftSolid({
    id: 'multi_guide_loft',
    sections: [
      { profile: circleProfile(15), z: 0 },
      { profile: circleProfile(10), z: 30 },
    ],
    guides: [guideRight, guideLeft],
    profileSamples: 32,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.guideRailCount, 2);
  assert.ok(res.maxGuideDeviationMM < 1e-6, `Expected exact guide rail conformance, got ${res.maxGuideDeviationMM}`);
  assert.ok(res.volumeMM3 > 15000, 'Bulged guide rails must expand loft volume');
});

test('Pillar 2c: Centerline-normal stationing builds curved nozzle loft along 3D spline', () => {
  const centerline = makeCubicCurve('nozzle_cl', [
    [0, 0, 0],
    [0, 0, 15],
    [15, 0, 30],
    [30, 0, 35],
  ]);

  const res = productionLoftSolid({
    id: 'curved_nozzle',
    sections: [
      { profile: rectProfile(16, 12), z: 0 },
      { profile: circleProfile(5), z: 35 },
    ],
    centerline,
    profileSamples: 24,
    spanSamples: 16,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.usedCenterline, true);
  assert.ok(res.volumeMM3 > 1000);
});

test('Pillar 2d: Production sweep with twist-free RMF, guide rail scaling, and twist angle', () => {
  const path = makeCubicCurve('sweep_path', [
    [0, 0, 0],
    [0, 0, 20],
    [20, 0, 40],
    [40, 0, 40],
  ]);
  const guide = makeCubicCurve('sweep_guide', [
    [6, 0, 0],
    [10, 0, 20],
    [28, 0, 40],
    [44, 0, 40],
  ]);

  const res = productionSweepSolid({
    id: 'prod_sweep',
    outer: [[-4, -3], [4, -3], [4, 3], [-4, 3]],
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
    path,
    guides: [guide],
    twistDeg: 30,
    samples: 40,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.guideRailCount, 1);
  assert.equal(res.hasSelfIntersection, false);
  assert.ok(res.minFoldOverMargin > 0.1);
  assert.ok(res.pathLengthMM > 50);
  assert.ok(res.volumeMM3 > 500);
});

// =========================================================================
// Pillar 3: Automatic Twist Minimization, Vertex Sync Pins & Diagnostics
// =========================================================================

test('Pillar 3a: Mixed-edge-count rect (4 edges) to rotated circle (2 arcs) minimizes twist automatically', () => {
  const sections = [
    { profile: rectProfile(30, 20), z: 0 },
    { profile: circleProfile(10), z: 25 },
  ];

  const sync = computeTwistFreeSync(sections, { sampleCount: 32, minimizeTwist: true });
  assert.deepEqual(sync.edgeCountsBefore, [4, 2]);
  assert.equal(sync.synchronizedSampleCount, 32);
  assert.equal(sync.hasSelfIntersection, false);
  assert.ok(Math.abs(sync.totalTwistDeg) < 10, `Expected twist-free sync (<10 deg), got ${sync.totalTwistDeg}`);

  const loft = productionLoftSolid({
    id: 'rect_to_circle',
    sections,
    profileSamples: 32,
  });
  assert.equal(loft.check.valid, true, `strict check failed: ${loft.check.issues.join('; ')}`);
  assert.ok(Math.abs(loft.syncReport.totalTwistDeg) < 10);
});

test('Pillar 3b: Editable vertex sync pins control feature alignment across sections', () => {
  const sections = [
    { profile: rectProfile(24, 24), z: 0 },
    { profile: circleProfile(12), z: 30 },
  ];

  const syncPinned = computeTwistFreeSync(sections, {
    sampleCount: 32,
    syncPins: [
      { sectionParameters: [0.0, 0.625], label: 'corner_0' },
      { sectionParameters: [0.25, 0.875], label: 'corner_1' },
      { sectionParameters: [0.5, 0.125], label: 'corner_2' },
      { sectionParameters: [0.75, 0.375], label: 'corner_3' },
    ],
  });

  assert.equal(syncPinned.resolvedSyncPins.length, 4);
  assert.equal(syncPinned.hasSelfIntersection, false);

  const loft = productionLoftSolid({
    id: 'pinned_loft',
    sections,
    syncPins: [
      { sectionParameters: [0.0, 0.625] },
      { sectionParameters: [0.5, 0.125] },
    ],
  });
  assert.equal(loft.check.valid, true, `strict check failed: ${loft.check.issues.join('; ')}`);
  assert.equal(loft.syncReport.resolvedSyncPins.length, 2);
});

test('Pillar 3c: Self-intersection / fold-over diagnostic rejects tight-bend sweep cleanly', () => {
  const tightPath = makeCubicCurve('tight_bend', [
    [0, 0, 0],
    [0, 0, 5],
    [5, 0, 5],
    [5, 0, 0],
  ]);

  assert.throws(
    () => productionSweepSolid({
      id: 'foldover_sweep',
      outer: [[-10, -10], [10, -10], [10, 10], [-10, 10]],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      path: tightPath,
      rejectSelfIntersection: true,
    }),
    err => err instanceof BrepError && err.code === 'GEOMETRY',
  );
});

test('Structured refusals reject invalid weights, interior apex points, missing faces, and bad syncPins', () => {
  const sections = [
    { profile: rectProfile(20, 20), z: 0 },
    { profile: circleProfile(8), z: 20 },
  ];

  assert.throws(
    () => productionLoftSolid({ sections, startCondition: { kind: 'normal-to-profile', weight: 0 } }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => productionLoftSolid({
      sections: [
        { profile: rectProfile(20, 20), z: 0 },
        { kind: 'point', point: [0, 0, 10] },
        { profile: circleProfile(8), z: 20 },
      ],
    }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => productionLoftSolid({
      sections,
      syncPins: [{ sectionParameters: [0.1] }],
    }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  const cyl = makeAdjacentCylinder('ref_cyl', 8, 10);
  assert.throws(
    () => productionLoftSolid({
      sections,
      startCondition: { kind: 'tangent-to-face', brep: cyl, faceName: 'nonexistent_face' },
    }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});
