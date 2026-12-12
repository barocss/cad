import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  defeatureStepBrep,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  importStep,
  kernelDiagnosticOf,
  recognizeStepDirectFeatures,
  removeStepDirectFeature,
  resizeStepDirectFeature,
} from '../dist/index.js';

function makeBlock(width = 80, depth = 60, height = 24, id = 'block') {
  const hw = width / 2;
  const hd = depth / 2;
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [-hw, -hd], max: [hw, hd] },
      { id, kind: 'extrude', sketch: `${id}_sk`, height, from: 0 },
    ],
  }).outputs[0].brep;
}

function makeCylinderZ(cx, cy, radius, z0, z1, id) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [cx, cy], radius },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

function addCounterbore(brep, { cx, cy, cbDia, cbDepth, pilotDia, height = 24, blindDepth, id = 'cb' }) {
  const topZ = height;
  const cbTool = makeCylinderZ(cx, cy, cbDia / 2, topZ - cbDepth, topZ + 1, `${id}_cb`);
  const pilotZ0 = blindDepth !== undefined ? topZ - blindDepth : -1;
  const pilotTool = makeCylinderZ(cx, cy, pilotDia / 2, pilotZ0, topZ + 1, `${id}_pilot`);
  let out = booleanAnalytic(brep, cbTool, 'difference', { id: `${id}_cut_cb` });
  out = booleanAnalytic(out, pilotTool, 'difference', { id: `${id}_cut_pilot` });
  return out;
}

function findTopEdgeName(brep, which) {
  let maxZ = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const v of brep.vertices) {
    if (v.point[2] > maxZ) maxZ = v.point[2];
    if (v.point[1] < minY) minY = v.point[1];
    if (v.point[1] > maxY) maxY = v.point[1];
  }
  for (const e of brep.edges) {
    const cps = e.curve?.controlPoints;
    if (!cps || cps.length < 2) continue;
    const p0 = cps[0];
    const p1 = cps[cps.length - 1];
    if (Math.abs(p0[2] - maxZ) > 0.1 || Math.abs(p1[2] - maxZ) > 0.1) continue;
    const dx = Math.abs(p1[0] - p0[0]);
    const dy = Math.abs(p1[1] - p0[1]);
    if (which === 'x-front' && dx > 10 && dy < 0.1 && Math.abs(p0[1] - minY) < 0.2) return e.name ?? e.id;
    if (which === 'x-back' && dx > 10 && dy < 0.1 && Math.abs(p0[1] - maxY) < 0.2) return e.name ?? e.id;
    if (which === 'x' && dx > 10 && dy < 0.1) return e.name ?? e.id;
    if (which === 'y' && dy > 10 && dx < 0.1) return e.name ?? e.id;
  }
  throw new Error(`No top edge matching ${which} found`);
}

function stripAllNames(brep) {
  return {
    ...brep,
    faces: brep.faces.map(f => {
      const copy = { ...f };
      delete copy.name;
      return copy;
    }),
    edges: brep.edges.map(e => {
      const copy = { ...e };
      delete copy.name;
      return copy;
    }),
  };
}

function roundtripForeignStep(brep, name = 'FOREIGN_CAD_PART') {
  const stepText = exportStep(brep, { name });
  // Simulate foreign CAD STEP dialect (SolidWorks/NX/CATIA): replace product header & import history-free B-Rep
  const foreignStep = stepText.replace(/BaroCSS/gi, 'FOREIGN_MCAD_EXPORTER');
  const imported = importStep(foreignStep);
  assert.equal(checkBrep(imported, { strict: true }).valid, true, 'imported STEP solid must be strict-valid');
  return stripAllNames(imported);
}

