import test from 'node:test';
import assert from 'node:assert/strict';
import { Viewer } from '../dist/viewer/viewer.js';
import { ensureBloomChain, drawFocusPass, releaseBloomChain } from '../dist/viewer/viewer-post.js';

function createTrackedGpuHarness({
  failAtStep = 0,
  throwOnDestroyLabels = new Set(),
  failBindFrames = false,
} = {}) {
  let step = 0;
  let bindFramesFail = failBindFrames;
  const created = [];

  const track = (kind, label, size) => {
    const rec = {
      kind,
      label,
      size,
      width: size?.[0] ?? 1,
      height: size?.[1] ?? 1,
      destroyed: 0,
      createView() {
        step++;
        if (failAtStep === step) throw new Error(`GPU OOM at step ${step} (${label}.createView)`);
        return { label: `${label}.view`, owner: rec };
      },
      destroy() {
        rec.destroyed++;
        if (throwOnDestroyLabels.has(label)) {
          throw new Error(`secondary destroy error on ${label}`);
        }
      },
    };
    created.push(rec);
    return rec;
  };

  const device = {
    queue: {
      writeBuffer() {},
      writeTexture() {},
      submit() {},
    },
    createTexture(descriptor) {
      step++;
      if (failAtStep === step) throw new Error(`GPU OOM at step ${step} (${descriptor.label})`);
      return track('texture', descriptor.label ?? 'texture', descriptor.size);
    },
    createBuffer(descriptor) {
      step++;
      if (failAtStep === step) throw new Error(`GPU OOM at step ${step} (${descriptor.label})`);
      return track('buffer', descriptor.label ?? 'buffer', [descriptor.size]);
    },
    createShaderModule(descriptor) {
      return { label: descriptor.label };
    },
    createRenderPipeline(descriptor) {
      return { label: descriptor.label, getBindGroupLayout: () => ({}) };
    },
    createBindGroup(descriptor) {
      step++;
      if (failAtStep === step) throw new Error(`GPU OOM at step ${step} (createBindGroup)`);
      return { descriptor };
    },
    destroy() {
      device.destroyed++;
    },
    destroyed: 0,
  };

  const makeViewer = ({ antialias = true } = {}) => {
    const black = track('texture', 'viewer black', [1, 1]);
    const pipeline = { getBindGroupLayout: () => ({}) };
    const viewer = Object.create(Viewer.prototype);
    Object.assign(viewer, {
      disposed: false,
      device,
      options: { antialias },
      canvas: { width: 128, height: 96, clientWidth: 128, clientHeight: 96 },
      black,
      rampSampler: {},
      outputBuffer: track('buffer', 'viewer output buffer', [256]),
      frameBuffer: track('buffer', 'viewer frame buffer', [256]),
      objectBuffer: track('buffer', 'viewer object buffer', [256]),
      pipelines: new Map([
        ['output', pipeline],
        ['oitComposite', pipeline],
        ['lit', pipeline],
        ['shadowProbe', pipeline],
      ]),
      bloomPipelines: new Map([
        ['fsPrefilter', pipeline],
        ['fsDown', pipeline],
        ['fsUp', pipeline],
      ]),
      targets: null,
      oit: null,
      pickTargets: null,
      bloomChain: null,
      focusPass: null,
      focusPipeline: null,
      focusParams: new Float32Array(20),
      atlasGpu: null,
      atlasLayout: {},
      atlasSampler: {},
      atlas: { font: 'monospace', fields: [], added: [] },
      lightProbe: null,
      shadowMap: null,
      shadowLayers: 0,
      shadowMapSize: 256,
      shadowFrameBuffers: [],
      shadowFrameGroups: [],
      shadowCapGroups: [],
      renderTargets: new Set(),
      pathTraces: new Set(),
      geometries: new Set(),
      meshes: [],
      textures: new Set(),
      zeroUVBuffers: [],
      zeroUV: null,
      waiters: [],
      controls: null,
      resizeObserver: null,
      onCanvasContextLost: null,
      onCanvasContextRestored: null,
      contextConfigured: false,
      cancelScheduled() {},
      bindFrames() {
        if (bindFramesFail) throw new Error('bindFrames GPU failure');
      },
    });
    return { viewer, black };
  };

  return {
    device,
    created,
    makeViewer,
    reset({ nextFailAtStep = 0, nextFailBindFrames = false } = {}) {
      step = 0;
      failAtStep = nextFailAtStep;
      bindFramesFail = nextFailBindFrames;
    },
  };
}

