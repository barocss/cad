import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THREAD_CATALOG,
  checkBrep,
  checkCosmeticThreadDiameter,
  cosmeticThreadsToStepPmi,
  evaluateCadPart,
  exportStep,
  formatThreadCallout,
  inspectStepSemanticPmi,
  listThreadCatalog,
  lookupThreadCatalog,
  massPropertiesOf,
  parseThreadDesignation,
  tessellateBrep,
  verifyAp242SemanticPmi,
} from '../dist/index.js';

const docOf = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

const outputOf = (snap, id) => {
  const out = snap.outputs.find(o => o.id === id);
  assert.ok(out, `missing output "${id}" (available: ${snap.outputs.map(o => o.id).join(', ')})`);
  return out;
};

test('#3858 [1]: Standard thread designation parser & SSOT catalog (ISO Metric coarse/fine, UNC/UNF, BSPP/BSPT, NPT)', () => {
  assert.ok(THREAD_CATALOG.length >= 60, `expected comprehensive catalog, got ${THREAD_CATALOG.length}`);
  assert.ok(listThreadCatalog('iso-metric').length >= 25);
  assert.ok(listThreadCatalog('unc').length >= 10);
  assert.ok(listThreadCatalog('unf').length >= 10);
  assert.ok(listThreadCatalog('bspp').length >= 6);
  assert.ok(listThreadCatalog('bspt').length >= 6);
  assert.ok(listThreadCatalog('npt').length >= 6);

  // ISO Metric coarse & fine with Unicode ×, tolerance class, and LH
  const m8 = parseThreadDesignation('M8x1.25-6H');
  assert.equal(m8.ok, true);
  assert.equal(m8.spec.designation, 'M8x1.25-6H');
  assert.equal(m8.spec.series, 'iso-metric');
  assert.equal(m8.spec.majorDiameterMM, 8);
  assert.equal(m8.spec.pitchMM, 1.25);
  assert.equal(m8.spec.tapDrillMM, 6.8);
  assert.equal(m8.spec.toleranceClass, '6H');
  assert.equal(m8.spec.internalHint, true);
  assert.equal(m8.spec.hand, 'right');
  assert.ok(Math.abs(m8.spec.pitchDiameterMM - 7.188) < 1e-3);
  assert.ok(Math.abs(m8.spec.minorDiameterMM - 6.647) < 1e-3);

  const m6Short = parseThreadDesignation('M6');
  assert.equal(m6Short.ok, true);
  assert.equal(m6Short.spec.designation, 'M6x1.0');
  assert.equal(m6Short.spec.pitchMM, 1.0);
  assert.equal(m6Short.spec.tapDrillMM, 5.0);

  const m10FineLh = parseThreadDesignation('M10×1.25-6g LH');
  assert.equal(m10FineLh.ok, true);
  assert.equal(m10FineLh.spec.designation, 'M10x1.25-6g LH');
  assert.equal(m10FineLh.spec.hand, 'left');
  assert.equal(m10FineLh.spec.internalHint, false);
  assert.equal(m10FineLh.spec.tapDrillMM, 8.8);

  // Unified UNC / UNF
  const unc = parseThreadDesignation('1/4-20 UNC-2B');
  assert.equal(unc.ok, true);
  assert.equal(unc.spec.series, 'unc');
  assert.equal(unc.spec.designation, '1/4-20 UNC-2B');
  assert.ok(Math.abs(unc.spec.majorDiameterMM - 6.35) < 1e-3);
  assert.ok(Math.abs(unc.spec.pitchMM - 1.27) < 1e-3);
  assert.equal(unc.spec.internalHint, true);
  assert.equal(unc.spec.tapDrillMM, 5.1);

  const unf = parseThreadDesignation('#10-32 UNF-2A LH');
  assert.equal(unf.ok, true);
  assert.equal(unf.spec.series, 'unf');
  assert.equal(unf.spec.hand, 'left');
  assert.equal(unf.spec.internalHint, false);

  // Pipe threads: BSPP (55° parallel), BSPT (55° tapered), NPT (60° tapered)
  const bspp = parseThreadDesignation('G1/4');
  assert.equal(bspp.ok, true);
  assert.equal(bspp.spec.series, 'bspp');
  assert.equal(bspp.spec.flankAngleDeg, 55);
  assert.equal(bspp.spec.tapered, false);
  assert.ok(Math.abs(bspp.spec.majorDiameterMM - 13.157) < 1e-3);

  const bspt = parseThreadDesignation('Rc1/2');
  assert.equal(bspt.ok, true);
  assert.equal(bspt.spec.series, 'bspt');
  assert.equal(bspt.spec.tapered, true);
  assert.equal(bspt.spec.internalHint, true);

  const npt = parseThreadDesignation('1/2-14 NPT');
  assert.equal(npt.ok, true);
  assert.equal(npt.spec.series, 'npt');
  assert.equal(npt.spec.flankAngleDeg, 60);
  assert.equal(npt.spec.tapered, true);
  assert.ok(Math.abs(npt.spec.majorDiameterMM - 21.336) < 1e-3);

  assert.equal(lookupThreadCatalog('M8x1.25-6H')?.tapDrillMM, 6.8);
  assert.equal(lookupThreadCatalog('1/4-20 UNC-2B')?.tpi, 20);
  assert.equal(lookupThreadCatalog('G1/4')?.flankAngleDeg, 55);

  // Formatting
  assert.equal(formatThreadCallout({ designation: 'M8x1.25-6H', effectiveDepthMM: 12 }, 'ISO'), 'M8×1.25-6H ↧ 12');
  assert.equal(formatThreadCallout({ designation: '1/4-20 UNC-2B', effectiveDepthMM: 12.7, series: 'unc' }, 'ANSI'), '1/4-20 UNC-2B DEPTH 0.500"');

  // Invalid / prototype-key inputs refused cleanly
  for (const bad of ['', '   ', '__proto__', 'toString', 'M999', 'M8x5.0', 'M8x-1', '1/4-99 UNC', '1/2-99 NPT', 'G99', 'FOO']) {
    const res = parseThreadDesignation(bad);
    assert.equal(res.ok, false, `expected refusal for "${bad}"`);
    assert.equal(res.code, 'THREAD_DESIGNATION_INVALID');
  }
});

