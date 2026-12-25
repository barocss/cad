import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  booleanAnalytic,
  finishBrepEdges,
  revolveProfile,
  exportStep,
  importStep,
  brepMassProperties,
  checkBrep,
  classifyEdgeDrag,
  directMoveEdges,
  BrepError,
} from '../dist/index.js';

function makeBox(id, x0, y0, x1, y1, z0, z1) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

function makeCylinder(id, cx, cy, r, z0, z1) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

function makeConeFrustum(id, rBottom, rTop, height) {
  return revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [rBottom, 0] },
      { kind: 'line', start: [rTop, height] },
      { kind: 'line', start: [0, height] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

function edgeMidpoint(edge) {
  const cps = edge.curve.controlPoints;
  const p0 = cps[0];
  const p1 = cps[cps.length - 1];
  return [0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1]), 0.5 * (p0[2] + p1[2])];
}

function findEdgeNear(brep, target, tol = 1e-2) {
  let best = null;
  let bestD = Infinity;
  for (const e of brep.edges) {
    const m = edgeMidpoint(e);
    const d = Math.hypot(m[0] - target[0], m[1] - target[1], m[2] - target[2]);
    if (d < bestD) {
      bestD = d;
      best = e;
    }
  }
  assert.ok(best && bestD <= tol, `no edge found near ${JSON.stringify(target)} (bestD=${bestD})`);
  return best;
}

function assertStepRoundTrip(brep, label, expectedVol, relTol = 1e-3) {
  const step = exportStep(brep, { name: label });
  assert.ok(step.includes('ISO-10303-21;'), `${label}: STEP header missing`);
  const reimported = importStep(step);
  assert.ok(reimported && reimported.faces?.length > 0, `${label}: STEP re-import returned no brep`);
  const rep = checkBrep(reimported, { strict: true });
  assert.equal(rep.valid, true, `${label}: STEP round-trip strict check failed: ${rep.issues.join('; ')}`);
  const vol = brepMassProperties(reimported, 1).volume;
  assert.ok(
    Math.abs(vol - expectedVol) / Math.max(1, expectedVol) < relTol,
    `${label}: STEP round-trip volume mismatch: got=${vol}, expected=${expectedVol}`,
  );
}

test('classifyEdgeDrag classifies convex 90° box edge into fillet, chamfer, slide-face, and tilt-face with exact maxSafeDistance', () => {
  const box = makeBox('bx', 0, 0, 30, 20, 0, 20);
  const topFront = findEdgeNear(box, [15, 0, 20]);

  // 1. Inward bisector -> fillet (or chamfer with preferChamfer)
  const clsFillet = classifyEdgeDrag(box, topFront.name, [0, 1, -1]);
  assert.equal(clsFillet.intent, 'fillet');
  assert.equal(clsFillet.targetFace, null);
  assert.equal(clsFillet.convexity, 'convex');
  assert.ok(Math.abs(clsFillet.dihedralDeg - 90) < 1e-3, `dihedralDeg=${clsFillet.dihedralDeg}`);
  assert.ok(Math.abs(clsFillet.maxSafeDistance - 20) < 1e-3, `maxSafe=${clsFillet.maxSafeDistance}`);

  const clsPreferChamfer = classifyEdgeDrag(box, topFront.name, [0, 1, -1], { preferChamfer: true });
  assert.equal(clsPreferChamfer.intent, 'chamfer');
  assert.equal(clsPreferChamfer.targetFace, null);

  // 2. Outward bisector -> chamfer
  const clsChamfer = classifyEdgeDrag(box, topFront.name, [0, -1, 1]);
  assert.equal(clsChamfer.intent, 'chamfer');
  assert.equal(clsChamfer.targetFace, null);
  assert.ok(Math.abs(clsChamfer.maxSafeDistance - 20) < 1e-3);

  // 3. Slide along top face (+Y) -> moves front face
  const clsSlideY = classifyEdgeDrag(box, topFront.name, [0, 1, 0]);
  assert.equal(clsSlideY.intent, 'slide-face');
  assert.equal(clsSlideY.hostFace, 'bx.top');
  assert.ok(clsSlideY.targetFace && clsSlideY.targetFace !== 'bx.top');
  assert.ok(Math.abs(clsSlideY.slideAxis[1] - 1) < 1e-6);
  assert.ok(Math.abs(clsSlideY.maxSafeDistance - 20) < 1e-3);

  // 4. Slide down front face (-Z) -> moves top face
  const clsSlideZ = classifyEdgeDrag(box, topFront.name, [0, 0, -1]);
  assert.equal(clsSlideZ.intent, 'slide-face');
  assert.equal(clsSlideZ.targetFace, 'bx.top');
  assert.ok(Math.abs(clsSlideZ.slideAxis[2] + 1) < 1e-6);
  assert.ok(Math.abs(clsSlideZ.maxSafeDistance - 20) < 1e-3);

  // 5. Cross-quadrant oblique drag (+Y, +Z) -> tilt-face targeting top face
  const clsTilt = classifyEdgeDrag(box, topFront.name, [0, 0.35, 0.94]);
  assert.equal(clsTilt.intent, 'tilt-face');
  assert.equal(clsTilt.targetFace, 'bx.top');
  assert.ok(Math.abs(clsTilt.dihedralDeg - 90) < 1e-3);

  // 6. Input validation refusals
  assert.throws(() => classifyEdgeDrag(box, 'nonexistent_edge', [0, 1, 0]), BrepError);
  assert.throws(() => classifyEdgeDrag(box, topFront.name, [0, 0, 0]), BrepError);
});

