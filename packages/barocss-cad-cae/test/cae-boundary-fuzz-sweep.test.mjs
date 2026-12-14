import test from 'node:test';
import assert from 'node:assert/strict';

import {
  // #3950 targets
  analyzeHarmonicStrainWaveGear,
  analyzeHydrostaticThrustBearing,
  analyzeMagneticCoupling,
  analyzeMechanicalFaceSeal,
  // Tier A OOM / loop / prototype-lookup targets
  simulateFdtdEmiShielding,
  evaluateHalfWaveDipolePattern,
  solveFiveAxisKinematics,
  smoothToolAxesC2,
  buildImpellerBladeSurfaces,
  analyzeToleranceStackUp1D,
  analyzeToleranceStackUp3D,
  solveThermalConduction3D,
  solveLbmCfd2D,
  simulateMbdSpringFriction,
  sampleImplicitSdfGrid,
  sdfSphere,
  generateProfileToolpath2D,
  simulateCutZMap,
  getManikinAnthropometry,
  estimateCncCost,
  // Mechanical sweep targets
  analyzeBallScrewAxis,
  analyzeBoltedJoint,
  analyzeBandBrakeCapstan,
  analyzeFrictionPlateClutch,
  analyzeCycloidalDrive,
  analyzeGearPairAgma,
  analyzeBondedElastomerPad,
  analyzeAsmeBoltedFlange,
  analyzeJournalBearingHydrodynamic,
  analyzeParallelKeyJoint,
  analyzeActiveMagneticBearing,
  analyzePlanetaryGearStage,
  enumeratePlanetaryToothSolutions,
  analyzePowerScrewDrive,
  analyzeRotatingAnnularDisk,
  analyzeCantileverSnapFit,
  analyzeBellevilleDiscSpring,
  evaluateCardanJoint,
  analyzeWireRopeHoist,
  analyzeHoistDrumCapacity,
  analyzeWormGearDrive,
  // Manufacturing sweep targets
  analyzeLpbfProcessWindow,
  evaluateWireEdmPass,
  analyzeMillingCuttingPhysics,
  computeChatterStabilityLobes,
  analyzeSteelHardenabilityGrossmann,
  analyzeTurningOperation,
  analyzeUltrasonicHorn,
  evaluateUltrasonicNdtProbe,
  // Multiphysics sweep targets
  analyzeBatteryPackThermal,
  analyzeCentrifugalPumpSystem,
  analyzeBusbarShortCircuitIec60865,
  analyzeSolenoidActuator,
  sizeControlValveGas,
  analyzeOrificePlateIso5167,
  analyzeHeatExchangerLmtd,
  getHeatPipeFluidProperties,
  evaluateHeatPipeThermal,
  analyzeDuctBranchPressureLoss,
  analyzeHydraulicAccumulator,
  evaluateInductionMotorSteinmetz,
  buildBraggMirrorStack,
  sweepThinFilmSpectrum,
  analyzeBusbarAmpacity,
  analyzePiezoelectricStackActuator,
  analyzeThermalPipeExpansion,
  analyzePlateHeatExchanger,
  sizeGasReliefValveApi520,
  analyzeMoistAirState,
  evaluateMicrostripLine,
  analyzeMosfetSwitchingThermal,
  analyzeHeatSinkFinArray,
  optimizeHeatSinkFinCount,
  extractTecParameters,
  // Structural sweep targets
  analyzeRandomVibrationMiles,
  analyzeSandwichPanelBending,
  evaluateShockSrsPoint,
  analyzeColdFormedSteelCSection,
  analyzeAiscBoltBearing,
  analyzeStressTensor3D,
  analyzeAluminumColumnAdm,
  computeIso21940PermissibleUnbalance,
} from '../dist/index.js';

const NON_FINITE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
const PROTO_AND_BAD_KEYS = ['__proto__', 'constructor', 'toString', 'valueOf', '__nonexistent_key__'];

function assertNoNaNDeep(value, path = 'result', depth = 0) {
  if (depth > 6 || value === null || value === undefined) return;
  if (typeof value === 'number') {
    assert.ok(!Number.isNaN(value), `Expected non-NaN at ${path}, got NaN`);
    return;
  }
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    const len = Math.min(value.length, 64);
    for (let i = 0; i < len; i++) {
      assertNoNaNDeep(value[i], `${path}[${i}]`, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertNoNaNDeep(v, `${path}.${k}`, depth + 1);
    }
  }
}

