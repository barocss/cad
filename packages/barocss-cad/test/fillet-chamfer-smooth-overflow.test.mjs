// Wave 9: Plasticity/Parasolid-grade Fillet & Chamfer Smooth Overflow (Phase 1 — Face-Consumption).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  CadPartError,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  importStep,
  outputOf,
  revolveProfile,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const relErr = (got, exp) => Math.abs(got - exp) / Math.max(1, Math.abs(exp));

function assertValidAndStepRoundTrip(brep, label, expectedVol, relTol = 1e-5) {
  const rep = checkBrep(brep, { strict: true });
  assert.equal(rep.valid, true, `${label}: strict check failed: ${rep.issues.join('; ')}`);
  assert.equal(brep.bodies.length, 1, `${label}: expected single solid body`);
  const vol = brepMassProperties(brep, 1).volume;
  if (expectedVol !== undefined) {
    assert.ok(relErr(vol, expectedVol) < relTol, `${label}: vol=${vol} vs expected=${expectedVol}`);
  }
  const step = exportStep(brep, { name: label });
  const reimported = importStep(step);
  const repRt = checkBrep(reimported, { strict: true });
  assert.equal(repRt.valid, true, `${label}: STEP round-trip strict check failed: ${repRt.issues.join('; ')}`);
  const volRt = brepMassProperties(reimported, 1).volume;
  assert.ok(relErr(volRt, vol) < 1e-4, `${label}: STEP round-trip vol=${volRt} vs ${vol}`);
  return vol;
}

function edgeMid(e) {
  const p0 = e.curve.controlPoints[0];
  const p1 = e.curve.controlPoints[e.curve.controlPoints.length - 1];
  return [0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1]), 0.5 * (p0[2] + p1[2])];
}

function findEdgeNear(brep, target, tol = 0.05) {
  let best = null, bestD = Infinity;
  for (const e of brep.edges) {
    const m = edgeMid(e);
    const d = Math.hypot(m[0] - target[0], m[1] - target[1], m[2] - target[2]);
    if (d < bestD) { bestD = d; best = e; }
  }
  assert.ok(best && bestD <= tol, `no edge found near ${JSON.stringify(target)} (bestD=${bestD})`);
  return best;
}

test('Chamfer overflow: consumes a prior narrow bevel strip and intersects cleanly with the downstream wall', () => {
  const base = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
  ];
  const b0 = outputOf(evaluateCadPart(doc(base)), 'b').brep;
  const topFront = findEdgeNear(b0, [15, 0, 20]);
  const c1Feats = [
    ...base,
    { id: 'c1', kind: 'chamfer', target: 'b', edges: [topFront.name], distance: 2 },
  ];
  const afterC1 = outputOf(evaluateCadPart(doc(c1Feats)), 'c1').brep;
  const upperBevelEdge = findEdgeNear(afterC1, [15, 2, 20]);

  // Default (overflow: 'none') refuses since d=5 exceeds narrow 2.83 mm bevel strip.
  assert.throws(
    () => evaluateCadPart(doc([...c1Feats, { id: 'c2', kind: 'chamfer', target: 'c1', edges: [upperBevelEdge.name], distance: 5 }])),
    e => e instanceof CadPartError && /\[RADIUS_EXCEEDS_FACE\]/.test(e.message),
  );

  // With overflow: 'auto', the 5 mm chamfer consumes c1.face completely and lands cleanly on front (y=0).
  const outC2 = outputOf(evaluateCadPart(doc([
    ...c1Feats,
    { id: 'c2', kind: 'chamfer', target: 'c1', edges: [upperBevelEdge.name], distance: 5, overflow: 'auto' },
  ])), 'c2').brep;

  assert.equal(outC2.faces.some(f => f.name?.startsWith('c1.face')), false, 'prior narrow bevel c1.face must be completely consumed');
  // Analytical exact hit on y=0: A_top=(7, 20), A_bevel_virt=(2 - 5/sqrt2, 20 - 5/sqrt2).
  // Line hits y=0 at z = 20 - 7 * (5/sqrt2) / (5 + 5/sqrt2) = 20 - 7 / (sqrt2 + 1) = 20 - 7*(sqrt2 - 1).
  const zHit = 20 - 7 * (Math.SQRT2 - 1);
  const expectedVol = 30 * (20 * 20 - 0.5 * 7 * (20 - zHit));
  assertValidAndStepRoundTrip(outC2, 'chamfer_overflow_prior_bevel', expectedVol, 1e-6);

  // Two-distance asymmetric chamfer overflow on the same prior bevel also works via direct finishBrepEdges.
  const asym = finishBrepEdges(afterC1, [upperBevelEdge.name], 6, 'chamfer', 'c2_asym', {
    chamfer: { distance2: 4 },
    overflow: 'auto',
  });
  assert.equal(asym.faces.some(f => f.name?.startsWith('c1.face')), false);
  assertValidAndStepRoundTrip(asym, 'chamfer_overflow_asym_bevel');
});

