import {
  accessByTriangle,
  accessSampleSet,
  clearanceCentroids,
  cpuAccessMasks,
  cpuClearance,
  packBvh,
  runDfmAnalysisPipeline,
  wallThicknessColorRgb,
  type DfmAnalysisReport,
} from '@barocss/gpu';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';

export type PullAxisId = '+z' | '-z' | '+x' | '-x' | '+y' | '-y';

export interface PullAxisOption {
  readonly id: PullAxisId;
  readonly label: string;
  readonly vector: readonly [number, number, number];
}

export const PULL_AXIS_OPTIONS: readonly PullAxisOption[] = [
  { id: '+z', label: '+Z (Top Mold Pull)', vector: [0, 0, 1] },
  { id: '-z', label: '−Z (Bottom Mold Pull)', vector: [0, 0, -1] },
  { id: '+x', label: '+X (Right Pull)', vector: [1, 0, 0] },
  { id: '-x', label: '−X (Left Pull)', vector: [-1, 0, 0] },
  { id: '+y', label: '+Y (Back Pull)', vector: [0, 1, 0] },
  { id: '-y', label: '−Y (Front Pull)', vector: [0, -1, 0] },
];

export const ACCESS_AXIS_META: readonly { readonly bit: number; readonly label: string }[] = [
  { bit: 0, label: '+X' },
  { bit: 1, label: '−X' },
  { bit: 2, label: '+Y' },
  { bit: 3, label: '−Y' },
  { bit: 4, label: '+Z' },
  { bit: 5, label: '−Z' },
];

export const LIVE_GPU_DFM_DEFAULTS = {
  pullAxisId: '+z' as PullAxisId,
  minWallMM: 1.5,
  maxWallMM: 8.0,
  minDraftDeg: 2.0,
  clearanceThresholdMM: 2.0,
} as const;

export interface LiveDocBodyMesh {
  readonly name: string;
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly triangleCount: number;
}

export interface LiveAxisAccessibility {
  readonly label: string;
  readonly reachableAreaPct: number;
}

export interface LiveClearanceSummary {
  readonly mode: 'multi-body' | 'offset-envelope';
  readonly pairLabel: string;
  readonly minDistanceMM: number;
  readonly violationCount: number;
  readonly thresholdMM: number;
  readonly queryCount: number;
}

export interface LiveGpuDfmAnalysisResult {
  readonly sourceKind: 'active-doc' | 'fallback-enclosure';
  readonly bodyName: string;
  readonly bodyCount: number;
  readonly triangleCount: number;
  readonly dfm: DfmAnalysisReport;
  readonly accessAxes: readonly LiveAxisAccessibility[];
  readonly unreachedAreaPct: number;
  readonly accessSampleCount: number;
  readonly accessMs: number;
  readonly clearance: LiveClearanceSummary;
  readonly clearanceMs: number;
  readonly wallHistogramSvg: string;
  readonly accessChartSvg: string;
}

export interface LiveGpuDfmOptions {
  readonly pullAxisId: PullAxisId;
  readonly minWallMM: number;
  readonly maxWallMM: number;
  readonly minDraftDeg: number;
  readonly clearanceThresholdMM: number;
}

const FALLBACK_ENCLOSURE_DIMS = { w: 48, d: 32, h: 4.0 } as const;

function buildFallbackBoxMesh(w: number, d: number, h: number, dx = 0, dy = 0, dz = 0): LiveDocBodyMesh {
  const hw = w / 2;
  const hd = d / 2;
  const hh = h / 2;
  const positions = new Float32Array([
    -hw + dx, -hd + dy, -hh + dz,
    hw + dx, -hd + dy, -hh + dz,
    hw + dx, hd + dy, -hh + dz,
    -hw + dx, hd + dy, -hh + dz,
    -hw + dx, -hd + dy, hh + dz,
    hw + dx, -hd + dy, hh + dz,
    hw + dx, hd + dy, hh + dz,
    -hw + dx, hd + dy, hh + dz,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    1, 2, 6, 1, 6, 5,
    3, 0, 4, 3, 4, 7,
  ]);
  return {
    name: 'Fallback Enclosure',
    positions,
    indices,
    triangleCount: 12,
  };
}