test('classifyEdgeDrag respects concave dihedral angles, inner-hole reach caps, and cone apex pinch limits', () => {
  // 1. Concave L-bracket inner corner (270° dihedral)
  const base = makeBox('base', 0, 0, 30, 30, 0, 10);
  const wall = makeBox('wall', 0, 20, 30, 30, 10, 25);
  const lBracket = booleanAnalytic(base, wall, 'union', { id: 'lbrk' });
  const concaveEdge = findEdgeNear(lBracket, [15, 20, 10]);

  const clsConcave = classifyEdgeDrag(lBracket, concaveEdge.name, [0, -1, 1]);
  assert.equal(clsConcave.intent, 'fillet');
  assert.equal(clsConcave.convexity, 'concave');
  assert.ok(Math.abs(clsConcave.dihedralDeg - 270) < 1e-3, `dihedralDeg=${clsConcave.dihedralDeg}`);
  assert.ok(clsConcave.maxSafeDistance <= 15.01 && clsConcave.maxSafeDistance > 14.9, `maxSafe=${clsConcave.maxSafeDistance}`);

  // 2. Plate with central through-hole caps inward slide maxSafeDistance at hole rim (6 mm)
  const plate = makeBox('pl', 0, 0, 30, 20, 0, 10);
  const bore = makeCylinder('br', 15, 10, 4, -2, 12);
  const holedPlate = booleanAnalytic(plate, bore, 'difference', { id: 'hpl' });
  const frontTop = findEdgeNear(holedPlate, [15, 0, 10]);
  const clsHoleCap = classifyEdgeDrag(holedPlate, frontTop.name, [0, 1, 0]);
  assert.equal(clsHoleCap.intent, 'slide-face');
  assert.ok(Math.abs(clsHoleCap.maxSafeDistance - 6) < 0.05, `expected hole reach ~6mm, got ${clsHoleCap.maxSafeDistance}`);

  // 3. Conical frustum (R_bottom=14, R_top=8, H=12 -> apex at y=28 in revolve Y-up frame)
  const cone = makeConeFrustum('cn', 14, 8, 12);
  // RevolveProfile revolves around Y-axis; top rim lies at y = 12 with radius 8.
  const topRim = cone.edges.find(e => e.curve.degree === 2 && Math.abs(e.curve.controlPoints[0][1] - 12) < 1e-3);
  assert.ok(topRim, 'expected circular top rim on cone frustum');
  const clsConeApex = classifyEdgeDrag(cone, topRim.name ?? topRim.id, [0, 1, 0]);
  assert.equal(clsConeApex.intent, 'slide-face');
  // Distance from y=12 along +Y to cone apex at y=28 is exactly 16 mm!
  assert.ok(Math.abs(clsConeApex.maxSafeDistance - 16) < 0.1, `expected cone apex limit ~16mm, got ${clsConeApex.maxSafeDistance}`);
});

