import {
  averagedKnots,
  booleanAnalytic,
  brepMassProperties,
  buildBrep,
  checkBrep,
  evaluateCurve,
  evaluateSurface,
  evaluateSurfaceD1,
  interpolateCurvePlain,
  nurbsOf,
  tessellateBrep,
  type Brep,
  type BrepBuildInput,
  type Curve,
  type Point,
  type Surface,
} from '@barocss/cad';
import { kernelRefusal } from '@barocss/cad/plugin';

export type MoldFaceCategory = 'cavity' | 'core' | 'vertical' | 'straddle' | 'undercut';

export interface MoldFaceClassification {
  readonly faceId: string;
  readonly category: MoldFaceCategory;
  readonly minDraftAngleDeg: number;
  readonly maxDraftAngleDeg: number;
  readonly avgNormalDotPull: number;
  readonly colorHex: string;
}

export interface MoldPartingLineChain {
  readonly edgeIds: readonly string[];
  readonly polyline: readonly Point[];
  readonly curve: Curve;
  readonly closed: boolean;
  readonly partingZ: number;
  readonly nonPlanarAmplitudeMM: number;
}

export interface MoldShutOffPatch {
  readonly id: string;
  readonly sourceFaceId: string;
  readonly surface: Surface;
  readonly sheet: Brep;
  readonly areaMM2: number;
}

export interface MoldPartingSurfaceResult {
  readonly partingLine: MoldPartingLineChain;
  readonly shutOffs: readonly MoldShutOffPatch[];
  readonly partingSheet: Brep;
  readonly partingMode: 'radiated' | 'ruled';
}

export interface MoldSideCoreSolid {
  readonly id: string;
  readonly direction: Point;
  readonly solid: Brep;
  readonly volumeMM3: number;
  readonly undercutFaceIds: readonly string[];
}

export interface MoldToolingSplitOptions {
  readonly part: Brep;
  readonly id?: string;
  readonly pullDirection?: Point;
  readonly minDraftAngleDeg?: number;
  readonly moldBlockPaddingMM?: number;
  readonly moldBlockMarginZMM?: number;
  readonly partingMode?: 'radiated' | 'ruled';
  readonly partingZOverride?: number;
  readonly sideCoreDirections?: readonly Point[];
}

export interface MoldToolingSplitResult {
  readonly id: string;
  readonly pullDirection: Point;
  readonly minDraftAngleDeg: number;
  readonly faceClassifications: readonly MoldFaceClassification[];
  readonly partingLine: MoldPartingLineChain;
  readonly shutOffs: readonly MoldShutOffPatch[];
  readonly partingSurface: Brep;
  readonly cavitySolid: Brep;
  readonly coreSolid: Brep;
  readonly sideCoreSolids: readonly MoldSideCoreSolid[];
  readonly moldBlockBoundsLocal: {
    readonly minU: number;
    readonly maxU: number;
    readonly minV: number;
    readonly maxV: number;
    readonly minW: number;
    readonly maxW: number;
    readonly partingW: number;
  };
  readonly volumesMM3: {
    readonly moldBlockTotal: number;
    readonly cavitySolid: number;
    readonly coreSolid: number;
    readonly cavityPocket: number;
    readonly corePocket: number;
  };
  readonly strictValid: {
    readonly cavity: boolean;
    readonly core: boolean;
    readonly sideCores: boolean;
  };
  readonly warnings?: readonly string[];
  readonly unresolvedUndercutFaceIds?: readonly string[];
  readonly autoInferredSideCoreDirections?: readonly Point[];
  readonly partingZClamped?: boolean;
}

interface OrthoFrame {
  readonly origin: Point;
  readonly e1: Point;
  readonly e2: Point;
  readonly e3: Point;
}

interface LocalBounds {
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
  readonly minW: number;
  readonly maxW: number;
}

interface FaceRayGroup {
  readonly faceId: string;
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
  readonly indexOffset: number;
  readonly indexCount: number;
}

interface RayMeshAccelerator {
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly faceGroups: readonly FaceRayGroup[];
  readonly byFaceId: ReadonlyMap<string, FaceRayGroup>;
  readonly diag: number;
}

const CATEGORY_COLORS: Readonly<Record<MoldFaceCategory, string>> = Object.freeze({
  cavity: '#22c55e',
  core: '#3b82f6',
  vertical: '#f59e0b',
  straddle: '#a855f7',
  undercut: '#ef4444',
});

const fmtMoldVal = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' || v == null ? String(v) : '[object]';

function failInvalid(detail: string): never {
  throw kernelRefusal('mold-tooling-split', 'INPUT', `[INVALID_INPUT] ${detail}`, undefined, {
    diagnosticCode: 'MOLD_INVALID_INPUT',
    recoveryHint: 'Provide a valid non-empty B-Rep part and finite mold tooling split parameters.',
  });
}

function failMoldBoolean(detail: string): never {
  throw kernelRefusal('mold-tooling-split', 'GEOMETRY', `[MOLD_BOOLEAN_FAILED] ${detail}`, undefined, {
    diagnosticCode: 'MOLD_BOOLEAN_FAILED',
    recoveryHint: 'Adjust pullDirection, partingMode, or sideCoreDirections so mold blanks intersect cleanly.',
  });
}

function assertMoldBrepPart(part: unknown, caller: string): asserts part is Brep {
  if (
    !part
    || typeof part !== 'object'
    || Array.isArray(part)
    || !Array.isArray((part as Brep).bodies)
    || !Array.isArray((part as Brep).shells)
    || !Array.isArray((part as Brep).faces)
    || !Array.isArray((part as Brep).loops)
    || !Array.isArray((part as Brep).coedges)
    || !Array.isArray((part as Brep).edges)
    || !Array.isArray((part as Brep).vertices)
    || (part as Brep).faces.length === 0
  ) {
    failInvalid(`${caller} requires a non-empty B-Rep`);
  }
}

function vAdd(a: Point, b: Point): Point {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function vSub(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vScale(a: Point, s: number): Point {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function vDot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vCross(a: Point, b: Point): Point {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vLen(a: Point): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function vNorm(a: Point): Point {
  const len = vLen(a);
  if (len <= 1e-15) return [0, 0, 0];
  return [a[0] / len, a[1] / len, a[2] / len];
}

function vDist(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function buildPullFrame(pullDirection?: Point): OrthoFrame {
  const raw = pullDirection ?? [0, 0, 1];
  if (
    !Array.isArray(raw)
    || raw.length !== 3
    || !Number.isFinite(raw[0])
    || !Number.isFinite(raw[1])
    || !Number.isFinite(raw[2])
  ) {
    failInvalid('pullDirection must be a finite 3D vector [x, y, z]');
  }
  const len = vLen(raw);
  if (!Number.isFinite(len) || len <= 1e-12) {
    failInvalid('pullDirection must be a finite non-zero 3D vector');
  }
  const e3 = vScale(raw, 1 / len);
  const ref: Point = Math.abs(e3[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = vNorm(vCross(ref, e3));
  const e2 = vCross(e3, e1);
  return { origin: [0, 0, 0], e1, e2, e3 };
}

function toLocal(p: Point, frame: OrthoFrame): Point {
  const d = vSub(p, frame.origin);
  return [vDot(d, frame.e1), vDot(d, frame.e2), vDot(d, frame.e3)];
}

function toWorld(u: number, v: number, w: number, frame: OrthoFrame): Point {
  return vAdd(
    frame.origin,
    vAdd(vScale(frame.e1, u), vAdd(vScale(frame.e2, v), vScale(frame.e3, w))),
  );
}

function surfaceDomain(surface: Surface): { u0: number; u1: number; v0: number; v1: number } {
  const u0 = surface.knotsU[surface.degreeU];
  const u1 = surface.knotsU[surface.controlPoints.length];
  const v0 = surface.knotsV[surface.degreeV];
  const v1 = surface.knotsV[surface.controlPoints[0].length];
  return { u0, u1, v0, v1 };
}

function curveDomain(curve: Curve): { u0: number; u1: number } {
  return {
    u0: curve.knots[curve.degree],
    u1: curve.knots[curve.controlPoints.length],
  };
}

function makeLineCurve(id: string, p0: Point, p1: Point): Curve {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[p0[0], p0[1], p0[2]], [p1[0], p1[1], p1[2]]],
    weights: [1, 1],
  };
}

function makePlanarQuadSurface(id: string, p00: Point, p10: Point, p11: Point, p01: Point): Surface {
  // ∂S/∂u = p10 - p00, ∂S/∂v = p01 - p00 => normal = (p10 - p00) × (p01 - p00)
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[p00[0], p00[1], p00[2]], [p01[0], p01[1], p01[2]]],
      [[p10[0], p10[1], p10[2]], [p11[0], p11[1], p11[2]]],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

function cloneCurveWithId(curve: Curve, id: string): Curve {
  return {
    kind: 'curve',
    id,
    degree: curve.degree,
    knots: [...curve.knots],
    controlPoints: curve.controlPoints.map((p) => [p[0], p[1], p[2]] as Point),
    weights: [...curve.weights],
  };
}

function cloneSurfaceWithId(surface: Surface, id: string): Surface {
  return {
    kind: 'surface',
    id,
    degreeU: surface.degreeU,
    degreeV: surface.degreeV,
    knotsU: [...surface.knotsU],
    knotsV: [...surface.knotsV],
    controlPoints: surface.controlPoints.map((row) =>
      row.map((p) => [p[0], p[1], p[2]] as Point),
    ),
    weights: surface.weights.map((row) => [...row]),
  };
}

function measureSheetAreaMM2(sheet: Brep, fallbackAreaMM2: number): number {
  try {
    const tess = tessellateBrep(sheet);
    const { positions, indices } = tess;
    if (!indices || indices.length < 3) return fallbackAreaMM2;
    let total = 0;
    for (let k = 0; k + 2 < indices.length; k += 3) {
      const i0 = indices[k] * 3;
      const i1 = indices[k + 1] * 3;
      const i2 = indices[k + 2] * 3;
      const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
      const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
      const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
      const area2 = vLen(vCross([bx - ax, by - ay, bz - az], [cx - ax, cy - ay, cz - az]));
      if (Number.isFinite(area2)) total += 0.5 * area2;
    }
    return total > 1e-8 ? total : fallbackAreaMM2;
  } catch {
    return fallbackAreaMM2;
  }
}

function sampleEdgeCurve(curve: Curve, forward: boolean, minCurvedSegments = 16): Point[] {
  const { u0, u1 } = curveDomain(curve);
  const isStraight = curve.degree === 1 && curve.controlPoints.length === 2;
  const segments = isStraight ? 1 : Math.max(minCurvedSegments, curve.controlPoints.length * 4);
  const pts: Point[] = [];
  for (let i = 0; i <= segments; i++) {
    const frac = i / segments;
    const t = forward ? u0 + (u1 - u0) * frac : u1 - (u1 - u0) * frac;
    pts.push(evaluateCurve(curve, t));
  }
  return pts;
}

function computeLocalBounds(part: Brep, frame: OrthoFrame): LocalBounds {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minW = Infinity;
  let maxW = -Infinity;

  const include = (pt: Point): void => {
    const lp = toLocal(pt, frame);
    if (lp[0] < minU) minU = lp[0];
    if (lp[0] > maxU) maxU = lp[0];
    if (lp[1] < minV) minV = lp[1];
    if (lp[1] > maxV) maxV = lp[1];
    if (lp[2] < minW) minW = lp[2];
    if (lp[2] > maxW) maxW = lp[2];
  };

  for (const v of part.vertices) {
    include(v.point);
  }
  for (const edge of part.edges) {
    if (edge.curve.degree > 1 || edge.curve.controlPoints.length > 2) {
      const { u0, u1 } = curveDomain(edge.curve);
      for (let i = 1; i <= 7; i++) {
        include(evaluateCurve(edge.curve, u0 + ((u1 - u0) * i) / 8));
      }
    }
  }
  for (const face of part.faces) {
    const surf = nurbsOf(face, 'mold bounds');
    if (
      surf.degreeU === 1
      && surf.degreeV === 1
      && surf.controlPoints.length === 2
      && surf.controlPoints[0].length === 2
    ) {
      include(surf.controlPoints[0][0]);
      include(surf.controlPoints[0][1]);
      include(surf.controlPoints[1][0]);
      include(surf.controlPoints[1][1]);
      continue;
    }
    const { u0, u1, v0, v1 } = surfaceDomain(surf);
    const stepsU = surf.degreeU > 1 ? 4 : 2;
    const stepsV = surf.degreeV > 1 ? 4 : 2;
    for (let i = 0; i <= stepsU; i++) {
      for (let j = 0; j <= stepsV; j++) {
        include(evaluateSurface(surf, u0 + ((u1 - u0) * i) / stepsU, v0 + ((v1 - v0) * j) / stepsV));
      }
    }
  }
  if (!Number.isFinite(minU)) {
    failInvalid('Input part B-Rep has no vertices or faces');
  }
  return { minU, maxU, minV, maxV, minW, maxW };
}

function buildRayMeshAccelerator(part: Brep): RayMeshAccelerator | null {
  try {
    const tess = tessellateBrep(part);
    const { positions, normals, indices, faces } = tess;
    if (!indices || indices.length < 3) return null;

    let gMinX = Infinity, gMinY = Infinity, gMinZ = Infinity;
    let gMaxX = -Infinity, gMaxY = -Infinity, gMaxZ = -Infinity;
    const faceGroups: FaceRayGroup[] = [];
    const byFaceId = new Map<string, FaceRayGroup>();

    for (const f of faces) {
      if (f.indexCount < 3) continue;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      const end = f.indexOffset + f.indexCount;
      for (let k = f.indexOffset; k < end; k++) {
        const vi = indices[k] * 3;
        const x = positions[vi], y = positions[vi + 1], z = positions[vi + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      if (!Number.isFinite(minX)) continue;
      if (minX < gMinX) gMinX = minX; if (maxX > gMaxX) gMaxX = maxX;
      if (minY < gMinY) gMinY = minY; if (maxY > gMaxY) gMaxY = maxY;
      if (minZ < gMinZ) gMinZ = minZ; if (maxZ > gMaxZ) gMaxZ = maxZ;
      const group: FaceRayGroup = {
        faceId: f.faceId,
        minX, minY, minZ, maxX, maxY, maxZ,
        indexOffset: f.indexOffset,
        indexCount: f.indexCount,
      };
      faceGroups.push(group);
      byFaceId.set(f.faceId, group);
    }

    const diag = Number.isFinite(gMinX)
      ? Math.max(1e-3, Math.hypot(gMaxX - gMinX, gMaxY - gMinY, gMaxZ - gMinZ))
      : 1;

    return { positions, normals, indices, faceGroups, byFaceId, diag };
  } catch {
    return null;
  }
}

function rayHitsAabb(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  tMinStart: number,
): boolean {
  let tMin = tMinStart;
  let tMax = Infinity;
  if (Math.abs(dx) <= 1e-15) {
    if (ox < minX - 1e-7 || ox > maxX + 1e-7) return false;
  } else {
    const inv = 1 / dx;
    let t0 = (minX - ox) * inv;
    let t1 = (maxX - ox) * inv;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMax < tMin - 1e-7) return false;
  }
  if (Math.abs(dy) <= 1e-15) {
    if (oy < minY - 1e-7 || oy > maxY + 1e-7) return false;
  } else {
    const inv = 1 / dy;
    let t0 = (minY - oy) * inv;
    let t1 = (maxY - oy) * inv;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMax < tMin - 1e-7) return false;
  }
  if (Math.abs(dz) <= 1e-15) {
    if (oz < minZ - 1e-7 || oz > maxZ + 1e-7) return false;
  } else {
    const inv = 1 / dz;
    let t0 = (minZ - oz) * inv;
    let t1 = (maxZ - oz) * inv;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMax < tMin - 1e-7) return false;
  }
  return tMax >= tMinStart;
}

function rayHitsTriangle(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  tMin: number,
): boolean {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) <= 1e-14) return false;
  const invDet = 1 / det;
  const tx = ox - ax, ty = oy - ay, tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-6 || u > 1 + 1e-6) return false;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-6 || u + v > 1 + 1e-6) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > tMin;
}

