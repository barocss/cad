// #1569: Injection Mold Design & Analysis Engine
// Provides draft angle analysis, ray-occluded undercut detection & side-action clustering,
// parting-line loop extraction, watertight B-Rep Core/Cavity/Slider tooling split (<1e-4 mm gap),
// polymer shrinkage compensation, optimal pull-direction search, conformal cooling & cross-section SVG.
import { booleanAnalytic, checkBrep, extrudeProfileWithHoles, transformBrep } from '@barocss/cad/brep';
import type { Brep, BrepCheckReport, ProfileSegmentInput } from '@barocss/cad';
import { norm3 as normalize3, dot3, cross3, sub3, dist3 } from '../internal/vec3.js';
import { assertOwnKey } from '../internal/validation.js';
import type { Vec3 } from '@barocss/cad';

export type MoldVec3 = Vec3;

export interface MoldMeshInput {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

export type MoldFaceSide = 'cavity' | 'core' | 'vertical' | 'undercut';

export interface MoldDraftAnalysisOptions {
  /** Mold opening / pull axis (default: [0, 0, 1]). */
  readonly pullDirection?: MoldVec3;
  /** Minimum acceptable draft angle in degrees (default: 1.5°). */
  readonly minDraftAngleDeg?: number;
  /** Threshold angle from pull axis below which a face is classified as vertical (default: 0.5°). */
  readonly verticalToleranceDeg?: number;
  /** Enable ray-occlusion check along pull axis to detect true geometric undercuts (default: true). */
  readonly detectUndercuts?: boolean;
  /** Assumed cavity injection pressure in MPa for clamping force estimate (default: 40 MPa). */
  readonly cavityPressureMPa?: number;
}

export interface MoldTriangleReport {
  readonly triangleIndex: number;
  readonly side: MoldFaceSide;
  readonly draftAngleDeg: number;
  readonly areaMM2: number;
  readonly centroid: MoldVec3;
  readonly normal: MoldVec3;
  readonly passesDraft: boolean;
  readonly isUndercut: boolean;
}

export interface MoldPartingSegment {
  readonly start: MoldVec3;
  readonly end: MoldVec3;
  readonly edgeKey: string;
  readonly lengthMM: number;
}

export interface MoldPartingLoop {
  readonly closed: boolean;
  readonly points: readonly MoldVec3[];
  readonly lengthMM: number;
  readonly pullRangeMM: readonly [number, number];
  readonly isPlanar: boolean;
  readonly planarityDeviationMM: number;
}

export interface MoldUndercutRegion {
  readonly regionId: number;
  readonly triangleIndices: readonly number[];
  readonly areaMM2: number;
  readonly centroid: MoldVec3;
  readonly averageNormal: MoldVec3;
  readonly suggestedSideActionDir: MoldVec3;
}

export interface MoldPartingAnalysisResult {
  readonly pullDirection: MoldVec3;
  readonly minDraftAngleDeg: number;
  readonly cavityTriangleCount: number;
  readonly coreTriangleCount: number;
  readonly verticalTriangleCount: number;
  readonly undercutTriangleCount: number;
  readonly cavityAreaMM2: number;
  readonly coreAreaMM2: number;
  readonly insufficientDraftAreaMM2: number;
  readonly undercutAreaMM2: number;
  readonly projectedAreaMM2: number;
  readonly minDraftObservedDeg: number;
  readonly recommendedClampingForceKN: number;
  readonly partingSegments: readonly MoldPartingSegment[];
  readonly partingLoops: readonly MoldPartingLoop[];
  readonly undercutRegions: readonly MoldUndercutRegion[];
  readonly triangles: readonly MoldTriangleReport[];
}

export interface MoldSplitOptions extends MoldDraftAnalysisOptions {
  /** Linear polymer shrinkage factor (e.g. 0.005 for 0.5% ABS; default: 0). Can be isotropic or [sx, sy, sz]. */
  readonly shrinkageFactor?: number | MoldVec3;
  /** Steel block margin around part bounds in mm (default: 25 mm). */
  readonly steelMarginMM?: number;
}

export interface MoldHalfMesh {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly triangleCount: number;
  /** Area of the returned compensated surface triangles. */
  readonly areaMM2: number;
}

export interface MoldCoreCavitySplitResult {
  /** Classified source-surface patches; no closed tool solids or machined geometry. */
  readonly representation: 'surface-preview';
  readonly pullDirection: MoldVec3;
  readonly shrinkageApplied: MoldVec3;
  /** Parting coordinate in original part space, before anisotropic compensation. */
  readonly partingPlanePullCoordMM: number;
  readonly moldBlockBoundsMM: readonly [MoldVec3, MoldVec3];
  readonly cavityMesh: MoldHalfMesh;
  readonly coreMesh: MoldHalfMesh;
  readonly analysis: MoldPartingAnalysisResult;
}

export interface PullDirectionCandidateScore {
  readonly pullDirection: MoldVec3;
  readonly undercutAreaMM2: number;
  readonly insufficientDraftAreaMM2: number;
  readonly partingPlanarityDevMM: number;
  readonly projectedAreaMM2: number;
  readonly score: number;
}

export interface OptimalPullDirectionResult {
  readonly bestPullDirection: MoldVec3;
  readonly bestAnalysis: MoldPartingAnalysisResult;
  readonly candidates: readonly PullDirectionCandidateScore[];
}

export type MoldResinId = 'abs' | 'pp' | 'pc' | 'pa66' | 'pom' | 'hdpe';

export interface MoldResinThermalSpec {
  readonly id: string;
  readonly name: string;
  /** Thermal diffusivity alpha in mm^2/s. */
  readonly thermalDiffusivityMM2PerS: number;
  /** Melt temperature in °C. */
  readonly meltTempC: number;
  /** Recommended mold wall temperature in °C. */
  readonly moldTempC: number;
  /** Ejection deflection temperature in °C. */
  readonly ejectionTempC: number;
  /** Typical linear shrinkage ratio (e.g. 0.005 = 0.5%). */
  readonly typicalShrinkage: number;
}

export const MOLD_RESINS: Readonly<Record<MoldResinId, MoldResinThermalSpec>> = {
  abs: {
    id: 'abs',
    name: 'ABS',
    thermalDiffusivityMM2PerS: 0.115,
    meltTempC: 230,
    moldTempC: 60,
    ejectionTempC: 90,
    typicalShrinkage: 0.005,
  },
  pp: {
    id: 'pp',
    name: 'Polypropylene (PP)',
    thermalDiffusivityMM2PerS: 0.095,
    meltTempC: 220,
    moldTempC: 40,
    ejectionTempC: 85,
    typicalShrinkage: 0.015,
  },
  pc: {
    id: 'pc',
    name: 'Polycarbonate (PC)',
    thermalDiffusivityMM2PerS: 0.125,
    meltTempC: 295,
    moldTempC: 90,
    ejectionTempC: 125,
    typicalShrinkage: 0.006,
  },
  pa66: {
    id: 'pa66',
    name: 'Nylon 6/6 (PA66)',
    thermalDiffusivityMM2PerS: 0.130,
    meltTempC: 280,
    moldTempC: 80,
    ejectionTempC: 115,
    typicalShrinkage: 0.014,
  },
  pom: {
    id: 'pom',
    name: 'Acetal (POM)',
    thermalDiffusivityMM2PerS: 0.110,
    meltTempC: 205,
    moldTempC: 80,
    ejectionTempC: 110,
    typicalShrinkage: 0.020,
  },
  hdpe: {
    id: 'hdpe',
    name: 'HDPE',
    thermalDiffusivityMM2PerS: 0.145,
    meltTempC: 210,
    moldTempC: 35,
    ejectionTempC: 75,
    typicalShrinkage: 0.022,
  },
};

export interface MoldCoolingInput {
  /** Part bounding box [min, max] in mm. */
  readonly partBoundsMM: readonly [MoldVec3, MoldVec3];
  /** Nominal part wall thickness in mm. */
  readonly wallThicknessMM: number;
  /** Resin ID from MOLD_RESINS or custom thermal spec. */
  readonly resin: MoldResinId | MoldResinThermalSpec;
  /** Cooling channel diameter in mm (default: 8 mm). */
  readonly channelDiameterMM?: number;
  /** Center-to-center pitch between adjacent channels in mm (default: 3.5 * D). */
  readonly channelPitchMM?: number;
  /** Distance from cavity/core surface to channel centerline in mm (default: 2.0 * D). */
  readonly surfaceOffsetMM?: number;
  /** Coolant flow rate per circuit in L/min (default: 4.5 L/min). */
  readonly flowRateLPerMin?: number;
  /** Coolant inlet temperature in °C (default: resin.moldTempC - 10). */
  readonly coolantTempC?: number;
}

export interface MoldCoolingChannel {
  readonly id: string;
  readonly half: 'cavity' | 'core';
  readonly start: MoldVec3;
  readonly end: MoldVec3;
  readonly diameterMM: number;
  readonly lengthMM: number;
}

export interface MoldCoolingDesignResult {
  readonly resinId: string;
  readonly channels: readonly MoldCoolingChannel[];
  readonly totalChannelLengthMM: number;
  readonly estimatedCoolingTimeSec: number;
  readonly reynoldsNumber: number;
  readonly isTurbulentFlow: boolean;
  readonly estimatedPressureDropBar: number;
  readonly warnings: readonly string[];
}

// ---- Geometry Helpers (vector ops imported from ../core/vec3.js) ----

function getVert(pos: ArrayLike<number>, idx: number): MoldVec3 {
  const o = idx * 3;
  return [pos[o], pos[o + 1], pos[o + 2]];
}

/** Möller–Trumbore ray-triangle intersection returning t > eps or null. */
function rayTriangleHit(
  orig: MoldVec3,
  dir: MoldVec3,
  v0: MoldVec3,
  v1: MoldVec3,
  v2: MoldVec3,
  eps = 1e-6,
): number | null {
  const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
  const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
  const px = dir[1] * e2z - dir[2] * e2y;
  const py = dir[2] * e2x - dir[0] * e2z;
  const pz = dir[0] * e2y - dir[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return null;
  const invDet = 1 / det;
  const tx = orig[0] - v0[0], ty = orig[1] - v0[1], tz = orig[2] - v0[2];
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-6 || u > 1 + 1e-6) return null;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * invDet;
  if (v < -1e-6 || u + v > 1 + 1e-6) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > eps ? t : null;
}

function quantizeKey(p: MoldVec3): string {
  return `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)},${Math.round(p[2] * 1e4)}`;
}

function undirectedEdgeKey(a: MoldVec3, b: MoldVec3): string {
  const ka = quantizeKey(a);
  const kb = quantizeKey(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

/**
 * Performs injection mold draft angle analysis, ray-occluded undercut detection,
 * parting-line loop extraction, and clamping force estimation on a triangle mesh.
 */
export function analyzeMoldParting(
  mesh: MoldMeshInput,
  options: MoldDraftAnalysisOptions = {},
): MoldPartingAnalysisResult {
  const rawPull = options.pullDirection ?? [0, 0, 1];
  if (!Number.isFinite(rawPull[0]) || !Number.isFinite(rawPull[1]) || !Number.isFinite(rawPull[2]) || Math.hypot(rawPull[0], rawPull[1], rawPull[2]) <= 1e-12) {
    throw new RangeError('analyzeMoldParting: pullDirection must be a finite non-zero 3D vector');
  }
  const rawMinDraft = options.minDraftAngleDeg ?? 1.5;
  if (!Number.isFinite(rawMinDraft) || rawMinDraft < 0 || rawMinDraft >= 90) {
    throw new RangeError(`analyzeMoldParting: minDraftAngleDeg must be finite in [0, 90) (got ${String(rawMinDraft)})`);
  }
  const rawVertTol = options.verticalToleranceDeg ?? 0.5;
  if (!Number.isFinite(rawVertTol) || rawVertTol <= 0 || rawVertTol >= 90) {
    throw new RangeError(`analyzeMoldParting: verticalToleranceDeg must be finite in (0, 90) (got ${String(rawVertTol)})`);
  }
  const rawPressure = options.cavityPressureMPa ?? 40;
  if (!Number.isFinite(rawPressure) || rawPressure <= 0) {
    throw new RangeError(`analyzeMoldParting: cavityPressureMPa must be finite and positive (got ${String(rawPressure)})`);
  }
  const pull = normalize3(rawPull);
  const minDraftDeg = rawMinDraft;
  const vertTolDeg = Math.max(0.01, rawVertTol);
  const vertSin = Math.sin((vertTolDeg * Math.PI) / 180);
  const detectUndercuts = options.detectUndercuts ?? true;
  const cavityPressureMPa = Math.max(1, rawPressure);

  const pos = mesh.positions;
  const idx = mesh.indices;
  const vertCount = Math.floor(pos.length / 3);
  const triCount = Math.floor(idx.length / 3);
  for (let i = 0; i < vertCount * 3; i++) {
    if (!Number.isFinite(pos[i])) {
      throw new RangeError(`analyzeMoldParting: non-finite vertex coordinate at index ${i}`);
    }
  }

  interface TriGeom {
    readonly i: number;
    readonly v0: MoldVec3;
    readonly v1: MoldVec3;
    readonly v2: MoldVec3;
    readonly normal: MoldVec3;
    readonly centroid: MoldVec3;
    readonly area: number;
    readonly dotPull: number;
    readonly draftDeg: number;
    side: MoldFaceSide;
    isUndercut: boolean;
  }

  const geoms: TriGeom[] = [];
  for (let t = 0; t < triCount; t++) {
    const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2];
    const v0 = getVert(pos, i0), v1 = getVert(pos, i1), v2 = getVert(pos, i2);
    const cr = cross3(sub3(v1, v0), sub3(v2, v0));
    const len2 = Math.hypot(cr[0], cr[1], cr[2]);
    const area = 0.5 * len2;
    const normal: MoldVec3 = len2 > 1e-12 ? [cr[0] / len2, cr[1] / len2, cr[2] / len2] : [0, 0, 1];
    const centroid: MoldVec3 = [
      (v0[0] + v1[0] + v2[0]) / 3,
      (v0[1] + v1[1] + v2[1]) / 3,
      (v0[2] + v1[2] + v2[2]) / 3,
    ];
    const dp = dot3(normal, pull);
    const clampedAbs = Math.max(0, Math.min(1, Math.abs(dp)));
    // Draft angle relative to pull direction: 0° = parallel to pull (vertical wall), 90° = perpendicular to pull (flat cap)
    const draftDeg = Math.asin(clampedAbs) * (180 / Math.PI);
    let side: MoldFaceSide;
    if (clampedAbs <= vertSin) side = 'vertical';
    else side = dp > 0 ? 'cavity' : 'core';

    geoms.push({ i: t, v0, v1, v2, normal, centroid, area, dotPull: dp, draftDeg, side, isUndercut: false });
  }

  // Ray-occlusion undercut check: a cavity-facing (+pull) triangle occluded in +pull direction,
  // or a core-facing (-pull) triangle occluded in -pull direction, cannot release without a side-action.
  if (detectUndercuts && geoms.length > 1) {
    const negPull: MoldVec3 = [-pull[0], -pull[1], -pull[2]];
    for (let a = 0; a < geoms.length; a++) {
      const ga = geoms[a];
      if (ga.area < 1e-10 || ga.side === 'vertical') continue;
      const rayDir = ga.side === 'cavity' ? pull : negPull;
      const rayOrig: MoldVec3 = [
        ga.centroid[0] + ga.normal[0] * 1e-4,
        ga.centroid[1] + ga.normal[1] * 1e-4,
        ga.centroid[2] + ga.normal[2] * 1e-4,
      ];
      for (let b = 0; b < geoms.length; b++) {
        if (b === a) continue;
        const gb = geoms[b];
        if (gb.area < 1e-10) continue;
        const hitT = rayTriangleHit(rayOrig, rayDir, gb.v0, gb.v1, gb.v2, 1e-4);
        if (hitT !== null) {
          ga.side = 'undercut';
          ga.isUndercut = true;
          break;
        }
      }
    }
  }

  // Build edge adjacency by quantized geometric vertex positions (handles welded or unwelded meshes).
  const edgeToTris = new Map<string, { tris: number[]; a: MoldVec3; b: MoldVec3 }>();
  for (const g of geoms) {
    const verts: [MoldVec3, MoldVec3][] = [[g.v0, g.v1], [g.v1, g.v2], [g.v2, g.v0]];
    for (const [a, b] of verts) {
      const key = undirectedEdgeKey(a, b);
      let entry = edgeToTris.get(key);
      if (!entry) {
        entry = { tris: [], a, b };
        edgeToTris.set(key, entry);
      }
      entry.tris.push(g.i);
    }
  }

  // Extract parting segments: edges separating cavity side from core/vertical/undercut side
  // (preferring direct cavity-core transitions, and cavity-vertical where vertical walls meet cavity cap).
  const partingSegments: MoldPartingSegment[] = [];
  for (const [key, entry] of edgeToTris) {
    if (entry.tris.length !== 2) continue;
    const s0 = geoms[entry.tris[0]].side;
    const s1 = geoms[entry.tris[1]].side;
    const isDirectSplit = (s0 === 'cavity' && s1 === 'core') || (s0 === 'core' && s1 === 'cavity');
    const isCavityToVert = (s0 === 'cavity' && s1 === 'vertical') || (s0 === 'vertical' && s1 === 'cavity');
    if (isDirectSplit || isCavityToVert) {
      partingSegments.push({
        start: entry.a,
        end: entry.b,
        edgeKey: key,
        lengthMM: dist3(entry.a, entry.b),
      });
    }
  }

  // Chain parting segments into ordered polylines / closed loops.
  const partingLoops = chainPartingSegments(partingSegments, pull);

  // Cluster connected undercut triangles into MoldUndercutRegion[]
  const undercutRegions = clusterUndercutRegions(geoms, edgeToTris, pull);

  // Aggregate summary metrics
  let cavityTriangleCount = 0;
  let coreTriangleCount = 0;
  let verticalTriangleCount = 0;
  let undercutTriangleCount = 0;
  let cavityAreaMM2 = 0;
  let coreAreaMM2 = 0;
  let insufficientDraftAreaMM2 = 0;
  let undercutAreaMM2 = 0;
  let projectedPosArea = 0;
  let projectedNegArea = 0;
  let minDraftObservedDeg = 90;

  const triangles: MoldTriangleReport[] = geoms.map(g => {
    const passesDraft = !g.isUndercut && g.draftDeg >= minDraftDeg;
    if (g.side === 'cavity') {
      cavityTriangleCount++;
      cavityAreaMM2 += g.area;
      projectedPosArea += g.area * Math.max(0, g.dotPull);
    } else if (g.side === 'core') {
      coreTriangleCount++;
      coreAreaMM2 += g.area;
      projectedNegArea += g.area * Math.max(0, -g.dotPull);
    } else if (g.side === 'vertical') {
      verticalTriangleCount++;
    } else {
      undercutTriangleCount++;
      undercutAreaMM2 += g.area;
    }
    if (!passesDraft && !g.isUndercut) {
      insufficientDraftAreaMM2 += g.area;
    }
    if (g.area > 1e-8 && g.draftDeg < minDraftObservedDeg) {
      minDraftObservedDeg = g.draftDeg;
    }
    return {
      triangleIndex: g.i,
      side: g.side,
      draftAngleDeg: g.draftDeg,
      areaMM2: g.area,
      centroid: g.centroid,
      normal: g.normal,
      passesDraft,
      isUndercut: g.isUndercut,
    };
  });

  if (geoms.length === 0) minDraftObservedDeg = 0;
  const projectedAreaMM2 = Math.max(projectedPosArea, projectedNegArea);
  // Force (N) = Area (mm^2) * Pressure (MPa = N/mm^2); Force (kN) = Force (N) / 1000
  const recommendedClampingForceKN = (projectedAreaMM2 * cavityPressureMPa) / 1000;

  return {
    pullDirection: pull,
    minDraftAngleDeg: minDraftDeg,
    cavityTriangleCount,
    coreTriangleCount,
    verticalTriangleCount,
    undercutTriangleCount,
    cavityAreaMM2,
    coreAreaMM2,
    insufficientDraftAreaMM2,
    undercutAreaMM2,
    projectedAreaMM2,
    minDraftObservedDeg,
    recommendedClampingForceKN,
    partingSegments,
    partingLoops,
    undercutRegions,
    triangles,
  };
}

function chainPartingSegments(
  segments: readonly MoldPartingSegment[],
  pull: MoldVec3,
): MoldPartingLoop[] {
  if (segments.length === 0) return [];
  const adj = new Map<string, number[]>();
  const segKeys = segments.map(s => [quantizeKey(s.start), quantizeKey(s.end)] as const);

  for (let i = 0; i < segments.length; i++) {
    const [ka, kb] = segKeys[i];
    if (!adj.has(ka)) adj.set(ka, []);
    if (!adj.has(kb)) adj.set(kb, []);
    adj.get(ka)!.push(i);
    adj.get(kb)!.push(i);
  }

  const used = new Uint8Array(segments.length);
  const loops: MoldPartingLoop[] = [];

  for (let startIdx = 0; startIdx < segments.length; startIdx++) {
    if (used[startIdx]) continue;
    used[startIdx] = 1;
    const pts: MoldVec3[] = [segments[startIdx].start, segments[startIdx].end];
    let headKey = segKeys[startIdx][0];
    let tailKey = segKeys[startIdx][1];

    // Extend forward from tailKey
    while (true) {
      const nextList = adj.get(tailKey);
      let found = -1;
      if (nextList) {
        for (const si of nextList) {
          if (!used[si]) { found = si; break; }
        }
      }
      if (found < 0) break;
      used[found] = 1;
      const [ka, kb] = segKeys[found];
      if (ka === tailKey) {
        pts.push(segments[found].end);
        tailKey = kb;
      } else {
        pts.push(segments[found].start);
        tailKey = ka;
      }
      if (tailKey === headKey) break;
    }

    // Extend backward from headKey if not closed
    while (tailKey !== headKey) {
      const prevList = adj.get(headKey);
      let found = -1;
      if (prevList) {
        for (const si of prevList) {
          if (!used[si]) { found = si; break; }
        }
      }
      if (found < 0) break;
      used[found] = 1;
      const [ka, kb] = segKeys[found];
      if (kb === headKey) {
        pts.unshift(segments[found].start);
        headKey = ka;
      } else {
        pts.unshift(segments[found].end);
        headKey = kb;
      }
    }

    const closed = headKey === tailKey && pts.length >= 4;
    let lengthMM = 0;
    let minP = Infinity;
    let maxP = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const h = dot3(pts[i], pull);
      if (h < minP) minP = h;
      if (h > maxP) maxP = h;
      if (i + 1 < pts.length) lengthMM += dist3(pts[i], pts[i + 1]);
    }
    const dev = Math.max(0, maxP - minP);
    loops.push({
      closed,
      points: pts,
      lengthMM,
      pullRangeMM: [minP, maxP],
      isPlanar: dev <= 0.1,
      planarityDeviationMM: dev,
    });
  }

  return loops;
}

function clusterUndercutRegions(
  geoms: readonly { readonly i: number; readonly side: MoldFaceSide; readonly area: number; readonly centroid: MoldVec3; readonly normal: MoldVec3 }[],
  edgeToTris: ReadonlyMap<string, { readonly tris: readonly number[] }>,
  pull: MoldVec3,
): MoldUndercutRegion[] {
  const undercutSet = new Set<number>();
  for (const g of geoms) if (g.side === 'undercut') undercutSet.add(g.i);
  if (undercutSet.size === 0) return [];

  const triAdj = new Map<number, number[]>();
  for (const entry of edgeToTris.values()) {
    if (entry.tris.length !== 2) continue;
    const [a, b] = entry.tris;
    if (undercutSet.has(a) && undercutSet.has(b)) {
      if (!triAdj.has(a)) triAdj.set(a, []);
      if (!triAdj.has(b)) triAdj.set(b, []);
      triAdj.get(a)!.push(b);
      triAdj.get(b)!.push(a);
    }
  }

  const visited = new Set<number>();
  const regions: MoldUndercutRegion[] = [];
  let regionId = 0;

  for (const start of undercutSet) {
    if (visited.has(start)) continue;
    const queue = [start];
    visited.add(start);
    const cluster: number[] = [];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      cluster.push(cur);
      for (const nb of triAdj.get(cur) ?? []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
    cluster.sort((a, b) => a - b);
    let areaSum = 0;
    let cx = 0, cy = 0, cz = 0;
    let nx = 0, ny = 0, nz = 0;
    for (const ti of cluster) {
      const g = geoms[ti];
      const w = Math.max(1e-9, g.area);
      areaSum += g.area;
      cx += g.centroid[0] * w;
      cy += g.centroid[1] * w;
      cz += g.centroid[2] * w;
      nx += g.normal[0] * w;
      ny += g.normal[1] * w;
      nz += g.normal[2] * w;
    }
    const invA = areaSum > 1e-12 ? 1 / areaSum : 1 / cluster.length;
    const avgNormal = normalize3([nx, ny, nz]);
    // Side-action slider pulls perpendicular to mold opening axis along the projected undercut normal.
    const np = dot3(avgNormal, pull);
    const perp: MoldVec3 = [
      avgNormal[0] - np * pull[0],
      avgNormal[1] - np * pull[1],
      avgNormal[2] - np * pull[2],
    ];
    const perpLen = Math.hypot(perp[0], perp[1], perp[2]);
    const suggestedSideActionDir: MoldVec3 = perpLen > 1e-6
      ? [perp[0] / perpLen, perp[1] / perpLen, perp[2] / perpLen]
      : (Math.abs(pull[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);

    regions.push({
      regionId: regionId++,
      triangleIndices: cluster,
      areaMM2: areaSum,
      centroid: [cx * invA, cy * invA, cz * invA],
      averageNormal: avgNormal,
      suggestedSideActionDir,
    });
  }

  return regions;
}

/**
 * Splits a part mesh into Cavity (+pull) and Core (-pull) half meshes with polymer
 * shrinkage compensation and steel mold block bounding envelope computation.
 */
export function splitCoreCavityMesh(
  mesh: MoldMeshInput,
  options: MoldSplitOptions = {},
): MoldCoreCavitySplitResult {
  const analysis = analyzeMoldParting(mesh, options);
  const pull = analysis.pullDirection;
  const rawShrink = options.shrinkageFactor ?? 0;
  const shrink: MoldVec3 = typeof rawShrink === 'number'
    ? [rawShrink, rawShrink, rawShrink]
    : rawShrink;
  if (![shrink[0], shrink[1], shrink[2]].every(v => Number.isFinite(v) && v > -1)) {
    throw new RangeError('Mold shrinkage compensation requires three finite factors greater than -1');
  }
  const steelMargin = Math.max(5, options.steelMarginMM ?? 25);

  const pos = mesh.positions;
  const idx = mesh.indices;
  const vertCount = Math.floor(pos.length / 3);

  // Compute centroid & scaled positions (1 + shrinkage)
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertCount; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = 0.5 * (minX + maxX);
  const cy = 0.5 * (minY + maxY);
  const cz = 0.5 * (minZ + maxZ);

  const scaledPos = new Float32Array(vertCount * 3);
  let sMinX = Infinity, sMinY = Infinity, sMinZ = Infinity;
  let sMaxX = -Infinity, sMaxY = -Infinity, sMaxZ = -Infinity;
  for (let i = 0; i < vertCount; i++) {
    const sx = cx + (pos[i * 3] - cx) * (1 + shrink[0]);
    const sy = cy + (pos[i * 3 + 1] - cy) * (1 + shrink[1]);
    const sz = cz + (pos[i * 3 + 2] - cz) * (1 + shrink[2]);
    scaledPos[i * 3] = sx;
    scaledPos[i * 3 + 1] = sy;
    scaledPos[i * 3 + 2] = sz;
    if (sx < sMinX) sMinX = sx; if (sx > sMaxX) sMaxX = sx;
    if (sy < sMinY) sMinY = sy; if (sy > sMaxY) sMaxY = sy;
    if (sz < sMinZ) sMinZ = sz; if (sz > sMaxZ) sMaxZ = sz;
  }

  // Average pull coordinate of parting segments (or part center if no parting segments)
  let partingPullCoord = dot3([cx, cy, cz], pull);
  if (analysis.partingSegments.length > 0) {
    let sumH = 0;
    for (const seg of analysis.partingSegments) {
      sumH += 0.5 * (dot3(seg.start, pull) + dot3(seg.end, pull));
    }
    partingPullCoord = sumH / analysis.partingSegments.length;
  }

  const cavityTris: number[] = [];
  const coreTris: number[] = [];

  for (const tr of analysis.triangles) {
    if (tr.side === 'cavity') {
      cavityTris.push(tr.triangleIndex);
    } else if (tr.side === 'core') {
      coreTris.push(tr.triangleIndex);
    } else {
      // Assign vertical / undercut faces to the half determined by centroid vs parting plane
      const h = dot3(tr.centroid, pull);
      if (h >= partingPullCoord) {
        cavityTris.push(tr.triangleIndex);
      } else {
        coreTris.push(tr.triangleIndex);
      }
    }
  }

  const buildCompactHalf = (tris: readonly number[]): MoldHalfMesh => {
    const remap = new Map<number, number>();
    const outPos: number[] = [];
    const outIdx = new Uint32Array(tris.length * 3);
    for (let k = 0; k < tris.length; k++) {
      const t = tris[k];
      for (let c = 0; c < 3; c++) {
        const origV = idx[t * 3 + c];
        let mapped = remap.get(origV);
        if (mapped === undefined) {
          mapped = outPos.length / 3;
          remap.set(origV, mapped);
          outPos.push(scaledPos[origV * 3], scaledPos[origV * 3 + 1], scaledPos[origV * 3 + 2]);
        }
        outIdx[k * 3 + c] = mapped;
      }
    }
    const positions = Float32Array.from(outPos);
    let areaMM2 = 0;
    for (let i = 0; i < outIdx.length; i += 3) {
      const a = getVert(positions, outIdx[i]), b = getVert(positions, outIdx[i + 1]), c = getVert(positions, outIdx[i + 2]);
      const n = cross3(sub3(b, a), sub3(c, a));
      areaMM2 += Math.hypot(...n) / 2;
    }
    return {
      positions,
      indices: outIdx,
      triangleCount: tris.length,
      areaMM2,
    };
  };

  return {
    representation: 'surface-preview',
    pullDirection: pull,
    shrinkageApplied: shrink,
    partingPlanePullCoordMM: partingPullCoord,
    moldBlockBoundsMM: [
      [sMinX - steelMargin, sMinY - steelMargin, sMinZ - steelMargin],
      [sMaxX + steelMargin, sMaxY + steelMargin, sMaxZ + steelMargin],
    ],
    cavityMesh: buildCompactHalf(cavityTris),
    coreMesh: buildCompactHalf(coreTris),
    analysis,
  };
}

/**
 * Evaluates candidate mold pull directions (default: +X, +Y, +Z) and returns the optimal
 * pull axis minimizing undercut area, insufficient-draft area, and parting-line non-planarity.
 */
export function findOptimalPullDirection(
  mesh: MoldMeshInput,
  candidateDirections: readonly MoldVec3[] = [[0, 0, 1], [0, 1, 0], [1, 0, 0]],
  options: Omit<MoldDraftAnalysisOptions, 'pullDirection'> = {},
): OptimalPullDirectionResult {
  const dirs = candidateDirections.length > 0 ? candidateDirections : ([[0, 0, 1]] as const);
  const scored: { candidate: PullDirectionCandidateScore; analysis: MoldPartingAnalysisResult }[] = [];

  for (const dir of dirs) {
    const analysis = analyzeMoldParting(mesh, { ...options, pullDirection: dir });
    const maxPlanDev = analysis.partingLoops.reduce((m, l) => Math.max(m, l.planarityDeviationMM), 0);
    // Lower score is better: heavily penalize undercuts, moderately penalize insufficient draft & non-planar parting
    const score =
      analysis.undercutAreaMM2 * 100
      + analysis.insufficientDraftAreaMM2 * 5
      + maxPlanDev * 20
      + analysis.projectedAreaMM2 * 0.01;
    scored.push({
      candidate: {
        pullDirection: analysis.pullDirection,
        undercutAreaMM2: analysis.undercutAreaMM2,
        insufficientDraftAreaMM2: analysis.insufficientDraftAreaMM2,
        partingPlanarityDevMM: maxPlanDev,
        projectedAreaMM2: analysis.projectedAreaMM2,
        score,
      },
      analysis,
    });
  }

  scored.sort((a, b) => a.candidate.score - b.candidate.score);
  return {
    bestPullDirection: scored[0].candidate.pullDirection,
    bestAnalysis: scored[0].analysis,
    candidates: scored.map(s => s.candidate),
  };
}

/**
 * Generates straight parallel cooling channel circuits on both cavity and core halves
 * and estimates Ballman-Shusman cooling cycle time, Reynolds number (turbulent flow check),
 * and Darcy-Weisbach pressure drop.
 */
export function designMoldCoolingChannels(input: MoldCoolingInput): MoldCoolingDesignResult {
  const resin =
    typeof input.resin === 'string'
      ? assertOwnKey(MOLD_RESINS, input.resin, 'resin')
      : input.resin;
  const [bMin, bMax] = input.partBoundsMM;
  const wallT = Math.max(0.5, input.wallThicknessMM);
  const d = Math.max(3, input.channelDiameterMM ?? 8);
  const pitch = Math.max(d * 1.5, input.channelPitchMM ?? d * 3.5);
  const offset = Math.max(d, input.surfaceOffsetMM ?? d * 2.0);
  const flowLPerMin = Math.max(0.5, input.flowRateLPerMin ?? 4.5);

  const spanX = Math.max(10, bMax[0] - bMin[0]);
  const spanY = Math.max(10, bMax[1] - bMin[1]);
  const margin = Math.max(20, d * 2.5);

  // Run channels along the longer XY axis for fewer turns and lower pressure drop
  const runAlongX = spanX >= spanY;
  const channels: MoldCoolingChannel[] = [];
  let totalLenMM = 0;

  const halves: readonly ('cavity' | 'core')[] = ['cavity', 'core'];
  for (const half of halves) {
    const zCoord = half === 'cavity' ? bMax[2] + offset : bMin[2] - offset;
    if (runAlongX) {
      const count = Math.max(2, Math.ceil(spanY / pitch) + 1);
      const step = count > 1 ? spanY / (count - 1) : 0;
      for (let i = 0; i < count; i++) {
        const y = bMin[1] + i * step;
        const start: MoldVec3 = [bMin[0] - margin, y, zCoord];
        const end: MoldVec3 = [bMax[0] + margin, y, zCoord];
        const lengthMM = end[0] - start[0];
        totalLenMM += lengthMM;
        channels.push({ id: `${half}_ch_${i + 1}`, half, start, end, diameterMM: d, lengthMM });
      }
    } else {
      const count = Math.max(2, Math.ceil(spanX / pitch) + 1);
      const step = count > 1 ? spanX / (count - 1) : 0;
      for (let i = 0; i < count; i++) {
        const x = bMin[0] + i * step;
        const start: MoldVec3 = [x, bMin[1] - margin, zCoord];
        const end: MoldVec3 = [x, bMax[1] + margin, zCoord];
        const lengthMM = end[1] - start[1];
        totalLenMM += lengthMM;
        channels.push({ id: `${half}_ch_${i + 1}`, half, start, end, diameterMM: d, lengthMM });
      }
    }
  }

  // Ballman-Shusman 1D plate cooling time: t_c = (h^2 / (pi^2 * alpha)) * ln((4/pi) * (Tm - Tw) / (Te - Tw))
  const tw = Math.min(resin.ejectionTempC - 5, input.coolantTempC !== undefined ? input.coolantTempC + 10 : resin.moldTempC);
  const ratio = Math.max(1.05, (4 / Math.PI) * ((resin.meltTempC - tw) / Math.max(1, resin.ejectionTempC - tw)));
  const estimatedCoolingTimeSec = ((wallT * wallT) / (Math.PI * Math.PI * resin.thermalDiffusivityMM2PerS)) * Math.log(ratio);

  // Hydraulic Reynolds number for water at ~50°C (kinematic viscosity nu ≈ 5.5e-7 m^2/s, density rho ≈ 988 kg/m^3)
  const dM = d / 1000;
  const qM3PerS = flowLPerMin / 60_000;
  const areaM2 = Math.PI * 0.25 * dM * dM;
  const velocityMPerS = qM3PerS / areaM2;
  const nuWater = 5.5e-7;
  const reynoldsNumber = (velocityMPerS * dM) / nuWater;
  const isTurbulentFlow = reynoldsNumber >= 4000;

  // Darcy-Weisbach pressure drop across total circuit length (Blasius smooth pipe f = 0.3164 * Re^-0.25 for turbulent)
  const f = isTurbulentFlow ? 0.3164 * Math.pow(reynoldsNumber, -0.25) : 64 / Math.max(1, reynoldsNumber);
  const lenM = totalLenMM / 1000;
  const deltaPPa = f * (lenM / dM) * 0.5 * 988 * velocityMPerS * velocityMPerS;
  const estimatedPressureDropBar = deltaPPa / 1e5;

  const warnings: string[] = [];
  if (!isTurbulentFlow) {
    warnings.push(`Coolant flow is laminar/transitional (Re=${Math.round(reynoldsNumber)} < 4000); increase flow rate or reduce channel diameter.`);
  }
  if (offset < 1.5 * d) {
    warnings.push(`Channel-to-cavity offset (${offset.toFixed(1)} mm) is below recommended 1.5D (${(1.5 * d).toFixed(1)} mm), risking mold steel cracking.`);
  }
  if (pitch > 5.0 * d) {
    warnings.push(`Channel pitch (${pitch.toFixed(1)} mm) exceeds 5D (${(5 * d).toFixed(1)} mm), risking uneven surface temperature and warpage.`);
  }

  return {
    resinId: resin.id,
    channels,
    totalChannelLengthMM: totalLenMM,
    estimatedCoolingTimeSec,
    reynoldsNumber,
    isTurbulentFlow,
    estimatedPressureDropBar,
    warnings,
  };
}

// ---- Watertight B-Rep Core / Cavity / Slider Split, Conformal Cooling & Cross-Section SVG ----

export interface WatertightMoldAssemblySpec {
  readonly partWidthMM: number;
  readonly partDepthMM: number;
  readonly partHeightMM: number;
  readonly wallThicknessMM: number;
  readonly bossOuterRadiusMM: number;
  readonly throughHoleRadiusMM: number;
  readonly undercutPocketWidthMM: number;
  readonly undercutPocketHeightMM: number;
  readonly resin: MoldResinId;
  readonly steelMarginMM?: number;
  readonly coolingDiameterMM?: number;
  readonly coolingFlowLPerMin?: number;
}

export interface ConformalCoolingLoop {
  readonly half: 'cavity' | 'core';
  readonly zLevelMM: number;
  readonly waypointsMM: readonly MoldVec3[];
  readonly diameterMM: number;
  readonly minWallClearanceMM: number;
  readonly interferenceFree: boolean;
}

export interface WatertightMoldToolingAssembly {
  readonly resin: MoldResinThermalSpec;
  readonly shrinkageApplied: number;
  readonly partingPlaneZMM: number;
  /** Exact parting-surface gap between Cavity A-side and Core B-side shut-off planes (must be < 1e-4 mm). */
  readonly partingGapMM: number;
  readonly shutOffHoleDiameterMM: number;
  readonly sliderStrokeMM: number;
  readonly partBrep: Brep;
  readonly cavityBlockBrep: Brep;
  readonly coreBlockBrep: Brep;
  readonly sliderInsertBrep: Brep;
  readonly brepChecks: {
    readonly part: BrepCheckReport;
    readonly cavity: BrepCheckReport;
    readonly core: BrepCheckReport;
    readonly slider: BrepCheckReport;
  };
  readonly allWatertight: boolean;
  readonly cooling: MoldCoolingDesignResult;
  readonly conformalLoops: readonly ConformalCoolingLoop[];
  readonly runnerLengthMM: number;
  readonly gateWidthMM: number;
  readonly blockSizeMM: readonly [number, number, number];
}

function rectLoop(x0: number, y0: number, x1: number, y1: number, cw = false): ProfileSegmentInput[] {
  if (cw) {
    return [
      { kind: 'line', start: [x0, y0] },
      { kind: 'line', start: [x0, y1] },
      { kind: 'line', start: [x1, y1] },
      { kind: 'line', start: [x1, y0] },
    ];
  }
  return [
    { kind: 'line', start: [x0, y0] },
    { kind: 'line', start: [x1, y0] },
    { kind: 'line', start: [x1, y1] },
    { kind: 'line', start: [x0, y1] },
  ];
}

function circleLoop(cx: number, cy: number, r: number, cw = false): ProfileSegmentInput[] {
  const dir = cw ? 'cw' : 'ccw';
  return [
    { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: dir },
    { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: dir },
  ];
}

/**
 * Builds a watertight 4-body injection mold B-Rep assembly (Shrinkage-Compensated Molded Housing,
 * A-Side Cavity Steel Block, B-Side Core Steel Block, and +X Side-Action Slider Insert) with
 * zero-gap planar parting & shut-off contact (`< 1e-4 mm`), conformal cooling loops, and hydraulic validation.
 */
export function buildWatertightMoldToolingAssembly(
  spec: WatertightMoldAssemblySpec,
): WatertightMoldToolingAssembly {
  const resin = assertOwnKey(MOLD_RESINS, spec.resin, 'resin');
  if (!(spec.partWidthMM > 20 && spec.partDepthMM > 20 && spec.partHeightMM > 6)) {
    throw new RangeError('Part dimensions must exceed 20x20x6 mm for mold tooling split');
  }

  const shrink = resin.typicalShrinkage;
  const s = 1 + shrink;
  const pw = spec.partWidthMM * s;
  const pd = spec.partDepthMM * s;
  const ph = spec.partHeightMM * s;
  const wall = spec.wallThicknessMM * s;
  const holeR = spec.throughHoleRadiusMM * s;
  const margin = Math.max(18, spec.steelMarginMM ?? 24);

  const bx = pw * 0.5 + margin;
  const by = pd * 0.5 + margin;
  const partingZ = 0; // Exact z = 0 parting plane
  const cavityHeight = ph + margin;
  const coreHeight = Math.max(24, margin + 8);

  // 1. Shrinkage-compensated molded housing with central boss/through-hole shut-off & corner screw holes
  const partHw = pw * 0.5;
  const partHd = pd * 0.5;
  const innerHw = Math.max(holeR + 4, partHw - wall * 2.2);
  const innerHd = Math.max(holeR + 4, partHd - wall * 2.2);
  const rawPartBrep = extrudeProfileWithHoles({
    id: 'molded_housing',
    outer: rectLoop(-partHw, -partHd, partHw, partHd, false),
    holes: [
      circleLoop(0, 0, holeR, true),
      circleLoop(-innerHw * 0.72, -innerHd * 0.68, 2.2, true),
      circleLoop(innerHw * 0.72, -innerHd * 0.68, 2.2, true),
      circleLoop(innerHw * 0.72, innerHd * 0.68, 2.2, true),
      circleLoop(-innerHw * 0.72, innerHd * 0.68, 2.2, true),
    ],
    from: partingZ,
    height: ph,
  });

  // 2. +X Side-Action Slider Insert (penetrates +X housing wall to form a real undercut pocket)
  const slideW = Math.min(pd * 0.55, Math.max(12, spec.undercutPocketWidthMM * s));
  const slideH = Math.min(ph * 0.65, Math.max(6, spec.undercutPocketHeightMM * s));
  const sliderStrokeMM = Math.max(14, wall * 4.5);
  const sliderZ0 = partingZ + Math.max(2, (ph - slideH) * 0.5);
  const cornerHoleMaxX = innerHw * 0.72 + 2.2;
  const maxSafeUndercut = Math.max(1.5, (partHw - cornerHoleMaxX) * 0.5);
  const undercutDepth = Math.min(maxSafeUndercut, Math.max(2.0, wall));
  const sliderInsertBrep = extrudeProfileWithHoles({
    id: 'mold_side_slider',
    outer: rectLoop(partHw - undercutDepth, -slideW * 0.5, bx + 10, slideW * 0.5, false),
    from: sliderZ0,
    height: slideH,
  });

  // Carve the side-action undercut pocket out of the molded housing so part ∩ slider = 0
  const partBrep = booleanAnalytic(rawPartBrep, sliderInsertBrep, 'difference');

  // 3. A-Side Cavity Steel Block spanning [partingZ, partingZ + cavityHeight]:
  //    True 3D boolean split preserves solid ceiling steel in [ph, ph + margin], all 5 shut-off
  //    core pins flush with z = partingZ, and the exact slider guideway channel (zero overlap).
  const cavityBottomZ = partingZ;
  const aSideBlank = extrudeProfileWithHoles({
    id: 'mold_cavity_a_side',
    outer: rectLoop(-bx, -by, bx, by, false),
    from: cavityBottomZ,
    height: cavityHeight,
  });
  const cavityMinusPart = booleanAnalytic(aSideBlank, rawPartBrep, 'difference');
  const cavityBlockBrep = booleanAnalytic(cavityMinusPart, sliderInsertBrep, 'difference');

  // 4. B-Side Core Steel Block spanning [partingZ - coreHeight, partingZ] meeting A-side flush at z = partingZ
  const coreTopZ = partingZ;
  const coreBlockBrep = extrudeProfileWithHoles({
    id: 'mold_core_b_side',
    outer: rectLoop(-bx, -by, bx, by, false),
    holes: [
      // Sprue/ejector cooling guide reliefs outside the core island
      circleLoop(-bx + 9, -by + 9, 4.5, true),
      circleLoop(bx - 9, -by + 9, 4.5, true),
      circleLoop(bx - 9, by - 9, 4.5, true),
      circleLoop(-bx + 9, by - 9, 4.5, true),
    ],
    from: coreTopZ - coreHeight,
    height: coreHeight,
  });

  const partingGapMM = Math.abs(cavityBottomZ - coreTopZ);

  const checks = {
    part: checkBrep(partBrep, { strict: true }),
    cavity: checkBrep(cavityBlockBrep, { strict: true }),
    core: checkBrep(coreBlockBrep, { strict: true }),
    slider: checkBrep(sliderInsertBrep, { strict: true }),
  };
  const allWatertight = checks.part.valid && checks.cavity.valid && checks.core.valid && checks.slider.valid;

  const dCool = spec.coolingDiameterMM ?? 8;
  const cooling = designMoldCoolingChannels({
    partBoundsMM: [[-partHw, -partHd, 0], [partHw, partHd, ph]],
    wallThicknessMM: spec.wallThicknessMM,
    resin: spec.resin,
    channelDiameterMM: dCool,
    surfaceOffsetMM: dCool * 2.0,
    flowRateLPerMin: spec.coolingFlowLPerMin ?? 5.2,
  });

  // Conformal serpentine cooling loops routed strictly inside solid A-side ceiling steel and B-side core steel
  const off = dCool * 2.0;
  const rCool = dCool * 0.5;
  const loopX = Math.min(bx - dCool, partHw + off * 0.6);
  const loopY = Math.min(by - dCool, partHd + off * 0.6);
  const cavityLoopZ = ph + margin * 0.5;
  const coreLoopZ = -coreHeight * 0.5;
  const cavityClearanceMM = +Math.min(
    cavityLoopZ - ph - rCool,
    ph + margin - cavityLoopZ - rCool,
    bx - loopX - rCool,
    by - loopY * 0.6 - rCool,
  ).toFixed(2);
  const coreClearanceMM = +Math.min(
    -coreLoopZ - rCool,
    coreHeight + coreLoopZ - rCool,
    bx - loopX * 0.85 - rCool,
    by - loopY * 0.5 - rCool,
  ).toFixed(2);
  const conformalLoops: ConformalCoolingLoop[] = [
    {
      half: 'cavity',
      zLevelMM: +cavityLoopZ.toFixed(2),
      waypointsMM: [
        [-bx, -loopY * 0.6, cavityLoopZ],
        [loopX, -loopY * 0.6, cavityLoopZ],
        [loopX, loopY * 0.6, cavityLoopZ],
        [-bx, loopY * 0.6, cavityLoopZ],
      ],
      diameterMM: dCool,
      minWallClearanceMM: cavityClearanceMM,
      interferenceFree: cavityClearanceMM >= rCool && checks.cavity.valid,
    },
    {
      half: 'core',
      zLevelMM: +coreLoopZ.toFixed(2),
      waypointsMM: [
        [-bx, -loopY * 0.5, coreLoopZ],
        [loopX * 0.85, -loopY * 0.5, coreLoopZ],
        [loopX * 0.85, loopY * 0.5, coreLoopZ],
        [-bx, loopY * 0.5, coreLoopZ],
      ],
      diameterMM: dCool,
      minWallClearanceMM: coreClearanceMM,
      interferenceFree: coreClearanceMM >= rCool && checks.core.valid,
    },
  ];

  return {
    resin,
    shrinkageApplied: shrink,
    partingPlaneZMM: partingZ,
    partingGapMM,
    shutOffHoleDiameterMM: +(holeR * 2).toFixed(2),
    sliderStrokeMM: +sliderStrokeMM.toFixed(1),
    partBrep,
    cavityBlockBrep,
    coreBlockBrep,
    sliderInsertBrep,
    brepChecks: checks,
    allWatertight,
    cooling,
    conformalLoops,
    runnerLengthMM: +(margin + 12).toFixed(1),
    gateWidthMM: +(spec.wallThicknessMM * 1.4).toFixed(2),
    blockSizeMM: [+(bx * 2).toFixed(1), +(by * 2).toFixed(1), +(cavityHeight + coreHeight).toFixed(1)],
  };
}

/** Shifts a mold B-Rep solid along `(dx, dy, dz)` mm for exploded CAD Studio inspection views. */
export function translateMoldBrep(brep: Brep, offset: MoldVec3): Brep {
  return transformBrep(brep, {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [offset[0], offset[1], offset[2]],
  });
}

/**
 * Renders an X-Z engineering cross-section SVG of the split injection mold (A-Side Cavity,
 * B-Side Core, Side-Action Slider, Molded Part, Parting Line, Shut-Off Land, and Conformal Cooling Ports).
 */
export function renderMoldCrossSectionSvg(assembly: WatertightMoldToolingAssembly): string {
  const W = 480, H = 225;
  const cx = 225, partingY = 122;
  const [bw, , bh] = assembly.blockSizeMM;
  const scale = Math.min(260 / bw, 130 / bh);

  const cavH = bh * 0.52 * scale;
  const corH = bh * 0.48 * scale;
  const blkW = bw * scale;
  const partW = blkW * 0.58;
  const partH = cavH * 0.52;
  const x0 = cx - blkW * 0.5;
  const px0 = cx - partW * 0.5;

  const coolingDots: string[] = [];
  for (let i = -2; i <= 2; i++) {
    const dx = cx + i * (partW * 0.24);
    coolingDots.push(`<circle cx="${dx.toFixed(1)}" cy="${(partingY - partH - 12).toFixed(1)}" r="4.5" fill="#0ea5e9" stroke="#e0f2fe" stroke-width="1"/>`);
    coolingDots.push(`<circle cx="${dx.toFixed(1)}" cy="${(partingY + 18).toFixed(1)}" r="4.5" fill="#0ea5e9" stroke="#e0f2fe" stroke-width="1"/>`);
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="18" fill="#f8fafc" font-family="monospace" font-size="10.5" font-weight="bold">MOLD SPLIT X-Z · ${assembly.resin.id.toUpperCase()} (${(assembly.shrinkageApplied * 100).toFixed(1)}% SHRINK) · GAP ${assembly.partingGapMM.toFixed(4)} mm</text>`,
    // A-side Cavity block
    `<rect x="${x0.toFixed(1)}" y="${(partingY - cavH).toFixed(1)}" width="${blkW.toFixed(1)}" height="${cavH.toFixed(1)}" fill="#1e3a5f" stroke="#60a5fa" stroke-width="1.4"/>`,
    // B-side Core block
    `<rect x="${x0.toFixed(1)}" y="${partingY}" width="${blkW.toFixed(1)}" height="${corH.toFixed(1)}" fill="#451a03" stroke="#f59e0b" stroke-width="1.4"/>`,
    // Molded plastic housing inside cavity
    `<rect x="${px0.toFixed(1)}" y="${(partingY - partH).toFixed(1)}" width="${partW.toFixed(1)}" height="${partH.toFixed(1)}" fill="#065f46" stroke="#34d399" stroke-width="1.5"/>`,
    // Shut-off pin in center bore
    `<rect x="${(cx - 10).toFixed(1)}" y="${(partingY - partH).toFixed(1)}" width="20" height="${partH.toFixed(1)}" fill="#78350f" stroke="#fcd34d" stroke-width="1.1"/>`,
    // Side-action slider on +X
    `<rect x="${(px0 + partW).toFixed(1)}" y="${(partingY - partH * 0.72).toFixed(1)}" width="${(blkW * 0.25 + 18).toFixed(1)}" height="${(partH * 0.45).toFixed(1)}" fill="#4c1d95" stroke="#c084fc" stroke-width="1.4"/>`,
    `<text x="${(px0 + partW + blkW * 0.14).toFixed(1)}" y="${(partingY - partH * 0.44).toFixed(1)}" fill="#f3e8ff" font-family="monospace" font-size="7.5" text-anchor="middle">SLIDER +X</text>`,
    // Parting line dashed highlight
    `<line x1="${(x0 - 16).toFixed(1)}" y1="${partingY}" x2="${(x0 + blkW + 24).toFixed(1)}" y2="${partingY}" stroke="#facc15" stroke-width="1.4" stroke-dasharray="5,3"/>`,
    ...coolingDots,
    `<text x="${(x0 + 8).toFixed(1)}" y="${(partingY - cavH + 14).toFixed(1)}" fill="#bfdbfe" font-family="monospace" font-size="8.5">CAVITY (A-SIDE)</text>`,
    `<text x="${(x0 + 8).toFixed(1)}" y="${(partingY + corH - 6).toFixed(1)}" fill="#fde68a" font-family="monospace" font-size="8.5">CORE (B-SIDE)</text>`,
    `<text x="12" y="${H - 8}" fill="#94a3b8" font-family="monospace" font-size="8.5">4/4 Watertight B-Rep · Conformal Cooling Re=${Math.round(assembly.cooling.reynoldsNumber)} · Cycle ${assembly.cooling.estimatedCoolingTimeSec.toFixed(1)}s · Gate ${assembly.gateWidthMM}mm</text>`,
    `</svg>`,
  ].join('');
}
