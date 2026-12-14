import test from 'node:test';
import assert from 'node:assert/strict';
import { Viewer, ViewerError } from '../dist/viewer/viewer.js';
import { ViewerRenderTarget } from '../dist/viewer/render-target.js';
import { PathTraceSession } from '../dist/viewer/path-trace.js';

function makeTrackedResource(label, { throwOnDestroy = false } = {}) {
  const rec = {
    label,
    destroyed: 0,
    createView() { return { label: `${label}.view` }; },
    destroy() {
      rec.destroyed++;
      if (throwOnDestroy) throw new Error(`destroy failed on ${label}`);
    },
  };
  return rec;
}

test('#3928 ViewerRenderTarget.release isolates throwing texture.destroy() and always runs onRelease exactly once', () => {
  const released = [];
  const tex = makeTrackedResource('rt-tex', { throwOnDestroy: true });
  const device = { createTexture: () => tex };
  const rt = new ViewerRenderTarget(
    {},
    device,
    'bgra8unorm',
    32,
    24,
    () => {},
    t => released.push(t),
  );

  rt.invalidate('DEVICE_LOST');
  assert.equal(tex.destroyed, 1);
  assert.deepEqual(released, [rt]);

  // Repeated invalidate / dispose is idempotent (no double-destroy, no duplicate onRelease).
  rt.invalidate('DISPOSED');
  rt.dispose();
  assert.equal(tex.destroyed, 1);
  assert.equal(released.length, 1);
});

test('#3928 Viewer.dispose completes full GPU/DOM/waiter teardown even when renderTargets, pathTraces, controls, and resizeObserver throw', () => {
  const tex1 = makeTrackedResource('rt1', { throwOnDestroy: true });
  const tex2 = makeTrackedResource('rt2');
  const sceneTex = makeTrackedResource('scene');
  const oitTex = makeTrackedResource('oit');
  const deviceDestroyed = { count: 0 };
  const removedEvents = [];
  let waiterResolved = false;

  const owner = Object.create(Viewer.prototype);
  const rt1 = new ViewerRenderTarget(owner, { createTexture: () => tex1 }, 'bgra8unorm', 16, 16, () => {}, t => owner.renderTargets.delete(t));
  const rt2 = new ViewerRenderTarget(owner, { createTexture: () => tex2 }, 'bgra8unorm', 16, 16, () => {}, t => owner.renderTargets.delete(t));
  // Even a rogue target whose invalidate() itself throws must not abort sibling cleanup.
  const rogueTarget = { invalidate() { throw new Error('rogue target invalidate failed'); } };

  let pt2Disposed = 0;
  const pt1 = { dispose() { throw new Error('pathTrace 1 dispose failed'); } };
  const pt2 = { dispose() { pt2Disposed++; } };

  const onLost = () => {};
  const onRestored = () => {};

  Object.assign(owner, {
    disposed: false,
    device: {
      onuncapturederror: () => {},
      destroy() { deviceDestroyed.count++; },
    },
    canvas: {
      removeEventListener(type, fn) { removedEvents.push([type, fn]); },
    },
    renderTargets: new Set([rogueTarget, rt1, rt2]),
    pathTraces: new Set([pt1, pt2]),
    controls: { dispose() { throw new Error('controls dispose failed'); } },
    resizeObserver: { disconnect() { throw new Error('resizeObserver disconnect failed'); } },
    onCanvasContextLost: onLost,
    onCanvasContextRestored: onRestored,
    cancelScheduled() { throw new Error('cancelScheduled failed'); },
    geometries: new Set(),
    meshes: [],
    textures: new Set(),
    targets: { msaa: null, scene: sceneTex, depth: makeTrackedResource('depth'), mask: makeTrackedResource('mask'), maskDepth: makeTrackedResource('maskDepth'), capFront: makeTrackedResource('capFront'), capFrontSamples: null },
    pickTargets: null,
    oit: { accumMs: null, revealMs: null, accum: oitTex, reveal: makeTrackedResource('oitReveal') },
    atlasGpu: null,
    zeroUVBuffers: [],
    zeroUV: null,
    shadowFrameBuffers: [],
    shadowFrameGroups: [],
    shadowCapGroups: [],
    bloomChain: null,
    focusPass: null,
    lightProbe: null,
    shadowMap: null,
    shadowLayers: 0,
    contextConfigured: false,
    waiters: [{ resolve() { waiterResolved = true; }, reject() {} }],
  });

  owner.dispose();

  assert.equal(owner.disposed, true);
  assert.equal(owner.renderTargets.size, 0);
  assert.equal(owner.pathTraces.size, 0);
  assert.equal(tex1.destroyed, 1);
  assert.equal(tex2.destroyed, 1);
  assert.equal(pt2Disposed, 1);
  assert.equal(owner.controls, null);
  assert.equal(owner.resizeObserver, null);
  assert.equal(removedEvents.length, 2);
  assert.equal(sceneTex.destroyed, 1);
  assert.equal(oitTex.destroyed, 1);
  assert.equal(deviceDestroyed.count, 1);
  assert.equal(waiterResolved, true);

  // Second dispose is a complete no-op.
  owner.dispose();
  assert.equal(deviceDestroyed.count, 1);
  assert.equal(tex1.destroyed, 1);
  assert.equal(tex2.destroyed, 1);
});