test('Chamfer overflow: thin plate wall consumption (convex over convex far edge)', () => {
  const plate = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
    { id: 'p', kind: 'extrude', sketch: 's', height: 3 },
  ];
  const pBrep = outputOf(evaluateCadPart(doc(plate)), 'p').brep;
  const frontTop = findEdgeNear(pBrep, [15, 0, 3]);

  // Default refuses (5 > 3 mm wall height)
  assert.throws(
    () => evaluateCadPart(doc([...plate, { id: 'c', kind: 'chamfer', target: 'p', edges: [frontTop.name], distance: 5 }])),
    e => e instanceof CadPartError && /\[RADIUS_EXCEEDS_FACE\]/.test(e.message),
  );

  // overflow: 'auto' consumes the 3 mm front wall cleanly, meeting top at y=5 and bottom at y=2!
  const res = outputOf(evaluateCadPart(doc([
    ...plate,
    { id: 'c', kind: 'chamfer', target: 'p', edges: [frontTop.name], distance: 5, overflow: 'auto' },
  ])), 'c').brep;
  const expectedVol = 30 * (20 * 3 - 0.5 * (5 + 2) * 3); // 1485 mm^3
  assertValidAndStepRoundTrip(res, 'chamfer_overflow_thin_plate', expectedVol, 1e-6);
});

test('Chamfer overflow: stepped block convex top edge over concave shelf AND concave inside corner below narrow riser', () => {
  // X-Z stepped profile extruded along Y=24: base [0..30, 0..20], riser [0..24, 20..23] (height 3 mm, shelf width 6 mm).
  const stepProfile = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [30, 0] },
    { kind: 'line', start: [30, 20] },
    { kind: 'line', start: [24, 20] },
    { kind: 'line', start: [24, 23] },
    { kind: 'line', start: [0, 23] },
  ];
  const xzPlane = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
  const baseFeats = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: stepProfile, plane: xzPlane },
    { id: 'b', kind: 'extrude', sketch: 's', height: 24 },
  ];
  const baseBrep = outputOf(evaluateCadPart(doc(baseFeats)), 'b').brep;
  const baseVol = 24 * (30 * 20 + 24 * 3); // 24 * 672 = 16128 mm^3
  const convexRiserEdge = findEdgeNear(baseBrep, [24, -12, 23]);
  const concaveStepEdge = findEdgeNear(baseBrep, [24, -12, 20]);

  // 1. Convex top edge (24, 23) chamfered d=5 > riser height 3: consumes riser down to shelf z=20 without cutting below z=20!
  const convexOver = outputOf(evaluateCadPart(doc([
    ...baseFeats,
    { id: 'c', kind: 'chamfer', target: 'b', edges: [convexRiserEdge.name], distance: 5, overflow: 'auto' },
  ])), 'c').brep;
  const expectedConvexVol = baseVol - 24 * (0.5 * (5 + 2) * 3);
  assertValidAndStepRoundTrip(convexOver, 'chamfer_overflow_convex_step', expectedConvexVol, 1e-6);

  // 2. Concave inside corner (24, 20) chamfered d=5 > riser height 3: fills smoothly up to step top z=23 without protruding above z=23!
  const concaveOver = outputOf(evaluateCadPart(doc([
    ...baseFeats,
    { id: 'c', kind: 'chamfer', target: 'b', edges: [concaveStepEdge.name], distance: 5, overflow: 'auto' },
  ])), 'c').brep;
  const expectedConcaveVol = baseVol + 24 * (0.5 * (5 + 2) * 3);
  const maxZ = Math.max(...concaveOver.vertices.map(v => v.point[2]));
  assert.ok(maxZ <= 23 + 1e-6, `concave chamfer overflow must not protrude above z=23 (maxZ=${maxZ})`);
  assertValidAndStepRoundTrip(concaveOver, 'chamfer_overflow_concave_step', expectedConcaveVol, 1e-6);
});