export function getPullAxisOption(id: PullAxisId): PullAxisOption {
  return PULL_AXIS_OPTIONS.find(o => o.id === id) ?? PULL_AXIS_OPTIONS[0];
}

export function extractLiveDocBodyMeshes(doc: StudioDoc): readonly LiveDocBodyMesh[] {
  try {
    const evalRes = evaluateDoc(doc, 0);
    if (!evalRes.ok) return [];
    const meshes: LiveDocBodyMesh[] = [];
    for (const body of evalRes.bodies) {
      if (body.mesh.positions.length >= 9 && body.mesh.indices.length >= 3) {
        const positions =
          body.mesh.positions instanceof Float32Array
            ? body.mesh.positions
            : Float32Array.from(body.mesh.positions);
        const indices =
          body.mesh.indices instanceof Uint32Array
            ? body.mesh.indices
            : Uint32Array.from(body.mesh.indices);
        meshes.push({
          name: body.key,
          positions,
          indices,
          triangleCount: Math.floor(indices.length / 3),
        });
      }
    }
    return meshes;
  } catch {
    return [];
  }
}

function rgbCss(rgb: readonly [number, number, number]): string {
  const r = Math.max(0, Math.min(255, Math.round(rgb[0] * 255)));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1] * 255)));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2] * 255)));
  return `rgb(${r},${g},${b})`;
}

export function buildWallThicknessHistogramSvg(
  thicknesses: ArrayLike<number>,
  minWallMM: number,
  maxWallMM: number,
): string {
  const valid: number[] = [];
  for (let i = 0; i < thicknesses.length; i++) {
    const t = thicknesses[i];
    if (Number.isFinite(t) && t > 0) valid.push(t);
  }
  const bins = 10;
  const lo = valid.length > 0 ? Math.min(...valid, minWallMM * 0.5) : 0;
  const hi = valid.length > 0 ? Math.max(...valid, maxWallMM * 1.2) : maxWallMM;
  const span = Math.max(0.5, hi - lo);
  const counts = new Uint32Array(bins);
  for (const v of valid) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor(((v - lo) / span) * bins)));
    counts[idx]++;
  }
  const peak = Math.max(1, ...counts);
  const padL = 12;
  const padR = 12;
  const chartW = 300 - padL - padR;
  const barW = chartW / bins;
  const baseY = 82;
  const maxH = 54;

  const bars: string[] = [];
  for (let i = 0; i < bins; i++) {
    const midMM = lo + ((i + 0.5) / bins) * span;
    const h = (counts[i] / peak) * maxH;
    const x = padL + i * barW + 2;
    const y = baseY - h;
    const fill = rgbCss(wallThicknessColorRgb(midMM, minWallMM, maxWallMM));
    bars.push(
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(4, barW - 4).toFixed(1)}" height="${Math.max(1.5, h).toFixed(1)}" rx="2" fill="${fill}" opacity="0.92" />`,
    );
  }

  const xForMM = (mm: number) =>
    padL + Math.max(0, Math.min(1, (mm - lo) / span)) * chartW;
  const minX = xForMM(minWallMM);
  const maxX = xForMM(maxWallMM);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 104" width="300" height="104">
  <rect x="0" y="0" width="300" height="104" rx="4" fill="#14171c" />
  <text x="12" y="14" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="9">Wall Thickness Distribution (mm) · n=${valid.length}</text>
  <line x1="${padL}" y1="${baseY}" x2="${300 - padR}" y2="${baseY}" stroke="#334155" stroke-width="1" />
  ${bars.join('')}
  <line x1="${minX.toFixed(1)}" y1="22" x2="${minX.toFixed(1)}" y2="${baseY}" stroke="#ef4444" stroke-dasharray="3,2" stroke-width="1.2" />
  <line x1="${maxX.toFixed(1)}" y1="22" x2="${maxX.toFixed(1)}" y2="${baseY}" stroke="#38bdf8" stroke-dasharray="3,2" stroke-width="1.2" />
  <text x="${padL}" y="96" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8">${lo.toFixed(1)} mm</text>
  <text x="150" y="96" text-anchor="middle" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8">Min ${minWallMM.toFixed(1)} · Max ${maxWallMM.toFixed(1)} mm</text>
  <text x="${300 - padR}" y="96" text-anchor="end" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8">${hi.toFixed(1)} mm</text>
