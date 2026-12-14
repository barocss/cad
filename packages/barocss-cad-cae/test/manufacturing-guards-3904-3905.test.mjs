import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeCastingGatingFill,
  analyzeCastingSolidificationAndRiser,
  analyzeDeepDrawingCup,
  analyzePolymerViscoelasticWlf,
  analyzeSheetBendSpringback,
  analyzeWireDrawingSachs,
  computeWlfShiftFactor,
  evaluateLaserCuttingOptics,
  SHEET_FORMING_MATERIALS,
} from '../src/index.ts';

test('#3904 [1]: WLF DMA solver converges cleanly in glassy high-wt regime (no wt^2 Infinity/Infinity NaN) and rejects non-finite inputs', () => {
  // Exact #3904 counterexample 1: operatingTempC = 53.5, referenceTempC = 100 -> aT ~ 1e159, wt^2 overflows binary64
  const glassyFinite = analyzePolymerViscoelasticWlf({
    rubberyModulusMpa: 2,
    glassyModulusMpa: 2500,
    referenceRelaxationTimeS: 1,
    referenceTempC: 100,
    operatingTempC: 53.5,
    evaluationTimeS: 10,
    dmaFrequencyHz: 1,
  });
  assert.equal(Number.isFinite(glassyFinite.storageModulusMpa), true);
  assert.equal(Number.isFinite(glassyFinite.lossModulusMpa), true);
  assert.equal(Number.isFinite(glassyFinite.complexModulusMpa), true);
  assert.equal(Number.isFinite(glassyFinite.lossTangentTanDelta), true);
  assert.equal(Number.isFinite(glassyFinite.phaseLagDeg), true);
  assert.ok(Math.abs(glassyFinite.storageModulusMpa - 2500) < 1e-9);
  assert.ok(glassyFinite.lossModulusMpa >= 0 && glassyFinite.lossModulusMpa < 1e-100);
  assert.ok(glassyFinite.lossTangentTanDelta >= 0 && glassyFinite.lossTangentTanDelta < 1e-100);
  assert.ok(glassyFinite.phaseLagDeg >= 0 && glassyFinite.phaseLagDeg < 1e-100);

  // Exact #3904 counterexample 2: operatingTempC = 50 -> log10At ~ 545, aT = Infinity
  const glassyInf = analyzePolymerViscoelasticWlf({
    rubberyModulusMpa: 2,
    glassyModulusMpa: 2500,
    referenceRelaxationTimeS: 1,
    referenceTempC: 100,
    operatingTempC: 50,
    evaluationTimeS: 10,
    dmaFrequencyHz: 1,
  });
  assert.equal(glassyInf.storageModulusMpa, 2500);
  assert.equal(glassyInf.lossModulusMpa, 0);
  assert.equal(glassyInf.complexModulusMpa, 2500);
  assert.equal(glassyInf.lossTangentTanDelta, 0);
  assert.equal(glassyInf.phaseLagDeg, 0);
  assert.equal(glassyInf.relaxationModulusMpa, 2500);
  assert.equal(glassyInf.peakDampingFrequencyHz, 0);

  // Extreme high-T underflow (aT -> 0) with evaluationTimeS = 0 must not produce 0 / 0 = NaN
  const rubberyZeroT = analyzePolymerViscoelasticWlf({
    rubberyModulusMpa: 2,
    glassyModulusMpa: 2500,
    referenceRelaxationTimeS: 1,
    referenceTempC: 100,
    operatingTempC: 200,
    wlfC1: 600,
    wlfC2K: 51.6,
    evaluationTimeS: 0,
    dmaFrequencyHz: 1,
  });
  assert.equal(rubberyZeroT.relaxationModulusMpa, 2500);
  assert.ok(Math.abs(rubberyZeroT.creepCompliancePerMpa - 1 / 2500) < 1e-12);

  // Non-finite input guards on computeWlfShiftFactor & analyzePolymerViscoelasticWlf
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => computeWlfShiftFactor(bad, 100), RangeError);
    assert.throws(() => computeWlfShiftFactor(120, bad), RangeError);
    assert.throws(() => computeWlfShiftFactor(120, 100, bad, 51.6), RangeError);
    assert.throws(() => computeWlfShiftFactor(120, 100, 17.44, bad), RangeError);

    const base = {
      rubberyModulusMpa: 2,
      glassyModulusMpa: 2500,
      referenceRelaxationTimeS: 1,
      referenceTempC: 100,
      operatingTempC: 110,
      wlfC1: 17.44,
      wlfC2K: 51.6,
      evaluationTimeS: 1,
      dmaFrequencyHz: 1,
    };
    for (const key of Object.keys(base)) {
      assert.throws(() => analyzePolymerViscoelasticWlf({ ...base, [key]: bad }), RangeError, `WLF ${key}=${bad}`);
    }
  }
});

