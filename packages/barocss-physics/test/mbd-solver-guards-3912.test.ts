import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCamMotionLaw,
  sampleCamProfileMeters,
  simulateHarmonicOscillatorRk4,
  simulateCamFollowerMbd,
  type MbdCamFollowerInput,
  type MbdCamLaw,
  type MbdCamSegment,
} from '../src/engineering.js';

const BASE_SEGMENTS: readonly MbdCamSegment[] = [
  { angleDeg: 90, toLiftMM: 10, law: 'polynomial-345' },
  { angleDeg: 30, toLiftMM: 10 },
  { angleDeg: 90, toLiftMM: 0, law: 'polynomial-345' },
  { angleDeg: 150, toLiftMM: 0 },
];

const BASE_CAM_INPUT: MbdCamFollowerInput = {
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
  segments: BASE_SEGMENTS,
  outputSamples: 72,
  substepsPerSample: 16,
  revolutions: 2,
};

test('#3912 evaluateCamMotionLaw rejects non-finite uRaw and unsupported laws while preserving finite clamping', () => {
  for (const badU of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => evaluateCamMotionLaw(badU), RangeError);
    assert.throws(() => evaluateCamMotionLaw(badU, 'harmonic'), RangeError);
  }
  assert.throws(
    () => evaluateCamMotionLaw(0.5, 'unknown-law' as unknown as MbdCamLaw),
    RangeError,
  );

  // Finite out-of-range u still clamps cleanly to [0, 1].
  const [fLow, fpLow] = evaluateCamMotionLaw(-0.25, 'polynomial-345');
  const [fHigh, fpHigh] = evaluateCamMotionLaw(1.25, 'polynomial-345');
  assert.equal(fLow, 0);
  assert.equal(fpLow, 0);
  assert.equal(fHigh, 1);
  assert.equal(fpHigh, 0);
});

test('#3912 sampleCamProfileMeters rejects empty segments, non-finite angles, and malformed compiled segments', () => {
  assert.throws(() => sampleCamProfileMeters([], 0), RangeError);

  const validCompiled = [
    { startRad: 0, endRad: Math.PI, spanRad: Math.PI, fromM: 0, toM: 0.01, law: 'harmonic' as const },
    { startRad: Math.PI, endRad: 2 * Math.PI, spanRad: Math.PI, fromM: 0.01, toM: 0, law: 'harmonic' as const },
  ];
  for (const badTheta of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => sampleCamProfileMeters(validCompiled, badTheta), RangeError);
  }
  assert.throws(
    () => sampleCamProfileMeters(
      [{ startRad: 0, endRad: 0, spanRad: 0, fromM: 0, toM: 0.01, law: 'harmonic' }],
      0,
    ),
    RangeError,
  );

  // Valid negative & wrapped angles return finite exact lift.
  const [lift, dLift, ddLift] = sampleCamProfileMeters(validCompiled, -Math.PI / 2);
  assert.ok(Number.isFinite(lift) && Math.abs(lift - 0.005) < 1e-6);
  assert.ok(Number.isFinite(dLift) && Number.isFinite(ddLift));
});