test('directMoveEdges executes single-edge slide, 2D dual-face translate, hinged tilt, fillet, and chamfer with exact analytical volumes', () => {
  const box = makeBox('bx', 0, 0, 30, 20, 0, 20); // V = 12,000 mm^3
  const topFront = findEdgeNear(box, [15, 0, 20]);

  // 1. Slide front face inward by 5 mm -> V = 30 * 15 * 20 = 9,000
  const slid = directMoveEdges(box, {
    edges: [topFront.name],
    mode: 'slide',
    along: [0, 1, 0],
    distanceMM: 5,
  }, 'slide_front');
  assert.equal(slid.operation, 'move-edge');
  assert.equal(slid.check.valid, true, slid.check.issues.join('; '));
  assert.ok(Math.abs(slid.volumeAfterMM3 - 9000) < 1e-4, `slid vol=${slid.volumeAfterMM3}`);

  // 2. Simultaneous 2D translate (+4 in Y, +6 in Z) on single straight edge -> hinged wedge (#5365)
  // YZ cross-section: (0,0) -> (20,0) -> (20,20) -> (4,26), area = 420 mm², V = 30 * 420 = 12,600 mm³
  const moved2D = directMoveEdges(box, {
    edges: [topFront.name],
    mode: 'translate',
    offset: [0, 4, 6],
  }, 'move_2d');
  assert.equal(moved2D.check.valid, true, moved2D.check.issues.join('; '));
  assert.equal(moved2D.movedFaceNames.length, 2);
  assert.ok(Math.abs(moved2D.volumeAfterMM3 - 12600) < 1e-4, `2D wedge vol=${moved2D.volumeAfterMM3}`);

  // 3. Hinged tilt (+15 deg about opposite top-back edge) -> V = 30 * (400 + 200 * tan(15°))
  const tilted = directMoveEdges(box, {
    edges: [topFront.name],
    mode: 'tilt',
    angleDeg: 15,
    targetFace: 'bx.top',
  }, 'tilt_top');
  const expectedTiltVol = 30 * (400 + 200 * Math.tan((15 * Math.PI) / 180));
  assert.equal(tilted.check.valid, true, tilted.check.issues.join('; '));
  assert.ok(Math.abs(tilted.volumeAfterMM3 - expectedTiltVol) < 1e-3, `tilt vol=${tilted.volumeAfterMM3}, exp=${expectedTiltVol}`);
  assertStepRoundTrip(tilted.brep, 'tilted_box', expectedTiltVol);

  // 4. Direct edge fillet (R=3) -> V = 12,000 - 30 * 9 * (1 - pi/4)
  const filleted = directMoveEdges(box, {
    edges: [topFront.name],
    mode: 'fillet',
    radiusMM: 3,
  }, 'edge_fillet');
  const expectedFilletVol = 12000 - 30 * 9 * (1 - Math.PI / 4);
  assert.equal(filleted.operation, 'edge-fillet');
  assert.equal(filleted.check.valid, true);
  assert.ok(Math.abs(filleted.volumeAfterMM3 - expectedFilletVol) < 1e-2, `fillet vol=${filleted.volumeAfterMM3}`);

  // 5. Direct edge chamfer (D=3) -> V = 12,000 - 30 * 4.5 = 11,865
  const chamfered = directMoveEdges(box, {
    edges: [topFront.name],
    mode: 'chamfer',
    distanceMM: 3,
  }, 'edge_chamfer');
  assert.equal(chamfered.operation, 'edge-chamfer');
  assert.equal(chamfered.check.valid, true);
  assert.ok(Math.abs(chamfered.volumeAfterMM3 - 11865) < 1e-2, `chamfer vol=${chamfered.volumeAfterMM3}`);

  // 6. Drag parallel to edge tangent cleanly refuses with [DIRECT_EDGE_PARALLEL]
  assert.throws(
    () => directMoveEdges(box, { edges: [topFront.name], mode: 'translate', offset: [5, 0, 0] }),
    /DIRECT_EDGE_PARALLEL/,
  );
});

