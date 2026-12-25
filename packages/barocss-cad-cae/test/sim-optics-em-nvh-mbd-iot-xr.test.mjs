import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPTICAL_BK7,
  OPTICAL_SF11,
  fresnelReflectanceUnpolarized,
  traceSpectralDispersion,
  simulateFdtdEmiShielding,
  evaluateHalfWaveDipolePattern,
  solveStructuralModalNvh,
  simulateMbdSpringFriction,
  evaluateDigitalTwinOverlay,
  xrMetersToCadMM,
  computeDualHandSectionPlane,
  measureXrSpatialDistance,
} from '../src/index.ts';

test('#1574 Spectral optics computes Cauchy chromatic dispersion and Fresnel transmittance', () => {
  const bk7 = traceSpectralDispersion(OPTICAL_BK7, 45, 20, [450, 550, 650]);
  const sf11 = traceSpectralDispersion(OPTICAL_SF11, 45, 20, [450, 550, 650]);
  assert.ok(bk7.samples[0].ior > bk7.samples[2].ior, 'blue light must have higher IOR than red');
  assert.ok(sf11.chromaticSpreadMM > bk7.chromaticSpreadMM, 'SF11 flint glass must disperse more than BK7');
  assert.ok(bk7.peakIrradiance > 0.8 && bk7.peakIrradiance < 1.0);
});

test('#1585 FDTD EMI solver computes conductive shielding effectiveness (dB) and half-wave dipole pattern', () => {
  const emi = simulateFdtdEmiShielding({
    gridCells: 80,
    cellSizeMM: 1.0,
    steps: 220,
    shieldStartCell: 40,
    shieldEndCell: 42,
    shieldConductivitySPerM: 500,
    sourceFrequencyGHz: 2.4,
  });
  assert.ok(emi.shieldingEffectivenessDb > 10, `expected >10 dB shielding, got ${emi.shieldingEffectivenessDb}`);
  assert.ok(emi.timeStepPs > 0);

  const pat = evaluateHalfWaveDipolePattern(30);
  const broadside = pat.find(p => p.thetaDeg === 90);
  const endfire = pat.find(p => p.thetaDeg === 0);
  assert.ok(broadside && Math.abs(broadside.gainDbi - 2.15) < 0.05);
  assert.ok(endfire && endfire.normalizedGain === 0);
});

test('#1586 NVH Modal Analysis solves 2-DOF natural frequencies and acoustic sound power level', () => {
  // 2-DOF spring-mass chain: k=1000 N/m, m=1 kg -> eigenvalues k*(3 +- sqrt(5))/2
  const K = [
    [2000, -1000],
    [-1000, 1000],
  ];
  const res = solveStructuralModalNvh(K, [1, 1]);
  assert.equal(res.modes.length, 2);
  const expectedF1 = Math.sqrt(1000 * (3 - Math.sqrt(5)) / 2) / (2 * Math.PI);
  assert.ok(Math.abs(res.fundamentalHz - expectedF1) < 0.05, `expected ~${expectedF1}Hz, got ${res.fundamentalHz}Hz`);
  assert.ok(res.modes[0].soundPowerLevelDb > 40);
});

test('#1593 Multi-Body Dynamics integrates spring-damper-friction system and emits FEA peak load handoff', () => {
  const sim = simulateMbdSpringFriction({
    id: 'cam_follower',
    massKg: 2.0,
    initialPosM: 0.05,
    initialVelMPerS: 0,
    stiffnessNPerM: 400,
    dampingNPerMPerS: 4,
    frictionMu: 0.15,
  }, { durationS: 0.5, dtS: 0.002 });
  assert.ok(sim.samples.length > 10);
  assert.ok(sim.peakDynamicForceN >= 19, `expected >=19N peak force, got ${sim.peakDynamicForceN}`);
  assert.equal(sim.feaLoadCaseHandoff.loadName, 'MBD_PEAK_cam_follower');
  assert.equal(sim.feaLoadCaseHandoff.peakForceN, sim.peakDynamicForceN);
});

test('#1584 Digital Twin IoT binds telemetry to faces, flags anomalies & packs WebGPU Float32 uniforms', () => {
  const overlay = evaluateDigitalTwinOverlay(
    [
      { sensorId: 'T_BEARING', faceTnpId: 'face.bearing', positionMM: [10, 20, 30], unit: 'C', minNormal: 20, maxNormal: 80 },
      { sensorId: 'T_HOUSING', faceTnpId: 'face.housing', positionMM: [0, 0, 5], unit: 'C', minNormal: 20, maxNormal: 60 },
    ],
    [
      { sensorId: 'T_BEARING', value: 92, timestampMs: 1000 },
      { sensorId: 'T_HOUSING', value: 40, timestampMs: 1000 },
    ],
  );
  assert.deepEqual(overlay.alertSensorIds, ['T_BEARING']);
  assert.equal(overlay.gpuUniformData.length, 8);
  assert.equal(overlay.gpuUniformData[3], 1); // clamped heat = 1.0
  assert.ok(Math.abs(overlay.gpuUniformData[7] - 0.5) < 1e-6);
});