test('#3858 [2]: Cosmetic thread M8x1.25-6H adds zero B-Rep faces/triangles and warns on hole diameter mismatch', () => {
  // Base plate with proper M8 tap drill Ø6.8 mm (radius 3.4 mm)
  const baseSnap = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 14 },
    { id: 'h', kind: 'hole', target: 'p', center: [15, 15], radius: 3.4 },
  ]));
  const baseOut = outputOf(baseSnap, 'h');
  const baseMesh = tessellateBrep(baseOut.brep);
  const baseVol = massPropertiesOf(baseOut).volume;

  // Apply M8x1.25-6H cosmetic thread (effective depth 10 mm)
  const cosSnap = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 14 },
    { id: 'h', kind: 'hole', target: 'p', center: [15, 15], radius: 3.4 },
    { id: 'th', kind: 'face-thread', target: 'h', face: 'h.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 10 },
  ]));
  const cosOut = outputOf(cosSnap, 'th');
  const cosMesh = tessellateBrep(cosOut.brep);
  const cosVol = massPropertiesOf(cosOut).volume;

  // Acceptance Criterion 1: ZERO B-Rep face, edge, vertex, triangle, or volume overhead!
  assert.equal(cosOut.brep.faces.length, baseOut.brep.faces.length);
  assert.equal(cosOut.brep.edges.length, baseOut.brep.edges.length);
  assert.equal(cosOut.brep.vertices.length, baseOut.brep.vertices.length);
  assert.equal(cosMesh.indices.length, baseMesh.indices.length);
  assert.ok(Math.abs(cosVol - baseVol) < 1e-9);
  assert.equal(checkBrep(cosOut.brep, { strict: true }).valid, true);

  assert.equal(cosOut.cosmeticThreads?.length, 1);
  const ct = cosOut.cosmeticThreads[0];
  assert.equal(ct.designation, 'M8x1.25-6H');
  assert.equal(ct.majorDiameterMM, 8);
  assert.equal(ct.pitchMM, 1.25);
  assert.equal(ct.effectiveDepthMM, 10);
  assert.equal(ct.internal, true);
  assert.equal(ct.hand, 'right');
  assert.equal(ct.warnings.length, 0, `expected zero warnings for Ø6.8 tap drill, got ${JSON.stringify(ct.warnings)}`);

  // Mismatched bore diameter (Ø5.0 mm bore given M8x1.25-6H -> warning, NOT crash)
  const mismatchSnap = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 14 },
    { id: 'h', kind: 'hole', target: 'p', center: [15, 15], radius: 2.5 },
    { id: 'th', kind: 'face-thread', target: 'h', face: 'h.side0', mode: 'cosmetic', designation: 'M8x1.25-6H' },
  ]));
  const mismatchOut = outputOf(mismatchSnap, 'th');
  assert.equal(mismatchOut.brep.faces.length, baseOut.brep.faces.length);
  assert.ok(mismatchOut.cosmeticThreads?.[0].warnings.some(w => w.code === 'COSMETIC_THREAD_DIAMETER_MISMATCH'));
  assert.ok(mismatchOut.diagnostics?.some(d => d.code === 'COSMETIC_THREAD_DIAMETER_MISMATCH' && d.warning === true));

  // External shaft cosmetic thread + side mismatch check
  const shaftSnap = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
    { id: 'sh', kind: 'extrude', sketch: 'sk', height: 25 },
    { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', mode: 'cosmetic', designation: 'M10x1.5-6g', length: 16 },
  ]));
  const shaftOut = outputOf(shaftSnap, 'th');
  assert.equal(shaftOut.cosmeticThreads?.length, 1);
  assert.equal(shaftOut.cosmeticThreads[0].internal, false);
  assert.equal(shaftOut.cosmeticThreads[0].warnings.length, 0);

  const sideWarn = checkCosmeticThreadDiameter(parseThreadDesignation('M8x1.25-6g').spec, 6.8, true);
  assert.ok(sideWarn.some(w => w.code === 'COSMETIC_THREAD_SIDE_MISMATCH'));

  // Invalid designation refused with THREAD_DESIGNATION_INVALID
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
      { id: 'sh', kind: 'extrude', sketch: 'sk', height: 25 },
      { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', mode: 'cosmetic', designation: 'INVALID_999' },
    ])),
    /THREAD_DESIGNATION_INVALID/,
  );
});

