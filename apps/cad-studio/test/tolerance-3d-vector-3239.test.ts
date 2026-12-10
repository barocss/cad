import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateVector3dStack,
  VECTOR_3D_DEFAULTS,
  VECTOR_3D_STACK_PRESETS,
} from '../src/ui/tolerance3dVectorPanelModel.ts';

test('3D vector-loop and kinematic chain tolerance stack-up evaluates all presets (#3239)', () => {
  assert.equal(VECTOR_3D_STACK_PRESETS.length, 3);
  for (const preset of VECTOR_3D_STACK_PRESETS) {
    const res = evaluateVector3dStack({
      ...VECTOR_3D_DEFAULTS,
      presetId: preset.id,
      linearTolMM: preset.linearTolMM,
      angularTolDeg: preset.angularTolDeg,
      specHalfBandMM: preset.specHalfBandMM,
      processCp: preset.processCp,
      samples: 400,
    });
    assert.equal(res.valid, true, preset.id);
    assert.ok(res.result);
    assert.ok(res.result.nominal > 50);
    assert.ok(res.result.rss.threeSigmaHalfBand > 0);
    assert.ok(res.result.contributors.length >= 4);
    assert.match(res.chartSvg, /3D JACOBIAN \+ MONTE CARLO/);
    assert.equal(/>[^<]*#\d+/.test(res.chartSvg), false);
  }
});
