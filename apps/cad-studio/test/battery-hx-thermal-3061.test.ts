import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BATTERY_PACK_PRESETS,
  HX_PRESETS,
  runBatteryPackThermalCalc,
  runHeatExchangerLmtdCalc,
} from '../src/ui/batteryHxThermalPanelModel';

test('EV battery pack electro-thermal solver computes energy, heat rejection & runaway margin (#3061)', () => {
  const ev = runBatteryPackThermalCalc(BATTERY_PACK_PRESETS[0]);
  assert.ok(ev.packNominalVoltageV > 650, '192S NMC pack nominal voltage > 650V');
  assert.ok(ev.packEnergyKwh > 60);
  assert.ok(ev.totalPackHeatW > 500);
  assert.equal(ev.withinOperatingWindow, true);
  assert.ok(ev.thermalRunawayMarginC > 80);
});

test('ASME TEMA heat exchanger LMTD computes F-factor, required area & fouling margin (#3061)', () => {
  const shellTube = runHeatExchangerLmtdCalc(HX_PRESETS[0]);
  assert.ok(shellTube.correctionFactorF > 0.75 && shellTube.correctionFactorF <= 1.0);
  assert.equal(shellTube.meetsTemaFactorRule, true);
  assert.ok(shellTube.requiredAreaM2 > shellTube.cleanAreaM2);
  assert.ok(shellTube.foulingOverSurfacePercent > 5);

  const counter = runHeatExchangerLmtdCalc(HX_PRESETS[1]);
  assert.equal(counter.correctionFactorF, 1.0);
});