test('#3950 [1/4]: analyzeHarmonicStrainWaveGear validates elastic/fatigue/stiffness/tooth bounds and rejects NaN/Infinity', () => {
  const valid = {
    flexsplineToothCount: 200,
    toothDifference: 2,
    moduleMm: 0.4,
    flexsplineWallThicknessMm: 0.6,
    faceWidthMm: 14,
    outputTorqueNm: 45,
    inputSpeedRpm: 2000,
    elasticModulusMpa: 206_000,
    poissonRatio: 0.3,
    fatigueEnduranceLimitMpa: 450,
    engagedToothFraction: 0.3,
    ratchetingTorqueNm: 180,
    torsionalStiffnessStagesNmPerRad: [12000, 18000, 24000],
    torsionalBreakpointsNm: [10, 35],
  };
  const base = analyzeHarmonicStrainWaveGear(valid);
  assertNoNaNDeep(base, 'harmonicDrive');

  // Poisson ratio outside (-1, 0.5)
  for (const badNu of [-1, -1.5, 0.5, 0.9, 1.0, ...NON_FINITE]) {
    assert.throws(() => analyzeHarmonicStrainWaveGear({ ...valid, poissonRatio: badNu }), RangeError);
  }
  // Elastic modulus, fatigue limit, ratcheting torque <= 0
  for (const key of ['elasticModulusMpa', 'fatigueEnduranceLimitMpa', 'ratchetingTorqueNm']) {
    for (const bad of [0, -100, ...NON_FINITE]) {
      assert.throws(() => analyzeHarmonicStrainWaveGear({ ...valid, [key]: bad }), RangeError);
    }
  }
  // engagedToothFraction outside (0, 1]
  for (const badFrac of [0, -0.1, 1.05, ...NON_FINITE]) {
    assert.throws(() => analyzeHarmonicStrainWaveGear({ ...valid, engagedToothFraction: badFrac }), RangeError);
  }
  // Torsional stiffness stages k1, k2, k3 <= 0 or non-finite
  for (const badK of [
    [0, 18000, 24000],
    [12000, -1, 24000],
    [12000, 18000, Number.NaN],
    [12000, Number.POSITIVE_INFINITY, 24000],
  ]) {
    assert.throws(() => analyzeHarmonicStrainWaveGear({ ...valid, torsionalStiffnessStagesNmPerRad: badK }), RangeError);
  }
  // Break torques ordering 0 <= t1 <= t2
  for (const badT of [
    [-5, 35],
    [40, 20],
    [10, Number.NaN],
  ]) {
    assert.throws(() => analyzeHarmonicStrainWaveGear({ ...valid, torsionalBreakpointsNm: badT }), RangeError);
  }
  // Non-integer / odd toothDifference and low tooth count
  assert.throws(() => analyzeHarmonicStrainWaveGear({ ...valid, toothDifference: 3 }), RangeError);
  assert.throws(() => analyzeHarmonicStrainWaveGear({ ...valid, flexsplineToothCount: 38 }), RangeError);
});

test('#3950 [2/4]: analyzeHydrostaticThrustBearing validates fluid/compensator/speed/beta bounds and rejects prototype keys', () => {
  const valid = {
    outerRadiusM: 0.06,
    recessRadiusM: 0.03,
    filmThicknessM: 25e-6,
    supplyPressurePa: 4e6,
    viscosityPaS: 0.032,
    compensator: 'orifice',
    pressureRatioBeta: 0.5,
    speedRpm: 1500,
    oilDensityKgM3: 870,
    oilSpecificHeatJKgK: 1950,
    orificeDischargeCoeff: 0.62,
    capillaryLoverD: 50,
  };
  const base = analyzeHydrostaticThrustBearing(valid);
  assertNoNaNDeep(base, 'hydrostaticBearing');

  for (const key of ['oilDensityKgM3', 'oilSpecificHeatJKgK', 'orificeDischargeCoeff', 'capillaryLoverD']) {
    for (const bad of [0, -10, ...NON_FINITE]) {
      assert.throws(() => analyzeHydrostaticThrustBearing({ ...valid, [key]: bad }), RangeError);
    }
  }
  for (const badSpeed of [-1, -500, ...NON_FINITE]) {
    assert.throws(() => analyzeHydrostaticThrustBearing({ ...valid, speedRpm: badSpeed }), RangeError);
  }
  for (const badBeta of [0, 1, -0.2, 1.2, ...NON_FINITE]) {
    assert.throws(() => analyzeHydrostaticThrustBearing({ ...valid, pressureRatioBeta: badBeta }), RangeError);
  }
  for (const badComp of PROTO_AND_BAD_KEYS) {
    assert.throws(() => analyzeHydrostaticThrustBearing({ ...valid, compensator: badComp }), RangeError);
  }
});

test('#3950 [3/4]: analyzeMagneticCoupling validates shroudMaterial/resistivity/loadTorque while allowing +Infinity insulator', () => {
  const valid = {
    polePairs: 6,
    airGapMeanRadiusM: 0.045,
    magnetAxialLengthM: 0.05,
    magnetThicknessM: 0.008,
    radialAirGapM: 0.003,
    magnetRemanenceT: 1.25,
    speedRpm: 1800,
    loadTorqueNm: 15,
    shroudMaterial: 'hastelloy-c276',
    shroudThicknessM: 0.0015,
  };
  const base = analyzeMagneticCoupling(valid);
  assertNoNaNDeep(base, 'magneticCoupling');

  // Explicit +Infinity resistivity (ceramic/PEEK insulator) MUST succeed with zero eddy loss
  const insulator = analyzeMagneticCoupling({ ...valid, shroudResistivityOhmM: Number.POSITIVE_INFINITY });
  assert.equal(insulator.eddyCurrentPowerLossW, 0);
  assertNoNaNDeep(insulator, 'magneticCoupling.insulator');

  // NaN / <= 0 / -Infinity resistivity MUST throw RangeError
  for (const badRho of [0, -1e-6, Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => analyzeMagneticCoupling({ ...valid, shroudResistivityOhmM: badRho }), RangeError);
  }
  // Negative loadTorqueNm, shroudThicknessM, speedRpm
  for (const key of ['loadTorqueNm', 'shroudThicknessM', 'speedRpm']) {
    for (const bad of [-1, ...NON_FINITE]) {
      assert.throws(() => analyzeMagneticCoupling({ ...valid, [key]: bad }), RangeError);
    }
  }
  // Prototype / invalid shroudMaterial
  for (const badMat of PROTO_AND_BAD_KEYS) {
    assert.throws(() => analyzeMagneticCoupling({ ...valid, shroudMaterial: badMat }), RangeError);
  }
});

