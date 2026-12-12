import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSurfaceCurvature,
  buildBrep,
  checkBrep,
  checkEdgeContinuity,
  evaluateSurface,
  extendSurfaceG2OrLawAngle,
  matchSurfaceContinuity,
  untrimFace,
} from '../dist/index.js';

const createSurface = (s) => ({ kind: "surface", ...s, weights: s.controlPoints.map((r) => r.map(() => 1)) });

function makeTrimmedFaceWithTwoHoles() {
  const surface = createSurface({
    id: "plate_surf",
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[-20, -12, 0], [-20, 12, 0]],
      [[20, -12, 0], [20, 12, 0]],
    ],
  });

  const verts = [
    { id: "v0", point: [-16, -10, 0] },
    { id: "v1", point: [16, -10, 0] },
    { id: "v2", point: [16, 10, 0] },
    { id: "v3", point: [-16, 10, 0] },
    // Hole 1: [-11, -5] x [-3, 3] (CW for inner hole on +Z plane)
    { id: "h1_0", point: [-11, -3, 0] },
    { id: "h1_1", point: [-11, 3, 0] },
    { id: "h1_2", point: [-5, 3, 0] },
    { id: "h1_3", point: [-5, -3, 0] },
    // Hole 2: [5, 11] x [-3, 3] (CW for inner hole on +Z plane)
    { id: "h2_0", point: [5, -3, 0] },
    { id: "h2_1", point: [5, 3, 0] },
    { id: "h2_2", point: [11, 3, 0] },
    { id: "h2_3", point: [11, -3, 0] },
  ];
  const vMap = new Map(verts.map((v) => [v.id, v.point]));
  const mkEdge = (id, a, b) => ({
    id,
    curve: { kind: "curve", id: "c_" + id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [vMap.get(a), vMap.get(b)], weights: [1, 1] },
    vertices: [a, b],
  });

  const edges = [
    mkEdge("e0", "v0", "v1"),
    mkEdge("e1", "v1", "v2"),
    mkEdge("e2", "v2", "v3"),
    mkEdge("e3", "v3", "v0"),
    mkEdge("eh1_0", "h1_0", "h1_1"),
    mkEdge("eh1_1", "h1_1", "h1_2"),
    mkEdge("eh1_2", "h1_2", "h1_3"),
    mkEdge("eh1_3", "h1_3", "h1_0"),
    mkEdge("eh2_0", "h2_0", "h2_1"),
    mkEdge("eh2_1", "h2_1", "h2_2"),
    mkEdge("eh2_2", "h2_2", "h2_3"),
    mkEdge("eh2_3", "h2_3", "h2_0"),
  ];

  return buildBrep({
    source: { family: "test-trimmed-plate", id: "plate2" },
    vertices: verts,
    edges,
    bodies: [{
      id: "b0",
      kind: "sheet",
      shells: [{
        id: "s0",
        closed: false,
        faces: [{
          id: "top_trimmed_face",
          name: "TopFace",
          surface,
          analytic: { kind: "plane", origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          sense: "forward",
          loops: [
            {
              kind: "outer",
              uses: [
                { edge: "e0", sense: "forward" },
                { edge: "e1", sense: "forward" },
                { edge: "e2", sense: "forward" },
                { edge: "e3", sense: "forward" },
              ],
            },
            {
              kind: "inner",
              uses: [
                { edge: "eh1_0", sense: "forward" },
                { edge: "eh1_1", sense: "forward" },
                { edge: "eh1_2", sense: "forward" },
                { edge: "eh1_3", sense: "forward" },
              ],
            },
            {
              kind: "inner",
              uses: [
                { edge: "eh2_0", sense: "forward" },
                { edge: "eh2_1", sense: "forward" },
                { edge: "eh2_2", sense: "forward" },
                { edge: "eh2_3", sense: "forward" },
              ],
            },
          ],
        }],
      }],
    }],
    tolerance: 1e-4,
  });
}

function makeCurvedTargetSurface(id, cubicCoeff = 0.0) {
  const knots = [0, 0, 0, 0, 1, 1, 1, 1];
  const controlPoints = [];
  for (let i = 0; i < 4; i++) {
    const x = (20 * i) / 3;
    const a = 4.0;
    const b = cubicCoeff * 8000;
    const zs = [0, 0, a / 3, a + b];
    const row = [];
    for (let j = 0; j < 4; j++) {
      const y = (20 * j) / 3;
      row.push([x, y, zs[j]]);
    }
    controlPoints.push(row);
  }
  return createSurface({
    id,
    degreeU: 3,
    degreeV: 3,
    knotsU: knots,
    knotsV: knots,
    controlPoints,
  });
}

function makePlanarSourceSurface(id, yStart, yEnd, zOffset) {
  const knots = [0, 0, 1, 1];
  return createSurface({
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: knots,
    knotsV: knots,
    controlPoints: [
      [[0, yStart, zOffset], [0, yEnd, zOffset + 1.5]],
      [[20, yStart, zOffset], [20, yEnd, zOffset + 1.5]],
    ],
  });
}

