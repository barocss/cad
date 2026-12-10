import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AIR_MIX_DEFAULTS,
  evaluateAirMixing,
  evaluateFanOperatingPoint,
  FAN_OP_DEFAULTS,
  FAN_UNIT_PRESETS,
} from '../src/ui/hvacFanMixPanelModel';

test('HVAC Fan-System Operating Point & Adiabatic Air Mixing (#3232): solves Q*/dP & mixed psychrometrics', () => {
  for (const preset of FAN_UNIT_PRESETS) {
    const res = evaluateFanOperatingPoint({
      ...FAN_OP_DEFAULTS,
      presetId: preset.id,
      speedScalePct: 110,
    });
    assert.equal(res.valid, true, `fan preset ${preset.id} failed: ${res.error}`);
    assert.ok(res.operating, 'operating point missing');
    assert.ok(res.operating.operatingFlowM3PerSec > 0);
    assert.ok(res.operating.operatingStaticPressurePa > 0);
    assert.ok(res.curveSvg.includes('<svg'));
  }

  const mix = evaluateAirMixing(AIR_MIX_DEFAULTS);
  assert.equal(mix.valid, true, `air mix failed: ${mix.error}`);
  assert.ok(mix.mix, 'mix result missing');
  assert.ok(
    mix.mix.mixedState.dryBulbC > AIR_MIX_DEFAULTS.returnTempC &&
      mix.mix.mixedState.dryBulbC < AIR_MIX_DEFAULTS.outdoorTempC,
  );
  assert.ok(mix.mixSvg.includes('<svg'));
});