test('#3858 [3]: Multiple cosmetic threads accumulate and propagate across downstream features', () => {
  const snap = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 15 },
    { id: 'h1', kind: 'hole', target: 'p', center: [15, 20], radius: 3.4 }, // M8 tap drill
    { id: 'h2', kind: 'hole', target: 'h1', center: [45, 20], radius: 2.55 }, // 1/4-20 UNC tap drill
    { id: 't1', kind: 'face-thread', target: 'h2', face: 'h1.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 10 },
    { id: 't2', kind: 'face-thread', target: 't1', face: 'h2.side0', mode: 'cosmetic', designation: '1/4-20 UNC-2B' },
    { id: 'ch', kind: 'chamfer', target: 't2', edges: ['p.side0|p.top'], distance: 1.0 },
  ]));
  const out = outputOf(snap, 'ch');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  assert.equal(out.cosmeticThreads?.length, 2);
  assert.deepEqual(out.cosmeticThreads.map(t => t.designation), ['M8x1.25-6H', '1/4-20 UNC-2B']);
  assert.equal(out.cosmeticThreads[0].effectiveDepthMM, 10);
  assert.equal(out.cosmeticThreads[1].effectiveDepthMM, 15);
  assert.equal(out.cosmeticThreads[1].fullLength, true);
});