test('#3928 Viewer.lose invalidates all resources and schedules recovery even when renderTargets and pathTraces throw', async () => {
  const tex1 = makeTrackedResource('loss-rt1', { throwOnDestroy: true });
  const tex2 = makeTrackedResource('loss-rt2');
  let pt2Disposed = 0;
  let startCalled = 0;
  let reuploadCalled = 0;
  let renderRequested = 0;
  let onDeviceLostCalled = 0;

  const owner = Object.create(Viewer.prototype);
  const rt1 = new ViewerRenderTarget(owner, { createTexture: () => tex1 }, 'bgra8unorm', 16, 16, () => {}, t => owner.renderTargets.delete(t));
  const rt2 = new ViewerRenderTarget(owner, { createTexture: () => tex2 }, 'bgra8unorm', 16, 16, () => {}, t => owner.renderTargets.delete(t));
  const pt1 = { dispose() { throw new Error('pathTrace loss dispose error'); } };
  const pt2 = { dispose() { pt2Disposed++; } };
  const geo = { gpu: { tag: 'old' }, scalarGpu: { tag: 'old' } };
  const tex = { gpu: { tag: 'old' } };
  const mesh = { dirty: false, materialState: { tag: 'old' }, mapState: { tag: 'old' }, instances: { buffer: {}, device: {} } };

  Object.assign(owner, {
    disposed: false,
    stats: { deviceLosses: 0 },
    renderTargets: new Set([rt1, rt2]),
    pathTraces: new Set([pt1, pt2]),
    geometries: new Set([geo]),
    textures: new Set([tex]),
    meshes: [mesh],
    shaders: new Map(),
    shadowCache: [{ length: 3 }],
    targets: { tag: 'old' },
    pickTargets: { tag: 'old' },
    oit: { tag: 'old' },
    atlasGpu: { tag: 'old' },
    zeroUV: { tag: 'old' },
    zeroUVBuffers: [{ tag: 'old' }],
    bloomChain: { tag: 'old' },
    focusPass: { tag: 'old' },
    focusPipeline: { tag: 'old' },
    shadowMap: { tag: 'old' },
    shadowLayers: 2,
    lightProbe: { tag: 'old' },
    contextConfigured: false,
    recovering: null,
    recoveryFailure: null,
    waiters: [],
    onDeviceLost() { onDeviceLostCalled++; },
    async start() { startCalled++; },
    reuploadActiveScene() { reuploadCalled++; },
    requestRender() { renderRequested++; },
  });

  owner.lose('simulated GPU loss', 'destroyed');

  assert.equal(owner.stats.deviceLosses, 1);
  assert.equal(onDeviceLostCalled, 1);
  assert.equal(owner.renderTargets.size, 0);
  assert.equal(owner.pathTraces.size, 0);
  assert.equal(tex1.destroyed, 1);
  assert.equal(tex2.destroyed, 1);
  assert.equal(pt2Disposed, 1);
  assert.equal(geo.gpu, null);
  assert.equal(tex.gpu, null);
  assert.equal(mesh.dirty, true);
  assert.equal(owner.targets, null);
  assert.equal(owner.oit, null);
  assert.equal(owner.shadowLayers, 0);
  assert.ok(owner.recovery instanceof Promise, 'Viewer.lose must still schedule recovery promise');

  await owner.recovery;
  assert.equal(startCalled, 1);
  assert.equal(reuploadCalled, 1);
  assert.equal(renderRequested, 1);
  assert.equal(owner.recovery, null);
});

