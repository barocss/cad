import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BrepError,
  analyticOfFace,
  booleanTolerant,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  healTolerantBrep,
  inspectTolerantBrep,
  prismaticFromProfile,
  quarterTurn,
  revolveProfile,
  setEntityTolerance,
  sewBreps,
  solveFacePairSSI,
  solveUnifiedSSI,
  transformBrep,
  unstitchSurfaceSheet,
} from '../dist/index.js';
import { createBoxBrep } from '../dist/api/index.js';

function makeBox(id, x0, y0, z0, x1, y1, z1) {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [x0, y0] },
      { kind: 'line', start: [x1, y0] },
      { kind: 'line', start: [x1, y1] },
      { kind: 'line', start: [x0, y1] },
    ],
    from: z0,
    height: z1 - z0,
    tag: id,
  });
  return brepFromPrismatic(prism, { id });
}

function analyticCylinder(id, { radius, height, origin = [0, 0, 0], axis = [0, 0, 1] }) {
  const zCyl = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id, kind: 'extrude', sketch: `${id}_sk`, height, from: 0 },
    ],
  }).outputs[0].brep;
  let matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (Math.abs(axis[0]) > 0.9) matrix = quarterTurn('y', axis[0] > 0 ? 90 : -90);
  else if (Math.abs(axis[1]) > 0.9) matrix = quarterTurn('x', axis[1] > 0 ? -90 : 90);
  else if (axis[2] < -0.9) matrix = quarterTurn('x', 180);
  return transformBrep(zCyl, { matrix, offset: origin });
}

function analyticSphere(id, { radius, center = [0, 0, 0] }) {
  const raw = revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, 0], end: [0, radius * 2] },
      { kind: 'arc', start: [0, radius * 2], end: [0, 0], center: [0, radius], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  // revolveProfile revolves around Y-axis in XY, mapping (x, y) -> (x cos t, y, x sin t) or Z-axis depending on convention;
  // recenter from raw bbox center to requested center.
  const xs = raw.vertices.map(v => v.point[0]);
  const ys = raw.vertices.map(v => v.point[1]);
  const zs = raw.vertices.map(v => v.point[2]);
  const cx = 0.5 * (Math.min(...xs) + Math.max(...xs));
  const cy = 0.5 * (Math.min(...ys) + Math.max(...ys));
  const cz = 0.5 * (Math.min(...zs) + Math.max(...zs));
  return transformBrep(raw, {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [center[0] - cx, center[1] - cy, center[2] - cz],
  });
}

function makeBicubicWaveSurface(id, zOffset, ampX = 0, ampY = 0, span = 10) {
  const controlPoints = [];
  for (let i = 0; i < 4; i++) {
    const row = [];
    const u = i / 3;
    const x = -span + 2 * span * u;
    for (let j = 0; j < 4; j++) {
      const v = j / 3;
      const y = -span + 2 * span * v;
      const bump = Math.sin(Math.PI * u) * ampX + Math.sin(Math.PI * v) * ampY;
      row.push([x, y, zOffset + bump]);
    }
    controlPoints.push(row);
  }
  return {
    kind: 'surface',
    id,
    degreeU: 3,
    degreeV: 3,
    knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints,
    weights: controlPoints.map(r => r.map(() => 1)),
  };
}

function makeBicubicParaboloidSurface(id, zOffset, curvX, curvY, span = 10) {
  const controlPoints = [];
  for (let i = 0; i < 4; i++) {
    const row = [];
    const u = (i / 3) * 2 - 1;
    const x = u * span;
    for (let j = 0; j < 4; j++) {
      const v = (j / 3) * 2 - 1;
      const y = v * span;
      const z = zOffset + curvX * u * u + curvY * v * v;
      row.push([x, y, z]);
    }
    controlPoints.push(row);
  }
  return {
    kind: 'surface',
    id,
    degreeU: 3,
    degreeV: 3,
    knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints,
    weights: controlPoints.map(r => r.map(() => 1)),
  };
}

function makePlanarSurface(id, zOffset, span = 12) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[-span, -span, zOffset], [-span, span, zOffset]],
      [[span, -span, zOffset], [span, span, zOffset]],
    ],
    weights: [[1, 1], [1, 1]],
  };
}

function perturbVertex(brep, index, delta) {
  return {
    ...brep,
    vertices: brep.vertices.map((v, idx) =>
      idx === index
        ? { ...v, point: [v.point[0] + delta[0], v.point[1] + delta[1], v.point[2] + delta[2]] }
        : v,
    ),
  };
}

