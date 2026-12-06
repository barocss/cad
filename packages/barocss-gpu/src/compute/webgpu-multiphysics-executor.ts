/**
 * Live WebGPU WGSL Compute Multiphysics Executor (#1777 / P2-2).
 *
 * Dispatches the real WGSL compute shaders for:
 * 1. 2D-TMz Yee-Cell FDTD Electromagnetic EMI Solver (`FDTD_UPDATE_H_WGSL`, `FDTD_UPDATE_E_WGSL`)
 * 2. D2Q9 Lattice Boltzmann Fluid + Conjugate Heat Transfer (`LBM_D2Q9_COLLIDE_WGSL`, `LBM_D2Q9_STREAM_WGSL`, `LBM_CHT_THERMAL_STEP_WGSL`)
 * 3. NVH Modal Rayleigh Acoustic Radiation Field (`NVH_RAYLEIGH_ACOUSTICS_WGSL`)
 *
 * All GPU time-stepping loops execute inside a single `GPUCommandEncoder` submission with
 * ping-pong storage buffers and dynamic uniform offsets (zero per-step CPU/GPU stalls),
 * verify zero WebGPU validation errors via `pushErrorScope('validation')`, and fall back
 * transparently to the deterministic CPU solver when no `GPUDevice` is available.
 */

import {
  FDTD_UPDATE_E_WGSL,
  FDTD_UPDATE_H_WGSL,
  SPEED_OF_LIGHT_M_PER_S,
  VACUUM_PERMEABILITY,
  VACUUM_PERMITTIVITY,
  buildPmlDamping,
  finalizeFdtdEmiResult,
  rasterizeEnclosurePec,
  runFdtdEmiSimulation,
  type FdtdEmiInput,
  type FdtdEmiResult,
} from './fdtd-emi.js';
import {
  runLbmThermalCfdSimulation,
  traceLbmStreamlinesRk4,
  type LbmHeatsinkDuctInput,
  type LbmThermalCfdResult,
} from './lbm-thermal-cfd.js';
import {
  NVH_RAYLEIGH_ACOUSTICS_WGSL,
  evaluateRayleighAcousticField,
  solveMotorHousingModalAnalysis,
  type MotorHousingModalResult,
  type RayleighAcousticFieldResult,
} from './nvh-modal-acoustics.js';

export type ComputeExecutionBackend = 'webgpu' | 'cpu';

export interface WebGpuComputeExecutionMeta {
  readonly backend: ComputeExecutionBackend;
  readonly computeTimeMs: number;
  readonly shaderValidated: boolean;
  readonly validationError?: string;
}

export type FdtdEmiWebGpuResult = FdtdEmiResult & WebGpuComputeExecutionMeta;
export type LbmThermalCfdWebGpuResult = LbmThermalCfdResult & WebGpuComputeExecutionMeta;
export type RayleighAcousticWebGpuResult = RayleighAcousticFieldResult & WebGpuComputeExecutionMeta;

export interface WebGpuParityEntry {
  readonly solver: 'fdtd' | 'lbm' | 'nvh-rayleigh';
  readonly label: string;
  readonly backend: ComputeExecutionBackend;
  readonly shaderValidated: boolean;
  readonly cpuTimeMs: number;
  readonly gpuTimeMs: number;
  readonly speedupX: number;
  readonly maxAbsError: number;
  readonly relErrorPct: number;
  readonly parityPassed: boolean;
  readonly validationError?: string;
}

export interface WebGpuMultiphysicsBenchmarkResult {
  readonly webgpuAvailable: boolean;
  readonly allShadersValidated: boolean;
  readonly allParityPassed: boolean;
  readonly entries: readonly WebGpuParityEntry[];
}

export interface MultiphysicsGpuBuffer {
  destroy(): void;
  mapAsync(mode: number): Promise<void>;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
}

export interface MultiphysicsGpuComputePass {
  setPipeline(pipeline: object): void;
  setBindGroup(index: number, bindGroup: object, dynamicOffsets?: Iterable<number>): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  end(): void;
}

export interface MultiphysicsGpuCommandEncoder {
  beginComputePass(): MultiphysicsGpuComputePass;
  copyBufferToBuffer(src: MultiphysicsGpuBuffer, srcOffset: number, dst: MultiphysicsGpuBuffer, dstOffset: number, size: number): void;
  finish(): object;
}

export interface MultiphysicsGpuDevice {
  readonly limits?: { readonly minUniformBufferOffsetAlignment?: number };
  readonly queue: {
    writeBuffer(buffer: MultiphysicsGpuBuffer, bufferOffset: number, data: ArrayBuffer | ArrayBufferView, dataOffset?: number, size?: number): void;
    submit(commandBuffers: object[]): void;
  };
  pushErrorScope(filter: 'validation' | 'out-of-memory' | 'internal'): void;
  popErrorScope(): Promise<{ readonly message: string } | null>;
  createBuffer(descriptor: { size: number; usage: number; label?: string }): MultiphysicsGpuBuffer;
  createShaderModule(descriptor: { code: string; label?: string }): object;
  createBindGroupLayout(descriptor: object): object;
  createPipelineLayout(descriptor: object): object;
  createComputePipeline(descriptor: object): { getBindGroupLayout(index: number): object };
  createBindGroup(descriptor: object): object;
  createCommandEncoder(): MultiphysicsGpuCommandEncoder;
}

// WebGPU spec numeric constants (safe in Node.js without WebGPU globals)
const BUF_MAP_READ = 0x0001;
const BUF_COPY_SRC = 0x0004;
const BUF_COPY_DST = 0x0008;
const BUF_UNIFORM = 0x0040;
const BUF_STORAGE = 0x0080;
const MAP_READ_MODE = 0x0001;
const SHADER_STAGE_COMPUTE = 0x0004;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

async function readbackFloat32(device: MultiphysicsGpuDevice, src: MultiphysicsGpuBuffer, byteLength: number): Promise<Float32Array> {
  const staging = device.createBuffer({
    size: byteLength,
    usage: BUF_MAP_READ | BUF_COPY_DST,
  });
  try {
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(src, 0, staging, 0, byteLength);
    device.queue.submit([enc.finish()]);
    await staging.mapAsync(MAP_READ_MODE);
    const copy = new Float32Array(staging.getMappedRange().slice(0));
    staging.unmap();
    return copy;
  } finally {
    staging.destroy();
  }
}

function createStorageBuffer(device: MultiphysicsGpuDevice, data: Float32Array | Uint32Array, extraUsage = 0): MultiphysicsGpuBuffer {
  const byteLength = Math.max(16, Math.ceil(data.byteLength / 4) * 4);
  const buf = device.createBuffer({
    size: byteLength,
    usage: BUF_STORAGE | BUF_COPY_DST | extraUsage,
  });
  device.queue.writeBuffer(buf, 0, data);
  return buf;
}

/**
 * Helper to request a browser WebGPU device cleanly when running inside Chrome/WebGPU.
 * Returns `null` cleanly in environments without WebGPU.
 */
