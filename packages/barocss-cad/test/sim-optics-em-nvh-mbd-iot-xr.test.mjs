import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPTICAL_BK7,
  OPTICAL_SF11,
  traceSpectralDispersion,
  simulateFdtdEmiShielding,
  evaluateHalfWaveDipolePattern,
  solveStructuralModalNvh,
  simulateMbdSpringFriction,
  evaluateDigitalTwinOverlay,
  computeDualHandSectionPlane,
  measureXrSpatialDistance,
} from '../dist/index.js';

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
