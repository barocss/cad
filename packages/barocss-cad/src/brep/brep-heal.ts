import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import type { Point, Surface } from '../types.js';
import {
  analyticCone,
  analyticCylinder,
  analyticPlane,
  analyticSphere,
  analyticTorus,
  type AnalyticSurfaceDescriptor,
  type AnalyticSurfaceKind,
} from './analytic-descriptor.js';
import {
  BrepError,
  checkBrep,
  growEdgeTolerance,
  growVertexTolerance,
  type Brep,
  type BrepBody,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
  type BrepShell,
  type BrepVertex,
} from './brep-core.js';

export interface AnalyticSimplificationOptions {
  readonly toleranceMM?: number;
  readonly sampleGrid?: number;
  readonly mergeSplitCylinders?: boolean;
}

export interface AnalyticSurfaceFit {
  readonly descriptor: AnalyticSurfaceDescriptor;
  readonly maxErrorMM: number;
  readonly rmsErrorMM: number;
}

export interface SplitCylinderPair {
  readonly faceIds: readonly [string, string];
  readonly axisOrigin: Point;
  readonly axisDirection: Point;
  readonly radius: number;
  readonly outward: 1 | -1;
  readonly sharedEdgeIds: readonly string[];
}

export interface SimplifyAnalyticFacesResult {
  readonly brep: Brep;
  readonly simplifiedCount: number;
  readonly alreadyAnalyticCount: number;
  readonly remainingNurbsCount: number;
  readonly byKind: Readonly<Record<AnalyticSurfaceKind, number>>;
  readonly faceFits: Readonly<Record<string, AnalyticSurfaceFit>>;
  readonly splitCylinderPairs: readonly SplitCylinderPair[];
}

export interface BrepHealthSummary {
  readonly valid: boolean;
  readonly bodyCount: number;
  readonly shellCount: number;
  readonly closedShellCount: number;
  readonly openShellCount: number;
  readonly faceCount: number;
  readonly analyticFaceCount: number;
  readonly nurbsFaceCount: number;
  readonly facetFaceCount: number;
  readonly edgeCount: number;
  readonly openBoundaryEdgeCount: number;
  readonly zeroLengthEdgeCount: number;
  readonly microSliverFaceCount: number;
  readonly maxVertexToleranceMM: number;
  readonly maxEdgeToleranceMM: number;
  readonly issueCount: number;
}

export interface HealBrepOptions {
  readonly stitchToleranceMM?: number;
  readonly sliverThresholdMM?: number;
  readonly zeroEdgeToleranceMM?: number;
  readonly analyticToleranceMM?: number;
  readonly simplifyAnalytics?: boolean;
  readonly removeSlivers?: boolean;
  readonly collapseZeroLengthEdges?: boolean;
  readonly stitchGaps?: boolean;
  readonly mergeSplitCylinders?: boolean;
}

export interface StitchedEdgePair {
  readonly keptEdgeId: string;
  readonly mergedEdgeId: string;
  readonly gapMM: number;
  readonly newToleranceMM: number;
}

export interface MergedVertexRecord {
  readonly keptVertexId: string;
  readonly mergedVertexId: string;
  readonly distanceMM: number;
}

export interface HealBrepResult {
  readonly brep: Brep;
  readonly before: BrepHealthSummary;
  readonly after: BrepHealthSummary;
  readonly checkReport: BrepCheckReport;
  readonly collapsedZeroLengthEdges: readonly string[];
  readonly removedSliverFaces: readonly string[];
  readonly stitchedEdgePairs: readonly StitchedEdgePair[];
  readonly mergedVertices: readonly MergedVertexRecord[];
  readonly analyticSimplification: SimplifyAnalyticFacesResult | null;
}

interface SampledSurfacePoint {
  readonly point: Point;
  readonly normal: Point;
  readonly u: number;
  readonly v: number;
}

interface Circle2DFit {
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly maxError: number;
  readonly rmsError: number;
}

function clampNumber(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function safeUnitVec(v: Point): Point | null {
  const length = len(v);
  if (!Number.isFinite(length) || length <= 1e-12) return null;
  return unit(v);
}

function orthonormalBasisFromAxis(axis: Point): { readonly u: Point; readonly v: Point } {
  const ref: Point = Math.abs(axis[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(axis, ref));
  const v = unit(cross(axis, u));
  return { u, v };
}

function solveLinearSystem(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const a: number[][] = [];
  for (let i = 0; i < n; i++) {
    a.push([...matrix[i], rhs[i]]);
  }
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(a[col][col]);
    for (let row = col + 1; row < n; row++) {
      const candidate = Math.abs(a[row][col]);
      if (candidate > pivotAbs) {
        pivotAbs = candidate;
        pivotRow = row;
      }
    }
    if (!Number.isFinite(pivotAbs) || pivotAbs <= 1e-14) return null;
    if (pivotRow !== col) {
      const tmp = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmp;
    }
    const diag = a[col][col];
    for (let j = col; j <= n; j++) a[col][j] /= diag;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) {
        a[row][j] -= factor * a[col][j];
      }
    }
  }
  const result: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(a[i][n])) return null;
    result.push(a[i][n]);
  }
  return result;
}

function jacobiSymmetric3x3(mat: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]]): {
  readonly values: [number, number, number];
  readonly vectors: [Point, Point, Point];
} {
  const a: number[][] = [
    [mat[0][0], mat[0][1], mat[0][2]],
    [mat[1][0], mat[1][1], mat[1][2]],
    [mat[2][0], mat[2][1], mat[2][2]],
  ];
  const v: number[][] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let iter = 0; iter < 32; iter++) {
    let p = 0;
    let q = 1;
    let maxOff = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > maxOff) {
      p = 0;
      q = 2;
      maxOff = Math.abs(a[0][2]);
    }
    if (Math.abs(a[1][2]) > maxOff) {
      p = 1;
      q = 2;
      maxOff = Math.abs(a[1][2]);
    }
    if (maxOff <= 1e-15) break;
    const diff = a[q][q] - a[p][p];
    const t = Math.abs(a[p][q]) < 1e-30
      ? 0
      : Math.abs(diff) < 1e-30
        ? (a[p][q] >= 0 ? 1 : -1)
        : (() => {
            const phi = diff / (2 * a[p][q]);
            return 1 / (Math.abs(phi) + Math.sqrt(phi * phi + 1)) * (phi < 0 ? -1 : 1);
          })();
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    const app = a[p][p];
    const aqq = a[q][q];
    const apq = a[p][q];
    a[p][p] = app - t * apq;
    a[q][q] = aqq + t * apq;
    a[p][q] = 0;
    a[q][p] = 0;
    for (let r = 0; r < 3; r++) {
      if (r !== p && r !== q) {
        const arp = a[r][p];
        const arq = a[r][q];
        a[r][p] = c * arp - s * arq;
        a[p][r] = a[r][p];
        a[r][q] = s * arp + c * arq;
        a[q][r] = a[r][q];
      }
      const vrp = v[r][p];
      const vrq = v[r][q];
      v[r][p] = c * vrp - s * vrq;
      v[r][q] = s * vrp + c * vrq;
    }
  }
  const pairs: { value: number; vec: Point }[] = [
    { value: a[0][0], vec: [v[0][0], v[1][0], v[2][0]] },
    { value: a[1][1], vec: [v[0][1], v[1][1], v[2][1]] },
    { value: a[2][2], vec: [v[0][2], v[1][2], v[2][2]] },
  ];
  pairs.sort((lhs, rhs) => lhs.value - rhs.value);
  return {
    values: [pairs[0].value, pairs[1].value, pairs[2].value],
    vectors: [pairs[0].vec, pairs[1].vec, pairs[2].vec],
  };
}

function fitCircle2D(points: readonly (readonly [number, number])[]): Circle2DFit | null {
  if (points.length < 3) return null;
  let meanX = 0;
  let meanY = 0;
  for (let i = 0; i < points.length; i++) {
    meanX += points[i][0];
    meanY += points[i][1];
  }
  meanX /= points.length;
  meanY /= points.length;

  const ata = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const atb = [0, 0, 0];
  for (let i = 0; i < points.length; i++) {
    const x = points[i][0] - meanX;
    const y = points[i][1] - meanY;
    const row = [2 * x, 2 * y, 1];
    const rhs = x * x + y * y;
    for (let r = 0; r < 3; r++) {
      atb[r] += row[r] * rhs;
      for (let c = 0; c < 3; c++) {
        ata[r][c] += row[r] * row[c];
      }
    }
  }
  const sol = solveLinearSystem(ata, atb);
  if (!sol) return null;
  const localCx = sol[0];
  const localCy = sol[1];
  const r2 = sol[2] + localCx * localCx + localCy * localCy;
  if (!Number.isFinite(r2) || r2 <= 0) return null;
  const cx = meanX + localCx;
  const cy = meanY + localCy;
  let sumR = 0;
  for (let i = 0; i < points.length; i++) {
    sumR += Math.hypot(points[i][0] - cx, points[i][1] - cy);
  }
  const radius = sumR / points.length;
  if (!Number.isFinite(radius) || radius <= 0) return null;
  let maxError = 0;
  let sumSq = 0;
  for (let i = 0; i < points.length; i++) {
    const err = Math.abs(Math.hypot(points[i][0] - cx, points[i][1] - cy) - radius);
    if (err > maxError) maxError = err;
    sumSq += err * err;
  }
  return { cx, cy, radius, maxError, rmsError: Math.sqrt(sumSq / points.length) };
}