function isRayOccludedByPart(
  mesh: RayMeshAccelerator,
  origin: Point,
  dir: Point,
  sourceFaceId: string,
  tMin: number,
): boolean {
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = dir;
  const { positions, indices, faceGroups } = mesh;
  for (let g = 0; g < faceGroups.length; g++) {
    const fg = faceGroups[g];
    if (fg.faceId === sourceFaceId) continue;
    if (!rayHitsAabb(ox, oy, oz, dx, dy, dz, fg.minX, fg.minY, fg.minZ, fg.maxX, fg.maxY, fg.maxZ, tMin)) {
      continue;
    }
    const end = fg.indexOffset + fg.indexCount;
    for (let k = fg.indexOffset; k + 2 < end; k += 3) {
      const i0 = indices[k] * 3;
      const i1 = indices[k + 1] * 3;
      const i2 = indices[k + 2] * 3;
      if (
        rayHitsTriangle(
          ox, oy, oz, dx, dy, dz,
          positions[i0], positions[i0 + 1], positions[i0 + 2],
          positions[i1], positions[i1 + 1], positions[i1 + 2],
          positions[i2], positions[i2 + 1], positions[i2 + 2],
          tMin,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

interface FaceSample {
  readonly point: Point;
  readonly normal: Point;
}

function collectFaceSamples(face: Brep['faces'][number], mesh: RayMeshAccelerator | null): FaceSample[] {
  const samples: FaceSample[] = [];
  const fg = mesh?.byFaceId.get(face.id);
  if (mesh && fg && fg.indexCount >= 3) {
    const { positions, normals, indices } = mesh;
    const triCount = Math.floor(fg.indexCount / 3);
    const maxSamples = 16;
    const step = Math.max(1, Math.floor(triCount / maxSamples));
    for (let t = 0; t < triCount && samples.length < maxSamples; t += step) {
      const base = fg.indexOffset + t * 3;
      const i0 = indices[base] * 3;
      const i1 = indices[base + 1] * 3;
      const i2 = indices[base + 2] * 3;
      const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
      const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
      const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
      const areaVec = vCross([bx - ax, by - ay, bz - az], [cx - ax, cy - ay, cz - az]);
      if (vLen(areaVec) <= 1e-12) continue;
      const centroid: Point = [(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3];
      let n = vNorm([
        normals[i0] + normals[i1] + normals[i2],
        normals[i0 + 1] + normals[i1 + 1] + normals[i2 + 1],
        normals[i0 + 2] + normals[i1 + 2] + normals[i2 + 2],
      ]);
      if (vLen(n) < 0.5) n = vNorm(areaVec);
      if (vLen(n) >= 0.5) samples.push({ point: centroid, normal: n });
    }
  }
  if (samples.length > 0) return samples;

  const surf = nurbsOf(face, 'classifyMoldFaces');
  const { u0, u1, v0, v1 } = surfaceDomain(surf);
  const sign = face.sense === 'reversed' ? -1 : 1;
  for (let i = 1; i <= 3; i++) {
    const u = u0 + ((u1 - u0) * i) / 4;
    for (let j = 1; j <= 3; j++) {
      const v = v0 + ((v1 - v0) * j) / 4;
      const d1 = evaluateSurfaceD1(surf, u, v);
      const n = vNorm(vScale(vCross(d1.du, d1.dv), sign));
      if (vLen(n) >= 0.5) samples.push({ point: d1.point, normal: n });
    }
  }
  return samples;
}

function classifyMoldFacesInternal(
  part: Brep,
  frame: OrthoFrame,
  minDraftAngleDeg: number,
  rayMesh: RayMeshAccelerator | null,
): readonly MoldFaceClassification[] {
  const sinMinDraft = Math.sin((minDraftAngleDeg * Math.PI) / 180);
  const rayEps = rayMesh ? Math.max(1e-3, rayMesh.diag * 1e-4) : 1e-3;
  const negPull: Point = [-frame.e3[0], -frame.e3[1], -frame.e3[2]];

  const results: MoldFaceClassification[] = [];
  for (const face of part.faces) {
    const samples = collectFaceSamples(face, rayMesh);

    let minDot = Infinity;
    let maxDot = -Infinity;
    let sumDot = 0;
    let count = 0;
    let hasPos = false;
    let hasNeg = false;
    let posTested = 0;
    let posOccluded = 0;
    let negTested = 0;
    let negOccluded = 0;

    for (const s of samples) {
      const dot = Math.max(-1, Math.min(1, vDot(s.normal, frame.e3)));
      if (dot < minDot) minDot = dot;
      if (dot > maxDot) maxDot = dot;
      sumDot += dot;
      count++;
      if (dot > sinMinDraft) {
        hasPos = true;
        if (rayMesh) {
          posTested++;
          const rayStart = vAdd(s.point, vScale(frame.e3, rayEps));
          if (isRayOccludedByPart(rayMesh, rayStart, frame.e3, face.id, rayEps)) {
            posOccluded++;
          }
        }
      } else if (dot < -sinMinDraft) {
        hasNeg = true;
        if (rayMesh) {
          negTested++;
          const rayStart = vAdd(s.point, vScale(negPull, rayEps));
          if (isRayOccludedByPart(rayMesh, rayStart, negPull, face.id, rayEps)) {
            negOccluded++;
          }
        }
      }
    }

    if (count === 0) {
      minDot = 0;
      maxDot = 0;
    }
    const avgDot = count > 0 ? sumDot / count : 0;

    const posIsOccluded = posTested > 0 && posOccluded >= Math.ceil(posTested * 0.5);
    const negIsOccluded = negTested > 0 && negOccluded >= Math.ceil(negTested * 0.5);
    let category: MoldFaceCategory;
    if (hasPos && hasNeg) {
      // Faces spanning both +pull and -pull normals (e.g. horizontal cylindrical side-holes)
      // whose upward and downward hemispheres are both occluded by the part are true undercuts (#4355).
      category = posIsOccluded && negIsOccluded ? 'undercut' : 'straddle';
    } else if (avgDot > sinMinDraft) {
      category = posIsOccluded ? 'undercut' : 'cavity';
    } else if (avgDot < -sinMinDraft) {
      category = negIsOccluded ? 'undercut' : 'core';
    } else {
      category = 'vertical';
    }

    const minDraftAngle = (Math.asin(Math.max(-1, Math.min(1, minDot))) * 180) / Math.PI;
    const maxDraftAngle = (Math.asin(Math.max(-1, Math.min(1, maxDot))) * 180) / Math.PI;

    results.push({
      faceId: face.id,
      category,
      minDraftAngleDeg: minDraftAngle,
      maxDraftAngleDeg: maxDraftAngle,
      avgNormalDotPull: avgDot,
      colorHex: CATEGORY_COLORS[category],
    });
  }
  return results;
}

/**
 * Classifies every B-Rep face of `part` along `pullDirection` into cavity, core, vertical,
 * straddle, or undercut categories using true ray-visibility occlusion along `±pullDirection`.
 */
export function classifyMoldFaces(
  part: Brep,
  pullDirection: Point = [0, 0, 1],
  minDraftAngleDeg = 1.5,
): readonly MoldFaceClassification[] {
  assertMoldBrepPart(part, 'classifyMoldFaces');
  if (!Number.isFinite(minDraftAngleDeg) || minDraftAngleDeg < 0 || minDraftAngleDeg >= 89) {
    failInvalid('minDraftAngleDeg must be in [0, 89)');
  }
  const frame = buildPullFrame(pullDirection);
  const rayMesh = buildRayMeshAccelerator(part);
  return classifyMoldFacesInternal(part, frame, minDraftAngleDeg, rayMesh);
}

function signedArea2D(pts: readonly [number, number][]): number {
  const n = pts.length;
  if (n < 3) return 0;
  const x0 = pts[0][0];
  const y0 = pts[0][1];
  let sum = 0;
  for (let i = 1; i + 1 < n; i++) {
    sum += (pts[i][0] - x0) * (pts[i + 1][1] - y0) - (pts[i + 1][0] - x0) * (pts[i][1] - y0);
  }
  return 0.5 * sum;
}

function projectedLoopAreaUV(pts: readonly Point[], frame: OrthoFrame): number {
  const open = pts.length > 1 && vDist(pts[0], pts[pts.length - 1]) < 1e-4 ? pts.slice(0, -1) : pts;
  if (open.length < 3) return 0;
  const uv: [number, number][] = open.map((p) => {
    const lp = toLocal(p, frame);
    return [lp[0], lp[1]];
  });
  return Math.abs(signedArea2D(uv));
}

function appendSampledPoints(target: Point[], pts: readonly Point[]): void {
  for (const pt of pts) {
    if (target.length === 0 || vDist(target[target.length - 1], pt) > 1e-6) {
      target.push(pt);
    }
  }
}

/**
 * Extracts the continuous 3D parting-line silhouette chain from `part` along `pullDirection`,
 * sampling curved edges accurately (including 1–2 edge cylindrical rims) and selecting an
 * interior mid-height parting plane on vertical-walled undrafted prisms/cylinders.
 */
function extractPartingLineInternal(
  part: Brep,
  frame: OrthoFrame,
  minDraftAngleDeg: number,
  partingZOverride: number | undefined,
  precomputedClasses?: readonly MoldFaceClassification[],
  precomputedBounds?: LocalBounds,
): MoldPartingLineChain {
  if (partingZOverride !== undefined && !Number.isFinite(partingZOverride)) {
    failInvalid(`partingZOverride must be a finite number (got ${partingZOverride})`);
  }
  if (!part || !Array.isArray(part.faces) || part.faces.length === 0) {
    failInvalid('classifyMoldFaces requires a non-empty B-Rep');
  }
  if (!Number.isFinite(minDraftAngleDeg) || minDraftAngleDeg < 0 || minDraftAngleDeg >= 89) {
    failInvalid('minDraftAngleDeg must be in [0, 89)');
  }
  const classes =
    precomputedClasses
    ?? classifyMoldFacesInternal(part, frame, minDraftAngleDeg, buildRayMeshAccelerator(part));
  const classByFace = new Map<string, MoldFaceCategory>();
  for (const c of classes) classByFace.set(c.faceId, c.category);

  const edgeFaces = new Map<string, string[]>();
  const loopById = new Map(part.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(part.coedges.map((ce) => [ce.id, ce]));
  const edgeById = new Map(part.edges.map((e) => [e.id, e]));
  const vertexById = new Map(part.vertices.map((v) => [v.id, v]));

  for (const face of part.faces) {
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const ce = coedgeById.get(cid);
        if (!ce) continue;
        const arr = edgeFaces.get(ce.edge) ?? [];
        if (!arr.includes(face.id)) arr.push(face.id);
        edgeFaces.set(ce.edge, arr);
      }
    }
  }

  interface SilhouetteEdgeInfo {
    readonly eid: string;
    readonly directCavityCore: boolean;
  }
  const silhouetteEdges: SilhouetteEdgeInfo[] = [];
  const cavityVerticalEdgeSet = new Set<string>();
  const faceEdges = new Map<string, string[]>();
  for (const [eid, fids] of edgeFaces.entries()) {
    for (const fid of fids) {
      let fe = faceEdges.get(fid);
      if (!fe) { fe = []; faceEdges.set(fid, fe); }
      fe.push(eid);
    }
    if (fids.length < 2) continue;
    const c0 = classByFace.get(fids[0]);
    const c1 = classByFace.get(fids[1]);
    if (!c0 || !c1 || c0 === c1) continue;
    const directCavityCore =
      (c0 === 'cavity' && c1 === 'core') ||
      (c1 === 'cavity' && c0 === 'core');
    const isCavityVertical =
      (c0 === 'cavity' && c1 === 'vertical') ||
      (c1 === 'cavity' && c0 === 'vertical');
    if (isCavityVertical) cavityVerticalEdgeSet.add(eid);
    const isTransition =
      directCavityCore ||
      isCavityVertical ||
      (c0 === 'core' && c1 === 'vertical') ||
      (c1 === 'core' && c0 === 'vertical');
    if (isTransition) silhouetteEdges.push({ eid, directCavityCore });
  }

  // Stepped non-planar parts (#4400): a vertical riser wall bridging two cavity terraces at distinct
  // pull-axis heights has an upper cavity-vertical edge, a lower cavity-vertical edge, and vertical-vertical
  // side edges on the outer perimeter. Cancel those interior step edges and add the vertical riser edges so
  // the stepped terraces merge into one closed 3D non-planar outer parting loop.
  const stepDropEdges = new Set<string>();
  const stepAddRisers = new Set<string>();
  const stepCandidateFaces: Array<{
    readonly faceId: string;
    readonly cvEdges: string[];
    readonly vvEdges: string[];
  }> = [];
  for (const [fid, eids] of faceEdges.entries()) {
    if (classByFace.get(fid) !== 'vertical') continue;
    const cvEdges: string[] = [];
    const vvEdges: string[] = [];
    for (const eid of eids) {
      const fids = edgeFaces.get(eid) ?? [];
      if (fids.length < 2) continue;
      const otherFid = fids[0] === fid ? fids[1] : fids[0];
      const otherCat = classByFace.get(otherFid);
      if (otherCat === 'cavity') cvEdges.push(eid);
      else if (otherCat === 'vertical') vvEdges.push(eid);
    }
    if (cvEdges.length < 2 || vvEdges.length < 2) continue;
    const edgeEndpoints = (eid: string): readonly [Point, Point] | null => {
      const e = edgeById.get(eid);
      if (!e) return null;
      const p0 = vertexById.get(e.vertices[0])?.point;
      const p1 = vertexById.get(e.vertices[1])?.point;
      return p0 && p1 ? [p0, p1] : null;
    };
    const uvSegDist = (q: readonly [number, number], a: readonly [number, number], b: readonly [number, number]): number => {
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
      return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy);
    };
    // True vertical step riser walls have upper & lower cavity-vertical edges stacked directly
    // over each other in UV projection (unlike outer side walls whose upper/lower edges sit side-by-side).
    let hasStackedUvPair = false;
    for (let i = 0; i < cvEdges.length && !hasStackedUvPair; i++) {
      const epA = edgeEndpoints(cvEdges[i]);
      if (!epA) continue;
      const a0 = toLocal(epA[0], frame), a1 = toLocal(epA[1], frame);
      const aMidW = 0.5 * (a0[2] + a1[2]);
      const aMidUV: readonly [number, number] = [0.5 * (a0[0] + a1[0]), 0.5 * (a0[1] + a1[1])];
      for (let j = i + 1; j < cvEdges.length; j++) {
        const epB = edgeEndpoints(cvEdges[j]);
        if (!epB) continue;
        const b0 = toLocal(epB[0], frame), b1 = toLocal(epB[1], frame);
        const bMidW = 0.5 * (b0[2] + b1[2]);
        if (Math.abs(aMidW - bMidW) <= 1e-3) continue;
        const bMidUV: readonly [number, number] = [0.5 * (b0[0] + b1[0]), 0.5 * (b0[1] + b1[1])];
        if (
          uvSegDist(aMidUV, [b0[0], b0[1]], [b1[0], b1[1]]) < 1e-2
          || uvSegDist(bMidUV, [a0[0], a0[1]], [a1[0], a1[1]]) < 1e-2
        ) {
          hasStackedUvPair = true;
          break;
        }
      }
    }
    if (!hasStackedUvPair) continue;
    stepCandidateFaces.push({ faceId: fid, cvEdges, vvEdges });
  }
  if (stepCandidateFaces.length > 0) {
    const allStepCvEdges = new Set(stepCandidateFaces.flatMap((sf) => sf.cvEdges));
    // Collect vertex positions touched by non-step outer cavity-vertical edges
    const nonStepCvVerts: Point[] = [];
    for (const eid of cavityVerticalEdgeSet) {
      if (allStepCvEdges.has(eid)) continue;
      const e = edgeById.get(eid);
      if (!e) continue;
      const p0 = vertexById.get(e.vertices[0])?.point;
      const p1 = vertexById.get(e.vertices[1])?.point;
      if (p0) nonStepCvVerts.push(p0);
      if (p1) nonStepCvVerts.push(p1);
    }
    const touchesOuterPerimeter = (pt: Point): boolean =>
      nonStepCvVerts.some((vp) => vDist(pt, vp) < 1e-3);

    for (const sf of stepCandidateFaces) {
      const stepVerts: Point[] = [];
      for (const eid of sf.cvEdges) {
        const e = edgeById.get(eid);
        if (!e) continue;
        const p0 = vertexById.get(e.vertices[0])?.point;
        const p1 = vertexById.get(e.vertices[1])?.point;
        if (p0) stepVerts.push(p0);
        if (p1) stepVerts.push(p1);
      }
      // Keep only vertical-vertical risers connecting two step vertices that lie on the outer perimeter
      const outerRisers = sf.vvEdges.filter((eid) => {
        const e = edgeById.get(eid);
        if (!e) return false;
        const p0 = vertexById.get(e.vertices[0])?.point;
        const p1 = vertexById.get(e.vertices[1])?.point;
        if (!p0 || !p1) return false;
        const dw = Math.abs(toLocal(p0, frame)[2] - toLocal(p1, frame)[2]);
        return dw > 1e-3 && touchesOuterPerimeter(p0) && touchesOuterPerimeter(p1);
      });
      if (outerRisers.length >= 2) {
        for (const eid of sf.cvEdges) stepDropEdges.add(eid);
        for (const eid of outerRisers) stepAddRisers.add(eid);
      }
    }
  }
  if (stepDropEdges.size > 0 && stepAddRisers.size > 0) {
    for (let i = silhouetteEdges.length - 1; i >= 0; i--) {
      if (stepDropEdges.has(silhouetteEdges[i].eid)) silhouetteEdges.splice(i, 1);
    }
    for (const eid of stepAddRisers) {
      silhouetteEdges.push({ eid, directCavityCore: false });
    }
  }

  const bounds = precomputedBounds ?? computeLocalBounds(part, frame);
  const midW = 0.5 * (bounds.minW + bounds.maxW);
  const defaultPartingW = partingZOverride ?? midW;

  // Build all connected silhouette chains (supporting 1-edge circles, 2-edge circles, and N-edge polygons)
  interface CandidateChain {
    readonly edgeIds: string[];
    readonly polyline: Point[];
    readonly closed: boolean;
    readonly directCavityCore: boolean;
    readonly areaUV: number;
    readonly avgW: number;
    readonly minW: number;
    readonly maxW: number;
  }

  const remaining = new Map(silhouetteEdges.map((s) => [s.eid, s]));
  const chains: CandidateChain[] = [];

  while (remaining.size > 0) {
    const first = remaining.values().next().value as SilhouetteEdgeInfo;
    remaining.delete(first.eid);
    const seedEdge = edgeById.get(first.eid);
    if (!seedEdge) continue;

    const usedEdgeIds = [first.eid];
    let hasDirect = first.directCavityCore;
    const pts: Point[] = [];
    appendSampledPoints(pts, sampleEdgeCurve(seedEdge.curve, true, 16));

    const isSelfLoop = seedEdge.vertices[0] === seedEdge.vertices[1];
    if (!isSelfLoop) {
      let extended = true;
      while (extended && remaining.size > 0) {
        extended = false;
        const tail = pts[pts.length - 1];
        for (const [eid, info] of remaining.entries()) {
          const e = edgeById.get(eid);
          if (!e) continue;
          const p0 = vertexById.get(e.vertices[0])?.point;
          const p1 = vertexById.get(e.vertices[1])?.point;
          if (!p0 || !p1) continue;
          if (vDist(tail, p0) < 1e-3) {
            appendSampledPoints(pts, sampleEdgeCurve(e.curve, true, 16));
            usedEdgeIds.push(eid);
            hasDirect = hasDirect || info.directCavityCore;
            remaining.delete(eid);
            extended = true;
            break;
          }
          if (vDist(tail, p1) < 1e-3) {
            appendSampledPoints(pts, sampleEdgeCurve(e.curve, false, 16));
            usedEdgeIds.push(eid);
            hasDirect = hasDirect || info.directCavityCore;
            remaining.delete(eid);
            extended = true;
            break;
          }
        }
      }
    }

    const closed = pts.length >= 4 && vDist(pts[0], pts[pts.length - 1]) < 1e-3;
    if (closed) {
      pts[pts.length - 1] = [pts[0][0], pts[0][1], pts[0][2]];
    }
    let cMinW = Infinity, cMaxW = -Infinity, cSumW = 0;
    for (const pt of pts) {
      const w = toLocal(pt, frame)[2];
      if (w < cMinW) cMinW = w;
      if (w > cMaxW) cMaxW = w;
      cSumW += w;
    }
    if (pts.length >= 3) {
      chains.push({
        edgeIds: usedEdgeIds,
        polyline: pts,
        closed,
        directCavityCore: hasDirect,
        areaUV: projectedLoopAreaUV(pts, frame),
        avgW: cSumW / pts.length,
        minW: cMinW,
        maxW: cMaxW,
      });
    }
  }

  let chosenPolyline: Point[] = [];
  let chosenEdgeIds: string[] = [];
  let closed = false;

  const spanW = bounds.maxW - bounds.minW;
  const capTol = Math.max(1e-3, spanW * 1e-4);

  const closedChains = chains.filter((c) => c.closed && c.areaUV > 1e-6);
  const directChains = closedChains.filter((c) => c.directCavityCore || (c.maxW - c.minW) > 1e-3);

  if (directChains.length > 0 && partingZOverride === undefined) {
    // Prefer largest outer non-planar / cavity-core transition chain
    directChains.sort((a, b) => b.areaUV - a.areaUV);
    const best = directChains[0];
    chosenPolyline = best.polyline.map((p) => [p[0], p[1], p[2]] as Point);
    chosenEdgeIds = best.edgeIds;
    closed = true;
  } else if (closedChains.length > 0) {
    // Pick largest outer perimeter loop (never an inner hole loop)
    closedChains.sort((a, b) => {
      const areaRatio = Math.max(a.areaUV, b.areaUV) / Math.max(1e-9, Math.min(a.areaUV, b.areaUV));
      if (areaRatio > 1.05) return b.areaUV - a.areaUV;
      return Math.abs(a.avgW - defaultPartingW) - Math.abs(b.avgW - defaultPartingW);
    });
    const best = closedChains[0];
    const sitsOnExtremeCap =
      spanW > 1e-3 &&
      (Math.abs(best.avgW - bounds.maxW) <= capTol || Math.abs(best.avgW - bounds.minW) <= capTol) &&
      (best.maxW - best.minW) <= capTol;

    if (partingZOverride !== undefined || (!best.directCavityCore && sitsOnExtremeCap)) {
      // Project the true outer perimeter silhouette (exact circular/polygonal shape) to target partingW
      const targetW = defaultPartingW;
      chosenPolyline = best.polyline.map((p) => {
        const lp = toLocal(p, frame);
        return toWorld(lp[0], lp[1], targetW, frame);
      });
      chosenEdgeIds = best.edgeIds;
      closed = true;
    } else {
      chosenPolyline = best.polyline.map((p) => [p[0], p[1], p[2]] as Point);
      chosenEdgeIds = best.edgeIds;
      closed = true;
    }
  }

  if (chosenPolyline.length < 3) {
    const p0 = toWorld(bounds.minU, bounds.minV, defaultPartingW, frame);
    const p1 = toWorld(bounds.maxU, bounds.minV, defaultPartingW, frame);
    const p2 = toWorld(bounds.maxU, bounds.maxV, defaultPartingW, frame);
    const p3 = toWorld(bounds.minU, bounds.maxV, defaultPartingW, frame);
    chosenPolyline = [p0, p1, p2, p3, p0];
    closed = true;
  }

  let minW = Infinity;
  let maxW = -Infinity;
  let sumW = 0;
  for (const pt of chosenPolyline) {
    const w = toLocal(pt, frame)[2];
    if (w < minW) minW = w;
    if (w > maxW) maxW = w;
    sumW += w;
  }
  const partingZ = partingZOverride ?? sumW / chosenPolyline.length;
  const nonPlanarAmplitudeMM = maxW - minW;

  const params: number[] = [0];
  let totalLen = 0;
  for (let i = 1; i < chosenPolyline.length; i++) {
    totalLen += Math.max(vDist(chosenPolyline[i - 1], chosenPolyline[i]), 1e-6);
    params.push(totalLen);
  }
  for (let i = 0; i < params.length; i++) params[i] /= Math.max(totalLen, 1e-6);
  const knots = averagedKnots(params, 1);
  const fit = interpolateCurvePlain(chosenPolyline, 1, params, knots);
  const curve: Curve = {
    kind: 'curve',
    id: 'mold_parting_line_curve',
    degree: fit.degree,
    knots: fit.knots,
    controlPoints: fit.points,
    weights: fit.weights,
  };

  return {
    edgeIds: chosenEdgeIds,
    polyline: chosenPolyline,
    curve,
    closed,
    partingZ,
    nonPlanarAmplitudeMM,
  };
}

/**
 * Extracts the continuous 3D parting-line silhouette chain from `part` along `pullDirection`,
 * sampling curved edges accurately (including 1–2 edge cylindrical rims) and selecting an
 * interior mid-height parting plane on vertical-walled undrafted prisms/cylinders.
 */
export function extractPartingLine(
  part: Brep,
  pullDirection: Point = [0, 0, 1],
  minDraftAngleDeg = 1.5,
  partingZOverride?: number,
): MoldPartingLineChain {
  assertMoldBrepPart(part, 'extractPartingLine');
  const frame = buildPullFrame(pullDirection);
  return extractPartingLineInternal(part, frame, minDraftAngleDeg, partingZOverride);
}

function buildTrimmedInnerLoopShutOff(
  sid: string,
  face: Brep['faces'][number],
  loop: Brep['loops'][number],
  coedgeById: ReadonlyMap<string, Brep['coedges'][number]>,
  edgeById: ReadonlyMap<string, Brep['edges'][number]>,
  vertexById: ReadonlyMap<string, Brep['vertices'][number]>,
  pullFrame: OrthoFrame,
): MoldShutOffPatch | null {
  interface LoopEdgeItem {
    readonly edge: Brep['edges'][number];
    readonly sense: 'forward' | 'reversed';
    readonly pcurve: Curve | null;
  }
  const items: LoopEdgeItem[] = [];
  for (const cid of loop.coedges) {
    const ce = coedgeById.get(cid);
    if (!ce) continue;
    const edge = edgeById.get(ce.edge);
    if (!edge) continue;
    items.push({ edge, sense: ce.sense, pcurve: ce.pcurve ?? null });
  }
  if (items.length === 0) return null;

  // Dense boundary sampling along exact curves for accurate area, plane normal & planarity check
  const sampledWorld: Point[] = [];
  for (const item of items) {
    appendSampledPoints(sampledWorld, sampleEdgeCurve(item.edge.curve, item.sense === 'forward', 64));
  }
  if (sampledWorld.length > 1 && vDist(sampledWorld[0], sampledWorld[sampledWorld.length - 1]) < 1e-5) {
    sampledWorld.pop();
  }
  if (sampledWorld.length < 3) return null;

  // Compute Newell normal & centroid of the inner loop
  let cx = 0, cy = 0, cz = 0;
  for (const p of sampledWorld) { cx += p[0]; cy += p[1]; cz += p[2]; }
  const centroid: Point = [cx / sampledWorld.length, cy / sampledWorld.length, cz / sampledWorld.length];

  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < sampledWorld.length; i++) {
    const a = vSub(sampledWorld[i], centroid);
    const b = vSub(sampledWorld[(i + 1) % sampledWorld.length], centroid);
    nx += a[1] * b[2] - a[2] * b[1];
    ny += a[2] * b[0] - a[0] * b[2];
    nz += a[0] * b[1] - a[1] * b[0];
  }
  const newellLen = Math.hypot(nx, ny, nz);
  if (newellLen <= 1e-10) return null;
  let planeNormal: Point = [nx / newellLen, ny / newellLen, nz / newellLen];
  // Orient shut-off plane normal toward +pullDirection (if perpendicular, keep outward Newell)
  if (vDot(planeNormal, pullFrame.e3) < -1e-6) {
    planeNormal = vScale(planeNormal, -1);
  }

  // Build local orthonormal frame on fitted plane and measure planarity deviation
  const ref: Point = Math.abs(planeNormal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const pe1 = vNorm(vCross(ref, planeNormal));
  const pe2 = vCross(planeNormal, pe1);

  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  let maxPlaneDev = 0;
  const uvPts: [number, number][] = [];
  for (const p of sampledWorld) {
    const d = vSub(p, centroid);
    const u = vDot(d, pe1);
    const v = vDot(d, pe2);
    const dev = Math.abs(vDot(d, planeNormal));
    if (dev > maxPlaneDev) maxPlaneDev = dev;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    uvPts.push([u, v]);
  }
  const projectedAreaMM2 = Math.abs(signedArea2D(uvPts));
  if (projectedAreaMM2 <= 1e-8) return null;

  const loopSpan = Math.max(1, maxU - minU, maxV - minV);
  const planarTol = Math.max(1e-3, loopSpan * 1e-4);
  const isNonPlanarOnCurvedHost = maxPlaneDev > planarTol && face.surface.kind === 'surface';

  const buildSheetFromItems = (
    surface: Surface,
    faceSense: 'forward' | 'reversed',
    orderedItems: readonly LoopEdgeItem[],
    includePcurves: boolean,
    analytic?: Brep['faces'][number]['analytic'],
  ): Brep => {
    const vertMap = new Map<string, string>();
    const vertices: Array<BrepBuildInput['vertices'][number]> = [];
    const registerVertex = (origVid: string): string => {
      const existing = vertMap.get(origVid);
      if (existing) return existing;
      const orig = vertexById.get(origVid);
      if (!orig) failInvalid(`Missing vertex ${origVid} on inner loop`);
      const newId = `${sid}_v${vertices.length}`;
      vertMap.set(origVid, newId);
      vertices.push({
        id: newId,
        point: [orig.point[0], orig.point[1], orig.point[2]],
        ...(orig.tolerance !== undefined ? { tolerance: orig.tolerance } : {}),
      });
      return newId;
    };

    const edges: Array<BrepBuildInput['edges'][number]> = [];
    const uses: Array<{ edge: string; sense: 'forward' | 'reversed'; pcurve?: Curve | null }> = [];
    for (let i = 0; i < orderedItems.length; i++) {
      const it = orderedItems[i];
      const v0 = registerVertex(it.edge.vertices[0]);
      const v1 = registerVertex(it.edge.vertices[1]);
      const eid = `${sid}_e${i}`;
      edges.push({
        id: eid,
        vertices: [v0, v1],
        curve: cloneCurveWithId(it.edge.curve, `${sid}_c${i}`),
        ...(it.edge.tolerance !== undefined ? { tolerance: it.edge.tolerance } : {}),
      });
      uses.push({
        edge: eid,
        sense: it.sense,
        ...(includePcurves && it.pcurve
          ? { pcurve: cloneCurveWithId(it.pcurve, `${sid}_pc${i}`) }
          : {}),
      });
    }

    return buildBrep({
      source: { family: 'mold-sheet', id: sid },
      vertices,
      edges,
      bodies: [
        {
          id: `${sid}_body`,
          kind: 'sheet',
          shells: [
            {
              id: `${sid}_shell`,
              closed: false,
              faces: [
                {
                  id: `${sid}_face`,
                  surface,
                  sense: faceSense,
                  ...(analytic !== undefined ? { analytic } : {}),
                  loops: [{ kind: 'outer', uses }],
                },
              ],
            },
          ],
        },
      ],
    });
  };

  if (isNonPlanarOnCurvedHost) {
    // Non-planar inner loop on curved host (e.g. radial hole in cylinder/NURBS wall):
    // reuse host surface directly and reverse inner loop into an outer trim loop so edges lie exactly on surface.
    const surface = cloneSurfaceWithId(face.surface as Surface, `${sid}_surf`);
    const reversedItems: LoopEdgeItem[] = [...items].reverse().map((it) => ({
      edge: it.edge,
      sense: (it.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed',
      pcurve: it.pcurve,
    }));
    let sheet = buildSheetFromItems(surface, face.sense, reversedItems, true, face.analytic);
    if (!checkBrep(sheet, { strict: true }).valid) {
      const flippedSense: 'forward' | 'reversed' = face.sense === 'forward' ? 'reversed' : 'forward';
      const alt = buildSheetFromItems(surface, flippedSense, reversedItems, true, face.analytic);
      if (!checkBrep(alt, { strict: true }).valid) {
        return null;
      }
      sheet = alt;
    }
    const areaMM2 = measureSheetAreaMM2(sheet, projectedAreaMM2);
    return {
      id: sid,
      sourceFaceId: face.id,
      surface,
      sheet,
      areaMM2,
    };
  }

  // Planar inner loop: construct exact planar quad surface + CCW outer trim loop
  const rawSigned = signedArea2D(uvPts);
  const needReverse = rawSigned < 0;

  const pad = Math.max(0.5, 0.05 * Math.max(maxU - minU, maxV - minV));
  const p00 = vAdd(centroid, vAdd(vScale(pe1, minU - pad), vScale(pe2, minV - pad)));
  const p10 = vAdd(centroid, vAdd(vScale(pe1, maxU + pad), vScale(pe2, minV - pad)));
  const p11 = vAdd(centroid, vAdd(vScale(pe1, maxU + pad), vScale(pe2, maxV + pad)));
  const p01 = vAdd(centroid, vAdd(vScale(pe1, minU - pad), vScale(pe2, maxV + pad)));
  const surface = makePlanarQuadSurface(`${sid}_surf`, p00, p10, p11, p01);

  const orderedItems: LoopEdgeItem[] = needReverse
    ? [...items].reverse().map((it) => ({
        edge: it.edge,
        sense: (it.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed',
        pcurve: null,
      }))
    : items.map((it) => ({ edge: it.edge, sense: it.sense, pcurve: null }));

  const sheet = buildSheetFromItems(surface, 'forward', orderedItems, false);
  if (!checkBrep(sheet, { strict: true }).valid) {
    return null;
  }

  return {
    id: sid,
    sourceFaceId: face.id,
    surface,
    sheet,
    areaMM2: projectedAreaMM2,
  };
}

function intersectRayWithBox2D(
  cx: number, cy: number,
  dx: number, dy: number,
  minU: number, maxU: number,
  minV: number, maxV: number,
): [number, number] {
  let tBest = Infinity;
  if (dx > 1e-12) {
    const t = (maxU - cx) / dx;
    if (t > 0 && t < tBest) tBest = t;
  } else if (dx < -1e-12) {
    const t = (minU - cx) / dx;
    if (t > 0 && t < tBest) tBest = t;
  }
  if (dy > 1e-12) {
    const t = (maxV - cy) / dy;
    if (t > 0 && t < tBest) tBest = t;
  } else if (dy < -1e-12) {
    const t = (minV - cy) / dy;
    if (t > 0 && t < tBest) tBest = t;
  }
  if (!Number.isFinite(tBest)) return [maxU, cy];
  return [
    Math.max(minU, Math.min(maxU, cx + dx * tBest)),
    Math.max(minV, Math.min(maxV, cy + dy * tBest)),
  ];
}

function buildPartingSkirtFromPolyline(
  polyline: readonly Point[],
  frame: OrthoFrame,
  bounds: LocalBounds,
  pad: number,
  partingMode: 'radiated' | 'ruled',
): Brep {
  // Deduplicate closing copy & tiny consecutive duplicates
  const openRaw: Point[] = [];
  for (const pt of polyline) {
    if (openRaw.length === 0 || vDist(openRaw[openRaw.length - 1], pt) > 1e-4) {
      openRaw.push(pt);
    }
  }
  if (openRaw.length > 1 && vDist(openRaw[0], openRaw[openRaw.length - 1]) <= 1e-4) {
    openRaw.pop();
  }
  if (openRaw.length < 3) {
    const wP = 0.5 * (bounds.minW + bounds.maxW);
    openRaw.length = 0;
    openRaw.push(
      toWorld(bounds.minU, bounds.minV, wP, frame),
      toWorld(bounds.maxU, bounds.minV, wP, frame),
      toWorld(bounds.maxU, bounds.maxV, wP, frame),
      toWorld(bounds.minU, bounds.maxV, wP, frame),
    );
  }

  // Ensure CCW orientation in local (u, v) so parting sheet normals point +e3
  let localRing = openRaw.map((p) => toLocal(p, frame));
  const area = signedArea2D(localRing.map((lp) => [lp[0], lp[1]]));
  const innerPts = area < 0 ? [...openRaw].reverse() : [...openRaw];
  if (area < 0) localRing = innerPts.map((p) => toLocal(p, frame));

  const m = innerPts.length;
  let cU = 0, cV = 0;
  for (const lp of localRing) { cU += lp[0]; cV += lp[1]; }
  cU /= m;
  cV /= m;

  const outMinU = bounds.minU - pad;
  const outMaxU = bounds.maxU + pad;
  const outMinV = bounds.minV - pad;
  const outMaxV = bounds.maxV + pad;

  const outerPts: Point[] = [];
  for (let k = 0; k < m; k++) {
    const prev = localRing[(k - 1 + m) % m];
    const curr = localRing[k];
    const next = localRing[(k + 1) % m];

    // Outward normal bisector of CCW adjacent segments (e_u, e_v) -> (+e_v, -e_u)
    const e0u = curr[0] - prev[0], e0v = curr[1] - prev[1];
    const e1u = next[0] - curr[0], e1v = next[1] - curr[1];
    const l0 = Math.hypot(e0u, e0v);
    const l1 = Math.hypot(e1u, e1v);
    let nu = 0, nv = 0;
    if (l0 > 1e-12) { nu += e0v / l0; nv += -e0u / l0; }
    if (l1 > 1e-12) { nu += e1v / l1; nv += -e1u / l1; }
    const nLen = Math.hypot(nu, nv);
    if (nLen > 1e-9) {
      nu /= nLen;
      nv /= nLen;
    } else {
      const ru = curr[0] - cU, rv = curr[1] - cV;
      const rLen = Math.hypot(ru, rv);
      nu = rLen > 1e-9 ? ru / rLen : 1;
      nv = rLen > 1e-9 ? rv / rLen : 0;
    }

    if (partingMode === 'radiated') {
      // Constant-distance outward radiation along local curve outward normal (smoothly offset perimeter)
      outerPts.push(toWorld(curr[0] + pad * nu, curr[1] + pad * nv, curr[2], frame));
    } else {
      // 'ruled': straight ruled extension onto the rectangular mold block outer perimeter [outMinU..outMaxU] x [outMinV..outMaxV]
      const du = curr[0] - cU;
      const dv = curr[1] - cV;
      const [ou, ov] =
        Math.hypot(du, dv) > 1e-9
          ? intersectRayWithBox2D(cU, cV, du, dv, outMinU, outMaxU, outMinV, outMaxV)
          : intersectRayWithBox2D(curr[0], curr[1], nu, nv, outMinU, outMaxU, outMinV, outMaxV);
      outerPts.push(toWorld(ou, ov, curr[2], frame));
    }
  }

  const vertices: Array<BrepBuildInput['vertices'][number]> = [];
  const edges: Array<BrepBuildInput['edges'][number]> = [];
  const faces: Array<BrepBuildInput['bodies'][number]['shells'][number]['faces'][number]> = [];

  for (let k = 0; k < m; k++) {
    vertices.push({ id: `pi${k}`, point: innerPts[k] });
  }
  for (let k = 0; k < m; k++) {
    vertices.push({ id: `po${k}`, point: outerPts[k] });
  }
  for (let k = 0; k < m; k++) {
    const kn = (k + 1) % m;
    edges.push({ id: `ei${k}`, vertices: [`pi${k}`, `pi${kn}`], curve: makeLineCurve(`ci${k}`, innerPts[k], innerPts[kn]) });
    edges.push({ id: `eo${k}`, vertices: [`po${k}`, `po${kn}`], curve: makeLineCurve(`co${k}`, outerPts[k], outerPts[kn]) });
    edges.push({ id: `er${k}`, vertices: [`pi${k}`, `po${k}`], curve: makeLineCurve(`cr${k}`, innerPts[k], outerPts[k]) });
  }
  for (let k = 0; k < m; k++) {
    const kn = (k + 1) % m;
    faces.push({
      id: `pf_${k}`,
      surface: makePlanarQuadSurface(`ps_${k}`, outerPts[k], outerPts[kn], innerPts[kn], innerPts[k]),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: `eo${k}`, sense: 'forward' },
          { edge: `er${kn}`, sense: 'reversed' },
          { edge: `ei${k}`, sense: 'reversed' },
          { edge: `er${k}`, sense: 'forward' },
        ],
      }],
    });
  }

  return buildBrep({
    source: { family: 'mold-parting-surface', id: `parting_${partingMode}` },
    vertices,
    edges,
    bodies: [
      {
        id: 'parting_body',
        kind: 'sheet',
        shells: [{ id: 'parting_shell', closed: false, faces }],
      },
    ],
  });
}

function buildMoldPartingAndShutOffsInternal(
  part: Brep,
  frame: OrthoFrame,
  moldBlockPaddingMM: number,
  partingMode: 'radiated' | 'ruled',
  partingZOverride: number | undefined,
  minDraftAngleDeg: number,
  precomputedClasses?: readonly MoldFaceClassification[],
  precomputedBounds?: LocalBounds,
): MoldPartingSurfaceResult {
  if (!Number.isFinite(moldBlockPaddingMM) || moldBlockPaddingMM < 0) {
    failInvalid(`moldBlockPaddingMM must be a non-negative finite number (got ${moldBlockPaddingMM})`);
  }
  if (partingZOverride !== undefined && !Number.isFinite(partingZOverride)) {
    failInvalid(`partingZOverride must be a finite number (got ${partingZOverride})`);
  }
  const bounds = precomputedBounds ?? computeLocalBounds(part, frame);
  const partingLine = extractPartingLineInternal(
    part,
    frame,
    minDraftAngleDeg,
    partingZOverride,
    precomputedClasses,
    bounds,
  );
  const loopById = new Map(part.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(part.coedges.map((ce) => [ce.id, ce]));
  const edgeById = new Map(part.edges.map((e) => [e.id, e]));
  const vertexById = new Map(part.vertices.map((v) => [v.id, v]));

  // 1. Detect inner loops (through-holes / openings) and cap with exact-boundary shut-off sheets
  const shutOffs: MoldShutOffPatch[] = [];
  let shutIdx = 0;
  for (const face of part.faces) {
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop || loop.kind !== 'inner') continue;
      const patch = buildTrimmedInnerLoopShutOff(
        `shutoff_${shutIdx}`,
        face,
        loop,
        coedgeById,
        edgeById,
        vertexById,
        frame,
      );
      if (patch) {
        shutIdx++;
        shutOffs.push(patch);
      }
    }
  }

  // 2. Build radiated vs ruled parting skirt following the real 3D partingLine.polyline
  const pad = Math.max(2, moldBlockPaddingMM);
  const partingSheet = buildPartingSkirtFromPolyline(partingLine.polyline, frame, bounds, pad, partingMode);

  return {
    partingLine,
    shutOffs,
    partingSheet,
    partingMode,
  };
}

/**
 * Synthesizes exact-boundary planar shut-off surfaces for through-holes (inner loops) and
 * a radiated or ruled parting surface following the actual 3D parting-line chain.
 */
export function buildMoldPartingAndShutOffs(
  part: Brep,
  pullDirection: Point = [0, 0, 1],
  moldBlockPaddingMM = 20,
  partingMode: 'radiated' | 'ruled' = 'radiated',
  partingZOverride?: number,
  minDraftAngleDeg = 1.5,
): MoldPartingSurfaceResult {
  assertMoldBrepPart(part, 'buildMoldPartingAndShutOffs');
  const frame = buildPullFrame(pullDirection);
  return buildMoldPartingAndShutOffsInternal(
    part,
    frame,
    moldBlockPaddingMM,
    partingMode,
    partingZOverride,
    minDraftAngleDeg,
  );
}

function buildBoxBrepInFrame(
  id: string,
  frame: OrthoFrame,
  minU: number,
  maxU: number,
  minV: number,
  maxV: number,
  minW: number,
  maxW: number,
): Brep {
  if (
    !Number.isFinite(minU) || !Number.isFinite(maxU) || maxU <= minU
    || !Number.isFinite(minV) || !Number.isFinite(maxV) || maxV <= minV
    || !Number.isFinite(minW) || !Number.isFinite(maxW) || maxW <= minW
  ) {
    failInvalid(`Degenerate or inverted box bounds for ${id}`);
  }
  const b0 = toWorld(minU, minV, minW, frame);
  const b1 = toWorld(maxU, minV, minW, frame);
  const b2 = toWorld(maxU, maxV, minW, frame);
  const b3 = toWorld(minU, maxV, minW, frame);
  const t0 = toWorld(minU, minV, maxW, frame);
  const t1 = toWorld(maxU, minV, maxW, frame);
  const t2 = toWorld(maxU, maxV, maxW, frame);
  const t3 = toWorld(minU, maxV, maxW, frame);

  const input: BrepBuildInput = {
    source: { family: 'mold-solid', id },
    vertices: [
      { id: 'b0', point: b0 }, { id: 'b1', point: b1 }, { id: 'b2', point: b2 }, { id: 'b3', point: b3 },
      { id: 't0', point: t0 }, { id: 't1', point: t1 }, { id: 't2', point: t2 }, { id: 't3', point: t3 },
    ],
    edges: [
      { id: 'eb0', vertices: ['b0', 'b1'], curve: makeLineCurve('cb0', b0, b1) },
      { id: 'eb1', vertices: ['b1', 'b2'], curve: makeLineCurve('cb1', b1, b2) },
      { id: 'eb2', vertices: ['b2', 'b3'], curve: makeLineCurve('cb2', b2, b3) },
      { id: 'eb3', vertices: ['b3', 'b0'], curve: makeLineCurve('cb3', b3, b0) },
      { id: 'et0', vertices: ['t0', 't1'], curve: makeLineCurve('ct0', t0, t1) },
      { id: 'et1', vertices: ['t1', 't2'], curve: makeLineCurve('ct1', t1, t2) },
      { id: 'et2', vertices: ['t2', 't3'], curve: makeLineCurve('ct2', t2, t3) },
      { id: 'et3', vertices: ['t3', 't0'], curve: makeLineCurve('ct3', t3, t0) },
      { id: 'ev0', vertices: ['b0', 't0'], curve: makeLineCurve('cv0', b0, t0) },
      { id: 'ev1', vertices: ['b1', 't1'], curve: makeLineCurve('cv1', b1, t1) },
      { id: 'ev2', vertices: ['b2', 't2'], curve: makeLineCurve('cv2', b2, t2) },
      { id: 'ev3', vertices: ['b3', 't3'], curve: makeLineCurve('cv3', b3, t3) },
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
                id: 'f_bot',
                surface: makePlanarQuadSurface('s_bot', b0, b3, b2, b1),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eb3', sense: 'reversed' },
                  { edge: 'eb2', sense: 'reversed' },
                  { edge: 'eb1', sense: 'reversed' },
                  { edge: 'eb0', sense: 'reversed' },
                ] }],
              },
              {
                id: 'f_top',
                surface: makePlanarQuadSurface('s_top', t0, t1, t2, t3),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'et0', sense: 'forward' },
                  { edge: 'et1', sense: 'forward' },
                  { edge: 'et2', sense: 'forward' },
                  { edge: 'et3', sense: 'forward' },
                ] }],
              },
              {
                id: 'f_south',
                surface: makePlanarQuadSurface('s_south', b0, b1, t1, t0),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eb0', sense: 'forward' },
                  { edge: 'ev1', sense: 'forward' },
                  { edge: 'et0', sense: 'reversed' },
                  { edge: 'ev0', sense: 'reversed' },
                ] }],
              },
              {
                id: 'f_east',
                surface: makePlanarQuadSurface('s_east', b1, b2, t2, t1),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eb1', sense: 'forward' },
                  { edge: 'ev2', sense: 'forward' },
                  { edge: 'et1', sense: 'reversed' },
                  { edge: 'ev1', sense: 'reversed' },
                ] }],
              },
              {
                id: 'f_north',
                surface: makePlanarQuadSurface('s_north', b2, b3, t3, t2),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eb2', sense: 'forward' },
                  { edge: 'ev3', sense: 'forward' },
                  { edge: 'et2', sense: 'reversed' },
                  { edge: 'ev2', sense: 'reversed' },
                ] }],
              },
              {
                id: 'f_west',
                surface: makePlanarQuadSurface('s_west', b3, b0, t0, t3),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eb3', sense: 'forward' },
                  { edge: 'ev0', sense: 'forward' },
                  { edge: 'et3', sense: 'reversed' },
                  { edge: 'ev3', sense: 'reversed' },
                ] }],
              },
            ],
          },
        ],
      },
    ],
  };
  return buildBrep(input);
}

