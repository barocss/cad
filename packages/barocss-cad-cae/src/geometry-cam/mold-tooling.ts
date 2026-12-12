// CATIA Mold Tooling Design / SolidWorks Mold Tools / Siemens NX Mold Wizard (#2255 Item 3):
// 1. Exact B-rep Draft Angle & BVH Ray-Occlusion Undercut Analysis (analyzeMoldDraftAndUndercuts)
// 2. Core/Cavity Parting-Line Edge Extraction & Closed Loop Chaining (extractPartingLines)
// 3. Optimal Mold Pull-Direction Search minimizing undercut area, sliders & parting step (findOptimalMoldPullDirection)
import type { Point } from '@barocss/cad';
import type { Brep, BrepEdge } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import type { BrepMesh } from '@barocss/cad';
import { rayHit, triangleBvh } from '@barocss/cad/mesh';
import type { TriangleBvh } from '@barocss/cad';
import { cross, dot, len, scale, sub } from '@barocss/cad/plugin';

export type MoldFaceDraftClass =
  | 'positive-draft'
  | 'negative-draft'
  | 'insufficient-draft'
  | 'vertical-zero-draft'
  | 'straddle-undercut'
  | 'occluded-undercut';

export type MoldSide = 'cavity' | 'core' | 'vertical' | 'undercut';

export interface MoldFaceAnalysis {
  readonly faceId: string;
  readonly faceName?: string;
  readonly areaMM2: number;
  /** Minimum signed draft angle across the face in degrees (positive = cavity +pull, negative = core -pull). */
  readonly minDraftDeg: number;
  /** Maximum signed draft angle across the face in degrees. */
  readonly maxDraftDeg: number;
  /** Area-weighted mean signed draft angle in degrees. */
  readonly meanDraftDeg: number;
  /** Area of this face occluded along its pull release direction (true geometric undercut, mm^2). */
  readonly undercutAreaMM2: number;
  /** Area of this face with |draft| < minDraftDeg (excluding occluded undercuts, mm^2). */
  readonly insufficientDraftAreaMM2: number;
  readonly draftClass: MoldFaceDraftClass;
  readonly moldSide: MoldSide;
}

export interface PartingEdgeInfo {
  readonly edgeId: string;
  readonly edgeName?: string;
  readonly faceA: string;
  readonly faceB: string;
  readonly vertices: readonly [string, string];
  readonly lengthMM: number;
  readonly minPullHeightMM: number;
  readonly maxPullHeightMM: number;
}

export interface PartingLoop {
  readonly edgeIds: readonly string[];
  readonly closed: boolean;
  readonly totalLengthMM: number;
  readonly minPullHeightMM: number;
  readonly maxPullHeightMM: number;
  /** Peak-to-valley parting height step along the pull direction (0 = flat planar parting line). */
  readonly stepHeightMM: number;
  readonly isPlanar: boolean;
}

export interface PartingLineReport {
  readonly pullDirection: Point;
  readonly partingEdges: readonly PartingEdgeInfo[];
  readonly loops: readonly PartingLoop[];
  readonly totalPartingLengthMM: number;
  readonly maxStepHeightMM: number;
  readonly allLoopsClosed: boolean;
  readonly isPlanarParting: boolean;
}

export interface MoldAnalysisOptions {
  /** Minimum required draft angle in degrees (default 1.0°). */
  readonly minDraftDeg?: number;
  /** Zero-draft vertical wall tolerance in degrees (default 0.25°). */
  readonly verticalTolDeg?: number;
  /** Planarity tolerance for parting line step height in mm (default 0.1 mm). */
  readonly partingPlanarityTolMM?: number;
  /** Ray-offset epsilon along outward normal to avoid self-intersection (mm, default 1e-3). */
  readonly rayOffsetMM?: number;
  /** Optional pre-tessellated mesh to reuse across multi-direction searches. */
  readonly mesh?: BrepMesh;
  /** Optional pre-built BVH to reuse across multi-direction searches. */
  readonly bvh?: TriangleBvh;
}

