import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTerzaghiDegreeOfConsolidation,
  analyzeGeotechnicalConsolidation,
} from '../dist/index.js';

test('Terzaghi Fourier series U(Tv) matches exact classical benchmarks at Tv = 0.197 (50%) and Tv = 0.848 (90%)', () => {
  assert.equal(computeTerzaghiDegreeOfConsolidation(0), 0);
  assert.ok(Math.abs(computeTerzaghiDegreeOfConsolidation(0.1967291) - 0.5) < 1e-5);
  assert.ok(Math.abs(computeTerzaghiDegreeOfConsolidation(0.8480964) - 0.9) < 1e-5);
  assert.ok(computeTerzaghiDegreeOfConsolidation(2.0) > 0.994);
});

test('Double-drained clay consolidates 4x faster than single-drained and over-consolidated yielding spans Cr + Cc', () => {
  const doubleDrained = analyzeGeotechnicalConsolidation({
    clayLayerThicknessM: 8,
    drainageCondition: 'double',
    initialVoidRatioE0: 1.1,
    compressionIndexCc: 0.36,
    recompressionIndexCr: 0.07,
    initialEffectiveStressKpa: 80,
    preconsolidationStressKpa: 120,
    stressIncrementKpa: 100,
    consolidationCoeffCvM2PerYear: 2.0,
    evaluationTimeYears: 2.0,
    secondaryHorizonYears: 50,
  });

  const singleDrained = analyzeGeotechnicalConsolidation({
    clayLayerThicknessM: 8,
    drainageCondition: 'single',
    initialVoidRatioE0: 1.1,
    compressionIndexCc: 0.36,
    recompressionIndexCr: 0.07,
    initialEffectiveStressKpa: 80,
    preconsolidationStressKpa: 120,
    stressIncrementKpa: 100,
    consolidationCoeffCvM2PerYear: 2.0,
    evaluationTimeYears: 2.0,
    secondaryHorizonYears: 50,
  });

  assert.equal(doubleDrained.regime, 'overconsolidated_yielding');
  assert.equal(doubleDrained.overconsolidationRatio, 1.5);
  assert.equal(doubleDrained.drainagePathM, 4);
  assert.equal(singleDrained.drainagePathM, 8);

  // Ultimate primary settlement is identical, but single drainage takes exactly 4x longer
  assert.ok(Math.abs(doubleDrained.primarySettlementMm - singleDrained.primarySettlementMm) < 1e-9);
  assert.ok(Math.abs(singleDrained.timeTo90PctYears / doubleDrained.timeTo90PctYears - 4.0) < 1e-9);
  assert.ok(doubleDrained.settlementAtTimeMm > singleDrained.settlementAtTimeMm);
  assert.ok(doubleDrained.primarySettlementMm > 200 && doubleDrained.primarySettlementMm < 360);
  assert.ok(doubleDrained.secondaryCreepSettlementMm > 0);
});
