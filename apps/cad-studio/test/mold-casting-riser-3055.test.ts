import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CASTING_SCENARIO_PRESETS,
  formatDurationSeconds,
  runCastingSolidificationAndGating,
} from '../src/ui/moldCastingRiserModel';

test('Chvorinov solidification & riser sizing guarantees riser freezes after casting (#3055)', () => {
  for (const preset of CASTING_SCENARIO_PRESETS) {
    const report = runCastingSolidificationAndGating(preset);
    assert.ok(
      report.riser.riserSolidificationTimeS > report.riser.castingSolidificationTimeS,
      `riser must freeze after casting for ${preset.id}`,
    );
    assert.equal(report.riser.feedVolumeSufficient, true);
    assert.ok(report.riser.castingYieldFraction > 0.2 && report.riser.castingYieldFraction < 0.99);
    assert.ok(report.gating.fillTimeS > 0.5);
  }
});

test('Insulated riser achieves higher casting yield than open sand riser (#3055)', () => {
  const base = CASTING_SCENARIO_PRESETS[0];
  const insulated = runCastingSolidificationAndGating({
    ...base,
    riserConfiguration: 'top-insulated',
  });
  const openSand = runCastingSolidificationAndGating({
    ...base,
    riserConfiguration: 'top-open',
  });
  assert.ok(insulated.riser.castingYieldFraction > openSand.riser.castingYieldFraction);
  assert.equal(formatDurationSeconds(180), '3.0 min');
  assert.equal(formatDurationSeconds(42.5), '42.5 s');
});