export interface MoldDraftUndercutReport {
  readonly pullDirection: Point;
  readonly minDraftDeg: number;
  readonly totalAreaMM2: number;
  readonly cavityAreaMM2: number;
  readonly coreAreaMM2: number;
  readonly verticalAreaMM2: number;
  readonly undercutAreaMM2: number;
  readonly insufficientDraftAreaMM2: number;
  readonly faces: readonly MoldFaceAnalysis[];
  readonly undercutFaceIds: readonly string[];
  /** Connected face clusters of occluded/straddle undercuts (estimates required side sliders/lifters). */
  readonly undercutClusters: readonly (readonly string[])[];
  /** True when the part can be molded in a straight 2-plate open/shut mold with zero geometric undercuts. */
  readonly straightPullMoldable: boolean;
  readonly parting: PartingLineReport;
}

export interface MoldPullDirectionScore {
  readonly direction: Point;
  readonly undercutAreaMM2: number;
  readonly undercutClusterCount: number;
  readonly insufficientDraftAreaMM2: number;
  readonly partingStepHeightMM: number;
  readonly score: number;
  readonly report: MoldDraftUndercutReport;
}

export interface MoldOptimalPullReport {
  readonly best: MoldPullDirectionScore;
  readonly candidates: readonly MoldPullDirectionScore[];
}

function unitVec(v: Point): Point {
  const l = len(v);
  if (!(l > 1e-12)) throw new Error('pull direction must be non-zero');
  return scale(v, 1 / l);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function buildFaceAdjacency(brep: Brep): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  for (const f of brep.faces) adj.set(f.id, new Set());

  const loopToFace = new Map<string, string>();
  for (const f of brep.faces) {
    for (const lid of f.loops) loopToFace.set(lid, f.id);
  }
  const edgeToFaces = new Map<string, Set<string>>();
  for (const c of brep.coedges) {
    const fid = loopToFace.get(c.loop);
    if (!fid) continue;
    let set = edgeToFaces.get(c.edge);
    if (!set) {
      set = new Set();
      edgeToFaces.set(c.edge, set);
    }
    set.add(fid);
  }
  for (const faceIds of edgeToFaces.values()) {
    const list = [...faceIds];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        adj.get(list[i])?.add(list[j]);
        adj.get(list[j])?.add(list[i]);
      }
    }
  }
  return adj;
}

function edgeFacesMap(brep: Brep): Map<string, readonly [string, string]> {
  const loopToFace = new Map<string, string>();
  for (const f of brep.faces) {
    for (const lid of f.loops) loopToFace.set(lid, f.id);
  }
  const edgeToFaces = new Map<string, string[]>();
  for (const c of brep.coedges) {
    const fid = loopToFace.get(c.loop);
    if (!fid) continue;
    let list = edgeToFaces.get(c.edge);
    if (!list) {
      list = [];
      edgeToFaces.set(c.edge, list);
    }
    if (!list.includes(fid)) list.push(fid);
  }
  const map = new Map<string, readonly [string, string]>();
  for (const [eid, fids] of edgeToFaces) {
    if (fids.length === 2) {
      map.set(eid, [fids[0], fids[1]]);
    }
  }
  return map;
}

