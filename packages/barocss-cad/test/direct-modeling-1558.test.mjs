// #1558: Direct Modeling — Feature Recognition, Delete Face & Heal, Unblend / Unchamfer,
// Cylindrical Hole/Boss Direct Resize, and History-Free Face Move/Offset tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  booleanAnalytic,
  finishBrepEdges,
  brepMassProperties,
  checkBrep,
  recognizeDirectFeatures,
  deleteFacesAndHeal,
  resizeCylindricalFeature,
  directMoveFaces,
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

test('#1558 recognizeDirectFeatures detects through-hole, blind-hole, boss, fillet, chamfer, and pocket', () => {
  // 1. Plate with through-hole (R=5) + blind-hole (R=4, depth=10) + cylindrical boss (R=6, height=8)
  const plate = makeBox('plate', 0, 0, 100, 60, 0, 20);
  const thruCyl = makeCylinder('thru', 20, 30, 5, -2, 22);
  const blindCyl = makeCylinder('blind', 50, 30, 4, 10, 22);
  const bossCyl = makeCylinder('boss', 80, 30, 6, 20, 28);

  let part = booleanAnalytic(plate, thruCyl, 'difference', { id: 'p1' });
  part = booleanAnalytic(part, blindCyl, 'difference', { id: 'p2' });
  part = booleanAnalytic(part, bossCyl, 'union', { id: 'p3' });

  const rec = recognizeDirectFeatures(part);
  assert.equal(rec.counts.throughHoles, 1, `expected 1 through-hole, got ${JSON.stringify(rec.counts)}`);
  assert.equal(rec.counts.blindHoles, 1, `expected 1 blind-hole, got ${JSON.stringify(rec.counts)}`);
  assert.equal(rec.counts.bosses, 1, `expected 1 boss, got ${JSON.stringify(rec.counts)}`);

  const thru = rec.features.find(f => f.kind === 'through-hole');
  assert.ok(thru && Math.abs(thru.radiusMM - 5) < 1e-4 && Math.abs(thru.depthMM - 20) < 1e-3);

  const blind = rec.features.find(f => f.kind === 'blind-hole');
  assert.ok(blind && Math.abs(blind.radiusMM - 4) < 1e-4 && Math.abs(blind.depthMM - 10) < 1e-3);

  const boss = rec.features.find(f => f.kind === 'boss');
  assert.ok(boss && Math.abs(boss.radiusMM - 6) < 1e-4 && Math.abs(boss.depthMM - 8) < 1e-3);

  // 2. Box with filleted edge and chamfered edge
  const box = makeBox('bx', 0, 0, 30, 30, 0, 20);
  const topEdges = box.edges.filter(e => (e.name ?? '').includes('bx.top'));
  assert.ok(topEdges.length >= 2);
  const filleted = finishBrepEdges(box, [topEdges[0].name], 3, 'fillet', 'fil1');
  const recFil = recognizeDirectFeatures(filleted);
  assert.equal(recFil.counts.fillets, 1);
  assert.ok(Math.abs(recFil.features[0].radiusMM - 3) < 1e-4);

  const chamfered = finishBrepEdges(box, [topEdges[0].name], 3, 'chamfer', 'ch1');
  const recCh = recognizeDirectFeatures(chamfered);
  assert.equal(recCh.counts.chamfers, 1);
  assert.ok(Math.abs(recCh.features[0].angleDeg - 45) < 1.0);

  // 3. Box with rectangular blind pocket
  const pocketCut = makeBox('pkt', 8, 8, 22, 22, 12, 24);
  const withPocket = booleanAnalytic(box, pocketCut, 'difference', { id: 'bp' });
  const recPkt = recognizeDirectFeatures(withPocket);
  assert.equal(recPkt.counts.pockets, 1);
  assert.ok(Math.abs(recPkt.features[0].depthMM - 8) < 1e-3);
});

