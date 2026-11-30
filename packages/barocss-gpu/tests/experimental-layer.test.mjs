import test from 'node:test';
import assert from 'node:assert/strict';
import * as rootApi from '../dist/index.js';
import * as experimentalApi from '../dist/experimental.js';

test('experimental subpath isolates experimental helpers while root retains identical backward-compatible exports', () => {
  const sharedRuntimeExports = [
    'prepareClothLayer',
    'sampleEngineTranslationClip',
    'EngineTranslationClipError',
    'EngineTranslationClipDiagnosticCode',
    'sampleEngineRotationClip',
    'EngineRotationClipError',
    'EngineRotationClipDiagnosticCode',
    'sampleEngineScaleClip',
    'EngineScaleClipError',
    'EngineScaleClipDiagnosticCode',
    'sampleEngineTransformClip',
    'EngineTransformClipError',
    'EngineTransformClipDiagnosticCode',
  ];

  for (const name of sharedRuntimeExports) {
    assert.equal(typeof experimentalApi[name], typeof rootApi[name], `type mismatch for ${name}`);
    assert.equal(experimentalApi[name], rootApi[name], `identity mismatch for ${name}`);
  }

  assert.equal(typeof experimentalApi.prepareParticleLayer, 'function');
  assert.equal(typeof experimentalApi.computeExperimental, 'object');
  assert.equal(experimentalApi.computeExperimental.packBvh, rootApi.computeExperimental.packBvh);
  assert.equal(experimentalApi.computeExperimental.runCompute, rootApi.computeExperimental.runCompute);
});

test('prepareClothLayer and prepareParticleLayer work via @barocss/gpu/experimental', () => {
  assert.equal(experimentalApi.prepareClothLayer(null, null), null);
  assert.equal(experimentalApi.prepareParticleLayer(null, null), null);

  const prepared = experimentalApi.prepareParticleLayer({
    version: 0,
    contextId: 'ctx_1',
    sceneRevision: 'rev_1',
    stepIndex: 0,
    coordinateSystem: 'right-handed-y-up-scene-units',
    positions: [0, 1, 2, 3, 4, 5],
  }, null);
  assert.ok(prepared);
  assert.equal(prepared.positions.length, 6);
  assert.equal(prepared.layer.contextId, 'ctx_1');
});
