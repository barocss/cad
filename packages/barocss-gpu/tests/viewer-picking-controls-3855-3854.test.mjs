import test from 'node:test';
import assert from 'node:assert/strict';
import { allocatePickTargets, destroyPickTargets } from '../dist/viewer/viewer-picking.js';
import { Viewer } from '../dist/viewer/viewer.js';
import { Camera } from '../dist/viewer/camera.js';
import { OrbitControls } from '../dist/viewer/controls.js';

function createTrackedGpuDevice({ failAtStep = 0, throwOnRollbackDestroy = false, throwOnExistingDestroy = false } = {}) {
  let step = 0;
  const created = [];
  const nextResource = (kind, label, size) => {
    const rec = {
      kind,
      label,
      size,
      destroyed: 0,
      createView() {
        step++;
        if (failAtStep === step) throw new Error(`GPU OOM at step ${step} (${label}.createView)`);
        return { label: `${label}.view` };
      },
      destroy() {
        rec.destroyed++;
        if (throwOnRollbackDestroy && rec.size?.[0] === 256 && rec.label === 'pick id') {
          throw new Error('secondary rollback destroy error');
        }
        if (throwOnExistingDestroy && rec.size?.[0] === 128 && rec.label === 'pick id') {
          throw new Error('existing destroy error');
        }
      },
    };
    created.push(rec);
    return rec;
  };
  const device = {
    createTexture(descriptor) {
      step++;
      if (failAtStep === step) throw new Error(`GPU OOM at step ${step} (${descriptor.label})`);
      return nextResource('texture', descriptor.label, descriptor.size);
    },
    createBuffer(descriptor) {
      step++;
      if (failAtStep === step) throw new Error(`GPU OOM at step ${step} (${descriptor.label})`);
      return nextResource('buffer', descriptor.label, [descriptor.size]);
    },
    destroy() {},
  };
  return {
    device,
    created,
    resetSteps(nextFailAtStep) {
      step = 0;
      failAtStep = nextFailAtStep;
    },
  };
}

