// #1587: SubD ↔ NURBS Bidirectional Bridge
// - SubD → NURBS with DeRose–Kass–Truong (1998) weighted semi-sharp creases & face-ID provenance
// - NURBS Surface → SubD Cage via exact separable tridiagonal Catmull–Clark limit-surface inversion
// - Multi-Face B-Rep → SubD Cage with vertex welding & automatic dihedral crease detection
// - Bidirectional sampled nearest-surface deviation diagnostics for whole NURBS patches
import { KernelError } from '../core/barocss-error.js';
import { evaluateSurface, surfaceDomain, validateSurface } from '../core/math.js';
import { cross, dot, len, sub } from '../core/vec3.js';
import { closestPointOnSurface, surfaceSeedGrid } from '../nurbs/surfaces/surface-closest.js';
import type { Brep } from '../brep/brep-core.js';
import { wholePatchTest } from '../brep/brep-mass-quadrature.js';
import { coTessellateBrepWatertight } from '../brep/watertight-cotessellation.js';
import type { Point, Surface } from '../types.js';
import { validateCage, type Cage, type CageValidation } from './subd-cage.js';
import { buildSubd, subdSummary, type SubdBuild, type SubdCage, type SubdOptions, type SubdSummary, type SubdWarning } from './subd.js';

export interface SemiSharpCrease {
  readonly edge: readonly [number, number];
  /**
   * DeRose–Kass–Truong crease sharpness:
   * - `0`: smooth
   * - `0 < s < 10`: semi-sharp (decays by 1 per Catmull–Clark subdivision level)
   * - `>= 10` (or `Infinity`): infinitely sharp
   */
  readonly sharpness: number;
}

export interface SemiSharpSubdCage extends SubdCage {
  /** Optional weighted semi-sharp creases in addition to binary infinite `creases`. */
  readonly weightedCreases?: readonly SemiSharpCrease[];
}

export interface SemiSharpRefineResult {
  readonly cage: SemiSharpSubdCage;
  /** For each refined quad face index, the original parent face index it came from. */
  readonly parentFaces: readonly number[];
  readonly maxRemainingFiniteSharpness: number;
}

export interface SubdToNurbsBridgeOptions extends SubdOptions {
  /** Max semi-sharp Catmull–Clark subdivision levels before converting to NURBS (default: 3). */
  readonly maxSemiSharpSteps?: number;
}

export interface SubdToNurbsBridgeResult {
  readonly brep: Brep;
  readonly build: SubdBuild;
  readonly summary: SubdSummary;
  /** Number of DeRose–Kass–Truong semi-sharp subdivision steps performed before NURBS conversion. */
  readonly semiSharpSteps: number;
  /** Resolved binary-crease SubD cage passed into `buildSubd`. */
  readonly resolvedCage: SubdCage;
  /** Bidirectional provenance: original input cage face index → generated B-Rep face IDs. */
  readonly cageFaceToBrepFaces: Readonly<Record<number, readonly string[]>>;
  /** Count of detected non-adjacent self-intersecting patch pairs (0 when clean). */
  readonly selfIntersections: number;
  /** Structured warnings emitted during SubD → NURBS conversion (e.g. `SELF_INTERSECTING_SUBD_SHELL`). */
  readonly warnings: readonly SubdWarning[];
}

export interface NurbsToSubdOptions {
  /** Number of quad spans along U (default: clamped [4, 16] based on control net). */
  readonly spansU?: number;
  /** Number of quad spans along V (default: clamped [4, 16] based on control net). */
  readonly spansV?: number;
  /** Apply exact Catmull–Clark limit-surface inversion so the limit surface interpolates the NURBS surface (default: true). */
  readonly fitLimitSurface?: boolean;
  /** Automatically detect periodic/closed U or V seams and weld them into a seamless cage (default: true). */
  readonly detectClosed?: boolean;
  /** Seam detection tolerance in mm (default: 1e-4). */
  readonly seamToleranceMM?: number;
}

export interface NurbsToSubdResult {
  readonly cage: SubdCage;
  readonly spansU: number;
  readonly spansV: number;
  readonly closedU: boolean;
  readonly closedV: boolean;
  readonly maxFitErrorMM: number;
  readonly rmsFitErrorMM: number;
  readonly validation: CageValidation;
}

export interface BrepToSubdOptions {
  /** Quad spans per B-Rep face along each parameter axis (default: 2). */
  readonly spansPerFace?: number;
  /** Dihedral angle threshold in degrees above which shared edges become sharp creases (default: 30°). */
  readonly creaseAngleDeg?: number;
  /** Vertex welding tolerance across adjacent B-Rep faces in mm (default: 1e-4). */
  readonly weldToleranceMM?: number;
  /** Apply exact limit-surface inversion per face patch before welding (default: true). */
  readonly fitLimitSurface?: boolean;
}

export interface BrepToSubdResult {
  readonly cage: SubdCage;
  /** Mapping from each B-Rep face ID to the array of SubD cage face indices generated from it. */
  readonly faceMap: Readonly<Record<string, readonly number[]>>;
  readonly detectedCreaseCount: number;
  readonly originalFaceCount: number;
  readonly weldedVertexCount: number;
  readonly validation: CageValidation;
}

export interface BridgeDeviationReport {
  readonly maxDeviationMM: number;
  readonly rmsDeviationMM: number;
  readonly meanDeviationMM: number;
  readonly sampleCount: number;
  readonly resultToReferenceMaxMM: number;
  readonly referenceToResultMaxMM: number;
  readonly brepFaceCount: number;
  readonly cageFaceCount: number;
  readonly cageValid: boolean;
  readonly withinTolerance: boolean;
  readonly toleranceMM: number;
}

// ---- Internal Math & Topology Helpers ----

const INFINITE_SHARPNESS = 10;

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

function getPt(positions: ArrayLike<number>, idx: number): Point {
  const k = 3 * idx;
  return [positions[k], positions[k + 1], positions[k + 2]];
}

function lerpPt(a: Point, b: Point, t: number): Point {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function faceNewellNormal(positions: ArrayLike<number>, face: readonly number[]): Point {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const n = face.length;
  for (let i = 0; i < n; i++) {
    const p = getPt(positions, face[i]);
    const q = getPt(positions, face[(i + 1) % n]);
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
  }
  const l = Math.hypot(nx, ny, nz);
  return l > 1e-12 ? [nx / l, ny / l, nz / l] : [0, 0, 1];
}

/**
 * Solves the strictly diagonally dominant 1D Catmull–Clark limit tridiagonal system:
 *   row 0:     x[0] = rhs[0]
 *   row i:     (x[i-1] + 4*x[i] + x[i+1]) / 6 = rhs[i]   (1 <= i <= n - 2)
 *   row n - 1: x[n-1] = rhs[n-1]
 * Returns exact 3D control points in O(n) via the Thomas algorithm.
 */
function solveOpenLimitTridiagonal(rhs: readonly Point[]): Point[] {
  const n = rhs.length;
  if (n <= 2) return rhs.map(p => [p[0], p[1], p[2]] as Point);

  const cPrime = new Float64Array(n);
  const d0 = new Float64Array(n);
  const d1 = new Float64Array(n);
  const d2 = new Float64Array(n);

  cPrime[0] = 0;
  d0[0] = rhs[0][0];
  d1[0] = rhs[0][1];
  d2[0] = rhs[0][2];

  const a = 1 / 6;
  const b = 4 / 6;
  const c = 1 / 6;
  for (let i = 1; i < n - 1; i++) {
    const denom = b - a * cPrime[i - 1];
    cPrime[i] = c / denom;
    d0[i] = (rhs[i][0] - a * d0[i - 1]) / denom;
    d1[i] = (rhs[i][1] - a * d1[i - 1]) / denom;
    d2[i] = (rhs[i][2] - a * d2[i - 1]) / denom;
  }

  const out: Point[] = new Array(n);
  out[n - 1] = [rhs[n - 1][0], rhs[n - 1][1], rhs[n - 1][2]];
  for (let i = n - 2; i >= 0; i--) {
    out[i] = [
      d0[i] - cPrime[i] * out[i + 1][0],
      d1[i] - cPrime[i] * out[i + 1][1],
      d2[i] - cPrime[i] * out[i + 1][2],
    ];
  }
  return out;
}

/**
 * Solves the periodic cyclic tridiagonal Catmull–Clark limit system:
 *   (x[(i-1+n)%n] + 4*x[i] + x[(i+1)%n]) / 6 = rhs[i]
 * using the Sherman–Morrison rank-1 update + Thomas algorithm in O(n).
 */
function solvePeriodicLimitTridiagonal(rhs: readonly Point[]): Point[] {
  const n = rhs.length;
  if (n <= 2) return rhs.map(p => [p[0], p[1], p[2]] as Point);

  const a = 1 / 6;
  const b = 4 / 6;
  const c = 1 / 6;
  const gamma = -b;

  const diag = new Float64Array(n);
  diag.fill(b);
  diag[0] = b - gamma;
  diag[n - 1] = b - (a * c) / gamma;

  const solveTri = (r0: Float64Array, r1?: Float64Array, r2?: Float64Array): Float64Array[] => {
    const cp = new Float64Array(n);
    const y0 = new Float64Array(n);
    const y1 = r1 ? new Float64Array(n) : null;
    const y2 = r2 ? new Float64Array(n) : null;

    cp[0] = c / diag[0];
    y0[0] = r0[0] / diag[0];
    if (y1 && r1) y1[0] = r1[0] / diag[0];
    if (y2 && r2) y2[0] = r2[0] / diag[0];

    for (let i = 1; i < n; i++) {
      const m = diag[i] - a * cp[i - 1];
      cp[i] = i + 1 < n ? c / m : 0;
      y0[i] = (r0[i] - a * y0[i - 1]) / m;
      if (y1 && r1) y1[i] = (r1[i] - a * y1[i - 1]) / m;
      if (y2 && r2) y2[i] = (r2[i] - a * y2[i - 1]) / m;
    }
    for (let i = n - 2; i >= 0; i--) {
      y0[i] -= cp[i] * y0[i + 1];
      if (y1) y1[i] -= cp[i] * y1[i + 1];
      if (y2) y2[i] -= cp[i] * y2[i + 1];
    }
    return y1 && y2 ? [y0, y1, y2] : [y0];
  };

  const r0 = new Float64Array(n);
  const r1 = new Float64Array(n);
  const r2 = new Float64Array(n);
  const u = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    r0[i] = rhs[i][0];
    r1[i] = rhs[i][1];
    r2[i] = rhs[i][2];
  }
  u[0] = gamma;
  u[n - 1] = c;

  const [y0, y1, y2] = solveTri(r0, r1, r2);
  const [z] = solveTri(u);

  const v0 = 1;
  const vn = a / gamma;
  const denom = 1 + v0 * z[0] + vn * z[n - 1];
  const f0 = (v0 * y0[0] + vn * y0[n - 1]) / denom;
  const f1 = (v0 * y1[0] + vn * y1[n - 1]) / denom;
  const f2 = (v0 * y2[0] + vn * y2[n - 1]) / denom;

  const out: Point[] = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = [y0[i] - f0 * z[i], y1[i] - f1 * z[i], y2[i] - f2 * z[i]];
  }
  return out;
}