</svg>`;
}

export function buildSixAxisAccessSvg(
  axes: readonly LiveAxisAccessibility[],
  unreachedAreaPct: number,
): string {
  const rows: string[] = [];
  const barX = 36;
  const maxBarW = 212;
  axes.forEach((axis, i) => {
    const y = 24 + i * 13;
    const w = Math.max(2, (Math.min(100, Math.max(0, axis.reachableAreaPct)) / 100) * maxBarW);
    const fill = axis.reachableAreaPct >= 45 ? '#3b82f6' : axis.reachableAreaPct >= 20 ? '#38bdf8' : '#64748b';
    rows.push(
      `<text x="12" y="${y + 8}" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="8.5">${axis.label}</text>` +
      `<rect x="${barX}" y="${y}" width="${maxBarW}" height="9" rx="2" fill="#1e293b" />` +
      `<rect x="${barX}" y="${y}" width="${w.toFixed(1)}" height="9" rx="2" fill="${fill}" />` +
      `<text x="290" y="${y + 8}" text-anchor="end" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="8.2">${axis.reachableAreaPct.toFixed(0)}%</text>`,
    );
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 112" width="300" height="112">
  <rect x="0" y="0" width="300" height="112" rx="4" fill="#14171c" />
  <text x="12" y="14" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="9">6-Axis CNC Tool Accessibility · Unreached ${unreachedAreaPct.toFixed(1)}%</text>
  ${rows.join('')}
</svg>`;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function meshBoundingSpan(positions: Float32Array): number {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return Math.max(10, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
}

export async function analyzeLiveDocGpuDfm(
  doc: StudioDoc,
  options: LiveGpuDfmOptions,
): Promise<LiveGpuDfmAnalysisResult> {
  const docMeshes = extractLiveDocBodyMeshes(doc);
  const sourceKind: 'active-doc' | 'fallback-enclosure' =
    docMeshes.length > 0 ? 'active-doc' : 'fallback-enclosure';
  const primary =
    docMeshes[0] ??
    buildFallbackBoxMesh(
      FALLBACK_ENCLOSURE_DIMS.w,
      FALLBACK_ENCLOSURE_DIMS.d,
      FALLBACK_ENCLOSURE_DIMS.h,
    );

  const minWallMM = Math.max(0.2, options.minWallMM);
  const maxWallMM = Math.max(minWallMM + 0.5, options.maxWallMM);
  const minDraftDeg = Math.max(0, Math.min(30, options.minDraftDeg));
  const clearanceThresholdMM = Math.max(0.1, options.clearanceThresholdMM);
  const pullOpt = getPullAxisOption(options.pullAxisId);

  // 1. Shared-BVH Compute DFM Pipeline (wall thickness + mold draft/undercut + parting line)
  const dfm = await runDfmAnalysisPipeline(
    { positions: primary.positions, indices: primary.indices },
    {
      minWallThicknessMM: minWallMM,
      maxWallThicknessMM: maxWallMM,
      pullDirection: pullOpt.vector,
      minDraftDeg,
    },
  );

  // 2. 6-Axis CNC Tool Accessibility on the SAME packed BVH
  const tAccess0 = nowMs();
  const span = meshBoundingSpan(primary.positions);
  // Adaptive sampling step keeps interactive analysis fast (<20ms) regardless of model size
  const stepMM = Math.max(4, span / 8);
  const samples = accessSampleSet(primary.positions, primary.indices, stepMM);
  const masks = cpuAccessMasks(dfm.sharedBvh, samples);
  const triAccess = accessByTriangle(samples, masks);

  let totalArea = 0;
  let unreachedArea = 0;
  const axisArea = new Float64Array(6);
  for (let k = 0; k < samples.count; k++) {
    const a = samples.area[k];
    totalArea += a;
    const m = masks[k];
    if (m === 0) unreachedArea += a;
    for (let d = 0; d < 6; d++) {
      if (m & (1 << d)) axisArea[d] += a;
    }
  }
  const safeTotal = Math.max(1e-9, totalArea);
  const accessAxes: LiveAxisAccessibility[] = ACCESS_AXIS_META.map(meta => ({
    label: meta.label,
    reachableAreaPct: (axisArea[meta.bit] / safeTotal) * 100,
  }));
  const unreachedAreaPct =
    triAccess.unreachedShare.length > 0 ? (unreachedArea / safeTotal) * 100 : 0;
  const accessMs = Number((nowMs() - tAccess0).toFixed(2));

  // 3. Multi-Body Pairwise Clearance (or +Z fixture datum plate offset envelope for single-body parts)
  const tClr0 = nowMs();
  let clearance: LiveClearanceSummary;
  if (docMeshes.length >= 2) {
    const bodyA = docMeshes[0];
    const bodyB = docMeshes[1];
    const bvhB = packBvh({ positions: bodyB.positions, indices: bodyB.indices });
    const centroidsA = clearanceCentroids(bodyA.positions, bodyA.indices);
    const clrRes = cpuClearance(bvhB, centroidsA, Infinity, clearanceThresholdMM);
    clearance = {
      mode: 'multi-body',
      pairLabel: `${bodyA.name} ↔ ${bodyB.name}`,
      minDistanceMM: Number.isFinite(clrRes.minDistance) ? clrRes.minDistance : 0,
      violationCount: clrRes.violationCount,
      thresholdMM: clearanceThresholdMM,
      queryCount: Math.floor(centroidsA.length / 3),
    };
  } else {
    // Compute clearance against a virtual mating fixture envelope offset by +4 mm in Z above maxZ
    let maxZ = -Infinity;
    for (let i = 2; i < primary.positions.length; i += 3) {
      if (primary.positions[i] > maxZ) maxZ = primary.positions[i];
    }
    const fixture = buildFallbackBoxMesh(span * 0.8, span * 0.8, 2, 0, 0, maxZ + 5);
    const fixtureBvh = packBvh({ positions: fixture.positions, indices: fixture.indices });
    const centroids = clearanceCentroids(primary.positions, primary.indices);
    const clrRes = cpuClearance(fixtureBvh, centroids, Infinity, clearanceThresholdMM);
    clearance = {
      mode: 'offset-envelope',
      pairLabel: `${primary.name} ↔ Fixture (+4 mm Z)`,
      minDistanceMM: Number.isFinite(clrRes.minDistance) ? clrRes.minDistance : 0,
      violationCount: clrRes.violationCount,
      thresholdMM: clearanceThresholdMM,
      queryCount: Math.floor(centroids.length / 3),
    };
  }
  const clearanceMs = Number((nowMs() - tClr0).toFixed(2));

  return {
    sourceKind,
    bodyName: primary.name,
    bodyCount: Math.max(1, docMeshes.length),
    triangleCount: primary.triangleCount,
    dfm,
    accessAxes,
    unreachedAreaPct,
    accessSampleCount: samples.count,
    accessMs,
    clearance,
    clearanceMs,
    wallHistogramSvg: buildWallThicknessHistogramSvg(
      dfm.wallThickness.local,
      minWallMM,
      maxWallMM,
    ),
    accessChartSvg: buildSixAxisAccessSvg(accessAxes, unreachedAreaPct),
  };
}