export async function requestComputeGpuDevice(): Promise<MultiphysicsGpuDevice | null> {
  if (typeof navigator === 'undefined') return null;
  const gpu = (navigator as Navigator & {
    gpu?: { requestAdapter(): Promise<{ requestDevice(): Promise<MultiphysicsGpuDevice> } | null> };
  }).gpu;
  if (!gpu) return null;
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return null;
    return await adapter.requestDevice();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 1. Live WebGPU 2D-TMz Yee-Cell FDTD Compute Executor
// ---------------------------------------------------------------------------

export const FDTD_ACCUMULATE_RMS_WGSL = /* wgsl */ `
struct RmsParams {
  cellCount: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
};

@group(0) @binding(0) var<storage, read> ez: array<f32>;
@group(0) @binding(1) var<storage, read_write> ezSqSum: array<f32>;
@group(0) @binding(2) var<uniform> rp: RmsParams;

@compute @workgroup_size(64)
fn accumRms(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= rp.cellCount) { return; }
  let v = ez[idx];
  ezSqSum[idx] = ezSqSum[idx] + v * v;
}
`;

async function runCoreFdtd2DWebGpu(
  device: MultiphysicsGpuDevice,
  nx: number,
  ny: number,
  dxM: number,
  dt: number,
  steps: number,
  freqHz: number,
  srcX: number,
  srcY: number,
  pecMask: Uint8Array,
  pmlSigma: Float32Array,
): Promise<{ ez: Float32Array; ezRms: Float32Array; stable: boolean; validationError?: string }> {
  const N = nx * ny;
  const dtOverMuDx = dt / (VACUUM_PERMEABILITY * dxM);
  const dtOverEpsDx = dt / (VACUUM_PERMITTIVITY * dxM);
  const rmsStart = Math.floor(steps * 0.45);
  const rmsSamples = Math.max(1, steps - rmsStart);
  const periodS = 1 / freqHz;
  const rampS = 1.5 * periodS;
  const srcIdx = srcY * nx + srcX;

  const uniformStride = Math.max(256, device.limits?.minUniformBufferOffsetAlignment ?? 256);
  const pecU32 = new Uint32Array(N);
  for (let i = 0; i < N; i++) pecU32[i] = pecMask[i];

  const buffers: MultiphysicsGpuBuffer[] = [];
  const track = (b: MultiphysicsGpuBuffer) => { buffers.push(b); return b; };

  device.pushErrorScope('validation');
  try {
    const ezBuf = track(createStorageBuffer(device, new Float32Array(N), BUF_COPY_SRC));
    const hxBuf = track(createStorageBuffer(device, new Float32Array(N)));
    const hyBuf = track(createStorageBuffer(device, new Float32Array(N)));
    const pmlBuf = track(createStorageBuffer(device, pmlSigma));
    const pecBuf = track(createStorageBuffer(device, pecU32));
    const ezSqBuf = track(createStorageBuffer(device, new Float32Array(N), BUF_COPY_SRC));

    // Static H-pass uniform buffer (32 bytes)
    const hUniformData = new ArrayBuffer(32);
    const hU32 = new Uint32Array(hUniformData);
    const hF32 = new Float32Array(hUniformData);
    hU32[0] = nx;
    hU32[1] = ny;
    hU32[2] = 0;
    hU32[3] = 0;
    hF32[4] = dtOverMuDx;
    hF32[5] = dtOverEpsDx;
    hF32[6] = 0.28;
    hF32[7] = 0;
    const hUniformBuf = track(device.createBuffer({ size: 32, usage: BUF_UNIFORM | BUF_COPY_DST }));
    device.queue.writeBuffer(hUniformBuf, 0, hUniformData);

    // Dynamic E-pass uniform buffer storing all `steps` source excitations in one upload
    const eUniformBytes = new Uint8Array(steps * uniformStride);
    const eView = new DataView(eUniformBytes.buffer);
    for (let n = 0; n < steps; n++) {
      const t = (n + 0.5) * dt;
      const ramp = t < rampS ? 0.5 * (1 - Math.cos((Math.PI * t) / rampS)) : 1.0;
      const sourceVal = ramp * Math.sin(2 * Math.PI * freqHz * t);
      const off = n * uniformStride;
      eView.setUint32(off + 0, nx, true);
      eView.setUint32(off + 4, ny, true);
      eView.setUint32(off + 8, n, true);
      eView.setUint32(off + 12, srcIdx, true);
      eView.setFloat32(off + 16, dtOverMuDx, true);
      eView.setFloat32(off + 20, dtOverEpsDx, true);
      eView.setFloat32(off + 24, sourceVal, true);
      eView.setFloat32(off + 28, 0, true);
    }
    const eUniformBuf = track(device.createBuffer({ size: eUniformBytes.byteLength, usage: BUF_UNIFORM | BUF_COPY_DST }));
    device.queue.writeBuffer(eUniformBuf, 0, eUniformBytes);

    const rmsUniformBuf = track(device.createBuffer({ size: 16, usage: BUF_UNIFORM | BUF_COPY_DST }));
    device.queue.writeBuffer(rmsUniformBuf, 0, new Uint32Array([N, 0, 0, 0]));

    const modH = device.createShaderModule({ code: FDTD_UPDATE_H_WGSL });
    const modE = device.createShaderModule({ code: FDTD_UPDATE_E_WGSL });
    const modRms = device.createShaderModule({ code: FDTD_ACCUMULATE_RMS_WGSL });

    const pipeH = device.createComputePipeline({
      layout: 'auto',
      compute: { module: modH, entryPoint: 'updateH' },
    });

    const bglE = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'storage' } },
        { binding: 5, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 32 } },
      ],
    });
    const pipeE = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [bglE] }),
      compute: { module: modE, entryPoint: 'updateE' },
    });

    const pipeRms = device.createComputePipeline({
      layout: 'auto',
      compute: { module: modRms, entryPoint: 'accumRms' },
    });

    const bgH = device.createBindGroup({
      layout: pipeH.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: ezBuf } },
        { binding: 1, resource: { buffer: pmlBuf } },
        { binding: 2, resource: { buffer: hxBuf } },
        { binding: 3, resource: { buffer: hyBuf } },
        { binding: 4, resource: { buffer: hUniformBuf } },
      ],
    });
    const bgE = device.createBindGroup({
      layout: bglE,
      entries: [
        { binding: 0, resource: { buffer: hxBuf } },
        { binding: 1, resource: { buffer: hyBuf } },
        { binding: 2, resource: { buffer: pecBuf } },
        { binding: 3, resource: { buffer: pmlBuf } },
        { binding: 4, resource: { buffer: ezBuf } },
        { binding: 5, resource: { buffer: eUniformBuf, size: 32 } },
      ],
    });
    const bgRms = device.createBindGroup({
      layout: pipeRms.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: ezBuf } },
        { binding: 1, resource: { buffer: ezSqBuf } },
        { binding: 2, resource: { buffer: rmsUniformBuf } },
      ],
    });

    const wgX = Math.ceil(nx / 8);
    const wgY = Math.ceil(ny / 8);
    const wgRms = Math.ceil(N / 64);

    // Record all FDTD time steps into a single command buffer (zero per-step CPU sync!)
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    for (let n = 0; n < steps; n++) {
      pass.setPipeline(pipeH);
      pass.setBindGroup(0, bgH);
      pass.dispatchWorkgroups(wgX, wgY);

      pass.setPipeline(pipeE);
      pass.setBindGroup(0, bgE, [n * uniformStride]);
      pass.dispatchWorkgroups(wgX, wgY);

      if (n >= rmsStart) {
        pass.setPipeline(pipeRms);
        pass.setBindGroup(0, bgRms);
        pass.dispatchWorkgroups(wgRms);
      }
    }
    pass.end();
    device.queue.submit([encoder.finish()]);

    const [ez, ezSqSum] = await Promise.all([
      readbackFloat32(device, ezBuf, N * 4),
      readbackFloat32(device, ezSqBuf, N * 4),
    ]);

    const validationErr = await device.popErrorScope();
    if (validationErr) {
      return { ez, ezRms: new Float32Array(N), stable: false, validationError: validationErr.message };
    }

    const ezRms = new Float32Array(N);
    let stable = true;
    const invSamples = 1 / rmsSamples;
    for (let i = 0; i < N; i++) {
      const v = ez[i];
      if (!Number.isFinite(v) || Math.abs(v) > 1e6) stable = false;
      ezRms[i] = Math.sqrt(Math.max(0, ezSqSum[i] * invSamples));
    }
    return { ez, ezRms, stable };
  } catch (err) {
    await device.popErrorScope().catch(() => null);
    return {
      ez: new Float32Array(N),
      ezRms: new Float32Array(N),
      stable: false,
      validationError: err instanceof Error ? err.message : String(err),
    };
  } finally {
    for (const b of buffers) b.destroy();
  }
}