test('STEP direct-edit: foreign STEP roundtrip recognizes through & blind counterbores, fillets, and chamfers', () => {
  let part = makeBlock(80, 60, 24, 'housing');
  // Through-counterbore at (-16, 0): Ø14 × 6 mm counterbore + Ø7 mm through pilot
  part = addCounterbore(part, { cx: -16, cy: 0, cbDia: 14, cbDepth: 6, pilotDia: 7, height: 24, id: 'cb_thru' });
  // Blind counterbore at (+16, 0): Ø12 × 5 mm counterbore + Ø6 mm blind pilot (total depth 16 mm)
  part = addCounterbore(part, { cx: 16, cy: 0, cbDia: 12, cbDepth: 5, pilotDia: 6, height: 24, blindDepth: 16, id: 'cb_blind' });

  // Add a R3 fillet on the front top X-edge and a 2 mm chamfer on the opposite back top X-edge
  const topFront = findTopEdgeName(part, 'x-front');
  part = finishBrepEdges(part, [topFront], 3, 'fillet', 'f_top_front');
  const topBack = findTopEdgeName(part, 'x-back');
  part = finishBrepEdges(part, [topBack], 2, 'chamfer', 'c_top_back');

  assert.equal(checkBrep(part, { strict: true }).valid, true);

  // Foreign STEP roundtrip with all face/edge names stripped
  const imported = roundtripForeignStep(part, 'MACHINED_BLOCK_FOREIGN');
  assert.ok(imported.faces.every(f => f.name === undefined), 'all face names stripped before recognition');

  const rec = recognizeStepDirectFeatures(imported);
  assert.equal(rec.counts.counterbores, 2, 'should recognize both through and blind counterbores');
  assert.equal(rec.counts.fillets, 1, 'should recognize the R3 rolling-ball fillet');
  assert.equal(rec.counts.chamfers, 1, 'should recognize the 2 mm chamfer');
  assert.equal(rec.counts.throughHoles, 0, 'counterbore pilot bores must not be double-counted as separate through-holes');
  assert.equal(rec.counts.blindHoles, 0, 'blind counterbore must not be double-counted as separate blind-hole');

  const cbs = rec.features.filter(f => f.kind === 'counterbore');
  const thruCb = cbs.find(c => !c.counterbore.isBlind);
  const blindCb = cbs.find(c => c.counterbore.isBlind);
  assert.ok(thruCb, 'must classify through counterbore');
  assert.ok(blindCb, 'must classify blind counterbore');

  assert.ok(Math.abs(thruCb.counterbore.counterboreDiameterMM - 14) < 0.05);
  assert.ok(Math.abs(thruCb.counterbore.counterboreDepthMM - 6) < 0.05);
  assert.ok(Math.abs(thruCb.counterbore.pilotDiameterMM - 7) < 0.05);
  assert.ok(Math.abs(thruCb.counterbore.totalDepthMM - 24) < 0.05);

  assert.ok(Math.abs(blindCb.counterbore.counterboreDiameterMM - 12) < 0.05);
  assert.ok(Math.abs(blindCb.counterbore.counterboreDepthMM - 5) < 0.05);
  assert.ok(Math.abs(blindCb.counterbore.pilotDiameterMM - 6) < 0.05);
  assert.ok(Math.abs(blindCb.counterbore.totalDepthMM - 16) < 0.05);

  const fillet = rec.features.find(f => f.kind === 'fillet');
  assert.ok(Math.abs(fillet.radiusMM - 3) < 0.05, `expected R3 fillet, got ${fillet.radiusMM}`);
});