function sampleNurbsSurface(
  surface: Surface,
  sense: 'forward' | 'reversed',
  gridSize: number,
): readonly SampledSurfacePoint[] {
  const domain = surfaceDomain(surface);
  const [u0, u1] = domain.u;
  const [v0, v1] = domain.v;
  const duSpan = u1 - u0;
  const dvSpan = v1 - v0;
  if (duSpan <= 0 || dvSpan <= 0) return [];
  const epsU = Math.max(duSpan * 1e-4, 1e-7);
  const epsV = Math.max(dvSpan * 1e-4, 1e-7);
  const samples: SampledSurfacePoint[] = [];
  const n = clampNumber(Math.floor(gridSize), 5, 11);

  for (let iu = 0; iu < n; iu++) {
    const fracU = 0.05 + (0.9 * iu) / (n - 1);
    const u = u0 + duSpan * fracU;
    const uMinus = Math.max(u0, u - epsU);
    const uPlus = Math.min(u1, u + epsU);
    for (let iv = 0; iv < n; iv++) {
      const fracV = 0.05 + (0.9 * iv) / (n - 1);
      const v = v0 + dvSpan * fracV;
      const vMinus = Math.max(v0, v - epsV);
      const vPlus = Math.min(v1, v + epsV);
      const pt = evaluateSurface(surface, u, v);
      const duVec = sub(evaluateSurface(surface, uPlus, v), evaluateSurface(surface, uMinus, v));
      const dvVec = sub(evaluateSurface(surface, u, vPlus), evaluateSurface(surface, u, vMinus));
      const rawNormal = safeUnitVec(cross(duVec, dvVec));
      if (!rawNormal) continue;
      const normal: Point = sense === 'reversed' ? scale(rawNormal, -1) : rawNormal;
      samples.push({ point: pt, normal, u, v });
    }
  }
  return samples;
}

function computeCentroid(samples: readonly SampledSurfacePoint[]): Point {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < samples.length; i++) {
    sx += samples[i].point[0];
    sy += samples[i].point[1];
    sz += samples[i].point[2];
  }
  const inv = samples.length > 0 ? 1 / samples.length : 1;
  return [sx * inv, sy * inv, sz * inv];
}

function tryFitPlane(samples: readonly SampledSurfacePoint[], toleranceMM: number): AnalyticSurfaceFit | null {
  if (samples.length < 3) return null;
  const centroid = computeCentroid(samples);
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < samples.length; i++) {
    nx += samples[i].normal[0];
    ny += samples[i].normal[1];
    nz += samples[i].normal[2];
  }
  let normal = safeUnitVec([nx, ny, nz]);
  if (!normal) {
    const cov: [[number, number, number], [number, number, number], [number, number, number]] = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    for (let i = 0; i < samples.length; i++) {
      const d = sub(samples[i].point, centroid);
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) cov[r][c] += d[r] * d[c];
      }
    }
    const eig = jacobiSymmetric3x3(cov);
    normal = safeUnitVec(eig.vectors[0]);
  }
  if (!normal) return null;
  let maxErrorMM = 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const err = Math.abs(dot(sub(samples[i].point, centroid), normal));
    if (err > maxErrorMM) maxErrorMM = err;
    sumSq += err * err;
  }
  if (maxErrorMM > toleranceMM) return null;
  return {
    descriptor: analyticPlane(centroid, normal),
    maxErrorMM,
    rmsErrorMM: Math.sqrt(sumSq / samples.length),
  };
}

function tryFitSphere(samples: readonly SampledSurfacePoint[], toleranceMM: number): AnalyticSurfaceFit | null {
  if (samples.length < 4) return null;
  const centroid = computeCentroid(samples);
  const ata = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const atb = [0, 0, 0, 0];
  for (let i = 0; i < samples.length; i++) {
    const d = sub(samples[i].point, centroid);
    const row = [2 * d[0], 2 * d[1], 2 * d[2], 1];
    const rhs = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    for (let r = 0; r < 4; r++) {
      atb[r] += row[r] * rhs;
      for (let c = 0; c < 4; c++) ata[r][c] += row[r] * row[c];
    }
  }
  const sol = solveLinearSystem(ata, atb);
  if (!sol) return null;
  const center: Point = [centroid[0] + sol[0], centroid[1] + sol[1], centroid[2] + sol[2]];
  let sumR = 0;
  for (let i = 0; i < samples.length; i++) {
    sumR += dist(samples[i].point, center);
  }
  const radius = sumR / samples.length;
  if (!Number.isFinite(radius) || radius <= toleranceMM * 2) return null;
  let maxErrorMM = 0;
  let sumSq = 0;
  let outwardVote = 0;
  for (let i = 0; i < samples.length; i++) {
    const radial = sub(samples[i].point, center);
    const r = len(radial);
    const err = Math.abs(r - radius);
    if (err > maxErrorMM) maxErrorMM = err;
    sumSq += err * err;
    if (r > 1e-12) outwardVote += dot(samples[i].normal, scale(radial, 1 / r));
  }
  if (maxErrorMM > toleranceMM) return null;
  const outward: 1 | -1 = outwardVote >= 0 ? 1 : -1;
  return {
    descriptor: analyticSphere(center, radius, outward),
    maxErrorMM,
    rmsErrorMM: Math.sqrt(sumSq / samples.length),
  };
}

function fitCylinderWithAxis(
  samples: readonly SampledSurfacePoint[],
  centroid: Point,
  axis: Point,
  toleranceMM: number,
): AnalyticSurfaceFit | null {
  const { u, v } = orthonormalBasisFromAxis(axis);
  const projected: [number, number][] = [];
  for (let i = 0; i < samples.length; i++) {
    const d = sub(samples[i].point, centroid);
    projected.push([dot(d, u), dot(d, v)]);
  }
  const circle = fitCircle2D(projected);
  if (!circle || circle.radius <= toleranceMM * 2 || circle.maxError > toleranceMM) return null;
  const origin = add(centroid, add(scale(u, circle.cx), scale(v, circle.cy)));
  let outwardVote = 0;
  let maxNormalAxisDot = 0;
  for (let i = 0; i < samples.length; i++) {
    const rel = sub(samples[i].point, origin);
    const axial = scale(axis, dot(rel, axis));
    const radial = sub(rel, axial);
    const rLen = len(radial);
    if (rLen > 1e-12) outwardVote += dot(samples[i].normal, scale(radial, 1 / rLen));
    const na = Math.abs(dot(samples[i].normal, axis));
    if (na > maxNormalAxisDot) maxNormalAxisDot = na;
  }
  if (maxNormalAxisDot > 0.05) return null;
  const outward: 1 | -1 = outwardVote >= 0 ? 1 : -1;
  return {
    descriptor: analyticCylinder(origin, axis, circle.radius, outward),
    maxErrorMM: circle.maxError,
    rmsErrorMM: circle.rmsError,
  };
}

function tryFitCylinder(samples: readonly SampledSurfacePoint[], toleranceMM: number): AnalyticSurfaceFit | null {
  if (samples.length < 6) return null;
  const centroid = computeCentroid(samples);
  const normalCov: [[number, number, number], [number, number, number], [number, number, number]] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < samples.length; i++) {
    const n = samples[i].normal;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) normalCov[r][c] += n[r] * n[c];
    }
  }
  const eig = jacobiSymmetric3x3(normalCov);
  const candidateAxes: Point[] = [];
  for (let i = 0; i < 3; i++) {
    const u = safeUnitVec(eig.vectors[i]);
    if (u) candidateAxes.push(u);
  }
  let best: AnalyticSurfaceFit | null = null;
  for (let i = 0; i < candidateAxes.length; i++) {
    const fit = fitCylinderWithAxis(samples, centroid, candidateAxes[i], toleranceMM);
    if (fit && (!best || fit.maxErrorMM < best.maxErrorMM)) best = fit;
  }
  return best;
}

function tryFitCone(samples: readonly SampledSurfacePoint[], toleranceMM: number): AnalyticSurfaceFit | null {
  if (samples.length < 6) return null;
  const centroid = computeCentroid(samples);
  // On a cone, every surface normal is orthogonal to the generator (p - apex),
  // so n_i . apex = n_i . p_i.
  const ata = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const atb = [0, 0, 0];
  for (let i = 0; i < samples.length; i++) {
    const n = samples[i].normal;
    const rhs = dot(n, samples[i].point);
    for (let r = 0; r < 3; r++) {
      atb[r] += n[r] * rhs;
      for (let c = 0; c < 3; c++) ata[r][c] += n[r] * n[c];
    }
  }
  const apexSol = solveLinearSystem(ata, atb);
  if (!apexSol) return null;
  const apex: Point = [apexSol[0], apexSol[1], apexSol[2]];

  // Cone axis is orthogonal to (n_i - meanNormal).
  let meanNx = 0;
  let meanNy = 0;
  let meanNz = 0;
  for (let i = 0; i < samples.length; i++) {
    meanNx += samples[i].normal[0];
    meanNy += samples[i].normal[1];
    meanNz += samples[i].normal[2];
  }
  const invLen = 1 / samples.length;
  const meanN: Point = [meanNx * invLen, meanNy * invLen, meanNz * invLen];
  const nCov: [[number, number, number], [number, number, number], [number, number, number]] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < samples.length; i++) {
    const dn = sub(samples[i].normal, meanN);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) nCov[r][c] += dn[r] * dn[c];
    }
  }
  const eig = jacobiSymmetric3x3(nCov);
  let axis = safeUnitVec(eig.vectors[0]);
  if (!axis) return null;
  if (dot(sub(centroid, apex), axis) < 0) axis = scale(axis, -1);

  let angleSum = 0;
  let angleCount = 0;
  let minHeight = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const rel = sub(samples[i].point, apex);
    const h = dot(rel, axis);
    if (h <= 1e-9) return null;
    if (h < minHeight) minHeight = h;
    const radial = len(sub(rel, scale(axis, h)));
    angleSum += Math.atan2(radial, h);
    angleCount++;
  }
  if (angleCount < 6) return null;
  const halfAngle = angleSum / angleCount;
  if (!Number.isFinite(halfAngle) || halfAngle <= 1e-4 || halfAngle >= Math.PI / 2 - 1e-4) return null;

  const cosA = Math.cos(halfAngle);
  const sinA = Math.sin(halfAngle);
  let maxErrorMM = 0;
  let sumSq = 0;
  let outwardVote = 0;
  for (let i = 0; i < samples.length; i++) {
    const rel = sub(samples[i].point, apex);
    const h = dot(rel, axis);
    const radialVec = sub(rel, scale(axis, h));
    const radial = len(radialVec);
    const err = Math.abs(radial * cosA - h * sinA);
    if (err > maxErrorMM) maxErrorMM = err;
    sumSq += err * err;
    if (radial > 1e-12) {
      const radialUnit = scale(radialVec, 1 / radial);
      const expectedOutward = add(scale(radialUnit, cosA), scale(axis, -sinA));
      outwardVote += dot(samples[i].normal, expectedOutward);
    }
  }
  if (maxErrorMM > toleranceMM) return null;
  const outward: 1 | -1 = outwardVote >= 0 ? 1 : -1;
  const refHeight = Math.max(0, minHeight);
  const origin = add(apex, scale(axis, refHeight));
  const radius = refHeight * Math.tan(halfAngle);
  return {
    descriptor: analyticCone(origin, axis, radius, halfAngle, outward),
    maxErrorMM,
    rmsErrorMM: Math.sqrt(sumSq / samples.length),
  };
}

