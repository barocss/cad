import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateDoc, exportStudioStep, partBreps } from '@barocss/cad-model/engine';
import { readStudioDoc } from '@barocss/cad-model/doc';
// @ts-expect-error shared .mjs test helper
import { verifyStepClosedShellManifold } from '../../barocss-cad/test/helpers/step-manifold-verifier.mjs';
import {
  BAROCAD_SYSTEM_PROMPT,
  analyzeBarocadAssemblyClearance,
  classifyBarocadError,
  compileBarocad,
  decompileStudioDocToBarocad,
  solveFlexPipeCenterline,
  verifyBarocadRoundTripFixedPoint,
  verifyBarocadScript,
} from '../src/index.ts';
import {
  computePairBrepIntersectionVolume,
  countNonManifoldMeshEdges,
  evalRationalNurbs3D,
  extractTopCapOuterRing2D,
  minSignedClearanceBetweenPolygons2D,
} from './helpers/barocad-compiler-helpers.ts';

test('v6: helix compiles watertight right/left-handed 3D coil springs with closed-form volume & refusal guards', () => {
  const springSrc = `
material steel base="#94a3b8" metalness=0.9 roughness=0.2
helix rh r=10 pitch=6 turns=3 wire=1.5 material=steel
helix lh r=8 pitch=5 turns=2 wire=1 left=true at=[30, 0, 5]
`;
  const res = compileBarocad(springSrc);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 2);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;

  const rhBody = evalRes.bodies.find((b) => res.doc.bodies?.[b.key]?.name === 'rh');
  const lhBody = evalRes.bodies.find((b) => res.doc.bodies?.[b.key]?.name === 'lh');
  assert.ok(rhBody && lhBody, 'expected both rh and lh helix bodies');

  // Watertight (0 boundary edges)
  assert.equal(rhBody.mesh.edges.filter((e) => e.boundary).length, 0, 'rh helix must be watertight');
  assert.equal(lhBody.mesh.edges.filter((e) => e.boundary).length, 0, 'lh helix must be watertight');

  // Exact Pappus/Guldinus closed-form volume: pi * wire^2 * (turns * sqrt((2*pi*R)^2 + pitch^2))
  const expectedRhVol = Math.PI * 1.5 * 1.5 * (3 * Math.hypot(2 * Math.PI * 10, 6));
  const rhRelErr = Math.abs(rhBody.volume - expectedRhVol) / expectedRhVol;
  assert.ok(rhRelErr < 2e-3, `rh helix volume relErr too large: ${rhRelErr} (got ${rhBody.volume}, expected ${expectedRhVol})`);

  // Exact XY bounds: [-R - wire, +R + wire] = [-11.5, 11.5]
  assert.ok(Math.abs(rhBody.mesh.bounds.min[0] - (-11.5)) < 0.05);
  assert.ok(Math.abs(rhBody.mesh.bounds.max[0] - 11.5) < 0.05);
  assert.ok(Math.abs(rhBody.mesh.bounds.min[1] - (-11.5)) < 0.05);
  assert.ok(Math.abs(rhBody.mesh.bounds.max[1] - 11.5) < 0.05);

  // Translated LH coil center around [30, 0, 5] with R+wire = 9
  assert.ok(Math.abs(lhBody.mesh.bounds.min[0] - 21) < 0.05);
  assert.ok(Math.abs(lhBody.mesh.bounds.max[0] - 39) < 0.05);
  assert.ok(Math.abs((lhBody.mesh.bounds.min[2] + lhBody.mesh.bounds.max[2]) / 2 - 5) < 0.05);

  // Strict refusal guards
  const badHelices = [
    'helix bad r=2 pitch=6 turns=2 wire=2',      // r <= wire
    'helix bad r=10 pitch=3 turns=2 wire=1.5',   // pitch <= wire * 2 * 1.02 (3 <= 3.06)
    'helix bad r=10 pitch=6 turns=0 wire=1.5',   // turns <= 0
    'helix bad r=10 pitch=6 turns=2 wire=0',     // wire <= 0
    'helix bad r=10 pitch=6 turns=2 wire=1 left=sideways',
  ];
  for (const bad of badHelices) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for: ${bad}`);
  }
});

test('v6: thread builds watertight external & internal metric threads with volume deltas and refusal guards', () => {
  // 1. External thread on cylinder (r=5, h=12 -> base vol = pi*25*12 = 942.48)
  const extBaseVol = Math.PI * 5 * 5 * 12;
  const extRes = compileBarocad(`
cylinder bolt r=5 h=12
thread bolt d=10 pitch=2 length=6
`);
  assert.equal(extRes.ok, true, extRes.ok ? '' : extRes.errors.join('; '));
  if (!extRes.ok) return;
  const extEval = evaluateDoc(extRes.doc, 1);
  assert.equal(extEval.ok, true);
  if (!extEval.ok) return;
  assert.equal(extEval.bodies.length, 1);
  assert.equal(extEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0, 'external thread must be watertight');
  assert.ok(
    extEval.bodies[0].volume > extBaseVol + 15,
    `external thread must strictly increase cylinder volume (${extEval.bodies[0].volume} vs base ${extBaseVol})`,
  );

  // 2. Internal thread in plate (20x20x10 -> base vol = 4000) along Z and along X
  const intRes = compileBarocad(`
box plate size=[20, 20, 10]
thread plate d=10 pitch=2 length=10 internal=true
`);
  assert.equal(intRes.ok, true, intRes.ok ? '' : intRes.errors.join('; '));
  if (!intRes.ok) return;
  const intEval = evaluateDoc(intRes.doc, 1);
  assert.equal(intEval.ok, true);
  if (!intEval.ok) return;
  assert.equal(intEval.bodies.length, 1);
  assert.equal(intEval.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0, 'internal thread must be watertight');
  assert.ok(
    intEval.bodies[0].volume < 4000 - 400,
    `internal thread must strictly decrease plate volume (${intEval.bodies[0].volume} vs 4000)`,
  );

  // 3. Internal thread along axis=x with offset
  const intXRes = compileBarocad(`
box block size=[10, 20, 20]
thread block d=8 pitch=1.5 length=10 internal=true axis=x at=[0, 2, 0]
`);
  assert.equal(intXRes.ok, true, intXRes.ok ? '' : intXRes.errors.join('; '));
  if (intXRes.ok) {
    const intXEval = evaluateDoc(intXRes.doc, 1);
    assert.equal(intXEval.ok, true);
    if (intXEval.ok) {
      assert.ok(intXEval.bodies[0].volume < 4000 - 200);
    }
  }

  // 4. Strict refusal guards
  const badThreads = [
    'cylinder c r=5 h=12\nthread c d=10 pitch=5 length=10',     // pitch >= d * 0.5
    'cylinder c r=5 h=12\nthread c d=10 pitch=2 length=1.5',    // length < pitch
    'cylinder c r=5 h=12\nthread c d=0 pitch=2 length=10',      // d <= 0
    'cylinder c r=5 h=12\nthread c d=10 pitch=0 length=10',     // pitch <= 0
    'cylinder c r=5 h=12\nthread c d=10 pitch=2 length=0',      // length <= 0
    'cylinder c r=5 h=12\nthread c d=10 pitch=2 length=6 axis=w',
    'cylinder c r=5 h=12\nthread c d=10 pitch=2 length=6 internal=yes',
  ];
  for (const bad of badThreads) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for: ${bad}`);
  }
});

test('path corner_r analytic pipe/frame sweep builds C1 rational NURBS B-Rep with <1e-9 mm straightness, <1e-6 mm elbow circularity, exact volume, round-trip parity, and strict refusals', () => {
  assert.ok(
    BAROCAD_SYSTEM_PROMPT.length <= 48_000 && Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240,
    `BAROCAD_SYSTEM_PROMPT must remain <= 48000 chars and <= 240 chars/line`,
  );
  assert.match(BAROCAD_SYSTEM_PROMPT, /corner_r=/);

  const uPipeSrc = `
sketch sec on yz:
  circle r=2.5
sketch route on xy:
  path [[0, 0, 0], [40, 0, 0], [40, 30, 0], [40, 30, 25]] corner_r=8
sweep pipe profile=sec path=route
`;
  const res = compileBarocad(uPipeSrc);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 1);

  // 1. Inspect generated rational degree-3 SweepCurvePath directly
  const sweepNode = res.doc.nodes.find((n) => n.kind === 'sweep-curve');
  assert.ok(sweepNode && sweepNode.kind === 'sweep-curve');
  const curvePath = sweepNode.path;
  assert.equal(curvePath.degree, 3);
  assert.ok(curvePath.weights.some((w) => w < 1 - 1e-3), 'corner_r path must carry exact rational circular weights');

  // Distinct knot values: [0, u1, u2, u3, u4, 1] -> 5 spans: Leg0, Arc1, Leg1, Arc2, Leg2
  const distinctKnots: number[] = [];
  for (const u of curvePath.knots) {
    if (distinctKnots.length === 0 || Math.abs(u - distinctKnots[distinctKnots.length - 1]) > 1e-12) {
      distinctKnots.push(u);
    }
  }
  assert.equal(distinctKnots.length, 6, `expected 5 spans (6 distinct knots), got ${distinctKnots.length}`);

  // Straight leg 0 ([0,0,0] -> [32,0,0]): midpoint at [16, 0, 0], bow < 1e-9 mm
  const midLeg0 = evalRationalNurbs3D(curvePath, (distinctKnots[0] + distinctKnots[1]) / 2);
  const bowLeg0 = Math.hypot(midLeg0[1] - 0, midLeg0[2] - 0);
  assert.ok(bowLeg0 < 1e-9, `straight leg 0 bow must be < 1e-9 mm, got ${bowLeg0}`);
  assert.ok(Math.abs(midLeg0[0] - 16) < 1e-9, `straight leg 0 midpoint X must be 16, got ${midLeg0[0]}`);

  // Straight leg 1 ([40,8,0] -> [40,22,0]): midpoint at [40, 15, 0], bow < 1e-9 mm
  const midLeg1 = evalRationalNurbs3D(curvePath, (distinctKnots[2] + distinctKnots[3]) / 2);
  const bowLeg1 = Math.hypot(midLeg1[0] - 40, midLeg1[2] - 0);
  assert.ok(bowLeg1 < 1e-9, `straight leg 1 bow must be < 1e-9 mm, got ${bowLeg1}`);
  assert.ok(Math.abs(midLeg1[1] - 15) < 1e-9, `straight leg 1 midpoint Y must be 15, got ${midLeg1[1]}`);

  // Straight leg 2 ([40,30,8] -> [40,30,25]): midpoint at [40, 30, 16.5], bow < 1e-9 mm
  const midLeg2 = evalRationalNurbs3D(curvePath, (distinctKnots[4] + distinctKnots[5]) / 2);
  const bowLeg2 = Math.hypot(midLeg2[0] - 40, midLeg2[1] - 30);
  assert.ok(bowLeg2 < 1e-9, `straight leg 2 bow must be < 1e-9 mm, got ${bowLeg2}`);
  assert.ok(Math.abs(midLeg2[2] - 16.5) < 1e-9, `straight leg 2 midpoint Z must be 16.5, got ${midLeg2[2]}`);

  // Corner 1 (center [32, 8, 0], R = 8) & Corner 2 (center [40, 22, 8], R = 8): radial error < 1e-6 mm across entire arc & midpoint
  for (let k = 0; k <= 16; k++) {
    const t = k / 16;
    const pt1 = evalRationalNurbs3D(curvePath, distinctKnots[1] + t * (distinctKnots[2] - distinctKnots[1]));
    const r1 = Math.hypot(pt1[0] - 32, pt1[1] - 8, pt1[2] - 0);
    assert.ok(Math.abs(r1 - 8) < 1e-6, `corner 1 radial error at t=${t} must be < 1e-6 mm, got ${Math.abs(r1 - 8)}`);

    const pt2 = evalRationalNurbs3D(curvePath, distinctKnots[3] + t * (distinctKnots[4] - distinctKnots[3]));
    const r2 = Math.hypot(pt2[0] - 40, pt2[1] - 22, pt2[2] - 8);
    assert.ok(Math.abs(r2 - 8) < 1e-6, `corner 2 radial error at t=${t} must be < 1e-6 mm, got ${Math.abs(r2 - 8)}`);
  }

  // Verify C1 velocity continuity across every interior straight-to-arc and arc-to-straight knot
  const eps = 1e-7;
  for (let ki = 1; ki < distinctKnots.length - 1; ki++) {
    const uk = distinctKnots[ki];
    const pMinus = evalRationalNurbs3D(curvePath, uk - eps);
    const pAt = evalRationalNurbs3D(curvePath, uk);
    const pPlus = evalRationalNurbs3D(curvePath, uk + eps);
    const vLeft = [(pAt[0] - pMinus[0]) / eps, (pAt[1] - pMinus[1]) / eps, (pAt[2] - pMinus[2]) / eps];
    const vRight = [(pPlus[0] - pAt[0]) / eps, (pPlus[1] - pAt[1]) / eps, (pPlus[2] - pAt[2]) / eps];
    const dv = Math.hypot(vRight[0] - vLeft[0], vRight[1] - vLeft[1], vRight[2] - vLeft[2]);
    const speed = Math.hypot(vLeft[0], vLeft[1], vLeft[2]);
    assert.ok(dv / speed < 1e-4, `C1 velocity jump at knot ${ki} (${uk}) must be ~0, got relJump=${dv / speed}`);
  }

  // 2. Verify trySmoothSweepSolid smooth NURBS B-Rep solid (NOT faceted triangles!), manifoldness, signed cap normals, and exact theoretical volume
  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  const pipeBody = evalRes.bodies[0];
  assert.equal(pipeBody.family, 'curved', 'smooth sweep must produce a curved NURBS B-Rep body');
  assert.ok(
    pipeBody.mesh.faces.some((f) => f.kind === 'curved'),
    'pipe must contain curved NURBS wall faces',
  );
  assert.ok(
    pipeBody.mesh.faces.every((f) => !f.facet),
    'pipe must have 0 faceted fallback mesh faces',
  );
  assert.equal(
    pipeBody.mesh.edges.filter((e) => e.boundary).length,
    0,
    'pipe B-Rep display edges must have 0 open boundary edges',
  );
  const meshTopo = countNonManifoldMeshEdges(pipeBody.mesh.indices, pipeBody.mesh.positions);
  assert.equal(meshTopo.boundaryEdges, 0, 'tessellated pipe mesh must have 0 open boundary edges');
  assert.equal(meshTopo.nonManifoldEdges, 0, 'tessellated pipe mesh must have 0 non-manifold edges');

  // Signed outward planar end-cap normals: start cap at x=0 faces -X ([-1,0,0]); end cap at z=25 faces +Z ([0,0,1])
  const startCap = pipeBody.mesh.faces.find((f) => f.kind === 'plane' && Math.abs(f.centroid[0]) < 1e-3);
  const endCap = pipeBody.mesh.faces.find((f) => f.kind === 'plane' && Math.abs(f.centroid[2] - 25) < 1e-3);
  assert.ok(startCap && startCap.normal[0] < -0.999999, `start cap outward normal must be [-1,0,0], got ${JSON.stringify(startCap?.normal)}`);
  assert.ok(endCap && endCap.normal[2] > 0.999999, `end cap outward normal must be [0,0,1], got ${JSON.stringify(endCap?.normal)}`);

  // Exact theoretical volume: V = pi * r^2 * totalArcLength, where totalArcLength = (40 - 8) + (30 - 16) + (25 - 8) + 2 * (8 * pi / 2) = 63 + 8 * pi
  const totalArcLength = 63 + 8 * Math.PI;
  const expectedVol = Math.PI * 2.5 * 2.5 * totalArcLength;
  assert.ok(pipeBody.volume !== null);
  const volRelErr = Math.abs((pipeBody.volume ?? 0) - expectedVol) / expectedVol;
  assert.ok(
    volRelErr < 2e-3,
    `pipe volume ${pipeBody.volume} must match theoretical ${expectedVol} within 2e-3 (relErr=${volRelErr})`,
  );

  // Decompiler round-trip parity
  const decompiledPipe = decompileStudioDocToBarocad(res.doc);
  assert.match(decompiledPipe, /corner_r=8/);
  const rtReport = verifyBarocadScript(uPipeSrc, { checkRoundTrip: true });
  assert.equal(rtReport.ok, true, rtReport.errors.join('; '));
  assert.ok((rtReport.roundTripVolRelErr ?? 1) < 1e-6, `expected exact corner_r round-trip parity, got ${rtReport.roundTripVolRelErr}`);

  // 3. Adversarial > 90-deg obtuse turn (120 deg -> 2 sub-arcs) + collinear intermediate waypoint (0 deg turn) + non-convex L-shape & CW polygon profiles
  const obtuseLShapeSrc = `
sketch l_sec on xy:
  polygon [[0, 0], [3, 0], [3, 0.8], [0.8, 0.8], [0.8, 3], [0, 3]]
sketch route_obtuse on xy:
  path [[0, 0, 0], [15, 0, 0], [30, 0, 0], [15, 25.980762, 0]] corner_r=6
sweep frame_bar profile=l_sec path=route_obtuse
`;
  const obtuseRes = compileBarocad(obtuseLShapeSrc);
  assert.equal(obtuseRes.ok, true, obtuseRes.ok ? '' : obtuseRes.errors.join('; '));
  if (!obtuseRes.ok) return;
  const obtuseEval = evaluateDoc(obtuseRes.doc, 1);
  assert.equal(obtuseEval.ok, true);
  if (!obtuseEval.ok) return;
  assert.ok((obtuseEval.bodies[0].volume ?? 0) > 100);
  assert.ok(obtuseEval.bodies[0].mesh.faces.every((f) => !f.facet));
  const obtuseRt = verifyBarocadScript(obtuseLShapeSrc, { checkRoundTrip: true });
  assert.equal(obtuseRt.ok, true, obtuseRt.errors.join('; '));
  assert.ok((obtuseRt.roundTripVolRelErr ?? 1) < 1e-9);

  // 3b. [P1-1] Zero-straight-leg back-to-back S-curve elbows (d_1 + d_2 === 8 + 8 === 16 mm middle segment)
  const sCurveZeroLegSrc = `
sketch sec on yz:
  circle r=2
sketch s_route on xy:
  path [[0, 0, 0], [20, 0, 0], [20, 16, 0], [40, 16, 0]] corner_r=8
sweep s_pipe profile=sec path=s_route
`;
  const sCurveRes = compileBarocad(sCurveZeroLegSrc);
  assert.equal(sCurveRes.ok, true, sCurveRes.ok ? '' : sCurveRes.errors.join('; '));
  if (!sCurveRes.ok) return;
  const sCurveEval = evaluateDoc(sCurveRes.doc, 1);
  assert.equal(sCurveEval.ok, true);
  if (!sCurveEval.ok) return;
  assert.equal(sCurveEval.bodies[0].family, 'curved', 'zero-leg S-curve must skin via smooth NURBS B-Rep');
  assert.ok(sCurveEval.bodies[0].mesh.faces.every((f) => !f.facet), 'zero-leg S-curve must have 0 faceted triangles');
  const sCurveExpectedVol = Math.PI * 4 * (12 + 12 + 2 * (8 * Math.PI / 2));
  assert.ok(
    Math.abs((sCurveEval.bodies[0].volume ?? 0) - sCurveExpectedVol) / sCurveExpectedVol < 2e-3,
    `zero-leg S-curve volume ${sCurveEval.bodies[0].volume} vs expected ${sCurveExpectedVol}`,
  );
  const sCurveDecompiled = decompileStudioDocToBarocad(sCurveRes.doc);
  assert.match(sCurveDecompiled, /\[\[0, 0\], \[20, 0\], \[20, 16\], \[40, 16\]\] corner_r=8/);
  const sCurveRt = verifyBarocadScript(sCurveZeroLegSrc, { checkRoundTrip: true });
  assert.equal(sCurveRt.ok, true, sCurveRt.errors.join('; '));
  assert.ok((sCurveRt.roundTripVolRelErr ?? 1) < 1e-9, `expected exact S-curve round-trip, got ${sCurveRt.roundTripVolRelErr}`);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(sCurveRes.doc, { name: 's_pipe' }).text).valid, true);

  // Also verify zero-straight-leg 180-deg U-turn (`d_1 + d_2 === 16 mm`, same osculating center) round-trips without merging two 90-deg elbows
  const uTurnZeroLegSrc = `
sketch sec on yz:
  circle r=2
sketch u_route on xy:
  path [[0, 0, 0], [20, 0, 0], [20, 16, 0], [0, 16, 0]] corner_r=8
sweep u_return profile=sec path=u_route
`;
  const uTurnRt = verifyBarocadScript(uTurnZeroLegSrc, { checkRoundTrip: true });
  assert.equal(uTurnRt.ok, true, uTurnRt.errors.join('; '));
  assert.ok((uTurnRt.roundTripVolRelErr ?? 1) < 1e-9);

  // 3c. [P1-2] Closed `corner_r` polyline loop (`P_0 === P_{n-1}`, 4 filleted corners including wrap-around start/end corner)
  const closedLoopSrc = `
sketch sec on yz:
  circle r=2
sketch loop_route on xy:
  path [[0, 0], [40, 0], [40, 30], [0, 30], [0, 0]] corner_r=6
sweep ring_frame profile=sec path=loop_route
`;
  const closedRes = compileBarocad(closedLoopSrc);
  assert.equal(closedRes.ok, true, closedRes.ok ? '' : closedRes.errors.join('; '));
  if (!closedRes.ok) return;
  const closedEval = evaluateDoc(closedRes.doc, 1);
  assert.equal(closedEval.ok, true);
  if (!closedEval.ok) return;
  const closedBody = closedEval.bodies[0];
  assert.equal(closedBody.family, 'curved', 'closed corner_r loop must skin as smooth curved B-Rep');
  assert.ok(closedBody.mesh.faces.every((f) => !f.facet), 'closed corner_r loop must have 0 faceted triangles');
  const closedTopo = countNonManifoldMeshEdges(closedBody.mesh.indices, closedBody.mesh.positions);
  assert.equal(closedTopo.boundaryEdges, 0);
  assert.equal(closedTopo.nonManifoldEdges, 0);
  // Theoretical Pappus volume: pi * 2^2 * (2*(40-12) + 2*(30-12) + 2*pi*6) = 4*pi*(92 + 12*pi) ≈ 1629.84714 mm^3
  const closedExpectedVol = Math.PI * 4 * (92 + 12 * Math.PI);
  assert.ok(
    Math.abs((closedBody.volume ?? 0) - closedExpectedVol) / closedExpectedVol < 1e-3,
    `closed corner_r frame volume ${closedBody.volume} must match ${closedExpectedVol} within 1e-3`,
  );
  const closedDecompiled = decompileStudioDocToBarocad(closedRes.doc);
  assert.match(
    closedDecompiled,
    /\[\[0, 0\], \[40, 0\], \[40, 30\], \[0, 30\], \[0, 0\]\] corner_r=6/,
    `expected 1:1 closed corner_r decompile, got:\n${closedDecompiled}`,
  );
  const closedRt = verifyBarocadScript(closedLoopSrc, { checkRoundTrip: true });
  assert.equal(closedRt.ok, true, closedRt.errors.join('; '));
  assert.ok((closedRt.roundTripVolRelErr ?? 1) < 1e-9, `expected exact closed loop round-trip, got ${closedRt.roundTripVolRelErr}`);
  const closedStepRep = verifyStepClosedShellManifold(exportStudioStep(closedRes.doc, { name: 'ring_frame' }).text);
  assert.equal(closedStepRep.valid, true, `closed corner_r loop STEP manifold failed: ${JSON.stringify(closedStepRep)}`);

  // 4. Strict refusal tests: corner_r <= profileR, overlapping corner_r on U-turn, 180-deg reversal, smooth+corner_r, 2-point path, non-positive/NaN
  const tooTightProfile = compileBarocad(`
sketch sec on yz:
  circle r=2.5
sketch route on xy:
  path [[0, 0, 0], [40, 0, 0], [40, 30, 0]] corner_r=2
sweep p profile=sec path=route
`);
  assert.equal(tooTightProfile.ok, false);
  if (!tooTightProfile.ok) {
    assert.match(tooTightProfile.errors.join(' '), /corner_r \(2 mm\) must exceed profile radius \(2\.50 mm\)/);
  }

  const overlappingSetbacks = compileBarocad(`
sketch sec on yz:
  circle r=2.5
sketch route on xy:
  path [[0, 0, 0], [40, 0, 0], [40, 40, 0], [0, 40, 0]] corner_r=30
sweep p profile=sec path=route
`);
  assert.equal(overlappingSetbacks.ok, false);
  if (!overlappingSetbacks.ok) {
    assert.match(overlappingSetbacks.errors.join(' '), /corner_r=30 mm is too large for segment 1 of length 40\.00 mm/);
  }

  const hairpinReversal = compileBarocad(`
sketch sec on yz:
  circle r=2.5
sketch route on xy:
  path [[0, 0, 0], [40, 0, 0], [10, 0, 0]] corner_r=5
sweep p profile=sec path=route
`);
  assert.equal(hairpinReversal.ok, false);
  if (!hairpinReversal.ok) {
    assert.match(hairpinReversal.errors.join(' '), /180-degree hairpin reversal/i);
  }

  const conflictAndDegenerateCases = [
    'sketch s on xy:\n  circle r=1\nsketch p on xy:\n  path [[0,0],[20,0],[20,20]] smooth=true corner_r=5\nsweep w profile=s path=p',
    'sketch s on xy:\n  circle r=1\nsketch p on xy:\n  path [[0,0],[20,0],[20,20]] corner_r=5\nsweep w profile=s path=p smooth=true',
    'sketch s on xy:\n  circle r=1\nsketch p on xy:\n  path [[0,0],[20,0]] corner_r=5\nsweep w profile=s path=p',
    'sketch s on xy:\n  circle r=1\nsketch p on xy:\n  path [[0,0],[20,0],[20,20]] corner_r=0\nsweep w profile=s path=p',
    'sketch s on xy:\n  circle r=1\nsketch p on xy:\n  path [[0,0],[20,0],[20,20]] corner_r=-4\nsweep w profile=s path=p',
  ];
  for (const bad of conflictAndDegenerateCases) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for:\n${bad}`);
  }
});

test('v8: gear, pipe, and dome high-order primitives compile to 2-node watertight manifold B-Reps with exact closed-form volumes and strict refusals', () => {
  // 1. Spur gear: teeth=18 module=2 h=8 bore=10 -> Rp=18, Ra=20 (OD ≈ 40 mm), Rf=15.5
  const gearSrc = 'gear pinion teeth=18 module=2 h=8 bore=10';
  const gearRes = compileBarocad(gearSrc);
  assert.equal(gearRes.ok, true, gearRes.ok ? '' : gearRes.errors.join('; '));
  if (!gearRes.ok) return;
  assert.equal(gearRes.nodeCount, 2, 'gear with bore must compile to 2 nodes (sketch + extrude, 0 booleans)');
  assert.equal(gearRes.evaluatedBodyCount, 1);
  const gearEval = evaluateDoc(gearRes.doc, 1);
  assert.equal(gearEval.ok, true);
  if (!gearEval.ok) return;
  const gBody = gearEval.bodies[0];
  const gTopo = countNonManifoldMeshEdges(gBody.mesh.indices, gBody.mesh.positions);
  assert.equal(gTopo.boundaryEdges, 0);
  assert.equal(gTopo.nonManifoldEdges, 0);
  const outerDx = gBody.mesh.bounds.max[0] - gBody.mesh.bounds.min[0];
  assert.ok(Math.abs(outerDx - 40) < 0.05, `expected gear outer diameter ≈ 40 mm, got ${outerDx}`);
  assert.ok(Math.abs((gBody.mesh.bounds.max[2] - gBody.mesh.bounds.min[2]) - 8) < 1e-6);
  // Every mesh vertex must respect bore radius 5 mm clearance
  const pos = gBody.mesh.positions;
  let minRadial = Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const r = Math.hypot(pos[i], pos[i + 1]);
    if (r < minRadial) minRadial = r;
  }
  assert.ok(Math.abs(minRadial - 5) < 1e-3, `expected exact bore inner radius 5 mm, got ${minRadial}`);
  const minGearVol = Math.PI * (15.5 * 15.5 - 5 * 5) * 8;
  const maxGearVol = Math.PI * (20 * 20 - 5 * 5) * 8;
  assert.ok((gBody.volume ?? 0) > minGearVol && (gBody.volume ?? 0) < maxGearVol);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(gearRes.doc, { name: 'pinion' }).text).valid, true);
  const gearRt = verifyBarocadScript(gearSrc, { checkRoundTrip: true });
  assert.equal(gearRt.ok, true, gearRt.errors.join('; '));
  assert.ok((gearRt.roundTripVolRelErr ?? 1) < 1e-6, `expected exact gear round-trip parity, got ${gearRt.roundTripVolRelErr}`);
  assert.match(decompileStudioDocToBarocad(gearRes.doc), /gear pinion teeth=18 module=2 h=8 bore=10/);

  // Non-default pressure_angle=25 round-trip + 200-tooth gear ceiling round-trip (`volRelErr < 1e-6`)
  const gearPa25Src = 'gear g2 teeth=12 module=1.5 h=6 pressure_angle=25';
  const gearPa25Rt = verifyBarocadScript(gearPa25Src, { checkRoundTrip: true });
  assert.equal(gearPa25Rt.ok, true, gearPa25Rt.errors.join('; '));
  assert.ok((gearPa25Rt.roundTripVolRelErr ?? 1) < 1e-6);

  const gear200Src = 'gear ring teeth=200 module=1 h=5 bore=150';
  const gear200 = compileBarocad(gear200Src);
  assert.equal(gear200.ok, true, gear200.ok ? '' : gear200.errors.join('; '));
  const gear200Rt = verifyBarocadScript(gear200Src, { checkRoundTrip: true });
  assert.equal(gear200Rt.ok, true, gear200Rt.errors.join('; '));
  assert.ok((gear200Rt.roundTripVolRelErr ?? 1) < 1e-6, `expected 200-tooth gear round-trip parity, got ${gear200Rt.roundTripVolRelErr}`);

  // Also exercise generic `loop -> polygon` fallback cap (`<= 1024` points) on a non-gear 600-segment curved star loop
  if (gearRes.ok) {
    const starSegs: Array<{ kind: 'line'; start: [number, number] } | { kind: 'arc'; start: [number, number]; center: [number, number]; direction: 'ccw' }> = [];
    const lobes = 200;
    for (let k = 0; k < lobes; k++) {
      const a0 = (2 * Math.PI * k) / lobes;
      const a1 = (2 * Math.PI * (k + 0.4)) / lobes;
      const a2 = (2 * Math.PI * (k + 0.8)) / lobes;
      starSegs.push(
        { kind: 'line', start: [20 * Math.cos(a0), 20 * Math.sin(a0)] },
        { kind: 'arc', start: [25 * Math.cos(a1), 25 * Math.sin(a1)], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [25 * Math.cos(a2), 25 * Math.sin(a2)] },
      );
    }
    const syntheticDoc = {
      ...gearRes.doc,
      nodes: [
        {
          id: 'n0',
          kind: 'sketch' as const,
          profile: 'loop' as const,
          segments: starSegs,
          plane: { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] },
        },
        { id: 'n1', kind: 'extrude' as const, sketch: 0, height: 4 },
      ],
    };
    const decompiledStar = decompileStudioDocToBarocad(syntheticDoc);
    assert.match(decompiledStar, /move \[20, 0\]/);
    assert.match(decompiledStar, /arc to=/);
    const recompiledStar = compileBarocad(decompiledStar);
    assert.equal(recompiledStar.ok, true, recompiledStar.ok ? '' : recompiledStar.errors.join('; '));
  }

  // Fine-pitch micro gears (`module = 0.1`): verify 0 < rootR < pitchR < outerR (never clamped to 0.5 mm!)
  for (const [microSrc, teeth, mod, h, bore] of [
    ['gear micro teeth=6 module=0.1 h=2', 6, 0.1, 2, 0],
    ['gear micro_bored teeth=8 module=0.1 h=2 bore=0.15', 8, 0.1, 2, 0.15],
  ] as const) {
    const pitchR = (teeth * mod) / 2;
    const outerR = pitchR + mod;
    const rootR = pitchR - 1.25 * mod;
    assert.ok(rootR > 0 && rootR < pitchR && pitchR < outerR);
    const microRes = compileBarocad(microSrc);
    assert.equal(microRes.ok, true, microRes.ok ? '' : microRes.errors.join('; '));
    if (!microRes.ok) return;
    const microEval = evaluateDoc(microRes.doc, 1);
    assert.equal(microEval.ok, true);
    if (!microEval.ok) return;
    const mVol = microEval.bodies[0].volume ?? 0;
    const boreR = bore / 2;
    const minRootCylVol = Math.PI * (rootR * rootR - boreR * boreR) * h;
    const maxOuterCylVol = Math.PI * (outerR * outerR - boreR * boreR) * h;
    assert.ok(
      mVol > minRootCylVol && mVol < maxOuterCylVol,
      `micro gear volume ${mVol} must satisfy ${minRootCylVol} < vol < ${maxOuterCylVol}`,
    );
  }

  for (const badGear of [
    'gear g teeth=3 module=2 h=8',
    'gear g teeth=201 module=1 h=5',
    'gear g teeth=12.5 module=2 h=8',
    'gear g teeth=18 module=0 h=8',
    'gear g teeth=18 module=0.02 h=2',
    'gear g teeth=18 module=2 h=-4',
    'gear g teeth=18 module=2 h=8 pressure_angle=42',
    'gear g teeth=18 module=2 h=8 bore=30.5', // 2 * Rf - 0.8 = 2 * 15.5 - 0.8 = 30.2
    'gear g teeth=8 module=0.1 h=2 bore=0.48', // 2 * 0.275 - 0.08 = 0.47
    'gear g teeth=18 module=2 h=8 bore=-2',
    'gear g teeth=18 module=2 h=8 helix_angle=15',
  ]) {
    assert.equal(compileBarocad(badGear).ok, false, `expected refusal for: ${badGear}`);
  }

  // 2. Hollow 3D U-tube `pipe`: r=5 wall=1.2 corner_r=15 (plus `t=` / `thickness=` wall aliases)
  const pipeSrc = 'pipe u_tube path=[[0, 0, 0], [50, 0, 0], [50, 40, 0], [50, 40, 35]] r=5 wall=1.2 corner_r=15';
  const pipeAliasRes = compileBarocad('pipe straight_t path=[[0, 0, 0], [40, 0, 0]] r=5 t=1.2');
  assert.equal(pipeAliasRes.ok, true, pipeAliasRes.ok ? '' : pipeAliasRes.errors.join('; '));
  if (pipeAliasRes.ok) {
    const aliasEval = evaluateDoc(pipeAliasRes.doc, 1);
    assert.equal(aliasEval.ok, true);
    if (aliasEval.ok) {
      assert.ok(Math.abs((aliasEval.bodies[0].volume ?? 0) - Math.PI * (25 - 3.8 * 3.8) * 40) < 1e-4);
    }
  }
  const pipeRes = compileBarocad(pipeSrc);
  assert.equal(pipeRes.ok, true, pipeRes.ok ? '' : pipeRes.errors.join('; '));
  if (!pipeRes.ok) return;
  assert.equal(pipeRes.nodeCount, 2, 'hollow pipe must compile to 1 holed circle sketch + 1 sweep-curve node');
  const pipeEval = evaluateDoc(pipeRes.doc, 1);
  assert.equal(pipeEval.ok, true);
  if (!pipeEval.ok) return;
  const pBody = pipeEval.bodies[0];
  const pTopo = countNonManifoldMeshEdges(pBody.mesh.indices, pBody.mesh.positions);
  assert.equal(pTopo.boundaryEdges, 0);
  assert.equal(pTopo.nonManifoldEdges, 0);
  // Centerline length: (50 - 15) + (40 - 30) + (35 - 15) + 2 * (pi/2 * 15) = 65 + 15*pi
  const pipeTotalLen = 65 + 15 * Math.PI;
  const expectedPipeVol = Math.PI * (5 * 5 - 3.8 * 3.8) * pipeTotalLen;
  const pipeRelErr = Math.abs((pBody.volume ?? 0) - expectedPipeVol) / expectedPipeVol;
  assert.ok(pipeRelErr < 2e-3, `hollow U-tube volume relErr=${pipeRelErr} exceeded 2e-3`);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(pipeRes.doc, { name: 'u_tube' }).text).valid, true);
  const pipeRt = verifyBarocadScript(pipeSrc, { checkRoundTrip: true });
  assert.equal(pipeRt.ok, true, pipeRt.errors.join('; '));
  assert.ok((pipeRt.roundTripVolRelErr ?? 1) < 1e-6);

  for (const badPipe of [
    'pipe p path=[[0,0,0],[40,0,0]] r=0',
    'pipe p path=[[0,0,0],[40,0,0]] r=5 wall=0',
    'pipe p path=[[0,0,0],[40,0,0]] r=5 wall=4.95',
    'pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 corner_r=5',
    'pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 corner_r=10 smooth=true',
    'pipe p path=[[0,0,0]] r=3',
    'pipe p path=[[0,0,0],[40,0,0]] r=5 wall_t=1',
  ]) {
    assert.equal(compileBarocad(badPipe).ok, false, `expected refusal for: ${badPipe}`);
  }

  // 3. Thin-walled hollow & solid `dome`: r=40 wall=2.5 -> Vol = (2/3) * pi * (40^3 - 37.5^3)
  const domeSrc = 'dome cupola r=40 wall=2.5';
  const domeRes = compileBarocad(domeSrc);
  assert.equal(domeRes.ok, true, domeRes.ok ? '' : domeRes.errors.join('; '));
  if (!domeRes.ok) return;
  assert.equal(domeRes.nodeCount, 2, 'hollow dome must compile to 1 quarter-annulus sketch + 1 revolve node');
  const domeEval = evaluateDoc(domeRes.doc, 1);
  assert.equal(domeEval.ok, true);
  if (!domeEval.ok) return;
  const dBody = domeEval.bodies[0];
  const dTopo = countNonManifoldMeshEdges(dBody.mesh.indices, dBody.mesh.positions);
  assert.equal(dTopo.boundaryEdges, 0);
  assert.equal(dTopo.nonManifoldEdges, 0);
  assert.ok(Math.abs(dBody.mesh.bounds.min[2]) < 1e-6);
  assert.ok(Math.abs(dBody.mesh.bounds.max[2] - 40) < 1e-6);
  const expectedDomeVol = (2 / 3) * Math.PI * (40 ** 3 - 37.5 ** 3);
  const domeRelErr = Math.abs((dBody.volume ?? 0) - expectedDomeVol) / expectedDomeVol;
  assert.ok(domeRelErr < 2e-3, `hollow dome volume relErr=${domeRelErr} exceeded 2e-3`);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(domeRes.doc, { name: 'cupola' }).text).valid, true);
  const domeRt = verifyBarocadScript(domeSrc, { checkRoundTrip: true });
  assert.equal(domeRt.ok, true, domeRt.errors.join('; '));
  assert.ok((domeRt.roundTripVolRelErr ?? 1) < 1e-6);

  // Solid dome & partial 180-deg apse dome
  const solidDomeRes = compileBarocad('dome cap r=24\ndome apse r=24 wall=2 angle=180 at=[60, 0, 0]');
  assert.equal(solidDomeRes.ok, true);
  if (solidDomeRes.ok) {
    const sEval = evaluateDoc(solidDomeRes.doc, 1);
    assert.equal(sEval.ok, true);
    if (sEval.ok) {
      assert.ok(Math.abs((sEval.bodies[0].volume ?? 0) - (2 / 3) * Math.PI * 24 ** 3) < 1e-3);
      assert.ok(Math.abs((sEval.bodies[1].volume ?? 0) - (1 / 3) * Math.PI * (24 ** 3 - 22 ** 3)) < 1e-3);
    }
  }

  for (const badDome of [
    'dome d r=0',
    'dome d r=10 wall=0',
    'dome d r=10 wall=9.85',
    'dome d r=10 angle=0',
    'dome d r=10 angle=361',
    'dome d r=10 sweep=180',
  ]) {
    assert.equal(compileBarocad(badDome).ok, false, `expected refusal for: ${badDome}`);
  }
});

test('v9: explicit gear phase=<deg> rotates tooth profile accurately, round-trips with volRelErr === 0 across pressure_angle & 180-tooth stride, and refuses non-finite phases', () => {
  // 1. Canonical half-pitch boundary round-trip (`teeth=12`, `pitch=30°`, `phase=15°` -> exact valley at 0° & 180°)
  const phase15Src = 'gear g teeth=12 module=2 h=8 bore=6 phase=15';
  const rt15 = verifyBarocadScript(phase15Src, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rt15.ok, true, rt15.errors.join('; '));
  assert.ok(
    rt15.roundTripVolRelErr !== null && rt15.roundTripVolRelErr < 1e-12,
    `expected roundTripVolRelErr === 0, got ${rt15.roundTripVolRelErr}`,
  );

  const c15 = compileBarocad(phase15Src);
  assert.equal(c15.ok, true, c15.ok ? '' : c15.errors.join('; '));
  if (!c15.ok) return;
  assert.equal(c15.nodeCount, 2, 'gear with phase=15 and bore=6 must remain 2 nodes (sketch + extrude)');
  const dec15 = decompileStudioDocToBarocad(c15.doc);
  assert.match(dec15, /gear g teeth=12 module=2 h=8 bore=6 phase=15/);

  // Verify on 3D tessellated mesh that along +X (angle 0°) max X is strictly < pitchR (valley!),
  // while outer radius Ra = 14 mm is achieved at ±15°!
  const ev15 = evaluateDoc(c15.doc, 1);
  assert.equal(ev15.ok, true);
  if (!ev15.ok) return;
  const pos = ev15.bodies[0].mesh.positions;
  let maxXNearY0 = 0;
  let maxRadiusAt15Deg = 0;
  const cos15 = Math.cos((15 * Math.PI) / 180);
  const sin15 = Math.sin((15 * Math.PI) / 180);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    if (Math.abs(y) < 0.25 && x > maxXNearY0) maxXNearY0 = x;
    const proj15 = x * cos15 + y * sin15;
    if (proj15 > maxRadiusAt15Deg) maxRadiusAt15Deg = proj15;
  }
  // For teeth=12, module=2: rootR = 9.5, pitchR = 12, outerR = 14.
  // At 0° sits the root valley (`r ≈ 9.5 mm`), while at +15° sits Tooth 0 tip (`r = 14 mm`)!
  assert.ok(Math.abs(maxXNearY0 - 9.5) < 0.05, `expected valley rootR=9.5 mm along +X, got ${maxXNearY0}`);
  assert.ok(Math.abs(maxRadiusAt15Deg - 14) < 0.02, `expected tip outerR=14 mm at +15°, got ${maxRadiusAt15Deg}`);

  // 2. Non-default pressure_angle=25 + negative phase=-7.5 + high-tooth 4-segment stride (teeth=180, phase=0.6) + 375° wrap
  for (const [src, expectedMatch] of [
    [
      'gear g_pa25 teeth=16 module=1.5 h=6 bore=5 pressure_angle=25 phase=-7.5',
      /gear g_pa25 teeth=16 module=1\.5 h=6 bore=5 pressure_angle=25 phase=-7\.5/,
    ],
    [
      'gear g_180 teeth=180 module=1 h=5 bore=120 pressure_angle=22 phase=0.6',
      /gear g_180 teeth=180 module=1 h=5 bore=120 pressure_angle=22 phase=0\.6/,
    ],
    [
      'gear g_wrap teeth=12 module=2 h=8 phase=375',
      /gear g_wrap teeth=12 module=2 h=8 phase=15/,
    ],
  ] as const) {
    const rt = verifyBarocadScript(src, { checkRoundTrip: true });
    assert.equal(rt.ok, true, `${src}: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-9, `${src}: roundTripVolRelErr=${rt.roundTripVolRelErr}`);
    const comp = compileBarocad(src);
    assert.equal(comp.ok, true);
    if (comp.ok) {
      assert.match(decompileStudioDocToBarocad(comp.doc), expectedMatch);
    }
  }

  // 3. Non-finite & invalid phase refusals
  for (const badPhase of [
    'gear g teeth=12 module=2 h=8 phase=1/0',
    'gear g teeth=12 module=2 h=8 phase=asin(2)',
    'gear g teeth=12 module=2 h=8 phase=unknown_var',
  ]) {
    assert.equal(compileBarocad(badPhase).ok, false, `expected refusal for: ${badPhase}`);
  }
});