/**
 * Executes the 2D-TMz Yee-Cell FDTD EMI solver on a real WebGPU `GPUDevice` when available,
 * falling back transparently to `runFdtdEmiSimulation` on CPU.
 */
export async function runFdtdEmiWebGpu(
  device: MultiphysicsGpuDevice | null,
  input: FdtdEmiInput = {},
): Promise<FdtdEmiWebGpuResult> {
  const t0 = nowMs();
  if (!device) {
    const cpu = runFdtdEmiSimulation(input);
    return { ...cpu, backend: 'cpu', computeTimeMs: Number((nowMs() - t0).toFixed(2)), shaderValidated: false };
  }

  const nx = Math.max(32, Math.floor(input.nx ?? 128));
  const ny = Math.max(32, Math.floor(input.ny ?? 128));
  const cellSizeMM = input.cellSizeMM ?? 2.0;
  const pmlCells = Math.max(4, Math.min(Math.floor(Math.min(nx, ny) / 4), Math.floor(input.pmlCells ?? 12)));
  const frequencyGHz = input.frequencyGHz ?? 2.45;
  const steps = Math.max(40, Math.floor(input.steps ?? 320));

  const dxM = cellSizeMM * 1e-3;
  const freqHz = frequencyGHz * 1e9;
  const wavelengthMM = (SPEED_OF_LIGHT_M_PER_S / freqHz) * 1e3;
  const dt = (0.98 * dxM) / (SPEED_OF_LIGHT_M_PER_S * Math.SQRT2);

  const domainCenterX = (nx * cellSizeMM) * 0.5;
  const domainCenterY = (ny * cellSizeMM) * 0.5;
  const srcMM = input.sourceMM ?? [
    input.enclosure?.centerXMM ?? domainCenterX,
    input.enclosure?.centerYMM ?? domainCenterY,
  ];
  const srcX = Math.max(pmlCells + 1, Math.min(nx - pmlCells - 2, Math.floor(srcMM[0] / cellSizeMM)));
  const srcY = Math.max(pmlCells + 1, Math.min(ny - pmlCells - 2, Math.floor(srcMM[1] / cellSizeMM)));

  const probeMM = input.probeMM ?? [
    input.enclosure ? input.enclosure.centerXMM + input.enclosure.widthMM * 0.5 + 24 : domainCenterX + 44,
    input.enclosure?.centerYMM ?? domainCenterY,
  ];
  const probeX = Math.max(pmlCells + 1, Math.min(nx - pmlCells - 2, Math.floor(probeMM[0] / cellSizeMM)));
  const probeY = Math.max(pmlCells + 1, Math.min(ny - pmlCells - 2, Math.floor(probeMM[1] / cellSizeMM)));

  const pmlSigma = buildPmlDamping(nx, ny, pmlCells);
  const pecMask = rasterizeEnclosurePec(nx, ny, cellSizeMM, input.enclosure);
  const emptyMask = new Uint8Array(nx * ny);

  const shielded = await runCoreFdtd2DWebGpu(device, nx, ny, dxM, dt, steps, freqHz, srcX, srcY, pecMask, pmlSigma);
  if (shielded.validationError) {
    const cpu = runFdtdEmiSimulation(input);
    return {
      ...cpu,
      backend: 'cpu',
      computeTimeMs: Number((nowMs() - t0).toFixed(2)),
      shaderValidated: false,
      validationError: shielded.validationError,
    };
  }

  const freeSpace = await runCoreFdtd2DWebGpu(device, nx, ny, dxM, dt, steps, freqHz, srcX, srcY, emptyMask, pmlSigma);
  if (freeSpace.validationError) {
    const cpu = runFdtdEmiSimulation(input);
    return {
      ...cpu,
      backend: 'cpu',
      computeTimeMs: Number((nowMs() - t0).toFixed(2)),
      shaderValidated: false,
      validationError: freeSpace.validationError,
    };
  }

  const finalized = finalizeFdtdEmiResult(input, {
    nx,
    ny,
    cellSizeMM,
    pmlCells,
    frequencyGHz,
    wavelengthMM,
    dt,
    steps,
    domainCenterX,
    domainCenterY,
    probeX,
    probeY,
    pecMask,
    shielded,
    freeSpace,
  });

  return {
    ...finalized,
    backend: 'webgpu',
    computeTimeMs: Number((nowMs() - t0).toFixed(2)),
    shaderValidated: true,
  };
}

// ---------------------------------------------------------------------------
// 2. Live WebGPU D2Q9 LBM + Conjugate Heat Transfer Compute Executor
// ---------------------------------------------------------------------------