function safeVolume(brep: Brep): number {
  try {
    const v = brepMassProperties(brep, 1).volume;
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

const conservativeBoundsCache = new WeakMap<Brep, LocalBounds | null>();

function conservativeWorldBounds(brep: Brep): LocalBounds | null {
  const cached = conservativeBoundsCache.get(brep);
  if (cached !== undefined) return cached;
  if (brep.vertices.length === 0 && brep.edges.length === 0 && brep.faces.length === 0) {
    conservativeBoundsCache.set(brep, null);
    return null;
  }
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minW = Infinity;
  let maxW = -Infinity;
  const expand = (pt: Point): void => {
    if (pt[0] < minU) minU = pt[0];
    if (pt[0] > maxU) maxU = pt[0];
    if (pt[1] < minV) minV = pt[1];
    if (pt[1] > maxV) maxV = pt[1];
    if (pt[2] < minW) minW = pt[2];
    if (pt[2] > maxW) maxW = pt[2];
  };
  for (const v of brep.vertices) {
    expand(v.point);
  }
  // Include rational NURBS control points (convex-hull property guarantees zero false negatives on curved B-Reps
  // without calling validating evaluateSurface / evaluateCurve).
  for (const edge of brep.edges) {
    if (edge.curve.degree > 1 || edge.curve.controlPoints.length > 2) {
      for (const cp of edge.curve.controlPoints) expand(cp);
    }
  }
  for (const face of brep.faces) {
    const surf = nurbsOf(face, 'mold aabb');
    if (surf.degreeU > 1 || surf.degreeV > 1 || brep.vertices.length === 0) {
      for (const row of surf.controlPoints) {
        for (const cp of row) expand(cp);
      }
    }
  }
  const result = Number.isFinite(minU) ? { minU, maxU, minV, maxV, minW, maxW } : null;
  conservativeBoundsCache.set(brep, result);
  return result;
}

function brepsAabbOverlap(a: Brep, b: Brep): boolean {
  const ba = conservativeWorldBounds(a);
  const bb = conservativeWorldBounds(b);
  if (!ba || !bb) return false;
  return !(
    ba.maxU <= bb.minU + 1e-6 || bb.maxU <= ba.minU + 1e-6 ||
    ba.maxV <= bb.minV + 1e-6 || bb.maxV <= ba.minV + 1e-6 ||
    ba.maxW <= bb.minW + 1e-6 || bb.maxW <= ba.minW + 1e-6
  );
}

type SubtractSolidResult =
  | { readonly kind: 'subtracted'; readonly brep: Brep; readonly volume: number }
  | { readonly kind: 'empty' }
  | { readonly kind: 'disjoint'; readonly brep: Brep };

function safeIntersectionVolume(a: Brep, b: Brep, id: string): number | null {
  try {
    const inter = booleanAnalytic(a, b, 'intersection', { id });
    if (!inter || inter.faces.length === 0) return 0;
    return safeVolume(inter);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/empty|disjoint|do not overlap|no intersection/i.test(msg)) return 0;
    return null;
  }
}

function subtractSolidIfOverlapping(
  target: Brep,
  tool: Brep,
  id: string,
  verifyStrict = true,
): SubtractSolidResult {
  if (!brepsAabbOverlap(target, tool)) return { kind: 'disjoint', brep: target };
  let cachedTargetVol: number | null = null;
  const getTargetVol = (): number => {
    if (cachedTargetVol === null) cachedTargetVol = safeVolume(target);
    return cachedTargetVol;
  };
  try {
    const diff = booleanAnalytic(target, tool, 'difference', { id });
    if (diff.faces.length === 0) {
      return { kind: 'empty' };
    }
    const diffVol = safeVolume(diff);
    if (diffVol <= 1e-6) {
      return { kind: 'empty' };
    }
    if (!verifyStrict || checkBrep(diff, { strict: true }).valid) {
      return { kind: 'subtracted', brep: diff, volume: diffVol };
    }
    const interVol = safeIntersectionVolume(target, tool, `${id}_inter_check`);
    if (interVol !== null && interVol <= 1e-6) {
      return { kind: 'disjoint', brep: target };
    }
    const targetVol = getTargetVol();
    if (interVol !== null && targetVol > 0 && interVol >= targetVol - 1e-4) {
      return { kind: 'empty' };
    }
    failMoldBoolean(`difference "${id}" produced an invalid B-Rep on overlapping solids`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('[MOLD_BOOLEAN_FAILED]')) throw err;
    const interVol = safeIntersectionVolume(target, tool, `${id}_inter_fallback`);
    if (interVol !== null && interVol <= 1e-6) {
      return { kind: 'disjoint', brep: target };
    }
    const targetVol = getTargetVol();
    if (interVol !== null && targetVol > 0 && interVol >= targetVol - 1e-4) {
      return { kind: 'empty' };
    }
    if (/empty\s+difference|completely\s+inside|subsumed/i.test(msg)) {
      return { kind: 'empty' };
    }
    if (/disjoint|do\s+not\s+overlap|no\s+intersection/i.test(msg)) {
      return { kind: 'disjoint', brep: target };
    }
    failMoldBoolean(`difference "${id}" failed on overlapping solids: ${msg}`);
  }
}

function boundsContainedIn(inner: LocalBounds, outer: LocalBounds, tol = 1e-5): boolean {
  return (
    inner.minU >= outer.minU - tol && inner.maxU <= outer.maxU + tol
    && inner.minV >= outer.minV - tol && inner.maxV <= outer.maxV + tol
    && inner.minW >= outer.minW - tol && inner.maxW <= outer.maxW + tol
  );
}

function boxVerticesInsideFrameBounds(
  box: Brep,
  frame: OrthoFrame,
  minU: number,
  maxU: number,
  minV: number,
  maxV: number,
  minW: number,
  maxW: number,
  tol = 1e-6,
): boolean {
  if (box.vertices.length === 0) return false;
  for (const v of box.vertices) {
    const lp = toLocal(v.point, frame);
    if (
      lp[0] < minU - tol || lp[0] > maxU + tol
      || lp[1] < minV - tol || lp[1] > maxV + tol
      || lp[2] < minW - tol || lp[2] > maxW + tol
    ) {
      return false;
    }
  }
  return true;
}

function intersectSolidWithBlock(
  target: Brep,
  block: Brep,
  id: string,
  verifyStrict = true,
): Brep | null {
  if (!brepsAabbOverlap(target, block)) return null;
  try {
    const inter = booleanAnalytic(target, block, 'intersection', { id });
    if (inter.faces.length === 0 || safeVolume(inter) <= 1e-6) {
      return null;
    }
    if (!verifyStrict || checkBrep(inter, { strict: true }).valid) {
      return inter;
    }
  } catch {
    // Fall through to containment check below
  }
  const bTarget = conservativeWorldBounds(target);
  const bBlock = conservativeWorldBounds(block);
  if (bTarget && bBlock && boundsContainedIn(bTarget, bBlock)) {
    return target;
  }
  return null;
}

function computeFaceSetBoundsInFrame(
  part: Brep,
  faceIdSet: ReadonlySet<string>,
  frame: OrthoFrame,
): LocalBounds | null {
  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  let minW = Infinity, maxW = -Infinity;
  const loopById = new Map(part.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(part.coedges.map((ce) => [ce.id, ce]));
  const edgeById = new Map(part.edges.map((e) => [e.id, e]));
  const vertexById = new Map(part.vertices.map((v) => [v.id, v]));

  const include = (pt: Point): void => {
    const lp = toLocal(pt, frame);
    if (lp[0] < minU) minU = lp[0]; if (lp[0] > maxU) maxU = lp[0];
    if (lp[1] < minV) minV = lp[1]; if (lp[1] > maxV) maxV = lp[1];
    if (lp[2] < minW) minW = lp[2]; if (lp[2] > maxW) maxW = lp[2];
  };

  for (const face of part.faces) {
    if (!faceIdSet.has(face.id)) continue;
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const ce = coedgeById.get(cid);
        if (!ce) continue;
        const edge = edgeById.get(ce.edge);
        if (!edge) continue;
        const v0 = vertexById.get(edge.vertices[0]);
        const v1 = vertexById.get(edge.vertices[1]);
        if (v0) include(v0.point);
        if (v1) include(v1.point);
        if (edge.curve.degree > 1) {
          for (const pt of sampleEdgeCurve(edge.curve, true, 8)) include(pt);
        }
      }
    }
  }
  if (!Number.isFinite(minU)) return null;
  return { minU, maxU, minV, maxV, minW, maxW };
}

