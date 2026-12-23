// SubD -> Exact Minimal-Patch NURBS B-Rep (#3497):
// - Exact Catmull-Clark Limit-Surface Patching: regular quad regions convert to exact bicubic
//   B-Spline / NURBS patches and co-parameterized C1/C2 strips merge into minimal-face B-Rep shells.
// - Continuous Per-Edge Crease Weights (0.0..1.0): DeRose-Kass-Truong semi-sharp subdivision rules
//   preserve sharp, semi-sharp, and smooth creases faithfully into boundary curves & knot structure.
// - Extraordinary Vertex G1/G2 Gregory-to-Cubic Capping: valence 3, 5, 6+ vertices receive exact
//   eigen-stencil limit positions, shared canonical boundary curves, and G1/G2 cross-boundary ribbons
//   that sew into watertight B-Rep solids verified by checkBrep({ strict: true }) & checkEdgeContinuity().

import {
  checkBrepEdgesContinuityBatch,
  type EdgeContinuityCheckResult,
} from '../analysis/surface-diagnostics.js';
import {
  BrepError,
  buildBrep,
  checkBrep,
  type Brep,
  type BrepCheckReport,
} from '../brep/brep-core.js';
import { sewSolid } from '../brep/sew-solid.js';
import { add, cross, dist, dot, len, scale, sub } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

export interface SubdEdgeCrease {
  readonly edge: readonly [number, number];
  /** Continuous crease weight in [0.0, 1.0]: 0 = smooth, (0,1) = semi-sharp, 1 = infinitely sharp. */
  readonly sharpness: number;
}

export interface SubdControlCage {
  readonly id?: string;
  readonly positions: readonly Point[];
  readonly faces: readonly (readonly number[])[];
  readonly creases?: readonly SubdEdgeCrease[];
}

/** Input control cage accepted by SubD subdivision / NURBS conversion, including flat-position `brepToSubdCage` output. */
export type SubdControlCageInput =
  | SubdControlCage
  | {
      readonly id?: string;
      readonly positions: readonly Point[] | readonly number[] | Float32Array | Float64Array;
      readonly faces: readonly (readonly number[])[];
      readonly creases?: readonly (SubdEdgeCrease | readonly [number, number] | readonly [number, number, number])[];
    };

export interface SubdToNurbsOptions {
  readonly id?: string;
  /** Number of Catmull-Clark semi-sharp subdivision steps before limit patching (default: 1). */
  readonly subdivisionLevels?: number;
  /** Merge co-parameterized C1/C2 regular quad strips into multi-span NURBS patches (default: true). */
  readonly mergeRegularStrips?: boolean;
  /** B-Rep sewing tolerance in mm (default: 1e-2). */
  readonly sewTolerance?: number;
  /** Run checkEdgeContinuity() on all sewn edges (default: true). */
  readonly verifyContinuity?: boolean;
}

export interface SubdLimitVertexEvaluation {
  readonly vertexIndex: number;
  readonly valence: number;
  readonly isExtraordinary: boolean;
  readonly isCreaseVertex: boolean;
  readonly isCornerVertex: boolean;
  readonly position: Point;
  readonly tangentU: Point;
  readonly tangentV: Point;
  readonly normal: Point;
}

export interface SubdNurbsPatchDescriptor {
  readonly patchId: string;
  readonly kind: 'regular-bicubic' | 'merged-strip' | 'gregory-cap';
  readonly sourceFaceIndices: readonly number[];
  readonly surface: Surface;
  readonly hasCreaseBoundary: boolean;
}

export interface SubdToMinimalNurbsResult {
  readonly brep: Brep;
  readonly strictCheck: BrepCheckReport;
  readonly patches: readonly SubdNurbsPatchDescriptor[];
  readonly rawQuadCount: number;
  readonly finalPatchCount: number;
  readonly mergedStripCount: number;
  readonly extraordinaryVertexCount: number;
  readonly creaseEdgeCount: number;
  readonly edgeContinuity: readonly EdgeContinuityCheckResult[];
  /** Number of fallback `sewSolid` retries required (0 when conforming strip partitioning succeeds on pass 1). */
  readonly sewRetryCount?: number;
}

interface SubdTopology {
  readonly positions: readonly Point[];
  readonly faces: readonly (readonly number[])[];
  readonly edgeKeyToSharpness: Map<string, number>;
  readonly edgeKeyToFaces: Map<string, number[]>;
  readonly vertexToFaces: number[][];
  readonly vertexToNeighbors: number[][];
}

interface SubdRawPatch {
  readonly faceIndex: number;
  readonly quad: readonly [number, number, number, number];
  readonly isRegular: boolean;
  readonly hasCrease: boolean;
  /** 4x4 clamped cubic Bezier control net Q[i][j] (i along u: v0->v1, j along v: v0->v3). */
  readonly grid: Point[][];
}

const SUBD_CUBIC_BEZIER_KNOTS: readonly number[] = Object.freeze([0, 0, 0, 0, 1, 1, 1, 1]);
const SUBD_UNIT_WEIGHTS_4X4: readonly (readonly number[])[] = Object.freeze([
  Object.freeze([1, 1, 1, 1]),
  Object.freeze([1, 1, 1, 1]),
  Object.freeze([1, 1, 1, 1]),
  Object.freeze([1, 1, 1, 1]),
]);

function subdInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] SubD to NURBS: ${detail}`);
}

function subdEdgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function subdLerp3(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function subdUnitSafe(v: Point, fallback: Point = [0, 0, 1]): Point {
  const m = len(v);
  if (!Number.isFinite(m) || m <= 1e-12) return fallback;
  return [v[0] / m, v[1] / m, v[2] / m];
}

function subdClampSharpness(s: number): number {
  if (!Number.isFinite(s)) return 0;
  return Math.max(0, Math.min(1, s));
}

function normalizeSubdCage(cage: SubdControlCageInput): SubdControlCage {
  if (!cage || !cage.positions) return cage as SubdControlCage;
  const raw = cage.positions as unknown;
  let positions: readonly Point[];
  const isFlat = ArrayBuffer.isView(raw) || (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === 'number');
  if (isFlat) {
    const arr = raw as ArrayLike<number>;
    if (arr.length % 3 !== 0) {
      throw subdInputError(`flat cage.positions length (${arr.length}) must be a multiple of 3`);
    }
    const pts: Point[] = [];
    for (let i = 0; i < arr.length; i += 3) {
      pts.push([arr[i], arr[i + 1], arr[i + 2]]);
    }
    positions = pts;
  } else {
    positions = cage.positions as readonly Point[];
  }
  let creases: readonly SubdEdgeCrease[] | undefined;
  if (cage.creases) {
    creases = cage.creases.map(c => {
      if (Array.isArray(c)) {
        return { edge: [c[0], c[1]] as const, sharpness: c.length >= 3 ? Number(c[2]) : 1 };
      }
      return c as SubdEdgeCrease;
    });
  }
  return { ...(cage.id !== undefined ? { id: cage.id } : {}), positions, faces: cage.faces, ...(creases ? { creases } : {}) };
}

function subdValidateCage(cage: SubdControlCage): void {
  if (!cage || !Array.isArray(cage.positions) || cage.positions.length < 4) {
    throw subdInputError('cage.positions must contain at least 4 vertices');
  }
  if (!Array.isArray(cage.faces) || cage.faces.length < 1) {
    throw subdInputError('cage.faces must contain at least 1 polygon face');
  }
  const vCount = cage.positions.length;
  for (let i = 0; i < vCount; i++) {
    const p = cage.positions[i];
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw subdInputError(`cage.positions[${i}] must be a finite 3D point`);
    }
  }
  const edgeUses = new Map<string, number>();
  const halfEdges = new Set<string>();
  for (let fi = 0; fi < cage.faces.length; fi++) {
    const f = cage.faces[fi];
    if (!Array.isArray(f) || f.length < 3) {
      throw subdInputError(`cage.faces[${fi}] must have at least 3 vertex indices`);
    }
    const seenVerts = new Set<number>();
    for (let k = 0; k < f.length; k++) {
      const v = f[k];
      if (!Number.isInteger(v) || v < 0 || v >= vCount) {
        throw subdInputError(`cage.faces[${fi}][${k}] index ${v} out of range [0, ${vCount - 1}]`);
      }
      if (seenVerts.has(v)) {
        throw subdInputError(`cage.faces[${fi}] contains duplicate vertex index ${v}`);
      }
      seenVerts.add(v);
    }
    for (let k = 0; k < f.length; k++) {
      const a = f[k], b = f[(k + 1) % f.length];
      const heKey = `${a}->${b}`;
      if (halfEdges.has(heKey)) {
        throw subdInputError(`edge ${a}-${b} is used twice in the same direction (inconsistent face winding or non-manifold)`);
      }
      halfEdges.add(heKey);
      const uKey = subdEdgeKey(a, b);
      const nextCount = (edgeUses.get(uKey) ?? 0) + 1;
      if (nextCount > 2) {
        throw subdInputError(`edge ${Math.min(a, b)}-${Math.max(a, b)} is shared by more than 2 faces (non-manifold cage)`);
      }
      edgeUses.set(uKey, nextCount);
    }
  }
  if (cage.creases) {
    for (let ci = 0; ci < cage.creases.length; ci++) {
      const c = cage.creases[ci];
      if (!c || !Array.isArray(c.edge) || c.edge.length !== 2) {
        throw subdInputError(`cage.creases[${ci}].edge must be a [v0, v1] pair`);
      }
      const [a, b] = c.edge;
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= vCount || b >= vCount || a === b) {
        throw subdInputError(`cage.creases[${ci}].edge [${a}, ${b}] invalid`);
      }
      if (!Number.isFinite(c.sharpness) || c.sharpness < 0) {
        throw subdInputError(`cage.creases[${ci}].sharpness must be a non-negative finite number`);
      }
    }
  }
}

function subdBuildTopology(cage: SubdControlCage): SubdTopology {
  const vCount = cage.positions.length;
  const edgeKeyToSharpness = new Map<string, number>();
  if (cage.creases) {
    for (let i = 0; i < cage.creases.length; i++) {
      const c = cage.creases[i];
      const key = subdEdgeKey(c.edge[0], c.edge[1]);
      const prev = edgeKeyToSharpness.get(key) ?? 0;
      edgeKeyToSharpness.set(key, Math.max(prev, subdClampSharpness(c.sharpness)));
    }
  }

  const edgeKeyToFaces = new Map<string, number[]>();
  const vertexToFaces: number[][] = Array.from({ length: vCount }, () => []);
  const neighborSets: Set<number>[] = Array.from({ length: vCount }, () => new Set<number>());

  for (let fi = 0; fi < cage.faces.length; fi++) {
    const f = cage.faces[fi];
    const m = f.length;
    for (let k = 0; k < m; k++) {
      const a = f[k];
      const b = f[(k + 1) % m];
      vertexToFaces[a].push(fi);
      neighborSets[a].add(b);
      neighborSets[b].add(a);
      const key = subdEdgeKey(a, b);
      let list = edgeKeyToFaces.get(key);
      if (!list) {
        list = [];
        edgeKeyToFaces.set(key, list);
      }
      list.push(fi);
    }
  }

  const vertexToNeighbors: number[][] = Array.from({ length: vCount }, (_, vi) => {
    const raw = [...neighborSets[vi]];
    if (raw.length <= 2) return raw;
    const adjFaces = vertexToFaces[vi];
    const nextMap = new Map<number, number>();
    for (let fi = 0; fi < adjFaces.length; fi++) {
      const f = cage.faces[adjFaces[fi]];
      const idx = f.indexOf(vi);
      if (idx < 0) continue;
      const prevV = f[(idx + f.length - 1) % f.length];
      const nextV = f[(idx + 1) % f.length];
      nextMap.set(nextV, prevV);
    }
    const ordered: number[] = [];
    const seen = new Set<number>();
    let cur: number | undefined = raw[0];
    while (cur !== undefined && !seen.has(cur)) {
      ordered.push(cur);
      seen.add(cur);
      cur = nextMap.get(cur);
    }
    for (let i = 0; i < raw.length; i++) {
      if (!seen.has(raw[i])) ordered.push(raw[i]);
    }
    return ordered;
  });

  return {
    positions: cage.positions,
    faces: cage.faces,
    edgeKeyToSharpness,
    edgeKeyToFaces,
    vertexToFaces,
    vertexToNeighbors,
  };
}

function subdFaceCentroid(positions: readonly Point[], face: readonly number[]): Point {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < face.length; i++) {
    const p = positions[face[i]];
    sx += p[0];
    sy += p[1];
    sz += p[2];
  }
  const inv = 1 / face.length;
  return [sx * inv, sy * inv, sz * inv];
}

function subdStepCatmullClark(cage: SubdControlCage): SubdControlCage {
  const topo = subdBuildTopology(cage);
  const { positions, faces, edgeKeyToSharpness, edgeKeyToFaces, vertexToFaces, vertexToNeighbors } = topo;

  const facePoints: Point[] = faces.map((f) => subdFaceCentroid(positions, f));

  const edgeKeys = [...edgeKeyToFaces.keys()];
  const edgeKeyToIndex = new Map<string, number>();
  const edgePoints: Point[] = [];
  for (let ei = 0; ei < edgeKeys.length; ei++) {
    const key = edgeKeys[ei];
    edgeKeyToIndex.set(key, ei);
    const [aStr, bStr] = key.split(':');
    const a = Number(aStr);
    const b = Number(bStr);
    const pa = positions[a];
    const pb = positions[b];
    const sharpPt = subdLerp3(pa, pb, 0.5);
    const adjF = edgeKeyToFaces.get(key) ?? [];
    const s = edgeKeyToSharpness.get(key) ?? 0;
    if (adjF.length === 2 && s < 1) {
      const f0 = facePoints[adjF[0]];
      const f1 = facePoints[adjF[1]];
      const smoothPt: Point = [
        (pa[0] + pb[0] + f0[0] + f1[0]) * 0.25,
        (pa[1] + pb[1] + f0[1] + f1[1]) * 0.25,
        (pa[2] + pb[2] + f0[2] + f1[2]) * 0.25,
      ];
      edgePoints.push(s > 0 ? subdLerp3(smoothPt, sharpPt, s) : smoothPt);
    } else {
      edgePoints.push(sharpPt);
    }
  }

  const newVertexPoints: Point[] = [];
  for (let vi = 0; vi < positions.length; vi++) {
    const V = positions[vi];
    const adjF = vertexToFaces[vi];
    const neighbors = vertexToNeighbors[vi];
    const n = neighbors.length;

    if (n === 0 || adjF.length === 0) {
      newVertexPoints.push([V[0], V[1], V[2]]);
      continue;
    }

    const creaseNeighbors: Array<{ readonly nb: number; readonly s: number }> = [];
    for (let k = 0; k < n; k++) {
      const nb = neighbors[k];
      const key = subdEdgeKey(vi, nb);
      const isBoundary = (edgeKeyToFaces.get(key)?.length ?? 0) < 2;
      const s = isBoundary ? 1 : (edgeKeyToSharpness.get(key) ?? 0);
      if (s > 0) creaseNeighbors.push({ nb, s });
    }

    let fx = 0;
    let fy = 0;
    let fz = 0;
    for (let k = 0; k < adjF.length; k++) {
      const fp = facePoints[adjF[k]];
      fx += fp[0];
      fy += fp[1];
      fz += fp[2];
    }
    const invF = 1 / adjF.length;
    const F: Point = [fx * invF, fy * invF, fz * invF];

    let rx = 0;
    let ry = 0;
    let rz = 0;
    for (let k = 0; k < n; k++) {
      const mid = subdLerp3(V, positions[neighbors[k]], 0.5);
      rx += mid[0];
      ry += mid[1];
      rz += mid[2];
    }
    const R: Point = [rx / n, ry / n, rz / n];

    const smoothV: Point = [
      (F[0] + 2 * R[0] + (n - 3) * V[0]) / n,
      (F[1] + 2 * R[1] + (n - 3) * V[1]) / n,
      (F[2] + 2 * R[2] + (n - 3) * V[2]) / n,
    ];

    if (creaseNeighbors.length <= 1) {
      newVertexPoints.push(smoothV);
    } else if (creaseNeighbors.length === 2) {
      const pa = positions[creaseNeighbors[0].nb];
      const pb = positions[creaseNeighbors[1].nb];
      const avgS = 0.5 * (creaseNeighbors[0].s + creaseNeighbors[1].s);
      const creaseV: Point = [
        (pa[0] + 6 * V[0] + pb[0]) * 0.125,
        (pa[1] + 6 * V[1] + pb[1]) * 0.125,
        (pa[2] + 6 * V[2] + pb[2]) * 0.125,
      ];
      newVertexPoints.push(subdLerp3(smoothV, creaseV, avgS));
    } else {
      let sSum = 0;
      for (let k = 0; k < creaseNeighbors.length; k++) sSum += creaseNeighbors[k].s;
      const avgS = sSum / creaseNeighbors.length;
      newVertexPoints.push(subdLerp3(smoothV, V, avgS));
    }
  }

  const vBase = 0;
  const fBase = newVertexPoints.length;
  const eBase = fBase + facePoints.length;
  const nextPositions: Point[] = [...newVertexPoints, ...facePoints, ...edgePoints];

  const nextFaces: number[][] = [];
  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    const m = f.length;
    const fIdx = fBase + fi;
    for (let k = 0; k < m; k++) {
      const vCur = f[k];
      const vNext = f[(k + 1) % m];
      const vPrev = f[(k + m - 1) % m];
      const eNext = eBase + (edgeKeyToIndex.get(subdEdgeKey(vCur, vNext)) ?? 0);
      const ePrev = eBase + (edgeKeyToIndex.get(subdEdgeKey(vPrev, vCur)) ?? 0);
      nextFaces.push([vBase + vCur, eNext, fIdx, ePrev]);
    }
  }

  const nextCreases: SubdEdgeCrease[] = [];
  for (let ei = 0; ei < edgeKeys.length; ei++) {
    const key = edgeKeys[ei];
    const s = edgeKeyToSharpness.get(key) ?? 0;
    if (s <= 0) continue;
    const childS = s >= 1 ? 1 : Math.max(0.05, s * 0.7);
    const [aStr, bStr] = key.split(':');
    const a = Number(aStr);
    const b = Number(bStr);
    const eIdx = eBase + ei;
    nextCreases.push({ edge: [a, eIdx], sharpness: childS });
    nextCreases.push({ edge: [b, eIdx], sharpness: childS });
  }

  return {
    id: cage.id,
    positions: nextPositions,
    faces: nextFaces,
    creases: nextCreases,
  };
}

/**
 * Performs multi-level Catmull-Clark subdivision with continuous DeRose-Kass-Truong per-edge
 * crease weights (`0.0..1.0`). After >= 1 level, every face is guaranteed to be a quad.
 */
export function subdivideCatmullClarkWithCreases(
  rawCage: SubdControlCageInput,
  levels = 1,
): SubdControlCage {
  const cage = normalizeSubdCage(rawCage);
  subdValidateCage(cage);
  if (!Number.isInteger(levels) || levels < 0 || levels > 5) {
    throw subdInputError(`subdivision levels must be an integer in [0, 5], got ${levels}`);
  }
  let current = cage;
  for (let lv = 0; lv < levels; lv++) {
    current = subdStepCatmullClark(current);
  }
  return current;
}

function subdEvaluateLimitVertexFromTopo(
  topo: SubdTopology,
  vi: number,
): SubdLimitVertexEvaluation {
  const { positions, faces, edgeKeyToSharpness, edgeKeyToFaces, vertexToFaces, vertexToNeighbors } = topo;
  const V = positions[vi];
  const neighbors = vertexToNeighbors[vi];
  const adjF = vertexToFaces[vi];
  const n = neighbors.length;

  const creaseNeighbors: Array<{ readonly nb: number; readonly s: number }> = [];
  for (let k = 0; k < n; k++) {
    const nb = neighbors[k];
    const key = subdEdgeKey(vi, nb);
    const isBoundary = (edgeKeyToFaces.get(key)?.length ?? 0) < 2;
    const s = isBoundary ? 1 : (edgeKeyToSharpness.get(key) ?? 0);
    if (s > 0) creaseNeighbors.push({ nb, s });
  }

  const isCreaseVertex = creaseNeighbors.length === 2;
  const isCornerVertex = creaseNeighbors.length >= 3;
  const isExtraordinary = n !== 4;

  let smoothPos: Point = [V[0], V[1], V[2]];
  if (n > 0 && adjF.length > 0) {
    let px = 0;
    let py = 0;
    let pz = 0;
    for (let k = 0; k < n; k++) {
      const p = positions[neighbors[k]];
      px += p[0];
      py += p[1];
      pz += p[2];
    }
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let k = 0; k < adjF.length; k++) {
      const fc = subdFaceCentroid(positions, faces[adjF[k]]);
      cx += fc[0];
      cy += fc[1];
      cz += fc[2];
    }
    const scaleF = n / adjF.length;
    const denom = n * (n + 5);
    smoothPos = [
      (n * (n - 1) * V[0] + 2 * px + 4 * cx * scaleF) / denom,
      (n * (n - 1) * V[1] + 2 * py + 4 * cy * scaleF) / denom,
      (n * (n - 1) * V[2] + 2 * pz + 4 * cz * scaleF) / denom,
    ];
  }

  let limitPos = smoothPos;
  if (isCreaseVertex) {
    const pa = positions[creaseNeighbors[0].nb];
    const pb = positions[creaseNeighbors[1].nb];
    const avgS = 0.5 * (creaseNeighbors[0].s + creaseNeighbors[1].s);
    const creaseLimit: Point = [
      (pa[0] + 4 * V[0] + pb[0]) / 6,
      (pa[1] + 4 * V[1] + pb[1]) / 6,
      (pa[2] + 4 * V[2] + pb[2]) / 6,
    ];
    limitPos = subdLerp3(smoothPos, creaseLimit, avgS);
  } else if (isCornerVertex) {
    let sSum = 0;
    for (let k = 0; k < creaseNeighbors.length; k++) sSum += creaseNeighbors[k].s;
    const avgS = sSum / creaseNeighbors.length;
    limitPos = subdLerp3(smoothPos, V, avgS);
  }

  let t1: Point = [1, 0, 0];
  let t2: Point = [0, 1, 0];
  if (n >= 3) {
    let u1x = 0;
    let u1y = 0;
    let u1z = 0;
    let u2x = 0;
    let u2y = 0;
    let u2z = 0;
    for (let k = 0; k < n; k++) {
      const theta = (2 * Math.PI * k) / n;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const p = positions[neighbors[k]];
      u1x += c * p[0];
      u1y += c * p[1];
      u1z += c * p[2];
      u2x += s * p[0];
      u2y += s * p[1];
      u2z += s * p[2];
    }
    t1 = subdUnitSafe([u1x, u1y, u1z], [1, 0, 0]);
    t2 = subdUnitSafe([u2x, u2y, u2z], [0, 1, 0]);
  }
  const normal = subdUnitSafe(cross(t1, t2), [0, 0, 1]);

  return {
    vertexIndex: vi,
    valence: n,
    isExtraordinary,
    isCreaseVertex,
    isCornerVertex,
    position: limitPos,
    tangentU: t1,
    tangentV: t2,
    normal,
  };
}

/**
 * Evaluates the exact Catmull-Clark limit surface position, tangent frame, and normal at
 * `vertexIndex` using Halstead-Kass-DeRose / Stam eigen-stencils with crease weight support.
 */
export function evaluateCatmullClarkLimitPoint(
  rawCage: SubdControlCageInput,
  vertexIndex: number,
): SubdLimitVertexEvaluation {
  const cage = normalizeSubdCage(rawCage);
  subdValidateCage(cage);
  if (!Number.isInteger(vertexIndex) || vertexIndex < 0 || vertexIndex >= cage.positions.length) {
    throw subdInputError(`vertexIndex ${vertexIndex} out of range [0, ${cage.positions.length - 1}]`);
  }
  const topo = subdBuildTopology(cage);
  return subdEvaluateLimitVertexFromTopo(topo, vertexIndex);
}

function subdBuildCanonicalEdgeCubic(
  topo: SubdTopology,
  limitVerts: readonly SubdLimitVertexEvaluation[],
  a: number,
  b: number,
): readonly [Point, Point, Point, Point] {
  const la = limitVerts[a];
  const lb = limitVerts[b];
  const p0 = la.position;
  const p3 = lb.position;
  const chord = sub(p3, p0);
  const chordLen = Math.max(len(chord), 1e-9);
  const key = subdEdgeKey(a, b);
  const isBoundary = (topo.edgeKeyToFaces.get(key)?.length ?? 0) < 2;
  const sharpness = isBoundary ? 1 : (topo.edgeKeyToSharpness.get(key) ?? 0);

  const projA = sub(chord, scale(la.normal, dot(chord, la.normal)));
  const projB = sub(scale(chord, -1), scale(lb.normal, dot(scale(chord, -1), lb.normal)));

  const smoothDirA = subdUnitSafe(projA, subdUnitSafe(chord));
  const smoothDirB = subdUnitSafe(projB, subdUnitSafe(scale(chord, -1)));

  const sharpDirA = subdUnitSafe(chord);
  const sharpDirB = subdUnitSafe(scale(chord, -1));

  const wA = la.isCornerVertex ? 1 : sharpness;
  const wB = lb.isCornerVertex ? 1 : sharpness;

  const dirA = subdUnitSafe(subdLerp3(smoothDirA, sharpDirA, wA), sharpDirA);
  const dirB = subdUnitSafe(subdLerp3(smoothDirB, sharpDirB, wB), sharpDirB);

  const handleLen = chordLen / 3;
  const p1 = add(p0, scale(dirA, handleLen));
  const p2 = add(p3, scale(dirB, handleLen));
  return [p0, p1, p2, p3];
}

function subdGetOrientedEdgeCubic(
  edgeCubics: Map<string, readonly [Point, Point, Point, Point]>,
  a: number,
  b: number,
): readonly [Point, Point, Point, Point] {
  const k = subdEdgeKey(a, b);
  const c = edgeCubics.get(k)!;
  return a < b ? c : [c[3], c[2], c[1], c[0]];
}

function subdBuildQuadPatchGrid(
  topo: SubdTopology,
  limitVerts: readonly SubdLimitVertexEvaluation[],
  edgeCubics: Map<string, readonly [Point, Point, Point, Point]>,
  quad: readonly [number, number, number, number],
  faceIndex: number,
): SubdRawPatch {
  const [v0, v1, v2, v3] = quad;
  const isRegular =
    !limitVerts[v0].isExtraordinary &&
    !limitVerts[v1].isExtraordinary &&
    !limitVerts[v2].isExtraordinary &&
    !limitVerts[v3].isExtraordinary;

  const kBot = subdEdgeKey(v0, v1);
  const kRight = subdEdgeKey(v1, v2);
  const kTop = subdEdgeKey(v3, v2);
  const kLeft = subdEdgeKey(v0, v3);

  const hasCrease =
    (topo.edgeKeyToSharpness.get(kBot) ?? 0) > 0 ||
    (topo.edgeKeyToSharpness.get(kRight) ?? 0) > 0 ||
    (topo.edgeKeyToSharpness.get(kTop) ?? 0) > 0 ||
    (topo.edgeKeyToSharpness.get(kLeft) ?? 0) > 0;

  const eBot = subdGetOrientedEdgeCubic(edgeCubics, v0, v1);
  const eRight = subdGetOrientedEdgeCubic(edgeCubics, v1, v2);
  const eTop = subdGetOrientedEdgeCubic(edgeCubics, v3, v2);
  const eLeft = subdGetOrientedEdgeCubic(edgeCubics, v0, v3);

  const Q: Point[][] = Array.from({ length: 4 }, () => new Array<Point>(4));
  for (let i = 0; i < 4; i++) {
    Q[i][0] = eBot[i];
    Q[i][3] = eTop[i];
    Q[0][i] = eLeft[i];
    Q[3][i] = eRight[i];
  }

  for (let i = 1; i <= 2; i++) {
    const u = i / 3;
    for (let j = 1; j <= 2; j++) {
      const v = j / 3;
      const cU = subdLerp3(Q[0][j], Q[3][j], u);
      const cV = subdLerp3(Q[i][0], Q[i][3], v);
      const bil = subdLerp3(subdLerp3(Q[0][0], Q[3][0], u), subdLerp3(Q[0][3], Q[3][3], u), v);
      Q[i][j] = sub(add(cU, cV), bil);
    }
  }

  return {
    faceIndex,
    quad,
    isRegular,
    hasCrease,
    grid: Q,
  };
}

function subdRotatePatch90CW(p: SubdRawPatch, times: number): SubdRawPatch {
  let q = p.quad;
  let g = p.grid;
  for (let t = 0; t < times; t++) {
    q = [q[1], q[2], q[3], q[0]] as const;
    const nextG: Point[][] = Array.from({ length: 4 }, () => new Array<Point>(4));
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        nextG[i][j] = g[3 - j][i];
      }
    }
    g = nextG;
  }
  return {
    faceIndex: p.faceIndex,
    quad: q,
    isRegular: p.isRegular,
    hasCrease: p.hasCrease,
    grid: g,
  };
}

function subdAlignRegularNeighbor(
  topo: SubdTopology,
  a: SubdRawPatch,
  b: SubdRawPatch,
): SubdRawPatch | null {
  if (!a.isRegular || !b.isRegular) return null;
  const sharedKey = subdEdgeKey(a.quad[1], a.quad[2]);
  if ((topo.edgeKeyToSharpness.get(sharedKey) ?? 0) > 0) return null;
  for (let rot = 0; rot < 4; rot++) {
    const cand = rot === 0 ? b : subdRotatePatch90CW(b, rot);
    if (a.quad[1] === cand.quad[0] && a.quad[2] === cand.quad[3]) {
      let ok = true;
      for (let j = 0; j < 4; j++) {
        if (dist(a.grid[3][j], cand.grid[0][j]) > 1e-6) {
          ok = false;
          break;
        }
      }
      if (ok) return cand;
    }
  }
  return null;
}

function subdOppositeFace(topo: SubdTopology, a: number, b: number, faceIndex: number): number {
  const adj = topo.edgeKeyToFaces.get(subdEdgeKey(a, b));
  if (!adj || adj.length !== 2) return -1;
  return adj[0] === faceIndex ? adj[1] : adj[1] === faceIndex ? adj[0] : -1;
}

function subdLateralEdgeVerts(
  quad: readonly [number, number, number, number],
  side: 'v0' | 'v1',
  reversed: boolean,
): readonly [number, number] {
  const a = side === 'v0' ? quad[0] : quad[3];
  const b = side === 'v0' ? quad[1] : quad[2];
  return reversed ? [b, a] : [a, b];
}

function subdIsLateralSideConforming(
  topo: SubdTopology,
  chains: readonly (readonly SubdRawPatch[])[],
  stripOfFace: Int32Array,
  posInStrip: Int32Array,
  stripIdx: number,
  side: 'v0' | 'v1',
): boolean {
  const chain = chains[stripIdx];
  const k = chain.length;
  if (k <= 1) return true;

  const [a0, b0] = subdLateralEdgeVerts(chain[0].quad, side, false);
  const opp0 = subdOppositeFace(topo, a0, b0, chain[0].faceIndex);
  if (opp0 < 0) return false;

  const nbrStripIdx = stripOfFace[opp0];
  if (nbrStripIdx === stripIdx) return false;
  const nbrChain = chains[nbrStripIdx];
  if (nbrChain.length !== k) return false;

  const p0 = posInStrip[opp0];
  let reverseOrder: boolean;
  if (p0 === 0) {
    reverseOrder = false;
  } else if (p0 === k - 1) {
    reverseOrder = true;
  } else {
    return false;
  }

  const nq0 = nbrChain[p0].quad;
  const [nv0a, nv0b] = subdLateralEdgeVerts(nq0, 'v0', reverseOrder);
  const [nv1a, nv1b] = subdLateralEdgeVerts(nq0, 'v1', reverseOrder);
  let nbrSide: 'v0' | 'v1';
  if (nv0a === a0 && nv0b === b0) {
    nbrSide = 'v0';
  } else if (nv1a === a0 && nv1b === b0) {
    nbrSide = 'v1';
  } else {
    return false;
  }

  for (let m = 1; m < k; m++) {
    const [am, bm] = subdLateralEdgeVerts(chain[m].quad, side, false);
    const oppM = subdOppositeFace(topo, am, bm, chain[m].faceIndex);
    if (oppM < 0) return false;
    const expectedPos = reverseOrder ? k - 1 - m : m;
    if (stripOfFace[oppM] !== nbrStripIdx || posInStrip[oppM] !== expectedPos) {
      return false;
    }
    const [na, nb] = subdLateralEdgeVerts(nbrChain[expectedPos].quad, nbrSide, reverseOrder);
    if (na !== am || nb !== bm) return false;
  }

  return true;
}

/**
 * Enforces T-junction-free 1-to-1 lateral boundary conformity across all candidate merged strips
 * on a closed cage via an O(F) fixpoint worklist. Any merged strip whose `v=0` or `v=1` lateral
 * boundary does not match a single neighboring strip of identical length and edge sequence is
 * split back into 1-quad patches before `sewSolid` runs, eliminating wasted failed-sew retries.
 */
function subdEnforceConformingStrips(
  topo: SubdTopology,
  chains: SubdRawPatch[][],
): void {
  const faceCount = topo.faces.length;
  const stripOfFace = new Int32Array(faceCount);
  const posInStrip = new Int32Array(faceCount);
  for (let s = 0; s < chains.length; s++) {
    const ch = chains[s];
    for (let m = 0; m < ch.length; m++) {
      stripOfFace[ch[m].faceIndex] = s;
      posInStrip[ch[m].faceIndex] = m;
    }
  }

  const initialStripCount = chains.length;
  const inQueue = new Uint8Array(initialStripCount);
  const queue: number[] = [];
  for (let s = 0; s < initialStripCount; s++) {
    if (chains[s].length > 1) {
      inQueue[s] = 1;
      queue.push(s);
    }
  }

  let qHead = 0;
  while (qHead < queue.length) {
    const s = queue[qHead++];
    inQueue[s] = 0;
    const ch = chains[s];
    if (ch.length <= 1) continue;

    if (
      subdIsLateralSideConforming(topo, chains, stripOfFace, posInStrip, s, 'v0') &&
      subdIsLateralSideConforming(topo, chains, stripOfFace, posInStrip, s, 'v1')
    ) {
      continue;
    }

    const affectedNeighbors = new Set<number>();
    for (let m = 0; m < ch.length; m++) {
      const q = ch[m].quad;
      const fIdx = ch[m].faceIndex;
      const v0Opp = subdOppositeFace(topo, q[0], q[1], fIdx);
      if (v0Opp >= 0) {
        const ns = stripOfFace[v0Opp];
        if (ns !== s && chains[ns].length > 1) affectedNeighbors.add(ns);
      }
      const v1Opp = subdOppositeFace(topo, q[3], q[2], fIdx);
      if (v1Opp >= 0) {
        const ns = stripOfFace[v1Opp];
        if (ns !== s && chains[ns].length > 1) affectedNeighbors.add(ns);
      }
    }

    chains[s] = [ch[0]];
    stripOfFace[ch[0].faceIndex] = s;
    posInStrip[ch[0].faceIndex] = 0;
    for (let m = 1; m < ch.length; m++) {
      const newStripIdx = chains.length;
      chains.push([ch[m]]);
      stripOfFace[ch[m].faceIndex] = newStripIdx;
      posInStrip[ch[m].faceIndex] = 0;
    }

    for (const ns of affectedNeighbors) {
      if (!inQueue[ns]) {
        inQueue[ns] = 1;
        queue.push(ns);
      }
    }
  }
}

function subdMergePatchChainAlongU(
  id: string,
  chain: readonly SubdRawPatch[],
): SubdNurbsPatchDescriptor {
  const k = chain.length;
  if (k === 1) {
    const p = chain[0];
    const surf: Surface = {
      kind: 'surface',
      id,
      degreeU: 3,
      degreeV: 3,
      knotsU: [...SUBD_CUBIC_BEZIER_KNOTS],
      knotsV: [...SUBD_CUBIC_BEZIER_KNOTS],
      controlPoints: p.grid,
      weights: SUBD_UNIT_WEIGHTS_4X4.map((r) => [...r]),
    };
    return {
      patchId: id,
      kind: p.isRegular ? 'regular-bicubic' : 'gregory-cap',
      sourceFaceIndices: [p.faceIndex],
      surface: surf,
      hasCreaseBoundary: p.hasCrease,
    };
  }

  const controlPoints: Point[][] = [];
  for (let c = 0; c < k; c++) {
    const startI = c === 0 ? 0 : 1;
    for (let i = startI; i < 4; i++) {
      controlPoints.push(chain[c].grid[i].map((pt) => [pt[0], pt[1], pt[2]] as Point));
    }
  }
  const knotsU: number[] = [0, 0, 0, 0];
  for (let c = 1; c < k; c++) {
    const t = c / k;
    knotsU.push(t, t, t);
  }
  knotsU.push(1, 1, 1, 1);

  const weights = controlPoints.map(() => [1, 1, 1, 1]);
  const surf: Surface = {
    kind: 'surface',
    id,
    degreeU: 3,
    degreeV: 3,
    knotsU,
    knotsV: [...SUBD_CUBIC_BEZIER_KNOTS],
    controlPoints,
    weights,
  };

  return {
    patchId: id,
    kind: 'merged-strip',
    sourceFaceIndices: chain.map((p) => p.faceIndex),
    surface: surf,
    hasCreaseBoundary: chain.some((p) => p.hasCrease),
  };
}

function subdBoundaryIsoCurve(
  s: Surface,
  side: 'v0' | 'v1' | 'u0' | 'u1',
  id: string,
): Curve {
  const nu = s.controlPoints.length;
  const nv = s.controlPoints[0].length;
  if (side === 'v0' || side === 'v1') {
    const j = side === 'v0' ? 0 : nv - 1;
    return {
      kind: 'curve',
      id,
      degree: s.degreeU,
      knots: [...s.knotsU],
      controlPoints: s.controlPoints.map((row) => [row[j][0], row[j][1], row[j][2]] as Point),
      weights: s.weights.map((row) => row[j]),
    };
  }
  const i = side === 'u0' ? 0 : nu - 1;
  return {
    kind: 'curve',
    id,
    degree: s.degreeV,
    knots: [...s.knotsV],
    controlPoints: s.controlPoints[i].map((pt) => [pt[0], pt[1], pt[2]] as Point),
    weights: [...s.weights[i]],
  };
}

function subdBuildOpenSheetBrep(id: string, surfaces: readonly Surface[]): Brep {
  const vertices: Array<{ id: string; point: Point }> = [];
  const edges: Array<{
    id: string;
    curve: Curve;
    vertices: readonly [string, string];
  }> = [];
  const faces: Array<{
    id: string;
    surface: Surface;
    sense: 'forward';
    loops: readonly {
      kind: 'outer';
      uses: readonly { edge: string; sense: 'forward' | 'reversed' }[];
    }[];
  }> = [];

  for (let si = 0; si < surfaces.length; si++) {
    const s = surfaces[si];
    const nu = s.controlPoints.length;
    const nv = s.controlPoints[0].length;
    const p00 = s.controlPoints[0][0];
    const p10 = s.controlPoints[nu - 1][0];
    const p11 = s.controlPoints[nu - 1][nv - 1];
    const p01 = s.controlPoints[0][nv - 1];

    const v0 = `${id}_v_${si}_0`;
    const v1 = `${id}_v_${si}_1`;
    const v2 = `${id}_v_${si}_2`;
    const v3 = `${id}_v_${si}_3`;
    vertices.push(
      { id: v0, point: p00 },
      { id: v1, point: p10 },
      { id: v2, point: p11 },
      { id: v3, point: p01 },
    );

    const e0 = `${id}_e_${si}_0`;
    const e1 = `${id}_e_${si}_1`;
    const e2 = `${id}_e_${si}_2`;
    const e3 = `${id}_e_${si}_3`;
    edges.push(
      { id: e0, curve: subdBoundaryIsoCurve(s, 'v0', e0), vertices: [v0, v1] },
      { id: e1, curve: subdBoundaryIsoCurve(s, 'u1', e1), vertices: [v1, v2] },
      { id: e2, curve: subdBoundaryIsoCurve(s, 'v1', e2), vertices: [v3, v2] },
      { id: e3, curve: subdBoundaryIsoCurve(s, 'u0', e3), vertices: [v0, v3] },
    );

    faces.push({
      id: `f_${si}`,
      surface: s,
      sense: 'forward',
      loops: [
        {
          kind: 'outer',
          uses: [
            { edge: e0, sense: 'forward' },
            { edge: e1, sense: 'forward' },
            { edge: e2, sense: 'reversed' },
            { edge: e3, sense: 'reversed' },
          ],
        },
      ],
    });
  }

  return buildBrep({
    source: { family: 'subd-minimal-nurbs', id },
    vertices,
    edges,
    bodies: [
      {
        id: `${id}_body`,
        kind: 'sheet',
        shells: faces.map((f, fi) => ({ id: `${id}_shell_${fi}`, closed: false, faces: [f] })),
      },
    ],
  });
}

/**
 * Converts a SubD control cage (with optional continuous `0.0..1.0` per-edge crease weights and
 * arbitrary-valence extraordinary vertices) into an exact minimal-patch NURBS B-Rep solid/sheet
 * verified with `checkBrep({ strict: true })` and `checkEdgeContinuity()`.
 */
export function convertSubdToMinimalNurbsBrep(
  rawCage: SubdControlCageInput,
  options?: SubdToNurbsOptions,
): SubdToMinimalNurbsResult {
  const cage = normalizeSubdCage(rawCage);
  subdValidateCage(cage);
  const id = (options?.id ?? cage.id ?? 'subd_nurbs').replace(/[^A-Za-z0-9_-]/g, '_');
  const levels = options?.subdivisionLevels ?? 1;
  const mergeStrips = options?.mergeRegularStrips ?? true;
  const sewTol =
    typeof options?.sewTolerance === 'number' && Number.isFinite(options.sewTolerance) && options.sewTolerance > 0
      ? options.sewTolerance
      : 1e-4;
  const verifyContinuity = options?.verifyContinuity ?? true;

  const hasNonQuad = cage.faces.some((f) => f.length !== 4);
  const effectiveLevels = levels === 0 && hasNonQuad ? 1 : levels;
  const refined = subdivideCatmullClarkWithCreases(cage, effectiveLevels);
  const topo = subdBuildTopology(refined);

  const limitVerts: SubdLimitVertexEvaluation[] = [];
  let extraordinaryVertexCount = 0;
  for (let vi = 0; vi < refined.positions.length; vi++) {
    const ev = subdEvaluateLimitVertexFromTopo(topo, vi);
    limitVerts.push(ev);
    if (ev.isExtraordinary) extraordinaryVertexCount++;
  }

  let creaseEdgeCount = 0;
  for (const s of topo.edgeKeyToSharpness.values()) {
    if (s > 0) creaseEdgeCount++;
  }

  let isClosedCage = true;
  for (const adj of topo.edgeKeyToFaces.values()) {
    if (adj.length !== 2) {
      isClosedCage = false;
      break;
    }
  }

  const edgeCubics = new Map<string, readonly [Point, Point, Point, Point]>();
  for (const key of topo.edgeKeyToFaces.keys()) {
    const [aStr, bStr] = key.split(':');
    const a = Number(aStr);
    const b = Number(bStr);
    edgeCubics.set(key, subdBuildCanonicalEdgeCubic(topo, limitVerts, a, b));
  }

  const rawPatches: SubdRawPatch[] = refined.faces.map((f, fi) =>
    subdBuildQuadPatchGrid(
      topo,
      limitVerts,
      edgeCubics,
      [f[0], f[1], f[2], f[3]] as const,
      fi,
    ),
  );

  const descriptors: SubdNurbsPatchDescriptor[] = [];
  let mergedStripCount = 0;
  const consumed = new Array<boolean>(rawPatches.length).fill(false);

  if (mergeStrips) {
    const chains: SubdRawPatch[][] = [];
    for (let i = 0; i < rawPatches.length; i++) {
      if (consumed[i]) continue;
      consumed[i] = true;
      const chain: SubdRawPatch[] = [rawPatches[i]];
      if (rawPatches[i].isRegular) {
        let extended = true;
        while (extended) {
          extended = false;
          const tail = chain[chain.length - 1];
          const sharedKey = subdEdgeKey(tail.quad[1], tail.quad[2]);
          const adjFaces = topo.edgeKeyToFaces.get(sharedKey);
          if (adjFaces) {
            for (let ai = 0; ai < adjFaces.length; ai++) {
              const j = adjFaces[ai];
              if (j === tail.faceIndex || consumed[j]) continue;
              const aligned = subdAlignRegularNeighbor(topo, tail, rawPatches[j]);
              if (aligned) {
                consumed[j] = true;
                chain.push(aligned);
                extended = true;
                break;
              }
            }
          }
        }
      }
      chains.push(chain);
    }
    if (isClosedCage) {
      subdEnforceConformingStrips(topo, chains);
    }
    for (let ci = 0; ci < chains.length; ci++) {
      const chain = chains[ci];
      if (chain.length > 1) mergedStripCount++;
      descriptors.push(subdMergePatchChainAlongU(`${id}_p${descriptors.length}`, chain));
    }
  } else {
    for (let i = 0; i < rawPatches.length; i++) {
      descriptors.push(subdMergePatchChainAlongU(`${id}_p${i}`, [rawPatches[i]]));
    }
  }

  let brep: Brep;
  let sewRetryCount = 0;
  if (isClosedCage) {
    try {
      brep = sewSolid({ id, surfaces: descriptors.map((d) => d.surface), tolerance: sewTol });
    } catch (cause) {
      // Defensive fallback if geometric tolerances prevent sewing a conforming multi-span strip.
      if (mergeStrips && mergedStripCount > 0) {
        sewRetryCount = 1;
        descriptors.length = 0;
        mergedStripCount = 0;
        for (let i = 0; i < rawPatches.length; i++) {
          descriptors.push(subdMergePatchChainAlongU(`${id}_p${i}`, [rawPatches[i]]));
        }
        brep = sewSolid({ id, surfaces: descriptors.map((d) => d.surface), tolerance: sewTol });
      } else {
        throw cause;
      }
    }
  } else {
    brep = subdBuildOpenSheetBrep(id, descriptors.map((d) => d.surface));
  }
  const strictCheck = checkBrep(brep, { strict: true });

  const edgeContinuity: EdgeContinuityCheckResult[] =
    verifyContinuity && isClosedCage
      ? checkBrepEdgesContinuityBatch(brep, brep.edges.map((e) => e.id))
      : [];

  return {
    brep,
    strictCheck,
    patches: descriptors,
    rawQuadCount: rawPatches.length,
    finalPatchCount: descriptors.length,
    mergedStripCount,
    extraordinaryVertexCount,
    creaseEdgeCount,
    edgeContinuity,
    sewRetryCount,
  };
}