test('Fillet smooth overflow: R=8 fillet consumes prior 2 mm bevel strip into exact G1-tangent analytic cylinder', () => {
  const base = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
  ];
  const b0 = outputOf(evaluateCadPart(doc(base)), 'b').brep;
  const topFront = findEdgeNear(b0, [15, 0, 20]);
  const c1Feats = [
    ...base,
    { id: 'c1', kind: 'chamfer', target: 'b', edges: [topFront.name], distance: 2 },
  ];
  const afterC1 = outputOf(evaluateCadPart(doc(c1Feats)), 'c1').brep;
  const upperBevelEdge = findEdgeNear(afterC1, [15, 2, 20]);

  // Bevel width is 2*sqrt(2) ~= 2.828 mm; for R=8 on 135 deg corner, setback = 8*(sqrt(2)-1) ~= 3.314 mm > 2.828 mm.
  // Default refuses with RADIUS_EXCEEDS_FACE
  assert.throws(
    () => evaluateCadPart(doc([...c1Feats, { id: 'f', kind: 'fillet', target: 'c1', edges: [upperBevelEdge.name], radius: 8 }])),
    e => e instanceof CadPartError && /\[RADIUS_EXCEEDS_FACE\]/.test(e.message),
  );

  // With overflow: 'auto', rolling ball consumes c1.face completely and lands G1-tangent to BOTH top and front!
  const outF = outputOf(evaluateCadPart(doc([
    ...c1Feats,
    { id: 'f', kind: 'fillet', target: 'c1', edges: [upperBevelEdge.name], radius: 8, overflow: 'auto' },
  ])), 'f').brep;

  assert.equal(outF.faces.some(f => f.name?.startsWith('c1.face')), false, 'prior narrow bevel must be completely consumed');
  // Exact volume matches a direct R=8 fillet on the sharp 30x20x20 box!
  const expectedVol = 30 * (20 * 20 - 64 * (1 - Math.PI / 4));
  assertValidAndStepRoundTrip(outF, 'fillet_overflow_prior_bevel', expectedVol, 1e-6);
});

test('Fillet smooth overflow: stepped riser (concave & convex) and circular low boss root with overflow: "auto"', () => {
  const xzPlane = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
  const lowStepProfile = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [24, 0] },
    { kind: 'line', start: [24, 6] },
    { kind: 'line', start: [8, 6] },
    { kind: 'line', start: [8, 9] },
    { kind: 'line', start: [0, 9] },
  ];
  const stepFeats = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: lowStepProfile, plane: xzPlane },
    { id: 'b', kind: 'extrude', sketch: 's', height: 24 },
  ];
  const stepBrep = outputOf(evaluateCadPart(doc(stepFeats)), 'b').brep;
  const concaveStep = findEdgeNear(stepBrep, [8, -12, 6]);
  const convexStep = findEdgeNear(stepBrep, [8, -12, 9]);

  const concaveFil = outputOf(evaluateCadPart(doc([
    ...stepFeats,
    { id: 'f', kind: 'fillet', target: 'b', edges: [concaveStep.name], radius: 5, overflow: 'auto' },
  ])), 'f').brep;
  assertValidAndStepRoundTrip(concaveFil, 'fillet_overflow_concave_step');

  const convexFil = outputOf(evaluateCadPart(doc([
    ...stepFeats,
    { id: 'f', kind: 'fillet', target: 'b', edges: [convexStep.name], radius: 5, overflow: 'auto' },
  ])), 'f').brep;
  assertValidAndStepRoundTrip(convexFil, 'fillet_overflow_convex_step');

  // Circular low boss (H=3 mm) concave root fillet r=5 mm via overflow: 'auto'
  const bossBase = [
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-12, -12], max: [12, 12] },
    { id: 'p', kind: 'extrude', sketch: 's0', height: 6 },
    { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 7 },
    { id: 'boss', kind: 'extrude', sketch: 'c0', from: 6, height: 3 },
    { id: 'u', kind: 'union', target: 'p', tool: 'boss' },
  ];
  const bossU = outputOf(evaluateCadPart(doc(bossBase)), 'u').brep;
  const footEdges = bossU.edges.filter(e => /p\.top/.test(e.name) && /boss\.side0/.test(e.name)).map(e => e.name);
  const circFil = outputOf(evaluateCadPart(doc([
    ...bossBase,
    { id: 'f', kind: 'fillet', target: 'u', edges: footEdges, radius: 5, overflow: 'auto' },
  ])), 'f').brep;
  assertValidAndStepRoundTrip(circFil, 'fillet_overflow_circular_boss');
});

