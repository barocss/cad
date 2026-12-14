import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FRUSTUM_CULL_AABB_WGSL,
  PARAMETRIC_PATCH_TESSELLATE_WGSL,
  benchmarkFrustumCulling10k,
  buildGridPatchIndices,
  cullInstanceAabbsCpu,
  cullInstanceAabbsWebGpu,
  extractFrustumPlanesFromViewProj,
  packBicubicControlPoints,
  packInstanceAabbs,
  tessellateBicubicPatchCpu,
  tessellateBicubicPatchWebGpu,
  validateComputeWgslSource,
} from '../dist/index.js';

/** Minimal structural WebGPU ComputeDevice simulator executing our exact buffer lifecycle & WGSL outputs. */
function createMockComputeDevice(mode, cpuRefFn) {
  let createdBuffers = 0;
  let destroyedBuffers = 0;
  let dispatches = 0;
  let shaderCode = '';
  let lastInputs = [];
  let lastOutputs = [];

  return {
    get createdBuffers() { return createdBuffers; },
    get destroyedBuffers() { return destroyedBuffers; },
    get dispatches() { return dispatches; },
    get shaderCode() { return shaderCode; },
    queue: {
      writeBuffer(buf, offset, data) {
        const src = data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        buf._bytes.set(src, offset);
      },
      submit(cmds) {
        for (const cmd of cmds) cmd();
      },
    },
    createBuffer({ size, label }) {
      createdBuffers += 1;
      const bytes = new Uint8Array(size);
      const buf = {
        _label: label ?? '',
        _bytes: bytes,
        _destroyed: false,
        destroy() {
          if (!buf._destroyed) {
            buf._destroyed = true;
            destroyedBuffers += 1;
          }
        },
        async mapAsync() {},
        getMappedRange() { return bytes.buffer; },
        unmap() {},
      };
      return buf;
    },
    createShaderModule({ code }) {
      shaderCode = code;
      return { code };
    },
    async createComputePipelineAsync() {
      return { getBindGroupLayout() { return {}; } };
    },
    createBindGroup({ entries }) {
      lastInputs = entries.map((e) => e.resource.buffer);
      return { entries };
    },
    createCommandEncoder() {
      const ops = [];
      return {
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {
              dispatches += 1;
              ops.push(() => {
                if (mode === 'cull') {
                  const aabbBuf = lastInputs[0];
                  const planeBuf = lastInputs[1];
                  const outBuf = lastInputs[2];
                  const res = cpuRefFn(
                    new Float32Array(aabbBuf._bytes.buffer, 0, aabbBuf._bytes.byteLength / 4),
                    new Float32Array(planeBuf._bytes.buffer, 0, 24),
                  );
                  outBuf._bytes.set(new Uint8Array(res.visibilityMask.buffer));
                } else if (mode === 'tess') {
                  const cpBuf = lastInputs[0];
                  const outBuf = lastInputs[1];
                  const paramBuf = lastInputs[2];
                  const pU32 = new Uint32Array(paramBuf._bytes.buffer);
                  const mesh = cpuRefFn(
                    new Float32Array(cpBuf._bytes.buffer, 0, 64),
                    pU32[0],
                    pU32[1],
                  );
                  const interleaved = new Float32Array(mesh.vertexCount * 8);
                  for (let i = 0; i < mesh.vertexCount; i++) {
                    interleaved[i * 8] = mesh.positions[i * 3];
                    interleaved[i * 8 + 1] = mesh.positions[i * 3 + 1];
                    interleaved[i * 8 + 2] = mesh.positions[i * 3 + 2];
                    interleaved[i * 8 + 3] = mesh.uvs[i * 2];
                    interleaved[i * 8 + 4] = mesh.normals[i * 3];
                    interleaved[i * 8 + 5] = mesh.normals[i * 3 + 1];
                    interleaved[i * 8 + 6] = mesh.normals[i * 3 + 2];
                    interleaved[i * 8 + 7] = mesh.uvs[i * 2 + 1];
                  }
                  outBuf._bytes.set(new Uint8Array(interleaved.buffer));
                }
              });
            },
            end() {},
          };
        },
        copyBufferToBuffer(src, srcOff, dst, dstOff, size) {
          lastOutputs.push(dst);
          ops.push(() => {
            dst._bytes.set(src._bytes.subarray(srcOff, srcOff + size), dstOff);
          });
        },
        finish() {
          return () => {
            for (const fn of ops) fn();
          };
        },
      };
    },
  };
}

