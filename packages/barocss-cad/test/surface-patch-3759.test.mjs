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

test('(5) #6588: surface-patch preserves sketch inner hole trim loops across planar, multi-hole, non-convex L-shape, tilted, CW, bulged, untrim, and invalid hole refusals', async () => {
  const { massPropertiesOf } = await import('../dist/index.js');
  const { makeLShapePolygon2D, makeCwPolygon2D } = await import('./helpers/adversarial-fixtures.mjs');

  const circleLoop = (cx, cy, r) => [
    { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
  ];
  const polyLoop = (pts) => pts.map((start) => ({ kind: 'line', start }));

  // (a) Exact #6588 repro: 40x30 rect + r=10 circle hole -> thicken t=2 -> (1200 - 100*pi)*2 = 1771.681469 mm3
  const holedDoc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      {
        id: 'holed_sk', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15],
        holes: [circleLoop(0, 0, 10)],
      },
      { id: 'perf_patch', kind: 'surface-patch', sketch: 'holed_sk' },
      { id: 'solid_plate', kind: 'thicken', target: 'perf_patch', thickness: 2, side: 'normal' },
    ],
  };
  const holedRes = evaluateCadPart(holedDoc);
  const solidPlate = holedRes.outputs.find(o => o.id === 'solid_plate');
  assert.ok(solidPlate);
  assert.equal(checkBrep(solidPlate.brep, { strict: true }).valid, true);
  const expectedVol = (40 * 30 - Math.PI * 100) * 2;
  const actualVol = massPropertiesOf(solidPlate).volume;
  assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-4, `expected ${expectedVol.toFixed(4)}, got ${actualVol.toFixed(4)}`);

  // (b) Untrim internal on holed surface-patch restores full 2400 mm3 solid
  const untrimRes = evaluateCadPart({
    ...holedDoc,
    features: [
      holedDoc.features[0],
      holedDoc.features[1],
      { id: 'healed', kind: 'untrim-surface', target: 'perf_patch', mode: 'internal' },
      { id: 'solid_healed', kind: 'thicken', target: 'healed', thickness: 2, side: 'normal' },
    ],
  });
  const solidHealed = untrimRes.outputs.find(o => o.id === 'solid_healed');
  assert.ok(solidHealed);
  assert.equal(checkBrep(solidHealed.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(massPropertiesOf(solidHealed).volume - 2400) < 0.05);

  // (c) Multi-hole planar patch (circle + rectangle hole)
  const multiHole = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      {
        id: 'sk_multi', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20],
        holes: [
          circleLoop(-12, 0, 6),
          polyLoop([[6, -6], [20, -6], [20, 6], [6, 6]]),
        ],
      },
      { id: 'p_multi', kind: 'surface-patch', sketch: 'sk_multi' },
      { id: 't_multi', kind: 'thicken', target: 'p_multi', thickness: 3, side: 'normal' },
    ],
  });
  const tMulti = multiHole.outputs.find(o => o.id === 't_multi');
  assert.equal(checkBrep(tMulti.brep, { strict: true }).valid, true);
  const expMulti = (60 * 40 - Math.PI * 36 - 14 * 12) * 3;
  assert.ok(Math.abs(massPropertiesOf(tMulti).volume - expMulti) / expMulti < 1e-4);

  // (d) Non-convex L-shape outer loop (40x40, 10mm legs -> area 700) + CW-wound hole inside horizontal leg (20x6 -> area 120) on tilted 3D plane
  const lOuter = makeLShapePolygon2D();
  const cwHole = makeCwPolygon2D([[15, 2], [35, 2], [35, 8], [15, 8]]);
  const nLen = Math.hypot(1, 1, 2);
  const tiltedPlane = { origin: [5, -3, 12], normal: [1 / nLen, 1 / nLen, 2 / nLen], xAxis: [1 / Math.SQRT2, -1 / Math.SQRT2, 0] };
  const lRes = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      {
        id: 'sk_l', kind: 'sketch', profile: 'polygon', points: lOuter, plane: tiltedPlane,
        holes: [polyLoop(cwHole)],
      },
      { id: 'p_l', kind: 'surface-patch', sketch: 'sk_l' },
      { id: 't_l', kind: 'thicken', target: 'p_l', thickness: 2, side: 'normal' },
    ],
  });
  const tL = lRes.outputs.find(o => o.id === 't_l');
  assert.equal(checkBrep(tL.brep, { strict: true }).valid, true);
  const expL = (700 - 120) * 2;
  assert.ok(Math.abs(massPropertiesOf(tL).volume - expL) / expL < 1e-3, `L-shape tilted hole vol=${massPropertiesOf(tL).volume}, expected=${expL}`);

  // (e) Curved / bulged thin-plate patch with inner hole must tessellate and thicken cleanly
  const { tessellateBrep } = await import('../dist/index.js');
  const bulgedRes = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      {
        id: 'sk_b', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15],
        holes: [circleLoop(0, 0, 6)],
      },
      { id: 'p_b', kind: 'surface-patch', sketch: 'sk_b', bulge: 0.8 },
      { id: 't_b', kind: 'thicken', target: 'p_b', thickness: 2, side: 'normal' },
    ],
  });
  const pB = bulgedRes.outputs.find(o => o.id === 'p_b');
  const tB = bulgedRes.outputs.find(o => o.id === 't_b');
  assert.ok(tB);
  assert.equal(checkBrep(tB.brep, { strict: true }).valid, true);
  assert.ok(tessellateBrep(tB.brep).indices.length > 0);
  if (pB) assert.equal(pB.brep.loops.filter(l => l.kind === 'inner').length, 1);
  const bulgedSheetOnly = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      {
        id: 'sk_b2', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15],
        holes: [circleLoop(0, 0, 6)],
      },
      { id: 'p_b2', kind: 'surface-patch', sketch: 'sk_b2', bulge: 0.8 },
    ],
  }).outputs[0];
  assert.equal(bulgedSheetOnly.brep.loops.filter(l => l.kind === 'inner').length, 1, 'curved bulged patch must retain 1 inner hole loop');
  assert.ok(tessellateBrep(bulgedSheetOnly.brep).indices.length > 0, 'curved bulged holed patch must tessellate cleanly');

  // (f) Invalid holes (outside, crossing, bottom-edge touching, zero-area slit, duplicate) refuse cleanly
  const rectOuter = [
    lineCurve('r0', [-10, -10, 0], [10, -10, 0]),
    lineCurve('r1', [10, -10, 0], [10, 10, 0]),
    lineCurve('r2', [10, 10, 0], [-10, 10, 0]),
    lineCurve('r3', [-10, 10, 0], [-10, -10, 0]),
  ];
  const outsideHole = [
    lineCurve('h0', [20, 0, 0], [25, 0, 0]),
    lineCurve('h1', [25, 0, 0], [25, 5, 0]),
    lineCurve('h2', [25, 5, 0], [20, 5, 0]),
    lineCurve('h3', [20, 5, 0], [20, 0, 0]),
  ];
  assert.throws(
    () => surfacePatch({ id: 'bad_outside', curves: rectOuter, holeCurves: [outsideHole] }),
    /inside|outside|hole/i,
  );
  const crossingHole = [
    lineCurve('c0', [5, -5, 0], [15, -5, 0]),
    lineCurve('c1', [15, -5, 0], [15, 5, 0]),
    lineCurve('c2', [15, 5, 0], [5, 5, 0]),
    lineCurve('c3', [5, 5, 0], [5, -5, 0]),
  ];
  assert.throws(
    () => surfacePatch({ id: 'bad_crossing', curves: rectOuter, holeCurves: [crossingHole] }),
    /cross|inside|outside|hole/i,
  );
  const touchBottomHole = [
    lineCurve('tb0', [-3, -10, 0], [3, -10, 0]),
    lineCurve('tb1', [3, -10, 0], [3, -4, 0]),
    lineCurve('tb2', [3, -4, 0], [-3, -4, 0]),
    lineCurve('tb3', [-3, -4, 0], [-3, -10, 0]),
  ];
  assert.throws(
    () => surfacePatch({ id: 'bad_touch_bot', curves: rectOuter, holeCurves: [touchBottomHole] }),
    /touch|coincide|hole/i,
  );
  const zeroAreaSlit = [
    lineCurve('sl0', [-4, 0, 0], [4, 0, 0]),
    lineCurve('sl1', [4, 0, 0], [-4, 0, 0]),
  ];
  assert.throws(
    () => surfacePatch({ id: 'bad_slit', curves: rectOuter, holeCurves: [zeroAreaSlit] }),
    /degenerate|zero/i,
  );
  const innerSq = [
    lineCurve('sq0', [-3, -3, 0], [3, -3, 0]),
    lineCurve('sq1', [3, -3, 0], [3, 3, 0]),
    lineCurve('sq2', [3, 3, 0], [-3, 3, 0]),
    lineCurve('sq3', [-3, 3, 0], [-3, -3, 0]),
  ];
  assert.throws(
    () => surfacePatch({ id: 'bad_dup', curves: rectOuter, holeCurves: [innerSq, innerSq] }),
    /touch|coincide|overlap/i,
  );
});

