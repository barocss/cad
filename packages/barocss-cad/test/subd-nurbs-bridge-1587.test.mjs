// #1587: SubD ↔ NURBS Bidirectional Bridge tests
// - DeRose–Kass–Truong weighted semi-sharp creases & SubD → NURBS with provenance
// - NURBS Surface → SubD Cage exact limit-surface inversion (open & periodic)
// - Multi-Face B-Rep → SubD Cage vertex welding & automatic dihedral crease detection
// - Bidirectional round-trip NURBS → SubD → NURBS Hausdorff/RMS fidelity
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  subdivideSemiSharpCage,
  subdToNurbsBridge,
  nurbsSurfaceToSubdCage,
  brepToSubdCage,
  analyzeSubdNurbsBridge,
  enforceSubdCageSymmetry,
  applySubdSculptBrush,
  createSubdParametricSession,
  checkBrep,
  evaluateSurface,
  extrudeProfileWithHoles,
  mergeBreps,
} from '../dist/index.js';

function makeCubeCage(size = 20) {
  const h = size / 2;
  const positions = [
    -h, -h, -h,  h, -h, -h,  h,  h, -h, -h,  h, -h,
    -h, -h,  h,  h, -h,  h,  h,  h,  h, -h,  h,  h,
  ];
  const faces = [
    [0, 3, 2, 1], // -Z
    [4, 5, 6, 7], // +Z
    [0, 1, 5, 4], // -Y
    [2, 3, 7, 6], // +Y
    [0, 4, 7, 3], // -X
    [1, 2, 6, 5], // +X
  ];
  return { positions, faces };
}

function makeBicubicDomeSurface(id, nU = 5, nV = 5) {
  const clampedKnots = (n, deg) => {
    const internal = n - deg - 1;
    const k = [];
    for (let i = 0; i <= deg; i++) k.push(0);
    for (let i = 1; i <= internal; i++) k.push(i / (internal + 1));
    for (let i = 0; i <= deg; i++) k.push(1);
    return k;
  };
  const controlPoints = Array.from({ length: nU }, (_, i) => {
    const u = i / (nU - 1);
    return Array.from({ length: nV }, (_, j) => {
      const v = j / (nV - 1);
      return [
        40 * u,
        30 * v,
        6 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v),
      ];
    });
  });
  const weights = Array.from({ length: nU }, () => new Array(nV).fill(1));
  return {
    kind: 'surface',
    id,
    degreeU: 3,
    degreeV: 3,
    knotsU: clampedKnots(nU, 3),
    knotsV: clampedKnots(nV, 3),
    controlPoints,
    weights,
  };
}

test('#1587 subdToNurbsBridge converts semi-sharp weighted SubD cube to watertight NURBS B-Rep with provenance', () => {
  const base = makeCubeCage(20);
  // Top rim edges have semi-sharpness 1.5 (beveled soft crease), bottom rim smooth
  const semiSharpCage = {
    ...base,
    weightedCreases: [
      { edge: [4, 5], sharpness: 1.5 },
      { edge: [5, 6], sharpness: 1.5 },
      { edge: [6, 7], sharpness: 1.5 },
      { edge: [7, 4], sharpness: 1.5 },
    ],
  };

  // Single semi-sharp step decays 1.5 -> 0.5
  const step1 = subdivideSemiSharpCage(semiSharpCage);
  assert.equal(step1.cage.faces.length, 24);
  assert.ok(Math.abs(step1.maxRemainingFiniteSharpness - 0.5) < 1e-12);

  // Full bridge runs 2 semi-sharp steps (1.5 -> 0.5 -> 0) and builds exact NURBS B-Rep
  const res = subdToNurbsBridge(semiSharpCage, { id: 'semi_cube' });
  assert.equal(res.semiSharpSteps, 2);
  const check = checkBrep(res.brep);
  assert.equal(check.valid, true, `B-Rep check failed: ${JSON.stringify(check.issues)}`);
  assert.equal(res.brep.bodies[0].kind, 'solid');

  // Every original cube face (0..5) maps to at least one generated NURBS B-Rep face
  for (let f = 0; f < 6; f++) {
    assert.ok(res.cageFaceToBrepFaces[f].length > 0, `missing provenance for cage face ${f}`);
  }

  // Semi-sharp top rim should stay noticeably closer to z = +10 than smooth bottom rim stays to z = -10
  let maxZ = -Infinity;
  let minZ = Infinity;
  for (const face of res.brep.faces) {
    const p = evaluateSurface(face.surface, 0.5, 0.5);
    if (p[2] > maxZ) maxZ = p[2];
    if (p[2] < minZ) minZ = p[2];
  }
  assert.ok(maxZ > Math.abs(minZ), `semi-sharp top maxZ=${maxZ.toFixed(3)} should exceed smooth bottom |minZ|=${Math.abs(minZ).toFixed(3)}`);
});