test('#3858 [4]: mode cosmetic <-> modeled toggle preserves downstream TopoKey v2 references & strict B-Rep', () => {
  const buildWithMode = (mode) => evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h1', kind: 'hole', target: 'p', center: [12, 20], radius: 3.4 },
    { id: 'h2', kind: 'hole', target: 'h1', center: [28, 20], radius: 2.5 },
    { id: 'th', kind: 'face-thread', target: 'h2', face: 'h1.side0', mode, designation: 'M8x1.25-6H', length: 8 },
    // Downstream features referencing TopoKey v2 edge & surviving second bore on the threaded body!
    { id: 'ch', kind: 'chamfer', target: 'th', edges: ['p.side0|p.top'], distance: 1.5 },
    { id: 't2', kind: 'face-thread', target: 'ch', face: 'h2.side0', mode: 'cosmetic', designation: 'M6x1.0-6H' },
  ]));

  const cos1 = outputOf(buildWithMode('cosmetic'), 't2');
  const mod1 = outputOf(buildWithMode('modeled'), 't2');
  const cos2 = outputOf(buildWithMode('cosmetic'), 't2');

  assert.equal(checkBrep(cos1.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(mod1.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(cos2.brep, { strict: true }).valid, true);

  // Cosmetic has both threads; modeled cuts real helical faces on h1.side0 while keeping h2.side0 cosmetic & downstream chamfer intact!
  assert.equal(cos1.cosmeticThreads?.length, 2);
  assert.equal(mod1.cosmeticThreads?.length, 1);
  assert.equal(mod1.cosmeticThreads[0].face, 'h2.side0');
  assert.ok(mod1.brep.faces.length > cos1.brep.faces.length, 'modeled thread must generate physical helical B-Rep faces');
  assert.ok(mod1.lineage && mod1.lineage.entries.length > 0, 'lineage table must survive cosmetic -> modeled transition');
  assert.ok(mod1.brep.faces.some(f => (f.name ?? '').startsWith('ch.')), 'downstream TopoKey chamfer must survive modeled rebuild');

  // Round-trip back to cosmetic is bitwise identical in face count & volume
  assert.equal(cos2.brep.faces.length, cos1.brep.faces.length);
  assert.ok(Math.abs(massPropertiesOf(cos2).volume - massPropertiesOf(cos1).volume) < 1e-9);
});

test('#3858 [5]: STEP AP242 export writes & verifies cosmetic thread PMI bound to exact cylindrical ADVANCED_FACEs', () => {
  const snap = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 14 },
    { id: 'h1', kind: 'hole', target: 'p', center: [15, 15], radius: 3.4 },
    { id: 'h2', kind: 'hole', target: 'h1', center: [35, 15], radius: 2.55 },
    { id: 't1', kind: 'face-thread', target: 'h2', face: 'h1.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 9 },
    { id: 't2', kind: 'face-thread', target: 't1', face: 'h2.side0', mode: 'cosmetic', designation: '1/4-20 UNC-2B' },
  ]));
  const out = outputOf(snap, 't2');

  // 1. Automatic exportStep(output) emits AP242 semantic thread PMI
  const stepAuto = exportStep(out, { timestamp: '2026-12-15T00:00:00' });
  assert.match(stepAuto, /AP242/);
  const report = inspectStepSemanticPmi(stepAuto);
  assert.equal(report.isAp242, true);
  assert.equal(report.invalidEntries.length, 0);
  assert.equal(report.threads.length, 2);

  const verify = verifyAp242SemanticPmi(stepAuto, {
    threads: [
      { targetFaceName: 'h1.side0', designation: 'M8x1.25-6H', effectiveDepthMM: 9, internal: true, hand: 'right' },
      { targetFaceName: 'h2.side0', designation: '1/4-20 UNC-2B', effectiveDepthMM: 14, internal: true, hand: 'right' },
    ],
  });
  assert.equal(verify.verified, true, `AP242 thread PMI verification failed: ${verify.mismatches.join('; ')}`);

  // 2. Explicit cosmeticThreadsToStepPmi round-trip matches identically
  const explicitSpecs = cosmeticThreadsToStepPmi(out.cosmeticThreads);
  const stepExplicit = exportStep(out.brep, {
    name: 't2',
    timestamp: '2026-12-15T00:00:00',
    semanticPmi: { threads: explicitSpecs },
  });
  assert.equal(stepExplicit, stepAuto);
});

