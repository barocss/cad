// Internal primitive segmentation and algebraic/geometric surface fitting for Convergent Mesh-to-B-Rep (#3498, #4608).
import type { Point } from '@barocss/cad';
import {
  BrepError,
  add,
  cross,
  dist,
  dot,
  len,
  scale,
  sub,
} from '@barocss/cad/plugin';

export interface ScanTriangleMesh {
  readonly id?: string;
  /** Vertex positions as array of 3D points `[x, y, z]`. */
  readonly positions: readonly Point[];
  /** Flat triangle index buffer (length = 3 * triangleCount). */
  readonly indices: readonly number[];
}

export type ReverseEngineeredPrimitiveKind = 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus';

export interface FittedPlaneParams {
  readonly kind: 'plane';
  readonly origin: Point;
  readonly normal: Point;
  readonly uAxis: Point;
  readonly vAxis: Point;
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
}

export interface FittedCylinderParams {
  readonly kind: 'cylinder';
  readonly origin: Point;
  readonly axis: Point;
  readonly radius: number;
  readonly minHeight: number;
  readonly maxHeight: number;
  readonly isConcaveBore: boolean;
}

export interface FittedSphereParams {
  readonly kind: 'sphere';
  readonly center: Point;
  readonly radius: number;
}

export interface FittedConeParams {
  readonly kind: 'cone';
  readonly apex: Point;
  readonly axis: Point;
  readonly halfAngleRad: number;
  readonly minHeight: number;
  readonly maxHeight: number;
}

export interface FittedTorusParams {
  readonly kind: 'torus';
  readonly center: Point;
  readonly axis: Point;
  readonly majorRadius: number;
  readonly minorRadius: number;
  /** Major angular domain [startRad, endRad] when partial (< 360°); undefined when full 360° (#4401). */
  readonly uRange?: readonly [number, number];
  /** Minor (tube) angular domain [startRad, endRad] when partial (< 360°); undefined when full 360° (#4401). */
  readonly vRange?: readonly [number, number];
}

export type FittedAnalyticPrimitive =
  | FittedPlaneParams
  | FittedCylinderParams
  | FittedSphereParams
  | FittedConeParams
  | FittedTorusParams;


export interface ConvTriInfo {
  readonly idx: number;
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly centroid: Point;
  readonly normal: Point;
  readonly area: number;
}