for (const antialias of [true, false]) {
  // With antialias=true: 6 textures + 6 createViews + 5 views in outputGroup + 1 createBindGroup = 18 steps.
  // With antialias=false: 5 textures + 5 createViews + 5 views in outputGroup + 1 createBindGroup = 16 steps.
  const maxSteps = antialias ? 18 : 16;

  for (let failStep = 1; failStep <= maxSteps; failStep++) {
    test(`#3908 ensureTargets (AA=${antialias}) rolls back partial allocations at step ${failStep}/${maxSteps}, leaves no dangling ref, and recovers cleanly`, () => {
      const harness = createTrackedGpuHarness({
        throwOnDestroyLabels: new Set(['viewer msaa', 'viewer scene', 'viewer oit accum msaa', 'viewer oit accum']),
      });
      const { viewer } = harness.makeViewer({ antialias });
      const baseResourceCount = harness.created.length;

      // 1. Initial 128x96 allocation (targets + capSamples + OIT + bloom + focus).
      const initialTargets = viewer.ensureTargets(128, 96);
      viewer.ensureCapSamples(initialTargets);
      const initialOit = viewer.ensureOit(128, 96);
      viewer.bloomChain = ensureBloomChain(
        harness.device,
        viewer.bloomPipelines,
        viewer.rampSampler,
        initialTargets,
        null,
        (scene, mask, depth, bloom, focus) => viewer.outputGroup(scene, mask, depth, bloom, focus),
      );
      const focusColor = harness.device.createTexture({ size: [64, 48], label: 'viewer focus half' });
      const focusParams = harness.device.createBuffer({ size: 80, label: 'viewer focus params' });
      viewer.focusPass = { targets: initialTargets, color: focusColor, params: focusParams, group: {}, bloom: viewer.black, output: {} };
      const initialOwned = harness.created.slice(baseResourceCount);

      // 2. Resize to 256x192 fails at failStep.
      harness.reset({ nextFailAtStep: failStep });
      const beforeResizeCount = harness.created.length;
      assert.throws(
        () => viewer.ensureTargets(256, 192),
        new RegExp(`GPU OOM at step ${failStep}`),
      );

      // Zero dangling refs on viewer.
      assert.equal(viewer.targets, null, 'viewer.targets must be null after failed reallocation');
      assert.equal(viewer.bloomChain, null, 'viewer.bloomChain must be detached on failed resize');
      assert.equal(viewer.focusPass, null, 'viewer.focusPass must be detached on failed resize');
      assert.equal(viewer.oit, null, 'mismatched viewer.oit must be detached on failed resize');

      // Every old resource was destroyed exactly once despite throwing destroy() on the first texture.
      for (const r of initialOwned) {
        assert.equal(r.destroyed, 1, `old resource ${r.label} must be destroyed once`);
      }
      // Every partially allocated new resource was rolled back exactly once (zero GPU leak).
      for (const r of harness.created.slice(beforeResizeCount)) {
        assert.equal(r.destroyed, 1, `partial resource ${r.label} at step ${failStep} must be rolled back once`);
      }

      // 3. Returning to previous 128x96 allocates a fresh live target set (never returns destroyed old targets).
      harness.reset({ nextFailAtStep: 0 });
      const beforeRetryCount = harness.created.length;
      const recovered = viewer.ensureTargets(128, 96);
      assert.notEqual(recovered, initialTargets, 'retry at previous dimensions must not return destroyed targets');
      assert.equal(viewer.targets, recovered);
      const recoveredResources = harness.created.slice(beforeRetryCount);
      assert.equal(recoveredResources.length, antialias ? 6 : 5);
      for (const r of recoveredResources) {
        assert.equal(r.destroyed, 0, `recovered resource ${r.label} must be live`);
      }

      // 4. dispose() destroys recovered resources once and never double-destroys old/partial ones.
      viewer.dispose();
      viewer.dispose();
      assert.equal(viewer.targets, null);
      for (const r of initialOwned) {
        assert.equal(r.destroyed, 1, `old resource ${r.label} must never be double-destroyed on dispose`);
      }
      for (const r of recoveredResources) {
        assert.equal(r.destroyed, 1, `recovered resource ${r.label} must be destroyed once on dispose`);
      }
    });
  }

  test(`#3908 ensureTargets (AA=${antialias}) rolls back newly allocated textures when bindFrames() throws`, () => {
    const harness = createTrackedGpuHarness();
    const { viewer } = harness.makeViewer({ antialias });
    const first = viewer.ensureTargets(128, 96);
    const firstTexCount = harness.created.length;

    harness.reset({ nextFailAtStep: 0, nextFailBindFrames: true });
    assert.throws(() => viewer.ensureTargets(256, 192), /bindFrames GPU failure/);
    assert.equal(viewer.targets, null);
    for (const r of harness.created.slice(firstTexCount)) {
      assert.equal(r.destroyed, 1, `texture ${r.label} must be rolled back when bindFrames fails`);
    }
    assert.equal(first.scene.destroyed, 1);

    harness.reset({ nextFailAtStep: 0, nextFailBindFrames: false });
    const second = viewer.ensureTargets(128, 96);
    assert.notEqual(second, first);
    assert.equal(second.scene.destroyed, 0);
    viewer.dispose();
    assert.equal(second.scene.destroyed, 1);
  });
}