function countInnerLoops(brep, face) {
  return face.loops.filter((lid) => brep.loops.find((l) => l.id === lid)?.kind === 'inner').length;
}

function findSharedEdge(brep) {
  const edgeFaceCounts = new Map();
  for (const ce of brep.coedges) {
    edgeFaceCounts.set(ce.edge, (edgeFaceCounts.get(ce.edge) ?? 0) + 1);
  }
  return brep.edges.find((e) => (edgeFaceCounts.get(e.id) ?? 0) === 2);
}

test('untrimFace: selectively keeps/removes interior holes and restores full underlying surface domain', () => {
  const withTwoHoles = makeTrimmedFaceWithTwoHoles();
  const topFace = withTwoHoles.faces[0];
  assert.equal(countInnerLoops(withTwoHoles, topFace), 2);

  const selective = untrimFace({
    id: 'untrim_sel',
    brep: withTwoHoles,
    faceId: topFace.id,
    mode: 'selected-holes',
    keepHoleIndices: [0],
  });
  assert.equal(selective.strictCheck.valid, true, `selective untrim failed: ${selective.strictCheck.issues.join('; ')}`);
  assert.equal(selective.keptHoleCount, 1);
  assert.equal(selective.removedHoleCount, 1);
  assert.equal(selective.restoredOuterDomain, false);
  assert.equal(selective.analyticKind, 'plane');
  assert.equal(countInnerLoops(selective.brep, selective.brep.faces[0]), 1);

  const noHoles = untrimFace({
    id: 'untrim_holes',
    brep: withTwoHoles,
    faceId: topFace.id,
    mode: 'holes-only',
  });
  assert.equal(noHoles.strictCheck.valid, true);
  assert.equal(noHoles.keptHoleCount, 0);
  assert.equal(noHoles.removedHoleCount, 2);
  assert.equal(countInnerLoops(noHoles.brep, noHoles.brep.faces[0]), 0);

  const full = untrimFace({
    id: 'untrim_all',
    brep: withTwoHoles,
    faceId: topFace.id,
    mode: 'all',
  });
  assert.equal(full.strictCheck.valid, true);
  assert.equal(full.restoredOuterDomain, true);
  assert.equal(full.keptHoleCount, 0);
  assert.equal(countInnerLoops(full.brep, full.brep.faces[0]), 0);
  const maxX = Math.max(...full.brep.vertices.map((v) => Math.abs(v.point[0])));
  assert.ok(Math.abs(maxX - 20) < 1e-4, `expected full domain outer X=20, got ${maxX}`);
  assert.ok(full.curvature.sampleCount >= 64);
});