function perturbFirstPcurve(brep, deltaU) {
  let done = false;
  return {
    ...brep,
    coedges: brep.coedges.map(co => {
      if (done || co.pcurve == null) return co;
      done = true;
      return {
        ...co,
        pcurve: {
          ...co.pcurve,
          controlPoints: co.pcurve.controlPoints.map(pt => [Math.min(1, Math.max(0, pt[0] + (pt[0] > 0.5 ? -deltaU : deltaU))), pt[1], pt[2]]),
        },
      };
    }),
  };
}

// ============================================================================
// Pillar 1: Per-Edge & Per-Vertex Adaptive Tolerance (7 tests)
// ============================================================================

test('1. inspectTolerantBrep: exact box reports zero tolerance violations', () => {
  const box = makeBox('b_exact', 0, 0, 0, 20, 20, 20);
  const insp = inspectTolerantBrep(box);
  assert.equal(insp.needsHealing, false);
  assert.equal(insp.violatingVertices.length, 0);
  assert.equal(insp.violatingEdges.length, 0);
});

test('2. healTolerantBrep: heals 1e-5 mm vertex drift with monotonic ToleranceGrowthRecord and valid checkBrep', () => {
  const box = makeBox('b_vdrift', 0, 0, 0, 20, 20, 20);
  const drifted = perturbVertex(box, 0, [1e-5, 0, 0]);
  assert.equal(checkBrep(drifted).valid, false);

  const healed = healTolerantBrep(drifted, { maxToleranceMM: 0.01, reason: 'step-import-drift' });
  assert.equal(healed.healedVertexIds.length, 1);
  assert.equal(healed.checkReport.valid, true);
  assert.ok(healed.maxVertexToleranceMM >= 1e-5);
  assert.ok((healed.brep.toleranceLedger?.length ?? 0) >= 1);
  assert.equal(healed.inspectionAfter.needsHealing, false);
});

test('3. healTolerantBrep: heals 2e-4 mm edge pcurve drift with recorded audit trail', () => {
  const box = makeBox('b_pdrift', 0, 0, 0, 20, 20, 20);
  const drifted = perturbFirstPcurve(box, 2e-4);
  const insp = inspectTolerantBrep(drifted);
  assert.ok(insp.violatingEdges.length >= 1);

  const healed = healTolerantBrep(drifted, { maxToleranceMM: 0.05, reason: 'pcurve-refit-drift' });
  assert.ok(healed.healedEdgeIds.length >= 1);
  assert.equal(healed.checkReport.valid, true);
  assert.ok(healed.maxEdgeToleranceMM >= 2e-4);
});

test('4. healTolerantBrep: refuses gap exceeding maxToleranceMM cap', () => {
  const box = makeBox('b_cap', 0, 0, 0, 20, 20, 20);
  const broken = perturbVertex(box, 0, [0.5, 0, 0]);
  assert.throws(
    () => healTolerantBrep(broken, { maxToleranceMM: 0.05 }),
    err => err instanceof BrepError && err.code === 'GEOMETRY',
  );
});