function tryFitTorusWithAxis(
  samples: readonly SampledSurfacePoint[],
  centroid: Point,
  axis: Point,
  toleranceMM: number,
): AnalyticSurfaceFit | null {
  const { u, v } = orthonormalBasisFromAxis(axis);
  // For every sample on a torus with axis line O + t*axis, the normal is coplanar with the axis:
  // dot(O - p_i, axis x n_i) = 0.
  const ata = [
    [0, 0],
    [0, 0],
  ];
  const atb = [0, 0];
  let validRows = 0;
  for (let i = 0; i < samples.length; i++) {
    const m = cross(axis, samples[i].normal);
    const mLen = len(m);
    if (mLen <= 1e-8) continue;
    const mu = dot(m, u) / mLen;
    const mv = dot(m, v) / mLen;
    const rel = sub(samples[i].point, centroid);
    const rhs = dot(rel, m) / mLen;
    ata[0][0] += mu * mu;
    ata[0][1] += mu * mv;
    ata[1][0] += mv * mu;
    ata[1][1] += mv * mv;
    atb[0] += mu * rhs;
    atb[1] += mv * rhs;
    validRows++;
  }
  if (validRows < 4) return null;
  const offsetSol = solveLinearSystem(ata, atb);
  if (!offsetSol) return null;
  const axisOrigin = add(centroid, add(scale(u, offsetSol[0]), scale(v, offsetSol[1])));

  const meridianPoints: [number, number][] = [];
  for (let i = 0; i < samples.length; i++) {
    const rel = sub(samples[i].point, axisOrigin);
    const z = dot(rel, axis);
    const rho = len(sub(rel, scale(axis, z)));
    meridianPoints.push([rho, z]);
  }
  const circle = fitCircle2D(meridianPoints);
  if (!circle) return null;
  const majorRadius = circle.cx;
  const minorRadius = circle.radius;
  if (majorRadius <= toleranceMM * 2 || minorRadius <= toleranceMM * 2 || circle.maxError > toleranceMM) {
    return null;
  }
  const center = add(axisOrigin, scale(axis, circle.cy));
  let outwardVote = 0;
  for (let i = 0; i < samples.length; i++) {
    const rel = sub(samples[i].point, center);
    const z = dot(rel, axis);
    const radialVec = sub(rel, scale(axis, z));
    const rho = len(radialVec);
    if (rho <= 1e-12) continue;
    const tubeCenter = add(center, scale(radialVec, majorRadius / rho));
    const toPoint = safeUnitVec(sub(samples[i].point, tubeCenter));
    if (toPoint) outwardVote += dot(samples[i].normal, toPoint);
  }
  const outward: 1 | -1 = outwardVote >= 0 ? 1 : -1;
  return {
    descriptor: analyticTorus(center, axis, majorRadius, minorRadius, outward),
    maxErrorMM: circle.maxError,
    rmsErrorMM: circle.rmsError,
  };
}

function collectTorusCandidateAxes(
  surface: Surface,
  samples: readonly SampledSurfacePoint[],
  centroid: Point,
): readonly Point[] {
  const candidates: Point[] = [];
  const cov: [[number, number, number], [number, number, number], [number, number, number]] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < samples.length; i++) {
    const d = sub(samples[i].point, centroid);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) cov[r][c] += d[r] * d[c];
    }
  }
  const eig = jacobiSymmetric3x3(cov);
  for (let i = 0; i < 3; i++) {
    const vec = safeUnitVec(eig.vectors[i]);
    if (vec) candidates.push(vec);
  }

  // Also sample iso-curve plane normals (for NURBS tori, one iso family lies in planes orthogonal to the axis).
  const domain = surfaceDomain(surface);
  const uMid = 0.5 * (domain.u[0] + domain.u[1]);
  const vMid = 0.5 * (domain.v[0] + domain.v[1]);
  const u1 = domain.u[0] + 0.15 * (domain.u[1] - domain.u[0]);
  const u2 = domain.u[0] + 0.5 * (domain.u[1] - domain.u[0]);
  const u3 = domain.u[0] + 0.85 * (domain.u[1] - domain.u[0]);
  const v1 = domain.v[0] + 0.15 * (domain.v[1] - domain.v[0]);
  const v2 = domain.v[0] + 0.5 * (domain.v[1] - domain.v[0]);
  const v3 = domain.v[0] + 0.85 * (domain.v[1] - domain.v[0]);

  const uIsoNormal = safeUnitVec(
    cross(
      sub(evaluateSurface(surface, u2, vMid), evaluateSurface(surface, u1, vMid)),
      sub(evaluateSurface(surface, u3, vMid), evaluateSurface(surface, u1, vMid)),
    ),
  );
  if (uIsoNormal) candidates.push(uIsoNormal);

  const vIsoNormal = safeUnitVec(
    cross(
      sub(evaluateSurface(surface, uMid, v2), evaluateSurface(surface, uMid, v1)),
      sub(evaluateSurface(surface, uMid, v3), evaluateSurface(surface, uMid, v1)),
    ),
  );
  if (vIsoNormal) candidates.push(vIsoNormal);

  candidates.push([1, 0, 0], [0, 1, 0], [0, 0, 1]);
  return candidates;
}

function tryFitTorus(
  surface: Surface,
  samples: readonly SampledSurfacePoint[],
  toleranceMM: number,
): AnalyticSurfaceFit | null {
  if (samples.length < 9) return null;
  const centroid = computeCentroid(samples);
  const axes = collectTorusCandidateAxes(surface, samples, centroid);
  let best: AnalyticSurfaceFit | null = null;
  for (let i = 0; i < axes.length; i++) {
    const fit = tryFitTorusWithAxis(samples, centroid, axes[i], toleranceMM);
    if (fit && (!best || fit.maxErrorMM < best.maxErrorMM)) best = fit;
  }
  return best;
}

/**
 * Classifies a NURBS surface as an exact analytic surface (plane, sphere, cylinder, cone, or torus)
 * when sampled surface points and normals match within `toleranceMM`.
 */
export function classifyNurbsAnalyticSurface(
  surface: Surface,
  sense: 'forward' | 'reversed' = 'forward',
  options: AnalyticSimplificationOptions = {},
): AnalyticSurfaceFit | null {
  const toleranceMM = options.toleranceMM ?? 1e-4;
  const sampleGrid = options.sampleGrid ?? 7;
  const samples = sampleNurbsSurface(surface, sense, sampleGrid);
  if (samples.length < 4) return null;

  const planeFit = tryFitPlane(samples, toleranceMM);
  if (planeFit) return planeFit;

  const sphereFit = tryFitSphere(samples, toleranceMM);
  if (sphereFit) return sphereFit;

  const cylinderFit = tryFitCylinder(samples, toleranceMM);
  if (cylinderFit) return cylinderFit;

  const coneFit = tryFitCone(samples, toleranceMM);
  if (coneFit) return coneFit;

  const torusFit = tryFitTorus(surface, samples, toleranceMM);
  if (torusFit) return torusFit;

  return null;
}

function detectSplitCylinderPairs(
  brep: Brep,
  faces: readonly BrepFace[],
  toleranceMM: number,
): readonly SplitCylinderPair[] {
  const faceById = new Map<string, BrepFace>();
  for (let i = 0; i < faces.length; i++) faceById.set(faces[i].id, faces[i]);

  const loopToFace = new Map<string, string>();
  for (let i = 0; i < brep.loops.length; i++) {
    loopToFace.set(brep.loops[i].id, brep.loops[i].face);
  }

  const edgeToFaces = new Map<string, Set<string>>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    const faceId = loopToFace.get(coedge.loop);
    if (!faceId) continue;
    let set = edgeToFaces.get(coedge.edge);
    if (!set) {
      set = new Set<string>();
      edgeToFaces.set(coedge.edge, set);
    }
    set.add(faceId);
  }

  const pairEdges = new Map<string, string[]>();
  for (const [edgeId, adjacentFaces] of edgeToFaces.entries()) {
    const ids = Array.from(adjacentFaces);
    if (ids.length < 2) continue;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i] < ids[j] ? ids[i] : ids[j];
        const b = ids[i] < ids[j] ? ids[j] : ids[i];
        const key = `${a}\0${b}`;
        let list = pairEdges.get(key);
        if (!list) {
          list = [];
          pairEdges.set(key, list);
        }
        list.push(edgeId);
      }
    }
  }

  const pairs: SplitCylinderPair[] = [];
  for (const [key, sharedEdgeIds] of pairEdges.entries()) {
    const sep = key.indexOf('\0');
    const idA = key.slice(0, sep);
    const idB = key.slice(sep + 1);
    const faceA = faceById.get(idA);
    const faceB = faceById.get(idB);
    if (!faceA?.analytic || !faceB?.analytic) continue;
    if (faceA.analytic.kind !== 'cylinder' || faceB.analytic.kind !== 'cylinder') continue;
    const cylA = faceA.analytic;
    const cylB = faceB.analytic;
    if (cylA.outward !== cylB.outward) continue;
    if (Math.abs(cylA.radius - cylB.radius) > toleranceMM) continue;
    if (Math.abs(dot(cylA.axis, cylB.axis)) < 1 - 1e-5) continue;
    const diff = sub(cylB.origin, cylA.origin);
    const perp = sub(diff, scale(cylA.axis, dot(diff, cylA.axis)));
    if (len(perp) > toleranceMM * 10) continue;
    pairs.push({
      faceIds: [idA, idB],
      axisOrigin: cylA.origin,
      axisDirection: cylA.axis,
      radius: 0.5 * (cylA.radius + cylB.radius),
      outward: cylA.outward,
      sharedEdgeIds,
    });
  }
  return pairs;
}