test('directMoveEdges handles cylindrical and conical frustum rims (axial move, radial resize, exact elliptical tilt)', () => {
  // 1. Cylinder (R=10, H=20)
  const cyl = makeCylinder('cy', 0, 0, 10, 0, 20);
  const cylTopRim = cyl.edges.find(e => e.curve.degree === 2 && Math.abs(e.curve.controlPoints[0][2] - 20) < 1e-3);
  assert.ok(cylTopRim);

  const cylTaller = directMoveEdges(cyl, {
    edges: [cylTopRim.name ?? cylTopRim.id],
    mode: 'translate',
    offset: [0, 0, 6],
  }, 'cyl_axial');
  assert.equal(cylTaller.check.valid, true, cylTaller.check.issues.join('; '));
  assert.ok(Math.abs(cylTaller.volumeAfterMM3 - Math.PI * 100 * 26) < 1e-2);

  // Radial slide on cylinder wall resizes radius 10 -> 13
  const cylWallName = cyl.faces.find(f => f.analytic?.kind === 'cylinder')?.name;
  assert.ok(cylWallName);
  const cylWider = directMoveEdges(cyl, {
    edges: [cylTopRim.name ?? cylTopRim.id],
    mode: 'slide',
    targetFace: cylWallName,
    along: [1, 0, 0],
    distanceMM: 3,
  }, 'cyl_radial');
  assert.equal(cylWider.check.valid, true, cylWider.check.issues.join('; '));
  assert.ok(Math.abs(cylWider.volumeAfterMM3 - Math.PI * 169 * 20) < 1e-1, `cylWider vol=${cylWider.volumeAfterMM3}`);

  // 2. Conical frustum (R_bottom=14, R_top=8, H=12, Y-axis up, apex at y=28)
  const cone = makeConeFrustum('cn', 14, 8, 12);
  const coneTopRim = cone.edges.find(e => e.curve.degree === 2 && Math.abs(e.curve.controlPoints[0][1] - 12) < 1e-3);
  assert.ok(coneTopRim);

  // Axial move +4 mm along +Y -> H=16, R_top'=6, V = pi * 16 / 3 * (14^2 + 14*6 + 6^2)
  const coneTaller = directMoveEdges(cone, {
    edges: [coneTopRim.name ?? coneTopRim.id],
    mode: 'translate',
    offset: [0, 4, 0],
  }, 'cone_axial');
  const expectedConeVol = (Math.PI * 16 / 3) * (14 * 14 + 14 * 6 + 6 * 6);
  assert.equal(coneTaller.check.valid, true, coneTaller.check.issues.join('; '));
  assert.ok(
    Math.abs(coneTaller.volumeAfterMM3 - expectedConeVol) / expectedConeVol < 1e-4,
    `coneTaller vol=${coneTaller.volumeAfterMM3}, exp=${expectedConeVol}`,
  );
  assertStepRoundTrip(coneTaller.brep, 'cone_frustum_axial', expectedConeVol);

  // Exact projective rational elliptical tilt (+12° about X-axis through cap center [0, 12, 0])
  const coneTilted = directMoveEdges(cone, {
    edges: [coneTopRim.name ?? coneTopRim.id],
    mode: 'tilt',
    angleDeg: 12,
    pivot: [0, 12, 0],
    axis: [1, 0, 0],
  }, 'cone_tilt');
  assert.equal(coneTilted.check.valid, true, coneTilted.check.issues.join('; '));
  assertStepRoundTrip(coneTilted.brep, 'cone_frustum_elliptical_tilt', coneTilted.volumeAfterMM3);

  // Pushing past cone apex (y=28 -> offset +18) cleanly refuses
  assert.throws(
    () => directMoveEdges(cone, { edges: [coneTopRim.name ?? coneTopRim.id], mode: 'translate', offset: [0, 18, 0] }),
    BrepError,
  );
});

