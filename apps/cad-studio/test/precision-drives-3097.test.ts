import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  CYCLOIDAL_PRESETS,
  HARMONIC_PRESETS,
  buildCycloidalDiscStudioDoc,
  evaluateCycloidalPanel,
  evaluateHarmonicPanel,
  getCycloidalPreset,
} from '../src/ui/precisionDrivesPanelModel';

test('evaluates all cycloidal reducer presets and builds a live watertight 3D B-rep disc (#3097)', () => {
  for (const preset of CYCLOIDAL_PRESETS) {
    const summary = evaluateCycloidalPanel(preset.input);
    assert.equal(summary.result.undercutFree, true);
    assert.equal(summary.result.reductionRatio, preset.input.lobeCount);
    assert.equal(summary.result.ringPinCount, preset.input.lobeCount + 1);
    assert.ok(summary.result.maxHertzContactStressMpa > 100);
    assert.ok(summary.profileSvg.includes('<polygon'));
  }

  // Live 3D B-rep evaluation of the 11-lobe cycloidal disc
  const cobot = getCycloidalPreset('cobot-11-1');
  const doc = buildCycloidalDiscStudioDoc(cobot.input);
  const res = evaluateDoc(doc, 0);
  assert.equal(res.ok, true, `3D extruded cycloidal disc failed: ${JSON.stringify(res)}`);
  if (res.ok) {
    assert.equal(res.bodies.length, 1);
  }
});

test('evaluates all harmonic strain-wave gear presets with flexspline fatigue safety (#3097)', () => {
  for (const preset of HARMONIC_PRESETS) {
    const res = evaluateHarmonicPanel(preset.input);
    assert.equal(res.fatigueSafe, true);
    assert.ok(res.fatigueSafetyFactor >= 1.2);
    assert.ok(res.torsionalWindupArcmin > 0 && res.torsionalWindupArcmin < 30);
    assert.ok((res.ratchetingMargin ?? 0) > 2.0);
  }
});
