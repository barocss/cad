import { extrudeProfileWithHoles, tessellateBrep } from '@barocss/cad';
import { computeExperimental } from '@barocss/gpu/experimental';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type RayDfmSourceId = 'active-doc' | 'housing-4mm' | 'thin-cover-2mm';
export type PullAxisKey = '+Z' | '+Y' | '+X';
export type PartingMode = 'auto' | 'strict' | 'with-draft';

export const RAY_DFM_SOURCE_OPTIONS: readonly {
  readonly id: RayDfmSourceId;
  readonly label: string;
}[] = [
  { id: 'active-doc', label: 'Active Viewport Solid' },
  { id: 'housing-4mm', label: 'Housing Shell (4 mm wall)' },
  { id: 'thin-cover-2mm', label: 'Thin Cover (2 mm wall)' },
];

export const PULL_AXIS_OPTIONS: readonly {
  readonly key: PullAxisKey;
  readonly label: string;
  readonly dir: readonly [number, number, number];
}[] = [
  { key: '+Z', label: '+Z Pull', dir: [0, 0, 1] },
  { key: '+Y', label: '+Y Pull', dir: [0, 1, 0] },
  { key: '+X', label: '+X Pull', dir: [1, 0, 0] },
];

export const PARTING_MODE_OPTIONS: readonly {
  readonly value: PartingMode;
  readonly label: string;
}[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'strict', label: 'Strict' },
  { value: 'with-draft', label: 'With Draft' },
];

export interface GpuRayDfmInput {
  readonly sourceId: RayDfmSourceId;
  readonly pullAxis: PullAxisKey;
  readonly minDraftDeg: number;
  readonly minWallMM: number;
  readonly partingMode: PartingMode;
}

export const GPU_RAY_DFM_DEFAULTS: GpuRayDfmInput = {
  sourceId: 'active-doc',
  pullAxis: '+Z',
  minDraftDeg: 2.0,
  minWallMM: 2.5,
  partingMode: 'auto',
};

export interface GpuRayDfmSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly sourceUsed: 'active-doc' | 'preset';
  readonly triangleCount: number;
  readonly bvhDepth: number;
  readonly minThicknessMM: number;
  readonly medianThicknessMM: number;
  readonly maxThicknessMM: number;
  readonly thinTriangleCount: number;
  readonly cavityCount: number;
  readonly coreCount: number;
  readonly lowDraftCount: number;
  readonly undercutCount: number;
  readonly partingSegments: number;
  readonly partingLengthMM: number;
  readonly chartSvg: string;
}

function buildFallbackMesh(sourceId: RayDfmSourceId): {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
} {
  const isThin = sourceId === 'thin-cover-2mm';
  const w = isThin ? 64 : 80;
  const d = isThin ? 42 : 52;
  const wall = isThin ? 2.0 : 4.0;
  const h = isThin ? 14 : 24;
  const brep = extrudeProfileWithHoles({
    id: `gpu_dfm_${sourceId}`,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [w, 0] },
      { kind: 'line', start: [w, d] },
      { kind: 'line', start: [0, d] },
    ],
    holes: [
      [
        { kind: 'line', start: [wall, wall] },
        { kind: 'line', start: [w - wall, wall] },
        { kind: 'line', start: [w - wall, d - wall] },
        { kind: 'line', start: [wall, d - wall] },
      ],
    ],
    height: h,
  });
  const tess = tessellateBrep(brep);
  return { positions: tess.positions, indices: tess.indices };
}

function resolveMesh(
  doc: StudioDoc | null,
  sourceId: RayDfmSourceId,
): {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly sourceUsed: 'active-doc' | 'preset';
} {
  if (sourceId === 'active-doc' && doc) {
    try {
      const snap = snapshotOf(doc);
      for (const out of Object.values(snap.outputs)) {
        if (out.brep && out.brep.faces.length > 0) {
          const tess = tessellateBrep(out.brep);
          if (tess.indices.length >= 12) {
            return {
              positions: tess.positions,
              indices: tess.indices,
              sourceUsed: 'active-doc',
            };
          }
        }
      }
    } catch {
      // fall back to preset mesh
    }
  }
  const preset = buildFallbackMesh(sourceId);
  return { ...preset, sourceUsed: 'preset' };
}