test('#3912 simulateHarmonicOscillatorRk4 blocks dtS<=0, non-finite inputs, negative damping, and step explosion', () => {
  const validBase = {
    massKg: 0.5,
    stiffnessNPerM: 500,
    initialDisplacementM: 0.02,
    initialVelocityMPerS: 0,
    dampingNsPerM: 0.5,
    durationS: 0.1,
    dtS: 1e-3,
  };

  const badCases = [
    { ...validBase, dtS: 0 },
    { ...validBase, dtS: -1 },
    { ...validBase, dtS: -1e-4 },
    { ...validBase, dtS: Number.NaN },
    { ...validBase, dtS: Number.POSITIVE_INFINITY },
    { ...validBase, durationS: 0 },
    { ...validBase, durationS: -0.5 },
    { ...validBase, durationS: Number.NaN },
    { ...validBase, durationS: Number.POSITIVE_INFINITY },
    { ...validBase, massKg: 0 },
    { ...validBase, massKg: Number.POSITIVE_INFINITY },
    { ...validBase, stiffnessNPerM: 0 },
    { ...validBase, stiffnessNPerM: Number.POSITIVE_INFINITY },
    { ...validBase, dampingNsPerM: -0.1 },
    { ...validBase, dampingNsPerM: Number.NaN },
    { ...validBase, dampingNsPerM: Number.POSITIVE_INFINITY },
    { ...validBase, initialDisplacementM: Number.NaN },
    { ...validBase, initialDisplacementM: Number.POSITIVE_INFINITY },
    { ...validBase, initialVelocityMPerS: Number.NaN },
    { ...validBase, initialVelocityMPerS: Number.NEGATIVE_INFINITY },
    // Step explosion: 1e6 / 1e-3 = 1e9 > MAX_RK4_STEPS
    { ...validBase, durationS: 1e6, dtS: 1e-3 },
    // #4510: RK4 explicit stability limit exceeded (omega_n * dt >> 2*sqrt(2))
    { massKg: 0.001, stiffnessNPerM: 1e8, dampingNsPerM: 0, initialDisplacementM: 0.1, initialVelocityMPerS: 0, durationS: 2, dtS: 0.1 },
    // #4510: Overdamped stiff system exceeding negative real-axis stability bound (|lambda|*dt > 2.785)
    { massKg: 0.001, stiffnessNPerM: 100, dampingNsPerM: 100, initialDisplacementM: 0.1, initialVelocityMPerS: 0, durationS: 1, dtS: 0.1 },
  ];

  for (const bad of badCases) {
    assert.throws(() => simulateHarmonicOscillatorRk4(bad), RangeError);
  }

  // Valid undamped run preserves energy & matches analytical cosine within 1e-5.
  const omega = Math.sqrt(validBase.stiffnessNPerM / validBase.massKg);
  const res = simulateHarmonicOscillatorRk4({ ...validBase, dampingNsPerM: 0, dtS: 1e-4 });
  assert.equal(res.steps, 1000);
  assert.ok(Math.abs(res.finalDisplacementM - validBase.initialDisplacementM * Math.cos(omega * validBase.durationS)) < 1e-5);
  assert.ok(res.maxEnergyDriftPct < 0.001);
});

