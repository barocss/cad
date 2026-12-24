import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeBondedElastomerPad,
  analyzeExpansionChamberMuffler,
  analyzeFiniteWingAero,
  analyzeFrictionPlateClutch,
  analyzeGasSpringCurve,
  analyzeHelmholtzResonator,
  analyzeHoistDrumCapacity,
  analyzeIso6358PneumaticFlow,
  analyzeMosfetSwitchingThermal,
  analyzeOrificePlateIso5167,
  analyzePneumaticTankBlowdown,
  analyzeQuarterWaveStub,
  analyzeSteelWebCripplingAisc,
  analyzeSupersonicObliqueShock,
  analyzeUltrasonicHorn,
  analyzeVortexSheddingViv,
  analyzeWireRopeHoist,
  beamSectionHollowTube,
  clipElementsByStoreyElevation,
  computePrandtlMeyerAngleDeg,
  detectBimMepClashes,
  evaluateThetaBetaM,
  generateNaca4Airfoil,
  shoreAToElastomerModuli,
  sizeControlValveGas,
  sizeControlValveLiquid,
  solvePrandtlMeyerExpansion,
  solveSpaceFrame3D,
} from '../src/index.ts';

const NON_FINITE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

test('#3932: acoustic-muffler rejects OOM harmonicCount, non-finite/out-of-domain scalars, invalid endCondition, and bad evalFrequenciesHz', () => {
  const baseQw = {
    stubLengthM: 0.4,
    stubDiameterM: 0.04,
    mainDuctDiameterM: 0.05,
    speedOfSoundMs: 344,
  };

  for (const badCount of [...NON_FINITE, 0, -1, 1.5, 1001, 1e9]) {
    assert.throws(
      () => analyzeQuarterWaveStub({ ...baseQw, harmonicCount: badCount }),
      RangeError,
      `harmonicCount=${badCount} must throw RangeError`,
    );
  }

  // Valid lower & upper boundary harmonicCount values succeed
  const qwMin = analyzeQuarterWaveStub({ ...baseQw, harmonicCount: 1 });
  assert.equal(qwMin.harmonicFrequenciesHz.length, 1);
  const qwMax = analyzeQuarterWaveStub({ ...baseQw, harmonicCount: 1000 });
  assert.equal(qwMax.harmonicFrequenciesHz.length, 1000);
  assert.ok(Number.isFinite(qwMax.harmonicFrequenciesHz[999]));

  const baseHr = {
    cavityVolumeM3: 0.002,
    neckDiameterM: 0.03,
    neckLengthM: 0.08,
    mainDuctDiameterM: 0.05,
    speedOfSoundMs: 343.2,
  };

  for (const bad of [...NON_FINITE, 0, -1.2]) {
    assert.throws(() => analyzeHelmholtzResonator({ ...baseHr, cavityVolumeM3: bad }), RangeError);
    assert.throws(() => analyzeHelmholtzResonator({ ...baseHr, neckDiameterM: bad }), RangeError);
    assert.throws(() => analyzeHelmholtzResonator({ ...baseHr, mainDuctDiameterM: bad }), RangeError);
    assert.throws(() => analyzeHelmholtzResonator({ ...baseHr, speedOfSoundMs: bad }), RangeError);
    assert.throws(() => analyzeHelmholtzResonator({ ...baseHr, gasDensityKgM3: bad }), RangeError);
    assert.throws(() => analyzeHelmholtzResonator({ ...baseHr, neckDampingRatio: bad }), RangeError);
  }
  for (const bad of [...NON_FINITE, -0.01]) {
    assert.throws(() => analyzeHelmholtzResonator({ ...baseHr, neckLengthM: bad }), RangeError);
  }
  for (const badTemp of [...NON_FINITE, -273.15, -300]) {
    assert.throws(
      () => analyzeHelmholtzResonator({ ...baseHr, speedOfSoundMs: undefined, gasTempC: badTemp }),
      RangeError,
    );
  }
  assert.throws(
    () => analyzeHelmholtzResonator({ ...baseHr, endCondition: /** @type {any} */ ('invalid-flange') }),
    RangeError,
  );

  for (const badFreqs of [[100, Number.NaN], [Number.POSITIVE_INFINITY], [0], [-50]]) {
    assert.throws(() => analyzeHelmholtzResonator({ ...baseHr, evalFrequenciesHz: badFreqs }), RangeError);
    assert.throws(() => analyzeQuarterWaveStub({ ...baseQw, evalFrequenciesHz: badFreqs }), RangeError);
    assert.throws(
      () =>
        analyzeExpansionChamberMuffler({
          pipeDiameterM: 0.05,
          chamberDiameterM: 0.15,
          chamberLengthM: 0.5,
          evalFrequenciesHz: badFreqs,
        }),
      RangeError,
    );
  }

  for (const bad of [...NON_FINITE, 0, -0.1]) {
    assert.throws(
      () =>
        analyzeExpansionChamberMuffler({
          pipeDiameterM: bad,
          chamberDiameterM: 0.15,
          chamberLengthM: 0.5,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        analyzeExpansionChamberMuffler({
          pipeDiameterM: 0.05,
          chamberDiameterM: bad,
          chamberLengthM: 0.5,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        analyzeExpansionChamberMuffler({
          pipeDiameterM: 0.05,
          chamberDiameterM: 0.15,
          chamberLengthM: bad,
        }),
      RangeError,
    );
  }
  assert.throws(
    () =>
      analyzeExpansionChamberMuffler({
        pipeDiameterM: 0.15,
        chamberDiameterM: 0.15,
        chamberLengthM: 0.5,
      }),
    RangeError,
  );

  // Overflow/underflow-safe diameter ratio squaring
  const tinyExp = analyzeExpansionChamberMuffler({
    pipeDiameterM: 1e-160,
    chamberDiameterM: 3e-160,
    chamberLengthM: 0.5,
    speedOfSoundMs: 343.2,
  });
  assert.ok(Math.abs(tinyExp.areaExpansionRatio - 9) < 1e-12);
});

test('#3932: aero-airfoil-drag bounds panelCountPerSide in [10, 2000], validates boundaryLayerRegime, and throws RangeError', () => {
  for (const badPanels of [...NON_FINITE, 1e12, 2001, 9, 0, -5, 10.5]) {
    assert.throws(
      () => generateNaca4Airfoil({ code: '2412', panelCountPerSide: badPanels }),
      RangeError,
      `panelCountPerSide=${badPanels} must throw RangeError`,
    );
  }

  // Exact lower & upper valid bounds succeed
  const low = generateNaca4Airfoil({ code: '0012', panelCountPerSide: 10 });
  assert.equal(low.closedContour.length, 20);
  const high = generateNaca4Airfoil({ code: '0012', panelCountPerSide: 2000 });
  assert.equal(high.closedContour.length, 4000);

  // Degenerate NACA codes & non-finite AoA / invalid boundaryLayerRegime throw RangeError
  for (const badCode of ['0000', '2012', '0045']) {
    assert.throws(() => generateNaca4Airfoil({ code: badCode }), RangeError);
  }
  const baseWing = {
    nacaCode: '2412',
    spanM: 4,
    meanChordM: 0.4,
    angleOfAttackDeg: 4,
    airspeedMPerSec: 25,
  };
  for (const badAoa of NON_FINITE) {
    assert.throws(() => analyzeFiniteWingAero({ ...baseWing, angleOfAttackDeg: badAoa }), RangeError);
  }
  assert.throws(
    () =>
      analyzeFiniteWingAero({
        ...baseWing,
        boundaryLayerRegime: /** @type {any} */ ('transitional'),
      }),
    RangeError,
  );
});

test('#3932: aerospace-supersonic-oblique-shock caps Prandtl-Meyer at M=1e6, guards evaluateThetaBetaM, and handles extreme Mach', () => {
  // Exact #3932 vacuum-limit repro: nu(1e6, 1.4) ~ 130.453985 < 130.454076 < nu_max(1.4) ~ 130.45407645
  assert.throws(
    () => solvePrandtlMeyerExpansion(1.0, 130.454076, 1.4),
    (err) => err instanceof RangeError && /vacuum limit/.test(err.message),
  );
  assert.throws(
    () => solvePrandtlMeyerExpansion(1e6, 0.001, 1.4),
    RangeError,
  );
  const zeroAtCap = solvePrandtlMeyerExpansion(1e6, 0, 1.4);
  assert.equal(zeroAtCap.downstreamMach, 1e6);

  for (const bad of NON_FINITE) {
    assert.throws(() => solvePrandtlMeyerExpansion(bad, 10, 1.4), RangeError);
    assert.throws(() => computePrandtlMeyerAngleDeg(bad, 1.4), RangeError);
    assert.throws(() => evaluateThetaBetaM(bad, Math.PI / 4, 1.4), RangeError);
    assert.throws(() => evaluateThetaBetaM(2.0, bad, 1.4), RangeError);
    assert.throws(() => evaluateThetaBetaM(2.0, Math.PI / 4, bad), RangeError);
  }
  assert.throws(() => evaluateThetaBetaM(1.0, Math.PI / 4, 1.4), RangeError);
  assert.throws(() => evaluateThetaBetaM(2.0, 0, 1.4), RangeError);
  assert.throws(() => evaluateThetaBetaM(2.0, Math.PI / 2 + 0.01, 1.4), RangeError);
  assert.throws(() => evaluateThetaBetaM(2.0, Math.PI / 4, 1.0), RangeError);

  // Exact normal shock beta = pi/2 gives theta = 0; extreme hypersonic M = 1e200 avoids M^2 overflow
  assert.equal(evaluateThetaBetaM(2.5, Math.PI / 2, 1.4), 0);
  const hypersonicTheta = evaluateThetaBetaM(1e200, Math.PI / 4, 1.4);
  assert.ok(Number.isFinite(hypersonicTheta) && Math.abs(hypersonicTheta - Math.atan(1 / 1.4)) < 1e-12);

  // Near-sonic upstreamMach (where muRad + 1e-7 > pi/2 - 1e-7) cleanly returns detached shock with finite fields
  const nearSonic = analyzeSupersonicObliqueShock({
    upstreamMach: 1 + 1e-15,
    deflectionAngleDeg: 5,
    gamma: 1.4,
  });
  assert.equal(nearSonic.isShockDetached, true);
  assert.ok(Number.isFinite(nearSonic.maxDeflectionAngleDeg) && nearSonic.maxDeflectionAngleDeg >= 0);

  // Valid oblique shock remains physically accurate
  const attached = analyzeSupersonicObliqueShock({
    upstreamMach: 2.5,
    deflectionAngleDeg: 15,
    gamma: 1.4,
  });
  assert.equal(attached.isShockDetached, false);
  assert.ok(
    attached.downstreamMach !== null
      && Number.isFinite(attached.downstreamMach)
      && attached.downstreamMach > 1,
  );
  assert.ok(
    attached.totalPressureRecoveryP02OverP01 !== null
      && attached.totalPressureRecoveryP02OverP01 > 0
      && attached.totalPressureRecoveryP02OverP01 < 1,
  );
});

test('#3932: pneumatic-gas-spring sibling guards integrationSteps, sampleIntervals, and non-finite inputs', () => {
  const baseBlowdown = {
    tankVolumeM3: 0.05,
    initialPressurePa: 700_000,
    finalPressurePa: 150_000,
    sonicConductanceM3sPa: 2e-8,
    criticalPressureRatio: 0.35,
  };
  for (const badSteps of [...NON_FINITE, 0, 39, 10_001, 100.5]) {
    assert.throws(
      () => analyzePneumaticTankBlowdown({ ...baseBlowdown, integrationSteps: badSteps }),
      RangeError,
      `integrationSteps=${badSteps} must throw RangeError`,
    );
  }
  for (const bad of NON_FINITE) {
    assert.throws(() => analyzePneumaticTankBlowdown({ ...baseBlowdown, tankVolumeM3: bad }), RangeError);
    assert.throws(() => analyzePneumaticTankBlowdown({ ...baseBlowdown, initialPressurePa: bad }), RangeError);
    assert.throws(() => analyzePneumaticTankBlowdown({ ...baseBlowdown, initialTempC: bad }), RangeError);
    assert.throws(
      () =>
        analyzeIso6358PneumaticFlow({
          upstreamPressurePa: bad,
          downstreamPressurePa: 100_000,
          sonicConductanceM3sPa: 2e-8,
          criticalPressureRatio: 0.35,
        }),
      RangeError,
    );
  }

  const baseSpring = {
    rodDiameterMm: 10,
    strokeMm: 200,
    deadGasVolumeCm3: 62.832,
    chargePressureBarAbs: 50,
  };
  for (const badIntervals of [...NON_FINITE, 0, 1, 5001, 10.5]) {
    assert.throws(
      () => analyzeGasSpringCurve({ ...baseSpring, sampleIntervals: badIntervals }),
      RangeError,
      `sampleIntervals=${badIntervals} must throw RangeError`,
    );
  }
  for (const bad of [...NON_FINITE, -1]) {
    assert.throws(() => analyzeGasSpringCurve({ ...baseSpring, sealFrictionN: bad }), RangeError);
  }
  assert.throws(() => analyzeGasSpringCurve({ ...baseSpring, operatingTempC: -300 }), RangeError);
  assert.throws(() => analyzeGasSpringCurve({ ...baseSpring, polytropicIndex: Number.NaN }), RangeError);
});

test('#5294: multiphysics domain guards reject negative/out-of-domain inputs and prevent negative SF / negative R_SA / hypersonic silent pass', () => {
  // 1. Wire-rope hoist: negative load, negative g+aLift, invalid partsOfLine rejected; fatigue SF clamped >= 0
  const baseHoist = {
    ropeDiameterMm: 12,
    construction: '6x19',
    loadMassKg: 500,
    sheavePitchDiameterMm: 300,
    drumPitchDiameterMm: 300,
  };
  assert.throws(() => analyzeWireRopeHoist({ ...baseHoist, loadMassKg: -50 }));
  assert.throws(() => analyzeWireRopeHoist({ ...baseHoist, liftAccelerationMs2: -20 }), RangeError);
  assert.throws(() => analyzeWireRopeHoist({ ...baseHoist, partsOfLine: 0 }), RangeError);
  assert.throws(() => analyzeWireRopeHoist({ ...baseHoist, suspendedRopeMassKg: -5 }), RangeError);
  assert.throws(() => analyzeWireRopeHoist({ ...baseHoist, wireGradeMpa: -100 }), RangeError);
  assert.throws(() => analyzeWireRopeHoist({ ...baseHoist, hookSpeedMs: -1 }), RangeError);
  // Tiny sheave where bending load exceeds breaking strength: fatigueAdjustedSafetyFactor must be 0 (never negative) and overallPass false
  const extremeBend = analyzeWireRopeHoist({ ...baseHoist, loadMassKg: 1, sheavePitchDiameterMm: 10, drumPitchDiameterMm: 10 });
  assert.equal(extremeBend.fatigueAdjustedSafetyFactor, 0);
  assert.equal(extremeBend.overallPass, false);
  assert.throws(() => analyzeHoistDrumCapacity({
    ropeDiameterMm: 12, drumPitchDiameterMm: 300, drumFaceWidthMm: 400, activeRopeLengthM: -10, leadDistanceMm: 5000,
  }), RangeError);
  assert.throws(() => analyzeHoistDrumCapacity({
    ropeDiameterMm: 12, drumPitchDiameterMm: 300, drumFaceWidthMm: 400, activeRopeLengthM: 20, leadDistanceMm: 5000, groovePitchFactor: 0.5,
  }), RangeError);

  // 2. 3D Space Frame & Web Crippling: negative wall thickness & non-positive beam inertia rejected
  assert.throws(() => beamSectionHollowTube(50, -10));
  assert.throws(() => solveSpaceFrame3D({
    nodes: [
      { id: 'n1', position: [0, 0, 0], support: { tx: true, ty: true, tz: true, rx: true, ry: true, rz: true } },
      { id: 'n2', position: [1000, 0, 0], forceN: [0, -1000, 0] },
    ],
    members: [{
      id: 'm1', startNode: 'n1', endNode: 'n2',
      section: { areaMM2: 100, iyMM4: -50, izMM4: 100, torsionJMM4: 100 },
      material: { youngsModulusMPa: 200_000 },
    }],
  }), RangeError);
  assert.throws(() => analyzeSteelWebCripplingAisc({
    sectionDepthMm: 300, webThicknessMm: -10, flangeThicknessMm: 15, filletDistanceKMm: 25,
    bearingLengthLbMm: 100, distanceFromMemberEndMm: 500, factoredLoadKn: 200, webYieldStrengthMpa: 345,
  }), RangeError);

  // 3. ISO 5167 Orifice & ANSI/ISA-75.01 Control Valve: negative bore/dp and reverse pressure P1 < P2 rejected
  assert.throws(() => analyzeOrificePlateIso5167({
    pipeInnerDiameterMm: 100, orificeBoreDiameterMm: -10, tappingType: 'flange',
    differentialPressureKpa: -50, upstreamPressureKpa: 500, fluidDensityKgPerM3: 1000,
    dynamicViscosityPaS: 1e-3, fluidPhase: 'liquid',
  }), RangeError);
  assert.throws(() => sizeControlValveLiquid({
    flowRateLpm: 100, inletPressureBarAbs: 2, outletPressureBarAbs: 10,
  }));
  assert.throws(() => sizeControlValveGas({
    gas: 'air', flowRateNm3PerH: 100, inletPressureBarAbs: 2, outletPressureBarAbs: 10,
  }));

  // 4. Power Semiconductor Thermal: infeasible heatsink R_th,SA < 0 clamped to 0 with diagnostic
  const runaway = analyzeMosfetSwitchingThermal({
    dcBusVoltageV: 800, rmsSwitchCurrentA: 120, switchingCurrentA: 120, switchingFrequencyKhz: 50,
    rdsOn25CMOhm: 40, eOnRefMj: 2.0, eOffRefMj: 1.5, refTestVoltageV: 800, refTestCurrentA: 60,
    rThetaJcCPerW: 0.4, rThetaCsCPerW: 0.3, rThetaSaCPerW: 1.0, ambientTempC: 45, maxJunctionTempC: 175,
  });
  assert.equal(runaway.maxAllowableHeatsinkRThetaSaCPerW, 0);
  assert.equal(runaway.heatsinkCoolingFeasible, false);
  assert.ok(typeof runaway.coolingDiagnostic === 'string' && runaway.coolingDiagnostic.length > 0);
  assert.throws(() => analyzeMosfetSwitchingThermal({
    dcBusVoltageV: 800, rmsSwitchCurrentA: 10, switchingCurrentA: 10, switchingFrequencyKhz: 20,
    rdsOn25CMOhm: 40, eOnRefMj: 1, eOffRefMj: 1, refTestVoltageV: 800, refTestCurrentA: 20,
    rThetaJcCPerW: 0.3, rThetaCsCPerW: 0.2, rThetaSaCPerW: 0.5, ambientTempC: 200, maxJunctionTempC: 175,
  }), RangeError);

  // 5. Elastomer Mount, Cone Clutch, VIV, Ultrasonic Horn domain guards
  assert.throws(() => shoreAToElastomerModuli(550), RangeError);
  assert.throws(() => analyzeBondedElastomerPad({
    geometry: { shape: 'circular', diameterMm: 50 }, layerThicknessMm: -10, shoreA: 550,
  }), RangeError);
  assert.throws(() => analyzeFrictionPlateClutch({
    outerRadiusM: 0.12, innerRadiusM: 0.08, frictionCoeff: -0.3, semiConeAngleDeg: 900, axialClampForceN: 1000,
  }));
  assert.throws(() => analyzeFrictionPlateClutch({
    outerRadiusM: 0.12, innerRadiusM: 0.08, frictionCoeff: 0.3, semiConeAngleDeg: 15, axialClampForceN: 1000, frictionSurfaceCount: 0,
  }), RangeError);
  assert.throws(() => analyzeVortexSheddingViv({
    diameterM: 0.05, exposedLengthM: 1.0, naturalFrequencyHz: -10, structuralMassPerLengthKgM: 5,
    dampingRatio: -10, flowVelocityMs: -50, fluidDensityKgM3: 1000,
  }), RangeError);
  assert.throws(() => analyzeUltrasonicHorn({
    profile: 'stepped', frequencyHz: 20000, inputDiameterMm: 40, outputDiameterMm: 20, inputAmplitudeUm: -15,
  }), RangeError);

  // 6. Aero Wing: Mach 5.9 hypersonic airspeed reports Mach, invalidates incompressible model, and emits warning
  const hypersonicWing = analyzeFiniteWingAero({
    nacaCode: '2412', spanM: 10, meanChordM: 1.2, angleOfAttackDeg: 4, airspeedMPerSec: 2010,
  });
  assert.ok(hypersonicWing.machNumber > 5.8 && hypersonicWing.machNumber < 6.0);
  assert.equal(hypersonicWing.compressibilityRegime, 'transonic-or-supersonic');
  assert.equal(hypersonicWing.incompressibleModelValid, false);
  assert.ok(hypersonicWing.warnings.length > 0 && /Mach/i.test(hypersonicWing.warnings[0]));

  // 7. BIM Clash: inverted storey slice Z Min > Z Max and negative minPenetrationMM throw RangeError
  const sampleBim = [{
    globalId: 'g1', ifcClass: 'IfcBeam', discipline: 'structural', storeyName: 'L1',
    worldMinMM: [0, 0, 0], worldMaxMM: [1000, 200, 300],
  }];
  assert.throws(() => clipElementsByStoreyElevation(sampleBim, 5000, -10), RangeError);
  assert.throws(() => detectBimMepClashes(sampleBim, -5), RangeError);
});
