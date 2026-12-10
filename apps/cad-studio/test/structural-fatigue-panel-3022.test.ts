import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CRACK_GEOMETRY_OPTIONS,
  FATIGUE_ALLOY_PRESETS,
  LOAD_SPECTRUM_PRESETS,
  MEAN_STRESS_OPTIONS,
  buildParisCrackGrowthSvg,
  formatCycleCount,
  runFatigueAndFractureAnalysis,
} from '../src/ui/structuralFatiguePanelModel';

test('Structural Fatigue & Fracture model computes Rainflow Miner damage & Paris Law crack growth SVG', () => {
  assert.equal(FATIGUE_ALLOY_PRESETS.length, 3);
  assert.equal(LOAD_SPECTRUM_PRESETS.length, 3);
  assert.equal(CRACK_GEOMETRY_OPTIONS.length, 4);
  assert.equal(MEAN_STRESS_OPTIONS.length, 4);

  const res = runFatigueAndFractureAnalysis({
    alloyId: 'al-6061-t6',
    spectrumId: 'gust-overload',
    scaleFactor: 1.0,
    meanStressCorrection: 'goodman',
    crackGeometry: 'single-edge-crack',
    initialCrackMM: 1.0,
    plateWidthMM: 40,
    cyclicMaxStressMPa: 120,
  });

  assert.ok(res.fatigue.damagePerBlock > 0);
  assert.ok(res.fatigue.blocksToFailure > 0);
  assert.ok(res.fatigue.maxEquivalentAmplitudeMPa > 50);

  assert.equal(res.fracture.immediateFracture, false);
  assert.ok(res.fracture.fractureSafetyFactor > 1.0);
  assert.ok(res.fracture.criticalCrackLengthMM > 1.0);
  assert.ok(res.fracture.cyclesToFailure > 100);
  assert.ok(res.fracture.growthCurve.length >= 2);

  const svg = buildParisCrackGrowthSvg(res.fracture);
  assert.ok(svg.startsWith('<svg ') && svg.includes('<polyline') && svg.includes('stroke-dasharray="3 2"'));
  assert.equal(formatCycleCount(Infinity), '∞ (Safe)');
  assert.equal(formatCycleCount(2_500_000), '2.50M');
});
