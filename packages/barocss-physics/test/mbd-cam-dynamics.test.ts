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

test('#4419 implicit TR-BDF2 harmonic oscillator: 2nd-order accuracy, L-stability on k=1e8 N/m stiff springs, auto-selection & fail-fast guards', () => {
  // 1. Undamped well-resolved accuracy & 4th-order energy preservation
  const omega = Math.sqrt(2500 / 0.25);
  const resolved = simulateHarmonicOscillatorRk4({
    massKg: 0.25,
    stiffnessNPerM: 2500,
    initialDisplacementM: 0.01,
    initialVelocityMPerS: 0,
    dampingNsPerM: 0,
    durationS: 0.5,
    dtS: 1e-4,
    integrator: 'implicit-trbdf2',
  });
  assert.equal(resolved.integratorUsed, 'implicit-trbdf2');
  assert.ok(resolved.maxEnergyDriftPct < 0.001, `expected TR-BDF2 energy drift < 0.001%, got ${resolved.maxEnergyDriftPct}%`);
  assert.ok(
    Math.abs(resolved.finalDisplacementM - 0.01 * Math.cos(omega * 0.5)) < 1e-4,
    `expected analytical cosine match, got ${resolved.finalDisplacementM}`,
  );

  // 2. Non-stiff 'auto' stays on fast explicit RK4
  const autoMild = simulateHarmonicOscillatorRk4({
    massKg: 0.25,
    stiffnessNPerM: 2500,
    initialDisplacementM: 0.01,
    durationS: 0.1,
    dtS: 1e-4,
    integrator: 'auto',
  });
  assert.equal(autoMild.integratorUsed, 'rk4');

  // 3. Ultra-stiff undamped spring (k=1e8 N/m, m=1e-3 kg, dt=1e-3 s -> omega*dt=316.2 >> 2.828):
  //    explicit RK4 refuses, while implicit-trbdf2 and auto stay strictly bounded with 0 NaNs
  const stiffInput = {
    massKg: 1e-3,
    stiffnessNPerM: 1e8,
    initialDisplacementM: 0.01,
    initialVelocityMPerS: 0,
    dampingNsPerM: 0,
    durationS: 0.2,
    dtS: 1e-3,
  };
  assert.throws(() => simulateHarmonicOscillatorRk4(stiffInput), RangeError);
  for (const mode of ['implicit-trbdf2', 'auto'] as const) {
    const res = simulateHarmonicOscillatorRk4({ ...stiffInput, integrator: mode });
    assert.equal(res.integratorUsed, 'implicit-trbdf2');
    assert.ok(Number.isFinite(res.finalDisplacementM) && Number.isFinite(res.finalVelocityMPerS));
    assert.ok(res.finalEnergyJ <= res.initialEnergyJ * (1 + 1e-12), `A-stability violated: ${res.finalEnergyJ} > ${res.initialEnergyJ}`);
  }

  // 4. Ultra-stiff overdamped spring (|lambda|*dt ~ 1e5): L-stability damps stiff mode cleanly with zero blow-up
  const overdamped = simulateHarmonicOscillatorRk4({
    massKg: 1e-3,
    stiffnessNPerM: 1e6,
    dampingNsPerM: 1e4,
    initialDisplacementM: 0.05,
    durationS: 0.5,
    dtS: 1e-2,
    integrator: 'auto',
  });
  assert.equal(overdamped.integratorUsed, 'implicit-trbdf2');
  assert.ok(Number.isFinite(overdamped.finalDisplacementM));
  assert.ok(overdamped.finalEnergyJ < overdamped.initialEnergyJ * 1e-6);

  // 5. Invalid integrator & Jacobian overflow / negative mass fail fast
  assert.throws(
    () => simulateHarmonicOscillatorRk4({ ...stiffInput, integrator: 'euler' as unknown as 'rk4' }),
    RangeError,
  );
  assert.throws(
    () => simulateHarmonicOscillatorRk4({ ...stiffInput, massKg: -0.1, integrator: 'implicit-trbdf2' }),
    RangeError,
  );
  assert.throws(
    () => simulateHarmonicOscillatorRk4({
      massKg: 1e-200,
      stiffnessNPerM: 1e308,
      initialDisplacementM: 0.01,
      durationS: 0.1,
      dtS: 1e-3,
      integrator: 'implicit-trbdf2',
    }),
    RangeError,
  );
});

