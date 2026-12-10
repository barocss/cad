import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateSurfaceLaceZMap,
  SURFACE_LACE_DEFAULTS,
  SURFACE_LACE_PRESETS,
} from '../src/ui/surfaceLaceZMapPanelModel';

test('3-Axis Ball-Nose Surface Lace CAM & Z-Map Simulator (#3209): generates gouge-free toolpath, Z-Map SVG & G-code', () => {
  for (const preset of SURFACE_LACE_PRESETS) {
    const res = evaluateSurfaceLaceZMap({
      ...SURFACE_LACE_DEFAULTS,
      presetId: preset.id,
      direction: preset.id === 'freeform-saddle' ? 'y' : 'x',
    });
    assert.equal(res.valid, true, `preset ${preset.id} failed: ${res.error}`);
    assert.ok(res.toolpath, 'toolpath missing');
    assert.ok(res.sim, 'Z-Map simulation missing');
    assert.ok(res.sim.removedVolumeMM3 > 0, 'expected material removal');
    assert.equal(res.sim.gougeCount, 0, `expected 0 gouges for ${preset.id}`);
    assert.equal(
      res.sim.rapidCollisionCount,
      0,
      `expected 0 rapid collisions for ${preset.id}`,
    );
    assert.ok(res.zMapSvg.includes('<svg'), 'expected Z-Map SVG');
    assert.ok(res.gcodeLines > 10, 'expected G-code lines');
  }
});