test('v9 CRITICAL PROOF: planetary gearsets (sun=16 & sun=18, planets=3x12 via repeat 3 circular) auto-align tooth phases with ZERO 3D B-Rep intersection volume and >+0.19 mm clearance across all 360°', () => {
  // First verify the baseline FAILURE when auto-phase is bypassed with explicit `phase=0` on both sun=18 and planet=12:
  const collidingSrc = `
gear sun teeth=18 module=2 h=8 phase=0 at=[0, 0, 8]
gear planet teeth=12 module=2 h=8 phase=0 at=[30, 0, 8]
`;
  const collidingRes = compileBarocad(collidingSrc);
  assert.equal(collidingRes.ok, true);
  if (collidingRes.ok) {
    // Both explicit phase=0 -> emits phase-mismatch warning AND collides by > 25 mm³ in 3D B-Rep intersection!
    assert.equal(collidingRes.warnings.length, 1);
    assert.match(collidingRes.warnings[0], /Gear mesh phase mismatch/);
    const overlapVol = computePairBrepIntersectionVolume(
      collidingRes.doc,
      collidingRes.gears[0].bodyKey,
      collidingRes.gears[1].bodyKey,
    );
    assert.ok(overlapVol > 25, `expected head-on unaligned tooth tip collision volume > 25 mm³, got ${overlapVol}`);
  }

  // Now prove ZERO 3D B-Rep intersection & strictly positive 2D/3D clearance on BOTH sun_teeth=16 and sun_teeth=18
  // with `repeat 3 circular` at BOTH exact nominal `orbit_r` (0.00 mm offset) AND `orbit_r + 0.02` mm operating clearance!
  for (const sunTeeth of [16, 18] as const) {
    for (const extraBacklash of [0, 0.02] as const) {
      const planetarySrc = `
param sun_teeth = ${sunTeeth}
param planet_teeth = 12
param mod = 2
let orbit_r = (sun_teeth + planet_teeth) * mod / 2 + ${extraBacklash}

part sun_drive:
  gear sun_gear teeth=sun_teeth module=mod h=8 bore=8 at=[0, 0, 8]

part planet:
  gear body teeth=planet_teeth module=mod h=8 bore=5

repeat 3 circular axis=z:
  place planet as planet at=[orbit_r, 0, 8]

mate m_g1 gear sun_drive planet_1
mate m_g2 gear sun_drive planet_2
mate m_g3 gear sun_drive planet_3
`;
      const res = compileBarocad(planetarySrc);
      assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
      if (!res.ok) return;
      assert.equal(res.warnings.length, 0, `expected 0 phase warnings, got: ${res.warnings.join('; ')}`);
      assert.equal(res.kernelErrors.length, 0);
      assert.equal(res.gears.length, 4);

      const sunSpec = res.gears.find((g) => g.partName === 'sun_drive')!;
      assert.ok(sunSpec);
      assert.equal(sunSpec.teeth, sunTeeth);
      assert.equal(sunSpec.pitchRadius, sunTeeth);
      assert.deepEqual(sunSpec.center, [0, 0, 8]);
      assert.deepEqual(sunSpec.axis, [0, 0, 1]);
      assert.equal(sunSpec.meshingWith.length, 3);

      const ev = evaluateDoc(res.doc, 1);
      assert.equal(ev.ok, true);
      if (!ev.ok) return;
      const bodyByKey = new Map(ev.bodies.map((b) => [b.key, b]));
      const sunBody = bodyByKey.get(sunSpec.bodyKey)!;
      assert.ok(sunBody);
      const sunRing2D = extractTopCapOuterRing2D(
        sunBody.mesh.positions,
        sunBody.mesh.indices,
        0,
        0,
        12,
        sunTeeth - 4,
      );
      assert.ok(sunRing2D.length >= sunTeeth * 6, `expected full sun outer loop, got ${sunRing2D.length} vertices`);

      for (const pIdx of [1, 2, 3]) {
        const pPartName = `planet_${pIdx}`;
        const pSpec = res.gears.find((g) => g.partName === pPartName)!;
        assert.ok(pSpec, `missing gear metadata for ${pPartName}`);
        assert.equal(pSpec.meshingWith.length, 1);
        assert.equal(pSpec.meshingWith[0].id, sunSpec.id);
        assert.ok(Math.abs(pSpec.meshingWith[0].ratio - (-12 / sunTeeth)) < 1e-12);

        const sunPeer = sunSpec.meshingWith.find((m) => m.id === pSpec.id)!;
        assert.ok(sunPeer);
        assert.ok(Math.abs(sunPeer.ratio - (-sunTeeth / 12)) < 1e-12);

        // 1. Exact 3D B-Rep Boolean Intersection Volume MUST equal 0!
        const ixVol = computePairBrepIntersectionVolume(res.doc, sunSpec.bodyKey, pSpec.bodyKey);
        assert.equal(
          ixVol,
          0,
          `sun=${sunTeeth} backlash=${extraBacklash} ${pPartName}: expected 0.000 mm³ B-Rep overlap, got ${ixVol}`,
        );

        // 2. Exact 2D top-cap polygon signed clearance MUST be strictly positive (> +0.18 mm)!
        const pBody = bodyByKey.get(pSpec.bodyKey)!;
        assert.ok(pBody);
        const pRing2D = extractTopCapOuterRing2D(
          pBody.mesh.positions,
          pBody.mesh.indices,
          pSpec.center[0],
          pSpec.center[1],
          12,
          12 - 4,
        );
        assert.ok(pRing2D.length >= 12 * 6);
        const signedClearance = minSignedClearanceBetweenPolygons2D(sunRing2D, pRing2D);
        assert.ok(
          signedClearance > 0.18,
          `sun=${sunTeeth} backlash=${extraBacklash} ${pPartName}: expected positive radial/flank clearance > +0.18 mm, got ${signedClearance.toFixed(4)} mm`,
        );

        // 3. Synchronized 360° rolling kinematic clearance check using extracted B-Rep mesh rings!
        for (let spinDeg = 0; spinDeg < 360; spinDeg += 15) {
          const sRad = (spinDeg * Math.PI) / 180;
          const cs = Math.cos(sRad);
          const ss = Math.sin(sRad);
          const rotSun = sunRing2D.map(([x, y]): [number, number] => [x * cs - y * ss, x * ss + y * cs]);

          const pSpinRad = (-(sunTeeth / 12) * spinDeg * Math.PI) / 180;
          const cp = Math.cos(pSpinRad);
          const sp = Math.sin(pSpinRad);
          const [pcx, pcy] = [pSpec.center[0], pSpec.center[1]];
          const rotPlanet = pRing2D.map(([x, y]): [number, number] => {
            const dx = x - pcx;
            const dy = y - pcy;
            return [pcx + dx * cp - dy * sp, pcy + dx * sp + dy * cp];
          });
          const dynamicClearance = minSignedClearanceBetweenPolygons2D(rotSun, rotPlanet);
          assert.ok(
            dynamicClearance > 0.15,
            `sun=${sunTeeth} ${pPartName} at spin=${spinDeg}°: expected positive rolling clearance > +0.15 mm, got ${dynamicClearance.toFixed(4)} mm`,
          );
        }
      }

      // 4. StudioDoc schema & connector validation (`validateGearOptions(..., true)`) + round-trip parity!
      const parsedDoc = readStudioDoc(JSON.stringify(res.doc));
      assert.equal('doc' in parsedDoc, true, 'error' in parsedDoc ? parsedDoc.error : '');
      const rtReport = verifyBarocadScript(planetarySrc, { checkRoundTrip: true, strictBrep: true });
      assert.equal(rtReport.ok, true, rtReport.errors.join('; '));
      assert.ok((rtReport.roundTripVolRelErr ?? 1) < 1e-9);
    }
  }
});

test('v9 adversarial poses, branches & mates: flipped 180° gear, tilted 3D subassembly, chamfered pivot-rotated gears, explicit-phase train, closed-cycle warning, cutter exclusion, and gear mate round-trip', () => {
  // 1. Flipped antiparallel gear (`rot=[180, 0, 0]`, `dot(axis_1, axis_2) = -1`)
  const flippedSrc = `
gear driver teeth=18 module=2 h=8
gear driven teeth=12 module=2 h=8 rot=[180, 0, 0] at=[30, 0, 0]
mate link gear driver driven
`;
  const flipRes = compileBarocad(flippedSrc);
  assert.equal(flipRes.ok, true, flipRes.ok ? '' : flipRes.errors.join('; '));
  if (!flipRes.ok) return;
  assert.equal(flipRes.warnings.length, 0);
  assert.equal(flipRes.gears.length, 2);
  assert.deepEqual(flipRes.gears[0].axis, [0, 0, 1]);
  assert.deepEqual(flipRes.gears[1].axis, [0, 0, -1]);
  // Antiparallel axisSign = -1 -> +dTheta around +Z drives +1.5*dTheta around -Z (= -1.5*dTheta in world +Z!)
  assert.ok(Math.abs(flipRes.gears[0].meshingWith[0].ratio - 1.5) < 1e-12);
  assert.equal(
    computePairBrepIntersectionVolume(flipRes.doc, flipRes.gears[0].bodyKey, flipRes.gears[1].bodyKey),
    0,
  );

  // 2. Arbitrary tilted, off-origin 3D subassembly (`rot=[35, 22, 48] at=[15, -25, 40]`)
  const tiltedSrc = `
part g_sun:
  gear s teeth=16 module=2 h=7 bore=6
part g_pinion:
  gear p teeth=12 module=2 h=7 bore=4
subassembly tilted_stage rot=[35, 22, 48] at=[15, -25, 40]:
  place g_sun as sun at=[0, 0, 0]
  place g_pinion as pin at=[28, 0, 0]
`;
  const tiltRes = compileBarocad(tiltedSrc);
  assert.equal(tiltRes.ok, true, tiltRes.ok ? '' : tiltRes.errors.join('; '));
  if (!tiltRes.ok) return;
  assert.equal(tiltRes.warnings.length, 0);
  assert.equal(tiltRes.gears.length, 2);
  const [tg0, tg1] = tiltRes.gears;
  assert.ok(Math.abs(tg0.axis[2]) < 0.85, `expected genuinely tilted 3D spin axis, got ${tg0.axis.join(',')}`);
  const axisDot = tg0.axis[0] * tg1.axis[0] + tg0.axis[1] * tg1.axis[1] + tg0.axis[2] * tg1.axis[2];
  assert.ok(axisDot > 1 - 1e-9, `expected parallel tilted axes, dot=${axisDot}`);
  assert.equal(tg0.meshingWith.length, 1);
  assert.equal(computePairBrepIntersectionVolume(tiltRes.doc, tg0.bodyKey, tg1.bodyKey), 0);

  // 3. Edge-modified (`chamfer ... edges=outer`) meshing gears exercising ALL 4 branches of `pushWorldAxisPivotRotation`
  //    (principal Z, principal X, principal Y, and arbitrary tilted 3D normal `[25, 18, 0]`)!
  for (const subRot of ['[0, 0, 0]', '[0, 90, 0]', '[90, 0, 0]', '[25, 18, 0]'] as const) {
    const chamferedMeshSrc = `
part master:
  gear m teeth=12 module=2 h=8 bore=6
part follower:
  gear f teeth=8 module=2 h=8
  chamfer f d=0.15 edges=outer
subassembly stage rot=${subRot} at=[10, 5, 12]:
  place master as a at=[0, 0, 0]
  place follower as b at=[20, 0, 0]
`;
    const chRes = compileBarocad(chamferedMeshSrc);
    assert.equal(chRes.ok, true, chRes.ok ? '' : chRes.errors.join('; '));
    if (!chRes.ok) return;
    assert.equal(chRes.warnings.length, 0);
    assert.equal(chRes.gears.length, 2);
    assert.ok(chRes.doc.nodes.some((n) => n.kind === 'chamfer'), 'expected live chamfer node on follower gear');
    assert.equal(
      computePairBrepIntersectionVolume(chRes.doc, chRes.gears[0].bodyKey, chRes.gears[1].bodyKey),
      0,
      `chamfered gear mesh at rot=${subRot} must have 0 B-Rep intersection volume`,
    );
  }

  // 4. 3-gear train with explicit `phase=7` on middle idler + boolean cutter exclusion
  const trainAndCutterSrc = `
box mold size=[36, 36, 6] at=[0, 70, 0]
gear mold_cutter teeth=10 module=2 h=10 at=[0, 70, 0]
subtract mold mold_cutter

gear g_left teeth=18 module=2 h=8 at=[-30, 0, 0]
gear g_idler teeth=12 module=2 h=8 phase=7 at=[0, 0, 0]
gear g_right teeth=24 module=2 h=8 at=[36, 0, 0]
mate m_in gear g_left g_idler ratio=-1.5 axis=z
mate m_out gear g_idler g_right axis=z
`;
  const trainRes = compileBarocad(trainAndCutterSrc);
  assert.equal(trainRes.ok, true, trainRes.ok ? '' : trainRes.errors.join('; '));
  if (!trainRes.ok) return;
  assert.equal(trainRes.warnings.length, 0);
  // `mold_cutter` was consumed as `subtract` tool -> must NOT appear in `compiled.gears`!
  assert.deepEqual(
    trainRes.gears.map((g) => g.id),
    ['g_left', 'g_idler', 'g_right'],
  );
  assert.equal(computePairBrepIntersectionVolume(trainRes.doc, trainRes.gears[0].bodyKey, trainRes.gears[1].bodyKey), 0);
  assert.equal(computePairBrepIntersectionVolume(trainRes.doc, trainRes.gears[1].bodyKey, trainRes.gears[2].bodyKey), 0);
  assert.equal(trainRes.mates.length, 2);
  assert.equal(trainRes.mates[0].ratio, -1.5);
  assert.equal(trainRes.mates[1].ratio, -0.5);
  const trainDec = decompileStudioDocToBarocad(trainRes.doc);
  assert.match(trainDec, /phase=7/);
  assert.match(trainDec, /mate m_in gear g_left g_idler ratio=-1\.5 axis=z/);
  assert.match(trainDec, /mate m_out gear g_idler g_right ratio=-0\.5 axis=z/);
  const trainRt = verifyBarocadScript(trainAndCutterSrc, { checkRoundTrip: true });
  assert.equal(trainRt.ok, true, trainRt.errors.join('; '));

  // 5. Closed 3-gear equilateral triangle cycle (`12 - 12 - 12`) deterministically triggers closed-loop phase mismatch warning!
  const closedCycleSrc = `
let d = 24
gear c1 teeth=12 module=2 h=8 at=[0, 0, 0]
gear c2 teeth=12 module=2 h=8 at=[d, 0, 0]
gear c3 teeth=12 module=2 h=8 at=[d * 0.5, d * sqrt(3) / 2, 0]
`;
  const cycRes = compileBarocad(closedCycleSrc);
  assert.equal(cycRes.ok, true, cycRes.ok ? '' : cycRes.errors.join('; '));
  if (!cycRes.ok) return;
  assert.equal(cycRes.warnings.length, 1);
  assert.match(cycRes.warnings[0], /Gear mesh phase mismatch between "c2".*and "c3"/);

  // 6. Strict `mate ... gear` refusals
  for (const badMate of [
    'gear a teeth=12 module=2 h=6\ngear b teeth=12 module=2 h=6 at=[26,0,0]\nmate m gear a b ratio=0',
    'gear a teeth=12 module=2 h=6\ngear b teeth=12 module=2 h=6 at=[26,0,0]\nmate m gear a b ratio=1/0',
    'gear a teeth=12 module=2 h=6\ngear b teeth=12 module=2 h=6 at=[26,0,0]\nmate m gear a b limits=[-30, 30]',
    'box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate m revolute a b ratio=2',
    'gear a teeth=12 module=2 h=6\ngear b teeth=12 module=2 h=6 at=[26,0,0]\nmate m gear a b bogus=1',
  ]) {
    assert.equal(compileBarocad(badMate).ok, false, `expected refusal for:\n${badMate}`);
  }
});

test('v10.1: internal ring gear (gear ... internal=true) + full 5-gear epicyclic planetary gearbox (sun=18, 3x planet=12, ring=42) achieve 0.000000 mm³ B-Rep overlap across all 360° and 6/6 pairs', () => {
  // 1. Standalone 2-node 0-boolean lowering & quantitative annular volume bounds + round-trip parity
  const ringSrc = 'gear housing_ring teeth=42 module=2 h=8 internal=true rim=6 pressure_angle=22 phase=-3.2';
  const ringRes = compileBarocad(ringSrc);
  assert.equal(ringRes.ok, true, ringRes.ok ? '' : ringRes.errors.join('; '));
  if (!ringRes.ok) return;
  assert.equal(ringRes.nodeCount, 2, 'internal ring gear must compile to 2 nodes (circle sketch with hole + extrude)');
  assert.equal(ringRes.doc.nodes[0].kind, 'sketch');
  if (ringRes.doc.nodes[0].kind === 'sketch') {
    assert.equal(ringRes.doc.nodes[0].profile, 'circle');
    assert.equal(ringRes.doc.nodes[0].holes?.length, 1);
  }
  assert.equal(ringRes.gears.length, 1);
  assert.equal(ringRes.gears[0].internal, true);
  assert.equal(ringRes.gears[0].pitchRadius, 42);

  const ringEv = evaluateDoc(ringRes.doc, 1);
  assert.equal(ringEv.ok, true);
  if (!ringEv.ok) return;
  const ringBody = ringEv.bodies[0];
  assert.equal(ringBody.mesh.edges.filter((e) => e.boundary).length, 0, 'internal ring gear must have 0 boundary edges');
  // R_tip_in = 42 - 2 = 40, R_root_out = 42 + 2.5 = 44.5, R_outer = 44.5 + 6 = 50.5, h = 8
  const minSolidVol = Math.PI * (50.5 ** 2 - 44.5 ** 2) * 8;
  const maxSolidVol = Math.PI * (50.5 ** 2 - 40 ** 2) * 8;
  assert.ok(
    (ringBody.volume ?? 0) > minSolidVol + 1500 && (ringBody.volume ?? 0) < maxSolidVol - 1500,
    `expected ring volume strictly inside (${minSolidVol.toFixed(1)}, ${maxSolidVol.toFixed(1)}), got ${ringBody.volume}`,
  );
  assert.ok(Math.abs(ringBody.mesh.bounds.max[0] - 50.5) < 0.05);
  assert.ok(Math.abs(ringBody.mesh.bounds.max[2] - 4) < 1e-6);

  const decRing = decompileStudioDocToBarocad(ringRes.doc);
  assert.match(decRing, /gear housing_ring teeth=42 module=2 h=8 internal=true rim=6 pressure_angle=22 phase=-3\.2/);
  const rtRing = verifyBarocadScript(ringSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rtRing.ok, true, rtRing.errors.join('; '));
  assert.ok((rtRing.roundTripVolRelErr ?? 1) < 1e-12);

  // High-tooth 4-segment stride (teeth=180 internal=true, default rim) round-trip
  const ring180Src = 'gear big_ring teeth=180 module=1 h=5 internal=true phase=0.4';
  const rt180 = verifyBarocadScript(ring180Src, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rt180.ok, true, rt180.errors.join('; '));
  assert.ok((rt180.roundTripVolRelErr ?? 1) < 1e-12);

  // 2. Conjugate 360° synchronized rotation proof between external 12-tooth planet & internal 42-tooth ring (AND 24-tooth ring where tipInR < baseR!)
  for (const ringTeeth of [42, 24] as const) {
    const mod = 2;
    const planetTeeth = 12;
    const centerDist = 0.5 * (ringTeeth - planetTeeth) * mod;
    for (let spinDeg = 0; spinDeg < 360; spinDeg += 30) {
      const pairSrc = `
gear planet teeth=${planetTeeth} module=${mod} h=8 phase=${spinDeg} at=[${centerDist}, 0, 0]
gear ring teeth=${ringTeeth} module=${mod} h=8 internal=true
`;
      const pairRes = compileBarocad(pairSrc);
      assert.equal(pairRes.ok, true, pairRes.ok ? '' : pairRes.errors.join('; '));
      if (!pairRes.ok) return;
      assert.equal(pairRes.warnings.length, 0);
      const ixVol = computePairBrepIntersectionVolume(
        pairRes.doc,
        pairRes.gears[0].bodyKey,
        pairRes.gears[1].bodyKey,
      );
      assert.equal(
        ixVol,
        0,
        `ring=${ringTeeth} planet=${planetTeeth} spin=${spinDeg}°: expected 0.000000 mm³ B-Rep overlap, got ${ixVol}`,
      );
    }
  }

  // 3. FULL 5-GEAR EPICYCLIC PLANETARY GEARBOX (`sun=18`, `3 x planet=12`, `ring=42 internal=true`)
  //    Exercise BOTH BFS directions: auto-root (`ring` -> `planets` -> `sun`) AND explicit-sun-root (`sun phase=9` -> `planets` -> `ring` in-place holes rebuild)!
  for (const sunPhaseClause of ['', ' phase=9'] as const) {
    const epicyclicSrc = `
param sun_z = 18
param planet_z = 12
param ring_z = 42
param mod = 2
let orbit_r = (sun_z + planet_z) * mod / 2

part sun:
  gear g teeth=sun_z module=mod h=8 bore=8${sunPhaseClause}

part planet:
  gear g teeth=planet_z module=mod h=8 bore=5

part ring_housing:
  gear g teeth=ring_z module=mod h=8 internal=true rim=5

repeat 3 circular axis=z:
  place planet as planet at=[orbit_r, 0, 0]

mate m_sp1 gear sun planet_1
mate m_rp1 gear ring_housing planet_1
`;
    const epiRes = compileBarocad(epicyclicSrc);
    assert.equal(epiRes.ok, true, epiRes.ok ? '' : epiRes.errors.join('; '));
    if (!epiRes.ok) return;
    assert.equal(epiRes.warnings.length, 0, `expected 0 warnings, got ${epiRes.warnings.join('; ')}`);
    assert.equal(epiRes.kernelErrors.length, 0);
    assert.equal(epiRes.gears.length, 5);

    const sunG = epiRes.gears.find((g) => g.partName === 'sun')!;
    const ringG = epiRes.gears.find((g) => g.partName === 'ring_housing')!;
    assert.equal(sunG.internal, false);
    assert.equal(ringG.internal, true);
    assert.equal(sunG.meshingWith.length, 3);
    assert.equal(ringG.meshingWith.length, 3);

    // Positive ratio for internal-external, negative ratio for external-external!
    assert.ok(Math.abs(epiRes.mates[0].ratio! - (-18 / 12)) < 1e-12);
    assert.ok(Math.abs(epiRes.mates[1].ratio! - (+42 / 12)) < 1e-12);

    for (const pIdx of [1, 2, 3]) {
      const pG = epiRes.gears.find((g) => g.partName === `planet_${pIdx}`)!;
      assert.ok(pG);
      assert.equal(pG.meshingWith.length, 2);
      const ringPeer = ringG.meshingWith.find((m) => m.id === pG.id)!;
      assert.ok(Math.abs(ringPeer.ratio - (+42 / 12)) < 1e-12);
      const pToRing = pG.meshingWith.find((m) => m.id === ringG.id)!;
      assert.ok(Math.abs(pToRing.ratio - (+12 / 42)) < 1e-12);

      const spVol = computePairBrepIntersectionVolume(epiRes.doc, sunG.bodyKey, pG.bodyKey);
      const rpVol = computePairBrepIntersectionVolume(epiRes.doc, ringG.bodyKey, pG.bodyKey);
      assert.equal(spVol, 0, `sun-planet_${pIdx} (${sunPhaseClause}): expected 0.000000 mm³ overlap, got ${spVol}`);
      assert.equal(rpVol, 0, `ring-planet_${pIdx} (${sunPhaseClause}): expected 0.000000 mm³ overlap, got ${rpVol}`);
    }

    const rtEpi = verifyBarocadScript(epicyclicSrc, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rtEpi.ok, true, rtEpi.errors.join('; '));
    assert.ok((rtEpi.roundTripVolRelErr ?? 1) < 1e-9);
  }

  // 4. Adversarial: chamfered internal ring in tilted 3D subassembly + flipped 180° internal ring + incompatible epicyclic warning
  const tiltedInternalSrc = `
part p_tpl:
  gear p teeth=12 module=2 h=7 phase=5
part r_tpl:
  gear r teeth=28 module=2 h=7 internal=true rim=4
  chamfer r d=0.2 edges=outer
subassembly stage rot=[28, -19, 40] at=[12, -18, 30]:
  place p_tpl as planet at=[16, 0, 0]
  place r_tpl as ring at=[0, 0, 0]
`;
  const tiltIntRes = compileBarocad(tiltedInternalSrc);
  assert.equal(tiltIntRes.ok, true, tiltIntRes.ok ? '' : tiltIntRes.errors.join('; '));
  if (tiltIntRes.ok) {
    assert.equal(tiltIntRes.warnings.length, 0);
    assert.equal(
      computePairBrepIntersectionVolume(tiltIntRes.doc, tiltIntRes.gears[0].bodyKey, tiltIntRes.gears[1].bodyKey),
      0,
    );
  }

  const badEpicyclic = compileBarocad(`
gear sun teeth=16 module=2 h=8
part planet:
  gear g teeth=12 module=2 h=8
repeat 3 circular axis=z:
  place planet as p at=[28, 0, 0]
gear ring teeth=40 module=2 h=8 internal=true
`);
  assert.equal(badEpicyclic.ok, true);
  if (badEpicyclic.ok) {
    assert.ok(badEpicyclic.warnings.length >= 1, 'expected closed-loop warning when (Zs + Zr) % 3 !== 0');
    assert.match(badEpicyclic.warnings[0], /Gear mesh phase mismatch/);
  }

  // 5. Strict refusals for internal gear
  for (const badSrc of [
    'gear r teeth=10 module=2 h=8 internal=true',
    'gear r teeth=201 module=2 h=8 internal=true',
    'gear r teeth=24 module=2 h=8 internal=true bore=10',
    'gear r teeth=24 module=2 h=8 rim=5',
    'gear r teeth=24 module=2 h=8 internal=true rim=0.5',
    'gear r teeth=24 module=2 h=8 internal=maybe',
    'gear r teeth=24 module=2 h=8 internal=true rim=1/0',
  ]) {
    assert.equal(compileBarocad(badSrc).ok, false, `expected refusal for: ${badSrc}`);
  }
});