for (const antialias of [true, false]) {
  // With antialias=true: 4 textures + 4 createViews + 1 createBindGroup = 9 steps.
  // With antialias=false: 2 textures + 2 createViews + 1 createBindGroup = 5 steps.
  const maxSteps = antialias ? 9 : 5;

  for (let failStep = 1; failStep <= maxSteps; failStep++) {
    test(`#3908 ensureOit (AA=${antialias}) rolls back partial allocations at step ${failStep}/${maxSteps} and recovers on retry`, () => {
      const harness = createTrackedGpuHarness({
        throwOnDestroyLabels: new Set(['viewer oit accum msaa', 'viewer oit accum']),
      });
      const { viewer } = harness.makeViewer({ antialias });
      const baseCount = harness.created.length;

      const initialOit = viewer.ensureOit(128, 96);
      const initialResources = harness.created.slice(baseCount);
      assert.equal(initialResources.length, antialias ? 4 : 2);

      harness.reset({ nextFailAtStep: failStep });
      const beforeResizeCount = harness.created.length;
      assert.throws(
        () => viewer.ensureOit(256, 192),
        new RegExp(`GPU OOM at step ${failStep}`),
      );

      assert.equal(viewer.oit, null, 'viewer.oit must be null after failed reallocation');
      for (const r of initialResources) {
        assert.equal(r.destroyed, 1, `old OIT texture ${r.label} must be destroyed once`);
      }
      for (const r of harness.created.slice(beforeResizeCount)) {
        assert.equal(r.destroyed, 1, `partial OIT texture ${r.label} at step ${failStep} must be rolled back once`);
      }

      // Retry at previous dimensions 128x96 must allocate fresh live OIT targets.
      harness.reset({ nextFailAtStep: 0 });
      const beforeRetry = harness.created.length;
      const recoveredOit = viewer.ensureOit(128, 96);
      assert.notEqual(recoveredOit, initialOit);
      assert.equal(viewer.oit, recoveredOit);
      const recoveredResources = harness.created.slice(beforeRetry);
      assert.equal(recoveredResources.length, antialias ? 4 : 2);
      for (const r of recoveredResources) assert.equal(r.destroyed, 0);

      // dispose() destroys live OIT once and is idempotent.
      viewer.dispose();
      viewer.dispose();
      assert.equal(viewer.oit, null);
      for (const r of initialResources) assert.equal(r.destroyed, 1);
      for (const r of recoveredResources) assert.equal(r.destroyed, 1);
    });
  }
}