test('#3858 [6]: Downstream boolean cut removing a threaded face prunes phantom cosmeticThreads and keeps exportStep valid', () => {
  // Two cosmetic threaded holes (h1 at x=15, h2 at x=45); cut away [0..30] removing h1.side0 while retaining h2.side0.
  const snapPartialCut = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 30] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h1', kind: 'hole', target: 'p', center: [15, 15], radius: 3.4 },
    { id: 'h2', kind: 'hole', target: 'h1', center: [45, 15], radius: 3.4 },
    { id: 't1', kind: 'face-thread', target: 'h2', face: 'h1.side0', mode: 'cosmetic', designation: 'M8x1.25-6H' },
    { id: 't2', kind: 'face-thread', target: 't1', face: 'h2.side0', mode: 'cosmetic', designation: 'M8x1.25-6H' },
    { id: 'cutSk', kind: 'sketch', profile: 'rectangle', min: [-1, -1], max: [30, 31] },
    { id: 'cutter', kind: 'extrude', sketch: 'cutSk', height: 14 },
    { id: 'cut', kind: 'difference', target: 't2', tool: 'cutter' },
  ]));
  const outPartial = outputOf(snapPartialCut, 'cut');
  assert.equal(checkBrep(outPartial.brep, { strict: true }).valid, true);
  assert.equal(outPartial.cosmeticThreads?.length, 1, 'removed h1.side0 thread must be pruned while h2.side0 survives');
  assert.equal(outPartial.cosmeticThreads[0].face, 'h2.side0');

  // STEP export must NOT throw "target face h1.side0 was not found" and must verify only surviving h2.side0!
  const stepPartial = exportStep(outPartial, { timestamp: '2026-12-15T00:00:00' });
  const verifyPartial = verifyAp242SemanticPmi(stepPartial, {
    threads: [{ targetFaceName: 'h2.side0', designation: 'M8x1.25-6H', effectiveDepthMM: 12, internal: true }],
  });
  assert.equal(verifyPartial.verified, true, `Partial-cut STEP PMI failed: ${verifyPartial.mismatches.join('; ')}`);

  // Single cosmetic thread completely removed by downstream cut -> cosmeticThreads pruned to empty, exportStep succeeds!
  const snapFullCut = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 30] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h1', kind: 'hole', target: 'p', center: [15, 15], radius: 3.4 },
    { id: 't1', kind: 'face-thread', target: 'h1', face: 'h1.side0', mode: 'cosmetic', designation: 'M8x1.25-6H' },
    { id: 'cutSk', kind: 'sketch', profile: 'rectangle', min: [-1, -1], max: [30, 31] },
    { id: 'cutter', kind: 'extrude', sketch: 'cutSk', height: 14 },
    { id: 'cut', kind: 'difference', target: 't1', tool: 'cutter' },
  ]));
  const outFull = outputOf(snapFullCut, 'cut');
  assert.equal(outFull.cosmeticThreads?.length ?? 0, 0, 'completely removed threaded face must leave zero phantom cosmeticThreads');
  const stepFull = exportStep(outFull, { timestamp: '2026-12-15T00:00:00' });
  assert.equal(inspectStepSemanticPmi(stepFull).threads.length, 0);
});

