import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMAIN_RIBBON_GROUPS, resolveCommandsById, ribbonShortLabel } from '../src/app/designRibbonDomains';
import { SKETCH3D_COMMAND } from '../src/skeleton/useSkeletonEditor';

test('Frames ribbon exposes 3D Sketch and Surface ribbon exposes Boundary Fill', () => {
  const framesIds = DOMAIN_RIBBON_GROUPS.frames.flatMap(g => g.ids);
  assert.ok(framesIds.includes('sketch3d'), 'Frames ribbon should include sketch3d');
  const resolvedFrames = resolveCommandsById(framesIds, [SKETCH3D_COMMAND]);
  assert.ok(resolvedFrames.some(c => c.id === 'sketch3d'));
  assert.equal(ribbonShortLabel(SKETCH3D_COMMAND), '3D Sketch');

  const surfaceIds = DOMAIN_RIBBON_GROUPS.surface.flatMap(g => g.ids);
  assert.ok(surfaceIds.includes('boundary-fill'), 'Surface ribbon should include boundary-fill');
  const resolvedSurface = resolveCommandsById(surfaceIds);
  const boundaryFill = resolvedSurface.find(c => c.id === 'boundary-fill');
  assert.ok(boundaryFill);
  assert.equal(ribbonShortLabel(boundaryFill), 'Boundary Fill');
});
