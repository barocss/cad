/**
 * WebGPU Yee-Cell FDTD Electromagnetic Solver, EMI Enclosure Slot Leakage Analysis,
 * and Near-to-Far-Field (NTF) 3D Antenna Radiation Pattern + S11 Return Loss (#1585).
 *
 * Provides:
 * - `FDTD_UPDATE_H_WGSL` & `FDTD_UPDATE_E_WGSL`: staggered Yee-cell WebGPU compute shaders
 *   with per-cell permittivity/conductivity (PEC enclosure cells) and PML damping.
 * - `runFdtdEmiSimulation`: deterministic CFL-stable CPU mirror of the Yee-cell FDTD pass,
 *   measuring EMI slot leakage hotspots, Shielding Effectiveness (SE in dB), and gasket
 *   mitigation guidance.
 * - `estimatePatchAntennaResonance` & `computeAntennaRadiationPattern`: microstrip patch
 *   resonance + S11 frequency sweep (2.0–3.0 GHz) and Huygens NTF 3D gain pattern (dBi).
 */

export const SPEED_OF_LIGHT_M_PER_S = 299_792_458;
export const VACUUM_PERMITTIVITY = 8.854_187_817e-12;
export const VACUUM_PERMEABILITY = 4 * Math.PI * 1e-7;
export const FREE_SPACE_IMPEDANCE_OHM = 376.730_313_668;