test('v10.2: linear involute gear rack (rack ...) compiles to 2-node 0-boolean B-Rep, auto-meshes out-of-the-box with +Z pinion with 0.000000 mm³ overlap across travel, and round-trips 1:1', () => {
  // 1. Standalone quantitative bounds, 2-node count, closed-form volume, and round-trip
  const rackSrc = 'rack rail teeth=10 module=2 h=8 base_h=5 pressure_angle=20 phase=1.4';
  const rackRes = compileBarocad(rackSrc);
  assert.equal(rackRes.ok, true, rackRes.ok ? '' : rackRes.errors.join('; '));
  if (!rackRes.ok) return;
  assert.equal(rackRes.nodeCount, 2, 'rack must compile to 2 nodes (polygon sketch + extrude)');
  const rackEv = evaluateDoc(rackRes.doc, 1);
  assert.equal(rackEv.ok, true);
  if (!rackEv.ok) return;
  const rackBody = rackEv.bodies[0];
  assert.equal(rackBody.mesh.edges.filter((e) => e.boundary).length, 0);

  const p = Math.PI * 2;
  const L = 10 * p;
  assert.ok(Math.abs(rackBody.mesh.bounds.min[0] - (-L / 2)) < 1e-4);
  assert.ok(Math.abs(rackBody.mesh.bounds.max[0] - (L / 2)) < 1e-4);
  assert.ok(Math.abs(rackBody.mesh.bounds.min[1] - (-2.5 - 5)) < 1e-4);
  assert.ok(Math.abs(rackBody.mesh.bounds.max[1] - 2.0) < 1e-4);
  assert.ok(Math.abs(rackBody.mesh.bounds.min[2] - (-4)) < 1e-4);
  assert.ok(Math.abs(rackBody.mesh.bounds.max[2] - 4) < 1e-4);

  // Closed-form trapezoidal rack volume:
  // Each period p has backing rectangle above yFloor up to yValley=-2.5 of height 5.0 -> area = 5.0 * p,
  // plus trapezoid of height 4.5 (from -2.5 to +2.0) with width at pitch y=0 equal to 0.48*p!
  // Note: trapezoid width is linear in y: w(y) = 2*(0.24*p - y*tan(20°)), so average width over y in [-2.5, +2.0] (midpoint y = -0.25)
  // is w(-0.25) = 2 * (0.24 * p + 0.25 * tan(20°))!
  const tan20 = Math.tan((20 * Math.PI) / 180);
  const toothArea = 4.5 * 2 * (0.24 * p + 0.25 * tan20);
  const expectedRackVol = 10 * (5.0 * p + toothArea) * 8;
  assert.ok(
    Math.abs((rackBody.volume ?? 0) - expectedRackVol) / expectedRackVol < 1e-9,
    `expected exact closed-form rack volume ${expectedRackVol.toFixed(4)}, got ${rackBody.volume}`,
  );

  const decRack = decompileStudioDocToBarocad(rackRes.doc);
  assert.match(decRack, /rack rail teeth=10 module=2 h=8 base_h=5 phase=1\.4/);
  const rtRack = verifyBarocadScript(rackSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rtRack.ok, true, rtRack.errors.join('; '));
  assert.ok((rtRack.roundTripVolRelErr ?? 1) < 1e-12);

  // 2. Out-of-the-box pinion + rack meshing (zero rot= needed) across synchronized travel + odd/even teeth + explicit rack phase seeding a gear train!
  for (const rackTeeth of [11, 12] as const) {
    for (const spinDeg of [-60, -25, 0, 35, 75] as const) {
      const prSrc = `
gear pinion teeth=14 module=2 h=8 phase=${spinDeg} at=[6.5, 14, 0]
rack slider teeth=${rackTeeth} module=2 h=8
`;
      const prRes = compileBarocad(prSrc);
      assert.equal(prRes.ok, true, prRes.ok ? '' : prRes.errors.join('; '));
      if (!prRes.ok) return;
      assert.equal(prRes.warnings.length, 0);
      const prEv = evaluateDoc(prRes.doc, 1);
      assert.equal(prEv.ok, true);
      if (!prEv.ok) return;
      const ixVol = computePairBrepIntersectionVolume(prRes.doc, prEv.bodies[0].key, prEv.bodies[1].key);
      assert.equal(
        ixVol,
        0,
        `rackTeeth=${rackTeeth} spin=${spinDeg}°: expected 0.000000 mm³ pinion-rack B-Rep overlap, got ${ixVol}`,
      );
    }
  }

  // Explicit rack phase seeding pinion + driver gear train (pressure_angle=25) + standalone pressure_angle=35 V-valley clamp round-trip!
  const seededTrainSrc = `
rack bar teeth=12 module=2 h=8 pressure_angle=25 phase=1.9
gear pinion teeth=14 module=2 h=8 pressure_angle=25 at=[-4, 14, 0]
gear driver teeth=10 module=2 h=8 pressure_angle=25 at=[-4, 38, 0]
`;
  const seededRes = compileBarocad(seededTrainSrc);
  assert.equal(seededRes.ok, true, seededRes.ok ? '' : seededRes.errors.join('; '));
  if (seededRes.ok) {
    assert.equal(seededRes.warnings.length, 0);
    const sEv = evaluateDoc(seededRes.doc, 1);
    assert.equal(sEv.ok, true);
    if (sEv.ok) {
      assert.equal(computePairBrepIntersectionVolume(seededRes.doc, sEv.bodies[0].key, sEv.bodies[1].key), 0);
      assert.equal(computePairBrepIntersectionVolume(seededRes.doc, sEv.bodies[1].key, sEv.bodies[2].key), 0);
    }
    const rtSeeded = verifyBarocadScript(seededTrainSrc, { checkRoundTrip: true });
    assert.equal(rtSeeded.ok, true, rtSeeded.errors.join('; '));
    assert.ok((rtSeeded.roundTripVolRelErr ?? 1) < 1e-9);
  }

  const pa35RackRt = verifyBarocadScript('rack steep teeth=8 module=2 h=6 pressure_angle=35 phase=-0.9', {
    checkRoundTrip: true,
    strictBrep: true,
  });
  assert.equal(pa35RackRt.ok, true, pa35RackRt.errors.join('; '));
  assert.ok((pa35RackRt.roundTripVolRelErr ?? 1) < 1e-12);

  // Unified Bipartite Gear+Rack BFS Regressions:
  // (a) Dual-pinion rack (`p1 — rack — p2 — follower`) at non-integer-pitch spacing `x = +/-1.25 * 2 * PI` with 0 explicit phases!
  const dualPinionRackSrc = `
let x_off = 1.25 * 2 * PI
rack slider teeth=16 module=2 h=8
gear p1 teeth=12 module=2 h=8 at=[-x_off, 12, 0]
gear p2 teeth=12 module=2 h=8 at=[x_off, 12, 0]
gear follower teeth=18 module=2 h=8 at=[x_off, 42, 0]
`;
  const dualRes = compileBarocad(dualPinionRackSrc);
  assert.equal(dualRes.ok, true, dualRes.ok ? '' : dualRes.errors.join('; '));
  if (dualRes.ok) {
    assert.equal(dualRes.warnings.length, 0, `expected 0 warnings on dual-pinion rack, got: ${dualRes.warnings.join('; ')}`);
    const dEv = evaluateDoc(dualRes.doc, 1);
    assert.equal(dEv.ok, true);
    if (dEv.ok) {
      // bodies[0]=slider, bodies[1]=p1, bodies[2]=p2, bodies[3]=follower
      assert.equal(computePairBrepIntersectionVolume(dualRes.doc, dEv.bodies[0].key, dEv.bodies[1].key), 0);
      assert.equal(computePairBrepIntersectionVolume(dualRes.doc, dEv.bodies[0].key, dEv.bodies[2].key), 0);
      assert.equal(computePairBrepIntersectionVolume(dualRes.doc, dEv.bodies[2].key, dEv.bodies[3].key), 0);
    }
    const rtDual = verifyBarocadScript(dualPinionRackSrc, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rtDual.ok, true, rtDual.errors.join('; '));
    assert.ok((rtDual.roundTripVolRelErr ?? 1) < 1e-9);
  }

  // (b) Chamfered un-phased rack (`!canRebuildInPlace`, `!explicitPhase`) pins rack root and rotates un-phased pinion cleanly!
  const chamferedRackSrc = `
rack slider teeth=12 module=2 h=8
chamfer slider d=0.2 edges=outer
gear pinion teeth=14 module=2 h=8 at=[5, 14, 0]
`;
  const chamfRackRes = compileBarocad(chamferedRackSrc);
  assert.equal(chamfRackRes.ok, true, chamfRackRes.ok ? '' : chamfRackRes.errors.join('; '));
  if (chamfRackRes.ok) {
    assert.equal(chamfRackRes.warnings.length, 0, `expected 0 warnings on chamfered rack, got: ${chamfRackRes.warnings.join('; ')}`);
    const crEv = evaluateDoc(chamfRackRes.doc, 1);
    assert.equal(crEv.ok, true);
    if (crEv.ok) {
      assert.equal(computePairBrepIntersectionVolume(chamfRackRes.doc, crEv.bodies[0].key, crEv.bodies[1].key), 0);
    }
  }

  // Conflicting explicit phases on both pinion & rack (50% pitch tooth-on-tooth collision!) deterministically emit warning
  const conflictRack = compileBarocad(`
gear pinion teeth=14 module=2 h=8 phase=0 at=[0, 14, 0]
rack slider teeth=12 module=2 h=8 phase=0
`);
  assert.equal(conflictRack.ok, true);
  if (conflictRack.ok) {
    assert.equal(conflictRack.warnings.length, 1);
    assert.match(conflictRack.warnings[0], /Gear-rack mesh phase mismatch/);
  }

  // 3. Strict refusals for rack
  for (const badRack of [
    'rack r teeth=3 module=2 h=8',
    'rack r teeth=201 module=2 h=8',
    'rack r teeth=10 module=0.02 h=8',
    'rack r teeth=10 module=2 h=0',
    'rack r teeth=10 module=2 h=8 base_h=0.5',
    'rack r teeth=10 module=2 h=8 pressure_angle=40',
    'rack r teeth=10 module=2 h=8 phase=1/0',
    'rack r teeth=10 module=2 h=8 bogus=1',
  ]) {
    assert.equal(compileBarocad(badRack).ok, false, `expected refusal for: ${badRack}`);
  }
});

test('#5566, #5568, #5570 & #5572: gear/rack pressure_angle & module mismatch warnings, concentric overlap warning, mate gear warnings, render bounds refusals, and study validation', () => {
  // 1. #5566: Mismatched pressure_angle (14.5° vs 25°) on pitch-contacting gears & gear-rack warns and skips auto-meshing
  const paMismatchGears = compileBarocad(`
gear g1 teeth=16 module=2 h=8 pressure_angle=14.5 at=[0, 0, 0]
gear g2 teeth=12 module=2 h=8 pressure_angle=25 at=[28, 0, 0]
`);
  assert.equal(paMismatchGears.ok, true);
  if (paMismatchGears.ok) {
    assert.ok(
      paMismatchGears.warnings.some((w) => /pressure_angle mismatch/i.test(w)),
      `expected pressure_angle mismatch warning, got: ${JSON.stringify(paMismatchGears.warnings)}`,
    );
    assert.equal(paMismatchGears.gears[0].meshingWith.length, 0, 'mismatched pressure_angle gears must not mesh');
    assert.equal(paMismatchGears.gears[1].meshingWith.length, 0);
  }

  const paMismatchRack = compileBarocad(`
gear pinion teeth=14 module=2 h=8 pressure_angle=14.5 at=[0, 14, 0]
rack rail teeth=12 module=2 h=8 pressure_angle=25
`);
  assert.equal(paMismatchRack.ok, true);
  if (paMismatchRack.ok) {
    assert.ok(
      paMismatchRack.warnings.some((w) => /Gear-rack pressure_angle mismatch/i.test(w)),
      `expected gear-rack pressure_angle mismatch warning, got: ${JSON.stringify(paMismatchRack.warnings)}`,
    );
  }

  // 2. #5572: Touching pitch circles/line with mismatched module warns across external, internal ring, and rack
  // External: g1 (Z=10, m=2 -> r1=10) + g2 (Z=12, m=2.5 -> r2=15) at dPerp = 25
  const modMismatchExt = compileBarocad(`
gear g1 teeth=10 module=2 h=8 at=[0, 0, 0]
gear g2 teeth=12 module=2.5 h=8 at=[25, 0, 0]
`);
  assert.equal(modMismatchExt.ok, true);
  if (modMismatchExt.ok) {
    assert.ok(
      modMismatchExt.warnings.some((w) => /Gear module mismatch/i.test(w)),
      `expected external gear module mismatch warning, got: ${JSON.stringify(modMismatchExt.warnings)}`,
    );
    assert.equal(modMismatchExt.gears[0].meshingWith.length, 0);
  }

  // Internal ring (Z=30, m=2 -> rRing=30) + planet (Z=10, m=2.5 -> rPlanet=12.5) at dPerp = 17.5
  const modMismatchInt = compileBarocad(`
gear ring teeth=30 module=2 h=8 internal=true
gear planet teeth=10 module=2.5 h=8 at=[17.5, 0, 0]
`);
  assert.equal(modMismatchInt.ok, true);
  if (modMismatchInt.ok) {
    assert.ok(
      modMismatchInt.warnings.some((w) => /Gear module mismatch/i.test(w)),
      `expected internal ring/planet module mismatch warning, got: ${JSON.stringify(modMismatchInt.warnings)}`,
    );
  }

  // Pinion (Z=12, m=2.5 -> rPinion=15) + rack (Z=12, m=2) at y = 15
  const modMismatchRack = compileBarocad(`
gear pinion teeth=12 module=2.5 h=8 at=[0, 15, 0]
rack bar teeth=12 module=2 h=8
`);
  assert.equal(modMismatchRack.ok, true);
  if (modMismatchRack.ok) {
    assert.ok(
      modMismatchRack.warnings.some((w) => /Gear-rack module mismatch/i.test(w)),
      `expected gear-rack module mismatch warning, got: ${JSON.stringify(modMismatchRack.warnings)}`,
    );
  }

  // 3. #5572: Concentric same-Z overlapping gears emit explicit warning (while coaxial stepped Z-offset gears do NOT warn)
  const concentricClash = compileBarocad(`
gear g_inner teeth=12 module=2 h=8 at=[0, 0, 0]
gear g_outer teeth=18 module=2 h=8 at=[0, 0, 0]
`);
  assert.equal(concentricClash.ok, true);
  if (concentricClash.ok) {
    assert.ok(
      concentricClash.warnings.some((w) => /Concentric gears .* overlap/i.test(w)),
      `expected concentric gear overlap warning, got: ${JSON.stringify(concentricClash.warnings)}`,
    );
  }

  const steppedCompoundGear = compileBarocad(`
gear stage1 teeth=12 module=2 h=8 at=[0, 0, 0]
gear stage2 teeth=24 module=2 h=8 at=[0, 0, 10]
`);
  assert.equal(steppedCompoundGear.ok, true);
  if (steppedCompoundGear.ok) {
    assert.equal(steppedCompoundGear.warnings.length, 0, 'axially separated compound gears must emit 0 warnings');
  }

  // 4. #5566 & #5572: mate ... gear warnings for non-gear refs, non-parallel axes without ratio=, and extreme |ratio|
  const nonGearMate = compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\nmate mg gear a b');
  assert.equal(nonGearMate.ok, true);
  if (nonGearMate.ok) {
    assert.ok(nonGearMate.warnings.some((w) => /references non-gear part/i.test(w)));
  }

  const nonParallelGearMate = compileBarocad(`
gear gz teeth=12 module=2 h=6
gear gx teeth=12 module=2 h=6 rot=[0, 90, 0] at=[24, 0, 0]
mate mg gear gz gx
`);
  assert.equal(nonParallelGearMate.ok, true);
  if (nonParallelGearMate.ok) {
    assert.ok(nonParallelGearMate.warnings.some((w) => /non-parallel gears/i.test(w)));
  }

  for (const extremeRatio of ['5000', '0.0002']) {
    const extMate = compileBarocad(
      `gear g1 teeth=12 module=2 h=6\ngear g2 teeth=12 module=2 h=6 at=[30,0,0]\nmate mg gear g1 g2 ratio=${extremeRatio}`,
    );
    assert.equal(extMate.ok, true);
    if (extMate.ok) {
      assert.ok(extMate.warnings.some((w) => /extreme ratio/i.test(w)));
    }
  }

  // 5. #5568: Out-of-range render exposure, rim, and roughness are rejected with explicit errors
  for (const badRenderProp of [
    'exposure 0.1',
    'exposure 3.2',
    'rim -0.2',
    'rim 3.5',
    'roughness 0.005',
    'roughness 1.4',
  ]) {
    const r = compileBarocad(`render:\n  ${badRenderProp}\nbox b size=[10, 10, 10]`);
    assert.equal(r.ok, false, `expected render range error for "${badRenderProp}"`);
  }

  // 6. #5570: study duplicate name, unknown load kv key, same-face fix+load, and empty study block refusals
  const badStudies: readonly [string, RegExp][] = [
    [
      'box b size=[10,10,10]\nstudy s1:\n  fix bottom\n  load 100 on top\nstudy s1:\n  fix left\n  load 50 on right',
      /Duplicate study name "s1"/,
    ],
    [
      'box b size=[10,10,10]\nstudy s1:\n  fix bottom\n  load 100 on top direction=[0, 0, -1]',
      /Unknown option "direction" on study load/,
    ],
    [
      'box b size=[10,10,10]\nstudy s1:\n  fix top\n  load 100 on top',
      /cannot apply both fix and load on face "top"/,
    ],
    [
      'box b size=[10,10,10]\nstudy s1:\n  load 100 on top\n  fix top',
      /cannot apply both fix and load on face "top"/,
    ],
    [
      'box b size=[10,10,10]\nstudy empty_study:\n  material steel',
      /must declare at least one fix or load/,
    ],
  ];
  for (const [src, errRe] of badStudies) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `expected study refusal for:\n${src}`);
    if (!r.ok) {
      assert.match(r.errors.join(' | '), errRe);
    }
  }
});