/** Evaluates the exact Catmull–Clark limit grid of a regular (nu × nv) control net. */
function evaluateRegularLimitGrid(
  grid: readonly (readonly Point[])[],
  closedU: boolean,
  closedV: boolean,
): Point[][] {
  const nU = grid.length;
  const nV = grid[0].length;

  const apply1D = (line: readonly Point[], closed: boolean): Point[] => {
    const m = line.length;
    const res: Point[] = new Array(m);
    for (let i = 0; i < m; i++) {
      if (!closed && (i === 0 || i === m - 1)) {
        res[i] = [line[i][0], line[i][1], line[i][2]];
      } else {
        const prev = line[(i - 1 + m) % m];
        const curr = line[i];
        const next = line[(i + 1) % m];
        res[i] = [
          (prev[0] + 4 * curr[0] + next[0]) / 6,
          (prev[1] + 4 * curr[1] + next[1]) / 6,
          (prev[2] + 4 * curr[2] + next[2]) / 6,
        ];
      }
    }
    return res;
  };

  const temp: Point[][] = Array.from({ length: nU }, () => new Array<Point>(nV));
  for (let j = 0; j < nV; j++) {
    const col = Array.from({ length: nU }, (_, i) => grid[i][j]);
    const smoothed = apply1D(col, closedU);
    for (let i = 0; i < nU; i++) temp[i][j] = smoothed[i];
  }
  return temp.map(row => apply1D(row, closedV));
}

// ---- 1. DeRose–Kass–Truong Semi-Sharp Catmull–Clark Subdivision & SubD → NURBS Bridge ----

/**
 * Performs one DeRose–Kass–Truong (1998) semi-sharp Catmull–Clark subdivision step on a polygon cage.
 * Sharpness values `0 < s < 10` decay by 1 per step (`s' = max(0, s - 1)`); `s >= 10` remains infinitely sharp.
 */
export function subdivideSemiSharpCage(cage: SemiSharpSubdCage): SemiSharpRefineResult {
  const nv = Math.floor(cage.positions.length / 3);
  if (nv < 3 || cage.faces.length < 1) {
    throw new KernelError('SubD cage must contain at least 3 vertices and 1 face');
  }

  // Merge binary infinite creases + weighted semi-sharp creases
  const sharpnessMap = new Map<string, number>();
  for (const [a, b] of cage.creases ?? []) {
    sharpnessMap.set(edgeKey(a, b), Infinity);
  }
  for (const wc of cage.weightedCreases ?? []) {
    const [a, b] = wc.edge;
    const s = wc.sharpness >= INFINITE_SHARPNESS ? Infinity : Math.max(0, wc.sharpness);
    if (s > 0) {
      const k = edgeKey(a, b);
      sharpnessMap.set(k, Math.max(sharpnessMap.get(k) ?? 0, s));
    }
  }

  // Build edge and vertex incidence
  interface EdgeInfo {
    readonly a: number;
    readonly b: number;
    readonly faces: number[];
    readonly sharpness: number;
    edgePointIdx: number;
  }
  const edges = new Map<string, EdgeInfo>();
  const vertFaces: number[][] = Array.from({ length: nv }, () => []);
  const vertEdges: EdgeInfo[][] = Array.from({ length: nv }, () => []);

  for (let fIdx = 0; fIdx < cage.faces.length; fIdx++) {
    const f = cage.faces[fIdx];
    const m = f.length;
    for (let i = 0; i < m; i++) {
      const a = f[i];
      const b = f[(i + 1) % m];
      vertFaces[a].push(fIdx);
      const key = edgeKey(a, b);
      let info = edges.get(key);
      if (!info) {
        info = {
          a: Math.min(a, b),
          b: Math.max(a, b),
          faces: [],
          sharpness: sharpnessMap.get(key) ?? 0,
          edgePointIdx: -1,
        };
        edges.set(key, info);
        vertEdges[info.a].push(info);
        vertEdges[info.b].push(info);
      }
      info.faces.push(fIdx);
    }
  }

  const outPositions: number[] = new Array(nv * 3).fill(0);

  // 1. Face points
  const facePoints: Point[] = [];
  const facePointIdx: number[] = [];
  for (let fIdx = 0; fIdx < cage.faces.length; fIdx++) {
    const f = cage.faces[fIdx];
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const v of f) {
      const p = getPt(cage.positions, v);
      sx += p[0];
      sy += p[1];
      sz += p[2];
    }
    const fp: Point = [sx / f.length, sy / f.length, sz / f.length];
    facePoints.push(fp);
    facePointIdx.push(outPositions.length / 3);
    outPositions.push(fp[0], fp[1], fp[2]);
  }

  // 2. Edge points (DeRose–Kass–Truong smooth / sharp blend)
  for (const info of edges.values()) {
    const pa = getPt(cage.positions, info.a);
    const pb = getPt(cage.positions, info.b);
    const eSharp = lerpPt(pa, pb, 0.5);
    let ep: Point;
    if (info.faces.length < 2 || info.sharpness >= 1) {
      ep = eSharp;
    } else {
      const f0 = facePoints[info.faces[0]];
      const f1 = facePoints[info.faces[1]];
      const eSmooth: Point = [
        (pa[0] + pb[0] + f0[0] + f1[0]) * 0.25,
        (pa[1] + pb[1] + f0[1] + f1[1]) * 0.25,
        (pa[2] + pb[2] + f0[2] + f1[2]) * 0.25,
      ];
      ep = info.sharpness > 0 ? lerpPt(eSmooth, eSharp, info.sharpness) : eSmooth;
    }
    info.edgePointIdx = outPositions.length / 3;
    outPositions.push(ep[0], ep[1], ep[2]);
  }

  // 3. Updated original vertices (smooth, crease, corner, and boundary rules)
  for (let v = 0; v < nv; v++) {
    const pv = getPt(cage.positions, v);
    const incEdges = vertEdges[v];
    const incFaces = vertFaces[v];
    const n = incEdges.length;
    if (n === 0) {
      outPositions[3 * v] = pv[0];
      outPositions[3 * v + 1] = pv[1];
      outPositions[3 * v + 2] = pv[2];
      continue;
    }

    const boundaryEdges = incEdges.filter(e => e.faces.length === 1);
    const sharpEdges = incEdges.filter(e => e.sharpness > 0);

    let vp: Point;
    if (boundaryEdges.length >= 2) {
      // OpenSubdiv "edge and corner" boundary rule
      if (boundaryEdges.length === 2 && n === 2) {
        vp = pv; // Boundary corner interpolated
      } else if (boundaryEdges.length === 2 && sharpEdges.filter(e => e.faces.length === 2).length === 0) {
        const w1 = boundaryEdges[0].a === v ? boundaryEdges[0].b : boundaryEdges[0].a;
        const w2 = boundaryEdges[1].a === v ? boundaryEdges[1].b : boundaryEdges[1].a;
        const p1 = getPt(cage.positions, w1);
        const p2 = getPt(cage.positions, w2);
        vp = [
          (p1[0] + 6 * pv[0] + p2[0]) / 8,
          (p1[1] + 6 * pv[1] + p2[1]) / 8,
          (p1[2] + 6 * pv[2] + p2[2]) / 8,
        ];
      } else {
        vp = pv; // Boundary dart / multi-crease corner pinned
      }
    } else {
      // Smooth interior Catmull–Clark rule
      let fx = 0;
      let fy = 0;
      let fz = 0;
      for (const fi of incFaces) {
        fx += facePoints[fi][0];
        fy += facePoints[fi][1];
        fz += facePoints[fi][2];
      }
      const fCount = Math.max(1, incFaces.length);
      fx /= fCount;
      fy /= fCount;
      fz /= fCount;

      let rx = 0;
      let ry = 0;
      let rz = 0;
      for (const e of incEdges) {
        const w = e.a === v ? e.b : e.a;
        const pw = getPt(cage.positions, w);
        rx += 0.5 * (pv[0] + pw[0]);
        ry += 0.5 * (pv[1] + pw[1]);
        rz += 0.5 * (pv[2] + pw[2]);
      }
      rx /= n;
      ry /= n;
      rz /= n;

      const vSmooth: Point = [
        (fx + 2 * rx + (n - 3) * pv[0]) / n,
        (fy + 2 * ry + (n - 3) * pv[1]) / n,
        (fz + 2 * rz + (n - 3) * pv[2]) / n,
      ];

      if (sharpEdges.length === 2) {
        const w1 = sharpEdges[0].a === v ? sharpEdges[0].b : sharpEdges[0].a;
        const w2 = sharpEdges[1].a === v ? sharpEdges[1].b : sharpEdges[1].a;
        const p1 = getPt(cage.positions, w1);
        const p2 = getPt(cage.positions, w2);
        const vCrease: Point = [
          (p1[0] + 6 * pv[0] + p2[0]) / 8,
          (p1[1] + 6 * pv[1] + p2[1]) / 8,
          (p1[2] + 6 * pv[2] + p2[2]) / 8,
        ];
        const sAvg = Math.min(1, 0.5 * (sharpEdges[0].sharpness + sharpEdges[1].sharpness));
        vp = lerpPt(vSmooth, vCrease, sAvg);
      } else if (sharpEdges.length >= 3) {
        const sAvg = Math.min(
          1,
          sharpEdges.reduce((acc, e) => acc + e.sharpness, 0) / sharpEdges.length,
        );
        vp = lerpPt(vSmooth, pv, sAvg);
      } else {
        vp = vSmooth;
      }
    }

    outPositions[3 * v] = vp[0];
    outPositions[3 * v + 1] = vp[1];
    outPositions[3 * v + 2] = vp[2];
  }

  // 4. Child quads (one per corner of each input face)
  const outFaces: number[][] = [];
  const parentFaces: number[] = [];
  for (let fIdx = 0; fIdx < cage.faces.length; fIdx++) {
    const f = cage.faces[fIdx];
    const m = f.length;
    const fpIdx = facePointIdx[fIdx];
    for (let i = 0; i < m; i++) {
      const vCurr = f[i];
      const vNext = f[(i + 1) % m];
      const vPrev = f[(i - 1 + m) % m];
      const eNext = edges.get(edgeKey(vCurr, vNext))!.edgePointIdx;
      const ePrev = edges.get(edgeKey(vPrev, vCurr))!.edgePointIdx;
      outFaces.push([vCurr, eNext, fpIdx, ePrev]);
      parentFaces.push(fIdx);
    }
  }

  // 5. Propagate & decay creases
  const outInfCreases: [number, number][] = [];
  const outWeightedCreases: SemiSharpCrease[] = [];
  let maxRemainingFiniteSharpness = 0;
  for (const info of edges.values()) {
    if (info.sharpness <= 0) continue;
    if (!Number.isFinite(info.sharpness) || info.sharpness >= INFINITE_SHARPNESS) {
      outInfCreases.push([info.a, info.edgePointIdx], [info.edgePointIdx, info.b]);
    } else {
      const nextS = Math.max(0, info.sharpness - 1);
      if (nextS > 0) {
        if (nextS > maxRemainingFiniteSharpness) maxRemainingFiniteSharpness = nextS;
        outWeightedCreases.push(
          { edge: [info.a, info.edgePointIdx], sharpness: nextS },
          { edge: [info.edgePointIdx, info.b], sharpness: nextS },
        );
      }
    }
  }

  const nextCage: SemiSharpSubdCage = {
    positions: outPositions,
    faces: outFaces,
    ...(outInfCreases.length ? { creases: outInfCreases } : {}),
    ...(outWeightedCreases.length ? { weightedCreases: outWeightedCreases } : {}),
  };

  return {
    cage: nextCage,
    parentFaces,
    maxRemainingFiniteSharpness,
  };
}

