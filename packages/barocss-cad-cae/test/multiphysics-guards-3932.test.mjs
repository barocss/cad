import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeExpansionChamberMuffler,
  analyzeFiniteWingAero,
  analyzeGasSpringCurve,
  analyzeHelmholtzResonator,
  analyzeIso6358PneumaticFlow,
  analyzePneumaticTankBlowdown,
  analyzeQuarterWaveStub,
  analyzeSupersonicObliqueShock,
  computePrandtlMeyerAngleDeg,
  evaluateThetaBetaM,
  generateNaca4Airfoil,
  solvePrandtlMeyerExpansion,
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