test('Overflow fail-closed safety and fluent part() API support', () => {
  // 1. Over-large chamfer that would slice completely past the plate width refuses cleanly.
  const thinPlate = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 10] },
    { id: 'p', kind: 'extrude', sketch: 's', height: 3 },
  ];
  const pBrep = outputOf(evaluateCadPart(doc(thinPlate)), 'p').brep;
  const frontTop = findEdgeNear(pBrep, [15, 0, 3]);
  assert.throws(
    () => evaluateCadPart(doc([...thinPlate, { id: 'c', kind: 'chamfer', target: 'p', edges: [frontTop.name], distance: 12, overflow: 'auto' }])),
    e => e instanceof CadPartError && /\[RADIUS_EXCEEDS_FACE\]/.test(e.message),
  );

  // 2. Competing opposing fillets on narrow 8 mm box still refuse cleanly even with overflow: 'auto'.
  const narrow = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 8] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
  ];
  assert.throws(
    () => evaluateCadPart(doc([...narrow, { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side0|b.top', 'b.side2|b.top'], radius: 5, overflow: 'auto' }])),
    e => e instanceof CadPartError && /\[RADIUS_EXCEEDS_FACE\]/.test(e.message),
  );

  // 3. Invalid overflow enum refuses cleanly with INPUT.
  assert.throws(
    () => evaluateCadPart(doc([...narrow, { id: 'c', kind: 'chamfer', target: 'b', edges: ['b.side0|b.top'], distance: 2, overflow: 'invalid' }])),
    e => e instanceof CadPartError && e.code === 'INPUT',
  );

  // 4. Fluent part() API chamfer + fillet with { overflow: 'auto' }
  const fluentOut = part('plate-overflow')
    .box({ w: 30, d: 20, h: 3 })
    .chamfer(b => b.faces().facing('+z').edges().straight().sortBy('y').first(1), { distance: 5, overflow: 'auto' });
  const fluentVol = fluentOut.mass({ density: 1 }).volume;
  assert.ok(relErr(fluentVol, 30 * (20 * 3 - 0.5 * (5 + 2) * 3)) < 1e-6, `fluent chamfer overflow vol=${fluentVol}`);

  const filleted = part('bevel-overflow')
    .box({ w: 30, d: 20, h: 20 })
    .chamfer(b => b.faces().facing('+z').edges().straight().sortBy('y').first(1), { distance: 2 })
    .fillet(b => b.faces().facing('+z').edges().straight().sortBy('y').first(1), { radius: 8, overflow: 'auto' });
  assert.ok(relErr(filleted.mass({ density: 1 }).volume, 30 * (20 * 20 - 64 * (1 - Math.PI / 4))) < 1e-6, 'fluent fillet overflow exact volume');
});

test('Simultaneous chamfer on concave inner corners: L-bracket mitered reflex corner, all-edges mixed corner, tilted frame, and concave boss foot', () => {
  const lSegs = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [40, 0] },
    { kind: 'line', start: [40, 20] },
    { kind: 'line', start: [20, 20] },
    { kind: 'line', start: [20, 40] },
    { kind: 'line', start: [0, 40] },
  ];
  const lFeats = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: lSegs },
    { id: 'e', kind: 'extrude', sketch: 's', height: 20 },
  ];
  const lBrep = outputOf(evaluateCadPart(doc(lFeats)), 'e').brep;
  const baseVol = 40 * 40 * 20 - 20 * 20 * 20;

  // 1. Two convex bottom edges meeting at the 270° reflex corner of the bottom face: exact miter pyramid d^3/3.
  const d = 1.0;
  const innerBot = ['e.bottom|e.side2', 'e.bottom|e.side3'];
  const ch2 = outputOf(evaluateCadPart(doc([...lFeats, { id: 'c', kind: 'chamfer', target: 'e', edges: innerBot, distance: d }])), 'c').brep;
  const exp2 = baseVol - 2 * (0.5 * d * d * 20) - (d * d * d) / 3;
  assertValidAndStepRoundTrip(ch2, 'concave_l_inner_2edge_chamfer', exp2, 1e-9);

  // 2. Simultaneous chamfer on ALL 18 sharp edges of the concave L-bracket (mixed 2 convex + 1 concave at inner corners).
  const allEdges = lBrep.edges.map(e => e.name);
  const chAll = outputOf(evaluateCadPart(doc([...lFeats, { id: 'c', kind: 'chamfer', target: 'e', edges: allEdges, distance: d }])), 'c').brep;
  assertValidAndStepRoundTrip(chAll, 'concave_l_all_edges_chamfer');
  assert.equal(chAll.faces.length, 26);

  // 3. Tilted off-origin affine frame parity (Pillar 2): identical volume to axis-aligned reflex chamfer.
  const tiltedPlane = { origin: [15, -7, 12], normal: [-0.8, 0, 0.6], xAxis: [0.6, 0, 0.8] };
  const tiltedFeats = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: lSegs, plane: tiltedPlane },
    { id: 'e', kind: 'extrude', sketch: 's', height: 20 },
  ];
  const chTilted = outputOf(evaluateCadPart(doc([...tiltedFeats, { id: 'c', kind: 'chamfer', target: 'e', edges: innerBot, distance: d }])), 'c').brep;
  assertValidAndStepRoundTrip(chTilted, 'concave_l_tilted_inner_chamfer', exp2, 1e-7);

  // 4. Concave boss foot: two concave horizontal edges meeting at a convex vertical corner (inside corner of plate top).
  const bossFeats = [
    { id: 'sp', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'p', kind: 'extrude', sketch: 'sp', height: 10 },
    { id: 'sb', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'b', kind: 'extrude', sketch: 'sb', from: 10, height: 15 },
    { id: 'u', kind: 'union', target: 'p', tool: 'b' },
  ];
  const uBrep = outputOf(evaluateCadPart(doc(bossFeats)), 'u').brep;
  const bossFoot = uBrep.edges.filter(e => e.name.includes('p.top') && (e.name.includes('b.side1') || e.name.includes('b.side2'))).map(e => e.name);
  assert.equal(bossFoot.length, 2);
  const chFoot = outputOf(evaluateCadPart(doc([...bossFeats, { id: 'c', kind: 'chamfer', target: 'u', edges: bossFoot, distance: d }])), 'c').brep;
  const expFoot = (40 * 40 * 10 + 20 * 20 * 15) + 2 * (0.5 * d * d * 20) + (d * d * d) / 3;
  assertValidAndStepRoundTrip(chFoot, 'concave_boss_foot_2edge_chamfer', expFoot, 1e-9);
});