test('#3928 ViewerRenderTarget.read preserves ViewerError/readback errors and isolates unmap/destroy', async () => {
  const runCase = async ({ invalidateDuringMap = null, throwGetMappedRange = false, rejectMapAsync = false, throwDestroy = true }) => {
    let unmapped = 0;
    let destroyed = 0;
    let rt;
    const pixels = new Uint8Array(256 * 2);
    pixels[0] = 10; pixels[1] = 20; pixels[2] = 30; pixels[3] = 255; // BGRA -> [30, 20, 10, 255]

    const device = {
      createTexture: () => makeTrackedResource('rt-read-tex'),
      createBuffer: () => ({
        async mapAsync() {
          if (rejectMapAsync) throw new Error('mapAsync rejected');
          if (invalidateDuringMap) rt.invalidate(invalidateDuringMap);
        },
        getMappedRange() {
          if (throwGetMappedRange) throw new Error('getMappedRange boom');
          return pixels.buffer;
        },
        unmap() { unmapped++; },
        destroy() {
          destroyed++;
          if (throwDestroy) throw new Error('buffer destroy boom');
        },
      }),
      createCommandEncoder: () => ({
        copyTextureToBuffer() {},
        finish: () => ({}),
      }),
      queue: { submit() {} },
    };

    rt = new ViewerRenderTarget({}, device, 'bgra8unorm', 1, 1, () => {}, () => {});
    rt.rendered(true);
    return { rt, getStats: () => ({ unmapped, destroyed }) };
  };

  // Case A: invalidated with DISPOSED during mapAsync + throwing destroy -> preserves ViewerError('DISPOSED') and unmaps + destroys.
  {
    const { rt, getStats } = await runCase({ invalidateDuringMap: 'DISPOSED', throwDestroy: true });
    await assert.rejects(
      () => rt.read(),
      err => err instanceof ViewerError && err.code === 'DISPOSED',
    );
    assert.deepEqual(getStats(), { unmapped: 1, destroyed: 1 });
  }

  // Case B: getMappedRange throws + throwing destroy -> preserves getMappedRange error and unmaps + destroys.
  {
    const { rt, getStats } = await runCase({ throwGetMappedRange: true, throwDestroy: true });
    await assert.rejects(() => rt.read(), /getMappedRange boom/);
    assert.deepEqual(getStats(), { unmapped: 1, destroyed: 1 });
  }

  // Case C: mapAsync rejects + throwing destroy -> does NOT call unmap(), still destroys, preserves mapAsync error.
  {
    const { rt, getStats } = await runCase({ rejectMapAsync: true, throwDestroy: true });
    await assert.rejects(() => rt.read(), /mapAsync rejected/);
    assert.deepEqual(getStats(), { unmapped: 0, destroyed: 1 });
  }

  // Case D: normal readback succeeds with exact BGRA->RGBA swizzle, unmaps once, destroys once.
  {
    const { rt, getStats } = await runCase({ throwDestroy: false });
    const img = await rt.read();
    assert.deepEqual(Array.from(img.data), [30, 20, 10, 255]);
    assert.deepEqual(getStats(), { unmapped: 1, destroyed: 1 });
  }
});

test('#3928 PathTraceSession.dispose and capture isolate throwing destroyers and preserve ViewerError on mid-capture disposal', async () => {
  // 1. PathTraceSession.dispose isolates throwing buffer & atlas destroyers and still removes itself.
  const b1 = makeTrackedResource('pt-buf-1', { throwOnDestroy: true });
  const b2 = makeTrackedResource('pt-buf-2');
  const atlas = makeTrackedResource('pt-atlas', { throwOnDestroy: true });
  const dataAtlas = makeTrackedResource('pt-data-atlas');
  const target = makeTrackedResource('pt-target');
  let removedArg = null;

  const session = Object.create(PathTraceSession.prototype);
  Object.assign(session, {
    dead: false,
    buffers: [b1, b2],
    blitPipelines: new Map([['bgra8unorm', {}]]),
    blitGroup: {},
    atlas,
    dataAtlas,
    target,
    stop() {},
    removed(s) { removedArg = s; },
  });

  session.dispose();
  assert.equal(b1.destroyed, 1);
  assert.equal(b2.destroyed, 1);
  assert.equal(atlas.destroyed, 1);
  assert.equal(dataAtlas.destroyed, 1);
  assert.equal(target.destroyed, 1);
  assert.equal(removedArg, session);
  assert.equal(session.buffers.length, 0);

  // Second dispose is idempotent.
  session.dispose();
  assert.equal(b1.destroyed, 1);
  assert.equal(b2.destroyed, 1);

  // 2. PathTraceSession.read preserves ViewerError('DISPOSED') when disposed during mapAsync and read.destroy() throws.
  let readUnmapped = 0;
  let readDestroyed = 0;
  const readSession = Object.create(PathTraceSession.prototype);
  Object.assign(readSession, {
    dead: false,
    count: 1,
    width: 2,
    height: 2,
    tail: Promise.resolve(),
    atrousSteps: [],
    displayPipeline: {},
    displayGroup: {},
    displayDenoisedGroup: {},
    target: makeTrackedResource('pt-read-target'),
    buffers: [],
    blitPipelines: new Map(),
    blitGroup: null,
    stop() {},
    removed() {},
    device: {
      queue: { writeBuffer() {}, submit() {} },
      createBuffer: () => ({
        async mapAsync() {
          readSession.dispose();
        },
        getMappedRange: () => new Uint8Array(256 * 2).buffer,
        unmap() { readUnmapped++; },
        destroy() {
          readDestroyed++;
          throw new Error('path trace read destroy boom');
        },
      }),
      createCommandEncoder: () => ({
        beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
        copyTextureToBuffer() {},
        finish: () => ({}),
      }),
    },
  });

  await assert.rejects(
    () => readSession.capture(false),
    err => err instanceof ViewerError && err.code === 'DISPOSED',
  );
  assert.equal(readUnmapped, 1);
  assert.equal(readDestroyed, 1);
});