test('#1587 nurbsSurfaceToSubdCage solves exact limit-surface inversion and round-trips NURBS -> SubD -> NURBS', () => {
  const dome = makeBicubicDomeSurface('dome', 6, 6);
  const conv = nurbsSurfaceToSubdCage(dome, { spansU: 6, spansV: 6, fitLimitSurface: true });
  assert.equal(conv.validation.valid, true);
  assert.equal(conv.closedU, false);
  assert.equal(conv.closedV, false);
  // Exact separable tridiagonal inversion achieves machine-precision grid interpolation
  assert.ok(conv.maxFitErrorMM < 1e-11, `expected exact limit inversion, got ${conv.maxFitErrorMM}`);

  // Round-trip back to NURBS B-Rep and measure sampled nearest-surface deviation
  const bridged = subdToNurbsBridge(conv.cage, { id: 'dome_rt' });
  const check = checkBrep(bridged.brep);
  assert.equal(check.valid, true, `round-trip B-Rep check failed: ${JSON.stringify(check.issues)}`);

  const report = analyzeSubdNurbsBridge(bridged.brep, dome, {
    samplesPerFace: 5,
    toleranceMM: 0.05,
    cage: conv.cage,
  });
  assert.equal(report.cageValid, true);
  assert.equal(report.withinTolerance, true, `round-trip maxDev=${report.maxDeviationMM} mm`);
  assert.ok(report.rmsDeviationMM < 0.02, `expected low RMS deviation, got ${report.rmsDeviationMM}`);
});

test('#1587 nurbsSurfaceToSubdCage detects periodic cylindrical surface and welds seam cleanly', () => {
  const nU = 12;
  const nV = 4;
  const radius = 15;
  const height = 30;
  // Linear-in-U periodic ring (degree 1 in U, degree 1 in V) forming a closed cylinder
  const controlPoints = Array.from({ length: nU + 1 }, (_, i) => {
    const theta = (2 * Math.PI * i) / nU;
    return Array.from({ length: nV }, (_, j) => [
      radius * Math.cos(theta),
      radius * Math.sin(theta),
      (height * j) / (nV - 1),
    ]);
  });
  const weights = Array.from({ length: nU + 1 }, () => new Array(nV).fill(1));
  const knotsU = [0, 0, ...Array.from({ length: nU - 1 }, (_, i) => (i + 1) / nU), 1, 1];
  const knotsV = [0, 0, 1 / 3, 2 / 3, 1, 1];
  const cylSurf = {
    kind: 'surface',
    id: 'cyl',
    degreeU: 1,
    degreeV: 1,
    knotsU,
    knotsV,
    controlPoints,
    weights,
  };

  const conv = nurbsSurfaceToSubdCage(cylSurf, { spansU: 12, spansV: 3, fitLimitSurface: true, detectClosed: true });
  assert.equal(conv.closedU, true);
  assert.equal(conv.closedV, false);
  assert.equal(conv.validation.valid, true);
  assert.ok(conv.maxFitErrorMM < 1e-11);
  // Closed U seam means boundary edges only exist on bottom & top rims (2 * 12 = 24 edges)
  assert.equal(conv.validation.boundaryEdges.length, 24);
});