function buildRayDfmSvg(
  cavity: number,
  core: number,
  lowDraft: number,
  undercut: number,
  minT: number,
  medT: number,
  maxT: number,
  partingLen: number,
  axis: PullAxisKey,
): string {
  const W = 280;
  const H = 122;
  const total = Math.max(1, cavity + core + lowDraft + undercut);
  const barX = 12;
  const barW = 256;
  const cavW = (cavity / total) * barW;
  const corW = (core / total) * barW;
  const drfW = (lowDraft / total) * barW;
  const undW = Math.max(0, barW - cavW - corW - drfW);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="12" y="15" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">GPU BVH RAY DFM · PULL ${axis}</text>`,
    `<text x="12" y="30" fill="#94a3b8" font-family="monospace" font-size="7.5">MOLD ACCESSIBILITY DISTRIBUTION (${total} TRIS)</text>`,
    `<rect x="${barX}" y="36" width="${cavW.toFixed(1)}" height="14" fill="#38bdf8"/>`,
    `<rect x="${(barX + cavW).toFixed(1)}" y="36" width="${corW.toFixed(1)}" height="14" fill="#22c55e"/>`,
    `<rect x="${(barX + cavW + corW).toFixed(1)}" y="36" width="${drfW.toFixed(1)}" height="14" fill="#f59e0b"/>`,
    `<rect x="${(barX + cavW + corW + drfW).toFixed(1)}" y="36" width="${undW.toFixed(1)}" height="14" fill="#ef4444"/>`,
    `<text x="12" y="64" fill="#38bdf8" font-family="monospace" font-size="7.5">Cav ${cavity}</text>`,
    `<text x="72" y="64" fill="#22c55e" font-family="monospace" font-size="7.5">Core ${core}</text>`,
    `<text x="136" y="64" fill="#f59e0b" font-family="monospace" font-size="7.5">Draft ${lowDraft}</text>`,
    `<text x="204" y="64" fill="#ef4444" font-family="monospace" font-size="7.5">UC ${undercut}</text>`,
    `<line x1="12" y1="74" x2="268" y2="74" stroke="#334155" stroke-width="0.8"/>`,
    `<text x="12" y="89" fill="#cbd5e1" font-family="monospace" font-size="8">Wall Thick: min ${minT.toFixed(2)} · med ${medT.toFixed(2)} · max ${maxT.toFixed(1)} mm</text>`,
    `<text x="12" y="105" fill="#94a3b8" font-family="monospace" font-size="7.5">Parting Loop Length: ${partingLen.toFixed(1)} mm (packed f32 BVH)</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateGpuRayDfmPanel(
  doc: StudioDoc | null,
  input: GpuRayDfmInput,
): GpuRayDfmSummary {
  try {
    const resolved = resolveMesh(doc, input.sourceId);
    const bvh = computeExperimental.packBvh({
      positions: resolved.positions,
      indices: resolved.indices,
    });
    const rays = computeExperimental.wallRays(resolved.positions, resolved.indices);
    const thick = computeExperimental.cpuWallThickness(bvh, rays);

    const finiteVals: number[] = [];
    let thinCount = 0;
    const minWall = Math.max(0.2, input.minWallMM);
    for (let i = 0; i < thick.local.length; i++) {
      const v = thick.local[i];
      if (Number.isFinite(v) && v > 1e-4) {
        finiteVals.push(v);
        if (v < minWall) thinCount++;
      }
    }
    finiteVals.sort((a, b) => a - b);
    const minThicknessMM = finiteVals.length > 0 ? finiteVals[0] : 0;
    const medianThicknessMM =
      finiteVals.length > 0 ? finiteVals[Math.floor(finiteVals.length / 2)] : 0;
    const maxThicknessMM =
      finiteVals.length > 0 ? finiteVals[finiteVals.length - 1] : 0;

    const axisOpt =
      PULL_AXIS_OPTIONS.find((o) => o.key === input.pullAxis) ?? PULL_AXIS_OPTIONS[0];
    const samples = computeExperimental.undercutSamples(
      resolved.positions,
      resolved.indices,
    );
    const uc = computeExperimental.cpuUndercut(
      bvh,
      samples,
      axisOpt.dir,
      Math.max(0, Math.min(30, input.minDraftDeg)),
    );
    const parting = computeExperimental.extractPartingLineEdges(
      resolved.positions,
      resolved.indices,
      uc.classes,
      input.partingMode,
    );

    let cavityCount = 0;
    let coreCount = 0;
    for (let i = 0; i < uc.classes.length; i++) {
      if (uc.classes[i] === 0) cavityCount++;
      else if (uc.classes[i] === 1) coreCount++;
    }

    const chartSvg = buildRayDfmSvg(
      cavityCount,
      coreCount,
      uc.lowDraftCount,
      uc.undercutCount,
      minThicknessMM,
      medianThicknessMM,
      maxThicknessMM,
      parting.totalLength,
      axisOpt.key,
    );

    return {
      valid: true,
      sourceUsed: resolved.sourceUsed,
      triangleCount: bvh.triangleCount,
      bvhDepth: bvh.depth,
      minThicknessMM,
      medianThicknessMM,
      maxThicknessMM,
      thinTriangleCount: thinCount,
      cavityCount,
      coreCount,
      lowDraftCount: uc.lowDraftCount,
      undercutCount: uc.undercutCount,
      partingSegments: parting.segmentCount,
      partingLengthMM: parting.totalLength,
      chartSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sourceUsed: 'preset',
      triangleCount: 0,
      bvhDepth: 0,
      minThicknessMM: 0,
      medianThicknessMM: 0,
      maxThicknessMM: 0,
      thinTriangleCount: 0,
      cavityCount: 0,
      coreCount: 0,
      lowDraftCount: 0,
      undercutCount: 0,
      partingSegments: 0,
      partingLengthMM: 0,
      chartSvg: '',
    };
  }
}
