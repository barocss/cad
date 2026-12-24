import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeCopvFilamentWinding,
  analyzeVortexSheddingViv,
  solveFourBarKinematics,
} from '../src/index.ts';

test('#5242 (1/2): COPV Clairaut polar-boss aperture clearance flags helical paths bridging across open boss hole', () => {
  // r0 = 120 mm on R = 180 mm => geodesicDomeAngleDeg = 41.81 deg; helicalAngleDeg = 15 deg => r_min = 46.59 mm < 120 mm
  const bridged = analyzeCopvFilamentWinding({
    innerRadiusMm: 180,
    cylinderLengthMm: 900,
    polarBossRadiusMm: 120,
    operatingPressureMpa: 70,
    helicalAngleDeg: 15,
  });
  assert.ok(Math.abs(bridged.geodesicTurnaroundRadiusMm - 180 * Math.sin((15 * Math.PI) / 180)) < 1e-9);
  assert.equal(bridged.clairautBossClearanceValid, false);

  // Default geodesic angle (alpha === asin(r0/R)) and super-geodesic angle (alpha > asin(r0/R)) both clear the boss opening
  const geodesic = analyzeCopvFilamentWinding({
    innerRadiusMm: 180,
    cylinderLengthMm: 900,
    polarBossRadiusMm: 45,
    operatingPressureMpa: 70,
  });
  assert.ok(Math.abs(geodesic.geodesicTurnaroundRadiusMm - 45) < 1e-9);
  assert.equal(geodesic.clairautBossClearanceValid, true);

  const superGeodesic = analyzeCopvFilamentWinding({
    innerRadiusMm: 180,
    cylinderLengthMm: 900,
    polarBossRadiusMm: 45,
    operatingPressureMpa: 70,
    helicalAngleDeg: 54.735610317245346,
  });
  assert.ok(superGeodesic.geodesicTurnaroundRadiusMm > 45);
  assert.equal(superGeodesic.clairautBossClearanceValid, true);
});

test('#5242 (2/2): super-resonant VIV (f_s/f_n > 1.25) eliminates lockInStatus safe vs asmeFrequencySafe false contradiction', () => {
  // U_r = 11.0, f_s/f_n = 2.20 (above primary U_r <= 10 window)
  const highUr = analyzeVortexSheddingViv({
    diameterM: 0.025,
    exposedLengthM: 0.3,
    naturalFrequencyHz: 100,
    structuralMassPerLengthKgM: 1.5,
    dampingRatio: 0.002,
    flowVelocityMs: 27.5,
    fluidDensityKgM3: 998.2,
  });
  assert.ok(highUr.frequencyRatioFsOverFn > 2.0);
  assert.equal(highUr.asmeFrequencySafe, false);
  assert.equal(highUr.lockInStatus, 'crossflow-lockin-risk');

  // High Scruton damping (Sc > 16) at super-resonant f_s/f_n = 1.40 also traverses fundamental cross-flow resonance
  const highScSuper = analyzeVortexSheddingViv({
    diameterM: 1.0,
    exposedLengthM: 25,
    naturalFrequencyHz: 3.5,
    structuralMassPerLengthKgM: 350,
    dampingRatio: 0.008,
    flowVelocityMs: 24.5, // f_s = 4.9 Hz => f_s/f_n = 1.40
    fluidDensityKgM3: 1.225,
  });
  assert.ok(highScSuper.scrutonNumber > 16);
  assert.equal(highScSuper.asmeFrequencySafe, false);
  assert.equal(highScSuper.lockInStatus, 'crossflow-lockin-risk');

  // Verify lockInStatus === 'safe' <=> asmeFrequencySafe === true across full velocity & damping sweep
  for (const zeta of [0.0005, 0.003, 0.015]) {
    for (let u = 1; u <= 30; u += 2) {
      const r = analyzeVortexSheddingViv({
        diameterM: 0.05,
        exposedLengthM: 1.0,
        naturalFrequencyHz: 40,
        structuralMassPerLengthKgM: 8.0,
        dampingRatio: zeta,
        flowVelocityMs: u,
        fluidDensityKgM3: 50,
      });
      assert.equal(r.lockInStatus === 'safe', r.asmeFrequencySafe);
    }
  }

  // Verify full-window assembled non-Grashof triple-rocker crossing +-180 deg unwraps cleanly (~31.44 deg, not 359.91 deg)
  const tripleRocker = solveFourBarKinematics({
    groundL1MM: 100,
    crankL2MM: 35,
    couplerL3MM: 28,
    rockerL4MM: 92,
    crankAnglesDeg: Array.from({ length: 71 }, (_, i) => -35 + i),
    circuit: 'open',
  });
  assert.equal(tripleRocker.poses.every(p => p.assembled), true);
  assert.ok(Math.abs(tripleRocker.rockerSweepDeg - 31.44) < 0.05);
});