/**
 * Converts a SubD control cage (with optional DeRose–Kass–Truong weighted semi-sharp creases)
 * into a watertight NURBS B-Rep solid or sheet with full cage-face → B-Rep-face provenance.
 */
export function subdToNurbsBridge(
  cage: SemiSharpSubdCage,
  options: SubdToNurbsBridgeOptions = {},
): SubdToNurbsBridgeResult {
  const maxSteps = Math.max(0, Math.min(4, Math.floor(options.maxSemiSharpSteps ?? 3)));
  let current: SemiSharpSubdCage = cage;
  let faceAncestry: number[] = cage.faces.map((_, idx) => idx);
  let semiSharpSteps = 0;

  // Determine how many semi-sharp steps are required for finite creases to decay
  const finiteSharp = (cage.weightedCreases ?? [])
    .filter(c => c.sharpness > 0 && c.sharpness < INFINITE_SHARPNESS)
    .map(c => c.sharpness);
  const neededSteps = finiteSharp.length > 0 ? Math.min(maxSteps, Math.ceil(Math.max(...finiteSharp))) : 0;

  for (let s = 0; s < neededSteps; s++) {
    const refined = subdivideSemiSharpCage(current);
    current = refined.cage;
    faceAncestry = refined.parentFaces.map(parentIdx => faceAncestry[parentIdx]);
    semiSharpSteps++;
  }

  // Promote any remaining creases with sharpness >= 1 (including infinite creases and
  // high-sharpness semi-sharp creases capped by maxSemiSharpSteps) into binary creases for buildSubd.
  const finalCreases: [number, number][] = [...(current.creases ?? []).map(([a, b]) => [a, b] as [number, number])];
  const seenCrease = new Set(finalCreases.map(([a, b]) => edgeKey(a, b)));
  for (const wc of current.weightedCreases ?? []) {
    if (wc.sharpness >= 1) {
      const k = edgeKey(wc.edge[0], wc.edge[1]);
      if (!seenCrease.has(k)) {
        seenCrease.add(k);
        finalCreases.push([wc.edge[0], wc.edge[1]]);
      }
    }
  }

  const resolvedCage: SubdCage = {
    positions: current.positions,
    faces: current.faces,
    ...(finalCreases.length ? { creases: finalCreases } : {}),
  };

  const build = buildSubd(resolvedCage, {
    ...(options.id !== undefined ? { id: options.id } : {}),
    ...(options.steps !== undefined ? { steps: options.steps } : {}),
    ...(options.checkSelfIntersection !== undefined ? { checkSelfIntersection: options.checkSelfIntersection } : {}),
    ...(options.rejectSelfIntersection !== undefined ? { rejectSelfIntersection: options.rejectSelfIntersection } : {}),
  });
  const summary = subdSummary(build);

  // Reconstruct cageFaceToBrepFaces provenance map
  const provenanceSets = new Map<number, Set<string>>();
  for (let i = 0; i < cage.faces.length; i++) provenanceSets.set(i, new Set());

  const brepFaces = build.brep.faces;
  build.cells.forEach((blockCells, blockIdx) => {
    const faceId = brepFaces[blockIdx]?.id;
    if (!faceId) return;
    for (const cell of blockCells) {
      let resolvedIdx = cell.face;
      if (build.labels && build.labels[cell.face]) {
        const rootToken = Number.parseInt(build.labels[cell.face].split('_')[0], 10);
        if (Number.isFinite(rootToken)) resolvedIdx = rootToken;
      }
      const origIdx = faceAncestry[resolvedIdx] ?? resolvedIdx;
      let set = provenanceSets.get(origIdx);
      if (!set) {
        set = new Set();
        provenanceSets.set(origIdx, set);
      }
      set.add(faceId);
    }
  });

  const cageFaceToBrepFaces: Record<number, readonly string[]> = {};
  for (const [k, s] of provenanceSets) {
    cageFaceToBrepFaces[k] = [...s];
  }

  return {
    brep: build.brep,
    build,
    summary,
    semiSharpSteps,
    resolvedCage,
    cageFaceToBrepFaces,
    selfIntersections: build.selfIntersections,
    warnings: build.warnings,
  };
}

// ---- 2. NURBS Surface → SubD Cage (Exact Limit-Surface Inversion) ----

/**
 * Converts a NURBS surface into a regular Catmull–Clark SubD control cage.
 * When `fitLimitSurface` is enabled (default), solves the exact separable tridiagonal
 * Catmull–Clark limit-surface inversion so the SubD limit surface interpolates the NURBS
 * surface at every grid node to machine precision.
 */
