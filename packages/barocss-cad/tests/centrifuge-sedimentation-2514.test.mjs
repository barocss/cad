import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCentrifugeSedimentation } from '../dist/index.js';

test('Disk-stack centrifuge Sigma-factor, RCF, Stokes cut-point d50, and scale-up Q/Sigma', () => {
  // Industrial dairy/biotech disk-stack clarifier: 100 disks, r_o = 180 mm, r_i = 60 mm, 40 deg, 6000 RPM
  const disk = analyzeCentrifugeSedimentation({
    geometry: {
      kind: 'disk-stack',
      diskCount: 100,
      diskOuterRadiusMM: 180,
      diskInnerRadiusMM: 60,
      diskHalfAngleDeg: 40,
      diskEfficiency: 0.5,
    },
    speedRpm: 6000,
    feedFlowM3PerHr: 12.0,
    particleDensityKgPerM3: 1150,
    liquidDensityKgPerM3: 1000,
    liquidViscosityPaS: 0.001,
    targetParticleDiameterUm: 2.0,
    bowlWallThicknessMM: 18,
    bowlAllowableStressMPa: 250,
  });

  // RCF at r = 0.18 m, 6000 rpm: (2*pi*100)^2 * 0.18 / 9.80665 = 7244 g
  assert.ok(disk.rcfAtBowlWallG > 7000 && disk.rcfAtBowlWallG < 7500);
  // High Sigma equivalent settling area (several thousand m^2)
  assert.ok(disk.sigmaAreaM2 > 20000 && disk.sigmaAreaM2 < 45000);
  // Sub-micron to ~2 micron cut diameter d50
  assert.ok(disk.cutDiameterD50Um > 0.4 && disk.cutDiameterD50Um < 1.5);
  assert.ok(Math.abs(disk.completeCaptureDiameterD100Um - Math.SQRT2 * disk.cutDiameterD50Um) < 1e-9);
  assert.ok(disk.targetParticleRecovery !== null && disk.targetParticleRecovery > 0.8);
  assert.ok(disk.bowlHoopStressMPa !== null && disk.bowlHoopStressMPa > 100 && disk.bowlHoopStressMPa < 220);
  assert.ok(disk.bowlStressSafetyFactor !== null && disk.bowlStressSafetyFactor > 1.0);
});

test('Decanter and tubular bowl centrifuges scale d50 inversely with speed RPM', () => {
  const baseDecanter = {
    geometry: {
      kind: 'decanter',
      bowlRadiusMM: 225,
      pondRadiusMM: 180,
      cylindricalLengthMM: 900,
      conicalLengthMM: 300,
    },
    feedFlowM3PerHr: 15,
    particleDensityKgPerM3: 2400,
    liquidDensityKgPerM3: 1000,
    liquidViscosityPaS: 0.0012,
  };

  const slow = analyzeCentrifugeSedimentation({ ...baseDecanter, speedRpm: 2000 });
  const fast = analyzeCentrifugeSedimentation({ ...baseDecanter, speedRpm: 4000 });

  // Doubling RPM quadruples Sigma and halves Stokes cut diameter d50 exactly!
  assert.ok(Math.abs(fast.sigmaAreaM2 / slow.sigmaAreaM2 - 4.0) < 1e-9);
  assert.ok(Math.abs(fast.cutDiameterD50Um / slow.cutDiameterD50Um - 0.5) < 1e-9);

  const tubular = analyzeCentrifugeSedimentation({
    geometry: {
      kind: 'tubular',
      bowlRadiusMM: 52,
      pondRadiusMM: 25,
      bowlLengthMM: 730,
    },
    speedRpm: 15000,
    feedFlowM3PerHr: 0.5,
    particleDensityKgPerM3: 1200,
    liquidDensityKgPerM3: 1000,
    liquidViscosityPaS: 0.001,
  });
  assert.ok(tubular.rcfAtBowlWallG > 12000);
  assert.ok(tubular.cutDiameterD50Um < 1.0);
});