function createFakeElement() {
  const listeners = new Map();
  const captured = [];
  const released = [];
  return {
    clientWidth: 800,
    clientHeight: 600,
    captured,
    released,
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
    setPointerCapture(id) {
      captured.push(id);
    },
    releasePointerCapture(id) {
      released.push(id);
    },
    getBoundingClientRect() {
      return { left: 10, top: 20, width: 800, height: 600 };
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

for (let failStep = 1; failStep <= 9; failStep++) {
  test(`#3855 allocatePickTargets rolls back partial allocations with zero leaks and keeps existing live when step ${failStep}/9 throws`, () => {
    const harness = createTrackedGpuDevice({ throwOnRollbackDestroy: failStep >= 2 });
    const existing = allocatePickTargets(harness.device, 128, 96, null);
    assert.equal(harness.created.length, 5);
    const existingResources = harness.created.slice();

    harness.resetSteps(failStep);
    assert.throws(
      () => allocatePickTargets(harness.device, 256, 192, existing),
      new RegExp(`GPU OOM at step ${failStep}`),
    );

    // Every partially created new resource MUST be destroyed exactly once (zero GPU leaks).
    const partialNew = harness.created.slice(5);
    for (const r of partialNew) {
      assert.equal(r.destroyed, 1, `partial resource ${r.label} at step ${failStep} must be destroyed once`);
    }

    // Existing resources MUST remain untouched (destroyCount === 0, zero dangling references!).
    for (const r of existingResources) {
      assert.equal(r.destroyed, 0, `existing resource ${r.label} must remain live after failed resize`);
    }

    // Reusing existing at 128x96 returns the live target without allocating.
    harness.resetSteps(0);
    const reused = allocatePickTargets(harness.device, 128, 96, existing);
    assert.equal(reused, existing);

    // Clean disposal destroys every original resource exactly once.
    destroyPickTargets(existing);
    for (const r of existingResources) {
      assert.equal(r.destroyed, 1, `existing resource ${r.label} must be destroyed once on cleanup`);
    }
  });
}

test('#3855 allocatePickTargets destroys existing resources exactly once only after new allocation succeeds', () => {
  const harness = createTrackedGpuDevice({ throwOnExistingDestroy: true });
  const first = allocatePickTargets(harness.device, 128, 96, null);
  const firstResources = harness.created.slice();

  harness.resetSteps(0);
  const second = allocatePickTargets(harness.device, 256, 192, first);
  assert.notEqual(second, first);
  assert.equal(second.width, 256);
  assert.equal(second.height, 192);

  // All 5 old resources are destroyed once even when the first destroy() throws.
  for (const r of firstResources) {
    assert.equal(r.destroyed, 1, `old resource ${r.label} must be destroyed once after swap`);
  }
  const secondResources = harness.created.slice(5);
  assert.equal(secondResources.length, 5);
  for (const r of secondResources) {
    assert.equal(r.destroyed, 0, `new resource ${r.label} must stay live`);
  }
});

test('#3855 Viewer.ensurePickTargets and dispose never retain destroyed pickTargets or double-destroy on resize failure', () => {
  const harness = createTrackedGpuDevice();
  const viewer = Object.create(Viewer.prototype);
  Object.assign(viewer, {
    disposed: false,
    device: harness.device,
    canvas: { width: 128, height: 96, clientWidth: 128, clientHeight: 96 },
    pickTargets: null,
    renderTargets: new Set(),
    pathTraces: new Set(),
    geometries: new Set(),
    meshes: [],
    textures: new Set(),
    shadowFrameBuffers: [],
    shadowFrameGroups: [],
    shadowCapGroups: [],
    zeroUVBuffers: [],
    waiters: [],
    controls: null,
    resizeObserver: null,
    onCanvasContextLost: null,
    onCanvasContextRestored: null,
    contextConfigured: false,
    cancelScheduled() {},
    releaseBloom() {},
    releaseFocus() {},
  });

  // 1. Initial 128x96 allocation succeeds.
  const initial = viewer.ensurePickTargets();
  assert.equal(viewer.pickTargets, initial);
  const initialResources = harness.created.slice();
  assert.equal(initialResources.length, 5);

  // 2. Resize to 256x192 fails mid-allocation at step 3 (pick instance) & step 5 (pick read).
  viewer.canvas.width = 256;
  viewer.canvas.height = 192;
  for (const failAt of [3, 5]) {
    const beforeCount = harness.created.length;
    harness.resetSteps(failAt);
    assert.throws(() => viewer.ensurePickTargets(), /GPU OOM/);
    for (const leaked of harness.created.slice(beforeCount)) {
      assert.equal(leaked.destroyed, 1, `partial resource ${leaked.label} must not leak`);
    }
    assert.equal(viewer.pickTargets, initial, 'viewer.pickTargets must still reference the live 128x96 target');
    for (const orig of initialResources) {
      assert.equal(orig.destroyed, 0, `original resource ${orig.label} must still be live`);
    }
  }

  // 3. Reverting canvas to 128x96 reuses the live target safely.
  viewer.canvas.width = 128;
  viewer.canvas.height = 96;
  harness.resetSteps(0);
  assert.equal(viewer.ensurePickTargets(), initial);

  // 4. dispose() releases every original resource exactly once and nulls pickTargets.
  viewer.dispose();
  assert.equal(viewer.pickTargets, null);
  for (const orig of initialResources) {
    assert.equal(orig.destroyed, 1, `original resource ${orig.label} must be destroyed exactly once on dispose`);
  }
});

test('#3854 OrbitControls ignores settled async wheel pointAt Promises after dispose() or enabled=false without unhandled rejections', async () => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    // 1. Async resolve AND reject after dispose()
    const el1 = createFakeElement();
    const cam1 = new Camera({ position: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0] });
    const startPos1 = [...cam1.position];
    const startTarget1 = [...cam1.target];
    let disposed1 = false;
    let onChangeCalls1 = 0;
    const pResolve = deferred();
    const pReject = deferred();
    let callIdx = 0;
    const controls1 = new OrbitControls(
      el1,
      () => cam1,
      () => {
        onChangeCalls1++;
        if (disposed1) throw new Error('Viewer already disposed');
      },
      { pointAt: () => (callIdx++ === 0 ? pResolve.promise : pReject.promise) },
    );

    el1.dispatch('wheel', { deltaMode: 0, deltaY: -100, clientX: 410, clientY: 320, preventDefault() {} });
    el1.dispatch('wheel', { deltaMode: 0, deltaY: -100, clientX: 410, clientY: 320, preventDefault() {} });
    disposed1 = true;
    controls1.dispose();

    pResolve.resolve([1, 2, 0]);
    pReject.reject(new Error('device lost'));
    await new Promise(r => setImmediate(r));

    assert.equal(onChangeCalls1, 0, 'onChange must not fire after dispose()');
    assert.deepEqual(cam1.position, startPos1, 'camera.position must not mutate after dispose()');
    assert.deepEqual(cam1.target, startTarget1, 'camera.target must not mutate after dispose()');
    assert.equal(unhandled.length, 0, 'must not trigger unhandledRejection');

    // 2. Async resolve AND reject while enabled = false
    const el2 = createFakeElement();
    const cam2 = new Camera({ position: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0] });
    const startPos2 = [...cam2.position];
    let onChangeCalls2 = 0;
    const p2a = deferred();
    const p2b = deferred();
    let idx2 = 0;
    const controls2 = new OrbitControls(
      el2,
      () => cam2,
      () => { onChangeCalls2++; },
      { pointAt: () => (idx2++ === 0 ? p2a.promise : p2b.promise) },
    );

    el2.dispatch('wheel', { deltaMode: 0, deltaY: -100, clientX: 410, clientY: 320, preventDefault() {} });
    el2.dispatch('wheel', { deltaMode: 0, deltaY: -100, clientX: 410, clientY: 320, preventDefault() {} });
    controls2.enabled = false;
    p2a.resolve([2, 0, 0]);
    p2b.reject(new Error('cancelled'));
    await new Promise(r => setImmediate(r));

    assert.equal(onChangeCalls2, 0, 'onChange must not fire while enabled=false');
    assert.deepEqual(cam2.position, startPos2, 'camera must not mutate while enabled=false');

    // 3. Re-enabled normal async wheel still works cleanly
    controls2.enabled = true;
    const p2c = deferred();
    idx2 = 0;
    const el3 = createFakeElement();
    const cam3 = new Camera({ position: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0] });
    let onChangeCalls3 = 0;
    const controls3 = new OrbitControls(
      el3,
      () => cam3,
      () => { onChangeCalls3++; },
      { pointAt: () => p2c.promise },
    );
    el3.dispatch('wheel', { deltaMode: 0, deltaY: -100, clientX: 410, clientY: 320, preventDefault() {} });
    p2c.resolve([0, 0, 0]);
    await new Promise(r => setImmediate(r));
    assert.equal(onChangeCalls3, 1);
    assert.ok(cam3.distance < 10, 'live enabled async wheel zooms toward anchor');

    controls2.dispose();
    controls3.dispose();
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('#3854 OrbitControls stops active drag immediately and releases capture when enabled=false or dispose() occurs mid-drag', () => {
  const el = createFakeElement();
  const cam = new Camera({ position: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0] });
  let onChangeCalls = 0;
  const controls = new OrbitControls(el, () => cam, () => { onChangeCalls++; });

  // Begin orbit drag
  el.dispatch('pointerdown', { button: 0, shiftKey: false, pointerId: 7, clientX: 100, clientY: 100 });
  assert.deepEqual(el.captured, [7]);

  // Move while enabled -> camera orbits
  el.dispatch('pointermove', { pointerId: 7, clientX: 140, clientY: 110 });
  assert.equal(onChangeCalls, 1);
  const posAfterFirstMove = [...cam.position];

  // Disable mid-drag -> next pointermove must stop orbiting and release pointer capture
  controls.enabled = false;
  el.dispatch('pointermove', { pointerId: 7, clientX: 220, clientY: 160 });
  assert.equal(onChangeCalls, 1, 'pointermove after enabled=false must not invoke onChange');
  assert.deepEqual(cam.position, posAfterFirstMove, 'camera must not move after enabled=false');
  assert.deepEqual(el.released, [7], 'active pointer capture must be released when drag aborts');

  // Re-enabling without a new pointerdown must NOT resume the aborted drag
  controls.enabled = true;
  el.dispatch('pointermove', { pointerId: 7, clientX: 280, clientY: 190 });
  assert.equal(onChangeCalls, 1, 'aborted drag must not resume upon re-enabling');
  assert.deepEqual(cam.position, posAfterFirstMove);

  // Start a new pan drag then dispose() mid-drag -> capture released & listeners removed
  el.dispatch('pointerdown', { button: 2, shiftKey: false, pointerId: 9, clientX: 200, clientY: 200 });
  assert.deepEqual(el.captured, [7, 9]);
  controls.dispose();
  assert.deepEqual(el.released, [7, 9], 'dispose() mid-drag must release active pointer capture');
  assert.equal(el.listenerCount('pointermove'), 0);
  assert.equal(el.listenerCount('wheel'), 0);
});