function buildSubBrepFromFaceGroups(
  source: Brep,
  shellFaceGroups: readonly (readonly Brep['faces'][number][])[],
  id: string,
): Brep {
  const loopById = new Map(source.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(source.coedges.map((ce) => [ce.id, ce]));
  const edgeById = new Map(source.edges.map((e) => [e.id, e]));
  const vertexById = new Map(source.vertices.map((v) => [v.id, v]));

  const usedVertexIds = new Set<string>();
  const usedEdgeIds = new Set<string>();
  for (const group of shellFaceGroups) {
    for (const face of group) {
      for (const lid of face.loops) {
        const loop = loopById.get(lid);
        if (!loop) continue;
        for (const cid of loop.coedges) {
          const ce = coedgeById.get(cid);
          if (!ce) continue;
          usedEdgeIds.add(ce.edge);
          const edge = edgeById.get(ce.edge);
          if (edge) {
            usedVertexIds.add(edge.vertices[0]);
            usedVertexIds.add(edge.vertices[1]);
          }
        }
      }
    }
  }

  const vertices: Array<BrepBuildInput['vertices'][number]> = [];
  for (const vid of usedVertexIds) {
    const v = vertexById.get(vid);
    if (!v) continue;
    vertices.push({
      id: v.id,
      point: [v.point[0], v.point[1], v.point[2]],
      ...(v.tolerance !== undefined ? { tolerance: v.tolerance } : {}),
    });
  }

  const edges: Array<BrepBuildInput['edges'][number]> = [];
  for (const eid of usedEdgeIds) {
    const e = edgeById.get(eid);
    if (!e) continue;
    edges.push({
      id: e.id,
      vertices: [e.vertices[0], e.vertices[1]],
      curve: cloneCurveWithId(e.curve, e.curve.id),
      ...(e.tolerance !== undefined ? { tolerance: e.tolerance } : {}),
    });
  }

  const shells: Array<BrepBuildInput['bodies'][number]['shells'][number]> = shellFaceGroups.map(
    (group, sIdx) => ({
      id: `${id}_shell_${sIdx}`,
      closed: true,
      faces: group.map((face) => ({
        id: face.id,
        surface: cloneSurfaceWithId(nurbsOf(face, 'mold lump surface'), face.surface.id),
        sense: face.sense,
        ...(face.analytic !== undefined ? { analytic: face.analytic } : {}),
        loops: face.loops
          .map((lid) => loopById.get(lid))
          .filter((l): l is Brep['loops'][number] => Boolean(l))
          .map((loop) => ({
            kind: loop.kind,
            uses: loop.coedges
              .map((cid) => coedgeById.get(cid))
              .filter((ce): ce is Brep['coedges'][number] => Boolean(ce))
              .map((ce) => ({
                edge: ce.edge,
                sense: ce.sense,
                ...(ce.pcurve ? { pcurve: cloneCurveWithId(ce.pcurve, ce.pcurve.id) } : {}),
              })),
          })),
      })),
    }),
  );

  return buildBrep({
    source: { family: 'mold-solid', id },
    vertices,
    edges,
    bodies: [
      {
        id: `${id}_body`,
        kind: 'solid',
        shells,
      },
    ],
  });
}

/**
 * Partitions a potentially multi-lump solid B-Rep into individual connected solid B-Reps
 * via exact topological shared-edge adjacency (grouping any enclosed negative-volume void
 * shells with their enclosing outer shell).
 */
function splitBrepIntoConnectedSolids(brep: Brep, idPrefix: string): Brep[] {
  if (brep.faces.length === 0) return [];
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((ce) => [ce.id, ce]));
  const edgeToFaces = new Map<string, number[]>();

  for (let fi = 0; fi < brep.faces.length; fi++) {
    const face = brep.faces[fi];
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const ce = coedgeById.get(cid);
        if (!ce) continue;
        let list = edgeToFaces.get(ce.edge);
        if (!list) {
          list = [];
          edgeToFaces.set(ce.edge, list);
        }
        if (list[list.length - 1] !== fi) list.push(fi);
      }
    }
  }

  const visited = new Uint8Array(brep.faces.length);
  const components: Array<Brep['faces'][number][]> = [];
  for (let fi = 0; fi < brep.faces.length; fi++) {
    if (visited[fi]) continue;
    visited[fi] = 1;
    const queue = [fi];
    const group: Array<Brep['faces'][number]> = [];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      const face = brep.faces[cur];
      group.push(face);
      for (const lid of face.loops) {
        const loop = loopById.get(lid);
        if (!loop) continue;
        for (const cid of loop.coedges) {
          const ce = coedgeById.get(cid);
          if (!ce) continue;
          const neighbors = edgeToFaces.get(ce.edge);
          if (!neighbors) continue;
          for (const nb of neighbors) {
            if (!visited[nb]) {
              visited[nb] = 1;
              queue.push(nb);
            }
          }
        }
      }
    }
    components.push(group);
  }

  if (components.length <= 1) return [brep];

  interface CompEntry {
    readonly faces: readonly Brep['faces'][number][];
    readonly brep: Brep;
    readonly signedVolume: number;
    readonly bounds: LocalBounds | null;
  }
  const outers: CompEntry[] = [];
  const voids: CompEntry[] = [];

  for (let ci = 0; ci < components.length; ci++) {
    const sub = buildSubBrepFromFaceGroups(brep, [components[ci]], `${idPrefix}_comp_${ci}`);
    let signedVol = 0;
    try {
      signedVol = brepMassProperties(sub, 1).volume;
    } catch {
      signedVol = 0;
    }
    const entry: CompEntry = {
      faces: components[ci],
      brep: sub,
      signedVolume: signedVol,
      bounds: conservativeWorldBounds(sub),
    };
    if (signedVol >= -1e-6) {
      outers.push(entry);
    } else {
      voids.push(entry);
    }
  }

  if (outers.length === 0) return [brep];
  if (voids.length === 0) return outers.map((o) => o.brep);

  // Attach each negative-volume void shell to its smallest enclosing outer shell
  const attachedVoids: Array<Array<readonly Brep['faces'][number][]>> = outers.map(() => []);
  for (const v of voids) {
    let bestIdx = -1;
    let bestVol = Infinity;
    for (let oi = 0; oi < outers.length; oi++) {
      const o = outers[oi];
      if (v.bounds && o.bounds && boundsContainedIn(v.bounds, o.bounds, 1e-3)) {
        if (o.signedVolume < bestVol) {
          bestVol = o.signedVolume;
          bestIdx = oi;
        }
      }
    }
    if (bestIdx >= 0) {
      attachedVoids[bestIdx].push(v.faces);
    }
  }

  return outers.map((o, oi) =>
    attachedVoids[oi].length === 0
      ? o.brep
      : buildSubBrepFromFaceGroups(brep, [o.faces, ...attachedVoids[oi]], `${idPrefix}_lump_${oi}`),
  );
}