export function nurbsSurfaceToSubdCage(
  surface: Surface,
  options: NurbsToSubdOptions = {},
): NurbsToSubdResult {
  validateSurface(surface);
  const dom = surfaceDomain(surface);
  const spansU = Math.max(2, Math.floor(options.spansU ?? Math.max(4, Math.min(16, surface.controlPoints.length - 1))));
  const spansV = Math.max(2, Math.floor(options.spansV ?? Math.max(4, Math.min(16, surface.controlPoints[0].length - 1))));
  const fitLimit = options.fitLimitSurface ?? true;
  const detectClosed = options.detectClosed ?? true;
  const seamTol = options.seamToleranceMM ?? 1e-4;

  // Evaluate target grid (spansU + 1) × (spansV + 1)
  const target: Point[][] = Array.from({ length: spansU + 1 }, (_, i) => {
    const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * i) / spansU;
    return Array.from({ length: spansV + 1 }, (_, j) => {
      const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * j) / spansV;
      return evaluateSurface(surface, u, v);
    });
  });

  let closedU = false;
  let closedV = false;
  if (detectClosed && spansU >= 3) {
    closedU = true;
    for (let j = 0; j <= spansV; j++) {
      if (len(sub(target[0][j], target[spansU][j])) > seamTol) {
        closedU = false;
        break;
      }
    }
  }
  if (detectClosed && spansV >= 3) {
    closedV = true;
    for (let i = 0; i <= spansU; i++) {
      if (len(sub(target[i][0], target[i][spansV])) > seamTol) {
        closedV = false;
        break;
      }
    }
  }

  const nU = closedU ? spansU : spansU + 1;
  const nV = closedV ? spansV : spansV + 1;
  const reducedTarget: Point[][] = Array.from({ length: nU }, (_, i) =>
    Array.from({ length: nV }, (_, j) => target[i][j]),
  );

  let controlGrid: Point[][];
  if (fitLimit) {
    // Exact separable 2D Catmull–Clark limit inversion: L_u^{-1} then L_v^{-1}
    const afterU: Point[][] = Array.from({ length: nU }, () => new Array<Point>(nV));
    for (let j = 0; j < nV; j++) {
      const col = Array.from({ length: nU }, (_, i) => reducedTarget[i][j]);
      const solved = closedU ? solvePeriodicLimitTridiagonal(col) : solveOpenLimitTridiagonal(col);
      for (let i = 0; i < nU; i++) afterU[i][j] = solved[i];
    }
    controlGrid = afterU.map(row => (closedV ? solvePeriodicLimitTridiagonal(row) : solveOpenLimitTridiagonal(row)));
  } else {
    controlGrid = reducedTarget;
  }

  // Verify exact limit-surface fit error at grid nodes
  const limitGrid = evaluateRegularLimitGrid(controlGrid, closedU, closedV);
  let maxFitErrorMM = 0;
  let sumSq = 0;
  let count = 0;
  for (let i = 0; i < nU; i++) {
    for (let j = 0; j < nV; j++) {
      const err = len(sub(limitGrid[i][j], reducedTarget[i][j]));
      if (err > maxFitErrorMM) maxFitErrorMM = err;
      sumSq += err * err;
      count++;
    }
  }
  const rmsFitErrorMM = count > 0 ? Math.sqrt(sumSq / count) : 0;

  // Snap collapsed boundary pole rows/columns (e.g. sphere poles, cone apex) to their exact centroid
  // before spatial welding so all pole vertices collapse into a single manifold vertex.
  const weldTol = Math.max(1e-9, seamTol);
  const snapCollapsedBoundary = (pts: readonly Point[]): Point | null => {
    if (pts.length < 2) return null;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const p of pts) {
      cx += p[0];
      cy += p[1];
      cz += p[2];
    }
    const inv = 1 / pts.length;
    const centroid: Point = [cx * inv, cy * inv, cz * inv];
    for (const p of pts) {
      if (len(sub(p, centroid)) > seamTol) return null;
    }
    return centroid;
  };

  const weldedGrid: Point[][] = controlGrid.map(row => row.map(p => [p[0], p[1], p[2]] as Point));
  if (!closedV && nU >= 2) {
    for (const j of [0, nV - 1]) {
      const pole = snapCollapsedBoundary(weldedGrid.map(row => row[j]));
      if (pole) {
        for (let i = 0; i < nU; i++) weldedGrid[i][j] = pole;
      }
    }
  }
  if (!closedU && nV >= 2) {
    for (const i of [0, nU - 1]) {
      const pole = snapCollapsedBoundary(weldedGrid[i]);
      if (pole) {
        for (let j = 0; j < nV; j++) weldedGrid[i][j] = pole;
      }
    }
  }

  // Pack positions with 27-neighbor spatial welding so collapsed poles share one vertex
  const positions: number[] = [];
  const spatialMap = new Map<string, number[]>();
  const addOrWeldVertex = (p: Point): number => {
    const gx = Math.round(p[0] / weldTol);
    const gy = Math.round(p[1] / weldTol);
    const gz = Math.round(p[2] / weldTol);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = spatialMap.get(`${gx + dx},${gy + dy},${gz + dz}`);
          if (!bucket) continue;
          for (const idx of bucket) {
            const q = getPt(positions, idx);
            if (len(sub(p, q)) <= weldTol) return idx;
          }
        }
      }
    }
    const idx = positions.length / 3;
    positions.push(p[0], p[1], p[2]);
    const key = `${gx},${gy},${gz}`;
    const bucket = spatialMap.get(key);
    if (bucket) bucket.push(idx);
    else spatialMap.set(key, [idx]);
    return idx;
  };

  const vIdx: number[][] = Array.from({ length: nU }, (_, i) =>
    Array.from({ length: nV }, (_, j) => addOrWeldVertex(weldedGrid[i][j])),
  );
  const faces: number[][] = [];
  for (let i = 0; i < spansU; i++) {
    const i0 = i % nU;
    const i1 = (i + 1) % nU;
    for (let j = 0; j < spansV; j++) {
      const j0 = j % nV;
      const j1 = (j + 1) % nV;
      const quad = [vIdx[i0][j0], vIdx[i1][j0], vIdx[i1][j1], vIdx[i0][j1]];
      // Deduplicate consecutive collapsed vertices (emits triangle fans at poles, quads elsewhere)
      const dedup = quad.filter((v, idx, arr) => v !== arr[(idx + arr.length - 1) % arr.length]);
      if (dedup.length >= 3 && new Set(dedup).size === dedup.length) {
        faces.push(dedup);
      }
    }
  }

  const cage: SubdCage = { positions, faces };
  const validation = validateCage(cage as Cage);

  return {
    cage,
    spansU,
    spansV,
    closedU,
    closedV,
    maxFitErrorMM,
    rmsFitErrorMM,
    validation,
  };
}

// ---- 3. Multi-Face B-Rep → SubD Cage ----

function detectCreases(
  positions: readonly number[],
  cageFaces: readonly (readonly number[])[],
  creaseAngleDeg: number,
): [number, number][] {
  const faceNormals = cageFaces.map(f => faceNewellNormal(positions, f));
  const edgeToFaces = new Map<string, { a: number; b: number; faces: number[] }>();
  cageFaces.forEach((f, fIdx) => {
    for (let i = 0; i < f.length; i++) {
      const a = f[i];
      const b = f[(i + 1) % f.length];
      const k = edgeKey(a, b);
      let rec = edgeToFaces.get(k);
      if (!rec) {
        rec = { a: Math.min(a, b), b: Math.max(a, b), faces: [] };
        edgeToFaces.set(k, rec);
      }
      rec.faces.push(fIdx);
    }
  });

  const creases: [number, number][] = [];
  const creaseSet = new Set<string>();
  const incidentCreases = new Map<number, number>();
  const cosThresh = Math.cos((creaseAngleDeg * Math.PI) / 180);
  for (const [k, rec] of edgeToFaces.entries()) {
    if (rec.faces.length === 2) {
      const n0 = faceNormals[rec.faces[0]];
      const n1 = faceNormals[rec.faces[1]];
      if (dot(n0, n1) < cosThresh) {
        creases.push([rec.a, rec.b]);
        creaseSet.add(k);
        incidentCreases.set(rec.a, (incidentCreases.get(rec.a) ?? 0) + 1);
        incidentCreases.set(rec.b, (incidentCreases.get(rec.b) ?? 0) + 1);
      }
    }
  }
  // A coplanar interior diagonal directly connecting two sharp corners (>= 3 incident creases,
  // e.g. outer corner to reflex corner of an L-prism) must also be creased so G1 corner caps stay flat.
  for (const [k, rec] of edgeToFaces.entries()) {
    if (creaseSet.has(k) || rec.faces.length !== 2) continue;
    if ((incidentCreases.get(rec.a) ?? 0) >= 3 && (incidentCreases.get(rec.b) ?? 0) >= 3) {
      const n0 = faceNormals[rec.faces[0]];
      const n1 = faceNormals[rec.faces[1]];
      if (dot(n0, n1) > 0.999) {
        creases.push([rec.a, rec.b]);
        creaseSet.add(k);
      }
    }
  }
  return creases;
}

function quadConvexScore(positions: readonly number[], quad: readonly [number, number, number, number], nAvg: Point): number {
  let minSin = Infinity;
  for (let k = 0; k < 4; k++) {
    const prev = getPt(positions, quad[(k + 3) % 4]);
    const curr = getPt(positions, quad[k]);
    const next = getPt(positions, quad[(k + 1) % 4]);
    const e1 = sub(curr, prev);
    const e2 = sub(next, curr);
    const l1 = len(e1);
    const l2 = len(e2);
    if (l1 <= 1e-8 || l2 <= 1e-8) return -1;
    const s = dot(cross(e1, e2), nAvg) / (l1 * l2);
    if (s < 0.1736) return -1; // Require strictly convex corners (< 170 deg)
    if (s < minSin) minSin = s;
  }
  return minSin;
}