test('#3908 ensureCapSamples rolls back newly allocated MSAA cap probe on createView or bindFrames failure', () => {
  const harness = createTrackedGpuHarness();
  const { viewer } = harness.makeViewer({ antialias: true });
  const targets = viewer.ensureTargets(128, 96);

  // Failure on createView (step 2 after createTexture).
  harness.reset({ nextFailAtStep: 2 });
  const beforeViewFail = harness.created.length;
  assert.throws(() => viewer.ensureCapSamples(targets), /GPU OOM at step 2/);
  assert.equal(targets.capFrontSamples, null);
  assert.equal(targets.views.capFrontSamples, null);
  assert.equal(harness.created.slice(beforeViewFail).length, 1);
  assert.equal(harness.created[beforeViewFail].destroyed, 1);

  // Failure on bindFrames.
  harness.reset({ nextFailAtStep: 0, nextFailBindFrames: true });
  const beforeBindFail = harness.created.length;
  assert.throws(() => viewer.ensureCapSamples(targets), /bindFrames GPU failure/);
  assert.equal(targets.capFrontSamples, null);
  assert.equal(targets.views.capFrontSamples, null);
  assert.equal(harness.created[beforeBindFail].destroyed, 1);

  // Clean retry succeeds.
  harness.reset({ nextFailAtStep: 0, nextFailBindFrames: false });
  viewer.ensureCapSamples(targets);
  assert.ok(targets.capFrontSamples);
  assert.equal(targets.capFrontSamples.destroyed, 0);
  viewer.dispose();
  assert.equal(targets.capFrontSamples.destroyed, 1);
});

test('#3908 ensureBloom/releaseBloom and drawFocusPass/releaseFocus roll back mid-allocation and isolate destroy errors', () => {
  const harness = createTrackedGpuHarness({
    throwOnDestroyLabels: new Set(['viewer bloom 0', 'viewer focus half']),
  });
  const { viewer } = harness.makeViewer({ antialias: true });
  const t1 = viewer.ensureTargets(128, 96);

  // Build valid bloom chain for t1, then force failure while allocating bloom chain for new target t2.
  const b1 = viewer.ensureBloom(t1);
  const b1Resources = [...b1.levels, ...b1.params];
  const t2 = viewer.ensureTargets(256, 192);
  assert.equal(viewer.bloomChain, null);
  for (const r of b1Resources) assert.equal(r.destroyed, 1, 'old bloom resources must all be destroyed even if level 0 throws');

  // Inject failure partway through bloom allocation (after 2 levels + 1 uniform buffer).
  const beforeBloomFail = harness.created.length;
  harness.reset({ nextFailAtStep: 6 });
  assert.throws(() => viewer.ensureBloom(t2), /GPU OOM at step 6/);
  assert.equal(viewer.bloomChain, null);
  for (const r of harness.created.slice(beforeBloomFail)) {
    assert.equal(r.destroyed, 1, `partial bloom resource ${r.label} must be rolled back`);
  }

  // Test drawFocusPass rollback when buffer or bindGroup creation throws.
  const pipeline = { getBindGroupLayout: () => ({}) };
  const fakeEnc = { beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }) };
  const fakeCam = { projectionMatrix: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
  const beforeFocusFail = harness.created.length;
  harness.reset({ nextFailAtStep: 2 }); // step 1 = color texture, step 2 = params buffer throws
  assert.throws(
    () => drawFocusPass(
      harness.device, pipeline, null, new Float32Array(20), fakeEnc, t2, viewer.black, 1,
      fakeCam, { depthOfField: { focus: 5, blur: 4 } }, 1, true,
      (s, m, d, b, f) => viewer.outputGroup(s, m, d, b, f),
    ),
    /GPU OOM at step 2/,
  );
  assert.equal(harness.created[beforeFocusFail].destroyed, 1, 'focus color texture must be rolled back when params buffer throws');

  // releaseFocus isolates throwing color.destroy() and still destroys params and nulls focusPass.
  harness.reset({ nextFailAtStep: 0 });
  const fColor = harness.device.createTexture({ size: [64, 48], label: 'viewer focus half' });
  const fParams = harness.device.createBuffer({ size: 80, label: 'viewer focus params' });
  viewer.focusPass = { targets: t2, color: fColor, params: fParams, group: {}, bloom: viewer.black, output: {} };
  viewer.releaseFocus();
  assert.equal(viewer.focusPass, null);
  assert.equal(fColor.destroyed, 1);
  assert.equal(fParams.destroyed, 1);
  // releaseBloomChain null-safe idempotency
  assert.equal(releaseBloomChain(null), null);
});