/**
 * Classifies a single connected solid lump of (moldBlock \ part \ sliders) as 'cavity' (+pull)
 * or 'core' (-pull) by ±pullDirection ray visibility against the part from interior lump samples.
 */
function classifyMoldLump(
  lump: Brep,
  rayMesh: RayMeshAccelerator | null,
  frame: OrthoFrame,
  partingW: number,
  fallbackHalf: 'cavity' | 'core',
): 'cavity' | 'core' {
  if (!rayMesh) return fallbackHalf;
  let tess;
  try {
    tess = tessellateBrep(lump);
  } catch {
    return fallbackHalf;
  }
  const { positions, indices } = tess;
  if (!indices || indices.length < 3) return fallbackHalf;

  const tris: Array<{ t: number; area: number; nx: number; ny: number; nz: number }> = [];
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t] * 3;
    const i1 = indices[t + 1] * 3;
    const i2 = indices[t + 2] * 3;
    const ux = positions[i1] - positions[i0];
    const uy = positions[i1 + 1] - positions[i0 + 1];
    const uz = positions[i1 + 2] - positions[i0 + 2];
    const vx = positions[i2] - positions[i0];
    const vy = positions[i2 + 1] - positions[i0 + 1];
    const vz = positions[i2 + 2] - positions[i0 + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const area2 = Math.hypot(nx, ny, nz);
    if (area2 > 1e-12) {
      tris.push({ t, area: 0.5 * area2, nx: nx / area2, ny: ny / area2, nz: nz / area2 });
    }
  }
  if (tris.length === 0) return fallbackHalf;
  tris.sort((a, b) => b.area - a.area);

  const up = frame.e3;
  const down = vScale(frame.e3, -1);
  let voteCavity = 0;
  let voteCore = 0;
  const maxSamples = Math.min(32, tris.length);

  for (let k = 0; k < maxSamples; k++) {
    const tri = tris[k];
    const i0 = indices[tri.t] * 3;
    const i1 = indices[tri.t + 1] * 3;
    const i2 = indices[tri.t + 2] * 3;
    const hair = Math.min(1e-3, Math.max(1e-5, 0.05 * Math.sqrt(tri.area)));
    const p: Point = [
      (positions[i0] + positions[i1] + positions[i2]) / 3 - hair * tri.nx,
      (positions[i0 + 1] + positions[i1 + 1] + positions[i2 + 1]) / 3 - hair * tri.ny,
      (positions[i0 + 2] + positions[i1 + 2] + positions[i2 + 2]) / 3 - hair * tri.nz,
    ];
    const over = isRayOccludedByPart(rayMesh, p, up, '', 1e-5);
    const under = isRayOccludedByPart(rayMesh, p, down, '', 1e-5);
    if (over && !under) {
      // Shadowed from +pull (cavity side), open to -pull (core side): male core protrusion!
      voteCore += tri.area;
    } else if (under && !over) {
      // Shadowed from -pull (core side), open to +pull (cavity side): cavity protrusion!
      voteCavity += tri.area;
    } else {
      const w = toLocal(p, frame)[2];
      if (w >= partingW) {
        voteCavity += tri.area;
      } else {
        voteCore += tri.area;
      }
    }
  }

  return voteCore > voteCavity ? 'core' : 'cavity';
}

