import test from 'node:test';
import assert from 'node:assert/strict';
import { Viewer } from '../dist/viewer/index.js';

function createRecoveryHarness() {
  const stats = {
    adapters: 0,
    devices: 0,
    submits: 0,
    buffers: 0,
    textures: 0,
    drawCalls: 0,
    writes: 0,
    listeners: new Map(),
  };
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
        writeBuffer(buf) {
          stats.writes++;
          buf.writes = (buf.writes ?? 0) + 1;
        },
        writeTexture() { stats.writes++; },
        copyExternalImageToTexture() { stats.writes++; },
        submit() { stats.submits++; },
        onSubmittedWorkDone: async () => {},
      },
      createBuffer(descriptor) {
        stats.buffers++;
        return { deviceId: id, size: descriptor.size, label: descriptor.label, writes: 0, destroy() {}, mapAsync: async () => {}, getMappedRange: () => new Uint8Array(descriptor.size).buffer, unmap() {} };
      },
      createTexture(descriptor) {
        stats.textures++;
        return { deviceId: id, width: descriptor.size?.[0] ?? 1, height: descriptor.size?.[1] ?? 1, format: descriptor.format ?? 'rgba8unorm', label: descriptor.label, createView: () => ({}), destroy() {} };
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
          draw() { stats.drawCalls++; },
          drawIndexed() { stats.drawCalls++; },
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
    requestAdapter: async () => {
      stats.adapters++;
      return {
        requestDevice: async () => {
          stats.devices++;
          return makeDevice(stats.devices - 1);
        },
      };
    },
    getPreferredCanvasFormat: () => 'bgra8unorm',
  };

  const canvasListeners = new Map();
  const pendingFrames = new Map();
  let nextFrame = 1;
  const canvas = {
    width: 128,
    height: 96,
    clientWidth: 128,
    clientHeight: 96,
    getContext(kind) {
      assert.equal(kind, 'webgpu');
      return {
        configure() {},
        unconfigure() {},
        getCurrentTexture: () => ({ createView: () => ({}), destroy() {} }),
      };
    },
    addEventListener(type, fn) {
      let set = canvasListeners.get(type);
      if (!set) { set = new Set(); canvasListeners.set(type, set); }
      set.add(fn);
      stats.listeners.set(type, set.size);
    },
    removeEventListener(type, fn) {
      const set = canvasListeners.get(type);
      set?.delete(fn);
      stats.listeners.set(type, set?.size ?? 0);
    },
    dispatchEvent(type, extra = {}) {
      let defaultPrevented = false;
      const evt = { type, preventDefault() { defaultPrevented = true; }, get defaultPrevented() { return defaultPrevented; }, ...extra };
      for (const fn of [...(canvasListeners.get(type) ?? [])]) fn(evt);
      return evt;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 128, height: 96 }),
  };

  const requestAnimationFrame = cb => {
    const id = nextFrame++;
    pendingFrames.set(id, cb);
    return id;
  };
  const cancelAnimationFrame = id => pendingFrames.delete(id);
  const runFrames = () => {
    const list = [...pendingFrames.entries()];
    pendingFrames.clear();
    for (const [, cb] of list) cb(performance.now());
  };

  return {
    stats,
    devices,
    lostResolvers,
    gpu,
    canvas,
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame,
    cancelAnimationFrame,
    runFrames,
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

test('Viewer recovers in place after GPUDevice.lost, re-uploads active scene meshes, and renders recovery frame', async () => {
  const h = createRecoveryHarness();
  await withHarnessGlobals(h, async () => {
    const viewer = await Viewer.create(h.canvas, { controls: false, autoResize: false, pixelRatio: 1, background: [0.1, 0.1, 0.1] });
    const tex = viewer.createTexture({ width: 2, height: 2, data: new Uint8Array(16).fill(255) });
    const tri = viewer.add({
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
    }, {
      instances: { transforms: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    });
    tri.geometry.setScalars([0, 0.5, 1], 'vertex');
    tri.colorMap = { stops: [[0, '#0000ff'], [1, '#ff0000']] };
    const plainTri = viewer.add({
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
    }, { material: { color: [0.8, 0.2, 0.2], map: tex } });
    const lines = viewer.add({ positions: [0, 0, 0, 1, 1, 0], topology: 'lines' });

    const frameBefore = viewer.frame();
    h.runFrames();
    await frameBefore;
    assert.equal(tri.geometry.gpu.device, h.devices[0]);
    assert.equal(tri.instances.device, h.devices[0]);
    assert.equal(tex.gpu.device, h.devices[0]);
    const drawsBefore = h.stats.drawCalls;
    assert.ok(drawsBefore > 0);

    let recoveredCallback = 0;
    viewer.onRecover = () => { recoveredCallback++; };

    // Simulate GPU device loss on active device 0.
    h.lostResolvers[0]({ reason: 'destroyed', message: 'simulated metal device reset' });
    await Promise.resolve();
    const pending = viewer.recovery;
    assert.ok(pending, 'expected Viewer.recovery promise after device loss');
    await pending;

    assert.equal(viewer.ready, true);
    assert.equal(viewer.stats.deviceLosses, 1);
    assert.equal(recoveredCallback, 1);
    assert.equal(h.devices.length, 2);
    assert.notEqual(viewer.computeDevice, h.devices[0]);

    // Active meshes, scalars, instances, and textures must be proactively re-uploaded on replacement device 1.
    assert.equal(tri.geometry.gpu.device, h.devices[1]);
    assert.equal(tri.geometry.scalarGpu.device, h.devices[1]);
    assert.equal(tri.instances.device, h.devices[1]);
    assert.equal(plainTri.geometry.gpu.device, h.devices[1]);
    assert.equal(plainTri.materialState === null || plainTri.materialState.device === h.devices[1], true);
    assert.equal(tex.gpu.device, h.devices[1]);
    assert.equal(lines.geometry.gpu.device, h.devices[1]);

    // Render and capture recovery frame cleanly on the replacement device.
    const frameAfter = viewer.frame();
    h.runFrames();
    await frameAfter;
    assert.ok(h.stats.drawCalls > drawsBefore);

    const shot = await viewer.capture();
    assert.equal(shot.width, 128);
    assert.equal(shot.height, 96);

    viewer.dispose();
    assert.equal(h.stats.listeners.get('webglcontextlost') ?? 0, 0);
    assert.equal(h.stats.listeners.get('webglcontextrestored') ?? 0, 0);
  });
});

test('Viewer handles webglcontextlost and webglcontextrestored events with in-place re-upload and cleanup', async () => {
  const h = createRecoveryHarness();
  await withHarnessGlobals(h, async () => {
    const viewer = await Viewer.create(h.canvas, { controls: false, autoResize: false, pixelRatio: 1 });
    const mesh = viewer.add({
      positions: [0, 0, 0, 2, 0, 0, 0, 2, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
    });
    const first = viewer.frame();
    h.runFrames();
    await first;

    const lostEvt = h.canvas.dispatchEvent('webglcontextlost');
    assert.equal(lostEvt.defaultPrevented, true);
    assert.equal(viewer.ready, false);
    assert.equal(mesh.geometry.gpu, null);

    h.canvas.dispatchEvent('webglcontextrestored');
    await Promise.resolve();
    await viewer.recovery;

    assert.equal(viewer.ready, true);
    assert.equal(h.devices.length, 2);
    assert.equal(mesh.geometry.gpu.device, h.devices[1]);

    const after = viewer.frame();
    h.runFrames();
    await after;

    viewer.dispose();
    assert.equal(h.stats.listeners.get('webglcontextlost') ?? 0, 0);
    assert.equal(h.stats.listeners.get('webglcontextrestored') ?? 0, 0);
  });
});
