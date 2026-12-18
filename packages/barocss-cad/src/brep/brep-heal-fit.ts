import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { evaluateSurface, surfaceDomain } from '../core/math.js';
import type { Point, Surface } from '../types.js';
import { analyticCone, analyticCylinder, analyticPlane, analyticSphere, analyticTorus } from './analytic-descriptor.js';
import type { AnalyticSurfaceFit } from './brep-heal.js';

export interface SampledSurfacePoint {
  readonly point: Point;
  readonly normal: Point;
  readonly u: number;
  readonly v: number;
}

export interface Circle2DFit {
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly maxError: number;
  readonly rmsError: number;
}

export function clampNumber(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function safeUnitVec(v: Point): Point | null {
  const length = len(v);
  if (!Number.isFinite(length) || length <= 1e-12) return null;
  return unit(v);
}

export function orthonormalBasisFromAxis(axis: Point): { readonly u: Point; readonly v: Point } {
  const ref: Point = Math.abs(axis[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(axis, ref));
  const v = unit(cross(axis, u));
  return { u, v };
}

export function solveLinearSystem(matrix: number[][], rhs: number[]): number[] | null {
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

export function jacobiSymmetric3x3(mat: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]]): {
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

export function fitCircle2D(points: readonly (readonly [number, number])[]): Circle2DFit | null {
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

export function sampleNurbsSurface(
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

export function computeCentroid(samples: readonly SampledSurfacePoint[]): Point {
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

export function tryFitPlane(samples: readonly SampledSurfacePoint[], toleranceMM: number): AnalyticSurfaceFit | null {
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

export function tryFitSphere(samples: readonly SampledSurfacePoint[], toleranceMM: number): AnalyticSurfaceFit | null {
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

export function fitCylinderWithAxis(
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

export function tryFitCylinder(samples: readonly SampledSurfacePoint[], toleranceMM: number): AnalyticSurfaceFit | null {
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

export function tryFitCone(samples: readonly SampledSurfacePoint[], toleranceMM: number): AnalyticSurfaceFit | null {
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

export function tryFitTorusWithAxis(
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

export function collectTorusCandidateAxes(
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

export function tryFitTorus(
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