function buildWatertightTrimmedSubdCage(
  brep: Brep,
  spans: number,
  creaseAngleDeg: number,
): BrepToSubdResult {
  const wt = coTessellateBrepWatertight(brep, {
    maxChordErrorMM: Math.max(0.25, 2.0 / spans),
    maxAngleRad: Math.PI / Math.max(2, spans * 2),
    minCurvedSegments: Math.max(4, spans * 2),
    segmentsPerQuarter: Math.max(2, spans),
    verifyWatertight: false,
  });

  const positions = Array.from(wt.mesh.positions);
  const indices = wt.mesh.indices;
  const triCount = Math.floor(indices.length / 3);
  const triFaceIds = wt.mesh.triangleFaceIds;

  interface TriRec {
    verts: [number, number, number];
    faceId: string;
    normal: Point;
  }
  const tris: TriRec[] = [];
  for (let t = 0; t < triCount; t++) {
    const a = indices[3 * t];
    const b = indices[3 * t + 1];
    const c = indices[3 * t + 2];
    if (a === b || b === c || c === a) continue;
    const verts: [number, number, number] = [a, b, c];
    tris.push({
      verts,
      faceId: triFaceIds[t] ?? '',
      normal: faceNewellNormal(positions, verts),
    });
  }

  // Group interior half-edges within the same B-Rep face so coplanar/smooth convex pairs merge into quads
  // while preserving Euler characteristic (V, E-1, F-1) and exact watertight topology.
  const halfEdgeMap = new Map<string, { tri: number; opp: number; u: number; v: number }>();
  const candidates: { tA: number; tB: number; quad: [number, number, number, number]; score: number }[] = [];

  for (let t = 0; t < tris.length; t++) {
    const { verts, faceId, normal } = tris[t];
    for (let i = 0; i < 3; i++) {
      const u = verts[i];
      const v = verts[(i + 1) % 3];
      const w = verts[(i + 2) % 3];
      const rev = halfEdgeMap.get(`${v}_${u}`);
      if (rev && tris[rev.tri].faceId === faceId) {
        const nB = tris[rev.tri].normal;
        const align = dot(normal, nB);
        if (align > 0.995) {
          const sumN: Point = [normal[0] + nB[0], normal[1] + nB[1], normal[2] + nB[2]];
          const sumLen = len(sumN);
          if (sumLen > 1e-12) {
            const nAvg: Point = [sumN[0] / sumLen, sumN[1] / sumLen, sumN[2] / sumLen];
            // tri t = (u, v, w), rev.tri = (v, u, rev.opp) -> merged CCW quad = [u, rev.opp, v, w]
            const quad: [number, number, number, number] = [u, rev.opp, v, w];
            if (new Set(quad).size === 4) {
              const s = quadConvexScore(positions, quad, nAvg);
              if (s > 0) candidates.push({ tA: t, tB: rev.tri, quad, score: align * s });
            }
          }
        }
      } else {
        halfEdgeMap.set(`${u}_${v}`, { tri: t, opp: w, u, v });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const used = new Uint8Array(tris.length);
  const cageFaces: number[][] = [];
  const faceMap: Record<string, number[]> = {};
  for (const face of brep.faces) faceMap[face.id] = [];

  const pushCageFace = (faceId: string, poly: number[]) => {
    const idx = cageFaces.length;
    cageFaces.push(poly);
    (faceMap[faceId] ?? (faceMap[faceId] = [])).push(idx);
  };

  for (const c of candidates) {
    if (used[c.tA] || used[c.tB]) continue;
    used[c.tA] = 1;
    used[c.tB] = 1;
    pushCageFace(tris[c.tA].faceId, c.quad);
  }
  for (let t = 0; t < tris.length; t++) {
    if (used[t]) continue;
    pushCageFace(tris[t].faceId, [...tris[t].verts]);
  }

  const creases = detectCreases(positions, cageFaces, creaseAngleDeg);
  const cage: SubdCage = {
    positions,
    faces: cageFaces,
    ...(creases.length ? { creases } : {}),
  };
  const validation = validateCage(cage as Cage);
  const weldedVertexCount = Math.max(0, triCount * 3 - positions.length / 3);

  return {
    cage,
    faceMap,
    detectedCreaseCount: creases.length,
    originalFaceCount: brep.faces.length,
    weldedVertexCount,
    validation,
  };
}

/**
 * Converts a multi-face NURBS B-Rep solid or sheet into a unified manifold quad SubD control cage.
 * Welds coincident seam vertices across neighboring B-Rep faces and automatically tags sharp
 * dihedral seams exceeding `creaseAngleDeg` as SubD creases.
 * Trimmed faces (holes, non-4-sided loops, fillets, or unmatched seams) use edge-first watertight
 * co-tessellation with same-face convex quad pairing so closed solids remain strictly watertight.
 */
export function brepToSubdCage(
  brep: Brep,
  options: BrepToSubdOptions = {},
): BrepToSubdResult {
  const spans = Math.max(1, Math.floor(options.spansPerFace ?? 2));
  const creaseAngleDeg = options.creaseAngleDeg ?? 30;
  const weldTol = Math.max(1e-7, options.weldToleranceMM ?? 1e-4);
  const fitLimit = options.fitLimitSurface ?? true;

  const allFaces = brep.faces;
  if (allFaces.length === 0) {
    throw new KernelError('brepToSubdCage requires a B-Rep with at least one face');
  }

  const whole = wholePatchTest(brep);
  const allWholeNurbs = allFaces.every(face => face.surface.kind === 'surface' && whole(face));
  if (!allWholeNurbs) {
    return buildWatertightTrimmedSubdCage(brep, spans, creaseAngleDeg);
  }

  const positions: number[] = [];
  const spatialMap = new Map<string, number[]>();
  let weldedVertexCount = 0;

  const addOrWeldVertex = (p: Point): number => {
    const gx = Math.round(p[0] / weldTol);
    const gy = Math.round(p[1] / weldTol);
    const gz = Math.round(p[2] / weldTol);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = spatialMap.get(`${gx + dx},${gy + dy},${gz + dz}`);
          if (!bucket) continue;
          for (const idx of bucket) {
            const q = getPt(positions, idx);
            if (len(sub(p, q)) <= weldTol) {
              weldedVertexCount++;
              return idx;
            }
          }
        }
      }
    }
    const idx = positions.length / 3;
    positions.push(p[0], p[1], p[2]);
    const key = `${gx},${gy},${gz}`;
    const bucket = spatialMap.get(key);
    if (bucket) bucket.push(idx);
    else spatialMap.set(key, [idx]);
    return idx;
  };

  const cageFaces: number[][] = [];
  const faceMap: Record<string, number[]> = {};

  for (const face of allFaces) {
    if (face.surface.kind !== 'surface') continue;
    const surf: Surface = face.surface;
    const dom = surfaceDomain(surf);

    const grid: Point[][] = Array.from({ length: spans + 1 }, (_, i) => {
      const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * i) / spans;
      return Array.from({ length: spans + 1 }, (_, j) => {
        const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * j) / spans;
        return evaluateSurface(surf, u, v);
      });
    });

    let controlGrid: Point[][];
    if (fitLimit && spans >= 2) {
      const afterU: Point[][] = Array.from({ length: spans + 1 }, () => new Array<Point>(spans + 1));
      for (let j = 0; j <= spans; j++) {
        const col = Array.from({ length: spans + 1 }, (_, i) => grid[i][j]);
        const solved = solveOpenLimitTridiagonal(col);
        for (let i = 0; i <= spans; i++) afterU[i][j] = solved[i];
      }
      controlGrid = afterU.map(row => solveOpenLimitTridiagonal(row));
    } else {
      controlGrid = grid;
    }

    const vIdx: number[][] = controlGrid.map(row => row.map(pt => addOrWeldVertex(pt)));
    const created: number[] = [];

    for (let i = 0; i < spans; i++) {
      for (let j = 0; j < spans; j++) {
        const quad = face.sense === 'reversed'
          ? [vIdx[i][j], vIdx[i][j + 1], vIdx[i + 1][j + 1], vIdx[i + 1][j]]
          : [vIdx[i][j], vIdx[i + 1][j], vIdx[i + 1][j + 1], vIdx[i][j + 1]];
        // Deduplicate consecutive collapsed vertices (e.g. spherical poles)
        const dedup = quad.filter((v, idx, arr) => v !== arr[(idx + arr.length - 1) % arr.length]);
        if (dedup.length >= 3 && new Set(dedup).size === dedup.length) {
          created.push(cageFaces.length);
          cageFaces.push(dedup);
        }
      }
    }
    faceMap[face.id] = created;
  }

  const creases = detectCreases(positions, cageFaces, creaseAngleDeg);

  const cage: SubdCage = {
    positions,
    faces: cageFaces,
    ...(creases.length ? { creases } : {}),
  };
  const validation = validateCage(cage as Cage);

  // If the input B-Rep is a closed solid (zero open edges) but whole-patch UV sampling failed to
  // weld cleanly (e.g. mismatched adjacent parameterizations), fall back to watertight co-tessellation.
  const coedgeCount = new Map<string, number>();
  for (const ce of brep.coedges) {
    coedgeCount.set(ce.edge, (coedgeCount.get(ce.edge) ?? 0) + 1);
  }
  const inputClosed = brep.edges.length > 0 && brep.edges.every(e => (coedgeCount.get(e.id) ?? 0) >= 2);
  if (inputClosed && (!validation.valid || validation.boundaryEdges.length > 0 || validation.nonManifoldEdges.length > 0)) {
    return buildWatertightTrimmedSubdCage(brep, spans, creaseAngleDeg);
  }

  return {
    cage,
    faceMap,
    detectedCreaseCount: creases.length,
    originalFaceCount: allFaces.length,
    weldedVertexCount,
    validation,
  };
}

