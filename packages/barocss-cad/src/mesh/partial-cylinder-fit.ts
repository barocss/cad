import { len } from '../core/vec3.js';
export type Vec3Tuple = readonly [number, number, number];

export interface TrianglePatch {
  readonly vertices: readonly Vec3Tuple[];
  readonly indices: readonly (readonly [number, number, number])[];
}

export interface PartialCylinderFitOptions {
  /** Maximum radial RMS deviation relative to fitted radius (default: 0.02 = 2%). */
  readonly maxRadialRmsRatio?: number;
  /** Minimum angular span around the fitted axis in radians (default: PI / 6 = 30 deg). */
  readonly minArcSpanRad?: number;
  /** Minimum fraction of triangle normals perpendicular to the fitted axis (default: 0.9). */
  readonly minNormalPerpRatio?: number;
  /** Minimum triangle count required for a fit (default: 4). */
  readonly minTriangles?: number;
}

export interface PartialCylinderFitResult {
  readonly axisOrigin: Vec3Tuple;
  readonly axisDirection: Vec3Tuple;
  readonly radius: number;
  readonly arcSpanRad: number;
  readonly heightSpan: number;
  readonly rmsRadialError: number;
  readonly rmsRatio: number;
  readonly normalPerpRatio: number;
  readonly triangleCount: number;
}

const EPS = 1e-12;

function sub(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function length(v: Vec3Tuple): number {
  return len(v);
}

function normalize(v: Vec3Tuple): Vec3Tuple | null {
  const l = length(v);
  if (!(l > EPS)) return null;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function orthoBasis(axis: Vec3Tuple): readonly [Vec3Tuple, Vec3Tuple] {
  const ref: Vec3Tuple = Math.abs(axis[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(axis, ref))!;
  const v = normalize(cross(axis, u))!;
  return [u, v];
}

/**
 * Estimates the cylinder axis as the smallest eigenvector of the area-weighted
 * triangle normal covariance matrix via inverse-free shifted power iteration
 * (all cylinder normals lie in the plane perpendicular to the axis).
 */
function estimateAxisFromNormals(normals: readonly Vec3Tuple[], weights: readonly number[]): Vec3Tuple | null {
  let cxx = 0, cxy = 0, cxz = 0, cyy = 0, cyz = 0, czz = 0;
  let totalW = 0;
  for (let i = 0; i < normals.length; i++) {
    const n = normals[i];
    const w = weights[i];
    cxx += w * n[0] * n[0];
    cxy += w * n[0] * n[1];
    cxz += w * n[0] * n[2];
    cyy += w * n[1] * n[1];
    cyz += w * n[1] * n[2];
    czz += w * n[2] * n[2];
    totalW += w;
  }
  if (!(totalW > EPS)) return null;
  cxx /= totalW; cxy /= totalW; cxz /= totalW;
  cyy /= totalW; cyz /= totalW; czz /= totalW;

  // Spectral shift lambda_max bound = trace of positive semi-definite covariance (1.0).
  const shift = cxx + cyy + czz + 1e-6;
  const sxx = shift - cxx, sxy = -cxy, sxz = -cxz;
  const syy = shift - cyy, syz = -cyz, szz = shift - czz;

  // Try 3 deterministic cardinal starts and pick the vector minimizing n^T C n.
  const starts: readonly Vec3Tuple[] = [
    [0, 0, 1],
    [0, 1, 0],
    [1, 0, 0],
  ];
  let bestAxis: Vec3Tuple | null = null;
  let bestRayleigh = Infinity;

  for (const s of starts) {
    let v: Vec3Tuple = s;
    for (let iter = 0; iter < 40; iter++) {
      const nv: Vec3Tuple = [
        sxx * v[0] + sxy * v[1] + sxz * v[2],
        sxy * v[0] + syy * v[1] + syz * v[2],
        sxz * v[0] + syz * v[1] + szz * v[2],
      ];
      const norm = normalize(nv);
      if (!norm) break;
      v = norm;
    }
    const cv: Vec3Tuple = [
      cxx * v[0] + cxy * v[1] + cxz * v[2],
      cxy * v[0] + cyy * v[1] + cyz * v[2],
      cxz * v[0] + cyz * v[1] + czz * v[2],
    ];
    const rq = dot(v, cv);
    if (rq < bestRayleigh) {
      bestRayleigh = rq;
      bestAxis = v;
    }
  }

  return bestAxis;
}

/**
 * Fits a circle (cx, cy, r) to 2D points using the Kåsa algebraic least-squares estimator.
 */
function fitCircle2D(pts: readonly (readonly [number, number])[]): { cx: number; cy: number; r: number } | null {
  if (pts.length < 3) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) {
    mx += x;
    my += y;
  }
  mx /= pts.length;
  my /= pts.length;

  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of pts) {
    const u = x - mx;
    const v = y - my;
    const uu = u * u;
    const vv = v * v;
    suu += uu;
    suv += u * v;
    svv += vv;
    suuu += uu * u;
    svvv += vv * v;
    suvv += u * vv;
    svuu += v * uu;
  }

  const det = suu * svv - suv * suv;
  if (Math.abs(det) <= 1e-18) return null;

  const rhsU = 0.5 * (suuu + suvv);
  const rhsV = 0.5 * (svvv + svuu);
  const uc = (rhsU * svv - rhsV * suv) / det;
  const vc = (suu * rhsV - suv * rhsU) / det;

  let r2Sum = 0;
  for (const [x, y] of pts) {
    const du = x - mx - uc;
    const dv = y - my - vc;
    r2Sum += du * du + dv * dv;
  }
  const r = Math.sqrt(r2Sum / pts.length);
  if (!Number.isFinite(r) || !(r > EPS)) return null;

  return { cx: mx + uc, cy: my + vc, r };
}

function computeArcSpan(angles: readonly number[]): number {
  if (angles.length < 2) return 0;
  const sorted = [...angles].sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    const gap = sorted[i + 1] - sorted[i];
    if (gap > maxGap) maxGap = gap;
  }
  const wrapGap = (sorted[0] + Math.PI * 2) - sorted[sorted.length - 1];
  if (wrapGap > maxGap) maxGap = wrapGap;
  return Math.max(0, Math.PI * 2 - maxGap);
}

