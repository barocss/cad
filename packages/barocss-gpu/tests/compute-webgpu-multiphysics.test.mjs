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
  runStructuralFeaWebGpu,
  solveMotorHousingModalAnalysis,
  benchmarkWebGpuMultiphysicsParity,
} from '../dist/index.js';

function createMockFeaGpuDevice({ failValidation = false } = {}) {
  let createdBuffers = 0;
  let destroyedBuffers = 0;
  let dispatches = 0;
  const shaderCodes = [];

  return {
    limits: { minUniformBufferOffsetAlignment: 256 },
    get createdBuffers() { return createdBuffers; },
    get destroyedBuffers() { return destroyedBuffers; },
    get dispatches() { return dispatches; },
    get shaderCodes() { return shaderCodes; },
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
    pushErrorScope() {},
    async popErrorScope() {
      return failValidation ? { message: 'mock WGSL validation error' } : null;
    },
    createBuffer({ size }) {
      createdBuffers += 1;
      const bytes = new Uint8Array(size);
      const buf = {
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
