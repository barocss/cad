import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  transformBrep,
  verifyStepRoundTrip,
} from '@barocss/cad';
import { createCylinderBrep } from '@barocss/cad/api';
import {
  DIN_5480_CATALOG,
  ISO_14_CATALOG,
  checkSplinePairClearance,
  cutSplineBore,
  involuteSplineHub,
  involuteSplineShaft,
  isSplineError,
  lookupDin5480Spline,
  lookupIso14Spline,
  parallelSplineHub,
  parallelSplineShaft,
  registerCadPartsOperations,
  shaftSolid,
} from '../src/index.ts';

function assertRelNear(actual, expected, relTol, label) {
  const relErr = Math.abs(actual - expected) / Math.max(Math.abs(expected), 1e-12);
  assert.ok(
    relErr <= relTol,
    `${label}: actual=${actual}, expected=${expected}, relErr=${relErr.toExponential(3)} > tol=${relTol}`,
  );
}

function assertSplineRefusal(fn, expectedCodes, label) {
  const allowed = Array.isArray(expectedCodes) ? expectedCodes : [expectedCodes];
  assert.throws(
    fn,
    err => isSplineError(err) && allowed.includes(err.code),
    `${label}: expected SplineDiagnosticCode in [${allowed.join(', ')}]`,
  );
}

test('#3863 [1]: DIN 5480, ISO 4156 (30/37.5/45 deg), and ANSI B92.1 involute spline shafts pass strict B-Rep & < 1e-4 analytical volume oracle', () => {
  const specs = [
    { label: 'DIN 5480 W20x1.25x14', spec: { designation: 'W20x1.25x14', length: 25, fitClass: 'H/f' } },
    { label: 'DIN 5480 W30x2x14', spec: { designation: 'W30x2x14', length: 30, fitClass: 'H/e' } },
    { label: 'DIN 5480 W40x2x18', spec: { designation: 'W40x2x18', length: 20, fitClass: 'H/g' } },
    { label: 'ISO 4156 30deg m1.5 z16', spec: { standard: 'ISO-4156', module: 1.5, teeth: 16, pressureAngle: 30, length: 24 } },
    { label: 'ISO 4156 37.5deg m1.5 z18', spec: { standard: 'ISO-4156', module: 1.5, teeth: 18, pressureAngle: 37.5, length: 22 } },
    { label: 'ISO 4156 45deg m2.0 z18', spec: { standard: 'ISO-4156', module: 2.0, teeth: 18, pressureAngle: 45, length: 20 } },
    { label: 'ANSI B92.1 30deg m2.0 z14', spec: { standard: 'ANSI-B92.1', module: 2.0, teeth: 14, pressureAngle: 30, length: 18, boreDiameter: 12 } },
    { label: 'ISO 4156 30deg m2.0 z14 root-filleted', spec: { standard: 'ISO-4156', module: 2.0, teeth: 14, pressureAngle: 30, profileShiftCoefficient: -0.1, rootFilletRadius: 0.2, length: 20 } },
  ];

  assert.ok(DIN_5480_CATALOG.length >= 6);
  assert.equal(lookupDin5480Spline('W20x1.25x14').teeth, 14);

  for (const { label, spec } of specs) {
    const { brep, report } = involuteSplineShaft(spec, { id: label.replace(/[^a-z0-9]/gi, '_') });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${label} failed strict checkBrep: ${chk.issues.join('; ')}`);

    // Verify true cubic NURBS involute flanks exist (zero polyline approximation)
    const hasCubicFlank = brep.edges.some(e => e.curve.degree === 3);
    assert.equal(hasCubicFlank, true, `${label} must use degree-3 NURBS involute flanks`);

    // Verify analytical pitch circle, base circle, circular pitch, tooth thickness, and cross-section/volume oracle
    const dim = report.dimensions;
    const alphaRad = (dim.pressureAngleDeg * Math.PI) / 180;
    assertRelNear(dim.pitchDiameter, dim.module * dim.teeth, 1e-12, `${label} pitchDiameter`);
    assertRelNear(dim.baseDiameter, dim.pitchDiameter * Math.cos(alphaRad), 1e-12, `${label} baseDiameter`);
    assertRelNear(dim.circularPitch, Math.PI * dim.module, 1e-12, `${label} circularPitch`);
    assertRelNear(dim.toothThickness + dim.spaceWidth, dim.circularPitch, 1e-12, `${label} s + e = p`);

    // Verify exact analytical volume & cross-sectional area match within 1e-4
    const mass = brepMassProperties(brep, 1);
    assertRelNear(mass.volume, dim.analyticalVolumeMm3, 1e-4, `${label} volume`);
    assertRelNear(mass.volume / report.length, dim.crossSectionAreaMm2, 1e-4, `${label} cross-section area`);
  }
});

test('#3863 [2]: ISO 14 parallel-sided spline shafts (light/medium/heavy) with and without exact circular root fillets pass strict B-Rep & < 1e-4 volume oracle', () => {
  const specs = [
    { label: 'ISO 14 light 6x23x26', spec: { designation: '6x23x26', length: 28 } },
    { label: 'ISO 14 medium 6x23x28', spec: { designation: '6x23x28', length: 30 } },
    { label: 'ISO 14 medium 6x23x28 filleted', spec: { designation: '6x23x28', length: 30, filletRadius: 0.4 } },
    { label: 'ISO 14 medium 8x32x38 filleted + hollow', spec: { designation: '8x32x38', length: 25, filletRadius: 0.5, boreDiameter: 16 } },
    { label: 'ISO 14 heavy 10x21x26', spec: { designation: '10x21x26', length: 22 } },
  ];

  assert.ok(ISO_14_CATALOG.length >= 16);
  assert.equal(lookupIso14Spline('6x23x28').keyWidth, 6);

  for (const { label, spec } of specs) {
    const { brep, report } = parallelSplineShaft(spec, { id: label.replace(/[^a-z0-9]/gi, '_') });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${label} failed strict checkBrep: ${chk.issues.join('; ')}`);

    const mass = brepMassProperties(brep, 1);
    assertRelNear(mass.volume, report.dimensions.analyticalVolumeMm3, 1e-4, `${label} volume`);
    assertRelNear(mass.volume / report.length, report.dimensions.crossSectionAreaMm2, 1e-4, `${label} cross-section area`);
  }
});