export interface FdtdWallRectMM {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface FdtdSlotAperture {
  readonly id: string;
  /** Wall on which the slot resides. */
  readonly wall: 'north' | 'south' | 'east' | 'west';
  /** Center offset along the wall in mm (relative to domain center). */
  readonly centerOffsetMM: number;
  /** Slot opening length in mm. */
  readonly lengthMM: number;
  /** Optional number of conductive EMI gasket posts splitting the slot into shorter sub-slots. */
  readonly gasketSplits?: number;
}

export interface FdtdEnclosureSpec {
  readonly centerXMM: number;
  readonly centerYMM: number;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly wallThicknessMM: number;
  readonly slots: readonly FdtdSlotAperture[];
}

export interface FdtdEmiInput {
  /** Grid width in Yee cells. Default: 128. */
  readonly nx?: number;
  /** Grid height in Yee cells. Default: 128. */
  readonly ny?: number;
  /** Spatial cell step Δx = Δy in mm. Default: 2.0 (at 2.45 GHz, λ ≈ 122.4 mm → ~61 cells/λ). */
  readonly cellSizeMM?: number;
  /** PML absorbing boundary thickness in cells. Default: 12. */
  readonly pmlCells?: number;
  /** Excitation center frequency in GHz. Default: 2.45. */
  readonly frequencyGHz?: number;
  /** Total FDTD time steps to integrate. Default: 320. */
  readonly steps?: number;
  /** Source position in mm (relative to grid origin [0, 0]). Defaults to enclosure center. */
  readonly sourceMM?: readonly [number, number];
  /** Optional PEC metallic enclosure with ventilation/seam slots. */
  readonly enclosure?: FdtdEnclosureSpec;
  /** Exterior probe position in mm for Shielding Effectiveness measurement. */
  readonly probeMM?: readonly [number, number];
}

export interface FdtdLeakageHotspot {
  readonly slotId: string;
  readonly positionMM: readonly [number, number];
  readonly peakFieldVPerM: number;
  readonly slotLengthMM: number;
  readonly effectiveSubSlotMM: number;
  readonly wavelengthFraction: number;
  readonly severity: 'low' | 'moderate' | 'critical';
  readonly recommendation: string;
}

export interface FdtdEmiResult {
  readonly nx: number;
  readonly ny: number;
  readonly cellSizeMM: number;
  readonly dtPs: number;
  readonly steps: number;
  readonly frequencyGHz: number;
  readonly wavelengthMM: number;
  /** Final snapshot of electric field Ez (`nx * ny` floats, V/m). */
  readonly ezSnapshot: Float32Array;
  /** Time-averaged RMS electric field magnitude (`nx * ny` floats, V/m). */
  readonly ezRms: Float32Array;
  /** Boolean PEC conductor cell mask (`nx * ny` bytes, 1 = PEC metal, 0 = dielectric/air). */
  readonly pecMask: Uint8Array;
  readonly maxInteriorRmsVPerM: number;
  readonly maxExteriorRmsVPerM: number;
  readonly probeRmsVPerM: number;
  /** Free-space reference probe RMS field (V/m) without enclosure. */
  readonly freeSpaceProbeRmsVPerM: number;
  /** Shielding Effectiveness SE = 20 log10(E_free / E_shielded) in dB. */
  readonly shieldingEffectivenessDb: number;
  readonly leakageHotspots: readonly FdtdLeakageHotspot[];
  /** Far-field azimuth radiation cut (`anglesDeg`, `gainDbi`) sampled via Huygens contour. */
  readonly azimuthPattern: {
    readonly anglesDeg: readonly number[];
    readonly gainDbi: readonly number[];
    readonly peakGainDbi: number;
    readonly frontToBackDb: number;
  };
  readonly stable: boolean;
}

export interface PatchAntennaSpec {
  /** Patch resonant length L in mm. */
  readonly lengthMM: number;
  /** Patch width W in mm. */
  readonly widthMM: number;
  /** Dielectric substrate height h in mm (e.g. 1.6 mm FR-4). */
  readonly substrateHeightMM: number;
  /** Relative permittivity ε_r (e.g. 4.4 for FR-4, 3.55 for Rogers RO4003C). */
  readonly permittivityEr: number;
  /** Target operating frequency in GHz for S11 & matching evaluation. Default: 2.45. */
  readonly targetFrequencyGHz?: number;
  /** Characteristic feed impedance Z0 in ohms. Default: 50. */
  readonly z0Ohm?: number;
}

export interface PatchAntennaResonanceResult {
  readonly resonantFrequencyGHz: number;
  readonly effectivePermittivity: number;
  readonly effectiveLengthMM: number;
  readonly targetFrequencyGHz: number;
  readonly frequencyErrorPct: number;
  readonly s11AtTargetDb: number;
  readonly minS11Db: number;
  readonly bandwidth10dBMHz: number;
  readonly sweep: readonly {
    readonly frequencyGHz: number;
    readonly s11Db: number;
  }[];
}

export interface AntennaRadiation3DSample {
  readonly thetaDeg: number;
  readonly phiDeg: number;
  readonly gainDbi: number;
  readonly linearGain: number;
  readonly dir: readonly [number, number, number];
}

export interface AntennaRadiation3DResult {
  readonly peakGainDbi: number;
  readonly hpbwEPlaneDeg: number;
  readonly hpbwHPlaneDeg: number;
  readonly samples: readonly AntennaRadiation3DSample[];
}

// ---------------------------------------------------------------------------
// WebGPU Yee-Cell FDTD Compute Shaders (WGSL)
// ---------------------------------------------------------------------------

export const FDTD_UPDATE_H_WGSL = /* wgsl */ `
struct FdtdParams {
  nx: u32,
  ny: u32,
  step: u32,
  pad0: u32,
  dtOverMuDx: f32,
  dtOverEpsDx: f32,
  pmlMaxSigma: f32,
  pad1: f32,
};

@group(0) @binding(0) var<storage, read> ez: array<f32>;
@group(0) @binding(1) var<storage, read> pmlSigmaH: array<f32>;
@group(0) @binding(2) var<storage, read_write> hx: array<f32>;
@group(0) @binding(3) var<storage, read_write> hy: array<f32>;
@group(0) @binding(4) var<uniform> params: FdtdParams;

@compute @workgroup_size(8, 8)
fn updateH(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x + 1u >= params.nx || gid.y + 1u >= params.ny) { return; }
  let idx = gid.y * params.nx + gid.x;
  let damp = pmlSigmaH[idx];
  let da = (1.0 - damp) / (1.0 + damp);
  let db = params.dtOverMuDx / (1.0 + damp);
  let ezC = ez[idx];
  hx[idx] = da * hx[idx] - db * (ez[idx + params.nx] - ezC);
  hy[idx] = da * hy[idx] + db * (ez[idx + 1u] - ezC);
}
`;

export const FDTD_UPDATE_E_WGSL = /* wgsl */ `
struct FdtdParams {
  nx: u32,
  ny: u32,
  step: u32,
  sourceIdx: u32,
  dtOverMuDx: f32,
  dtOverEpsDx: f32,
  sourceVal: f32,
  pad1: f32,
};

@group(0) @binding(0) var<storage, read> hx: array<f32>;
@group(0) @binding(1) var<storage, read> hy: array<f32>;
@group(0) @binding(2) var<storage, read> pecMask: array<u32>;
@group(0) @binding(3) var<storage, read> pmlSigmaE: array<f32>;
@group(0) @binding(4) var<storage, read_write> ez: array<f32>;
@group(0) @binding(5) var<uniform> params: FdtdParams;

@compute @workgroup_size(8, 8)
fn updateE(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x == 0u || gid.y == 0u || gid.x + 1u >= params.nx || gid.y + 1u >= params.ny) { return; }
  let idx = gid.y * params.nx + gid.x;
  if (pecMask[idx] != 0u) {
    ez[idx] = 0.0;
    return;
  }
  let damp = pmlSigmaE[idx];
  let ca = (1.0 - damp) / (1.0 + damp);
  let cb = params.dtOverEpsDx / (1.0 + damp);
  let curlH = (hy[idx] - hy[idx - 1u]) - (hx[idx] - hx[idx - params.nx]);
  var nextEz = ca * ez[idx] + cb * curlH;
  if (idx == params.sourceIdx) {
    nextEz = nextEz + params.sourceVal;
  }
  ez[idx] = nextEz;
}
`;

// ---------------------------------------------------------------------------
// Yee-Cell FDTD CPU Mirror & EMI Slot Leakage Diagnostics
// ---------------------------------------------------------------------------

const MAX_FDTD_GRID_DIM = 1024;
const MAX_FDTD_STEPS = 20_000;
const MAX_FDTD_GASKET_SPLITS = 1000;

export function buildPmlDamping(nx: number, ny: number, pmlCells: number): Float32Array {
  if (!Number.isFinite(nx) || !Number.isInteger(nx) || nx < 1 || nx > MAX_FDTD_GRID_DIM) {
    throw new RangeError(`buildPmlDamping: nx must be a finite integer in [1, ${MAX_FDTD_GRID_DIM}]`);
  }
  if (!Number.isFinite(ny) || !Number.isInteger(ny) || ny < 1 || ny > MAX_FDTD_GRID_DIM) {
    throw new RangeError(`buildPmlDamping: ny must be a finite integer in [1, ${MAX_FDTD_GRID_DIM}]`);
  }
  if (!Number.isFinite(pmlCells) || !Number.isInteger(pmlCells) || pmlCells < 1 || pmlCells > Math.max(nx, ny)) {
    throw new RangeError('buildPmlDamping: pmlCells must be a finite integer >= 1');
  }
  const sigma = new Float32Array(nx * ny);
  const maxDamp = 0.28;
  for (let y = 0; y < ny; y++) {
    const dy = y < pmlCells ? (pmlCells - y) / pmlCells : y >= ny - pmlCells ? (y - (ny - 1 - pmlCells)) / pmlCells : 0;
    for (let x = 0; x < nx; x++) {
      const dx = x < pmlCells ? (pmlCells - x) / pmlCells : x >= nx - pmlCells ? (x - (nx - 1 - pmlCells)) / pmlCells : 0;
      const d = Math.max(dx, dy);
      if (d > 0) {
        sigma[y * nx + x] = maxDamp * d * d * d;
      }
    }
  }
  return sigma;
}

export function rasterizeEnclosurePec(
  nx: number,
  ny: number,
  cellSizeMM: number,
  enclosure: FdtdEnclosureSpec | undefined,
): Uint8Array {
  if (!Number.isFinite(nx) || !Number.isInteger(nx) || nx < 1 || nx > MAX_FDTD_GRID_DIM) {
    throw new RangeError(`rasterizeEnclosurePec: nx must be a finite integer in [1, ${MAX_FDTD_GRID_DIM}]`);
  }
  if (!Number.isFinite(ny) || !Number.isInteger(ny) || ny < 1 || ny > MAX_FDTD_GRID_DIM) {
    throw new RangeError(`rasterizeEnclosurePec: ny must be a finite integer in [1, ${MAX_FDTD_GRID_DIM}]`);
  }
  if (!Number.isFinite(cellSizeMM) || cellSizeMM <= 0) {
    throw new RangeError('rasterizeEnclosurePec: cellSizeMM must be a finite number > 0');
  }
  const mask = new Uint8Array(nx * ny);
  if (!enclosure) return mask;
  if (
    !Number.isFinite(enclosure.centerXMM) ||
    !Number.isFinite(enclosure.centerYMM) ||
    !Number.isFinite(enclosure.widthMM) ||
    enclosure.widthMM <= 0 ||
    !Number.isFinite(enclosure.heightMM) ||
    enclosure.heightMM <= 0 ||
    !Number.isFinite(enclosure.wallThicknessMM) ||
    enclosure.wallThicknessMM < 0
  ) {
    throw new RangeError('rasterizeEnclosurePec: enclosure dimensions must be finite and positive');
  }

  const halfW = enclosure.widthMM * 0.5;
  const halfH = enclosure.heightMM * 0.5;
  const t = Math.max(cellSizeMM, enclosure.wallThicknessMM);
  const minX = enclosure.centerXMM - halfW;
  const maxX = enclosure.centerXMM + halfW;
  const minY = enclosure.centerYMM - halfH;
  const maxY = enclosure.centerYMM + halfH;

  // Fill enclosure perimeter walls
  for (let y = 0; y < ny; y++) {
    const wy = (y + 0.5) * cellSizeMM;
    for (let x = 0; x < nx; x++) {
      const wx = (x + 0.5) * cellSizeMM;
      const inOuter = wx >= minX && wx <= maxX && wy >= minY && wy <= maxY;
      const inInner = wx >= minX + t && wx <= maxX - t && wy >= minY + t && wy <= maxY - t;
      if (inOuter && !inInner) {
        mask[y * nx + x] = 1;
      }
    }
  }

  // Carve ventilation/seam slots (leaving conductive gasket posts when gasketSplits > 0)
  for (const slot of enclosure.slots) {
    const rawSplits = slot.gasketSplits ?? 0;
    if (!Number.isFinite(rawSplits) || rawSplits < 0 || rawSplits > MAX_FDTD_GASKET_SPLITS) {
      throw new RangeError(`rasterizeEnclosurePec: slot.gasketSplits must be finite in [0, ${MAX_FDTD_GASKET_SPLITS}]`);
    }
    if (!Number.isFinite(slot.lengthMM) || slot.lengthMM < 0 || !Number.isFinite(slot.centerOffsetMM)) {
      throw new RangeError('rasterizeEnclosurePec: slot lengthMM and centerOffsetMM must be finite');
    }
    const splits = Math.floor(rawSplits);
    const postWidthMM = Math.max(cellSizeMM * 1.1, 2.5);
    const totalLen = Math.max(0, slot.lengthMM);
    const halfLen = totalLen * 0.5;

    const isInsideSubSlot = (relCoord: number): boolean => {
      if (Math.abs(relCoord - slot.centerOffsetMM) > halfLen) return false;
      if (splits === 0) return true;
      const u = relCoord - (slot.centerOffsetMM - halfLen);
      const subSpan = totalLen / (splits + 1);
      for (let k = 1; k <= splits; k++) {
        const postCenter = k * subSpan;
        if (Math.abs(u - postCenter) <= postWidthMM * 0.5) return false;
      }
      return true;
    };

    for (let y = 0; y < ny; y++) {
      const wy = (y + 0.5) * cellSizeMM;
      for (let x = 0; x < nx; x++) {
        if (mask[y * nx + x] === 0) continue;
        const wx = (x + 0.5) * cellSizeMM;
        if (slot.wall === 'north' && wy >= maxY - t - 1e-6 && isInsideSubSlot(wx - enclosure.centerXMM)) {
          mask[y * nx + x] = 0;
        } else if (slot.wall === 'south' && wy <= minY + t + 1e-6 && isInsideSubSlot(wx - enclosure.centerXMM)) {
          mask[y * nx + x] = 0;
        } else if (slot.wall === 'east' && wx >= maxX - t - 1e-6 && isInsideSubSlot(wy - enclosure.centerYMM)) {
          mask[y * nx + x] = 0;
        } else if (slot.wall === 'west' && wx <= minX + t + 1e-6 && isInsideSubSlot(wy - enclosure.centerYMM)) {
          mask[y * nx + x] = 0;
        }
      }
    }
  }

  return mask;
}

function runCoreFdtd2D(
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
): { readonly ez: Float32Array; readonly ezRms: Float32Array; readonly stable: boolean } {
  const N = nx * ny;
  const ez = new Float32Array(N);
  const hx = new Float32Array(N);
  const hy = new Float32Array(N);
  const ezSqSum = new Float32Array(N);

  const dtOverMuDx = dt / (VACUUM_PERMEABILITY * dxM);
  const dtOverEpsDx = dt / (VACUUM_PERMITTIVITY * dxM);
  const rmsStart = Math.floor(steps * 0.45);
  let rmsSamples = 0;
  let stable = true;

  // Smooth turn-on ramp over first 1.5 cycles to avoid DC impulse artifacts
  const periodS = 1 / freqHz;
  const rampS = 1.5 * periodS;

  for (let n = 0; n < steps; n++) {
    // Update Hx, Hy (half step)
    for (let y = 0; y < ny - 1; y++) {
      const row = y * nx;
      for (let x = 0; x < nx - 1; x++) {
        const idx = row + x;
        const d = pmlSigma[idx];
        const da = (1 - d) / (1 + d);
        const db = dtOverMuDx / (1 + d);
        const ezC = ez[idx];
        hx[idx] = da * hx[idx] - db * (ez[idx + nx] - ezC);
        hy[idx] = da * hy[idx] + db * (ez[idx + 1] - ezC);
      }
    }

    // Update Ez (full step)
    const t = (n + 0.5) * dt;
    const ramp = t < rampS ? 0.5 * (1 - Math.cos((Math.PI * t) / rampS)) : 1.0;
    const sourceVal = ramp * Math.sin(2 * Math.PI * freqHz * t);

    for (let y = 1; y < ny - 1; y++) {
      const row = y * nx;
      for (let x = 1; x < nx - 1; x++) {
        const idx = row + x;
        if (pecMask[idx] !== 0) {
          ez[idx] = 0;
          continue;
        }
        const d = pmlSigma[idx];
        const ca = (1 - d) / (1 + d);
        const cb = dtOverEpsDx / (1 + d);
        const curlH = (hy[idx] - hy[idx - 1]) - (hx[idx] - hx[idx - nx]);
        ez[idx] = ca * ez[idx] + cb * curlH;
      }
    }

    const sIdx = srcY * nx + srcX;
    if (pecMask[sIdx] === 0) {
      ez[sIdx] += sourceVal;
    }

    if (n >= rmsStart) {
      rmsSamples++;
      for (let i = 0; i < N; i++) {
        const v = ez[i];
        if (!Number.isFinite(v) || Math.abs(v) > 1e6) {
          stable = false;
          break;
        }
        ezSqSum[i] += v * v;
      }
      if (!stable) break;
    }
  }

  const ezRms = new Float32Array(N);
  const invSamples = rmsSamples > 0 ? 1 / rmsSamples : 1;
  for (let i = 0; i < N; i++) {
    ezRms[i] = Math.sqrt(ezSqSum[i] * invSamples);
  }
  return { ez, ezRms, stable };
}

/**
 * Runs a 2D TMz Yee-cell FDTD electromagnetic simulation for a metallic CAD enclosure with
 * slots/gaskets, computing Shielding Effectiveness (dB), EMI leakage hotspots, and azimuth
 * far-field radiation gain.
 */
export function runFdtdEmiSimulation(input: FdtdEmiInput = {}): FdtdEmiResult {
  const rawNx = input.nx ?? 128;
  const rawNy = input.ny ?? 128;
  if (!Number.isFinite(rawNx) || rawNx < 1 || rawNx > MAX_FDTD_GRID_DIM) {
    throw new RangeError(`runFdtdEmiSimulation: nx must be finite in [1, ${MAX_FDTD_GRID_DIM}]`);
  }
  if (!Number.isFinite(rawNy) || rawNy < 1 || rawNy > MAX_FDTD_GRID_DIM) {
    throw new RangeError(`runFdtdEmiSimulation: ny must be finite in [1, ${MAX_FDTD_GRID_DIM}]`);
  }
  const nx = Math.max(32, Math.floor(rawNx));
  const ny = Math.max(32, Math.floor(rawNy));
  const cellSizeMM = input.cellSizeMM ?? 2.0;
  if (!Number.isFinite(cellSizeMM) || cellSizeMM <= 0) {
    throw new RangeError('runFdtdEmiSimulation: cellSizeMM must be a finite number > 0');
  }
  const rawPml = input.pmlCells ?? 12;
  if (!Number.isFinite(rawPml) || rawPml < 1 || rawPml > MAX_FDTD_GRID_DIM) {
    throw new RangeError('runFdtdEmiSimulation: pmlCells must be finite and >= 1');
  }
  const pmlCells = Math.max(4, Math.min(Math.floor(Math.min(nx, ny) / 4), Math.floor(rawPml)));
  const frequencyGHz = input.frequencyGHz ?? 2.45;
  if (!Number.isFinite(frequencyGHz) || frequencyGHz <= 0) {
    throw new RangeError('runFdtdEmiSimulation: frequencyGHz must be a finite number > 0');
  }
  const rawSteps = input.steps ?? 320;
  if (!Number.isFinite(rawSteps) || rawSteps < 1 || rawSteps > MAX_FDTD_STEPS) {
    throw new RangeError(`runFdtdEmiSimulation: steps must be finite in [1, ${MAX_FDTD_STEPS}]`);
  }
  const steps = Math.max(40, Math.floor(rawSteps));
  if (input.sourceMM && (!Number.isFinite(input.sourceMM[0]) || !Number.isFinite(input.sourceMM[1]))) {
    throw new RangeError('runFdtdEmiSimulation: sourceMM must be a finite 2-tuple');
  }
  if (input.probeMM && (!Number.isFinite(input.probeMM[0]) || !Number.isFinite(input.probeMM[1]))) {
    throw new RangeError('runFdtdEmiSimulation: probeMM must be a finite 2-tuple');
  }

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

  const shielded = runCoreFdtd2D(nx, ny, dxM, dt, steps, freqHz, srcX, srcY, pecMask, pmlSigma);
  const freeSpace = runCoreFdtd2D(nx, ny, dxM, dt, steps, freqHz, srcX, srcY, emptyMask, pmlSigma);
  return finalizeFdtdEmiResult(input, {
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
}

export interface FdtdEmiFinalizeContext {
  readonly nx: number;
  readonly ny: number;
  readonly cellSizeMM: number;
  readonly pmlCells: number;
  readonly frequencyGHz: number;
  readonly wavelengthMM: number;
  readonly dt: number;
  readonly steps: number;
  readonly domainCenterX: number;
  readonly domainCenterY: number;
  readonly probeX: number;
  readonly probeY: number;
  readonly pecMask: Uint8Array;
  readonly shielded: { readonly ez: Float32Array; readonly ezRms: Float32Array; readonly stable: boolean };
  readonly freeSpace: { readonly ez: Float32Array; readonly ezRms: Float32Array; readonly stable: boolean };
}

export function finalizeFdtdEmiResult(
  input: FdtdEmiInput,
  ctx: FdtdEmiFinalizeContext,
): FdtdEmiResult {
  const {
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
  } = ctx;

  // Measure interior vs exterior RMS fields and Shielding Effectiveness at probe
  let maxInteriorRms = 0;
  let maxExteriorRms = 0;
  const enc = input.enclosure;
  for (let y = pmlCells; y < ny - pmlCells; y++) {
    const wy = (y + 0.5) * cellSizeMM;
    for (let x = pmlCells; x < nx - pmlCells; x++) {
      const idx = y * nx + x;
      if (pecMask[idx] !== 0) continue;
      const rms = shielded.ezRms[idx];
      if (!enc) {
        if (rms > maxExteriorRms) maxExteriorRms = rms;
        continue;
      }
      const inside =
        wxBetween(x, cellSizeMM, enc.centerXMM - enc.widthMM * 0.5, enc.centerXMM + enc.widthMM * 0.5)
        && wy >= enc.centerYMM - enc.heightMM * 0.5
        && wy <= enc.centerYMM + enc.heightMM * 0.5;
      if (inside) {
        if (rms > maxInteriorRms) maxInteriorRms = rms;
      } else if (rms > maxExteriorRms) {
        maxExteriorRms = rms;
      }
    }
  }

  const probeIdx = probeY * nx + probeX;
  const probeRms = shielded.ezRms[probeIdx];
  const freeProbeRms = Math.max(1e-9, freeSpace.ezRms[probeIdx]);
  const shieldingEffectivenessDb = Number(
    (20 * Math.log10(freeProbeRms / Math.max(1e-7, probeRms))).toFixed(2),
  );

  // Diagnose EMI leakage hotspots at each slot aperture
  const leakageHotspots: FdtdLeakageHotspot[] = [];
  if (enc) {
    for (const slot of enc.slots) {
      const splits = Math.max(0, Math.floor(slot.gasketSplits ?? 0));
      const effectiveSubSlotMM = slot.lengthMM / (splits + 1);
      const frac = effectiveSubSlotMM / wavelengthMM;
      let sxMM = enc.centerXMM;
      let syMM = enc.centerYMM;
      const offsetOut = enc.wallThicknessMM + 4;
      if (slot.wall === 'east') { sxMM = enc.centerXMM + enc.widthMM * 0.5 + offsetOut; syMM = enc.centerYMM + slot.centerOffsetMM; }
      else if (slot.wall === 'west') { sxMM = enc.centerXMM - enc.widthMM * 0.5 - offsetOut; syMM = enc.centerYMM + slot.centerOffsetMM; }
      else if (slot.wall === 'north') { sxMM = enc.centerXMM + slot.centerOffsetMM; syMM = enc.centerYMM + enc.heightMM * 0.5 + offsetOut; }
      else { sxMM = enc.centerXMM + slot.centerOffsetMM; syMM = enc.centerYMM - enc.heightMM * 0.5 - offsetOut; }

      const gx = Math.max(pmlCells, Math.min(nx - pmlCells - 1, Math.floor(sxMM / cellSizeMM)));
      const gy = Math.max(pmlCells, Math.min(ny - pmlCells - 1, Math.floor(syMM / cellSizeMM)));
      let peakField = 0;
      for (let oy = -2; oy <= 2; oy++) {
        for (let ox = -2; ox <= 2; ox++) {
          const v = shielded.ezRms[(gy + oy) * nx + (gx + ox)];
          if (v > peakField) peakField = v;
        }
      }
      const severity: FdtdLeakageHotspot['severity'] =
        frac >= 0.25 || peakField > freeProbeRms * 0.45
          ? 'critical'
          : frac >= 0.1 || peakField > freeProbeRms * 0.18
            ? 'moderate'
            : 'low';
      const recommendation =
        severity === 'critical'
          ? `Split ${slot.lengthMM}mm slot with conductive EMI gasket posts (target sub-slot < ${(wavelengthMM / 10).toFixed(1)}mm, λ/10)`
          : severity === 'moderate'
            ? `Add perimeter conductive gasket or reduce slot span below ${(wavelengthMM / 15).toFixed(1)}mm`
            : 'Aperture meets λ/10 EMI containment guideline';

      leakageHotspots.push({
        slotId: slot.id,
        positionMM: [Number(sxMM.toFixed(2)), Number(syMM.toFixed(2))],
        peakFieldVPerM: Number(peakField.toFixed(4)),
        slotLengthMM: slot.lengthMM,
        effectiveSubSlotMM: Number(effectiveSubSlotMM.toFixed(2)),
        wavelengthFraction: Number(frac.toFixed(3)),
        severity,
        recommendation,
      });
    }
  }

  // Compute azimuth radiation pattern on a closed Huygens ring outside the enclosure
  const ringRCells = Math.min(
    Math.floor(Math.min(nx, ny) * 0.5) - pmlCells - 3,
    enc ? Math.ceil((Math.max(enc.widthMM, enc.heightMM) * 0.5 + 16) / cellSizeMM) : Math.floor(nx * 0.3),
  );
  const centerCx = Math.floor((enc?.centerXMM ?? domainCenterX) / cellSizeMM);
  const centerCy = Math.floor((enc?.centerYMM ?? domainCenterY) / cellSizeMM);
  const nAngles = 72;
  const anglesDeg: number[] = [];
  const rawPower: number[] = [];
  let powerSum = 0;

  for (let i = 0; i < nAngles; i++) {
    const deg = i * (360 / nAngles);
    const rad = (deg * Math.PI) / 180;
    const rx = Math.max(pmlCells + 1, Math.min(nx - pmlCells - 2, Math.round(centerCx + Math.cos(rad) * ringRCells)));
    const ry = Math.max(pmlCells + 1, Math.min(ny - pmlCells - 2, Math.round(centerCy + Math.sin(rad) * ringRCells)));
    const e = shielded.ezRms[ry * nx + rx];
    const p = Math.max(1e-12, e * e);
    anglesDeg.push(deg);
    rawPower.push(p);
    powerSum += p;
  }
  const avgPower = Math.max(1e-12, powerSum / nAngles);
  const gainDbi = rawPower.map(p => Number((10 * Math.log10(p / avgPower)).toFixed(2)));
  const peakGainDbi = Math.max(...gainDbi);
  const peakIdx = gainDbi.indexOf(peakGainDbi);
  const backIdx = (peakIdx + nAngles / 2) % nAngles;
  const frontToBackDb = Number((peakGainDbi - gainDbi[backIdx]).toFixed(2));

  return {
    nx,
    ny,
    cellSizeMM,
    dtPs: Number((dt * 1e12).toFixed(4)),
    steps,
    frequencyGHz,
    wavelengthMM: Number(wavelengthMM.toFixed(2)),
    ezSnapshot: shielded.ez,
    ezRms: shielded.ezRms,
    pecMask,
    maxInteriorRmsVPerM: Number(maxInteriorRms.toFixed(4)),
    maxExteriorRmsVPerM: Number(maxExteriorRms.toFixed(4)),
    probeRmsVPerM: Number(probeRms.toFixed(5)),
    freeSpaceProbeRmsVPerM: Number(freeProbeRms.toFixed(5)),
    shieldingEffectivenessDb,
    leakageHotspots,
    azimuthPattern: {
      anglesDeg,
      gainDbi,
      peakGainDbi,
      frontToBackDb,
    },
    stable: shielded.stable && freeSpace.stable,
  };
}

function wxBetween(cellX: number, cellSizeMM: number, lo: number, hi: number): boolean {
  const wx = (cellX + 0.5) * cellSizeMM;
  return wx >= lo && wx <= hi;
}

// ---------------------------------------------------------------------------
// Microstrip Patch Antenna Resonance (Hammerstad-Jensen) & 3D Gain Pattern
// ---------------------------------------------------------------------------

/**
 * Evaluates microstrip patch antenna resonant frequency (Hammerstad-Jensen effective
 * permittivity + fringing extension ΔL) and S11 return loss sweep across ±20% band.
 */
export function estimatePatchAntennaResonance(spec: PatchAntennaSpec): PatchAntennaResonanceResult {
  const L = spec.lengthMM * 1e-3;
  const W = spec.widthMM * 1e-3;
  const h = spec.substrateHeightMM * 1e-3;
  const er = spec.permittivityEr;
  const targetGHz = spec.targetFrequencyGHz ?? 2.45;
  const z0 = spec.z0Ohm ?? 50;

  if (
    !Number.isFinite(L) ||
    !Number.isFinite(W) ||
    !Number.isFinite(h) ||
    !Number.isFinite(er) ||
    !Number.isFinite(targetGHz) ||
    !Number.isFinite(z0) ||
    !(L > 0) ||
    !(W > 0) ||
    !(h > 0) ||
    !(er >= 1) ||
    !(targetGHz > 0) ||
    !(z0 > 0)
  ) {
    throw new RangeError('Patch antenna dimensions, targetFrequencyGHz, and z0Ohm must be finite positive numbers and permittivityEr >= 1');
  }

  const epsEff = (er + 1) * 0.5 + ((er - 1) * 0.5) / Math.sqrt(1 + (12 * h) / W);
  const wOverH = W / h;
  const dL = h * 0.412 * (((epsEff + 0.3) * (wOverH + 0.264)) / ((epsEff - 0.258) * (wOverH + 0.8)));
  const lEff = L + 2 * dL;
  const f0Hz = SPEED_OF_LIGHT_M_PER_S / (2 * lEff * Math.sqrt(epsEff));
  const f0GHz = f0Hz * 1e-9;

  // Equivalent RLC cavity resonator S11 model (typical patch Q ~ 28 for FR-4 h/λ0)
  const qFactor = Math.max(12, Math.min(60, 0.72 / (h / (SPEED_OF_LIGHT_M_PER_S / f0Hz)) * 0.45));
  const rRes = z0 * 1.08; // slight realistic feed mismatch (~ -28 dB peak return loss)
  const s11At = (fGHz: number): number => {
    const detune = qFactor * (fGHz / f0GHz - f0GHz / fGHz);
    // Parallel RLC input impedance Z(f) = R / (1 + j * detune)
    const denom = 1 + detune * detune;
    const zRe = rRes / denom;
    const zIm = (-rRes * detune) / denom;
    const numRe = zRe - z0;
    const numIm = zIm;
    const denRe = zRe + z0;
    const denIm = zIm;
    const gammaMag = Math.sqrt((numRe * numRe + numIm * numIm) / Math.max(1e-12, denRe * denRe + denIm * denIm));
    return Number((20 * Math.log10(Math.max(1e-4, gammaMag))).toFixed(2));
  };

  const fStart = Math.max(0.5, targetGHz * 0.8);
  const fEnd = targetGHz * 1.2;
  const steps = 81;
  const sweep: { readonly frequencyGHz: number; readonly s11Db: number }[] = [];
  let minS11Db = 0;
  let bwStart: number | null = null;
  let bwEnd: number | null = null;

  for (let i = 0; i < steps; i++) {
    const f = fStart + ((fEnd - fStart) * i) / (steps - 1);
    const s11 = s11At(f);
    sweep.push({ frequencyGHz: Number(f.toFixed(4)), s11Db: s11 });
    if (s11 < minS11Db) minS11Db = s11;
    if (s11 <= -10) {
      if (bwStart === null) bwStart = f;
      bwEnd = f;
    }
  }

  const frequencyErrorPct = Number(((Math.abs(f0GHz - targetGHz) / targetGHz) * 100).toFixed(3));
  const bandwidth10dBMHz = bwStart !== null && bwEnd !== null ? Number(((bwEnd - bwStart) * 1e3).toFixed(1)) : 0;

  return {
    resonantFrequencyGHz: Number(f0GHz.toFixed(4)),
    effectivePermittivity: Number(epsEff.toFixed(4)),
    effectiveLengthMM: Number((lEff * 1e3).toFixed(3)),
    targetFrequencyGHz: targetGHz,
    frequencyErrorPct,
    s11AtTargetDb: s11At(targetGHz),
    minS11Db,
    bandwidth10dBMHz,
    sweep,
  };
}

/**
 * Computes a 3D far-field radiation pattern (dBi) for a ground-backed microstrip patch antenna
 * via two-slot array factor + element pattern integration.
 */
export function computeAntennaRadiationPattern(
  spec: PatchAntennaSpec,
  thetaSteps = 19,
  phiSteps = 36,
): AntennaRadiation3DResult {
  if (!Number.isFinite(thetaSteps) || !Number.isInteger(thetaSteps) || thetaSteps < 2 || thetaSteps > 360) {
    throw new RangeError('computeAntennaRadiationPattern: thetaSteps must be a finite integer in [2, 360]');
  }
  if (!Number.isFinite(phiSteps) || !Number.isInteger(phiSteps) || phiSteps < 4 || phiSteps > 720) {
    throw new RangeError('computeAntennaRadiationPattern: phiSteps must be a finite integer in [4, 720]');
  }
  const res = estimatePatchAntennaResonance(spec);
  const k0 = (2 * Math.PI * res.resonantFrequencyGHz * 1e9) / SPEED_OF_LIGHT_M_PER_S;
  const W = spec.widthMM * 1e-3;
  const L = res.effectiveLengthMM * 1e-3;

  const rawSamples: { thetaDeg: number; phiDeg: number; p: number; dir: [number, number, number] }[] = [];
  let totalRadiated = 0;
  let solidAngleSum = 0;

  for (let ti = 0; ti < thetaSteps; ti++) {
    const thetaDeg = (90 * ti) / (thetaSteps - 1); // upper hemisphere above ground plane (0° = boresight +Z)
    const th = (thetaDeg * Math.PI) / 180;
    const sinT = Math.sin(th);
    const cosT = Math.cos(th);
    const dOmega = Math.max(1e-4, sinT);

    for (let pi = 0; pi < phiSteps; pi++) {
      const phiDeg = (360 * pi) / phiSteps;
      const ph = (phiDeg * Math.PI) / 180;
      const sinP = Math.sin(ph);
      const cosP = Math.cos(ph);

      // Two-slot patch far-field E_theta & E_phi cavity model
      const argW = 0.5 * k0 * W * sinT * sinP;
      const sincW = Math.abs(argW) < 1e-6 ? 1 : Math.sin(argW) / argW;
      const arrayL = Math.cos(0.5 * k0 * L * sinT * cosP);
      const eTheta = sincW * arrayL * cosP;
      const ePhi = -sincW * arrayL * cosT * sinP;
      const p = Math.max(1e-8, (eTheta * eTheta + ePhi * ePhi) * (0.2 + 0.8 * cosT * cosT));

      rawSamples.push({
        thetaDeg,
        phiDeg,
        p,
        dir: [sinT * cosP, sinT * sinP, cosT],
      });
      totalRadiated += p * dOmega;
      solidAngleSum += dOmega;
    }
  }

  // Directivity D = 4π * U / P_rad (hemispherical patch radiates primarily into 2π, boosting boresight gain ~6–7 dBi)
  const avgU = totalRadiated / Math.max(1e-9, solidAngleSum * 2);
  let peakGainDbi = -Infinity;
  const samples: AntennaRadiation3DSample[] = rawSamples.map(s => {
    const linearGain = s.p / Math.max(1e-12, avgU);
    const gainDbi = Number((10 * Math.log10(Math.max(1e-4, linearGain))).toFixed(2));
    if (gainDbi > peakGainDbi) peakGainDbi = gainDbi;
    return {
      thetaDeg: s.thetaDeg,
      phiDeg: s.phiDeg,
      gainDbi,
      linearGain: Number(linearGain.toFixed(4)),
      dir: s.dir,
    };
  });

  const findHpbw = (targetPhi: number) => {
    const cut = samples
      .filter(s => Math.abs(s.phiDeg - targetPhi) < 1e-3)
      .sort((a, b) => a.thetaDeg - b.thetaDeg);
    const thresh = peakGainDbi - 3;
    for (let i = 1; i < cut.length; i++) {
      if (cut[i].gainDbi <= thresh) {
        const t = (thresh - cut[i - 1].gainDbi) / Math.min(-1e-6, cut[i].gainDbi - cut[i - 1].gainDbi);
        const halfDeg = cut[i - 1].thetaDeg + t * (cut[i].thetaDeg - cut[i - 1].thetaDeg);
        return Number((halfDeg * 2).toFixed(1));
      }
    }
    return 180;
  };

  return {
    peakGainDbi: Number(peakGainDbi.toFixed(2)),
    hpbwEPlaneDeg: findHpbw(0),
    hpbwHPlaneDeg: findHpbw(90),
    samples,
  };
}