test('#1587 brepToSubdCage converts multi-face B-Rep box with welded seams and automatic 90-deg dihedral creases', () => {
  const boxBrep = extrudeProfileWithHoles({
    id: 'box_src',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [20, 0] },
      { kind: 'line', start: [20, 15] },
      { kind: 'line', start: [0, 15] },
    ],
    height: 10,
  });

  const conv = brepToSubdCage(boxBrep, { spansPerFace: 2, creaseAngleDeg: 30 });
  assert.equal(conv.originalFaceCount, 6);
  assert.equal(conv.cage.faces.length, 24); // 6 faces * (2x2) quads
  assert.equal(conv.validation.valid, true, `invalid cage: ${JSON.stringify(conv.validation)}`);
  assert.equal(conv.validation.boundaryEdges.length, 0); // watertight closed cage
  assert.ok(conv.weldedVertexCount > 0);
  // 12 box edges * 2 spans = 24 sharp 90-degree crease edges detected automatically
  assert.equal(conv.detectedCreaseCount, 24);

  // Round-trip welded creased SubD cage back to NURBS B-Rep and verify sub-0.01mm fidelity!
  const rt = subdToNurbsBridge(conv.cage, { id: 'box_rt' });
  const check = checkBrep(rt.brep);
  assert.equal(check.valid, true, `box round-trip check failed: ${JSON.stringify(check.issues)}`);

  const report = analyzeSubdNurbsBridge(rt.brep, boxBrep, {
    samplesPerFace: 3,
    toleranceMM: 1e-3,
    cage: conv.cage,
  });
  assert.equal(report.withinTolerance, true, `box round-trip maxDev=${report.maxDeviationMM} mm`);
});

test('#1587 rejects invalid sample and tolerance controls before granting a pass', () => {
  const cage = makeCubeCage();
  const left = subdToNurbsBridge(cage, {id:'left'}).brep;
  const right = subdToNurbsBridge({...cage, positions:cage.positions.map((v, i) => i % 3 === 0 ? v + 100 : v)}, {id:'right'}).brep;
  assert.ok(checkBrep(left).valid && checkBrep(right).valid);
  for (const samplesPerFace of [NaN, Infinity, -1, 0, 2.5, 33]) {
    assert.throws(() => analyzeSubdNurbsBridge(left, right, {samplesPerFace}), /integer from 2 to 32/);
  }
  for (const toleranceMM of [NaN, Infinity, -1]) {
    assert.throws(() => analyzeSubdNurbsBridge(left, right, {toleranceMM}), /finite and nonnegative/);
  }
  assert.throws(() => analyzeSubdNurbsBridge(left, right, {samplesPerFace:32}), /projection budget/);
  assert.throws(() => analyzeSubdNurbsBridge({...left, faces:[]}, right, {samplesPerFace:2}), /at least one result/);
  const report = analyzeSubdNurbsBridge(left, right, {samplesPerFace:2});
  assert.ok(report.sampleCount > 0 && Math.abs(report.maxDeviationMM - 100) < 1e-7);
  assert.equal(report.withinTolerance, false);
  const invalidCage = analyzeSubdNurbsBridge(left, left, {samplesPerFace:2, cage:{positions:[], faces:[]}});
  assert.equal(invalidCage.cageValid, false);
  assert.equal(invalidCage.withinTolerance, false);
});

test('#1587 reverse samples detect a missing component in a valid NURBS B-Rep assembly', () => {
  const cage = makeCubeCage();
  const left = subdToNurbsBridge(cage, {id:'left'}).brep;
  const right = subdToNurbsBridge({...cage, positions:cage.positions.map((v, i) => i % 3 === 0 ? v + 100 : v)}, {id:'right'}).brep;
  const reference = mergeBreps([left, right], 'subd');
  assert.ok(checkBrep(reference).valid);
  const options = {samplesPerFace:2, toleranceMM:0.05};
  const complete = analyzeSubdNurbsBridge(reference, reference, options);
  assert.equal(complete.withinTolerance, true);
  const omitted = analyzeSubdNurbsBridge(left, reference, options);
  assert.equal(omitted.sampleCount, 9 * (left.faces.length + reference.faces.length));
  assert.ok(omitted.resultToReferenceMaxMM < 1e-7);
  assert.ok(Math.abs(omitted.referenceToResultMaxMM - 100) < 1e-7);
  assert.equal(omitted.withinTolerance, false);
});

test('#1587 refuses a trimmed face rather than measuring its untrimmed support', () => {
  const ring = extrudeProfileWithHoles({
    id: 'inspection_fixture',
    outer: [[0, 0], [40, 0], [40, 30], [0, 30]].map(start => ({kind:'line', start})),
    holes: [[[12, 10], [12, 20], [26, 20], [26, 10]].map(start => ({kind:'line', start}))],
    height: 5,
  });
  const solid = subdToNurbsBridge(makeCubeCage(), {id:'result'}).brep;
  assert.ok(checkBrep(ring).valid && ring.faces.some(face => face.loops.length > 1));
  assert.throws(() => analyzeSubdNurbsBridge(solid, ring, {samplesPerFace:2}), /trimmed and faceted faces are unsupported/);
});