/**
 * Detects NURBS faces on a B-Rep that match exact analytic surfaces (plane, cylinder, cone,
 * sphere, or torus) within tolerance and attaches exact `AnalyticSurfaceDescriptor` metadata.
 */
export function simplifyAnalyticFaces(
  brep: Brep,
  options: AnalyticSimplificationOptions = {},
): SimplifyAnalyticFacesResult {
  const toleranceMM = options.toleranceMM ?? 1e-4;
  const byKind: Record<AnalyticSurfaceKind, number> = {
    plane: 0,
    cylinder: 0,
    cone: 0,
    sphere: 0,
    torus: 0,
  };
  const faceFits: Record<string, AnalyticSurfaceFit> = {};
  let simplifiedCount = 0;
  let alreadyAnalyticCount = 0;
  let remainingNurbsCount = 0;

  const updatedFaces: BrepFace[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    if (face.analytic) {
      alreadyAnalyticCount++;
      byKind[face.analytic.kind]++;
      updatedFaces.push(face);
      continue;
    }
    if (face.surface.kind === 'facets') {
      updatedFaces.push(face);
      continue;
    }
    const fit = classifyNurbsAnalyticSurface(face.surface, face.sense, options);
    if (fit) {
      simplifiedCount++;
      byKind[fit.descriptor.kind]++;
      faceFits[face.id] = fit;
      updatedFaces.push({ ...face, analytic: fit.descriptor });
    } else {
      remainingNurbsCount++;
      updatedFaces.push(face);
    }
  }

  const nextBrep: Brep = { ...brep, faces: updatedFaces };
  const splitCylinderPairs = options.mergeSplitCylinders === false
    ? []
    : detectSplitCylinderPairs(nextBrep, updatedFaces, toleranceMM);

  return {
    brep: nextBrep,
    simplifiedCount,
    alreadyAnalyticCount,
    remainingNurbsCount,
    byKind,
    faceFits,
    splitCylinderPairs,
  };
}

function estimateEdgeArcLength(edge: BrepEdge, samples = 8): number {
  const [t0, t1] = curveDomain(edge.curve);
  let total = 0;
  let prev = evaluateCurve(edge.curve, t0);
  for (let i = 1; i <= samples; i++) {
    const t = t0 + ((t1 - t0) * i) / samples;
    const curr = evaluateCurve(edge.curve, t);
    total += dist(prev, curr);
    prev = curr;
  }
  return total;
}

function findOuterLoop(
  face: BrepFace,
  loopById: ReadonlyMap<string, BrepLoop>,
): BrepLoop | undefined {
  let fallback: BrepLoop | undefined;
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopById.get(face.loops[li]);
    if (!loop) continue;
    if (loop.kind === 'outer') return loop;
    if (!fallback) fallback = loop;
  }
  return fallback;
}

function isValidClosedSingleEdgeLoop(
  loop: BrepLoop,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  edgeById: ReadonlyMap<string, BrepEdge>,
  zeroEdgeToleranceMM: number,
): boolean {
  if (loop.coedges.length !== 1) return false;
  const coedge = coedgeById.get(loop.coedges[0]);
  if (!coedge) return false;
  const edge = edgeById.get(coedge.edge);
  if (!edge) return false;
  const [t0, t1] = curveDomain(edge.curve);
  const p0 = evaluateCurve(edge.curve, t0);
  const p1 = evaluateCurve(edge.curve, t1);
  const closeTol = Math.max(1e-4, edge.tolerance * 2, zeroEdgeToleranceMM * 2);
  if (dist(p0, p1) > closeTol) return false;
  return estimateEdgeArcLength(edge, 16) > zeroEdgeToleranceMM;
}

function estimateFaceSliverMetrics(
  face: BrepFace,
  _brep: Brep,
  loopById: ReadonlyMap<string, BrepLoop>,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  edgeById: ReadonlyMap<string, BrepEdge>,
): { readonly perimeterMM: number; readonly estimatedAreaMM2: number; readonly widthMM: number } {
  let perimeterMM = 0;
  const polygon: Point[] = [];
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopById.get(face.loops[li]);
    if (!loop) continue;
    // Subdivide 1-edge and 2-edge curved outer loops (e.g. closed 360-deg circular disk caps)
    // with >= 8 samples so their polygon area & width are accurately measured (#3662).
    const samplesPerEdge = loop.kind === 'outer'
      ? (loop.coedges.length === 1 ? 16 : loop.coedges.length === 2 ? 8 : 2)
      : 0;
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const coedge = coedgeById.get(loop.coedges[ci]);
      if (!coedge) continue;
      const edge = edgeById.get(coedge.edge);
      if (!edge) continue;
      perimeterMM += estimateEdgeArcLength(edge, Math.max(8, samplesPerEdge));
      if (loop.kind === 'outer') {
        const [t0, t1] = curveDomain(edge.curve);
        const span = t1 - t0;
        for (let s = 0; s < samplesPerEdge; s++) {
          const frac = s / samplesPerEdge;
          const t = coedge.sense === 'forward' ? t0 + span * frac : t1 - span * frac;
          polygon.push(evaluateCurve(edge.curve, t));
        }
      }
    }
  }
  if (polygon.length < 3 || perimeterMM <= 1e-12) {
    return { perimeterMM, estimatedAreaMM2: 0, widthMM: 0 };
  }
  const anchor = polygon[0];
  let areaSum = 0;
  for (let i = 1; i < polygon.length - 1; i++) {
    const tri = cross(sub(polygon[i], anchor), sub(polygon[i + 1], anchor));
    areaSum += 0.5 * len(tri);
  }
  // Effective strip width: for a thin rectangle of L x w, 2 * area / perimeter ~= w.
  const widthMM = (2 * areaSum) / perimeterMM;
  return { perimeterMM, estimatedAreaMM2: areaSum, widthMM };
}

function inspectBrepHealthWithReport(
  brep: Brep,
  options: HealBrepOptions,
  report: BrepCheckReport,
): BrepHealthSummary {
  const sliverThresholdMM = options.sliverThresholdMM ?? 0.01;
  const zeroEdgeToleranceMM = options.zeroEdgeToleranceMM ?? 1e-5;

  const loopById = new Map<string, BrepLoop>();
  for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
  const coedgeById = new Map<string, BrepCoedge>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeById.set(brep.coedges[i].id, brep.coedges[i]);
  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);

  const edgeUseCount = new Map<string, number>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const edgeId = brep.coedges[i].edge;
    edgeUseCount.set(edgeId, (edgeUseCount.get(edgeId) ?? 0) + 1);
  }

  let openBoundaryEdgeCount = 0;
  let zeroLengthEdgeCount = 0;
  let maxEdgeToleranceMM = 0;
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    if ((edgeUseCount.get(edge.id) ?? 0) === 1) openBoundaryEdgeCount++;
    if (estimateEdgeArcLength(edge) <= zeroEdgeToleranceMM) zeroLengthEdgeCount++;
    if (edge.tolerance > maxEdgeToleranceMM) maxEdgeToleranceMM = edge.tolerance;
  }

  let maxVertexToleranceMM = 0;
  for (let i = 0; i < brep.vertices.length; i++) {
    if (brep.vertices[i].tolerance > maxVertexToleranceMM) {
      maxVertexToleranceMM = brep.vertices[i].tolerance;
    }
  }

  let analyticFaceCount = 0;
  let nurbsFaceCount = 0;
  let facetFaceCount = 0;
  let microSliverFaceCount = 0;
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    if (face.analytic) analyticFaceCount++;
    if (face.surface.kind === 'facets') {
      facetFaceCount++;
    } else if (!face.analytic) {
      nurbsFaceCount++;
    }
    const metrics = estimateFaceSliverMetrics(face, brep, loopById, coedgeById, edgeById);
    if (metrics.widthMM < sliverThresholdMM) microSliverFaceCount++;
  }

  let closedShellCount = 0;
  let openShellCount = 0;
  for (let i = 0; i < brep.shells.length; i++) {
    if (brep.shells[i].closed) closedShellCount++;
    else openShellCount++;
  }

  return {
    valid: report.valid,
    bodyCount: brep.bodies.length,
    shellCount: brep.shells.length,
    closedShellCount,
    openShellCount,
    faceCount: brep.faces.length,
    analyticFaceCount,
    nurbsFaceCount,
    facetFaceCount,
    edgeCount: brep.edges.length,
    openBoundaryEdgeCount,
    zeroLengthEdgeCount,
    microSliverFaceCount,
    maxVertexToleranceMM,
    maxEdgeToleranceMM,
    issueCount: report.issues.length,
  };
}

/**
 * Inspects topological and geometric health of a B-Rep (open boundaries, zero-length edges,
 * micro-sliver faces, analytic coverage, and tolerance envelope).
 */
export function inspectBrepHealth(brep: Brep, options: HealBrepOptions = {}): BrepHealthSummary {
  return inspectBrepHealthWithReport(brep, options, checkBrep(brep));
}

function findDisjointRoot(parent: Map<string, string>, id: string): string {
  let curr = id;
  while (parent.has(curr) && parent.get(curr) !== curr) {
    curr = parent.get(curr)!;
  }
  let walk = id;
  while (parent.has(walk) && parent.get(walk) !== curr) {
    const next = parent.get(walk)!;
    parent.set(walk, curr);
    walk = next;
  }
  return curr;
}