test('#3863 [3]: coaxial external spline shafts and matching internal spline hubs mate with positive clearance and ZERO 3D Boolean overlap', () => {
  // 1. DIN 5480 W20x1.25x14 coaxial pair
  const invShaft = involuteSplineShaft({ designation: 'W20x1.25x14', length: 20, fitClass: 'H/f' }, { id: 'din_shaft' });
  const invHub = involuteSplineHub({ designation: 'W20x1.25x14', length: 20, outerDiameter: 34, fitClass: 'H/f' }, { id: 'din_hub' });
  assert.equal(checkBrep(invShaft.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(invHub.brep, { strict: true }).valid, true);
  assertRelNear(brepMassProperties(invHub.brep, 1).volume, invHub.report.dimensions.analyticalVolumeMm3, 1e-4, 'DIN hub volume');

  const invClear = checkSplinePairClearance(invShaft, invHub, { checkBooleanOverlap: true });
  assert.equal(invClear.compatible, true, `DIN pair issues: ${invClear.issues.join('; ')}`);
  assert.equal(invClear.interferenceFree, true);
  assert.ok(invClear.radialTipClearanceMm > 0.05, `expected radialTipClearance > 0.05, got ${invClear.radialTipClearanceMm}`);
  assert.ok(invClear.radialRootClearanceMm > 0.05, `expected radialRootClearance > 0.05, got ${invClear.radialRootClearanceMm}`);
  assert.ok(invClear.circumferentialBacklashMm > 0.01, `expected backlash > 0.01, got ${invClear.circumferentialBacklashMm}`);
  assert.equal(invClear.booleanOverlapVolumeMm3, 0, 'coaxial DIN 5480 shaft+hub must have zero 3D overlap');

  // 2. ISO 4156 37.5deg coaxial pair
  const iso4156Shaft = involuteSplineShaft({ standard: 'ISO-4156', module: 1.5, teeth: 14, pressureAngle: 37.5, length: 18, fitClass: 'sliding' });
  const iso4156Hub = involuteSplineHub({ standard: 'ISO-4156', module: 1.5, teeth: 14, pressureAngle: 37.5, length: 18, outerDiameter: 36, fitClass: 'sliding' });
  const iso4156Clear = checkSplinePairClearance(iso4156Shaft, iso4156Hub, { checkBooleanOverlap: true });
  assert.equal(iso4156Clear.interferenceFree, true, `ISO 4156 pair issues: ${iso4156Clear.issues.join('; ')}`);
  assert.equal(iso4156Clear.booleanOverlapVolumeMm3, 0);

  // 3. ISO 14 parallel 6x23x28 coaxial pair
  const parShaft = parallelSplineShaft({ designation: '6x23x28', length: 20 }, { id: 'iso14_shaft' });
  const parHub = parallelSplineHub({ designation: '6x23x28', length: 20, outerDiameter: 44, backlash: 0.08, radialClearance: 0.12 }, { id: 'iso14_hub' });
  assert.equal(checkBrep(parHub.brep, { strict: true }).valid, true);
  assertRelNear(brepMassProperties(parHub.brep, 1).volume, parHub.report.dimensions.analyticalVolumeMm3, 1e-4, 'ISO 14 hub volume');

  const parClear = checkSplinePairClearance(parShaft, parHub, { checkBooleanOverlap: true });
  assert.equal(parClear.compatible, true, `ISO 14 pair issues: ${parClear.issues.join('; ')}`);
  assert.equal(parClear.interferenceFree, true);
  assert.ok(Math.abs(parClear.circumferentialBacklashMm - 0.08) < 1e-9);
  assert.ok(Math.abs(parClear.radialTipClearanceMm - 0.06) < 1e-9);
  assert.equal(parClear.booleanOverlapVolumeMm3, 0, 'coaxial ISO 14 shaft+hub must have zero 3D overlap');

  // Verify STEP export round-trip preserves spline solid invariants
  const stepText = exportStep(invShaft.brep, { name: 'din_5480_w20' });
  const rt = verifyStepRoundTrip(invShaft.brep, stepText);
  assert.equal(rt.ok, true, `STEP round-trip failed: ${JSON.stringify(rt.issues)}`);

  // 4. Intentionally misaligned (rotated half-pitch) coaxial pair MUST report real overlap volume > 0 and interferenceFree === false
  const halfPitch = Math.PI / invShaft.report.dimensions.teeth;
  const c = Math.cos(halfPitch);
  const s = Math.sin(halfPitch);
  const misalignedShaft = {
    brep: transformBrep(invShaft.brep, { matrix: [c, -s, 0, s, c, 0, 0, 0, 1], offset: [0, 0, 0] }),
    report: invShaft.report,
  };
  const overlapClear = checkSplinePairClearance(misalignedShaft, invHub, { checkBooleanOverlap: true });
  assert.equal(overlapClear.compatible, false);
  assert.equal(overlapClear.interferenceFree, false);
  assert.ok(
    typeof overlapClear.booleanOverlapVolumeMm3 === 'number' && overlapClear.booleanOverlapVolumeMm3 > 100,
    `expected real overlap volume > 100 mm³, got ${overlapClear.booleanOverlapVolumeMm3}`,
  );
  assert.ok(overlapClear.issues.some(msg => msg.includes('solid overlap')));
});

test('#3863 [4]: runout journals, end chamfers, cutSplineBore, stepped shaftSolid integration, and PartOperationRegistry', () => {
  // 1. Parallel spline shaft with runout journal and end chamfer
  const withRunout = parallelSplineShaft({
    designation: '6x16x20',
    length: 20,
    endChamfers: [0.6, 0],
    runout: { length: 15, diameter: 16 },
  }, { id: 'spl_runout' });
  assert.equal(checkBrep(withRunout.brep, { strict: true }).valid, true);
  assert.equal(withRunout.report.runoutLengthMm, 15);

  // 1b. Tight dual end chamfers where length - (c0 + c1) <= 1.0 mm must remain strictly valid (no bowtie envelope)
  const tightChamfers = parallelSplineShaft({
    designation: '6x16x20',
    length: 4.5,
    endChamfers: [2, 2],
  }, { id: 'spl_tight_chamfers' });
  assert.equal(checkBrep(tightChamfers.brep, { strict: true }).valid, true);
  assert.ok(brepMassProperties(tightChamfers.brep, 1).volume > 0);

  // 2. Cut ISO 14 internal spline bore through an existing cylindrical blank
  const blank = createCylinderBrep(24, 18, 'hub_blank');
  const bored = cutSplineBore(blank, {
    kind: 'parallel',
    designation: '6x16x20',
    length: 22,
    backlash: 0.08,
    radialClearance: 0.1,
  }, { id: 'bored_hub', zOffset: -2 });
  assert.equal(checkBrep(bored, { strict: true }).valid, true);
  assert.ok(brepMassProperties(bored, 1).volume < brepMassProperties(blank, 1).volume);

  // 3. Stepped shaftSolid with integrated parallel spline zone on step 1
  const stepped = shaftSolid({
    steps: [
      {
        diameter: 16,
        length: 24,
        splines: [{ kind: 'parallel', designation: '6x16x20', offset: 0, length: 20 }],
      },
      { diameter: 24, length: 20 },
    ],
  }, { id: 'stepped_splined_shaft' });
  assert.equal(checkBrep(stepped.brep, { strict: true }).valid, true);
  assert.equal(stepped.report.splines?.length, 1);

  // 4. PartOperationRegistry integration
  const dispose = registerCadPartsOperations({ replace: true });
  try {
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      name: 'spline_registry_test',
      units: 'mm',
      parameters: {},
      features: [
        { id: 's1', kind: 'involute-spline-shaft', designation: 'W20x1.25x14', length: 16 },
        { id: 'h1', kind: 'parallel-spline-hub', designation: '6x16x20', length: 16, outerDiameter: 34 },
      ],
    });
    assert.equal(snap.outputs.length, 2);
    for (const out of snap.outputs) {
      assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    }
  } finally {
    dispose();
  }
});