test('STEP direct-edit: 1-click resize fillet (R3 -> R5 -> R2) and resize chamfer (2 mm -> 3.5 mm) on imported STEP solid', () => {
  let part = makeBlock(70, 50, 22, 'blend_block');
  const topFront = findTopEdgeName(part, 'x-front');
  part = finishBrepEdges(part, [topFront], 3, 'fillet', 'f_r3');
  const topBack = findTopEdgeName(part, 'x-back');
  part = finishBrepEdges(part, [topBack], 2, 'chamfer', 'c_2');

  const imported = roundtripForeignStep(part, 'BLEND_BLOCK');
  const rec0 = recognizeStepDirectFeatures(imported);
  const fillet0 = rec0.features.find(f => f.kind === 'fillet');
  assert.ok(fillet0);

  // Resize fillet R3 -> R5 (larger fillet removes more volume)
  const r5Res = resizeStepDirectFeature(imported, fillet0, { kind: 'fillet', radiusMM: 5 });
  assert.equal(r5Res.operation, 'resize-fillet');
  assert.equal(r5Res.check.valid, true);
  assert.ok(r5Res.volumeDeltaMM3 < -50, `R3->R5 should remove volume, delta=${r5Res.volumeDeltaMM3}`);

  const rec1 = recognizeStepDirectFeatures(r5Res.brep);
  const fillet1 = rec1.features.find(f => f.kind === 'fillet');
  assert.ok(fillet1 && Math.abs(fillet1.radiusMM - 5) < 0.05, `expected R5 after resize, got ${fillet1?.radiusMM}`);

  // Resize fillet R5 -> R2 (smaller fillet restores volume)
  const r2Res = resizeStepDirectFeature(r5Res.brep, fillet1, { kind: 'fillet', radiusMM: 2 });
  assert.equal(r2Res.check.valid, true);
  assert.ok(r2Res.volumeDeltaMM3 > 50, `R5->R2 should restore volume, delta=${r2Res.volumeDeltaMM3}`);

  const rec2 = recognizeStepDirectFeatures(r2Res.brep);
  const fillet2 = rec2.features.find(f => f.kind === 'fillet');
  assert.ok(fillet2 && Math.abs(fillet2.radiusMM - 2) < 0.05);

  // Resize chamfer 2 mm -> 3.5 mm
  const chamfer0 = rec2.features.find(f => f.kind === 'chamfer');
  assert.ok(chamfer0);
  const chRes = resizeStepDirectFeature(r2Res.brep, chamfer0, { kind: 'chamfer', distanceMM: 3.5 });
  assert.equal(chRes.operation, 'resize-chamfer');
  assert.equal(chRes.check.valid, true);
  assert.ok(chRes.volumeDeltaMM3 < -100, `2mm->3.5mm chamfer should remove volume, delta=${chRes.volumeDeltaMM3}`);
});

test('STEP direct-edit: 1-click resize counterbore dimensions on imported STEP solid', () => {
  let part = makeBlock(80, 60, 24, 'cb_resize_block');
  part = addCounterbore(part, { cx: 0, cy: 0, cbDia: 14, cbDepth: 6, pilotDia: 7, height: 24, id: 'cb_main' });

  const imported = roundtripForeignStep(part, 'CB_RESIZE_PART');
  const rec0 = recognizeStepDirectFeatures(imported);
  assert.equal(rec0.counts.counterbores, 1);
  const cb0 = rec0.features.find(f => f.kind === 'counterbore');

  // Resize counterbore: Ø14×6 / Ø7 -> Ø18×9 / Ø9
  const resized = resizeStepDirectFeature(imported, cb0, {
    kind: 'counterbore',
    counterboreDiameterMM: 18,
    counterboreDepthMM: 9,
    pilotDiameterMM: 9,
  });
  assert.equal(resized.operation, 'resize-counterbore');
  assert.equal(resized.check.valid, true);
  assert.ok(resized.volumeDeltaMM3 < -1000, `enlarged counterbore should decrease volume, delta=${resized.volumeDeltaMM3}`);

  // Re-recognize on the resized solid and verify exact updated dimensions
  const rec1 = recognizeStepDirectFeatures(resized.brep);
  assert.equal(rec1.counts.counterbores, 1);
  const cb1 = rec1.features.find(f => f.kind === 'counterbore');
  assert.ok(Math.abs(cb1.counterbore.counterboreDiameterMM - 18) < 0.05);
  assert.ok(Math.abs(cb1.counterbore.counterboreDepthMM - 9) < 0.05);
  assert.ok(Math.abs(cb1.counterbore.pilotDiameterMM - 9) < 0.05);
  assert.equal(cb1.counterbore.isBlind, false);
});