test('directMoveEdges supports tangent-chain propagation and multi-edge face-loop translation', () => {
  // 1. Filleted vertical front corners -> 3-edge G1 tangent chain (arc + front straight + arc)
  const box = makeBox('blk', 0, 0, 30, 20, 0, 20);
  const vFL = findEdgeNear(box, [0, 0, 10]);
  const vFR = findEdgeNear(box, [30, 0, 10]);
  const filleted = finishBrepEdges(box, [vFL.name, vFR.name], 4, 'fillet', 'vfil');
  const frontTopStraight = findEdgeNear(filleted, [15, 0, 20]);

  const chainMoved = directMoveEdges(filleted, {
    edges: [frontTopStraight.name],
    mode: 'translate',
    offset: [0, -5, 0],
    propagation: 'tangent-chain',
  }, 'chain_pull');
  assert.equal(chainMoved.check.valid, true, chainMoved.check.issues.join('; '));
  // Left straight + front-left fillet arc + front straight + front-right fillet arc + right straight = 5-edge G1 chain.
  assert.equal(chainMoved.resolvedEdgeNames.length, 5, `expected 5-edge G1 tangent chain, got ${JSON.stringify(chainMoved.resolvedEdgeNames)}`);
  assert.ok(Math.abs(chainMoved.volumeDeltaMM3 - 30 * 5 * 20) < 1e-2, `delta=${chainMoved.volumeDeltaMM3}`);
  assertStepRoundTrip(chainMoved.brep, 'tangent_chain_pull', chainMoved.volumeAfterMM3);

  // 2. Rectangular boss on a baseplate -> face-loop height growth & lateral relocation
  const plate = makeBox('pl', 0, 0, 50, 40, 0, 12);
  const boss = makeBox('bs', 15, 12, 35, 28, 12, 22); // 20 x 16 x 10
  const platedBoss = booleanAnalytic(plate, boss, 'union', { id: 'pb' });
  const bossTopEdge = findEdgeNear(platedBoss, [25, 12, 22]);

  const bossRaised = directMoveEdges(platedBoss, {
    edges: [bossTopEdge.name],
    mode: 'translate',
    offset: [0, 0, 6],
    propagation: 'face-loop',
  }, 'boss_raise');
  assert.equal(bossRaised.check.valid, true, bossRaised.check.issues.join('; '));
  assert.equal(bossRaised.resolvedEdgeNames.length, 4);
  assert.ok(Math.abs(bossRaised.volumeDeltaMM3 - 20 * 16 * 6) < 1e-2, `boss raise delta=${bossRaised.volumeDeltaMM3}`);

  const bossShifted = directMoveEdges(platedBoss, {
    edges: [bossTopEdge.name],
    mode: 'translate',
    offset: [6, 0, 0],
    propagation: 'face-loop',
  }, 'boss_shift');
  assert.equal(bossShifted.check.valid, true, bossShifted.check.issues.join('; '));
  assert.equal(bossShifted.resolvedEdgeNames.length, 4);
  assert.ok(Math.abs(bossShifted.volumeDeltaMM3) < 1e-2, `lateral shift should preserve volume, delta=${bossShifted.volumeDeltaMM3}`);
});