test('extendSurfaceG2OrLawAngle: G2 curvature-continuous extension passes checkEdgeContinuity & analyzeSurfaceCurvature', () => {
  const curved = makeCurvedTargetSurface('src_curved', 0);
  const res = extendSurfaceG2OrLawAngle({
    id: 'ext_g2',
    surface: curved,
    edge: 'vMax',
    distance: 10,
    mode: 'g2',
    sewWithSource: true,
  });

  assert.equal(res.mode, 'g2');
  assert.equal(res.strictCheck.valid, true, `G2 extend strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.ok(res.seamContinuity, 'expected seam continuity report');
  assert.equal(res.seamContinuity.isG0, true);
  assert.equal(res.seamContinuity.isG1, true, `G1 failed: maxAngle=${res.seamContinuity.maxTangentAngleDeg} deg`);
  assert.equal(res.seamContinuity.isG2, true, `G2 failed: maxCurvJump=${res.seamContinuity.maxCurvatureJumpPerMM}`);
  assert.ok(res.seamContinuity.maxTangentAngleDeg < 0.5);
  assert.ok(res.seamContinuity.maxCurvatureJumpPerMM <= 1e-2);

  assert.ok(Math.abs(res.extensionCurvature.maxPrincipalCurvaturePerMM) > 1e-3);
  const recheck = checkBrep(res.brep, { strict: true });
  assert.equal(recheck.valid, true);
});

test('extendSurfaceG2OrLawAngle: law-angle theta(s) ruled/ribbon extension tracks linear and custom angle laws', () => {
  const base = makePlanarSourceSurface('base_plane', 0, 20, 0);

  const linRes = extendSurfaceG2OrLawAngle({
    id: 'ext_law_lin',
    surface: base,
    edge: 'vMax',
    distance: 8,
    mode: 'law-angle',
    angleLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: 30 },
    sewWithSource: true,
  });

  assert.equal(linRes.strictCheck.valid, true, `law-angle strict check failed: ${linRes.strictCheck.issues.join('; ')}`);
  assert.ok(linRes.seamContinuity?.isG0, 'expected G0 seam on law-angle ribbon');
  const expectedLin = [0, 7.5, 15, 22.5, 30];
  for (let i = 0; i < expectedLin.length; i++) {
    assert.ok(
      Math.abs(linRes.sampledAnglesDeg[i] - expectedLin[i]) < 0.25,
      `linear angle mismatch at station ${i}: expected ${expectedLin[i]}, got ${linRes.sampledAnglesDeg[i]}`,
    );
  }

  const customRes = extendSurfaceG2OrLawAngle({
    id: 'ext_law_custom',
    surface: base,
    edge: 'vMax',
    distance: 8,
    mode: 'law-angle',
    angleLaw: { kind: 'custom', evaluateDeg: (s) => 15 + 10 * Math.sin(Math.PI * s) },
    sewWithSource: true,
  });

  assert.equal(customRes.strictCheck.valid, true);
  assert.ok(Math.abs(customRes.sampledAnglesDeg[0] - 15) < 0.5);
  assert.ok(Math.abs(customRes.sampledAnglesDeg[2] - 25) < 0.5);
  assert.ok(Math.abs(customRes.sampledAnglesDeg[4] - 15) < 0.5);
});

test('matchSurfaceContinuity: aligns NURBS control-point rows to G1, G2, and G3 against a curved target face', () => {
  const target = makeCurvedTargetSurface('match_target', 0.00025);
  const source = makePlanarSourceSurface('match_source', 20, 40, 4.0);

  const g1 = matchSurfaceContinuity({
    id: 'match_g1',
    sourceSurface: source,
    sourceEdge: 'vMin',
    targetSurface: target,
    targetEdge: 'vMax',
    continuity: 'G1',
  });
  assert.equal(g1.strictCheck.valid, true, `G1 match strict check failed: ${g1.strictCheck.issues.join('; ')}`);
  assert.equal(g1.seamContinuity?.isG0, true);
  assert.equal(g1.seamContinuity?.isG1, true, `G1 failed: angle=${g1.seamContinuity?.maxTangentAngleDeg}`);

  const g2 = matchSurfaceContinuity({
    id: 'match_g2',
    sourceSurface: source,
    sourceEdge: 'vMin',
    targetSurface: target,
    targetEdge: 'vMax',
    continuity: 'G2',
  });
  assert.equal(g2.strictCheck.valid, true);
  assert.equal(g2.seamContinuity?.isG1, true);
  assert.equal(g2.seamContinuity?.isG2, true, `G2 failed: curvJump=${g2.seamContinuity?.maxCurvatureJumpPerMM}`);

  const g3 = matchSurfaceContinuity({
    id: 'match_g3',
    sourceSurface: source,
    sourceEdge: 'vMin',
    targetSurface: target,
    targetEdge: 'vMax',
    continuity: 'G3',
    preserveOppositeEnd: true,
  });
  assert.equal(g3.strictCheck.valid, true);
  assert.equal(g3.seamContinuity?.isG0, true);
  assert.equal(g3.seamContinuity?.isG1, true);
  assert.equal(g3.seamContinuity?.isG2, true, `G3 match lost G2: curvJump=${g3.seamContinuity?.maxCurvatureJumpPerMM}`);
  assert.ok(
    g3.maxCurvatureRateJumpPerMM2 < 2e-3,
    `G3 curvature rate jump too large: ${g3.maxCurvatureRateJumpPerMM2} /mm^2`,
  );
  assert.ok(
    g3.maxCurvatureRateJumpPerMM2 < g2.maxCurvatureRateJumpPerMM2,
    `expected G3 rate jump (${g3.maxCurvatureRateJumpPerMM2}) < G2 rate jump (${g2.maxCurvatureRateJumpPerMM2})`,
  );

  const oppMid = evaluateSurface(g3.matchedSurface, 0.5, 1);
  assert.ok(Math.abs(oppMid[1] - 40) < 1e-4, `opposite boundary y drifted: ${oppMid[1]}`);
  assert.ok(Math.abs(oppMid[2] - 5.5) < 1e-4, `opposite boundary z drifted: ${oppMid[2]}`);

  const curvReport = analyzeSurfaceCurvature(g3.brep, g3.brep.faces[1].id);
  assert.ok(curvReport.sampleCount > 0);
  const sharedEdge = findSharedEdge(g3.brep);
  assert.ok(sharedEdge, 'expected shared seam edge between target and matched surface');
  const contReport = checkEdgeContinuity(g3.brep, sharedEdge.id);
  assert.equal(contReport.isG2, true);
});

test('surface-repair-match: refuses invalid inputs with [INVALID_INPUT]', () => {
  const plate = makeTrimmedFaceWithTwoHoles();
  assert.throws(
    () => untrimFace({ brep: plate, faceId: 'nonexistent_face_id' }),
    /\[INVALID_INPUT\]/,
  );

  const surf = makePlanarSourceSurface('s', 0, 10, 0);
  assert.throws(
    () => extendSurfaceG2OrLawAngle({ surface: surf, edge: 'vMax', distance: -5, mode: 'g2' }),
    /\[INVALID_INPUT\]/,
  );

  assert.throws(
    () =>
      extendSurfaceG2OrLawAngle({
        surface: surf,
        edge: 'vMax',
        distance: 5,
        mode: 'law-angle',
        angleLaw: { kind: 'custom', evaluateDeg: () => Number.NaN },
      }),
    /\[INVALID_INPUT\]/,
  );
});
