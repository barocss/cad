import test from 'node:test';
import assert from 'node:assert/strict';
import { PathTraceSession } from '../dist/viewer/path-trace.js';
import { EnvImportanceCdfCache } from '../dist/viewer/path-trace-temporal.js';
import { Camera } from '../dist/viewer/camera.js';
import { Geometry, ImageTexture, Mesh } from '../dist/viewer/scene.js';
import { prepareGeometry } from '../dist/viewer/geometry.js';

const owner = { requestRender() {}, sceneMoved() {} };

function makeSnapshot(withEnvMap = false) {
  const geometry = new Geometry(prepareGeometry({ positions: [0, 0, 0, 2, 0, 0, 0, 2, 0] }), owner);
  const envData = new Uint8Array(8 * 4 * 4);
  for (let i = 0; i < 32; i++) {
    envData[i * 4] = i === 10 ? 255 : 40;
    envData[i * 4 + 1] = i === 10 ? 240 : 50;
    envData[i * 4 + 2] = i === 10 ? 220 : 70;
    envData[i * 4 + 3] = 255;
  }
  const map = withEnvMap ? new ImageTexture({ width: 8, height: 4, data: envData }, owner) : null;
  return {
    meshes: [new Mesh(geometry, owner, 1, {})],
    camera: new Camera({ position: [0, 0, 5], target: [0, 0, 0] }),
    environment: map ? { map, mapIntensity: 1.5 } : {},
    lights: [],
    background: null,
    width: 4,
    height: 4,
    clipped: false,
  };
}

function makeFakeGpu() {
  const resources = [];
  const passLabels = [];
  const writeCalls = [];
  const bindGroups = [];
  const bufferCopies = [];

  const resource = (kind, descriptor) => {
    const data = kind === 'buffer' ? new ArrayBuffer(descriptor.size) : null;
    const item = {
      kind,
      label: descriptor.label,
      destroyed: 0,
      data,
      destroy() { this.destroyed++; },
      createView() { return { texture: this }; },
    };
    resources.push(item);
    return item;
  };

  const device = {
    limits: {
      maxTextureDimension2D: 4096,
      maxTextureArrayLayers: 256,
      maxBufferSize: 1 << 24,
      maxStorageBufferBindingSize: 1 << 24,
    },
    pushErrorScope() {},
    popErrorScope: async () => null,
    createShaderModule() { return { getCompilationInfo: async () => ({ messages: [] }) }; },
    createComputePipelineAsync: async (desc) => ({ label: desc.label, getBindGroupLayout: () => ({ pipelineLabel: desc.label }) }),
    createBuffer: (desc) => resource('buffer', desc),
    createTexture: (desc) => resource('texture', desc),
    createBindGroup: (desc) => {
      bindGroups.push(desc);
      return desc;
    },
    createCommandEncoder() {
      const localLabels = [];
      return {
        beginComputePass(desc) {
          localLabels.push(desc.label);
          return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
        },
        copyBufferToBuffer(src, srcOff, dst, dstOff, size) {
          bufferCopies.push({ src: src.label, dst: dst.label, size });
        },
        copyTextureToBuffer() {},
        finish() { return { labels: localLabels }; },
      };
    },
    queue: {
      writeBuffer(buffer, offset, data) {
        const bytes = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);
        new Uint8Array(buffer.data).set(bytes, offset);
        writeCalls.push(buffer.label);
      },
      writeTexture() {},
      submit(cmds) {
        for (const cmd of cmds) passLabels.push(...cmd.labels);
      },
      onSubmittedWorkDone: async () => {},
    },
  };

  return { device, resources, passLabels, writeCalls, bindGroups, bufferCopies };
}

test('PathTraceSession wires interactive temporal reprojection pass, live setCamera(), and clean disposal', async () => {
  const fake = makeFakeGpu();
  const session = await PathTraceSession.create(
    fake.device,
    makeSnapshot(false),
    { temporalReprojection: true },
    () => {},
  );

  assert.equal(session.interactiveStats().temporalEnabled, true);
  assert.equal(session.interactiveStats().cameraUpdates, 0);

  await session.sample(2);
  assert.equal(session.samples, 2);
  assert.equal(session.interactiveStats().temporalFrames, 2);
  assert.deepEqual(fake.passLabels, [
    'progressive still sample',
    'temporal reprojection',
    'progressive still sample',
    'temporal reprojection',
  ]);

  // Verify displayGroup and atrous step 1 both read from 'trace temporal output' when temporalReprojection is enabled
  const atrousStep1Bg = fake.bindGroups.find((g) => g.layout?.pipelineLabel === 'viewer path trace a-trous');
  const displayBgs = fake.bindGroups.filter((g) => g.layout?.pipelineLabel === 'viewer path trace denoise/output');
  assert.equal(atrousStep1Bg?.entries[0]?.resource?.buffer?.label, 'trace temporal output');
  assert.equal(displayBgs[0]?.entries[0]?.resource?.buffer?.label, 'trace temporal output');
  assert.equal(displayBgs[1]?.entries[0]?.resource?.buffer?.label, 'trace denoise A');

  // Move camera interactively without recreating BVH/pipelines/textures — must snapshot temporal history!
  const resourceCountBefore = fake.resources.length;
  await session.setCamera({ position: [3, 2, 4], target: [0, 0, 0] });
  assert.equal(fake.resources.length, resourceCountBefore, 'setCamera allocates zero new GPU resources');
  assert.equal(session.samples, 0, 'resets progressive sample count on camera move');
  assert.equal(session.interactiveStats().cameraUpdates, 1);
  assert.deepEqual(
    fake.bufferCopies.map((c) => `${c.src}->${c.dst}`),
    [
      'trace temporal output->trace temporal history color',
      'trace guides->trace temporal history guide',
      'trace temporal output count->trace temporal history count',
    ],
    'setCamera snapshots temporal output, guides, and sample counts into history buffers',
  );

  await session.sample(1);
  assert.equal(session.samples, 1);
  assert.equal(session.interactiveStats().temporalFrames, 3);

  // Verify every temporal + base buffer is destroyed exactly once
  session.dispose();
  for (const r of fake.resources) {
    assert.equal(r.destroyed, 1, `resource ${r.label} destroyed cleanly`);
  }
});

test('PathTraceSession reuses cached HDRI MIS 2D CDF across session restarts via EnvImportanceCdfCache', async () => {
  const cache = new EnvImportanceCdfCache(4);
  const fake1 = makeFakeGpu();
  const s1 = await PathTraceSession.create(
    fake1.device,
    makeSnapshot(true),
    { envCdfCache: cache, envCacheKey: 'studio-hdri-v1' },
    () => {},
  );
  assert.equal(s1.interactiveStats().envCdfCacheHit, false, 'first session populates HDRI CDF cache');
  assert.equal(cache.stats().misses, 1);
  assert.equal(cache.stats().hits, 0);
  s1.dispose();

  const fake2 = makeFakeGpu();
  const s2 = await PathTraceSession.create(
    fake2.device,
    makeSnapshot(true),
    { envCdfCache: cache, envCacheKey: 'studio-hdri-v1' },
    () => {},
  );
  assert.equal(s2.interactiveStats().envCdfCacheHit, true, 'second session hits cached HDRI MIS CDF');
  assert.equal(cache.stats().hits, 1);
  assert.equal(cache.stats().misses, 1);
  s2.dispose();
});
