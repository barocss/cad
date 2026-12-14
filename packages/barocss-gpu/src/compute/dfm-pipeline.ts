/**
 * Standardized multi-pass Compute DFM Analysis Pipeline (#1703 Phase 3).
 *
 * Packs the triangle BVH once (`packBvh`) and executes wall-thickness and mold
 * undercut/draft/parting-line analysis over the shared BVH — dispatching to WebGPU
 * compute when a `ComputeDevice` is supplied or falling back cleanly to the exact
 * CPU mirror (`cpuWallThickness` + `cpuUndercut`) in headless environments.
 */
import { packBvh, type PackedBvh } from './bvhPack.js';
import type { ComputeDevice } from './dispatch.js';
import {
  cpuWallThickness,
  gpuWallThickness,
  wallRays,
  type WallThickness,
} from './thickness.js';
import {
  cpuUndercut,
  extractPartingLineEdges,
  gpuUndercut,
  undercutSamples,
  type PartingLineEdges,
  type PartingLineMode,
  type UndercutResult,
} from './undercut.js';

export interface DfmMeshInput {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

export interface DfmPipelineOptions {
  /** Optional WebGPU compute device; falls back to exact CPU mirror when omitted. */
  readonly device?: ComputeDevice;
  /** Minimum allowable local wall thickness in millimetres. Default: 1.5. */
  readonly minWallThicknessMM?: number;
  /** Maximum recommended wall thickness (sink-mark risk threshold) in millimetres. Default: 8.0. */
  readonly maxWallThicknessMM?: number;
  /** Mold pull direction vector (normalized internally). Default: [0, 0, 1]. */
  readonly pullDirection?: readonly [number, number, number];
  /** Minimum draft angle in degrees. Default: 2. */
  readonly minDraftDeg?: number;
  /** Parting-line extraction mode. Default: 'auto'. */
  readonly partingLineMode?: PartingLineMode;
  /** Maximum representative 3D undercut pins to return. Default: 16. */
  readonly maxUndercutPins?: number;
  /** Ray-hit epsilon along inward wall rays. Default: 1e-6. */
  readonly minRayT?: number;
}

export interface DfmWallThicknessSummary {
  readonly triangleCount: number;
  readonly measuredCount: number;
  readonly minMM: number;
  readonly maxMM: number;
  readonly meanMM: number;
  readonly p5MM: number;
  readonly thinTriangleCount: number;
  readonly thickTriangleCount: number;
  readonly thinRatio: number;
  readonly thickRatio: number;
  readonly minThresholdMM: number;
  readonly maxThresholdMM: number;
}

export interface DfmMoldDraftSummary {
  readonly cavityCount: number;
  readonly coreCount: number;
  readonly lowDraftCount: number;
  readonly undercutCount: number;
  readonly partingLineSegments: number;
  readonly partingLineLengthMM: number;
  readonly pullDirection: readonly [number, number, number];
  readonly minDraftDeg: number;
}

export type DfmOverallStatus = 'pass' | 'warn' | 'fail';

export interface DfmAnalysisReport {
  readonly backend: 'gpu' | 'cpu';
  readonly status: DfmOverallStatus;
  readonly sharedBvh: PackedBvh;
  readonly wallThickness: WallThickness;
  readonly wallSummary: DfmWallThicknessSummary;
  /** Normalized per-triangle wall-thickness heatmap RGB (`triangleCount * 3` floats in [0, 1]). */
  readonly thicknessColorsRgb: Float32Array;
  readonly undercut: UndercutResult;
  readonly partingLine: PartingLineEdges;
  readonly moldSummary: DfmMoldDraftSummary;
  readonly timingsMs: {
    readonly bvhPackMs: number;
    readonly wallThicknessMs: number;
    readonly undercutMs: number;
    readonly partingLineMs: number;
    readonly totalMs: number;
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function normalizeVec3(v: readonly [number, number, number]): readonly [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-12) || !Number.isFinite(len)) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Maps a local wall thickness (mm) to a high-contrast engineering heatmap RGB triple in `[0, 1]`:
 * - `< minThreshold`: crimson red (thin-wall risk)
 * - `minThreshold .. minThreshold * 1.5`: amber warning
 * - `minThreshold * 1.5 .. maxThreshold`: emerald green (nominal)
 * - `> maxThreshold`: deep sky blue (thick / sink-mark zone)
 */
export function wallThicknessColorRgb(
  thicknessMM: number,
  minThresholdMM: number,
  maxThresholdMM: number,
): readonly [number, number, number] {
  if (!Number.isFinite(thicknessMM) || !Number.isFinite(minThresholdMM) || !Number.isFinite(maxThresholdMM)) {
    return [0.55, 0.62, 0.72];
  }
  if (thicknessMM < minThresholdMM) return [0.95, 0.24, 0.36];
  const warnCap = minThresholdMM * 1.5;
  if (thicknessMM < warnCap) {
    const t = (thicknessMM - minThresholdMM) / Math.max(1e-6, warnCap - minThresholdMM);
    return [0.96 - 0.14 * t, 0.56 + 0.25 * t, 0.12 + 0.26 * t];
  }
  if (thicknessMM <= maxThresholdMM) return [0.16, 0.78, 0.52];
  return [0.22, 0.65, 0.96];
}

/**
 * Executes unified Compute DFM analysis (wall thickness + mold undercut/draft + parting-line
 * extraction) over a single shared packed BVH.
 */
export async function runDfmAnalysisPipeline(
  mesh: DfmMeshInput,
  options: DfmPipelineOptions = {},
): Promise<DfmAnalysisReport> {
  const tStart = nowMs();
  const minThresholdMM = options.minWallThicknessMM ?? 1.5;
  const maxThresholdMM = options.maxWallThicknessMM ?? 8.0;
  if (!Number.isFinite(minThresholdMM) || minThresholdMM <= 0) {
    throw new RangeError('runDfmAnalysisPipeline: minWallThicknessMM must be finite and > 0');
  }
  if (!Number.isFinite(maxThresholdMM) || maxThresholdMM <= 0 || maxThresholdMM < minThresholdMM) {
    throw new RangeError('runDfmAnalysisPipeline: maxWallThicknessMM must be finite and >= minWallThicknessMM');
  }
  const pullDirection = normalizeVec3(options.pullDirection ?? [0, 0, 1]);
  const minDraftDeg = options.minDraftDeg ?? 2;
  if (!Number.isFinite(minDraftDeg) || minDraftDeg < 0 || minDraftDeg >= 90) {
    throw new RangeError('runDfmAnalysisPipeline: minDraftDeg must be finite in [0, 90)');
  }
  const partingLineMode = options.partingLineMode ?? 'auto';
  const maxUndercutPins = options.maxUndercutPins ?? 16;
  if (!Number.isFinite(maxUndercutPins) || !Number.isInteger(maxUndercutPins) || maxUndercutPins < 0 || maxUndercutPins > 10_000) {
    throw new RangeError('runDfmAnalysisPipeline: maxUndercutPins must be a finite integer in [0, 10000]');
  }
  const minRayT = options.minRayT ?? 1e-6;
  if (!Number.isFinite(minRayT) || minRayT < 0) {
    throw new RangeError('runDfmAnalysisPipeline: minRayT must be finite and >= 0');
  }
  const backend: 'gpu' | 'cpu' = options.device ? 'gpu' : 'cpu';

  const tBvh0 = nowMs();
  const sharedBvh = packBvh({ positions: mesh.positions, indices: mesh.indices });
  const bvhPackMs = nowMs() - tBvh0;

  const tWall0 = nowMs();
  const rays = wallRays(mesh.positions, mesh.indices);
  const wallThickness = options.device
    ? await gpuWallThickness(options.device, sharedBvh, rays, minRayT)
    : cpuWallThickness(sharedBvh, rays, minRayT);
  const wallThicknessMs = nowMs() - tWall0;

  const tUnder0 = nowMs();
  const samples = undercutSamples(mesh.positions, mesh.indices);
  const undercut = options.device
    ? await gpuUndercut(options.device, sharedBvh, samples, pullDirection, minDraftDeg, maxUndercutPins)
    : cpuUndercut(sharedBvh, samples, pullDirection, minDraftDeg, maxUndercutPins);
  const undercutMs = nowMs() - tUnder0;

  const tPart0 = nowMs();
  const partingLine = extractPartingLineEdges(mesh.positions, mesh.indices, undercut.classes, partingLineMode);
  const partingLineMs = nowMs() - tPart0;

  // Summarize wall thickness & generate normalized heatmap vertex/triangle RGB buffer
  const triCount = rays.count;
  const thicknessColorsRgb = new Float32Array(triCount * 3);
  const finiteVals: number[] = [];
  let minMM = Infinity;
  let maxMM = 0;
  let sumMM = 0;
  let thinTriangleCount = 0;
  let thickTriangleCount = 0;

  for (let t = 0; t < triCount; t++) {
    const val = wallThickness.local[t];
    const [r, g, b] = wallThicknessColorRgb(val, minThresholdMM, maxThresholdMM);
    thicknessColorsRgb[3 * t] = r;
    thicknessColorsRgb[3 * t + 1] = g;
    thicknessColorsRgb[3 * t + 2] = b;
    if (Number.isFinite(val)) {
      finiteVals.push(val);
      if (val < minMM) minMM = val;
      if (val > maxMM) maxMM = val;
      sumMM += val;
      if (val < minThresholdMM) thinTriangleCount++;
      else if (val > maxThresholdMM) thickTriangleCount++;
    }
  }

  finiteVals.sort((a, b) => a - b);
  const measuredCount = finiteVals.length;
  const p5MM = measuredCount > 0 ? finiteVals[Math.floor((measuredCount - 1) * 0.05)] : Infinity;
  const meanMM = measuredCount > 0 ? sumMM / measuredCount : Infinity;
  const denom = Math.max(1, measuredCount);

  const wallSummary: DfmWallThicknessSummary = {
    triangleCount: triCount,
    measuredCount,
    minMM,
    maxMM: measuredCount > 0 ? maxMM : 0,
    meanMM,
    p5MM,
    thinTriangleCount,
    thickTriangleCount,
    thinRatio: thinTriangleCount / denom,
    thickRatio: thickTriangleCount / denom,
    minThresholdMM,
    maxThresholdMM,
  };

  let cavityCount = 0;
  let coreCount = 0;
  for (let i = 0; i < undercut.classes.length; i++) {
    if (undercut.classes[i] === 0) cavityCount++;
    else if (undercut.classes[i] === 1) coreCount++;
  }

  const moldSummary: DfmMoldDraftSummary = {
    cavityCount,
    coreCount,
    lowDraftCount: undercut.lowDraftCount,
    undercutCount: undercut.undercutCount,
    partingLineSegments: partingLine.segmentCount,
    partingLineLengthMM: Number(partingLine.totalLength.toFixed(3)),
    pullDirection,
    minDraftDeg,
  };

  let status: DfmOverallStatus = 'pass';
  if (thinTriangleCount > 0 || undercut.undercutCount > 0) {
    status = 'fail';
  } else if (thickTriangleCount > 0 || undercut.lowDraftCount > 0) {
    status = 'warn';
  }

  return {
    backend,
    status,
    sharedBvh,
    wallThickness,
    wallSummary,
    thicknessColorsRgb,
    undercut,
    partingLine,
    moldSummary,
    timingsMs: {
      bvhPackMs: Number(bvhPackMs.toFixed(3)),
      wallThicknessMs: Number(wallThicknessMs.toFixed(3)),
      undercutMs: Number(undercutMs.toFixed(3)),
      partingLineMs: Number(partingLineMs.toFixed(3)),
      totalMs: Number((nowMs() - tStart).toFixed(3)),
    },
  };
}
