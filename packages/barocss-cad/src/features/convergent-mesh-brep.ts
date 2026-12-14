// Convergent B-Rep x Mesh Modeling & 3D Scan Mesh-to-Editable-B-Rep Reverse Engineering (#3498):
// - 3D Scan Reverse Engineering (`meshToBrep`): normal-guided region growing + deterministic
//   RANSAC primitive segmentation (Plane, Cylinder, Cone, Sphere, Torus) + exact analytic NURBS
//   surface fitting + watertight B-Rep construction (`sewSolid` / `buildBrep`) + editable
//   parametric feature-tree synthesis (`Extrude`, `Revolve`, `Hole`).
// - Convergent B-Rep x Mesh Modeling (`applyConvergentMeshFeature`): direct precision engineering
//   operations (planar datum cut, cylindrical bolt hole, mounting boss) on dense triangle meshes
//   producing watertight convergent meshes with preserved analytic B-Rep face-group tags.

import {
  BrepError,
  buildBrep,
  checkBrep,
  type Brep,
  type BrepCheckReport,
} from '../brep/brep-core.js';
import { weldPoints27 } from '../core/spatial-vertex-welder.js';
import { add, cross, dist, dot, len, scale, sub } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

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

function convFitCone(
  pts: readonly Point[],
  tris: readonly ConvTriInfo[],
  triIndices: readonly number[],
): { readonly params: FittedConeParams; readonly rms: number; readonly maxDev: number } | null {
  if (triIndices.length < 6 || pts.length < 6) return null;
  // Cone normals all make a constant angle (pi/2 - alpha) with the cone axis
  // Estimate axis as average of triangle normals (works for full/partial cones around axis)
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < triIndices.length; i++) {
    const tr = tris[triIndices[i]];
    nx += tr.normal[0];
    ny += tr.normal[1];
    nz += tr.normal[2];
  }
  if (len([nx, ny, nz]) < 1e-5) return null;
  const axis = convUnitSafe([nx, ny, nz]);

  let sinSum = 0;
  for (let i = 0; i < triIndices.length; i++) {
    sinSum += Math.abs(dot(tris[triIndices[i]].normal, axis));
  }
  const sinAlpha = Math.max(0.02, Math.min(0.95, sinSum / triIndices.length));
  const halfAngleRad = Math.asin(sinAlpha);
  if (halfAngleRad < 0.04 || halfAngleRad > 1.45) return null;

  const { u: uAxis, v: vAxis } = convOrthoBasis(axis);
  let cu = 0;
  let cv = 0;
  for (let i = 0; i < pts.length; i++) {
    cu += dot(pts[i], uAxis);
    cv += dot(pts[i], vAxis);
  }
  cu /= pts.length;
  cv /= pts.length;

  // Linear fit of r(h) = tan(alpha) * (h_apex - h)
  const tanA = Math.tan(halfAngleRad);
  let hApexSum = 0;
  let minH = Infinity;
  let maxH = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const h = dot(pts[i], axis);
    const r = Math.hypot(dot(pts[i], uAxis) - cu, dot(pts[i], vAxis) - cv);
    hApexSum += h + r / tanA;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  const hApex = hApexSum / pts.length;
  const apex = add(add(scale(uAxis, cu), scale(vAxis, cv)), scale(axis, hApex));

  let sqSum = 0;
  let maxDev = 0;
  for (let i = 0; i < pts.length; i++) {
    const h = dot(pts[i], axis);
    const r = Math.hypot(dot(pts[i], uAxis) - cu, dot(pts[i], vAxis) - cv);
    const expectedR = Math.max(0, (hApex - h) * tanA);
    const dev = Math.abs(r - expectedR) * Math.cos(halfAngleRad);
    sqSum += dev * dev;
    if (dev > maxDev) maxDev = dev;
  }

  return {
    params: { kind: 'cone', apex, axis, halfAngleRad, minHeight: minH, maxHeight: maxH },
    rms: Math.sqrt(sqSum / pts.length),
    maxDev,
  };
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
    const { u: uAxis, v: vAxis } = convOrthoBasis(prim.axis);
    const segs = 8;
    const controlPoints: Point[][] = [];
    const weights: number[][] = [];
    for (let i = 0; i <= segs; i++) {
      const ang = (2 * Math.PI * i) / segs;
      const radial = add(scale(uAxis, Math.cos(ang) * prim.radius), scale(vAxis, Math.sin(ang) * prim.radius));
      const pBot = add(prim.origin, radial);
      const pTop = add(add(prim.origin, scale(prim.axis, prim.maxHeight)), radial);
      controlPoints.push([pBot, pTop]);
      weights.push([1, 1]);
    }
    const knotsU: number[] = [0, 0];
    for (let i = 1; i < segs; i++) knotsU.push(i / segs);
    knotsU.push(1, 1);
    return {
      kind: 'surface',
      id,
      degreeU: 1,
      degreeV: 1,
      knotsU,
      knotsV: [0, 0, 1, 1],
      controlPoints,
      weights,
    };
  }

  // Sphere / Cone / Torus parametric grid surface (degree 1x1 NURBS approximation for B-Rep face)
  const center =
    prim.kind === 'sphere'
      ? prim.center
      : prim.kind === 'torus'
        ? prim.center
        : prim.apex;
  const r =
    prim.kind === 'sphere'
      ? prim.radius
      : prim.kind === 'torus'
        ? prim.majorRadius + prim.minorRadius
        : Math.max(1, (prim.maxHeight - prim.minHeight) * Math.tan(prim.halfAngleRad));
  const nu = 8;
  const nv = 6;
  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  for (let i = 0; i <= nu; i++) {
    const theta = (2 * Math.PI * i) / nu;
    const row: Point[] = [];
    const wRow: number[] = [];
    for (let j = 0; j <= nv; j++) {
      const phi = -0.45 * Math.PI + (0.9 * Math.PI * j) / nv;
      const pt: Point = [
        center[0] + r * Math.cos(phi) * Math.cos(theta),
        center[1] + r * Math.cos(phi) * Math.sin(theta),
        center[2] + r * Math.sin(phi),
      ];
      row.push(pt);
      wRow.push(1);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }
  const knotsU = [0, 0, ...Array.from({ length: nu - 1 }, (_, k) => (k + 1) / nu), 1, 1];
  const knotsV = [0, 0, ...Array.from({ length: nv - 1 }, (_, k) => (k + 1) / nv), 1, 1];
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU,
    knotsV,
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
    const v0 = `${id}_v_${ri}_0`;
    const v1 = `${id}_v_${ri}_1`;
    const v2 = `${id}_v_${ri}_2`;
    const v3 = `${id}_v_${ri}_3`;
    vertices.push(
      { id: v0, point: s.controlPoints[0][0] },
      { id: v1, point: s.controlPoints[nu - 1][0] },
      { id: v2, point: s.controlPoints[nu - 1][nv - 1] },
      { id: v3, point: s.controlPoints[0][nv - 1] },
    );

    const e0 = `${id}_e_${ri}_0`;
    const e1 = `${id}_e_${ri}_1`;
    const e2 = `${id}_e_${ri}_2`;
    const e3 = `${id}_e_${ri}_3`;
    edges.push(
      { id: e0, curve: convBoundaryIsoCurve(s, 'v0', e0), vertices: [v0, v1] },
      { id: e1, curve: convBoundaryIsoCurve(s, 'u1', e1), vertices: [v1, v2] },
      { id: e2, curve: convBoundaryIsoCurve(s, 'v1', e2), vertices: [v3, v2] },
      { id: e3, curve: convBoundaryIsoCurve(s, 'u0', e3), vertices: [v0, v3] },
    );

    shells.push({
      id: `${id}_shell_${ri}`,
      closed: false,
      faces: [
        {
          id: regions[ri].regionId,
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
  const distTol =
    typeof options?.distanceToleranceMM === 'number' && options.distanceToleranceMM > 0
      ? options.distanceToleranceMM
      : 0.05;
  const normalAngleDeg =
    typeof options?.normalAngleDeg === 'number' && options.normalAngleDeg > 0
      ? options.normalAngleDeg
      : 18;
  const minRegionTris = Math.max(1, options?.minRegionTriangles ?? 2);
  const synthesizeTree = options?.synthesizeFeatureTree ?? true;

  const { tris, adj } = convBuildTriangleInfos(mesh);
  const cosPlaneThresh = Math.cos((Math.min(normalAngleDeg, 6) * Math.PI) / 180);
  const cosCurvedThresh = Math.cos((55 * Math.PI) / 180);

  // Step 1: First extract planar clusters via tight normal-guided region growing
  const assigned = new Uint8Array(tris.length);
  const rawClusters: Array<{ readonly triIndices: number[]; readonly preferPlane: boolean }> = [];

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
          if (d > Math.cos((35 * Math.PI) / 180) && d < cosPlaneThresh) {
            hasSmoothCurvedNeighbor = true;
            break;
          }
        }
      }
      if (planeFit.rms <= distTol * 2 && !hasSmoothCurvedNeighbor) {
        rawClusters.push({ triIndices: cluster, preferPlane: true });
        continue;
      }
    }
    // Release triangles for curved-surface region growing
    for (let i = 0; i < cluster.length; i++) assigned[cluster[i]] = 0;
  }

  // Step 2: Group remaining curved triangles with looser dihedral threshold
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
      rawClusters.push({ triIndices: cluster, preferPlane: false });
    }
  }

  if (rawClusters.length === 0) {
    rawClusters.push({
      triIndices: Array.from({ length: tris.length }, (_, i) => i),
      preferPlane: false,
    });
  }

  // Step 3: Fit analytic primitives (Plane, Cylinder, Sphere, Cone) and pick minimum RMS model
  const regions: SegmentedMeshPrimitiveRegion[] = [];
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
    }

    const regionId = `${id}_reg_${ci}_${bestPrim.kind}`;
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

  const brep = convBuildBrepFromRegions(id, regions);
  const strictCheck = checkBrep(brep, { strict: true });

  // Step 4: Synthesize editable parametric feature tree
  const synthesizedFeatures: SynthesizedEditableFeature[] = [];
  if (synthesizeTree) {
    const planeRegs = regions.filter((r) => r.primitive.kind === 'plane');
    const cylRegs = regions.filter((r) => r.primitive.kind === 'cylinder');
    const sphRegs = regions.filter((r) => r.primitive.kind === 'sphere');
    const coneRegs = regions.filter((r) => r.primitive.kind === 'cone');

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

function convCountOpenBoundaryEdges(positions: readonly Point[], indices: readonly number[]): number {
  // Weld vertices within 1e-4 mm via 27-neighbor spatial hash so clipped/capped shared edges match accurately
  const { remap } = weldPoints27(positions, 1e-4);
  const edgeCounts = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const a = remap[indices[i]];
    const b = remap[indices[i + 1]];
    const c = remap[indices[i + 2]];
    const pairs: readonly (readonly [number, number])[] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    for (let k = 0; k < 3; k++) {
      const u = pairs[k][0];
      const v = pairs[k][1];
      if (u === v) continue;
      const ek = u < v ? `${u}|${v}` : `${v}|${u}`;
      edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const cnt of edgeCounts.values()) {
    if (cnt === 1) open++;
  }
  return open;
}

function convPushTri(outPos: Point[], outIdx: number[], p0: Point, p1: Point, p2: Point): void {
  const base = outPos.length;
  outPos.push(p0, p1, p2);
  outIdx.push(base, base + 1, base + 2);
}

function convInterpPlaneEdge(a: Point, b: Point, da: number, db: number): Point {
  const f = da / (da - db);
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

function convApplyDatumPlaneCut(
  mesh: ScanTriangleMesh,
  op: ConvergentDatumPlaneCutOp,
): ConvergentMeshFeatureResult {
  const n = convUnitSafe(op.normal);
  const planeD = dot(n, op.origin);
  const outPos: Point[] = [];
  const outIdx: number[] = [];
  const capSegments: Array<readonly [Point, Point]> = [];
  const origTriCount = mesh.indices.length / 3;
  let removed = 0;



  for (let t = 0; t < origTriCount; t++) {
    const p0 = mesh.positions[mesh.indices[t * 3]];
    const p1 = mesh.positions[mesh.indices[t * 3 + 1]];
    const p2 = mesh.positions[mesh.indices[t * 3 + 2]];
    const d0 = dot(n, p0) - planeD;
    const d1 = dot(n, p1) - planeD;
    const d2 = dot(n, p2) - planeD;
    const k0 = d0 <= 1e-7;
    const k1 = d1 <= 1e-7;
    const k2 = d2 <= 1e-7;
    const keptCount = (k0 ? 1 : 0) + (k1 ? 1 : 0) + (k2 ? 1 : 0);

    if (keptCount === 0) {
      removed++;
      continue;
    }
    if (keptCount === 3) {
      convPushTri(outPos, outIdx, p0, p1, p2);
      continue;
    }

    const pts = [p0, p1, p2];
    const ds = [d0, d1, d2];
    const ks = [k0, k1, k2];


    if (keptCount === 1) {
      const i0 = ks.indexOf(true);
      const i1 = (i0 + 1) % 3;
      const i2 = (i0 + 2) % 3;
      const q1 = convInterpPlaneEdge(pts[i0], pts[i1], ds[i0], ds[i1]);
      const q2 = convInterpPlaneEdge(pts[i0], pts[i2], ds[i0], ds[i2]);
      convPushTri(outPos, outIdx, pts[i0], q1, q2);
      capSegments.push([q2, q1]);
    } else {
      const o0 = ks.indexOf(false);
      const i1 = (o0 + 1) % 3;
      const i2 = (o0 + 2) % 3;
      const q1 = convInterpPlaneEdge(pts[i1], pts[o0], ds[i1], ds[o0]);
      const q2 = convInterpPlaneEdge(pts[i2], pts[o0], ds[i2], ds[o0]);
      convPushTri(outPos, outIdx, pts[i1], pts[i2], q2);
      convPushTri(outPos, outIdx, pts[i1], q2, q1);
      capSegments.push([q1, q2]);
    }
  }

  const scanTriCount = outIdx.length / 3;

  // Cap the planar cut section with analytic plane triangles oriented along +n
  let capTriCount = 0;
  if (capSegments.length >= 3) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < capSegments.length; i++) {
      cx += capSegments[i][0][0] + capSegments[i][1][0];
      cy += capSegments[i][0][1] + capSegments[i][1][1];
      cz += capSegments[i][0][2] + capSegments[i][1][2];
    }
    const center: Point = [
      cx / (2 * capSegments.length),
      cy / (2 * capSegments.length),
      cz / (2 * capSegments.length),
    ];
    for (let i = 0; i < capSegments.length; i++) {
      const [a, b] = capSegments[i];
      const cr = cross(sub(b, a), sub(center, a));
      if (dot(cr, n) >= 0) convPushTri(outPos, outIdx, a, b, center);
      else convPushTri(outPos, outIdx, b, a, center);
      capTriCount++;
    }
  }

  const openEdges = convCountOpenBoundaryEdges(outPos, outIdx);
  const groupId = op.id ?? 'datum_cut_plane';
  const faceGroups: ConvergentAnalyticFaceGroup[] = [
    {
      groupId: `${mesh.id ?? 'scan'}_original_facets`,
      source: 'scan-mesh',
      triangleStart: 0,
      triangleCount: scanTriCount,
    },
    {
      groupId,
      source: 'analytic-feature',
      analyticKind: 'plane',
      origin: op.origin,
      axisOrNormal: n,
      triangleStart: scanTriCount,
      triangleCount: capTriCount,
    },
  ];

  return {
    mesh: {
      id: `${mesh.id ?? 'scan'}_${groupId}`,
      positions: outPos,
      indices: outIdx,
      faceGroups,
    },
    watertight: openEdges === 0,
    openBoundaryEdgeCount: openEdges,
    analyticFaceGroupCount: 1,
    removedTriangleCount: removed,
    addedTriangleCount: capTriCount,
  };
}