test('#3950 [4/4]: analyzeMechanicalFaceSeal validates fluid/thermal/friction/K/spring bounds and rejects NaN/Infinity', () => {
  const valid = {
    faceOuterDiameterMm: 52,
    faceInnerDiameterMm: 40,
    balanceDiameterMm: 44,
    sealedPressureMpa: 1.5,
    downstreamPressureMpa: 0.1,
    speedRpm: 3000,
    springPressureMpa: 0.18,
    pressureDropFactorK: 0.5,
    frictionCoeff: 0.06,
    allowablePvMpaMs: 17.5,
    fluidViscosityPaS: 0.001,
    filmThicknessUm: 1.2,
    fluidDensityKgM3: 998,
    fluidSpecificHeatJKgK: 4184,
    maxFlushDeltaTC: 10,
  };
  const base = analyzeMechanicalFaceSeal(valid);
  assertNoNaNDeep(base, 'mechanicalFaceSeal');

  for (const key of [
    'fluidDensityKgM3',
    'fluidSpecificHeatJKgK',
    'maxFlushDeltaTC',
    'frictionCoeff',
    'allowablePvMpaMs',
    'fluidViscosityPaS',
    'filmThicknessUm',
  ]) {
    for (const bad of [0, -1, ...NON_FINITE]) {
      assert.throws(() => analyzeMechanicalFaceSeal({ ...valid, [key]: bad }), RangeError);
    }
  }
  for (const badK of [-0.1, 1.1, ...NON_FINITE]) {
    assert.throws(() => analyzeMechanicalFaceSeal({ ...valid, pressureDropFactorK: badK }), RangeError);
  }
  for (const badSpring of [-0.01, ...NON_FINITE]) {
    assert.throws(() => analyzeMechanicalFaceSeal({ ...valid, springPressureMpa: badSpring }), RangeError);
  }
});