test('#1587 Phase 2: enforceSubdCageSymmetry mirrors vertices across symmetry plane', () => {
  const cage = makeCubeCage(20);
  // Perturb +X vertex 1 (10, -10, -10) -> (14, -10, -10)
  const perturbed = { ...cage, positions: [...cage.positions] };
  perturbed.positions[3] = 14;
  const sym = enforceSubdCageSymmetry(perturbed, { axis: 'x', offsetMM: 0, mirrorToleranceMM: 6 });
  assert.equal(sym.pairedVertices, 4);
  // Mirror vertex 0 (-10, -10, -10) should now be at X = -14
  assert.ok(Math.abs(sym.cage.positions[0] - (-14)) < 1e-6);
});

test('#1587 Phase 2: applySubdSculptBrush supports grab, inflate, smooth, flatten, crease with symmetry lock', () => {
  const cage = makeCubeCage(20);
  // Grab +X top-front corner (10, 10, 10) outward by (+4, 0, +2) with X=0 symmetry
  const grabbed = applySubdSculptBrush(cage, {
    mode: 'grab',
    center: [10, 10, 10],
    radiusMM: 6,
    strength: 1,
    delta: [4, 0, 2],
    symmetry: { axis: 'x', offsetMM: 0 },
  });
  assert.ok(grabbed.affectedVertexIndices.length >= 1);
  assert.ok(grabbed.mirroredVertexIndices.length >= 1);
  assert.ok(grabbed.maxDisplacementMM > 3);
  // Vertex 6 (+10,+10,+10) moved to (+14,+10,+12); mirror vertex 7 (-10,+10,+10) moved to (-14,+10,+12)
  assert.ok(Math.abs(grabbed.cage.positions[6 * 3] - 14) < 1e-6);
  assert.ok(Math.abs(grabbed.cage.positions[7 * 3] - (-14)) < 1e-6);
  assert.ok(Math.abs(grabbed.cage.positions[7 * 3 + 2] - 12) < 1e-6);

  // Inflate + smooth + flatten + crease
  const inflated = applySubdSculptBrush(cage, { mode: 'inflate', center: [10, 10, 10], radiusMM: 12, strength: 0.6 });
  assert.ok(inflated.maxDisplacementMM > 0);
  const smoothed = applySubdSculptBrush(inflated.cage, { mode: 'smooth', center: [10, 10, 10], radiusMM: 12, strength: 0.5 });
  assert.ok(smoothed.affectedVertexIndices.length > 0);
  const flattened = applySubdSculptBrush(inflated.cage, { mode: 'flatten', center: [0, 0, 10], radiusMM: 25, strength: 0.8, delta: [0, 0, 1] });
  assert.ok(flattened.affectedVertexIndices.length > 0);
  const creased = applySubdSculptBrush(cage, { mode: 'crease', center: [0, 10, 10], radiusMM: 12, strength: 1, creaseSharpness: 2.5 });
  assert.ok((creased.cage.weightedCreases?.length ?? 0) >= 1);
});

test('#1587 Phase 2: createSubdParametricSession propagates TNP v3 face IDs under <300ms interactive sculpt rebuild', () => {
  const session = createSubdParametricSession(makeCubeCage(20), { id: 'sculpt_body', interactiveBudgetMs: 300 });
  assert.equal(session.revision, 1);
  assert.equal(session.latest.resolvedRatio, 1);
  assert.equal(session.latest.withinInteractiveBudget, true, `initial build took ${session.latest.elapsedMs}ms`);
  assert.ok(checkBrep(session.latest.result.brep).valid);

  const initialTopFaces = session.resolveFace('subd.face.1');
  assert.ok(initialTopFaces.length >= 1);

  const { sculpt, update } = session.applyBrush({
    mode: 'grab',
    center: [10, 10, 10],
    radiusMM: 8,
    strength: 0.9,
    delta: [3, 1, 4],
    symmetry: { axis: 'x', offsetMM: 0 },
  });
  assert.equal(update.revision, 2);
  assert.ok(sculpt.maxDisplacementMM > 2);
  assert.equal(update.resolvedRatio, 1);
  assert.equal(update.withinInteractiveBudget, true, `interactive sculpt rebuild took ${update.elapsedMs}ms`);
  assert.ok(checkBrep(update.result.brep).valid);
  const nextTopFaces = session.resolveFace('subd.face.1');
  assert.ok(nextTopFaces.length >= 1);
});