export function convInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] Convergent mesh/B-Rep: ${detail}`);
}

export function convUnitSafe(v: Point, fallback: Point = [0, 0, 1]): Point {
  const m = len(v);
  if (!Number.isFinite(m) || m <= 1e-12) return fallback;
  return [v[0] / m, v[1] / m, v[2] / m];
}

export function convOrthoBasis(axis: Point): { readonly u: Point; readonly v: Point; readonly w: Point } {
  const w = convUnitSafe(axis, [0, 0, 1]);
  const ref: Point = Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = convUnitSafe(cross(ref, w), [1, 0, 0]);
  const v = convUnitSafe(cross(w, u), [0, 1, 0]);
  return { u, v, w };
}

export function convValidateMesh(mesh: ScanTriangleMesh): void {
  if (!mesh || !Array.isArray(mesh.positions) || mesh.positions.length < 3) {
    throw convInputError('mesh.positions must contain at least 3 vertices');
  }
  if (!Array.isArray(mesh.indices) || mesh.indices.length < 3 || mesh.indices.length % 3 !== 0) {
    throw convInputError('mesh.indices must be a non-empty multiple of 3');
  }
  const n = mesh.positions.length;
  for (let i = 0; i < n; i++) {
    const p = mesh.positions[i];
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw convInputError(`mesh.positions[${i}] must be a finite 3D point`);
    }
  }
  for (let i = 0; i < mesh.indices.length; i++) {
    const vi = mesh.indices[i];
    if (!Number.isInteger(vi) || vi < 0 || vi >= n) {
      throw convInputError(`mesh.indices[${i}] = ${vi} out of range [0, ${n - 1}]`);
    }
  }
}

export function convBuildTriangleInfos(mesh: ScanTriangleMesh): {
  readonly tris: ConvTriInfo[];
  readonly adj: number[][];
} {
  const tCount = mesh.indices.length / 3;
  const tris: ConvTriInfo[] = [];
  const edgeToTris = new Map<string, number[]>();

  for (let t = 0; t < tCount; t++) {
    const a = mesh.indices[t * 3];
    const b = mesh.indices[t * 3 + 1];
    const c = mesh.indices[t * 3 + 2];
    const pa = mesh.positions[a];
    const pb = mesh.positions[b];
    const pc = mesh.positions[c];
    const cr = cross(sub(pb, pa), sub(pc, pa));
    const area = 0.5 * len(cr);
    const normal = convUnitSafe(cr, [0, 0, 1]);
    const centroid: Point = [
      (pa[0] + pb[0] + pc[0]) / 3,
      (pa[1] + pb[1] + pc[1]) / 3,
      (pa[2] + pb[2] + pc[2]) / 3,
    ];
    tris.push({ idx: t, a, b, c, centroid, normal, area });

    const pairs: readonly (readonly [number, number])[] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    for (let k = 0; k < 3; k++) {
      const u = pairs[k][0];
      const v = pairs[k][1];
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      let list = edgeToTris.get(key);
      if (!list) {
        list = [];
        edgeToTris.set(key, list);
      }
      list.push(t);
    }
  }

  const adj: number[][] = Array.from({ length: tCount }, () => []);
  for (const list of edgeToTris.values()) {
    if (list.length === 2) {
      adj[list[0]].push(list[1]);
      adj[list[1]].push(list[0]);
    }
  }
  return { tris, adj };
}

export function convCollectUniqueVertices(
  mesh: ScanTriangleMesh,
  triIndices: readonly number[],
): Point[] {
  const seen = new Set<number>();
  const pts: Point[] = [];
  for (let i = 0; i < triIndices.length; i++) {
    const t = triIndices[i];
    const a = mesh.indices[t * 3];
    const b = mesh.indices[t * 3 + 1];
    const c = mesh.indices[t * 3 + 2];
    if (!seen.has(a)) {
      seen.add(a);
      pts.push(mesh.positions[a]);
    }
    if (!seen.has(b)) {
      seen.add(b);
      pts.push(mesh.positions[b]);
    }
    if (!seen.has(c)) {
      seen.add(c);
      pts.push(mesh.positions[c]);
    }
  }
  return pts;
}

export function convFitPlane(
  pts: readonly Point[],
  tris: readonly ConvTriInfo[],
  triIndices: readonly number[],
): { readonly params: FittedPlaneParams; readonly rms: number; readonly maxDev: number } {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let areaSum = 0;
  for (let i = 0; i < triIndices.length; i++) {
    const tr = tris[triIndices[i]];
    const w = Math.max(tr.area, 1e-6);
    nx += tr.normal[0] * w;
    ny += tr.normal[1] * w;
    nz += tr.normal[2] * w;
    areaSum += w;
  }
  const normal = convUnitSafe([nx / Math.max(areaSum, 1e-9), ny / Math.max(areaSum, 1e-9), nz / Math.max(areaSum, 1e-9)]);

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < pts.length; i++) {
    cx += pts[i][0];
    cy += pts[i][1];
    cz += pts[i][2];
  }
  const origin: Point = [cx / pts.length, cy / pts.length, cz / pts.length];
  const { u: uAxis, v: vAxis } = convOrthoBasis(normal);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let sqSum = 0;
  let maxDev = 0;
  for (let i = 0; i < pts.length; i++) {
    const d = sub(pts[i], origin);
    const dev = Math.abs(dot(d, normal));
    sqSum += dev * dev;
    if (dev > maxDev) maxDev = dev;
    const pu = dot(d, uAxis);
    const pv = dot(d, vAxis);
    if (pu < minU) minU = pu;
    if (pu > maxU) maxU = pu;
    if (pv < minV) minV = pv;
    if (pv > maxV) maxV = pv;
  }

  return {
    params: { kind: 'plane', origin, normal, uAxis, vAxis, minU, maxU, minV, maxV },
    rms: Math.sqrt(sqSum / pts.length),
    maxDev,
  };
}

function convSolveLinear3(A: number[][], b: number[]): Point | null {
  const M = [
    [A[0][0], A[0][1], A[0][2], b[0]],
    [A[1][0], A[1][1], A[1][2], b[1]],
    [A[2][0], A[2][1], A[2][2], b[2]],
  ];
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    for (let j = col; j <= 3; j++) M[col][j] /= diag;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = M[r][col];
      for (let j = col; j <= 3; j++) M[r][j] -= f * M[col][j];
    }
  }
  return [M[0][3], M[1][3], M[2][3]];
}

export function convFitSphere(
  pts: readonly Point[],
  tris: readonly ConvTriInfo[],
  triIndices: readonly number[],
): { readonly params: FittedSphereParams; readonly rms: number; readonly maxDev: number } | null {
  if (pts.length < 6) return null;
  // Algebraic Kasa sphere fit: 2*x*cx + 2*y*cy + 2*z*cz + d = x^2 + y^2 + z^2
  // Shift by mean to keep conditioning tight
  let mx = 0;
  let my = 0;
  let mz = 0;
  for (let i = 0; i < pts.length; i++) {
    mx += pts[i][0];
    my += pts[i][1];
    mz += pts[i][2];
  }
  const n = pts.length;
  mx /= n;
  my /= n;
  mz /= n;

  const A = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const b = [0, 0, 0];
  let meanR2 = 0;
  for (let i = 0; i < n; i++) {
    const x = pts[i][0] - mx;
    const y = pts[i][1] - my;
    const z = pts[i][2] - mz;
    meanR2 += x * x + y * y + z * z;
  }
  meanR2 /= n;

  for (let i = 0; i < n; i++) {
    const x = pts[i][0] - mx;
    const y = pts[i][1] - my;
    const z = pts[i][2] - mz;
    const r2 = x * x + y * y + z * z - meanR2;
    A[0][0] += 2 * x * x;
    A[0][1] += 2 * x * y;
    A[0][2] += 2 * x * z;
    A[1][1] += 2 * y * y;
    A[1][2] += 2 * y * z;
    A[2][2] += 2 * z * z;
    b[0] += x * r2;
    b[1] += y * r2;
    b[2] += z * r2;
  }
  A[1][0] = A[0][1];
  A[2][0] = A[0][2];
  A[2][1] = A[1][2];

  const relC = convSolveLinear3(A, b);
  if (!relC) return null;
  const center: Point = [mx + relC[0], my + relC[1], mz + relC[2]];
  let rSum = 0;
  for (let i = 0; i < n; i++) rSum += dist(pts[i], center);
  const radius = rSum / n;
  if (!(radius > 1e-4) || !Number.isFinite(radius)) return null;

  let sqSum = 0;
  let maxDev = 0;
  for (let i = 0; i < n; i++) {
    const dev = Math.abs(dist(pts[i], center) - radius);
    sqSum += dev * dev;
    if (dev > maxDev) maxDev = dev;
  }
  // Verify triangle normals align with radial vectors from sphere center (rejects 2-ring cylinders!)
  let normalAlignSum = 0;
  const normCov = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < triIndices.length; i++) {
    const tr = tris[triIndices[i]];
    const rad = convUnitSafe(sub(tr.centroid, center));
    normalAlignSum += Math.abs(dot(rad, tr.normal));
    const tn = tr.normal;
    normCov[0][0] += tn[0] * tn[0];
    normCov[0][1] += tn[0] * tn[1];
    normCov[0][2] += tn[0] * tn[2];
    normCov[1][1] += tn[1] * tn[1];
    normCov[1][2] += tn[1] * tn[2];
    normCov[2][2] += tn[2] * tn[2];
  }
  if (triIndices.length > 0 && normalAlignSum / triIndices.length < 0.985) {
    return null;
  }
  // Reject 2-ring / planar-normal cylinders whose vertices lie on a circumsphere:
  // along the minimum-normal-variance direction e0, a cylinder has |n · e0| ~ 0 while
  // its centroids have non-zero |dot(centroid - center, e0)| / radius; a true sphere tracks ~1:1.
  if (triIndices.length >= 4) {
    normCov[1][0] = normCov[0][1];
    normCov[2][0] = normCov[0][2];
    normCov[2][1] = normCov[1][2];
    const eig = convSymmetricEigen3(normCov);
    const e0 = eig.eigenvectors[0];
    let actualAxialSum = 0;
    let expectedAxialSum = 0;
    for (let i = 0; i < triIndices.length; i++) {
      const tr = tris[triIndices[i]];
      actualAxialSum += Math.abs(dot(tr.normal, e0));
      expectedAxialSum += Math.abs(dot(sub(tr.centroid, center), e0)) / radius;
    }
    const actualAxialMean = actualAxialSum / triIndices.length;
    const expectedAxialMean = expectedAxialSum / triIndices.length;
    if (expectedAxialMean > 1e-3 && actualAxialMean < expectedAxialMean * 0.45) {
      return null;
    }
  }

  return {
    params: { kind: 'sphere', center, radius },
    rms: Math.sqrt(sqSum / n),
    maxDev,
  };
}

export function convFitCylinder(
  pts: readonly Point[],
  tris: readonly ConvTriInfo[],
  triIndices: readonly number[],
): { readonly params: FittedCylinderParams; readonly rms: number; readonly maxDev: number } | null {
  if (triIndices.length < 4 || pts.length < 6) return null;
  // Estimate axis from pairwise cross products of triangle normals
  let ax = 0;
  let ay = 0;
  let az = 0;
  const step = Math.max(1, Math.floor(triIndices.length / 24));
  let refAxis: Point | null = null;
  for (let i = 0; i < triIndices.length; i += step) {
    const n1 = tris[triIndices[i]].normal;
    for (let j = i + step; j < triIndices.length; j += step) {
      const cr = cross(n1, tris[triIndices[j]].normal);
      const m = len(cr);
      if (m < 0.08) continue;
      let u = scale(cr, 1 / m);
      if (!refAxis) refAxis = u;
      else if (dot(u, refAxis) < 0) u = scale(u, -1);
      ax += u[0] * m;
      ay += u[1] * m;
      az += u[2] * m;
    }
  }
  if (len([ax, ay, az]) < 1e-6) return null;
  const axis = convUnitSafe([ax, ay, az]);
  const { u: uAxis, v: vAxis } = convOrthoBasis(axis);

  // Project points to 2D plane perpendicular to axis and fit circle (Kasa 2D)
  const n = pts.length;
  let mu = 0;
  let mv = 0;
  const us: number[] = [];
  const vs: number[] = [];
  const hs: number[] = [];
  for (let i = 0; i < n; i++) {
    const pu = dot(pts[i], uAxis);
    const pv = dot(pts[i], vAxis);
    const ph = dot(pts[i], axis);
    us.push(pu);
    vs.push(pv);
    hs.push(ph);
    mu += pu;
    mv += pv;
  }
  mu /= n;
  mv /= n;

  let suu = 0;
  let suv = 0;
  let svv = 0;
  let suuu = 0;
  let svvv = 0;
  let suvv = 0;
  let svuu = 0;
  for (let i = 0; i < n; i++) {
    const x = us[i] - mu;
    const y = vs[i] - mv;
    suu += x * x;
    suv += x * y;
    svv += y * y;
    suuu += x * x * x;
    svvv += y * y * y;
    suvv += x * y * y;
    svuu += y * x * x;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-10) return null;
  const rhs1 = 0.5 * (suuu + suvv);
  const rhs2 = 0.5 * (svvv + svuu);
  const cu = (rhs1 * svv - rhs2 * suv) / det + mu;
  const cv = (suu * rhs2 - suv * rhs1) / det + mv;

  let rSum = 0;
  let minH = Infinity;
  let maxH = -Infinity;
  for (let i = 0; i < n; i++) {
    rSum += Math.hypot(us[i] - cu, vs[i] - cv);
    if (hs[i] < minH) minH = hs[i];
    if (hs[i] > maxH) maxH = hs[i];
  }
  const radius = rSum / n;
  if (!(radius > 1e-4) || !(maxH - minH > 1e-4)) return null;

  let sqSum = 0;
  let maxDev = 0;
  for (let i = 0; i < n; i++) {
    const dev = Math.abs(Math.hypot(us[i] - cu, vs[i] - cv) - radius);
    sqSum += dev * dev;
    if (dev > maxDev) maxDev = dev;
  }

  const origin = add(add(scale(uAxis, cu), scale(vAxis, cv)), scale(axis, minH));

  // Determine whether cylinder normals point inward (concave bore / hole) or outward (boss)
  let radialDotSum = 0;
  for (let i = 0; i < triIndices.length; i++) {
    const tr = tris[triIndices[i]];
    const rel = sub(tr.centroid, origin);
    const radVec = sub(rel, scale(axis, dot(rel, axis)));
    radialDotSum += dot(radVec, tr.normal);
  }

  return {
    params: {
      kind: 'cylinder',
      origin,
      axis,
      radius,
      minHeight: 0,
      maxHeight: maxH - minH,
      isConcaveBore: radialDotSum < 0,
    },
    rms: Math.sqrt(sqSum / n),
    maxDev,
  };
}

export const CONV_CIRCLE_W = Math.SQRT1_2;
export const CONV_CIRCLE_KNOTS_9: readonly number[] = Object.freeze([
  0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1,
]);
export const CONV_CIRCLE_WEIGHTS_9: readonly number[] = Object.freeze([
  1, CONV_CIRCLE_W, 1, CONV_CIRCLE_W, 1, CONV_CIRCLE_W, 1, CONV_CIRCLE_W, 1,
]);
export const CONV_CIRCLE_XY_9: readonly (readonly [number, number])[] = Object.freeze([
  Object.freeze([1, 0] as const),
  Object.freeze([1, 1] as const),
  Object.freeze([0, 1] as const),
  Object.freeze([-1, 1] as const),
  Object.freeze([-1, 0] as const),
  Object.freeze([-1, -1] as const),
  Object.freeze([0, -1] as const),
  Object.freeze([1, -1] as const),
  Object.freeze([1, 0] as const),
]);
export const CONV_HALF_ARC_KNOTS_5: readonly number[] = Object.freeze([
  0, 0, 0, 0.5, 0.5, 1, 1, 1,
]);
export const CONV_HALF_ARC_WEIGHTS_5: readonly number[] = Object.freeze([
  1, CONV_CIRCLE_W, 1, CONV_CIRCLE_W, 1,
]);

/** Symmetric 3x3 Jacobi eigensolver returning eigenvalues & unit eigenvectors sorted ascending. */
function convSymmetricEigen3(M: readonly (readonly number[])[]): {
  readonly eigenvalues: readonly [number, number, number];
  readonly eigenvectors: readonly [Point, Point, Point];
} {
  const A = [
    [M[0][0], M[0][1], M[0][2]],
    [M[1][0], M[1][1], M[1][2]],
    [M[2][0], M[2][1], M[2][2]],
  ];
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 24; sweep++) {
    let p = 0;
    let q = 1;
    let maxOff = Math.abs(A[0][1]);
    if (Math.abs(A[0][2]) > maxOff) {
      p = 0;
      q = 2;
      maxOff = Math.abs(A[0][2]);
    }
    if (Math.abs(A[1][2]) > maxOff) {
      p = 1;
      q = 2;
      maxOff = Math.abs(A[1][2]);
    }
    if (maxOff < 1e-15) break;
    const app = A[p][p];
    const aqq = A[q][q];
    const apq = A[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau));
    const c = 1 / Math.hypot(1, t);
    const s = t * c;
    A[p][p] = app - t * apq;
    A[q][q] = aqq + t * apq;
    A[p][q] = 0;
    A[q][p] = 0;
    for (let r = 0; r < 3; r++) {
      if (r === p || r === q) continue;
      const arp = A[r][p];
      const arq = A[r][q];
      A[r][p] = c * arp - s * arq;
      A[p][r] = A[r][p];
      A[r][q] = s * arp + c * arq;
      A[q][r] = A[r][q];
    }
    for (let r = 0; r < 3; r++) {
      const vrp = V[r][p];
      const vrq = V[r][q];
      V[r][p] = c * vrp - s * vrq;
      V[r][q] = s * vrp + c * vrq;
    }
  }
  const order = [0, 1, 2].sort((i, j) => A[i][i] - A[j][j]);
  const eigs = order.map((k) => A[k][k]) as [number, number, number];
  const vecs = order.map((k) => convUnitSafe([V[0][k], V[1][k], V[2][k]])) as [Point, Point, Point];
  return { eigenvalues: eigs, eigenvectors: vecs };
}

function convFitCircle2D(
  xs: readonly number[],
  ys: readonly number[],
): { readonly cx: number; readonly cy: number; readonly r: number } | null {
  const n = xs.length;
  if (n < 3) return null;
  let mu = 0;
  let mv = 0;
  for (let i = 0; i < n; i++) {
    mu += xs[i];
    mv += ys[i];
  }
  mu /= n;
  mv /= n;
  let suu = 0;
  let suv = 0;
  let svv = 0;
  let suuu = 0;
  let svvv = 0;
  let suvv = 0;
  let svuu = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i] - mu;
    const y = ys[i] - mv;
    suu += x * x;
    suv += x * y;
    svv += y * y;
    suuu += x * x * x;
    svvv += y * y * y;
    suvv += x * y * y;
    svuu += y * x * x;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-10) return null;
  const rhs1 = 0.5 * (suuu + suvv);
  const rhs2 = 0.5 * (svvv + svuu);
  const cx = (rhs1 * svv - rhs2 * suv) / det + mu;
  const cy = (suu * rhs2 - suv * rhs1) / det + mv;
  let rSum = 0;
  for (let i = 0; i < n; i++) rSum += Math.hypot(xs[i] - cx, ys[i] - cy);
  const r = rSum / n;
  if (!Number.isFinite(r) || r <= 1e-5) return null;
  return { cx, cy, r };
}

export function convFitCone(
  pts: readonly Point[],
  tris: readonly ConvTriInfo[],
  triIndices: readonly number[],
): { readonly params: FittedConeParams; readonly rms: number; readonly maxDev: number } | null {
  if (triIndices.length < 6 || pts.length < 6) return null;
  // Cone unit normals satisfy n_i · axis = const => (n_i - meanN) ⊥ axis for BOTH full 360°
  // and partial (< 360°) cones, external or concave internal countersinks.
  let mnx = 0;
  let mny = 0;
  let mnz = 0;
  let wSum = 0;
  for (let i = 0; i < triIndices.length; i++) {
    const tr = tris[triIndices[i]];
    const w = Math.max(tr.area, 1e-6);
    mnx += tr.normal[0] * w;
    mny += tr.normal[1] * w;
    mnz += tr.normal[2] * w;
    wSum += w;
  }
  if (wSum <= 0) return null;
  mnx /= wSum;
  mny /= wSum;
  mnz /= wSum;

  const cov = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < triIndices.length; i++) {
    const tr = tris[triIndices[i]];
    const w = Math.max(tr.area, 1e-6);
    const dx = tr.normal[0] - mnx;
    const dy = tr.normal[1] - mny;
    const dz = tr.normal[2] - mnz;
    cov[0][0] += w * dx * dx;
    cov[0][1] += w * dx * dy;
    cov[0][2] += w * dx * dz;
    cov[1][1] += w * dy * dy;
    cov[1][2] += w * dy * dz;
    cov[2][2] += w * dz * dz;
  }
  cov[1][0] = cov[0][1];
  cov[2][0] = cov[0][2];
  cov[2][1] = cov[1][2];

  const trace = cov[0][0] + cov[1][1] + cov[2][2];
  if (trace < 1e-4 * wSum) return null; // Planar region

  const eig = convSymmetricEigen3(cov);
  // Smallest eigenvalue must be much smaller than the largest (normals lie in a plane ⊥ axis)
  if (eig.eigenvalues[2] <= 1e-9 || eig.eigenvalues[0] / eig.eigenvalues[2] > 0.08) return null;
  let axis = eig.eigenvectors[0];

  // Verify normals maintain a consistent non-zero axial tilt sin(alpha) = |n · axis|
  let dotMean = 0;
  for (let i = 0; i < triIndices.length; i++) {
    dotMean += dot(tris[triIndices[i]].normal, axis);
  }
  dotMean /= triIndices.length;
  const sinFromNormals = Math.abs(dotMean);
  if (sinFromNormals < 0.03 || sinFromNormals > 0.99) return null;

  let maxDotSpread = 0;
  for (let i = 0; i < triIndices.length; i++) {
    const s = Math.abs(dot(tris[triIndices[i]].normal, axis) - dotMean);
    if (s > maxDotSpread) maxDotSpread = s;
  }
  if (maxDotSpread > 0.25) return null;

  // Recover exact 3D apex by intersecting all triangle tangent planes: (n_i · A) = (n_i · p_i).
  // Works accurately on both full 360° cones and partial (< 360°) concave/convex cone patches!
  const A = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const rhs = [0, 0, 0];
  for (let i = 0; i < triIndices.length; i++) {
    const tr = tris[triIndices[i]];
    const w = Math.max(tr.area, 1e-6);
    const n = tr.normal;
    const d = dot(n, tr.centroid);
    A[0][0] += w * n[0] * n[0];
    A[0][1] += w * n[0] * n[1];
    A[0][2] += w * n[0] * n[2];
    A[1][1] += w * n[1] * n[1];
    A[1][2] += w * n[1] * n[2];
    A[2][2] += w * n[2] * n[2];
    rhs[0] += w * d * n[0];
    rhs[1] += w * d * n[1];
    rhs[2] += w * d * n[2];
  }
  A[1][0] = A[0][1];
  A[2][0] = A[0][2];
  A[2][1] = A[1][2];

  const solvedApex = convSolveLinear3(A, rhs);
  const basis0 = convOrthoBasis(axis);
  let cu: number;
  let cv: number;
  if (solvedApex) {
    cu = dot(solvedApex, basis0.u);
    cv = dot(solvedApex, basis0.v);
  } else {
    cu = 0;
    cv = 0;
    for (let i = 0; i < pts.length; i++) {
      cu += dot(pts[i], basis0.u);
      cv += dot(pts[i], basis0.v);
    }
    cu /= pts.length;
    cv /= pts.length;
  }
  const axisPoint = add(scale(basis0.u, cu), scale(basis0.v, cv));

  // Ordinary linear regression r(h) = slope * h + intercept to determine sign (±tan alpha) & hApex
  const hs: number[] = new Array(pts.length);
  const rs: number[] = new Array(pts.length);
  let hMean = 0;
  let rMean = 0;
  for (let i = 0; i < pts.length; i++) {
    const h = dot(pts[i], axis);
    const proj = sub(pts[i], add(axisPoint, scale(axis, h)));
    const r = len(proj);
    hs[i] = h;
    rs[i] = r;
    hMean += h;
    rMean += r;
  }
  hMean /= pts.length;
  rMean /= pts.length;

  let shh = 0;
  let shr = 0;
  for (let i = 0; i < pts.length; i++) {
    const dh = hs[i] - hMean;
    shh += dh * dh;
    shr += dh * (rs[i] - rMean);
  }
  if (shh <= 1e-10) return null;
  let slope = shr / shh;
  const intercept = rMean - slope * hMean;
  if (!Number.isFinite(slope) || Math.abs(slope) < 0.03) return null;

  const halfAngleRad = Math.atan(Math.abs(slope));
  if (halfAngleRad < 0.04 || halfAngleRad > 1.45) return null;
  // Cross-check geometry slope angle against surface normal tilt angle
  if (Math.abs(Math.sin(halfAngleRad) - sinFromNormals) > 0.15) return null;

  // Canonicalize axis so radius decreases along +axis (i.e. +axis points from wide end toward apex)
  if (slope > 0) {
    axis = scale(axis, -1);
    for (let i = 0; i < hs.length; i++) hs[i] = -hs[i];
    slope = -slope;
  }

  const tanA = Math.tan(halfAngleRad);
  const hApex = -intercept / slope;
  if (!Number.isFinite(hApex)) return null;

  let minH = Infinity;
  let maxH = -Infinity;
  let sqSum = 0;
  let maxDev = 0;
  for (let i = 0; i < pts.length; i++) {
    const h = hs[i];
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
    const expectedR = Math.max(0, (hApex - h) * tanA);
    const dev = Math.abs(rs[i] - expectedR) * Math.cos(halfAngleRad);
    sqSum += dev * dev;
    if (dev > maxDev) maxDev = dev;
  }
  if (!(maxH - minH > 1e-4)) return null;

  const apex = add(axisPoint, scale(axis, hApex));
  return {
    params: { kind: 'cone', apex, axis, halfAngleRad, minHeight: minH, maxHeight: maxH },
    rms: Math.sqrt(sqSum / pts.length),
    maxDev,
  };
}

export function convFitTorus(
  pts: readonly Point[],
  tris: readonly ConvTriInfo[],
  triIndices: readonly number[],
): { readonly params: FittedTorusParams; readonly rms: number; readonly maxDev: number } | null {
  if (triIndices.length < 12 || pts.length < 12) return null;
  const n = pts.length;
  let mx = 0;
  let my = 0;
  let mz = 0;
  for (let i = 0; i < n; i++) {
    mx += pts[i][0];
    my += pts[i][1];
    mz += pts[i][2];
  }
  mx /= n;
  my /= n;
  mz /= n;

  const mp = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < n; i++) {
    const dx = pts[i][0] - mx;
    const dy = pts[i][1] - my;
    const dz = pts[i][2] - mz;
    mp[0][0] += dx * dx;
    mp[0][1] += dx * dy;
    mp[0][2] += dx * dz;
    mp[1][1] += dy * dy;
    mp[1][2] += dy * dz;
    mp[2][2] += dz * dz;
  }
  mp[1][0] = mp[0][1];
  mp[2][0] = mp[0][2];
  mp[2][1] = mp[1][2];

  const eig = convSymmetricEigen3(mp);
  let best: { readonly params: FittedTorusParams; readonly rms: number; readonly maxDev: number } | null = null;

  for (const axis of eig.eigenvectors) {
    const { u: uAxis, v: vAxis } = convOrthoBasis(axis);
    const us: number[] = new Array(n);
    const vs: number[] = new Array(n);
    const zs: number[] = new Array(n);
    for (let i = 0; i < n; i++) {
      us[i] = dot(pts[i], uAxis);
      vs[i] = dot(pts[i], vAxis);
      zs[i] = dot(pts[i], axis);
    }

    const majorCircle = convFitCircle2D(us, vs);
    const cu = majorCircle ? majorCircle.cx : dot([mx, my, mz], uAxis);
    const cv = majorCircle ? majorCircle.cy : dot([mx, my, mz], vAxis);

    const rhos: number[] = new Array(n);
    for (let i = 0; i < n; i++) {
      rhos[i] = Math.hypot(us[i] - cu, vs[i] - cv);
    }
    const minorFit = convFitCircle2D(rhos, zs);
    if (!minorFit) continue;
    const majorRadius = minorFit.cx;
    const minorRadius = minorFit.r;
    const cz = minorFit.cy;
    if (!(majorRadius > 1e-4) || !(minorRadius > 1e-4) || !(majorRadius > minorRadius * 1.05)) continue;

    const center = add(add(scale(uAxis, cu), scale(vAxis, cv)), scale(axis, cz));

    let sqSum = 0;
    let maxDev = 0;
    for (let i = 0; i < n; i++) {
      const dev = Math.abs(Math.hypot(rhos[i] - majorRadius, zs[i] - cz) - minorRadius);
      sqSum += dev * dev;
      if (dev > maxDev) maxDev = dev;
    }
    const rms = Math.sqrt(sqSum / n);

    // Verify triangle normals match analytic torus tube normals
    let alignSum = 0;
    for (let i = 0; i < triIndices.length; i++) {
      const tr = tris[triIndices[i]];
      const rel = sub(tr.centroid, center);
      const z = dot(rel, axis);
      const radial = sub(rel, scale(axis, z));
      const rLen = len(radial);
      if (rLen <= 1e-9) continue;
      const tubeCenter = add(center, scale(radial, majorRadius / rLen));
      const tubeNormal = convUnitSafe(sub(tr.centroid, tubeCenter));
      alignSum += Math.abs(dot(tubeNormal, tr.normal));
    }
    if (alignSum / triIndices.length < 0.96) continue;

    if (!best || rms < best.rms) {
      const uAngles: number[] = new Array(n);
      const vAngles: number[] = new Array(n);
      for (let i = 0; i < n; i++) {
        uAngles[i] = Math.atan2(vs[i] - cv, us[i] - cu);
        vAngles[i] = Math.atan2(zs[i] - cz, rhos[i] - majorRadius);
      }
      const uRange = convCircularAngularRange(uAngles);
      const vRange = convCircularAngularRange(vAngles);
      best = {
        params: {
          kind: 'torus',
          center,
          axis,
          majorRadius,
          minorRadius,
          ...(uRange ? { uRange } : {}),
          ...(vRange ? { vRange } : {}),
        },
        rms,
        maxDev,
      };
    }
  }

  return best;
}

/**
 * Determine whether angular samples cover a full 360° circle (returns undefined) or a partial arc
 * [startRad, endRad] with endRad - startRad < 2π (snapping endpoints near exact multiples of π/2).
 */
function convCircularAngularRange(angles: readonly number[]): readonly [number, number] | undefined {
  const n = angles.length;
  if (n < 3) return undefined;
  const twoPi = 2 * Math.PI;
  const norm = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let a = angles[i] % twoPi;
    if (a < 0) a += twoPi;
    norm[i] = a;
  }
  norm.sort();
  let maxGap = -1;
  let gapAfterIdx = 0;
  for (let i = 0; i < n; i++) {
    const next = i + 1 < n ? norm[i + 1] : norm[0] + twoPi;
    const gap = next - norm[i];
    if (gap > maxGap) {
      maxGap = gap;
      gapAfterIdx = i;
    }
  }
  // Full circle if no angular gap exceeds 30°
  if (maxGap <= (30 * Math.PI) / 180) return undefined;
  const startRaw = norm[(gapAfterIdx + 1) % n];
  const endRaw = startRaw + (twoPi - maxGap);
  const snapQuarter = (rad: number): number => {
    const q = Math.round(rad / (Math.PI / 2)) * (Math.PI / 2);
    return Math.abs(rad - q) <= 2e-2 ? q : rad;
  };
  const start = snapQuarter(startRaw);
  const end = snapQuarter(endRaw);
  if (!(end - start > 1e-4) || end - start >= twoPi - 1e-3) return undefined;
  return [start, end];
}