test('#1577 WebXR Spatial Review computes 1:1 dual-hand section plane and millimeter spatial distance', () => {
  const left = { positionM: [0, 0, 0], forwardDir: [0, 0, -1], pinchStrength: 1 };
  const right = { positionM: [0.3, 0.4, 0], forwardDir: [0, 0, -1], pinchStrength: 1 };
  const plane = computeDualHandSectionPlane(left, right, 1.0);
  assert.deepEqual(plane.originMM, [150, 200, 0]);
  assert.ok(Math.abs(Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]) - 1) < 1e-6);

  const meas = measureXrSpatialDistance(left, right, 1.0);
  assert.equal(meas.distanceMM, 500); // 0.5 m = 500 mm
});

test('#5184 Digital Twin flags NaN/Infinity telemetry without poisoning GPU uniforms & XR rejects non-positive scaleFactor', () => {
  const overlay = evaluateDigitalTwinOverlay(
    [
      { sensorId: 'S_NAN', faceTnpId: 'face.nan', positionMM: [1, 2, 3], unit: 'C', minNormal: 0, maxNormal: 80 },
      { sensorId: 'S_INF', faceTnpId: 'face.inf', positionMM: [4, 5, 6], unit: 'C', minNormal: 0, maxNormal: 80 },
      { sensorId: 'S_BAD_MAX', faceTnpId: 'face.badmax', positionMM: [7, 8, 9], unit: 'C', minNormal: 0, maxNormal: Number.NaN },
    ],
    [
      { sensorId: 'S_NAN', value: Number.NaN, timestampMs: 1000 },
      { sensorId: 'S_INF', value: Number.POSITIVE_INFINITY, timestampMs: 1000 },
      { sensorId: 'S_BAD_MAX', value: 42, timestampMs: 1000 },
    ],
  );
  assert.deepEqual(overlay.alertSensorIds, ['S_NAN', 'S_INF', 'S_BAD_MAX']);
  for (let i = 0; i < overlay.gpuUniformData.length; i++) {
    assert.ok(Number.isFinite(overlay.gpuUniformData[i]), `gpuUniformData[${i}] must be finite`);
  }
  assert.equal(overlay.gpuUniformData[3], 1);
  assert.equal(overlay.gpuUniformData[7], 1);
  assert.equal(overlay.gpuUniformData[11], 1);

  for (const badScale of [-2.0, 0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => xrMetersToCadMM([0, 1.2, -0.5], badScale), RangeError);
  }
  assert.throws(() => xrMetersToCadMM([Number.NaN, 0, 0], 1.0), RangeError);
  assert.deepEqual(xrMetersToCadMM([0, 1.2, -0.5], 2.0), [0, 600, -250]);
});

test('#5181 Spectral optics enforces energy conservation, TIR guard, exact two-face polarized transmittance & input validation', () => {
  // Reject invalid incident angles (>= 90, < 0, NaN), non-positive thickness, negative/NaN wavelengths
  for (const badAngle of [90, 100, -5, Number.NaN]) {
    assert.throws(() => traceSpectralDispersion(OPTICAL_BK7, badAngle, 10, [550]), RangeError);
  }
  assert.throws(() => traceSpectralDispersion(OPTICAL_BK7, 30, 0, [550]), RangeError);
  assert.throws(() => traceSpectralDispersion(OPTICAL_BK7, 30, 10, [-500]), RangeError);
  assert.throws(() => traceSpectralDispersion(OPTICAL_BK7, 30, 10, [Number.NaN]), RangeError);
  assert.throws(() => fresnelReflectanceUnpolarized(-0.1, 1.0, 1.5), RangeError);

  // TIR case: ior = 0.66 at 60 deg -> R = 1, T = 0, finite sensorHitXMM = 0 (no tan(90 deg) blowup)
  const tir = traceSpectralDispersion({ name: 'AirGap', cauchyA: 0.66, cauchyB: 0 }, 60, 10, [550]);
  assert.equal(tir.samples[0].fresnelReflectance, 1);
  assert.equal(tir.samples[0].transmittedIrradiance, 0);
  assert.equal(tir.samples[0].sensorHitXMM, 0);
  assert.equal(tir.chromaticSpreadMM, 0);

  // Exact critical-angle ULP boundary: sin(30 deg) = 0.49999999999999994 with n = 0.5 must still trigger TIR guard
  const crit = traceSpectralDispersion({ name: 'CriticalBoundary', cauchyA: 0.5, cauchyB: 0 }, 30, 10, [550]);
  assert.equal(crit.samples[0].fresnelReflectance, 1);
  assert.equal(crit.samples[0].transmittedIrradiance, 0);
  assert.equal(crit.samples[0].sensorHitXMM, 0);
  assert.equal(crit.chromaticSpreadMM, 0);
  assert.equal(fresnelReflectanceUnpolarized(Math.cos(Math.PI / 6), 1.0, 0.5), 1);

  // Oblique two-face polarized transmittance on OPTICAL_SF11 at 60 deg:
  // T = 0.5 * ((1 - R_s)^2 + (1 - R_p)^2) differs from (1 - R)^2 by ~2.3%
  const sf11 = traceSpectralDispersion(OPTICAL_SF11, 60, 10, [550]);
  const n = sf11.samples[0].ior;
  const cosI = Math.cos(Math.PI / 3);
  const cosT = Math.sqrt(1 - (Math.sin(Math.PI / 3) / n) ** 2);
  const rs = ((cosI - n * cosT) / (cosI + n * cosT)) ** 2;
  const rp = ((cosT - n * cosI) / (cosT + n * cosI)) ** 2;
  const expectedT = 0.5 * ((1 - rs) ** 2 + (1 - rp) ** 2);
  assert.ok(
    Math.abs(sf11.samples[0].transmittedIrradiance - expectedT) < 1e-4,
    `expected exact polarized two-face T=${expectedT.toFixed(5)}, got ${sf11.samples[0].transmittedIrradiance}`,
  );
});