test('Wave 1 mechanical elements (bearing, shaft, bevel_gear, worm_wheel, worm, bolt, nut, cam) emit native B-Rep solids and pass strict assembly stress test', () => {
  // 1. Standalone bearing ISO 608 revolved chamfered envelope volume & bounds
  const brgStandalone = compileBarocad('bearing brg code="608"');
  assert.equal(brgStandalone.ok, true, brgStandalone.ok ? '' : brgStandalone.errors.join('; '));
  if (brgStandalone.ok) {
    assert.equal(brgStandalone.evaluatedBodyCount, 1);
    const ev = brgStandalone.evalResult ?? evaluateDoc(brgStandalone.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // Unchamfered annulus: pi * (11^2 - 4^2) * 7 = 2309.07 mm^3; four r=0.3 corner fillets trim ~2.18 mm^3
      const rawAnnulus = Math.PI * (11 * 11 - 4 * 4) * 7;
      const v = ev.bodies[0].volume ?? 0;
      assert.ok(v > rawAnnulus - 5 && v < rawAnnulus, `expected chamfered 608 volume near ${rawAnnulus.toFixed(1)}, got ${v.toFixed(2)}`);
      const bb = ev.bodies[0].mesh.bounds;
      assert.ok(Math.abs(bb.max[0] - bb.min[0] - 22) < 1e-2);
      assert.ok(Math.abs(bb.max[2] - bb.min[2] - 7) < 1e-2);
    }
    for (const { key, brep } of partBreps(brgStandalone.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
  }

  // 2. Custom bearing + roller type + X axis + shifted shaft/bearing alignment
  const shaftBrg = compileBarocad([
    'shaft s steps=[[8, 18], [14, 12], [8, 18]] chamfer=0.5 at=[25, -15, 10] rot=[0, 0, 30]',
    'bearing brg1 code="608" shaft=s step=1 against=end',
    'bearing brg2 code="608" shaft=s step=3 against=start',
  ].join('\n'));
  assert.equal(shaftBrg.ok, true, shaftBrg.ok ? '' : shaftBrg.errors.join('; '));
  if (shaftBrg.ok) {
    assert.ok(shaftBrg.doc.nodes.some((n) => n.kind === 'shaft'));
    assert.equal(shaftBrg.doc.nodes.filter((n) => n.kind === 'bearing').length, 2);
    assert.equal(shaftBrg.doc.bearings?.rows.some((r) => r.id === '608'), true);
    assert.equal(shaftBrg.evaluatedBodyCount, 3);
    const ev = shaftBrg.evalResult ?? evaluateDoc(shaftBrg.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      for (const b of ev.bodies) {
        const cx = (b.mesh.bounds.min[0] + b.mesh.bounds.max[0]) / 2;
        const cy = (b.mesh.bounds.min[1] + b.mesh.bounds.max[1]) / 2;
        assert.ok(Math.abs(cx - 25) < 1e-2 && Math.abs(cy - -15) < 1e-2, `body ${b.key} misaligned: (${cx}, ${cy})`);
      }
    }
  }

  // 3. Individual native node checks + strict checkBrep + cache-hit cross-reference regression checks
  const individualCases: readonly [string, string, string][] = [
    ['bevel_gear_pa25', 'bevel_gear pinion teeth=14 mate_teeth=28 module=2 face=7 bore=6 pressure_angle=25', 'bevel-gear'],
    ['worm_pair_za', 'worm_wheel ww teeth=24 module=2 starts=1 d1=20 hand=right face=7 bore=8\nworm wm module=2 starts=1 length=36 wheel=ww form=ZA', 'worm'],
    ['bolt_hex_modelled', 'bolt b size="M6" length=16 head=hex modelled=true', 'bolt'],
    ['nut_hex_modelled', 'nut n size="M6" modelled=true', 'nut'],
    ['cam_poly345', 'cam c base_r=18 lift=6 h=8 profile=polynomial-345 bore=8', 'cam'],
    ['cam_mod_trap', 'cam c base_r=18 lift=6 h=8 profile=modified-trapezoid bore=8', 'cam'],
    ['cam_flat', 'cam c base_r=22 lift=6 h=8 profile=cycloidal bore=8 follower=flat', 'cam'],
  ];
  for (const [label, src, expectedKind] of individualCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.warnings.length, 0, `${label} warnings: ${res.warnings.join(' | ')}`);
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join(' | ')}`);
    assert.ok(
      res.doc.nodes.some((n) => n.kind === expectedKind),
      `${label}: expected native "${expectedKind}" node`,
    );
    for (const { key, brep } of partBreps(res.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
  }

  // 4. Flagship Right-Angle Reduction & Cam Drive Assembly stress test (all 8 primitives together)
  const flagshipSrc = [
    'param mod = 2',
    'param shaft_d = 8',
    'material steel base="#9ca3af" metalness=0.9 roughness=0.28',
    'material bronze base="#b87333" metalness=0.88 roughness=0.3',
    'shaft main_shaft steps=[[8, 18], [14, 16], [8, 18]] chamfer=0.5 material=steel at=[0, 0, 0]',
    'bearing brg_lo code="608" shaft=main_shaft step=1 against=end material=steel',
    'bearing brg_hi code="608" shaft=main_shaft step=3 against=start material=steel',
    'bevel_gear bg_drv teeth=18 mate_teeth=24 module=mod face=8 bore=shaft_d at=[80, 0, 0] material=steel',
    'bevel_gear bg_out teeth=24 mate_teeth=18 module=mod face=8 bore=shaft_d mate=bg_drv material=bronze',
    'worm_wheel ww teeth=24 module=mod starts=1 d1=20 hand=right face=7 bore=shaft_d at=[0, 90, 0] material=bronze',
    'worm wm module=mod starts=1 length=34 wheel=ww form=ZA material=steel',
    'cam lobe base_r=18 lift=6 h=8 profile=dwell bore=shaft_d at=[-60, 0, 0] material=steel',
    'bolt b_hex size="M6" length=20 head=hex at=[-60, 35, 0] material=steel',
    'bolt b_sock size="M6" length=20 head=socket at=[-40, 35, 0] material=steel',
    'bolt b_btn size="M6" length=20 head=button at=[-20, 35, 0] material=steel',
    'nut n_hex size="M6" at=[-60, 50, 0] material=steel',
  ].join('\n');
  const flagship = compileBarocad(flagshipSrc);
  assert.equal(flagship.ok, true, flagship.ok ? '' : flagship.errors.join('; '));
  if (flagship.ok) {
    assert.equal(flagship.warnings.length, 0, flagship.warnings.join(' | '));
    assert.equal(flagship.kernelErrors.length, 0, flagship.kernelErrors.join(' | '));
    assert.equal(flagship.evaluatedBodyCount, 12);
    const breps = partBreps(flagship.doc);
    assert.equal(breps.length, 12);
    for (const { key, brep } of breps) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `flagship strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    // Verify decompile -> recompile round-trip preserves all 12 valid bodies
    const decomp = decompileStudioDocToBarocad(flagship.doc);
    const rt = compileBarocad(decomp);
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
    if (rt.ok) {
      assert.equal(rt.evaluatedBodyCount, 12);
      assert.equal(rt.warnings.length, 0, rt.warnings.join(' | '));
      assert.equal(rt.kernelErrors.length, 0, rt.kernelErrors.join(' | '));
    }
  }

  // 5. Critic regression checks:
  // (a) Edge modifier (chamfer) on shaft-seated bearing resolves doc.bearings in slice evaluation
  const brgChamfer = compileBarocad([
    'shaft s steps=[[8, 18], [14, 12], [8, 18]]',
    'bearing brg code="608" shaft=s step=1 against=end',
    'chamfer brg d=0.2 edges=top',
  ].join('\n'));
  assert.equal(brgChamfer.ok, true, brgChamfer.ok ? '' : brgChamfer.errors.join('; '));
  if (brgChamfer.ok) {
    assert.equal(brgChamfer.evaluatedBodyCount, 2);
    for (const { key, brep } of partBreps(brgChamfer.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `chamfered bearing strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
  }

  // (b) Custom bearing rowId includes chamfer & 6-decimal precision (no overwrite across parts)
  const customCollision = compileBarocad([
    'part p1:',
    '  shaft s steps=[[10, 20], [16, 12]]',
    '  bearing brg od=30 id=10 w=10 chamfer=0.2 shaft=s step=1 against=end',
    'part p2:',
    '  shaft s steps=[[10, 20], [16, 12]]',
    '  bearing brg od=30 id=10 w=10 chamfer=2.0 shaft=s step=1 against=end',
    'part p3:',
    '  shaft s steps=[[10, 20], [16, 12]]',
    '  bearing brg od=30.001 id=10 w=10 chamfer=0.2 shaft=s step=1 against=end',
    'part p4:',
    '  shaft s steps=[[10, 20], [16, 12]]',
    '  bearing brg od=30.004 id=10 w=10 chamfer=0.2 shaft=s step=1 against=end',
    'place p1 as a at=[0, 0, 0]',
    'place p2 as b at=[50, 0, 0]',
    'place p3 as c at=[100, 0, 0]',
    'place p4 as d at=[150, 0, 0]',
  ].join('\n'));
  assert.equal(customCollision.ok, true, customCollision.ok ? '' : customCollision.errors.join('; '));
  if (customCollision.ok) {
    assert.equal(customCollision.doc.bearings?.rows.length, 4, 'expected 4 distinct custom bearing rows');
    const ev = customCollision.evalResult ?? evaluateDoc(customCollision.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const rootKindOf = (nodeIdx: number): string | undefined => {
        let cur = nodeIdx;
        while (cur >= 0) {
          const n = customCollision.doc.nodes[cur];
          if (!n) return undefined;
          if (n.kind === 'translate' || n.kind === 'rotate') {
            cur = n.parent.node;
            continue;
          }
          return n.kind;
        }
        return undefined;
      };
      const brgBodies = ev.bodies.filter((b) => rootKindOf(b.ref?.node ?? -1) === 'bearing');
      assert.equal(brgBodies.length, 4);
      // p1 chamfer=0.2 must have noticeably larger volume than p2 chamfer=2.0
      assert.ok((brgBodies[0].volume ?? 0) - (brgBodies[1].volume ?? 0) > 50, 'chamfer=0.2 and chamfer=2.0 rows collided');
      // p4 od=30.004 must have larger volume than p3 od=30.001
      assert.ok((brgBodies[3].volume ?? 0) > (brgBodies[2].volume ?? 0), 'sub-0.01 mm OD bearing rows collided');
    }
  }

  // (c) Custom bearing decompile round-trip preserves chamfer & exact volume
  const customRtSrc = [
    'shaft s steps=[[10, 20], [16, 12]]',
    'bearing brg od=30 id=10 w=10 chamfer=2 shaft=s step=1 against=end',
  ].join('\n');
  const customOrig = compileBarocad(customRtSrc);
  assert.equal(customOrig.ok, true, customOrig.ok ? '' : customOrig.errors.join('; '));
  if (customOrig.ok) {
    const decomp = decompileStudioDocToBarocad(customOrig.doc);
    assert.match(decomp, /chamfer=2\b/);
    const recompiled = compileBarocad(decomp);
    assert.equal(recompiled.ok, true, recompiled.ok ? '' : recompiled.errors.join('; '));
    if (recompiled.ok && customOrig.evalResult?.ok && recompiled.evalResult?.ok) {
      const v0 = customOrig.evalResult.bodies[1].volume ?? 0;
      const v1 = recompiled.evalResult.bodies[1].volume ?? 0;
      assert.ok(Math.abs(v0 - v1) < 1e-3, `custom bearing round-trip volume drift: ${v0} vs ${v1}`);
    }
  }

  // (d) Nested comma expressions inside shaft steps (splitTopLevelCommas)
  const exprShaft = compileBarocad('shaft s steps=[[min(10, 12), 20], [16, 15]]');
  assert.equal(exprShaft.ok, true, exprShaft.ok ? '' : exprShaft.errors.join('; '));
  if (exprShaft.ok) {
    assert.equal(exprShaft.evaluatedBodyCount, 1);
  }
});

test('Wave 4 flex_pipe: arc-length-preserving 3D Hermite solver, solid/hollow swept B-Rep, part anchors, joint sweep, and warm/cold LRU parity', () => {
  // 1. Solid & hollow swept B-Rep tubes + part-bound metadata + exact volume pi*(R^2 - r^2)*L
  const solidSrc = 'flex_pipe c1 from=[0,0,0] to=[80,0,20] r=3 length=115';
  const hollowSrc = 'flex_pipe c2 from=[0,0,0] to=[80,0,0] r=3 wall=0.8 length=110 sag=10 min_bend_r=8';
  const armSrc = [
    'material cable_mat base="#1e293b" metalness=0.1 roughness=0.65',
    'box elbow size=[20, 20, 20] at=[0, 0, 0]',
    'box wrist size=[16, 16, 16] at=[80, 0, 40]',
    'flex_pipe harness from=elbow[10, 0, 10] to=wrist[72, 0, 48] r=3 wall=0.8 length=110 sag=6 dir_from=[0, 0, 1] dir_to=[0, 0, -1] min_bend_r=6 material=cable_mat',
  ].join('\n');

  for (const [label, src, expectedLen] of [
    ['solid', solidSrc, 115],
    ['hollow_sag', hollowSrc, 110],
    ['robot_arm', armSrc, 110],
  ] as const) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.warnings.length, 0, `${label} warnings: ${res.warnings.join(' | ')}`);
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join(' | ')}`);
    assert.equal(res.flexPipes.length, 1);
    const fp = res.flexPipes[0];
    assert.ok(Math.abs(fp.resolvedArcLength - expectedLen) < 0.05, `${label} arcLen ${fp.resolvedArcLength} vs ${expectedLen}`);
    for (const { key, brep } of partBreps(res.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const ev = res.evalResult;
    assert.ok(ev?.ok);
    if (ev?.ok) {
      const tubeBody = ev.bodies[ev.bodies.length - 1];
      const innerR = fp.wall ? fp.r - fp.wall : 0;
      const expectedVol = Math.PI * (fp.r * fp.r - innerR * innerR) * fp.resolvedArcLength;
      const relErr = Math.abs((tubeBody.volume ?? 0) - expectedVol) / expectedVol;
      assert.ok(relErr < 0.01, `${label} volume relErr=${relErr}`);
    }
    if (label === 'robot_arm') {
      assert.equal(fp.partA, 'elbow');
      assert.equal(fp.partB, 'wrist');
      assert.deepEqual(fp.anchorA, [10, 0, 10]);
      assert.deepEqual(fp.anchorB, [72, 0, 48]);
      assert.equal(fp.wall, 0.8);
      assert.equal(fp.sag, 6);
      assert.equal(fp.minBendR, 6);
    }
  }

  // 2. Kinematic pose sweep (0 -> 30 -> 60 deg): exact arc-length preservation (< 0.05 mm)
  const cableLen = 140;
  for (const deg of [0, 30, 60]) {
    const rad = (deg * Math.PI) / 180;
    const to: [number, number, number] = [60 + 50 * Math.cos(rad), 0, 50 * Math.sin(rad)];
    const dirTo: [number, number, number] = [Math.sin(rad), 0, -Math.cos(rad)];
    const solved = solveFlexPipeCenterline({ from: [0, 0, 0], to, dirFrom: [0, 0, 1], dirTo, length: cableLen });
    assert.ok(Math.abs(solved.arcLengthMm - cableLen) < 0.05, `sweep ${deg}deg arc drift: ${solved.arcLengthMm} vs ${cableLen}`);
    assert.ok(solved.minBendRadiusMm > 5, `sweep ${deg}deg unexpected kink minBendR=${solved.minBendRadiusMm}`);
    assert.equal(solved.points.length, 24);
    assert.equal(solved.tangents.length, 24);
  }

  // 3. Warm/cold LRU cache parity across twin placed part containing flex_pipe
  const twinFlex = compileBarocad([
    'part jump:',
    '  flex_pipe wire from=[0,0,0] to=[60,0,0] r=2.5 wall=0.6 length=85 sag=4',
    'place jump as j1 at=[0, 0, 0]',
    'place jump as j2 at=[0, 40, 0]',
  ].join('\n'));
  assert.equal(twinFlex.ok, true, twinFlex.ok ? '' : twinFlex.errors.join('; '));
  if (twinFlex.ok && twinFlex.evalResult?.ok) {
    assert.equal(twinFlex.evaluatedBodyCount, 2);
    assert.equal(twinFlex.flexPipes.length, 2);
    const vA = twinFlex.evalResult.bodies[0].volume ?? 0;
    const vB = twinFlex.evalResult.bodies[1].volume ?? 0;
    assert.ok(vA > 0 && Math.abs(vA - vB) < 1e-3, `twin flex_pipe LRU mismatch: ${vA} vs ${vB}`);
  }

  // 4. Critic regression checks:
  // (a) 180-degree collinear hairpin / cusp reversal reports minBendRadiusMm === 0 (never Infinity)
  const hairpin = solveFlexPipeCenterline({
    from: [0, 0, 0],
    to: [100, 0, 0],
    dirFrom: [-1, 0, 0],
    dirTo: [1, 0, 0],
    length: 160,
  });
  assert.equal(hairpin.minBendRadiusMm, 0, `expected 0 for 180-deg hairpin reversal, got ${hairpin.minBendRadiusMm}`);

  // (b) place + rot + repeat + transform update flexPipes world anchors, rotated dirs, prefixed partA/partB, and terminal nodeIndex
  const placedFlex = compileBarocad([
    'part arm:',
    '  box a size=[10,10,10] at=[0,0,0]',
    '  box b size=[10,10,10] at=[60,0,0]',
    '  flex_pipe cable from=a[5,0,0] to=b[55,0,0] r=2.5 length=80 dir_from=[0,0,1] dir_to=[0,0,-1]',
    'place arm as j2 at=[0, 40, 0] rot=[0, 0, 90]',
    'repeat 2 linear step=[0, 100, 0]:',
    '  place arm as rep',
    'flex_pipe free from=[0,0,0] to=[60,0,0] r=2.5 length=80 dir_from=[0,1,0] dir_to=[0,-1,0]',
    'transform free at=[50, 20, 10] rot=[0, 0, 90]',
  ].join('\n'));
  assert.equal(placedFlex.ok, true, placedFlex.ok ? '' : placedFlex.errors.join('; '));
  if (placedFlex.ok) {
    const byId = new Map(placedFlex.flexPipes.map((fp) => [fp.id, fp]));
    const j2 = byId.get('j2.cable')!;
    assert.ok(j2, 'missing j2.cable');
    assert.equal(j2.partA, 'j2.a');
    assert.equal(j2.partB, 'j2.b');
    // (5,0,0) rotZ(90) + (0,40,0) = (0,45,0); (55,0,0) rotZ(90) + (0,40,0) = (0,95,0)
    assert.ok(Math.hypot(j2.anchorA[0] - 0, j2.anchorA[1] - 45, j2.anchorA[2] - 0) < 1e-4, `bad j2.anchorA: ${j2.anchorA}`);
    assert.ok(Math.hypot(j2.anchorB[0] - 0, j2.anchorB[1] - 95, j2.anchorB[2] - 0) < 1e-4, `bad j2.anchorB: ${j2.anchorB}`);
    assert.notEqual(placedFlex.doc.nodes[j2.nodeIndex]?.kind, 'sweep-curve', 'j2.nodeIndex must point to terminal wrapper node');

    const rep2 = byId.get('rep_2.cable')!;
    assert.ok(rep2, 'missing rep_2.cable');
    assert.equal(rep2.partA, 'rep_2.a');
    assert.equal(rep2.partB, 'rep_2.b');
    assert.ok(Math.hypot(rep2.anchorA[0] - 5, rep2.anchorA[1] - 100, rep2.anchorA[2] - 0) < 1e-4, `bad rep2.anchorA: ${rep2.anchorA}`);

    const freeFp = byId.get('free')!;
    assert.ok(freeFp, 'missing free');
    // (0,0,0) rotZ(90)+(50,20,10)=(50,20,10); (60,0,0) rotZ(90)+(50,20,10)=(50,80,10); dirFrom [0,1,0]->[-1,0,0], dirTo [0,-1,0]->[1,0,0]
    assert.ok(Math.hypot(freeFp.anchorA[0] - 50, freeFp.anchorA[1] - 20, freeFp.anchorA[2] - 10) < 1e-4);
    assert.ok(Math.hypot(freeFp.anchorB[0] - 50, freeFp.anchorB[1] - 80, freeFp.anchorB[2] - 10) < 1e-4);
    assert.ok(Math.hypot(freeFp.dirFrom[0] - -1, freeFp.dirFrom[1] - 0, freeFp.dirFrom[2] - 0) < 1e-4, `bad free.dirFrom: ${freeFp.dirFrom}`);
    assert.ok(Math.hypot(freeFp.dirTo[0] - 1, freeFp.dirTo[1] - 0, freeFp.dirTo[2] - 0) < 1e-4, `bad free.dirTo: ${freeFp.dirTo}`);
    assert.notEqual(placedFlex.doc.nodes[freeFp.nodeIndex]?.kind, 'sweep-curve', 'free.nodeIndex must point to terminal wrapper node');
  }
});

test('#5625: flex_pipe decompiler round-trip preserves anchors, sag, dirs, min_bend_r, part bindings, and prompt notation', () => {
  const src = [
    'material cable_mat base="#1f2937" metalness=0.05 roughness=0.78',
    'flex_pipe harness from=elbow[10, 0, 10] to=wrist[72, 0, 48] r=3 wall=0.8 length=110 sag=6 dir_from=[0, 0, 1] dir_to=[0, 0, -1] min_bend_r=6 material=cable_mat',
    'flex_pipe angled from=[0, 0, 0] to=[80, 0, 20] r=3 length=115 dir_from=[0, 1, 0] dir_to=[1, 0, 0] min_bend_r=4',
    'part p_wrap:',
    '  flex_pipe wire from=a[5, 0, 0] to=b[65, 0, 0] r=2.5 wall=0.6 length=90 sag=4 dir_from=[0, 1, 0] dir_to=[0, -1, 0]',
    'place p_wrap as inst_1 at=[10, 20, 5] rot=[0, 0, 90]',
  ].join('\n');
  const c1 = compileBarocad(src);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('\n'));
  const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const d1 = decompileStudioDocToBarocad(c1.doc);
  assert.match(d1, /flex_pipe\s+harness\s+from=elbow\[10,\s*0,\s*10\]\s+to=wrist\[72,\s*0,\s*48\]/);
  assert.match(d1, /wall=0\.8/);
  assert.match(d1, /length=110/);
  assert.match(d1, /sag=6/);
  assert.match(d1, /min_bend_r=6/);
  // Default dir_from=[0,0,1] / dir_to=[0,0,-1] omitted cleanly; non-default dirs preserved verbatim
  assert.match(d1, /flex_pipe\s+angled\s+from=\[0,\s*0,\s*0\]\s+to=\[80,\s*0,\s*20\].*dir_from=\[0,\s*1,\s*0\].*dir_to=\[1,\s*0,\s*0\]/);
  // Wrapped/rotated instance anchors & dirs transformed to world space without duplicate trailing transform
  // (dir_to=[1,0,0] is the exact default -dir_from so it is omitted cleanly and recovered on recompile)
  assert.match(d1, /from=inst_1\.a\[10,\s*25,\s*5\]\s+to=inst_1\.b\[10,\s*85,\s*5\].*dir_from=\[-1,\s*0,\s*0\]/);

  const c2 = compileBarocad(d1);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('\n'));
  assert.equal(c2.warnings.length, 0, `unexpected warnings: ${c2.warnings.join('; ')}`);
  assert.equal(c2.flexPipes.length, 3);
  const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const relErr = Math.abs(vol1 - vol2) / Math.max(1e-6, vol1);
  assert.ok(relErr < 1e-4, `flex_pipe round-trip volume mismatch: ${vol1} vs ${vol2} (relErr=${relErr})`);

  // Explicit options.flexPipes path works even on a JSON-cloned StudioDoc without WeakMap entry
  const clonedDoc = JSON.parse(JSON.stringify(c1.doc));
  const dCloned = decompileStudioDocToBarocad(clonedDoc, { flexPipes: c1.flexPipes });
  assert.equal(dCloned, d1);

  // Prompt uses unambiguous anchor notation and stays within char/line-width budgets
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('from=partA[x,y,z]|[x,y,z] to=partB[x,y,z]|[x,y,z]'));
  assert.ok(!BAROCAD_SYSTEM_PROMPT.includes('from=[pA][x,y,z]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000);
});

test('#5616: bolt round-trip preserves extrude.from sign (-length/2) and socket-head hex hole geometry', () => {
  const cases: readonly [string, string][] = [
    ['bolt_m6_hex', 'bolt b1 size="M6" length=25 head=hex'],
    ['bolt_m8_socket', 'bolt b2 size="M8" length=25 head=socket'],
    ['bolt_m6_button', 'bolt b3 size="M6" length=20 head=button'],
    ['bolt_m6_hex_axis_x', 'bolt b4 size="M6" length=25 head=hex axis=x'],
  ];

  for (const [name, src] of cases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${name} compile failed: ${c1.ok ? '' : c1.errors.join('\n')}`);
    const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const d1 = decompileStudioDocToBarocad(c1.doc);
    if (name === 'bolt_m6_hex') {
      assert.match(d1, /^bolt b1 size="M6" length=25 head=hex$/m, `expected native bolt line in:\n${d1}`);
    }
    if (name === 'bolt_m8_socket') {
      assert.match(d1, /^bolt b2 size="M8" length=25 head=socket$/m, `expected native socket bolt line in:\n${d1}`);
    }
    if (name === 'bolt_m6_button') {
      assert.match(d1, /^bolt b3 size="M6" length=20 head=button$/m, `expected native button bolt line in:\n${d1}`);
    }
    if (name === 'bolt_m6_hex_axis_x') {
      assert.match(d1, /^bolt b4 size="M6" length=25 head=hex rot=\[0, 90, 0\]$/m, `expected rotated native bolt line in:\n${d1}`);
    }
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true, `${name} recompile failed:\n${d1}\nerr: ${c2.ok ? '' : c2.errors.join('\n')}`);
    const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const relErr = Math.abs(vol1 - vol2) / Math.max(1e-6, vol1);
    assert.ok(relErr < 1e-4, `${name} round-trip relErr=${relErr} (vol1=${vol1.toFixed(3)}, vol2=${vol2.toFixed(3)})\n${d1}`);
  }

  // Critic follow-up (#5616): tryDetectStrutExtrude preserves extNode.from (-10, height 10) on xy/xz/yz hollow tubes
  const planeCases: readonly [string, { origin: [number, number, number]; normal: [number, number, number]; xAxis: [number, number, number] }][] = [
    ['xy', { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }],
    ['xz', { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }],
    ['yz', { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }],
  ];
  for (const [label, plane] of planeCases) {
    const rawDoc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      outputs: { b0: { node: 1, side: 'solid' } },
      nodes: [
        {
          kind: 'sketch',
          profile: 'circle',
          center: [0, 0],
          radius: 8,
          holes: [[{ kind: 'arc', start: [5, 0], center: [0, 0], direction: 'ccw' }]],
          plane,
        },
        { kind: 'extrude', sketch: 0, height: 10, from: -10 },
      ],
    } as any;
    const ev1 = evaluateDoc(rawDoc, 1, 8, false);
    assert.equal(ev1.ok, true);
    const b1 = ev1.bodies[0].mesh.bounds;
    const dTube = decompileStudioDocToBarocad(rawDoc);
    const cTube = compileBarocad(dTube);
    assert.equal(cTube.ok, true, `${label} hollow tube recompile failed:\n${dTube}\n${cTube.ok ? '' : cTube.errors.join('\n')}`);
    const b2 = cTube.evalResult!.bodies[0].mesh.bounds;
    const bbDiff = Math.max(
      ...([0, 1, 2].flatMap((k) => [Math.abs(b1.min[k] - b2.min[k]), Math.abs(b1.max[k] - b2.max[k])])),
    );
    assert.ok(bbDiff < 1e-4, `${label} hollow tube from=-10 bbDiff=${bbDiff} (b1=${JSON.stringify(b1)}, b2=${JSON.stringify(b2)})\n${dTube}`);
  }
});

test('native bolt/nut (all 3 heads × modelled helical), standalone worm (ZA/ZI), and non-Z wrapped bearing/bevel/worm alignment round-trip cleanly', () => {
  // 1. Native bolt (hex, socket, button) × modelled=true/false across boundary sizes (M3, M6, M12, M20) + rotated
  const boltCases: readonly [string, string][] = [
    ['M3_socket_helix', 'bolt b size="M3" length=8 head=socket modelled=true'],
    ['M6_socket_helix_rot', 'bolt b size="M6" length=16 head=socket modelled=true rot=[0, 0, 30] at=[5, -4, 10]'],
    ['M6_button_helix', 'bolt b size="M6" length=14 head=button modelled=true'],
    ['M12_button_helix_x', 'bolt b size="M12" length=24 head=button modelled=true axis=x'],
    ['M20_socket_helix', 'bolt b size="M20" length=35 head=socket modelled=true'],
    ['M20_hex_smooth', 'bolt b size="M20" length=35 head=hex modelled=false'],
    ['M6_nut_helix_rot', 'nut n size="M6" modelled=true rot=[0, 0, 15] at=[3, 2, 5]'],
  ];
  for (const [label, src] of boltCases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label}: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.warnings.length, 0, `${label} warnings: ${c1.warnings.join(' | ')}`);
    const expectedKind = label.includes('nut') ? 'nut' : 'bolt';
    assert.ok(c1.doc.nodes.some((n) => n.kind === expectedKind), `${label}: expected native ${expectedKind} node`);
    const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(vol1 > 0, `${label}: positive volume`);
    for (const { key, brep } of partBreps(c1.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const d1 = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true, `${label} recompile failed:\n${d1}\n${c2.ok ? '' : c2.errors.join('; ')}`);
    if (!c2.ok) continue;
    const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    const relErr = Math.abs(vol1 - vol2) / Math.max(1e-6, vol1);
    assert.ok(relErr < 1e-5, `${label} round-trip relErr=${relErr} (${vol1} vs ${vol2})\n${d1}`);
  }

  // 2. Standalone worm (ZA & ZI, left-hand, bored, off-origin tilted) round-trips cleanly
  for (const [label, src] of [
    ['standalone_worm_za', 'worm wm module=2 starts=1 d1=20 length=32 form=ZA bore=6 at=[10, -5, 4]'],
    ['standalone_worm_zi_left', 'worm wm module=2 starts=2 d1=24 length=36 form=ZI hand=left bore=6 axis=x'],
  ] as const) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label}: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.ok(c1.doc.nodes.some((n) => n.kind === 'worm' && !n.mesh), `${label}: expected standalone worm node`);
    const vol1 = c1.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    for (const { key, brep } of partBreps(c1.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const d1 = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true, `${label} recompile failed:\n${d1}\n${c2.ok ? '' : c2.errors.join('; ')}`);
    if (!c2.ok) continue;
    const vol2 = c2.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
    assert.ok(Math.abs(vol1 - vol2) / Math.max(1e-6, vol1) < 1e-5, `${label} round-trip mismatch`);
  }

  // 3. Wrapped non-Z shaft->bearing, bevel_gear->mate, and worm_wheel->worm align identically in world space
  const wrappedSrc = [
    'shaft s steps=[[8, 18], [14, 12], [8, 18]] axis=x at=[25, -10, 15]',
    'bearing brg code="608" shaft=s step=1 against=end',
    'bevel_gear bg1 teeth=18 mate_teeth=24 module=2 face=7 bore=6 axis=x at=[-20, 30, 12]',
    'bevel_gear bg2 teeth=24 mate_teeth=18 module=2 face=7 bore=6 mate=bg1',
    'worm_wheel ww teeth=24 module=2 starts=1 d1=20 hand=right face=7 bore=8 axis=x at=[0, -40, 20]',
    'worm wm module=2 starts=1 length=34 wheel=ww form=ZA',
  ].join('\n');
  const wrapped = compileBarocad(wrappedSrc);
  assert.equal(wrapped.ok, true, `wrapped: ${wrapped.ok ? '' : wrapped.errors.join('; ')}`);
  if (!wrapped.ok) return;
  assert.equal(wrapped.warnings.length, 0, `wrapped warnings: ${wrapped.warnings.join(' | ')}`);
  assert.equal(wrapped.kernelErrors.length, 0, `wrapped kernelErrors: ${wrapped.kernelErrors.join(' | ')}`);
  const brgBody = wrapped.evalResult!.bodies.find((b) => {
    const n = b.ref ? wrapped.doc.nodes[b.ref.node] : undefined;
    return n?.kind === 'bearing';
  });
  assert.ok(brgBody, 'bearing body must exist');
  // Shaft axis is +X through (25, -10, 15) with totalLen=48, step1=[0..18] -> local [-24..-6], bearing 608 width=7 against end -> [-13..-6] -> world X=[12..19]
  assert.ok(Math.abs(brgBody.mesh.bounds.min[0] - 12) < 1e-3 && Math.abs(brgBody.mesh.bounds.max[0] - 19) < 1e-3, `bearing X bounds [${brgBody.mesh.bounds.min[0]}, ${brgBody.mesh.bounds.max[0]}]`);
  assert.ok(Math.abs((brgBody.mesh.bounds.min[1] + brgBody.mesh.bounds.max[1]) / 2 - (-10)) < 1e-3, 'bearing Y center');
  assert.ok(Math.abs((brgBody.mesh.bounds.min[2] + brgBody.mesh.bounds.max[2]) / 2 - 15) < 1e-3, 'bearing Z center');
  for (const { key, brep } of partBreps(wrapped.doc)) {
    const rep = checkBrep(brep, { strict: true });
    assert.equal(rep.valid, true, `wrapped strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
  }
  assert.equal(wrapped.evalResult!.bodies.length, 6, `expected 6 bodies, got ${wrapped.evalResult!.bodies.length}`);
});

test('auto mandrel-bend corner filleting (bend_r) rounds 3D pipe headers and charge pipes with strict B-Rep and exact round-trip', () => {
  // 1. Default auto bend_r (outerR * 2.2 = 13.2 mm) on a 3D 90-deg hollow exhaust header
  const headerSrc = 'pipe header path=[[0, 0, 0], [50, 0, 0], [50, 45, 0], [50, 45, 40]] r=6 wall=1.5';
  const headerRes = compileBarocad(headerSrc);
  assert.equal(headerRes.ok, true, headerRes.ok ? '' : headerRes.errors.join('; '));
  if (!headerRes.ok) return;
  assert.equal(headerRes.warnings.length, 0, headerRes.warnings.join(' | '));
  assert.equal(headerRes.kernelErrors.length, 0, headerRes.kernelErrors.join(' | '));
  for (const { key, brep } of partBreps(headerRes.doc)) {
    const rep = checkBrep(brep, { strict: true });
    assert.equal(rep.valid, true, `header strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
  }
  const headerBody = headerRes.evalResult!.bodies[0];
  const headerTopo = countNonManifoldMeshEdges(headerBody.mesh.indices, headerBody.mesh.positions);
  assert.equal(headerTopo.boundaryEdges, 0);
  assert.equal(headerTopo.nonManifoldEdges, 0);
  const autoR = 6 * 2.2;
  const headerLen = (50 - autoR) + (45 - 2 * autoR) + (40 - autoR) + 2 * (autoR * Math.PI / 2);
  const expectedHeaderVol = Math.PI * (6 * 6 - 4.5 * 4.5) * headerLen;
  assert.ok(
    Math.abs((headerBody.volume ?? 0) - expectedHeaderVol) / expectedHeaderVol < 2e-3,
    `header volume ${headerBody.volume} vs expected ${expectedHeaderVol}`,
  );
  const headerRt = verifyBarocadScript(headerSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(headerRt.ok, true, headerRt.errors.join('; '));
  assert.ok((headerRt.roundTripVolRelErr ?? 1) < 1e-6, `header round-trip relErr=${headerRt.roundTripVolRelErr}`);

  // 2. Explicit bend_r=20 on 60-deg + 120-deg (2 sub-arcs) 3D turbo charge pipe (and tilted off-origin 3D pipe)
  const charge60 = 60;
  const chargeSrc = `pipe charge_pipe path=[[0, 0, 0], [80, 0, 0], [${80 + charge60 * Math.cos(Math.PI / 3)}, ${charge60 * Math.sin(Math.PI / 3)}, 0], [${80 + charge60 * Math.cos(Math.PI / 3) - 60}, ${charge60 * Math.sin(Math.PI / 3)}, 0]] r=5 wall=1.2 bend_r=20`;
  const chargeRes = compileBarocad(chargeSrc);
  assert.equal(chargeRes.ok, true, chargeRes.ok ? '' : chargeRes.errors.join('; '));
  if (!chargeRes.ok) return;
  for (const { key, brep } of partBreps(chargeRes.doc)) {
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `charge_pipe strict failed on ${key}`);
  }
  const s60 = 20 * Math.tan(Math.PI / 6);
  // Corner 2 is a 120-deg turn on 60 mm legs: raw setback 20*tan(60 deg) = 34.64 > 0.45*60 = 27, so it clamps to 27 (effR = 15.59)
  const s120 = Math.min(20 * Math.tan(Math.PI / 3), 0.45 * 60);
  const effR120 = s120 / Math.tan(Math.PI / 3);
  const expectedChargeLen = (80 - s60) + (60 - s60 - s120) + (60 - s120) + 20 * (Math.PI / 3) + effR120 * ((2 * Math.PI) / 3);
  const expectedChargeVol = Math.PI * (5 * 5 - 3.8 * 3.8) * expectedChargeLen;
  const chargeVol = chargeRes.evalResult!.bodies[0].volume ?? 0;
  assert.ok(
    Math.abs(chargeVol - expectedChargeVol) / expectedChargeVol < 3e-3,
    `charge_pipe volume ${chargeVol} vs expected ${expectedChargeVol}`,
  );
  assert.match(decompileStudioDocToBarocad(chargeRes.doc), /\bbend_r=20\b/);
  const chargeRt = verifyBarocadScript(chargeSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(chargeRt.ok, true, chargeRt.errors.join('; '));
  assert.ok((chargeRt.roundTripVolRelErr ?? 1) < 1e-5, `charge_pipe round-trip relErr=${chargeRt.roundTripVolRelErr}`);

  const tiltedSrc = 'pipe tilted_header path=[[10, -5, 8], [60, 15, 28], [85, 65, 58], [45, 90, 95]] r=4 wall=1';
  const tiltedRt = verifyBarocadScript(tiltedSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(tiltedRt.ok, true, tiltedRt.errors.join('; '));
  assert.ok((tiltedRt.roundTripVolRelErr ?? 1) < 1e-5, `tilted_header round-trip relErr=${tiltedRt.roundTripVolRelErr}`);

  // 3. Heterogeneous clamped per-corner radii [6.75, 6.75, 11] / [6.75, 6.75, 15] on hollow & solid pipes
  for (const [label, src, targetR, wall] of [
    ['clamped_hollow_auto', 'pipe p path=[[0, 0, 0], [15, 0, 0], [15, 15, 0], [75, 15, 0], [75, 75, 0]] r=5 wall=1', 11, 1],
    ['clamped_solid_auto', 'pipe p path=[[0, 0, 0], [15, 0, 0], [15, 15, 0], [75, 15, 0], [75, 75, 0]] r=5', 11, 0],
    ['clamped_hollow_explicit', 'pipe p path=[[0, 0, 0], [15, 0, 0], [15, 15, 0], [75, 15, 0], [75, 75, 0]] r=5 wall=1 bend_r=15', 15, 1],
  ] as const) {
    const res = compileBarocad(src);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    for (const { key, brep } of partBreps(res.doc)) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `${label} strict failed on ${key}: ${rep.issues.join('; ')}`);
    }
    const rShort = 0.45 * 15; // 6.75 mm
    const len =
      (15 - rShort) +
      (15 - 2 * rShort) +
      (60 - rShort - targetR) +
      (60 - targetR) +
      (2 * rShort + targetR) * (Math.PI / 2);
    const innerR = wall > 0 ? 5 - wall : 0;
    const expectedVol = Math.PI * (5 * 5 - innerR * innerR) * len;
    const actualVol = res.evalResult!.bodies[0].volume ?? 0;
    assert.ok(
      Math.abs(actualVol - expectedVol) / expectedVol < 2e-3,
      `${label} volume ${actualVol} vs expected ${expectedVol}`,
    );
    const decomp = decompileStudioDocToBarocad(res.doc);
    assert.match(decomp, new RegExp(`bend_r=${targetR}\\b`), `${label} decompile missing bend_r=${targetR}:\n${decomp}`);
    const rt = verifyBarocadScript(src, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-6, `${label} round-trip relErr=${rt.roundTripVolRelErr}`);
  }

  // 4. Collinear 3-point pipe (dot > 0.9995) stays straight degree-1 polyline
  const collinearSrc = 'pipe straight3 path=[[0, 0, 0], [20, 0, 0], [50, 0.5, 0]] r=4 wall=1';
  const colRes = compileBarocad(collinearSrc);
  assert.equal(colRes.ok, true, colRes.ok ? '' : colRes.errors.join('; '));
  if (!colRes.ok) return;
  const colSweep = colRes.doc.nodes.find((n) => n.kind === 'sweep-curve');
  assert.ok(colSweep && colSweep.kind === 'sweep-curve' && colSweep.path.degree === 1, 'collinear pipe must stay degree-1');
  const colLen = 20 + Math.hypot(30, 0.5);
  const expectedColVol = Math.PI * (16 - 9) * colLen;
  assert.ok(
    Math.abs((colRes.evalResult!.bodies[0].volume ?? 0) - expectedColVol) / expectedColVol < 1e-2,
    `collinear pipe volume ${colRes.evalResult!.bodies[0].volume} vs expected ${expectedColVol}`,
  );
  const colExactRes = compileBarocad('pipe exact_straight path=[[0, 0, 0], [20, 0, 0], [50, 0, 0]] r=4 wall=1');
  assert.equal(colExactRes.ok, true, colExactRes.ok ? '' : colExactRes.errors.join('; '));
  if (!colExactRes.ok) return;
  const expectedExactColVol = Math.PI * (16 - 9) * 50;
  assert.ok(
    Math.abs((colExactRes.evalResult!.bodies[0].volume ?? 0) - expectedExactColVol) / expectedExactColVol < 2e-3,
    `exact collinear pipe volume ${colExactRes.evalResult!.bodies[0].volume} vs expected ${expectedExactColVol}`,
  );

  // 5. Closed-loop 3D rectangular pipe with auto bend_r
  const closedSrc = 'pipe loop_p path=[[0, 0, 0], [50, 0, 0], [50, 50, 0], [0, 50, 0], [0, 0, 0]] r=4 wall=1';
  const closedRes = compileBarocad(closedSrc);
  assert.equal(closedRes.ok, true, closedRes.ok ? '' : closedRes.errors.join('; '));
  if (!closedRes.ok) return;
  for (const { key, brep } of partBreps(closedRes.doc)) {
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `closed loop strict failed on ${key}`);
  }
  const closedRt = verifyBarocadScript(closedSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(closedRt.ok, true, closedRt.errors.join('; '));
  assert.ok((closedRt.roundTripVolRelErr ?? 1) < 1e-6, `closed loop round-trip relErr=${closedRt.roundTripVolRelErr}`);

  // 6. Redundant collinear interior and closed-loop wrap waypoints must collapse BEFORE setback clamping (0.00e+0 round-trip)
  const collinearClampSrc = 'pipe cp path=[[0,0,0],[100,0,0],[100,20,0],[100,40,0],[180,40,0],[180,140,0]] r=5 wall=1 bend_r=30';
  const cpRes = compileBarocad(collinearClampSrc);
  assert.equal(cpRes.ok, true, cpRes.ok ? '' : cpRes.errors.join('; '));
  if (!cpRes.ok) return;
  for (const { key, brep } of partBreps(cpRes.doc)) {
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `collinearClamp strict failed on ${key}`);
  }
  // Effective radii after collapsing [100,20,0]: segLens=[100,40,80,100] -> [18, 18, 30]
  const cpLen = (100 - 18) + (40 - 36) + (80 - 18 - 30) + (100 - 30) + (18 + 18 + 30) * (Math.PI / 2);
  const expectedCpVol = Math.PI * (25 - 16) * cpLen;
  const cpVol = cpRes.evalResult!.bodies[0].volume ?? 0;
  assert.ok(
    Math.abs(cpVol - expectedCpVol) / expectedCpVol < 2e-3,
    `collinearClamp volume ${cpVol} vs expected ${expectedCpVol}`,
  );
  const cpRt = verifyBarocadScript(collinearClampSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(cpRt.ok, true, cpRt.errors.join('; '));
  assert.equal(cpRt.roundTripVolRelErr, 0, `collinearClamp round-trip relErr=${cpRt.roundTripVolRelErr}`);

  const closedWrapSrc = 'pipe cwrap path=[[50,0,0],[100,0,0],[100,40,0],[0,40,0],[0,0,0],[50,0,0]] r=5 wall=1 bend_r=30';
  const cwrapRt = verifyBarocadScript(closedWrapSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(cwrapRt.ok, true, cwrapRt.errors.join('; '));
  assert.ok((cwrapRt.roundTripVolRelErr ?? 1) < 1e-12, `closedWrap round-trip relErr=${cwrapRt.roundTripVolRelErr}`);

  // Multi-90° hollow 3D pipe with tight bend_r (#5689): watertight mesh + exact annular volume + exact round-trip
  for (const br of [20.5, 21, 22, 24, 26, 28, 30]) {
    const src = `pipe boost_pipe path=[[92, -212, 299], [92, -212, 427], [295, -212, 427], [295, 165, 427], [295, 165, 311], [219, 165, 311]] r=20 wall=2.0 bend_r=${br}`;
    const rep = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `boost_pipe bend_r=${br} failed: ${rep.errors.join('; ')}`);
    const arcLen = (128 - br) + (203 - 2 * br) + (377 - 2 * br) + (116 - 2 * br) + (76 - br) + 4 * (br * Math.PI / 2);
    const exactVol = Math.PI * (20 * 20 - 18 * 18) * arcLen;
    assert.ok(
      Math.abs((rep.totalVolumeMm3 ?? 0) - exactVol) / exactVol < 1e-5,
      `boost_pipe bend_r=${br} volume ${rep.totalVolumeMm3} vs exact ${exactVol}`,
    );
    assert.ok((rep.roundTripVolRelErr ?? 1) <= 1e-12, `boost_pipe bend_r=${br} rtErr=${rep.roundTripVolRelErr}`);
  }
  for (const [label, src] of [
    ['oblique_3d_hollow', 'pipe obl path=[[0,0,0],[120,0,0],[180,60,40],[180,220,100],[60,260,180],[0,180,260]] r=15 wall=2.0 bend_r=22'],
    ['solid_tight_bend', 'pipe sol path=[[92, -212, 299], [92, -212, 427], [295, -212, 427], [295, 165, 427], [295, 165, 311], [219, 165, 311]] r=20 bend_r=21'],
    ['thin_wall_tight_bend', 'pipe thin path=[[92, -212, 299], [92, -212, 427], [295, -212, 427], [295, 165, 427], [295, 165, 311], [219, 165, 311]] r=20 wall=0.5 bend_r=21'],
    ['s_curve_zero_leg', 'pipe sc path=[[0,0,0],[80,0,0],[80,40,0],[160,40,0]] r=15 wall=2.0 bend_r=20'],
  ] as const) {
    const rep = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rep.ok, true, `${label} failed: ${rep.errors.join('; ')}`);
    assert.ok((rep.roundTripVolRelErr ?? 1) <= 1e-12, `${label} rtErr=${rep.roundTripVolRelErr}`);
  }
});

test('Wave 6B drive & spring hardware DSL: pulley, sprocket, belt, coupling, keyway, and spring compile strictBrep and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string, number])[] = [
    [
      'timing_pulley_belt_drive',
      `
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 source="test-t5"
pulley p2 row="t5" teeth=20 w=10 bore=8 at=[100, 0, 0]
belt b1 wheels=[p1, p2]
`,
      3,
    ],
    [
      'v_belt_pulley_drive',
      `
pulley vp1 row="vb" type=v angle=38 datum_w=8.5 above=2 below=9 spacing=12 edge=8 d=80 grooves=2 thickness=8 bore=12
pulley vp2 row="vb" d=80 grooves=2 bore=12 at=[100, 0, 0]
belt vb1 wheels=[vp1, vp2]
`,
      3,
    ],
    [
      'flat_crowned_pulley_drive',
      `
pulley fp1 row="fb" type=flat belt_w=40 thickness=3 d=80 w=50 crown=1.5 bore=20
pulley fp2 row="fb" d=50 w=50 bore=16 at=[150, 0, 0]
belt fb1 wheels=[fp1, fp2]
`,
      3,
    ],
    [
      'sprocket_chain_even_and_keyway',
      `
sprocket sp1 row="c40" teeth=17 pitch=12.7 roller=8.51 tip=75 w=7 inner_w=7.75 plate_h=11.8 bore=20
sprocket sp2 row="c40" teeth=25 tip=108 w=7 bore=20 at=[150, 0, 0]
belt ch1 wheels=[sp1, sp2] rounding=even
keyway sp1 w=6 depth=2.8
keyway sp2 w=6 depth=2.8 angle=90 as sp2_kw
`,
      3,
    ],
    [
      'coupling_stepped_metadata',
      `
coupling cpl1 row="cpl_r20" bore=[12, 14] od=30 len=40 step=18 type="rigid sleeve" part_number="TEST-20" supplier="Acme" source="catalog" at=[20, 10, 5] rot=[0, 0, 30]
`,
      1,
    ],
    [
      'spring_compression_extension_torsion',
      `
spring sc1 wire=2 d=20 coils=6 pitch=5 G=79300 G_est=true load=25
spring sc2 wire=2 d=20 coils=5 free_len=35 ends=open hand=left at=[40, 0, 0]
spring se1 type=extension wire=2 d=20 coils=6 hooks=crossover initial_tension=4 at=[80, 0, 0]
spring st1 type=torsion wire=2 d=20 coils=5.25 legs=[15, 25] E=206000 E_est=true moment=500 at=[-40, 0, 0]
`,
      4,
    ],
    [
      'multi_bore_hub_keyway_explicit_face',
      `
box plate size=[80, 40, 16]
hole plate d=16 through=true at=[-20, 0, 0]
hole plate d=16 through=true at=[20, 0, 0]
keyway plate w=5 depth=2.3 face="n2.side0" angle=180
`,
      1,
    ],
    [
      'subassembly_placed_drive_with_keyway_and_instances',
      `
part drive_unit:
  pulley d1 row="t5u" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8
  pulley d2 row="t5u" teeth=20 w=10 bore=8 at=[90, 0, 0]
  belt db wheels=[d1, d2]
  keyway d1 w=3 depth=1.4
subassembly axis_mod:
  place drive_unit as unit
place axis_mod as mod_a at=[0, 0, 0]
place axis_mod as mod_b at=[0, 80, 20] rot=[90, 0, 0]
`,
      6,
    ],
  ];

  for (const [label, src, expectedBodies] of cases) {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `${label} compile1: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    assert.equal(c1.evalResult!.bodies.length, expectedBodies, `${label} body count`);
    for (const entry of partBreps(c1.doc)) {
      assert.equal(checkBrep(entry.brep, { strict: true }).valid, true, `${label} strictBrep ${entry.key}`);
    }
    const v1 = c1.evalResult!.bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
    assert.ok(v1 > 0, `${label} positive volume`);

    const decomp = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(decomp);
    assert.equal(c2.ok, true, `${label} recompile: ${c2.ok ? '' : c2.errors.join('; ')}\n---\n${decomp}`);
    if (!c2.ok) continue;
    assert.equal(c2.evalResult!.bodies.length, expectedBodies, `${label} recompile body count`);
    const v2 = c2.evalResult!.bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
    const relErr = Math.abs(v2 - v1) / v1;
    assert.ok(relErr <= 1e-6, `${label} round-trip relErr=${relErr.toExponential(3)} (v1=${v1}, v2=${v2})\n---\n${decomp}`);
    if (label === 'subassembly_placed_drive_with_keyway_and_instances') {
      assert.ok(c1.instances.length >= 2 && c2.instances.length >= 2, `expected instances preserved: ${c1.instances.length} -> ${c2.instances.length}`);
    }
    if (label === 'coupling_stepped_metadata') {
      const row = c2.doc.drives?.rows[0];
      assert.equal(row?.kind, 'coupling');
      if (row?.kind === 'coupling') {
        assert.equal(row.partNumber, 'TEST-20');
        assert.equal(row.supplier, 'Acme');
        assert.equal(row.source, 'catalog');
        assert.equal(row.boreStep, 18);
      }
    }
    if (label === 'timing_pulley_belt_drive') {
      const row = c2.doc.drives?.rows[0];
      assert.equal(row?.source, 'test-t5');
    }
  }

  // Flattened (no instances) rotated belt drive round-trip
  const flatSrc = `
pulley f1 row="tf" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8
pulley f2 row="tf" teeth=20 w=10 bore=8 at=[90, 0, 0]
belt fb wheels=[f1, f2]
`;
  const flatBase = compileBarocad(flatSrc);
  assert.equal(flatBase.ok, true, flatBase.ok ? '' : flatBase.errors.join('; '));
  if (flatBase.ok) {
    const transformedNodes = [...flatBase.doc.nodes];
    const docRot = {
      ...flatBase.doc,
      nodes: [
        ...transformedNodes,
        { id: 'r0', kind: 'rotate' as const, parent: { node: 0, side: 'solid' as const }, axis: 'x' as const, angle: 90, pivot: [0, 0, 0] as [number, number, number] },
        { id: 't0', kind: 'translate' as const, parent: { node: 3, side: 'solid' as const }, offset: [10, 20, 30] as [number, number, number] },
        { id: 'r1', kind: 'rotate' as const, parent: { node: 1, side: 'solid' as const }, axis: 'x' as const, angle: 90, pivot: [0, 0, 0] as [number, number, number] },
        { id: 't1', kind: 'translate' as const, parent: { node: 5, side: 'solid' as const }, offset: [10, 20, 30] as [number, number, number] },
        { id: 'r2', kind: 'rotate' as const, parent: { node: 2, side: 'solid' as const }, axis: 'x' as const, angle: 90, pivot: [0, 0, 0] as [number, number, number] },
        { id: 't2', kind: 'translate' as const, parent: { node: 7, side: 'solid' as const }, offset: [10, 20, 30] as [number, number, number] },
      ],
    };
    const decompRot = decompileStudioDocToBarocad(docRot);
    const reRot = compileBarocad(decompRot);
    assert.equal(reRot.ok, true, `flat rotated belt recompile failed: ${reRot.ok ? '' : reRot.errors.join('; ')}\n---\n${decompRot}`);
    if (reRot.ok) {
      const vBase = flatBase.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      const vRot = reRot.evalResult!.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(vRot - vBase) / vBase <= 1e-6);
    }
  }

  // Critic regression: `keyway <target> ... as <alias>` marks parent consumed so doc.bodies matches kernel body count
  const kwAliasSrc = `
sprocket sp0 row="ck" teeth=17 pitch=12.7 roller=8.51 tip=75 w=7 bore=20
sprocket s1 row="ck" teeth=17 tip=75 w=7 bore=20 at=[120, 0, 0]
keyway s1 w=5 depth=2.3 face="n1.bore" as s1_kw
`;
  const kwAliasVerified = verifyBarocadScript(kwAliasSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(kwAliasVerified.ok, true, `keyway alias verify failed: ${kwAliasVerified.errors.join('; ')}`);
  assert.equal(kwAliasVerified.bodyCount, 2);

  // Edge #2: keyway (in-place, aliased, chained, sprocket, or axis=x) BEFORE belt preserves wheel ref & 0.00e+0 round-trip
  const kwBeforeBeltCases: readonly (readonly [string, string])[] = [
    [
      'pulley_keyway_inplace_before_belt',
      `
pulley p1 row="t5_in" type=timing pitch=5 offset=0.55 groove=[[-1.5,0],[-1,1.3],[1,1.3],[1.5,0]] teeth=24 w=12 bore=10
pulley p2 row="t5_in" teeth=24 w=12 bore=10 at=[60, 0, 0]
keyway p1 w=3 depth=1.5
belt b1 wheels=[p1, p2]
`,
    ],
    [
      'pulley_keyway_alias_ref_alias_before_belt',
      `
pulley p1 row="t5_aa" type=timing pitch=5 offset=0.55 groove=[[-1.5,0],[-1,1.3],[1,1.3],[1.5,0]] teeth=24 w=12 bore=10
pulley p2 row="t5_aa" teeth=24 w=12 bore=10 at=[60, 0, 0]
keyway p1 w=3 depth=1.5 as p1_kw
belt b1 wheels=[p1_kw, p2]
`,
    ],
    [
      'pulley_keyway_alias_ref_orig_before_belt',
      `
pulley p1 row="t5_ao" type=timing pitch=5 offset=0.55 groove=[[-1.5,0],[-1,1.3],[1,1.3],[1.5,0]] teeth=24 w=12 bore=10
pulley p2 row="t5_ao" teeth=24 w=12 bore=10 at=[60, 0, 0]
keyway p1 w=3 depth=1.5 as p1_kw
belt b1 wheels=[p1, p2]
`,
    ],
    [
      'sprocket_keyway_alias_before_belt',
      `
sprocket s1 row="c40_kw" pitch=12.7 roller=7.92 teeth=16 tip=70 w=7 bore=16
sprocket s2 row="c40_kw" teeth=20 tip=86 w=7 bore=16 at=[150, 0, 0]
keyway s1 w=5 depth=2.3 as s1_kw
belt ch wheels=[s1_kw, s2]
`,
    ],
    [
      'pulley_chained_keyways_before_belt',
      `
pulley p1 row="t5_ch" type=timing pitch=5 offset=0.55 groove=[[-1.5,0],[-1,1.3],[1,1.3],[1.5,0]] teeth=24 w=12 bore=10
pulley p2 row="t5_ch" teeth=24 w=12 bore=10 at=[60, 0, 0]
keyway p1 w=3 depth=1.5 as p1_kw1
keyway p1_kw1 w=3 depth=1.5 angle=180 as p1_kw2
belt b1 wheels=[p1_kw2, p2]
`,
    ],
    [
      'pulley_axis_x_keyway_alias_before_belt',
      `
pulley p1 row="t5_x" type=timing pitch=5 offset=0.55 groove=[[-1.5,0],[-1,1.3],[1,1.3],[1.5,0]] teeth=24 w=12 bore=10 axis=x at=[10, 0, 0]
pulley p2 row="t5_x" teeth=24 w=12 bore=10 axis=x at=[10, 60, 0]
keyway p1 w=3 depth=1.5 as p1_kw
belt b1 wheels=[p1_kw, p2]
`,
    ],
  ];
  for (const [label, src] of kwBeforeBeltCases) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `${label} verify failed: ${v.errors.join('; ')}`);
    assert.equal(v.bodyCount, 3, `${label} bodyCount`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `${label} rtErr=${v.roundTripVolRelErr}`);
  }
});

test('Wave 6C-1 linkage & seal hardware DSL: clevis_fork, rod_end, bellcrank, turnbuckle, and oring_gland compile strictBrep and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string, number])[] = [
    [
      'clevis_fork_female_and_solid',
      `
clevis_fork cf1 len=40 w=24 h=24 slot_w=12 slot_d=24 pin_d=10 shank_d=18 shank_len=16 rod_d=10 rod_depth=14
clevis_fork cf2 len=36 w=20 h=20 slot_w=10 slot_d=22 pin_d=0 shank_d=14 shank_len=12 rod_d=0 at=[80, 0, 0] rot=[0, 0, 45]
`,
      2,
    ],
    [
      'rod_end_male_and_female',
      `
rod_end re1 style=male bore=8 ball_w=12 head_d=24 head_t=9 len=42 shank_d=10 wrench=12
rod_end re2 style=female bore=8 ball_w=12 head_d=24 head_t=9 len=44 shank_d=12 shank_bore=6 shank_depth=14 wrench=0 at=[0, 40, 0] rot=[0, 0, 30]
`,
      2,
    ],
    [
      'bellcrank_keyed_hub_and_slotted_180',
      `
bellcrank bc1 arm1=60 arm2=50 t=8 pivot_od=24 pivot_id=10 end_od=16 end_id=6 hub_h=6 kw_w=3 kw_d=1.5
bellcrank bc2 angle=180 arm1=70 arm2=50 t=8 pivot_od=24 pivot_id=10 end_od=16 end_id=6 hub_h=0 slot_len=24 slot_w=6 at=[0, 80, 0]
`,
      2,
    ],
    [
      'turnbuckle_open_and_hex',
      `
turnbuckle tb1 style=open-body len=90 w=28 h=14 win_len=44 win_w=14 boss_d=18 boss_len=16 bore=10
turnbuckle tb2 style=hex-body len=80 w=22 win_w=6 bore=10 at=[0, 50, 0] rot=[0, 0, 90]
`,
      2,
    ],
    [
      'oring_gland_piston_rod_face_and_alias',
      `
cylinder piston r=15.5 h=20 at=[0, 0, 10]
oring_gland piston type=piston ring="o214" ring_id=24.99 ring_cs=3.53 dash="-214" source="O1" d=25.5 w=4.7 at=6 seal=31.1 as piston_gl
cylinder housing r=20 h=20 at=[60, 0, 10]
hole housing d=20 through=true at=[60, 0, 0]
oring_gland housing type=rod ring="o211" ring_id=19.8 ring_cs=2.62 d=24.2 w=3.6 at=8 seal=20
box plate size=[60, 60, 10] at=[0, 70, 5]
oring_gland plate type=face ring="o214_f" ring_id=29.5 ring_cs=3.53 d=30 w=4 depth=2.6 center=[0, 70, 10]
`,
      3,
    ],
    [
      'subassembly_linkage_assembly_instances',
      `
part link_unit:
  clevis_fork cf len=40 w=24 h=24 slot_w=12 slot_d=24 pin_d=10 shank_d=18 shank_len=16 rod_d=10 rod_depth=14
  rod_end re style=male bore=8 ball_w=12 head_d=24 head_t=9 len=42 shank_d=10 at=[0, 35, 0]
  cylinder boss r=15.5 h=20 at=[0, 80, 10]
  oring_gland boss type=piston ring="ou" ring_id=24.99 ring_cs=3.53 d=25.5 w=4.7 at=6 seal=31.1
subassembly link_mod:
  place link_unit as unit
place link_mod as mod_a at=[0, 0, 0]
place link_mod as mod_b at=[100, 0, 20] rot=[90, 0, 0]
`,
      6,
    ],
  ];

  for (const [label, src, expectedBodies] of cases) {
    const verified = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(verified.ok, true, `${label} verify failed: ${verified.errors.join('; ')}`);
    assert.equal(verified.bodyCount, expectedBodies, `${label} body count`);
    if (label === 'oring_gland_piston_rod_face_and_alias') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        const row = c1.doc.orings?.rows.find((r) => r.id === 'o214');
        assert.equal(row?.dash, '-214');
        assert.equal(row?.source, 'O1');
      }
    }
    if (label === 'subassembly_linkage_assembly_instances') {
      const c1 = compileBarocad(src);
      assert.equal(c1.ok, true);
      if (c1.ok) {
        const c2 = compileBarocad(decompileStudioDocToBarocad(c1.doc));
        assert.equal(c2.ok, true);
        if (c2.ok) {
          assert.ok(c1.instances.length >= 2 && c2.instances.length >= 2, `instances ${c1.instances.length} -> ${c2.instances.length}`);
        }
      }
    }
  }
});

