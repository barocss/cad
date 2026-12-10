import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACCUMULATOR_SURGE_PRESETS,
  ORIFICE_PRESETS,
  PSYCHRO_COIL_PRESETS,
  PSYCHRO_SATURATION_CURVE,
  evaluateAccumulatorSurgePanel,
  evaluateOrificePanel,
  evaluatePsychroPanel,
} from '../src/ui/fluidHvacPanelModel';

test('Fluid & HVAC Lab (#3111): ISO 5167-2 orifice plate presets satisfy standard bounds & flow physics', () => {
  for (const preset of ORIFICE_PRESETS) {
    const res = evaluateOrificePanel(preset.input);
    assert.equal(res.withinIso5167Bounds, true, `${preset.id} should be within ISO 5167-2 bounds`);
    assert.ok(res.massFlowRateKgPerS > 0);
    assert.ok(res.dischargeCoeffC > 0.58 && res.dischargeCoeffC < 0.66);
    if (preset.input.fluidPhase === 'liquid') {
      assert.equal(res.expansibilityFactorEpsilon, 1.0);
    } else {
      assert.ok(res.expansibilityFactorEpsilon < 1.0 && res.expansibilityFactorEpsilon > 0.9);
    }
  }
});

test('Fluid & HVAC Lab (#3111): ASHRAE psychrometrics coil & hydraulic accumulator/water-hammer surge presets', () => {
  assert.ok(PSYCHRO_SATURATION_CURVE.length >= 20);
  for (const preset of PSYCHRO_COIL_PRESETS) {
    const res = evaluatePsychroPanel(preset.input);
    assert.ok(res.totalCoolingKw > 20, `${preset.id} should compute positive cooling load`);
    assert.ok(res.sensibleHeatRatio > 0.2 && res.sensibleHeatRatio <= 1.01);
  }
  const summer = evaluatePsychroPanel(PSYCHRO_COIL_PRESETS[0].input);
  assert.ok(summer.condensateLitersPerHour > 20, 'Summer dehumidification coil should condense water');

  const press = evaluateAccumulatorSurgePanel(
    ACCUMULATOR_SURGE_PRESETS[0].accumulator,
    ACCUMULATOR_SURGE_PRESETS[0].surge,
  );
  assert.equal(press.accumulator.bladderCompressionSafe, true);
  assert.ok(press.accumulator.accumulatorVolumeL > 15);
  assert.ok(press.surge.waveSpeedMs > 900);

  const fastClose = evaluateAccumulatorSurgePanel(
    ACCUMULATOR_SURGE_PRESETS[1].accumulator,
    ACCUMULATOR_SURGE_PRESETS[1].surge,
  );
  assert.equal(fastClose.surge.regime, 'rapid-joukowsky');

  const gradual = evaluateAccumulatorSurgePanel(
    ACCUMULATOR_SURGE_PRESETS[2].accumulator,
    ACCUMULATOR_SURGE_PRESETS[2].surge,
  );
  assert.equal(gradual.surge.regime, 'gradual-attenuated');
});