function brepsAabbTouchOrOverlap(a: Brep, b: Brep, tol = 1e-3): boolean {
  const ba = conservativeWorldBounds(a);
  const bb = conservativeWorldBounds(b);
  if (!ba || !bb) return false;
  return !(
    ba.maxU < bb.minU - tol || bb.maxU < ba.minU - tol
    || ba.maxV < bb.minV - tol || bb.maxV < ba.minV - tol
    || ba.maxW < bb.minW - tol || bb.maxW < ba.minW - tol
  );
}

function combineDisjointSolids(solids: readonly Brep[], id: string): Brep {
  const vertices: Array<BrepBuildInput['vertices'][number]> = [];
  const edges: Array<BrepBuildInput['edges'][number]> = [];
  const shells: Array<BrepBuildInput['bodies'][number]['shells'][number]> = [];

  for (let si = 0; si < solids.length; si++) {
    const s = solids[si];
    const pfx = `p${si}_`;
    const loopById = new Map(s.loops.map((l) => [l.id, l]));
    const coedgeById = new Map(s.coedges.map((ce) => [ce.id, ce]));
    for (const v of s.vertices) {
      vertices.push({
        id: `${pfx}${v.id}`,
        point: [v.point[0], v.point[1], v.point[2]],
        ...(v.tolerance !== undefined ? { tolerance: v.tolerance } : {}),
      });
    }
    for (const e of s.edges) {
      edges.push({
        id: `${pfx}${e.id}`,
        vertices: [`${pfx}${e.vertices[0]}`, `${pfx}${e.vertices[1]}`],
        curve: cloneCurveWithId(e.curve, `${pfx}${e.curve.id}`),
        ...(e.tolerance !== undefined ? { tolerance: e.tolerance } : {}),
      });
    }
    for (const sh of s.shells) {
      const shFaceSet = new Set(sh.faces);
      shells.push({
        id: `${pfx}${sh.id}`,
        closed: sh.closed,
        faces: s.faces
          .filter((f) => shFaceSet.has(f.id))
          .map((face) => ({
            id: `${pfx}${face.id}`,
            surface: cloneSurfaceWithId(nurbsOf(face, 'mold union surface'), `${pfx}${face.surface.id}`),
            sense: face.sense,
            ...(face.analytic !== undefined ? { analytic: face.analytic } : {}),
            loops: face.loops
              .map((lid) => loopById.get(lid))
              .filter((l): l is Brep['loops'][number] => Boolean(l))
              .map((loop) => ({
                kind: loop.kind,
                uses: loop.coedges
                  .map((cid) => coedgeById.get(cid))
                  .filter((ce): ce is Brep['coedges'][number] => Boolean(ce))
                  .map((ce) => ({
                    edge: `${pfx}${ce.edge}`,
                    sense: ce.sense,
                    ...(ce.pcurve ? { pcurve: cloneCurveWithId(ce.pcurve, `${pfx}${ce.pcurve.id}`) } : {}),
                  })),
              })),
          })),
      });
    }
  }

  return buildBrep({
    source: { family: 'mold-solid', id },
    vertices,
    edges,
    bodies: [{ id: `${id}_body`, kind: 'solid', shells }],
  });
}

function unionMoldLumps(lumps: readonly Brep[], idPrefix: string): Brep {
  if (lumps.length === 1) return lumps[0];
  const sorted = [...lumps].sort((a, b) => safeVolume(b) - safeVolume(a));
  let acc = sorted[0];
  const remaining = sorted.slice(1);
  const disjoint: Brep[] = [];
  let mergeIdx = 0;

  while (remaining.length > 0) {
    let mergedAny = false;
    for (let i = 0; i < remaining.length; i++) {
      if (!brepsAabbTouchOrOverlap(acc, remaining[i], 1e-3)) continue;
      try {
        const merged = booleanAnalytic(acc, remaining[i], 'union', { id: `${idPrefix}_u${mergeIdx++}` });
        if (merged.faces.length > 0 && checkBrep(merged, { strict: true }).valid) {
          acc = merged;
          remaining.splice(i, 1);
          mergedAny = true;
          break;
        }
      } catch {
        // Try other touching lumps before falling back to disjoint shell combination
      }
    }
    if (!mergedAny) {
      disjoint.push(...remaining);
      break;
    }
  }

  return disjoint.length === 0 ? acc : combineDisjointSolids([acc, ...disjoint], `${idPrefix}_multi`);
}

function extractInteriorShutOffHeights(
  shutOffs: readonly MoldShutOffPatch[],
  frame: OrthoFrame,
  bounds: LocalBounds,
  partingW: number,
): number[] {
  const heights: number[] = [];
  const tol = 1e-3;
  for (const so of shutOffs) {
    if (so.sheet.vertices.length === 0) continue;
    let minW = Infinity;
    let maxW = -Infinity;
    let sumW = 0;
    for (const v of so.sheet.vertices) {
      const w = toLocal(v.point, frame)[2];
      if (w < minW) minW = w;
      if (w > maxW) maxW = w;
      sumW += w;
    }
    if (maxW - minW > 1e-2) continue;

    // Verify planar pull-facing shut-off normal from bilinear quad corners (avoids C0 interior knots on curved hosts)
    const surf = so.surface;
    if (surf.degreeU !== 1 || surf.degreeV !== 1 || surf.controlPoints.length < 2 || surf.controlPoints[0].length < 2) {
      continue;
    }
    const p00 = surf.controlPoints[0][0];
    const p01 = surf.controlPoints[0][surf.controlPoints[0].length - 1];
    const p10 = surf.controlPoints[surf.controlPoints.length - 1][0];
    const n = vNorm(vCross(vSub(p10, p00), vSub(p01, p00)));
    if (Math.abs(vDot(n, frame.e3)) < 0.7) continue;

    const avgW = sumW / so.sheet.vertices.length;
    // Keep strictly interior pull-facing shut-off planes (e.g. inner ceiling/floor of a shelled housing)
    if (avgW <= bounds.minW + tol || avgW >= bounds.maxW - tol) continue;
    if (Math.abs(avgW - partingW) <= tol) continue;
    if (!heights.some((h) => Math.abs(h - avgW) <= tol)) {
      heights.push(avgW);
    }
  }
  heights.sort((a, b) => a - b);
  return heights;
}

interface UndercutFaceStat {
  readonly faceId: string;
  readonly analyticAxis: Point | null;
  readonly meanNormal: Point;
  readonly meanNormalLen: number;
  readonly normal: Point;
  readonly centroid: Point;
  readonly sampleNormals: readonly Point[];
  readonly samplePoints: readonly Point[];
}