// ---- 4. Bidirectional Round-Trip Deviation Diagnostics ----

function bridgeWholePatches(brep: Brep, side: string): Surface[] {
  if (!brep.faces.length) throw new KernelError(`Deviation check requires at least one ${side} NURBS face`);
  const whole = wholePatchTest(brep);
  return brep.faces.map(face => {
    if (face.surface.kind !== 'surface' || !whole(face)) {
      throw new KernelError(`Deviation check requires a whole NURBS patch on ${side} face "${face.id}"; trimmed and faceted faces are unsupported`);
    }
    return face.surface;
  });
}

/**
 * Compare sampled nearest points in both directions on full NURBS patches.
 * `samplesPerFace` is the number of intervals per parameter axis (2 through 32).
 * This checks the sampled tolerance only. It is not a certified continuous Hausdorff
 * bound and refuses faces whose trims would make support-surface distances misleading.
 */
export function analyzeSubdNurbsBridge(
  subdBrepResult: Brep,
  reference: Surface | Brep,
  options: { readonly samplesPerFace?: number; readonly toleranceMM?: number; readonly cage?: SubdCage } = {},
): BridgeDeviationReport {
  const n = options.samplesPerFace ?? 5;
  const toleranceMM = options.toleranceMM ?? 0.05;
  if (!Number.isInteger(n) || n < 2 || n > 32) throw new KernelError('Deviation samplesPerFace must be an integer from 2 to 32');
  if (!Number.isFinite(toleranceMM) || toleranceMM < 0) throw new KernelError('Deviation tolerance must be finite and nonnegative');
  const singleReference = 'kind' in reference && reference.kind === 'surface';
  const resultFaceCount = subdBrepResult.faces.length;
  const referenceFaceCount = singleReference ? 1 : (reference as Brep).faces.length;
  if (2 * (n + 1) ** 2 * resultFaceCount * referenceFaceCount > 250_000) {
    throw new KernelError('Deviation check exceeds the 250000 projection budget; lower samplesPerFace or compare fewer faces');
  }
  const refSurfaces = singleReference ? [reference] : bridgeWholePatches(reference as Brep, 'reference');
  const subdSurfaces = bridgeWholePatches(subdBrepResult, 'result');

  let sumSq = 0;
  let sum = 0;
  let sampleCount = 0;
  const direction = (sources: Surface[], targets: Surface[]): number => {
    const grids = targets.map(surface => ({ surface, grid: surfaceSeedGrid(surface, 16) }));
    let max = 0;
    for (const surf of sources) {
      const dom = surfaceDomain(surf);
      for (let i = 0; i <= n; i++) {
        const u = i === n ? dom.u[1] : dom.u[0] + (dom.u[1] - dom.u[0]) * (i / n);
        for (let j = 0; j <= n; j++) {
          const v = j === n ? dom.v[1] : dom.v[0] + (dom.v[1] - dom.v[0]) * (j / n);
          const pt = evaluateSurface(surf, u, v);
          let bestDist = Infinity;
          for (const g of grids) {
            const { distance } = closestPointOnSurface(g.surface, pt, { grid: g.grid, iterations: 15 });
            if (!Number.isFinite(distance)) throw new KernelError('Deviation check produced a non-finite projection distance');
            bestDist = Math.min(bestDist, distance);
          }
          max = Math.max(max, bestDist);
          sumSq += bestDist * bestDist;
          sum += bestDist;
          sampleCount++;
        }
      }
    }
    return max;
  };

  const resultToReferenceMaxMM = direction(subdSurfaces, refSurfaces);
  const referenceToResultMaxMM = direction(refSurfaces, subdSurfaces);
  const maxDeviationMM = Math.max(resultToReferenceMaxMM, referenceToResultMaxMM);
  if (!sampleCount || !Number.isFinite(sumSq) || !Number.isFinite(sum)) {
    throw new KernelError('Deviation check produced no finite sample statistics');
  }
  const cageValid = options.cage ? options.cage.faces.length > 0 && validateCage(options.cage as Cage).valid : true;
  return {
    maxDeviationMM,
    rmsDeviationMM: Math.sqrt(sumSq / sampleCount),
    meanDeviationMM: sum / sampleCount,
    sampleCount,
    resultToReferenceMaxMM,
    referenceToResultMaxMM,
    brepFaceCount: subdSurfaces.length,
    cageFaceCount: options.cage ? options.cage.faces.length : 0,
    cageValid,
    withinTolerance: cageValid && maxDeviationMM <= toleranceMM,
    toleranceMM,
  };
}

// ---- 5. Phase 2: Symmetry Plane Lock, Sculpting Brushes & Live TNP v3 Parametric Session ----

export interface SymmetryPlaneSpec {
  /** Axis-aligned symmetry plane ('x' => X=offset, 'y' => Y=offset, 'z' => Z=offset). */
  readonly axis?: 'x' | 'y' | 'z';
  readonly offsetMM?: number;
  /** Optional general plane origin & unit normal (overrides `axis` when provided). */
  readonly origin?: Point;
  readonly normal?: Point;
  /** Vertices within this distance of the symmetry plane snap exactly onto the plane (default: 0.25 mm). */
  readonly seamSnapMM?: number;
  /** Mirror-vertex pairing tolerance in mm (default: 0.5 mm). */
  readonly mirrorToleranceMM?: number;
}

export type SubdSculptBrushMode = 'grab' | 'inflate' | 'smooth' | 'flatten' | 'crease';

export interface SubdSculptBrushSpec {
  readonly mode: SubdSculptBrushMode;
  readonly center: Point;
  readonly radiusMM: number;
  /** Brush strength in [0, 1] (default: 0.5). */
  readonly strength?: number;
  /** Displacement vector in mm for `'grab'` mode (or target plane normal for `'flatten'`). */
  readonly delta?: Point;
  /** Target crease sharpness for `'crease'` mode (default: 2.0). */
  readonly creaseSharpness?: number;
  /** Optional symmetry plane lock applied to the sculpted stroke. */
  readonly symmetry?: SymmetryPlaneSpec;
}

export interface SubdSculptResult {
  readonly cage: SemiSharpSubdCage;
  readonly affectedVertexIndices: readonly number[];
  readonly mirroredVertexIndices: readonly number[];
  readonly maxDisplacementMM: number;
}

export interface SubdTnpFaceMapping {
  readonly cageFaceIndex: number;
  readonly stableTnpId: string;
  readonly brepFaceIds: readonly string[];
  readonly previousBrepFaceIds: readonly string[];
}

export interface SubdParametricUpdate {
  readonly revision: number;
  readonly cage: SemiSharpSubdCage;
  readonly result: SubdToNurbsBridgeResult;
  readonly tnpMappings: readonly SubdTnpFaceMapping[];
  readonly resolvedRatio: number;
  readonly elapsedMs: number;
  readonly withinInteractiveBudget: boolean;
}

export interface SubdParametricSession {
  readonly revision: number;
  readonly cage: SemiSharpSubdCage;
  readonly latest: SubdParametricUpdate;
  /** Resolve a stable SubD TNP ID (e.g. `subd.face.0`) to its current B-Rep face IDs. */
  resolveFace(stableTnpId: string): readonly string[];
  /** Update the control cage and propagate TNP v3 face provenance to the rebuilt NURBS B-Rep. */
  updateCage(nextCage: SemiSharpSubdCage): SubdParametricUpdate;
  /** Apply an interactive sculpting brush (with optional symmetry lock) and rebuild NURBS + TNP v3. */
  applyBrush(brush: SubdSculptBrushSpec): { readonly sculpt: SubdSculptResult; readonly update: SubdParametricUpdate };
}

function resolveSymmetryPlane(spec: SymmetryPlaneSpec): { origin: Point; normal: Point; seamSnap: number; mirrorTol: number } {
  const seamSnap = spec.seamSnapMM ?? 0.25;
  const mirrorTol = spec.mirrorToleranceMM ?? 0.5;
  if (spec.origin && spec.normal) {
    const nLen = Math.hypot(spec.normal[0], spec.normal[1], spec.normal[2]) || 1;
    return {
      origin: [spec.origin[0], spec.origin[1], spec.origin[2]],
      normal: [spec.normal[0] / nLen, spec.normal[1] / nLen, spec.normal[2] / nLen],
      seamSnap,
      mirrorTol,
    };
  }
  const axis = spec.axis ?? 'x';
  const offset = spec.offsetMM ?? 0;
  if (axis === 'y') return { origin: [0, offset, 0], normal: [0, 1, 0], seamSnap, mirrorTol };
  if (axis === 'z') return { origin: [0, 0, offset], normal: [0, 0, 1], seamSnap, mirrorTol };
  return { origin: [offset, 0, 0], normal: [1, 0, 0], seamSnap, mirrorTol };
}