test('directMoveEdges with autoReblend preserves adjacent G1 and G2 fillets across edge-driven face moves', () => {
  const box = makeBox('rb', 0, 0, 40, 30, 0, 20);
  const topBack = findEdgeNear(box, [20, 30, 20]);
  const withFillet = finishBrepEdges(box, [topBack.name], 3, 'fillet', 'f_back');
  const topFront = findEdgeNear(withFillet, [20, 0, 20]);

  // Move sharp top-front edge up +6 mm -> raises top face while auto-unblending & restoring R=3 G1 fillet on top-back!
  const reblendedG1 = directMoveEdges(withFillet, {
    edges: [topFront.name],
    mode: 'translate',
    offset: [0, 0, 6],
    autoReblend: true,
  }, 'auto_g1');
  assert.equal(reblendedG1.operation, 'move-edge-auto-reblend');
  assert.equal(reblendedG1.check.valid, true, reblendedG1.check.issues.join('; '));
  assert.equal(reblendedG1.unblendedBlends?.length, 1);
  assert.equal(reblendedG1.reblendedEdgeNames?.length, 1);
  assert.deepEqual(reblendedG1.restoredContinuities, ['G1']);
  const expectedVol = 40 * 30 * 26 - 40 * 9 * (1 - Math.PI / 4);
  assert.ok(Math.abs(reblendedG1.volumeAfterMM3 - expectedVol) < 1e-1, `reblendedG1 vol=${reblendedG1.volumeAfterMM3}, exp=${expectedVol}`);
  assertStepRoundTrip(reblendedG1.brep, 'auto_reblend_g1', expectedVol);

  // Also test restoring with G2 continuity override
  const reblendedG2 = directMoveEdges(withFillet, {
    edges: [topFront.name],
    mode: 'translate',
    offset: [0, 0, 6],
    autoReblend: true,
    autoReblendOptions: { continuityOverride: 'G2', g2Tension: 0.5 },
  }, 'auto_g2');
  assert.equal(reblendedG2.operation, 'move-edge-auto-reblend');
  assert.equal(reblendedG2.check.valid, true, reblendedG2.check.issues.join('; '));
  assert.deepEqual(reblendedG2.restoredContinuities, ['G2']);
});