function connectedComponents(nodes: readonly string[], adj: Map<string, Set<string>>): string[][] {
  const nodeSet = new Set(nodes);
  const visited = new Set<string>();
  const clusters: string[][] = [];
  for (const start of nodes) {
    if (visited.has(start)) continue;
    const comp: string[] = [];
    const queue = [start];
    visited.add(start);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      for (const nb of adj.get(cur) ?? []) {
        if (nodeSet.has(nb) && !visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
    clusters.push(comp);
  }
  return clusters;
}

function edgePullMetrics(
  brep: Brep,
  edge: BrepEdge,
  mesh: BrepMesh,
  pullDir: Point,
): { readonly lengthMM: number; readonly minH: number; readonly maxH: number } {
  const me = mesh.edges.find((item) => item.edgeId === edge.id);
  if (me && me.points.length >= 6) {
    let lengthMM = 0;
    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    const count = me.points.length / 3;
    for (let i = 0; i < count; i++) {
      const px = me.points[3 * i];
      const py = me.points[3 * i + 1];
      const pz = me.points[3 * i + 2];
      const h = px * pullDir[0] + py * pullDir[1] + pz * pullDir[2];
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      if (i > 0) {
        lengthMM += Math.hypot(
          px - me.points[3 * (i - 1)],
          py - me.points[3 * (i - 1) + 1],
          pz - me.points[3 * (i - 1) + 2],
        );
      }
    }
    return { lengthMM, minH, maxH };
  }
  const v0 = brep.vertices.find((v) => v.id === edge.vertices[0])?.point ?? [0, 0, 0];
  const v1 = brep.vertices.find((v) => v.id === edge.vertices[1])?.point ?? [0, 0, 0];
  const h0 = dot(v0, pullDir);
  const h1 = dot(v1, pullDir);
  return {
    lengthMM: len(sub(v1, v0)),
    minH: Math.min(h0, h1),
    maxH: Math.max(h0, h1),
  };
}

/** Chain parting edges by shared vertices into ordered closed/open parting loops. */
function chainPartingEdges(
  edges: readonly PartingEdgeInfo[],
  planarityTolMM: number,
): PartingLoop[] {
  const remaining = new Map<string, PartingEdgeInfo>();
  const byVertex = new Map<string, Set<string>>();
  for (const e of edges) {
    remaining.set(e.edgeId, e);
    for (const v of e.vertices) {
      let set = byVertex.get(v);
      if (!set) {
        set = new Set();
        byVertex.set(v, set);
      }
      set.add(e.edgeId);
    }
  }

  const loops: PartingLoop[] = [];
  while (remaining.size > 0) {
    const first = remaining.values().next().value as PartingEdgeInfo;
    remaining.delete(first.edgeId);
    const chain: PartingEdgeInfo[] = [first];
    let headV = first.vertices[0];
    let tailV = first.vertices[1];

    // Extend forward from tailV
    let advanced = true;
    while (advanced && tailV !== headV) {
      advanced = false;
      for (const eid of byVertex.get(tailV) ?? []) {
        const next = remaining.get(eid);
        if (!next) continue;
        remaining.delete(eid);
        chain.push(next);
        tailV = next.vertices[0] === tailV ? next.vertices[1] : next.vertices[0];
        advanced = true;
        break;
      }
    }
    // Extend backward from headV if still open
    advanced = true;
    while (advanced && tailV !== headV) {
      advanced = false;
      for (const eid of byVertex.get(headV) ?? []) {
        const prev = remaining.get(eid);
        if (!prev) continue;
        remaining.delete(eid);
        chain.unshift(prev);
        headV = prev.vertices[0] === headV ? prev.vertices[1] : prev.vertices[0];
        advanced = true;
        break;
      }
    }

    const closed = headV === tailV && chain.length >= 2;
    let totalLengthMM = 0;
    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    for (const e of chain) {
      totalLengthMM += e.lengthMM;
      if (e.minPullHeightMM < minH) minH = e.minPullHeightMM;
      if (e.maxPullHeightMM > maxH) maxH = e.maxPullHeightMM;
    }
    const stepHeightMM = Math.max(0, maxH - minH);
    loops.push({
      edgeIds: chain.map((e) => e.edgeId),
      closed,
      totalLengthMM,
      minPullHeightMM: minH,
      maxPullHeightMM: maxH,
      stepHeightMM,
      isPlanar: stepHeightMM <= planarityTolMM,
    });
  }

  return loops;
}

/**
 * Extract mold parting edges and chained parting loops from face mold-side assignments.
 * Handles both direct cavity/core boundaries and vertical shut-off walls by propagating
 * cavity/core ownership across vertical walls to locate the true silhouette boundary.
 */
export function extractPartingLines(
  brep: Brep,
  pullDirection: Point,
  options: MoldAnalysisOptions = {},
): PartingLineReport {
  return analyzeMoldDraftAndUndercuts(brep, pullDirection, options).parting;
}

/**
 * CATIA Mold Tooling / SolidWorks Mold Tools Draft Angle, BVH Ray-Occlusion Undercut,
 * and Core/Cavity Parting-Line Analysis for a B-rep solid along `pullDirection`.
 */
export function analyzeMoldDraftAndUndercuts(
  brep: Brep,
  pullDirection: Point,
  options: MoldAnalysisOptions = {},
): MoldDraftUndercutReport {
  const d = unitVec(pullDirection);
  const minDraftDeg = options.minDraftDeg ?? 1.0;
  const verticalTolDeg = options.verticalTolDeg ?? 0.25;
  const planarityTolMM = options.partingPlanarityTolMM ?? 0.1;
  const rayOffset = options.rayOffsetMM ?? 1e-3;

  const mesh = options.mesh ?? tessellateBrep(brep);
  const bvh = options.bvh ?? triangleBvh(mesh.positions, mesh.indices);
  const P = mesh.positions;
  const I = mesh.indices;

  const faceById = new Map(brep.faces.map((f) => [f.id, f]));
  const faceResults: MoldFaceAnalysis[] = [];
  const faceSideMap = new Map<string, MoldSide>();

  let totalAreaMM2 = 0;
  let cavityAreaMM2 = 0;
  let coreAreaMM2 = 0;
  let verticalAreaMM2 = 0;
  let undercutAreaMM2 = 0;
  let insufficientDraftAreaMM2 = 0;

  const dNeg: Point = [-d[0], -d[1], -d[2]];

  for (const mf of mesh.faces) {
    const face = faceById.get(mf.faceId);
    const triStart = Math.floor(mf.indexOffset / 3);
    const triCount = Math.floor(mf.indexCount / 3);

    let area = 0;
    let weightedDraft = 0;
    let minDraft = Number.POSITIVE_INFINITY;
    let maxDraft = Number.NEGATIVE_INFINITY;
    let faceUndercutArea = 0;
    let faceInsuffArea = 0;
    let posArea = 0;
    let negArea = 0;
    let vertArea = 0;

    for (let k = 0; k < triCount; k++) {
      const triIdx = triStart + k;
      const i0 = I[3 * triIdx] * 3;
      const i1 = I[3 * triIdx + 1] * 3;
      const i2 = I[3 * triIdx + 2] * 3;

      const ax = P[i0], ay = P[i0 + 1], az = P[i0 + 2];
      const bx = P[i1], by = P[i1 + 1], bz = P[i1 + 2];
      const cx = P[i2], cy = P[i2 + 1], cz = P[i2 + 2];

      const e1: Point = [bx - ax, by - ay, bz - az];
      const e2: Point = [cx - ax, cy - ay, cz - az];
      const cr = cross(e1, e2);
      const crLen = len(cr);
      if (!(crLen > 1e-14)) continue;

      const triArea = 0.5 * crLen;
      const n: Point = scale(cr, 1 / crLen);
      const nd = clamp(dot(n, d), -1, 1);
      const draftDeg = (Math.asin(nd) * 180) / Math.PI;

      area += triArea;
      weightedDraft += draftDeg * triArea;
      if (draftDeg < minDraft) minDraft = draftDeg;
      if (draftDeg > maxDraft) maxDraft = draftDeg;

      // BVH ray-occlusion undercut visibility test from triangle centroid offset along outward normal
      const ox = (ax + bx + cx) / 3 + n[0] * rayOffset;
      const oy = (ay + by + cy) / 3 + n[1] * rayOffset;
      const oz = (az + bz + cz) / 3 + n[2] * rayOffset;
      const origin: Point = [ox, oy, oz];

      let occluded = false;
      if (draftDeg > verticalTolDeg) {
        posArea += triArea;
        // Cavity-facing triangle: must clear to +infinity along +pullDir
        const hitPos = rayHit(bvh, origin, d, rayOffset, triIdx);
        if (Number.isFinite(hitPos)) occluded = true;
      } else if (draftDeg < -verticalTolDeg) {
        negArea += triArea;
        // Core-facing triangle: must clear to +infinity along -pullDir
        const hitNeg = rayHit(bvh, origin, dNeg, rayOffset, triIdx);
        if (Number.isFinite(hitNeg)) occluded = true;
      } else {
        vertArea += triArea;
        // Vertical wall: undercut only if occluded in BOTH +d and -d (trapped pocket/side slot)
        const hitPos = rayHit(bvh, origin, d, rayOffset, triIdx);
        const hitNeg = rayHit(bvh, origin, dNeg, rayOffset, triIdx);
        if (Number.isFinite(hitPos) && Number.isFinite(hitNeg)) occluded = true;
      }

      if (occluded) {
        faceUndercutArea += triArea;
      } else if (Math.abs(draftDeg) < minDraftDeg - 1e-6) {
        faceInsuffArea += triArea;
      }
    }

    if (!(area > 1e-12)) continue;
    const meanDraftDeg = weightedDraft / area;
    const hasSignificantStraddle = posArea > 0.05 * area && negArea > 0.05 * area;
    const isOccludedUndercut = faceUndercutArea > 0.05 * area;

    let draftClass: MoldFaceDraftClass;
    let moldSide: MoldSide;
    if (isOccludedUndercut) {
      draftClass = 'occluded-undercut';
      moldSide = 'undercut';
    } else if (hasSignificantStraddle) {
      draftClass = 'straddle-undercut';
      moldSide = 'undercut';
    } else if (vertArea > 0.9 * area || Math.abs(meanDraftDeg) <= verticalTolDeg) {
      draftClass = 'vertical-zero-draft';
      moldSide = 'vertical';
    } else if (meanDraftDeg > 0) {
      draftClass = minDraft < minDraftDeg - 1e-4 ? 'insufficient-draft' : 'positive-draft';
      moldSide = 'cavity';
    } else {
      draftClass = maxDraft > -minDraftDeg + 1e-4 ? 'insufficient-draft' : 'negative-draft';
      moldSide = 'core';
    }

    totalAreaMM2 += area;
    undercutAreaMM2 += faceUndercutArea;
    insufficientDraftAreaMM2 += faceInsuffArea;
    if (moldSide === 'cavity') cavityAreaMM2 += area;
    else if (moldSide === 'core') coreAreaMM2 += area;
    else if (moldSide === 'vertical') verticalAreaMM2 += area;

    faceSideMap.set(mf.faceId, moldSide);
    faceResults.push({
      faceId: mf.faceId,
      ...(face?.name ? { faceName: face.name } : {}),
      areaMM2: area,
      minDraftDeg: minDraft,
      maxDraftDeg: maxDraft,
      meanDraftDeg,
      undercutAreaMM2: faceUndercutArea,
      insufficientDraftAreaMM2: faceInsuffArea,
      draftClass,
      moldSide,
    });
  }

  // Connected undercut clusters (estimates side sliders / lifters needed)
  const adj = buildFaceAdjacency(brep);
  const undercutFaceIds = faceResults
    .filter((f) => f.moldSide === 'undercut')
    .map((f) => f.faceId);
  const undercutClusters = connectedComponents(undercutFaceIds, adj);

  // Extract parting edges:
  // First assign every non-undercut vertical wall to 'cavity' or 'core' based on its lower-pull-height
  // convention (standard shut-off at the base of straight walls => assign vertical walls to cavity so the
  // parting line sits cleanly on the core/vertical boundary, matching SolidWorks Parting Lines!).
  const effectiveSide = new Map<string, 'cavity' | 'core'>();
  for (const f of faceResults) {
    if (f.moldSide === 'cavity') effectiveSide.set(f.faceId, 'cavity');
    else if (f.moldSide === 'core') effectiveSide.set(f.faceId, 'core');
    else if (f.moldSide === 'vertical') effectiveSide.set(f.faceId, 'cavity');
    else effectiveSide.set(f.faceId, f.meanDraftDeg >= 0 ? 'cavity' : 'core');
  }

  const efMap = edgeFacesMap(brep);
  const partingEdges: PartingEdgeInfo[] = [];
  for (const e of brep.edges) {
    const pair = efMap.get(e.id);
    if (!pair) continue;
    const sA = effectiveSide.get(pair[0]);
    const sB = effectiveSide.get(pair[1]);
    if (!sA || !sB || sA === sB) continue;
    const m = edgePullMetrics(brep, e, mesh, d);
    partingEdges.push({
      edgeId: e.id,
      ...(e.name ? { edgeName: e.name } : {}),
      faceA: pair[0],
      faceB: pair[1],
      vertices: e.vertices,
      lengthMM: m.lengthMM,
      minPullHeightMM: m.minH,
      maxPullHeightMM: m.maxH,
    });
  }

  const loops = chainPartingEdges(partingEdges, planarityTolMM);
  const totalPartingLengthMM = partingEdges.reduce((acc, e) => acc + e.lengthMM, 0);
  const maxStepHeightMM = loops.reduce((acc, l) => Math.max(acc, l.stepHeightMM), 0);
  const allLoopsClosed = loops.length > 0 && loops.every((l) => l.closed);
  const isPlanarParting = loops.length > 0 && maxStepHeightMM <= planarityTolMM;

  return {
    pullDirection: d,
    minDraftDeg,
    totalAreaMM2,
    cavityAreaMM2,
    coreAreaMM2,
    verticalAreaMM2,
    undercutAreaMM2,
    insufficientDraftAreaMM2,
    faces: faceResults,
    undercutFaceIds,
    undercutClusters,
    straightPullMoldable: undercutAreaMM2 <= 1e-4 * Math.max(1, totalAreaMM2) && undercutFaceIds.length === 0,
    parting: {
      pullDirection: d,
      partingEdges,
      loops,
      totalPartingLengthMM,
      maxStepHeightMM,
      allLoopsClosed,
      isPlanarParting,
    },
  };
}

/**
 * Search candidate mold pull directions (canonical axes, planar face normals, and optional custom/Fibonacci axes)
 * to find the optimal parting direction minimizing geometric undercut area, slider count, insufficient-draft area,
 * and parting-line step height.
 */
export function findOptimalMoldPullDirection(
  brep: Brep,
  options: MoldAnalysisOptions & { readonly candidateDirections?: readonly Point[] } = {},
): MoldOptimalPullReport {
  const mesh = options.mesh ?? tessellateBrep(brep);
  const bvh = options.bvh ?? triangleBvh(mesh.positions, mesh.indices);

  const rawDirs: Point[] = options.candidateDirections
    ? [...options.candidateDirections]
    : [
        [0, 0, 1],
        [0, 1, 0],
        [1, 0, 0],
      ];

  // Add distinct planar face normals if using default candidate generation
  if (!options.candidateDirections) {
    for (const f of brep.faces) {
      if (f.analytic?.kind === 'plane') {
        rawDirs.push(f.analytic.normal);
      }
    }
  }

  // Deduplicate antipodal directions (+d and -d produce symmetric core/cavity molds)
  const uniqueDirs: Point[] = [];
  for (const dir of rawDirs) {
    if (len(dir) <= 1e-9) continue;
    const u = unitVec(dir);
    if (!uniqueDirs.some((existing) => Math.abs(dot(existing, u)) > 0.999)) {
      uniqueDirs.push(u);
    }
  }

  const candidates: MoldPullDirectionScore[] = uniqueDirs.map((direction) => {
    const report = analyzeMoldDraftAndUndercuts(brep, direction, { ...options, mesh, bvh });
    // Lexicographically weighted cost:
    // 1. Undercut area (dominant penalty: avoid side-actions/sliders!)
    // 2. Number of undercut clusters
    // 3. Insufficient-draft area
    // 4. Parting step height
    const score =
      report.undercutAreaMM2 * 1000 +
      report.undercutClusters.length * 500 +
      report.insufficientDraftAreaMM2 * 10 +
      report.parting.maxStepHeightMM * 2;
    return {
      direction,
      undercutAreaMM2: report.undercutAreaMM2,
      undercutClusterCount: report.undercutClusters.length,
      insufficientDraftAreaMM2: report.insufficientDraftAreaMM2,
      partingStepHeightMM: report.parting.maxStepHeightMM,
      score,
      report,
    };
  });

  candidates.sort((a, b) => a.score - b.score);
  return {
    best: candidates[0],
    candidates,
  };
}