test('#5181 NVH modal solver rejects asymmetric/ragged/NaN matrices and MBD includes viscous damper reaction force', () => {
  // Asymmetric K must throw RangeError
  assert.throws(
    () => solveStructuralModalNvh([[2000, 5000], [-1000, 2000]], [1, 1]),
    RangeError,
  );
  // Ragged rows, NaN K, non-positive / NaN mass, invalid radiation options must throw RangeError
  assert.throws(() => solveStructuralModalNvh([[2000], [-1000, 2000]], [1, 1]), RangeError);
  assert.throws(() => solveStructuralModalNvh([[Number.NaN, 0], [0, 1000]], [1, 1]), RangeError);
  assert.throws(() => solveStructuralModalNvh([[1000, 0], [0, 1000]], [1, 0]), RangeError);
  assert.throws(() => solveStructuralModalNvh([[1000, 0], [0, 1000]], [1, Number.NaN]), RangeError);
  assert.throws(
    () => solveStructuralModalNvh([[1000, 0], [0, 1000]], [1, 1], { radiatingAreaM2: -1 }),
    RangeError,
  );

  // Pure hydraulic damper: mass=10 kg, v0=5 m/s, k=0, c=500 N/(m/s), mu=0 -> exact 2500 N initial wall reaction
  const shock = simulateMbdSpringFriction({
    id: 'shock',
    massKg: 10,
    initialPosM: 0,
    initialVelMPerS: 5,
    stiffnessNPerM: 0,
    dampingNPerMPerS: 500,
    frictionMu: 0,
  });
  assert.equal(shock.peakDynamicForceN, 2500);
  assert.equal(shock.feaLoadCaseHandoff.peakForceN, 2500);
  assert.equal(shock.feaLoadCaseHandoff.occurredAtTimeS, 0);
});

test('#5180 FDTD EMI shielding gives exact 0 dB for vacuum (Mur ABC + matched probe) and pads near-boundary shields', () => {
  // Vacuum (sigma = 0) must report exact 0.00 dB for both short and long runs
  for (const steps of [45, 500]) {
    const vac = simulateFdtdEmiShielding({
      gridCells: 60,
      cellSizeMM: 1.0,
      steps,
      shieldStartCell: 25,
      shieldEndCell: 28,
      shieldConductivitySPerM: 0,
      sourceFrequencyGHz: 5.0,
    });
    assert.equal(vac.shieldingEffectivenessDb, 0, `vacuum at steps=${steps} must be 0 dB`);
    assert.equal(vac.peakIncidentFieldVPerM, vac.peakTransmittedFieldVPerM);
  }

  // Near-boundary aluminum shield (cells 47..48 of 50) must pad grid so probeOut is behind shield
  const nearBoundary = simulateFdtdEmiShielding({
    gridCells: 50,
    cellSizeMM: 0.5,
    steps: 300,
    shieldStartCell: 47,
    shieldEndCell: 48,
    shieldConductivitySPerM: 3.5e7,
    sourceFrequencyGHz: 10.0,
  });
  const spacious = simulateFdtdEmiShielding({
    gridCells: 100,
    cellSizeMM: 0.5,
    steps: 300,
    shieldStartCell: 47,
    shieldEndCell: 48,
    shieldConductivitySPerM: 3.5e7,
    sourceFrequencyGHz: 10.0,
  });
  assert.ok(
    nearBoundary.shieldingEffectivenessDb > 200,
    `expected >200 dB for Al wall, got ${nearBoundary.shieldingEffectivenessDb} dB`,
  );
  assert.ok(
    Math.abs(nearBoundary.shieldingEffectivenessDb - spacious.shieldingEffectivenessDb) < 1.0,
    `near-boundary (${nearBoundary.shieldingEffectivenessDb} dB) must match spacious (${spacious.shieldingEffectivenessDb} dB)`,
  );
});