function reflectPointAcrossPlane(p: Point, origin: Point, normal: Point): Point {
  const d = (p[0] - origin[0]) * normal[0] + (p[1] - origin[1]) * normal[1] + (p[2] - origin[2]) * normal[2];
  return [p[0] - 2 * d * normal[0], p[1] - 2 * d * normal[1], p[2] - 2 * d * normal[2]];
}

function projectPointOntoPlane(p: Point, origin: Point, normal: Point): Point {
  const d = (p[0] - origin[0]) * normal[0] + (p[1] - origin[1]) * normal[1] + (p[2] - origin[2]) * normal[2];
  return [p[0] - d * normal[0], p[1] - d * normal[1], p[2] - d * normal[2]];
}

/**
 * Enforces mirror symmetry across `symmetry` on a SubD control cage:
 * - Snaps seam vertices within `seamSnapMM` onto the symmetry plane.
 * - Pairs vertices on the positive half-space with their mirror counterparts on the negative
 *   half-space and symmetrizes their positions.
 */
export function enforceSubdCageSymmetry(
  cage: SemiSharpSubdCage,
  symmetry: SymmetryPlaneSpec,
): { readonly cage: SemiSharpSubdCage; readonly snappedVertices: number; readonly pairedVertices: number } {
  const { origin, normal, seamSnap, mirrorTol } = resolveSymmetryPlane(symmetry);
  const nextPos = new Float64Array(cage.positions);
  const vCount = Math.floor(nextPos.length / 3);
  let snappedVertices = 0;
  let pairedVertices = 0;

  const side = new Int8Array(vCount);
  for (let i = 0; i < vCount; i++) {
    const p = getPt(nextPos, i);
    const signed = (p[0] - origin[0]) * normal[0] + (p[1] - origin[1]) * normal[1] + (p[2] - origin[2]) * normal[2];
    if (Math.abs(signed) <= seamSnap) {
      const snapped = projectPointOntoPlane(p, origin, normal);
      nextPos[3 * i] = snapped[0];
      nextPos[3 * i + 1] = snapped[1];
      nextPos[3 * i + 2] = snapped[2];
      side[i] = 0;
      snappedVertices++;
    } else {
      side[i] = signed > 0 ? 1 : -1;
    }
  }

  // Build 27-neighbor spatial hash over negative half-space vertices for O(V) 1:1 matching.
  const cellSize = Math.max(1e-7, mirrorTol);
  const negBuckets = new Map<string, number[]>();
  for (let j = 0; j < vCount; j++) {
    if (side[j] !== -1) continue;
    const q = getPt(nextPos, j);
    const gx = Math.floor(q[0] / cellSize);
    const gy = Math.floor(q[1] / cellSize);
    const gz = Math.floor(q[2] / cellSize);
    const key = `${gx},${gy},${gz}`;
    const bucket = negBuckets.get(key);
    if (bucket) bucket.push(j);
    else negBuckets.set(key, [j]);
  }

  interface MirrorCandidate {
    readonly posIdx: number;
    readonly negIdx: number;
    readonly distSq: number;
    readonly mirrored: Point;
  }
  const mirrorTolSq = mirrorTol * mirrorTol;
  const candidates: MirrorCandidate[] = [];
  for (let i = 0; i < vCount; i++) {
    if (side[i] !== 1) continue;
    const p = getPt(nextPos, i);
    const mirrored = reflectPointAcrossPlane(p, origin, normal);
    const gx = Math.floor(mirrored[0] / cellSize);
    const gy = Math.floor(mirrored[1] / cellSize);
    const gz = Math.floor(mirrored[2] / cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = negBuckets.get(`${gx + dx},${gy + dy},${gz + dz}`);
          if (!bucket) continue;
          for (const j of bucket) {
            const q = getPt(nextPos, j);
            const ex = q[0] - mirrored[0];
            const ey = q[1] - mirrored[1];
            const ez = q[2] - mirrored[2];
            const distSq = ex * ex + ey * ey + ez * ez;
            if (distSq <= mirrorTolSq) {
              candidates.push({ posIdx: i, negIdx: j, distSq, mirrored });
            }
          }
        }
      }
    }
  }

  // Deterministic closest-first greedy 1:1 matching so two + vertices never overwrite the same - vertex.
  candidates.sort((a, b) => a.distSq - b.distSq || a.posIdx - b.posIdx || a.negIdx - b.negIdx);
  const matchedPos = new Uint8Array(vCount);
  const matchedNeg = new Uint8Array(vCount);
  for (const c of candidates) {
    if (matchedPos[c.posIdx] || matchedNeg[c.negIdx]) continue;
    matchedPos[c.posIdx] = 1;
    matchedNeg[c.negIdx] = 1;
    nextPos[3 * c.negIdx] = c.mirrored[0];
    nextPos[3 * c.negIdx + 1] = c.mirrored[1];
    nextPos[3 * c.negIdx + 2] = c.mirrored[2];
    pairedVertices++;
  }

  return {
    cage: { ...cage, positions: Array.from(nextPos) },
    snappedVertices,
    pairedVertices,
  };
}

/**
 * Applies an interactive sculpting brush (`grab`, `inflate`, `smooth`, `flatten`, `crease`)
 * to a SubD control cage with smooth cubic falloff and optional symmetry plane lock.
 */
