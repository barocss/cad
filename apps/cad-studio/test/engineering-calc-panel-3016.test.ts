import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGMA_GEAR_MATERIAL_OPTIONS,
  BOLT_CLASS_OPTIONS,
  BOLT_THREAD_OPTIONS,
  CLAMPED_MATERIAL_PRESETS,
  HEATSINK_MATERIAL_OPTIONS,
  buildHeatSinkSweepSvg,
  formatSafetyFactor,
  runAgmaGearCalculation,
  runBoltedJointCalculation,
  runHeatSinkCalculation,
  runHeatSinkOptimization,
} from '../src/ui/engineeringCalcPanelModel';

test('Engineering Calculators model evaluates VDI 2230 Bolted Joint & optimizes Thermal Heatsink fin count', () => {
  assert.ok(BOLT_THREAD_OPTIONS.includes('M8'));
  assert.ok(BOLT_CLASS_OPTIONS.includes('10.9'));
  assert.ok(CLAMPED_MATERIAL_PRESETS.length >= 4);
  assert.ok(HEATSINK_MATERIAL_OPTIONS.length >= 4);

  const bolt = runBoltedJointCalculation({
    thread: 'M8',
    propertyClass: '10.9',
    materialPresetId: 'steel',
    plateThicknessMM: 16,
    axialLoadN: 4000,
    shearLoadN: 1500,
    jointType: 'reusable',
  });
  assert.equal(bolt.passesAllChecks, true, JSON.stringify(bolt));
  assert.ok(bolt.tighteningTorqueNm > 20 && bolt.tighteningTorqueNm < 50);
  assert.ok(bolt.proofSafetyFactor > 1.0);
  assert.ok(bolt.separationSafetyFactor > 1.0);
  assert.equal(formatSafetyFactor(Infinity), '∞');
  assert.equal(formatSafetyFactor(2.345), '2.35×');

  const hsInput = {
    material: 'aluminum-6063' as const,
    baseWidthMM: 80,
    baseLengthMM: 80,
    baseThicknessMM: 5,
    finHeightMM: 25,
    finThicknessMM: 1.5,
    finCount: 8,
    convectionMode: 'forced' as const,
    airVelocityMPerS: 2.5,
    heatLoadW: 45,
    ambientTempC: 25,
  };
  const baseHs = runHeatSinkCalculation(hsInput);
  assert.ok(baseHs.thermalResistanceSA_CPerW > 0);
  assert.ok(baseHs.baseTempC > 25);

  const opt = runHeatSinkOptimization(hsInput);
  assert.ok(opt.optimalFinCount >= 4);
  assert.ok(opt.optimalResult.thermalResistanceSA_CPerW <= baseHs.thermalResistanceSA_CPerW + 1e-6);
  const svg = buildHeatSinkSweepSvg(opt);
  assert.ok(svg.startsWith('<svg ') && svg.includes('<polyline') && svg.includes('stroke-dasharray="3 2"'));

  // AGMA 2001-D04 Helical Gear Pair Rating
  assert.ok(AGMA_GEAR_MATERIAL_OPTIONS.length >= 6);
  const gear = runAgmaGearCalculation({
    normalModuleMM: 2.5,
    pinionTeeth: 20,
    gearTeeth: 48,
    faceWidthMM: 24,
    helixAngleDeg: 15,
    pinionRpm: 1500,
    transmittedPowerW: 4000,
    material: 'carburized-steel-grade1',
  });
  assert.equal(gear.isHelical, true);
  assert.ok(gear.centerDistanceMM > 85 && gear.centerDistanceMM < 92);
  assert.ok(gear.pinionBendingSafetyFactor > 1.2);
  assert.ok(gear.pinionContactSafetyFactor > 1.0);
  assert.ok(gear.ratedPowerW > 4000);
});
