import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateWebXrSpatial,
  WEBXR_SCALE_PRESETS,
  WEBXR_SPATIAL_DEFAULTS,
} from '../src/ui/webXrSpatialPanelModel.ts';

test('WebXR dual-hand spatial section plane and 1:1 CAD metrology (#3254)', () => {
  assert.equal(WEBXR_SCALE_PRESETS.length, 3);
  const full = evaluateWebXrSpatial(WEBXR_SPATIAL_DEFAULTS);
  const tabletop = evaluateWebXrSpatial({
    ...WEBXR_SPATIAL_DEFAULTS,
    scalePresetId: 'tabletop-1-5',
  });
  assert.equal(full.valid, true);
  assert.ok(full.measurement.distanceMM > 400);
  assert.ok(
    Math.abs(tabletop.measurement.distanceMM - full.measurement.distanceMM * 5) <
      0.1,
  );
  const nLen = Math.hypot(...full.sectionPlane.normal);
  assert.ok(Math.abs(nLen - 1) < 1e-6);
  assert.match(full.spatialSvg, /WEBXR DUAL-HAND SECTION/);
  assert.equal(/>[^<]*#\d+/.test(full.spatialSvg), false);
});