test('#3904 [2]: casting solidification & gating fill reject unknown alloys, prototype keys, and non-finite/invalid parameters', () => {
  const baseSolid = {
    alloy: 'a356-aluminum',
    castingVolumeCm3: 500,
    castingSurfaceAreaCm2: 350,
    chvorinovConstantSCm2: 180,
    chvorinovExponent: 2,
    modulusSafetyFactor: 1.2,
    riserHeightToDiameter: 1,
    riserFeedEfficiency: 0.14,
  };
  assert.throws(() => analyzeCastingSolidificationAndRiser({ ...baseSolid, alloy: 'unknown-alloy' }), RangeError);
  assert.throws(() => analyzeCastingSolidificationAndRiser({ ...baseSolid, alloy: 'toString' }), RangeError);
  assert.throws(() => analyzeCastingSolidificationAndRiser({ ...baseSolid, riserConfiguration: 'bogus' }), RangeError);

  const solidNumKeys = [
    'castingVolumeCm3', 'castingSurfaceAreaCm2', 'chvorinovConstantSCm2',
    'chvorinovExponent', 'modulusSafetyFactor', 'riserHeightToDiameter', 'riserFeedEfficiency',
  ];
  for (const key of solidNumKeys) {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(() => analyzeCastingSolidificationAndRiser({ ...baseSolid, [key]: bad }), RangeError, `solid ${key}=${bad}`);
    }
  }

  const baseGating = {
    alloy: 'a356-aluminum',
    gatingMode: 'bottom-gated',
    castingVolumeCm3: 500,
    sprueHeadHeightMm: 200,
    cavityHeightAboveGateMm: 100,
    ingateAreaMm2: 150,
    dischargeCoeff: 0.75,
    criticalIngateVelocityMs: 0.5,
  };
  assert.throws(() => analyzeCastingGatingFill({ ...baseGating, alloy: 'unknown-alloy' }), RangeError);
  assert.throws(() => analyzeCastingGatingFill({ ...baseGating, alloy: 'constructor' }), RangeError);
  assert.throws(() => analyzeCastingGatingFill({ ...baseGating, gatingMode: 'side-gated' }), RangeError);
  for (const badCrit of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => analyzeCastingGatingFill({ ...baseGating, criticalIngateVelocityMs: badCrit }), RangeError);
  }
  const gatingNumKeys = [
    'castingVolumeCm3', 'sprueHeadHeightMm', 'cavityHeightAboveGateMm', 'ingateAreaMm2', 'dischargeCoeff',
  ];
  for (const key of gatingNumKeys) {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(() => analyzeCastingGatingFill({ ...baseGating, [key]: bad }), RangeError, `gating ${key}=${bad}`);
    }
  }
});

test('#3904 [3]: laser cutting optics & Sachs wire drawing reject all NaN/Infinity inputs with RangeError', () => {
  const baseLaser = {
    laserPowerW: 4000,
    wavelengthNm: 1070,
    beamQualityM2: 1.2,
    collimatedBeamDiameterMM: 20,
    focalLengthMM: 150,
    material: 'mild-steel',
    plateThicknessMM: 6,
    kerfWidthMM: 0.25,
    absorptivity: 0.42,
  };
  assert.throws(() => evaluateLaserCuttingOptics({ ...baseLaser, material: 'toString' }), RangeError);
  for (const key of [
    'laserPowerW', 'wavelengthNm', 'beamQualityM2', 'collimatedBeamDiameterMM',
    'focalLengthMM', 'plateThicknessMM', 'kerfWidthMM', 'absorptivity',
  ]) {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(() => evaluateLaserCuttingOptics({ ...baseLaser, [key]: bad }), RangeError, `laser ${key}=${bad}`);
    }
  }

  const baseWire = {
    entryDiameterMm: 6.0,
    exitDiameterMm: 5.0,
    dieSemiAngleDeg: 8.0,
    frictionCoeffMu: 0.06,
    meanFlowStressMpa: 350,
    exitYieldStrengthMpa: 420,
    backTensionStressMpa: 20,
    exitWireSpeedMPerS: 5.0,
  };
  for (const key of Object.keys(baseWire)) {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(() => analyzeWireDrawingSachs({ ...baseWire, [key]: bad }), RangeError, `wire ${key}=${bad}`);
    }
  }
});