test('#4008 [7]: Downstream translate/rotate/scale re-derives cosmetic thread geometry, symmetric # suffix exportStep succeeds, and length < pitch is refused', () => {
  const baseFeats = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h1', kind: 'hole', target: 'p', center: [20, 20], radius: 3.4 },
    { id: 't1', kind: 'face-thread', target: 'h1', face: 'h1.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 6, end: '+' },
  ];
  const mvFeat = { id: 'mv', kind: 'translate', target: 't1', offset: [10, -5, 20] };
  const rotFeat = { id: 'rot', kind: 'rotate', target: 'mv', axis: 'x', angle: 180 };
  const scFeat = { id: 'sc', kind: 'scale', target: 'rot', factor: 2 };

  // 1. Downstream translate + rotate (180 deg around X -> flips +Z axis to -Z) + scale (2x)
  const baseOut = outputOf(evaluateCadPart(docOf(baseFeats)), 't1');
  const mvOut = outputOf(evaluateCadPart(docOf([...baseFeats, mvFeat])), 'mv');
  const mvCt = mvOut.cosmeticThreads?.[0];
  assert.ok(mvCt);
  assert.ok(Math.abs(mvCt.axisOrigin[0] - 30) < 1e-6 && Math.abs(mvCt.axisOrigin[1] - 15) < 1e-6);
  const mvWorldEndHi = mvCt.axisOrigin[2] + mvCt.tEnd * mvCt.axisDirection[2];
  assert.ok(Math.abs(mvWorldEndHi - 32) < 1e-6, `translated top end must be z=32, got ${mvWorldEndHi}`);

  const rotOut = outputOf(evaluateCadPart(docOf([...baseFeats, mvFeat, rotFeat])), 'rot');
  const rotCt = rotOut.cosmeticThreads?.[0];
  assert.ok(rotCt);
  assert.ok(rotCt.axisDirection[2] < -0.999, `180° X rotation must flip axisDirection to [0,0,-1], got ${rotCt.axisDirection}`);
  // Physical top end (was z=32 before 180° X-rot) moved to z=-32!
  const rotWorldEndHi = rotCt.axisOrigin[2] + rotCt.tEnd * rotCt.axisDirection[2];
  assert.ok(Math.abs(rotWorldEndHi - (-32)) < 1e-6, `rotated + end must stay on physical top at z=-32, got ${rotWorldEndHi}`);

  const scOut = outputOf(evaluateCadPart(docOf([...baseFeats, mvFeat, rotFeat, scFeat])), 'sc');
  const scCt = scOut.cosmeticThreads?.[0];
  assert.ok(scCt);
  assert.ok(Math.abs(scCt.measuredDiameterMM - 13.6) < 1e-4, `2x scale must double measuredDiameterMM to 13.6, got ${scCt.measuredDiameterMM}`);
  assert.ok(Math.abs(scCt.effectiveDepthMM - 12) < 1e-4, `2x scale must double effectiveDepthMM to 12, got ${scCt.effectiveDepthMM}`);
  const scStep = exportStep(scOut, { timestamp: '2026-12-15T00:00:00' });
  assert.equal(inspectStepSemanticPmi(scStep).threads.length, 1);

  // 2. Symmetric `#` suffix matching in exportStep: targetFaceId 'h1.side0#1' still matches 'h1.side0#2' without throwing
  const renamedBrep = {
    ...baseOut.brep,
    faces: baseOut.brep.faces.map(f => (f.name === 'h1.side0' || f.name?.startsWith('h1.side0#') ? { ...f, name: 'h1.side0#2' } : f)),
  };
  const stepReindexed = exportStep(renamedBrep, {
    name: 'reindexed',
    timestamp: '2026-12-15T00:00:00',
    semanticPmi: {
      threads: cosmeticThreadsToStepPmi([{ ...baseOut.cosmeticThreads[0], face: 'h1.side0#1' }]),
    },
  });
  const repReindexed = inspectStepSemanticPmi(stepReindexed);
  assert.equal(repReindexed.threads.length, 1);
  assert.ok(repReindexed.threads[0].targetFaceNames.includes('h1.side0#2'));

  // 3. length < pitch (e.g. M8x1.25 with length: 0.5) must be refused upfront with FACE_THREAD_SIZE
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
      { id: 'p', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'h1', kind: 'hole', target: 'p', center: [15, 15], radius: 3.4 },
      { id: 't1', kind: 'face-thread', target: 'h1', face: 'h1.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 0.5 },
    ])),
    (e) => /FACE_THREAD_SIZE/.test(String(e)),
  );

  // 4. Anisotropic scale deforming cylinder into elliptical non-cylinder MUST prune cosmeticThreads
  const anisoOut = outputOf(evaluateCadPart(docOf([
    ...baseFeats,
    { id: 'aniso', kind: 'scale', target: 't1', factor: 1, scaleX: 2, scaleY: 1, scaleZ: 1 },
  ])), 'aniso');
  assert.equal(anisoOut.cosmeticThreads?.length ?? 0, 0, 'anisotropic elliptical deformation must prune cosmetic thread');
  assert.equal(inspectStepSemanticPmi(exportStep(anisoOut, { timestamp: '2026-12-15T00:00:00' })).threads.length, 0);

  // 5. Downstream scale shrinking effectiveDepthMM below 1 pitch (6 * 0.2 = 1.2 < 1.25) MUST prune cosmeticThreads
  const shrunkOut = outputOf(evaluateCadPart(docOf([
    ...baseFeats,
    { id: 'shrunk', kind: 'scale', target: 't1', factor: 0.2 },
  ])), 'shrunk');
  assert.equal(shrunkOut.cosmeticThreads?.length ?? 0, 0, 'downstream scale shrinking span < pitch must prune cosmetic thread');
  assert.equal(inspectStepSemanticPmi(exportStep(shrunkOut, { timestamp: '2026-12-15T00:00:00' })).threads.length, 0);
});

