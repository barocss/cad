import { useEffect, useState } from 'react';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { computeExperimental as C } from '@barocss/gpu';
import { accessMapOf, accessStep, type ScalarMap } from './scalarMaps';

// G25b (G-R18): the access map on the GPU when the viewport draws with WebGPU — CNC4's samples, their six rays a sample
// in a compute pass, folded back per triangle — labelled a GPU estimate; the CPU's accessOf stays the panels' numbers.
// `cpu` means no device (WebGL2, or not ready): the caller keeps its CPU map.

export interface GpuMaps { state: 'cpu' | 'pending' | 'ready' | 'error'; maps: ScalarMap[] | null; error?: string }
const CPU: GpuMaps = { state: 'cpu', maps: null };

export interface GpuDfmSummary {
  readonly state: 'idle' | 'pending' | 'ready' | 'error';
  readonly backend: 'gpu' | 'cpu';
  readonly status: 'pass' | 'warn' | 'fail';
  readonly minWallMM: number;
  readonly maxWallMM: number;
  readonly thinTriangleCount: number;
  readonly undercutCount: number;
  readonly partingLineSegments: number;
  readonly totalMs: number;
  readonly error?: string;
}

const IDLE_DFM: GpuDfmSummary = {
  state: 'idle',
  backend: 'cpu',
  status: 'pass',
  minWallMM: 0,
  maxWallMM: 0,
  thinTriangleCount: 0,
  undercutCount: 0,
  partingLineSegments: 0,
  totalMs: 0,
};

/**
 * Runs `@barocss/gpu`'s unified DFM compute pipeline (single shared BVH for wall thickness + mold draft/undercut)
 * across the visible Studio bodies, using WebGPU compute when a device is available or exact CPU fallback otherwise.
 */
export async function runStudioDfmSummary(
  bodies: readonly BodyResult[],
  device: object | null,
  options?: {
    minWallThicknessMM?: number;
    maxWallThicknessMM?: number;
    pullDirection?: readonly [number, number, number];
    minDraftDeg?: number;
  },
): Promise<GpuDfmSummary> {
  if (!bodies.length) return IDLE_DFM;
  const { runDfmAnalysisPipeline } = await import('@barocss/gpu');
  let backend: 'gpu' | 'cpu' = 'cpu';
  let status: 'pass' | 'warn' | 'fail' = 'pass';
  let minWallMM = Infinity;
  let maxWallMM = 0;
  let thinTriangleCount = 0;
  let undercutCount = 0;
  let partingLineSegments = 0;
  let totalMs = 0;

  for (const b of bodies) {
    if (!b.mesh.positions.length || !b.mesh.indices.length) continue;
    const report = await runDfmAnalysisPipeline(
      { positions: b.mesh.positions, indices: b.mesh.indices },
      {
        device: (device as C.ComputeDevice | null) ?? undefined,
        minWallThicknessMM: options?.minWallThicknessMM ?? 1.5,
        maxWallThicknessMM: options?.maxWallThicknessMM ?? 8.0,
        pullDirection: options?.pullDirection ?? [0, 0, 1],
        minDraftDeg: options?.minDraftDeg ?? 2,
      },
    );
    if (report.backend === 'gpu') backend = 'gpu';
    if (report.status === 'fail') status = 'fail';
    else if (report.status === 'warn' && status === 'pass') status = 'warn';
    if (Number.isFinite(report.wallSummary.minMM) && report.wallSummary.minMM > 0) {
      minWallMM = Math.min(minWallMM, report.wallSummary.minMM);
    }
    if (Number.isFinite(report.wallSummary.maxMM)) {
      maxWallMM = Math.max(maxWallMM, report.wallSummary.maxMM);
    }
    thinTriangleCount += report.wallSummary.thinTriangleCount;
    undercutCount += report.moldSummary.undercutCount;
    partingLineSegments += report.moldSummary.partingLineSegments;
    totalMs += report.timingsMs.totalMs;
  }

  return {
    state: 'ready',
    backend,
    status,
    minWallMM: Number.isFinite(minWallMM) ? Number(minWallMM.toFixed(2)) : 0,
    maxWallMM: Number(maxWallMM.toFixed(2)),
    thinTriangleCount,
    undercutCount,
    partingLineSegments,
    totalMs: Number(totalMs.toFixed(2)),
  };
}

export function useGpuDfmSummary(
  active: boolean,
  bodies: readonly BodyResult[],
  device: () => object | null,
  pullDirection?: readonly [number, number, number],
): GpuDfmSummary {
  const [result, setResult] = useState<{ bodies: readonly BodyResult[]; summary: GpuDfmSummary } | null>(null);
  const px = pullDirection?.[0] ?? 0;
  const py = pullDirection?.[1] ?? 0;
  const pz = pullDirection?.[2] ?? 1;
  useEffect(() => {
    if (!active) { if (result !== null) setResult(null); return; }
    let live = true;
    setResult({ bodies, summary: { ...IDLE_DFM, state: 'pending' } });
    runStudioDfmSummary(bodies, device(), { pullDirection: [px, py, pz] })
      .then(summary => { if (live) setResult({ bodies, summary }); })
      .catch(e => {
        if (live) {
          setResult({
            bodies,
            summary: {
              ...IDLE_DFM,
              state: 'error',
              error: e instanceof Error ? e.message : String(e),
            },
          });
        }
      });
    return () => { live = false; };
  }, [active, bodies, device, px, py, pz]);
  if (!active) return IDLE_DFM;
  return result && result.bodies === bodies ? result.summary : { ...IDLE_DFM, state: 'pending' };
}

export function useGpuAccessMaps(active: boolean, bodies: readonly BodyResult[], device: () => object | null): GpuMaps {
  const [result, setResult] = useState<{ bodies: readonly BodyResult[]; maps: GpuMaps } | null>(null);
  useEffect(() => {
    // (R1d: cleared only when there is a result: off, the bodies change with each preview, and a set to the same null
    // rendered the App again each time.)
    if (!active) { if (result !== null) setResult(null); return; }
    const d = device();
    if (!d) { setResult({ bodies, maps: CPU }); return; }
    let live = true;
    setResult({ bodies, maps: { state: 'pending', maps: null } });
    const step = accessStep(bodies), maps: ScalarMap[] = [];
    (async () => {
      for (const b of bodies) {
        const s = C.accessSampleSet(b.mesh.positions, b.mesh.indices, step);
        const masks = await C.gpuAccessMasks(d as C.ComputeDevice, C.packBvh(b.mesh), s);
        if (!live) return;
        maps.push(accessMapOf(b.key, C.accessByTriangle(s, masks).unreachedShare, true));
      }
      if (live) setResult({ bodies, maps: { state: 'ready', maps } });
    })().catch(e => { if (live) setResult({ bodies, maps: { state: 'error', maps: null, error: e instanceof Error ? e.message : String(e) } }); });
    return () => { live = false; };
  }, [active, bodies, device]);
  // (A result for other bodies is never shown: pending until this one arrives.)
  if (!active) return CPU;
  return result && result.bodies === bodies ? result.maps : { state: 'pending', maps: null };
}
