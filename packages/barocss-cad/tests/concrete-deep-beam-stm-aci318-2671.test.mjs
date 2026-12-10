import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeConcreteDeepBeamStm } from '../dist/index.js';

test('ACI 318-19 Chapter 23 deep transfer beam verifies truss equilibrium, nodal bearing & tie steel', () => {
  const res = analyzeConcreteDeepBeamStm({
    beamWidthMm: 500,
    beamHeightMm: 1800,
    shearSpanMm: 1800,
    loadBearingLengthMm: 600,
    supportBearingLengthMm: 500,
    tieCentroidHeightMm: 150,
    topStrutDepthMm: 280,
    factoredPointLoadKn: 3600,
    fcMpa: 40,
    fyMpa: 420,
    hasDistributedCrackControlSteel: true,
  });

  // jd = 1800 - 150 - 140 = 1510 mm; theta = atan2(1510, 1800) = 39.99 deg >= 25 deg
  assert.equal(res.leverArmJdMm, 1510);
  assert.ok(res.strutAngleDeg > 39.5 && res.strutAngleDeg < 40.5);
  assert.equal(res.meetsMinStrutAngle, true);

  // Truss equilibrium: F_us^2 = V_u^2 + F_ut^2
  assert.equal(res.supportReactionKn, 1800);
  assert.ok(
    Math.abs(
      Math.hypot(res.supportReactionKn, res.tieTensionForceKn) - res.diagonalStrutForceKn
    ) < 1e-9
  );
  assert.equal(res.diagonalStrutBetaS, 0.75);
  assert.equal(res.allStmChecksPass, true);
  assert.ok(res.maxConcreteUtilization > 0.4 && res.maxConcreteUtilization < 0.95);
  assert.ok(res.requiredTieSteelMm2 > 6000 && res.requiredTieSteelMm2 < 7500);
  assert.equal(res.minWebSteelPerMeterEachWayMm2, 1250);
});

test('Omitting distributed web crack-control steel drops bottle strut beta_s to 0.40 and raises strut utilization', () => {
  const withMesh = analyzeConcreteDeepBeamStm({
    beamWidthMm: 450,
    beamHeightMm: 1500,
    shearSpanMm: 1600,
    loadBearingLengthMm: 500,
    supportBearingLengthMm: 450,
    tieCentroidHeightMm: 140,
    factoredPointLoadKn: 2800,
    fcMpa: 35,
    fyMpa: 420,
    hasDistributedCrackControlSteel: true,
  });
  const withoutMesh = analyzeConcreteDeepBeamStm({
    beamWidthMm: 450,
    beamHeightMm: 1500,
    shearSpanMm: 1600,
    loadBearingLengthMm: 500,
    supportBearingLengthMm: 450,
    tieCentroidHeightMm: 140,
    factoredPointLoadKn: 2800,
    fcMpa: 35,
    fyMpa: 420,
    hasDistributedCrackControlSteel: false,
  });

  assert.equal(withoutMesh.diagonalStrutBetaS, 0.4);
  assert.ok(
    Math.abs(withoutMesh.diagonalStrutBottomUtilization / withMesh.diagonalStrutBottomUtilization - 0.75 / 0.4) < 1e-9
  );
  assert.equal(withoutMesh.allStmChecksPass, false);
});