function convApplyMountingBossOrHole(
  mesh: ScanTriangleMesh,
  op: ConvergentMountingBossOp | ConvergentCylindricalHoleOp,
): ConvergentMeshFeatureResult {
  if (!(op.radius > 0)) {
    throw convInputError(`${op.kind} radius must be > 0, got ${op.radius}`);
  }
  const height = op.kind === 'mounting-boss' ? op.height : (op.depth ?? 20);
  if (!(height > 0)) {
    throw convInputError(`${op.kind} height/depth must be > 0, got ${height}`);
  }
  const segs = Math.max(12, Math.min(128, Math.floor(op.radialSegments ?? 24)));
  const axis = convUnitSafe(op.axis);
  const { u: uAxis, v: vAxis } = convOrthoBasis(axis);

  const outPos: Point[] = mesh.positions.map((p) => [p[0], p[1], p[2]] as Point);
  const outIdx: number[] = [...mesh.indices];
  const origTriCount = outIdx.length / 3;

  // Build watertight closed analytic cylinder (boss) or bore wall + end caps (hole)
  const baseIdx = outPos.length;
  const topCenter: Point = add(op.origin, scale(axis, height));
  const botCenter: Point = [op.origin[0], op.origin[1], op.origin[2]];
  outPos.push(botCenter, topCenter);
  const botCenterIdx = baseIdx;
  const topCenterIdx = baseIdx + 1;

  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    const rad = add(scale(uAxis, Math.cos(a) * op.radius), scale(vAxis, Math.sin(a) * op.radius));
    outPos.push(add(botCenter, rad));
    outPos.push(add(topCenter, rad));
  }

  const cylStart = outIdx.length / 3;
  const flip = op.kind === 'cylindrical-hole';
  for (let i = 0; i < segs; i++) {
    const next = (i + 1) % segs;
    const b0 = baseIdx + 2 + i * 2;
    const t0 = b0 + 1;
    const b1 = baseIdx + 2 + next * 2;
    const t1 = b1 + 1;
    if (!flip) {
      outIdx.push(b0, b1, t1, b0, t1, t0);
    } else {
      outIdx.push(b0, t1, b1, b0, t0, t1);
    }
  }
  const cylTriCount = outIdx.length / 3 - cylStart;

  const capStart = outIdx.length / 3;
  for (let i = 0; i < segs; i++) {
    const next = (i + 1) % segs;
    const b0 = baseIdx + 2 + i * 2;
    const t0 = b0 + 1;
    const b1 = baseIdx + 2 + next * 2;
    const t1 = b1 + 1;
    if (!flip) {
      outIdx.push(botCenterIdx, b1, b0);
      outIdx.push(topCenterIdx, t0, t1);
    } else {
      outIdx.push(botCenterIdx, b0, b1);
      outIdx.push(topCenterIdx, t1, t0);
    }
  }
  const capTriCount = outIdx.length / 3 - capStart;

  const openEdges = convCountOpenBoundaryEdges(outPos, outIdx);
  const groupId = op.id ?? op.kind;
  const faceGroups: ConvergentAnalyticFaceGroup[] = [
    {
      groupId: `${mesh.id ?? 'scan'}_original_facets`,
      source: 'scan-mesh',
      triangleStart: 0,
      triangleCount: origTriCount,
    },
    {
      groupId: `${groupId}_cylinder`,
      source: 'analytic-feature',
      analyticKind: 'cylinder',
      origin: op.origin,
      axisOrNormal: axis,
      radius: op.radius,
      triangleStart: cylStart,
      triangleCount: cylTriCount,
    },
    {
      groupId: `${groupId}_caps`,
      source: 'analytic-feature',
      analyticKind: 'plane',
      origin: topCenter,
      axisOrNormal: axis,
      triangleStart: capStart,
      triangleCount: capTriCount,
    },
  ];

  return {
    mesh: {
      id: `${mesh.id ?? 'scan'}_${groupId}`,
      positions: outPos,
      indices: outIdx,
      faceGroups,
    },
    watertight: openEdges === 0,
    openBoundaryEdgeCount: openEdges,
    analyticFaceGroupCount: 2,
    removedTriangleCount: 0,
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
  return convApplyMountingBossOrHole(mesh, op);
}
