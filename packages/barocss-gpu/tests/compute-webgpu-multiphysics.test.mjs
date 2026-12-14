import test from 'node:test';
import assert from 'node:assert/strict';
import * as cae from '@barocss/cad-cae';
import {
  FDTD_ACCUMULATE_RMS_WGSL,
  LBM_D2Q9_COLLIDE_WGSL,
  LBM_D2Q9_STREAM_WGSL,
  LBM_CHT_THERMAL_STEP_WGSL,
  FEA_GATHER_NODAL_WGSL,
  runFdtdEmiWebGpu,
  runLbmThermalCfdWebGpu,
  evaluateRayleighAcousticFieldWebGpu,
  executeStructuralFeaGpu,
  runStructuralFeaWebGpu,
  solveMotorHousingModalAnalysis,
  benchmarkWebGpuMultiphysicsParity,
} from '../dist/index.js';

function createMockFeaGpuDevice({
  failValidation = false,
  throwOnDestroyAt = null,
  throwOnGetMappedRange = false,
  throwOnWriteBufferAt = null,
  throwOnPushErrorScope = false,
} = {}) {
  let createdBuffers = 0;
  let destroyedBuffers = 0;
  let unmappedBuffers = 0;
  let writeBufferCalls = 0;
  let dispatches = 0;
  const shaderCodes = [];

  return {
    limits: { minUniformBufferOffsetAlignment: 256 },
    get createdBuffers() { return createdBuffers; },
    get destroyedBuffers() { return destroyedBuffers; },
    get unmappedBuffers() { return unmappedBuffers; },
    get dispatches() { return dispatches; },
    get shaderCodes() { return shaderCodes; },
    queue: {
      writeBuffer(buf, offset, data) {
        writeBufferCalls += 1;
        if (throwOnWriteBufferAt === writeBufferCalls) {
          throw new Error(`mock writeBuffer failure at call ${writeBufferCalls}`);
        }
        const src = data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        buf._bytes.set(src, offset);
      },
      submit(cmds) {
        for (const cmd of cmds) cmd();
      },
    },
    pushErrorScope() {
      if (throwOnPushErrorScope) throw new Error('mock pushErrorScope device lost');
    },
    async popErrorScope() {
      return failValidation ? { message: 'mock WGSL validation error' } : null;
    },
    createBuffer({ size }) {
      createdBuffers += 1;
      const bufIndex = createdBuffers;
      const bytes = new Uint8Array(size);
      const buf = {
        _bytes: bytes,
        _destroyed: false,
        destroy() {
          if (!buf._destroyed) {
            buf._destroyed = true;
            destroyedBuffers += 1;
          }
          if (throwOnDestroyAt === bufIndex) {
            throw new Error(`mock destroy failure on buffer #${bufIndex}`);
          }
        },
        async mapAsync() {},
        getMappedRange() {
          if (throwOnGetMappedRange) throw new Error('mock getMappedRange failure');
          return bytes.buffer;
        },
        unmap() {
          unmappedBuffers += 1;
        },
      };
      return buf;
    },
    createShaderModule({ code }) {
      shaderCodes.push(code);
      return { code };
    },
    createBindGroupLayout(desc) { return desc; },
    createPipelineLayout(desc) { return desc; },
    createComputePipeline({ compute }) {
      return {
        entryPoint: compute.entryPoint,
        getBindGroupLayout() { return { entryPoint: compute.entryPoint }; },
      };
    },
    createBindGroup({ entries }) {
      const byBinding = new Map();
      for (const e of entries) byBinding.set(e.binding, e.resource.buffer);
      return { byBinding };
    },
    createCommandEncoder() {
      const ops = [];
      return {
        beginComputePass() {
          let currentPipe = null;
          let currentBg = null;
          return {
            setPipeline(pipe) { currentPipe = pipe; },
            setBindGroup(_idx, bg) { currentBg = bg; },
            dispatchWorkgroups() {
              const ep = currentPipe.entryPoint;
              const bg = currentBg;
              ops.push(() => {
                dispatches += 1;
                if (ep === 'fea_matvec_ebE') {
                  const params = new Uint32Array(bg.byBinding.get(0)._bytes.buffer);
                  const elementCount = params[0];
                  const elements = new Uint32Array(bg.byBinding.get(1)._bytes.buffer);
                  const elemK = new Float32Array(bg.byBinding.get(2)._bytes.buffer);
                  const fixedMask = new Uint32Array(bg.byBinding.get(3)._bytes.buffer);
                  const xVec = new Float32Array(bg.byBinding.get(4)._bytes.buffer);
                  const yElemOut = new Float32Array(bg.byBinding.get(5)._bytes.buffer);
                  const nodesPerElem = Math.round(elements.length / elementCount);
                  const elemDof = nodesPerElem * 3;
                  const ue = new Float32Array(elemDof);
                  for (let e = 0; e < elementCount; e++) {
                    const eOff = e * nodesPerElem;
                    for (let i = 0; i < nodesPerElem; i++) {
                      const g = elements[eOff + i] * 3;
                      const l = i * 3;
                      ue[l] = fixedMask[g] !== 0 ? 0 : xVec[g];
                      ue[l + 1] = fixedMask[g + 1] !== 0 ? 0 : xVec[g + 1];
                      ue[l + 2] = fixedMask[g + 2] !== 0 ? 0 : xVec[g + 2];
                    }
                    const kBase = e * elemDof * elemDof;
                    const yBase = e * elemDof;
                    for (let r = 0; r < elemDof; r++) {
                      let acc = 0;
                      const rOff = kBase + r * elemDof;
                      for (let c = 0; c < elemDof; c++) {
                        acc = Math.fround(acc + Math.fround(elemK[rOff + c] * ue[c]));
                      }
                      yElemOut[yBase + r] = acc;
                    }
                  }
                } else if (ep === 'fea_gather_nodal') {
                  const gp = new Uint32Array(bg.byBinding.get(0)._bytes.buffer);
                  const dofCount = gp[0];
                  const elemDof = gp[1];
                  const offsets = new Uint32Array(bg.byBinding.get(1)._bytes.buffer);
                  const elemIndices = new Uint32Array(bg.byBinding.get(2)._bytes.buffer);
                  const localIndices = new Uint32Array(bg.byBinding.get(3)._bytes.buffer);
                  const fixedMask = new Uint32Array(bg.byBinding.get(4)._bytes.buffer);
                  const yElemOut = new Float32Array(bg.byBinding.get(5)._bytes.buffer);
                  const yNodal = new Float32Array(bg.byBinding.get(6)._bytes.buffer);
                  for (let d = 0; d < dofCount; d++) {
                    if (fixedMask[d] !== 0) {
                      yNodal[d] = 0;
                      continue;
                    }
                    const node = Math.floor(d / 3);
                    const comp = d - node * 3;
                    let sum = 0;
                    for (let k = offsets[node]; k < offsets[node + 1]; k++) {
                      sum = Math.fround(sum + yElemOut[elemIndices[k] * elemDof + localIndices[k] * 3 + comp]);
                    }
                    yNodal[d] = sum;
                  }
                }
              });
            },
            end() {},
          };
        },
        copyBufferToBuffer(src, srcOff, dst, dstOff, size) {
          ops.push(() => {
            dst._bytes.set(src._bytes.subarray(srcOff, srcOff + size), dstOff);
          });
        },
        finish() {
          return () => {
            for (const op of ops) op();
          };
        },
      };
    },
  };
}

