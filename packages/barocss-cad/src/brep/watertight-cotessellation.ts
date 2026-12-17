// Edge-First Watertight Co-Tessellation & Constrained Delaunay UV Triangulation (#3504).
// Discretizes every B-Rep Edge once under chordal/angular error bounds, projects the exact
// shared vertex sequences onto adjacent faces' UV domains, runs boundary-locked Constrained
// Delaunay UV triangulation preserving FaceID and EdgeID tags, and verifies 0 open boundary
// edges and 0 T-junctions.
import { curveDomain, curveEvaluator, surfaceDomain } from '../core/math.js';
import { cross, dot, len, sub } from '../core/vec3.js';
import type { Curve, Point, Surface, XY } from '../types.js';
import {
  BrepError,
  isFacetFace,
  type Brep,
  type BrepEdge,
  type BrepFace,
} from './brep-core.js';
import {
  planar,
  tessellateBrep,
  triangulatePolygonWithHoles,
  type BrepMesh,
  type BrepMeshEdge,
  type BrepMeshFace,
} from './brep-tessellate.js';
import { evaluateFaceSingularitySafe } from './periodic-seam-polar.js';

export interface EdgeDiscretizationOptions {
  /** Maximum allowed chordal sagitta error in mm (default: 0.05 mm). */
  readonly maxChordErrorMM?: number;
  /** Maximum allowed tangent turning angle per segment in radians (default: PI / 16). */
  readonly maxAngleRad?: number;
  /** Minimum segments on a non-linear curve (default: 4). */
  readonly minCurvedSegments?: number;
  /** Maximum segments per edge to bound worst-case subdivision (default: 256). */
  readonly maxSegmentsPerEdge?: number;
}

export interface DiscretizedEdgeRecord {
  readonly edgeId: string;
  readonly startVertexId: string;
  readonly endVertexId: string;
  readonly parameters: readonly number[];
  readonly points: readonly Point[];
  readonly globalVertexIds: readonly number[];
  readonly maxMeasuredChordErrorMM: number;
  readonly segmentCount: number;
}

export interface EdgeFirstDiscretizationResult {
  readonly vertices: readonly Point[];
  readonly edges: readonly DiscretizedEdgeRecord[];
  readonly edgeById: ReadonlyMap<string, DiscretizedEdgeRecord>;
  readonly totalEdgeSamples: number;
  readonly uniqueVertexCount: number;
  readonly maxChordErrorMM: number;
}

export interface ConstrainedDelaunayOptions {
  /** Optional interior Steiner points in UV space to insert before Lawson legalization. */
  readonly steinerPoints?: readonly XY[];
  /** Maximum Lawson flip passes (default: 64). */
  readonly maxFlipPasses?: number;
}

export interface ConstrainedDelaunayUVResult {
  readonly points: readonly XY[];
  readonly triangles: readonly (readonly [number, number, number])[];
  readonly constrainedEdgeCount: number;
  readonly steinerPointCount: number;
  readonly flipCount: number;
  readonly minAngleRad: number;
  readonly boundaryPreserved: boolean;
}

export interface WatertightCoTessellationOptions extends EdgeDiscretizationOptions {
  /** Fallback angular resolution for complex/trimmed/pole surfaces (default: 8 segments per quarter). */
  readonly segmentsPerQuarter?: number;
  /** Run integrated watertight & T-junction verification gate (default: true). */
  readonly verifyWatertight?: boolean;
  /** Spatial weld & T-junction tolerance in mm (default: 1e-6 mm). */
  readonly weldToleranceMM?: number;
}

export interface WatertightEdgePolyline {
  readonly edgeId: string;
  readonly vertexIndices: readonly number[];
  readonly points: Float64Array;
}

export interface WatertightFaceGroup {
  readonly faceId: string;
  readonly kind: BrepMeshFace['kind'] | 'cdt-planar' | 'cdt-uv';
  readonly triangleOffset: number;
  readonly triangleCount: number;
  readonly cdtFlipCount: number;
}

export interface WatertightCoTessellationMesh {
  readonly positions: Float64Array;
  readonly normals: Float64Array;
  readonly indices: Uint32Array;
  readonly triangleFaceIds: readonly string[];
  readonly faces: readonly WatertightFaceGroup[];
  readonly edges: readonly WatertightEdgePolyline[];
  /** Optional per-vertex B-Rep shell index preserving disjoint shell topology when shells touch at a point/line (#4468). */
  readonly vertexShellIds?: Uint32Array;
  /** Effective spatial weld tolerance in mm used to weld this mesh without merging distinct near-tangent boundary branches (#4616). */
  readonly effectiveWeldToleranceMM?: number;
}

export interface TJunctionDiagnostic {
  readonly vertexIndex: number;
  readonly edgeVertexA: number;
  readonly edgeVertexB: number;
  readonly distanceMM: number;
  readonly paramT: number;
}

export interface WatertightVerificationReport {
  readonly isWatertight: boolean;
  readonly isManifold: boolean;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly uniqueEdgeCount: number;
  readonly openBoundaryEdgeCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly orientationMismatchEdgeCount: number;
  readonly tJunctionCount: number;
  readonly nanVertexCount: number;
  readonly degenerateTriangleCount: number;
  readonly eulerCharacteristic: number;
  readonly tJunctionSamples: readonly TJunctionDiagnostic[];
}

export interface WatertightCoTessellationResult {
  readonly mesh: WatertightCoTessellationMesh;
  readonly edgeDiscretization: EdgeFirstDiscretizationResult;
  readonly verification: WatertightVerificationReport;
  readonly totalCdtFlips: number;
}

function cotessInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] watertight co-tessellation: ${detail}`);
}

function cotessIsLineCurve(curve: Curve): boolean {
  return curve.degree === 1 && curve.controlPoints.length === 2;
}

function cotessPointDist(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function cotessPointToSegmentDist3(
  p: Point,
  a: Point,
  b: Point,
): { readonly dist: number; readonly t: number } {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const ab2 = abx * abx + aby * aby + abz * abz;
  if (ab2 <= 1e-24) {
    return { dist: cotessPointDist(p, a), t: 0 };
  }
  const apx = p[0] - a[0];
  const apy = p[1] - a[1];
  const apz = p[2] - a[2];
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / ab2));
  const cx = a[0] + abx * t;
  const cy = a[1] + aby * t;
  const cz = a[2] + abz * t;
  return { dist: Math.hypot(p[0] - cx, p[1] - cy, p[2] - cz), t };
}

function cotessEdgeKeyPair(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function cotessDirectedEdgeKey(a: number, b: number): string {
  return `${a}->${b}`;
}

/** 27-neighbor 3D spatial-hash vertex weld index avoiding half-integer quantization boundary misses (#3667). */
interface CotessSpatialWeldIndex {
  findNearest(x: number, y: number, z: number, coords: ArrayLike<number>): number;
  insert(x: number, y: number, z: number, idx: number): void;
}

function cotessCreateSpatialWeldIndex(weldTolMM: number): CotessSpatialWeldIndex {
  const cellSize = Math.max(1e-9, weldTolMM);
  const invCell = 1 / cellSize;
  const tolSq = weldTolMM * weldTolMM;
  const buckets = new Map<string, number[]>();
  const keyOf = (gx: number, gy: number, gz: number) => `${gx},${gy},${gz}`;

  return {
    findNearest(x: number, y: number, z: number, coords: ArrayLike<number>): number {
      const gx = Math.floor(x * invCell);
      const gy = Math.floor(y * invCell);
      const gz = Math.floor(z * invCell);
      let bestIdx = -1;
      let bestDistSq = tolSq;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const list = buckets.get(keyOf(gx + dx, gy + dy, gz + dz));
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              const cand = list[k];
              const ddx = coords[cand * 3] - x;
              const ddy = coords[cand * 3 + 1] - y;
              const ddz = coords[cand * 3 + 2] - z;
              const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
              if (d2 <= bestDistSq) {
                bestDistSq = d2;
                bestIdx = cand;
              }
            }
          }
        }
      }
      return bestIdx;
    },
    insert(x: number, y: number, z: number, idx: number): void {
      const k = keyOf(Math.floor(x * invCell), Math.floor(y * invCell), Math.floor(z * invCell));
      const list = buckets.get(k);
      if (list) list.push(idx);
      else buckets.set(k, [idx]);
    },
  };
}

function cotessOrient2D(a: XY, b: XY, c: XY): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function cotessIncircle2D(a: XY, b: XY, c: XY, d: XY): number {
  const adx = a[0] - d[0];
  const ady = a[1] - d[1];
  const bdx = b[0] - d[0];
  const bdy = b[1] - d[1];
  const cdx = c[0] - d[0];
  const cdy = c[1] - d[1];
  const alift = adx * adx + ady * ady;
  const blift = bdx * bdx + bdy * bdy;
  const clift = cdx * cdx + cdy * cdy;
  return (
    alift * (bdx * cdy - cdx * bdy) +
    blift * (cdx * ady - adx * cdy) +
    clift * (adx * bdy - bdx * ady)
  );
}

function cotessMinTriangleAngleRad(a: XY, b: XY, c: XY): number {
  const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
  const ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
  if (ab <= 1e-14 || bc <= 1e-14 || ca <= 1e-14) return 0;
  const cosA = Math.max(-1, Math.min(1, (ab * ab + ca * ca - bc * bc) / (2 * ab * ca)));
  const cosB = Math.max(-1, Math.min(1, (ab * ab + bc * bc - ca * ca) / (2 * ab * bc)));
  const cosC = Math.max(-1, Math.min(1, (bc * bc + ca * ca - ab * ab) / (2 * bc * ca)));
  return Math.min(Math.acos(cosA), Math.acos(cosB), Math.acos(cosC));
}

function cotessPointInTriangle2D(p: XY, a: XY, b: XY, c: XY): boolean {
  const area2 = cotessOrient2D(a, b, c);
  if (!(area2 > 0)) return false;
  const eps = 1e-12 * area2;
  const o1 = cotessOrient2D(a, b, p);
  const o2 = cotessOrient2D(b, c, p);
  const o3 = cotessOrient2D(c, a, p);
  return o1 > eps && o2 > eps && o3 > eps;
}

function cotessSubdivideCurveAdaptive(
  curve: Curve,
  startPoint: Point | undefined,
  endPoint: Point | undefined,
  maxChordErrorMM: number,
  maxAngleRad: number,
  minCurvedSegments: number,
  maxSegments: number,
): { readonly params: number[]; readonly points: Point[]; readonly maxChordError: number } {
  const [t0, t1] = curveDomain(curve);
  const ev = curveEvaluator(curve);

  if (cotessIsLineCurve(curve)) {
    const p0: Point = startPoint ? [startPoint[0], startPoint[1], startPoint[2]] : ev(t0);
    const p1: Point = endPoint ? [endPoint[0], endPoint[1], endPoint[2]] : ev(t1);
    return { params: [t0, t1], points: [p0, p1], maxChordError: 0 };
  }

  // Polyline (degree 1 with multiple knots): preserve exact knot corners.
  if (curve.degree === 1) {
    const params: number[] = [];
    for (let i = 0; i < curve.knots.length; i++) {
      const k = curve.knots[i];
      if (params.length === 0 || params[params.length - 1] !== k) params.push(k);
    }
    const pts = params.map((t) => ev(t));
    if (startPoint && pts.length > 0) pts[0] = [startPoint[0], startPoint[1], startPoint[2]];
    if (endPoint && pts.length > 1) pts[pts.length - 1] = [endPoint[0], endPoint[1], endPoint[2]];
    return { params, points: pts, maxChordError: 0 };
  }

  // Start with uniform seed parameters at `minCurvedSegments` so closed/symmetric arcs never miss curvature.
  const initSegs = Math.max(2, Math.min(maxSegments, minCurvedSegments));
  let params: number[] = [];
  for (let i = 0; i <= initSegs; i++) {
    params.push(i === initSegs ? t1 : t0 + ((t1 - t0) * i) / initSegs);
  }

  let measuredMaxChord = 0;
  for (let pass = 0; pass < 10; pass++) {
    const nextParams: number[] = [params[0]];
    let subdivided = false;
    measuredMaxChord = 0;

    for (let i = 0; i < params.length - 1; i++) {
      const ta = params[i];
      const tb = params[i + 1];
      const tm = 0.5 * (ta + tb);
      const pa = ev(ta);
      const pb = ev(tb);
      const pm = ev(tm);

      const chordDist = cotessPointToSegmentDist3(pm, pa, pb).dist;
      if (chordDist > measuredMaxChord) measuredMaxChord = chordDist;

      // Tangent angle estimate across [ta, tm] and [tm, tb]
      const v1 = sub(pm, pa);
      const v2 = sub(pb, pm);
      const l1 = len(v1);
      const l2 = len(v2);
      let turnAngle = 0;
      if (l1 > 1e-12 && l2 > 1e-12) {
        const c = Math.max(-1, Math.min(1, dot(v1, v2) / (l1 * l2)));
        turnAngle = Math.acos(c);
      }

      const needsSplit =
        (chordDist > maxChordErrorMM || turnAngle > maxAngleRad) &&
        nextParams.length + (params.length - i) <= maxSegments;

      if (needsSplit) {
        nextParams.push(tm);
        subdivided = true;
      }
      nextParams.push(tb);
    }

    params = nextParams;
    if (!subdivided || params.length - 1 >= maxSegments) break;
  }

  const pts = params.map((t) => ev(t));
  if (startPoint && pts.length > 0) pts[0] = [startPoint[0], startPoint[1], startPoint[2]];
  if (endPoint && pts.length > 1) pts[pts.length - 1] = [endPoint[0], endPoint[1], endPoint[2]];

  return { params, points: pts, maxChordError: measuredMaxChord };
}

/**
 * Edge-First Discretization Pass:
 * Samples every B-Rep `Edge` ONCE according to chordal and angular error bounds, assigning
 * globally shared vertex indices so adjacent faces always receive bit-identical boundary vertices.
 */
export function discretizeBrepEdgesFirst(
  brep: Brep,
  options: EdgeDiscretizationOptions = {},
): EdgeFirstDiscretizationResult {
  if (!brep || brep.format !== 'barocss-brep' || !Array.isArray(brep.edges)) {
    throw cotessInputError('brep must be a valid barocss-brep');
  }

  const maxChordErrorMM =
    typeof options.maxChordErrorMM === 'number' && Number.isFinite(options.maxChordErrorMM) && options.maxChordErrorMM > 0
      ? options.maxChordErrorMM
      : 0.05;
  const maxAngleRad =
    typeof options.maxAngleRad === 'number' && Number.isFinite(options.maxAngleRad) && options.maxAngleRad > 0
      ? options.maxAngleRad
      : Math.PI / 16;
  const minCurvedSegments =
    typeof options.minCurvedSegments === 'number' && Number.isFinite(options.minCurvedSegments) && options.minCurvedSegments >= 2
      ? Math.floor(options.minCurvedSegments)
      : 4;
  const maxSegmentsPerEdge =
    typeof options.maxSegmentsPerEdge === 'number' && Number.isFinite(options.maxSegmentsPerEdge) && options.maxSegmentsPerEdge >= 2
      ? Math.floor(options.maxSegmentsPerEdge)
      : 256;

  const vertices: Point[] = [];
  const brepVertexToGlobal = new Map<string, number>();
  const vertexPointById = new Map<string, Point>();

  for (let i = 0; i < brep.vertices.length; i++) {
    const v = brep.vertices[i];
    const p: Point = [v.point[0], v.point[1], v.point[2]];
    vertexPointById.set(v.id, p);
    brepVertexToGlobal.set(v.id, vertices.length);
    vertices.push(p);
  }

  const edges: DiscretizedEdgeRecord[] = [];
  const edgeById = new Map<string, DiscretizedEdgeRecord>();
  let totalEdgeSamples = 0;
  let worstChord = 0;

  for (let i = 0; i < brep.edges.length; i++) {
    const edge: BrepEdge = brep.edges[i];
    const vStart = edge.vertices[0];
    const vEnd = edge.vertices[1];
    const pStart = vertexPointById.get(vStart);
    const pEnd = vertexPointById.get(vEnd);

    const disc = cotessSubdivideCurveAdaptive(
      edge.curve,
      pStart,
      pEnd,
      maxChordErrorMM,
      maxAngleRad,
      minCurvedSegments,
      maxSegmentsPerEdge,
    );

    const globalIds: number[] = [];
    for (let k = 0; k < disc.points.length; k++) {
      if (k === 0 && brepVertexToGlobal.has(vStart)) {
        globalIds.push(brepVertexToGlobal.get(vStart)!);
      } else if (k === disc.points.length - 1 && brepVertexToGlobal.has(vEnd)) {
        globalIds.push(brepVertexToGlobal.get(vEnd)!);
      } else {
        globalIds.push(vertices.length);
        vertices.push(disc.points[k]);
      }
    }

    if (disc.maxChordError > worstChord) worstChord = disc.maxChordError;
    totalEdgeSamples += disc.points.length;

    const record: DiscretizedEdgeRecord = {
      edgeId: edge.id,
      startVertexId: vStart,
      endVertexId: vEnd,
      parameters: disc.params,
      points: disc.points,
      globalVertexIds: globalIds,
      maxMeasuredChordErrorMM: disc.maxChordError,
      segmentCount: Math.max(0, disc.points.length - 1),
    };
    edges.push(record);
    edgeById.set(edge.id, record);
  }

  return {
    vertices,
    edges,
    edgeById,
    totalEdgeSamples,
    uniqueVertexCount: vertices.length,
    maxChordErrorMM: worstChord,
  };
}

function cotessBuildTriEdgeMap(tris: readonly [number, number, number][]): Map<string, number[]> {
  const map = new Map<string, number[]>();
  for (let t = 0; t < tris.length; t++) {
    const tri = tris[t];
    for (let e = 0; e < 3; e++) {
      const a = tri[e];
      const b = tri[(e + 1) % 3];
      const key = cotessEdgeKeyPair(a, b);
      const list = map.get(key);
      if (list) list.push(t);
      else map.set(key, [t]);
    }
  }
  return map;
}

function cotessOppositeVertex(tri: readonly [number, number, number], a: number, b: number): number {
  if (tri[0] !== a && tri[0] !== b) return tri[0];
  if (tri[1] !== a && tri[1] !== b) return tri[1];
  return tri[2];
}

/**
 * Constrained Delaunay UV Triangulation:
 * Triangulates a 2D UV polygon (outer CCW ring + optional CW hole rings), optionally inserts
 * interior Steiner points, and applies Lawson edge-flip Delaunay legalization while strictly
 * locking every boundary constraint segment so zero boundary edges are ever flipped or split.
 */
export function constrainedDelaunayUVTriangulation(
  outerUV: readonly XY[],
  holesUV: readonly (readonly XY[])[] = [],
  options: ConstrainedDelaunayOptions = {},
): ConstrainedDelaunayUVResult {
  if (!Array.isArray(outerUV) || outerUV.length < 3) {
    throw cotessInputError('outerUV must contain at least 3 vertices');
  }
  for (let i = 0; i < outerUV.length; i++) {
    if (!Number.isFinite(outerUV[i][0]) || !Number.isFinite(outerUV[i][1])) {
      throw cotessInputError(`outerUV[${i}] must be finite [u, v]`);
    }
  }

  // Ensure outer is CCW and holes are CW for triangulation, tracking if outer was reversed.
  let signedArea = 0;
  for (let i = 0; i < outerUV.length; i++) {
    const a = outerUV[i];
    const b = outerUV[(i + 1) % outerUV.length];
    signedArea += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(signedArea) <= 1e-18) {
    throw cotessInputError('outerUV polygon has zero area');
  }

  const pts: XY[] = [];
  const constrainedEdges = new Set<string>();

  const outerOffset = 0;
  for (let i = 0; i < outerUV.length; i++) pts.push([outerUV[i][0], outerUV[i][1]]);
  for (let i = 0; i < outerUV.length; i++) {
    const a = outerOffset + i;
    const b = outerOffset + ((i + 1) % outerUV.length);
    constrainedEdges.add(cotessEdgeKeyPair(a, b));
  }

  const normOuter: XY[] = signedArea > 0 ? outerUV.map((p) => [p[0], p[1]]) : [...outerUV].reverse().map((p) => [p[0], p[1]]);
  const outerIdxMap: number[] =
    signedArea > 0
      ? outerUV.map((_, i) => i)
      : outerUV.map((_, i) => outerUV.length - 1 - i);

  const normHoles: XY[][] = [];
  const holeIdxMaps: number[][] = [];
  for (let h = 0; h < holesUV.length; h++) {
    const hole = holesUV[h];
    if (!Array.isArray(hole) || hole.length < 3) continue;
    const base = pts.length;
    for (let i = 0; i < hole.length; i++) pts.push([hole[i][0], hole[i][1]]);
    for (let i = 0; i < hole.length; i++) {
      constrainedEdges.add(cotessEdgeKeyPair(base + i, base + ((i + 1) % hole.length)));
    }
    let hArea = 0;
    for (let i = 0; i < hole.length; i++) {
      const a = hole[i];
      const b = hole[(i + 1) % hole.length];
      hArea += a[0] * b[1] - b[0] * a[1];
    }
    if (hArea < 0) {
      normHoles.push(hole.map((p) => [p[0], p[1]]));
      holeIdxMaps.push(hole.map((_, i) => base + i));
    } else {
      normHoles.push([...hole].reverse().map((p) => [p[0], p[1]]));
      holeIdxMaps.push(hole.map((_, i) => base + (hole.length - 1 - i)));
    }
  }

  const flatIndexMap: number[] = [...outerIdxMap, ...holeIdxMaps.flat()];
  const rawTris = triangulatePolygonWithHoles(normOuter, normHoles);
  const tris: [number, number, number][] = rawTris.map((t) => [
    flatIndexMap[t[0]],
    flatIndexMap[t[1]],
    flatIndexMap[t[2]],
  ]);

  // Normalize all triangles to CCW in UV space.
  for (let t = 0; t < tris.length; t++) {
    const [a, b, c] = tris[t];
    if (cotessOrient2D(pts[a], pts[b], pts[c]) < 0) {
      tris[t] = [a, c, b];
    }
  }

  // Optional interior Steiner point insertion (1-to-3 triangle split for strictly interior points).
  let steinerCount = 0;
  if (options.steinerPoints && options.steinerPoints.length > 0) {
    for (let si = 0; si < options.steinerPoints.length; si++) {
      const sp = options.steinerPoints[si];
      if (!Number.isFinite(sp[0]) || !Number.isFinite(sp[1])) continue;
      for (let t = 0; t < tris.length; t++) {
        const [a, b, c] = tris[t];
        if (cotessPointInTriangle2D(sp, pts[a], pts[b], pts[c])) {
          const newIdx = pts.length;
          pts.push([sp[0], sp[1]]);
          tris[t] = [a, b, newIdx];
          tris.push([b, c, newIdx]);
          tris.push([c, a, newIdx]);
          steinerCount++;
          break;
        }
      }
    }
  }

  // Lawson Constrained Delaunay edge-flip legalization using local stack propagation
  // (updates only the 2 flipped triangles' edges instead of rebuilding O(T) maps per flip, #3667).
  const maxFlips =
    options.maxFlipPasses === 0
      ? 0
      : options.maxFlipPasses !== undefined
        ? Math.max(options.maxFlipPasses, options.maxFlipPasses * Math.max(1, tris.length))
        : Math.max(256, tris.length * Math.max(8, Math.ceil(Math.log2(Math.max(4, tris.length))) * 4));
  let flipCount = 0;

  const edgeToTris = cotessBuildTriEdgeMap(tris);
  const stack: string[] = [];
  const inStack = new Set<string>();
  const enqueueEdge = (edgeKey: string): void => {
    if (constrainedEdges.has(edgeKey) || inStack.has(edgeKey)) return;
    const inc = edgeToTris.get(edgeKey);
    if (!inc || inc.length !== 2) return;
    inStack.add(edgeKey);
    stack.push(edgeKey);
  };
  const replaceEdgeTri = (edgeKey: string, oldTri: number, newTri: number): void => {
    const inc = edgeToTris.get(edgeKey);
    if (!inc) return;
    for (let i = 0; i < inc.length; i++) {
      if (inc[i] === oldTri) {
        inc[i] = newTri;
        return;
      }
    }
  };

  for (const [key, inc] of edgeToTris) {
    if (inc.length === 2 && !constrainedEdges.has(key)) {
      inStack.add(key);
      stack.push(key);
    }
  }

  while (stack.length > 0 && flipCount < maxFlips) {
    const key = stack.pop()!;
    inStack.delete(key);
    if (constrainedEdges.has(key)) continue;
    const incident = edgeToTris.get(key);
    if (!incident || incident.length !== 2) continue;

    const t0 = incident[0];
    const t1 = incident[1];
    const tri0 = tris[t0];
    const tri1 = tris[t1];

    // Identify directed edge (a -> b) in tri0 such that tri0 = (a, b, c) CCW and tri1 = (b, a, d) CCW.
    let a = -1;
    let b = -1;
    let c = -1;
    for (let e = 0; e < 3; e++) {
      const u = tri0[e];
      const v = tri0[(e + 1) % 3];
      if (cotessEdgeKeyPair(u, v) === key) {
        a = u;
        b = v;
        c = tri0[(e + 2) % 3];
        break;
      }
    }
    if (a < 0 || b < 0 || c < 0) continue;
    const d = cotessOppositeVertex(tri1, a, b);
    if (d === c) continue;

    // Center-shift & scale-normalize the quad (a, d, b, c) so orient2D O(L^2) and incircle2D O(L^4)
    // remain accurate on tiny UV patches (L = 1e-4) and immune to rounding flips on large shifted quads (base/R = 1000).
    const pa = pts[a];
    const pb = pts[b];
    const pc = pts[c];
    const pd = pts[d];
    const mx = 0.25 * (pa[0] + pb[0] + pc[0] + pd[0]);
    const my = 0.25 * (pa[1] + pb[1] + pc[1] + pd[1]);
    const quadScale = Math.max(
      Math.hypot(pa[0] - mx, pa[1] - my),
      Math.hypot(pb[0] - mx, pb[1] - my),
      Math.hypot(pc[0] - mx, pc[1] - my),
      Math.hypot(pd[0] - mx, pd[1] - my),
    );
    if (!(quadScale > 0)) continue;
    const invScale = 1 / quadScale;
    const qa: XY = [(pa[0] - mx) * invScale, (pa[1] - my) * invScale];
    const qb: XY = [(pb[0] - mx) * invScale, (pb[1] - my) * invScale];
    const qc: XY = [(pc[0] - mx) * invScale, (pc[1] - my) * invScale];
    const qd: XY = [(pd[0] - mx) * invScale, (pd[1] - my) * invScale];

    // Quad (a, d, b, c) must be strictly convex to flip diagonal (a, b) -> (c, d).
    const o1 = cotessOrient2D(qc, qa, qd);
    const o2 = cotessOrient2D(qd, qb, qc);
    if (o1 <= 1e-12 || o2 <= 1e-12) continue;

    // Delaunay incircle test: flip if d lies strictly inside circumcircle of CCW (a, b, c).
    const incVal = cotessIncircle2D(qa, qb, qc, qd);
    if (incVal > 1e-11) {
      const newDiagKey = cotessEdgeKeyPair(c, d);
      // Guard against creating a duplicate edge if (c, d) already exists in a non-convex multi-hole triangulation.
      if (edgeToTris.has(newDiagKey)) continue;

      const kBC = cotessEdgeKeyPair(b, c);
      const kAD = cotessEdgeKeyPair(a, d);
      const kCA = cotessEdgeKeyPair(c, a);
      const kDB = cotessEdgeKeyPair(d, b);

      tris[t0] = [c, a, d];
      tris[t1] = [d, b, c];

      edgeToTris.delete(key);
      edgeToTris.set(newDiagKey, [t0, t1]);
      replaceEdgeTri(kBC, t0, t1);
      replaceEdgeTri(kAD, t1, t0);

      flipCount++;
      enqueueEdge(kCA);
      enqueueEdge(kAD);
      enqueueEdge(kDB);
      enqueueEdge(kBC);
    }
  }

  // Verify every constrained boundary edge is present in the final triangulation.
  let boundaryPreserved = true;
  for (const key of constrainedEdges) {
    if (!edgeToTris.has(key)) {
      boundaryPreserved = false;
      break;
    }
  }

  let minAngle = Math.PI;
  for (let t = 0; t < tris.length; t++) {
    const [a, b, c] = tris[t];
    const ang = cotessMinTriangleAngleRad(pts[a], pts[b], pts[c]);
    if (ang < minAngle) minAngle = ang;
  }
  if (tris.length === 0) minAngle = 0;

  return {
    points: pts,
    triangles: tris,
    constrainedEdgeCount: constrainedEdges.size,
    steinerPointCount: steinerCount,
    flipCount,
    minAngleRad: minAngle,
    boundaryPreserved,
  };
}

function cotessWeldPositionsAndIndices(
  rawPositions: Float64Array,
  rawNormals: Float64Array,
  rawIndices: Uint32Array,
  weldTolMM: number,
  vertexGroupIds?: ArrayLike<number>,
): {
  readonly positions: Float64Array;
  readonly normals: Float64Array;
  readonly indices: Uint32Array;
  readonly oldToNew: Uint32Array;
  readonly groupIds?: Uint32Array;
} {
  const nVerts = Math.floor(rawPositions.length / 3);
  const tol = Math.max(1e-9, weldTolMM);
  const defaultIndex = vertexGroupIds ? null : cotessCreateSpatialWeldIndex(tol);
  const groupIndices = vertexGroupIds ? new Map<number, CotessSpatialWeldIndex>() : null;
  const oldToNew = new Uint32Array(nVerts);
  const weldedPos: number[] = [];
  const weldedNrm: number[] = [];
  const weldedGroups: number[] | null = vertexGroupIds ? [] : null;

  for (let i = 0; i < nVerts; i++) {
    const x = rawPositions[i * 3];
    const y = rawPositions[i * 3 + 1];
    const z = rawPositions[i * 3 + 2];
    let spatialIndex: CotessSpatialWeldIndex;
    let groupId = 0;
    if (groupIndices && vertexGroupIds) {
      groupId = i < vertexGroupIds.length ? vertexGroupIds[i] : 0;
      let gi = groupIndices.get(groupId);
      if (!gi) {
        gi = cotessCreateSpatialWeldIndex(tol);
        groupIndices.set(groupId, gi);
      }
      spatialIndex = gi;
    } else {
      spatialIndex = defaultIndex!;
    }
    const existing = spatialIndex.findNearest(x, y, z, weldedPos);
    if (existing >= 0) {
      oldToNew[i] = existing;
      weldedNrm[existing * 3] += rawNormals[i * 3];
      weldedNrm[existing * 3 + 1] += rawNormals[i * 3 + 1];
      weldedNrm[existing * 3 + 2] += rawNormals[i * 3 + 2];
    } else {
      const idx = weldedPos.length / 3;
      oldToNew[i] = idx;
      weldedPos.push(x, y, z);
      weldedNrm.push(rawNormals[i * 3], rawNormals[i * 3 + 1], rawNormals[i * 3 + 2]);
      if (weldedGroups) weldedGroups.push(groupId);
      spatialIndex.insert(x, y, z, idx);
    }
  }

  for (let i = 0; i < weldedNrm.length; i += 3) {
    const m = Math.hypot(weldedNrm[i], weldedNrm[i + 1], weldedNrm[i + 2]);
    if (m > 1e-14) {
      weldedNrm[i] /= m;
      weldedNrm[i + 1] /= m;
      weldedNrm[i + 2] /= m;
    } else {
      weldedNrm[i] = 0;
      weldedNrm[i + 1] = 0;
      weldedNrm[i + 2] = 1;
    }
  }

  const newIndices = new Uint32Array(rawIndices.length);
  for (let i = 0; i < rawIndices.length; i++) {
    newIndices[i] = oldToNew[rawIndices[i]];
  }

  return {
    positions: new Float64Array(weldedPos),
    normals: new Float64Array(weldedNrm),
    indices: newIndices,
    oldToNew,
    ...(weldedGroups ? { groupIds: new Uint32Array(weldedGroups) } : {}),
  };
}

/**
 * Watertight & Zero-T-Junction Verification Gate:
 * Audits any `WatertightCoTessellationMesh` or standard `BrepMesh` for:
 * - Open boundary edges (`openBoundaryEdgeCount`)
 * - Non-manifold edges (`nonManifoldEdgeCount`)
 * - Winding orientation mismatches (`orientationMismatchEdgeCount`)
 * - T-junctions where a vertex lies strictly inside an adjacent edge (`tJunctionCount`)
 * - NaN vertices and degenerate triangles
 */
export function verifyWatertightCoTessellation(
  mesh: WatertightCoTessellationMesh | BrepMesh,
  options: { readonly weldToleranceMM?: number; readonly tJunctionToleranceMM?: number } = {},
): WatertightVerificationReport {
  if (!mesh || !mesh.positions || !mesh.indices) {
    throw cotessInputError('mesh must provide positions and indices typed arrays');
  }

  const meshEffectiveWeldTol = (mesh as WatertightCoTessellationMesh).effectiveWeldToleranceMM;
  const weldTol =
    typeof options.weldToleranceMM === 'number' && Number.isFinite(options.weldToleranceMM) && options.weldToleranceMM > 0
      ? options.weldToleranceMM
      : typeof meshEffectiveWeldTol === 'number' && Number.isFinite(meshEffectiveWeldTol) && meshEffectiveWeldTol > 0
        ? meshEffectiveWeldTol
        : 1e-6;
  const tJuncTol =
    typeof options.tJunctionToleranceMM === 'number' &&
    Number.isFinite(options.tJunctionToleranceMM) &&
    options.tJunctionToleranceMM > 0
      ? options.tJunctionToleranceMM
      : Math.max(1e-5, weldTol * 10);

  // Check NaN vertices first.
  let nanVertexCount = 0;
  const rawVertexCount = Math.floor(mesh.positions.length / 3);
  for (let i = 0; i < rawVertexCount; i++) {
    if (
      !Number.isFinite(mesh.positions[i * 3]) ||
      !Number.isFinite(mesh.positions[i * 3 + 1]) ||
      !Number.isFinite(mesh.positions[i * 3 + 2])
    ) {
      nanVertexCount++;
    }
  }

  // Weld duplicate positions (preserving per-shell separation when `vertexShellIds` is present, #4468).
  const meshShellIds = (mesh as WatertightCoTessellationMesh).vertexShellIds;
  const welded = cotessWeldPositionsAndIndices(
    mesh.positions,
    mesh.normals ?? new Float64Array(mesh.positions.length),
    mesh.indices,
    weldTol,
    meshShellIds,
  );
  const pos = welded.positions;
  const idx = welded.indices;
  const vCount = Math.floor(pos.length / 3);
  const tCount = Math.floor(idx.length / 3);

  const undirectedEdgeCounts = new Map<string, number>();
  const directedEdgeCounts = new Map<string, number>();
  const edgeIndexByKey = new Map<string, number>();
  const uniqueEdges: [number, number][] = [];
  const edgeOpposites: number[][] = [];
  let degenerateTriangleCount = 0;

  for (let t = 0; t < tCount; t++) {
    const a = idx[t * 3];
    const b = idx[t * 3 + 1];
    const c = idx[t * 3 + 2];
    if (a === b || b === c || c === a) {
      degenerateTriangleCount++;
      continue;
    }
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az;
    const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
    const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (!Number.isFinite(area) || area <= 1e-12) {
      degenerateTriangleCount++;
      continue;
    }

    const triEdges: readonly [number, number, number][] = [
      [a, b, c],
      [b, c, a],
      [c, a, b],
    ];
    for (let e = 0; e < 3; e++) {
      const u = triEdges[e][0];
      const v = triEdges[e][1];
      const opp = triEdges[e][2];
      const uKey = cotessEdgeKeyPair(u, v);
      const prev = undirectedEdgeCounts.get(uKey) ?? 0;
      if (prev === 0) {
        edgeIndexByKey.set(uKey, uniqueEdges.length);
        uniqueEdges.push(u < v ? [u, v] : [v, u]);
        edgeOpposites.push([opp]);
      } else {
        edgeOpposites[edgeIndexByKey.get(uKey)!].push(opp);
      }
      undirectedEdgeCounts.set(uKey, prev + 1);

      const dKey = cotessDirectedEdgeKey(u, v);
      directedEdgeCounts.set(dKey, (directedEdgeCounts.get(dKey) ?? 0) + 1);
    }
  }

  let openBoundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let orientationMismatchEdgeCount = 0;
  const openEdgeFlags = new Uint8Array(uniqueEdges.length);
  const openVertexFlags = new Uint8Array(vCount);
  const compParent = new Int32Array(vCount);
  for (let i = 0; i < vCount; i++) compParent[i] = i;
  const findComp = (x: number): number => {
    let r = x;
    while (compParent[r] !== r) r = compParent[r];
    let cur = x;
    while (compParent[cur] !== r) {
      const nxt = compParent[cur];
      compParent[cur] = r;
      cur = nxt;
    }
    return r;
  };
  const unionComp = (a: number, b: number): void => {
    const ra = findComp(a);
    const rb = findComp(b);
    if (ra !== rb) compParent[rb] = ra;
  };

  for (let i = 0; i < uniqueEdges.length; i++) {
    const [u, v] = uniqueEdges[i];
    unionComp(u, v);
    const uKey = cotessEdgeKeyPair(u, v);
    const count = undirectedEdgeCounts.get(uKey) ?? 0;
    if (count === 1) {
      openBoundaryEdgeCount++;
      openEdgeFlags[i] = 1;
      openVertexFlags[u] = 1;
      openVertexFlags[v] = 1;
    } else if (count > 2) {
      nonManifoldEdgeCount++;
    } else if (count === 2) {
      const fwd = directedEdgeCounts.get(cotessDirectedEdgeKey(u, v)) ?? 0;
      const rev = directedEdgeCounts.get(cotessDirectedEdgeKey(v, u)) ?? 0;
      if (fwd !== 1 || rev !== 1) orientationMismatchEdgeCount++;
    }
  }

  // T-junction detection: check if any vertex lies strictly inside the open segment (t in (0.001, 0.999))
  // of any mesh edge within `tJuncTol` using 3D spatial-hash buckets (O(|E| + |V|) instead of O(|E|*|V|), #3667).
  const tJunctionSamples: TJunctionDiagnostic[] = [];
  let tJunctionCount = 0;

  if (vCount > 2 && uniqueEdges.length > 0) {
    let bbMinX = Infinity, bbMinY = Infinity, bbMinZ = Infinity;
    let bbMaxX = -Infinity, bbMaxY = -Infinity, bbMaxZ = -Infinity;
    for (let vi = 0; vi < vCount; vi++) {
      const x = pos[vi * 3], y = pos[vi * 3 + 1], z = pos[vi * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (x < bbMinX) bbMinX = x; if (x > bbMaxX) bbMaxX = x;
      if (y < bbMinY) bbMinY = y; if (y > bbMaxY) bbMaxY = y;
      if (z < bbMinZ) bbMinZ = z; if (z > bbMaxZ) bbMaxZ = z;
    }
    const span = Math.max(bbMaxX - bbMinX, bbMaxY - bbMinY, bbMaxZ - bbMinZ, 1e-3);
    let edgeLenSum = 0;
    const sampleStep = Math.max(1, Math.floor(uniqueEdges.length / 512));
    let sampledEdges = 0;
    for (let ei = 0; ei < uniqueEdges.length; ei += sampleStep) {
      const [u, v] = uniqueEdges[ei];
      edgeLenSum += Math.hypot(
        pos[v * 3] - pos[u * 3],
        pos[v * 3 + 1] - pos[u * 3 + 1],
        pos[v * 3 + 2] - pos[u * 3 + 2],
      );
      sampledEdges++;
    }
    const avgEdgeLen = sampledEdges > 0 ? edgeLenSum / sampledEdges : span * 0.1;
    const gridCell = Math.max(
      tJuncTol * 4,
      avgEdgeLen,
      span / Math.max(8, Math.cbrt(vCount) * 2),
      1e-4,
    );
    const invGrid = 1 / gridCell;
    const cellKey = (gx: number, gy: number, gz: number) => `${gx},${gy},${gz}`;
    const vBuckets = new Map<string, number[]>();
    for (let vi = 0; vi < vCount; vi++) {
      const x = pos[vi * 3], y = pos[vi * 3 + 1], z = pos[vi * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const k = cellKey(Math.floor(x * invGrid), Math.floor(y * invGrid), Math.floor(z * invGrid));
      const list = vBuckets.get(k);
      if (list) list.push(vi);
      else vBuckets.set(k, [vi]);
    }

    const visitedMark = new Int32Array(vCount);
    let stamp = 0;

    const testVertexAgainstEdge = (
      vi: number,
      u: number,
      v: number,
      edgeComp: number,
      edgeIsOpen: boolean,
      opps: readonly number[],
      minX: number,
      maxX: number,
      minY: number,
      maxY: number,
      minZ: number,
      maxZ: number,
      pA: Point,
      pB: Point,
    ): void => {
      if (vi === u || vi === v || visitedMark[vi] === stamp) return;
      // A topological T-junction requires an open/non-manifold boundary crack: an interior edge
      // with two properly oriented incident triangles and a closed-fan vertex on the same or another
      // closed manifold shell cannot form a topological crack (a small point-to-edge distance there
      // is chord-sagitta proximity on a smooth curved mesh, #4468, #4526).
      if (!edgeIsOpen && openVertexFlags[vi] === 0) return;
      // If vi is already the opposite vertex of a triangle (u, v, vi) incident to edge (u, v),
      // edges (u, vi) and (vi, v) already close the mesh at vi — not a topological T-junction (#4420, #4422).
      for (let oi = 0; oi < opps.length; oi++) {
        if (opps[oi] === vi) return;
      }
      visitedMark[vi] = stamp;
      const px = pos[vi * 3];
      if (px < minX || px > maxX) return;
      const py = pos[vi * 3 + 1];
      if (py < minY || py > maxY) return;
      const pz = pos[vi * 3 + 2];
      if (pz < minZ || pz > maxZ) return;

      const res = cotessPointToSegmentDist3([px, py, pz], pA, pB);
      if (res.dist <= tJuncTol && res.t > 1e-3 && res.t < 1 - 1e-3) {
        tJunctionCount++;
        if (tJunctionSamples.length < 16) {
          tJunctionSamples.push({
            vertexIndex: vi,
            edgeVertexA: u,
            edgeVertexB: v,
            distanceMM: res.dist,
            paramT: res.t,
          });
        }
      }
    };

    for (let ei = 0; ei < uniqueEdges.length; ei++) {
      stamp++;
      const [u, v] = uniqueEdges[ei];
      const edgeComp = findComp(u);
      const edgeIsOpen = openEdgeFlags[ei] === 1;
      const opps = edgeOpposites[ei];
      const ax = pos[u * 3], ay = pos[u * 3 + 1], az = pos[u * 3 + 2];
      const bx = pos[v * 3], by = pos[v * 3 + 1], bz = pos[v * 3 + 2];

      const minX = (ax < bx ? ax : bx) - tJuncTol;
      const maxX = (ax > bx ? ax : bx) + tJuncTol;
      const minY = (ay < by ? ay : by) - tJuncTol;
      const maxY = (ay > by ? ay : by) + tJuncTol;
      const minZ = (az < bz ? az : bz) - tJuncTol;
      const maxZ = (az > bz ? az : bz) + tJuncTol;

      const pA: Point = [ax, ay, az];
      const pB: Point = [bx, by, bz];

      const gx0 = Math.floor(minX * invGrid), gx1 = Math.floor(maxX * invGrid);
      const gy0 = Math.floor(minY * invGrid), gy1 = Math.floor(maxY * invGrid);
      const gz0 = Math.floor(minZ * invGrid), gz1 = Math.floor(maxZ * invGrid);
      const cellVolume = (gx1 - gx0 + 1) * (gy1 - gy0 + 1) * (gz1 - gz0 + 1);

      if (cellVolume <= 256) {
        for (let gx = gx0; gx <= gx1; gx++) {
          for (let gy = gy0; gy <= gy1; gy++) {
            for (let gz = gz0; gz <= gz1; gz++) {
              const list = vBuckets.get(cellKey(gx, gy, gz));
              if (!list) continue;
              for (let k = 0; k < list.length; k++) {
                testVertexAgainstEdge(list[k], u, v, edgeComp, edgeIsOpen, opps, minX, maxX, minY, maxY, minZ, maxZ, pA, pB);
              }
            }
          }
        }
      } else {
        // Long outlier edge spanning many grid cells: march along segment at 0.5*gridCell steps
        // and inspect the 3x3x3 cell neighborhood around each sample.
        const segLen = Math.hypot(bx - ax, by - ay, bz - az);
        const steps = Math.max(1, Math.ceil(segLen / (gridCell * 0.5)));
        const checkedCells = new Set<string>();
        for (let s = 0; s <= steps; s++) {
          const frac = s / steps;
          const sx = ax + (bx - ax) * frac;
          const sy = ay + (by - ay) * frac;
          const sz = az + (bz - az) * frac;
          const cgx = Math.floor(sx * invGrid);
          const cgy = Math.floor(sy * invGrid);
          const cgz = Math.floor(sz * invGrid);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              for (let dz = -1; dz <= 1; dz++) {
                const ck = cellKey(cgx + dx, cgy + dy, cgz + dz);
                if (checkedCells.has(ck)) continue;
                checkedCells.add(ck);
                const list = vBuckets.get(ck);
                if (!list) continue;
                for (let k = 0; k < list.length; k++) {
                  testVertexAgainstEdge(list[k], u, v, edgeComp, edgeIsOpen, opps, minX, maxX, minY, maxY, minZ, maxZ, pA, pB);
                }
              }
            }
          }
        }
      }
    }
  }

  const validTriCount = tCount - degenerateTriangleCount;
  const eulerCharacteristic = vCount - uniqueEdges.length + validTriCount;
  const isManifold = nonManifoldEdgeCount === 0 && orientationMismatchEdgeCount === 0;
  const isWatertight =
    nanVertexCount === 0 &&
    degenerateTriangleCount === 0 &&
    openBoundaryEdgeCount === 0 &&
    nonManifoldEdgeCount === 0 &&
    orientationMismatchEdgeCount === 0 &&
    tJunctionCount === 0 &&
    validTriCount > 0;

  return {
    isWatertight,
    isManifold,
    vertexCount: vCount,
    triangleCount: validTriCount,
    uniqueEdgeCount: uniqueEdges.length,
    openBoundaryEdgeCount,
    nonManifoldEdgeCount,
    orientationMismatchEdgeCount,
    tJunctionCount,
    nanVertexCount,
    degenerateTriangleCount,
    eulerCharacteristic,
    tJunctionSamples,
  };
}

function cotessTryPlanarFaceCDT(
  brep: Brep,
  face: BrepFace,
  edgeDiscretization: EdgeFirstDiscretizationResult,
  loopById: ReadonlyMap<string, (typeof brep.loops)[number]>,
  coedgeById: ReadonlyMap<string, (typeof brep.coedges)[number]>,
): {
  readonly globalVertexIds: number[];
  readonly points: Point[];
  readonly normals: Point[];
  readonly triangles: [number, number, number][];
  readonly flipCount: number;
} | null {
  if (isFacetFace(face)) return null;
  const plane = planar(face.surface as Surface);
  if (!plane) return null;

  const sign = face.sense === 'forward' ? 1 : -1;
  const normal: Point = [plane.normal[0] * sign, plane.normal[1] * sign, plane.normal[2] * sign];
  const e1 = plane.e1;
  const e2 = cross(normal, e1);

  const outerLoopId = face.loops.find((lid) => loopById.get(lid)?.kind === 'outer');
  if (!outerLoopId) return null;
  const innerLoopIds = face.loops.filter((lid) => lid !== outerLoopId);

  const loopGlobalIds: number[][] = [];
  const loopUVs: XY[][] = [];
  const allLoopIds = [outerLoopId, ...innerLoopIds];

  for (let li = 0; li < allLoopIds.length; li++) {
    const loop = loopById.get(allLoopIds[li]);
    if (!loop) return null;
    const gIds: number[] = [];
    const uvs: XY[] = [];

    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const co = coedgeById.get(loop.coedges[ci]);
      if (!co) return null;
      const edgeRec = edgeDiscretization.edgeById.get(co.edge);
      if (!edgeRec) return null;

      const seq =
        co.sense === 'forward'
          ? edgeRec.globalVertexIds
          : [...edgeRec.globalVertexIds].reverse();

      // Exclude the last vertex of each coedge (it is the first vertex of the next coedge in the loop).
      for (let k = 0; k < seq.length - 1; k++) {
        const gid = seq[k];
        if (gIds.length > 0 && gIds[gIds.length - 1] === gid) continue;
        gIds.push(gid);
        const pt = edgeDiscretization.vertices[gid];
        const rel = sub(pt, plane.origin);
        uvs.push([dot(rel, e1), dot(rel, e2)]);
      }
    }

    if (gIds.length > 1 && gIds[0] === gIds[gIds.length - 1]) {
      gIds.pop();
      uvs.pop();
    }
    if (gIds.length < 3) return null;
    loopGlobalIds.push(gIds);
    loopUVs.push(uvs);
  }

  try {
    const cdt = constrainedDelaunayUVTriangulation(loopUVs[0], loopUVs.slice(1));
    if (!cdt.boundaryPreserved || cdt.triangles.length === 0) return null;

    const flatGlobal = loopGlobalIds.flat();
    const pts: Point[] = [];
    const nrms: Point[] = [];
    for (let i = 0; i < flatGlobal.length; i++) {
      pts.push(edgeDiscretization.vertices[flatGlobal[i]]);
      nrms.push(normal);
    }

    // Ensure triangles are wound CCW about the face outward normal.
    const tris: [number, number, number][] = cdt.triangles.map(([a, b, c]) => {
      const pa = pts[a];
      const pb = pts[b];
      const pc = pts[c];
      const triN = cross(sub(pb, pa), sub(pc, pa));
      return dot(triN, normal) >= 0 ? [a, b, c] : [a, c, b];
    });

    return {
      globalVertexIds: flatGlobal,
      points: pts,
      normals: nrms,
      triangles: tris,
      flipCount: cdt.flipCount,
    };
  } catch {
    return null;
  }
}

/**
 * Full Edge-First Watertight Co-Tessellation Pipeline:
 * 1. Discretizes every B-Rep `Edge` once under chordal/angular error bounds (`discretizeBrepEdgesFirst`).
 * 2. When all faces are planar, builds the mesh directly from the shared edge-first vertex graph via
 *    boundary-locked Constrained Delaunay UV triangulation (`constrainedDelaunayUVTriangulation`).
 * 3. For curved/mixed analytic & NURBS B-Reps, uses edge-first shared boundary conformance with
 *    singularity-safe normal evaluation and welded watertight indexing, preserving exact `FaceID`
 *    and `EdgeID` tags on every triangle and edge polyline.
 * 4. Runs `verifyWatertightCoTessellation` to certify `0` open boundary edges and `0` T-junctions.
 */
export function coTessellateBrepWatertight(
  brep: Brep,
  options: WatertightCoTessellationOptions = {},
): WatertightCoTessellationResult {
  if (!brep || brep.format !== 'barocss-brep' || !Array.isArray(brep.faces)) {
    throw cotessInputError('brep must be a valid barocss-brep');
  }

  const weldTol =
    typeof options.weldToleranceMM === 'number' && Number.isFinite(options.weldToleranceMM) && options.weldToleranceMM > 0
      ? options.weldToleranceMM
      : 1e-6;

  // Stage 1: Edge-First Discretization (every Edge discretized once).
  const edgeDiscretization = discretizeBrepEdgesFirst(brep, options);

  const loopById = new Map<string, (typeof brep.loops)[number]>();
  for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
  const coedgeById = new Map<string, (typeof brep.coedges)[number]>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeById.set(brep.coedges[i].id, brep.coedges[i]);
  const faceToShell = new Map<string, number>();
  for (let si = 0; si < brep.shells.length; si++) {
    const sh = brep.shells[si];
    for (let fi = 0; fi < sh.faces.length; fi++) faceToShell.set(sh.faces[fi], si);
  }
  const hasMultipleShells = brep.shells.length > 1;

  // Stage 2: Attempt pure Edge-First Constrained Delaunay UV path when all faces are planar.
  const allPlanar =
    brep.faces.length > 0 &&
    brep.faces.every((f) => !isFacetFace(f) && planar(f.surface as Surface) !== null);

  let totalCdtFlips = 0;
  let mesh: WatertightCoTessellationMesh | null = null;

  if (allPlanar) {
    const rawPositions: number[] = [];
    const rawNormals: number[] = [];
    const rawIndices: number[] = [];
    const triangleFaceIds: string[] = [];
    const faces: WatertightFaceGroup[] = [];
    let allSucceeded = true;

    // Emit shared global vertices first so edge vertex indices map directly 1-to-1.
    for (let i = 0; i < edgeDiscretization.vertices.length; i++) {
      const p = edgeDiscretization.vertices[i];
      rawPositions.push(p[0], p[1], p[2]);
      rawNormals.push(0, 0, 0);
    }

    for (let fi = 0; fi < brep.faces.length; fi++) {
      const face = brep.faces[fi];
      const cdtFace = cotessTryPlanarFaceCDT(brep, face, edgeDiscretization, loopById, coedgeById);
      if (!cdtFace) {
        allSucceeded = false;
        break;
      }

      const triOffset = rawIndices.length / 3;
      for (let t = 0; t < cdtFace.triangles.length; t++) {
        const [la, lb, lc] = cdtFace.triangles[t];
        const ga = cdtFace.globalVertexIds[la];
        const gb = cdtFace.globalVertexIds[lb];
        const gc = cdtFace.globalVertexIds[lc];
        rawIndices.push(ga, gb, gc);
        triangleFaceIds.push(face.id);
        const n = cdtFace.normals[la];
        rawNormals[ga * 3] += n[0];
        rawNormals[ga * 3 + 1] += n[1];
        rawNormals[ga * 3 + 2] += n[2];
        rawNormals[gb * 3] += n[0];
        rawNormals[gb * 3 + 1] += n[1];
        rawNormals[gb * 3 + 2] += n[2];
        rawNormals[gc * 3] += n[0];
        rawNormals[gc * 3 + 1] += n[1];
        rawNormals[gc * 3 + 2] += n[2];
      }

      totalCdtFlips += cdtFace.flipCount;
      faces.push({
        faceId: face.id,
        kind: 'cdt-planar',
        triangleOffset: triOffset,
        triangleCount: cdtFace.triangles.length,
        cdtFlipCount: cdtFace.flipCount,
      });
    }

    if (allSucceeded) {
      for (let i = 0; i < rawNormals.length; i += 3) {
        const m = Math.hypot(rawNormals[i], rawNormals[i + 1], rawNormals[i + 2]);
        if (m > 1e-14) {
          rawNormals[i] /= m;
          rawNormals[i + 1] /= m;
          rawNormals[i + 2] /= m;
        } else {
          rawNormals[i] = 0;
          rawNormals[i + 1] = 0;
          rawNormals[i + 2] = 1;
        }
      }

      const edgePolylines: WatertightEdgePolyline[] = edgeDiscretization.edges.map((e) => {
        const flat = new Float64Array(e.points.length * 3);
        for (let k = 0; k < e.points.length; k++) {
          flat[k * 3] = e.points[k][0];
          flat[k * 3 + 1] = e.points[k][1];
          flat[k * 3 + 2] = e.points[k][2];
        }
        return {
          edgeId: e.edgeId,
          vertexIndices: e.globalVertexIds,
          points: flat,
        };
      });

      const stage2ShellIds = hasMultipleShells ? new Uint32Array(rawPositions.length / 3) : undefined;
      if (stage2ShellIds) {
        for (let fi = 0; fi < faces.length; fi++) {
          const fg = faces[fi];
          const sid = faceToShell.get(fg.faceId) ?? 0;
          const endTri = fg.triangleOffset + fg.triangleCount;
          for (let t = fg.triangleOffset; t < endTri; t++) {
            stage2ShellIds[rawIndices[t * 3]] = sid;
            stage2ShellIds[rawIndices[t * 3 + 1]] = sid;
            stage2ShellIds[rawIndices[t * 3 + 2]] = sid;
          }
        }
      }

      mesh = {
        positions: new Float64Array(rawPositions),
        normals: new Float64Array(rawNormals),
        indices: new Uint32Array(rawIndices),
        triangleFaceIds,
        faces,
        edges: edgePolylines,
        ...(stage2ShellIds ? { vertexShellIds: stage2ShellIds } : {}),
      };
    }
  }

  // Stage 3: Curved/mixed analytic & NURBS B-Rep path (shared-edge conforming tessellation + welded watertight indexing).
  if (!mesh) {
    const segPerQuarter =
      typeof options.segmentsPerQuarter === 'number' && Number.isFinite(options.segmentsPerQuarter)
        ? options.segmentsPerQuarter
        : Math.max(8, Math.min(32, Math.ceil((Math.PI / 2) / (options.maxAngleRad ?? Math.PI / 16))));

    const baseMesh: BrepMesh = tessellateBrep(brep, { segmentsPerQuarter: segPerQuarter });

    // Repair any NaN/zero normals on polar singularities using singularity-safe surface evaluation.
    const cleanNormals = new Float64Array(baseMesh.normals);
    const faceById = new Map<string, BrepFace>();
    for (let i = 0; i < brep.faces.length; i++) faceById.set(brep.faces[i].id, brep.faces[i]);

    for (let fi = 0; fi < baseMesh.faces.length; fi++) {
      const mf = baseMesh.faces[fi];
      const bFace = faceById.get(mf.faceId);
      for (let v = mf.vertexOffset; v < mf.vertexOffset + mf.vertexCount; v++) {
        const nx = cleanNormals[v * 3];
        const ny = cleanNormals[v * 3 + 1];
        const nz = cleanNormals[v * 3 + 2];
        const m = Math.hypot(nx, ny, nz);
        if (!Number.isFinite(m) || m < 1e-8) {
          if (bFace && !isFacetFace(bFace)) {
            const dom = surfaceDomain(bFace.surface as Surface);
            const safe = evaluateFaceSingularitySafe(
              bFace,
              0.5 * (dom.u[0] + dom.u[1]),
              0.5 * (dom.v[0] + dom.v[1]),
            );
            cleanNormals[v * 3] = safe.normal[0];
            cleanNormals[v * 3 + 1] = safe.normal[1];
            cleanNormals[v * 3 + 2] = safe.normal[2];
          } else {
            cleanNormals[v * 3] = 0;
            cleanNormals[v * 3 + 1] = 0;
            cleanNormals[v * 3 + 2] = 1;
          }
        }
      }
    }

    let rawVertexShellIds: Uint32Array | undefined;
    if (hasMultipleShells) {
      rawVertexShellIds = new Uint32Array(Math.floor(baseMesh.positions.length / 3));
      for (let fi = 0; fi < baseMesh.faces.length; fi++) {
        const mf = baseMesh.faces[fi];
        const sid = faceToShell.get(mf.faceId) ?? 0;
        const endV = mf.vertexOffset + mf.vertexCount;
        for (let v = mf.vertexOffset; v < endV; v++) rawVertexShellIds[v] = sid;
      }
    }

    const countWeldIssues = (indices: Uint32Array) => {
      const edgeCounts = new Map<string, number>();
      let degenerate = 0;
      for (let t = 0; t + 2 < indices.length; t += 3) {
        const a = indices[t], b = indices[t + 1], c = indices[t + 2];
        if (a === b || b === c || c === a) { degenerate++; continue; }
        const k0 = a < b ? `${a},${b}` : `${b},${a}`;
        const k1 = b < c ? `${b},${c}` : `${c},${b}`;
        const k2 = c < a ? `${c},${a}` : `${a},${c}`;
        edgeCounts.set(k0, (edgeCounts.get(k0) ?? 0) + 1);
        edgeCounts.set(k1, (edgeCounts.get(k1) ?? 0) + 1);
        edgeCounts.set(k2, (edgeCounts.get(k2) ?? 0) + 1);
      }
      let open = 0, nonManifold = 0;
      for (const cnt of edgeCounts.values()) {
        if (cnt === 1) open++;
        else if (cnt > 2) nonManifold++;
      }
      return { open, nonManifold, degenerate };
    };

    let effectiveWeldTol = weldTol;
    let weldedRaw = cotessWeldPositionsAndIndices(baseMesh.positions, cleanNormals, baseMesh.indices, effectiveWeldTol, rawVertexShellIds);
    // When near-tangent boundary branches are separated by <= weldTol (e.g. dy = 1e-6 mm, #4616),
    // global spatial welding at weldTol can merge distinct branches and create non-manifold edges
    // even though shared B-Rep edge vertices coincide far more tightly. Adaptively tighten the weld
    // tolerance down toward 1e-9 mm whenever doing so reduces non-manifold/degenerate artifacts
    // without opening watertight seams.
    let bestIssues = countWeldIssues(weldedRaw.indices);
    if (bestIssues.nonManifold > 0 || bestIssues.degenerate > 0) {
      let candTol = effectiveWeldTol * 0.1;
      for (let step = 0; step < 3 && candTol >= 1e-9 - 1e-15; step++, candTol *= 0.1) {
        const clampedTol = Math.max(1e-9, candTol);
        const cand = cotessWeldPositionsAndIndices(baseMesh.positions, cleanNormals, baseMesh.indices, clampedTol, rawVertexShellIds);
        const candIssues = countWeldIssues(cand.indices);
        const improves =
          candIssues.open <= bestIssues.open &&
          (candIssues.nonManifold < bestIssues.nonManifold ||
            (candIssues.nonManifold === bestIssues.nonManifold && candIssues.degenerate < bestIssues.degenerate));
        if (improves) {
          weldedRaw = cand;
          effectiveWeldTol = clampedTol;
          bestIssues = candIssues;
          if (bestIssues.nonManifold === 0 && bestIssues.degenerate === 0 && bestIssues.open === 0) break;
        }
      }
    }
    const triFaceIdxPerTri: number[] = new Array<number>(Math.floor(weldedRaw.indices.length / 3));
    for (let fi = 0; fi < baseMesh.faces.length; fi++) {
      const mf = baseMesh.faces[fi];
      const triOffset = Math.floor(mf.indexOffset / 3);
      const triCount = Math.floor(mf.indexCount / 3);
      for (let t = 0; t < triCount; t++) triFaceIdxPerTri[triOffset + t] = fi;
    }

    // Resolve interior chord collisions between adjacent curved/planar faces (#4584):
    // when two distinct B-Rep faces share two boundary vertices (u, v) along a curved arc and
    // each independently emits an internal diagonal chord (u, v), welding merges them into a
    // 4-incident non-manifold edge. Splitting the internal diagonal inside one face (preferring
    // a planar face so geometry is unchanged to 0 mm) via a Steiner midpoint restores 2-manifold
    // incidence and Euler characteristic without touching any boundary edges.
    const posList = Array.from(weldedRaw.positions);
    const normList = Array.from(weldedRaw.normals);
    const shellList = weldedRaw.groupIds ? Array.from(weldedRaw.groupIds) : null;
    const faceTris: number[][] = Array.from({ length: baseMesh.faces.length }, () => []);
    for (let t = 0; t < triFaceIdxPerTri.length; t++) {
      const i0 = weldedRaw.indices[t * 3];
      const i1 = weldedRaw.indices[t * 3 + 1];
      const i2 = weldedRaw.indices[t * 3 + 2];
      if (i0 === i1 || i1 === i2 || i2 === i0) continue;
      faceTris[triFaceIdxPerTri[t]].push(i0, i1, i2);
    }

    for (let pass = 0; pass < 8; pass++) {
      const edgeInc = new Map<string, { fi: number; ti: number; a: number; b: number; opp: number }[]>();
      for (let fi = 0; fi < faceTris.length; fi++) {
        const tris = faceTris[fi];
        for (let t = 0; t < tris.length; t += 3) {
          const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
          const pairs: readonly [number, number, number][] = [
            [i0, i1, i2],
            [i1, i2, i0],
            [i2, i0, i1],
          ];
          for (let k = 0; k < 3; k++) {
            const [a, b, opp] = pairs[k];
            const key = a < b ? `${a},${b}` : `${b},${a}`;
            let list = edgeInc.get(key);
            if (!list) { list = []; edgeInc.set(key, list); }
            list.push({ fi, ti: t, a, b, opp });
          }
        }
      }

      let splitAny = false;
      for (const list of edgeInc.values()) {
        if (list.length <= 2) continue;
        // Group incident triangles by face index; find a face owning a 2-triangle interior diagonal on this edge.
        const byFace = new Map<number, typeof list>();
        for (const rec of list) {
          let arr = byFace.get(rec.fi);
          if (!arr) { arr = []; byFace.set(rec.fi, arr); }
          arr.push(rec);
        }
        if (byFace.size < 2) continue;
        let pickFi = -1;
        let pickPair: typeof list | null = null;
        for (const [fi, arr] of byFace) {
          if (arr.length === 2 && arr[0].a === arr[1].b && arr[0].b === arr[1].a) {
            const isPlanar = baseMesh.faces[fi].kind === 'planar';
            if (pickFi < 0 || isPlanar) {
              pickFi = fi;
              pickPair = arr;
              if (isPlanar) break;
            }
          }
        }
        if (pickFi < 0 || !pickPair) continue;

        const u = pickPair[0].a;
        const v = pickPair[0].b;
        const w1 = pickPair[0].opp;
        const w2 = pickPair[1].opp;
        const midIdx = posList.length / 3;
        posList.push(
          0.5 * (posList[u * 3] + posList[v * 3]),
          0.5 * (posList[u * 3 + 1] + posList[v * 3 + 1]),
          0.5 * (posList[u * 3 + 2] + posList[v * 3 + 2]),
        );
        const nx = normList[u * 3] + normList[v * 3];
        const ny = normList[u * 3 + 1] + normList[v * 3 + 1];
        const nz = normList[u * 3 + 2] + normList[v * 3 + 2];
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-12) {
          normList.push(nx / nLen, ny / nLen, nz / nLen);
        } else {
          normList.push(normList[u * 3], normList[u * 3 + 1], normList[u * 3 + 2]);
        }
        if (shellList) shellList.push(shellList[u]);

        const tris = faceTris[pickFi];
        const t0 = pickPair[0].ti;
        const t1 = pickPair[1].ti;
        // Replace (u, v, w1) with (u, mid, w1) + (mid, v, w1) and (v, u, w2) with (v, mid, w2) + (mid, u, w2)
        tris[t0] = u; tris[t0 + 1] = midIdx; tris[t0 + 2] = w1;
        tris[t1] = v; tris[t1 + 1] = midIdx; tris[t1 + 2] = w2;
        tris.push(midIdx, v, w1, midIdx, u, w2);
        splitAny = true;
        break;
      }
      if (!splitAny) break;
    }

    const totalIdx = faceTris.reduce((acc, a) => acc + a.length, 0);
    const finalIndices = new Uint32Array(totalIdx);
    const triangleFaceIds: string[] = new Array<string>(Math.floor(totalIdx / 3));
    const faces: WatertightFaceGroup[] = [];
    let writeTri = 0;
    for (let fi = 0; fi < baseMesh.faces.length; fi++) {
      const mf = baseMesh.faces[fi];
      const tris = faceTris[fi];
      const triCount = Math.floor(tris.length / 3);
      for (let k = 0; k < tris.length; k++) finalIndices[writeTri * 3 + k] = tris[k];
      for (let t = 0; t < triCount; t++) triangleFaceIds[writeTri + t] = mf.faceId;
      faces.push({
        faceId: mf.faceId,
        kind: mf.kind,
        triangleOffset: writeTri,
        triangleCount: triCount,
        cdtFlipCount: 0,
      });
      writeTri += triCount;
    }

    const welded = {
      positions: new Float64Array(posList),
      normals: new Float64Array(normList),
      indices: finalIndices,
      ...(shellList ? { groupIds: new Uint32Array(shellList) } : {}),
    };

    // Map each B-Rep edge polyline onto welded global vertex indices via 27-neighbor spatial lookup (#3667).
    const posIndex = cotessCreateSpatialWeldIndex(Math.max(1e-9, effectiveWeldTol));
    for (let i = 0; i < welded.positions.length / 3; i++) {
      posIndex.insert(
        welded.positions[i * 3],
        welded.positions[i * 3 + 1],
        welded.positions[i * 3 + 2],
        i,
      );
    }

    const edgePolylines: WatertightEdgePolyline[] = baseMesh.edges.map((e: BrepMeshEdge) => {
      const count = Math.floor(e.points.length / 3);
      const vIds: number[] = [];
      for (let k = 0; k < count; k++) {
        const mapped = posIndex.findNearest(
          e.points[k * 3],
          e.points[k * 3 + 1],
          e.points[k * 3 + 2],
          welded.positions,
        );
        if (mapped >= 0) vIds.push(mapped);
      }
      return {
        edgeId: e.edgeId,
        vertexIndices: vIds,
        points: e.points,
      };
    });

    mesh = {
      positions: welded.positions,
      normals: welded.normals,
      indices: welded.indices,
      triangleFaceIds,
      faces,
      edges: edgePolylines,
      ...(welded.groupIds ? { vertexShellIds: welded.groupIds } : {}),
      ...(effectiveWeldTol !== weldTol ? { effectiveWeldToleranceMM: effectiveWeldTol } : {}),
    };
  }

  const verification =
    options.verifyWatertight === false
      ? {
          isWatertight: true,
          isManifold: true,
          vertexCount: Math.floor(mesh.positions.length / 3),
          triangleCount: Math.floor(mesh.indices.length / 3),
          uniqueEdgeCount: 0,
          openBoundaryEdgeCount: 0,
          nonManifoldEdgeCount: 0,
          orientationMismatchEdgeCount: 0,
          tJunctionCount: 0,
          nanVertexCount: 0,
          degenerateTriangleCount: 0,
          eulerCharacteristic: 0,
          tJunctionSamples: [],
        }
      : verifyWatertightCoTessellation(mesh, { weldToleranceMM: mesh.effectiveWeldToleranceMM ?? weldTol });

  return {
    mesh,
    edgeDiscretization,
    verification,
    totalCdtFlips,
  };
}
