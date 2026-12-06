import test from 'node:test';
import assert from 'node:assert/strict';
import { Viewer } from '../dist/viewer/index.js';

function createTelemetryHarness() {
  const lostResolvers = [];
  const devices = [];

  const makeDevice = id => {
    let resolveLost;
    const lost = new Promise(resolve => { resolveLost = resolve; });
    lostResolvers.push(resolveLost);
    const device = {
      id,
      limits: { maxTextureDimension2D: 8192, maxBufferSize: 1 << 28 },
      onuncapturederror: null,
      lost,
      queue: {
        writeBuffer() {},
        writeTexture() {},
        copyExternalImageToTexture() {},
        submit() {},
        onSubmittedWorkDone: async () => {},
      },
      createBuffer(descriptor) {
        return {
          deviceId: id,
          size: descriptor.size,
          label: descriptor.label,
          destroy() {},
          mapAsync: async () => {},
          getMappedRange: () => new Uint8Array(descriptor.size).buffer,
          unmap() {},
        };
      },
      createTexture(descriptor) {
        return {
          deviceId: id,
          width: descriptor.size?.[0] ?? 1,
          height: descriptor.size?.[1] ?? 1,
          format: descriptor.format ?? 'rgba8unorm',
          label: descriptor.label,
          createView: () => ({}),
          destroy() {},
        };
      },
      createSampler: () => ({}),
      createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: descriptor => ({ deviceId: id, label: descriptor.label }),
      createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
      createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
      createCommandEncoder: () => ({
        beginRenderPass: () => ({
          setPipeline() {},
          setViewport() {},
          setScissorRect() {},
          setBindGroup() {},
          setVertexBuffer() {},
          setIndexBuffer() {},
          draw() {},
          drawIndexed() {},
          end() {},
        }),
        beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
        copyTextureToBuffer() {},
        copyTextureToTexture() {},
        finish: () => ({}),
      }),
      pushErrorScope() {},
      popErrorScope: async () => null,
      destroy() {},
    };
    devices.push(device);
    return device;
  };

  const gpu = {
    requestAdapter: async () => ({
      requestDevice: async () => makeDevice(devices.length),
    }),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  };

  const pendingFrames = new Map();
  let nextFrame = 1;
  const canvas = {
    width: 128,
    height: 96,
    clientWidth: 128,
    clientHeight: 96,
    getContext() {
      return {
        configure() {},
        unconfigure() {},
        getCurrentTexture: () => ({ createView: () => ({}), destroy() {} }),
      };
    },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 128, height: 96 }),
  };

  return {
    devices,
    lostResolvers,
    gpu,
    canvas,
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: cb => {
      const id = nextFrame++;
      pendingFrames.set(id, cb);
      return id;
    },
    cancelAnimationFrame: id => pendingFrames.delete(id),
    runFrames: () => {
      const list = [...pendingFrames.entries()];
      pendingFrames.clear();
      for (const [, cb] of list) cb(performance.now());
    },
  };
}

async function withHarnessGlobals(h, fn) {
  const keys = ['navigator', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const saved = new Map(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { gpu: h.gpu } });
    Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: h.ResizeObserver });
    Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: h.requestAnimationFrame });
    Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: h.cancelAnimationFrame });
    return await fn();
  } finally {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  }
}

test('Viewer.resourceStats tracks geometries, textures, instanced meshes, pipelines, and estimated GPU bytes', async () => {
  const h = createTelemetryHarness();
  await withHarnessGlobals(h, async () => {
    const viewer = await Viewer.create(h.canvas, { controls: false, autoResize: false, pixelRatio: 1 });
    const initial = viewer.resourceStats();
    assert.equal(initial.ready, true);
    assert.equal(initial.recovering, false);
    assert.equal(initial.disposed, false);
    assert.equal(initial.geometries.count, 0);
    assert.equal(initial.textures.count, 0);
    assert.equal(initial.meshes.total, 0);
    assert.ok(initial.pipelines.surface > 0);
    assert.ok(initial.pipelines.total >= initial.pipelines.surface);
    assert.ok(initial.objectBufferBytes > 0);

    const tex = viewer.createTexture({ width: 16, height: 16, data: new Uint8Array(16 * 16 * 4).fill(255) });
    const mesh = viewer.add(
      {
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2],
      },
      {
        material: { color: [0.4, 0.6, 0.9], map: tex },
        instances: { transforms: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
      },
    );

    const frame = viewer.frame();
    h.runFrames();
    await frame;

    const afterRender = viewer.resourceStats();
    assert.equal(afterRender.geometries.count, 1);
    assert.equal(afterRender.geometries.gpuCount, 1);
    assert.ok(afterRender.geometries.estimatedBytes > 0);
    assert.equal(afterRender.textures.count, 1);
    assert.equal(afterRender.textures.gpuCount, 1);
    assert.ok(afterRender.textures.estimatedBytes > 0);
    assert.equal(afterRender.meshes.total, 1);
    assert.equal(afterRender.meshes.visible, 1);
    assert.equal(afterRender.meshes.instanced, 1);
    assert.ok(afterRender.meshes.instanceBufferBytes > 0);
    assert.ok(afterRender.estimatedGpuBytes > initial.estimatedGpuBytes);

    mesh.visible = false;
    assert.equal(viewer.resourceStats().meshes.visible, 0);

    viewer.remove(mesh);
    assert.equal(viewer.resourceStats().meshes.total, 0);

    viewer.dispose();
    const afterDispose = viewer.resourceStats();
    assert.equal(afterDispose.disposed, true);
    assert.equal(afterDispose.ready, false);
    assert.equal(afterDispose.geometries.count, 0);
    assert.equal(afterDispose.textures.count, 0);
  });
});

test('ViewerOptions.onDeviceLost and onRecover fire in order and throwing onDeviceLost does not block recovery', async () => {
  const h = createTelemetryHarness();
  await withHarnessGlobals(h, async () => {
    const events = [];
    const savedError = console.error;
    console.error = () => {};
    try {
      const viewer = await Viewer.create(h.canvas, {
        controls: false,
        autoResize: false,
        pixelRatio: 1,
        onDeviceLost: info => {
          events.push({ type: 'lost', reason: info.reason, message: info.message });
          throw new Error('host callback boom');
        },
        onRecover: () => {
          events.push({ type: 'recovered' });
        },
      });

      h.lostResolvers[0]({ reason: 'destroyed', message: 'simulated gpu reset' });
      await Promise.resolve();
      const pending = viewer.recovery;
      assert.ok(pending);
      assert.equal(viewer.resourceStats().recovering, true);
      await pending;

      assert.deepEqual(events, [
        { type: 'lost', reason: 'destroyed', message: 'simulated gpu reset' },
        { type: 'recovered' },
      ]);
      const stats = viewer.resourceStats();
      assert.equal(stats.ready, true);
      assert.equal(stats.recovering, false);
      assert.equal(stats.deviceLosses, 1);

      viewer.dispose();
    } finally {
      console.error = savedError;
    }
  });
});