function unionDisjointVertices(
  parent: Map<string, string>,
  keepId: string,
  mergeId: string,
  vertexById: ReadonlyMap<string, BrepVertex>,
  mergedVertices: MergedVertexRecord[],
): void {
  const rootKeep = findDisjointRoot(parent, keepId);
  const rootMerge = findDisjointRoot(parent, mergeId);
  if (rootKeep === rootMerge) return;
  parent.set(rootMerge, rootKeep);
  const vKeep = vertexById.get(rootKeep);
  const vMerge = vertexById.get(rootMerge);
  const distanceMM = vKeep && vMerge ? dist(vKeep.point, vMerge.point) : 0;
  mergedVertices.push({ keptVertexId: rootKeep, mergedVertexId: rootMerge, distanceMM });
}

function measureEdgePairGap(
  edgeA: BrepEdge,
  edgeB: BrepEdge,
  vertexById: ReadonlyMap<string, BrepVertex>,
  maxGapMM?: number,
): { readonly gapMM: number; readonly reversed: boolean } | null {
  const va0 = vertexById.get(edgeA.vertices[0]);
  const va1 = vertexById.get(edgeA.vertices[1]);
  const vb0 = vertexById.get(edgeB.vertices[0]);
  const vb1 = vertexById.get(edgeB.vertices[1]);
  if (!va0 || !va1 || !vb0 || !vb1) return null;

  // Fast-reject by endpoint distances BEFORE evaluating NURBS midpoints (#3662).
  const fwdVertGap = Math.max(dist(va0.point, vb0.point), dist(va1.point, vb1.point));
  const revVertGap = Math.max(dist(va0.point, vb1.point), dist(va1.point, vb0.point));
  if (maxGapMM !== undefined && Math.min(fwdVertGap, revVertGap) > maxGapMM) {
    return null;
  }

  const [ta0, ta1] = curveDomain(edgeA.curve);
  const [tb0, tb1] = curveDomain(edgeB.curve);
  const aMid = evaluateCurve(edgeA.curve, 0.5 * (ta0 + ta1));
  const bMid = evaluateCurve(edgeB.curve, 0.5 * (tb0 + tb1));
  const midGap = dist(aMid, bMid);

  const forwardGap = Math.max(fwdVertGap, midGap);
  const reversedGap = Math.max(revVertGap, midGap);
  if (forwardGap <= reversedGap) {
    return { gapMM: forwardGap, reversed: false };
  }
  return { gapMM: reversedGap, reversed: true };
}

function collapseZeroLengthEdgesPass(
  brep: Brep,
  zeroEdgeToleranceMM: number,
  mergedVertices: MergedVertexRecord[],
): { readonly brep: Brep; readonly collapsedEdgeIds: readonly string[] } {
  const vertexById = new Map<string, BrepVertex>();
  const parent = new Map<string, string>();
  for (let i = 0; i < brep.vertices.length; i++) {
    const v = brep.vertices[i];
    vertexById.set(v.id, v);
    parent.set(v.id, v.id);
  }

  const collapsedSet = new Set<string>();
  const collapsedEdgeIds: string[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    const lengthMM = estimateEdgeArcLength(edge);
    if (lengthMM <= zeroEdgeToleranceMM) {
      collapsedSet.add(edge.id);
      collapsedEdgeIds.push(edge.id);
      unionDisjointVertices(parent, edge.vertices[0], edge.vertices[1], vertexById, mergedVertices);
    }
  }
  if (collapsedSet.size === 0) return { brep, collapsedEdgeIds };

  const removedCoedges = new Set<string>();
  const keptCoedges: BrepCoedge[] = [];
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    if (collapsedSet.has(coedge.edge)) {
      removedCoedges.add(coedge.id);
    } else {
      keptCoedges.push(coedge);
    }
  }

  const nextLoops: BrepLoop[] = [];
  for (let i = 0; i < brep.loops.length; i++) {
    const loop = brep.loops[i];
    const coedges = loop.coedges.filter(cid => !removedCoedges.has(cid));
    nextLoops.push({ ...loop, coedges });
  }

  const nextEdges: BrepEdge[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    if (collapsedSet.has(edge.id)) continue;
    const v0 = findDisjointRoot(parent, edge.vertices[0]);
    const v1 = findDisjointRoot(parent, edge.vertices[1]);
    nextEdges.push({ ...edge, vertices: [v0, v1] });
  }

  const usedVertices = new Set<string>();
  for (let i = 0; i < nextEdges.length; i++) {
    usedVertices.add(nextEdges[i].vertices[0]);
    usedVertices.add(nextEdges[i].vertices[1]);
  }
  const nextVertices = brep.vertices.filter(v => usedVertices.has(v.id));

  return {
    brep: {
      ...brep,
      vertices: nextVertices,
      edges: nextEdges,
      coedges: keptCoedges,
      loops: nextLoops,
    },
    collapsedEdgeIds,
  };
}

function removeMicroSliverFacesPass(
  brep: Brep,
  sliverThresholdMM: number,
  zeroEdgeToleranceMM: number,
): { readonly brep: Brep; readonly removedFaceIds: readonly string[] } {
  const loopById = new Map<string, BrepLoop>();
  for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
  const coedgeById = new Map<string, BrepCoedge>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeById.set(brep.coedges[i].id, brep.coedges[i]);
  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);

  const removedFaceSet = new Set<string>();
  const removedFaceIds: string[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    const outerLoop = findOuterLoop(face, loopById);
    const degenerateLoop = !outerLoop
      || outerLoop.coedges.length === 0
      || (outerLoop.coedges.length === 1 && !isValidClosedSingleEdgeLoop(outerLoop, coedgeById, edgeById, zeroEdgeToleranceMM));
    const metrics = estimateFaceSliverMetrics(face, brep, loopById, coedgeById, edgeById);
    if (degenerateLoop || metrics.widthMM < sliverThresholdMM) {
      removedFaceSet.add(face.id);
      removedFaceIds.push(face.id);
    }
  }
  if (removedFaceSet.size === 0) return { brep, removedFaceIds };

  const removedLoopSet = new Set<string>();
  const keptLoops: BrepLoop[] = [];
  for (let i = 0; i < brep.loops.length; i++) {
    const loop = brep.loops[i];
    if (removedFaceSet.has(loop.face)) {
      removedLoopSet.add(loop.id);
    } else {
      keptLoops.push(loop);
    }
  }

  const keptCoedges = brep.coedges.filter(c => !removedLoopSet.has(c.loop));
  const usedEdges = new Set<string>();
  for (let i = 0; i < keptCoedges.length; i++) usedEdges.add(keptCoedges[i].edge);
  const keptEdges = brep.edges.filter(e => usedEdges.has(e.id));

  const usedVertices = new Set<string>();
  for (let i = 0; i < keptEdges.length; i++) {
    usedVertices.add(keptEdges[i].vertices[0]);
    usedVertices.add(keptEdges[i].vertices[1]);
  }
  const keptVertices = brep.vertices.filter(v => usedVertices.has(v.id));
  const keptFaces = brep.faces.filter(f => !removedFaceSet.has(f.id));
  const nextShells: BrepShell[] = brep.shells.map(shell => ({
    ...shell,
    faces: shell.faces.filter(fid => !removedFaceSet.has(fid)),
  }));

  return {
    brep: {
      ...brep,
      shells: nextShells,
      faces: keptFaces,
      loops: keptLoops,
      coedges: keptCoedges,
      edges: keptEdges,
      vertices: keptVertices,
    },
    removedFaceIds,
  };
}