test('belt auto-projects coplanar axis=x and axis=y pulleys/sprockets into shared belt plane with exact world centers and round-trip parity', () => {
  const scenarios: readonly (readonly [string, string, readonly [string, readonly [number, number, number]][]])[] = [
    [
      'axis_x_timing_pulleys_top_level',
      `
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=x at=[15, 0, 60]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[15, 50, 20]
belt b1 wheels=[p1, p2]
`,
      [['p1', [20, 0, 60]], ['p2', [20, 50, 20]]],
    ],
    [
      'axis_y_timing_pulleys_in_part',
      `
part y_drive:
  pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=y at=[0, -12, 60]
  pulley p2 row="t5" teeth=20 w=10 bore=8 axis=y at=[50, -12, 20]
  belt b1 wheels=[p1, p2]
`,
      [['y_drive.p1', [0, -7, 60]], ['y_drive.p2', [50, -7, 20]]],
    ],
    [
      'axis_x_sprockets_chain_belt',
      `
sprocket sp1 row="c40" teeth=17 pitch=12.7 roller=8.51 tip=75 w=7 inner_w=7.75 plate_h=11.8 bore=20 axis=x at=[0, 0, 80]
sprocket sp2 row="c40" teeth=25 tip=108 w=7 bore=20 axis=x at=[0, 140, 20]
belt ch1 wheels=[sp1, sp2] rounding=even
`,
      [['sp1', [3.5, 0, 80]], ['sp2', [3.5, 140, 20]]],
    ],
    [
      'axis_x_compound_three_wheel_chain',
      `
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=x at=[15, 0, 60]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[15, 50, 20]
pulley p3 row="t5" teeth=20 w=10 bore=8 axis=x at=[15, 110, 60]
belt b1 wheels=[p1, p2]
belt b2 wheels=[p2, p3]
`,
      [['p1', [20, 0, 60]], ['p2', [20, 50, 20]], ['p3', [20, 110, 60]]],
    ],
  ];

  for (const [label, src, expectedCenters] of scenarios) {
    const res = compileBarocad(src.trim());
    assert.equal(res.ok, true, `${label} failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.equal(res.kernelErrors.length, 0, `${label} kernelErrors: ${res.kernelErrors.join('; ')}`);
    for (const { key, brep } of partBreps(res.doc)) {
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `${label} strict invalid on ${key}: ${report.issues.join('; ')}`);
    }
    for (const [name, exp] of expectedCenters) {
      const bodyEntry = Object.entries(res.doc.bodies).find(([, b]) => b.name === name);
      assert.ok(bodyEntry, `${label}: missing body "${name}"`);
      const evBody = res.evalResult!.bodies.find((b) => b.key === bodyEntry![0]);
      assert.ok(evBody, `${label}: missing evaluated body "${name}"`);
      const mid = evBody!.centroid;
      assert.ok(mid, `${label}: missing centroid on "${name}"`);
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(mid![k] - exp[k]) <= 1e-2, `${label}.${name} centroid[${k}]=${mid![k]} expected ${exp[k]}`);
      }
    }
    const rt = verifyBarocadScript(src.trim(), { checkRoundTrip: true, strictBrep: true });
    assert.equal(rt.ok, true, `${label} round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok((rt.roundTripVolRelErr ?? 1) <= 1e-6, `${label} round-trip relErr=${rt.roundTripVolRelErr}`);
  }

  // Non-coplanar axis=x wheels must be refused cleanly.
  const nonCoplanar = compileBarocad(`
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=x at=[0, 0, 60]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[20, 50, 20]
belt b1 wheels=[p1, p2]
`.trim());
  assert.equal(nonCoplanar.ok, false);
  if (!nonCoplanar.ok) assert.match(nonCoplanar.errors.join('\n'), /not coplanar along axis=x/);

  // Mixed axis=x and axis=z wheels must be refused cleanly.
  const mixedAxes = compileBarocad(`
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=x at=[0, 0, 60]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=z at=[0, 50, 20]
belt b1 wheels=[p1, p2]
`.trim());
  assert.equal(mixedAxes.ok, false);
  if (!mixedAxes.ok) assert.match(mixedAxes.errors.join('\n'), /does not match belt/);

  // Explicit conflicting belt at= must still be refused cleanly.
  const badBeltAt = compileBarocad(`
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 axis=x at=[0, 0, 60]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[0, 50, 20]
belt b1 wheels=[p1, p2] at=[10, 0, 0]
`.trim());
  assert.equal(badBeltAt.ok, false);
  if (!badBeltAt.ok) assert.match(badBeltAt.errors.join('\n'), /does not match belt/);

  // Non-commutative SE(3) chains (translate -> rotate, and rot45 -> translate -> rot45) must be refused cleanly.
  const translateThenRotate = compileBarocad(`
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8
transform p1 at=[15, 10, 20]
transform p1 rot=[0, 90, 0]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[15, 50, 20]
belt b1 wheels=[p1, p2]
`.trim());
  assert.equal(translateThenRotate.ok, false);
  if (!translateThenRotate.ok) assert.match(translateThenRotate.errors.join('\n'), /does not match belt/);

  const rotTranslateRot = compileBarocad(`
pulley p1 row="t5" type=timing pitch=5 offset=0.5 groove=[[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] teeth=20 w=10 thickness=2.2 bore=8 rot=[0, 45, 0] at=[15, 10, 20]
transform p1 rot=[0, 45, 0]
pulley p2 row="t5" teeth=20 w=10 bore=8 axis=x at=[15, 50, 20]
belt b1 wheels=[p1, p2]
`.trim());
  assert.equal(rotTranslateRot.ok, false);
  if (!rotTranslateRot.ok) assert.match(rotTranslateRot.errors.join('\n'), /does not match belt/);
});

test('Wave 7B mechanical, robotics & powertrain hardware: all 14 statements compile strictBrep, preserve SE(3) placement in parts, and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['internal_gear', 'internal_gear ig module=2 teeth=40 face=10 rim=96'],
    ['internal_gear_helical', 'internal_gear igh module=2 teeth=36 face=10 rim=90 helix_angle=15 hand=left pressure_angle=20 profile_shift=0.1 reduction=0.05'],
    ['internal_gear_shaper', 'internal_gear igs module=2 teeth=48 face=6 rim=126 cutter_teeth=30 cutter_shift=0 cutter_tip_r=0.5'],
    ['pipe_flange', 'pipe_flange pf style=slip-on od=120 t=14 bore=45 bcd=92 bolt_count=6 bolt_d=12 rf_d=70 rf_h=2 hub_d=64 hub_h=12'],
    ['pipe_flange_blind', 'pipe_flange pfb style=blind od=110 t=14 bcd=85 bolt_count=4 bolt_d=11'],
    ['lobed_knob', 'lobed_knob lk od=48 grip_h=18 lobes=5 scallop_r=8 scallop_d=5 hub_d=22 hub_h=10 bore=6.4 pocket_side=top hex_af=10.2 hex_depth=5.5 top_chamfer=1.5'],
    ['ratchet_wheel', 'ratchet_wheel rw od=64 teeth=16 tooth_d=6 t=10 tip_land=1 rake=10 hand=cw hub_d=28 hub_h=8 bore=12 kw_w=4 kw_d=1.8'],
    ['geneva_wheel', 'geneva_wheel gw slots=4 center_dist=60 pin_d=8 clearance=0.2 t=8 lock_r=18 hub_d=22 hub_h=8 bore=10 kw_w=3 kw_d=1.4'],
    ['handwheel', 'handwheel hw od=110 rim_d=14 spokes=3 spoke_w=10 spoke_t=8 hub_d=28 hub_h=22 bore=12 kw_w=4 kw_d=1.8 handle_h=30 handle_d=14'],
    ['eye_bolt', 'eye_bolt eb style=bolt eye_id=28 ring_d=10 shoulder_d=28 shoulder_h=12 shank_d=12 shank_len=24'],
    ['eye_bolt_nut', 'eye_bolt ebn style=nut eye_id=28 ring_d=10 shoulder_d=28 shoulder_h=12 bore=10 bore_depth=8'],
    ['shaft_collar', 'shaft_collar sc style=split-clamp bore=20 od=38 w=12 chamfer=1 screw_d=4.5 slit_w=2'],
    ['shaft_collar_set', 'shaft_collar scs style=set-screw bore=20 od=38 w=12 chamfer=1 screw_d=5 screw_count=2'],
    ['t_slot_nut', 't_slot_nut tsn style=din-508 flange_w=18 flange_t=7 neck_w=11 neck_h=6 len=20 bore=8.5 neck_bevel=1.2'],
    ['pillow_block', 'pillow_block pb bore=20 housing_od=46 center_h=32 housing_w=24 base_len=120 base_w=32 base_t=12 bolt_spacing=90 bolt_d=10 slot_len=6 grease_h=5'],
    ['wing_nut', 'wing_nut wn bore=8 hub_d=15 hub_h=12 flange_d=20 flange_h=2.5 wing_span=42 wing_h=18 wing_t=4.5 wing_tip_r=6.5'],
  ];

  for (const [label, bodyLine] of cases) {
    const src = [
      'material steel_m base="#8a95a3" metalness=0.85 roughness=0.28',
      'part p:',
      `  ${bodyLine} material=steel_m`,
      'place p at=[25, -15, 18] rot=[20, 35, 50]',
    ].join('\n');
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `${label} compile failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (!c.ok) continue;
    const rt = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, `${label} verify failed: ${rt.errors.join('; ')}`);
    assert.ok(
      rt.roundTripVolRelErr !== null && rt.roundTripVolRelErr <= 1e-6,
      `${label} roundTripVolRelErr=${rt.roundTripVolRelErr}`,
    );
  }

  // Reference-linked trio (retaining_ring with doc.rings row + pin + oring) inside a rotated/translated part!
  const refSrc = [
    'material rubber base="#1d2026" metalness=0.05 roughness=0.82',
    'material steel_m base="#8a95a3" metalness=0.85 roughness=0.28',
    'part shaft_unit:',
    '  shaft sh steps=[[16, 20], [20, 40]] grooves=[[2, 18, 2, 10], [2, 18, 2, 26]] holes=[[4, 10, 45]] chamfer=1 material=steel_m',
    '  retaining_ring rr1 shaft=sh groove=1 t=1.5 od=26 row="DIN471-20" shaft_d=20 groove_d=18 groove_w=2 source="DIN 471 nominal" material=steel_m',
    '  retaining_ring rr2 shaft=sh groove=2 t=1.5 od=26 row="DIN471-20" material=steel_m',
    '  pin pn shaft=sh hole=1 d=3.8 len=16 material=steel_m',
    '  cylinder cyl r=12 h=30 material=steel_m',
    '  oring_gland cyl type=piston ring_id=20 ring_cs=2 d=20.6 w=2.8 at=15 seal=24 as og',
    '  oring og_ring gland=og material=rubber',
    'place shaft_unit at=[30, -20, 12] rot=[25, -15, 40]',
  ].join('\n');
  const rc = compileBarocad(refSrc);
  assert.equal(rc.ok, true, `refSrc compile failed: ${rc.ok ? '' : rc.errors.join('; ')}`);
  if (rc.ok) {
    assert.equal(rc.doc.rings?.rows.length, 1);
    assert.equal(rc.doc.rings?.rows[0].id, 'DIN471-20');
    const rtRef = verifyBarocadScript(refSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rtRef.ok, true, `refSrc verify failed: ${rtRef.errors.join('; ')}`);
    assert.ok(
      rtRef.roundTripVolRelErr !== null && rtRef.roundTripVolRelErr <= 1e-6,
      `refSrc roundTripVolRelErr=${rtRef.roundTripVolRelErr}`,
    );
    const dsl = decompileStudioDocToBarocad(rc.doc);
    assert.match(dsl, /grooves=\[\[2, 18, 2, 10\], \[2, 18, 2, 26\]\]/);
    assert.match(dsl, /holes=\[\[4, 10, 45\]\]/);
    assert.match(dsl, /retaining_ring .*row="DIN471-20" shaft_d=20 groove_d=18 groove_w=2 source="DIN 471 nominal"/);
    assert.match(dsl, /pin .*shaft=.* hole=1 d=3\.8 len=16/);
    assert.match(dsl, /oring .*gland=/);
  }

  // Adversarial check: shaft axis=x + retaining_ring + pin + weld-neck pipe_flange axis=x + transformed oring_gland -> oring
  const advSrc = [
    'material steel_m base="#8a95a3" metalness=0.85 roughness=0.28',
    'pipe_flange pf_wn style=weld-neck od=120 t=14 bore=45 bcd=92 bolt_count=6 bolt_d=12 hub_d=64 hub_h=12 neck_d=52 axis=x at=[15, -10, 5] material=steel_m',
    'part horiz_shaft:',
    '  shaft hs steps=[[16, 20], [20, 40]] grooves=[[2, 18, 2, 10]] holes=[[4, 10, 30]] axis=x material=steel_m',
    '  retaining_ring hrr shaft=hs groove=1 t=1.5 od=26 row="DIN471-20H" shaft_d=20 groove_d=18 groove_w=2 source="DIN 471" material=steel_m',
    '  pin hpn shaft=hs hole=1 d=3.8 len=16 material=steel_m',
    '  cylinder hcyl r=12 h=30 material=steel_m',
    '  oring_gland hcyl type=piston ring_id=20 ring_cs=2 d=20.6 w=2.8 at=15 seal=24 as hog',
    '  transform hog at=[12, -8, 6] rot=[15, 25, 35]',
    '  oring ho gland=hog',
    'place horiz_shaft at=[30, -20, 12] rot=[25, -15, 40]',
  ].join('\n');
  const rtAdv = verifyBarocadScript(advSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtAdv.ok, true, `advSrc verify failed: ${rtAdv.errors.join('; ')}`);
  assert.ok(
    rtAdv.roundTripVolRelErr !== null && rtAdv.roundTripVolRelErr <= 1e-6,
    `advSrc roundTripVolRelErr=${rtAdv.roundTripVolRelErr}`,
  );

  // Regression: part with shaft + retaining_ring + pin placed with mirror=yz + mirror_keep=true
  // (verifies instanceGroupingEmitter INDEX_FIELDS remaps retaining-ring.shaft and pin.shaft).
  const mirrorPartSrc = [
    'box dummy size=[10, 10, 10] at=[-50, 0, 0]',
    'part m:',
    '  shaft sh steps=[[16, 20], [20, 40]] grooves=[[2, 18, 2, 10]] holes=[[4, 10, 45]]',
    '  retaining_ring rr shaft=sh groove=1 t=1.5 od=26 row="DIN471-20M" shaft_d=20 groove_d=18 groove_w=2 source="DIN 471"',
    '  pin pn shaft=sh hole=1 d=3.8 len=16',
    'place m at=[0, 0, 0]',
    'place m at=[40, 0, 0] mirror=yz mirror_keep=true',
  ].join('\n');
  const mc = compileBarocad(mirrorPartSrc);
  assert.equal(mc.ok, true, `mirrorPartSrc compile failed: ${mc.ok ? '' : mc.errors.join('; ')}`);
  if (mc.ok) {
    assert.equal(mc.evalResult!.bodies.length, 10);
    const mdsl = decompileStudioDocToBarocad(mc.doc);
    assert.match(mdsl, /retaining_ring /);
    assert.match(mdsl, /pin /);
    assert.match(mdsl, /mirror=yz/);
    const mrc = compileBarocad(mdsl);
    assert.equal(mrc.ok, true, `mirrorPartSrc recompile failed: ${mrc.ok ? '' : `${mrc.errors.join('; ')}\n---\n${mdsl}`}`);
    if (mrc.ok) assert.equal(mrc.evalResult!.bodies.length, 10);
    const mrt = verifyBarocadScript(mirrorPartSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(mrt.ok, true, `mirrorPartSrc verify failed: ${mrt.errors.join('; ')}`);
    assert.ok(
      mrt.roundTripVolRelErr !== null && mrt.roundTripVolRelErr <= 1e-6,
      `mirrorPartSrc roundTripVolRelErr=${mrt.roundTripVolRelErr}`,
    );
  }
});

test('#5726 & #5732: hollow pipe corner_r collapses collinear waypoints identically across round-trip and >512 unique component assemblies never lose bodies to LRU eviction', () => {
  // #5726: collinear intermediate waypoint [0, 0, 44] between [0, 38, 44] and [0, -56, 44]
  const pipeSrc = [
    'part p:',
    '  pipe arm_tube path=[[0, 38, 44], [0, 0, 44], [0, -56, 44], [-18, -112, 43], [-32, -162, 41], [-26, -198, 40]] r=4.0 wall=0.9 corner_r=18',
  ].join('\n');
  const pc1 = compileBarocad(pipeSrc);
  assert.equal(pc1.ok, true, pc1.ok ? '' : pc1.errors.join('; '));
  if (pc1.ok) {
    assert.equal(pc1.evalResult!.bodies[0].mesh.faces.length, 58);
    const prt = verifyBarocadScript(pipeSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(prt.ok, true, prt.errors.join('; '));
    assert.ok((prt.roundTripVolRelErr ?? 1) <= 1e-6, `pipe rtVolErr=${prt.roundTripVolRelErr}`);
    const pDec = decompileStudioDocToBarocad(pc1.doc);
    const pc2 = compileBarocad(pDec);
    assert.equal(pc2.ok, true, pc2.ok ? '' : pc2.errors.join('; '));
    if (pc2.ok) {
      assert.equal(pc2.evalResult!.bodies[0].mesh.faces.length, pc1.evalResult!.bodies[0].mesh.faces.length);
    }
  }

  // Degenerate all-collinear 3-point explicit corner_r pipe also round-trips cleanly.
  const straightPipeSrc = 'pipe straight path=[[0, 0, 0], [40, 0, 0], [80, 0, 0]] r=4.0 wall=0.9 corner_r=18';
  const sRt = verifyBarocadScript(straightPipeSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(sRt.ok, true, sRt.errors.join('; '));
  assert.ok((sRt.roundTripVolRelErr ?? 1) <= 1e-6);

  // #5732: 560 unique components (> 512 global LRU capacity) + 490 duplicates = 1,050 bodies.
  // Fast-path 3 previously evicted the first 48 unique components before assembling allBodies.
  const rows: string[] = [];
  for (let i = 0; i < 560; i++) {
    rows.push(`box u${i} size=[${(2 + i * 0.01).toFixed(2)}, 2, 2] at=[${(i % 25) * 6}, ${Math.floor(i / 25) * 6}, 0]`);
  }
  for (let j = 0; j < 490; j++) {
    rows.push(`box d${j} size=[1.5, 1.5, 1.5] at=[${(j % 25) * 6}, ${Math.floor(j / 25) * 6}, 10]`);
  }
  const bigRes = compileBarocad(rows.join('\n'));
  assert.equal(bigRes.ok, true, bigRes.ok ? '' : bigRes.errors.join('; '));
  if (bigRes.ok) {
    assert.equal(bigRes.evaluatedBodyCount, 1050);
    assert.equal(bigRes.kernelErrors.length, 0, bigRes.kernelErrors.join('; '));
    const names = new Set(Object.values(bigRes.doc.bodies ?? {}).map((b) => b.name));
    for (let i = 0; i < 60; i++) {
      assert.equal(names.has(`u${i}`), true, `missing early body u${i}`);
    }
    const evaluatedKeys = new Set(bigRes.evalResult!.bodies.map((b) => b.key));
    for (let i = 0; i < 60; i++) {
      const k = Object.entries(bigRes.doc.bodies ?? {}).find(([, v]) => v.name === `u${i}`)?.[0];
      assert.ok(k && evaluatedKeys.has(k), `evaluated body missing for u${i}`);
    }
  }
});

test('Engine Deepening Track C (C1-C5): cable_grommet centroid default, chamfered face=curved, circular separate+mirror, rotated flex_pipe sag, and gear axis=x|y|z', () => {
  const maxBboxDiff = (src: string): number => {
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
    if (!c1.ok) return Infinity;
    const dsl = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(dsl);
    assert.equal(c2.ok, true, c2.ok ? '' : `${c2.errors.join('; ')}\n---\n${dsl}`);
    if (!c2.ok) return Infinity;
    const sortBodies = (bs: typeof c1.evalResult.bodies) =>
      [...bs].sort((a, b) =>
        a.mesh.bounds.min[0] - b.mesh.bounds.min[0]
        || a.mesh.bounds.min[1] - b.mesh.bounds.min[1]
        || a.mesh.bounds.min[2] - b.mesh.bounds.min[2]
        || (a.volume ?? 0) - (b.volume ?? 0));
    const b1s = sortBodies(c1.evalResult.bodies);
    const b2s = sortBodies(c2.evalResult.bodies);
    assert.equal(b1s.length, b2s.length, `body count mismatch on round-trip:\n${dsl}`);
    let worst = 0;
    for (let k = 0; k < b1s.length; k++) {
      for (let a = 0; a < 3; a++) {
        worst = Math.max(
          worst,
          Math.abs(b1s[k].mesh.bounds.min[a] - b2s[k].mesh.bounds.min[a]),
          Math.abs(b1s[k].mesh.bounds.max[a] - b2s[k].mesh.bounds.max[a]),
        );
      }
    }
    return worst;
  };

  // C1: cable_grommet defaults at= to faceInfo.centroid on offset boxes (right, top, front)
  for (const [label, src] of [
    [
      'offset_right_shelled',
      'box tbox size=[28, 40, 38] at=[48, 76, 0]\nshell tbox t=3.2 open=front\ncable_grommet tbox face=right style=round bore=10 flange_d=18 flange_depth=2.5 collar_h=4 collar_wall=2.2',
    ],
    [
      'offset_top_shelled',
      'box tbox size=[40, 32, 24] at=[60, -45, 30]\nshell tbox t=3 open=bottom\ncable_grommet tbox face=top style=round bore=8 collar_h=3 collar_wall=2',
    ],
    [
      'offset_front_depth',
      'box tbox size=[24, 36, 32] at=[-35, 50, 20]\ncable_grommet tbox face=front style=round bore=8 depth=3 collar_h=3 collar_wall=2',
    ],
  ] as const) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `C1 ${label}: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `C1 ${label} rtErr=${v.roundTripVolRelErr}`);
    const bbErr = maxBboxDiff(src);
    assert.ok(bbErr <= 1e-5, `C1 ${label} bbErr=${bbErr}`);
  }

  // C2: face_thread & face_knurl accept face=curved after chamfer edges=all (and refuse genuinely equal dual cylinders)
  for (const [label, src] of [
    [
      'thread_after_chamfer_z',
      'cylinder shaft r=9.5 h=24 at=[0,0,12]\nchamfer shaft d=0.8 edges=all\nface_thread shaft face=curved mode=modeled pitch=1.5 d=19 len=14 relief=1.5',
    ],
    [
      'knurl_after_chamfer_y',
      'cylinder knob r=22 h=16 axis=y at=[0,20,40]\nchamfer knob d=1.2 edges=all\nface_knurl knob face=curved pattern=diamond mode=cut count=32 depth=0.45',
    ],
  ] as const) {
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `C2 ${label}: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `C2 ${label} rtErr=${v.roundTripVolRelErr}`);
    const bbErr = maxBboxDiff(src);
    assert.ok(bbErr <= 1e-5, `C2 ${label} bbErr=${bbErr}`);
  }
  const ambigRes = compileBarocad([
    'cylinder c1 r=10 h=10 at=[0, 0, 5]',
    'cylinder neck r=6 h=6 at=[0, 0, 11.5]',
    'cylinder c2 r=10 h=10 at=[0, 0, 18]',
    'union c1 neck',
    'union c1 c2',
    'face_knurl c1 face=curved pattern=straight count=16 depth=0.4',
  ].join('\n'));
  assert.equal(ambigRes.ok, false, 'C2 ambiguous equal curved cylinders must still refuse');

  // C3: pattern circular separate=true + mirror (keep=true and keep=false) with exact doc.bodies metadata
  const circSepSrc = [
    'box lug size=[8, 6, 10] at=[24, 0, 5]',
    'pattern lugs from lug circular count=4 axis=z angle=360 center=[0, 0, 0] separate=true',
  ].join('\n');
  const circSepV = verifyBarocadScript(circSepSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(circSepV.ok, true, `C3 circSep: ${circSepV.errors.join('; ')}`);
  assert.equal(circSepV.bodyCount, 4, 'C3 circSep bodyCount');
  assert.ok((circSepV.roundTripVolRelErr ?? 1) <= 1e-6, `C3 circSep rtErr=${circSepV.roundTripVolRelErr}`);
  assert.ok(maxBboxDiff(circSepSrc) <= 1e-5, 'C3 circSep bbErr');

  for (const [label, keepFlag, expBodies] of [
    ['circ_sep_mirror_keep_true', '', 8],
    ['circ_sep_mirror_keep_false', ' keep=false', 4],
  ] as const) {
    const src = [
      'box lug size=[8, 6, 10] at=[24, 15, 5]',
      'pattern lugs from lug circular count=4 axis=z angle=360 center=[0, 15, 0] separate=true',
      `mirror mlugs from lugs across xz${keepFlag}`,
    ].join('\n');
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, c1.ok ? '' : `C3 ${label}: ${c1.errors.join('; ')}`);
    if (c1.ok) {
      assert.equal(Object.keys(c1.doc.bodies ?? {}).length, expBodies, `C3 ${label} doc.bodies1`);
      const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
      assert.equal(v.ok, true, `C3 ${label}: ${v.errors.join('; ')}`);
      assert.equal(v.bodyCount, expBodies, `C3 ${label} bodyCount`);
      assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `C3 ${label} rtErr=${v.roundTripVolRelErr}`);
      const dsl = decompileStudioDocToBarocad(c1.doc);
      assert.match(dsl, /separate=true/, `C3 ${label} decompile preserves separate=true:\n${dsl}`);
      assert.ok(maxBboxDiff(src) <= 1e-5, `C3 ${label} bbErr`);
    }
  }

  // C3C_part_placed_keep_true: placed+rotated part with circular separate=true + mirror keep=true defers pattern transform
  const c3cSrc = [
    'material steel base="#94a3b8" metalness=0.85 roughness=0.25',
    'part grp:',
    '  cylinder seed r=3 h=8 at=[15, 10, 5]',
    '  pattern p from seed circular count=4 axis=z angle=360 center=[0, 10, 0] separate=true material=steel',
    '  mirror p_m from p across xz material=steel',
    'place grp as g1 at=[20, 30, 10] rot=[15, 20, 30]',
  ].join('\n');
  const c3c1 = compileBarocad(c3cSrc);
  assert.equal(c3c1.ok, true, c3c1.ok ? '' : `C3C: ${c3c1.errors.join('; ')}`);
  if (c3c1.ok) {
    assert.equal(Object.keys(c3c1.doc.bodies ?? {}).length, 8, 'C3C bodies1');
    assert.equal(Object.keys(c3c1.doc.render?.appearances ?? {}).length, 8, 'C3C apps1');
    const c3cV = verifyBarocadScript(c3cSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(c3cV.ok, true, `C3C verify: ${c3cV.errors.join('; ')}`);
    assert.equal(c3cV.bodyCount, 8, 'C3C bodyCount');
    assert.ok((c3cV.roundTripVolRelErr ?? 1) <= 1e-6, `C3C rtErr=${c3cV.roundTripVolRelErr}`);
    const dsl = decompileStudioDocToBarocad(c3c1.doc);
    assert.doesNotMatch(dsl, /keep=false/, `C3C unexpected keep=false:\n${dsl}`);
    const c3c2 = compileBarocad(dsl);
    assert.equal(c3c2.ok, true, c3c2.ok ? '' : `C3C rt: ${c3c2.errors.join('; ')}\n---\n${dsl}`);
    if (c3c2.ok) {
      assert.equal(Object.keys(c3c2.doc.bodies ?? {}).length, 8, 'C3C bodies2');
      assert.equal(Object.keys(c3c2.doc.render?.appearances ?? {}).length, 8, 'C3C apps2');
    }
    assert.ok(maxBboxDiff(c3cSrc) <= 1e-4, 'C3C bbErr <= 1e-4');
  }

  // C4: flex_pipe with sag=4 inside rotated subassembly (rot=[10, 20, 30]) preserves world bbox <= 1e-5 mm
  const rotFlexSrc = [
    'part harness:',
    '  flex_pipe hose from=[0,0,0] to=[60,0,0] r=2.5 wall=0.6 length=85 sag=4',
    'subassembly mod:',
    '  place harness as h1',
    'place mod as m1 at=[10, 20, 30] rot=[10, 20, 30]',
  ].join('\n');
  const flexV = verifyBarocadScript(rotFlexSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(flexV.ok, true, `C4 rotFlex: ${flexV.errors.join('; ')}`);
  assert.ok((flexV.roundTripVolRelErr ?? 1) <= 1e-6, `C4 rotFlex rtErr=${flexV.roundTripVolRelErr}`);
  const flexBbErr = maxBboxDiff(rotFlexSrc);
  assert.ok(flexBbErr <= 1e-5, `C4 rotFlex bbErr=${flexBbErr} (expected <= 1e-5 mm)`);

  // C5: gear axis=x|y|z parity (external + internal) and clean decompilation
  for (const [axis, expRot] of [
    ['x', '[0, 90, 0]'],
    ['y', '[-90, 0, 0]'],
  ] as const) {
    const axisSrc = `gear g teeth=12 module=2 h=10 bore=6 axis=${axis} at=[10, 20, 30]`;
    const rotSrc = `gear g teeth=12 module=2 h=10 bore=6 rot=${expRot} at=[10, 20, 30]`;
    const ca = compileBarocad(axisSrc);
    const cr = compileBarocad(rotSrc);
    assert.equal(ca.ok, true, ca.ok ? '' : `C5 axis=${axis}: ${ca.errors.join('; ')}`);
    assert.equal(cr.ok, true, cr.ok ? '' : `C5 rot=${expRot}: ${cr.errors.join('; ')}`);
    if (ca.ok && cr.ok) {
      const va = ca.evalResult.bodies[0].volume ?? 0;
      const vr = cr.evalResult.bodies[0].volume ?? 0;
      assert.ok(Math.abs(va - vr) <= 1e-6, `C5 axis=${axis} volume mismatch: ${va} vs ${vr}`);
      const dsl = decompileStudioDocToBarocad(ca.doc);
      assert.match(dsl, new RegExp(`axis=${axis}\\b`), `C5 decompile should emit axis=${axis}:\n${dsl}`);
    }
    const v = verifyBarocadScript(axisSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `C5 axis=${axis}: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `C5 axis=${axis} rtErr=${v.roundTripVolRelErr}`);
    assert.ok(maxBboxDiff(axisSrc) <= 1e-5, `C5 axis=${axis} bbErr`);
  }
  const intGearY = 'gear ring teeth=36 module=2 h=12 internal=true rim=5 axis=y at=[0, -14, 80]';
  const intV = verifyBarocadScript(intGearY, { strictBrep: true, checkRoundTrip: true });
  assert.equal(intV.ok, true, `C5 internal axis=y: ${intV.errors.join('; ')}`);
  assert.ok((intV.roundTripVolRelErr ?? 1) <= 1e-6, `C5 internal axis=y rtErr=${intV.roundTripVolRelErr}`);
  assert.ok(maxBboxDiff(intGearY) <= 1e-5, 'C5 internal axis=y bbErr');
  assert.equal(compileBarocad('gear bad teeth=12 module=2 h=10 axis=w').ok, false, 'C5 invalid gear axis must refuse');
  assert.equal(compileBarocad('rack bad teeth=10 module=2 h=10 axis=y').ok, false, 'C5 rack must reject unsupported axis');
});