test('#3908 atlasGroup and drawLightProbe detach old textures first and roll back on failure', () => {
  const harness = createTrackedGpuHarness({
    throwOnDestroyLabels: new Set(['viewer glyph atlas', 'viewer caps probe from the light']),
  });
  const { viewer } = harness.makeViewer({ antialias: true });

  // 1. atlasGroup: initial creation succeeds, then font change + failing createBindGroup rolls back new texture.
  viewer.atlasGroup();
  const firstAtlas = viewer.atlasGpu.texture;
  viewer.atlas = { font: 'sans-serif', fields: [], added: [] };
  const beforeAtlasFail = harness.created.length;
  harness.reset({ nextFailAtStep: 3 }); // 1=createTexture, 2=createView, 3=createBindGroup throws
  assert.throws(() => viewer.atlasGroup(), /GPU OOM at step 3/);
  assert.equal(viewer.atlasGpu, null);
  assert.equal(firstAtlas.destroyed, 1);
  assert.equal(harness.created[beforeAtlasFail].destroyed, 1);

  // 2. drawLightProbe: bindFrames throws after createTexture -> rolls back new probe and keeps lightProbe null.
  harness.reset({ nextFailAtStep: 0, nextFailBindFrames: false });
  const oldProbe = harness.device.createTexture({ size: [128, 128], label: 'viewer caps probe from the light' });
  viewer.lightProbe = oldProbe;
  viewer.shadowMapSize = 256;
  const beforeProbeFail = harness.created.length;
  harness.reset({ nextFailAtStep: 0, nextFailBindFrames: true });
  assert.throws(() => viewer.drawLightProbe({}, [], 0, 0), /bindFrames GPU failure/);
  assert.equal(viewer.lightProbe, null);
  assert.equal(oldProbe.destroyed, 1);
  assert.equal(harness.created[beforeProbeFail].destroyed, 1);
});

test('#3908 Viewer.dispose isolates throwing resource destroyers, cleans up every sibling resource once, and is idempotent', () => {
  const harness = createTrackedGpuHarness({
    throwOnDestroyLabels: new Set([
      'viewer msaa',
      'viewer oit accum msaa',
      'viewer bloom 0',
      'viewer focus half',
      'viewer glyph atlas',
      'viewer caps probe from the light',
      'viewer shadow maps',
      'viewer frame buffer',
    ]),
  });
  const { viewer } = harness.makeViewer({ antialias: true });
  const targets = viewer.ensureTargets(128, 96);
  viewer.ensureCapSamples(targets);
  viewer.ensureOit(128, 96);
  viewer.ensureBloom(targets);
  viewer.atlasGroup();
  viewer.focusPass = {
    targets,
    color: harness.device.createTexture({ size: [64, 48], label: 'viewer focus half' }),
    params: harness.device.createBuffer({ size: 80, label: 'viewer focus params' }),
    group: {},
    bloom: viewer.black,
    output: {},
  };
  viewer.lightProbe = harness.device.createTexture({ size: [256, 256], label: 'viewer caps probe from the light' });
  viewer.shadowMap = harness.device.createTexture({ size: [256, 256, 2], label: 'viewer shadow maps' });
  viewer.shadowLayers = 2;

  const allTracked = harness.created.slice();

  // First dispose must NOT throw despite 8 different resources throwing inside destroy().
  viewer.dispose();
  assert.equal(viewer.targets, null);
  assert.equal(viewer.oit, null);
  assert.equal(viewer.bloomChain, null);
  assert.equal(viewer.focusPass, null);
  assert.equal(viewer.atlasGpu, null);
  assert.equal(viewer.lightProbe, null);
  assert.equal(viewer.shadowMap, null);
  assert.equal(viewer.shadowLayers, 0);
  assert.equal(harness.device.destroyed, 1);

  for (const r of allTracked) {
    assert.equal(r.destroyed, 1, `resource ${r.label} must be destroyed exactly once even when earlier destroy() calls throw`);
  }

  // Second dispose is a complete no-op (zero double-destroy).
  viewer.dispose();
  assert.equal(harness.device.destroyed, 1);
  for (const r of allTracked) {
    assert.equal(r.destroyed, 1, `resource ${r.label} must not be double-destroyed on repeated dispose()`);
  }
});