test('#3863 [5]: hostile / non-finite / undercut / pointed-tip / self-intersection / thin-wall inputs fail cleanly with structured SplineDiagnosticCode', () => {
  // Non-finite / negative / zero dimensions
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -2]) {
    assertSplineRefusal(() => involuteSplineShaft({ module: bad, teeth: 14, length: 20 }), ['SPLINE_DIMENSIONS', 'INVALID_INPUT'], `bad module=${bad}`);
    assertSplineRefusal(() => involuteSplineShaft({ module: 1.5, teeth: 14, length: bad }), ['SPLINE_DIMENSIONS', 'INVALID_INPUT'], `bad length=${bad}`);
    assertSplineRefusal(() => parallelSplineShaft({ keys: 6, minorDiameter: bad, majorDiameter: 28, keyWidth: 6, length: 20 }), ['SPLINE_DIMENSIONS', 'INVALID_INPUT'], `bad minorDiameter=${bad}`);
  }

  // Invalid teeth / pressureAngle / standard / fitClass / unknown catalog
  assertSplineRefusal(() => involuteSplineShaft({ module: 1.5, teeth: 3, length: 20 }), 'SPLINE_DIMENSIONS', 'too few teeth');
  assertSplineRefusal(() => involuteSplineShaft({ module: 1.5, teeth: 14.5, length: 20 }), 'SPLINE_DIMENSIONS', 'fractional teeth');
  assertSplineRefusal(() => involuteSplineShaft({ module: 1.5, teeth: 14, pressureAngle: 20, length: 20 }), 'INVALID_INPUT', 'unsupported pressure angle 20');
  assertSplineRefusal(() => involuteSplineShaft({ standard: 'UNKNOWN', module: 1.5, teeth: 14, length: 20 }), 'INVALID_INPUT', 'invalid standard');
  assertSplineRefusal(() => involuteSplineShaft({ module: 1.5, teeth: 14, fitClass: 'toString', length: 20 }), 'INVALID_INPUT', 'prototype fitClass');
  assertSplineRefusal(() => involuteSplineShaft({ designation: 'W999x99x99', length: 20 }), 'SPLINE_CATALOG_MISS', 'unknown DIN 5480');
  assertSplineRefusal(() => parallelSplineShaft({ designation: '99x99x99', length: 20 }), 'SPLINE_CATALOG_MISS', 'unknown ISO 14');

  // Extreme profile shift -> undercut or pointed tip
  assertSplineRefusal(() => involuteSplineShaft({ module: 2, teeth: 12, profileShiftCoefficient: -1.5, length: 20 }), 'SPLINE_UNDERCUT', 'extreme negative shift');
  assertSplineRefusal(() => involuteSplineShaft({ module: 2, teeth: 12, profileShiftCoefficient: 1.5, length: 20 }), 'SPLINE_UNDERCUT', 'extreme positive shift');
  assertSplineRefusal(() => involuteSplineShaft({ standard: 'ISO-4156', module: 2, teeth: 8, pressureAngle: 45, profileShiftCoefficient: 0.4, toothThicknessReduction: 3.0, length: 20 }), 'SPLINE_POINTED_TIP', 'pointed tip at 45deg thinned tooth');

  // Overlapping parallel keys & excessive fillet
  assertSplineRefusal(() => parallelSplineShaft({ keys: 12, minorDiameter: 16, majorDiameter: 22, keyWidth: 6, length: 20 }), 'SPLINE_SELF_INTERSECTION', 'overlapping parallel keys');
  assertSplineRefusal(() => parallelSplineShaft({ designation: '6x16x20', length: 20, filletRadius: 5 }), ['SPLINE_DIMENSIONS', 'SPLINE_SELF_INTERSECTION'], 'oversized fillet');

  // Thin hub wall, oversized shaft bore, and cutSplineBore invalid minor diameter parity
  assertSplineRefusal(() => involuteSplineHub({ designation: 'W20x1.25x14', length: 20, outerDiameter: 20.2 }), 'SPLINE_WALL_THIN', 'thin involute hub wall');
  assertSplineRefusal(() => parallelSplineHub({ designation: '6x23x28', length: 20, outerDiameter: 28.5 }), 'SPLINE_WALL_THIN', 'thin parallel hub wall');
  assertSplineRefusal(() => involuteSplineShaft({ designation: 'W20x1.25x14', length: 20, boreDiameter: 19 }), 'SPLINE_WALL_THIN', 'oversized shaft bore');
  const dummyBlank = createCylinderBrep(24, 18, 'dummy_blank');
  assertSplineRefusal(
    () => cutSplineBore(dummyBlank, { kind: 'involute', module: 10, teeth: 6, profileShiftCoefficient: -10, length: 18 }),
    ['SPLINE_DIMENSIONS', 'SPLINE_UNDERCUT'],
    'cutSplineBore negative minor diameter',
  );
  assertSplineRefusal(
    () => cutSplineBore(dummyBlank, { kind: 'involute', designation: 'W20x1.25x14', length: 18, spaceWidthAllowance: 10 }),
    'SPLINE_DIMENSIONS',
    'cutSplineBore collapsed hub tooth thickness',
  );
});