test('arc_collar native DSL compiles across axes/start/anchors with chamfer edges=outer and exact round-trip (#5768)', () => {
  const src = `
anchor mount at=[10, -5, 12]
material grip base="#343A40" metalness=0.12 roughness=0.45
part collar_y:
  arc_collar c1 r_in=10.9 r_out=13.6 h=6.5 span=240 start=30 axis=y material=grip
  chamfer c1 d=0.4 edges=outer
part collar_z:
  arc_collar c2 r_in=8 r_out=12 h=5 span=300 axis=z at=mount
  chamfer c2 d=0.4 edges=outer
part collar_x:
  arc_collar c3 r_in=6 r_out=10 h=8 span=180 start=45 axis=x at=[-40, 0, 0] rot=[0, 20, 0]
  chamfer c3 d=0.4 edges=outer
`;
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  assert.equal(compiled.warnings?.length ?? 0, 0, (compiled.warnings ?? []).join('; '));
  const dsl = decompileStudioDocToBarocad(compiled.doc);
  assert.match(dsl, /\barc_collar\b[^\n]*\bspan=240\b[^\n]*\bstart=30\b[^\n]*\baxis=y\b/);
  assert.match(dsl, /\barc_collar\b[^\n]*\bspan=300\b/);
  assert.match(dsl, /\barc_collar\b[^\n]*\bspan=180\b[^\n]*\bstart=45\b[^\n]*\baxis=x\b/);

  const vr = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6);

  // Bare arc_collar closed-form volume parity (zero boolean box subtraction).
  const pureSrc = 'arc_collar p r_in=10.9 r_out=13.6 h=6.5 span=240 start=15 axis=y at=[5, 0, -3]';
  const pureVr = verifyBarocadScript(pureSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(pureVr.ok, true, pureVr.errors.join('; '));
  assert.ok(pureVr.roundTripVolRelErr !== null && pureVr.roundTripVolRelErr <= 1e-12);
  const expectedVol = (240 / 360) * Math.PI * (13.6 * 13.6 - 10.9 * 10.9) * 6.5;
  assert.ok(
    Math.abs((pureVr.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol <= 1e-10,
    `expected volume ${expectedVol}, got ${pureVr.totalVolumeMm3}`,
  );
});

test('bellows native tapered pleated primitive compiles solid/hollow across axes/anchors/rotations with exact round-trip (#5777)', () => {
  // 1. Exact #5777 dust_boot example (hollow tapered pleated boot along Y) + solid along Z/X + anchor + 3D rotation
  const src = `
anchor mount at=[15, -10, 20]
material boot_rubber base="#1f2937" metalness=0.05 roughness=0.78
bellows dust_boot r_base=28 r_tip=16 ribs=4 length=52 wall=2 axis=y material=boot_rubber
bellows solid_z r_base=20 r_tip=12 ribs=3 length=36 at=mount
bellows tilted_x r_base=18 r_tip=18 ribs=5 length=40 wall=1.5 amplitude=2.5 axis=x at=[-40, 0, 5] rot=[25, -15, 40]
`;
  const c = compileBarocad(src);
  assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
  if (!c.ok) return;
  assert.equal(c.evalResult!.bodies.length, 3, 'each bellows must compile to 1 single watertight solid body');
  assert.equal(c.warnings.length, 0, c.warnings.join('; '));

  // Verify axis=y maps local +Z (0..52) to world +Y (0..52) for dust_boot.
  const dustBootBody = c.evalResult!.bodies.find((b) => c.doc.bodies?.[b.key]?.name === 'dust_boot');
  assert.ok(dustBootBody, 'dust_boot body metadata must exist');
  assert.ok(Math.abs(dustBootBody.mesh.bounds.min[1] - 0) < 1e-3 && Math.abs(dustBootBody.mesh.bounds.max[1] - 52) < 1e-3, `unexpected dust_boot Y bounds: ${JSON.stringify(dustBootBody.mesh.bounds)}`);
  assert.ok(Math.abs(dustBootBody.mesh.bounds.max[0] - 28) < 1e-2 && Math.abs(dustBootBody.mesh.bounds.min[0] + 28) < 1e-2, `unexpected dust_boot X bounds: ${JSON.stringify(dustBootBody.mesh.bounds)}`);

  // Verify decompiler emits native bellows statements and round-trips with <= 1e-6 relative volume error.
  const dsl = decompileStudioDocToBarocad(c.doc);
  assert.match(dsl, /\bbellows\s+dust_boot\s+r_base=28\s+r_tip=16\s+ribs=4\s+length=52\s+wall=2\b[^\n]*\baxis=y\b/);
  assert.match(dsl, /\bbellows\s+solid_z\s+r_base=20\s+r_tip=12\s+ribs=3\s+length=36\b/);
  assert.match(dsl, /\bbellows\s+tilted_x\s+r_base=18\s+r_tip=18\s+ribs=5\s+length=40\s+wall=1\.5\s+amplitude=2\.5\s+axis=x\b/);

  const vr = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6, `roundTripVolRelErr=${vr.roundTripVolRelErr}`);

  // 2. Quantitative closed-form check: solid bellows with amplitude=0 equals exact frustum + 2 cylindrical cuffs volume.
  const frustumSrc = 'bellows f r_base=20 r_tip=10 ribs=4 length=50 amplitude=0';
  const fVr = verifyBarocadScript(frustumSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(fVr.ok, true, fVr.errors.join('; '));
  const cuff = Math.min(50 * 0.1, (50 / 6) * 0.6); // 5 mm
  const pleatLen = 50 - 2 * cuff; // 40 mm
  const expectedFrustumVol =
    Math.PI * 20 * 20 * cuff
    + (Math.PI * pleatLen / 3) * (20 * 20 + 20 * 10 + 10 * 10)
    + Math.PI * 10 * 10 * cuff;
  assert.ok(
    Math.abs((fVr.totalVolumeMm3 ?? 0) - expectedFrustumVol) / expectedFrustumVol <= 1e-3,
    `expected ~${expectedFrustumVol.toFixed(2)}, got ${fVr.totalVolumeMm3}`,
  );
  // Hollow bellows has strictly smaller volume than solid bellows of the same outer envelope.
  const hollowVr = verifyBarocadScript('bellows h r_base=20 r_tip=10 ribs=4 length=50 wall=2 amplitude=2', { strictBrep: true, checkRoundTrip: true });
  const solidVr = verifyBarocadScript('bellows s r_base=20 r_tip=10 ribs=4 length=50 amplitude=2', { strictBrep: true, checkRoundTrip: true });
  assert.equal(hollowVr.ok, true, hollowVr.errors.join('; '));
  assert.equal(solidVr.ok, true, solidVr.errors.join('; '));
  assert.ok(hollowVr.totalVolumeMm3 < solidVr.totalVolumeMm3 * 0.75, `hollow (${hollowVr.totalVolumeMm3}) < solid (${solidVr.totalVolumeMm3})`);

  // 3. Expanding taper, boundary ribs (1 & 32), thick-wall safe default amplitude cap, and part+place round-trip.
  const edgeSrc = `
bellows single_rib r_base=12 r_tip=24 ribs=1 length=30 wall=2 axis=z
bellows thick_wall r_base=28 r_tip=16 ribs=4 length=52 wall=14 axis=y at=[60, 0, 0]
bellows many_ribs r_base=18 r_tip=14 ribs=32 length=80 wall=1 at=[-60, 0, 0]
part boot_unit:
  bellows b r_base=16 r_tip=10 ribs=3 length=28 wall=1.5 axis=x
place boot_unit as boot_a at=[0, 50, 10] rot=[0, 0, 35]
`;
  const edgeVr = verifyBarocadScript(edgeSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(edgeVr.ok, true, edgeVr.errors.join('; '));
  assert.ok(edgeVr.roundTripVolRelErr !== null && edgeVr.roundTripVolRelErr <= 1e-6, `edge roundTripVolRelErr=${edgeVr.roundTripVolRelErr}`);
  const edgeCompiled = compileBarocad(edgeSrc);
  assert.equal(edgeCompiled.ok, true, edgeCompiled.ok ? '' : edgeCompiled.errors.join('; '));
  if (edgeCompiled.ok) {
    assert.equal(edgeCompiled.evalResult!.bodies.length, 4);
    const edgeDsl = decompileStudioDocToBarocad(edgeCompiled.doc);
    assert.match(edgeDsl, /\bbellows\s+thick_wall\b[^\n]*\bamplitude=0\.9\b/);
    assert.match(edgeDsl, /\bbellows\s+single_rib\b[^\n]*\bribs=1\b/);
    assert.match(edgeDsl, /\bbellows\s+many_ribs\b[^\n]*\bribs=32\b/);
  }
});

test('bellows profile=round builds bolder rounded-crest ribs, handles hollow/taper/axes/boundaries, and round-trips losslessly', () => {
  const sharpVr = verifyBarocadScript('bellows b r_base=24 r_tip=16 ribs=4 length=48 amplitude=3', { strictBrep: true, checkRoundTrip: true });
  const roundVr = verifyBarocadScript('bellows b r_base=24 r_tip=16 ribs=4 length=48 amplitude=3 profile=round', { strictBrep: true, checkRoundTrip: true });
  assert.equal(sharpVr.ok, true, sharpVr.errors.join('; '));
  assert.equal(roundVr.ok, true, roundVr.errors.join('; '));
  assert.ok(roundVr.totalVolumeMm3 > sharpVr.totalVolumeMm3 * 1.01, `expected rounded ribs (${roundVr.totalVolumeMm3}) > sharp (${sharpVr.totalVolumeMm3})`);
  assert.ok(roundVr.roundTripVolRelErr !== null && roundVr.roundTripVolRelErr <= 1e-6, `round rtErr=${roundVr.roundTripVolRelErr}`);

  const multiSrc = `
material boot base="#1f2937" metalness=0.05 roughness=0.78
bellows round_hollow r_base=28 r_tip=16 ribs=4 length=52 wall=2 amplitude=2.5 profile=round axis=y material=boot
bellows round_expand r_base=12 r_tip=22 ribs=1 length=26 wall=1.5 profile=round axis=x at=[50, 0, 0]
bellows round_dense r_base=18 r_tip=14 ribs=32 length=80 wall=1 profile=round at=[-50, 0, 0]
bellows round_flat r_base=20 r_tip=12 ribs=4 length=50 amplitude=0 profile=round at=[0, 50, 0]
bellows sharp_default r_base=20 r_tip=14 ribs=3 length=36 at=[0, -50, 0]
`;
  const c = compileBarocad(multiSrc);
  assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
  if (!c.ok) return;
  assert.equal(c.evalResult!.bodies.length, 5);
  const dsl = decompileStudioDocToBarocad(c.doc);
  assert.match(dsl, /\bbellows\s+round_hollow\b[^\n]*\bprofile=round\b[^\n]*\baxis=y\b/);
  assert.match(dsl, /\bbellows\s+round_expand\b[^\n]*\bprofile=round\b[^\n]*\baxis=x\b/);
  assert.match(dsl, /\bbellows\s+round_dense\b[^\n]*\bribs=32\b[^\n]*\bprofile=round\b/);
  assert.doesNotMatch(dsl, /\bbellows\s+sharp_default\b[^\n]*\bprofile=/);
  const vr = verifyBarocadScript(multiSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vr.ok, true, vr.errors.join('; '));
  assert.ok(vr.roundTripVolRelErr !== null && vr.roundTripVolRelErr <= 1e-6, `multi rtErr=${vr.roundTripVolRelErr}`);
});

test('#5859 pipe_flange hub=false and hub_h=0 build flat plate flanges mating flush with 0 interference and lossless round-trip', () => {
  const src = `
part manifold:
  pipe_flange sg_flange_bot od=54 t=4 bcd=42 bolt_d=3.4 bolt_count=6 bore=16 hub=false at=[-22, 0, 28.9]
  cylinder sight_glass d=26 h=44 anchor=base at=[-22, 0, 33]
  shell sight_glass t=2.4
  hollow_fill coolant_liquid tank=sight_glass wall=2.4 fill_ratio=0.68 clearance=0.2
  pipe_flange sg_flange_top od=54 t=4 bcd=42 bolt_d=3.4 bolt_count=6 bore=16 hub_h=0 rf_d=32 rf_h=1.5 at=[-22, 0, 77.1]
`;
  const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v.ok, true, `#5859 failed: ${v.errors.join('; ')}`);
  assert.equal(v.bodyCount, 4);
  assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v.roundTripVolRelErr}`);

  const c = compileBarocad(src);
  assert.equal(c.ok, true);
  if (c.ok) {
    const botFlange = c.evalResult!.bodies[0];
    const topFlange = c.evalResult!.bodies[3];
    // Flat flange without hub has exact thickness 4.0 mm (28.9..32.9) and with rf_h=1.5 has exact height 5.5 mm (77.1..82.6)
    assert.ok(Math.abs((botFlange.mesh.bounds.max[2] - botFlange.mesh.bounds.min[2]) - 4.0) < 1e-4);
    assert.ok(Math.abs((topFlange.mesh.bounds.max[2] - topFlange.mesh.bounds.min[2]) - 5.5) < 1e-4);
    const expectedFlatVol = Math.PI * (27 * 27 - 8 * 8 - 6 * 1.7 * 1.7) * 4;
    assert.ok(Math.abs(botFlange.volume! - expectedFlatVol) / expectedFlatVol < 1e-5);
    const clr = analyzeBarocadAssemblyClearance(c);
    assert.equal(clr.hasInterference, false, `unexpected flange interference: ${JSON.stringify(clr.overlappingPairs)}`);
    assert.match(decompileStudioDocToBarocad(c.doc), /pipe_flange manifold_sg_flange_bot .*hub_h=0/);
  }
});

test('#5963 worm + worm_wheel pair compiles and runs assembly clearance rapidly with strict watertight B-Reps', () => {
  const src = `
part worm_drive:
  worm_wheel ww teeth=24 module=2.0 starts=1 d1=22 face=12 bore=8 at=[0, 0, 0]
  worm wm module=2.0 starts=1 length=36 wheel=ww bore=6
`;
  const tCompile0 = performance.now();
  const compiled = compileBarocad(src, 'worm-pair-5963.barocad');
  const compileMs = performance.now() - tCompile0;
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;

  const tClr0 = performance.now();
  const clearance = analyzeBarocadAssemblyClearance(compiled, { maxDistanceMm: 2.0 });
  const clearanceMs = performance.now() - tClr0;
  assert.ok(compileMs < 25_000, `worm+worm_wheel compile took ${compileMs.toFixed(0)} ms (expected < 25000 ms)`);
  assert.ok(clearanceMs < 5_000, `worm+worm_wheel clearance took ${clearanceMs.toFixed(0)} ms (expected < 5000 ms, previously >71s hang)`);
  assert.equal((clearance.coplanarOverlaps ?? []).length, 0);
  // R2 (#5963): colliding high-complexity NURBS pair must honestly surface exactVolumeDeferredCount & warning even for 2 bodies.
  assert.equal(clearance.hasInterference, true);
  assert.ok((clearance.exactVolumeDeferredCount ?? 0) >= 1, `expected exactVolumeDeferredCount >= 1, got ${JSON.stringify(clearance)}`);
  assert.equal(clearance.overlappingPairs[0]?.exactVolumeDeferred, true);
  assert.ok((clearance.warnings ?? []).some((w) => /deferred/i.test(w)), `expected explicit deferred-volume warning, got ${JSON.stringify(clearance.warnings)}`);

  // R2 (#5963): check interference(worm_drive.ww, worm_drive.wm) == 0 must NEVER falsely pass when bodies collide with deferred exact volume.
  const chkCompiled = compileBarocad(`${src}\ncheck interference(worm_drive.ww, worm_drive.wm) == 0\n`, 'worm-check-5963.barocad');
  assert.equal(chkCompiled.ok, true, chkCompiled.ok ? '' : chkCompiled.errors.join('; '));
  if (chkCompiled.ok) {
    assert.equal(chkCompiled.checks.length, 1);
    assert.equal(chkCompiled.checks[0].passed, false, 'colliding worm pair must NOT falsely pass check interference == 0');
    assert.ok(Number.isNaN(chkCompiled.checks[0].lhs), `expected NaN lhs for deferred collision volume, got ${chkCompiled.checks[0].lhs}`);
    assert.match(chkCompiled.checks[0].note ?? '', /exact interference volume deferred/i);
    assert.ok(chkCompiled.warnings.some((w) => /exact interference volume deferred/i.test(w)));
  }

  const breps = partBreps(compiled.doc);
  assert.equal(breps.length, 2);
  const vols = breps.map(({ key, brep }) => {
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `strict checkBrep failed on ${key}: ${chk.issues.join('; ')}`);
    const mp = brepMassProperties(brep, 1);
    assert.ok(Number.isFinite(mp.volume) && mp.volume > 10_000, `unexpected volume on ${key}: ${mp.volume}`);
    return mp.volume;
  });
  assert.ok(Math.abs(vols[0] - 21764.79) < 25, `worm_wheel volume drift: ${vols[0]}`);
  assert.ok(Math.abs(vols[1] - 12742.83) < 25, `worm volume drift: ${vols[1]}`);

  // Confirm pure-planar overlapping boxes still report exact non-zero intersection volume (no regression from #5963).
  const planarOverlap = compileBarocad('box a size=[20, 20, 10] at=[0, 0, 5]\nbox b size=[20, 20, 10] at=[15, 0, 5]');
  assert.equal(planarOverlap.ok, true);
  if (planarOverlap.ok) {
    const pClr = analyzeBarocadAssemblyClearance(planarOverlap, { maxDistanceMm: 2.0 });
    assert.equal(pClr.hasInterference, true);
    assert.ok(Math.abs(pClr.totalInterferenceVolumeMm3 - 5 * 20 * 10) < 0.5, `expected exact 1000 mm^3 overlap, got ${pClr.totalInterferenceVolumeMm3}`);
  }
});

test('#5854 flex_pipe natural gravity drape (sag=4..20, vertical, explicit dir_from) compiles watertight and round-trips losslessly', () => {
  const cases = [
    [
      'repro sag=12 across 77mm 3D span',
      'material cable_mat base="#1e293b" metalness=0.1 roughness=0.65\nflex_pipe power_cable from=[-16,0,18] to=[40,10,70] r=2.0 sag=12 material=cable_mat',
    ],
    [
      'repro sag=4 across 77mm 3D span',
      'flex_pipe power_cable from=[-16,0,18] to=[40,10,70] r=2.0 sag=4',
    ],
    [
      'hollow sag=15 without explicit length',
      'flex_pipe hose from=[-16,0,18] to=[40,10,70] r=3.0 wall=0.8 sag=15',
    ],
    [
      'vertical sagged span bows sideways without cusping',
      'flex_pipe drop from=[0,0,0] to=[0,0,80] r=2.0 sag=10',
    ],
    [
      'explicit upward dir_from/dir_to with sag=12 without length avoids cusp',
      'flex_pipe arch from=[0,0,0] to=[80,0,0] r=2.0 sag=12 dir_from=[0,0,1] dir_to=[0,0,-1]',
    ],
    [
      'forward dir_from without dir_to mirrors across chord midplane (sag=8, no hairpin cusp)',
      'flex_pipe c from=[0, 0, 20] to=[100, 20, 25] r=3 sag=8 dir_from=[1, 0, 0.5]',
    ],
    [
      'forward dir_from without dir_to mirrors across chord midplane (sag=0, no hairpin cusp)',
      'flex_pipe c from=[0, 0, 20] to=[100, 20, 25] r=3 sag=0 dir_from=[1, 0, 0.5]',
    ],
  ] as const;

  for (const [label, src] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5854 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `#5854 [${label}] body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5854 [${label}] rtErr=${res.roundTripVolRelErr}`);
    const comp = compileBarocad(src);
    assert.equal(comp.ok, true);
    if (comp.ok) {
      const breps = partBreps(comp.doc);
      assert.equal(breps[0].brep.shells.filter((s) => !s.closed).length, 0, `#5854 [${label}] openShells`);
    }
  }

  // Quantitative curvature & exact Pappus volume on the exact #5854 repro
  const repro = compileBarocad('flex_pipe power_cable from=[-16,0,18] to=[40,10,70] r=2.0 sag=12');
  assert.equal(repro.ok, true);
  if (repro.ok && repro.evalResult?.ok) {
    const fp = repro.flexPipes[0];
    assert.ok(fp.resolvedMinBendR > 30, `expected smooth R_min > 30 mm, got ${fp.resolvedMinBendR}`);
    const expectedVol = Math.PI * 4 * fp.resolvedArcLength;
    const actualVol = repro.evalResult.bodies[0].volume ?? 0;
    assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-4);
  }
});

test('#5858 curved bellows path=<sketchId> (hollow elbow, tapered round, open spline, straight parity) compiles watertight with exact STEP and round-trip parity', () => {
  const cases = [
    [
      'repro hollow elbow with corner_r=8 < r_base=10',
      [
        'material ss_mat base="#cfd6de" metalness=0.92 roughness=0.25',
        'sketch elbow_path on xz:',
        '  path [[0,0],[20,0],[35,15],[35,35]] corner_r=8',
        'bellows flex_joint r_base=10 r_tip=10 ribs=6 path=elbow_path wall=1.2 amplitude=2.5 material=ss_mat',
      ].join('\n'),
    ],
    [
      'tapered solid round curved bellows with rot/at',
      [
        'sketch elbow_path on xz:',
        '  path [[0,0],[30,0],[55,25],[55,55]] corner_r=18',
        'bellows flex_round r_base=12 r_tip=8 ribs=5 path=elbow_path amplitude=2.0 profile=round at=[10,5,0] rot=[0,0,30]',
      ].join('\n'),
    ],
    [
      'hollow curved bellows along open spline path',
      [
        'sketch s_path on xy:',
        '  spline [[0,0],[30,10],[60,-10],[90,0]] closed=false',
        'bellows hose r_base=8 r_tip=8 ribs=8 path=s_path wall=1.0 amplitude=1.8',
      ].join('\n'),
    ],
  ] as const;

  for (const [label, src] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5858 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1, `#5858 [${label}] body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5858 [${label}] rtErr=${res.roundTripVolRelErr}`);
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true);
    if (compiled.ok) {
      const stepText = exportStudioStep(compiled.doc, { name: 'barocad_test' }).text;
      const manifold = verifyStepClosedShellManifold(stepText);
      assert.equal(manifold.valid, true, `#5858 [${label}] STEP manifold failed: ${JSON.stringify(manifold)}`);
    }
  }

  // Straight-path curved bellows volume matches axisymmetric straight bellows identically
  const parity = compileBarocad([
    'sketch st on xz:',
    '  path [[0,0],[0,60]]',
    'bellows b_curved r_base=10 r_tip=10 ribs=6 path=st wall=1.2 amplitude=2.5',
    'bellows b_straight r_base=10 r_tip=10 ribs=6 length=60 wall=1.2 amplitude=2.5 at=[40,0,0]',
  ].join('\n'));
  assert.equal(parity.ok, true, parity.ok ? '' : parity.errors.join('; '));
  if (parity.ok && parity.evalResult?.ok) {
    const vCurved = parity.evalResult.bodies[0].volume ?? 0;
    const vStraight = parity.evalResult.bodies[1].volume ?? 0;
    assert.ok(vCurved > 3000 && Math.abs(vCurved - vStraight) / vStraight < 1e-6, `curved=${vCurved} vs straight=${vStraight}`);
  }

  // #6046: bellows path= accepts open move/line/arc/bezier chain sketches (strict B-Rep + STEP manifold + lossless RT)
  for (const [label, src] of [
    [
      'move+arc open chain',
      [
        'sketch s_arc on xz:',
        '  move [0, 0]',
        '  arc to=[40, 40] r=40 cw=true',
        'bellows elbow_boot r_base=9 r_tip=9 ribs=5 path=s_arc wall=1.2 amplitude=1.8',
      ].join('\n'),
    ],
    [
      'move+line+arc+line open chain',
      [
        'sketch s_chain on xy:',
        '  move [0, 0]',
        '  line [25, 0]',
        '  arc to=[50, 25] r=25 cw=false',
        '  line [50, 50]',
        'bellows duct_boot r_base=8 r_tip=7 ribs=7 path=s_chain wall=1.0 amplitude=1.6',
      ].join('\n'),
    ],
  ] as const) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#6046 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6046 [${label}] rtErr=${res.roundTripVolRelErr}`);
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true);
    if (compiled.ok) {
      const stepText = exportStudioStep(compiled.doc, { name: 'barocad_test' }).text;
      const manifold = verifyStepClosedShellManifold(stepText);
      assert.equal(manifold.valid, true, `#6046 [${label}] STEP manifold failed: ${JSON.stringify(manifold)}`);
    }
  }
});