test('WGSL multiphysics compute shader sources expose expected compute entrypoints', () => {
  assert.match(FDTD_ACCUMULATE_RMS_WGSL, /@compute @workgroup_size\(64\)/);
  assert.match(FDTD_ACCUMULATE_RMS_WGSL, /fn accumRms/);
  assert.match(LBM_D2Q9_COLLIDE_WGSL, /@compute @workgroup_size\(8, 8\)/);
  assert.match(LBM_D2Q9_COLLIDE_WGSL, /fn lbm_collide/);
  assert.match(LBM_D2Q9_STREAM_WGSL, /fn lbm_stream/);
  assert.match(LBM_CHT_THERMAL_STEP_WGSL, /fn cht_step/);
  assert.match(FEA_GATHER_NODAL_WGSL, /@compute @workgroup_size\(64\)/);
  assert.match(FEA_GATHER_NODAL_WGSL, /fn fea_gather_nodal/);
});

test('WebGPU multiphysics executors fall back cleanly to CPU when GPUDevice is null', async () => {
  const fdtd = await runFdtdEmiWebGpu(null, { nx: 40, ny: 32, steps: 60, frequencyGHz: 2.45 });
  assert.equal(fdtd.backend, 'cpu');
  assert.equal(fdtd.stable, true);
  assert.equal(fdtd.ezRms.length, 40 * 32);

  const lbm = await runLbmThermalCfdWebGpu(null, { nx: 48, ny: 24, steps: 90 });
  assert.equal(lbm.backend, 'cpu');
  assert.equal(lbm.meetsAccuracy10Pct, true);

  const modal = solveMotorHousingModalAnalysis({ modeCount: 4 });
  const nvh = await evaluateRayleighAcousticFieldWebGpu(null, modal, 1, { nx: 32, ny: 32, fieldExtentMM: 600 });
  assert.equal(nvh.backend, 'cpu');
  assert.ok(nvh.peakSplDB > 40);

  const box = cae.generateHexBoxFeaMesh([[0, 0, 0], [60, 12, 12]], [6, 2, 2]);
  const fPerNode = -180 / box.boundaryNodes.maxX.length;
  const fea = await runStructuralFeaWebGpu(null, {
    mesh: box.mesh,
    material: 'aluminum-6061',
    constraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    loads: box.boundaryNodes.maxX.map(nodeIndex => ({ nodeIndex, forceN: [0, 0, fPerNode] })),
  }, cae);
  assert.equal(fea.backend, 'cpu');
  assert.equal(fea.converged, true);
  assert.equal(fea.gpuMatvecDispatches, 0);
});

