import assert from 'node:assert/strict';
import test from 'node:test';
import {
  POLYMER_WLF_PRESETS,
  WIRE_DRAWING_PRESETS,
  evaluatePolymerWlfPanel,
  evaluateWireDrawingPanel,
} from '../src/ui/wireDrawingWlfPanelModel';

test('Thermal & Ultrasonic Lab (#3124): Sachs wire drawing & polymer WLF viscoelastic presets', () => {
  for (const preset of WIRE_DRAWING_PRESETS) {
    const res = evaluateWireDrawingPanel(preset.input);
    assert.equal(res.isPassFeasible, true, `${preset.id} wire pass should be feasible`);
    assert.ok(res.areaReductionPercent > 20 && res.areaReductionPercent < 50);
    assert.ok(res.optimalDieSemiAngleDeg > 2 && res.optimalDieSemiAngleDeg < 20);
    assert.ok(res.capstanPowerKw > 0.5);
  }

  for (const preset of POLYMER_WLF_PRESETS) {
    const res = evaluatePolymerWlfPanel(preset.input);
    assert.ok(res.wlfShiftFactorAt < 1.0, `${preset.id} above Tg should have a_T < 1`);
    assert.ok(res.storageModulusMpa >= preset.input.rubberyModulusMpa);
    assert.ok(res.lossTangentTanDelta > 0);
  }
});