test('Stepped staircase simultaneous convex+concave chamfer merges coplanar ramps with unique live edge names', () => {
  // 2-step staircase: b1 [0..40]x[0..20]x[0..6], b2 [10..30]x[0..20]x[6..12], b3 [16..24]x[0..20]x[12..18].
  const stairFeats = [
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] },
    { id: 'b1', kind: 'extrude', sketch: 's1', height: 6 },
    { id: 's2', kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [30, 20] },
    { id: 'b2', kind: 'extrude', sketch: 's2', from: 6, height: 6 },
    { id: 'u1', kind: 'union', target: 'b1', tool: 'b2' },
    { id: 's3', kind: 'sketch', profile: 'rectangle', min: [16, 0], max: [24, 20] },
    { id: 'b3', kind: 'extrude', sketch: 's3', from: 12, height: 6 },
    { id: 'u2', kind: 'union', target: 'u1', tool: 'b3' },
  ];
  const base = outputOf(evaluateCadPart(doc(stairFeats)), 'u2').brep;
  const hEdges = base.edges
    .filter(e => {
      const [p0, p1] = e.vertices.map(vid => base.vertices.find(v => v.id === vid).point);
      return Math.abs(p0[2] - p1[2]) < 1e-6 && p0[2] > 1 && Math.abs(p0[0] - p1[0]) < 1e-6 && Math.abs(p0[1] - p1[1]) > 10;
    })
    .map(e => e.name);
  assert.equal(hEdges.length, 10, 'expected 6 convex + 4 concave staircase step edges');

  const d = 3;
  const ch = finishBrepEdges(base, hEdges, d, 'chamfer', 'cb');
  // 6 convex edges remove 6 * (0.5 * d^2 * 20) = 540; 4 concave edges add 4 * (0.5 * d^2 * 20) = 360.
  const expectedVol = 40 * 20 * 6 + 20 * 20 * 6 + 8 * 20 * 6 - 2 * (0.5 * d * d * 20);
  const names = ch.edges.map(e => e.name);
  assert.equal(new Set(names).size, names.length, 'every stitched edge must have a unique live name after coplanar ramp merge');
  // Signed outward normal check on the top plateau (must point +Z, never inverted).
  const topFace = ch.faces.find(f => f.name === 'b3.top');
  assert.ok(topFace?.analytic?.kind === 'plane' && topFace.analytic.normal[2] >= 1 - 1e-9, 'b3.top outward normal must point +Z');
  assertValidAndStepRoundTrip(ch, 'staircase_coplanar_merge_chamfer', expectedVol, 1e-9);
});