test('#4077 [8]: Parameterized rotate/scale, arbitrary-plane mirror reflection + hand flip, and post-scale diameter mismatch warning', () => {
  // 1. Parameterized rotate (angle: { parameter: 'rotDeg' }, rotDeg: 180) keeps physical + end at z in [-14, -9]
  const rotSnap = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 14 },
    { id: 'h1', kind: 'hole', target: 'p', center: [20, 20], radius: 3.4 },
    { id: 't1', kind: 'face-thread', target: 'h1', face: 'h1.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 5, end: '+' },
    { id: 'rot', kind: 'rotate', target: 't1', axis: 'x', angle: { parameter: 'rotDeg' } },
  ], { rotDeg: 180 }));
  const rotOut = outputOf(rotSnap, 'rot');
  assert.equal(checkBrep(rotOut.brep, { strict: true }).valid, true);
  assert.equal(rotOut.cosmeticThreads?.length, 1);
  const rotCt = rotOut.cosmeticThreads[0];
  assert.ok(rotCt.axisDirection[2] < -0.999, `parameterized 180° X rotation must flip axisDirection to [0,0,-1], got ${rotCt.axisDirection}`);
  const rotEndZ = rotCt.axisOrigin[2] + rotCt.tEnd * rotCt.axisDirection[2];
  const rotStartZ = rotCt.axisOrigin[2] + rotCt.tStart * rotCt.axisDirection[2];
  assert.ok(Math.abs(rotEndZ - (-14)) < 1e-6, `rotated + end must stay at physical top z=-14, got ${rotEndZ}`);
  assert.ok(Math.abs(rotStartZ - (-9)) < 1e-6, `rotated thread start must be at z=-9, got ${rotStartZ}`);

  // 2. Parameterized scale (factor: { parameter: 'k' }) with k = 2 (2x depth + diameter mismatch warning) & k = 0.2 (sub-pitch pruning)
  const scaleFeats = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 14 },
    { id: 'h1', kind: 'hole', target: 'p', center: [20, 20], radius: 3.4 },
    { id: 't1', kind: 'face-thread', target: 'h1', face: 'h1.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 6, end: '+' },
    { id: 'sc', kind: 'scale', target: 't1', factor: { parameter: 'k' } },
  ];
  const sc2Out = outputOf(evaluateCadPart(docOf(scaleFeats, { k: 2 })), 'sc');
  assert.equal(checkBrep(sc2Out.brep, { strict: true }).valid, true);
  assert.equal(sc2Out.cosmeticThreads?.length, 1);
  const sc2Ct = sc2Out.cosmeticThreads[0];
  assert.ok(Math.abs(sc2Ct.measuredDiameterMM - 13.6) < 1e-4, `k=2 must double measuredDiameterMM to 13.6, got ${sc2Ct.measuredDiameterMM}`);
  assert.ok(Math.abs(sc2Ct.effectiveDepthMM - 12) < 1e-4, `k=2 must double effectiveDepthMM to 12, got ${sc2Ct.effectiveDepthMM}`);
  assert.ok(
    sc2Ct.warnings.some(w => w.code === 'COSMETIC_THREAD_DIAMETER_MISMATCH'),
    `k=2 scale to Ø13.6 mm must emit COSMETIC_THREAD_DIAMETER_MISMATCH warning, got ${JSON.stringify(sc2Ct.warnings)}`,
  );
  assert.ok(
    sc2Out.diagnostics?.some(d => d.code === 'COSMETIC_THREAD_DIAMETER_MISMATCH' && d.warning === true),
    'k=2 scale mismatch warning must propagate to output.diagnostics',
  );

  const scSmallOut = outputOf(evaluateCadPart(docOf(scaleFeats, { k: 0.2 })), 'sc');
  assert.equal(scSmallOut.cosmeticThreads?.length ?? 0, 0, 'k=0.2 (6 * 0.2 = 1.2 < 1.25 pitch) must prune cosmetic thread');

  // 3. Arbitrary-plane mirror (plane: { origin: [0, 0, 0], normal: [0, 0, 1] } & oblique normal: [1, 0, 1]) reflects axisDirection and flips hand right -> left
  const mirZOut = outputOf(evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 14 },
    { id: 'h1', kind: 'hole', target: 'p', center: [20, 20], radius: 3.4 },
    { id: 't1', kind: 'face-thread', target: 'h1', face: 'h1.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 5, end: '+' },
    { id: 'mir', kind: 'mirror', target: 't1', plane: { origin: [0, 0, 0], normal: [0, 0, 1] } },
  ])), 'mir');
  assert.equal(checkBrep(mirZOut.brep, { strict: true }).valid, true);
  assert.equal(mirZOut.cosmeticThreads?.length, 1);
  const mirZCt = mirZOut.cosmeticThreads[0];
  assert.ok(mirZCt.axisDirection[2] < -0.999, `mirror across normal [0,0,1] must reflect axisDirection to [0,0,-1], got ${mirZCt.axisDirection}`);
  assert.equal(mirZCt.hand, 'left', 'mirror (det=-1) must flip right-hand thread to left-hand');
  const mirZEnd = mirZCt.axisOrigin[2] + mirZCt.tEnd * mirZCt.axisDirection[2];
  assert.ok(Math.abs(mirZEnd - (-14)) < 1e-6, `mirrored + end must move to z=-14, got ${mirZEnd}`);

  const mirObliqueOut = outputOf(evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'p', kind: 'extrude', sketch: 'sk', height: 14 },
    { id: 'h1', kind: 'hole', target: 'p', center: [20, 20], radius: 3.4 },
    { id: 't1', kind: 'face-thread', target: 'h1', face: 'h1.side0', mode: 'cosmetic', designation: 'M8x1.25-6H', length: 5, end: '+' },
    { id: 'mir', kind: 'mirror', target: 't1', plane: { origin: [0, 0, 0], normal: [1, 0, 1] } },
  ])), 'mir');
  assert.equal(checkBrep(mirObliqueOut.brep, { strict: true }).valid, true);
  assert.equal(mirObliqueOut.cosmeticThreads?.length, 1);
  const mirObliqueCt = mirObliqueOut.cosmeticThreads[0];
  assert.ok(mirObliqueCt.axisDirection[0] < -0.999 && Math.abs(mirObliqueCt.axisDirection[2]) < 1e-6, `mirror across x+z=0 must reflect +Z to -X, got ${mirObliqueCt.axisDirection}`);
  assert.equal(mirObliqueCt.hand, 'left', 'oblique mirror must flip right-hand thread to left-hand');
});