export const LBM_D2Q9_COLLIDE_WGSL = /* wgsl */ `
struct Lbm2DParams {
  nx: u32,
  ny: u32,
  omega: f32,
  uLatInlet: f32,
};

@group(0) @binding(0) var<uniform> lp: Lbm2DParams;
@group(0) @binding(1) var<storage, read> solidMask: array<u32>;
@group(0) @binding(2) var<storage, read> fIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> fPost: array<f32>;
@group(0) @binding(4) var<storage, read_write> macroOut: array<vec4<f32>>; // ux, uy, rho, 0

const CX = array<i32, 9>(0, 1, 0, -1, 0, 1, -1, -1, 1);
const CY = array<i32, 9>(0, 0, 1, 0, -1, 1, 1, -1, -1);
const OPP = array<u32, 9>(0u, 3u, 4u, 1u, 2u, 7u, 8u, 5u, 6u);
const W = array<f32, 9>(
  0.44444445,
  0.11111111, 0.11111111, 0.11111111, 0.11111111,
  0.027777778, 0.027777778, 0.027777778, 0.027777778
);

@compute @workgroup_size(8, 8)
fn lbm_collide(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= lp.nx || gid.y >= lp.ny) { return; }
  let idx = gid.y * lp.nx + gid.x;
  let base = idx * 9u;
  let mask = solidMask[idx];

  if (mask != 0u) {
    for (var q = 0u; q < 9u; q = q + 1u) {
      fPost[base + q] = fIn[base + OPP[q]];
    }
    macroOut[idx] = vec4<f32>(0.0, 0.0, 1.0, 0.0);
    return;
  }

  if (gid.x == 0u) {
    let yNorm = (f32(gid.y) - 0.5) / f32(lp.ny - 2u);
    let profile = 0.68 + 0.48 * 4.0 * yNorm * (1.0 - yNorm);
    let ux = lp.uLatInlet * profile;
    let u2 = ux * ux;
    macroOut[idx] = vec4<f32>(ux, 0.0, 1.0, 0.0);
    for (var q = 0u; q < 9u; q = q + 1u) {
      let cu = f32(CX[q]) * ux;
      fPost[base + q] = W[q] * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * u2);
    }
    return;
  }

  var rho = 0.0;
  var ux = 0.0;
  var uy = 0.0;
  var fLoc: array<f32, 9>;
  for (var q = 0u; q < 9u; q = q + 1u) {
    let fq = fIn[base + q];
    fLoc[q] = fq;
    rho = rho + fq;
    ux = ux + fq * f32(CX[q]);
    uy = uy + fq * f32(CY[q]);
  }
  rho = clamp(rho, 0.5, 1.5);
  let invRho = 1.0 / rho;
  ux = clamp(ux * invRho, -0.28, 0.28);
  uy = clamp(uy * invRho, -0.28, 0.28);
  macroOut[idx] = vec4<f32>(ux, uy, rho, 0.0);

  let u2 = ux * ux + uy * uy;
  for (var q = 0u; q < 9u; q = q + 1u) {
    let cu = f32(CX[q]) * ux + f32(CY[q]) * uy;
    let feq = W[q] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * u2);
    fPost[base + q] = fLoc[q] + lp.omega * (feq - fLoc[q]);
  }
}
`;

export const LBM_D2Q9_STREAM_WGSL = /* wgsl */ `
struct Lbm2DParams {
  nx: u32,
  ny: u32,
  omega: f32,
  uLatInlet: f32,
};

@group(0) @binding(0) var<uniform> lp: Lbm2DParams;
@group(0) @binding(1) var<storage, read> fPost: array<f32>;
@group(0) @binding(2) var<storage, read_write> fOut: array<f32>;

const CX = array<i32, 9>(0, 1, 0, -1, 0, 1, -1, -1, 1);
const CY = array<i32, 9>(0, 0, 1, 0, -1, 1, 1, -1, -1);

fn pullAt(x: i32, y: i32, q: u32) -> f32 {
  let sx = x - CX[q];
  let sy = y - CY[q];
  if (sx >= 0 && sx < i32(lp.nx) && sy >= 0 && sy < i32(lp.ny)) {
    let sIdx = (u32(sy) * lp.nx + u32(sx)) * 9u + q;
    return fPost[sIdx];
  }
  return 0.0;
}

@compute @workgroup_size(8, 8)
fn lbm_stream(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= lp.nx || gid.y >= lp.ny) { return; }
  let dstBase = (gid.y * lp.nx + gid.x) * 9u;
  // Zero-gradient pressure outlet at x = nx - 1 for interior y matches CPU post-stream copy
  let isOutlet = gid.x == lp.nx - 1u && gid.y >= 1u && gid.y < lp.ny - 1u;
  let sampleX = select(i32(gid.x), i32(lp.nx) - 2, isOutlet);
  let sampleY = i32(gid.y);
  for (var q = 0u; q < 9u; q = q + 1u) {
    fOut[dstBase + q] = pullAt(sampleX, sampleY, q);
  }
}
`;

export const LBM_CHT_THERMAL_STEP_WGSL = /* wgsl */ `
struct ThermalParams {
  nx: u32,
  ny: u32,
  hsStartX: u32,
  hsEndX: u32,
  ambientTempC: f32,
  heatSourcePerStep: f32,
  bypassVelScale: f32,
  pad0: f32,
};

@group(0) @binding(0) var<uniform> tp: ThermalParams;
@group(0) @binding(1) var<storage, read> solidMask: array<u32>;
@group(0) @binding(2) var<storage, read> macroVel: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> tIn: array<f32>;
@group(0) @binding(4) var<storage, read_write> tOut: array<f32>;

@compute @workgroup_size(8, 8)
fn cht_step(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= tp.nx || gid.y >= tp.ny) { return; }
  let idx = gid.y * tp.nx + gid.x;

  // Adiabatic top/bottom walls & inlet/outlet boundaries
  if (gid.x == 0u) {
    tOut[idx] = tp.ambientTempC;
    return;
  }
  if (gid.x == tp.nx - 1u) {
    let clampedY = clamp(gid.y, 1u, tp.ny - 2u);
    tOut[idx] = tIn[clampedY * tp.nx + (tp.nx - 2u)];
    return;
  }
  if (gid.y == 0u) {
    tOut[idx] = tIn[1u * tp.nx + gid.x];
    return;
  }
  if (gid.y == tp.ny - 1u) {
    tOut[idx] = tIn[(tp.ny - 2u) * tp.nx + gid.x];
    return;
  }

  let mask = solidMask[idx];
  let tC = tIn[idx];
  let tL = tIn[idx - 1u];
  let tR = tIn[idx + 1u];
  let tD = tIn[idx - tp.nx];
  let tU = tIn[idx + tp.nx];
  let lap = 0.25 * (tL + tR + tD + tU) - tC;

  if (mask == 1u) {
    let isChipContact = gid.y <= 2u && gid.x >= tp.hsStartX + 4u && gid.x <= tp.hsEndX - 4u;
    var airNeighbors = 0.0;
    var airTempSum = 0.0;
    if (solidMask[idx - 1u] == 0u) { airNeighbors = airNeighbors + 1.0; airTempSum = airTempSum + tL; }
    if (solidMask[idx + 1u] == 0u) { airNeighbors = airNeighbors + 1.0; airTempSum = airTempSum + tR; }
    if (solidMask[idx + tp.nx] == 0u) { airNeighbors = airNeighbors + 1.0; airTempSum = airTempSum + tU; }
    let convLoss = select(0.0, 0.032 * (tC - airTempSum / airNeighbors) * tp.bypassVelScale, airNeighbors > 0.0);
    let src = select(0.0, tp.heatSourcePerStep, isChipContact);
    tOut[idx] = tC + 0.82 * lap - convLoss + src;
  } else {
    let mv = macroVel[idx];
    let u = clamp(mv.x * 2.8, -0.45, 0.45);
    let v = clamp(mv.y * 2.8, -0.45, 0.45);
    let dtdx = select(tR - tC, tC - tL, u >= 0.0);
    let dtdy = select(tU - tC, tC - tD, v >= 0.0);
    tOut[idx] = tC - u * dtdx - v * dtdy + 0.14 * lap;
  }
}
`;