test('C-collar cylindrical-arc + planar-cut inside-corner chamfer succeeds across spans, axes, SE(3) frames, and part-finish (#5768)', () => {
  // 1. Exact #5768 boolean C-collar (hollow Y-axis cylinder minus front box).
  const collarDoc = doc([
    { id: 's1', kind: 'sketch', plane: { origin: [0, -3.25, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 13.6 },
    { id: 'outer', kind: 'extrude', sketch: 's1', height: 6.5 },
    { id: 's2', kind: 'sketch', plane: { origin: [0, -4, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 10.9 },
    { id: 'inner', kind: 'extrude', sketch: 's2', height: 8.0 },
    { id: 'h', kind: 'difference', target: 'outer', tool: 'inner' },
    { id: 'sc', kind: 'sketch', plane: { origin: [0, -5, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [0, -11], max: [18, 11] },
    { id: 'cut', kind: 'extrude', sketch: 'sc', height: 10 },
    { id: 'c', kind: 'difference', target: 'h', tool: 'cut' },
  ]);
  const collar = outputOf(evaluateCadPart(collarDoc), 'c').brep;
  const collarBaseVol = brepMassProperties(collar, 1).volume;
  const outerAndCutEdges = collar.edges.filter(e =>
    e.name === 'outer.bottom|outer.side0#2' || e.name === 'outer.bottom|outer.side0#1'
    || e.name === 'outer.side0|outer.top#1' || e.name === 'outer.side0|outer.top#2'
    || e.name === 'cut.side2|outer.bottom' || e.name === 'cut.side0|outer.bottom'
    || e.name === 'cut.side2|outer.top' || e.name === 'cut.side0|outer.top',
  ).map(e => e.name);
  assert.equal(outerAndCutEdges.length, 8);
  const chCollar = finishBrepEdges(collar, outerAndCutEdges, 0.4, 'chamfer', 'ch_c');
  const chCollarVol = assertValidAndStepRoundTrip(chCollar, 'c_collar_5768_chamfer');
  assert.ok(chCollarVol < collarBaseVol, 'chamfer must remove positive material');

  // 2. Revolved partial arc-collars across spans (90, 180, 240, 300) and axes (x, y, z).
  const rIn = 10.9, rOut = 13.6, h = 6.5;
  const makeArcCollar = (spanDeg, axis) => {
    const plane = axis === 'z'
      ? { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }
      : axis === 'y'
        ? { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }
        : { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [0, 1, 0] };
    return outputOf(evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', plane, profile: 'rectangle', min: [rIn, -h / 2], max: [rOut, h / 2] },
      { id: 'rc', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: spanDeg },
    ])), 'rc').brep;
  };
  const isInternalSeam = (n) =>
    n.includes('side0#1|rc.side0#2') || n.includes('side1#1|rc.side1#2')
    || n.includes('side2#1|rc.side2#2') || n.includes('side3#1|rc.side3#2');

  for (const span of [90, 180, 240, 300]) {
    const exactBaseVol = (span / 360) * Math.PI * (rOut * rOut - rIn * rIn) * h;
    let refChamferVol;
    for (const axis of ['z', 'y', 'x']) {
      const c = makeArcCollar(span, axis);
      assert.ok(relErr(brepMassProperties(c, 1).volume, exactBaseVol) < 1e-10, `span=${span} ax=${axis} base volume`);
      const nonSeam = c.edges.map(e => e.name).filter(n => !isInternalSeam(n));
      const ch = finishBrepEdges(c, nonSeam, 0.4, 'chamfer', `ch_${span}_${axis}`);
      const vol = refChamferVol === undefined
        ? assertValidAndStepRoundTrip(ch, `arc_collar_${span}_${axis}`)
        : brepMassProperties(ch, 1).volume;
      if (refChamferVol === undefined) refChamferVol = vol;
      assert.equal(checkBrep(ch, { strict: true }).valid, true, `span=${span} ax=${axis} strict check`);
      assert.ok(relErr(vol, refChamferVol) < 1e-7, `span=${span} ax=${axis} vol=${vol} vs ref=${refChamferVol}`);
    }
  }

  // 3. Off-origin rotated SE(3) frame parity on 240-deg arc collar.
  const base240 = makeArcCollar(240, 'z');
  const ref240Edges = base240.edges.map(e => e.name).filter(n => !isInternalSeam(n));
  const ref240Vol = brepMassProperties(finishBrepEdges(base240, ref240Edges, 0.4, 'chamfer', 'r240'), 1).volume;
  const lenA = Math.hypot(1, -2, 0.5), ux = 1 / lenA, uy = -2 / lenA, uz = 0.5 / lenA;
  const ang = 67 * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang), ta = 1 - ca;
  const R = [
    ta * ux * ux + ca, ta * ux * uy - sa * uz, ta * ux * uz + sa * uy,
    ta * ux * uy + sa * uz, ta * uy * uy + ca, ta * uy * uz - sa * ux,
    ta * ux * uz - sa * uy, ta * uy * uz + sa * ux, ta * uz * uz + ca,
  ];
  const tb = transformBrep(base240, { matrix: R, offset: [400, -300, 200] }, '_t');
  const tbEdges = tb.edges.map(e => e.name).filter(n => !isInternalSeam(n));
  const chFar = finishBrepEdges(tb, tbEdges, 0.4, 'chamfer', 'f240');
  assertValidAndStepRoundTrip(chFar, 'arc_collar_240_rot67_off', ref240Vol, 1e-7);

  // 4. part-finish mixed planar wedge + curved arc chamfer promotes wedge into general pass cleanly.
  const mixedRes = outputOf(evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [rIn, -h / 2], max: [rOut, h / 2] },
    { id: 'n1', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 240 },
    { id: 'n4', kind: 'chamfer', target: 'n1', edges: ['n1.side0#1|n1.side3#1', 'n1.side0#1|n1.start'], distance: 0.4 },
  ])), 'n4').brep;
  assertValidAndStepRoundTrip(mixedRes, 'arc_collar_part_finish_mixed');
});