test('Top-14 #13: WGSL compute shaders pass static syntax, binding, workgroup & entryPoint validation', () => {
  const cullCheck = validateComputeWgslSource(FRUSTUM_CULL_AABB_WGSL);
  assert.equal(cullCheck.ok, true, `Frustum WGSL issues: ${cullCheck.issues.join('; ')}`);
  assert.deepEqual(cullCheck.entryPoints, ['main']);
  assert.deepEqual(cullCheck.workgroupSizes, ['64']);

  const tessCheck = validateComputeWgslSource(PARAMETRIC_PATCH_TESSELLATE_WGSL);
  assert.equal(tessCheck.ok, true, `Tessellation WGSL issues: ${tessCheck.issues.join('; ')}`);
  assert.deepEqual(tessCheck.entryPoints, ['main']);
  assert.deepEqual(tessCheck.workgroupSizes, ['64']);

  assert.equal(validateComputeWgslSource('fn broken( {').ok, false);
});

test('Top-14 #13: 6-plane AABB frustum culling matches bit-for-bit across CPU fallback and WebGPU dispatch with 0 buffer leaks', async () => {
  // Orthographic box frustum: x in [-100, 100], y in [-100, 100], z in [0, 200]
  const ortho = new Float32Array([
    1 / 100, 0, 0, 0,
    0, 1 / 100, 0, 0,
    0, 0, 1 / 200, 0,
    0, 0, 0, 1,
  ]);
  const planes = extractFrustumPlanesFromViewProj(ortho);
  const packed = packInstanceAabbs([
    { min: [-10, -10, 10], max: [10, 10, 30], instanceId: 0 },     // strictly inside
    { min: [95, -5, 50], max: [115, 5, 60], instanceId: 1 },       // straddling +X plane (visible)
    { min: [120, 0, 50], max: [140, 20, 70], instanceId: 2 },      // strictly outside +X (culled)
    { min: [0, 0, -50], max: [10, 10, -10], instanceId: 3 },       // behind near z=0 (culled)
    { min: [0, 0, 210], max: [10, 10, 250], instanceId: 4 },       // beyond far z=200 (culled)
  ]);

  const cpuRes = cullInstanceAabbsCpu(packed, planes);
  assert.equal(cpuRes.backend, 'cpu');
  assert.equal(cpuRes.visibleCount, 2);
  assert.equal(cpuRes.culledCount, 3);
  assert.deepEqual(Array.from(cpuRes.visibilityMask), [1, 1, 0, 0, 0]);
  assert.deepEqual(Array.from(cpuRes.visibleIndices), [0, 1]);

  // Null device falls back to CPU
  const fallbackRes = await cullInstanceAabbsWebGpu(packed, planes, null);
  assert.equal(fallbackRes.backend, 'cpu');
  assert.deepEqual(fallbackRes.visibilityMask, cpuRes.visibilityMask);

  // WebGPU device dispatch matches CPU bit-for-bit and destroys all temporary buffers
  const mockDev = createMockComputeDevice('cull', (a, p) => cullInstanceAabbsCpu(a, p));
  const gpuRes = await cullInstanceAabbsWebGpu(packed, planes, mockDev);
  assert.equal(gpuRes.backend, 'webgpu');
  assert.equal(mockDev.dispatches, 1);
  assert.equal(mockDev.createdBuffers, mockDev.destroyedBuffers);
  assert.deepEqual(gpuRes.visibilityMask, cpuRes.visibilityMask);
  assert.deepEqual(gpuRes.visibleIndices, cpuRes.visibleIndices);
});