test('runStructuralFeaWebGpu matches CPU hex8 & tet4 displacement and von Mises within < 1e-3 and destroys all buffers (#3371)', async () => {
  for (const kind of ['hex8', 'tet4']) {
    const box = kind === 'hex8'
      ? cae.generateHexBoxFeaMesh([[0, 0, 0], [80, 16, 16]], [6, 2, 2])
      : cae.generateTetBoxFeaMesh([[0, 0, 0], [50, 14, 14]], [4, 2, 2]);
    const fPerNode = -220 / box.boundaryNodes.maxX.length;
    const input = {
      mesh: box.mesh,
      material: 'steel-a36',
      constraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
      loads: box.boundaryNodes.maxX.map(nodeIndex => ({ nodeIndex, forceN: [0, 0, fPerNode] })),
      tolerance: 1e-6,
      maxIterations: 1200,
    };

    const cpu = cae.solveStructuralFea3D(input);
    const mockDevice = createMockFeaGpuDevice();
    const gpu = await runStructuralFeaWebGpu(mockDevice, input, cae);

    assert.equal(gpu.backend, 'webgpu', `${kind}: expected webgpu backend`);
    assert.equal(gpu.shaderValidated, true);
    assert.equal(gpu.converged, true);
    assert.ok(gpu.gpuMatvecDispatches > 0);
    assert.equal(mockDevice.shaderCodes.length, 2);
    assert.equal(mockDevice.shaderCodes[0], cae.buildFeaMatvecWgsl(kind, 64));
    assert.equal(mockDevice.shaderCodes[1], FEA_GATHER_NODAL_WGSL);
    assert.equal(mockDevice.destroyedBuffers, mockDevice.createdBuffers, 'all GPU buffers must be destroyed');

    const dispRelErr = Math.abs(cpu.maxDisplacementMM - gpu.maxDisplacementMM) / cpu.maxDisplacementMM;
    const vmRelErr = Math.abs(cpu.maxVonMisesMPa - gpu.maxVonMisesMPa) / cpu.maxVonMisesMPa;
    assert.ok(dispRelErr < 1e-3, `${kind}: displacement relErr ${dispRelErr} >= 1e-3`);
    assert.ok(vmRelErr < 1e-3, `${kind}: von Mises relErr ${vmRelErr} >= 1e-3`);
  }
});