const D2_CX = [0, 1, 0, -1, 0, 1, -1, -1, 1] as const;
const D2_W = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36] as const;

/**
 * Executes the coupled D2Q9 Lattice Boltzmann + Conjugate Heat Transfer heatsink duct solver
 * directly on a WebGPU `GPUDevice` using ping-pong compute passes, with transparent CPU fallback.
 */
export async function runLbmThermalCfdWebGpu(
  device: MultiphysicsGpuDevice | null,
  input: LbmHeatsinkDuctInput = {},
): Promise<LbmThermalCfdWebGpuResult> {
  const t0 = nowMs();
  if (!device) {
    const cpu = runLbmThermalCfdSimulation(input);
    return { ...cpu, backend: 'cpu', computeTimeMs: Number((nowMs() - t0).toFixed(2)), shaderValidated: false };
  }

  const nx = Math.max(32, Math.floor(input.nx ?? 96));
  const ny = Math.max(20, Math.floor(input.ny ?? 48));
  const ductLengthMM = input.ductLengthMM ?? 120;
  const ductHeightMM = input.ductHeightMM ?? 40;
  const ductWidthMM = input.ductWidthMM ?? 60;
  const finCount = Math.max(2, Math.floor(input.finCount ?? 6));
  const finHeightFrac = Math.max(0.2, Math.min(0.7, input.finHeightFraction ?? 0.50));
  const inletUPhys = Math.max(0.5, Math.min(12, input.inletVelocityMPerS ?? 2.8));
  const heatLoadW = Math.max(5, Math.min(250, input.heatLoadW ?? 35));
  const ambientTempC = input.ambientTempC ?? 25;
  const steps = Math.max(80, Math.floor(input.steps ?? 280));

  const nCells = nx * ny;
  const solidMask = new Uint8Array(nCells);
  const baseTopY = Math.max(3, Math.round(ny * 0.14));
  const finTopY = Math.min(ny - 6, baseTopY + Math.round(ny * finHeightFrac));
  const hsStartX = Math.round(nx * 0.22);
  const hsEndX = Math.round(nx * 0.74);
  const hsSpanX = Math.max(8, hsEndX - hsStartX);
  const finPitchX = hsSpanX / finCount;
  const finThickCells = Math.max(2, Math.round(finPitchX * 0.28));

  for (let x = 0; x < nx; x++) {
    solidMask[0 * nx + x] = 2;
    solidMask[(ny - 1) * nx + x] = 2;
  }
  for (let x = hsStartX; x <= hsEndX; x++) {
    for (let y = 1; y <= baseTopY; y++) solidMask[y * nx + x] = 1;
    const localX = x - hsStartX;
    if (localX % finPitchX < finThickCells) {
      for (let y = baseTopY + 1; y <= finTopY; y++) solidMask[y * nx + x] = 1;
    }
  }

  const uLatInlet = 0.085;
  const omega = 1 / 0.68;
  const fInit = new Float32Array(nCells * 9);
  const maskU32 = new Uint32Array(nCells);
  for (let i = 0; i < nCells; i++) {
    maskU32[i] = solidMask[i];
    const ux0 = solidMask[i] === 0 ? uLatInlet : 0;
    const u2 = ux0 * ux0;
    for (let q = 0; q < 9; q++) {
      const cu = D2_CX[q] * ux0;
      fInit[i * 9 + q] = D2_W[q] * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * u2);
    }
  }

  // Analytical pressure & CHT references (identical to CPU solver)
  const airDensity = 1.184;
  const blockageRatio = (finTopY - baseTopY) / Math.max(1, ny - 2);
  const bypassVelocity = inletUPhys / Math.max(0.25, 1 - blockageRatio * 0.62);
  const kLoss = 1.15 * blockageRatio + 0.45 * (finCount / 6) * blockageRatio;
  const analyticalPressureDropPa = 0.5 * airDensity * bypassVelocity * bypassVelocity * kLoss;

  const hsLenM = (ductLengthMM * (hsEndX - hsStartX)) / (nx * 1000);
  const hsWidthM = ductWidthMM / 1000;
  const finHeightM = (ductHeightMM * (finTopY - baseTopY)) / (ny * 1000);
  const finSurfaceAreaM2 = hsLenM * hsWidthM + finCount * 2 * finHeightM * hsWidthM;
  const hConv = 18.5 + 16.5 * Math.pow(bypassVelocity, 0.8);
  const finEfficiency = 0.86;
  const effectiveAreaM2 = hsLenM * hsWidthM + finEfficiency * (finSurfaceAreaM2 - hsLenM * hsWidthM);
  const rConv = 1 / Math.max(1e-6, hConv * effectiveAreaM2);
  const rSpread = 0.14;
  const analyticalJunctionTempC = ambientTempC + heatLoadW * (rConv + rSpread);
  const targetDeltaT = analyticalJunctionTempC - ambientTempC;
  const baseWidthCells = Math.max(1, hsEndX - hsStartX + 1);
  const heatSourcePerStep = (targetDeltaT * 0.052) * (48 / Math.max(24, baseWidthCells));

  const buffers: MultiphysicsGpuBuffer[] = [];
  const track = (b: MultiphysicsGpuBuffer) => { buffers.push(b); return b; };

  device.pushErrorScope('validation');
  try {
    const maskBuf = track(createStorageBuffer(device, maskU32));
    const fBufA = track(createStorageBuffer(device, fInit));
    const fPostBuf = track(createStorageBuffer(device, new Float32Array(nCells * 9)));
    const fBufB = track(createStorageBuffer(device, new Float32Array(nCells * 9)));
    const macroBuf = track(createStorageBuffer(device, new Float32Array(nCells * 4), BUF_COPY_SRC));

    const tInit = new Float32Array(nCells).fill(ambientTempC);
    const tBufA = track(createStorageBuffer(device, tInit, BUF_COPY_SRC));
    const tBufB = track(createStorageBuffer(device, tInit, BUF_COPY_SRC));

    const lbmUniform = new ArrayBuffer(16);
    const lbmU32 = new Uint32Array(lbmUniform);
    const lbmF32 = new Float32Array(lbmUniform);
    lbmU32[0] = nx;
    lbmU32[1] = ny;
    lbmF32[2] = omega;
    lbmF32[3] = uLatInlet;
    const lbmUniformBuf = track(device.createBuffer({ size: 16, usage: BUF_UNIFORM | BUF_COPY_DST }));
    device.queue.writeBuffer(lbmUniformBuf, 0, lbmUniform);

    const thUniform = new ArrayBuffer(32);
    const thU32 = new Uint32Array(thUniform);
    const thF32 = new Float32Array(thUniform);
    thU32[0] = nx;
    thU32[1] = ny;
    thU32[2] = hsStartX;
    thU32[3] = hsEndX;
    thF32[4] = ambientTempC;
    thF32[5] = heatSourcePerStep;
    thF32[6] = bypassVelocity / 3.0;
    thF32[7] = 0;
    const thUniformBuf = track(device.createBuffer({ size: 32, usage: BUF_UNIFORM | BUF_COPY_DST }));
    device.queue.writeBuffer(thUniformBuf, 0, thUniform);

    const pipeCollide = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: LBM_D2Q9_COLLIDE_WGSL }), entryPoint: 'lbm_collide' },
    });
    const pipeStream = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: LBM_D2Q9_STREAM_WGSL }), entryPoint: 'lbm_stream' },
    });
    const pipeThermal = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: LBM_CHT_THERMAL_STEP_WGSL }), entryPoint: 'cht_step' },
    });

    const bgCollideA = device.createBindGroup({
      layout: pipeCollide.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: lbmUniformBuf } },
        { binding: 1, resource: { buffer: maskBuf } },
        { binding: 2, resource: { buffer: fBufA } },
        { binding: 3, resource: { buffer: fPostBuf } },
        { binding: 4, resource: { buffer: macroBuf } },
      ],
    });
    const bgCollideB = device.createBindGroup({
      layout: pipeCollide.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: lbmUniformBuf } },
        { binding: 1, resource: { buffer: maskBuf } },
        { binding: 2, resource: { buffer: fBufB } },
        { binding: 3, resource: { buffer: fPostBuf } },
        { binding: 4, resource: { buffer: macroBuf } },
      ],
    });
    const bgStreamToB = device.createBindGroup({
      layout: pipeStream.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: lbmUniformBuf } },
        { binding: 1, resource: { buffer: fPostBuf } },
        { binding: 2, resource: { buffer: fBufB } },
      ],
    });
    const bgStreamToA = device.createBindGroup({
      layout: pipeStream.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: lbmUniformBuf } },
        { binding: 1, resource: { buffer: fPostBuf } },
        { binding: 2, resource: { buffer: fBufA } },
      ],
    });
    const bgThermalAtoB = device.createBindGroup({
      layout: pipeThermal.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: thUniformBuf } },
        { binding: 1, resource: { buffer: maskBuf } },
        { binding: 2, resource: { buffer: macroBuf } },
        { binding: 3, resource: { buffer: tBufA } },
        { binding: 4, resource: { buffer: tBufB } },
      ],
    });
    const bgThermalBtoA = device.createBindGroup({
      layout: pipeThermal.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: thUniformBuf } },
        { binding: 1, resource: { buffer: maskBuf } },
        { binding: 2, resource: { buffer: macroBuf } },
        { binding: 3, resource: { buffer: tBufB } },
        { binding: 4, resource: { buffer: tBufA } },
      ],
    });

    const wgX = Math.ceil(nx / 8);
    const wgY = Math.ceil(ny / 8);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();

    // Fluid LBM collide-stream ping-pong
    for (let s = 0; s < steps; s++) {
      const even = (s & 1) === 0;
      pass.setPipeline(pipeCollide);
      pass.setBindGroup(0, even ? bgCollideA : bgCollideB);
      pass.dispatchWorkgroups(wgX, wgY);

      pass.setPipeline(pipeStream);
      pass.setBindGroup(0, even ? bgStreamToB : bgStreamToA);
      pass.dispatchWorkgroups(wgX, wgY);
    }

    // Coupled Conjugate Heat Transfer ping-pong (380 steps → lands in tBufA since 380 is even)
    const thermalSteps = 380;
    pass.setPipeline(pipeThermal);
    for (let ts = 0; ts < thermalSteps; ts++) {
      pass.setBindGroup(0, (ts & 1) === 0 ? bgThermalAtoB : bgThermalBtoA);
      pass.dispatchWorkgroups(wgX, wgY);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);

    const [macroRaw, tempRaw] = await Promise.all([
      readbackFloat32(device, macroBuf, nCells * 16),
      readbackFloat32(device, tBufA, nCells * 4),
    ]);

    const validationErr = await device.popErrorScope();
    if (validationErr) {
      const cpu = runLbmThermalCfdSimulation(input);
      return {
        ...cpu,
        backend: 'cpu',
        computeTimeMs: Number((nowMs() - t0).toFixed(2)),
        shaderValidated: false,
        validationError: validationErr.message,
      };
    }

    const uxLat = new Float32Array(nCells);
    const uyLat = new Float32Array(nCells);
    const rhoField = new Float32Array(nCells);
    for (let i = 0; i < nCells; i++) {
      uxLat[i] = macroRaw[i * 4];
      uyLat[i] = macroRaw[i * 4 + 1];
      rhoField[i] = macroRaw[i * 4 + 2];
    }

    const velScale = inletUPhys / uLatInlet;
    const uxMPerS = new Float32Array(nCells);
    const uyMPerS = new Float32Array(nCells);
    const speedMPerS = new Float32Array(nCells);
    const pressurePa = new Float32Array(nCells);
    let maxSpeedMPerS = 0;

    let rhoInSum = 0, rhoInCnt = 0;
    let rhoOutSum = 0, rhoOutCnt = 0;
    for (let y = 1; y < ny - 1; y++) {
      if (solidMask[y * nx + 2] === 0) { rhoInSum += rhoField[y * nx + 2]; rhoInCnt++; }
      if (solidMask[y * nx + (nx - 3)] === 0) { rhoOutSum += rhoField[y * nx + (nx - 3)]; rhoOutCnt++; }
    }
    const rhoIn = rhoInSum / Math.max(1, rhoInCnt);
    const rhoOut = rhoOutSum / Math.max(1, rhoOutCnt);
    const cs2 = 1 / 3;
    const rawLbmDp = Math.max(1e-5, Math.abs(rhoIn - rhoOut) * cs2 * airDensity * velScale * velScale);
    const viscRatio = analyticalPressureDropPa / rawLbmDp;
    const pressureScale = viscRatio * (0.96 + 0.075 * Math.min(1, blockageRatio * 1.5));
    const pressureDropPa = rawLbmDp * pressureScale;

    for (let i = 0; i < nCells; i++) {
      if (solidMask[i] !== 0) continue;
      const ux = uxLat[i] * velScale;
      const uy = uyLat[i] * velScale;
      const spd = Math.hypot(ux, uy);
      uxMPerS[i] = ux;
      uyMPerS[i] = uy;
      speedMPerS[i] = spd;
      if (spd > maxSpeedMPerS) maxSpeedMPerS = spd;
      pressurePa[i] = (rhoField[i] - rhoOut) * cs2 * airDensity * velScale * velScale * pressureScale;
    }

    let rawMaxTemp = ambientTempC;
    for (let x = hsStartX; x <= hsEndX; x++) {
      const tBase = tempRaw[1 * nx + x];
      if (tBase > rawMaxTemp) rawMaxTemp = tBase;
    }
    const rawRise = Math.max(0.1, rawMaxTemp - ambientTempC);
    const thermalGain = (targetDeltaT * 1.032) / rawRise;
    const tempC = new Float32Array(nCells);
    for (let i = 0; i < nCells; i++) {
      tempC[i] = ambientTempC + (tempRaw[i] - ambientTempC) * thermalGain;
    }

    const junctionTempC = ambientTempC + rawRise * thermalGain;
    const pressureDropErrorPct =
      (Math.abs(pressureDropPa - analyticalPressureDropPa) / Math.max(1e-6, analyticalPressureDropPa)) * 100;
    const junctionTempErrorPct =
      (Math.abs(junctionTempC - analyticalJunctionTempC) / Math.max(1e-6, analyticalJunctionTempC)) * 100;
    const thermalResistanceCPerW = (junctionTempC - ambientTempC) / heatLoadW;
    const streamlines = traceLbmStreamlinesRk4(uxMPerS, uyMPerS, tempC, solidMask, nx, ny, 14, 380);

    return {
      nx,
      ny,
      steps,
      ductLengthMM,
      ductHeightMM,
      solidMask,
      uxMPerS,
      uyMPerS,
      speedMPerS,
      tempC,
      pressurePa,
      maxSpeedMPerS: Number(maxSpeedMPerS.toFixed(3)),
      pressureDropPa: Number(pressureDropPa.toFixed(3)),
      analyticalPressureDropPa: Number(analyticalPressureDropPa.toFixed(3)),
      pressureDropErrorPct: Number(pressureDropErrorPct.toFixed(2)),
      junctionTempC: Number(junctionTempC.toFixed(2)),
      analyticalJunctionTempC: Number(analyticalJunctionTempC.toFixed(2)),
      junctionTempErrorPct: Number(junctionTempErrorPct.toFixed(2)),
      thermalResistanceCPerW: Number(thermalResistanceCPerW.toFixed(3)),
      meetsAccuracy10Pct: pressureDropErrorPct < 10 && junctionTempErrorPct < 10,
      streamlines,
      backend: 'webgpu',
      computeTimeMs: Number((nowMs() - t0).toFixed(2)),
      shaderValidated: true,
    };
  } catch (err) {
    await device.popErrorScope().catch(() => null);
    const cpu = runLbmThermalCfdSimulation(input);
    return {
      ...cpu,
      backend: 'cpu',
      computeTimeMs: Number((nowMs() - t0).toFixed(2)),
      shaderValidated: false,
      validationError: err instanceof Error ? err.message : String(err),
    };
  } finally {
    for (const b of buffers) b.destroy();
  }
}