test('#5867: clevis_fork and pillow_block scale omitted optional defaults proportionally to authored dimensions and round-trip losslessly', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['clevis_fork small shank_d=12', 'clevis_fork cf len=32 w=20 h=18 slot_w=10 slot_d=18 pin_d=8 shank_d=12 shank_len=14'],
    ['clevis_fork shank_len=0', 'clevis_fork cf len=32 w=20 h=18 slot_w=10 slot_d=18 pin_d=8 shank_len=0'],
    ['pillow_block compact base_len=76', 'pillow_block pb bore=16 housing_od=36 center_h=28 housing_w=20 base_len=76 base_w=24 base_t=10 bolt_d=8'],
    ['pillow_block tight base_len=70', 'pillow_block pb bore=16 housing_od=36 center_h=28 housing_w=20 base_len=70 base_w=24 base_t=10 bolt_d=8'],
  ];
  for (const [label, src] of cases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5867 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1);
    assert.ok((res.totalVolumeMm3 ?? 0) > 1000, `#5867 [${label}] volume=${res.totalVolumeMm3}`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5867 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('#6099: COTS standard parts macros (hex_fitting, elbow_fitting, rubber_foot, toggle_switch, control_knob) produce watertight manifold B-Rep, exact volumes, named anchors, and lossless round-trips + render edge_bevel', () => {
  // 1. All 5 COTS macros across variants: strictBrep + round-trip + STEP closed-shell manifold
  const coreCases: readonly (readonly [string, string])[] = [
    ['hex_fitting full', 'hex_fitting hf af=22 h=14 bore=10 collar_d=16 collar_h=6 chamfer=true'],
    ['hex_fitting plain unchamfered', 'hex_fitting hf af=18 h=10 chamfer=false axis=x'],
    ['elbow_fitting 90deg hex', 'elbow_fitting ef bore=10 od=16 hex_af=20 leg1=24 leg2=24 angle=90'],
    ['elbow_fitting 45deg plain', 'elbow_fitting ef bore=8 od=14 leg1=20 leg2=18 angle=45 axis=y'],
    ['elbow_fitting 60deg hex', 'elbow_fitting ef bore=8 od=14 hex_af=20 angle=60 axis=y'],
    ['elbow_fitting 120deg hex', 'elbow_fitting ef bore=8 od=14 hex_af=20 angle=120 axis=x'],
    ['elbow_fitting 135deg', 'elbow_fitting ef bore=8 od=14 angle=135 anchor=port1'],
    ['rubber_foot full', 'rubber_foot rf od=26 h=14 taper_deg=10 recess_d=11 bolt_d=5'],
    ['rubber_foot solid zero-taper', 'rubber_foot rf od=20 h=10 taper_deg=0 axis=x anchor=top'],
    ['toggle_switch default', 'toggle_switch ts'],
    ['toggle_switch tilted neg no-nut', 'toggle_switch ts bushing_d=12 bushing_h=9 lever_len=19 lever_angle=-30 nut=false axis=y'],
    ['control_knob skirted', 'control_knob ck od=22 h=18 style=skirted skirt_d=28 skirt_h=4 bore=6 pointer=true'],
    ['control_knob fluted', 'control_knob ck od=22 h=18 style=fluted bore=6 pointer=true axis=x'],
    ['control_knob knurled', 'control_knob ck od=22 h=18 style=knurled bore=6 pointer=true axis=y'],
    ['control_knob knurled micro high-bore', 'control_knob ck od=4 h=6 style=knurled bore=2.75 pointer=false'],
  ];

  for (const [label, src] of coreCases) {
    const rt = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt.ok, true, `#6099 [${label}] verify failed: ${rt.errors.join('; ')}`);
    assert.equal(rt.bodyCount, 1);
    assert.ok((rt.totalVolumeMm3 ?? 0) > 10, `#6099 [${label}] expected positive volume, got ${rt.totalVolumeMm3}`);
    assert.ok((rt.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6099 [${label}] rtErr=${rt.roundTripVolRelErr}`);
    const comp = compileBarocad(src);
    assert.equal(comp.ok, true);
    if (comp.ok) {
      assert.equal(comp.warnings.length, 0, `#6099 [${label}] unexpected warnings: ${comp.warnings.join('; ')}`);
      const step = exportStudioStep(comp.doc, { name: 'cots_test' }).text;
      const m = verifyStepClosedShellManifold(step);
      assert.equal(m.valid, true, `#6099 [${label}] STEP manifold invalid: ${JSON.stringify(m)}`);
    }
  }

  // 2. Quantitative closed-form / monotonic volume checks
  const volOf = (src: string): number => {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
    if (!c.ok) return 0;
    const ev = evaluateDoc(c.doc, 1);
    assert.equal(ev.ok, true);
    return ev.ok ? (ev.bodies[0].volume ?? 0) : 0;
  };

  // hex_fitting: exact unchamfered hex prism volume (sqrt(3)/2 * af^2 * h), chamfer removes corners, bore removes cylinder, collar adds mass
  const vHexRaw = volOf('hex_fitting h1 af=20 h=12 chamfer=false');
  const expectedHexRaw = (Math.sqrt(3) / 2) * 20 * 20 * 12;
  assert.ok(Math.abs(vHexRaw - expectedHexRaw) / expectedHexRaw < 1e-6, `raw hex vol=${vHexRaw} vs ${expectedHexRaw}`);
  const vHexCh = volOf('hex_fitting h1 af=20 h=12 chamfer=true');
  assert.ok(vHexCh < vHexRaw && vHexCh > vHexRaw * 0.88, `chamfered hex vol=${vHexCh} vs raw=${vHexRaw}`);
  const vHexBore = volOf('hex_fitting h1 af=20 h=12 chamfer=false bore=10');
  const expectedBoreVol = expectedHexRaw - Math.PI * 25 * 12;
  assert.ok(Math.abs(vHexBore - expectedBoreVol) / expectedBoreVol < 1e-4, `bored hex vol=${vHexBore} vs ${expectedBoreVol}`);
  const vHexCollar = volOf('hex_fitting h1 af=20 h=12 chamfer=true bore=10 collar_d=16 collar_h=6');
  assert.ok(vHexCollar > volOf('hex_fitting h1 af=20 h=12 chamfer=true bore=10') + 400);

  // elbow_fitting: hex_af adds mass, larger bore removes mass
  const vElbowPlain = volOf('elbow_fitting e1 bore=10 od=16 leg1=26 leg2=26');
  const vElbowHex = volOf('elbow_fitting e1 bore=10 od=16 hex_af=20 leg1=26 leg2=26');
  const vElbowSmallBore = volOf('elbow_fitting e1 bore=6 od=16 leg1=26 leg2=26');
  assert.ok(vElbowHex > vElbowPlain + 1200, `hex elbow ${vElbowHex} should exceed plain ${vElbowPlain}`);
  assert.ok(vElbowSmallBore > vElbowPlain + 1500, `smaller bore ${vElbowSmallBore} should exceed ${vElbowPlain}`);

  // rubber_foot: zero-taper solid cylinder close to pi*r^2*h (minus subtle bottom chamfer), recess & bolt reduce volume
  const vFootSolid = volOf('rubber_foot f1 od=24 h=12 taper_deg=0');
  const vFootTaper = volOf('rubber_foot f1 od=24 h=12 taper_deg=10');
  const vFootRecess = volOf('rubber_foot f1 od=24 h=12 taper_deg=10 recess_d=10 bolt_d=5');
  assert.ok(vFootSolid > Math.PI * 144 * 12 * 0.96 && vFootSolid < Math.PI * 144 * 12);
  assert.ok(vFootTaper < vFootSolid - 400);
  assert.ok(vFootRecess < vFootTaper - 300);

  // toggle_switch & control_knob feature deltas
  assert.ok(volOf('toggle_switch t1 nut=true') > volOf('toggle_switch t1 nut=false') + 50);
  assert.ok(volOf('control_knob k1 od=22 h=18 style=skirted pointer=true') > volOf('control_knob k1 od=22 h=18 style=skirted pointer=false'));
  assert.ok(volOf('control_knob k1 od=22 h=18 style=fluted bore=0') > volOf('control_knob k1 od=22 h=18 style=fluted bore=6') + 250);

  // 3. Named anchor positions, part/place scoping, and anchor chaining (`at=ef1.port2`)
  const anchorSrc = [
    'material brass preset=brass_turned',
    'material rubber preset=rubber_matte',
    'material chrome preset=chrome_mirror',
    'elbow_fitting ef1 bore=10 od=16 hex_af=20 leg1=24 leg2=28 angle=90 at=[10, 20, 30] anchor=corner material=brass',
    'hex_fitting hf_chained af=20 h=10 bore=10 collar_d=14 collar_h=5 axis=x at=ef1.port2 anchor=base material=brass',
    'rubber_foot rf1 od=24 h=12 at=[0, 40, 0] anchor=base material=rubber',
    'toggle_switch ts1 bushing_d=10 bushing_h=8 lever_len=16 lever_angle=30 at=[40, 40, 0] anchor=base material=chrome',
    'control_knob ck1 od=20 h=16 style=skirted at=[80, 40, 0] anchor=base material=chrome',
    'part p_sub:',
    '  hex_fitting sub_hf af=16 h=8',
    'place p_sub as inst1 at=[100, 0, 5]',
  ].join('\n');
  const anchorComp = compileBarocad(anchorSrc);
  assert.equal(anchorComp.ok, true, anchorComp.ok ? '' : anchorComp.errors.join('; '));
  if (anchorComp.ok) {
    const a = anchorComp.anchors;
    assert.ok(a['ef1.corner'] && a['ef1.port1'] && a['ef1.port2'] && a['ef1.center']);
    assert.ok(Math.abs(a['ef1.port1'].at[0] - 10) < 1e-6 && Math.abs(a['ef1.port1'].at[2] - 6) < 1e-6);
    assert.ok(Math.abs(a['ef1.port2'].at[0] - 38) < 1e-6 && Math.abs(a['ef1.port2'].at[2] - 30) < 1e-6);
    // Chained hex_fitting along +X starting at ef1.port2 [38, 20, 30] with totalH = 15 -> top & collar_top at [53, 20, 30]
    assert.ok(a['hf_chained.collar_top']);
    assert.ok(Math.abs(a['hf_chained.collar_top'].at[0] - 53) < 1e-6 && Math.abs(a['hf_chained.collar_top'].at[1] - 20) < 1e-6);
    assert.ok(a['rf1.base'] && a['rf1.top'] && a['rf1.center']);
    assert.ok(Math.abs(a['rf1.top'].at[2] - 12) < 1e-6);
    assert.ok(a['ts1.panel'] && a['ts1.base'] && a['ts1.tip'] && a['ts1.center']);
    assert.ok(Math.abs(a['ts1.tip'].at[0] - (40 + 16 * Math.sin(Math.PI / 6))) < 1e-5);
    assert.ok(a['ck1.base'] && a['ck1.top'] && a['ck1.center']);
    assert.ok(Math.abs(a['ck1.top'].at[2] - 16) < 1e-6);
    assert.ok(a['inst1.sub_hf.top'] && Math.abs(a['inst1.sub_hf.top'].at[2] - 13) < 1e-6);
  }

  // 4. Strict invalid parameter refusals
  for (const bad of [
    'hex_fitting h af=10 h=8 bore=9.5',
    'hex_fitting h af=10 h=8 collar_d=8',
    'hex_fitting h af=10 h=8 collar_h=4',
    'hex_fitting h af=10 h=8 bore=6 collar_d=6 collar_h=4',
    'hex_fitting h af=10 h=8 bogus=1',
    'elbow_fitting e bore=10 od=10',
    'elbow_fitting e bore=10 od=16 angle=30',
    'elbow_fitting e bore=10 od=16 angle=150',
    'elbow_fitting e bore=10 od=16 hex_af=15',
    'elbow_fitting e bore=10 od=16 leg1=4',
    'elbow_fitting e bore=10 od=16 anchor=bogus',
    'rubber_foot r od=20 h=10 taper_deg=-1',
    'rubber_foot r od=20 h=10 taper_deg=45',
    'rubber_foot r od=20 h=10 recess_d=19',
    'rubber_foot r od=20 h=10 recess_d=10 bolt_d=10',
    'toggle_switch t lever_angle=50',
    'toggle_switch t lever_angle=-50',
    'toggle_switch t axis=w',
    'control_knob k od=20 h=16 style=bogus',
    'control_knob k od=20 h=16 bore=15',
    'control_knob k od=20 h=16 style=fluted skirt_d=24',
    'control_knob k od=20 h=16 skirt_d=24 skirt_h=0',
    'control_knob k od=20 h=16 skirt_d=18 skirt_h=4',
    'control_knob k od=20 h=16 skirt_d=26 skirt_h=12',
    'hex_fitting dup af=16 h=8\nhex_fitting dup af=16 h=8',
  ]) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for: ${bad}`);
  }

  // 5. #6098 Part 1: render: edge_bevel=<0..1.5> parsing, persistence in doc.render.materials, round-trip, and bounds refusal
  for (const [src, expected] of [
    ['box b size=[20, 20, 20]\nrender:\n  edge_bevel=0.35', 0.35],
    ['box b size=[20, 20, 20]\nrender:\n  edge_bevel 0', 0],
    ['box b size=[20, 20, 20]\nrender:\n  edge_bevel=1.5', 1.5],
  ] as const) {
    const comp = compileBarocad(src);
    assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
    if (comp.ok) {
      assert.equal(comp.render?.edgeBevelMm, expected);
      assert.equal(comp.doc.render?.materials?.['barocad:edgeBevelMm'], String(expected));
      const dec = decompileStudioDocToBarocad(comp.doc);
      assert.match(dec, new RegExp(`edge_bevel ${String(expected).replace('.', '\\.')}`));
      const rt = verifyBarocadScript(src, { checkRoundTrip: true });
      assert.equal(rt.ok, true, rt.errors.join('; '));
    }
  }
  for (const badEb of [
    'box b size=[20, 20, 20]\nrender:\n  edge_bevel=-0.1',
    'box b size=[20, 20, 20]\nrender:\n  edge_bevel=1.6',
    'box b size=[20, 20, 20]\nrender:\n  edge_bevel=1/0',
  ]) {
    assert.equal(compileBarocad(badEb).ok, false, `expected edge_bevel refusal for: ${badEb}`);
  }

  // 6. Adversarial R2 edge cases: 135-deg hex elbow round-trip, collar_top/panel anchors, thin knob & micro pointer clamps, shallow switch angled lever
  for (const axis of ['z', 'x', 'y'] as const) {
    const rt135 = verifyBarocadScript(
      `elbow_fitting ef bore=8 od=14 hex_af=20 angle=135 axis=${axis}`,
      { strictBrep: true, checkRoundTrip: true },
    );
    assert.equal(rt135.ok, true, `elbow 135 hex_af=20 axis=${axis}: ${rt135.errors.join('; ')}`);
    assert.ok((rt135.roundTripVolRelErr ?? Infinity) <= 1e-6);
  }

  const hfCollarTop = compileBarocad('hex_fitting hf af=20 h=10 collar_d=14 collar_h=5 anchor=collar_top at=[0, 0, 15]');
  assert.equal(hfCollarTop.ok, true, hfCollarTop.ok ? '' : hfCollarTop.errors.join('; '));
  if (hfCollarTop.ok && hfCollarTop.evalResult?.ok) {
    const b = hfCollarTop.evalResult.bodies[0].mesh.bounds;
    assert.ok(Math.abs(b.min[2] - 0) < 1e-4 && Math.abs(b.max[2] - 15) < 1e-4, `collar_top boundsZ=[${b.min[2]}, ${b.max[2]}]`);
    assert.ok(Math.abs(hfCollarTop.anchors['hf.collar_top'].at[2] - 15) < 1e-6);
  }

  const tsPanel = compileBarocad('toggle_switch ts bushing_d=12 bushing_h=9 lever_len=19 lever_angle=22 anchor=panel at=[0, 0, 10]');
  assert.equal(tsPanel.ok, true, tsPanel.ok ? '' : tsPanel.errors.join('; '));
  if (tsPanel.ok && tsPanel.evalResult?.ok) {
    const b = tsPanel.evalResult.bodies[0].mesh.bounds;
    assert.ok(Math.abs(b.min[2] - 10) < 1e-4, `panel anchor minZ=${b.min[2]} expected 10`);
    assert.ok(Math.abs(tsPanel.anchors['ts.panel'].at[2] - 10) < 1e-6);
  }

  const thinKnob = compileBarocad('control_knob ck od=20 h=1.5 style=knurled pointer=false');
  assert.equal(thinKnob.ok, true, thinKnob.ok ? '' : thinKnob.errors.join('; '));
  if (thinKnob.ok && thinKnob.evalResult?.ok) {
    const b = thinKnob.evalResult.bodies[0].mesh.bounds;
    assert.ok(b.min[2] >= -1e-4 && b.max[2] <= 1.5 + 1e-4, `thin knurled knob boundsZ=[${b.min[2]}, ${b.max[2]}]`);
  }

  const microKnob = compileBarocad('control_knob ck od=5 h=6 style=skirted pointer=true');
  assert.equal(microKnob.ok, true, microKnob.ok ? '' : microKnob.errors.join('; '));
  if (microKnob.ok && microKnob.evalResult?.ok) {
    // Every vertex above the top cap (z > 6.02) belongs to the pointer bar and must lie strictly inside rFlatCap (1.80 mm)
    const pos = microKnob.evalResult.bodies[0].mesh.positions;
    let maxPtrR = 0;
    let ptrVerts = 0;
    for (let i = 0; i < pos.length; i += 3) {
      if (pos[i + 2] > 6.02) {
        ptrVerts++;
        maxPtrR = Math.max(maxPtrR, Math.hypot(pos[i], pos[i + 1]));
      }
    }
    assert.ok(ptrVerts > 0, 'expected pointer vertices above z=6');
    assert.ok(maxPtrR < 1.80, `micro knob pointer radius ${maxPtrR.toFixed(4)} must stay strictly inside flat cap r=1.80 mm`);
  }

  for (const ang of [45, -45] as const) {
    const shallowSrc = `toggle_switch ts bushing_d=12 bushing_h=3 lever_len=14 lever_angle=${ang}`;
    const shallowComp = compileBarocad(shallowSrc);
    assert.equal(shallowComp.ok, true, shallowComp.ok ? '' : shallowComp.errors.join('; '));
    if (shallowComp.ok && shallowComp.evalResult?.ok) {
      const b = shallowComp.evalResult.bodies[0].mesh.bounds;
      assert.ok(b.min[2] >= -1e-4, `shallow toggle_switch angle=${ang} minZ=${b.min[2]} must be >= 0`);
    }
    const shallowRt = verifyBarocadScript(shallowSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(shallowRt.ok, true, shallowRt.errors.join('; '));
  }
});

test('#5833, #5842, #5855: tube/annulus, clamp_ring, and panel_socket macros compile strict watertight B-Rep, exact volumes, lossless fixed-point RT, optical-liquid containment, and zero-interference assemblies', () => {
  // 1. All 3 macros across axis=x|y|z, rot=[...], anchors, and variants: strictBrep + openShells=0 + fixed-point RT + STEP manifold
  const macroCases: readonly (readonly [string, string])[] = [
    ['tube plain z', 'tube t1 od=38 id=34 h=5'],
    ['tube r_out/r_in x rot', 'tube t2 r_out=19 r_in=17 h=5 axis=x anchor=bottom rot=[15, 25, 35] at=[5, -4, 12]'],
    ['annulus chamfer y rot', 'annulus a1 od=38 id=30 h=8 chamfer=1.0 axis=y anchor=top rot=[10, -20, 30]'],
    ['tube thin wall chamfer', 'tube t3 od=20.4 id=20.0 h=10 chamfer=0.1'],
    ['clamp_ring full z', 'clamp_ring cr1 id=24 od=34 h=14'],
    ['clamp_ring full x ear_mid rot', 'clamp_ring cr2 id=20 od=30 h=12 slit=2.5 ear_len=10 ear_t=4.0 bolt_d=4.2 axis=x anchor=ear_mid rot=[12, 18, -22] at=[4, 8, -2]'],
    ['clamp_ring stepped ear_h<h y rot', 'clamp_ring cr3 id=24 od=36 h=18 ear_h=10 ear_len=11 ear_t=4.5 bolt_d=4.2 axis=y anchor=top rot=[0, 15, 25]'],
    ['clamp_ring no bolt', 'clamp_ring cr4 id=16 od=24 h=10 bolt_d=0 anchor=bottom'],
    ['clamp_ring micro', 'clamp_ring cr5 id=1 od=2 h=4'],
    ['panel_socket 8-pin octal z', 'panel_socket ps1 od=28 body_d=22 bore_d=10 flange_h=2.5 body_h=5.5 pin_count=8'],
    ['panel_socket 9-pin noval x rot', 'panel_socket ps2 od=24 body_d=18 bore_d=6 flange_h=2.0 body_h=6.0 pin_count=9 pin_ring_d=12 pin_d=1.4 axis=x anchor=center rot=[15, -10, 20] at=[3, 4, 5]'],
    ['panel_socket 0-pin blind y rot', 'panel_socket ps3 od=26 body_d=20 bore_d=0 flange_h=3.0 body_h=5.0 pin_count=0 axis=y anchor=top rot=[20, 0, -15]'],
    ['panel_socket 12-pin', 'panel_socket ps4 od=36 body_d=28 bore_d=10 flange_h=3.0 body_h=6.0 pin_count=12'],
  ];

  for (const [label, src] of macroCases) {
    const comp = compileBarocad(src);
    assert.equal(comp.ok, true, `[${label}] compile failed: ${comp.ok ? '' : comp.errors.join('; ')}`);
    if (!comp.ok) continue;
    assert.equal(comp.warnings.length, 0, `[${label}] warnings: ${comp.warnings.join('; ')}`);
    const breps = partBreps(comp.doc);
    assert.equal(breps.length, 1, `[${label}] expected 1 B-Rep`);
    for (const { key, brep } of breps) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `[${label}] strict checkBrep failed on ${key}: ${rep.issues.join('; ')}`);
      assert.equal(brep.shells.filter((s) => !s.closed).length, 0, `[${label}] openShells must be 0`);
    }
    const fp = verifyBarocadRoundTripFixedPoint(src);
    assert.equal(fp.ok, true, `[${label}] fixed-point RT failed: ${fp.errors.join('; ')}`);
    assert.ok(fp.volRelErr <= 1e-6, `[${label}] volRelErr=${fp.volRelErr}`);
    assert.ok(fp.maxAabbDiffMm <= 1e-3, `[${label}] maxAabbDiffMm=${fp.maxAabbDiffMm}`);
    assert.equal(fp.stepManifold?.valid, true, `[${label}] STEP manifold invalid`);
  }

  // 2. Closed-form analytic volume checks (Pillar 5)
  const volOf = (src: string): number => {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
    if (!c.ok) return 0;
    const ev = evaluateDoc(c.doc, 1);
    assert.equal(ev.ok, true);
    return ev.ok ? (ev.bodies[0].volume ?? 0) : 0;
  };

  // tube plain & chamfered exact Pappus volumes
  const vTubePlain = volOf('tube t od=38 id=34 h=5');
  const expTubePlain = Math.PI * (19 * 19 - 17 * 17) * 5;
  assert.ok(Math.abs(vTubePlain - expTubePlain) / expTubePlain < 1e-6, `tube plain vol=${vTubePlain} vs ${expTubePlain}`);
  const vTubeCh = volOf('annulus a od=38 id=30 h=8 chamfer=1.0');
  const expTubeCh = Math.PI * (19 * 19 - 15 * 15) * 8 - 2 * Math.PI * 1.0 * 1.0 * (19 - 1.0 / 3);
  assert.ok(Math.abs(vTubeCh - expTubeCh) / expTubeCh < 1e-6, `tube chamfer vol=${vTubeCh} vs ${expTubeCh}`);

  // clamp_ring exact closed-form volume (both bolt_d=0 and bolt_d=4.2)
  const rInC = 12, rOutC = 17, hC = 14, halfSlitC = 1.0, earTC = 4.25, earLenC = 9.24;
  const halfEarC = halfSlitC + earTC;
  const xInC = Math.sqrt(rInC * rInC - halfSlitC * halfSlitC);
  const xAttC = Math.sqrt(rOutC * rOutC - halfEarC * halfEarC);
  const xEndC = rOutC + earLenC;
  const areaOutC = rOutC * rOutC * (Math.PI - Math.asin(halfEarC / rOutC)) + xAttC * halfEarC + (xEndC - xAttC) * 2 * halfEarC;
  const areaInC = rInC * rInC * (Math.PI - Math.asin(halfSlitC / rInC)) + xInC * halfSlitC + (xEndC - xInC) * 2 * halfSlitC;
  const expClampNoBolt = (areaOutC - areaInC) * hC;
  const expClampBolt = expClampNoBolt - Math.PI * 2.1 * 2.1 * (2 * earTC);
  const vClampNoBolt = volOf('clamp_ring c id=24 od=34 h=14 slit=2.0 ear_len=9.24 ear_t=4.25 bolt_d=0');
  const vClampBolt = volOf('clamp_ring c id=24 od=34 h=14 slit=2.0 ear_len=9.24 ear_t=4.25 bolt_d=4.2');
  assert.ok(Math.abs(vClampNoBolt - expClampNoBolt) / expClampNoBolt < 1e-5, `clamp no-bolt vol=${vClampNoBolt} vs ${expClampNoBolt}`);
  assert.ok(Math.abs(vClampBolt - expClampBolt) / expClampBolt < 1e-4, `clamp bolt vol=${vClampBolt} vs ${expClampBolt}`);

  // panel_socket exact closed-form volume (flange + barrel - chamfers - center bore - 8 pin holes)
  const rFl = 14, rBd = 11, rBo = 5, flH = 2.5, bdH = 5.5, totH = 8.0, rPinS = 0.8;
  const cFl = 0.5, cBd = 0.55;
  const expSock =
    Math.PI * (rFl * rFl * flH + rBd * rBd * bdH - rBo * rBo * totH) -
    Math.PI * cFl * cFl * (rFl - cFl / 3) -
    Math.PI * cBd * cBd * (rBd - cBd / 3) -
    8 * Math.PI * rPinS * rPinS * totH;
  const vSock = volOf('panel_socket ps od=28 body_d=22 bore_d=10 flange_h=2.5 body_h=5.5 pin_count=8 pin_d=1.6');
  assert.ok(Math.abs(vSock - expSock) / expSock < 1e-4, `panel_socket vol=${vSock} vs ${expSock}`);

  // 3. Anchors & flange_bottom Z=0 verification
  const anchorCheck = compileBarocad([
    'tube t1 od=30 id=20 h=10 at=[0, 0, 5] anchor=bottom',
    'clamp_ring cr1 id=20 od=30 h=10 slit=2 ear_len=10 ear_t=4 bolt_d=4 at=[40, 0, 10] anchor=ear_mid',
    'panel_socket ps1 od=28 body_d=22 bore_d=10 flange_h=2.5 body_h=5.5 pin_count=8 at=[-26, -8, 28] anchor=flange_bottom',
    'part unit:',
    '  tube ring od=20 id=12 h=6 anchor=bottom',
    'place unit as u1 at=[100, 0, 10]',
  ].join('\n'));
  assert.equal(anchorCheck.ok, true, anchorCheck.ok ? '' : anchorCheck.errors.join('; '));
  if (anchorCheck.ok && anchorCheck.evalResult?.ok) {
    assert.ok(Math.abs(anchorCheck.anchors['t1.bottom'].at[2] - 5) < 1e-6);
    assert.ok(Math.abs(anchorCheck.anchors['t1.top'].at[2] - 15) < 1e-6);
    // clamp_ring anchored at ear_mid=[40,0,10]: center sits at x = 40 - (15 + 5) = 20
    assert.ok(Math.abs(anchorCheck.anchors['cr1.ear_mid'].at[0] - 40) < 1e-6);
    assert.ok(Math.abs(anchorCheck.anchors['cr1.center'].at[0] - 20) < 1e-6);
    assert.ok(Math.abs(anchorCheck.anchors['ps1.flange_bottom'].at[2] - 28) < 1e-6);
    assert.ok(Math.abs(anchorCheck.anchors['ps1.top'].at[2] - 36) < 1e-6);
    assert.ok(Math.abs(anchorCheck.anchors['u1.ring.top'].at[2] - 16) < 1e-6);
    const psBody = anchorCheck.evalResult.bodies.find((b) => anchorCheck.doc.bodies?.[b.key]?.name === 'ps1');
    assert.ok(psBody && Math.abs(psBody.mesh.bounds.min[2] - 28) < 1e-4, `panel_socket minZ=${psBody?.mesh.bounds.min[2]} expected 28`);
  }

  // 4. #5833 part 2: solid high-transmission glass vial (transmission>=0.85) enclosing transmissive liquid (transmission>0.3)
  const vialExactSrc = [
    'material glass_vial base="#eef8ff" metalness=0.0 roughness=0.04 transmission=0.90 ior=1.52',
    'material spirit_liquid base="#b6ef48" metalness=0.0 roughness=0.12 transmission=0.65 ior=1.36',
    'cylinder vial_glass d=8.4 h=22 at=[13, 0, 34.0] axis=x material=glass_vial',
    'cylinder vial_liquid d=6.8 h=19.6 at=[14.2, 0, 34.0] axis=x material=spirit_liquid',
  ].join('\n');
  const vialReversedSrc = [
    'material glass_vial base="#eef8ff" metalness=0.0 roughness=0.04 transmission=0.90 ior=1.52',
    'material spirit_liquid base="#b6ef48" metalness=0.0 roughness=0.12 transmission=0.65 ior=1.36',
    'cylinder vial_liquid d=6.8 h=19.6 at=[14.2, 0, 34.0] axis=x material=spirit_liquid',
    'cylinder vial_glass d=8.4 h=22 at=[13, 0, 34.0] axis=x material=glass_vial',
  ].join('\n');
  for (const [label, src] of [['vial_exact', vialExactSrc], ['vial_reversed', vialReversedSrc]] as const) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `${label}: ${c.ok ? '' : c.errors.join('; ')}`);
    if (c.ok) {
      const clr = analyzeBarocadAssemblyClearance(c);
      assert.equal(clr.hasInterference, false, `${label}: expected no interference`);
      assert.equal(clr.volumetricInterferenceCount, 0, `${label}: volumetricInterferenceCount`);
      assert.equal(clr.unresolvedInterferenceCount, 0, `${label}: unresolvedInterferenceCount`);
      assert.equal(clr.containedPairs.length, 1, `${label}: containedPairs`);
      assert.equal(clr.containedPairs[0].status, 'contained');
      assert.match(clr.containedPairs[0].opticalContainmentHint ?? '', /shell|hollow_fill/i);
    }
  }
  // Adversarial negative checks: opaque glass, opaque flush core, piercing liquid (end-cap, upright curved wall, 45-deg tilted curved wall), and identical glass twins MUST report interference
  for (const [label, src] of [
    [
      'opaque_vial',
      'material opaque base="#888888" metalness=0.2 roughness=0.5\nmaterial spirit base="#b6ef48" transmission=0.65\ncylinder a d=8.4 h=22 at=[13,0,34] axis=x material=opaque\ncylinder b d=6.8 h=19.6 at=[14.2,0,34] axis=x material=spirit',
    ],
    [
      'opaque_flush_core',
      'material glass_vial base="#eef8ff" transmission=0.90\nmaterial steel base="#777777" metalness=0.9 roughness=0.2\ncylinder a d=8.4 h=22 at=[13,0,34] axis=x material=glass_vial\ncylinder b d=6.8 h=19.6 at=[14.2,0,34] axis=x material=steel',
    ],
    [
      'piercing_liquid',
      'material glass_vial base="#eef8ff" transmission=0.90\nmaterial spirit base="#b6ef48" transmission=0.65\ncylinder a d=8.4 h=22 at=[13,0,34] axis=x material=glass_vial\ncylinder b d=6.8 h=26 at=[14.2,0,34] axis=x material=spirit',
    ],
    [
      'upright_curved_sidewall_piercing',
      'material glass base="#eef6ff" transmission=0.90 roughness=0.05\nmaterial fluid base="#77dd55" transmission=0.65 roughness=0.05\ncylinder vial_glass r=10 h=40 material=glass\ncylinder vial_liquid r=2 h=36 at=[7.5, 7.5, 2] material=fluid',
    ],
    [
      'tilted_45deg_curved_sidewall_piercing',
      'material glass base="#eef6ff" transmission=0.90 roughness=0.05\nmaterial fluid base="#77dd55" transmission=0.65 roughness=0.05\ncylinder vial_glass r=8 h=60 rot=[0, 45, 0] material=glass\ncylinder vial_liquid r=4 h=12 at=[12, 0, -4] material=fluid',
    ],
    [
      'identical_coincident_glass',
      'material glass_vial base="#eef8ff" transmission=0.90\ncylinder a d=8.4 h=22 at=[13,0,34] axis=x material=glass_vial\ncylinder b d=8.4 h=22 at=[13,0,34] axis=x material=glass_vial',
    ],
  ] as const) {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, label);
    if (c.ok) {
      const clr = analyzeBarocadAssemblyClearance(c);
      assert.equal(clr.hasInterference, true, `${label}: must still report structural interference`);
      assert.equal(clr.volumetricInterferenceCount, 1, `${label}: expected volumetricInterferenceCount=1`);
      assert.equal(clr.containedPairs.length, 0, `${label}: must not be exempted as contained`);
    }
  }
  // Positive SE(3) check: 45-deg tilted coaxial liquid truly enclosed inside tilted glass IS contained
  const tiltedEnclosed = compileBarocad([
    'material glass base="#eef6ff" transmission=0.90 roughness=0.05',
    'material fluid base="#77dd55" transmission=0.65 roughness=0.05',
    'cylinder vial_glass r=8 h=60 rot=[0, 45, 0] material=glass',
    'cylinder vial_liquid r=6 h=50 rot=[0, 45, 0] material=fluid',
  ].join('\n'));
  assert.equal(tiltedEnclosed.ok, true);
  if (tiltedEnclosed.ok) {
    const clr = analyzeBarocadAssemblyClearance(tiltedEnclosed);
    assert.equal(clr.hasInterference, false, 'tilted coaxial liquid must be classified as contained');
    assert.equal(clr.volumetricInterferenceCount, 0);
    assert.equal(clr.containedPairs.length, 1);
    assert.equal(clr.containedPairs[0].status, 'contained');
  }

  // 5. #5842 full repro: chassis_body + flush front_panel + twin panel_socket + VU scale_ticks face=planar -> 0 interference, 0 coplanar
  const s5842 = [
    'material chassis_mat base="#1e2229" metalness=0.78 roughness=0.34',
    'material faceplate_mat base="#262b33" metalness=0.86 roughness=0.26',
    'material chrome base="#eef2f6" metalness=1.0 roughness=0.03',
    'material dial_mat base="#f5ebd6" metalness=0.0 roughness=0.65',
    'box chassis_body size=[100, 72, 24] at=[0, 0, 16] material=chassis_mat',
    'box front_panel size=[100, 3.2, 24] at=[0, -37.6, 16] material=faceplate_mat',
    'panel_socket sock_l od=28 body_d=22 bore_d=10 flange_h=2.5 body_h=5.5 pin_count=8 at=[-26, -8, 28] anchor=flange_bottom material=chrome',
    'panel_socket sock_r od=28 body_d=22 bore_d=10 flange_h=2.5 body_h=5.5 pin_count=8 at=[26, -8, 28] anchor=flange_bottom material=chrome',
    'cylinder vu_dial d=18 h=1.0 axis=y at=[0, -39.7, 16] material=dial_mat',
    'scale_ticks vu_dial face=planar side=right r=7.5 count=15 major_every=5 h=1.6 width=0.25 depth=0.10 mode=decal start=30 span=120 color="#1a1a1a"',
  ].join('\n');
  const c5842 = compileBarocad(s5842);
  assert.equal(c5842.ok, true, c5842.ok ? '' : c5842.errors.join('; '));
  if (c5842.ok) {
    const clr5842 = analyzeBarocadAssemblyClearance(c5842);
    assert.equal(clr5842.hasInterference, false, `unexpected #5842 interference: ${JSON.stringify(clr5842.overlappingPairs)}`);
    assert.equal(clr5842.volumetricInterferenceCount, 0);
    assert.equal((clr5842.coplanarOverlaps ?? []).length, 0, `unexpected #5842 coplanar overlaps: ${JSON.stringify(clr5842.coplanarOverlaps)}`);
    assert.equal(clr5842.touchingCount, 4);
  }
  const fp5842 = verifyBarocadRoundTripFixedPoint(s5842);
  assert.equal(fp5842.ok, true, `#5842 FP failed: ${fp5842.errors.join('; ')}`);

  // 6. #5855 full multi-link tilted gimbal (subassembly + place rot=[0,-20,0]) + coaxial tube pan_collar/lock_ring -> 0 interference, 0 Z-fighting
  const s5855 = [
    'material arm_mat base="#3a404a" metalness=0.86 roughness=0.28',
    'material knurl_mat base="#b5bcc5" metalness=0.92 roughness=0.26',
    'cylinder lower_pylon d=26 h=14 at=[0, 0, 7] material=arm_mat',
    'tube pan_collar id=26 od=34 h=8.0 at=[0, 0, 14.0] anchor=bottom material=arm_mat',
    'tube lock_ring id=34 od=38 h=5.0 chamfer=0.5 at=[0, 0, 15.5] anchor=bottom material=knurl_mat',
    'cylinder upper_mast d=22 h=28 at=[0, 0, 36] material=arm_mat',
    'part arm_link:',
    '  box arm_housing size=[58, 16, 18] at=[29, 0, 0] material=arm_mat',
    'part yoke_link:',
    '  box yoke_base size=[22, 30, 6] at=[0, 0, 12] material=arm_mat',
    '  box cam_body size=[20, 20, 16] at=[0, 0, 23] material=knurl_mat',
    'subassembly arm_chain:',
    '  place arm_link as arm at=[0, 0, 0]',
    '  place yoke_link as head at=[58, 0, 0]',
    'place arm_chain as gimbal at=[0, 0, 59] rot=[0, -20, 0]',
  ].join('\n');
  const c5855 = compileBarocad(s5855);
  assert.equal(c5855.ok, true, c5855.ok ? '' : c5855.errors.join('; '));
  if (c5855.ok) {
    const clr5855 = analyzeBarocadAssemblyClearance(c5855);
    assert.equal(clr5855.hasInterference, false, `unexpected #5855 interference: ${JSON.stringify(clr5855.overlappingPairs)}`);
    assert.equal(clr5855.volumetricInterferenceCount, 0);
    assert.equal((clr5855.coplanarOverlaps ?? []).length, 0, `unexpected #5855 coplanar overlaps: ${JSON.stringify(clr5855.coplanarOverlaps)}`);
    assert.ok(clr5855.touchingCount >= 4);
  }
  const fp5855 = verifyBarocadRoundTripFixedPoint(s5855);
  assert.equal(fp5855.ok, true, `#5855 FP failed: ${fp5855.errors.join('; ')}`);

  // 7. Strict invalid_params refusals across all 3 macros
  for (const bad of [
    'tube t od=20 id=20 h=5',
    'tube t od=20 id=24 h=5',
    'tube t r_out=10 r_in=10 h=5',
    'tube t od=-5 id=2 h=5',
    'tube t od=20 id=0 h=5',
    'tube t od=20 id=10 h=0',
    'tube t od=20 id=10 h=5 chamfer=-0.5',
    'tube t od=20 id=10 h=5 chamfer=5',
    'tube t od=20 id=10 h=4 chamfer=2',
    'tube t od=20 h=5',
    'tube t id=10 h=5',
    'tube t od=20 r_out=10 id=10 h=5',
    'tube t od=20 id=10 r_in=5 h=5',
    'tube t od=20 id=10 h=5 axis=w',
    'tube t od=20 id=10 h=5 anchor=bogus',
    'clamp_ring c id=20 od=18 h=10',
    'clamp_ring c id=10 od=20 h=10 ear_h=12',
    'clamp_ring c id=10 od=20 h=10 bolt_d=9',
    'clamp_ring c id=10 od=20 h=10 ear_len=5 bolt_d=4.5',
    'clamp_ring c id=10 od=20 h=10 slit=9',
    'clamp_ring c id=10 od=20 h=10 ear_t=9',
    'clamp_ring c id=10 od=20 h=10 anchor=bogus',
    'panel_socket p od=20 body_d=22',
    'panel_socket p od=28 body_d=20 bore_d=19',
    'panel_socket p od=28 pin_count=13',
    'panel_socket p od=28 pin_count=-1',
    'panel_socket p od=28 pin_count=4.5',
    'panel_socket p od=28 pin_count=8 pin_ring_d=25',
    'panel_socket p od=28 pin_count=8 pin_d=10',
    'panel_socket p od=28 anchor=bogus',
  ]) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for: ${bad}`);
    if (!r.ok) {
      const diag = classifyBarocadError(r.errors[0], { source: bad });
      assert.equal(diag.kind, 'invalid_params', `expected invalid_params for "${bad}", got ${diag.kind} (${r.errors[0]})`);
    }
  }
});

test('anisotropic flat-strap 3D sweep corner_r checks exact RMF bend-plane reach rather than circumradius', () => {
  // 10x4 mm flat strap bending in the 4 mm thickness plane (half-thickness = 2.0 mm < corner_r = 3.0 mm < circumradius = 5.39 mm)
  const strapOk = `
sketch prof on xy:
  rect w=10 h=4
sketch route on yz:
  path [[0, 0], [0, 30], [20, 30], [20, 0]] corner_r=3.0
sweep strap profile=prof path=route
`;
  const res = compileBarocad(strapOk);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  const breps = partBreps(res.doc);
  assert.equal(breps.length, 1);
  assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
  const vol = brepMassProperties(breps[0].brep, 1).volume;
  const expectedPappus = 10 * 4 * (2 * (30 - 3) + (20 - 6) + Math.PI * 3);
  assert.ok(
    Math.abs(vol - expectedPappus) / expectedPappus < 1e-4,
    `flat strap sweep volume ${vol.toFixed(4)} must match Pappus ${expectedPappus.toFixed(4)}`,
  );
  const rt = verifyBarocadScript(strapOk, { checkRoundTrip: true });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.ok((rt.roundTripVolRelErr ?? Infinity) < 1e-9);
  const fp = verifyBarocadRoundTripFixedPoint(strapOk);
  assert.equal(fp.ok, true, fp.errors.join('; '));
  assert.equal(fp.exactTextFixedPoint, true);

  // Ellipse (rx=6, ry=2) and slot (w=12, h=4) bending in their 4 mm thin plane also succeed with corner_r=3.0
  for (const profileLine of ['ellipse rx=6 ry=2', 'slot w=12 h=4']) {
    const src = `
sketch prof on xy:
  ${profileLine}
sketch route on yz:
  path [[0, 0], [0, 30], [20, 30], [20, 0]] corner_r=3.0
sweep strap profile=prof path=route
`;
    const vr = verifyBarocadScript(src, { checkRoundTrip: true });
    assert.equal(vr.ok, true, `${profileLine} flat bend failed: ${vr.errors.join('; ')}`);
    assert.ok((vr.roundTripVolRelErr ?? Infinity) < 1e-9);
  }

  // Adversarial refusal 1: flipped 4x10 mm strap bends in the 10 mm plane (half-extent = 5.00 mm >= 3.0 mm)
  const flipped = compileBarocad(`
sketch prof on xy:
  rect w=4 h=10
sketch route on yz:
  path [[0, 0], [0, 30], [20, 30], [20, 0]] corner_r=3.0
sweep strap profile=prof path=route
`);
  assert.equal(flipped.ok, false, '4x10 strap bending in 10 mm plane must be refused');
  if (!flipped.ok) {
    assert.match(flipped.errors.join(' '), /corner_r \(3 mm\) must exceed profile radius \(5\.00 mm\)/);
  }

  // Adversarial refusal 2: 3D multi-bend path where bend 1 is in thin axis (2 mm) and bend 2 is in wide axis (5 mm)
  const multi3d = compileBarocad(`
sketch prof on xy:
  rect w=10 h=4
sketch route on xy:
  path [[0, 0, 0], [0, 0, 30], [0, 20, 30], [20, 20, 30]] corner_r=3.0
sweep strap profile=prof path=route
`);
  assert.equal(multi3d.ok, false, '3D path bending in wide axis at corner 2 must be refused');
  if (!multi3d.ok) {
    assert.match(multi3d.errors.join(' '), /corner_r \(3 mm\) must exceed profile radius \(5\.00 mm\)/);
  }

  // Adversarial 3: 45-deg diagonal bend has projected reach (5 + 2)/sqrt(2) = 4.95 mm
  const diagTight = compileBarocad(`
sketch prof on xy:
  rect w=10 h=4
sketch route on xy:
  path [[0, 0, 0], [0, 0, 30], [20, 20, 30]] corner_r=4.5
sweep strap profile=prof path=route
`);
  assert.equal(diagTight.ok, false, '45-deg bend with corner_r=4.5 < 4.95 mm must be refused');
  if (!diagTight.ok) {
    assert.match(diagTight.errors.join(' '), /corner_r \(4\.5 mm\) must exceed profile radius \(4\.95 mm\)/);
  }
  const diagOk = verifyBarocadScript(`
sketch prof on xy:
  rect w=10 h=4
sketch route on xy:
  path [[0, 0, 0], [0, 0, 30], [20, 20, 30]] corner_r=5.2
sweep strap profile=prof path=route
`, { checkRoundTrip: true });
  assert.equal(diagOk.ok, true, diagOk.errors.join('; '));

  // Adversarial 4: exact inner-wall boundary corner_r == 2.0 mm must still be refused
  const exactBoundary = compileBarocad(`
sketch prof on xy:
  rect w=10 h=4
sketch route on yz:
  path [[0, 0], [0, 30], [20, 30], [20, 0]] corner_r=2.0
sweep strap profile=prof path=route
`);
  assert.equal(exactBoundary.ok, false, 'corner_r == half-thickness must be refused');
  if (!exactBoundary.ok) {
    assert.match(exactBoundary.errors.join(' '), /corner_r \(2 mm\) must exceed profile radius \(2\.00 mm\)/);
  }
});

test('#6297: hex_fitting with 3 transverse cylinder subtracts across non-orthogonal rot=[0,0,ang] preserves exact DisplayEdge topology on round-trip', () => {
  for (const ang of [0, 7, 15, 23, 30, 45]) {
    const src = [
      `hex_fitting body af=34.33 h=19.80 bore=15.60 chamfer=true rot=[0, 0, ${ang}] at=[0, 0, 13.55]`,
      `cylinder vport_1 r=3.40 h=42 at=[0, 0, 23.45] rot=[0, 90, ${ang}]`,
      `cylinder vport_2 r=3.40 h=42 at=[0, 0, 23.45] rot=[0, 90, ${ang + 60}]`,
      `cylinder vport_3 r=3.40 h=42 at=[0, 0, 23.45] rot=[0, 90, ${ang + 120}]`,
      'subtract body vport_1',
      'subtract body vport_2',
      'subtract body vport_3',
    ].join('\n');
    const c1 = compileBarocad(src);
    assert.equal(c1.ok, true, `rot=${ang} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    const dec1 = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(dec1);
    assert.equal(c2.ok, true, `rot=${ang} recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}`);
    if (!c2.ok) continue;
    const b1 = c1.evalResult!.bodies[0];
    const b2 = c2.evalResult!.bodies[0];
    assert.equal(b1.mesh.faces.length, 17, `rot=${ang} stage1 faces`);
    assert.equal(b2.mesh.faces.length, 17, `rot=${ang} stage2 faces`);
    assert.equal(b1.mesh.edges.length, 46, `rot=${ang} stage1 edges (6 split hex corners unmerged)`);
    assert.equal(b2.mesh.edges.length, 46, `rot=${ang} stage2 edges`);
    for (const e of b1.mesh.edges) {
      if (e.straight && typeof e.nativeLength === 'number') {
        const chord = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
        assert.ok(
          Math.abs(chord - e.nativeLength) < 1e-6,
          `rot=${ang} edge ${e.index} chord=${chord} != nativeLength=${e.nativeLength}`,
        );
      }
    }
    const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true });
    assert.equal(fp.ok, true, `rot=${ang} round-trip failed: ${fp.errors.join('; ')}`);
    assert.ok(fp.volRelErr < 1e-7, `rot=${ang} volRelErr=${fp.volRelErr}`);
  }
});