test('runStructuralFeaWebGpu falls back cleanly to CPU on WebGPU validation error without leaking buffers', async () => {
  const box = cae.generateHexBoxFeaMesh([[0, 0, 0], [40, 10, 10]], [4, 1, 1]);
  const mockDevice = createMockFeaGpuDevice({ failValidation: true });
  const res = await runStructuralFeaWebGpu(mockDevice, {
    mesh: box.mesh,
    material: 'steel-a36',
    constraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    loads: box.boundaryNodes.maxX.map(nodeIndex => ({ nodeIndex, forceN: [0, 0, -50] })),
  }, cae);
  assert.equal(res.backend, 'cpu');
  assert.equal(res.shaderValidated, false);
  assert.match(res.validationError ?? '', /mock WGSL validation error/);
  assert.equal(res.converged, true);
  assert.equal(mockDevice.destroyedBuffers, mockDevice.createdBuffers);
});

test('benchmarkWebGpuMultiphysicsParity reports 100% parity on CPU fallback across all 4 solvers', async () => {
  const bench = await benchmarkWebGpuMultiphysicsParity(null);
  assert.equal(bench.webgpuAvailable, false);
  assert.equal(bench.allParityPassed, true);
  assert.equal(bench.entries.length, 4);
  for (const e of bench.entries) {
    assert.equal(e.parityPassed, true, `parity failed for ${e.solver}`);
    assert.equal(e.maxAbsError, 0);
  }
});

function makeSmallFeaSystem() {
  const box = cae.generateHexBoxFeaMesh([[0, 0, 0], [40, 10, 10]], [2, 1, 1]);
  const prepared = cae.prepareStructuralFeaSystem({
    mesh: box.mesh,
    material: 'steel-a36',
    constraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    loads: box.boundaryNodes.maxX.map(nodeIndex => ({ nodeIndex, forceN: [0, 0, -50] })),
    tolerance: 1e-6,
    maxIterations: 800,
  });
  return {
    elementKind: box.mesh.elementKind,
    nodeCount: box.mesh.nodeCount,
    elementCount: box.mesh.elementCount,
    elements: box.mesh.elements,
    elemK: prepared.elemK,
    fixedMask: prepared.fixedMask,
    diag: prepared.diag,
    fExt: prepared.fExt,
    tolerance: prepared.tol,
    maxIterations: prepared.maxIter,
    matvecWgsl: cae.buildFeaMatvecWgsl(box.mesh.elementKind, 64),
  };
}