export function applySubdSculptBrush(
  cage: SemiSharpSubdCage,
  brush: SubdSculptBrushSpec,
): SubdSculptResult {
  const radius = Math.max(1e-6, brush.radiusMM);
  const strength = Math.max(0, Math.min(1, brush.strength ?? 0.5));
  const vCount = Math.floor(cage.positions.length / 3);
  const nextPos = new Float64Array(cage.positions);
  const affectedSet = new Set<number>();
  const mirroredSet = new Set<number>();

  // Compute vertex normals and 1-ring neighbors for inflate / smooth brushes.
  const vNorm = new Float64Array(vCount * 3);
  const neighbors: Set<number>[] = Array.from({ length: vCount }, () => new Set<number>());
  for (const face of cage.faces) {
    const fn = faceNewellNormal(cage.positions, face);
    for (let k = 0; k < face.length; k++) {
      const a = face[k];
      const b = face[(k + 1) % face.length];
      neighbors[a].add(b);
      neighbors[b].add(a);
      vNorm[3 * a] += fn[0];
      vNorm[3 * a + 1] += fn[1];
      vNorm[3 * a + 2] += fn[2];
    }
  }
  for (let i = 0; i < vCount; i++) {
    const l = Math.hypot(vNorm[3 * i], vNorm[3 * i + 1], vNorm[3 * i + 2]) || 1;
    vNorm[3 * i] /= l;
    vNorm[3 * i + 1] /= l;
    vNorm[3 * i + 2] /= l;
  }

  const creaseMap = new Map<string, SemiSharpCrease>();
  for (const wc of cage.weightedCreases ?? []) {
    creaseMap.set(edgeKey(wc.edge[0], wc.edge[1]), wc);
  }
  let maxDisp = 0;

  const symPlane = brush.symmetry ? resolveSymmetryPlane(brush.symmetry) : null;
  const centerSigned = symPlane
    ? (brush.center[0] - symPlane.origin[0]) * symPlane.normal[0]
      + (brush.center[1] - symPlane.origin[1]) * symPlane.normal[1]
      + (brush.center[2] - symPlane.origin[2]) * symPlane.normal[2]
    : 0;
  const hasMirrorStroke = symPlane !== null && Math.abs(centerSigned) > symPlane.seamSnap;
  const primarySide = centerSigned >= 0 ? 1 : -1;

  const mCenter: Point | undefined = hasMirrorStroke && symPlane
    ? reflectPointAcrossPlane(brush.center, symPlane.origin, symPlane.normal)
    : undefined;
  const mDeltaVec: Point | undefined = hasMirrorStroke && symPlane && brush.delta
    ? (() => {
        const dn = brush.delta[0] * symPlane.normal[0]
          + brush.delta[1] * symPlane.normal[1]
          + brush.delta[2] * symPlane.normal[2];
        return [
          brush.delta[0] - 2 * dn * symPlane.normal[0],
          brush.delta[1] - 2 * dn * symPlane.normal[1],
          brush.delta[2] - 2 * dn * symPlane.normal[2],
        ] as Point;
      })()
    : undefined;

  const normalizeFlatDir = (vec: Point | undefined): Point => {
    if (!vec) return [0, 0, 1];
    const l = Math.hypot(vec[0], vec[1], vec[2]) || 1;
    return [vec[0] / l, vec[1] / l, vec[2] / l];
  };

  if (brush.mode === 'crease') {
    const sharp = Math.max(0, Math.min(INFINITE_SHARPNESS, brush.creaseSharpness ?? 2));
    const seen = new Set<string>();
    for (const face of cage.faces) {
      for (let k = 0; k < face.length; k++) {
        const a = face[k];
        const b = face[(k + 1) % face.length];
        const key = edgeKey(a, b);
        if (seen.has(key)) continue;
        seen.add(key);
        const pa = getPt(cage.positions, a);
        const pb = getPt(cage.positions, b);
        const mid: Point = [0.5 * (pa[0] + pb[0]), 0.5 * (pa[1] + pb[1]), 0.5 * (pa[2] + pb[2])];

        // Partition strictly by half-space when mirrored so seam/overlap edges never accumulate 2x sharpness.
        let useMirror = false;
        if (hasMirrorStroke && symPlane) {
          const sMid = (mid[0] - symPlane.origin[0]) * symPlane.normal[0]
            + (mid[1] - symPlane.origin[1]) * symPlane.normal[1]
            + (mid[2] - symPlane.origin[2]) * symPlane.normal[2];
          if (Math.abs(sMid) > symPlane.seamSnap && sMid * primarySide < 0) {
            useMirror = true;
          }
        }
        const strokeCenter = useMirror && mCenter ? mCenter : brush.center;
        const d = Math.hypot(mid[0] - strokeCenter[0], mid[1] - strokeCenter[1], mid[2] - strokeCenter[2]);
        if (d <= radius) {
          const w = (1 - (d / radius) ** 2) ** 2 * strength;
          if (w <= 1e-9) continue;
          const existing = creaseMap.get(key);
          const nextSharp = Math.min(INFINITE_SHARPNESS, sharp * w + (existing ? existing.sharpness : 0));
          creaseMap.set(key, { edge: [a, b], sharpness: nextSharp });
          const targetSet = useMirror ? mirroredSet : affectedSet;
          targetSet.add(a);
          targetSet.add(b);
        }
      }
    }
  } else {
    const primaryFlatN = normalizeFlatDir(brush.delta);
    const mirrorFlatN = normalizeFlatDir(mDeltaVec);

    for (let i = 0; i < vCount; i++) {
      const p = getPt(cage.positions, i);
      let isSeam = false;
      let useMirror = false;
      if (symPlane) {
        const s0 = (p[0] - symPlane.origin[0]) * symPlane.normal[0]
          + (p[1] - symPlane.origin[1]) * symPlane.normal[1]
          + (p[2] - symPlane.origin[2]) * symPlane.normal[2];
        if (Math.abs(s0) <= symPlane.seamSnap) {
          isSeam = true;
        } else if (hasMirrorStroke && s0 * primarySide < 0) {
          useMirror = true;
        }
      }

      const strokeCenter = useMirror && mCenter ? mCenter : brush.center;
      const strokeDelta = useMirror ? mDeltaVec : brush.delta;
      const flatN = useMirror ? mirrorFlatN : primaryFlatN;

      const d = Math.hypot(p[0] - strokeCenter[0], p[1] - strokeCenter[1], p[2] - strokeCenter[2]);
      if (d <= radius) {
        const t = d / radius;
        const w = (1 - t * t) ** 2 * strength;
        if (w > 1e-9) {
          let dx = 0;
          let dy = 0;
          let dz = 0;
          if (brush.mode === 'grab' && strokeDelta) {
            dx = strokeDelta[0] * w;
            dy = strokeDelta[1] * w;
            dz = strokeDelta[2] * w;
          } else if (brush.mode === 'inflate') {
            const mag = radius * 0.25 * w;
            dx = vNorm[3 * i] * mag;
            dy = vNorm[3 * i + 1] * mag;
            dz = vNorm[3 * i + 2] * mag;
          } else if (brush.mode === 'smooth' && neighbors[i].size > 0) {
            let ax = 0, ay = 0, az = 0;
            for (const nb of neighbors[i]) {
              const q = getPt(cage.positions, nb);
              ax += q[0]; ay += q[1]; az += q[2];
            }
            const inv = 1 / neighbors[i].size;
            dx = (ax * inv - p[0]) * w;
            dy = (ay * inv - p[1]) * w;
            dz = (az * inv - p[2]) * w;
          } else if (brush.mode === 'flatten') {
            const signed = (p[0] - strokeCenter[0]) * flatN[0]
              + (p[1] - strokeCenter[1]) * flatN[1]
              + (p[2] - strokeCenter[2]) * flatN[2];
            dx = -signed * flatN[0] * w;
            dy = -signed * flatN[1] * w;
            dz = -signed * flatN[2] * w;
          }

          let nx = p[0] + dx;
          let ny = p[1] + dy;
          let nz = p[2] + dz;
          if (isSeam && symPlane) {
            const snapped = projectPointOntoPlane([nx, ny, nz], symPlane.origin, symPlane.normal);
            nx = snapped[0];
            ny = snapped[1];
            nz = snapped[2];
          }
          nextPos[3 * i] = nx;
          nextPos[3 * i + 1] = ny;
          nextPos[3 * i + 2] = nz;
          maxDisp = Math.max(maxDisp, Math.hypot(nx - p[0], ny - p[1], nz - p[2]));
          (useMirror ? mirroredSet : affectedSet).add(i);
          continue;
        }
      }

      // Keep untouched seam vertices pinned on the symmetry plane.
      if (isSeam && symPlane) {
        const snapped = projectPointOntoPlane(p, symPlane.origin, symPlane.normal);
        nextPos[3 * i] = snapped[0];
        nextPos[3 * i + 1] = snapped[1];
        nextPos[3 * i + 2] = snapped[2];
      }
    }
  }

  // Also pin seam vertices in crease mode when symmetry is active.
  if (brush.mode === 'crease' && symPlane) {
    for (let i = 0; i < vCount; i++) {
      const p0 = getPt(cage.positions, i);
      const s0 = (p0[0] - symPlane.origin[0]) * symPlane.normal[0]
        + (p0[1] - symPlane.origin[1]) * symPlane.normal[1]
        + (p0[2] - symPlane.origin[2]) * symPlane.normal[2];
      if (Math.abs(s0) <= symPlane.seamSnap) {
        const snapped = projectPointOntoPlane(p0, symPlane.origin, symPlane.normal);
        nextPos[3 * i] = snapped[0];
        nextPos[3 * i + 1] = snapped[1];
        nextPos[3 * i + 2] = snapped[2];
      }
    }
  }

  const nextWeightedCreases = Array.from(creaseMap.values());

  return {
    cage: {
      ...cage,
      positions: Array.from(nextPos),
      ...(nextWeightedCreases.length ? { weightedCreases: nextWeightedCreases } : {}),
    },
    affectedVertexIndices: Array.from(affectedSet),
    mirroredVertexIndices: Array.from(mirroredSet),
    maxDisplacementMM: maxDisp,
  };
}

/**
 * Creates a live SubD ↔ NURBS parametric session with persistent TNP v3 face provenance.
 * Every control-cage edit or sculpting stroke rebuilds the exact NURBS B-Rep and propagates
 * stable `subd.face.<k>` IDs to downstream parametric features (`extrude`/`fillet`/`shell`)
 * within the `< 300 ms` interactive rebuild budget.
 */
export function createSubdParametricSession(
  initialCage: SemiSharpSubdCage,
  options: SubdToNurbsBridgeOptions & { readonly interactiveBudgetMs?: number } = {},
): SubdParametricSession {
  const budgetMs = options.interactiveBudgetMs ?? 300;
  let revision = 0;
  let currentCage: SemiSharpSubdCage = initialCage;
  let prevMap = new Map<string, readonly string[]>();

  const buildUpdate = (cage: SemiSharpSubdCage): SubdParametricUpdate => {
    const t0 = performance.now();
    const result = subdToNurbsBridge(cage, options);
    const elapsedMs = Math.max(0, performance.now() - t0);
    revision++;
    currentCage = cage;

    const tnpMappings: SubdTnpFaceMapping[] = [];
    const nextMap = new Map<string, readonly string[]>();
    let resolvedCount = 0;
    for (let fi = 0; fi < cage.faces.length; fi++) {
      const stableTnpId = `subd.face.${fi}`;
      const brepFaceIds = result.cageFaceToBrepFaces[fi] ?? [];
      const previousBrepFaceIds = prevMap.get(stableTnpId) ?? [];
      if (brepFaceIds.length > 0) resolvedCount++;
      nextMap.set(stableTnpId, brepFaceIds);
      tnpMappings.push({
        cageFaceIndex: fi,
        stableTnpId,
        brepFaceIds,
        previousBrepFaceIds,
      });
    }
    prevMap = nextMap;

    return {
      revision,
      cage,
      result,
      tnpMappings,
      resolvedRatio: cage.faces.length > 0 ? resolvedCount / cage.faces.length : 1,
      elapsedMs,
      withinInteractiveBudget: elapsedMs < budgetMs,
    };
  };

  let latest = buildUpdate(initialCage);

  return {
    get revision() { return revision; },
    get cage() { return currentCage; },
    get latest() { return latest; },
    resolveFace(stableTnpId: string): readonly string[] {
      return prevMap.get(stableTnpId) ?? [];
    },
    updateCage(nextCage: SemiSharpSubdCage): SubdParametricUpdate {
      latest = buildUpdate(nextCage);
      return latest;
    },
    applyBrush(brush: SubdSculptBrushSpec) {
      const sculpt = applySubdSculptBrush(currentCage, brush);
      latest = buildUpdate(sculpt.cage);
      return { sculpt, update: latest };
    },
  };
}
