import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeConcreteCircularTank } from '../dist/index.js';

test('Fixed-base circular water tank matches Timoshenko analytical base moment -gamma*H/(2*beta^2)*(1 - 1/(beta*H))', () => {
  // Tall/medium tank with beta*H > 4 so semi-infinite Timoshenko asymptote is accurate to < 0.5%
  const res = analyzeConcreteCircularTank({
    innerDiameterM: 18,
    liquidDepthHM: 6.5,
    wallThicknessMm: 300,
    baseCondition: 'fixed',
    liquidUnitWeightKnPerM3: 9.81,
    concretePoissonRatio: 0.2,
  });

  const beta = res.shellParameterBetaPerM;
  const timoshenkoBaseMoment = -(9.81 * 6.5) / (2 * beta * beta) * (1 - 1 / (beta * 6.5));
  assert.ok(res.dimensionlessBetaH > 4.5);
  assert.ok(
    Math.abs(res.baseVerticalMomentKnMPerM - timoshenkoBaseMoment) / Math.abs(timoshenkoBaseMoment) < 0.01
  );
  assert.ok(res.maxHoopTensionKnPerM < res.pureMembraneBaseHoopKnPerM);
  assert.ok(res.elevationOfMaxHoopM > 0.5 && res.elevationOfMaxHoopM < 4.5);
  assert.ok(res.requiredHoopSteelMm2PerM > 1500);
});

test('Hinged-base circular tank has zero base moment, higher max hoop tension & higher positive wall moment than fixed-base', () => {
  const fixed = analyzeConcreteCircularTank({
    innerDiameterM: 16,
    liquidDepthHM: 6.0,
    wallThicknessMm: 300,
    baseCondition: 'fixed',
  });
  const hinged = analyzeConcreteCircularTank({
    innerDiameterM: 16,
    liquidDepthHM: 6.0,
    wallThicknessMm: 300,
    baseCondition: 'hinged',
  });

  assert.equal(hinged.baseVerticalMomentKnMPerM, 0);
  assert.ok(hinged.maxHoopTensionKnPerM > fixed.maxHoopTensionKnPerM);
  assert.ok(hinged.maxPositiveVerticalMomentKnMPerM > fixed.maxPositiveVerticalMomentKnMPerM);
});
