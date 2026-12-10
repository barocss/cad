import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeParabolicTroughGeometry,
  analyzeParabolicTroughCollector,
} from '../dist/index.js';

test('EuroTrough ET-150 parabolic trough geometry matches exact 80.3 deg rim angle & 26.2x concentration', () => {
  const geom = computeParabolicTroughGeometry({
    apertureWidthM: 5.77,
    focalLengthM: 1.71,
    receiverOuterDiameterM: 0.07,
    loopLengthM: 600,
  });
  assert.ok(Math.abs(geom.rimAngleDeg - 80.3) < 0.2);
  assert.ok(Math.abs(geom.concentrationRatio - 5.77 / (Math.PI * 0.07)) < 1e-9);
  assert.ok(Math.abs(geom.apertureAreaM2 - 3462) < 1e-6);
});

test('CSP parabolic trough solar loop predicts ~70% peak thermal efficiency, 390 C HTF outlet & IAM dropoff', () => {
  // 600 m EuroTrough loop (4 x 150 m SCAs), DNI = 900 W/m^2, T_in = 293 C, m_dot = 9.0 kg/s Therminol VP-1
  const normal = analyzeParabolicTroughCollector({
    apertureWidthM: 5.77,
    focalLengthM: 1.71,
    receiverOuterDiameterM: 0.07,
    loopLengthM: 600,
    directNormalIrradianceWPerM2: 900,
    incidenceAngleDeg: 0,
    htfInletTempC: 293,
    htfMassFlowKgPerS: 9.0,
    htfCpKJPerKgK: 2.45,
  });

  // Normal incidence optical efficiency ~ 0.827, receiver loss ~ 200-260 W/m, net efficiency ~ 75-80%, T_out ~ 390-410 C
  assert.equal(normal.incidenceAngleModifier, 1.0);
  assert.ok(normal.opticalEfficiency > 0.8 && normal.opticalEfficiency < 0.85);
  assert.ok(normal.receiverLinearHeatLossWPerM > 150 && normal.receiverLinearHeatLossWPerM < 300);
  assert.ok(normal.netThermalEfficiency > 0.72 && normal.netThermalEfficiency < 0.82);
  assert.ok(normal.htfOutletTempC > 380 && normal.htfOutletTempC < 420);

  // Off-normal 40 deg solar incidence reduces IAM & useful thermal output significantly
  const oblique = analyzeParabolicTroughCollector({
    apertureWidthM: 5.77,
    focalLengthM: 1.71,
    receiverOuterDiameterM: 0.07,
    loopLengthM: 600,
    directNormalIrradianceWPerM2: 900,
    incidenceAngleDeg: 40,
    htfInletTempC: 293,
    htfMassFlowKgPerS: 9.0,
    htfCpKJPerKgK: 2.45,
  });
  assert.ok(oblique.incidenceAngleModifier < 0.75);
  assert.ok(oblique.usefulThermalPowerKW < normal.usefulThermalPowerKW * 0.75);
});
