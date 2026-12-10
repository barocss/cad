import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FLYWHEEL_PRESETS,
  JOURNAL_BEARING_PRESETS,
  evaluateFlywheelPanel,
  evaluateJournalBearingPanel,
  getFlywheelPreset,
} from '../src/ui/journalFlywheelPanelModel';

test('evaluates all hydrodynamic journal bearing presets in full-hydrodynamic lubrication (#3107)', () => {
  for (const preset of JOURNAL_BEARING_PRESETS) {
    const res = evaluateJournalBearingPanel(preset.spec);
    assert.equal(
      res.lubricationRegime,
      'full-hydrodynamic',
      `${preset.id}: lambda=${res.tallianFilmParameterLambda.toFixed(2)}, h0=${res.minFilmThicknessUM.toFixed(1)}um`,
    );
    assert.ok(res.minFilmThicknessUM > 5);
    assert.ok(res.sommerfeldNumber > 0);
    assert.ok(res.frictionPowerLossW > 5);
  }
});

test('evaluates all rotating annular flywheel / turbine disk presets with radial stress SVG (#3107)', () => {
  for (const preset of FLYWHEEL_PRESETS) {
    const summary = evaluateFlywheelPanel(preset.spec);
    assert.ok(summary.result.yieldSafetyFactor > 1.3);
    assert.ok(summary.result.kineticEnergyKJ > 10);
    assert.ok(summary.result.elasticYieldSpeedRPM > preset.spec.speedRPM);
    assert.ok(summary.stressProfileSvg.includes('<polyline'));
  }

  // Stress scales with speed^2
  const fw = getFlywheelPreset('steel-energy-flywheel');
  const s1 = evaluateFlywheelPanel({ ...fw.spec, speedRPM: 6000 });
  const s2 = evaluateFlywheelPanel({ ...fw.spec, speedRPM: 12000 });
  assert.ok(Math.abs(s2.result.maxHoopStressMPa / s1.result.maxHoopStressMPa - 4) < 1e-6);
});