test('directMoveEdges deforms coplanar split-line edges via translate (ridge/valley/shift), slide, and tilt with strict B-Rep validity', () => {
  const splitBox = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'bx_sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
      { id: 'bx', kind: 'extrude', sketch: 'bx_sk', height: 10, from: 0 },
      { id: 'sl', kind: 'split-line', target: 'bx', faces: ['bx.top'], mode: 'intersection', plane: { origin: [15, 0, 0], normal: [1, 0, 0] } },
    ],
  }).outputs[0].brep;

  const splitEdge = findEdgeNear(splitBox, [15, 10, 10]);
  assert.ok(splitEdge.name && splitEdge.name.includes('top#'), `expected split edge name, got ${splitEdge.name}`);

  // 1. classifyEdgeDrag on coplanar split edge reports symmetric maxSafeDistance (~15mm) for +X and -X slides
  const clsPlusX = classifyEdgeDrag(splitBox, splitEdge.name, [1, 0, 0]);
  assert.equal(clsPlusX.intent, 'slide-face');
  assert.equal(clsPlusX.convexity, 'smooth');
  assert.ok(Math.abs(clsPlusX.dihedralDeg - 180) < 1e-3);
  assert.ok(Math.abs(clsPlusX.maxSafeDistance - 15) < 0.05, `plusX maxSafe=${clsPlusX.maxSafeDistance}`);

  const clsMinusX = classifyEdgeDrag(splitBox, splitEdge.name, [-1, 0, 0]);
  assert.equal(clsMinusX.intent, 'slide-face');
  assert.ok(Math.abs(clsMinusX.maxSafeDistance - 15) < 0.05, `minusX maxSafe=${clsMinusX.maxSafeDistance}`);

  const clsUpZ = classifyEdgeDrag(splitBox, splitEdge.name, [0, 0, 1]);
  assert.equal(clsUpZ.intent, 'tilt-face');
  assert.equal(clsUpZ.convexity, 'smooth');

  // 2. Translate +8 Z -> pitched roof ridge: V = 6000 + 0.5 * 30 * 8 * 20 = 8400 mm^3
  const ridge = directMoveEdges(splitBox, {
    edges: [splitEdge.name],
    mode: 'translate',
    offset: [0, 0, 8],
  }, 'split_ridge');
  assert.equal(ridge.check.valid, true, ridge.check.issues.join('; '));
  assert.ok(Math.abs(ridge.volumeAfterMM3 - 8400) < 1e-2, `ridge vol=${ridge.volumeAfterMM3}`);
  assert.ok(Math.abs(ridge.volumeDeltaMM3 - 2400) < 1e-2, `ridge delta=${ridge.volumeDeltaMM3}`);
  assertStepRoundTrip(ridge.brep, 'split_ridge', 8400);

  // 3. Translate -4 Z -> concave V-valley: V = 6000 - 0.5 * 30 * 4 * 20 = 4800 mm^3
  const valley = directMoveEdges(splitBox, {
    edges: [splitEdge.name],
    mode: 'translate',
    offset: [0, 0, -4],
  }, 'split_valley');
  assert.equal(valley.check.valid, true, valley.check.issues.join('; '));
  assert.ok(Math.abs(valley.volumeAfterMM3 - 4800) < 1e-2, `valley vol=${valley.volumeAfterMM3}`);

  // 4. Asymmetric translate (+5 X, +8 Z) -> shifted roof peak at x=20, z=18: V = 8400 mm^3
  const asymRidge = directMoveEdges(splitBox, {
    edges: [splitEdge.name],
    mode: 'translate',
    offset: [5, 0, 8],
  }, 'split_asym_ridge');
  assert.equal(asymRidge.check.valid, true, asymRidge.check.issues.join('; '));
  assert.ok(Math.abs(asymRidge.volumeAfterMM3 - 8400) < 1e-2, `asym vol=${asymRidge.volumeAfterMM3}`);
  const movedPeak = findEdgeNear(asymRidge.brep, [20, 10, 18]);
  assert.ok(movedPeak, 'expected shifted peak edge at x=20, z=18');

  // 5. Pure in-plane translate (+5 X) & mode:'slide' (+5 mm along +X) -> preserves exact volume (6000 mm^3)
  const shiftInPlane = directMoveEdges(splitBox, {
    edges: [splitEdge.name],
    mode: 'translate',
    offset: [5, 0, 0],
  }, 'split_shift');
  assert.equal(shiftInPlane.check.valid, true, shiftInPlane.check.issues.join('; '));
  assert.ok(Math.abs(shiftInPlane.volumeDeltaMM3) < 1e-4, `shift delta=${shiftInPlane.volumeDeltaMM3}`);
  assert.ok(findEdgeNear(shiftInPlane.brep, [20, 10, 10]));

  const slidSeam = directMoveEdges(splitBox, {
    edges: [splitEdge.name],
    mode: 'slide',
    along: [1, 0, 0],
    distanceMM: 5,
  }, 'split_slide');
  assert.equal(slidSeam.check.valid, true, slidSeam.check.issues.join('; '));
  assert.ok(Math.abs(slidSeam.volumeDeltaMM3) < 1e-4, `slide delta=${slidSeam.volumeDeltaMM3}`);
  assert.ok(findEdgeNear(slidSeam.brep, [20, 10, 10]));

  // 6. Mode:'tilt' (15 deg about default far edge) -> V = 6000 + 0.5 * 30 * (15 * sin(15°)) * 20
  const tiltedRidge = directMoveEdges(splitBox, {
    edges: [splitEdge.name],
    mode: 'tilt',
    angleDeg: 15,
  }, 'split_tilt');
  const expectedTiltVol = 6000 + 0.5 * 30 * (15 * Math.sin((15 * Math.PI) / 180)) * 20;
  assert.equal(tiltedRidge.check.valid, true, tiltedRidge.check.issues.join('; '));
  assert.ok(
    Math.abs(tiltedRidge.volumeAfterMM3 - expectedTiltVol) < 1e-2,
    `tilt vol=${tiltedRidge.volumeAfterMM3}, exp=${expectedTiltVol}`,
  );

  // 7. Mode:'tilt' with explicit pivot ON the split edge hinges only targetFace while the sibling stays flat
  const hingedHalf = directMoveEdges(splitBox, {
    edges: [splitEdge.name],
    mode: 'tilt',
    targetFace: 'bx.top#1',
    pivot: [15, 10, 10],
    axis: [0, 1, 0],
    angleDeg: 15,
  }, 'split_hinge_half');
  const expectedHingeVol = 6000 + 0.5 * 15 * (15 * Math.tan((15 * Math.PI) / 180)) * 20;
  assert.equal(hingedHalf.check.valid, true, hingedHalf.check.issues.join('; '));
  assert.ok(
    Math.abs(hingedHalf.volumeAfterMM3 - expectedHingeVol) < 1e-1,
    `hingedHalf vol=${hingedHalf.volumeAfterMM3}, exp=${expectedHingeVol}`,
  );

  // 8. Non-split outer edge on a split-line solid also moves cleanly (coplanar split vertex projection)
  const frontTopHalf = findEdgeNear(splitBox, [7.5, 0, 10]);
  const movedOuter = directMoveEdges(splitBox, {
    edges: [frontTopHalf.name],
    mode: 'slide',
    along: [0, 1, 0],
    distanceMM: 4,
  }, 'split_outer_slide');
  assert.equal(movedOuter.check.valid, true, movedOuter.check.issues.join('; '));
  assert.ok(Math.abs(movedOuter.volumeAfterMM3 - 30 * 16 * 10) < 1e-2, `movedOuter vol=${movedOuter.volumeAfterMM3}`);

  // 9. Degenerate split-edge moves (past boundary or piercing bottom face) are refused cleanly
  assert.throws(() => directMoveEdges(splitBox, {
    edges: [splitEdge.name],
    mode: 'slide',
    along: [1, 0, 0],
    distanceMM: 16,
  }, 'split_over_slide'), BrepError);

  assert.throws(() => directMoveEdges(splitBox, {
    edges: [splitEdge.name],
    mode: 'translate',
    offset: [0, 0, -10],
  }, 'split_touch_bottom'), BrepError);

  assert.throws(() => directMoveEdges(splitBox, {
    edges: [splitEdge.name],
    mode: 'translate',
    offset: [0, 0, -12],
  }, 'split_pierce_bottom'), BrepError);
});