test('#3905: sheet-metal forming validates materials/params strictly and handles shallow cups without stages[0] TypeError', () => {
  const baseBend = {
    material: 'dc04-mild-steel',
    thicknessMM: 1.5,
    insideRadiusMM: 2.0,
    targetBendAngleDeg: 90,
    bendLengthMM: 200,
    vDieOpeningMM: 12,
    dieFactorKbf: 1.33,
  };
  // Unknown material IDs and prototype keys
  assert.throws(() => analyzeSheetBendSpringback({ ...baseBend, material: 'nonexistent-alloy' }), RangeError);
  assert.throws(() => analyzeSheetBendSpringback({ ...baseBend, material: 'toString' }), RangeError);

  // Invalid custom material properties
  const dc04 = SHEET_FORMING_MATERIALS['dc04-mild-steel'];
  for (const [field, badVal] of [
    ['elasticModulusMPa', 0],
    ['elasticModulusMPa', Number.NaN],
    ['poissonsRatio', -0.1],
    ['poissonsRatio', 1.0],
    ['poissonsRatio', Number.NaN],
    ['yieldStrengthMPa', 0],
    ['ultimateTensileMPa', -10],
    ['reductionOfArea', Number.NaN],
    ['strainHardeningN', -0.1],
    ['maxFirstDrawLdr', 1.0],
    ['maxRedrawRatio', 1.0],
    ['blankHolderYieldFraction', -0.01],
  ]) {
    const customMat = { ...dc04, [field]: badVal };
    assert.throws(() => analyzeSheetBendSpringback({ ...baseBend, material: customMat }), RangeError, `custom mat ${field}=${badVal}`);
  }

  // Non-finite / invalid bend parameters (including dieFactorKbf)
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => analyzeSheetBendSpringback({ ...baseBend, dieFactorKbf: bad }), RangeError);
    assert.throws(() => analyzeSheetBendSpringback({ ...baseBend, vDieOpeningMM: bad }), RangeError);
  }
  for (const key of ['thicknessMM', 'insideRadiusMM', 'targetBendAngleDeg', 'bendLengthMM']) {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(() => analyzeSheetBendSpringback({ ...baseBend, [key]: bad }), RangeError, `bend ${key}=${bad}`);
    }
  }

  // Deep drawing cup validation
  const baseCup = {
    material: 'dc04-mild-steel',
    cupDiameterMM: 50,
    cupHeightMM: 30,
    thicknessMM: 1.0,
    bottomCornerRadiusMM: 4,
    flangeDiameterMM: 60,
    dieEntryRadiusMM: 6,
  };
  assert.throws(() => analyzeDeepDrawingCup({ ...baseCup, material: 'unknown-mat' }), RangeError);
  assert.throws(() => analyzeDeepDrawingCup({ ...baseCup, bottomCornerRadiusMM: -1 }), RangeError);
  assert.throws(() => analyzeDeepDrawingCup({ ...baseCup, dieEntryRadiusMM: -1 }), RangeError);
  for (const key of ['cupDiameterMM', 'cupHeightMM', 'thicknessMM', 'bottomCornerRadiusMM', 'flangeDiameterMM', 'dieEntryRadiusMM']) {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(() => analyzeDeepDrawingCup({ ...baseCup, [key]: bad }), RangeError, `cup ${key}=${bad}`);
    }
  }

  // Exact #3905 shallow cup counterexample: cupHeightMM = 1e-10 (blankDiameterMM <= d + 1e-9) must NOT crash on stages[0]
  const shallow = analyzeDeepDrawingCup({
    material: 'dc04-mild-steel',
    cupDiameterMM: 50,
    cupHeightMM: 1e-10,
    thicknessMM: 1.0,
  });
  assert.equal(shallow.stages.length, 1);
  assert.equal(shallow.stages[0].stage, 1);
  assert.ok(Number.isFinite(shallow.stages[0].drawRatio) && shallow.stages[0].drawRatio >= 1);
  assert.ok(Number.isFinite(shallow.maxPunchDrawForceN) && shallow.maxPunchDrawForceN > 0);
  assert.ok(Number.isFinite(shallow.blankHolderForceN) && shallow.blankHolderForceN >= 0);
  assert.ok(Number.isFinite(shallow.totalPressTonnageMetricTonnes) && shallow.totalPressTonnageMetricTonnes > 0);
  assert.ok(Number.isFinite(shallow.wallTearingSafetyFactor) && shallow.wallTearingSafetyFactor > 1);
});