test('#6370: gear supports anchor=base|center|top (default unchanged, invalid rejected, decompile round-trip)', () => {
  const faceW = 10;
  const cases: ReadonlyArray<{ label: string; src: string; minZ: number; maxZ: number }> = [
    { label: 'default', src: `gear g teeth=16 module=2 h=${faceW}`, minZ: -faceW / 2, maxZ: faceW / 2 },
    { label: 'base', src: `gear g teeth=16 module=2 h=${faceW} anchor=base`, minZ: 0, maxZ: faceW },
    { label: 'center', src: `gear g teeth=16 module=2 h=${faceW} anchor=center`, minZ: -faceW / 2, maxZ: faceW / 2 },
    { label: 'top', src: `gear g teeth=16 module=2 h=${faceW} anchor=top`, minZ: -faceW, maxZ: 0 },
    { label: 'base+at', src: `gear g teeth=16 module=2 h=${faceW} anchor=base at=[0, 0, 5]`, minZ: 5, maxZ: 5 + faceW },
    { label: 'internal base', src: `gear g teeth=24 module=2 h=${faceW} internal=true anchor=base`, minZ: 0, maxZ: faceW },
    { label: 'internal top', src: `gear g teeth=24 module=2 h=${faceW} internal=true anchor=top`, minZ: -faceW, maxZ: 0 },
  ];

  for (const tc of cases) {
    const c1 = compileBarocad(tc.src);
    assert.equal(c1.ok, true, `${tc.label} compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
    if (!c1.ok) continue;
    const b1 = c1.evalResult!.bodies[0];
    assert.ok(b1, `${tc.label} expected body`);
    assert.ok(Math.abs(b1.mesh.bounds.min[2] - tc.minZ) < 1e-4, `${tc.label} minZ=${b1.mesh.bounds.min[2]} != ${tc.minZ}`);
    assert.ok(Math.abs(b1.mesh.bounds.max[2] - tc.maxZ) < 1e-4, `${tc.label} maxZ=${b1.mesh.bounds.max[2]} != ${tc.maxZ}`);

    // Decompile round-trip preserves exact Z bounds and volume
    const dec = decompileStudioDocToBarocad(c1.doc);
    const c2 = compileBarocad(dec);
    assert.equal(c2.ok, true, `${tc.label} recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}`);
    if (!c2.ok) continue;
    const b2 = c2.evalResult!.bodies[0];
    assert.ok(b2, `${tc.label} expected recompiled body`);
    assert.ok(Math.abs(b2.mesh.bounds.min[2] - tc.minZ) < 1e-4, `${tc.label} rt minZ=${b2.mesh.bounds.min[2]} != ${tc.minZ}`);
    assert.ok(Math.abs(b2.mesh.bounds.max[2] - tc.maxZ) < 1e-4, `${tc.label} rt maxZ=${b2.mesh.bounds.max[2]} != ${tc.maxZ}`);
    const volRelErr = Math.abs(b2.volume - b1.volume) / Math.max(1e-9, b1.volume);
    assert.ok(volRelErr < 1e-6, `${tc.label} rt volRelErr=${volRelErr}`);
  }

  // Reject unknown anchor value clearly
  const bad = compileBarocad('gear g teeth=16 module=2 h=10 anchor=bogus');
  assert.equal(bad.ok, false, 'invalid anchor=bogus must be rejected');
  if (!bad.ok) {
    assert.match(bad.errors.join(' '), /Invalid gear anchor "bogus" \(expected base \| center \| top\)/);
  }
});

test('#6385: thread and face_thread resolve standard specs (ISO M6x1, UNC 1/4-20, tapered NPT 1/4) with round-trip and refusal', () => {
  // 1. thread with ISO metric spec="M6x1"
  const m6Src = [
    'cylinder bolt r=3 h=16 at=[0, 0, 8]',
    'thread bolt spec="M6x1" length=10',
  ].join('\n');
  const m6Res = compileBarocad(m6Src);
  assert.equal(m6Res.ok, true, m6Res.ok ? '' : m6Res.errors.join('; '));
  if (m6Res.ok) {
    const rev = m6Res.doc.nodes.find((n) => n.kind === 'revolve' && n.made?.command === 'thread');
    assert.ok(rev && rev.kind === 'revolve', 'expected thread revolve node');
    assert.equal(rev.made?.values?.d, 6);
    assert.equal(rev.made?.values?.pitch, 1);
    assert.equal(rev.made?.values?.spec, 'M6x1.0');
    const dsl = decompileStudioDocToBarocad(m6Res.doc);
    assert.match(dsl, /thread bolt spec="M6x1\.0" d=6 pitch=1 length=10/);
    const rt = compileBarocad(dsl);
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  }

  // 2. thread with prefix-ordered Unified spec="UNC 1/4-20"
  const uncSrc = [
    'cylinder stud r=3.175 h=16 at=[0, 0, 8]',
    'thread stud spec="UNC 1/4-20" length=10',
  ].join('\n');
  const uncRes = compileBarocad(uncSrc);
  assert.equal(uncRes.ok, true, uncRes.ok ? '' : uncRes.errors.join('; '));
  if (uncRes.ok) {
    const rev = uncRes.doc.nodes.find((n) => n.kind === 'revolve' && n.made?.command === 'thread');
    assert.ok(rev && rev.kind === 'revolve');
    assert.equal(rev.made?.values?.d, 6.35);
    assert.equal(rev.made?.values?.pitch, 1.27);
    assert.equal(rev.made?.values?.spec, '1/4-20 UNC');
    const dsl = decompileStudioDocToBarocad(uncRes.doc);
    assert.match(dsl, /thread stud spec="1\/4-20 UNC" d=6\.35 pitch=1\.27 length=10/);
    const rt = compileBarocad(dsl);
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  }

  // 3. thread with tapered pipe spec="NPT 1/4"
  const nptSrc = [
    'cylinder pipe r=6.858 h=20 at=[0, 0, 10]',
    'thread pipe spec="NPT 1/4" length=12',
  ].join('\n');
  const nptRes = compileBarocad(nptSrc);
  assert.equal(nptRes.ok, true, nptRes.ok ? '' : nptRes.errors.join('; '));
  if (nptRes.ok) {
    const rev = nptRes.doc.nodes.find((n) => n.kind === 'revolve' && n.made?.command === 'thread');
    assert.ok(rev && rev.kind === 'revolve');
    assert.equal(rev.made?.values?.d, 13.716);
    assert.equal(rev.made?.values?.pitch, 1.411);
    assert.equal(rev.made?.values?.spec, '1/4-18 NPT');
    assert.equal(rev.made?.values?.tapered, 1);
    const sk = nptRes.doc.nodes[rev.sketch];
    assert.ok(sk && sk.kind === 'sketch' && sk.profile === 'polygon');
    // First and last core vertices must differ in radius due to 1:16 diameter taper.
    const rBot = sk.points[0][0];
    const rTop = sk.points[sk.points.length - 1][0];
    assert.ok(rTop > rBot + 0.2, `expected tapered NPT core radius increase, got rBot=${rBot}, rTop=${rTop}`);
    const dsl = decompileStudioDocToBarocad(nptRes.doc);
    assert.match(dsl, /thread pipe spec="1\/4-18 NPT" d=13\.716 pitch=1\.411 length=12/);
    const rt = compileBarocad(dsl);
    assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  }

  // 4. face_thread with spec="M6x1", "UNC 1/4-20", "NPT 1/4", and explicit override
  const ftCases = [
    ['M6x1', 'M6x1.0', 6, 1, 60],
    ['UNC 1/4-20', '1/4-20 UNC', 6.35, 1.27, 60],
    ['NPT 1/4', '1/4-18 NPT', 13.716, 1.411, 60],
  ] as const;
  for (const [specStr, expDesig, expD, expPitch, expFlank] of ftCases) {
    const src = [
      `cylinder c r=${expD / 2} h=20 at=[0, 0, 10]`,
      `face_thread c face=curved mode=cosmetic spec="${specStr}" len=10`,
    ].join('\n');
    const res = compileBarocad(src);
    assert.equal(res.ok, true, res.ok ? '' : `${specStr}: ${res.errors.join('; ')}`);
    if (!res.ok) continue;
    const ft = res.doc.nodes.find((n) => n.kind === 'face-thread');
    assert.ok(ft && ft.kind === 'face-thread', `${specStr}: missing face-thread node`);
    assert.equal(ft.designation, expDesig);
    assert.equal(ft.diameter, expD);
    assert.equal(ft.pitch, expPitch);
    assert.equal(ft.flankAngle, expFlank);
    const dsl = decompileStudioDocToBarocad(res.doc);
    assert.match(dsl, new RegExp(`designation="${expDesig}"`));
    const rt = compileBarocad(dsl);
    assert.equal(rt.ok, true, rt.ok ? '' : `${specStr} rt: ${rt.errors.join('; ')}`);
  }

  // Explicit pitch/d overrides spec values.
  const overrideRes = compileBarocad([
    'cylinder c r=5 h=20 at=[0, 0, 10]',
    'face_thread c face=curved mode=cosmetic spec="M6x1" d=10 pitch=1.5 len=10',
  ].join('\n'));
  assert.equal(overrideRes.ok, true, overrideRes.ok ? '' : overrideRes.errors.join('; '));
  if (overrideRes.ok) {
    const ft = overrideRes.doc.nodes.find((n) => n.kind === 'face-thread');
    assert.ok(ft && ft.kind === 'face-thread');
    assert.equal(ft.diameter, 10);
    assert.equal(ft.pitch, 1.5);
  }

  // 5. Unknown spec strings refused clearly on both thread and face_thread.
  const badThread = compileBarocad('cylinder c r=5 h=20\nthread c spec="M999" length=10');
  assert.equal(badThread.ok, false);
  assert.match(badThread.errors.join(' '), /Invalid thread spec "M999"/i);

  const badFt = compileBarocad('cylinder c r=5 h=20\nface_thread c face=curved spec="FAKE 1/2"');
  assert.equal(badFt.ok, false);
  assert.match(badFt.errors.join(' '), /Invalid face_thread spec "FAKE 1\/2"/i);
});

test('#6399: shaft -> keyway -> bearing preserves shaft metadata with B3-2a/B3-2b order parity', () => {
  const b32a = [
    'part kw_train process=cnc finish_spec="black oxide" tol="±0.02":',
    '  shaft s1 steps=[[14,10],[10,30]] axis=z at=[0,0,0]',
    '  bearing b1 code="6000" shaft=s1 step=2 against=start',
    '  keyway s1 w=4 depth=2.0',
    'place kw_train as kt',
  ].join('\n');

  const b32b = [
    'part kw_train process=cnc finish_spec="black oxide" tol="±0.02":',
    '  shaft s1 steps=[[14,10],[10,30]] axis=z at=[0,0,0]',
    '  keyway s1 w=4 depth=2.0',
    '  bearing b1 code="6000" shaft=s1 step=2 against=start',
    'place kw_train as kt',
  ].join('\n');

  const resA = compileBarocad(b32a);
  assert.equal(resA.ok, true, resA.ok ? '' : resA.errors.join('; '));
  if (!resA.ok) return;
  assert.equal(resA.kernelErrors.length, 0, resA.kernelErrors.join('; '));

  const resB = compileBarocad(b32b);
  assert.equal(resB.ok, true, resB.ok ? '' : resB.errors.join('; '));
  if (!resB.ok) return;
  assert.equal(resB.kernelErrors.length, 0, resB.kernelErrors.join('; '));

  const evalA = evaluateDoc(resA.doc, 1);
  const evalB = evaluateDoc(resB.doc, 1);
  assert.equal(evalA.ok, true);
  assert.equal(evalB.ok, true);
  if (!evalA.ok || !evalB.ok) return;

  assert.equal(evalB.bodies.length, evalA.bodies.length, 'B3-2a and B3-2b must produce the same body count');
  const sumVol = (bodies: typeof evalA.bodies) => bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
  const volA = sumVol(evalA.bodies);
  const volB = sumVol(evalB.bodies);
  assert.ok(volA > 0 && volB > 0, `expected positive volumes, got A=${volA}, B=${volB}`);
  assert.ok(
    Math.abs(volB - volA) / volA < 1e-6,
    `expected B3-2a/B3-2b total volume parity, got A=${volA}, B=${volB}`,
  );
});

test('#6563: keyway on stepped shaft or hub with transverse cross-pin/set-screw hole ignores non-axial pin holes and machines axial shaft/bore cleanly', () => {
  // 1. Stepped shaft with transverse Ø4 pin hole + default keyway (face= omitted) cuts external shaft keyway instead of Ø4 pin hole
  const shaftSrc = [
    'part spindle:',
    '  shaft sh steps=[[24, 16], [20, 36], [16, 14]] grooves=[[2, 18, 2, 24]] holes=[[4, 8, 0]] chamfer=0.8',
    '  keyway sh w=5 depth=3',
    'place spindle as sp0',
  ].join('\n');
  const explicitOuterSrc = shaftSrc.replace('keyway sh w=5 depth=3', 'keyway sh w=5 depth=3 face=outer');
  const vDef = verifyBarocadScript(shaftSrc, { strictBrep: true, checkRoundTrip: true });
  const vExp = verifyBarocadScript(explicitOuterSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vDef.ok, true, `#6563 shaft keyway failed: ${vDef.errors.join('; ')}`);
  assert.equal(vExp.ok, true, vExp.errors.join('; '));
  assert.ok(Math.abs(vDef.totalVolumeMm3 - vExp.totalVolumeMm3) <= 1e-6, 'default keyway must match explicit face=outer');
  assert.equal(vDef.roundTripVolRelErr, 0);

  // 2. Bored hub with BOTH central axial Ø16 bore AND radial Ø4 set-screw hole selects axial bore without false "has 2 bores" error
  const hubSrc = [
    'cylinder hub r=22 h=20 anchor=base',
    'hole hub d=16 through=true at=[0, 0, 20]',
    'cylinder set_pin r=2 h=26 axis=x at=[0, 0, 10]',
    'subtract hub set_pin',
    'keyway hub w=5 depth=2.3',
  ].join('\n');
  const vHub = verifyBarocadScript(hubSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vHub.ok, true, `#6563 cross-drilled hub keyway failed: ${vHub.errors.join('; ')}`);
  assert.ok((vHub.roundTripVolRelErr ?? Infinity) <= 1e-3, `expected <= 1e-3 round-trip vol err, got ${vHub.roundTripVolRelErr}`);
});

test('#6698: internal_gear defaults to anchor=center matching gear Z-origin and supports anchor=base|center|top across axes & RT', () => {
  // 1. Exact #6698 planetary repro: gear + internal_gear at=[0,0,7] align identically on Z=[0, 14]
  const src = [
    'gear g1 teeth=12 module=2 h=14 bore=6 at=[0, 0, 7]',
    'internal_gear ig1 teeth=36 module=2 face=14 rim=88 at=[0, 0, 7]',
  ].join('\n');
  const compiled = compileBarocad(src, 't6698');
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  const g1 = compiled.evalResult!.bodies.find((b) => compiled.doc.bodies?.[b.key]?.name === 'g1')!;
  const ig1 = compiled.evalResult!.bodies.find((b) => compiled.doc.bodies?.[b.key]?.name === 'ig1')!;
  assert.ok(Math.abs(g1.mesh.bounds.min[2] - 0) < 1e-3 && Math.abs(g1.mesh.bounds.max[2] - 14) < 1e-3);
  assert.ok(Math.abs(ig1.mesh.bounds.min[2] - 0) < 1e-3 && Math.abs(ig1.mesh.bounds.max[2] - 14) < 1e-3);

  // 2. anchor=base, anchor=top, axis=x, and 3-stage fixed-point RT with exact AABB parity
  const anchorsSrc = [
    'internal_gear ig_base teeth=36 module=2 face=12 rim=88 anchor=base at=[0, 0, 0]',
    'internal_gear ig_top teeth=36 module=2 face=12 rim=88 anchor=top at=[100, 0, 12]',
    'internal_gear ig_x teeth=36 module=2 face=14 rim=88 axis=x at=[0, 100, 20]',
  ].join('\n');
  const cA = compileBarocad(anchorsSrc, 't6698_anchors');
  assert.equal(cA.ok, true, cA.ok ? '' : cA.errors.join('; '));
  if (cA.ok) {
    const bBase = cA.evalResult!.bodies.find((b) => cA.doc.bodies?.[b.key]?.name === 'ig_base')!;
    const bTop = cA.evalResult!.bodies.find((b) => cA.doc.bodies?.[b.key]?.name === 'ig_top')!;
    const bX = cA.evalResult!.bodies.find((b) => cA.doc.bodies?.[b.key]?.name === 'ig_x')!;
    assert.ok(Math.abs(bBase.mesh.bounds.min[2] - 0) < 1e-3 && Math.abs(bBase.mesh.bounds.max[2] - 12) < 1e-3);
    assert.ok(Math.abs(bTop.mesh.bounds.min[2] - 0) < 1e-3 && Math.abs(bTop.mesh.bounds.max[2] - 12) < 1e-3);
    assert.ok(Math.abs(bX.mesh.bounds.min[0] - (-7)) < 1e-3 && Math.abs(bX.mesh.bounds.max[0] - 7) < 1e-3);
  }
  const fp = verifyBarocadRoundTripFixedPoint(anchorsSrc, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-3 });
  assert.equal(fp.ok, true, `#6698 RT failed: ${fp.errors.join('; ')}`);

  // Invalid anchor rejected cleanly
  assert.equal(compileBarocad('internal_gear bad teeth=30 module=2 face=10 rim=76 anchor=side').ok, false);
});

test('#6594: inline-dimension sprocket pairs share deterministic chain driveRow so belt connects without manual row=', () => {
  const src = [
    'sprocket sp1 teeth=16 tip=52 w=7 pitch=9.525 roller=6.35 bore=10 at=[0, 0, 3.5]',
    'sprocket sp2 teeth=24 tip=76 w=7 pitch=9.525 roller=6.35 bore=12 at=[100, 0, 3.5]',
    'belt ch wheels=[sp1, sp2] rounding=even',
  ].join('\n');
  const compiled = compileBarocad(src, 't6594');
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  assert.equal(compiled.evalResult!.bodies.length, 3);
  const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-3 });
  assert.equal(fp.ok, true, `#6594 RT failed: ${fp.errors.join('; ')}`);

  // Mismatched chain pitch MUST still fail drive-row mismatch cleanly
  const badPitch = [
    'sprocket sp1 teeth=16 tip=52 w=7 pitch=9.525 roller=6.35 bore=10 at=[0, 0, 3.5]',
    'sprocket sp2 teeth=24 tip=76 w=7 pitch=12.7 roller=7.95 bore=12 at=[100, 0, 3.5]',
    'belt ch wheels=[sp1, sp2]',
  ].join('\n');
  assert.equal(compileBarocad(badPitch).ok, false);
});

test('#6697: host-dependent powertrain parts (worm wheel=, bearing shaft=, bevel_gear mate=) preserve exact AABB across place at=/rot= and explode RT', () => {
  // 1. Exact #6697 placed part (non-origin translation + rotation)
  const placedSrc = [
    'part sub:',
    '  worm_wheel ww teeth=24 module=2 starts=1 face=10 bore=10',
    '  worm wm module=2 starts=1 length=32 wheel=ww bore=6',
    '  shaft sh steps=[[20, 18], [16, 32], [12, 20]] chamfer=0.5 axis=z at=[70, 0, 35]',
    '  bearing brg od=32 id=16 w=8 shaft=sh step=2 against=start',
    '  bevel_gear bg1 teeth=20 mate_teeth=20 module=2 face=8 shaft_angle=90 at=[-60, 0, 0]',
    '  bevel_gear bg2 teeth=20 mate_teeth=20 module=2 face=8 shaft_angle=90 mate=bg1',
    'place sub as s1 at=[95, 70, 30] rot=[0, 0, 30]',
  ].join('\n');
  const fpPlaced = verifyBarocadRoundTripFixedPoint(placedSrc, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-3 });
  assert.equal(fpPlaced.ok, true, `#6697 placed RT failed: ${fpPlaced.errors.join('; ')}`);

  // 2. Explode (z_ground=true and radial/x) on worm(wheel=), bevel_gear(mate=), bearing(shaft=)
  const explodeCases = [
    [
      'worm_explode_z',
      'worm_wheel ww teeth=32 module=2 starts=1\nworm wm module=2 starts=1 length=24 wheel=ww\nexplode axis=z factor=1.3 z_ground=true',
    ],
    [
      'worm_explode_x',
      'worm_wheel ww teeth=32 module=2 starts=1\nworm wm module=2 starts=1 length=24 wheel=ww\nexplode axis=x factor=1.3',
    ],
    [
      'bevel_explode_z',
      'bevel_gear bg1 teeth=20 mate_teeth=20 module=2 face=8 shaft_angle=90 at=[0, 0, 0]\nbevel_gear bg2 teeth=20 mate_teeth=20 module=2 face=8 shaft_angle=90 mate=bg1\nexplode axis=z factor=1.3 z_ground=true',
    ],
    [
      'bearing_explode_z',
      'shaft s1 steps=[[12, 30], [20, 40]] at=[0, 0, 10]\nbearing b1 od=32 id=12 w=10 type=ball shaft=s1 step=1 against=end\nexplode axis=z factor=1.3 z_ground=true',
    ],
  ] as const;
  for (const [label, src] of explodeCases) {
    const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-3 });
    assert.equal(fp.ok, true, `#6697 ${label} RT failed: ${fp.errors.join('; ')}`);
  }
});