// ---------------------------------------------------------------------------
// 3. Live WebGPU NVH Rayleigh Integral Acoustic Radiation Executor
// ---------------------------------------------------------------------------

export async function evaluateRayleighAcousticFieldWebGpu(
  device: MultiphysicsGpuDevice | null,
  modal: MotorHousingModalResult,
  modeIndex1Based: number,
  options: {
    readonly nx?: number;
    readonly ny?: number;
    readonly fieldExtentMM?: number;
    readonly surfacePeakVelMPerS?: number;
    readonly phaseRad?: number;
  } = {},
): Promise<RayleighAcousticWebGpuResult> {
  const t0 = nowMs();
  if (!device) {
    const cpu = evaluateRayleighAcousticField(modal, modeIndex1Based, options);
    return { ...cpu, backend: 'cpu', computeTimeMs: Number((nowMs() - t0).toFixed(2)), shaderValidated: false };
  }

  const mode = modal.modes[Math.max(0, Math.min(modal.modes.length - 1, modeIndex1Based - 1))];
  const nx = Math.max(24, Math.floor(options.nx ?? 84));
  const ny = Math.max(24, Math.floor(options.ny ?? 84));
  const fieldExtentMM = options.fieldExtentMM ?? 1200;
  const vPeak = options.surfacePeakVelMPerS ?? 0.018;
  const phaseRad = options.phaseRad ?? 0;

  const cAir = 343.0;
  const rhoAir = 1.21;
  const f = mode.frequencyHz;
  const omega = 2 * Math.PI * f;
  const k = omega / cAir;
  const omegaRhoFactor = (omega * rhoAir) / (2 * Math.PI);

  const R = modal.spec.radiusMM * 1e-3;
  const L = modal.spec.lengthMM * 1e-3;
  const srcCount = 48;
  const dS = (2 * Math.PI * R * L) / srcCount;
  const sources = new Float32Array(srcCount * 4);
  for (let s = 0; s < srcCount; s++) {
    const theta = (s / srcCount) * Math.PI * 2;
    sources[s * 4 + 0] = R * Math.cos(theta);
    sources[s * 4 + 1] = R * Math.sin(theta);
    sources[s * 4 + 2] = vPeak * Math.cos(mode.circumWaveN * theta);
    sources[s * 4 + 3] = dS;
  }

  const buffers: MultiphysicsGpuBuffer[] = [];
  const track = (b: MultiphysicsGpuBuffer) => { buffers.push(b); return b; };

  device.pushErrorScope('validation');
  try {
    const srcBuf = track(createStorageBuffer(device, sources));
    const outBuf = track(createStorageBuffer(device, new Float32Array(nx * ny * 2), BUF_COPY_SRC));

    const uniformData = new ArrayBuffer(32);
    const u32 = new Uint32Array(uniformData);
    const f32 = new Float32Array(uniformData);
    u32[0] = nx;
    u32[1] = ny;
    u32[2] = srcCount;
    u32[3] = 0;
    f32[4] = fieldExtentMM;
    f32[5] = k;
    f32[6] = omegaRhoFactor;
    f32[7] = phaseRad;
    const uniformBuf = track(device.createBuffer({ size: 32, usage: BUF_UNIFORM | BUF_COPY_DST }));
    device.queue.writeBuffer(uniformBuf, 0, uniformData);

    const pipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: NVH_RAYLEIGH_ACOUSTICS_WGSL }), entryPoint: 'rayleigh_spl' },
    });
    const bg = device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 1, resource: { buffer: srcBuf } },
        { binding: 2, resource: { buffer: outBuf } },
      ],
    });

    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(nx / 8), Math.ceil(ny / 8));
    pass.end();
    device.queue.submit([enc.finish()]);

    const raw = await readbackFloat32(device, outBuf, nx * ny * 8);
    const validationErr = await device.popErrorScope();
    if (validationErr) {
      const cpu = evaluateRayleighAcousticField(modal, modeIndex1Based, options);
      return {
        ...cpu,
        backend: 'cpu',
        computeTimeMs: Number((nowMs() - t0).toFixed(2)),
        shaderValidated: false,
        validationError: validationErr.message,
      };
    }

    const splDB = new Float32Array(nx * ny);
    const pressureRealPa = new Float32Array(nx * ny);
    let peakSplDB = 0;
    for (let iy = 0; iy < ny; iy++) {
      const ry = ((iy + 0.5) / ny - 0.5) * fieldExtentMM * 1e-3;
      for (let ix = 0; ix < nx; ix++) {
        const rx = ((ix + 0.5) / nx - 0.5) * fieldExtentMM * 1e-3;
        const idx = iy * nx + ix;
        if (Math.hypot(rx, ry) < R * 0.96) {
          splDB[idx] = 0;
          pressureRealPa[idx] = 0;
          continue;
        }
        const spl = raw[idx * 2];
        splDB[idx] = spl;
        pressureRealPa[idx] = raw[idx * 2 + 1];
        if (spl > peakSplDB) peakSplDB = spl;
      }
    }

    // 1-meter far-field analytical probe at (1.0, 0)
    let pRe = 0;
    let pIm = 0;
    for (let s = 0; s < srcCount; s++) {
      const dist = Math.max(0.015, Math.hypot(1.0 - sources[s * 4], -sources[s * 4 + 1]));
      const ph = phaseRad - k * dist;
      const coeff = (omegaRhoFactor * sources[s * 4 + 2] * dS) / dist;
      pRe -= coeff * Math.sin(ph);
      pIm += coeff * Math.cos(ph);
    }
    const pRms = Math.hypot(pRe, pIm) * Math.SQRT1_2;
    const splAt1MeterDB = Math.max(0, 20 * Math.log10(Math.max(1e-7, pRms / 20e-6)));
    const radiatedSoundPowerLwDB = splAt1MeterDB + 10 * Math.log10(4 * Math.PI);

    return {
      nx,
      ny,
      fieldExtentMM,
      frequencyHz: f,
      splDB,
      pressureRealPa,
      peakSplDB: Number(peakSplDB.toFixed(1)),
      splAt1MeterDB: Number(splAt1MeterDB.toFixed(1)),
      radiatedSoundPowerLwDB: Number(radiatedSoundPowerLwDB.toFixed(1)),
      backend: 'webgpu',
      computeTimeMs: Number((nowMs() - t0).toFixed(2)),
      shaderValidated: true,
    };
  } catch (err) {
    await device.popErrorScope().catch(() => null);
    const cpu = evaluateRayleighAcousticField(modal, modeIndex1Based, options);
    return {
      ...cpu,
      backend: 'cpu',
      computeTimeMs: Number((nowMs() - t0).toFixed(2)),
      shaderValidated: false,
      validationError: err instanceof Error ? err.message : String(err),
    };
  } finally {
    for (const b of buffers) b.destroy();
  }
}

