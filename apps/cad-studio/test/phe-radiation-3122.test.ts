import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PHE_PRESETS,
  RAD_PRESETS,
  evaluatePhePanel,
  evaluateRadiationEnclosurePanel,
} from '../src/ui/pheRadiationPanelModel';

test('Battery & HX Thermal Lab (#3122): chevron plate-and-frame HX presets solve cleanly', () => {
  for (const preset of PHE_PRESETS) {
    const res = evaluatePhePanel(preset.input);
    assert.ok(res.heatDutyKW > 50, `${preset.id} heat duty should exceed 50 kW`);
    assert.ok(res.overallFouledUWPerM2K > 200, `${preset.id} overall U should exceed 200 W/m2K`);
    assert.ok(res.hotSide.totalPressureDropKPa > 0 && res.coldSide.totalPressureDropKPa > 0);
  }
});

test('Battery & HX Thermal Lab (#3122): radiation view factors & 3-surface gray enclosure radiosity', () => {
  for (const preset of RAD_PRESETS) {
    const res = evaluateRadiationEnclosurePanel(preset.input);
    assert.ok(res.viewFactorF12 > 0.1 && res.viewFactorF12 < 1.0);
    assert.ok(res.hotHeatRateW > 0, `${preset.id} net heat should leave hot emitter`);
    assert.ok(
      res.reradiatingWallTempK > preset.input.coldTempK &&
        res.reradiatingWallTempK < preset.input.hotTempK,
      `${preset.id} reradiating wall temp should lie between hot & cold`,
    );
    assert.ok(Math.abs(res.radiosity.energyBalanceResidualW) < 1e-4);
  }
});
