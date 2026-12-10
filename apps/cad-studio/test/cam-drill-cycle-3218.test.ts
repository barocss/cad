import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CAM_DRILL_DEFAULTS,
  DRILL_PATTERN_PRESETS,
  evaluateCamDrillCycle,
} from '../src/ui/camDrillCyclePanelModel';

test('CNC Peck / Deep-Hole Drilling Cycle (#3218): generates G83 peck path, saves rapid travel & exports G-code', () => {
  for (const preset of DRILL_PATTERN_PRESETS) {
    const res = evaluateCamDrillCycle({
      ...CAM_DRILL_DEFAULTS,
      presetId: preset.id,
      drillDiaMM: preset.defaultDiaMM,
      holeDepthMM: preset.defaultDepthMM,
    });
    assert.equal(res.valid, true, `preset ${preset.id} failed: ${res.error}`);
    assert.equal(res.holeCount, preset.holes.length);
    assert.ok(res.pecksPerHole >= 2, 'expected multi-peck G83 cycle');
    assert.ok(res.rapidSavedPct > 0, `expected TSP rapid savings for ${preset.id}`);
    assert.ok(res.pathSvg.includes('<svg'), 'expected drill path SVG');
    assert.ok(res.gcodeLines > 15, 'expected G-code lines');
  }

  const single = evaluateCamDrillCycle({
    ...CAM_DRILL_DEFAULTS,
    peckDepthMM: 0,
  });
  assert.equal(single.valid, true);
  assert.equal(single.cycleLabel, 'G81 DRILL');
});