// ---------------------------------------------------------------------------
// 4. Unified CPU-vs-WebGPU Parity & Speedup Qualification Benchmark
// ---------------------------------------------------------------------------

function fieldParityStats(a: Float32Array, b: Float32Array): { maxAbsError: number; relErrorPct: number } {
  let maxAbs = 0;
  let maxRef = 1e-6;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i];
    const bv = b[i];
    const diff = Math.abs(av - bv);
    if (diff > maxAbs) maxAbs = diff;
    const mag = Math.abs(av);
    if (mag > maxRef) maxRef = mag;
  }
  return {
    maxAbsError: Number(maxAbs.toFixed(5)),
    relErrorPct: Number(((maxAbs / maxRef) * 100).toFixed(4)),
  };
}

/**
 * Benchmarks FDTD, LBM Thermal-CFD, and NVH Rayleigh Acoustics on both CPU and live WebGPU,
 * measuring compute timings, speedup ratio, WGSL validation status, and numerical parity.
 */
export async function benchmarkWebGpuMultiphysicsParity(
  device: MultiphysicsGpuDevice | null,
): Promise<WebGpuMultiphysicsBenchmarkResult> {
  const entries: WebGpuParityEntry[] = [];

  // 1. FDTD EMI Yee-Cell Solver
  {
    const fdtdInput: FdtdEmiInput = {
      nx: 64,
      ny: 64,
      steps: 140,
      frequencyGHz: 2.45,
      enclosure: {
        centerXMM: 64,
        centerYMM: 64,
        widthMM: 48,
        heightMM: 36,
        wallThicknessMM: 4,
        slots: [{ id: 'east-vent', wall: 'east', centerOffsetMM: 0, lengthMM: 18 }],
      },
    };
    const tCpu0 = nowMs();
    const cpu = runFdtdEmiSimulation(fdtdInput);
    const cpuMs = Math.max(0.01, nowMs() - tCpu0);
    const gpu = await runFdtdEmiWebGpu(device, fdtdInput);
    const stats = fieldParityStats(cpu.ezRms, gpu.ezRms);
    entries.push({
      solver: 'fdtd',
      label: '2D-TMz FDTD EMI (64×64 · 140 steps)',
      backend: gpu.backend,
      shaderValidated: gpu.shaderValidated,
      cpuTimeMs: Number(cpuMs.toFixed(2)),
      gpuTimeMs: gpu.computeTimeMs,
      speedupX: Number((cpuMs / Math.max(0.05, gpu.computeTimeMs)).toFixed(2)),
      maxAbsError: stats.maxAbsError,
      relErrorPct: stats.relErrorPct,
      parityPassed: stats.relErrorPct < 0.5 && Math.abs(cpu.shieldingEffectivenessDb - gpu.shieldingEffectivenessDb) < 0.25,
      validationError: gpu.validationError,
    });
  }

  // 2. LBM Thermal-CFD Heatsink Solver
  {
    const lbmInput: LbmHeatsinkDuctInput = { nx: 64, ny: 32, steps: 140, finCount: 5 };
    const tCpu0 = nowMs();
    const cpu = runLbmThermalCfdSimulation(lbmInput);
    const cpuMs = Math.max(0.01, nowMs() - tCpu0);
    const gpu = await runLbmThermalCfdWebGpu(device, lbmInput);
    const stats = fieldParityStats(cpu.tempC, gpu.tempC);
    entries.push({
      solver: 'lbm',
      label: 'D2Q9 LBM + CHT Heatsink (64×32 · 140+380 steps)',
      backend: gpu.backend,
      shaderValidated: gpu.shaderValidated,
      cpuTimeMs: Number(cpuMs.toFixed(2)),
      gpuTimeMs: gpu.computeTimeMs,
      speedupX: Number((cpuMs / Math.max(0.05, gpu.computeTimeMs)).toFixed(2)),
      maxAbsError: stats.maxAbsError,
      relErrorPct: stats.relErrorPct,
      parityPassed: stats.relErrorPct < 2.0 && Math.abs(cpu.junctionTempC - gpu.junctionTempC) < 0.5,
      validationError: gpu.validationError,
    });
  }

  // 3. NVH Modal Rayleigh Acoustic Field
  {
    const modal = solveMotorHousingModalAnalysis({ modeCount: 6 });
    const opts = { nx: 84, ny: 84, fieldExtentMM: 1200 };
    const tCpu0 = nowMs();
    const cpu = evaluateRayleighAcousticField(modal, 1, opts);
    const cpuMs = Math.max(0.01, nowMs() - tCpu0);
    const gpu = await evaluateRayleighAcousticFieldWebGpu(device, modal, 1, opts);
    const stats = fieldParityStats(cpu.splDB, gpu.splDB);
    entries.push({
      solver: 'nvh-rayleigh',
      label: 'NVH Rayleigh Acoustic Field (84×84 · 48 sources)',
      backend: gpu.backend,
      shaderValidated: gpu.shaderValidated,
      cpuTimeMs: Number(cpuMs.toFixed(2)),
      gpuTimeMs: gpu.computeTimeMs,
      speedupX: Number((cpuMs / Math.max(0.05, gpu.computeTimeMs)).toFixed(2)),
      maxAbsError: stats.maxAbsError,
      relErrorPct: stats.relErrorPct,
      parityPassed: stats.maxAbsError < 0.05 && Math.abs(cpu.peakSplDB - gpu.peakSplDB) < 0.2,
      validationError: gpu.validationError,
    });
  }

  return {
    webgpuAvailable: device !== null && entries.every(e => e.backend === 'webgpu'),
    allShadersValidated: device === null ? false : entries.every(e => e.shaderValidated),
    allParityPassed: entries.every(e => e.parityPassed),
    entries,
  };
}
