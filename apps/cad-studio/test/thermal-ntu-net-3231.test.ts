import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateHxNtu,
  evaluateThermalNet,
  HX_NTU_ARRANGEMENTS,
  HX_NTU_DEFAULTS,
  THERMAL_NET_DEFAULTS,
  THERMAL_NET_PRESETS,
} from '../src/ui/thermalNtuNetPanelModel';

test('Thermal Resistance Network & Heat Exchanger ε-NTU (#3231): solves nodal temps & NTU curves', () => {
  for (const preset of THERMAL_NET_PRESETS) {
    const res = evaluateThermalNet({
      ...THERMAL_NET_DEFAULTS,
      presetId: preset.id,
      loadAW: preset.loadAW,
      loadBW: preset.loadBW,
      timR: preset.timR,
      sinkR: preset.sinkR,
      ambientC: preset.ambientC,
    });
    assert.equal(res.valid, true, `net preset ${preset.id} failed: ${res.error}`);
    assert.ok(res.result, 'network result missing');
    assert.ok(res.result.maxTemperatureC > preset.ambientC + 5);
    assert.ok(res.result.energyBalanceResidualW < 1e-6);
    assert.ok(res.networkSvg.includes('<svg'));
  }

  for (const arr of HX_NTU_ARRANGEMENTS) {
    const res = evaluateHxNtu({
      ...HX_NTU_DEFAULTS,
      arrangement: arr.value,
    });
    assert.equal(res.valid, true, `ntu ${arr.value} failed: ${res.error}`);
    assert.ok(res.result, 'ntu result missing');
    assert.ok(res.result.effectiveness > 0 && res.result.effectiveness <= 1);
    assert.ok(res.result.actualHeatDutyW > 1000);
    assert.ok(res.curveSvg.includes('<svg'));
  }
});
