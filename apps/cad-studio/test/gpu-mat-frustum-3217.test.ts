import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateFrustumCulling,
  evaluateMaterialDsl,
  FRUSTUM_CULL_DEFAULTS,
  MATERIAL_DSL_PRESETS,
} from '../src/ui/gpuMatFrustumPanelModel';

test('GPU Material DSL Compiler & Frustum Culling Profiler (#3217): compiles WGSL & culls 6-plane frustum', () => {
  const validPreset = MATERIAL_DSL_PRESETS[0];
  const ok = evaluateMaterialDsl(validPreset.source);
  assert.equal(ok.ok, true, `expected compile ok: ${JSON.stringify(ok.diagnostics)}`);
  assert.equal(ok.shaderId, 'cobalt_anodized');
  assert.equal(ok.uniformCount, 1);
  assert.ok(ok.wgslExpression.includes('mix('), 'expected WGSL mix expression');

  const badPreset = MATERIAL_DSL_PRESETS[2];
  const err = evaluateMaterialDsl(badPreset.source);
  assert.equal(err.ok, false, 'expected range diagnostic error');
  assert.equal(err.diagnostics[0]?.code, 'RANGE');

  const cull = evaluateFrustumCulling(FRUSTUM_CULL_DEFAULTS);
  assert.equal(cull.valid, true, `frustum cull failed: ${cull.error}`);
  assert.equal(cull.totalNodes, 25);
  assert.ok(cull.insideCount + cull.intersectingCount > 0, 'expected visible nodes');
  assert.ok(cull.outsideCount > 0, 'expected culled nodes outside tight FOV');
  assert.ok(cull.frustumSvg.includes('<svg'), 'expected frustum map SVG');
});