test('#3912 simulateCamFollowerMbd blocks Infinity/NaN loops, empty samples crash, bad hertzStiffness, and invalid geometry', () => {
  const badCases: readonly MbdCamFollowerInput[] = [
    // Loop / sample-count DoS & empty-samples TypeError triggers
    { ...BASE_CAM_INPUT, outputSamples: Number.NaN },
    { ...BASE_CAM_INPUT, outputSamples: Number.POSITIVE_INFINITY },
    { ...BASE_CAM_INPUT, outputSamples: 0 },
    { ...BASE_CAM_INPUT, outputSamples: -36 },
    { ...BASE_CAM_INPUT, outputSamples: 36.5 },
    { ...BASE_CAM_INPUT, substepsPerSample: Number.NaN },
    { ...BASE_CAM_INPUT, substepsPerSample: Number.POSITIVE_INFINITY },
    { ...BASE_CAM_INPUT, substepsPerSample: 0 },
    { ...BASE_CAM_INPUT, substepsPerSample: 4.5 },
    { ...BASE_CAM_INPUT, revolutions: Number.NaN },
    { ...BASE_CAM_INPUT, revolutions: Number.POSITIVE_INFINITY },
    { ...BASE_CAM_INPUT, revolutions: 0 },
    { ...BASE_CAM_INPUT, revolutions: 1.5 },
    // Substep explosion > 10_000_000
    { ...BASE_CAM_INPUT, outputSamples: 10000, substepsPerSample: 1000, revolutions: 2 },
    // Hertzian stiffness <= 0 / non-finite (previously Math.pow(neg, 2/3) = NaN)
    { ...BASE_CAM_INPUT, hertzStiffnessNPerM15: 0 },
    { ...BASE_CAM_INPUT, hertzStiffnessNPerM15: -1e8 },
    { ...BASE_CAM_INPUT, hertzStiffnessNPerM15: Number.NaN },
    { ...BASE_CAM_INPUT, hertzStiffnessNPerM15: Number.POSITIVE_INFINITY },
    // Non-finite or invalid core physical parameters
    { ...BASE_CAM_INPUT, baseRadiusMM: 0 },
    { ...BASE_CAM_INPUT, baseRadiusMM: Number.POSITIVE_INFINITY },
    { ...BASE_CAM_INPUT, rpm: 0 },
    { ...BASE_CAM_INPUT, rpm: Number.POSITIVE_INFINITY },
    { ...BASE_CAM_INPUT, rpm: 1e308 },
    { ...BASE_CAM_INPUT, followerMassKg: 0 },
    { ...BASE_CAM_INPUT, followerMassKg: Number.POSITIVE_INFINITY },
    { ...BASE_CAM_INPUT, springStiffnessNPerM: -1 },
    { ...BASE_CAM_INPUT, springStiffnessNPerM: Number.POSITIVE_INFINITY },
    { ...BASE_CAM_INPUT, springPreloadN: -1 },
    { ...BASE_CAM_INPUT, springPreloadN: Number.POSITIVE_INFINITY },
    { ...BASE_CAM_INPUT, dampingNsPerM: -0.5 },
    { ...BASE_CAM_INPUT, dampingNsPerM: Number.NaN },
    { ...BASE_CAM_INPUT, contactDampingNsPerM: -1 },
    { ...BASE_CAM_INPUT, contactDampingNsPerM: Number.POSITIVE_INFINITY },
    { ...BASE_CAM_INPUT, frictionCoeff: -0.01 },
    { ...BASE_CAM_INPUT, frictionCoeff: Number.NaN },
    { ...BASE_CAM_INPUT, rollerRadiusMM: -2 },
    { ...BASE_CAM_INPUT, rollerRadiusMM: Number.POSITIVE_INFINITY },
    { ...BASE_CAM_INPUT, offsetMM: Number.NaN },
    { ...BASE_CAM_INPUT, offsetMM: 30 }, // equals baseRadiusMM + rollerRadiusMM
    { ...BASE_CAM_INPUT, offsetMM: -31 },
    { ...BASE_CAM_INPUT, gravityMPerS2: Number.NaN },
    { ...BASE_CAM_INPUT, gravityMPerS2: Number.POSITIVE_INFINITY },
    // Segment validation
    { ...BASE_CAM_INPUT, segments: [] },
    {
      ...BASE_CAM_INPUT,
      segments: [
        { angleDeg: 180, toLiftMM: Number.NaN, law: 'harmonic' },
        { angleDeg: 180, toLiftMM: 0, law: 'harmonic' },
      ],
    },
    {
      ...BASE_CAM_INPUT,
      segments: [
        { angleDeg: 180, toLiftMM: Number.POSITIVE_INFINITY, law: 'harmonic' },
        { angleDeg: 180, toLiftMM: 0, law: 'harmonic' },
      ],
    },
    {
      ...BASE_CAM_INPUT,
      segments: [
        { angleDeg: 180, toLiftMM: 5, law: 'bogus' as unknown as MbdCamLaw },
        { angleDeg: 180, toLiftMM: 0 },
      ],
    },
  ];

  for (const bad of badCases) {
    assert.throws(() => simulateCamFollowerMbd(bad), RangeError);
  }

  // Valid edge boundary: zero spring stiffness/preload, zero gravity, flat-faced follower (rollerRadiusMM = 0).
  const zeroBoundary = simulateCamFollowerMbd({
    ...BASE_CAM_INPUT,
    rollerRadiusMM: 0,
    springStiffnessNPerM: 0,
    springPreloadN: 0,
    gravityMPerS2: 0,
    dampingNsPerM: 0,
    contactDampingNsPerM: 0,
    frictionCoeff: 0,
  });
  assert.equal(zeroBoundary.samples.length, 72);
  assert.ok(Number.isFinite(zeroBoundary.maxContactForceN));
  assert.ok(Number.isFinite(zeroBoundary.energyBalanceErrorPct));
  assert.ok(Number.isFinite(zeroBoundary.peakFeaLoadCase.peakContactForceN));
});