test('#4006 spline/shaft regressions: intermediate step diameter refusal, hollow endChamfers bore wall guard, and chamfered analyticalVolumeMm3 accuracy', () => {
  // 1. shaftSolid intermediate step diameter (rootDia=16 < s.diameter=18 < tipDia=20) must refuse with SHAFT_STEPS
  assert.throws(
    () => shaftSolid({
      steps: [{
        diameter: 18,
        length: 24,
        splines: [{ kind: 'parallel', designation: '6x16x20', offset: 0, length: 20 }],
      }],
    }, { id: 'stepped_mid_refuse' }),
    err => err && err.code === 'SHAFT_STEPS',
    'intermediate step diameter strictly between rootDia and tipDia must refuse with SHAFT_STEPS',
  );

  // Oversized / exact-tip step (s.diameter >= tipDia) machines exact Ø20 mm spline teeth cleanly
  const machinedShaft = shaftSolid({
    steps: [{
      diameter: 22,
      length: 24,
      splines: [{ kind: 'parallel', designation: '6x16x20', offset: 0, length: 20 }],
    }],
  }, { id: 'stepped_machined_ok' });
  assert.equal(checkBrep(machinedShaft.brep, { strict: true }).valid, true);
  assert.equal(machinedShaft.report.splines?.[0]?.tipDiameter, 20);

  // 2. Hollow shaft endChamfers breaching bore wall (outerRadius=10, boreRadius=6, c0=5 => 10-5=5 < 6) must refuse upfront
  assertSplineRefusal(
    () => parallelSplineShaft({ designation: '6x16x20', length: 20, boreDiameter: 12, endChamfers: [5, 0] }),
    'SPLINE_WALL_THIN',
    'parallel hollow shaft chamfer c0 breaches bore wall',
  );
  assertSplineRefusal(
    () => parallelSplineShaft({ designation: '6x16x20', length: 20, boreDiameter: 12, endChamfers: [0, 4] }),
    'SPLINE_WALL_THIN',
    'parallel hollow shaft chamfer c1 touches bore wall',
  );
  assertSplineRefusal(
    () => involuteSplineShaft({ designation: 'W20x1.25x14', length: 20, boreDiameter: 12, endChamfers: [5, 0] }),
    'SPLINE_WALL_THIN',
    'involute hollow shaft chamfer breaches bore wall',
  );

  // 3. analyticalVolumeMm3 reflects exact chamfer-removed volume on both parallel & involute spline shafts (< 1e-4 rel err)
  const cases = [
    ['parallel tight [2,2]', parallelSplineShaft({ designation: '6x16x20', length: 4.5, endChamfers: [2, 2] }, { id: 'c_p1' })],
    ['parallel filleted hollow [1.5,1]', parallelSplineShaft({ designation: '6x16x20', length: 20, filletRadius: 0.4, boreDiameter: 10, endChamfers: [1.5, 1] }, { id: 'c_p2' })],
    ['involute filleted [1.2,0.8]', involuteSplineShaft({ designation: 'W20x1.25x14', length: 12, rootFilletRadius: 0.25, endChamfers: [1.2, 0.8] }, { id: 'c_i1' })],
  ];
  for (const [label, res] of cases) {
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true, `${label}: strict B-Rep valid`);
    const brepVol = brepMassProperties(res.brep, 1).volume;
    const anaVol = res.report.dimensions.analyticalVolumeMm3;
    const relErr = Math.abs(anaVol - brepVol) / brepVol;
    assert.ok(
      relErr < 1e-4,
      `${label}: analyticalVolumeMm3 (${anaVol.toFixed(6)}) must match B-Rep volume (${brepVol.toFixed(6)}) within 1e-4 (got relErr=${relErr.toExponential(3)})`,
    );
  }
});

