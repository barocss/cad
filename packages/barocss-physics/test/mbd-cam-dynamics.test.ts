import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCamMotionLaw,
  simulateHarmonicOscillatorRk4,
  simulateCamFollowerMbd,
  type MbdCamLaw,
  type MbdCamSegment,
} from '../src/engineering.js';

const VALVETRAIN_SEGMENTS: readonly MbdCamSegment[] = [
  { angleDeg: 90, toLiftMM: 10, law: 'polynomial-345' },
  { angleDeg: 30, toLiftMM: 10 }, // upper dwell
  { angleDeg: 90, toLiftMM: 0, law: 'polynomial-345' },
  { angleDeg: 150, toLiftMM: 0 }, // base dwell
];

test('evaluateCamMotionLaw satisfies exact boundary values across all four cam laws', () => {
  const laws: readonly MbdCamLaw[] = ['harmonic', 'cycloidal', 'polynomial-345', 'modified-trapezoid'];
  for (const law of laws) {
    const [f0, fp0] = evaluateCamMotionLaw(0, law);
    const [fMid, fpMid] = evaluateCamMotionLaw(0.5, law);
    const [f1, fp1] = evaluateCamMotionLaw(1, law);
    assert.ok(Math.abs(f0) < 1e-6, `${law} f(0)=0`);
    assert.ok(Math.abs(fMid - 0.5) < 1e-3, `${law} f(0.5)=0.5`);
    assert.ok(Math.abs(f1 - 1) < 1e-6, `${law} f(1)=1`);
    assert.ok(Math.abs(fp0) < 1e-5 && Math.abs(fp1) < 1e-5, `${law} zero end velocity`);
    assert.ok(fpMid > 1.2, `${law} positive mid-stroke velocity`);
  }
});

test('RK4 harmonic oscillator preserves mechanical energy within 0.001%', () => {
  const res = simulateHarmonicOscillatorRk4({
    massKg: 0.25,
    stiffnessNPerM: 2500,
    initialDisplacementM: 0.01,
    initialVelocityMPerS: 0,
    dampingNsPerM: 0,
    durationS: 0.5,
    dtS: 1e-4,
  });
  assert.ok(res.initialEnergyJ > 0.1);
  assert.ok(res.maxEnergyDriftPct < 0.001, `energy drift ${res.maxEnergyDriftPct}%`);
});

test('cam-follower valvetrain MBD matches closed-form analytical contact force within 2%, conserves energy, and exports FEA peak load case', () => {
  const res = simulateCamFollowerMbd({
    baseRadiusMM: 22,
    rollerRadiusMM: 8,
    offsetMM: 0,
    rpm: 1800,
    followerMassKg: 0.14,
    springStiffnessNPerM: 32000,
    springPreloadN: 240,
    dampingNsPerM: 1.5,
    hertzStiffnessNPerM15: 1.2e9,
    contactDampingNsPerM: 55,
    frictionCoeff: 0.04,
    gravityMPerS2: 9.81,
    segments: VALVETRAIN_SEGMENTS,
    outputSamples: 180,
    substepsPerSample: 32,
    revolutions: 2,
  });

  assert.equal(res.samples.length, 180);
  assert.equal(res.jumpOccurred, false, 'clean tracking without valve float at 1800 RPM');
  assert.ok(res.maxLiftMM >= 9.99 && res.maxLiftMM <= 10.01);
  assert.ok(
    res.analyticalForceRmsErrorPct < 2.0,
    `expected Hertz contact force RMS error < 2%, got ${res.analyticalForceRmsErrorPct}%`,
  );
  assert.ok(
    res.energyBalanceErrorPct < 1.0,
    `expected energy balance drift < 1%, got ${res.energyBalanceErrorPct}%`,
  );
  assert.ok(res.maxContactForceN > 500, 'peak contact force reflects spring + inertia');
  assert.ok(res.maxCamTorqueNm > 0.5, 'positive drive torque during rise stroke');

  // Verify Peak-Load -> FEA boundary-load case export
  const fea = res.peakFeaLoadCase;
  assert.equal(fea.loadCaseId, 'mbd-peak-1800rpm');
  assert.equal(fea.jumpDetected, false);
  assert.equal(fea.boundaryLoads.length, 4);
  const normalLoad = fea.boundaryLoads.find(l => l.kind === 'contact-normal');
  const frictionLoad = fea.boundaryLoads.find(l => l.kind === 'contact-friction');
  const springLoad = fea.boundaryLoads.find(l => l.kind === 'spring-seat');
  const torqueLoad = fea.boundaryLoads.find(l => l.kind === 'shaft-torque');
  assert.ok(normalLoad && normalLoad.magnitude === fea.peakContactForceN);
  assert.ok(frictionLoad && frictionLoad.magnitude === fea.peakFrictionForceN);
  assert.ok(springLoad && springLoad.magnitude === fea.peakSpringForceN);
  assert.ok(torqueLoad && torqueLoad.magnitude === fea.peakCamTorqueNm);
});

test('cam-follower valvetrain MBD detects overspeed valve float (follower jump separation) at 5200 RPM', () => {
  const res = simulateCamFollowerMbd({
    baseRadiusMM: 22,
    rollerRadiusMM: 8,
    rpm: 5200,
    followerMassKg: 0.18,
    springStiffnessNPerM: 22000,
    springPreloadN: 120,
    dampingNsPerM: 1.0,
    hertzStiffnessNPerM15: 9e8,
    contactDampingNsPerM: 40,
    frictionCoeff: 0.04,
    segments: VALVETRAIN_SEGMENTS,
    outputSamples: 180,
    substepsPerSample: 32,
    revolutions: 2,
  });

  assert.equal(res.jumpOccurred, true, 'overspeed inertial force exceeds spring return -> follower jump');
  assert.ok(res.maxJumpSeparationMM > 0.2, `expected visible jump > 0.2mm, got ${res.maxJumpSeparationMM}mm`);
  assert.equal(res.peakFeaLoadCase.jumpDetected, true);
});