function inferOrthogonalSideCoreDirections(
  part: Brep,
  frame: OrthoFrame,
  undercutFaceStats: readonly UndercutFaceStat[],
  rayMesh: RayMeshAccelerator | null,
  sinMinDraft: number,
): Point[] {
  if (undercutFaceStats.length === 0) return [];
  const candidates: Point[] = [
    frame.e1,
    vScale(frame.e1, -1),
    frame.e2,
    vScale(frame.e2, -1),
  ];
  const addCandidate = (raw: Point): void => {
    const proj = vSub(raw, vScale(frame.e3, vDot(raw, frame.e3)));
    const len = vLen(proj);
    if (len <= 0.2) return;
    const dir = vScale(proj, 1 / len);
    if (!candidates.some((c) => vDot(c, dir) > 0.965)) {
      candidates.push(dir);
    }
  };
  for (const st of undercutFaceStats) {
    if (st.analyticAxis) {
      addCandidate(st.analyticAxis);
      addCandidate(vScale(st.analyticAxis, -1));
    }
    if (st.meanNormalLen > 0.05) {
      addCandidate(st.normal);
    }
  }

  const candFrames = candidates.map((d) => buildPullFrame(d));
  const candBounds = candFrames.map((sf) => computeLocalBounds(part, sf));
  const chosenIndices = new Set<number>();

  for (const st of undercutFaceStats) {
    let bestIdx = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const sf = candFrames[i];
      const sb = candBounds[i];
      const midW = 0.5 * (sb.minW + sb.maxW);
      const spanW = Math.max(1e-6, sb.maxW - sb.minW);
      let maxAbsDot = 0;
      let maxSampleW = -Infinity;
      let unoccluded = 0;
      const nSamples = st.samplePoints.length;
      for (let k = 0; k < nSamples; k++) {
        const sn = st.sampleNormals[k];
        const sp = st.samplePoints[k];
        const d = Math.abs(vDot(sn, sf.e3));
        if (d > maxAbsDot) maxAbsDot = d;
        const w = toLocal(sp, sf)[2];
        if (w > maxSampleW) maxSampleW = w;
        if (rayMesh) {
          const origin: Point = [
            sp[0] + sn[0] * 1e-3,
            sp[1] + sn[1] * 1e-3,
            sp[2] + sn[2] * 1e-3,
          ];
          if (!isRayOccludedByPart(rayMesh, origin, sf.e3, st.faceId, 1e-3)) {
            unoccluded++;
          }
        }
      }
      const dotSide = vDot(st.normal, sf.e3);
      const isFullBore = st.meanNormalLen < 0.05 && maxAbsDot <= 0.25;
      if (!isFullBore && dotSide < -sinMinDraft) continue;
      const visFrac = rayMesh && nSamples > 0 ? unoccluded / nSamples : 1;
      if (rayMesh && visFrac <= 0.5) continue;
      const faceW = toLocal(st.centroid, sf)[2];
      const extFrac = (maxSampleW - midW) / (0.5 * spanW);
      const centFrac = (faceW - midW) / (0.5 * spanW);
      const alignedBonus = isFullBore || maxAbsDot <= 0.25 ? 0.5 : Math.max(0, dotSide);
      const score = visFrac * 4.0 + alignedBonus + 0.5 * extFrac + 0.25 * centFrac;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      chosenIndices.add(bestIdx);
    }
  }

  return [...chosenIndices].sort((a, b) => a - b).map((idx) => candidates[idx]);
}

/**
 * Executes an exact B-Rep Mold Core / Cavity / Side-Core tooling split:
 * 1. Classifies faces via ray-visibility occlusion along `±pullDirection`.
 * 2. Extracts the 3D parting-line silhouette chain (with curved edge sampling).
 * 3. Synthesizes exact-boundary hole shut-off surfaces and a radiated/ruled parting surface.
 * 4. Subtracts the real `options.part` B-Rep and non-interfering `sideCoreSolids` via exact
 *    analytic Boolean differences, returning strict-valid Core, Cavity & Side-Core B-Reps and
 *    exact measured B-Rep volumes.
 */