function stitchOpenBoundaryGapsPass(
  brep: Brep,
  stitchToleranceMM: number,
  mergedVertices: MergedVertexRecord[],
): { readonly brep: Brep; readonly stitchedEdgePairs: readonly StitchedEdgePair[] } {
  const loopToFace = new Map<string, string>();
  for (let i = 0; i < brep.loops.length; i++) loopToFace.set(brep.loops[i].id, brep.loops[i].face);

  const edgeCoedges = new Map<string, BrepCoedge[]>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    let list = edgeCoedges.get(coedge.edge);
    if (!list) {
      list = [];
      edgeCoedges.set(coedge.edge, list);
    }
    list.push(coedge);
  }

  const openEdges: BrepEdge[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    if ((edgeCoedges.get(edge.id)?.length ?? 0) === 1) {
      openEdges.push(edge);
    }
  }
  if (openEdges.length < 2) {
    return { brep, stitchedEdgePairs: [] };
  }

  const vertexById = new Map<string, BrepVertex>();
  const vertexParent = new Map<string, string>();
  for (let i = 0; i < brep.vertices.length; i++) {
    vertexById.set(brep.vertices[i].id, brep.vertices[i]);
    vertexParent.set(brep.vertices[i].id, brep.vertices[i].id);
  }

  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);

  const flipSenseVal = (s: 'forward' | 'reversed'): 'forward' | 'reversed' =>
    (s === 'forward' ? 'reversed' : 'forward');

  const invertAnalytic = (desc: AnalyticSurfaceDescriptor | undefined): AnalyticSurfaceDescriptor | undefined => {
    if (!desc) return undefined;
    if (desc.kind === 'plane') {
      return analyticPlane(desc.origin, scale(desc.normal, -1), desc.xAxis, desc.yAxis ? scale(desc.yAxis, -1) : undefined);
    }
    if (desc.kind === 'cylinder') return analyticCylinder(desc.origin, desc.axis, desc.radius, desc.outward === 1 ? -1 : 1);
    if (desc.kind === 'cone') return analyticCone(desc.origin, desc.axis, desc.radius, desc.halfAngle, desc.outward === 1 ? -1 : 1);
    if (desc.kind === 'sphere') return analyticSphere(desc.center, desc.radius, desc.outward === 1 ? -1 : 1);
    if (desc.kind === 'torus') return analyticTorus(desc.center, desc.axis, desc.majorRadius, desc.minorRadius, desc.outward === 1 ? -1 : 1);
    return desc;
  };

  // Track face-to-face adjacency across internal and stitched edges so opposing-orientation stitches
  // can coherently flip an independent face component (or safely skip non-orientable conflicts) (#3662).
  const faceAdj = new Map<string, Set<string>>();
  const addFaceLink = (fa: string, fb: string) => {
    if (fa === fb) return;
    let sa = faceAdj.get(fa);
    if (!sa) { sa = new Set(); faceAdj.set(fa, sa); }
    sa.add(fb);
    let sb = faceAdj.get(fb);
    if (!sb) { sb = new Set(); faceAdj.set(fb, sb); }
    sb.add(fa);
  };
  for (const list of edgeCoedges.values()) {
    if (list.length >= 2) {
      const f0 = loopToFace.get(list[0].loop);
      for (let k = 1; k < list.length; k++) {
        const fk = loopToFace.get(list[k].loop);
        if (f0 && fk) addFaceLink(f0, fk);
      }
    }
  }
  const collectFaceComponent = (startFace: string): Set<string> => {
    const visited = new Set<string>([startFace]);
    const queue = [startFace];
    for (let qi = 0; qi < queue.length; qi++) {
      const nbs = faceAdj.get(queue[qi]);
      if (!nbs) continue;
      for (const nb of nbs) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
    return visited;
  };

  // Spatial-hash open edge endpoints so candidate lookup is O(E_open) instead of O(E_open^2) (#3662).
  const cellSize = Math.max(stitchToleranceMM * 1.05, 1e-4);
  const cellKey = (ix: number, iy: number, iz: number) => `${ix},${iy},${iz}`;
  const endpointBuckets = new Map<string, number[]>();
  const addToBucket = (pt: Point, edgeIdx: number) => {
    const k = cellKey(Math.floor(pt[0] / cellSize), Math.floor(pt[1] / cellSize), Math.floor(pt[2] / cellSize));
    let bucket = endpointBuckets.get(k);
    if (!bucket) { bucket = []; endpointBuckets.set(k, bucket); }
    bucket.push(edgeIdx);
  };
  for (let i = 0; i < openEdges.length; i++) {
    const v0 = vertexById.get(openEdges[i].vertices[0]);
    const v1 = vertexById.get(openEdges[i].vertices[1]);
    if (v0) addToBucket(v0.point, i);
    if (v1 && v1 !== v0) addToBucket(v1.point, i);
  }

  const stitchedEdgeIds = new Set<string>();
  const stitchedTwins = new Map<string, string>();
  const flippedFaces = new Set<string>();
  const mergedEdgeRedirect = new Map<string, { readonly keptEdgeId: string; readonly reverseEdgeCurve: boolean }>();
  const updatedEdgeMap = new Map<string, BrepEdge>();
  const updatedVertexGap = new Map<string, number>();
  const stitchedEdgePairs: StitchedEdgePair[] = [];

  for (let i = 0; i < openEdges.length; i++) {
    const edgeA = openEdges[i];
    if (stitchedEdgeIds.has(edgeA.id)) continue;
    const coedgeA = edgeCoedges.get(edgeA.id)?.[0];
    if (!coedgeA) continue;
    const faceA = loopToFace.get(coedgeA.loop);
    const va0 = vertexById.get(edgeA.vertices[0]);
    if (!va0) continue;

    // Query 3x3x3 neighborhood of va0's spatial cell to find all edges within stitchToleranceMM.
    const gx = Math.floor(va0.point[0] / cellSize);
    const gy = Math.floor(va0.point[1] / cellSize);
    const gz = Math.floor(va0.point[2] / cellSize);
    const candIndices: number[] = [];
    const seenCand = new Set<number>();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = endpointBuckets.get(cellKey(gx + dx, gy + dy, gz + dz));
          if (!list) continue;
          for (let li = 0; li < list.length; li++) {
            const j = list[li];
            if (j <= i || seenCand.has(j)) continue;
            seenCand.add(j);
            candIndices.push(j);
          }
        }
      }
    }
    candIndices.sort((a, b) => a - b);

    let bestIndex = -1;
    let bestGap = stitchToleranceMM + 1;
    let bestReversed = false;

    for (let ci = 0; ci < candIndices.length; ci++) {
      const j = candIndices[ci];
      const edgeB = openEdges[j];
      if (stitchedEdgeIds.has(edgeB.id)) continue;
      const coedgeB = edgeCoedges.get(edgeB.id)?.[0];
      if (!coedgeB) continue;
      const faceB = loopToFace.get(coedgeB.loop);
      if (faceA && faceB && faceA === faceB) continue;

      const measured = measureEdgePairGap(edgeA, edgeB, vertexById, stitchToleranceMM);
      if (measured && measured.gapMM <= stitchToleranceMM && measured.gapMM < bestGap) {
        bestGap = measured.gapMM;
        bestIndex = j;
        bestReversed = measured.reversed;
      }
    }

    if (bestIndex < 0) continue;
    const edgeB = openEdges[bestIndex];
    const coedgeB = edgeCoedges.get(edgeB.id)![0];
    const faceB = loopToFace.get(coedgeB.loop);

    // Check manifold orientation consistency while preserving faceB's loop connectivity (#3662):
    // Redirecting edgeB -> edgeA preserves loop vertex connectivity iff coedgeB's sense is flipped
    // precisely when bestReversed is true. If that preserved sense matches coedgeA's sense, faceA & faceB
    // have opposing orientations: flip faceB's independent component or skip non-orientable conflicts.
    const effSenseA = faceA && flippedFaces.has(faceA) ? flipSenseVal(coedgeA.sense) : coedgeA.sense;
    const effSenseB = faceB && flippedFaces.has(faceB) ? flipSenseVal(coedgeB.sense) : coedgeB.sense;
    const preservedSenseForB = bestReversed ? flipSenseVal(effSenseB) : effSenseB;
    const desiredManifoldSense = flipSenseVal(effSenseA);
    if (preservedSenseForB !== desiredManifoldSense) {
      if (!faceA || !faceB) continue;
      const compB = collectFaceComponent(faceB);
      if (compB.has(faceA)) {
        // Non-orientable conflict within an already-connected component: skip rather than breaking loop connectivity.
        continue;
      }
      for (const fid of compB) {
        if (flippedFaces.has(fid)) flippedFaces.delete(fid);
        else flippedFaces.add(fid);
      }
    }

    stitchedEdgeIds.add(edgeA.id);
    stitchedEdgeIds.add(edgeB.id);
    stitchedTwins.set(coedgeA.id, coedgeB.id);
    stitchedTwins.set(coedgeB.id, coedgeA.id);
    if (faceA && faceB) addFaceLink(faceA, faceB);

    const targetB0 = bestReversed ? edgeB.vertices[1] : edgeB.vertices[0];
    const targetB1 = bestReversed ? edgeB.vertices[0] : edgeB.vertices[1];
    unionDisjointVertices(vertexParent, edgeA.vertices[0], targetB0, vertexById, mergedVertices);
    unionDisjointVertices(vertexParent, edgeA.vertices[1], targetB1, vertexById, mergedVertices);

    const root0 = findDisjointRoot(vertexParent, edgeA.vertices[0]);
    const root1 = findDisjointRoot(vertexParent, edgeA.vertices[1]);
    updatedVertexGap.set(root0, Math.max(updatedVertexGap.get(root0) ?? 0, bestGap));
    updatedVertexGap.set(root1, Math.max(updatedVertexGap.get(root1) ?? 0, bestGap));

    const requiredTol = Math.max(edgeA.tolerance, edgeB.tolerance, bestGap * 1.15);
    const grownEdge = requiredTol > edgeA.tolerance
      ? growEdgeTolerance(edgeA, requiredTol, {
          measuredGapMM: bestGap,
          reason: `brep-heal: stitched open boundary gap (${bestGap.toFixed(6)} mm) with ${edgeB.id}`,
          predicate: 'brep-heal.stitchOpenBoundaryGaps',
        })
      : edgeA;
    updatedEdgeMap.set(edgeA.id, grownEdge);

    mergedEdgeRedirect.set(edgeB.id, { keptEdgeId: edgeA.id, reverseEdgeCurve: bestReversed });

    stitchedEdgePairs.push({
      keptEdgeId: edgeA.id,
      mergedEdgeId: edgeB.id,
      gapMM: bestGap,
      newToleranceMM: grownEdge.tolerance,
    });
  }

  if (stitchedEdgePairs.length === 0) {
    return { brep, stitchedEdgePairs };
  }

  const nextFaces: BrepFace[] = flippedFaces.size === 0
    ? [...brep.faces]
    : brep.faces.map(f => {
        if (!flippedFaces.has(f.id)) return f;
        const nextAnalytic = invertAnalytic(f.analytic);
        return {
          ...f,
          sense: flipSenseVal(f.sense),
          ...(nextAnalytic ? { analytic: nextAnalytic } : {}),
        };
      });

  const nextLoops: BrepLoop[] = flippedFaces.size === 0
    ? [...brep.loops]
    : brep.loops.map(l => (
        flippedFaces.has(l.face) ? { ...l, coedges: [...l.coedges].reverse() } : l
      ));

  const nextCoedges: BrepCoedge[] = brep.coedges.map(coedge => {
    const ownerFace = loopToFace.get(coedge.loop);
    const isFlippedFace = Boolean(ownerFace && flippedFaces.has(ownerFace));
    let nextSense = isFlippedFace ? flipSenseVal(coedge.sense) : coedge.sense;
    const nextPtr = isFlippedFace ? coedge.prev : coedge.next;
    const prevPtr = isFlippedFace ? coedge.next : coedge.prev;
    const nextTwin = stitchedTwins.get(coedge.id) ?? coedge.twin;
    const redirect = mergedEdgeRedirect.get(coedge.edge);
    if (!redirect) {
      return isFlippedFace || nextTwin !== coedge.twin
        ? { ...coedge, sense: nextSense, next: nextPtr, prev: prevPtr, twin: nextTwin }
        : coedge;
    }
    if (redirect.reverseEdgeCurve) {
      nextSense = flipSenseVal(nextSense);
    }
    return { ...coedge, edge: redirect.keptEdgeId, sense: nextSense, next: nextPtr, prev: prevPtr, twin: nextTwin };
  });

  const nextEdges: BrepEdge[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const orig = brep.edges[i];
    if (mergedEdgeRedirect.has(orig.id)) continue;
    const base = updatedEdgeMap.get(orig.id) ?? orig;
    const v0 = findDisjointRoot(vertexParent, base.vertices[0]);
    const v1 = findDisjointRoot(vertexParent, base.vertices[1]);
    nextEdges.push({ ...base, vertices: [v0, v1] });
  }

  // Re-aggregate all recorded vertex stitch gaps and transitive vertex-to-root distances onto
  // final union-find roots before growing vertex tolerances (#3662).
  const finalVertexGap = new Map<string, number>();
  for (const [vid, gap] of updatedVertexGap) {
    const finalRoot = findDisjointRoot(vertexParent, vid);
    finalVertexGap.set(finalRoot, Math.max(finalVertexGap.get(finalRoot) ?? 0, gap));
  }
  for (let i = 0; i < brep.vertices.length; i++) {
    const orig = brep.vertices[i];
    const finalRoot = findDisjointRoot(vertexParent, orig.id);
    if (finalRoot === orig.id) continue;
    const rootV = vertexById.get(finalRoot);
    if (rootV) {
      finalVertexGap.set(finalRoot, Math.max(finalVertexGap.get(finalRoot) ?? 0, dist(orig.point, rootV.point)));
    }
  }

  const usedVertices = new Set<string>();
  for (let i = 0; i < nextEdges.length; i++) {
    usedVertices.add(nextEdges[i].vertices[0]);
    usedVertices.add(nextEdges[i].vertices[1]);
  }

  const nextVertices: BrepVertex[] = [];
  for (let i = 0; i < brep.vertices.length; i++) {
    const v = brep.vertices[i];
    if (!usedVertices.has(v.id)) continue;
    const gap = finalVertexGap.get(v.id) ?? 0;
    const reqTol = Math.max(v.tolerance, gap * 1.15);
    if (reqTol > v.tolerance) {
      nextVertices.push(
        growVertexTolerance(v, reqTol, {
          measuredGapMM: gap,
          reason: `brep-heal: merged boundary vertex across ${gap.toFixed(6)} mm stitch gap`,
          predicate: 'brep-heal.stitchOpenBoundaryGaps',
        }),
      );
    } else {
      nextVertices.push(v);
    }
  }

  // Recompute shell closure & body kind after stitching.
  const finalEdgeUse = new Map<string, number>();
  for (let i = 0; i < nextCoedges.length; i++) {
    finalEdgeUse.set(nextCoedges[i].edge, (finalEdgeUse.get(nextCoedges[i].edge) ?? 0) + 1);
  }
  const faceById = new Map<string, BrepFace>();
  for (let i = 0; i < nextFaces.length; i++) faceById.set(nextFaces[i].id, nextFaces[i]);
  const loopById = new Map<string, BrepLoop>();
  for (let i = 0; i < nextLoops.length; i++) loopById.set(nextLoops[i].id, nextLoops[i]);
  const coedgeById = new Map<string, BrepCoedge>();
  for (let i = 0; i < nextCoedges.length; i++) coedgeById.set(nextCoedges[i].id, nextCoedges[i]);

  const nextShells: BrepShell[] = brep.shells.map(shell => {
    if (shell.faces.length === 0) return { ...shell, closed: false };
    let allClosed = true;
    for (let fi = 0; fi < shell.faces.length && allClosed; fi++) {
      const face = faceById.get(shell.faces[fi]);
      if (!face) continue;
      for (let li = 0; li < face.loops.length && allClosed; li++) {
        const loop = loopById.get(face.loops[li]);
        if (!loop) continue;
        for (let ci = 0; ci < loop.coedges.length; ci++) {
          const coedge = coedgeById.get(loop.coedges[ci]);
          if (coedge && (finalEdgeUse.get(coedge.edge) ?? 0) < 2) {
            allClosed = false;
            break;
          }
        }
      }
    }
    return { ...shell, closed: allClosed };
  });

  const shellById = new Map<string, BrepShell>();
  for (let i = 0; i < nextShells.length; i++) shellById.set(nextShells[i].id, nextShells[i]);

  const nextBodies: BrepBody[] = brep.bodies.map(body => {
    const allShellsClosed = body.shells.length > 0 && body.shells.every(sid => shellById.get(sid)?.closed === true);
    return { ...body, kind: allShellsClosed ? 'solid' : 'sheet' };
  });

  return {
    brep: {
      ...brep,
      bodies: nextBodies,
      shells: nextShells,
      faces: nextFaces,
      loops: nextLoops,
      coedges: nextCoedges,
      edges: nextEdges,
      vertices: nextVertices,
    },
    stitchedEdgePairs,
  };
}