test('Tier A OOM, infinite-loop, and prototype-lookup defenses reject adversarial inputs immediately', () => {
  // FDTD EMI & Dipole antenna
  const baseFdtd = {
    gridCells: 64,
    cellSizeMM: 1.0,
    steps: 40,
    shieldStartCell: 28,
    shieldEndCell: 32,
    shieldConductivitySPerM: 100,
    sourceFrequencyGHz: 2.4,
  };
  assert.throws(() => simulateFdtdEmiShielding({ ...baseFdtd, steps: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => simulateFdtdEmiShielding({ ...baseFdtd, gridCells: 1e9 }), RangeError);
  assert.throws(() => simulateFdtdEmiShielding({ ...baseFdtd, cellSizeMM: Number.NaN }), RangeError);
  for (const badStep of [0, -15, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => evaluateHalfWaveDipolePattern(badStep), RangeError);
  }

  // 5-Axis CAM O(1) unwrap & iteration/blade caps
  const hugePrev = solveFiveAxisKinematics([0.3, 0.4, 0.86], 'trunnion-ac', { primaryDeg: 30, cDeg: 1e12 });
  assert.ok(Number.isFinite(hugePrev.cDeg));
  assert.throws(() => solveFiveAxisKinematics([0, 0, 1], 'trunnion-ac', { primaryDeg: 0, cDeg: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => smoothToolAxesC2([[0, 0, 1], [0, 0, 1], [0, 0, 1]], Number.POSITIVE_INFINITY), RangeError);
  assert.throws(() => smoothToolAxesC2([[0, 0, 1], [0, 0, 1], [0, 0, 1]], 10, Number.NaN), RangeError);
  const baseImpeller = {
    bladeCount: 12,
    hubInletRadiusMM: 26,
    hubOutletRadiusMM: 70,
    shroudInletRadiusMM: 46,
    heightMM: 48,
    wrapAngleDeg: 38,
    bladeThicknessMM: 2.2,
    material: 'Ti-6Al-4V',
  };
  assert.throws(() => buildImpellerBladeSurfaces({ ...baseImpeller, bladeCount: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => buildImpellerBladeSurfaces(baseImpeller, 1), RangeError);
  assert.throws(() => buildImpellerBladeSurfaces(baseImpeller, 1e6), RangeError);

  // Tolerance stackup Monte Carlo OOM/NaN guards
  const contrib = [{ id: 'a', nominal: 10, plusTol: 0.1, minusTol: 0.1 }];
  assert.throws(() => analyzeToleranceStackUp1D(contrib, { samples: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => analyzeToleranceStackUp1D(contrib, { samples: 1e9 }), RangeError);
  assert.throws(() => analyzeToleranceStackUp1D(contrib, { histogramBins: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => analyzeToleranceStackUp3D(contrib, (v) => v.a, { samples: Number.POSITIVE_INFINITY }), RangeError);

  // Thermal Conduction & LBM CFD OOM + prototype-key guards
  const baseThermal = {
    boundsMM: [[0, 0, 0], [50, 50, 10]],
    resolution: [4, 4, 3],
    material: 'aluminum-6061',
    boundaries: { minX: { kind: 'fixed-temp', tempC: 25 } },
  };
  for (const badMat of PROTO_AND_BAD_KEYS) {
    assert.throws(() => solveThermalConduction3D({ ...baseThermal, material: badMat }), RangeError);
  }
  assert.throws(() => solveThermalConduction3D({ ...baseThermal, resolution: [1000, 1000, 1000] }), RangeError);
  assert.throws(() => solveThermalConduction3D({ ...baseThermal, maxIterations: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => solveThermalConduction3D({ ...baseThermal, mode: 'transient', durationSec: 1e12 }), RangeError);
  assert.throws(() => solveLbmCfd2D({ nx: 1e6, ny: 10, steps: 10 }), RangeError);
  assert.throws(() => solveLbmCfd2D({ nx: 16, ny: 10, steps: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => solveLbmCfd2D({ nx: 16, ny: 10, inletVelocityLU: Number.NaN }), RangeError);

  // MBD step cap
  const baseMbd = {
    id: 'm1',
    massKg: 2,
    initialPosM: 0.05,
    initialVelMPerS: 0,
    stiffnessNPerM: 200,
    dampingNPerMPerS: 2,
    frictionMu: 0.1,
  };
  assert.throws(() => simulateMbdSpringFriction(baseMbd, { durationS: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => simulateMbdSpringFriction(baseMbd, { dtS: 0 }), RangeError);
  assert.throws(() => simulateMbdSpringFriction(baseMbd, { durationS: 1000, dtS: 1e-6 }), RangeError);

  // Implicit SDF grid OOM/NaN guard
  const sphere = sdfSphere(10, [0, 0, 0]);
  const boxBounds = { min: [-12, -12, -12], max: [12, 12, 12] };
  assert.throws(() => sampleImplicitSdfGrid(sphere, boxBounds, 1e-4), RangeError);
  assert.throws(() => sampleImplicitSdfGrid(sphere, boxBounds, 2, Number.POSITIVE_INFINITY), RangeError);
  assert.throws(() => sampleImplicitSdfGrid(sphere, { min: [Number.NaN, 0, 0], max: [10, 10, 10] }, 2), RangeError);

  // CAM toolpath Z-levels & Z-map grid cap
  const tool = { kind: 'flat-endmill', diameterMM: 6 };
  const params = { spindleRpm: 12000, feedRateMMPerMin: 800, safeZMM: 20, stepdownMM: Number.NaN };
  const contour = [[0, 0], [40, 0], [40, 40], [0, 40]];
  assert.throws(() => generateProfileToolpath2D(tool, params, { contour, topZMM: 0, bottomZMM: -5 }), RangeError);
  const validTp = generateProfileToolpath2D(tool, { ...params, stepdownMM: 2 }, { contour, topZMM: 0, bottomZMM: -4 });
  assert.throws(
    () => simulateCutZMap(validTp, { minX: 0, maxX: 40, minY: 0, maxY: 40, stockTopZMM: 0, stockBottomZMM: -10, nx: 1e6, ny: 10 }),
    RangeError,
  );

  // Domain loop caps
  assert.throws(
    () => analyzeCycloidalDrive({ lobeCount: 1e6, pinCircleRadiusMm: 50, eccentricityMm: 1.5, pinRollerRadiusMm: 4, discThicknessMm: 12, outputTorqueNm: 50 }),
    RangeError,
  );
  assert.throws(() => enumeratePlanetaryToothSolutions({ targetRatio: 4, maxRingTeeth: 1e6 }), RangeError);
  assert.throws(
    () => analyzeRotatingAnnularDisk({ innerRadiusMM: 20, outerRadiusMM: 100, thicknessMM: 20, speedRPM: 6000, densityKgPerM3: 7850, elasticModulusMPa: 207000, profileSampleCount: 1e6 }),
    RangeError,
  );
  assert.throws(
    () => analyzeHoistDrumCapacity({ ropeDiameterMm: 16, drumPitchDiameterMm: 400, drumFaceWidthMm: 600, activeRopeLengthM: 50, leadDistanceMm: 10000, maxLayers: 1e6 }),
    RangeError,
  );
  assert.throws(
    () => computeChatterStabilityLobes({ specificCuttingForceMPa: 800, fluteCount: 4, naturalFrequencyHz: 1800, dampingRatio: 0.03, modalStiffnessNPerM: 2e7, minRpm: 4000, maxRpm: 16000, sampleCount: 1e6 }),
    RangeError,
  );
  assert.throws(() => buildBraggMirrorStack(2.3, 1.46, 1e6, 550), RangeError);
  assert.throws(
    () => sweepThinFilmSpectrum({ incidentIndex: 1.0, substrateIndex: 1.52, layers: [] }, 400, 700, 1e6),
    RangeError,
  );
  assert.throws(
    () => optimizeHeatSinkFinCount(
      { baseWidthMM: 1e6, baseLengthMM: 100, baseThicknessMM: 5, finHeightMM: 30, heatLoadW: 40, ambientTempC: 25, convectionMode: 'natural' },
      { maxFins: 1e6 },
    ),
    RangeError,
  );

  // Analysis prototype lookups
  for (const bad of PROTO_AND_BAD_KEYS) {
    assert.throws(() => getManikinAnthropometry(bad), RangeError);
    assert.throws(
      () => estimateCncCost({ volumeMM3: 10000, bboxMM: [50, 40, 20], material: bad, quantity: 10 }),
      RangeError,
    );
  }
});

test('Package-Wide Automated Boundary Fuzz Sweep across mechanical, manufacturing, multiphysics & structural solvers (< 1s)', () => {
  const t0 = performance.now();

  /** @type {Array<{ name: string; fn: (inp: any) => any; valid: Record<string, any>; allowInfinityKeys?: string[]; protoKeys?: string[] }>} */
  const registry = [
    // Mechanical
    {
      name: 'analyzeHarmonicStrainWaveGear',
      fn: analyzeHarmonicStrainWaveGear,
      valid: { flexsplineToothCount: 200, toothDifference: 2, moduleMm: 0.4, flexsplineWallThicknessMm: 0.6, faceWidthMm: 14, outputTorqueNm: 45, inputSpeedRpm: 2000 },
    },
    {
      name: 'analyzeHydrostaticThrustBearing',
      fn: analyzeHydrostaticThrustBearing,
      valid: { outerRadiusM: 0.06, recessRadiusM: 0.03, filmThicknessM: 25e-6, supplyPressurePa: 4e6, viscosityPaS: 0.032, compensator: 'capillary', pressureRatioBeta: 0.5, speedRpm: 1200 },
      protoKeys: ['compensator'],
    },
    {
      name: 'analyzeMagneticCoupling',
      fn: analyzeMagneticCoupling,
      valid: { polePairs: 6, airGapMeanRadiusM: 0.045, magnetAxialLengthM: 0.05, magnetThicknessM: 0.008, radialAirGapM: 0.003, magnetRemanenceT: 1.25, speedRpm: 1800, shroudMaterial: 'hastelloy-c276' },
      allowInfinityKeys: ['shroudResistivityOhmM'],
      protoKeys: ['shroudMaterial'],
    },
    {
      name: 'analyzeMechanicalFaceSeal',
      fn: analyzeMechanicalFaceSeal,
      valid: { faceOuterDiameterMm: 52, faceInnerDiameterMm: 40, balanceDiameterMm: 44, sealedPressureMpa: 1.5, downstreamPressureMpa: 0.1, speedRpm: 3000 },
    },
    {
      name: 'analyzeBallScrewAxis',
      fn: analyzeBallScrewAxis,
      valid: { screwNominalDiameterMM: 20, leadMM: 5, unsupportedLengthMM: 600, dynamicLoadRatingCaN: 12000, movingMassKg: 40, maxLinearSpeedMMPerSec: 300, endSupport: 'fixed-supported' },
      protoKeys: ['endSupport'],
    },
    {
      name: 'analyzeBoltedJoint',
      fn: analyzeBoltedJoint,
      valid: { thread: 'M10', propertyClass: '8.8', layers: [{ thicknessMM: 12, elasticModulusMPa: 207000 }, { thicknessMM: 12, elasticModulusMPa: 207000 }], externalAxialLoadMaxN: 8000 },
      protoKeys: ['thread', 'propertyClass'],
    },
    {
      name: 'analyzeBandBrakeCapstan',
      fn: analyzeBandBrakeCapstan,
      valid: { drumRadiusM: 0.2, bandWidthM: 0.05, wrapAngleDeg: 240, frictionCoeff: 0.3, slackTensionN: 400 },
    },
    {
      name: 'analyzeFrictionPlateClutch',
      fn: analyzeFrictionPlateClutch,
      valid: { outerRadiusM: 0.12, innerRadiusM: 0.07, frictionCoeff: 0.35, axialClampForceN: 2500 },
    },
    {
      name: 'analyzeCycloidalDrive',
      fn: analyzeCycloidalDrive,
      valid: { lobeCount: 11, pinCircleRadiusMm: 45, eccentricityMm: 1.5, pinRollerRadiusMm: 4, discThicknessMm: 12, outputTorqueNm: 80 },
    },
    {
      name: 'analyzeGearPairAgma',
      fn: analyzeGearPairAgma,
      valid: { normalModuleMM: 3, pinionTeeth: 20, gearTeeth: 60, faceWidthMM: 30, pinionRpm: 1500, transmittedPowerW: 10000, pinionMaterial: 'through-hardened-steel-350hb' },
      protoKeys: ['pinionMaterial'],
    },
    {
      name: 'analyzeBondedElastomerPad',
      fn: analyzeBondedElastomerPad,
      valid: { geometry: { shape: 'circular', diameterMm: 80 }, layerThicknessMm: 40, layerCount: 1, shoreA: 60, staticAxialLoadN: 1500 },
    },
    {
      name: 'analyzeAsmeBoltedFlange',
      fn: analyzeAsmeBoltedFlange,
      valid: { gasket: 'spiral-wound-graphite', gasketInnerDiameterMM: 120, gasketOuterDiameterMM: 150, boltCircleDiameterMM: 190, boltCount: 8, boltNominalDiameterMM: 16, designPressureMPa: 2.5, boltAllowableAmbientMPa: 172 },
      protoKeys: ['gasket'],
    },
    {
      name: 'analyzeJournalBearingHydrodynamic',
      fn: analyzeJournalBearingHydrodynamic,
      valid: { oil: 'ISO-VG-46', journalDiameterMM: 50, bearingLengthMM: 50, radialClearanceMM: 0.04, radialLoadN: 4000, shaftSpeedRPM: 1800 },
      protoKeys: ['oil'],
    },
    {
      name: 'analyzeParallelKeyJoint',
      fn: analyzeParallelKeyJoint,
      valid: { shaftDiameterMM: 40, keyLengthMM: 50, keyYieldMPa: 350, torqueNm: 400 },
    },
    {
      name: 'analyzeActiveMagneticBearing',
      fn: analyzeActiveMagneticBearing,
      valid: { poleFaceAreaMm2: 400, turnsPerPolePair: 120, nominalAirgapMm: 0.5, biasCurrentA: 3.0, controlCurrentA: 0.5 },
    },
    {
      name: 'analyzePlanetaryGearStage',
      fn: analyzePlanetaryGearStage,
      valid: { mode: 'ring-fixed-sun-in', moduleMM: 2, sunTeeth: 20, planetTeeth: 20, ringTeeth: 60, planetCount: 3, inputRpm: 1500 },
    },
    {
      name: 'analyzePowerScrewDrive',
      fn: analyzePowerScrewDrive,
      valid: { threadForm: 'acme', majorDiameterMm: 25, pitchMm: 5, axialLoadN: 5000, threadFrictionCoeff: 0.12 },
      protoKeys: ['threadForm'],
    },
    {
      name: 'analyzeRotatingAnnularDisk',
      fn: analyzeRotatingAnnularDisk,
      valid: { innerRadiusMM: 25, outerRadiusMM: 120, thicknessMM: 20, speedRPM: 8000, densityKgPerM3: 7850, elasticModulusMPa: 207000 },
    },
    {
      name: 'analyzeCantileverSnapFit',
      fn: analyzeCantileverSnapFit,
      valid: { material: 'abs', lengthMM: 20, baseThicknessMM: 2.0, baseWidthMM: 8, undercutMM: 1.5, entryAngleDeg: 30 },
      protoKeys: ['material'],
    },
    {
      name: 'analyzeBellevilleDiscSpring',
      fn: analyzeBellevilleDiscSpring,
      valid: { outerDiameterMM: 40, innerDiameterMM: 20.4, thicknessMM: 2.0, coneHeightMM: 1.1 },
    },
    {
      name: 'evaluateCardanJoint',
      fn: evaluateCardanJoint,
      valid: { jointAngleDeg: 15, inputSpeedRpm: 1200, inputTorqueNm: 150 },
    },
    {
      name: 'analyzeWireRopeHoist',
      fn: analyzeWireRopeHoist,
      valid: { construction: '6x19', ropeDiameterMm: 16, loadMassKg: 4000, sheavePitchDiameterMm: 400, drumPitchDiameterMm: 360, dutyGroup: 'M5' },
      protoKeys: ['construction', 'dutyGroup'],
    },
    {
      name: 'analyzeWormGearDrive',
      fn: analyzeWormGearDrive,
      valid: { axialModuleMM: 4, wormStarts: 2, wheelTeeth: 40, wormPitchDiameterMM: 48, inputPowerKW: 5, wormSpeedRPM: 1450, bronzeMaterial: 'chill-cast-bronze' },
      protoKeys: ['bronzeMaterial'],
    },
    // Manufacturing
    {
      name: 'analyzeLpbfProcessWindow',
      fn: analyzeLpbfProcessWindow,
      valid: { alloy: 'ti6al4v', laserPowerW: 280, scanSpeedMMPerSec: 1200, hatchSpacingMM: 0.12, layerThicknessMM: 0.03 },
      protoKeys: ['alloy'],
    },
    {
      name: 'evaluateWireEdmPass',
      fn: evaluateWireEdmPass,
      valid: { material: 'tool-steel', workpieceThicknessMM: 30, wireDiameterMM: 0.25, profileLengthMM: 120, peakCurrentA: 25, pulseOnUs: 4, pulseOffUs: 12 },
      protoKeys: ['material'],
    },
    {
      name: 'analyzeMillingCuttingPhysics',
      fn: analyzeMillingCuttingPhysics,
      valid: { material: 'steel-1045', toolDiameterMM: 12, fluteCount: 4, toolOverhangMM: 36, axialDepthMM: 6, radialEngagementMM: 3, spindleRpm: 4000, feedPerToothMM: 0.08 },
      protoKeys: ['material'],
    },
    {
      name: 'analyzeSteelHardenabilityGrossmann',
      fn: analyzeSteelHardenabilityGrossmann,
      valid: { carbonPct: 0.4, manganesePct: 0.8, chromiumPct: 1.0, molybdenumPct: 0.2 },
    },
    {
      name: 'analyzeTurningOperation',
      fn: analyzeTurningOperation,
      valid: { material: 'aisi-1045-steel', workpieceDiameterMM: 60, cutLengthMM: 120, cuttingSpeedMPerMin: 200, feedPerRevMM: 0.25, depthOfCutMM: 2.0 },
      protoKeys: ['material'],
    },
    {
      name: 'analyzeUltrasonicHorn',
      fn: analyzeUltrasonicHorn,
      valid: { profile: 'exponential', alloy: 'ti-6al-4v', frequencyHz: 20000, inputDiameterMm: 40, outputDiameterMm: 20 },
      protoKeys: ['alloy'],
    },
    {
      name: 'evaluateUltrasonicNdtProbe',
      fn: evaluateUltrasonicNdtProbe,
      valid: { frequencyMHz: 4, elementDiameterMM: 10, plateThicknessMM: 25, wedgeIncidentAngleDeg: 40, wedgeMaterial: 'acrylic-wedge', testMaterial: 'carbon-steel' },
      protoKeys: ['wedgeMaterial', 'testMaterial'],
    },
    // Multiphysics
    {
      name: 'analyzeBatteryPackThermal',
      fn: analyzeBatteryPackThermal,
      valid: { chemistry: 'nmc811', seriesCount: 216, parallelCount: 2, cellCapacityAh: 50, cellMassKg: 0.85, cellInternalResistanceOhm: 0.0012, cRate: 2.0, coolantInletTempC: 25, coolantMassFlowKgS: 0.35, packThermalResistanceKW: 0.0025, durationS: 1200 },
      protoKeys: ['chemistry'],
    },
    {
      name: 'analyzeCentrifugalPumpSystem',
      fn: analyzeCentrifugalPumpSystem,
      valid: { flowRateM3s: 0.05, speedRpm: 1450, suctionElevationM: 2.0, dischargeElevationM: 22.0, suctionPipe: { lengthM: 6, diameterM: 0.2, minorLossK: 1.5 }, dischargePipe: { lengthM: 80, diameterM: 0.15, minorLossK: 4.5 }, npshRequiredM: 3.5, pumpEfficiency: 0.8, motorEfficiency: 0.94 },
    },
    {
      name: 'analyzeBusbarShortCircuitIec60865',
      fn: analyzeBusbarShortCircuitIec60865,
      valid: { material: 'copper', sectionType: 'rectangular', initialSymmetricalFaultKa: 35, faultDurationS: 0.5, phaseSpacingM: 0.18, supportSpanM: 0.8, rectThicknessMm: 10, rectHeightMm: 100 },
      protoKeys: ['material'],
    },
    {
      name: 'analyzeSolenoidActuator',
      fn: analyzeSolenoidActuator,
      valid: { airGapM: 0.002, poleAreaM2: 4e-4, gapCount: 1, turns: 600, wireDiameterMm: 0.45, meanTurnLengthM: 0.11, bobbinWindowAreaMm2: 180, supplyVoltageV: 12, dutyCycle: 0.5, ambientTempC: 25, coilThermalResistanceKW: 8 },
    },
    {
      name: 'sizeControlValveGas',
      fn: sizeControlValveGas,
      valid: { gas: 'air', inletPressureBarAbs: 6, outletPressureBarAbs: 3, inletTempC: 25, flowRateNm3PerH: 500 },
      protoKeys: ['gas'],
    },
    {
      name: 'analyzeOrificePlateIso5167',
      fn: analyzeOrificePlateIso5167,
      valid: { pipeInnerDiameterMm: 100, orificeBoreDiameterMm: 50, tappingType: 'corner', differentialPressureKpa: 25, upstreamPressureKpa: 300, fluidDensityKgPerM3: 998, dynamicViscosityPaS: 0.001, fluidPhase: 'liquid' },
    },
    {
      name: 'analyzeHeatExchangerLmtd',
      fn: analyzeHeatExchangerLmtd,
      valid: { arrangement: 'counter-flow', hotInletTempC: 90, hotOutletTempC: 60, coldInletTempC: 20, coldOutletTempC: 45, overallUValueWPerM2K: 800, heatDutyW: 25000 },
    },
    {
      name: 'evaluateHeatPipeThermal',
      fn: evaluateHeatPipeThermal,
      valid: { fluid: 'water', operatingTempC: 60, appliedHeatLoadW: 40, outerDiameterMM: 12, wallThicknessMM: 0.8, wallConductivityWPerMK: 390, wickThicknessMM: 0.5, wickType: 'sintered-powder', wickPorosity: 0.5, wickParticleOrWireDiameterMM: 0.1, wickSolidConductivityWPerMK: 390, evaporatorLengthMM: 60, adiabaticLengthMM: 100, condenserLengthMM: 60 },
      protoKeys: ['fluid'],
    },
    {
      name: 'analyzeDuctBranchPressureLoss',
      fn: analyzeDuctBranchPressureLoss,
      valid: { section: { kind: 'rectangular', widthMM: 600, heightMM: 300 }, airflowM3PerSec: 1.2, lengthM: 25, sumLocalLossK: 1.8, roughnessMM: 0.09 },
    },
    {
      name: 'analyzeHydraulicAccumulator',
      fn: analyzeHydraulicAccumulator,
      valid: { minPressureBarAbs: 100, maxPressureBarAbs: 200, requiredOilVolumeL: 4.0 },
    },
    {
      name: 'evaluateInductionMotorSteinmetz',
      fn: evaluateInductionMotorSteinmetz,
      valid: { lineVoltageV: 460, frequencyHz: 60, poles: 4, r1Ohm: 0.641, x1Ohm: 1.106, r2PrimeOhm: 0.332, x2PrimeOhm: 0.464, xmOhm: 26.3, slip: 0.022, rotationalLossW: 1100 },
    },
    {
      name: 'analyzeBusbarAmpacity',
      fn: analyzeBusbarAmpacity,
      valid: { conductor: 'copper-c110', widthMM: 80, thicknessMM: 10, currentA: 1200, ambientTempC: 35 },
      protoKeys: ['conductor'],
    },
    {
      name: 'analyzePiezoelectricStackActuator',
      fn: analyzePiezoelectricStackActuator,
      valid: { layerCount: 100, layerThicknessUm: 100, crossSectionAreaMm2: 100, driveVoltageV: 120, driveFrequencyHz: 100 },
    },
    {
      name: 'analyzeThermalPipeExpansion',
      fn: analyzeThermalPipeExpansion,
      valid: { material: 'a106-grb-carbon-steel', pipeOuterDiameterMM: 168.3, wallThicknessMM: 7.11, straightRunLengthM: 30, installTempC: 20, operatingTempC: 220, loopLegLengthM: 3.5 },
      protoKeys: ['material'],
    },
    {
      name: 'analyzePlateHeatExchanger',
      fn: analyzePlateHeatExchanger,
      valid: {
        plateWidthM: 0.4,
        plateLengthM: 0.9,
        channelSpacingMM: 3.5,
        plateThicknessMM: 0.6,
        plateThermalConductivityWPerMK: 16,
        activePlateCount: 31,
        chevronAngleDeg: 45,
        hotStream: { inletTempC: 85, outletTempC: 55, massFlowKgPerS: 2.0, densityKgPerM3: 980, specificHeatJPerKgK: 4180, viscosityPaS: 0.0004, thermalConductivityWPerMK: 0.66 },
        coldStream: { inletTempC: 20, massFlowKgPerS: 2.2, densityKgPerM3: 998, specificHeatJPerKgK: 4184, viscosityPaS: 0.001, thermalConductivityWPerMK: 0.60 },
      },
      protoKeys: ['chevronAngleDeg'],
    },
    {
      name: 'sizeGasReliefValveApi520',
      fn: sizeGasReliefValveApi520,
      valid: { massFlowKgPerH: 5000, setPressureKPaG: 1000, relievingTempC: 50, molarMassKgPerKmol: 28.97, specificHeatRatioK: 1.4 },
    },
    {
      name: 'analyzeMoistAirState',
      fn: analyzeMoistAirState,
      valid: { dryBulbC: 28, relativeHumidity: 0.6 },
    },
    {
      name: 'evaluateMicrostripLine',
      fn: evaluateMicrostripLine,
      valid: { traceWidthMM: 0.3, substrateHeightMM: 0.18, relativePermittivity: 4.3, frequencyGHz: 2.4 },
    },
    {
      name: 'analyzeMosfetSwitchingThermal',
      fn: analyzeMosfetSwitchingThermal,
      valid: { dcBusVoltageV: 800, rmsSwitchCurrentA: 40, switchingCurrentA: 50, switchingFrequencyKhz: 20, rdsOn25CMOhm: 35, eOnRefMj: 0.4, eOffRefMj: 0.25, refTestVoltageV: 800, refTestCurrentA: 50, rThetaJcCPerW: 0.5, rThetaCsCPerW: 0.2, rThetaSaCPerW: 1.0, ambientTempC: 45 },
    },
    {
      name: 'analyzeHeatSinkFinArray',
      fn: analyzeHeatSinkFinArray,
      valid: { material: 'aluminum-6063', finKind: 'plate', baseWidthMM: 100, baseLengthMM: 100, baseThicknessMM: 5, finHeightMM: 30, finCount: 12, heatLoadW: 40, ambientTempC: 25, convectionMode: 'natural' },
      protoKeys: ['material'],
    },
    {
      name: 'extractTecParameters',
      fn: extractTecParameters,
      valid: { iMaxA: 6, vMaxV: 15.4, deltaTMaxK: 68, qMaxW: 55 },
    },
    // Structural
    {
      name: 'analyzeRandomVibrationMiles',
      fn: analyzeRandomVibrationMiles,
      valid: { naturalFrequencyHz: 150, transmissibilityQ: 10, psdAtFnG2PerHz: 0.05 },
    },
    {
      name: 'analyzeSandwichPanelBending',
      fn: analyzeSandwichPanelBending,
      valid: { spanMM: 600, widthMM: 100, faceThicknessMM: 1.0, coreThicknessMM: 20.0, faceElasticModulusMPa: 65000, faceStrengthMPa: 550, core: 'nomex-honeycomb-48', loading: '3-point', totalLoadN: 2000 },
      protoKeys: ['core'],
    },
    {
      name: 'analyzeColdFormedSteelCSection',
      fn: analyzeColdFormedSteelCSection,
      valid: { depthMm: 200, flangeWidthMm: 50, lipLengthMm: 16, thicknessMm: 1.5, grade: 'grade50' },
      protoKeys: ['grade'],
    },
    {
      name: 'analyzeAiscBoltBearing',
      fn: analyzeAiscBoltBearing,
      valid: { boltDiameterMm: 20, holeDiameterMm: 22, plateThicknessMm: 12, plateFuMpa: 450, edgeDistanceMm: 35, boltSpacingMm: 65, edgeBoltCount: 2, interiorBoltCount: 4, factoredDemandKn: 900 },
    },
    {
      name: 'analyzeStressTensor3D',
      fn: analyzeStressTensor3D,
      valid: { sx: 120, sy: -40, sz: 20, txy: 35, tyz: 10, tzx: -15 },
    },
    {
      name: 'analyzeAluminumColumnAdm',
      fn: analyzeAluminumColumnAdm,
      valid: { alloy: '6061-T6', grossAreaMm2: 1200, radiusOfGyrationMm: 24, unbracedLengthM: 2.4, factoredAxialLoadKn: 120 },
      protoKeys: ['alloy'],
    },
    {
      name: 'computeIso21940PermissibleUnbalance',
      fn: computeIso21940PermissibleUnbalance,
      valid: { grade: 'G2.5', rotorMassKg: 50, serviceSpeedRPM: 3000 },
      protoKeys: ['grade'],
    },
  ];

  // Also check scalar-argument helpers
  assert.throws(() => getHeatPipeFluidProperties('__proto__', 50), RangeError);
  assert.throws(() => evaluateShockSrsPoint({ shape: 'half-sine', peakAccelG: Number.NaN, durationMs: 11 }, 100), RangeError);

  let totalMutationsTested = 0;
  const baselineFailures = [];
  for (const entry of registry) {
    // 1. Valid baseline must succeed with zero NaN fields
    try {
      const baseline = entry.fn(entry.valid);
      assertNoNaNDeep(baseline, `${entry.name}.baseline`);
    } catch (err) {
      baselineFailures.push(`${entry.name}: ${err.message}`);
      continue;
    }

    // 2. Every numeric top-level field mutated to NaN, +Infinity, -Infinity MUST throw
    const allowInf = new Set(entry.allowInfinityKeys ?? []);
    for (const [k, v] of Object.entries(entry.valid)) {
      if (typeof v !== 'number') continue;
      for (const bad of NON_FINITE) {
        if (allowInf.has(k) && bad === Number.POSITIVE_INFINITY) continue;
        totalMutationsTested++;
        assert.throws(
          () => entry.fn({ ...entry.valid, [k]: bad }),
          Error,
          `${entry.name} MUST reject ${k}=${String(bad)}`,
        );
      }
    }

    // 3. Every preset/table lookup key mutated to prototype / nonexistent keys MUST throw cleanly (never TypeError)
    for (const pk of entry.protoKeys ?? []) {
      for (const badKey of PROTO_AND_BAD_KEYS) {
        totalMutationsTested++;
        assert.throws(
          () => entry.fn({ ...entry.valid, [pk]: badKey }),
          (err) => err instanceof Error && !(err instanceof TypeError),
          `${entry.name} MUST reject ${pk}="${badKey}" with non-TypeError`,
        );
      }
    }
  }

  assert.deepEqual(baselineFailures, [], `Baseline failures:\n${baselineFailures.join('\n')}`);
  const elapsedMs = performance.now() - t0;
  assert.ok(totalMutationsTested >= 800, `Expected >= 800 boundary fuzz mutations, ran ${totalMutationsTested}`);
  assert.ok(elapsedMs < 1000, `Boundary fuzz sweep took ${elapsedMs.toFixed(1)} ms (budget < 1000 ms)`);
});