export function buildMoldToolingSplit(options: MoldToolingSplitOptions): MoldToolingSplitResult {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    failInvalid('buildMoldToolingSplit requires an options object with a valid part B-Rep');
  }
  assertMoldBrepPart(options.part, 'buildMoldToolingSplit');
  if (options.id !== undefined && typeof options.id !== 'string') {
    failInvalid('buildMoldToolingSplit id must be a string');
  }
  if (options.partingMode !== undefined && options.partingMode !== 'radiated' && options.partingMode !== 'ruled') {
    failInvalid(`partingMode must be 'radiated' or 'ruled' (got ${fmtMoldVal(options.partingMode)})`);
  }
  if (options.sideCoreDirections !== undefined) {
    if (!Array.isArray(options.sideCoreDirections)) {
      failInvalid('sideCoreDirections must be an array of 3D vectors');
    }
    for (const dir of options.sideCoreDirections) {
      if (
        !Array.isArray(dir)
        || dir.length !== 3
        || !Number.isFinite(dir[0])
        || !Number.isFinite(dir[1])
        || !Number.isFinite(dir[2])
        || Math.hypot(dir[0], dir[1], dir[2]) <= 1e-12
      ) {
        failInvalid('sideCoreDirections entries must be finite non-zero 3D vectors');
      }
    }
  }
  const id = options.id ?? 'mold_split';
  const pullDirection = options.pullDirection ?? [0, 0, 1];
  const minDraftAngleDeg = options.minDraftAngleDeg ?? 1.5;
  const padXY = options.moldBlockPaddingMM ?? 20;
  const padZ = options.moldBlockMarginZMM ?? 15;
  const partingMode = options.partingMode ?? 'radiated';
  if (!Number.isFinite(padXY) || padXY <= 0) failInvalid('moldBlockPaddingMM must be positive');
  if (!Number.isFinite(padZ) || padZ <= 0) failInvalid('moldBlockMarginZMM must be positive');
  if (options.partingZOverride !== undefined && !Number.isFinite(options.partingZOverride)) {
    failInvalid(`partingZOverride must be a finite number (got ${fmtMoldVal(options.partingZOverride)})`);
  }
  if (!Number.isFinite(minDraftAngleDeg) || minDraftAngleDeg < 0 || minDraftAngleDeg >= 89) {
    failInvalid('minDraftAngleDeg must be in [0, 89)');
  }

  const frame = buildPullFrame(pullDirection);
  const rayMesh = buildRayMeshAccelerator(options.part);
  const bounds = computeLocalBounds(options.part, frame);
  const faceClassifications = classifyMoldFacesInternal(options.part, frame, minDraftAngleDeg, rayMesh);

  const warnings: string[] = [];
  let effectivePartingZOverride = options.partingZOverride;
  let partingZClamped = false;
  if (effectivePartingZOverride !== undefined) {
    const clamped = Math.max(bounds.minW, Math.min(bounds.maxW, effectivePartingZOverride));
    if (Math.abs(clamped - effectivePartingZOverride) > 1e-9) {
      partingZClamped = true;
      warnings.push(
        `[PARTING_Z_CLAMPED] partingZOverride (${effectivePartingZOverride} mm) is outside part pull bounds [${bounds.minW}, ${bounds.maxW}] mm and was clamped to ${clamped} mm`,
      );
      effectivePartingZOverride = clamped;
    }
  }

  const psRes = buildMoldPartingAndShutOffsInternal(
    options.part,
    frame,
    padXY,
    partingMode,
    effectivePartingZOverride,
    minDraftAngleDeg,
    faceClassifications,
    bounds,
  );
  const partingW = Math.max(bounds.minW, Math.min(bounds.maxW, psRes.partingLine.partingZ));

  const outMinU = bounds.minU - padXY;
  const outMaxU = bounds.maxU + padXY;
  const outMinV = bounds.minV - padXY;
  const outMaxV = bounds.maxV + padXY;
  const outMinW = bounds.minW - padZ;
  const outMaxW = bounds.maxW + padZ;

  const partIsSolid = options.part.bodies.some((b) => b.kind === 'solid') && safeVolume(options.part) > 1e-6;

  // Build full solid mold block and upper/lower blanks
  const fullBlockSolid = buildBoxBrepInFrame(
    `${id}_mold_block`,
    frame,
    outMinU, outMaxU, outMinV, outMaxV, outMinW, outMaxW,
  );
  const cavityBlank = buildBoxBrepInFrame(
    `${id}_cavity_blank`,
    frame,
    outMinU, outMaxU, outMinV, outMaxV, partingW, outMaxW,
  );
  const coreBlank = buildBoxBrepInFrame(
    `${id}_core_blank`,
    frame,
    outMinU, outMaxU, outMinV, outMaxV, outMinW, partingW,
  );

  // Compute exact part pocket volume in each half BEFORE slider subtraction so cavityPocket + corePocket === V(part)
  const blockArea = (outMaxU - outMinU) * (outMaxV - outMinV);
  const moldBlockTotal = blockArea * (outMaxW - outMinW);
  const cavityBlankVol = blockArea * (outMaxW - partingW);
  const coreBlankVol = blockArea * (partingW - outMinW);

  let cavitySolid = cavityBlank;
  let coreSolid = coreBlank;
  let cavityVol = cavityBlankVol;
  let coreVol = coreBlankVol;
  let cavityPocket = 0;
  let corePocket = 0;

  // Build optional side-core slider solids strictly inside the mold block, subtracting `options.part`
  // AND subtracting each slider from cavitySolid & coreSolid so interference is strictly 0.
  const undercutFaceIdSet = new Set(
    faceClassifications
      .filter((fc) => fc.category === 'undercut')
      .map((fc) => fc.faceId),
  );
  const undercutFaceStats: UndercutFaceStat[] = [];
  for (const face of options.part.faces) {
    if (!undercutFaceIdSet.has(face.id)) continue;
    const samples = collectFaceSamples(face, rayMesh);
    if (samples.length === 0) continue;
    let nx = 0, ny = 0, nz = 0;
    let cx = 0, cy = 0, cz = 0;
    for (const s of samples) {
      nx += s.normal[0]; ny += s.normal[1]; nz += s.normal[2];
      cx += s.point[0]; cy += s.point[1]; cz += s.point[2];
    }
    const meanNormal: Point = [nx / samples.length, ny / samples.length, nz / samples.length];
    const meanNormalLen = vLen(meanNormal);
    const analyticAxis: Point | null =
      face.analytic && ('axis' in face.analytic) && Array.isArray(face.analytic.axis)
        ? [face.analytic.axis[0], face.analytic.axis[1], face.analytic.axis[2]]
        : null;
    undercutFaceStats.push({
      faceId: face.id,
      analyticAxis,
      meanNormal,
      meanNormalLen,
      normal: meanNormalLen > 1e-6 ? vNorm(meanNormal) : ([0, 0, 0] as Point),
      centroid: [cx / samples.length, cy / samples.length, cz / samples.length],
      sampleNormals: samples.map((s) => s.normal),
      samplePoints: samples.map((s) => s.point),
    });
  }

  const sinMinDraft = Math.sin((minDraftAngleDeg * Math.PI) / 180);
  const sideCoreSolids: MoldSideCoreSolid[] = [];
  interface ActiveSliderEntry {
    readonly index: number;
    readonly id: string;
    readonly envelope: Brep;
    readonly volumeMM3: number;
    readonly inCavityOnly: boolean;
    readonly inCoreOnly: boolean;
  }
  const activeSliders: ActiveSliderEntry[] = [];
  let autoInferredSideCoreDirections: Point[] = [];
  const explicitSideDirs = options.sideCoreDirections ?? [];
  const sideDirs = explicitSideDirs.length > 0
    ? explicitSideDirs
    : (autoInferredSideCoreDirections = inferOrthogonalSideCoreDirections(
        options.part,
        frame,
        undercutFaceStats,
        rayMesh,
        sinMinDraft,
      ));
  const minSliderSpan = Math.max(0.5, Math.min(2, padXY * 0.25));

  const sideFrames = sideDirs.map((dir) => buildPullFrame(dir));
  const sideBoundsList = sideFrames.map((sf) => computeLocalBounds(options.part, sf));
  const blockInSideList = sideFrames.map((sf) => computeLocalBounds(fullBlockSolid, sf));

  // Group near-identical sideCoreDirections (e.g. duplicate [+1,0,0] in #3943) so duplicate directions
  // share the same undercut assignment and subsumed duplicates skip cleanly instead of creating fallback blocks.
  const dirGroupOf: number[] = sideFrames.map((_, idx) => {
    for (let j = 0; j < idx; j++) {
      if (vDot(sideFrames[j].e3, sideFrames[idx].e3) > 0.999) return j;
    }
    return idx;
  });
  const distinctDirCount = new Set(dirGroupOf).size;

  // For multi-directional side-cores (#4397), exclusively assign each undercut face to the single
  // distinct slider direction along whose +e3 pull axis the face is unoccluded (prevents orthogonal bore mis-capture / die-lock).
  const exclusiveFaceAssignment = new Map<string, number>();
  if (distinctDirCount > 1) {
    for (const st of undercutFaceStats) {
      let bestSliderGroup = -1;
      let bestScore = -Infinity;
      for (let i = 0; i < sideDirs.length; i++) {
        if (dirGroupOf[i] !== i) continue;
        const sideFrame = sideFrames[i];
        const sBounds = sideBoundsList[i];
        const midSideW = 0.5 * (sBounds.minW + sBounds.maxW);
        const spanW = Math.max(1e-6, sBounds.maxW - sBounds.minW);

        let maxAbsDot = 0;
        let maxSampleW = -Infinity;
        let unoccluded = 0;
        const nSamples = st.samplePoints.length;
        for (let k = 0; k < nSamples; k++) {
          const sn = st.sampleNormals[k];
          const sp = st.samplePoints[k];
          const d = Math.abs(vDot(sn, sideFrame.e3));
          if (d > maxAbsDot) maxAbsDot = d;
          const w = toLocal(sp, sideFrame)[2];
          if (w > maxSampleW) maxSampleW = w;
          if (rayMesh) {
            const origin: Point = [
              sp[0] + sn[0] * 1e-3,
              sp[1] + sn[1] * 1e-3,
              sp[2] + sn[2] * 1e-3,
            ];
            if (!isRayOccludedByPart(rayMesh, origin, sideFrame.e3, st.faceId, 1e-3)) {
              unoccluded++;
            }
          }
        }
        const dotSide = vDot(st.normal, sideFrame.e3);
        const isFullBore = st.meanNormalLen < 0.05 && maxAbsDot <= 0.25;
        if (!isFullBore && dotSide < -sinMinDraft) continue;
        const visFrac = rayMesh && nSamples > 0 ? unoccluded / nSamples : 1;
        // Reject sliders whose pull direction is completely blocked by solid part material
        if (rayMesh && visFrac <= 0) continue;
        const faceW = toLocal(st.centroid, sideFrame)[2];
        const extFrac = (maxSampleW - midSideW) / (0.5 * spanW);
        const centFrac = (faceW - midSideW) / (0.5 * spanW);
        const alignedBonus = isFullBore || maxAbsDot <= 0.25 ? 0.5 : Math.max(0, dotSide);
        const score = visFrac * 4.0 + alignedBonus + 0.5 * extFrac + 0.25 * centFrac;
        if (score > bestScore) {
          bestScore = score;
          bestSliderGroup = i;
        }
      }
      if (bestSliderGroup >= 0) {
        exclusiveFaceAssignment.set(st.faceId, bestSliderGroup);
      }
    }
  }

  for (let i = 0; i < sideDirs.length; i++) {
    const sideFrame = sideFrames[i];
    const sBounds = sideBoundsList[i];
    const blockInSide = blockInSideList[i];
    const midSideW = 0.5 * (sBounds.minW + sBounds.maxW);

    const sliderUndercutFaceIds = distinctDirCount > 1
      ? undercutFaceStats
          .filter((st) => exclusiveFaceAssignment.get(st.faceId) === dirGroupOf[i])
          .map((st) => st.faceId)
      : undercutFaceStats
          .filter((st) => {
            // Compute max |n · e3| and W-extent along slider axis to handle both full 360° bores
            // (near-zero mean normal) and split half-cylinder bores whose wall normals are orthogonal to e3 (#4355).
            let maxAbsDot = 0;
            let maxSampleW = -Infinity;
            for (let k = 0; k < st.sampleNormals.length; k++) {
              const d = Math.abs(vDot(st.sampleNormals[k], sideFrame.e3));
              if (d > maxAbsDot) maxAbsDot = d;
              const w = toLocal(st.samplePoints[k], sideFrame)[2];
              if (w > maxSampleW) maxSampleW = w;
            }
            if (st.meanNormalLen < 0.05 && maxAbsDot <= 0.25) {
              return true;
            }
            const dotSide = vDot(st.normal, sideFrame.e3);
            if (dotSide < -sinMinDraft) return false;
            if (dotSide > sinMinDraft) return true;
            const faceW = toLocal(st.centroid, sideFrame)[2];
            return (
              faceW > midSideW + 1e-6
              || (maxAbsDot <= 0.25 && maxSampleW > midSideW + 1e-6)
              || faceW >= midSideW - 1e-6
            );
          })
          .map((st) => st.faceId);

    const ucBounds = sliderUndercutFaceIds.length > 0
      ? computeFaceSetBoundsInFrame(options.part, new Set(sliderUndercutFaceIds), sideFrame)
      : null;

    const marginU = Math.min(1e-3, Math.max(0, (blockInSide.maxU - blockInSide.minU) * 0.05));
    const marginV = Math.min(1e-3, Math.max(0, (blockInSide.maxV - blockInSide.minV) * 0.05));
    let scMinU: number, scMaxU: number, scMinV: number, scMaxV: number, scMinW: number, scMaxW: number;
    if (ucBounds && (ucBounds.maxU - ucBounds.minU) > 1e-3 && (ucBounds.maxV - ucBounds.minV) > 1e-3) {
      scMinU = Math.max(blockInSide.minU + marginU, ucBounds.minU);
      scMaxU = Math.min(blockInSide.maxU - marginU, ucBounds.maxU);
      scMinV = Math.max(blockInSide.minV + marginV, ucBounds.minV);
      scMaxV = Math.min(blockInSide.maxV - marginV, ucBounds.maxV);
      scMinW = ucBounds.minW;
      scMaxW = Math.max(ucBounds.maxW + minSliderSpan, blockInSide.maxW);
    } else {
      const spanU = sBounds.maxU - sBounds.minU;
      const spanV = sBounds.maxV - sBounds.minV;
      const midU = 0.5 * (sBounds.minU + sBounds.maxU);
      const midV = 0.5 * (sBounds.minV + sBounds.maxV);
      const halfU = spanU > 1e-3 ? 0.3 * spanU : 0.5 * minSliderSpan;
      const halfV = spanV > 1e-3 ? 0.3 * spanV : 0.5 * minSliderSpan;
      scMinU = Math.max(blockInSide.minU + marginU, midU - halfU);
      scMaxU = Math.min(blockInSide.maxU - marginU, midU + halfU);
      scMinV = Math.max(blockInSide.minV + marginV, midV - halfV);
      scMaxV = Math.min(blockInSide.maxV - marginV, midV + halfV);
      const land = Math.min(1.0, Math.max(0.25, padXY * 0.1));
      scMinW = sBounds.maxW + (blockInSide.maxW - sBounds.maxW > land + minSliderSpan ? land : 0);
      scMaxW = Math.min(sBounds.maxW + padXY, blockInSide.maxW);
      if (scMaxW - scMinW <= 1e-3) {
        scMinW = sBounds.maxW;
        scMaxW = Math.min(blockInSide.maxW, scMinW + minSliderSpan);
      }
    }

    const minSliderExtent = 1e-4;
    if (
      !Number.isFinite(scMinU) || !Number.isFinite(scMaxU) || scMaxU - scMinU <= minSliderExtent
      || !Number.isFinite(scMinV) || !Number.isFinite(scMaxV) || scMaxV - scMinV <= minSliderExtent
      || !Number.isFinite(scMinW) || !Number.isFinite(scMaxW) || scMaxW - scMinW <= minSliderExtent
    ) {
      continue;
    }

    const scId = `${id}_side_core_${i}`;
    let sliderEnvelope: Brep = buildBoxBrepInFrame(scId, sideFrame, scMinU, scMaxU, scMinV, scMaxV, scMinW, scMaxW);

    // Clip strictly inside mold block (skip analytic intersection when convex box already lies inside fullBlockSolid)
    if (
      partIsSolid
      && !boxVerticesInsideFrameBounds(sliderEnvelope, frame, outMinU, outMaxU, outMinV, outMaxV, outMinW, outMaxW)
    ) {
      const clipped = intersectSolidWithBlock(sliderEnvelope, fullBlockSolid, `${scId}_clipped`, false);
      if (!clipped) continue;
      sliderEnvelope = clipped;
    }

    // Subtract earlier planar slider envelopes before imprinting `options.part`:
    // (E_i \ P) \ (E_j \ P) = (E_i \ E_j) \ P, avoiding coincident curved-surface Booleans (#5100).
    let subsumedByPrev = false;
    for (const prev of activeSliders) {
      const disj = subtractSolidIfOverlapping(sliderEnvelope, prev.envelope, `${scId}_disjoint`, false);
      if (disj.kind === 'empty') {
        subsumedByPrev = true;
        break;
      }
      sliderEnvelope = disj.brep;
    }
    if (subsumedByPrev) continue;

    // Imprint `options.part` onto the planar slider envelope to obtain the final slider solid
    let solid: Brep = sliderEnvelope;
    let volumeMM3: number;
    if (partIsSolid) {
      const trimmed = subtractSolidIfOverlapping(sliderEnvelope, options.part, `${scId}_trimmed`, false);
      if (trimmed.kind === 'empty') continue;
      solid = trimmed.brep;
      volumeMM3 = trimmed.kind === 'subtracted' ? trimmed.volume : safeVolume(solid);
    } else {
      volumeMM3 = safeVolume(solid);
    }
    if (volumeMM3 <= 1e-6) continue;

    let envMinW = Infinity;
    let envMaxW = -Infinity;
    for (const v of sliderEnvelope.vertices) {
      const w = toLocal(v.point, frame)[2];
      if (w < envMinW) envMinW = w;
      if (w > envMaxW) envMaxW = w;
    }
    const inCavityOnly = envMinW >= partingW - 1e-6;
    const inCoreOnly = envMaxW <= partingW + 1e-6;

    activeSliders.push({
      index: i,
      id: scId,
      envelope: sliderEnvelope,
      volumeMM3,
      inCavityOnly,
      inCoreOnly,
    });
    sideCoreSolids.push({
      id: scId,
      direction: sideFrame.e3,
      solid,
      volumeMM3,
      undercutFaceIds: sliderUndercutFaceIds,
    });
  }

  if (partIsSolid) {
    const shutOffCutWs = extractInteriorShutOffHeights(psRes.shutOffs, frame, bounds, partingW);
    const cavLevels = [
      partingW,
      ...shutOffCutWs.filter((w) => w > partingW + 1e-3 && w < outMaxW - 1e-3),
      outMaxW,
    ];
    const coreLevels = [
      outMinW,
      ...shutOffCutWs.filter((w) => w > outMinW + 1e-3 && w < partingW - 1e-3),
      partingW,
    ];

    const allSlidersSingleHalf = activeSliders.every((s) => s.inCavityOnly || s.inCoreOnly);
    const cavityLumps: Brep[] = [];
    const coreLumps: Brep[] = [];
    let lumpsFromCavVol = 0;
    let lumpsFromCoreVol = 0;

    const processHalfSlabs = (
      levels: readonly number[],
      halfTag: 'cavity' | 'core',
      slidersForHalf: readonly ActiveSliderEntry[],
      applySlidersBeforePart: boolean,
    ): boolean => {
      let anyNonEmptyBeforePart = false;
      for (let li = 0; li + 1 < levels.length; li++) {
        const w0 = levels[li];
        const w1 = levels[li + 1];
        if (w1 - w0 <= 1e-6) continue;
        let slab = levels.length === 2
          ? (halfTag === 'cavity' ? cavityBlank : coreBlank)
          : buildBoxBrepInFrame(`${id}_${halfTag}_slab${li}`, frame, outMinU, outMaxU, outMinV, outMaxV, w0, w1);

        if (applySlidersBeforePart) {
          let consumed = false;
          for (const s of slidersForHalf) {
            const nextSlab = subtractSolidIfOverlapping(slab, s.envelope, `${id}_${halfTag}_s${li}_sc${s.index}`, false);
            if (nextSlab.kind === 'empty') {
              consumed = true;
              break;
            }
            slab = nextSlab.brep;
          }
          if (consumed) continue;
        }
        anyNonEmptyBeforePart = true;

        const sub = subtractSolidIfOverlapping(slab, options.part, `${id}_${halfTag}_s${li}_part`, false);
        if (sub.kind === 'empty') continue;
        let piece = sub.brep;

        if (!applySlidersBeforePart) {
          let consumed = false;
          for (const s of slidersForHalf) {
            const nextPiece = subtractSolidIfOverlapping(piece, s.envelope, `${id}_${halfTag}_s${li}_sc${s.index}`, false);
            if (nextPiece.kind === 'empty') {
              consumed = true;
              break;
            }
            piece = nextPiece.brep;
          }
          if (consumed) continue;
        }

        const lumps = splitBrepIntoConnectedSolids(piece, `${id}_${halfTag}_s${li}`);
        for (const lump of lumps) {
          const vol = safeVolume(lump);
          if (vol <= 1e-6) continue;
          if (halfTag === 'cavity') lumpsFromCavVol += vol;
          else lumpsFromCoreVol += vol;

          const assigned = lumps.length > 1 || levels.length > 2
            ? classifyMoldLump(lump, rayMesh, frame, partingW, halfTag)
            : halfTag;
          if (assigned === 'cavity') cavityLumps.push(lump);
          else coreLumps.push(lump);
        }
      }
      return anyNonEmptyBeforePart;
    };

    if (allSlidersSingleHalf) {
      const cavSliders = activeSliders.filter((s) => s.inCavityOnly);
      const coreSliders = activeSliders.filter((s) => s.inCoreOnly);
      const cavSliderVol = cavSliders.reduce((acc, s) => acc + s.volumeMM3, 0);
      const coreSliderVol = coreSliders.reduce((acc, s) => acc + s.volumeMM3, 0);

      const cavHadSteel = processHalfSlabs(cavLevels, 'cavity', cavSliders, true);
      if (!cavHadSteel) {
        failMoldBoolean(`side-core slider completely consumed cavity half "${id}_cavity"`);
      }
      const coreHadSteel = processHalfSlabs(coreLevels, 'core', coreSliders, true);
      if (!coreHadSteel) {
        failMoldBoolean(`side-core slider completely consumed core half "${id}_core"`);
      }
      if (cavityLumps.length === 0) {
        failMoldBoolean(`cavity blank "${id}_cavity_part" was completely consumed by part`);
      }
      if (coreLumps.length === 0) {
        failMoldBoolean(`core blank "${id}_core_part" was completely consumed by part`);
      }

      cavitySolid = unionMoldLumps(cavityLumps, `${id}_cavity`);
      coreSolid = unionMoldLumps(coreLumps, `${id}_core`);
      cavityVol = safeVolume(cavitySolid);
      coreVol = safeVolume(coreSolid);
      cavityPocket = Math.max(0, cavityBlankVol - lumpsFromCavVol - cavSliderVol);
      corePocket = Math.max(0, coreBlankVol - lumpsFromCoreVol - coreSliderVol);
    } else {
      // Straddling slider crosses partingW: compute per-half part pockets before sliders, then subtract planar slider envelopes.
      const cavPre = subtractSolidIfOverlapping(cavityBlank, options.part, `${id}_cavity_part_pre`, false);
      if (cavPre.kind === 'empty') {
        failMoldBoolean(`cavity blank "${id}_cavity_part" was completely consumed by part`);
      }
      const corePre = subtractSolidIfOverlapping(coreBlank, options.part, `${id}_core_part_pre`, false);
      if (corePre.kind === 'empty') {
        failMoldBoolean(`core blank "${id}_core_part" was completely consumed by part`);
      }
      cavityPocket = Math.max(0, cavityBlankVol - (cavPre.kind === 'subtracted' ? cavPre.volume : cavityBlankVol));
      corePocket = Math.max(0, coreBlankVol - (corePre.kind === 'subtracted' ? corePre.volume : coreBlankVol));

      processHalfSlabs(cavLevels, 'cavity', activeSliders, false);
      processHalfSlabs(coreLevels, 'core', activeSliders, false);
      if (cavityLumps.length === 0) {
        failMoldBoolean(`side-core slider completely consumed cavity half "${id}_cavity"`);
      }
      if (coreLumps.length === 0) {
        failMoldBoolean(`side-core slider completely consumed core half "${id}_core"`);
      }
      cavitySolid = unionMoldLumps(cavityLumps, `${id}_cavity`);
      coreSolid = unionMoldLumps(coreLumps, `${id}_core`);
      cavityVol = safeVolume(cavitySolid);
      coreVol = safeVolume(coreSolid);
    }
  }

  const claimedUndercutIds = new Set(sideCoreSolids.flatMap((sc) => sc.undercutFaceIds));
  const unresolvedUndercutFaceIds = undercutFaceStats
    .map((st) => st.faceId)
    .filter((fid) => !claimedUndercutIds.has(fid));
  if (unresolvedUndercutFaceIds.length > 0) {
    warnings.push(
      `[UNRESOLVED_UNDERCUT] ${unresolvedUndercutFaceIds.length} undercut face(s) could not be freed by orthogonal side-core sliders (die-lock risk): ${unresolvedUndercutFaceIds.join(', ')}`,
    );
  }

  const cavityCheck = checkBrep(cavitySolid, { strict: true });
  const coreCheck = checkBrep(coreSolid, { strict: true });
  const sideCoresValid = sideCoreSolids.every((sc) => checkBrep(sc.solid, { strict: true }).valid);

  return {
    id,
    pullDirection: frame.e3,
    minDraftAngleDeg,
    faceClassifications,
    partingLine: psRes.partingLine,
    shutOffs: psRes.shutOffs,
    partingSurface: psRes.partingSheet,
    cavitySolid,
    coreSolid,
    sideCoreSolids,
    moldBlockBoundsLocal: {
      minU: outMinU,
      maxU: outMaxU,
      minV: outMinV,
      maxV: outMaxV,
      minW: outMinW,
      maxW: outMaxW,
      partingW,
    },
    volumesMM3: {
      moldBlockTotal,
      cavitySolid: cavityVol,
      coreSolid: coreVol,
      cavityPocket,
      corePocket,
    },
    strictValid: {
      cavity: cavityCheck.valid,
      core: coreCheck.valid,
      sideCores: sideCoresValid,
    },
    warnings,
    unresolvedUndercutFaceIds,
    autoInferredSideCoreDirections,
    partingZClamped,
  };
}