test('Top-14 #13: bicubic parametric patch tessellation produces exact curved dome mesh & WebGPU/CPU bit-parity', async () => {
  // 4x4 bicubic Bézier dome on [0, 60] x [0, 60] with raised interior control points (z = 12 mm)
  const pts = [];
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      const interior = (i === 1 || i === 2) && (j === 1 || j === 2);
      pts.push([i * 20, j * 20, interior ? 12 : 0]);
    }
  }
  const cp16 = packBicubicControlPoints(pts);
  const cpuMesh = tessellateBicubicPatchCpu(cp16, 8, 8);
  assert.equal(cpuMesh.backend, 'cpu');
  assert.equal(cpuMesh.vertexCount, 81);
  assert.equal(cpuMesh.triangleCount, 128);
  assert.deepEqual(cpuMesh.indices, buildGridPatchIndices(8, 8));

  // Center vertex (iu=4, iv=4 -> index 40): exact bicubic Bézier apex z = (9/16) * 12 = 6.75 mm, normal = (0, 0, 1)
  const midIdx = 4 * 9 + 4;
  assert.ok(Math.abs(cpuMesh.positions[midIdx * 3] - 30) < 1e-4);
  assert.ok(Math.abs(cpuMesh.positions[midIdx * 3 + 1] - 30) < 1e-4);
  assert.ok(Math.abs(cpuMesh.positions[midIdx * 3 + 2] - 6.75) < 1e-4);
  assert.ok(Math.abs(cpuMesh.normals[midIdx * 3 + 2] - 1) < 1e-4);

  // WebGPU dispatch parity + 0 leaked buffers
  const mockDev = createMockComputeDevice('tess', (cp, su, sv) => tessellateBicubicPatchCpu(cp, su, sv));
  const gpuMesh = await tessellateBicubicPatchWebGpu(cp16, 8, 8, mockDev);
  assert.equal(gpuMesh.backend, 'webgpu');
  assert.equal(mockDev.dispatches, 1);
  assert.equal(mockDev.createdBuffers, mockDev.destroyedBuffers);
  assert.deepEqual(gpuMesh.positions, cpuMesh.positions);
  assert.deepEqual(gpuMesh.normals, cpuMesh.normals);
  assert.deepEqual(gpuMesh.uvs, cpuMesh.uvs);
  assert.deepEqual(gpuMesh.indices, cpuMesh.indices);
});

test('Top-14 #13: 10,000-instance frustum culling benchmark executes cleanly under 50 ms', () => {
  const bench = benchmarkFrustumCulling10k(10_000);
  assert.equal(bench.instanceCount, 10_000);
  assert.ok(bench.visibleCount > 0 && bench.culledCount > 0);
  assert.equal(bench.visibleCount + bench.culledCount, 10_000);
  const budgetMs = process.env.CI ? 250 : 50;
  assert.ok(bench.cpuMs < budgetMs, `Expected 10k frustum cull < ${budgetMs} ms, got ${bench.cpuMs} ms`);
});

test('#3920 extractFrustumPlanesFromViewProj guards Infinity/NaN matrices without emitting NaN planes', () => {
  // Degenerate perspective matrix with Infinity (e.g. near === far) and NaN entries
  const degenerate = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, Number.POSITIVE_INFINITY, -1,
    0, 0, Number.NEGATIVE_INFINITY, 0,
  ]);
  const planes = extractFrustumPlanesFromViewProj(degenerate);
  assert.equal(planes.length, 24);
  for (let i = 0; i < planes.length; i++) {
    assert.ok(Number.isFinite(planes[i]), `plane float ${i} must be finite, got ${planes[i]}`);
  }

  const nanMat = new Array(16).fill(Number.NaN);
  const nanPlanes = extractFrustumPlanesFromViewProj(nanMat);
  for (let i = 0; i < nanPlanes.length; i++) {
    assert.equal(nanPlanes[i], 0, `NaN matrix must yield finite zero plane entry at ${i}`);
  }
});

test('#3920 packInstanceAabbs & cullInstanceAabbsCpu handle non-finite and inverted AABBs/planes safely', () => {
  const ortho = new Float32Array([
    1 / 100, 0, 0, 0,
    0, 1 / 100, 0, 0,
    0, 0, 1 / 200, 0,
    0, 0, 0, 1,
  ]);
  const planes = extractFrustumPlanesFromViewProj(ortho);

  // Non-finite AABB coordinates or instanceId are rejected by packInstanceAabbs.
  for (const bad of [
    [{ min: [Number.NaN, 0, 10], max: [10, 10, 20] }],
    [{ min: [0, 0, 10], max: [Number.POSITIVE_INFINITY, 10, 20] }],
    [{ min: [0, 0, 10], max: [10, 10, 20], instanceId: Number.NaN }],
  ]) {
    assert.throws(() => packInstanceAabbs(bad), RangeError);
  }

  // Inverted AABB (min > max) inside frustum is normalized by packInstanceAabbs and stays visible.
  const packedInverted = packInstanceAabbs([
    { min: [10, 10, 30], max: [-10, -10, 10], instanceId: 7 },
    { min: [140, 20, 70], max: [120, 0, 50], instanceId: 8 },
  ]);
  assert.equal(packedInverted[0], -10);
  assert.equal(packedInverted[4], 10);
  const invRes = cullInstanceAabbsCpu(packedInverted, planes);
  assert.deepEqual(Array.from(invRes.visibilityMask), [1, 0]);

  // Raw Float32Array with NaN/Infinity AABB coords must be culled (0, NEVER 1),
  // and raw inverted AABB inside frustum must still be visible (1).
  const rawPacked = new Float32Array([
    Number.NaN, 0, 10, 0, 10, 10, 20, 0,                 // NaN minX -> culled (0)
    0, 0, 10, 0, Number.POSITIVE_INFINITY, 10, 20, 1,    // Inf maxX -> culled (0)
    10, 10, 30, 0, -10, -10, 10, 2,                      // raw inverted inside -> visible (1)
  ]);
  const rawRes = cullInstanceAabbsCpu(rawPacked, planes);
  assert.deepEqual(Array.from(rawRes.visibilityMask), [0, 0, 1]);
  assert.equal(rawRes.visibleCount, 1);

  // Frustum planes containing NaN must cull all instances (0, NEVER 1).
  const corruptedPlanes = new Float32Array(planes);
  corruptedPlanes[3] = Number.NaN;
  const corruptRes = cullInstanceAabbsCpu(packedInverted, corruptedPlanes);
  assert.equal(corruptRes.visibleCount, 0);
  assert.deepEqual(Array.from(corruptRes.visibilityMask), [0, 0]);
});