test('#1558 deleteFacesAndHeal removes through-hole and blind pocket cleanly back to original solid volume', () => {
  const base = makeBox('blk', 0, 0, 50, 40, 0, 20); // volume = 40,000 mm^3
  const hole = makeCylinder('h', 25, 20, 6, -2, 22);
  const withHole = booleanAnalytic(base, hole, 'difference', { id: 'blk_h' });

  const rec = recognizeDirectFeatures(withHole);
  const thru = rec.features.find(f => f.kind === 'through-hole');
  assert.ok(thru);

  const healed = deleteFacesAndHeal(withHole, thru.faceNames, { id: 'heal_hole' });
  assert.equal(healed.operation, 'delete-face-heal');
  assert.equal(healed.check.valid, true, healed.check.issues.join('\n'));
  assert.ok(Math.abs(healed.volumeAfterMM3 - 40_000) < 1e-2, `healed vol=${healed.volumeAfterMM3}`);
  assert.ok(healed.volumeDeltaMM3 > Math.PI * 36 * 20 - 1);

  // Blind pocket defeaturing
  const pkt = makeBox('pkt', 10, 10, 40, 30, 12, 24);
  const withPocket = booleanAnalytic(base, pkt, 'difference', { id: 'blk_p' });
  const recP = recognizeDirectFeatures(withPocket);
  const pocketFeat = recP.features.find(f => f.kind === 'pocket');
  assert.ok(pocketFeat);

  const healedP = deleteFacesAndHeal(withPocket, pocketFeat.faceNames, { id: 'heal_pkt' });
  assert.equal(healedP.check.valid, true, healedP.check.issues.join('\n'));
  assert.ok(Math.abs(healedP.volumeAfterMM3 - 40_000) < 1e-2, `healed pocket vol=${healedP.volumeAfterMM3}`);
});

test('#1558 deleteFacesAndHeal unblends edge fillet and unchamfers edge chamfer back to exact sharp solid', () => {
  const box = makeBox('cb', 0, 0, 20, 20, 0, 20); // exact volume = 8,000 mm^3
  const targetEdge = box.edges.find(e => (e.name ?? '').includes('cb.top')).name;

  // 1. Unblend convex fillet (R=3 along 20mm edge removes 20 * 9 * (1 - pi/4) ≈ 38.63 mm^3 -> ~7961.37 mm^3)
  const filleted = finishBrepEdges(box, [targetEdge], 3, 'fillet', 'f_edge');
  assert.ok(brepMassProperties(filleted, 1).volume < 7975);
  const recFil = recognizeDirectFeatures(filleted);
  const filFeat = recFil.features.find(f => f.kind === 'fillet');
  assert.ok(filFeat);

  const unblended = deleteFacesAndHeal(filleted, filFeat.faceNames, { id: 'unblend_1' });
  assert.equal(unblended.operation, 'unblend');
  assert.equal(unblended.check.valid, true, unblended.check.issues.join('\n'));
  assert.equal(unblended.brep.faces.length, 6);
  assert.ok(Math.abs(unblended.volumeAfterMM3 - 8000) < 1e-2, `unblended vol=${unblended.volumeAfterMM3}`);

  // 2. Unchamfer planar chamfer
  const chamfered = finishBrepEdges(box, [targetEdge], 4, 'chamfer', 'c_edge');
  assert.ok(brepMassProperties(chamfered, 1).volume < 7900);
  const recCh = recognizeDirectFeatures(chamfered);
  const chFeat = recCh.features.find(f => f.kind === 'chamfer');
  assert.ok(chFeat);

  const unchamfered = deleteFacesAndHeal(chamfered, chFeat.faceNames, { id: 'unchamfer_1' });
  assert.equal(unchamfered.operation, 'unblend');
  assert.equal(unchamfered.check.valid, true, unchamfered.check.issues.join('\n'));
  assert.equal(unchamfered.brep.faces.length, 6);
  assert.ok(Math.abs(unchamfered.volumeAfterMM3 - 8000) < 1e-2, `unchamfered vol=${unchamfered.volumeAfterMM3}`);
});