test('#5365 directMoveEdges single-edge translate creates exact hinged wedge on 40x30x20 box (24000 -> 28416 mm³) and pure-Z wedge (27000 mm³)', () => {
  const box = makeBox('bx40', 0, 0, 40, 30, 0, 20); // V = 24,000 mm^3
  const topFront = findEdgeNear(box, [20, 0, 20]);

  // Exact #5365 repro: offset [0, -3.54, 5] -> YZ quad (0,0)-(30,0)-(30,20)-(-3.54,25)
  // Area = 0.5 * (30*20 + 30*25 + 20*3.54) = 710.4 mm^2 -> V = 40 * 710.4 = 28,416 mm^3 (NOT 33,540 mm^3!)
  const wedge = directMoveEdges(box, {
    edges: [topFront.name],
    mode: 'translate',
    offset: [0, -3.54, 5],
  }, 'wedge_5365');
  assert.equal(wedge.check.valid, true, wedge.check.issues.join('; '));
  assert.equal(checkBrep(wedge.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(wedge.volumeAfterMM3 - 28416) < 1e-4, `expected 28416, got ${wedge.volumeAfterMM3}`);
  assertStepRoundTrip(wedge.brep, 'wedge_5365', 28416);

  // Pure Z translate [0, 0, 5] -> YZ quad (0,0)-(30,0)-(30,20)-(0,25), Area = 675 mm^2 -> V = 27,000 mm^3
  const wedgeZ = directMoveEdges(box, {
    edges: [topFront.name],
    mode: 'translate',
    offset: [0, 0, 5],
  }, 'wedge_z');
  assert.equal(wedgeZ.check.valid, true, wedgeZ.check.issues.join('; '));
  assert.ok(Math.abs(wedgeZ.volumeAfterMM3 - 27000) < 1e-4, `expected 27000, got ${wedgeZ.volumeAfterMM3}`);

  // Degenerate downward translate piercing bottom face cleanly throws
  assert.throws(
    () => directMoveEdges(box, { edges: [topFront.name], mode: 'translate', offset: [0, 0, -25] }, 'wedge_pierce'),
    BrepError,
  );
});