test('STEP direct-edit: 1-click remove+heal and multi-pass defeatureStepBrep with keepFaces', () => {
  const baseBlock = makeBlock(80, 60, 24, 'defeature_block');
  const baseVol = brepMassProperties(baseBlock, 1).volume;

  let part = addCounterbore(baseBlock, { cx: -18, cy: 0, cbDia: 14, cbDepth: 6, pilotDia: 7, height: 24, id: 'cb1' });
  part = addCounterbore(part, { cx: 18, cy: 0, cbDia: 12, cbDepth: 5, pilotDia: 6, height: 24, blindDepth: 15, id: 'cb2' });
  const topFront = findTopEdgeName(part, 'x-front');
  part = finishBrepEdges(part, [topFront], 3, 'fillet', 'f_front');
  const topBack = findTopEdgeName(part, 'x-back');
  part = finishBrepEdges(part, [topBack], 2, 'chamfer', 'c_back');

  const imported = roundtripForeignStep(part, 'DEFEATURE_PART');
  const rec = recognizeStepDirectFeatures(imported);
  const protectedCb = rec.features.find(f => f.kind === 'counterbore' && f.counterbore.isBlind);
  assert.ok(protectedCb);

  // Defeature everything EXCEPT the blind counterbore (protected via keepFaces)
  const report = defeatureStepBrep(imported, {
    removeFillets: true,
    removeChamfers: true,
    removeCounterbores: true,
    keepFaces: [protectedCb.faceNames[0]],
  });

  assert.equal(report.check.valid, true, 'defeatured STEP solid must pass strict B-Rep check');
  assert.equal(report.removed.length, 3, 'should remove fillet, chamfer, and unprotected counterbore');
  assert.ok(
    report.skipped.some(s => s.kind === 'counterbore' && s.reason === 'protected-face'),
    'blind counterbore must be skipped due to keepFaces',
  );

  // Now remove the remaining blind counterbore via 1-click removeStepDirectFeature and verify full volume recovery
  const afterRec = recognizeStepDirectFeatures(report.brep);
  assert.equal(afterRec.counts.counterbores, 1);
  const finalHeal = removeStepDirectFeature(report.brep, afterRec.features[0]);
  assert.equal(finalHeal.check.valid, true);
  assert.ok(
    Math.abs(finalHeal.volumeAfterMM3 - baseVol) < 1.0,
    `full defeature should recover base block volume (${baseVol}), got ${finalHeal.volumeAfterMM3}`,
  );
});

test('STEP direct-edit: emits structured KernelDiagnostic refusals on invalid dimensions, reblend overflow, and unhealable junctions', () => {
  let part = makeBlock(60, 40, 20, 'diag_block');
  part = addCounterbore(part, { cx: 0, cy: 0, cbDia: 12, cbDepth: 5, pilotDia: 6, height: 20, id: 'cb_diag' });
  const topX = findTopEdgeName(part, 'x');
  part = finishBrepEdges(part, [topX], 2.5, 'fillet', 'f_diag');

  const imported = roundtripForeignStep(part, 'DIAG_PART');
  const rec = recognizeStepDirectFeatures(imported);
  const cb = rec.features.find(f => f.kind === 'counterbore');
  const fillet = rec.features.find(f => f.kind === 'fillet');
  assert.ok(cb && fillet);

  // 1. Invalid counterbore dimension (counterboreDiameterMM <= pilotDiameterMM)
  assert.throws(
    () => resizeStepDirectFeature(imported, cb, { kind: 'counterbore', counterboreDiameterMM: 5, pilotDiameterMM: 6 }),
    err => {
      const d = kernelDiagnosticOf(err);
      assert.ok(d, 'must include structured KernelDiagnostic');
      assert.equal(d.diagnosticCode, 'DIRECT_EDIT_INVALID_DIMENSION');
      return true;
    },
  );

  // 2. Invalid counterbore depth (>= totalDepthMM)
  assert.throws(
    () => resizeStepDirectFeature(imported, cb, { kind: 'counterbore', counterboreDepthMM: 25 }),
    err => {
      const d = kernelDiagnosticOf(err);
      assert.ok(d);
      assert.equal(d.diagnosticCode, 'DIRECT_EDIT_INVALID_DIMENSION');
      return true;
    },
  );

  // 3. Reblend failure when fillet radius exceeds host block height/width
  assert.throws(
    () => resizeStepDirectFeature(imported, fillet, { kind: 'fillet', radiusMM: 50 }),
    err => {
      const d = kernelDiagnosticOf(err);
      assert.ok(d);
      assert.equal(d.diagnosticCode, 'DIRECT_EDIT_REBLEND_FAILED');
      return true;
    },
  );

  // 4. Unhealable junction when attempting to delete a primary outer shell wall
  const outerFaceName = rec.brep.faces.find(f => {
    const label = f.name ?? f.id;
    return !rec.features.some(feat => feat.faceNames.includes(label));
  })?.name;
  assert.ok(outerFaceName);
  assert.throws(
    () => removeStepDirectFeature(rec.brep, [outerFaceName]),
    err => {
      const d = kernelDiagnosticOf(err);
      assert.ok(d);
      assert.equal(d.diagnosticCode, 'DIRECT_EDIT_UNHEALABLE_JUNCTION');
      return true;
    },
  );
});