test('#1558 resizeCylindricalFeature and directMoveFaces resize hole radius, offset planar face, and translate hole', () => {
  const plate = makeBox('pl', 0, 0, 60, 40, 0, 20); // 48,000 mm^3
  const hole = makeCylinder('bore', 30, 20, 5, -2, 22);
  const withHole = booleanAnalytic(plate, hole, 'difference', { id: 'pl_h' });

  const rec = recognizeDirectFeatures(withHole);
  const thru = rec.features.find(f => f.kind === 'through-hole');
  assert.ok(thru);

  // 1. Resize hole radius from R=5 mm to R=8 mm
  const resized = resizeCylindricalFeature(withHole, [thru.faceNames[0]], 8, 'resize_r8');
  assert.equal(resized.operation, 'resize-cylinder');
  assert.equal(resized.check.valid, true, resized.check.issues.join('\n'));
  const expectedVolR8 = 48_000 - Math.PI * 64 * 20;
  assert.ok(Math.abs(resized.volumeAfterMM3 - expectedVolR8) < 1e-1, `resized vol=${resized.volumeAfterMM3} vs ${expectedVolR8}`);

  // 2. Direct offset top planar face outward by +5 mm (plate thickness 20 -> 25 mm)
  const topFace = resized.brep.faces.find(f => (f.name ?? '').includes('pl.top'));
  assert.ok(topFace);
  const offsetRes = directMoveFaces(resized.brep, { faces: [topFace.name], mode: 'offset', distanceMM: 5 }, 'offset_top');
  assert.equal(offsetRes.check.valid, true, offsetRes.check.issues.join('\n'));
  const expectedVolH25 = 60 * 40 * 25 - Math.PI * 64 * 25;
  assert.ok(Math.abs(offsetRes.volumeAfterMM3 - expectedVolH25) < 1e-1, `offset vol=${offsetRes.volumeAfterMM3} vs ${expectedVolH25}`);

  // 3. Direct translate the through-hole laterally by [6, 0, 0] (volume remains unchanged!)
  const rec2 = recognizeDirectFeatures(offsetRes.brep);
  const thru2 = rec2.features.find(f => f.kind === 'through-hole');
  assert.ok(thru2);
  const movedHole = directMoveFaces(offsetRes.brep, { faces: [thru2.faceNames[0]], mode: 'translate', offset: [6, 0, 0] }, 'move_hole');
  assert.equal(movedHole.check.valid, true, movedHole.check.issues.join('\n'));
  assert.ok(Math.abs(movedHole.volumeDeltaMM3) < 1e-2, `lateral hole move preserves volume (delta=${movedHole.volumeDeltaMM3})`);
  const rec3 = recognizeDirectFeatures(movedHole.brep);
  const thru3 = rec3.features.find(f => f.kind === 'through-hole');
  assert.ok(thru3 && Math.abs(thru3.origin[0] - 36) < 1e-3, `hole moved from x=30 to x=36 (got ${thru3?.origin[0]})`);
});

test('#1558 refuses a bore that jumps completely outside its supporting face', () => {
  const plate = makeBox('boundary_host', 0, 0, 60, 40, 0, 20);
  const bore = makeCylinder('boundary_bore', 30, 20, 5, -2, 22);
  const model = booleanAnalytic(plate, bore, 'difference', { id: 'boundary_fixture' });
  const hole = recognizeDirectFeatures(model).features.find(f => f.kind === 'through-hole');
  const move = dx => directMoveFaces(model, { mode: 'translate', faces: [hole.faceNames[0]], offset: [dx, 0, 0] });
  assert.equal(move(24.9).check.valid, true, 'leave the remaining 0.1 mm wall valid');
  assert.throws(() => move(25.1), /invalid solid|outside/);
  assert.throws(() => move(36), /inner loop.*outside/);
  assert.equal(recognizeDirectFeatures(model).features.find(f => f.kind === 'through-hole').origin[0], 30);
});