test('cone frustum chamfer: large-cap, small-cap, both-caps, asymmetric, rotated off-origin, and typed refusals (#5790)', () => {
  const pi = Math.PI;
  const near = (a, b, rel) => Math.abs(a - b) <= rel * Math.abs(b);
  const coneTopFrustum = (bottom = 8, top = 5, height = 4, angle = 360) => revolveProfile({
    id: 'cone',
    profile: [[0, 0], [bottom, 0], [top, height], [0, height]].map(start => ({ kind: 'line', start })),
    axis: { origin: [0, 0], direction: [0, 1] },
    angle,
  });
  const circularRimsAtY = (body, y) => body.edges.filter(e => e.curve.degree === 2 && e.curve.controlPoints.every(p => Math.abs(p[1] - y) <= 1e-6));
  const watertight = (b) => {
    const m = tessellateBrep(b, { segmentsPerQuarter: 16 }), p = m.positions, ix = m.indices, he = new Map();
    const key = i => p[i * 3] + ',' + p[i * 3 + 1] + ',' + p[i * 3 + 2];
    for (let t = 0; t < ix.length; t += 3) for (let e = 0; e < 3; e++) {
      const s = key(ix[t + e]) + '>' + key(ix[t + (e + 1) % 3]);
      he.set(s, (he.get(s) ?? 0) + 1);
    }
    return [...he].every(([s, n]) => { const [x, y] = s.split('>'); return he.get(y + '>' + x) === n; });
  };
  const expVol = (r1, r2, h, d1Cap, d1Cone, d2Cap, d2Cone) => {
    const L = Math.hypot(r2 - r1, h), sinA = Math.abs(r2 - r1) / L, cosA = h / L;
    const rem = (r, isLarge, dc, dk) => (dc <= 0 || dk <= 0) ? 0 : 2 * pi * ((r + (r - dc) + (r + (isLarge ? -sinA : sinA) * dk)) / 3) * (0.5 * dc * dk * cosA);
    return (pi * h / 3) * (r1 * r1 + r1 * r2 + r2 * r2) - rem(r1, r1 > r2, d1Cap, d1Cone) - rem(r2, r2 > r1, d2Cap, d2Cone);
  };
  const assertSignedOutward = (b, axisCenter = [0, 0, 0], midY = 2) => {
    const m = tessellateBrep(b, { segmentsPerQuarter: 16 }), pos = m.positions, idx = m.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
      const ax = pos[i1] - pos[i0], ay = pos[i1 + 1] - pos[i0 + 1], az = pos[i1 + 2] - pos[i0 + 2];
      const bx = pos[i2] - pos[i0], by = pos[i2 + 1] - pos[i0 + 1], bz = pos[i2 + 2] - pos[i0 + 2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const cx = (pos[i0] + pos[i1] + pos[i2]) / 3 - axisCenter[0];
      const cy = (pos[i0 + 1] + pos[i1 + 1] + pos[i2 + 1]) / 3 - (axisCenter[1] + midY);
      const cz = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3 - axisCenter[2];
      assert.ok(nx * cx + ny * cy + nz * cz > -1e-6, `inverted triangle normal at [${cx},${cy},${cz}]`);
    }
  };

  // 1. Small cap only (one half-rim finishes full circle, exact Pappus volume & centroid).
  const f85 = coneTopFrustum(8, 5, 4), before = structuredClone(f85);
  const smallOnly = finishBrepEdges(f85, [circularRimsAtY(f85, 4)[0].name], 1, 'chamfer', 'c');
  assert.equal(checkBrep(smallOnly, { strict: true }).valid, true);
  assert.ok(watertight(smallOnly));
  const mSmall = brepMassProperties(smallOnly, 1);
  assert.ok(near(mSmall.volume, 12608 * pi / 75, 1e-9));
  mSmall.centroid.forEach((x, i) => assert.ok(Math.abs(x - [0, 1626 / 985, 0][i]) <= 1e-9));
  assert.deepEqual(f85, before);

  // 2. Large cap only on (8,5,4): removed triangle (8,0),(7,0),(37/5,4/5), V = 12452*pi/75.
  const largeOnly = finishBrepEdges(f85, [circularRimsAtY(f85, 0)[0].name], 1, 'chamfer', 'c');
  assert.equal(checkBrep(largeOnly, { strict: true }).valid, true);
  assert.ok(watertight(largeOnly));
  assert.ok(near(brepMassProperties(largeOnly, 1).volume, 12452 * pi / 75, 1e-10));
  assertSignedOutward(largeOnly, [0, 0, 0], 2);

  // 3. Both caps simultaneously across r1>r2, near-kiss (d=2.4 on L=5), and r2>r1 eye_flare.
  for (const [r1, r2, h, d] of [[8, 5, 4, 1], [9, 6, 4, 2.4], [13.5, 19, 18, 1]]) {
    const f = coneTopFrustum(r1, r2, h);
    const allRims = [...circularRimsAtY(f, 0), ...circularRimsAtY(f, h)].map(e => e.name);
    const out = finishBrepEdges(f, allRims, d, 'chamfer', 'c');
    const report = checkBrep(out, { strict: true });
    assert.equal(report.valid, true, JSON.stringify(report.issues));
    assert.equal(out.faces.length, 8);
    assert.ok(watertight(out));
    assert.ok(near(brepMassProperties(out, 1).volume, expVol(r1, r2, h, d, d, d, d), 1e-10));
    assertSignedOutward(out, [0, 0, 0], h * 0.5);
  }

  // 4. Asymmetric distance2 chamfer on both caps (L=5, 1+3=4 < 5) + large cap only when r2>r1.
  const fAsym = coneTopFrustum(9, 6, 4);
  const asymOut = finishBrepEdges(fAsym, [...circularRimsAtY(fAsym, 0), ...circularRimsAtY(fAsym, 4)].map(e => e.name), 1, 'chamfer', 'c', { chamfer: { distance2: 3 } });
  assert.equal(checkBrep(asymOut, { strict: true }).valid, true);
  assert.ok(watertight(asymOut));
  assert.ok(near(brepMassProperties(asymOut, 1).volume, expVol(9, 6, 4, 1, 3, 3, 1), 1e-10));

  const ef = coneTopFrustum(13.5, 19, 18);
  const efLarge = finishBrepEdges(ef, [circularRimsAtY(ef, 18)[0].name], 1, 'chamfer', 'c');
  assert.equal(checkBrep(efLarge, { strict: true }).valid, true);
  assert.ok(near(brepMassProperties(efLarge, 1).volume, expVol(13.5, 19, 18, 0, 0, 1, 1), 1e-10));

  // 5. Far-origin rotated SE(3) frame ([35, -50, 72] deg at [1200, -900, 500]).
  const rx = 35 * pi / 180, ry = -50 * pi / 180, rz = 72 * pi / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  const mat = [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx, sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx, -sy, cy * sx, cy * cx];
  const moved = transformBrep(ef, { matrix: mat, offset: [1200, -900, 500] });
  const movedOut = finishBrepEdges(moved, moved.edges.filter(e => e.curve.degree === 2).map(e => e.name), 1, 'chamfer', 'c');
  assert.equal(checkBrep(movedOut, { strict: true }).valid, true);
  assert.equal(movedOut.faces.length, 8);
  assert.ok(near(brepMassProperties(movedOut, 1).volume, expVol(13.5, 19, 18, 1, 1, 1, 1), 1e-10));

  // 6. Typed refusals: partial rim, concave stepped rim, non-positive/non-finite d, oversized, kiss, and overlap.
  const scope = (body, y, distance, radius) => {
    const edge = circularRimsAtY(body, y).find(e => radius === undefined || Math.abs(Math.hypot(e.curve.controlPoints[0][0], e.curve.controlPoints[0][2]) - radius) <= 1e-9);
    assert.ok(edge);
    assert.throws(() => finishBrepEdges(body, [edge.name], distance, 'chamfer', 'c'),
      e => e instanceof BrepError && e.code === 'GEOMETRY' && e.message === `B-rep: CAPABILITY: [CONE_TOP_CHAMFER_SCOPE] edge ${edge.name}: only a convex full-circle cap rim of one solid conical frustum is supported`);
  };
  const size = (body, distance, both = false) => {
    const edges = both ? [...circularRimsAtY(body, 0), ...circularRimsAtY(body, 4)].map(e => e.name) : [circularRimsAtY(body, 4)[0].name];
    assert.throws(() => finishBrepEdges(body, edges, distance, 'chamfer', 'c'),
      e => e instanceof BrepError && e.code === 'INPUT' && /^B-rep: PARAMETER: \[CONE_TOP_CHAMFER_SIZE\] edge [^:]+: the distance must stay strictly inside both faces and away from the axis$/.test(e.message));
  };
  scope(coneTopFrustum(8, 5, 4, 180), 4, 1);
  scope(revolveProfile({ id: 'concave', profile: [[0, 0], [8, 0], [8, 1], [6, 1], [4, 4], [0, 4]].map(start => ({ kind: 'line', start })), axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }), 1, 1, 6);
  for (const distance of [0, -1, NaN, Infinity]) size(coneTopFrustum(), distance);
  size(coneTopFrustum(), 5);
  size(coneTopFrustum(9, 6), 5);
  size(coneTopFrustum(9, 6, 4), 2.5, true);
  size(coneTopFrustum(9, 6, 4), 3.0, true);
  const largeRim = circularRimsAtY(f85, 0)[0];
  for (const d of [5, 8, 9]) {
    assert.throws(() => finishBrepEdges(f85, [largeRim.name], d, 'chamfer', 'c'),
      e => e instanceof BrepError && e.code === 'INPUT' && e.message.includes('[CONE_TOP_CHAMFER_SIZE]'));
  }
});
