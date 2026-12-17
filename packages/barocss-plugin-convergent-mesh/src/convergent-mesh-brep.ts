// Convergent B-Rep x Mesh Modeling & 3D Scan Mesh-to-Editable-B-Rep Reverse Engineering (#3498):
// - 3D Scan Reverse Engineering (`meshToBrep`): normal-guided region growing + deterministic
//   RANSAC primitive segmentation (Plane, Cylinder, Cone, Sphere, Torus) + exact analytic NURBS
//   surface fitting + watertight B-Rep construction (`sewSolid` / `buildBrep`) + editable
//   parametric feature-tree synthesis (`Extrude`, `Revolve`, `Hole`).
// - Convergent B-Rep x Mesh Modeling (`applyConvergentMeshFeature`): direct precision engineering
//   operations (planar datum cut, cylindrical bolt hole, mounting boss) on dense triangle meshes
//   producing watertight convergent meshes with preserved analytic B-Rep face-group tags.

import {
  booleanAnalytic,
  brepFromPrismatic,
  brepFromTriangles,
  brepMassProperties,
  facetBoolean,
  facetBrepFromTriangles,
  prismaticFromProfile,
  revolveProfile,
  transformBrep,
  type BrepCheckReport,
  type Curve,
  type Point,
  type Surface,
} from '@barocss/cad';
import {
  BrepError,
  add,
  buildBrep,
  checkBrep,
  cross,
  dist,
  dot,
  len,
  scale,
  splitSoup,
  sub,
  tessellateBrep,
  weldPoints27,
  type Brep,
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

export interface SegmentedMeshPrimitiveRegion {
  readonly regionId: string;
  readonly primitive: FittedAnalyticPrimitive;
  readonly triangleIndices: readonly number[];
  readonly vertexCount: number;
  readonly rmsDeviationMM: number;
  readonly maxDeviationMM: number;
  readonly surface: Surface;
}

export interface SynthesizedEditableFeature {
  readonly featureId: string;
  readonly kind: 'extrude' | 'revolve' | 'hole' | 'shell-patch';
  readonly sourceRegionIds: readonly string[];
  readonly parameters: Readonly<Record<string, number | string | boolean>>;
}

export interface MeshToBrepOptions {
  readonly id?: string;
  /** Target RMS fit tolerance in mm (default: 0.05 mm). */
  readonly distanceToleranceMM?: number;
  /** Max normal dihedral angle (deg) for planar region growing (default: 18 deg). */
  readonly normalAngleDeg?: number;
  /** Minimum triangles per segmented region (default: 2). */
  readonly minRegionTriangles?: number;
  /** Synthesize editable parametric feature tree (`Extrude`/`Revolve`/`Hole`) (default: true). */
  readonly synthesizeFeatureTree?: boolean;
}

export interface MeshToBrepResult {
  readonly brep: Brep;
  readonly strictCheck: BrepCheckReport;
  readonly regions: readonly SegmentedMeshPrimitiveRegion[];
  readonly overallRmsDeviationMM: number;
  readonly maxDeviationMM: number;
  readonly synthesizedFeatures: readonly SynthesizedEditableFeature[];
}

export interface ConvergentDatumPlaneCutOp {
  readonly kind: 'datum-plane-cut';
  readonly id?: string;
  /** Point on the cutting datum plane. */
  readonly origin: Point;
  /** Outward normal of the removed half-space (geometry on the negative side is kept). */
  readonly normal: Point;
}

export interface ConvergentCylindricalHoleOp {
  readonly kind: 'cylindrical-hole';
  readonly id?: string;
  readonly origin: Point;
  readonly axis: Point;
  readonly radius: number;
  readonly depth?: number;
  readonly radialSegments?: number;
}

export interface ConvergentMountingBossOp {
  readonly kind: 'mounting-boss';
  readonly id?: string;
  readonly origin: Point;
  readonly axis: Point;
  readonly radius: number;
  readonly height: number;
  readonly radialSegments?: number;
}

export type ConvergentFeatureOp =
  | ConvergentDatumPlaneCutOp
  | ConvergentCylindricalHoleOp
  | ConvergentMountingBossOp;

export interface ConvergentAnalyticFaceGroup {
  readonly groupId: string;
  readonly source: 'scan-mesh' | 'analytic-feature';
  readonly analyticKind?: 'plane' | 'cylinder';
  readonly origin?: Point;
  readonly axisOrNormal?: Point;
  readonly radius?: number;
  readonly triangleStart: number;
  readonly triangleCount: number;
}

export interface ConvergentTaggedMesh {
  readonly id: string;
  readonly positions: readonly Point[];
  readonly indices: readonly number[];
  readonly faceGroups: readonly ConvergentAnalyticFaceGroup[];
}

export interface ConvergentMeshFeatureResult {
  readonly mesh: ConvergentTaggedMesh;
  readonly watertight: boolean;
  readonly openBoundaryEdgeCount: number;
  readonly analyticFaceGroupCount: number;
  readonly removedTriangleCount: number;
  readonly addedTriangleCount: number;
}

interface ConvTriInfo {
  readonly idx: number;
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly centroid: Point;
  readonly normal: Point;
  readonly area: number;
}

function convInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] Convergent mesh/B-Rep: ${detail}`);
}

function convUnitSafe(v: Point, fallback: Point = [0, 0, 1]): Point {
  const m = len(v);
  if (!Number.isFinite(m) || m <= 1e-12) return fallback;
  return [v[0] / m, v[1] / m, v[2] / m];
}

function convOrthoBasis(axis: Point): { readonly u: Point; readonly v: Point; readonly w: Point } {
  const w = convUnitSafe(axis, [0, 0, 1]);
  const ref: Point = Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = convUnitSafe(cross(ref, w), [1, 0, 0]);
  const v = convUnitSafe(cross(w, u), [0, 1, 0]);
  return { u, v, w };
}

function convValidateMesh(mesh: ScanTriangleMesh): void {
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

function convBuildTriangleInfos(mesh: ScanTriangleMesh): {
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

function convCollectUniqueVertices(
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

function convFitPlane(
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

function convFitSphere(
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
  for (let i = 0; i < triIndices.length; i++) {
    const tr = tris[triIndices[i]];
    const rad = convUnitSafe(sub(tr.centroid, center));
    normalAlignSum += Math.abs(dot(rad, tr.normal));
  }
  if (triIndices.length > 0 && normalAlignSum / triIndices.length < 0.985) {
    return null;
  }

  return {
    params: { kind: 'sphere', center, radius },
    rms: Math.sqrt(sqSum / n),
    maxDev,
  };
}

function convFitCylinder(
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

const CONV_CIRCLE_W = Math.SQRT1_2;
const CONV_CIRCLE_KNOTS_9: readonly number[] = Object.freeze([
  0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1,
]);
const CONV_CIRCLE_WEIGHTS_9: readonly number[] = Object.freeze([
  1, CONV_CIRCLE_W, 1, CONV_CIRCLE_W, 1, CONV_CIRCLE_W, 1, CONV_CIRCLE_W, 1,
]);
const CONV_CIRCLE_XY_9: readonly (readonly [number, number])[] = Object.freeze([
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
const CONV_HALF_ARC_KNOTS_5: readonly number[] = Object.freeze([
  0, 0, 0, 0.5, 0.5, 1, 1, 1,
]);
const CONV_HALF_ARC_WEIGHTS_5: readonly number[] = Object.freeze([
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

function convFitCone(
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

function convFitTorus(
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

/** Build exact rational degree-2 unit circle (or partial arc) poles, weights, and clamped knots. */
function convBuildCircleArc(range?: readonly [number, number]): {
  readonly xy: readonly (readonly [number, number])[];
  readonly weights: readonly number[];
  readonly knots: readonly number[];
} {
  if (!range) {
    return { xy: CONV_CIRCLE_XY_9, weights: CONV_CIRCLE_WEIGHTS_9, knots: CONV_CIRCLE_KNOTS_9 };
  }
  const [a0, a1] = range;
  const sweep = a1 - a0;
  if (sweep >= 2 * Math.PI - 1e-4) {
    return { xy: CONV_CIRCLE_XY_9, weights: CONV_CIRCLE_WEIGHTS_9, knots: CONV_CIRCLE_KNOTS_9 };
  }
  const spans = Math.max(1, Math.ceil(sweep / (Math.PI / 2)));
  const dTheta = sweep / spans;
  const wMid = Math.cos(dTheta / 2);
  const xy: Array<readonly [number, number]> = [];
  const weights: number[] = [];
  const knots: number[] = [0, 0, 0];
  for (let s = 0; s < spans; s++) {
    const tA = a0 + s * dTheta;
    const tM = tA + dTheta / 2;
    if (s === 0) {
      xy.push([Math.cos(tA), Math.sin(tA)]);
      weights.push(1);
    }
    xy.push([Math.cos(tM) / wMid, Math.sin(tM) / wMid]);
    weights.push(wMid);
    const tB = a0 + (s + 1) * dTheta;
    xy.push([Math.cos(tB), Math.sin(tB)]);
    weights.push(1);
    if (s + 1 < spans) {
      const k = (s + 1) / spans;
      knots.push(k, k);
    }
  }
  knots.push(1, 1, 1);
  return { xy, weights, knots };
}

function convBuildSurfaceForPrimitive(id: string, prim: FittedAnalyticPrimitive): Surface {
  if (prim.kind === 'plane') {
    const pad = 1e-4;
    const u0 = prim.minU - pad;
    const u1 = prim.maxU + pad;
    const v0 = prim.minV - pad;
    const v1 = prim.maxV + pad;
    const p00 = add(add(prim.origin, scale(prim.uAxis, u0)), scale(prim.vAxis, v0));
    const p01 = add(add(prim.origin, scale(prim.uAxis, u0)), scale(prim.vAxis, v1));
    const p10 = add(add(prim.origin, scale(prim.uAxis, u1)), scale(prim.vAxis, v0));
    const p11 = add(add(prim.origin, scale(prim.uAxis, u1)), scale(prim.vAxis, v1));
    return {
      kind: 'surface',
      id,
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [
        [p00, p01],
        [p10, p11],
      ],
      weights: [
        [1, 1],
        [1, 1],
      ],
    };
  }

  if (prim.kind === 'cylinder') {
    // Exact degree-2x1 rational NURBS cylinder (9-CP full circle with cos(pi/4) weights)
    const { u: uAxis, v: vAxis } = convOrthoBasis(prim.axis);
    const botCenter = add(prim.origin, scale(prim.axis, prim.minHeight));
    const topCenter = add(prim.origin, scale(prim.axis, prim.maxHeight));
    const controlPoints: Point[][] = [];
    const weights: number[][] = [];
    for (let i = 0; i < CONV_CIRCLE_XY_9.length; i++) {
      const [cx, cy] = CONV_CIRCLE_XY_9[i];
      const w = CONV_CIRCLE_WEIGHTS_9[i];
      const radial = add(scale(uAxis, cx * prim.radius), scale(vAxis, cy * prim.radius));
      controlPoints.push([add(botCenter, radial), add(topCenter, radial)]);
      weights.push([w, w]);
    }
    return {
      kind: 'surface',
      id,
      degreeU: 2,
      degreeV: 1,
      knotsU: [...CONV_CIRCLE_KNOTS_9],
      knotsV: [0, 0, 1, 1],
      controlPoints,
      weights,
    };
  }

  if (prim.kind === 'cone') {
    // Exact degree-2x1 rational NURBS cone surface matching (apex, axis, halfAngleRad, minHeight, maxHeight)
    const { u: uAxis, v: vAxis } = convOrthoBasis(prim.axis);
    const hApex = dot(prim.apex, prim.axis);
    const h0 = prim.minHeight;
    const h1 = prim.maxHeight;
    const tanA = Math.tan(prim.halfAngleRad);
    const r0 = Math.max(0, Math.abs(hApex - h0) * tanA);
    const r1 = Math.max(0, Math.abs(hApex - h1) * tanA);
    const c0 = add(prim.apex, scale(prim.axis, h0 - hApex));
    const c1 = add(prim.apex, scale(prim.axis, h1 - hApex));
    const controlPoints: Point[][] = [];
    const weights: number[][] = [];
    for (let i = 0; i < CONV_CIRCLE_XY_9.length; i++) {
      const [cx, cy] = CONV_CIRCLE_XY_9[i];
      const w = CONV_CIRCLE_WEIGHTS_9[i];
      const unitRad = add(scale(uAxis, cx), scale(vAxis, cy));
      controlPoints.push([add(c0, scale(unitRad, r0)), add(c1, scale(unitRad, r1))]);
      weights.push([w, w]);
    }
    return {
      kind: 'surface',
      id,
      degreeU: 2,
      degreeV: 1,
      knotsU: [...CONV_CIRCLE_KNOTS_9],
      knotsV: [0, 0, 1, 1],
      controlPoints,
      weights,
    };
  }

  if (prim.kind === 'torus') {
    // Exact degree-2x2 rational NURBS torus (full 360°x360° or partial uRange/vRange patch, #4401)
    const { u: uAxis, v: vAxis } = convOrthoBasis(prim.axis);
    const R = prim.majorRadius;
    const r = prim.minorRadius;
    const uArc = convBuildCircleArc(prim.uRange);
    const vArc = convBuildCircleArc(prim.vRange);
    const controlPoints: Point[][] = [];
    const weights: number[][] = [];
    for (let i = 0; i < uArc.xy.length; i++) {
      const [ux, uy] = uArc.xy[i];
      const wu = uArc.weights[i];
      const radialDir = add(scale(uAxis, ux), scale(vAxis, uy));
      const row: Point[] = [];
      const wRow: number[] = [];
      for (let j = 0; j < vArc.xy.length; j++) {
        const [vx, vy] = vArc.xy[j];
        const wv = vArc.weights[j];
        const rho = R + r * vx;
        const z = r * vy;
        row.push(add(add(prim.center, scale(radialDir, rho)), scale(prim.axis, z)));
        wRow.push(wu * wv);
      }
      controlPoints.push(row);
      weights.push(wRow);
    }
    return {
      kind: 'surface',
      id,
      degreeU: 2,
      degreeV: 2,
      knotsU: [...uArc.knots],
      knotsV: [...vArc.knots],
      controlPoints,
      weights,
    };
  }

  // Exact degree-2x2 rational NURBS sphere (9-CP equator x 5-CP meridian arc [-pi/2, +pi/2])
  const r = prim.radius;
  const meridianRZ: readonly (readonly [number, number])[] = [
    [0, -r],
    [r, -r],
    [r, 0],
    [r, r],
    [0, r],
  ];
  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  for (let i = 0; i < CONV_CIRCLE_XY_9.length; i++) {
    const [ux, uy] = CONV_CIRCLE_XY_9[i];
    const wu = CONV_CIRCLE_WEIGHTS_9[i];
    const row: Point[] = [];
    const wRow: number[] = [];
    for (let j = 0; j < meridianRZ.length; j++) {
      const [rho, z] = meridianRZ[j];
      const wv = CONV_HALF_ARC_WEIGHTS_5[j];
      row.push([prim.center[0] + rho * ux, prim.center[1] + rho * uy, prim.center[2] + z]);
      wRow.push(wu * wv);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 2,
    knotsU: [...CONV_CIRCLE_KNOTS_9],
    knotsV: [...CONV_HALF_ARC_KNOTS_5],
    controlPoints,
    weights,
  };
}

function convBoundaryIsoCurve(s: Surface, side: 'v0' | 'v1' | 'u0' | 'u1', id: string): Curve {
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

function convCurveIsCollapsed(c: Curve, tol = 1e-6): boolean {
  const p0 = c.controlPoints[0];
  for (let i = 1; i < c.controlPoints.length; i++) {
    if (dist(p0, c.controlPoints[i]) > tol) return false;
  }
  return true;
}

function convCurvesCoincide(a: Curve, b: Curve, tol = 1e-5): boolean {
  if (a.controlPoints.length !== b.controlPoints.length || a.degree !== b.degree) return false;
  for (let i = 0; i < a.controlPoints.length; i++) {
    if (dist(a.controlPoints[i], b.controlPoints[i]) > tol) return false;
    if (Math.abs(a.weights[i] - b.weights[i]) > 1e-5) return false;
  }
  return true;
}

function convBuildBrepFromRegions(id: string, regions: readonly SegmentedMeshPrimitiveRegion[]): Brep {
  const vertices: Array<{ id: string; point: Point }> = [];
  const edges: Array<{ id: string; curve: Curve; vertices: readonly [string, string] }> = [];
  const shells: Array<{
    id: string;
    closed: boolean;
    faces: Array<{
      id: string;
      surface: Surface;
      sense: 'forward';
      loops: readonly {
        kind: 'outer';
        uses: readonly { edge: string; sense: 'forward' | 'reversed' }[];
      }[];
    }>;
  }> = [];

  for (let ri = 0; ri < regions.length; ri++) {
    const s = regions[ri].surface;
    const nu = s.controlPoints.length;
    const nv = s.controlPoints[0].length;
    const localVerts: Array<{ id: string; point: Point }> = [];
    const getOrAddCornerVertex = (pt: Point): string => {
      for (const existing of localVerts) {
        if (dist(existing.point, pt) <= 1e-5) return existing.id;
      }
      const vid = `${id}_v_${ri}_${localVerts.length}`;
      const entry = { id: vid, point: pt };
      localVerts.push(entry);
      vertices.push(entry);
      return vid;
    };

    // Deduplicate periodic seam corner vertices (u=0/u=1 and/or v=0/v=1)
    const v0 = getOrAddCornerVertex(s.controlPoints[0][0]);
    const v1 = getOrAddCornerVertex(s.controlPoints[nu - 1][0]);
    const v2 = getOrAddCornerVertex(s.controlPoints[nu - 1][nv - 1]);
    const v3 = getOrAddCornerVertex(s.controlPoints[0][nv - 1]);

    const cV0 = convBoundaryIsoCurve(s, 'v0', `${id}_e_${ri}_0`);
    const cU1 = convBoundaryIsoCurve(s, 'u1', `${id}_e_${ri}_1`);
    const cV1 = convBoundaryIsoCurve(s, 'v1', `${id}_e_${ri}_2`);
    const cU0 = convBoundaryIsoCurve(s, 'u0', `${id}_e_${ri}_3`);

    const v0Collapsed = convCurveIsCollapsed(cV0);
    const v1Collapsed = convCurveIsCollapsed(cV1);
    const u0Collapsed = convCurveIsCollapsed(cU0);
    const u1Collapsed = convCurveIsCollapsed(cU1);

    const periodicU = !u0Collapsed && !u1Collapsed && convCurvesCoincide(cU0, cU1);
    const periodicV = !v0Collapsed && !v1Collapsed && convCurvesCoincide(cV0, cV1);

    const uses: Array<{ edge: string; sense: 'forward' | 'reversed' }> = [];
    let eV0Id: string | null = null;
    if (!v0Collapsed) {
      eV0Id = cV0.id;
      edges.push({ id: eV0Id, curve: cV0, vertices: [v0, v1] });
      uses.push({ edge: eV0Id, sense: 'forward' });
    }

    let eUSeamId: string | null = null;
    if (!u1Collapsed) {
      eUSeamId = cU1.id;
      edges.push({ id: eUSeamId, curve: cU1, vertices: [v1, v2] });
      uses.push({ edge: eUSeamId, sense: 'forward' });
    }

    if (!v1Collapsed) {
      if (periodicV && eV0Id) {
        uses.push({ edge: eV0Id, sense: 'reversed' });
      } else {
        edges.push({ id: cV1.id, curve: cV1, vertices: [v3, v2] });
        uses.push({ edge: cV1.id, sense: 'reversed' });
      }
    }

    if (!u0Collapsed) {
      if (periodicU && eUSeamId) {
        uses.push({ edge: eUSeamId, sense: 'reversed' });
      } else {
        edges.push({ id: cU0.id, curve: cU0, vertices: [v0, v3] });
        uses.push({ edge: cU0.id, sense: 'reversed' });
      }
    }

    const isClosedSurface =
      (periodicU && v0Collapsed && v1Collapsed) || (periodicU && periodicV);

    shells.push({
      id: `${id}_shell_${ri}`,
      closed: isClosedSurface,
      faces: [
        {
          id: regions[ri].regionId,
          surface: s,
          sense: 'forward',
          loops: [
            {
              kind: 'outer',
              uses,
            },
          ],
        },
      ],
    });
  }

  return buildBrep({
    source: { family: 'mesh-to-brep', id },
    vertices,
    edges,
    bodies: [{ id: `${id}_body`, kind: 'sheet', shells }],
  });
}

function convMeshSignedVolume(positions: readonly Point[], indices: readonly number[]): number {
  let vol6 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = positions[indices[i]];
    const b = positions[indices[i + 1]];
    const c = positions[indices[i + 2]];
    vol6 += dot(a, cross(b, c));
  }
  return vol6 / 6;
}

function convBuildHalfSpaceBoxBrep(id: string, origin: Point, outNormal: Point, span: number): Brep {
  const n = convUnitSafe(outNormal);
  const { u, v } = convOrthoBasis(n);
  const raw = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-span, -span] },
        { kind: 'line', start: [span, -span] },
        { kind: 'line', start: [span, span] },
        { kind: 'line', start: [-span, span] },
      ],
      height: span,
      from: 0,
      tag: id,
    }),
    { id },
  );
  return transformBrep(raw, {
    matrix: [u[0], v[0], n[0], u[1], v[1], n[1], u[2], v[2], n[2]],
    offset: origin,
  });
}

/**
 * Reconstruct a single closed watertight solid B-Rep from a watertight scan mesh:
 * 1) For a partial torus cut by datum plane(s) and optional cylindrical hole(s) (#4401),
 *    synthesize an exact analytic solid via `revolveProfile` + `booleanAnalytic`.
 * 2) For general multi-face watertight meshes (#4211), build a closed watertight solid via
 *    `brepFromTriangles` so `closed: true` and volume fidelity are preserved.
 */
function convReconstructWatertightSolid(
  id: string,
  mesh: ScanTriangleMesh,
  regions: readonly SegmentedMeshPrimitiveRegion[],
  tris: readonly ConvTriInfo[],
  residualRegionIds: ReadonlySet<string>,
): Brep | null {
  const meshVol = Math.abs(convMeshSignedVolume(mesh.positions, mesh.indices));
  if (!(meshVol > 1e-9)) return null;

  let maxCoord = 1;
  for (let i = 0; i < mesh.positions.length; i++) {
    const p = mesh.positions[i];
    const m = Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
    if (m > maxCoord) maxCoord = m;
  }

  // Path 1: Analytic CSG solid for partial torus + planar cut caps + optional concave cylindrical bores (#4401)
  if (residualRegionIds.size === 0) {
    const torusRegs = regions.filter((r) => r.primitive.kind === 'torus');
    const planeRegs = regions.filter((r) => r.primitive.kind === 'plane');
    const cylRegs = regions.filter((r) => r.primitive.kind === 'cylinder');
    const otherRegs = regions.filter(
      (r) => r.primitive.kind !== 'torus' && r.primitive.kind !== 'plane' && r.primitive.kind !== 'cylinder',
    );
    if (
      torusRegs.length === 1
      && planeRegs.length >= 1
      && otherRegs.length === 0
      && cylRegs.every((r) => (r.primitive as FittedCylinderParams).isConcaveBore)
    ) {
      const tp = torusRegs[0].primitive as FittedTorusParams;
      if (tp.uRange || tp.vRange) {
        try {
          const R = tp.majorRadius;
          const r = tp.minorRadius;
          const { u: uAxis } = convOrthoBasis(tp.axis);
          const wAxis = convUnitSafe(cross(uAxis, tp.axis));
          const angleDeg = tp.uRange ? ((tp.uRange[1] - tp.uRange[0]) * 180) / Math.PI : 360;
          const startAngleDeg = tp.uRange ? (tp.uRange[0] * 180) / Math.PI : 0;
          const rawTorus = revolveProfile({
            id: `${id}_torus`,
            axis: { origin: [0, 0], direction: [0, 1] },
            profile: [
              { kind: 'arc', start: [R + r, 0], center: [R, 0], direction: 'ccw' },
              { kind: 'arc', start: [R - r, 0], center: [R, 0], direction: 'ccw' },
            ],
            angle: Math.min(360, Math.max(1e-3, angleDeg)),
            ...(tp.uRange ? { startAngle: startAngleDeg } : {}),
          });
          let solid = transformBrep(rawTorus, {
            matrix: [
              uAxis[0], tp.axis[0], wAxis[0],
              uAxis[1], tp.axis[1], wAxis[1],
              uAxis[2], tp.axis[2], wAxis[2],
            ],
            offset: tp.center,
          });
          const boxSpan = Math.max(4 * (R + r), 2 * maxCoord + 10);
          for (let pi = 0; pi < planeRegs.length; pi++) {
            const pr = planeRegs[pi];
            const pp = pr.primitive as FittedPlaneParams;
            let nx = 0, ny = 0, nz = 0;
            for (let k = 0; k < pr.triangleIndices.length; k++) {
              const tn = tris[pr.triangleIndices[k]].normal;
              nx += tn[0]; ny += tn[1]; nz += tn[2];
            }
            const triAvg: Point = [nx, ny, nz];
            const outN = dot(pp.normal, triAvg) >= 0 ? pp.normal : scale(pp.normal, -1);
            const cutBox = convBuildHalfSpaceBoxBrep(`${id}_cut_${pi}`, pp.origin, outN, boxSpan);
            solid = booleanAnalytic(solid, cutBox, 'difference', { id: `${id}_pc_${pi}` });
          }
          for (let ci = 0; ci < cylRegs.length; ci++) {
            const cp = cylRegs[ci].primitive as FittedCylinderParams;
            const pad = Math.max(2, (cp.maxHeight - cp.minHeight) * 0.5 + r);
            const hStart = cp.minHeight - pad;
            const hLen = cp.maxHeight - cp.minHeight + 2 * pad;
            const cylOrig = add(cp.origin, scale(cp.axis, hStart));
            const cylTool = convBuildAnalyticCylinderBrep(`${id}_hole_${ci}`, cylOrig, cp.axis, cp.radius, hLen);
            solid = booleanAnalytic(solid, cylTool, 'difference', { id: `${id}_hc_${ci}` });
          }
          if (checkBrep(solid, { strict: true }).valid && solid.shells.length >= 1 && solid.shells.every((s) => s.closed)) {
            const solidVol = brepMassProperties(solid, 1).volume;
            if (Number.isFinite(solidVol) && Math.abs(solidVol - meshVol) / meshVol <= 0.08) {
              return solid;
            }
          }
        } catch {
          // Fall through to exact watertight mesh-solid reconstruction below.
        }
      }
    }
  }

  // Path 2: General watertight solid reconstruction preserving exact closed topology & volume (#4211)
  try {
    const flatPos = new Float64Array(mesh.positions.length * 3);
    for (let i = 0; i < mesh.positions.length; i++) {
      flatPos[3 * i] = mesh.positions[i][0];
      flatPos[3 * i + 1] = mesh.positions[i][1];
      flatPos[3 * i + 2] = mesh.positions[i][2];
    }
    const weldTol = Math.max(1e-6, Math.min(1e-4, maxCoord * 1e-6));
    return brepFromTriangles(flatPos, mesh.indices, {
      id,
      maximumTriangles: Infinity,
      weldDistance: weldTol,
    });
  } catch {
    return null;
  }
}

/**
 * Reverse-engineers a 3D scan triangle mesh into segmented analytic primitives
 * (Plane, Cylinder, Cone, Sphere, Torus), fits exact NURBS B-Rep surfaces, validates with
 * `checkBrep({ strict: true })`, and synthesizes an editable parametric feature tree.
 */
export function meshToBrep(
  mesh: ScanTriangleMesh,
  options?: MeshToBrepOptions,
): MeshToBrepResult {
  convValidateMesh(mesh);
  const id = (options?.id ?? mesh.id ?? 'scan_brep').replace(/[^A-Za-z0-9_-]/g, '_');
  if (
    options?.distanceToleranceMM !== undefined
    && (!Number.isFinite(options.distanceToleranceMM) || options.distanceToleranceMM <= 0)
  ) {
    throw convInputError(`distanceToleranceMM must be a positive finite number (got ${options.distanceToleranceMM})`);
  }
  if (
    options?.normalAngleDeg !== undefined
    && (!Number.isFinite(options.normalAngleDeg) || options.normalAngleDeg <= 0 || options.normalAngleDeg >= 180)
  ) {
    throw convInputError(`normalAngleDeg must be a finite angle in (0, 180) (got ${options.normalAngleDeg})`);
  }
  if (
    options?.minRegionTriangles !== undefined
    && (!Number.isInteger(options.minRegionTriangles) || options.minRegionTriangles < 1)
  ) {
    throw convInputError(`minRegionTriangles must be a positive integer (got ${options.minRegionTriangles})`);
  }
  const distTol = options?.distanceToleranceMM ?? 0.05;
  const normalAngleDeg = options?.normalAngleDeg ?? 18;
  const minRegionTris = options?.minRegionTriangles ?? 2;
  const synthesizeTree = options?.synthesizeFeatureTree ?? true;

  const { tris, adj } = convBuildTriangleInfos(mesh);
  const cosPlaneThresh = Math.cos((Math.min(normalAngleDeg, 6) * Math.PI) / 180);
  const cosCurvedThresh = Math.cos((55 * Math.PI) / 180);

  // Step 1: First extract planar clusters via tight normal-guided region growing
  const assigned = new Uint8Array(tris.length);
  const rawClusters: Array<{
    readonly triIndices: number[];
    readonly preferPlane: boolean;
    readonly isResidual: boolean;
  }> = [];

  for (let seed = 0; seed < tris.length; seed++) {
    if (assigned[seed]) continue;
    const queue = [seed];
    const cluster: number[] = [];
    assigned[seed] = 1;
    const seedNormal = tris[seed].normal;
    while (queue.length > 0) {
      const cur = queue.pop()!;
      cluster.push(cur);
      const nbs = adj[cur];
      for (let k = 0; k < nbs.length; k++) {
        const nb = nbs[k];
        if (assigned[nb]) continue;
        if (dot(tris[nb].normal, seedNormal) >= cosPlaneThresh) {
          assigned[nb] = 1;
          queue.push(nb);
        }
      }
    }
    if (cluster.length >= minRegionTris) {
      const pts = convCollectUniqueVertices(mesh, cluster);
      const planeFit = convFitPlane(pts, tris, cluster);
      // Reject tiny facet strips that smoothly transition into curved neighbors (e.g. cylinder/sphere facets)
      const clusterSet = new Set(cluster);
      let hasSmoothCurvedNeighbor = false;
      for (let i = 0; i < cluster.length && !hasSmoothCurvedNeighbor; i++) {
        const cur = cluster[i];
        const nbs = adj[cur];
        for (let k = 0; k < nbs.length; k++) {
          const nb = nbs[k];
          if (clusterSet.has(nb)) continue;
          const d = dot(tris[cur].normal, tris[nb].normal);
          if (d > Math.cos((35 * Math.PI) / 180) && d < Math.cos((0.5 * Math.PI) / 180)) {
            hasSmoothCurvedNeighbor = true;
            break;
          }
        }
      }
      if (planeFit.rms <= distTol * 2 && !hasSmoothCurvedNeighbor) {
        rawClusters.push({ triIndices: cluster, preferPlane: true, isResidual: false });
        continue;
      }
    }
    // Release triangles for curved-surface region growing
    for (let i = 0; i < cluster.length; i++) assigned[cluster[i]] = 0;
  }

  // Step 2: Group remaining curved triangles with looser dihedral threshold;
  // preserve below-minRegionTriangles clusters as residual mesh patches instead of silently dropping them (#3814)
  const residualClusters: number[][] = [];
  for (let seed = 0; seed < tris.length; seed++) {
    if (assigned[seed]) continue;
    const queue = [seed];
    const cluster: number[] = [];
    assigned[seed] = 1;
    while (queue.length > 0) {
      const cur = queue.pop()!;
      cluster.push(cur);
      const nbs = adj[cur];
      for (let k = 0; k < nbs.length; k++) {
        const nb = nbs[k];
        if (assigned[nb]) continue;
        if (dot(tris[cur].normal, tris[nb].normal) >= cosCurvedThresh) {
          assigned[nb] = 1;
          queue.push(nb);
        }
      }
    }
    if (cluster.length >= minRegionTris) {
      rawClusters.push({ triIndices: cluster, preferPlane: false, isResidual: false });
    } else {
      residualClusters.push(cluster);
    }
  }

  for (let ri = 0; ri < residualClusters.length; ri++) {
    rawClusters.push({ triIndices: residualClusters[ri], preferPlane: false, isResidual: true });
  }

  if (rawClusters.length === 0) {
    rawClusters.push({
      triIndices: Array.from({ length: tris.length }, (_, i) => i),
      preferPlane: false,
      isResidual: false,
    });
  }

  // Step 3: Fit analytic primitives (Plane, Cylinder, Sphere, Cone) and pick minimum RMS model
  const regions: SegmentedMeshPrimitiveRegion[] = [];
  const residualRegionIds = new Set<string>();
  let weightedSqSum = 0;
  let totalPts = 0;
  let globalMaxDev = 0;

  for (let ci = 0; ci < rawClusters.length; ci++) {
    const cl = rawClusters[ci];
    const pts = convCollectUniqueVertices(mesh, cl.triIndices);
    const planeFit = convFitPlane(pts, tris, cl.triIndices);

    let bestPrim: FittedAnalyticPrimitive = planeFit.params;
    let bestRms = planeFit.rms;
    let bestMax = planeFit.maxDev;

    if (!cl.preferPlane || bestRms > distTol) {
      const cylFit = convFitCylinder(pts, tris, cl.triIndices);
      if (cylFit && cylFit.rms < bestRms * 0.85) {
        bestPrim = cylFit.params;
        bestRms = cylFit.rms;
        bestMax = cylFit.maxDev;
      }
      const sphFit = convFitSphere(pts, tris, cl.triIndices);
      if (sphFit && sphFit.rms < bestRms * 0.85) {
        bestPrim = sphFit.params;
        bestRms = sphFit.rms;
        bestMax = sphFit.maxDev;
      }
      const coneFit = convFitCone(pts, tris, cl.triIndices);
      if (coneFit && coneFit.rms < bestRms * 0.85) {
        bestPrim = coneFit.params;
        bestRms = coneFit.rms;
        bestMax = coneFit.maxDev;
      }
      const torusFit = convFitTorus(pts, tris, cl.triIndices);
      if (torusFit && torusFit.rms < bestRms * 0.85) {
        bestPrim = torusFit.params;
        bestRms = torusFit.rms;
        bestMax = torusFit.maxDev;
      }
    }

    const regionId = cl.isResidual
      ? `${id}_reg_${ci}_residual_patch`
      : `${id}_reg_${ci}_${bestPrim.kind}`;
    if (cl.isResidual) residualRegionIds.add(regionId);
    const surface = convBuildSurfaceForPrimitive(regionId, bestPrim);
    regions.push({
      regionId,
      primitive: bestPrim,
      triangleIndices: cl.triIndices,
      vertexCount: pts.length,
      rmsDeviationMM: bestRms,
      maxDeviationMM: bestMax,
      surface,
    });

    weightedSqSum += bestRms * bestRms * pts.length;
    totalPts += pts.length;
    if (bestMax > globalMaxDev) globalMaxDev = bestMax;
  }

  let brep = convBuildBrepFromRegions(id, regions);
  let strictCheck = checkBrep(brep, { strict: true });

  // For watertight solid input meshes where region-by-region sheet construction did not already
  // yield a single closed analytic shell (e.g. plane-cut partial torus #4401 or multi-face gears #4211),
  // reconstruct a single watertight closed solid B-Rep whose volume faithfully matches the scan mesh.
  const isSingleClosedAnalytic =
    brep.shells.length === 1 && brep.shells[0].closed && regions.length === 1;
  if (!isSingleClosedAnalytic) {
    const topo = convAnalyzeMeshTopology(mesh.positions, mesh.indices);
    if (topo.watertight) {
      const solidBrep = convReconstructWatertightSolid(id, mesh, regions, tris, residualRegionIds);
      if (solidBrep) {
        const solidCheck = checkBrep(solidBrep, { strict: true });
        if (solidCheck.valid && solidBrep.shells.length >= 1 && solidBrep.shells.every((s) => s.closed)) {
          brep = solidBrep;
          strictCheck = solidCheck;
        }
      }
    }
  }

  // Step 4: Synthesize editable parametric feature tree
  const synthesizedFeatures: SynthesizedEditableFeature[] = [];
  if (synthesizeTree) {
    const analyticRegions = regions.filter((r) => !residualRegionIds.has(r.regionId));
    const residualRegions = regions.filter((r) => residualRegionIds.has(r.regionId));
    const planeRegs = analyticRegions.filter((r) => r.primitive.kind === 'plane');
    const cylRegs = analyticRegions.filter((r) => r.primitive.kind === 'cylinder');
    const sphRegs = analyticRegions.filter((r) => r.primitive.kind === 'sphere');
    const coneRegs = analyticRegions.filter((r) => r.primitive.kind === 'cone');
    const torusRegs = analyticRegions.filter((r) => r.primitive.kind === 'torus');

    if (planeRegs.length >= 6) {
      synthesizedFeatures.push({
        featureId: `${id}_feat_base_extrude`,
        kind: 'extrude',
        sourceRegionIds: planeRegs.map((r) => r.regionId),
        parameters: { faceCount: planeRegs.length },
      });
    }
    for (let i = 0; i < cylRegs.length; i++) {
      const p = cylRegs[i].primitive as FittedCylinderParams;
      synthesizedFeatures.push({
        featureId: `${id}_feat_${p.isConcaveBore ? 'hole' : 'cyl_extrude'}_${i}`,
        kind: p.isConcaveBore ? 'hole' : 'extrude',
        sourceRegionIds: [cylRegs[i].regionId],
        parameters: {
          diameterMM: Number((p.radius * 2).toFixed(4)),
          depthMM: Number((p.maxHeight - p.minHeight).toFixed(4)),
          isThroughBore: p.isConcaveBore,
        },
      });
    }
    for (let i = 0; i < sphRegs.length; i++) {
      const p = sphRegs[i].primitive as FittedSphereParams;
      synthesizedFeatures.push({
        featureId: `${id}_feat_revolve_sphere_${i}`,
        kind: 'revolve',
        sourceRegionIds: [sphRegs[i].regionId],
        parameters: { radiusMM: Number(p.radius.toFixed(4)), sweepDeg: 360 },
      });
    }
    for (let i = 0; i < coneRegs.length; i++) {
      const p = coneRegs[i].primitive as FittedConeParams;
      synthesizedFeatures.push({
        featureId: `${id}_feat_revolve_cone_${i}`,
        kind: 'revolve',
        sourceRegionIds: [coneRegs[i].regionId],
        parameters: {
          halfAngleDeg: Number(((p.halfAngleRad * 180) / Math.PI).toFixed(4)),
          heightMM: Number((p.maxHeight - p.minHeight).toFixed(4)),
        },
      });
    }
    for (let i = 0; i < torusRegs.length; i++) {
      const p = torusRegs[i].primitive as FittedTorusParams;
      synthesizedFeatures.push({
        featureId: `${id}_feat_revolve_torus_${i}`,
        kind: 'revolve',
        sourceRegionIds: [torusRegs[i].regionId],
        parameters: {
          majorRadiusMM: Number(p.majorRadius.toFixed(4)),
          minorRadiusMM: Number(p.minorRadius.toFixed(4)),
          sweepDeg: p.uRange ? Number((((p.uRange[1] - p.uRange[0]) * 180) / Math.PI).toFixed(2)) : 360,
        },
      });
    }
    if (residualRegions.length > 0) {
      synthesizedFeatures.push({
        featureId: `${id}_feat_residual_shell_patch`,
        kind: 'shell-patch',
        sourceRegionIds: residualRegions.map((r) => r.regionId),
        parameters: {
          patchCount: residualRegions.length,
          triangleCount: residualRegions.reduce((sum, r) => sum + r.triangleIndices.length, 0),
        },
      });
    }
  }

  return {
    brep,
    strictCheck,
    regions,
    overallRmsDeviationMM: totalPts > 0 ? Math.sqrt(weightedSqSum / totalPts) : 0,
    maxDeviationMM: globalMaxDev,
    synthesizedFeatures,
  };
}

interface ConvMeshEdgeTopology {
  readonly openBoundaryEdgeCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly reversedEdgeCount: number;
  readonly watertight: boolean;
}

/**
 * Analyze welded mesh edge topology: requires strictly 2 opposite-sense half-edges on every
 * shared edge (rejecting open cnt === 1, non-manifold cnt > 2, and reversed orientation) (#3814).
 */
function convAnalyzeMeshTopology(positions: readonly Point[], indices: readonly number[]): ConvMeshEdgeTopology {
  // Weld vertices within 1e-4 mm via 27-neighbor spatial hash so clipped/capped shared edges match accurately
  const { remap } = weldPoints27(positions, 1e-4);
  const edgeHalfCounts = new Map<string, [number, number]>();
  let validTriangles = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = remap[indices[i]];
    const b = remap[indices[i + 1]];
    const c = remap[indices[i + 2]];
    if (a === b || b === c || c === a) continue;
    validTriangles++;
    const pairs: readonly (readonly [number, number])[] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    for (let k = 0; k < 3; k++) {
      const u = pairs[k][0];
      const v = pairs[k][1];
      const forward = u < v;
      const ek = forward ? `${u}|${v}` : `${v}|${u}`;
      let counts = edgeHalfCounts.get(ek);
      if (!counts) {
        counts = [0, 0];
        edgeHalfCounts.set(ek, counts);
      }
      if (forward) counts[0]++;
      else counts[1]++;
    }
  }
  let openBoundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let reversedEdgeCount = 0;
  for (const [fwd, rev] of edgeHalfCounts.values()) {
    const total = fwd + rev;
    if (total === 1) {
      openBoundaryEdgeCount++;
    } else if (total > 2) {
      nonManifoldEdgeCount++;
    } else if (fwd !== 1 || rev !== 1) {
      reversedEdgeCount++;
    }
  }
  const watertight =
    validTriangles > 0
    && openBoundaryEdgeCount === 0
    && nonManifoldEdgeCount === 0
    && reversedEdgeCount === 0;
  return { openBoundaryEdgeCount, nonManifoldEdgeCount, reversedEdgeCount, watertight };
}

function convTriangleArea(p0: Point, p1: Point, p2: Point): number {
  return 0.5 * len(cross(sub(p1, p0), sub(p2, p0)));
}

function convAssertFiniteVec3(v: readonly number[] | undefined, label: string): void {
  if (
    !Array.isArray(v)
    || v.length !== 3
    || !Number.isFinite(v[0])
    || !Number.isFinite(v[1])
    || !Number.isFinite(v[2])
  ) {
    throw convInputError(`${label} must be a finite 3D vector [x, y, z]`);
  }
}

function convAssertNonZeroFiniteVec3(v: readonly number[] | undefined, label: string): void {
  convAssertFiniteVec3(v, label);
  const len = Math.hypot(v![0], v![1], v![2]);
  if (!Number.isFinite(len) || len <= 1e-12) {
    throw convInputError(`${label} must be a non-zero finite 3D vector`);
  }
}

function convApplyDatumPlaneCut(
  mesh: ScanTriangleMesh,
  op: ConvergentDatumPlaneCutOp,
): ConvergentMeshFeatureResult {
  convAssertFiniteVec3(op.origin, 'datum-plane-cut origin');
  convAssertNonZeroFiniteVec3(op.normal, 'datum-plane-cut normal');
  const n = convUnitSafe(op.normal);
  const planeD = dot(n, op.origin);
  const origTriCount = mesh.indices.length / 3;

  let maxCoord = 1;
  for (let i = 0; i < mesh.positions.length; i++) {
    const p = mesh.positions[i];
    maxCoord = Math.max(maxCoord, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  }
  const weldTol = Math.max(1e-6, maxCoord * 1e-6);
  const { points: weldedPts, remap } = weldPoints27(mesh.positions, weldTol);

  // Build welded soup and count triangles strictly above the cutting plane
  const flatP = new Float64Array(weldedPts.length * 3);
  for (let i = 0; i < weldedPts.length; i++) {
    flatP[3 * i] = weldedPts[i][0];
    flatP[3 * i + 1] = weldedPts[i][1];
    flatP[3 * i + 2] = weldedPts[i][2];
  }
  const flatI: number[] = [];
  const flatG: number[] = [];
  const tie = 2 * weldTol;
  let removed = 0;
  for (let t = 0; t < origTriCount; t++) {
    const a = remap[mesh.indices[t * 3]];
    const b = remap[mesh.indices[t * 3 + 1]];
    const c = remap[mesh.indices[t * 3 + 2]];
    const d0 = dot(n, weldedPts[a]) - planeD;
    const d1 = dot(n, weldedPts[b]) - planeD;
    const d2 = dot(n, weldedPts[c]) - planeD;
    if (d0 > tie && d1 > tie && d2 > tie) {
      removed++;
    }
    if (a === b || b === c || c === a) continue;
    if (convTriangleArea(weldedPts[a], weldedPts[b], weldedPts[c]) <= 1e-12) continue;
    flatI.push(a, b, c);
    flatG.push(0);
  }

  const inputTopo = convAnalyzeMeshTopology(mesh.positions, mesh.indices);
  let split;
  try {
    split = splitSoup(
      { P: flatP, I: flatI, G: flatG },
      n,
      planeD,
      { weld: weldTol, cap: inputTopo.watertight ? 'below' : 'none', capGroup: 1 },
    );
  } catch {
    split = splitSoup(
      { P: flatP, I: flatI, G: flatG },
      n,
      planeD,
      { weld: weldTol, cap: 'none', capGroup: 1 },
    );
  }

  // Re-pack kept scan triangles (group 0) followed by cap triangles (group 1), dropping any <= 1e-12 degenerates
  const belowTris = split.tris[0];
  const belowGroups = split.groups[0];
  const splitP = split.P;
  const pointOf = (vi: number): Point => [splitP[3 * vi], splitP[3 * vi + 1], splitP[3 * vi + 2]];

  const scanTris: Array<readonly [number, number, number]> = [];
  const capTris: Array<readonly [number, number, number]> = [];
  for (let t = 0; t < belowGroups.length; t++) {
    const a = belowTris[3 * t];
    const b = belowTris[3 * t + 1];
    const c = belowTris[3 * t + 2];
    if (a === b || b === c || c === a) continue;
    if (convTriangleArea(pointOf(a), pointOf(b), pointOf(c)) <= 1e-12) continue;
    if (belowGroups[t] === 1) capTris.push([a, b, c]);
    else scanTris.push([a, b, c]);
  }

  const outPos: Point[] = [];
  const outIdx: number[] = [];
  const vertRemap = new Int32Array(splitP.length / 3).fill(-1);
  const emitTri = (tri: readonly [number, number, number]): void => {
    for (let k = 0; k < 3; k++) {
      const vi = tri[k];
      let mapped = vertRemap[vi];
      if (mapped < 0) {
        mapped = outPos.length;
        vertRemap[vi] = mapped;
        outPos.push(pointOf(vi));
      }
      outIdx.push(mapped);
    }
  };
  for (const tri of scanTris) emitTri(tri);
  for (const tri of capTris) emitTri(tri);

  const scanTriCount = scanTris.length;
  const capTriCount = capTris.length;
  const outTopo = convAnalyzeMeshTopology(outPos, outIdx);
  const groupId = op.id ?? 'datum_cut_plane';
  const faceGroups: ConvergentAnalyticFaceGroup[] = [];
  if (scanTriCount > 0) {
    faceGroups.push({
      groupId: `${mesh.id ?? 'scan'}_original_facets`,
      source: 'scan-mesh',
      triangleStart: 0,
      triangleCount: scanTriCount,
    });
  }
  let analyticFaceGroupCount = 0;
  if (capTriCount > 0) {
    faceGroups.push({
      groupId,
      source: 'analytic-feature',
      analyticKind: 'plane',
      origin: op.origin,
      axisOrNormal: n,
      triangleStart: scanTriCount,
      triangleCount: capTriCount,
    });
    analyticFaceGroupCount = 1;
  }

  return {
    mesh: {
      id: `${mesh.id ?? 'scan'}_${groupId}`,
      positions: outPos,
      indices: outIdx,
      faceGroups,
    },
    watertight: outTopo.watertight,
    openBoundaryEdgeCount: outTopo.openBoundaryEdgeCount,
    analyticFaceGroupCount,
    removedTriangleCount: removed,
    addedTriangleCount: capTriCount,
  };
}

/** Builds an exact watertight 2-half-cylinder analytic solid B-Rep along an arbitrary 3D axis. */
function convBuildAnalyticCylinderBrep(
  id: string,
  origin: Point,
  axis: Point,
  radius: number,
  height: number,
): Brep {
  const w = convUnitSafe(axis);
  const { u: uAxis, v: vAxis } = convOrthoBasis(w);
  const botCenter: Point = [origin[0], origin[1], origin[2]];
  const topCenter: Point = add(botCenter, scale(w, height));

  const halfXY0: readonly (readonly [number, number])[] = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
  ];
  const halfXY1: readonly (readonly [number, number])[] = [
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
    [1, 0],
  ];

  const makeHalfArc = (arcId: string, center: Point, xy: readonly (readonly [number, number])[]): Curve => ({
    kind: 'curve',
    id: arcId,
    degree: 2,
    knots: [...CONV_HALF_ARC_KNOTS_5],
    controlPoints: xy.map(([cx, cy]) =>
      add(center, add(scale(uAxis, cx * radius), scale(vAxis, cy * radius))),
    ),
    weights: [...CONV_HALF_ARC_WEIGHTS_5],
  });

  const makeLine = (lineId: string, a: Point, b: Point): Curve => ({
    kind: 'curve',
    id: lineId,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [a, b],
    weights: [1, 1],
  });

  const makeHalfCylSurface = (surfId: string, xy: readonly (readonly [number, number])[]): Surface => ({
    kind: 'surface',
    id: surfId,
    degreeU: 2,
    degreeV: 1,
    knotsU: [...CONV_HALF_ARC_KNOTS_5],
    knotsV: [0, 0, 1, 1],
    controlPoints: xy.map(([cx, cy]) => {
      const radial = add(scale(uAxis, cx * radius), scale(vAxis, cy * radius));
      return [add(botCenter, radial), add(topCenter, radial)];
    }),
    weights: CONV_HALF_ARC_WEIGHTS_5.map((wt) => [wt, wt]),
  });

  const pad = radius * 1.1;
  const makeCapPlane = (surfId: string, center: Point, flipV: boolean): Surface => {
    const vDir = flipV ? scale(vAxis, -1) : vAxis;
    const p00 = add(center, add(scale(uAxis, -pad), scale(vDir, -pad)));
    const p01 = add(center, add(scale(uAxis, -pad), scale(vDir, pad)));
    const p10 = add(center, add(scale(uAxis, pad), scale(vDir, -pad)));
    const p11 = add(center, add(scale(uAxis, pad), scale(vDir, pad)));
    return {
      kind: 'surface',
      id: surfId,
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [
        [p00, p01],
        [p10, p11],
      ],
      weights: [
        [1, 1],
        [1, 1],
      ],
    };
  };

  const pB0 = add(botCenter, scale(uAxis, radius));
  const pB1 = add(botCenter, scale(uAxis, -radius));
  const pT0 = add(topCenter, scale(uAxis, radius));
  const pT1 = add(topCenter, scale(uAxis, -radius));

  return buildBrep({
    source: { family: 'convergent-tool', id },
    vertices: [
      { id: `${id}_vb0`, point: pB0 },
      { id: `${id}_vb1`, point: pB1 },
      { id: `${id}_vt0`, point: pT0 },
      { id: `${id}_vt1`, point: pT1 },
    ],
    edges: [
      { id: `${id}_eb0`, curve: makeHalfArc(`${id}_eb0`, botCenter, halfXY0), vertices: [`${id}_vb0`, `${id}_vb1`] },
      { id: `${id}_eb1`, curve: makeHalfArc(`${id}_eb1`, botCenter, halfXY1), vertices: [`${id}_vb1`, `${id}_vb0`] },
      { id: `${id}_et0`, curve: makeHalfArc(`${id}_et0`, topCenter, halfXY0), vertices: [`${id}_vt0`, `${id}_vt1`] },
      { id: `${id}_et1`, curve: makeHalfArc(`${id}_et1`, topCenter, halfXY1), vertices: [`${id}_vt1`, `${id}_vt0`] },
      { id: `${id}_es0`, curve: makeLine(`${id}_es0`, pB0, pT0), vertices: [`${id}_vb0`, `${id}_vt0`] },
      { id: `${id}_es1`, curve: makeLine(`${id}_es1`, pB1, pT1), vertices: [`${id}_vb1`, `${id}_vt1`] },
    ],
    bodies: [
      {
        id: `${id}_body`,
        kind: 'solid',
        shells: [
          {
            id: `${id}_shell`,
            closed: true,
            faces: [
              {
                id: `${id}_cyl_0`,
                name: 'tool_cylinder_0',
                surface: makeHalfCylSurface(`${id}_cyl_0`, halfXY0),
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: `${id}_eb0`, sense: 'forward' },
                      { edge: `${id}_es1`, sense: 'forward' },
                      { edge: `${id}_et0`, sense: 'reversed' },
                      { edge: `${id}_es0`, sense: 'reversed' },
                    ],
                  },
                ],
              },
              {
                id: `${id}_cyl_1`,
                name: 'tool_cylinder_1',
                surface: makeHalfCylSurface(`${id}_cyl_1`, halfXY1),
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: `${id}_eb1`, sense: 'forward' },
                      { edge: `${id}_es0`, sense: 'forward' },
                      { edge: `${id}_et1`, sense: 'reversed' },
                      { edge: `${id}_es1`, sense: 'reversed' },
                    ],
                  },
                ],
              },
              {
                id: `${id}_cap_bot`,
                name: 'tool_cap_bot',
                surface: makeCapPlane(`${id}_cap_bot`, botCenter, true),
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: `${id}_eb1`, sense: 'reversed' },
                      { edge: `${id}_eb0`, sense: 'reversed' },
                    ],
                  },
                ],
              },
              {
                id: `${id}_cap_top`,
                name: 'tool_cap_top',
                surface: makeCapPlane(`${id}_cap_top`, topCenter, false),
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: `${id}_et0`, sense: 'forward' },
                      { edge: `${id}_et1`, sense: 'forward' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
}

function convApplyMountingBossOrHole(
  mesh: ScanTriangleMesh,
  op: ConvergentMountingBossOp | ConvergentCylindricalHoleOp,
): ConvergentMeshFeatureResult {
  convAssertFiniteVec3(op.origin, `${op.kind} origin`);
  convAssertNonZeroFiniteVec3(op.axis, `${op.kind} axis`);
  if (!Number.isFinite(op.radius) || !(op.radius > 0)) {
    throw convInputError(`${op.kind} radius must be a positive finite number, got ${op.radius}`);
  }
  const height = op.kind === 'mounting-boss' ? op.height : (op.depth ?? 20);
  if (!Number.isFinite(height) || !(height > 0)) {
    throw convInputError(`${op.kind} height/depth must be a positive finite number, got ${height}`);
  }
  if (
    op.radialSegments !== undefined
    && (!Number.isInteger(op.radialSegments) || op.radialSegments < 3 || op.radialSegments > 512)
  ) {
    throw convInputError(`${op.kind} radialSegments must be an integer in [3, 512], got ${op.radialSegments}`);
  }
  const segs = Math.max(12, Math.min(128, op.radialSegments ?? 24));
  const segsPerQuarter = Math.max(3, Math.round(segs / 4));
  const axis = convUnitSafe(op.axis);
  const topCenter: Point = add(op.origin, scale(axis, height));
  const groupId = op.id ?? op.kind;
  const origTriCount = mesh.indices.length / 3;

  // Build watertight facet B-Rep from input scan mesh
  let maxCoord = 1;
  for (let i = 0; i < mesh.positions.length; i++) {
    const p = mesh.positions[i];
    maxCoord = Math.max(maxCoord, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  }
  const weldTol = Math.max(1e-6, maxCoord * 1e-6);
  const flatPos = new Float64Array(mesh.positions.length * 3);
  for (let i = 0; i < mesh.positions.length; i++) {
    flatPos[3 * i] = mesh.positions[i][0];
    flatPos[3 * i + 1] = mesh.positions[i][1];
    flatPos[3 * i + 2] = mesh.positions[i][2];
  }
  const scanBrep = facetBrepFromTriangles(flatPos, mesh.indices, {
    id: `${mesh.id ?? 'scan'}_src`,
    maximumTriangles: Infinity,
    weldDistance: weldTol,
    groupName: () => 'scan_original',
  });

  // Build exact analytic cylinder tool and run real mesh-analytic Boolean (union or difference)
  const toolBrep = convBuildAnalyticCylinderBrep(`${groupId}_tool`, op.origin, axis, op.radius, height);
  const boolOp = op.kind === 'mounting-boss' ? 'union' : 'difference';
  const resultBrep = facetBoolean(scanBrep, toolBrep, boolOp, {
    id: `${mesh.id ?? 'scan'}_${groupId}`,
    segmentsPerQuarter: segsPerQuarter,
  });

  // Extract unified watertight triangle soup preserving scan vs analytic cylinder/cap face groups
  const rawPos: Point[] = [];
  const scanTris: Array<readonly [number, number, number]> = [];
  const cylTris: Array<readonly [number, number, number]> = [];
  const capTris: Array<readonly [number, number, number]> = [];

  const appendFaceSoup = (
    positions: ArrayLike<number>,
    indices: ArrayLike<number>,
    reversed: boolean,
    target: Array<readonly [number, number, number]>,
  ): void => {
    const base = rawPos.length;
    for (let i = 0; i < positions.length; i += 3) {
      rawPos.push([positions[i], positions[i + 1], positions[i + 2]]);
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = base + indices[i];
      const b = base + indices[reversed ? i + 2 : i + 1];
      const c = base + indices[reversed ? i + 1 : i + 2];
      if (convTriangleArea(rawPos[a], rawPos[b], rawPos[c]) <= 1e-12) continue;
      target.push([a, b, c]);
    }
  };

  // Tessellate any exact analytic faces in resultBrep in one pass
  const analyticFaces = resultBrep.faces.filter((f) => f.surface.kind !== 'facets');
  const analyticTessByFace = new Map<string, { positions: Float64Array; indices: Uint32Array }>();
  if (analyticFaces.length > 0) {
    const tess = tessellateBrep(resultBrep, { segmentsPerQuarter: segsPerQuarter });
    for (const mf of tess.faces) {
      analyticTessByFace.set(mf.faceId, {
        positions: tess.positions,
        indices: tess.indices.subarray(mf.indexOffset, mf.indexOffset + mf.indexCount),
      });
    }
  }

  for (const face of resultBrep.faces) {
    const fname = face.name ?? face.id;
    const isCyl = fname.includes('tool_cylinder');
    const isCap = fname.includes('tool_cap');
    const target = isCyl ? cylTris : isCap ? capTris : scanTris;
    if (face.surface.kind === 'facets') {
      const fp = face.surface;
      appendFaceSoup(fp.positions, fp.indices, face.sense === 'reversed', target);
    } else {
      const td = analyticTessByFace.get(face.id);
      if (td) {
        appendFaceSoup(td.positions, td.indices, false, target);
      }
    }
  }

  // Weld coincident boundary vertices across scan/analytic seams via shared 27-neighbor welder
  const { points: weldedPts, remap } = weldPoints27(rawPos, Math.max(1e-5, weldTol));
  const outPos: Point[] = [];
  const outIdx: number[] = [];
  const compactMap = new Int32Array(weldedPts.length).fill(-1);
  const emitGroup = (tris: readonly (readonly [number, number, number])[]): number => {
    let count = 0;
    for (const tri of tris) {
      const a = remap[tri[0]];
      const b = remap[tri[1]];
      const c = remap[tri[2]];
      if (a === b || b === c || c === a) continue;
      if (convTriangleArea(weldedPts[a], weldedPts[b], weldedPts[c]) <= 1e-12) continue;
      const vs = [a, b, c];
      for (let k = 0; k < 3; k++) {
        let m = compactMap[vs[k]];
        if (m < 0) {
          m = outPos.length;
          compactMap[vs[k]] = m;
          outPos.push(weldedPts[vs[k]]);
        }
        outIdx.push(m);
      }
      count++;
    }
    return count;
  };

  const keptScanTriCount = emitGroup(scanTris);
  const cylStart = keptScanTriCount;
  const cylTriCount = emitGroup(cylTris);
  const capStart = cylStart + cylTriCount;
  const capTriCount = emitGroup(capTris);

  const outTopo = convAnalyzeMeshTopology(outPos, outIdx);
  const faceGroups: ConvergentAnalyticFaceGroup[] = [
    {
      groupId: `${mesh.id ?? 'scan'}_original_facets`,
      source: 'scan-mesh',
      triangleStart: 0,
      triangleCount: keptScanTriCount,
    },
  ];
  let analyticFaceGroupCount = 0;
  if (cylTriCount > 0) {
    faceGroups.push({
      groupId: `${groupId}_cylinder`,
      source: 'analytic-feature',
      analyticKind: 'cylinder',
      origin: op.origin,
      axisOrNormal: axis,
      radius: op.radius,
      triangleStart: cylStart,
      triangleCount: cylTriCount,
    });
    analyticFaceGroupCount++;
  }
  if (capTriCount > 0) {
    faceGroups.push({
      groupId: `${groupId}_caps`,
      source: 'analytic-feature',
      analyticKind: 'plane',
      origin: topCenter,
      axisOrNormal: axis,
      triangleStart: capStart,
      triangleCount: capTriCount,
    });
    analyticFaceGroupCount++;
  }

  return {
    mesh: {
      id: `${mesh.id ?? 'scan'}_${groupId}`,
      positions: outPos,
      indices: outIdx,
      faceGroups,
    },
    watertight: outTopo.watertight,
    openBoundaryEdgeCount: outTopo.openBoundaryEdgeCount,
    analyticFaceGroupCount,
    removedTriangleCount: Math.max(0, origTriCount - keptScanTriCount),
    addedTriangleCount: cylTriCount + capTriCount,
  };
}

/**
 * Applies a precision analytic B-Rep engineering feature (planar datum cut, cylindrical bolt hole,
 * or mounting boss) directly onto a 3D scan triangle mesh while keeping watertight topology and
 * tagging the new faces with exact analytic surface metadata (Convergent B-Rep x Mesh workflow).
 */
export function applyConvergentMeshFeature(
  mesh: ScanTriangleMesh,
  op: ConvergentFeatureOp,
): ConvergentMeshFeatureResult {
  convValidateMesh(mesh);
  if (!op || !op.kind) {
    throw convInputError('operation kind is required');
  }
  if (op.kind === 'datum-plane-cut') {
    return convApplyDatumPlaneCut(mesh, op);
  }
  if (op.kind === 'mounting-boss' || op.kind === 'cylindrical-hole') {
    return convApplyMountingBossOrHole(mesh, op);
  }
  throw convInputError(`Unsupported convergent mesh feature kind "${String((op as { kind?: unknown }).kind)}"`);
}