test('#4007 spline/shaft regressions: involuteSplineHub real tipToothThickness & pointed-tip guard, plus cutSplineBore/shaftSolid spec/kind validation', () => {
  // 1. Internal hub tipToothThickness at raHub strictly decreases as spaceWidthAllowance widens the tooth space
  const hubTight = involuteSplineHub({
    designation: 'W20x1.25x14',
    length: 20,
    outerDiameter: 34,
    spaceWidthAllowance: 0.025,
  }, { id: 'hub_tight_4007' });
  const hubWide = involuteSplineHub({
    designation: 'W20x1.25x14',
    length: 20,
    outerDiameter: 34,
    spaceWidthAllowance: 0.5,
  }, { id: 'hub_wide_4007' });
  assert.ok(
    hubWide.report.dimensions.tipToothThickness < hubTight.report.dimensions.tipToothThickness - 0.3,
    `widening spaceWidthAllowance must decrease hub tipToothThickness (tight=${hubTight.report.dimensions.tipToothThickness}, wide=${hubWide.report.dimensions.tipToothThickness})`,
  );
  // Must also reject collapsed internal hub tip tooth thickness (< 0.05 * m) with SPLINE_POINTED_TIP (or SPLINE_DIMENSIONS)
  assertSplineRefusal(
    () => involuteSplineHub({
      standard: 'ISO-4156',
      module: 2,
      teeth: 8,
      pressureAngle: 45,
      profileShiftCoefficient: -0.35,
      spaceWidthAllowance: 2.3,
      length: 20,
      outerDiameter: 40,
    }),
    ['SPLINE_POINTED_TIP', 'SPLINE_DIMENSIONS'],
    'collapsed internal hub tip tooth thickness',
  );

  // 2. cutSplineBore rejects null/undefined spec and invalid kind upfront with INVALID_INPUT (never TypeError or silent fallback)
  const blank = createCylinderBrep(24, 18, 'blank_4007');
  assertSplineRefusal(() => cutSplineBore(blank, null), 'INVALID_INPUT', 'cutSplineBore null spec');
  assertSplineRefusal(() => cutSplineBore(blank, undefined), 'INVALID_INPUT', 'cutSplineBore undefined spec');
  assertSplineRefusal(
    () => cutSplineBore(blank, { kind: 'invalid', designation: '6x16x20', length: 20 }),
    'INVALID_INPUT',
    'cutSplineBore invalid kind',
  );

  // 3. shaftSolid rejects null spline entry and invalid kind upfront with SHAFT_STEPS
  assert.throws(
    () => shaftSolid({
      steps: [{
        diameter: 16,
        length: 24,
        splines: [null],
      }],
    }, { id: 'shaft_null_spline_4007' }),
    err => err && err.code === 'SHAFT_STEPS',
    'shaftSolid null spline entry must refuse with SHAFT_STEPS',
  );
  assert.throws(
    () => shaftSolid({
      steps: [{
        diameter: 16,
        length: 24,
        splines: [{ kind: 'invalid', designation: '6x16x20', offset: 0, length: 20 }],
      }],
    }, { id: 'shaft_bad_kind_4007' }),
    err => err && err.code === 'SHAFT_STEPS',
    'shaftSolid invalid spline kind must refuse with SHAFT_STEPS',
  );
});