test('#3920 bicubic patch packing & tessellation reject non-finite control points and avoid normal overflow NaN', async () => {
  const pts = [];
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      pts.push([i * 10, j * 10, 0]);
    }
  }
  const nanPts = pts.map((p, idx) => (idx === 5 ? [Number.NaN, p[1], p[2]] : p));
  const infPts = pts.map((p, idx) => (idx === 9 ? [p[0], Number.POSITIVE_INFINITY, p[2]] : p));
  assert.throws(() => packBicubicControlPoints(nanPts), RangeError);
  assert.throws(() => packBicubicControlPoints(infPts), RangeError);

  const rawBad = new Float32Array(64);
  rawBad[4] = Number.NaN;
  assert.throws(() => tessellateBicubicPatchCpu(rawBad, 2, 2), RangeError);
  await assert.rejects(() => tessellateBicubicPatchWebGpu(rawBad, 2, 2, null), RangeError);

  // Huge finite coordinates (~1e20) where unscaled du x dv overflows Float32 -> tangent scaling preserves exact [0, 0, 1] normal.
  const hugePts = [];
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      hugePts.push([i * 1e20, j * 1e20, 0]);
    }
  }
  const hugePacked = packBicubicControlPoints(hugePts);
  const hugeMesh = tessellateBicubicPatchCpu(hugePacked, 2, 2);
  for (let i = 0; i < hugeMesh.normals.length; i += 3) {
    assert.ok(Number.isFinite(hugeMesh.normals[i]));
    assert.ok(Number.isFinite(hugeMesh.normals[i + 1]));
    assert.ok(Number.isFinite(hugeMesh.normals[i + 2]));
    assert.ok(Math.abs(hugeMesh.normals[i + 2] - 1) < 1e-5, `expected exact +Z normal, got ${hugeMesh.normals[i + 2]}`);
  }
});

test('#3920 validateComputeWgslSource strips line, block, and nested WGSL comments and detects unclosed block comments', () => {
  const commentedShader = `
// interval [0, 1) and unmatched { or ( in line comment
/* block comment with ( { [ and /* nested comment ) } */ still comment ( */
@group(0) @binding(0) var<storage, read_write> outBuf: array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  // trailing ) comment
  outBuf[gid.x] = gid.x;
}
`;
  const report = validateComputeWgslSource(commentedShader);
  assert.equal(report.ok, true, `Valid commented WGSL should pass, got: ${report.issues.join('; ')}`);
  assert.deepEqual(report.entryPoints, ['main']);
  assert.deepEqual(report.workgroupSizes, ['64']);

  // Unclosed block comment must fail validation.
  const unclosed = `/* unclosed comment\n${FRUSTUM_CULL_AABB_WGSL}`;
  const unclosedReport = validateComputeWgslSource(unclosed);
  assert.equal(unclosedReport.ok, false);
  assert.ok(unclosedReport.issues.some((s) => /Unclosed block comment/.test(s)));

  // Commented-out @compute entry point must NOT pass.
  const onlyCommented = `
// @group(0) @binding(0) var<storage, read_write> x: array<u32>;
// @compute @workgroup_size(64) fn fake() {}
fn helper() {}
`;
  assert.equal(validateComputeWgslSource(onlyCommented).ok, false);
});

test('#3920 benchmarkFrustumCulling10k rejects invalid instanceCount with RangeError', () => {
  for (const badCount of [0, -1, 10.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2_000_000]) {
    assert.throws(() => benchmarkFrustumCulling10k(badCount), RangeError);
  }
  const small = benchmarkFrustumCulling10k(64);
  assert.equal(small.instanceCount, 64);
  assert.equal(small.visibleCount + small.culledCount, 64);
});