test('5. healTolerantBrep: refuses non-positive maxToleranceMM', () => {
  const box = makeBox('b_badcap', 0, 0, 0, 10, 10, 10);
  assert.throws(
    () => healTolerantBrep(box, { maxToleranceMM: 0 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});

test('6. setEntityTolerance: grows individual vertex and edge tolerances with full auditability', () => {
  const box = makeBox('b_settol', 0, 0, 0, 10, 10, 10);
  const vId = box.vertices[0].id;
  const eId = box.edges[0].id;
  const b1 = setEntityTolerance(box, 'vertex', vId, 1e-4, 'cross-cad-vertex-merge');
  const b2 = setEntityTolerance(b1, 'edge', eId, 2e-4, 'cross-cad-edge-seam');
  assert.equal(b2.vertices[0].tolerance, 1e-4);
  assert.equal(b2.edges[0].tolerance, 2e-4);
  assert.equal(b2.toleranceLedger?.length, 2);
  assert.equal(checkBrep(b2, { requireGrowthReasonAboveMM: 1e-6 }).valid, true);
});

test('7. setEntityTolerance: refuses unknown entity ID or empty reason', () => {
  const box = makeBox('b_setbad', 0, 0, 0, 10, 10, 10);
  assert.throws(
    () => setEntityTolerance(box, 'vertex', 'missing_v', 1e-4, 'test'),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => setEntityTolerance(box, 'edge', box.edges[0].id, 1e-4, '   '),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});

// ============================================================================
// Pillar 2: Unified General NURBS×NURBS & NURBS×Analytic SSI Marching (9 tests)
// ============================================================================

test('8. solveUnifiedSSI: bicubic NURBS × bicubic NURBS transverse intersection with synchronized p-curves', () => {
  const sA = makeBicubicWaveSurface('nurbs_a', 0, 3, 0, 10);
  const sB = makeBicubicWaveSurface('nurbs_b', 1.2, 0, 3, 10);
  const res = solveUnifiedSSI(sA, sB, { step: 0.6, tolerance: 1e-4, grid: 18 });
  assert.equal(res.pairKind, 'nurbs-nurbs');
  assert.ok(res.contactType === 'transverse' || res.contactType === 'transverse-with-singularities');
  assert.ok(res.branches.length >= 1);
  const b = res.branches[0];
  assert.ok(b.synchronizedCurve.curve3d.controlPoints.length >= 2);
  assert.ok(b.synchronizedCurve.pcurveA.controlPoints.length >= 2);
  assert.ok(b.synchronizedCurve.pcurveB.controlPoints.length >= 2);
  assert.ok(b.maxDeviationMM < 1e-2);
});

test('9. solveUnifiedSSI: bicubic NURBS × analytic plane classifies as nurbs-analytic and projects accurately', () => {
  const sA = makeBicubicParaboloidSurface('nurbs_dome', -2, 6, 6, 10);
  const sB = makePlanarSurface('plane_cut', 4.0, 12);
  const res = solveUnifiedSSI(sA, sB, { step: 0.6, tolerance: 1e-4, grid: 20 });
  assert.equal(res.pairKind, 'nurbs-analytic');
  assert.ok(res.branches.length >= 1);
  for (const pt of res.branches[0].chain.points) {
    assert.ok(Math.abs(pt[2] - 4.0) < 1e-3, `z=${pt[2]} should lie on z=4.0`);
  }
});

test('10. solveUnifiedSSI: bicubic NURBS × analytic sphere face extracts synchronized intersection curve', () => {
  const dome = makeBicubicParaboloidSurface('nurbs_saddle', 0, 4, -4, 10);
  const sph = analyticSphere('sph_ssi', { radius: 8, center: [0, 0, 0] });
  const sphFace = sph.faces[0];
  const res = solveUnifiedSSI(dome, sphFace.surface, { step: 0.6, tolerance: 1e-4, grid: 20 }, { faceB: sphFace });
  assert.equal(res.pairKind, 'nurbs-analytic');
  assert.ok(res.branches.length >= 1);
  for (const pt of res.branches[0].chain.points) {
    const r = Math.hypot(pt[0], pt[1], pt[2]);
    assert.ok(Math.abs(r - 8) < 1e-2, `point radius ${r} should be near 8`);
  }
});

test('11. solveUnifiedSSI: bicubic NURBS × bicubic NURBS grazing tangent-curve contact', () => {
  // sA & sB both have inner rows (i=1,2) at z=0 so they touch tangentially at z=0 along x=0
  const mkTangentSheet = (id, edgeZ) => {
    const zs = [edgeZ, -edgeZ / 3, -edgeZ / 3, edgeZ];
    const controlPoints = zs.map((z, i) => {
      const x = -8 + (16 * i) / 3;
      return [0, 1, 2, 3].map(j => [x, -8 + (16 * j) / 3, z]);
    });
    return {
      kind: 'surface', id, degreeU: 3, degreeV: 3,
      knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints, weights: controlPoints.map(r => r.map(() => 1)),
    };
  };
  const sA = mkTangentSheet('tan_a', 3);
  const sB = mkTangentSheet('tan_b', -3);
  const res = solveUnifiedSSI(sA, sB, { step: 0.8, tolerance: 1e-4, grid: 16 });
  assert.equal(res.pairKind, 'nurbs-nurbs');
  assert.ok(res.contactType === 'tangent-curve' || res.contactType === 'transverse-with-singularities');
  assert.ok(res.branches.length >= 1);
  assert.ok(res.singularities.length >= 1);
});

test('12. solveUnifiedSSI: sphere tangent to plane detects tangent-point singularity', () => {
  const sph = analyticSphere('sph_tan', { radius: 6, center: [0, 0, 6] });
  const pl = makePlanarSurface('pl_tan', 0, 10);
  const results = sph.faces.map(f =>
    solveUnifiedSSI(f.surface, pl, { step: 0.5, tolerance: 1e-4, grid: 16 }, { faceA: f }),
  );
  const hit = results.find(r => r.contactType === 'tangent-point' || r.contactType === 'tangent-curve');
  assert.ok(hit, `expected tangent-point or tangent-curve on one of ${sph.faces.length} sphere faces`);
  assert.ok(hit.singularities.length >= 1);
  assert.ok(hit.singularities[0].normalCrossNorm < 0.05);
});

test('13. solveUnifiedSSI: coincident overlapping NURBS surfaces classify as coincident-overlap', () => {
  const sA = makeBicubicWaveSurface('ov_a', 2, 1.5, 1.5, 8);
  const sB = makeBicubicWaveSurface('ov_b', 2, 1.5, 1.5, 8);
  const res = solveUnifiedSSI(sA, sB, { step: 0.8, tolerance: 1e-4, grid: 12 });
  assert.equal(res.contactType, 'coincident-overlap');
  assert.ok(res.overlapSampleCount >= 1);
});

test('14. solveUnifiedSSI: disjoint NURBS surfaces classify as disjoint', () => {
  const sA = makeBicubicWaveSurface('dis_a', 0, 1, 1, 8);
  const sB = makeBicubicWaveSurface('dis_b', 15, 1, 1, 8);
  const res = solveUnifiedSSI(sA, sB, { step: 0.8, tolerance: 1e-4, grid: 12 });
  assert.equal(res.contactType, 'disjoint');
  assert.equal(res.branches.length, 0);
});

test('15. solveFacePairSSI: equal-radius orthogonal cylinder faces detect intersecting branches and singularities', () => {
  const c1 = analyticCylinder('c1_ssi', { radius: 8, height: 30, origin: [0, 0, -15], axis: [0, 0, 1] });
  const c2 = analyticCylinder('c2_ssi', { radius: 8, height: 30, origin: [-15, 0, 0], axis: [1, 0, 0] });
  const cylFace1 = c1.faces.find(f => f.analytic?.kind === 'cylinder') ?? c1.faces[0];
  const cylFace2 = c2.faces.find(f => f.analytic?.kind === 'cylinder') ?? c2.faces[0];
  const res = solveFacePairSSI(cylFace1, cylFace2, { step: 0.6, tolerance: 1e-4, grid: 20 });
  assert.equal(res.pairKind, 'analytic-analytic');
  assert.ok(res.branches.length >= 1);
});

test('16. solveFacePairSSI: cylinder face × planar face produces certified circular intersection branch', () => {
  const c = analyticCylinder('c_pl', { radius: 6, height: 20, origin: [0, 0, -10], axis: [0, 0, 1] });
  const box = makeBox('b_pl', -12, -12, 0, 12, 12, 5);
  const cylFace = c.faces.find(f => analyticOfFace(f)?.kind === 'cylinder') ?? c.faces[0];
  const botFace = box.faces.find(f => {
    const d = analyticOfFace(f);
    return d?.kind === 'plane' && Math.abs(Math.abs(d.normal[2]) - 1) < 1e-6 && Math.abs(d.origin[2]) < 1e-6;
  }) ?? box.faces[0];
  const res = solveFacePairSSI(cylFace, botFace, { step: 0.5, tolerance: 1e-4, grid: 20 });
  assert.ok(res.branches.length >= 1);
  for (const pt of res.branches[0].chain.points) {
    assert.ok(Math.abs(Math.hypot(pt[0], pt[1]) - 6) < 1e-2);
    assert.ok(Math.abs(pt[2]) < 1e-2);
  }
});

// ============================================================================
// Pillar 3: Equal-Diameter / Coplanar / Near-Tangent Boolean Torture Gate (16 tests)
// ============================================================================

test('17. booleanTolerant: equal-diameter orthogonal cylinder union (R=10, Z & X) passes checkBrep and Steinmetz volume', () => {
  const R = 10;
  const L = 40;
  const c1 = analyticCylinder('t17_a', { radius: R, height: L, origin: [0, 0, -L / 2], axis: [0, 0, 1] });
  const c2 = analyticCylinder('t17_b', { radius: R, height: L, origin: [-L / 2, 0, 0], axis: [1, 0, 0] });
  const res = booleanTolerant(c1, c2, 'union');
  assert.equal(res.checkReport.valid, true);
  assert.ok(res.degeneraciesDetected.includes('equal-diameter-cylinder-pair'));
  const expectedVol = 2 * Math.PI * R * R * L - (16 / 3) * R * R * R;
  assert.ok(Math.abs(res.volumeMM3 - expectedVol) / expectedVol < 0.01, `vol=${res.volumeMM3}, expected=${expectedVol}`);
});

test('18. booleanTolerant: equal-diameter orthogonal cylinder subtract (R=10, Z - X) passes checkBrep and exact volume', () => {
  const R = 10;
  const L = 40;
  const c1 = analyticCylinder('t18_a', { radius: R, height: L, origin: [0, 0, -L / 2], axis: [0, 0, 1] });
  const c2 = analyticCylinder('t18_b', { radius: R, height: L, origin: [-L / 2, 0, 0], axis: [1, 0, 0] });
  const res = booleanTolerant(c1, c2, 'difference');
  assert.equal(res.checkReport.valid, true);
  const expectedVol = Math.PI * R * R * L - (16 / 3) * R * R * R;
  assert.ok(Math.abs(res.volumeMM3 - expectedVol) / expectedVol < 0.01, `vol=${res.volumeMM3}, expected=${expectedVol}`);
});

test('19. booleanTolerant: equal-diameter orthogonal cylinder intersect (Steinmetz bicylinder R=10)', () => {
  const R = 10;
  const L = 40;
  const c1 = analyticCylinder('t19_a', { radius: R, height: L, origin: [0, 0, -L / 2], axis: [0, 0, 1] });
  const c2 = analyticCylinder('t19_b', { radius: R, height: L, origin: [-L / 2, 0, 0], axis: [1, 0, 0] });
  const res = booleanTolerant(c1, c2, 'intersection');
  assert.equal(res.checkReport.valid, true);
  const expectedVol = (16 / 3) * R * R * R;
  assert.ok(Math.abs(res.volumeMM3 - expectedVol) / expectedVol < 0.01, `vol=${res.volumeMM3}, expected=${expectedVol}`);
});

test('20. booleanTolerant: equal-radius asymmetric T-junction pipe union (R=8)', () => {
  const R = 8;
  const cMain = analyticCylinder('t20_main', { radius: R, height: 50, origin: [0, 0, -25], axis: [0, 0, 1] });
  const cBranch = analyticCylinder('t20_br', { radius: R, height: 25, origin: [0, 0, 0], axis: [1, 0, 0] });
  const res = booleanTolerant(cMain, cBranch, 'union');
  assert.equal(res.checkReport.valid, true);
  const expectedVol = Math.PI * R * R * 50 + Math.PI * R * R * 25 - (8 / 3) * R * R * R;
  assert.ok(Math.abs(res.volumeMM3 - expectedVol) / expectedVol < 0.015, `vol=${res.volumeMM3}, expected=${expectedVol}`);
});

test('21. booleanTolerant: equal-radius orthogonal cylinder union (R=6, Y & Z)', () => {
  const R = 6;
  const L = 30;
  const c1 = analyticCylinder('t21_a', { radius: R, height: L, origin: [0, 0, -L / 2], axis: [0, 0, 1] });
  const c2 = analyticCylinder('t21_b', { radius: R, height: L, origin: [0, -L / 2, 0], axis: [0, 1, 0] });
  const res = booleanTolerant(c1, c2, 'union');
  assert.equal(res.checkReport.valid, true);
  const expectedVol = 2 * Math.PI * R * R * L - (16 / 3) * R * R * R;
  assert.ok(Math.abs(res.volumeMM3 - expectedVol) / expectedVol < 0.01);
});

test('22. booleanTolerant: equal-radius orthogonal cylinder subtract (R=6, Y - Z)', () => {
  const R = 6;
  const L = 30;
  const c1 = analyticCylinder('t22_a', { radius: R, height: L, origin: [0, -L / 2, 0], axis: [0, 1, 0] });
  const c2 = analyticCylinder('t22_b', { radius: R, height: L, origin: [0, 0, -L / 2], axis: [0, 0, 1] });
  const res = booleanTolerant(c1, c2, 'difference');
  assert.equal(res.checkReport.valid, true);
  const expectedVol = Math.PI * R * R * L - (16 / 3) * R * R * R;
  assert.ok(Math.abs(res.volumeMM3 - expectedVol) / expectedVol < 0.01);
});

test('23. booleanTolerant: 1e-5 mm X-coplanar drifted boxes union passes checkBrep and volume', () => {
  const b1 = makeBox('t23_a', 0, 0, 0, 20, 20, 20);
  const b2 = makeBox('t23_b', 20 - 1e-5, 0, 0, 40, 20, 20);
  const res = booleanTolerant(b1, b2, 'union');
  assert.equal(res.checkReport.valid, true);
  assert.ok(Math.abs(res.volumeMM3 - 16000) < 1, `vol=${res.volumeMM3}`);
});

test('24. booleanTolerant: 1e-5 mm Z-top coplanar drifted pocket subtract passes checkBrep and volume', () => {
  const b1 = makeBox('t24_a', 0, 0, 0, 20, 20, 20);
  const b2 = makeBox('t24_b', 5, 5, 10, 15, 15, 20 + 1e-5);
  const res = booleanTolerant(b1, b2, 'difference');
  assert.equal(res.checkReport.valid, true);
  assert.ok(Math.abs(res.volumeMM3 - 7000) < 1, `vol=${res.volumeMM3}`);
});

test('25. booleanTolerant: 2e-5 mm Y-coplanar drifted boxes union passes checkBrep and volume', () => {
  const b1 = makeBox('t25_a', 0, 0, 0, 15, 15, 15);
  const b2 = makeBox('t25_b', 0, 15 - 2e-5, 0, 15, 30, 15);
  const res = booleanTolerant(b1, b2, 'union');
  assert.equal(res.checkReport.valid, true);
  assert.ok(Math.abs(res.volumeMM3 - 6750) < 1, `vol=${res.volumeMM3}`);
});

test('26. booleanTolerant: 1e-5 mm vertex-drifted STEP-like input union auto-heals and passes checkBrep', () => {
  const b1 = perturbVertex(makeBox('t26_a', 0, 0, 0, 20, 20, 20), 0, [1e-5, 0, 0]);
  const b2 = makeBox('t26_b', 10, 0, 0, 30, 20, 20);
  const res = booleanTolerant(b1, b2, 'union');
  assert.equal(res.healedInputA, true);
  assert.equal(res.checkReport.valid, true);
  assert.ok(Math.abs(res.volumeMM3 - 12000) < 1);
});

test('27. booleanTolerant: 1e-5 mm vertex-drifted STEP-like input subtract auto-heals and passes checkBrep', () => {
  const b1 = perturbVertex(makeBox('t27_a', 0, 0, 0, 20, 20, 20), 2, [0, 1e-5, 0]);
  const b2 = makeBox('t27_b', 5, 5, -2, 15, 15, 22);
  const res = booleanTolerant(b1, b2, 'difference');
  assert.equal(res.healedInputA, true);
  assert.equal(res.checkReport.valid, true);
  assert.ok(Math.abs(res.volumeMM3 - 6000) < 1);
});

test('28. booleanTolerant: exact coplanar touching boxes union passes checkBrep and volume', () => {
  const b1 = makeBox('t28_a', 0, 0, 0, 10, 10, 10);
  const b2 = makeBox('t28_b', 10, 0, 0, 20, 10, 10);
  const res = booleanTolerant(b1, b2, 'union');
  assert.equal(res.checkReport.valid, true);
  assert.ok(Math.abs(res.volumeMM3 - 2000) < 1);
});

test('29. booleanTolerant: coplanar flush cylinder boss on planar box union', () => {
  const box = makeBox('t29_box', -15, -15, 0, 15, 15, 10);
  const cyl = analyticCylinder('t29_cyl', { radius: 6, height: 12, origin: [0, 0, 10], axis: [0, 0, 1] });
  const res = booleanTolerant(box, cyl, 'union');
  assert.equal(res.checkReport.valid, true);
  const expected = 30 * 30 * 10 + Math.PI * 36 * 12;
  assert.ok(Math.abs(res.volumeMM3 - expected) < 2);
});

test('30. booleanTolerant: coplanar flush cylinder bore through box subtract', () => {
  const box = makeBox('t30_box', -15, -15, 0, 15, 15, 10);
  const cyl = analyticCylinder('t30_cyl', { radius: 5, height: 10, origin: [0, 0, 0], axis: [0, 0, 1] });
  const res = booleanTolerant(box, cyl, 'difference');
  assert.equal(res.checkReport.valid, true);
  const expected = 30 * 30 * 10 - Math.PI * 25 * 10;
  assert.ok(Math.abs(res.volumeMM3 - expected) < 2);
});

test('31. booleanTolerant: cylindrical/prism feature cut into spherical dome passes checkBrep and volume', () => {
  const dome = analyticSphere('t31_dome', { radius: 15, center: [0, 0, 0] });
  const cutter = analyticCylinder('t31_cut', { radius: 6, height: 40, origin: [0, 0, -20], axis: [0, 0, 1] });
  const res = booleanTolerant(dome, cutter, 'difference');
  assert.equal(res.checkReport.valid, true);
  // Napkin ring formula: V = (4/3) * pi * h^3 where h = sqrt(R^2 - r^2)
  const h = Math.sqrt(15 * 15 - 6 * 6);
  const expected = (4 / 3) * Math.PI * h * h * h;
  assert.ok(Math.abs(res.volumeMM3 - expected) / expected < 0.01, `vol=${res.volumeMM3}, expected=${expected}`);
});

test('32. booleanTolerant: rectangular boss union onto spherical dome passes checkBrep and volume bounds', () => {
  const dome = analyticSphere('t32_dome', { radius: 14, center: [0, 0, 0] });
  const boss = makeBox('t32_boss', -5, -5, 5, 5, 5, 20);
  const res = booleanTolerant(dome, boss, 'union');
  assert.equal(res.checkReport.valid, true);
  const vDome = (4 / 3) * Math.PI * 14 * 14 * 14;
  assert.ok(res.volumeMM3 > vDome + 300 && res.volumeMM3 < vDome + 1500, `vol=${res.volumeMM3}, vDome=${vDome}`);
});

test('33. #5128: sewBreps (1.15x gap multiplier) + healTolerantBrep tightening passes strict 0.05 mm checkBrep cap at 0.04 mm seam gap', () => {
  const gapMM = 0.04;
  const un = unstitchSurfaceSheet({ brep: createBoxBrep(50, 40, 30, { id: 'bx5128' }) });
  const shifted = un.breps.map((sh, idx) =>
    idx % 2 === 0
      ? sh
      : {
          ...sh,
          vertices: sh.vertices.map(v => ({ ...v, point: [v.point[0], v.point[1], v.point[2] + gapMM] })),
          edges: sh.edges.map(e => ({
            ...e,
            curve: { ...e.curve, controlPoints: e.curve.controlPoints.map(p => [p[0], p[1], p[2] + gapMM]) },
          })),
        },
  );
  const sewn = sewBreps({ id: 'ts5128', breps: shifted, tolerance: gapMM * 3 });
  assert.ok(Math.max(...sewn.edges.map(e => e.tolerance)) <= 0.05, 'sewBreps 1.15x multiplier keeps 0.04 mm gap under 0.05 mm cap');
  const healed = healTolerantBrep(sewn, { maxToleranceMM: 0.5 });
  const strictRep = checkBrep(healed.brep, { strict: true });
  assert.equal(strictRep.valid, true, `#5128 strict checkBrep failed: ${strictRep.issues.join('; ')}`);

  // Also verify healTolerantBrep tightens pre-existing oversized (2x = 0.08 mm) tolerances back under 0.05 mm.
  const inflated = {
    ...sewn,
    edges: sewn.edges.map(e => ({ ...e, tolerance: Math.max(e.tolerance, 0.08) })),
    vertices: sewn.vertices.map(v => ({ ...v, tolerance: Math.max(v.tolerance, 0.08) })),
  };
  assert.equal(checkBrep(inflated, { strict: true }).valid, false, 'inflated 0.08 mm tolerances should fail strict 0.05 mm cap');
  const tightened = healTolerantBrep(inflated, { maxToleranceMM: 0.5 });
  assert.ok(tightened.maxEdgeToleranceMM <= 0.05, `tightened maxEdgeToleranceMM=${tightened.maxEdgeToleranceMM}`);
  assert.ok(tightened.maxVertexToleranceMM <= 0.05, `tightened maxVertexToleranceMM=${tightened.maxVertexToleranceMM}`);
  assert.equal(checkBrep(tightened.brep, { strict: true }).valid, true, 'tightened B-Rep passes strict checkBrep');
});