test('#4185 brepToSubdCage preserves watertight closed manifold topology for trimmed/holed solids (Bracket-01, multi-hole, cylinder, L-shape)', () => {
  const cases = [
    {
      name: 'Bracket-01 (holed plate)',
      brep: extrudeProfileWithHoles({
        id: 'bracket_01',
        outer: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [64, 0] },
          { kind: 'line', start: [64, 32] },
          { kind: 'line', start: [0, 32] },
        ],
        holes: [[
          { kind: 'arc', start: [37, 16], center: [32, 16], direction: 'cw' },
          { kind: 'arc', start: [27, 16], center: [32, 16], direction: 'cw' },
        ]],
        height: 8,
      }),
    },
    {
      name: 'Multi-hole plate (genus 2)',
      brep: extrudeProfileWithHoles({
        id: 'multi_hole',
        outer: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [64, 0] },
          { kind: 'line', start: [64, 32] },
          { kind: 'line', start: [0, 32] },
        ],
        holes: [
          [
            { kind: 'arc', start: [21, 16], center: [16, 16], direction: 'cw' },
            { kind: 'arc', start: [11, 16], center: [16, 16], direction: 'cw' },
          ],
          [
            { kind: 'arc', start: [53, 16], center: [48, 16], direction: 'cw' },
            { kind: 'arc', start: [43, 16], center: [48, 16], direction: 'cw' },
          ],
        ],
        height: 8,
      }),
    },
    {
      name: 'Cylinder (trimmed circular caps)',
      brep: extrudeProfileWithHoles({
        id: 'cyl_solid',
        outer: [
          { kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' },
          { kind: 'arc', start: [-10, 0], center: [0, 0], direction: 'ccw' },
        ],
        height: 20,
      }),
    },
    {
      name: 'L-shape prism',
      brep: extrudeProfileWithHoles({
        id: 'l_prism',
        outer: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [30, 0] },
          { kind: 'line', start: [30, 10] },
          { kind: 'line', start: [10, 10] },
          { kind: 'line', start: [10, 30] },
          { kind: 'line', start: [0, 30] },
        ],
        height: 12,
      }),
    },
  ];

  for (const { name, brep } of cases) {
    const conv = brepToSubdCage(brep, { spansPerFace: 2, creaseAngleDeg: 30 });
    assert.equal(conv.validation.valid, true, `${name}: invalid SubD cage: ${JSON.stringify(conv.validation)}`);
    assert.equal(conv.validation.boundaryEdges.length, 0, `${name}: closed solid must have 0 open boundary edges, got ${conv.validation.boundaryEdges.length}`);
    assert.equal(conv.validation.nonManifoldEdges.length, 0, `${name}: closed solid must have 0 non-manifold edges`);
    assert.ok(conv.detectedCreaseCount > 0, `${name}: sharp edges must be detected as creases`);
    assert.ok(conv.cage.faces.some(f => f.length === 4), `${name}: coplanar/smooth triangle pairs should merge into quads`);

    const rt = subdToNurbsBridge(conv.cage, { id: `${brep.source ?? 'subd'}_rt` });
    const chk = checkBrep(rt.brep);
    assert.equal(chk.valid, true, `${name}: SubD -> NURBS B-Rep check failed: ${JSON.stringify(chk.issues)}`);
    const coedgeCounts = new Map();
    for (const ce of rt.brep.coedges) coedgeCounts.set(ce.edge, (coedgeCounts.get(ce.edge) ?? 0) + 1);
    const openBrepEdges = rt.brep.edges.filter(e => (coedgeCounts.get(e.id) ?? 0) < 2);
    assert.equal(openBrepEdges.length, 0, `${name}: resulting SubD B-Rep must have 0 open native boundary edges, got ${openBrepEdges.length}`);
  }
});
