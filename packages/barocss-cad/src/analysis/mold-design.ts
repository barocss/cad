// #1569: Injection Mold Design & Analysis Engine
// Provides draft angle analysis, ray-occluded undercut detection & side-action clustering,
// parting-line loop extraction, core/cavity mesh splitting with polymer shrinkage compensation,
// optimal pull-direction search, and cooling-channel thermal/hydraulic design.

export type MoldVec3 = readonly [number, number, number];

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

// ---- Geometry Helpers ----

function normalize3(v: MoldVec3): MoldVec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

function dot3(a: MoldVec3, b: MoldVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: MoldVec3, b: MoldVec3): MoldVec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function sub3(a: MoldVec3, b: MoldVec3): MoldVec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dist3(a: MoldVec3, b: MoldVec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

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
  const pull = normalize3(options.pullDirection ?? [0, 0, 1]);
  const minDraftDeg = Math.max(0, options.minDraftAngleDeg ?? 1.5);
  const vertTolDeg = Math.max(0.01, options.verticalToleranceDeg ?? 0.5);
  const vertSin = Math.sin((vertTolDeg * Math.PI) / 180);
  const detectUndercuts = options.detectUndercuts ?? true;
  const cavityPressureMPa = Math.max(1, options.cavityPressureMPa ?? 40);

  const pos = mesh.positions;
  const idx = mesh.indices;
  const triCount = Math.floor(idx.length / 3);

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
  const resin = typeof input.resin === 'string' ? MOLD_RESINS[input.resin] : input.resin;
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