test('#4037 [P2]: shaftSolid rejects forbidden spline zone fields & overlapping zones, and spline shafts refuse endChamfers[1] undercutting runout', () => {
  // 1. shaftSolid rejects boreDiameter / endChamfers / runout on ShaftSplineZone at runtime with SHAFT_STEPS
  for (const extra of [
    { runout: { length: 30 } },
    { endChamfers: [1, 1] },
    { boreDiameter: 8 },
  ]) {
    assert.throws(
      () => shaftSolid({
        steps: [{
          diameter: 20,
          length: 24,
          splines: [{ kind: 'parallel', designation: '6x16x20', offset: 0, length: 12, ...extra }],
        }],
      }, { id: 'shaft_forbidden_zone_4037' }),
      err => err && err.code === 'SHAFT_STEPS',
      `shaftSolid must refuse forbidden spline zone field ${Object.keys(extra)[0]}`,
    );
  }

  // 2. shaftSolid rejects overlapping spline zones on the same step with SHAFT_STEPS
  assert.throws(
    () => shaftSolid({
      steps: [{
        diameter: 16,
        length: 30,
        splines: [
          { kind: 'parallel', designation: '6x16x20', offset: 0, length: 20 },
          { kind: 'parallel', designation: '6x16x20', offset: 10, length: 15 },
        ],
      }],
    }, { id: 'shaft_overlap_4037' }),
    err => err && err.code === 'SHAFT_STEPS',
    'shaftSolid must refuse overlapping spline zones on the same step',
  );

  // 3. parallelSplineShaft & involuteSplineShaft refuse endChamfers[1] undercutting runout journal radius
  // Parallel 6x16x20: outerRadius=10, runDia=16 -> runR=8; c1=3 => 10-3=7 < 8 -> SPLINE_DIMENSIONS!
  assertSplineRefusal(
    () => parallelSplineShaft({ designation: '6x16x20', length: 20, endChamfers: [0, 3], runout: { length: 10, diameter: 16 } }),
    'SPLINE_DIMENSIONS',
    'parallel spline endChamfers[1] undercuts runout diameter',
  );
  // Involute W20x1.25x14: tipDiameter ~19.75 (outerR ~9.875), rootDiameter ~16.5 (runR ~8.25); c1=2.5 => ~7.375 < 8.25 -> SPLINE_DIMENSIONS!
  assertSplineRefusal(
    () => involuteSplineShaft({ designation: 'W20x1.25x14', length: 20, endChamfers: [0, 2.5], runout: { length: 10 } }),
    'SPLINE_DIMENSIONS',
    'involute spline endChamfers[1] undercuts default root runout diameter',
  );
  // Positive control: flush chamfer outerRadius - c1 === runR (10 - 2 = 8) succeeds cleanly!
  const flushOk = parallelSplineShaft(
    { designation: '6x16x20', length: 20, endChamfers: [1, 2], runout: { length: 10, diameter: 16 } },
    { id: 'par_flush_runout_4037' },
  );
  assert.equal(checkBrep(flushOk.brep, { strict: true }).valid, true);
});
