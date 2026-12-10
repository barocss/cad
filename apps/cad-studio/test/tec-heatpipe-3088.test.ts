import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HEAT_PIPE_PRESETS,
  TEC_PRESETS,
  evaluateHeatPipePanel,
  evaluateTecPanel,
  getHeatPipePreset,
  getTecPreset,
} from '../src/ui/tecHeatPipePanelModel';

test('evaluates all coupled Peltier TEC + heatsink presets (#3088)', () => {
  for (const preset of TEC_PRESETS) {
    const res = evaluateTecPanel(
      preset.datasheet,
      preset.currentA,
      preset.coldSideLoadW,
      preset.ambientTempC,
      preset.heatsinkResistanceKPerW,
      preset.maxHotSideTempC,
    );
    assert.equal(res.coupled.thermallyStable, true);
    assert.equal(res.coupled.withinHotSideLimit, true);
    assert.ok(res.coupled.coldSideTempC < res.coupled.hotSideTempC);
    assert.ok(res.coupled.cop > 0.2);
    assert.ok(res.params.ztAtRef > 0.5);
  }

  const laser = getTecPreset('laser-diode-tec');
  const goodHs = evaluateTecPanel(laser.datasheet, laser.currentA, laser.coldSideLoadW, 25, 0.3);
  const poorHs = evaluateTecPanel(laser.datasheet, laser.currentA, laser.coldSideLoadW, 25, 1.0);
  assert.ok(poorHs.coupled.hotSideTempC > goodHs.coupled.hotSideTempC);
  assert.ok(poorHs.coupled.coldSideTempC > goodHs.coupled.coldSideTempC);
});

test('evaluates all 5-limit heat-pipe presets with gravity tilt sensitivity (#3088)', () => {
  for (const preset of HEAT_PIPE_PRESETS) {
    const res = evaluateHeatPipePanel(preset.input);
    assert.equal(
      res.withinTransportLimits,
      true,
      `${preset.id}: load=${preset.input.appliedHeatLoadW}W vs max=${res.maxHeatTransportW.toFixed(1)}W (${res.governingLimit})`,
    );
    assert.ok(res.safetyFactor >= 1.0);
    assert.ok(res.maxHeatTransportW >= preset.input.appliedHeatLoadW);
    assert.ok(res.effectiveAxialConductivityWPerMK > 1000);
    assert.ok(res.temperatureDropC > 0 && res.temperatureDropC < 30);
  }

  const cpu = getHeatPipePreset('cpu-copper-water');
  const horiz = evaluateHeatPipePanel({ ...cpu.input, tiltAngleDeg: 0 });
  const uphill = evaluateHeatPipePanel({ ...cpu.input, tiltAngleDeg: 45 });
  assert.ok(uphill.capillaryLimitW < horiz.capillaryLimitW);
});