/**
 * Runs the automated B-Rep healing pipeline:
 * 1. Collapses zero-length edges and merges coincident vertices.
 * 2. Removes micro-sliver faces below `sliverThresholdMM` (default 0.01 mm).
 * 3. Stitches open boundary gaps within `stitchToleranceMM` using adaptive tolerant edges.
 * 4. Simplifies matching NURBS faces into exact analytic surfaces (plane, cylinder, cone, sphere, torus).
 * Returns the healed B-Rep with structured before/after health summaries and a fresh `checkBrep` report.
 */
/**
 * Merge coincident split vertices (even when all edges already have 2 coedge uses) and snap
 * vertices drifted off their incident edge curve endpoints back to the exact curve junction (#4324).
 */
function mergeCoincidentAndSnapVerticesPass(
  brep: Brep,
  mergeTolMM: number,
  snapTolMM: number,
  mergedVertices: MergedVertexRecord[],
): Brep {
  if (!brep.vertices.length) return brep;

  // Never merge two vertices that are distinct endpoints of the same edge with length > mergeTolMM.
  const sameEdgePairs = new Set<string>();
  const pairKey = (a: string, b: string): string => (a < b ? `${a}\0${b}` : `${b}\0${a}`);
  for (const e of brep.edges) {
    const v0 = e.vertices[0], v1 = e.vertices[1];
    if (v0 === v1) continue;
    const [t0, t1] = curveDomain(e.curve);
    const p0 = evaluateCurve(e.curve, t0);
    const p1 = evaluateCurve(e.curve, t1);
    if (dist(p0, p1) > mergeTolMM) {
      sameEdgePairs.add(pairKey(v0, v1));
    }
  }

  const remap = new Map<string, string>();
  const kept: BrepVertex[] = [];
  let changed = false;

  if (mergeTolMM >= 0) {
    const cell = Math.max(mergeTolMM, 1e-4);
    const grid = new Map<string, number[]>();
    const cellKey = (ix: number, iy: number, iz: number): string => `${ix},${iy},${iz}`;
    for (const v of brep.vertices) {
      const ix = Math.floor(v.point[0] / cell);
      const iy = Math.floor(v.point[1] / cell);
      const iz = Math.floor(v.point[2] / cell);
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const bucket = grid.get(cellKey(ix + dx, iy + dy, iz + dz));
            if (!bucket) continue;
            for (const ki of bucket) {
              const kv = kept[ki];
              if (sameEdgePairs.has(pairKey(kv.id, v.id))) continue;
              const d = dist(kv.point, v.point);
              if (d <= mergeTolMM && d < bestDist) {
                bestDist = d;
                bestIdx = ki;
              }
            }
          }
        }
      }
      if (bestIdx >= 0) {
        const kv = kept[bestIdx];
        remap.set(v.id, kv.id);
        mergedVertices.push({ keptVertexId: kv.id, mergedVertexId: v.id, distanceMM: bestDist });
        if (bestDist > kv.tolerance) {
          kept[bestIdx] = growVertexTolerance(kv, bestDist, {
            measuredGapMM: bestDist,
            reason: 'healBrep: merged coincident split vertex',
          });
        }
        changed = true;
      } else {
        const ki = kept.length;
        kept.push(v);
        remap.set(v.id, v.id);
        const k = cellKey(ix, iy, iz);
        const bucket = grid.get(k);
        if (bucket) bucket.push(ki); else grid.set(k, [ki]);
      }
    }
  } else {
    for (const v of brep.vertices) {
      kept.push(v);
      remap.set(v.id, v.id);
    }
  }

  const nextEdges: BrepEdge[] = changed
    ? brep.edges.map(e => {
        const a = remap.get(e.vertices[0]) ?? e.vertices[0];
        const b = remap.get(e.vertices[1]) ?? e.vertices[1];
        return (a === e.vertices[0] && b === e.vertices[1]) ? e : { ...e, vertices: [a, b] as readonly [string, string] };
      })
    : brep.edges.slice();

  // Snap any vertex drifted off its incident edge curve endpoints back to the exact junction centroid.
  const endpointsByVertex = new Map<string, Point[]>();
  for (const e of nextEdges) {
    const [t0, t1] = curveDomain(e.curve);
    const p0 = evaluateCurve(e.curve, t0);
    const p1 = evaluateCurve(e.curve, t1);
    const l0 = endpointsByVertex.get(e.vertices[0]);
    if (l0) l0.push(p0); else endpointsByVertex.set(e.vertices[0], [p0]);
    const l1 = endpointsByVertex.get(e.vertices[1]);
    if (l1) l1.push(p1); else endpointsByVertex.set(e.vertices[1], [p1]);
  }

  const snappedVertices = kept.map(v => {
    const eps = endpointsByVertex.get(v.id);
    if (!eps || !eps.length) return v;
    let sx = 0, sy = 0, sz = 0;
    for (const p of eps) { sx += p[0]; sy += p[1]; sz += p[2]; }
    const avg: Point = [sx / eps.length, sy / eps.length, sz / eps.length];
    let curMaxGap = 0;
    let avgMaxSpread = 0;
    for (const p of eps) {
      const dg = dist(v.point, p);
      if (dg > curMaxGap) curMaxGap = dg;
      const ds = dist(avg, p);
      if (ds > avgMaxSpread) avgMaxSpread = ds;
    }
    const moveDist = dist(v.point, avg);
    if (curMaxGap > Math.max(v.tolerance, 1e-8) && avgMaxSpread < curMaxGap && moveDist <= snapTolMM) {
      changed = true;
      const moved: BrepVertex = { ...v, point: avg };
      return avgMaxSpread > v.tolerance
        ? growVertexTolerance(moved, avgMaxSpread, {
            measuredGapMM: avgMaxSpread,
            reason: 'healBrep: snapped vertex to incident curve endpoints',
          })
        : moved;
    }
    return v;
  });

  if (!changed) return brep;
  return {
    ...brep,
    vertices: snappedVertices,
    edges: nextEdges,
  };
}