test('#5205: simulateCamFollowerMbd enforces 360-deg lift periodicity, computes exact offset cam-roller contact point, clamps return spring & balances Hertzian energy', () => {
  // 1. Non-periodic 360-deg cam profile (ends at 12 mm instead of returning to 0 mm) must throw RangeError
  assert.throws(
    () => simulateCamFollowerMbd({
      baseRadiusMM: 30,
      rollerRadiusMM: 10,
      rpm: 600,
      followerMassKg: 0.2,
      springStiffnessNPerM: 20000,
      springPreloadN: 100,
      segments: [
        { angleDeg: 180, toLiftMM: 12, law: 'cycloidal' },
        { angleDeg: 180, toLiftMM: 12, law: 'polynomial-345' },
      ],
    }),
    /periodic/i,
  );

  // 2. Offset cam-follower (Rb=30, Rr=10, e=20, pure dwell at lift=0) -> exact contact point [15.000, 25.981, 0]
  const offsetDwell = simulateCamFollowerMbd({
    baseRadiusMM: 30,
    rollerRadiusMM: 10,
    offsetMM: 20,
    rpm: 300,
    followerMassKg: 0.2,
    springStiffnessNPerM: 20000,
    springPreloadN: 100,
    hertzStiffnessNPerM15: 1e10,
    segments: [{ angleDeg: 360, toLiftMM: 0, law: 'polynomial-345' }],
    outputSamples: 72,
    substepsPerSample: 16,
    revolutions: 1,
  });
  const normalLoad = offsetDwell.peakFeaLoadCase.boundaryLoads.find(l => l.kind === 'contact-normal');
  assert.ok(normalLoad);
  assert.ok(
    Math.abs(normalLoad.applicationPointMM[0] - 15.0) < 0.05 &&
    Math.abs(normalLoad.applicationPointMM[1] - 25.981) < 0.05,
    `expected offset contact point ~[15.000, 25.981, 0], got [${normalLoad.applicationPointMM.join(', ')}]`,
  );
  // Clamped compression return spring must never go negative across all samples
  for (const s of offsetDwell.samples) {
    assert.ok(s.springForceN >= 0, `springForceN must be >= 0, got ${s.springForceN}`);
  }
  assert.ok(offsetDwell.energyBalanceErrorPct < 1.0);
});

test('adversarial MBD hardening: exact RK4 complex stability indentation guard (zeta=0.5/1.0) & stiff jump re-impact energy balance', () => {
  // 1. Underdamped indentation (zeta=0.5, r_max~2.622 < 2.785): dt=2.75/omegaN previously blew up by 2,422x!
  const m = 1.0;
  const k = 10_000;
  const omegaN = Math.sqrt(k / m);
  assert.throws(
    () => simulateHarmonicOscillatorRk4({
      massKg: m,
      stiffnessNPerM: k,
      dampingNsPerM: 2 * 0.5 * omegaN * m,
      initialDisplacementM: 1.0,
      durationS: 1.0,
      dtS: 2.75 / omegaN,
    }),
    RangeError,
  );
  // Critically-damped Jordan block transient (zeta=1.0, dt=2.75/omegaN) previously amplified energy by 4.39x!
  assert.throws(
    () => simulateHarmonicOscillatorRk4({
      massKg: m,
      stiffnessNPerM: k,
      dampingNsPerM: 2 * 1.0 * omegaN * m,
      initialDisplacementM: 1.0,
      durationS: 1.0,
      dtS: 2.75 / omegaN,
    }),
    RangeError,
  );
  // Safely inside exact RK4 stability boundary decays monotonically with zero energy blow-up
  const stableDamped = simulateHarmonicOscillatorRk4({
    massKg: m,
    stiffnessNPerM: k,
    dampingNsPerM: 2 * 0.5 * omegaN * m,
    initialDisplacementM: 1.0,
    durationS: 0.5,
    dtS: 1.5 / omegaN,
  });
  assert.ok(stableDamped.finalEnergyJ < stableDamped.initialEnergyJ * 1e-6);

  // 2. Stiff Hertzian cam-follower jump & violent re-impact maintains finite state & bounded 4-stage work-energy balance
  const stiffReimpact = simulateCamFollowerMbd({
    baseRadiusMM: 22,
    rollerRadiusMM: 8,
    rpm: 3000,
    followerMassKg: 0.14,
    springStiffnessNPerM: 10_000,
    springPreloadN: 50,
    dampingNsPerM: 1.5,
    hertzStiffnessNPerM15: 5e9,
    contactDampingNsPerM: 500,
    frictionCoeff: 0.04,
    gravityMPerS2: 9.81,
    segments: VALVETRAIN_SEGMENTS,
  });
  assert.equal(stiffReimpact.jumpOccurred, true);
  assert.ok(stiffReimpact.maxJumpSeparationMM > 1.0);
  assert.ok(stiffReimpact.energyBalanceErrorPct < 1.2, `expected tight energy balance < 1.2%, got ${stiffReimpact.energyBalanceErrorPct}%`);
  assert.equal(stiffReimpact.samples.every(s => Number.isFinite(s.contactForceN) && Number.isFinite(s.followerLiftMM)), true);
});