/**
 * Recognizes partial cylindrical surfaces (such as fillet arcs or split/intersecting
 * cylinder patches) from a triangle subset without requiring a full 360-degree loop.
 */
export function fitPartialCylinderPatch(
  patch: TrianglePatch,
  options: PartialCylinderFitOptions = {},
): PartialCylinderFitResult | null {
  const maxRadialRmsRatio = options.maxRadialRmsRatio ?? 0.02;
  const minArcSpanRad = options.minArcSpanRad ?? Math.PI / 6;
  const minNormalPerpRatio = options.minNormalPerpRatio ?? 0.9;
  const minTriangles = options.minTriangles ?? 4;

  if (patch.indices.length < minTriangles) return null;

  const normals: Vec3Tuple[] = [];
  const weights: number[] = [];
  const usedVertIds = new Set<number>();

  for (const [ia, ib, ic] of patch.indices) {
    const a = patch.vertices[ia];
    const b = patch.vertices[ib];
    const c = patch.vertices[ic];
    if (!a || !b || !c) return null;
    const rawN = cross(sub(b, a), sub(c, a));
    const doubleArea = length(rawN);
    if (!(doubleArea > EPS)) continue;
    normals.push([rawN[0] / doubleArea, rawN[1] / doubleArea, rawN[2] / doubleArea]);
    weights.push(doubleArea * 0.5);
    usedVertIds.add(ia);
    usedVertIds.add(ib);
    usedVertIds.add(ic);
  }
  if (normals.length < minTriangles || usedVertIds.size < 4) return null;

  const axis = estimateAxisFromNormals(normals, weights);
  if (!axis) return null;

  let perpCount = 0;
  for (const n of normals) {
    if (Math.abs(dot(n, axis)) <= 0.12) perpCount++;
  }
  const normalPerpRatio = perpCount / normals.length;
  if (normalPerpRatio < minNormalPerpRatio) return null;

  const [u, v] = orthoBasis(axis);
  const pts2d: Array<readonly [number, number]> = [];
  let zMin = Infinity;
  let zMax = -Infinity;

  for (const vid of usedVertIds) {
    const p = patch.vertices[vid];
    pts2d.push([dot(p, u), dot(p, v)]);
    const z = dot(p, axis);
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }

  const circle = fitCircle2D(pts2d);
  if (!circle) return null;

  let err2Sum = 0;
  const angles: number[] = [];
  for (const [px, py] of pts2d) {
    const dx = px - circle.cx;
    const dy = py - circle.cy;
    const dist = Math.hypot(dx, dy);
    const err = dist - circle.r;
    err2Sum += err * err;
    angles.push(Math.atan2(dy, dx));
  }

  const rmsRadialError = Math.sqrt(err2Sum / pts2d.length);
  const rmsRatio = rmsRadialError / circle.r;
  const arcSpanRad = computeArcSpan(angles);

  if (rmsRatio > maxRadialRmsRatio || arcSpanRad < minArcSpanRad) return null;

  const axisOrigin: Vec3Tuple = [
    u[0] * circle.cx + v[0] * circle.cy + axis[0] * zMin,
    u[1] * circle.cx + v[1] * circle.cy + axis[1] * zMin,
    u[2] * circle.cx + v[2] * circle.cy + axis[2] * zMin,
  ];

  return {
    axisOrigin,
    axisDirection: axis,
    radius: circle.r,
    arcSpanRad,
    heightSpan: zMax - zMin,
    rmsRadialError,
    rmsRatio,
    normalPerpRatio,
    triangleCount: normals.length,
  };
}