test('#3913 executeStructuralFeaGpu isolates throwing destroy() so sibling buffers are freed and CPU fallback result is preserved', async () => {
  const system = makeSmallFeaSystem();
  const cpuRef = await executeStructuralFeaGpu(null, system);

  // Buffer #1 destroy throws while GPU validation also fails -> must NOT lose CPU fallback or leak buffers #2..#12.
  const devValidation = createMockFeaGpuDevice({ failValidation: true, throwOnDestroyAt: 1 });
  const resValidation = await executeStructuralFeaGpu(devValidation, system);
  assert.equal(resValidation.backend, 'cpu');
  assert.equal(resValidation.converged, true);
  assert.equal(resValidation.maxDisplacementMM, cpuRef.maxDisplacementMM);
  assert.equal(devValidation.createdBuffers, 12);
  assert.equal(devValidation.destroyedBuffers, devValidation.createdBuffers);

  // Also verify throwing destroy() when getMappedRange() throws: stagingBuf.unmap() MUST still run,
  // all 12 buffers MUST be destroyed, and CPU fallback MUST be returned.
  const devMapped = createMockFeaGpuDevice({ throwOnGetMappedRange: true, throwOnDestroyAt: 2 });
  const resMapped = await executeStructuralFeaGpu(devMapped, system);
  assert.equal(resMapped.backend, 'cpu');
  assert.equal(resMapped.converged, true);
  assert.match(resMapped.validationError ?? '', /mock getMappedRange failure/);
  assert.equal(devMapped.unmappedBuffers, 1, 'stagingBuf.unmap() must run in finally when getMappedRange throws');
  assert.equal(devMapped.destroyedBuffers, devMapped.createdBuffers, 'all 12 GPU buffers must be destroyed');

  // Verify createStorageBuffer destroys newly allocated buffer if writeBuffer throws (call #3 is elementsBuf).
  const devWrite = createMockFeaGpuDevice({ throwOnWriteBufferAt: 3 });
  const resWrite = await executeStructuralFeaGpu(devWrite, system);
  assert.equal(resWrite.backend, 'cpu');
  assert.equal(resWrite.converged, true);
  assert.equal(devWrite.destroyedBuffers, devWrite.createdBuffers, 'untracked storage buffer must not leak on writeBuffer throw');

  // Verify throwing pushErrorScope falls back cleanly to CPU.
  const devScope = createMockFeaGpuDevice({ throwOnPushErrorScope: true });
  const resScope = await executeStructuralFeaGpu(devScope, system);
  assert.equal(resScope.backend, 'cpu');
  assert.equal(resScope.converged, true);
  assert.equal(devScope.createdBuffers, 0);
});

test('#3913 sibling GPU executors isolate throwing destroy() and preserve CPU fallback', async () => {
  // Trigger failure in evaluateRayleighAcousticFieldWebGpu (writeBuffer fails on buffer #2) + buffer #1 destroy throws.
  const modal = solveMotorHousingModalAnalysis({ modeCount: 2 });
  const dev = createMockFeaGpuDevice({ throwOnWriteBufferAt: 2, throwOnDestroyAt: 1 });
  const res = await evaluateRayleighAcousticFieldWebGpu(dev, modal, 1, { nx: 8, ny: 8, fieldExtentMM: 200 });
  assert.equal(res.backend, 'cpu');
  assert.ok(res.peakSplDB > 0);
  assert.equal(dev.destroyedBuffers, dev.createdBuffers, 'sibling executor must free every created buffer even if buffer #1 destroy throws');
});

test('#3913 executeStructuralFeaGpu rejects out-of-range CSR node indices, empty meshes, and invalid maxIterations/tolerance with RangeError', async () => {
  const base = makeSmallFeaSystem();
  const oobElements = new Uint32Array(base.elements);
  oobElements[0] = base.nodeCount; // exact OOB boundary

  const badSystems = [
    { ...base, elements: oobElements },
    { ...base, nodeCount: 0 },
    { ...base, elementCount: 0 },
    { ...base, nodeCount: -4 },
    { ...base, elementCount: -1 },
    { ...base, elements: new Uint32Array(2) },
    { ...base, elemK: [] },
    { ...base, fixedMask: new Uint8Array(1) },
    { ...base, diag: new Float64Array(1) },
    { ...base, fExt: new Float64Array(1) },
    { ...base, maxIterations: Number.NaN },
    { ...base, maxIterations: Number.POSITIVE_INFINITY },
    { ...base, maxIterations: 0 },
    { ...base, maxIterations: -10 },
    { ...base, maxIterations: 2_000_000 },
    { ...base, tolerance: Number.NaN },
    { ...base, tolerance: Number.POSITIVE_INFINITY },
    { ...base, tolerance: 0 },
    { ...base, tolerance: -1e-6 },
  ];

  for (const bad of badSystems) {
    await assert.rejects(() => executeStructuralFeaGpu(null, bad), RangeError);
    const mockDevice = createMockFeaGpuDevice();
    await assert.rejects(() => executeStructuralFeaGpu(mockDevice, bad), RangeError);
    assert.equal(mockDevice.createdBuffers, 0, 'invalid input must fail fast before allocating GPU buffers');
  }
});