/**
 * Measures actual geometric gaps on edges/vertices whose declared tolerances are inflated (e.g.
 * external imports or loose stitch defaults past strict cap) and tightens them back down to the
 * measured geometric residual (#4390).
 */
function distanceToSurfaceApprox(surface: Surface, p: Point): number | null {
  if (
    surface.degreeU === 1
    && surface.degreeV === 1
    && surface.controlPoints.length === 2
    && surface.controlPoints[0].length === 2
  ) {
    const [[p00, p01], [p10, p11]] = surface.controlPoints;
    const u = sub(p10, p00);
    const v = sub(p01, p00);
    const n = cross(u, v);
    const nl = len(n);
    if (nl > 1e-12 && len(sub(p11, add(p10, v))) <= 1e-9 * Math.max(1, len(u), len(v))) {
      return Math.abs(dot(sub(p, p00), scale(n, 1 / nl)));
    }
  }
  // General NURBS surface: coarse 12x12 grid + damped coordinate descent
  const dom = surfaceDomain(surface);
  const u0 = dom.u[0], u1 = dom.u[1], v0 = dom.v[0], v1 = dom.v[1];
  let bestU = 0.5 * (u0 + u1), bestV = 0.5 * (v0 + v1), bestD = Infinity;
  const N = 12;
  for (let i = 0; i <= N; i++) {
    const u = u0 + (u1 - u0) * i / N;
    for (let j = 0; j <= N; j++) {
      const v = v0 + (v1 - v0) * j / N;
      const d = dist(evaluateSurface(surface, u, v), p);
      if (d < bestD) { bestD = d; bestU = u; bestV = v; }
    }
  }
  let stepU = (u1 - u0) / N, stepV = (v1 - v0) / N;
  for (let iter = 0; iter < 24 && bestD > 1e-12; iter++) {
    let improved = false;
    for (const [du, dv] of [[stepU, 0], [-stepU, 0], [0, stepV], [0, -stepV]]) {
      const nu = Math.min(u1, Math.max(u0, bestU + du));
      const nv = Math.min(v1, Math.max(v0, bestV + dv));
      const d = dist(evaluateSurface(surface, nu, nv), p);
      if (d < bestD) { bestD = d; bestU = nu; bestV = nv; improved = true; }
    }
    if (!improved) { stepU *= 0.5; stepV *= 0.5; }
  }
  return Number.isFinite(bestD) ? bestD : null;
}

function tightenOversizedTolerancesPass(brep: Brep): Brep {
  const TIGHTEN_TRIGGER = 1e-4;
  const MIN_TIGHT_TOL = 1e-6;
  const hasOversizedEdge = brep.edges.some(e => e.tolerance > TIGHTEN_TRIGGER);
  const hasOversizedVertex = brep.vertices.some(v => v.tolerance > TIGHTEN_TRIGGER);
  if (!hasOversizedEdge && !hasOversizedVertex) return brep;

  const vertexById = new Map(brep.vertices.map(v => [v.id, v]));
  const facesByEdge = new Map<string, BrepFace[]>();
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  for (const face of brep.faces) {
    for (const lid of face.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgeById.get(cid);
        if (!ce) continue;
        let list = facesByEdge.get(ce.edge);
        if (!list) { list = []; facesByEdge.set(ce.edge, list); }
        if (!list.includes(face)) list.push(face);
      }
    }
  }

  let changed = false;
  const nextEdges = hasOversizedEdge
    ? brep.edges.map(edge => {
        if (edge.tolerance <= TIGHTEN_TRIGGER) return edge;
        const [t0, t1] = curveDomain(edge.curve);
        const v0 = vertexById.get(edge.vertices[0]);
        const v1 = vertexById.get(edge.vertices[1]);
        let maxGap = 0;
        const p0 = evaluateCurve(edge.curve, t0);
        const p1 = evaluateCurve(edge.curve, t1);
        if (v0) maxGap = Math.max(maxGap, dist(p0, v0.point));
        if (v1) maxGap = Math.max(maxGap, dist(p1, v1.point));
        const incFaces = facesByEdge.get(edge.id) ?? [];
        const samples: Point[] = [p0];
        for (let k = 1; k < 8; k++) samples.push(evaluateCurve(edge.curve, t0 + (t1 - t0) * k / 8));
        samples.push(p1);
        for (const face of incFaces) {
          if (face.surface.kind === 'facets') return edge;
          for (const pt of samples) {
            const d = distanceToSurfaceApprox(face.surface, pt);
            if (d === null) return edge;
            if (d > maxGap) maxGap = d;
          }
        }
        const tightened = Math.max(MIN_TIGHT_TOL, maxGap * 2);
        if (tightened < edge.tolerance * 0.99) {
          changed = true;
          return { ...edge, tolerance: tightened };
        }
        return edge;
      })
    : brep.edges;

  let nextVertices = brep.vertices;
  if (hasOversizedVertex) {
    const endpointsByV = new Map<string, Point[]>();
    for (const edge of nextEdges) {
      const [t0, t1] = curveDomain(edge.curve);
      const p0 = evaluateCurve(edge.curve, t0);
      const p1 = evaluateCurve(edge.curve, t1);
      const l0 = endpointsByV.get(edge.vertices[0]);
      if (l0) l0.push(p0); else endpointsByV.set(edge.vertices[0], [p0]);
      const l1 = endpointsByV.get(edge.vertices[1]);
      if (l1) l1.push(p1); else endpointsByV.set(edge.vertices[1], [p1]);
    }
    nextVertices = brep.vertices.map(v => {
      if (v.tolerance <= TIGHTEN_TRIGGER) return v;
      const eps = endpointsByV.get(v.id);
      if (!eps || eps.length === 0) return v;
      let maxGap = 0;
      for (const p of eps) {
        const d = dist(v.point, p);
        if (d > maxGap) maxGap = d;
      }
      const tightened = Math.max(MIN_TIGHT_TOL, maxGap * 2);
      if (tightened < v.tolerance * 0.99) {
        changed = true;
        return { ...v, tolerance: tightened };
      }
      return v;
    });
  }

  if (!changed) return brep;
  return { ...brep, edges: nextEdges, vertices: nextVertices };
}

function assertValidBrepForHeal(brep: unknown, caller: string): asserts brep is Brep {
  const b = brep as Partial<Brep> | null | undefined;
  if (
    !b
    || typeof b !== 'object'
    || !Array.isArray(b.bodies)
    || !Array.isArray(b.shells)
    || !Array.isArray(b.faces)
    || !Array.isArray(b.loops)
    || !Array.isArray(b.coedges)
    || !Array.isArray(b.edges)
    || !Array.isArray(b.vertices)
  ) {
    throw new BrepError('INPUT', `${caller}: expected a valid B-rep object`);
  }
}

export function healBrep(brep: Brep, options: HealBrepOptions = {}): HealBrepResult {
  assertValidBrepForHeal(brep, 'healBrep');
  if (!options || typeof options !== 'object') {
    throw new BrepError('INPUT', 'healBrep: options must be an object');
  }
  const stitchToleranceMM = options.stitchToleranceMM ?? 0.05;
  const sliverThresholdMM = options.sliverThresholdMM ?? 0.01;
  const zeroEdgeToleranceMM = options.zeroEdgeToleranceMM ?? 1e-5;
  const analyticToleranceMM = options.analyticToleranceMM ?? 1e-4;

  const before = inspectBrepHealth(brep, options);
  const mergedVertices: MergedVertexRecord[] = [];
  let current = brep;

  let collapsedZeroLengthEdges: readonly string[] = [];
  if (options.collapseZeroLengthEdges !== false) {
    const res = collapseZeroLengthEdgesPass(current, zeroEdgeToleranceMM, mergedVertices);
    current = res.brep;
    collapsedZeroLengthEdges = res.collapsedEdgeIds;
  }

  let removedSliverFaces: readonly string[] = [];
  if (options.removeSlivers !== false) {
    const res = removeMicroSliverFacesPass(current, sliverThresholdMM, zeroEdgeToleranceMM);
    current = res.brep;
    removedSliverFaces = res.removedFaceIds;
  }

  let stitchedEdgePairs: readonly StitchedEdgePair[] = [];
  if (options.stitchGaps !== false) {
    const res = stitchOpenBoundaryGapsPass(current, stitchToleranceMM, mergedVertices);
    current = res.brep;
    stitchedEdgePairs = res.stitchedEdgePairs;
  }

  // Merge any remaining coincident split vertices (e.g. closed-solid split corners not touched by
  // open-boundary stitching) and snap vertices drifted off incident edge curve endpoints (#4324).
  const vertexMergeTol = options.stitchGaps !== false ? Math.max(zeroEdgeToleranceMM, stitchToleranceMM) : zeroEdgeToleranceMM;
  const vertexSnapTol = Math.max(stitchToleranceMM, 1e-3);
  current = mergeCoincidentAndSnapVerticesPass(current, vertexMergeTol, vertexSnapTol, mergedVertices);

  // Re-measure and tighten artificially inflated edge/vertex tolerances back to actual geometric gaps (#4390).
  current = tightenOversizedTolerancesPass(current);

  let analyticSimplification: SimplifyAnalyticFacesResult | null = null;
  if (options.simplifyAnalytics !== false) {
    analyticSimplification = simplifyAnalyticFaces(current, {
      toleranceMM: analyticToleranceMM,
      mergeSplitCylinders: options.mergeSplitCylinders,
    });
    current = analyticSimplification.brep;
  }

  const checkReport = checkBrep(current);
  const after = inspectBrepHealthWithReport(current, options, checkReport);

  return {
    brep: current,
    before,
    after,
    checkReport,
    collapsedZeroLengthEdges,
    removedSliverFaces,
    stitchedEdgePairs,
    mergedVertices,
    analyticSimplification,
  };
}
