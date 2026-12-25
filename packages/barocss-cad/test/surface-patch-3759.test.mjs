import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBrep,
  checkBrep,
  evaluateCadPart,
  lineCurve,
  ruledSurface,
  surfacePatch,
  unstitchSurfaceSheet,
} from '../dist/index.js';

test('(1) buildStarQuadFallback produces non-folded strict B-Rep with honest C0 continuity & real gap/deviation on folded 3D loops (#3759)', () => {
  // Strongly folded 5-sided 3D corner opening (two orthogonal vertical walls meeting a horizontal floor)
  // that forces Case 3 thin-plate single-face patch to exceed maxGap and fall back to buildStarQuadFallback.
  const folded5 = [
    lineCurve('f0', [0, 0, 0], [30, 0, 0]),
    lineCurve('f1', [30, 0, 0], [30, 0, 30]),
    lineCurve('f2', [30, 0, 30], [0, 0, 30]),
    lineCurve('f3', [0, 0, 30], [0, 30, 30]),
    lineCurve('f4', [0, 30, 30], [0, 0, 0]),
  ];

  const res = surfacePatch({
    id: 'star_folded5',
    curves: folded5,
    continuity: 'G1',
    tolerance: 1e-4,
  });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `star-quad fallback strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(res.report.faces, 5, 'folded 5-sided loop must enter 5-quad star fallback');
  assert.equal(res.report.continuityRequested, 'G1');
  assert.equal(res.report.continuityAchieved, 'C0', 'star fallback only solves C0 and must report C0 honestly');
  assert.ok(Number.isFinite(res.report.maxBoundaryGap) && res.report.maxBoundaryGap >= 0);
  assert.ok(Number.isFinite(res.report.maxNormalDeviationDeg) && res.report.maxNormalDeviationDeg >= 0);

  // Verify every quad surface is free of bowtie self-folding: corner (0,1) must equal center vertex, not outer midpoint!
  const centerV = res.brep.vertices.find(v => v.id === 'star_folded5_vc');
  assert.ok(centerV, 'expected center vertex star_folded5_vc');
  for (const f of res.brep.faces) {
    const cps = f.surface.controlPoints;
    const p01 = cps[0][cps[0].length - 1]; // (u=0, v=1) must be vc
    const distToVc = Math.hypot(p01[0] - centerV.point[0], p01[1] - centerV.point[1], p01[2] - centerV.point[2]);
    assert.ok(distToVc < 0.05, `quad ${f.id} corner (0,1) should sit at vc (dist=${distToVc.toFixed(4)} mm)`);
  }
});

test('(2) Case 2 4-sided patch enforces maxGap gate & resolves sense consistently for high-curvature non-planar loops (#3759)', () => {
  // Strongly folded 4-sided 3D saddle/corner loop with curved edges
  const folded4 = [
    {
      kind: 'curve', id: 's0', degree: 2, knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[0, 0, 0], [15, 0, 14], [30, 0, 0]], weights: [1, 1, 1],
    },
    {
      kind: 'curve', id: 's1', degree: 2, knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[30, 0, 0], [30, 15, -14], [30, 30, 0]], weights: [1, 1, 1],
    },
    {
      kind: 'curve', id: 's2', degree: 2, knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[30, 30, 0], [15, 30, 14], [0, 30, 0]], weights: [1, 1, 1],
    },
    {
      kind: 'curve', id: 's3', degree: 2, knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[0, 30, 0], [0, 15, -14], [0, 0, 0]], weights: [1, 1, 1],
    },
  ];
  const res = surfacePatch({
    id: 'saddle4',
    curves: folded4,
    continuity: 'C0',
    tolerance: 1e-4,
  });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `4-sided saddle strict check failed: ${chk.issues.join('; ')}`);
  // Must satisfy tight boundary gap (never silently inflated to multi-mm)
  assert.ok(res.report.maxBoundaryGap <= 0.05, `expected tight maxBoundaryGap <= 0.05 mm, got ${res.report.maxBoundaryGap}`);
});

test('(3) multi-body anonymous sides with colliding edge IDs do not collide, and 180° inverted normals are NOT masked as 0° G1 (#3759)', () => {
  // Build two SEPARATE ruled-surface sheets with IDENTICAL default id ('ruled_surface' -> identical edge IDs!)
  const wallLeft = ruledSurface({
    curves: [lineCurve('l0', [0, 0, 0], [10, 0, 0])],
    directionMode: 'direction',
    direction: [0, 1, 0],
    length: 20,
  }).brep;
  const wallRight = ruledSurface({
    curves: [lineCurve('r0', [30, 0, 0], [40, 0, 0])],
    directionMode: 'direction',
    direction: [0, 1, 0],
    length: 20,
  }).brep;

  const leftEdge = wallLeft.edges.find(e => {
    const p0 = e.curve.controlPoints[0], p1 = e.curve.controlPoints[e.curve.controlPoints.length - 1];
    return Math.abs(p0[0] - 10) < 1e-6 && Math.abs(p1[0] - 10) < 1e-6;
  });
  const rightEdge = wallRight.edges.find(e => {
    const p0 = e.curve.controlPoints[0], p1 = e.curve.controlPoints[e.curve.controlPoints.length - 1];
    return Math.abs(p0[0] - 30) < 1e-6 && Math.abs(p1[0] - 30) < 1e-6;
  });
  assert.ok(leftEdge && rightEdge);

  // Force identical edge IDs on both anonymous sides to prove globalKey uses sideIdx when `body` is omitted!
  const cloneWithSameEdgeId = (b, targetEdgeId) => {
    const loopById = new Map(b.loops.map(l => [l.id, l]));
    const ceById = new Map(b.coedges.map(c => [c.id, c]));
    return buildBrep({
      source: { family: 'test', id: 'anon' },
      vertices: b.vertices.map(v => ({ id: v.id, point: [...v.point], tolerance: v.tolerance })),
      edges: b.edges.map(e => ({
        id: e.id === targetEdgeId ? 'shared_eid' : e.id,
        curve: e.curve,
        vertices: [...e.vertices],
        tolerance: e.tolerance,
      })),
      bodies: [{
        id: 'b0',
        kind: 'sheet',
        shells: [{
          id: 'sh0',
          closed: false,
          faces: b.faces.map(f => ({
            id: f.id,
            surface: f.surface,
            sense: f.sense,
            loops: f.loops.map(lid => ({
              kind: loopById.get(lid).kind,
              uses: loopById.get(lid).coedges.map(cid => {
                const ce = ceById.get(cid);
                return { edge: ce.edge === targetEdgeId ? 'shared_eid' : ce.edge, sense: ce.sense };
              }),
            })),
          })),
        }],
      }],
      tolerance: 1e-4,
    });
  };

  const anonA = cloneWithSameEdgeId(wallLeft, leftEdge.id);
  const anonB = cloneWithSameEdgeId(wallRight, rightEdge.id);

  // Both sides omit `body` AND both reference edge id 'shared_eid' — must NOT throw duplicate edge!
  const resAnon = surfacePatch({
    id: 'anon_multi_body',
    sides: [
      { brep: anonA, edges: ['shared_eid'] },
      { brep: anonB, edges: ['shared_eid'] },
    ],
    curves: [
      lineCurve('fb', [10, 0, 0], [30, 0, 0]),
      lineCurve('bb', [30, 20, 0], [10, 20, 0]),
    ],
    continuity: 'G1',
  });
  assert.equal(checkBrep(resAnon.brep, { strict: true }).valid, true);
  assert.equal(resAnon.report.continuityAchieved, 'G1');
  assert.ok(resAnon.report.maxNormalDeviationDeg < 1.0);

  // Now flip anonB's face normal 180° (opposite to anonA): signed normal check must detect ~180° deviation & report C0!
  const loopByIdB = new Map(anonB.loops.map(l => [l.id, l]));
  const ceByIdB = new Map(anonB.coedges.map(c => [c.id, c]));
  const anonBFlipped = buildBrep({
    source: { family: 'test', id: 'anon_flip' },
    vertices: anonB.vertices.map(v => ({ id: v.id, point: [...v.point], tolerance: v.tolerance })),
    edges: anonB.edges.map(e => ({ id: e.id, curve: e.curve, vertices: [...e.vertices], tolerance: e.tolerance })),
    bodies: [{
      id: 'b0',
      kind: 'sheet',
      shells: [{
        id: 'sh0',
        closed: false,
        faces: anonB.faces.map(f => ({
          id: f.id,
          surface: f.surface,
          sense: f.sense === 'forward' ? 'reversed' : 'forward',
          loops: f.loops.map(lid => ({
            kind: loopByIdB.get(lid).kind,
            uses: [...loopByIdB.get(lid).coedges].reverse().map(cid => {
              const ce = ceByIdB.get(cid);
              return { edge: ce.edge, sense: ce.sense === 'forward' ? 'reversed' : 'forward' };
            }),
          })),
        })),
      }],
    }],
    tolerance: 1e-4,
  });
  assert.equal(checkBrep(anonBFlipped, { strict: true }).valid, true);

  const resInverted = surfacePatch({
    id: 'anon_inverted_g1',
    sides: [
      { brep: anonA, edges: ['shared_eid'] },
      { brep: anonBFlipped, edges: ['shared_eid'] },
    ],
    curves: [
      lineCurve('fb', [10, 0, 0], [30, 0, 0]),
      lineCurve('bb', [30, 20, 0], [10, 20, 0]),
    ],
    continuity: 'G1',
  });
  assert.equal(checkBrep(resInverted.brep, { strict: true }).valid, true);
  assert.ok(
    resInverted.report.maxNormalDeviationDeg > 170,
    `180° inverted adjacent normal must be detected (> 170°), got ${resInverted.report.maxNormalDeviationDeg.toFixed(2)}°`,
  );
  assert.equal(resInverted.report.continuityAchieved, 'C0');
});

test('(4) #5329: 5-face open box shell top 4-edge loop G1 patch uses smooth corner taper with G1 <= 2.5 deg and strict B-Rep', () => {
  const part = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
    ],
  });
  const box = part.outputs[0].brep;
  const topFace = box.faces.find(f => f.name?.endsWith('top'));
  const shell5 = unstitchSurfaceSheet({ brep: box, faces: [topFace.name] }).breps.find(b => b.faces.length === 5);
  const topEdges = shell5.edges.filter(e => {
    const p0 = shell5.vertices.find(v => v.id === e.vertices[0]).point;
    const p1 = shell5.vertices.find(v => v.id === e.vertices[1]).point;
    return Math.abs(p0[2] - 20) < 1e-3 && Math.abs(p1[2] - 20) < 1e-3;
  });
  const res = surfacePatch({
    id: 'box5_g1_5329',
    sides: [{ brep: shell5, edges: topEdges.map(e => e.name) }],
    continuity: 'G1',
    bulge: 0,
  });
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.report.continuityAchieved, 'G1');
  assert.ok(res.report.maxNormalDeviationDeg <= 2.5, `expected G1 <= 2.5 deg, got ${res.report.maxNormalDeviationDeg}`);
});