test('#4419 implicit TR-BDF2 cam-follower MBD: ultra-light m=1e-6 kg, ultra-stiff k=1e6..1e8 N/m, RK4 parity, jump re-impact & determinism', () => {
  // 1. Standard valvetrain parity between RK4 and implicit-trbdf2
  const stdInput = {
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
  };
  const stdRk4 = simulateCamFollowerMbd({ ...stdInput, integrator: 'rk4' });
  const stdImp = simulateCamFollowerMbd({ ...stdInput, integrator: 'implicit-trbdf2' });
  assert.equal(stdRk4.integratorUsed, 'rk4');
  assert.equal(stdImp.integratorUsed, 'implicit-trbdf2');
  const peakRelDiff = Math.abs(stdImp.maxContactForceN - stdRk4.maxContactForceN) / stdRk4.maxContactForceN;
  assert.ok(peakRelDiff < 0.005, `expected RK4 vs TR-BDF2 peak contact parity < 0.5%, got ${(peakRelDiff * 100).toFixed(3)}%`);
  assert.ok(stdImp.analyticalForceRmsErrorPct < 2.0, `RMS error ${stdImp.analyticalForceRmsErrorPct}%`);
  assert.ok(stdImp.energyBalanceErrorPct < 1.0, `energy drift ${stdImp.energyBalanceErrorPct}%`);

  // 2. #4277 killer ultra-light stiff follower (m=1e-6 kg) where explicit RK4 throws RangeError:
  //    auto & implicit-trbdf2 both converge cleanly with 0 NaNs & accurate contact force
  const ultraLightInput = {
    baseRadiusMM: 25,
    rpm: 3000,
    followerMassKg: 1e-6,
    springStiffnessNPerM: 15000,
    springPreloadN: 40,
    segments: [
      { angleDeg: 90, toLiftMM: 10, law: 'cycloidal' as const },
      { angleDeg: 60 },
      { angleDeg: 90, toLiftMM: 0, law: 'cycloidal' as const },
      { angleDeg: 120 },
    ],
  };
  assert.throws(() => simulateCamFollowerMbd(ultraLightInput), RangeError);
  const ultraLightAuto = simulateCamFollowerMbd({ ...ultraLightInput, integrator: 'auto' });
  assert.equal(ultraLightAuto.integratorUsed, 'implicit-trbdf2');
  assert.equal(ultraLightAuto.samples.every(s => Number.isFinite(s.contactForceN) && Number.isFinite(s.followerLiftMM)), true);
  assert.ok(ultraLightAuto.analyticalForceRmsErrorPct < 2.0, `ultra-light RMS error ${ultraLightAuto.analyticalForceRmsErrorPct}%`);
  assert.ok(ultraLightAuto.energyBalanceErrorPct < 1.0, `ultra-light energy drift ${ultraLightAuto.energyBalanceErrorPct}%`);
  // Quasi-static peak contact force at 10 mm lift: F_pre (40 N) + k (15000 * 0.01 = 150 N) = 190 N
  assert.ok(
    Math.abs(ultraLightAuto.maxContactForceN - 190) < 10,
    `expected ultra-light peak contact force ~190 N, got ${ultraLightAuto.maxContactForceN} N`,
  );

  // 3. Ultra-stiff return springs k=1e6 N/m and k=1e8 N/m with stiff Hertzian contact K_h=1e11 N/m^1.5 (m=1e-4 kg):
  //    explicit RK4 refuses (> 500k auto-substep cap), while TR-BDF2 converges accurately in milliseconds
  //    and matches the exact nonlinear series Hertz-spring equilibrium K_h * delta^(3/2) = F_pre + k*(s_max - delta) within 0.5%!
  const solveSeriesPeakForce = (kS: number, kH: number, fPre: number, sMax: number): number => {
    let d = Math.pow((fPre + kS * sMax) / kH, 2 / 3);
    for (let i = 0; i < 20; i++) {
      const f = kH * Math.pow(d, 1.5) - (fPre + kS * (sMax - d));
      const df = 1.5 * kH * Math.sqrt(d) + kS;
      d -= f / df;
    }
    return fPre + kS * (sMax - d);
  };
  for (const [kSpring, massKg] of [
    [1e6, 1e-4],
    [1e8, 1e-4],
  ] as const) {
    const kHertz = 1e11;
    const fPre = 240;
    const stiffCam = {
      baseRadiusMM: 22,
      rollerRadiusMM: 8,
      rpm: 300,
      followerMassKg: massKg,
      springStiffnessNPerM: kSpring,
      springPreloadN: fPre,
      dampingNsPerM: 2.0,
      hertzStiffnessNPerM15: kHertz,
      contactDampingNsPerM: 250,
      frictionCoeff: 0.04,
      gravityMPerS2: 9.81,
      segments: VALVETRAIN_SEGMENTS,
      outputSamples: 180,
      substepsPerSample: 16,
      revolutions: 2,
    };
    assert.throws(() => simulateCamFollowerMbd(stiffCam), RangeError);
    const res = simulateCamFollowerMbd({ ...stiffCam, integrator: 'auto' });
    assert.equal(res.integratorUsed, 'implicit-trbdf2');
    assert.equal(res.samples.every(s => Number.isFinite(s.contactForceN) && Number.isFinite(s.followerLiftMM)), true);
    const exactSeriesPeakN = solveSeriesPeakForce(kSpring, kHertz, fPre, 0.01);
    const relErrPct = (Math.abs(res.maxContactForceN - exactSeriesPeakN) / exactSeriesPeakN) * 100;
    assert.ok(
      relErrPct < 0.5,
      `k=${kSpring}: expected peak force within 0.5% of exact Hertz-spring equilibrium ${exactSeriesPeakN.toFixed(1)} N, got ${res.maxContactForceN} N (err=${relErrPct.toFixed(3)}%)`,
    );
    assert.ok(res.energyBalanceErrorPct < 1.0, `k=${kSpring}: energy balance drift ${res.energyBalanceErrorPct}%`);
  }

  // 4. Stiff jump & violent re-impact under TR-BDF2 + bit-exact determinism
  const jumpInput = {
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
    integrator: 'implicit-trbdf2' as const,
  };
  const jumpA = simulateCamFollowerMbd(jumpInput);
  const jumpB = simulateCamFollowerMbd(jumpInput);
  assert.deepEqual(jumpA, jumpB, 'implicit TR-BDF2 must be bit-exact deterministic');
  assert.equal(jumpA.jumpOccurred, true);
  assert.ok(jumpA.maxJumpSeparationMM > 1.0);
  assert.ok(jumpA.energyBalanceErrorPct < 1.5, `jump re-impact TR-BDF2 energy drift ${jumpA.energyBalanceErrorPct}%`);
  assert.equal(jumpA.samples.every(s => Number.isFinite(s.contactForceN) && Number.isFinite(s.followerLiftMM)), true);

  // 5. Invalid integrator refusal
  assert.throws(
    () => simulateCamFollowerMbd({ ...stdInput, integrator: 'bogus' as unknown as 'rk4' }),
    RangeError,
  );
});
