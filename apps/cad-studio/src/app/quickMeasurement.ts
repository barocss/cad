import { roundFaceAxis } from '@barocss/cad-model/app/measure';
import type { Selection } from '@barocss/cad-model/app/commands';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { DisplayEdge, DisplayFace, DisplayMesh, Vec3 } from '@barocss/cad-model/engine/mesh';
import { add, cross, dot, len, scale, sub, unit } from '@barocss/cad-model/engine/vec3';

export type QuickMeasurementKind = 'edge' | 'face' | 'vertex' | 'pair';
export type QuickMeasurementUnit = 'mm' | 'inch';

export interface QuickMeasurementMetrics {
  readonly lengthMm?: number;
  readonly radiusMm?: number;
  readonly diameterMm?: number;
  readonly centerMm?: Vec3;
  readonly areaMm2?: number;
  readonly coordinatesMm?: Vec3;
  readonly minDistanceMm?: number;
  readonly normalDistanceMm?: number;
  readonly centerDistanceMm?: number;
  readonly axisDistanceMm?: number;
  readonly angleDeg?: number;
  readonly coaxial?: boolean;
  readonly deltaMm?: Vec3;
}

export interface QuickMeasurementReadout {
  readonly kind: QuickMeasurementKind;
  readonly text: string;
  readonly title: string;
  readonly unit: QuickMeasurementUnit;
  readonly metrics: QuickMeasurementMetrics;
}

export interface QuickMeasurementInput {
  readonly doc: Pick<StudioDoc, 'units' | 'drawing'>;
  readonly bodies: readonly BodyResult[];
  readonly selection: Selection;
}

type CircleInfo = NonNullable<DisplayEdge['nativeCircle']>;

interface PlaneInfo {
  readonly o: Vec3;
  readonly n: Vec3;
}

interface AxisInfo {
  readonly point: Vec3;
  readonly dir: Vec3;
  readonly radius?: number;
}

type EntityDescriptor =
  | { readonly kind: 'vertex'; readonly at: Vec3 }
  | {
      readonly kind: 'edge';
      readonly mesh: DisplayMesh;
      readonly edge: DisplayEdge;
      readonly line?: { readonly a: Vec3; readonly b: Vec3; readonly dir: Vec3 };
      readonly circle?: CircleInfo;
      readonly isFullCircle?: boolean;
    }
  | {
      readonly kind: 'face';
      readonly mesh: DisplayMesh;
      readonly face: DisplayFace;
      readonly plane?: PlaneInfo;
      readonly axis?: AxisInfo;
    };

interface PrimitiveSet {
  readonly kind: 'points' | 'segments' | 'triangles';
  /** Flat coordinates: 3 per point, 6 per segment, 9 per triangle. */
  readonly coords: Float64Array;
  /** Flat AABBs: 6 numbers per primitive [minX, minY, minZ, maxX, maxY, maxZ]. */
  readonly boxes: Float64Array;
  readonly count: number;
}

interface FlatBvh {
  readonly order: Int32Array;
  readonly minX: Float64Array;
  readonly minY: Float64Array;
  readonly minZ: Float64Array;
  readonly maxX: Float64Array;
  readonly maxY: Float64Array;
  readonly maxZ: Float64Array;
  /** Non-negative: left child node index. Negative: `~count` for leaf primitive count. */
  readonly left: Int32Array;
  /** Non-negative: right child node index, or leaf start offset into `order`. */
  readonly right: Int32Array;
}

const MM_PER_INCH = 25.4;
const MM2_PER_IN2 = MM_PER_INCH * MM_PER_INCH;
const ZERO_EPS = 1e-9;
const ANGLE_EPS_DEG = 1e-4;
const BVH_THRESHOLD = 32;
const BVH_LEAF_SIZE = 8;

interface CachedPrimitives {
  readonly prim: PrimitiveSet;
  bvh?: FlatBvh;
}

const meshPrimitiveCache = new WeakMap<DisplayMesh, Map<number, CachedPrimitives>>();

function getCachedPrimitives(entity: EntityDescriptor): CachedPrimitives {
  if (entity.kind === 'vertex') {
    return { prim: extractPrimitives(entity) };
  }
  const key = entity.kind === 'face' ? entity.face.index : ~entity.edge.index;
  let perMesh = meshPrimitiveCache.get(entity.mesh);
  if (!perMesh) {
    perMesh = new Map();
    meshPrimitiveCache.set(entity.mesh, perMesh);
  }
  let entry = perMesh.get(key);
  if (!entry) {
    entry = { prim: extractPrimitives(entity) };
    perMesh.set(key, entry);
  }
  return entry;
}

const cleanZero = (v: number): number => (Math.abs(v) <= ZERO_EPS ? 0 : v);

const isFiniteVec3 = (v: readonly number[] | undefined): v is Vec3 =>
  Boolean(v && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]));

const angleBetweenUnitDeg = (a: Vec3, b: Vec3): number => {
  const c = Math.min(1, Math.abs(dot(a, b)));
  const deg = (Math.acos(c) * 180) / Math.PI;
  return deg <= 1e-6 ? 0 : deg;
};

interface DisplayFormat {
  readonly unit: QuickMeasurementUnit;
  readonly lengthUnitLabel: 'mm' | 'in';
  readonly areaUnitLabel: 'mm²' | 'in²';
  readonly explicitDecimals: number | undefined;
}

function resolveDisplayFormat(doc: Pick<StudioDoc, 'units' | 'drawing'>): DisplayFormat {
  const unitChoice: QuickMeasurementUnit = doc.drawing?.units === 'inch' ? 'inch' : 'mm';
  const rawPrec = unitChoice === 'inch' ? doc.drawing?.precision?.inch : doc.drawing?.precision?.mm;
  const explicitDecimals =
    typeof rawPrec === 'number' && Number.isInteger(rawPrec) && rawPrec >= 0 && rawPrec <= 6
      ? rawPrec
      : undefined;
  return {
    unit: unitChoice,
    lengthUnitLabel: unitChoice === 'inch' ? 'in' : 'mm',
    areaUnitLabel: unitChoice === 'inch' ? 'in²' : 'mm²',
    explicitDecimals,
  };
}

function formatNumber(rawValue: number, explicitDecimals: number | undefined, autoDigits: number): string {
  if (!Number.isFinite(rawValue)) return '?';
  const normalized = cleanZero(rawValue);
  if (normalized === 0) {
    return explicitDecimals !== undefined ? (0).toFixed(explicitDecimals) : '0';
  }
  if (explicitDecimals !== undefined) {
    let fixed = normalized.toFixed(explicitDecimals);
    if (/^-0(?:\.0*)?$/.test(fixed)) fixed = fixed.slice(1);
    if (Number(fixed) === 0) return normalized.toExponential(2);
    return fixed;
  }
  const fixed = normalized.toFixed(autoDigits);
  const trimmed = fixed.replace(/\.?0+$/, '').replace(/^-0$/, '0');
  if (Number(trimmed) === 0) return normalized.toExponential(2);
  return trimmed;
}

function createFormatters(fmtSpec: DisplayFormat) {
  const lenScale = fmtSpec.unit === 'inch' ? 1 / MM_PER_INCH : 1;
  const areaScale = fmtSpec.unit === 'inch' ? 1 / MM2_PER_IN2 : 1;
  const defaultLenDigits = 3;
  const defaultAreaDigits = fmtSpec.unit === 'inch' ? 3 : 2;

  const numLen = (mm: number): string => formatNumber(mm * lenScale, fmtSpec.explicitDecimals, defaultLenDigits);
  const lenText = (mm: number): string => `${numLen(mm)} ${fmtSpec.lengthUnitLabel}`;
  const areaText = (mm2: number): string =>
    `${formatNumber(mm2 * areaScale, fmtSpec.explicitDecimals, defaultAreaDigits)} ${fmtSpec.areaUnitLabel}`;
  const pointText = (p: Vec3): string => `(${numLen(p[0])}, ${numLen(p[1])}, ${numLen(p[2])})`;
  const angleText = (deg: number): string => `${formatNumber(deg, undefined, 2)}°`;

  return { numLen, lenText, areaText, pointText, angleText };
}

function edgeSegments(mesh: DisplayMesh, edgeIndex: number): [Vec3, Vec3][] {
  const { edgeLines, edgeOfSegment } = mesh;
  const segs: [Vec3, Vec3][] = [];
  for (let s = 0; 2 * s < edgeOfSegment.length && s * 6 + 5 < edgeLines.length; s++) {
    if (edgeOfSegment[2 * s] !== edgeIndex) continue;
    const base = s * 6;
    const a: Vec3 = [edgeLines[base], edgeLines[base + 1], edgeLines[base + 2]];
    const b: Vec3 = [edgeLines[base + 3], edgeLines[base + 4], edgeLines[base + 5]];
    if (isFiniteVec3(a) && isFiniteVec3(b)) segs.push([a, b]);
  }
  return segs;
}

function isValidNativeCircle(circle: DisplayEdge['nativeCircle']): circle is CircleInfo {
  return Boolean(
    circle
      && Number.isFinite(circle.radius)
      && circle.radius > 0
      && isFiniteVec3(circle.centre)
      && isFiniteVec3(circle.normal)
      && Math.abs(len(circle.normal) - 1) <= 1e-6,
  );
}

function fitCircleFromSegments(segs: readonly [Vec3, Vec3][]): CircleInfo | undefined {
  if (segs.length < 2) return undefined;
  const pts: Vec3[] = [];
  for (const [a, b] of segs) pts.push(a, b);
  const p = pts[0];
  let m = p;
  let maxDist = 0;
  for (const pt of pts) {
    const d = len(sub(pt, p));
    if (d > maxDist) {
      maxDist = d;
      m = pt;
    }
  }
  if (!(maxDist > 1e-9)) return undefined;
  const pm = unit(sub(m, p));
  let q = p;
  let maxOff = 0;
  for (const pt of pts) {
    const d = len(cross(sub(pt, p), pm));
    if (d > maxOff) {
      maxOff = d;
      q = pt;
    }
  }
  const u = sub(m, p);
  const v = sub(q, p);
  const n = cross(u, v);
  const nn = dot(n, n);
  if (!(nn > 1e-18)) return undefined;
  const c = add(p, scale(add(scale(cross(n, u), dot(v, v)), scale(cross(v, n), dot(u, u))), 1 / (2 * nn)));
  const r = len(sub(p, c));
  if (!Number.isFinite(r) || !(r > 1e-9)) return undefined;
  const normal = unit(n);
  const tol = 1e-3 * Math.max(1, r);
  for (const pt of pts) {
    if (Math.abs(len(sub(pt, c)) - r) >= tol) return undefined;
    if (Math.abs(dot(sub(pt, c), normal)) >= tol) return undefined;
  }
  return { centre: c, normal, radius: r };
}

function resolveEdgeCircleAndLength(
  mesh: DisplayMesh,
  edge: DisplayEdge,
): { circle?: CircleInfo; length?: number; isFullCircle: boolean } {
  const nativeLen =
    typeof edge.nativeLength === 'number' && Number.isFinite(edge.nativeLength) && edge.nativeLength >= 0
      ? edge.nativeLength
      : undefined;

  if (edge.straight) {
    return {
      length: nativeLen ?? len(sub(edge.b, edge.a)),
      isFullCircle: false,
    };
  }

  let segs: [Vec3, Vec3][] | undefined;
  const getSegs = () => (segs ??= edgeSegments(mesh, edge.index));

  const circle = isValidNativeCircle(edge.nativeCircle)
    ? edge.nativeCircle
    : fitCircleFromSegments(getSegs());

  if (circle) {
    const r = circle.radius;
    const closed = len(sub(edge.b, edge.a)) <= 1e-6 * Math.max(1, r);
    let length = nativeLen;
    let isFullCircle = false;

    if (closed) {
      if (length !== undefined) {
        isFullCircle = Math.abs(length - 2 * Math.PI * r) <= 1e-3 * Math.max(1, r);
      } else {
        const list = getSegs();
        if (list.length >= 2 || list.length === 0) {
          isFullCircle = true;
          length = 2 * Math.PI * r;
        }
      }
    }

    if (length === undefined) {
      const list = getSegs();
      if (list.length >= 2) {
        const tol = 1e-3 * Math.max(1, r);
        const onCircle = list.every(([a, b]) =>
          Math.abs(len(sub(a, circle.centre)) - r) <= tol
          && Math.abs(len(sub(b, circle.centre)) - r) <= tol
          && Math.abs(dot(sub(a, circle.centre), circle.normal)) <= tol
          && Math.abs(dot(sub(b, circle.centre), circle.normal)) <= tol,
        );
        if (onCircle) {
          length = list.reduce(
            (sum, [a, b]) => sum + r * 2 * Math.asin(Math.min(1, len(sub(b, a)) / (2 * r))),
            0,
          );
        }
      }
    }

    return { circle, length, isFullCircle };
  }

  const length =
    nativeLen ?? getSegs().reduce((sum, [a, b]) => sum + len(sub(b, a)), 0);
  return { length, isFullCircle: false };
}

function facePlane(face: DisplayFace): PlaneInfo | undefined {
  if (face.exact?.kind === 'plane' && isFiniteVec3(face.exact.o) && isFiniteVec3(face.exact.n)) {
    const nLen = len(face.exact.n);
    if (nLen > 1e-12) return { o: face.exact.o, n: scale(face.exact.n, 1 / nLen) };
  }
  if (face.kind === 'plane' && isFiniteVec3(face.centroid) && isFiniteVec3(face.normal)) {
    const nLen = len(face.normal);
    if (nLen > 1e-12) return { o: face.centroid, n: scale(face.normal, 1 / nLen) };
  }
  return undefined;
}

function faceAxis(mesh: DisplayMesh, face: DisplayFace): AxisInfo | undefined {
  if (face.exact?.kind === 'cylinder' && isFiniteVec3(face.exact.c) && isFiniteVec3(face.exact.a)) {
    const aLen = len(face.exact.a);
    if (aLen > 1e-12) {
      return { point: face.exact.c, dir: scale(face.exact.a, 1 / aLen), radius: face.exact.r };
    }
  }
  if (face.kind === 'curved' && face.radius && face.radius > 0 && mesh.faceOfVertex.length > 0) {
    const fitted = roundFaceAxis(mesh, face.index);
    if (fitted) {
      return { point: fitted.point, dir: unit(fitted.dir), radius: face.radius };
    }
  }
  if (face.revolutionAxis && isFiniteVec3(face.revolutionAxis.c) && isFiniteVec3(face.revolutionAxis.a)) {
    const aLen = len(face.revolutionAxis.a);
    if (aLen > 1e-12) {
      return {
        point: face.revolutionAxis.c,
        dir: scale(face.revolutionAxis.a, 1 / aLen),
        ...(face.radius ? { radius: face.radius } : {}),
      };
    }
  }
  return undefined;
}

function measureSingleVertex(
  at: Vec3,
  fmtSpec: DisplayFormat,
): QuickMeasurementReadout {
  const { numLen, pointText } = createFormatters(fmtSpec);
  const pt = pointText(at);
  return {
    kind: 'vertex',
    unit: fmtSpec.unit,
    text: `Vertex · ${pt} ${fmtSpec.lengthUnitLabel}`,
    title: `Vertex · X ${numLen(at[0])} ${fmtSpec.lengthUnitLabel}, Y ${numLen(at[1])} ${fmtSpec.lengthUnitLabel}, Z ${numLen(at[2])} ${fmtSpec.lengthUnitLabel}`,
    metrics: { coordinatesMm: [at[0], at[1], at[2]] },
  };
}

function measureSingleEdge(
  mesh: DisplayMesh,
  edge: DisplayEdge,
  fmtSpec: DisplayFormat,
): QuickMeasurementReadout {
  const { lenText, pointText } = createFormatters(fmtSpec);
  if (edge.straight) {
    const length =
      typeof edge.nativeLength === 'number' && Number.isFinite(edge.nativeLength) && edge.nativeLength >= 0
        ? edge.nativeLength
        : len(sub(edge.b, edge.a));
    const lTxt = lenText(length);
    return {
      kind: 'edge',
      unit: fmtSpec.unit,
      text: `Edge · L ${lTxt}`,
      title: `Straight edge · Length ${lTxt}`,
      metrics: { lengthMm: length },
    };
  }

  const { circle, length, isFullCircle } = resolveEdgeCircleAndLength(mesh, edge);
  if (circle) {
    const radius = circle.radius;
    const diameter = 2 * radius;
    const dTxt = lenText(diameter);
    const rTxt = lenText(radius);
    const cTxt = pointText(circle.centre);
    const lTxt = length !== undefined ? lenText(length) : undefined;
    if (isFullCircle) {
      return {
        kind: 'edge',
        unit: fmtSpec.unit,
        text: `Circle · Ø ${dTxt} · R ${rTxt} · Ctr ${cTxt}`,
        title: `Circle edge · Diameter ${dTxt} · Radius ${rTxt}${lTxt ? ` · Length ${lTxt}` : ''} · Center ${cTxt} ${fmtSpec.lengthUnitLabel}`,
        metrics: {
          ...(length !== undefined ? { lengthMm: length } : {}),
          radiusMm: radius,
          diameterMm: diameter,
          centerMm: [...circle.centre] as Vec3,
        },
      };
    }
    return {
      kind: 'edge',
      unit: fmtSpec.unit,
      text: `${lTxt ? `Arc · L ${lTxt} · ` : 'Arc · '}R ${rTxt} · Ø ${dTxt} · Ctr ${cTxt}`,
      title: `Arc edge · ${lTxt ? `Length ${lTxt} · ` : ''}Radius ${rTxt} · Diameter ${dTxt} · Center ${cTxt} ${fmtSpec.lengthUnitLabel}`,
      metrics: {
        ...(length !== undefined ? { lengthMm: length } : {}),
        radiusMm: radius,
        diameterMm: diameter,
        centerMm: [...circle.centre] as Vec3,
      },
    };
  }

  const curveLen = length ?? 0;
  const lTxt = lenText(curveLen);
  return {
    kind: 'edge',
    unit: fmtSpec.unit,
    text: `Curve · L ${lTxt}`,
    title: `Curve edge · Length ${lTxt}`,
    metrics: { lengthMm: curveLen },
  };
}

function measureSingleFace(
  mesh: DisplayMesh,
  face: DisplayFace,
  fmtSpec: DisplayFormat,
): QuickMeasurementReadout {
  const { lenText, areaText } = createFormatters(fmtSpec);
  const area =
    face.kind === 'curved' && typeof face.nativeArea === 'number' && Number.isFinite(face.nativeArea)
      ? face.nativeArea
      : face.area;
  const aTxt = areaText(area);

  const exactCyl = face.exact?.kind === 'cylinder' ? face.exact : undefined;
  const boreDiameter =
    typeof face.nativeBoreDiameter === 'number' && Number.isFinite(face.nativeBoreDiameter) && face.nativeBoreDiameter > 0
      ? face.nativeBoreDiameter
      : undefined;
  const fittedAxis =
    !exactCyl && boreDiameter === undefined && face.kind === 'curved' && face.radius && face.radius > 0
      ? faceAxis(mesh, face)
      : undefined;

  const isCylindrical = Boolean(exactCyl || boreDiameter !== undefined || fittedAxis);
  if (isCylindrical) {
    const diameter = boreDiameter ?? (exactCyl ? 2 * exactCyl.r : 2 * face.radius!);
    const radius = diameter / 2;
    const isHole = boreDiameter !== undefined || exactCyl?.out === -1;
    const tag = isHole ? 'Hole' : 'Cylinder';
    const dTxt = lenText(diameter);
    const rTxt = lenText(radius);
    return {
      kind: 'face',
      unit: fmtSpec.unit,
      text: `${tag} · Ø ${dTxt} · Area ${aTxt}`,
      title: `${isHole ? 'Cylindrical hole face' : 'Cylindrical face'} · Diameter ${dTxt} · Radius ${rTxt} · Area ${aTxt}`,
      metrics: {
        areaMm2: area,
        diameterMm: diameter,
        radiusMm: radius,
      },
    };
  }

  if (face.kind === 'curved' && typeof face.radius === 'number' && Number.isFinite(face.radius) && face.radius > 0) {
    const rTxt = lenText(face.radius);
    return {
      kind: 'face',
      unit: fmtSpec.unit,
      text: `Face · R ${rTxt} · Area ${aTxt}`,
      title: `Curved face · Radius ${rTxt} · Area ${aTxt}`,
      metrics: {
        areaMm2: area,
        radiusMm: face.radius,
        diameterMm: 2 * face.radius,
      },
    };
  }

  return {
    kind: 'face',
    unit: fmtSpec.unit,
    text: `Face · Area ${aTxt}`,
    title: `${face.kind === 'plane' ? 'Planar face' : 'Curved face'} · Area ${aTxt}`,
    metrics: { areaMm2: area },
  };
}

// --- Zero-allocation scalar 3D distance kernels ---

function pointSegmentDistSqScalar(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): number {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const lenSq = dx * dx + dy * dy + dz * dz;
  if (lenSq <= 1e-24) {
    const rx = px - ax, ry = py - ay, rz = pz - az;
    return rx * rx + ry * ry + rz * rz;
  }
  let t = ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + dx * t - px;
  const cy = ay + dy * t - py;
  const cz = az + dz * t - pz;
  return cx * cx + cy * cy + cz * cz;
}

function segmentSegmentDistSqScalar(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number,
): number {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;
  if (a <= 1e-24 && e <= 1e-24) return rx * rx + ry * ry + rz * rz;
  if (a <= 1e-24) {
    t = Math.min(1, Math.max(0, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-24) {
      s = Math.min(1, Math.max(0, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > 1e-24 ? Math.min(1, Math.max(0, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.min(1, Math.max(0, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.min(1, Math.max(0, (b - c) / a));
      }
    }
  }
  const dx = p1x + d1x * s - (p2x + d2x * t);
  const dy = p1y + d1y * s - (p2y + d2y * t);
  const dz = p1z + d1z * s - (p2z + d2z * t);
  return dx * dx + dy * dy + dz * dz;
}

function pointTriangleDistSqScalar(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const den = d1 - d3;
    if (den > 1e-30) {
      const v = d1 / den;
      const dx = ax + v * abx - px, dy = ay + v * aby - py, dz = az + v * abz - pz;
      return dx * dx + dy * dy + dz * dz;
    }
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const den = d2 - d6;
    if (den > 1e-30) {
      const w = d2 / den;
      const dx = ax + w * acx - px, dy = ay + w * acy - py, dz = az + w * acz - pz;
      return dx * dx + dy * dy + dz * dz;
    }
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const den = d4 - d3 + (d5 - d6);
    if (den > 1e-30) {
      const w = (d4 - d3) / den;
      const dx = bx + w * (cx - bx) - px, dy = by + w * (cy - by) - py, dz = bz + w * (cz - bz) - pz;
      return dx * dx + dy * dy + dz * dz;
    }
  }

  const sum = va + vb + vc;
  if (!(sum > 1e-30)) {
    return Math.min(
      pointSegmentDistSqScalar(px, py, pz, ax, ay, az, bx, by, bz),
      pointSegmentDistSqScalar(px, py, pz, bx, by, bz, cx, cy, cz),
      pointSegmentDistSqScalar(px, py, pz, cx, cy, cz, ax, ay, az),
    );
  }
  const denom = 1 / sum;
  const v = vb * denom;
  const w = vc * denom;
  const dx = ax + abx * v + acx * w - px;
  const dy = ay + aby * v + acy * w - py;
  const dz = az + abz * v + acz * w - pz;
  return dx * dx + dy * dy + dz * dz;
}

function segmentTriangleCrossesScalar(
  px: number, py: number, pz: number,
  qx: number, qy: number, qz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): boolean {
  if (
    Math.max(px, qx) < Math.min(ax, bx, cx) || Math.min(px, qx) > Math.max(ax, bx, cx) ||
    Math.max(py, qy) < Math.min(ay, by, cy) || Math.min(py, qy) > Math.max(ay, by, cy) ||
    Math.max(pz, qz) < Math.min(az, bz, cz) || Math.min(pz, qz) > Math.max(az, bz, cz)
  ) {
    return false;
  }
  const ux = qx - px, uy = qy - py, uz = qz - pz;
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const hx = uy * e2z - uz * e2y;
  const hy = uz * e2x - ux * e2z;
  const hz = ux * e2y - uy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) <= 1e-15) return false;
  const invDet = 1 / det;
  const sx = px - ax, sy = py - ay, sz = pz - az;
  const b1 = (sx * hx + sy * hy + sz * hz) * invDet;
  if (b1 < -1e-9 || b1 > 1 + 1e-9) return false;
  const qvx = sy * e1z - sz * e1y;
  const qvy = sz * e1x - sx * e1z;
  const qvz = sx * e1y - sy * e1x;
  const b2 = (ux * qvx + uy * qvy + uz * qvz) * invDet;
  if (b2 < -1e-9 || b1 + b2 > 1 + 1e-9) return false;
  const t = (e2x * qvx + e2y * qvy + e2z * qvz) * invDet;
  return t >= -1e-9 && t <= 1 + 1e-9;
}

function segmentTriangleDistSqAt(
  sCoords: Float64Array,
  si: number,
  tCoords: Float64Array,
  ti: number,
  boxesOverlap = true,
): number {
  const so = si * 6, to = ti * 9;
  const px = sCoords[so], py = sCoords[so + 1], pz = sCoords[so + 2];
  const qx = sCoords[so + 3], qy = sCoords[so + 4], qz = sCoords[so + 5];
  const ax = tCoords[to], ay = tCoords[to + 1], az = tCoords[to + 2];
  const bx = tCoords[to + 3], by = tCoords[to + 4], bz = tCoords[to + 5];
  const cx = tCoords[to + 6], cy = tCoords[to + 7], cz = tCoords[to + 8];

  if (boxesOverlap && segmentTriangleCrossesScalar(px, py, pz, qx, qy, qz, ax, ay, az, bx, by, bz, cx, cy, cz)) return 0;

  let best = pointTriangleDistSqScalar(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz);
  if (best === 0) return 0;
  best = Math.min(best, pointTriangleDistSqScalar(qx, qy, qz, ax, ay, az, bx, by, bz, cx, cy, cz));
  if (best === 0) return 0;
  best = Math.min(best, segmentSegmentDistSqScalar(px, py, pz, qx, qy, qz, ax, ay, az, bx, by, bz));
  if (best === 0) return 0;
  best = Math.min(best, segmentSegmentDistSqScalar(px, py, pz, qx, qy, qz, bx, by, bz, cx, cy, cz));
  if (best === 0) return 0;
  return Math.min(best, segmentSegmentDistSqScalar(px, py, pz, qx, qy, qz, cx, cy, cz, ax, ay, az));
}

function triangleTriangleDistSqAt(
  aCoords: Float64Array,
  ai: number,
  bCoords: Float64Array,
  bi: number,
  boxesOverlap = true,
): number {
  const ao = ai * 9, bo = bi * 9;
  const a0x = aCoords[ao], a0y = aCoords[ao + 1], a0z = aCoords[ao + 2];
  const a1x = aCoords[ao + 3], a1y = aCoords[ao + 4], a1z = aCoords[ao + 5];
  const a2x = aCoords[ao + 6], a2y = aCoords[ao + 7], a2z = aCoords[ao + 8];
  const b0x = bCoords[bo], b0y = bCoords[bo + 1], b0z = bCoords[bo + 2];
  const b1x = bCoords[bo + 3], b1y = bCoords[bo + 4], b1z = bCoords[bo + 5];
  const b2x = bCoords[bo + 6], b2y = bCoords[bo + 7], b2z = bCoords[bo + 8];

  if (boxesOverlap && (
    segmentTriangleCrossesScalar(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z) ||
    segmentTriangleCrossesScalar(a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z) ||
    segmentTriangleCrossesScalar(a2x, a2y, a2z, a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z) ||
    segmentTriangleCrossesScalar(b0x, b0y, b0z, b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z) ||
    segmentTriangleCrossesScalar(b1x, b1y, b1z, b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z) ||
    segmentTriangleCrossesScalar(b2x, b2y, b2z, b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z)
  )) {
    return 0;
  }

  let best = pointTriangleDistSqScalar(a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (best === 0) return 0;
  best = Math.min(best, pointTriangleDistSqScalar(a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z));
  if (best === 0) return 0;
  best = Math.min(best, pointTriangleDistSqScalar(a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z));
  if (best === 0) return 0;
  best = Math.min(best, pointTriangleDistSqScalar(b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z));
  if (best === 0) return 0;
  best = Math.min(best, pointTriangleDistSqScalar(b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z));
  if (best === 0) return 0;
  best = Math.min(best, pointTriangleDistSqScalar(b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z));
  if (best === 0) return 0;

  // 9 edge-edge pairs
  best = Math.min(best, segmentSegmentDistSqScalar(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z));
  best = Math.min(best, segmentSegmentDistSqScalar(a0x, a0y, a0z, a1x, a1y, a1z, b1x, b1y, b1z, b2x, b2y, b2z));
  best = Math.min(best, segmentSegmentDistSqScalar(a0x, a0y, a0z, a1x, a1y, a1z, b2x, b2y, b2z, b0x, b0y, b0z));
  best = Math.min(best, segmentSegmentDistSqScalar(a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z));
  best = Math.min(best, segmentSegmentDistSqScalar(a1x, a1y, a1z, a2x, a2y, a2z, b1x, b1y, b1z, b2x, b2y, b2z));
  best = Math.min(best, segmentSegmentDistSqScalar(a1x, a1y, a1z, a2x, a2y, a2z, b2x, b2y, b2z, b0x, b0y, b0z));
  best = Math.min(best, segmentSegmentDistSqScalar(a2x, a2y, a2z, a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z));
  best = Math.min(best, segmentSegmentDistSqScalar(a2x, a2y, a2z, a0x, a0y, a0z, b1x, b1y, b1z, b2x, b2y, b2z));
  return Math.min(best, segmentSegmentDistSqScalar(a2x, a2y, a2z, a0x, a0y, a0z, b2x, b2y, b2z, b0x, b0y, b0z));
}

function boxDistSq(
  ax0: number, ay0: number, az0: number, ax1: number, ay1: number, az1: number,
  bx0: number, by0: number, bz0: number, bx1: number, by1: number, bz1: number,
): number {
  const dx = ax1 < bx0 ? bx0 - ax1 : bx1 < ax0 ? ax0 - bx1 : 0;
  const dy = ay1 < by0 ? by0 - ay1 : by1 < ay0 ? ay0 - by1 : 0;
  const dz = az1 < bz0 ? bz0 - az1 : bz1 < az0 ? az0 - bz1 : 0;
  return dx * dx + dy * dy + dz * dz;
}

function extractPrimitives(entity: EntityDescriptor): PrimitiveSet {
  if (entity.kind === 'vertex') {
    const [x, y, z] = entity.at;
    return {
      kind: 'points',
      coords: Float64Array.of(x, y, z),
      boxes: Float64Array.of(x, y, z, x, y, z),
      count: 1,
    };
  }
  if (entity.kind === 'edge') {
    const segs = edgeSegments(entity.mesh, entity.edge.index);
    const count = segs.length;
    const coords = new Float64Array(count * 6);
    const boxes = new Float64Array(count * 6);
    for (let i = 0; i < count; i++) {
      const [a, b] = segs[i];
      const o = i * 6;
      coords[o] = a[0]; coords[o + 1] = a[1]; coords[o + 2] = a[2];
      coords[o + 3] = b[0]; coords[o + 4] = b[1]; coords[o + 5] = b[2];
      boxes[o] = Math.min(a[0], b[0]); boxes[o + 1] = Math.min(a[1], b[1]); boxes[o + 2] = Math.min(a[2], b[2]);
      boxes[o + 3] = Math.max(a[0], b[0]); boxes[o + 4] = Math.max(a[1], b[1]); boxes[o + 5] = Math.max(a[2], b[2]);
    }
    return { kind: 'segments', coords, boxes, count };
  }
  const { indices, positions, faceOfVertex } = entity.mesh;
  const targetFace = entity.face.index;
  let count = 0;
  for (let t = 0; t < indices.length; t += 3) {
    if (faceOfVertex[indices[t]] === targetFace) count++;
  }
  const coords = new Float64Array(count * 9);
  const boxes = new Float64Array(count * 6);
  let k = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t];
    if (faceOfVertex[ia] !== targetFace) continue;
    const ib = indices[t + 1], ic = indices[t + 2];
    const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2];
    const bx = positions[ib * 3], by = positions[ib * 3 + 1], bz = positions[ib * 3 + 2];
    const cx = positions[ic * 3], cy = positions[ic * 3 + 1], cz = positions[ic * 3 + 2];
    const co = k * 9, bo = k * 6;
    coords[co] = ax; coords[co + 1] = ay; coords[co + 2] = az;
    coords[co + 3] = bx; coords[co + 4] = by; coords[co + 5] = bz;
    coords[co + 6] = cx; coords[co + 7] = cy; coords[co + 8] = cz;
    boxes[bo] = Math.min(ax, bx, cx); boxes[bo + 1] = Math.min(ay, by, cy); boxes[bo + 2] = Math.min(az, bz, cz);
    boxes[bo + 3] = Math.max(ax, bx, cx); boxes[bo + 4] = Math.max(ay, by, cy); boxes[bo + 5] = Math.max(az, bz, cz);
    k++;
  }
  return { kind: 'triangles', coords, boxes, count };
}

function buildFlatBvh(boxes: Float64Array, count: number): FlatBvh {
  const maxNodes = Math.max(1, 2 * count);
  const order = new Int32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  const minX = new Float64Array(maxNodes);
  const minY = new Float64Array(maxNodes);
  const minZ = new Float64Array(maxNodes);
  const maxX = new Float64Array(maxNodes);
  const maxY = new Float64Array(maxNodes);
  const maxZ = new Float64Array(maxNodes);
  const left = new Int32Array(maxNodes);
  const right = new Int32Array(maxNodes);
  let nodeCount = 0;

  const buildNode = (start: number, end: number): number => {
    const id = nodeCount++;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity;
    let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = start; i < end; i++) {
      const bo = order[i] * 6;
      if (boxes[bo] < x0) x0 = boxes[bo];
      if (boxes[bo + 1] < y0) y0 = boxes[bo + 1];
      if (boxes[bo + 2] < z0) z0 = boxes[bo + 2];
      if (boxes[bo + 3] > x1) x1 = boxes[bo + 3];
      if (boxes[bo + 4] > y1) y1 = boxes[bo + 4];
      if (boxes[bo + 5] > z1) z1 = boxes[bo + 5];
    }
    minX[id] = x0; minY[id] = y0; minZ[id] = z0;
    maxX[id] = x1; maxY[id] = y1; maxZ[id] = z1;
    const n = end - start;
    if (n <= BVH_LEAF_SIZE || count <= BVH_THRESHOLD) {
      left[id] = ~n;
      right[id] = start;
      return id;
    }
    const sx = x1 - x0, sy = y1 - y0, sz = z1 - z0;
    const axis = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2;
    const pivot = (axis === 0 ? x0 + x1 : axis === 1 ? y0 + y1 : z0 + z1) * 0.5;
    let lo = start, hi = end - 1;
    while (lo <= hi) {
      const bo = order[lo] * 6 + axis;
      const center = (boxes[bo] + boxes[bo + 3]) * 0.5;
      if (center < pivot) {
        lo++;
      } else {
        const tmp = order[lo];
        order[lo] = order[hi];
        order[hi] = tmp;
        hi--;
      }
    }
    const mid = lo > start && lo < end ? lo : (start + end) >> 1;
    left[id] = buildNode(start, mid);
    right[id] = buildNode(mid, end);
    return id;
  };

  buildNode(0, count);
  return { order, minX, minY, minZ, maxX, maxY, maxZ, left, right };
}

function minBvhPairDistSq(
  cachedA: CachedPrimitives,
  cachedB: CachedPrimitives,
  leafPairDistSq: (idxA: number, idxB: number, boxesOverlap: boolean) => number,
): number {
  const setA = cachedA.prim;
  const setB = cachedB.prim;
  if (setA.count === 0 || setB.count === 0) return Infinity;
  const boxesA = setA.boxes, boxesB = setB.boxes;

  if (setA.count <= BVH_THRESHOLD && setB.count <= BVH_THRESHOLD) {
    let bestSq = Infinity;
    for (let i = 0; i < setA.count; i++) {
      const ao = i * 6;
      const ax0 = boxesA[ao], ay0 = boxesA[ao + 1], az0 = boxesA[ao + 2];
      const ax1 = boxesA[ao + 3], ay1 = boxesA[ao + 4], az1 = boxesA[ao + 5];
      for (let j = 0; j < setB.count; j++) {
        const bo = j * 6;
        const bDistSq = boxDistSq(ax0, ay0, az0, ax1, ay1, az1, boxesB[bo], boxesB[bo + 1], boxesB[bo + 2], boxesB[bo + 3], boxesB[bo + 4], boxesB[bo + 5]);
        if (bDistSq >= bestSq) continue;
        const dSq = leafPairDistSq(i, j, bDistSq === 0);
        if (dSq < bestSq) {
          bestSq = dSq;
          if (bestSq <= 1e-24) return 0;
        }
      }
    }
    return bestSq;
  }

  const bvhA = (cachedA.bvh ??= buildFlatBvh(boxesA, setA.count));
  const bvhB = (cachedB.bvh ??= buildFlatBvh(boxesB, setB.count));
  const nodeDistSq = (na: number, nb: number) =>
    boxDistSq(
      bvhA.minX[na], bvhA.minY[na], bvhA.minZ[na], bvhA.maxX[na], bvhA.maxY[na], bvhA.maxZ[na],
      bvhB.minX[nb], bvhB.minY[nb], bvhB.minZ[nb], bvhB.maxX[nb], bvhB.maxY[nb], bvhB.maxZ[nb],
    );

  // O(N + M) closest-centroid seed: immediately sets a tight upper bound so 99% of BVH pairs prune early.
  let seedA = 0, seedB = 0;
  const rootBx = (bvhB.minX[0] + bvhB.maxX[0]) * 0.5;
  const rootBy = (bvhB.minY[0] + bvhB.maxY[0]) * 0.5;
  const rootBz = (bvhB.minZ[0] + bvhB.maxZ[0]) * 0.5;
  let minCenterSq = Infinity;
  for (let i = 0; i < setA.count; i++) {
    const o = i * 6;
    const dx = (boxesA[o] + boxesA[o + 3]) * 0.5 - rootBx;
    const dy = (boxesA[o + 1] + boxesA[o + 4]) * 0.5 - rootBy;
    const dz = (boxesA[o + 2] + boxesA[o + 5]) * 0.5 - rootBz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < minCenterSq) { minCenterSq = d; seedA = i; }
  }
  const seedAo = seedA * 6;
  const ax = (boxesA[seedAo] + boxesA[seedAo + 3]) * 0.5;
  const ay = (boxesA[seedAo + 1] + boxesA[seedAo + 4]) * 0.5;
  const az = (boxesA[seedAo + 2] + boxesA[seedAo + 5]) * 0.5;
  minCenterSq = Infinity;
  for (let j = 0; j < setB.count; j++) {
    const o = j * 6;
    const dx = (boxesB[o] + boxesB[o + 3]) * 0.5 - ax;
    const dy = (boxesB[o + 1] + boxesB[o + 4]) * 0.5 - ay;
    const dz = (boxesB[o + 2] + boxesB[o + 5]) * 0.5 - az;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < minCenterSq) { minCenterSq = d; seedB = j; }
  }
  const seedBoxOverlap = boxDistSq(
    boxesA[seedAo], boxesA[seedAo + 1], boxesA[seedAo + 2], boxesA[seedAo + 3], boxesA[seedAo + 4], boxesA[seedAo + 5],
    boxesB[seedB * 6], boxesB[seedB * 6 + 1], boxesB[seedB * 6 + 2], boxesB[seedB * 6 + 3], boxesB[seedB * 6 + 4], boxesB[seedB * 6 + 5],
  ) === 0;
  let bestSq = leafPairDistSq(seedA, seedB, seedBoxOverlap);
  if (bestSq <= 1e-24) return 0;

  const stackA: number[] = [0];
  const stackB: number[] = [0];
  const stackDist: number[] = [nodeDistSq(0, 0)];

  while (stackA.length > 0) {
    const na = stackA.pop()!;
    const nb = stackB.pop()!;
    const lb = stackDist.pop()!;
    if (lb >= bestSq) continue;

    const la = bvhA.left[na];
    const lbChild = bvhB.left[nb];

    if (la < 0 && lbChild < 0) {
      const countA = ~la, startA = bvhA.right[na];
      const countB = ~lbChild, startB = bvhB.right[nb];
      for (let i = 0; i < countA; i++) {
        const idxA = bvhA.order[startA + i];
        const ao = idxA * 6;
        const ax0 = boxesA[ao], ay0 = boxesA[ao + 1], az0 = boxesA[ao + 2];
        const ax1 = boxesA[ao + 3], ay1 = boxesA[ao + 4], az1 = boxesA[ao + 5];
        for (let j = 0; j < countB; j++) {
          const idxB = bvhB.order[startB + j];
          const bo = idxB * 6;
          const bDistSq = boxDistSq(ax0, ay0, az0, ax1, ay1, az1, boxesB[bo], boxesB[bo + 1], boxesB[bo + 2], boxesB[bo + 3], boxesB[bo + 4], boxesB[bo + 5]);
          if (bDistSq >= bestSq) continue;
          const dSq = leafPairDistSq(idxA, idxB, bDistSq === 0);
          if (dSq < bestSq) {
            bestSq = dSq;
            if (bestSq <= 1e-24) return 0;
          }
        }
      }
      continue;
    }

    const sizeA = la < 0 ? 0 : (bvhA.maxX[na] - bvhA.minX[na]) + (bvhA.maxY[na] - bvhA.minY[na]) + (bvhA.maxZ[na] - bvhA.minZ[na]);
    const sizeB = lbChild < 0 ? 0 : (bvhB.maxX[nb] - bvhB.minX[nb]) + (bvhB.maxY[nb] - bvhB.minY[nb]) + (bvhB.maxZ[nb] - bvhB.minZ[nb]);
    if (la >= 0 && (lbChild < 0 || sizeA >= sizeB)) {
      const c1 = la, c2 = bvhA.right[na];
      const d1 = nodeDistSq(c1, nb), d2 = nodeDistSq(c2, nb);
      if (d1 < d2) {
        if (d2 < bestSq) { stackA.push(c2); stackB.push(nb); stackDist.push(d2); }
        if (d1 < bestSq) { stackA.push(c1); stackB.push(nb); stackDist.push(d1); }
      } else {
        if (d1 < bestSq) { stackA.push(c1); stackB.push(nb); stackDist.push(d1); }
        if (d2 < bestSq) { stackA.push(c2); stackB.push(nb); stackDist.push(d2); }
      }
    } else {
      const c1 = lbChild, c2 = bvhB.right[nb];
      const d1 = nodeDistSq(na, c1), d2 = nodeDistSq(na, c2);
      if (d1 < d2) {
        if (d2 < bestSq) { stackA.push(na); stackB.push(c2); stackDist.push(d2); }
        if (d1 < bestSq) { stackA.push(na); stackB.push(c1); stackDist.push(d1); }
      } else {
        if (d1 < bestSq) { stackA.push(na); stackB.push(c1); stackDist.push(d1); }
        if (d2 < bestSq) { stackA.push(na); stackB.push(c2); stackDist.push(d2); }
      }
    }
  }

  return bestSq;
}

function fastMinDistance(a: EntityDescriptor, b: EntityDescriptor): number {
  // O(1) analytic shortcuts
  if (a.kind === 'vertex' && b.kind === 'vertex') {
    return len(sub(b.at, a.at));
  }
  if (a.kind === 'edge' && b.kind === 'edge' && a.line && b.line) {
    return Math.sqrt(
      segmentSegmentDistSqScalar(
        a.line.a[0], a.line.a[1], a.line.a[2], a.line.b[0], a.line.b[1], a.line.b[2],
        b.line.a[0], b.line.a[1], b.line.a[2], b.line.b[0], b.line.b[1], b.line.b[2],
      ),
    );
  }
  if (a.kind === 'vertex' && b.kind === 'edge' && b.line) {
    return Math.sqrt(
      pointSegmentDistSqScalar(a.at[0], a.at[1], a.at[2], b.line.a[0], b.line.a[1], b.line.a[2], b.line.b[0], b.line.b[1], b.line.b[2]),
    );
  }
  if (b.kind === 'vertex' && a.kind === 'edge' && a.line) {
    return Math.sqrt(
      pointSegmentDistSqScalar(b.at[0], b.at[1], b.at[2], a.line.a[0], a.line.a[1], a.line.a[2], a.line.b[0], a.line.b[1], a.line.b[2]),
    );
  }
  if (a.kind === 'vertex' && b.kind === 'edge' && b.isFullCircle && b.circle) {
    const dVec = sub(a.at, b.circle.centre);
    const axial = dot(dVec, b.circle.normal);
    const radial = len(sub(dVec, scale(b.circle.normal, axial)));
    return Math.hypot(Math.abs(axial), Math.abs(radial - b.circle.radius));
  }
  if (b.kind === 'vertex' && a.kind === 'edge' && a.isFullCircle && a.circle) {
    const dVec = sub(b.at, a.circle.centre);
    const axial = dot(dVec, a.circle.normal);
    const radial = len(sub(dVec, scale(a.circle.normal, axial)));
    return Math.hypot(Math.abs(axial), Math.abs(radial - a.circle.radius));
  }
  if (
    a.kind === 'edge' &&
    b.kind === 'edge' &&
    a.isFullCircle &&
    b.isFullCircle &&
    a.circle &&
    b.circle &&
    angleBetweenUnitDeg(a.circle.normal, b.circle.normal) < 1e-4
  ) {
    const n = a.circle.normal;
    const dVec = sub(b.circle.centre, a.circle.centre);
    const axial = dot(dVec, n);
    const dc = len(sub(dVec, scale(n, axial)));
    const r1 = a.circle.radius;
    const r2 = b.circle.radius;
    let inPlaneMin = 0;
    if (dc >= r1 + r2) {
      inPlaneMin = dc - (r1 + r2);
    } else if (dc + Math.min(r1, r2) <= Math.max(r1, r2)) {
      inPlaneMin = Math.max(r1, r2) - Math.min(r1, r2) - dc;
    }
    return Math.hypot(Math.abs(axial), inPlaneMin);
  }

  const cachedA = getCachedPrimitives(a);
  const cachedB = getCachedPrimitives(b);
  const primA = cachedA.prim;
  const primB = cachedB.prim;
  if (primA.count === 0 || primB.count === 0) return 0;

  if (primA.kind === 'points' && primB.kind === 'segments') {
    const [px, py, pz] = [primA.coords[0], primA.coords[1], primA.coords[2]];
    let bestSq = Infinity;
    for (let i = 0; i < primB.count; i++) {
      const o = i * 6;
      const dSq = pointSegmentDistSqScalar(
        px, py, pz,
        primB.coords[o], primB.coords[o + 1], primB.coords[o + 2],
        primB.coords[o + 3], primB.coords[o + 4], primB.coords[o + 5],
      );
      if (dSq < bestSq) bestSq = dSq;
    }
    return Math.sqrt(bestSq);
  }
  if (primB.kind === 'points' && primA.kind === 'segments') {
    return fastMinDistance(b, a);
  }

  if (primA.kind === 'points' && primB.kind === 'triangles') {
    const [px, py, pz] = [primA.coords[0], primA.coords[1], primA.coords[2]];
    let bestSq = Infinity;
    for (let i = 0; i < primB.count; i++) {
      const bo = i * 6;
      const dx = px < primB.boxes[bo] ? primB.boxes[bo] - px : px > primB.boxes[bo + 3] ? px - primB.boxes[bo + 3] : 0;
      const dy = py < primB.boxes[bo + 1] ? primB.boxes[bo + 1] - py : py > primB.boxes[bo + 4] ? py - primB.boxes[bo + 4] : 0;
      const dz = pz < primB.boxes[bo + 2] ? primB.boxes[bo + 2] - pz : pz > primB.boxes[bo + 5] ? pz - primB.boxes[bo + 5] : 0;
      if (dx * dx + dy * dy + dz * dz >= bestSq) continue;
      const o = i * 9;
      const dSq = pointTriangleDistSqScalar(
        px, py, pz,
        primB.coords[o], primB.coords[o + 1], primB.coords[o + 2],
        primB.coords[o + 3], primB.coords[o + 4], primB.coords[o + 5],
        primB.coords[o + 6], primB.coords[o + 7], primB.coords[o + 8],
      );
      if (dSq < bestSq) bestSq = dSq;
    }
    return Math.sqrt(bestSq);
  }
  if (primB.kind === 'points' && primA.kind === 'triangles') {
    return fastMinDistance(b, a);
  }

  if (primA.kind === 'segments' && primB.kind === 'segments') {
    const dSq = minBvhPairDistSq(cachedA, cachedB, (ia, ib) => {
      const ao = ia * 6, bo = ib * 6;
      return segmentSegmentDistSqScalar(
        primA.coords[ao], primA.coords[ao + 1], primA.coords[ao + 2],
        primA.coords[ao + 3], primA.coords[ao + 4], primA.coords[ao + 5],
        primB.coords[bo], primB.coords[bo + 1], primB.coords[bo + 2],
        primB.coords[bo + 3], primB.coords[bo + 4], primB.coords[bo + 5],
      );
    });
    return Math.sqrt(dSq);
  }

  if (primA.kind === 'segments' && primB.kind === 'triangles') {
    const dSq = minBvhPairDistSq(cachedA, cachedB, (ia, ib, overlap) => segmentTriangleDistSqAt(primA.coords, ia, primB.coords, ib, overlap));
    return Math.sqrt(dSq);
  }
  if (primA.kind === 'triangles' && primB.kind === 'segments') {
    const dSq = minBvhPairDistSq(cachedB, cachedA, (ib, ia, overlap) => segmentTriangleDistSqAt(primB.coords, ib, primA.coords, ia, overlap));
    return Math.sqrt(dSq);
  }

  const dSq = minBvhPairDistSq(cachedA, cachedB, (ia, ib, overlap) => triangleTriangleDistSqAt(primA.coords, ia, primB.coords, ib, overlap));
  return Math.sqrt(dSq);
}

function measurePair(
  a: EntityDescriptor,
  b: EntityDescriptor,
  fmtSpec: DisplayFormat,
): QuickMeasurementReadout {
  const { numLen, lenText, angleText } = createFormatters(fmtSpec);

  const minDistance = cleanZero(fastMinDistance(a, b));
  let normalDistance: number | undefined;
  let centerDistance: number | undefined;
  let axisDistance: number | undefined;
  let angle: number | undefined;
  let coaxial: boolean | undefined;
  let delta: Vec3 | undefined;

  const planeA = a.kind === 'face' ? a.plane : undefined;
  const planeB = b.kind === 'face' ? b.plane : undefined;
  const axisA = a.kind === 'face' ? a.axis : undefined;
  const axisB = b.kind === 'face' ? b.axis : undefined;
  const lineA = a.kind === 'edge' ? a.line : undefined;
  const lineB = b.kind === 'edge' ? b.line : undefined;
  const circleA = a.kind === 'edge' ? a.circle : undefined;
  const circleB = b.kind === 'edge' ? b.circle : undefined;

  if (a.kind === 'vertex' && b.kind === 'vertex') {
    delta = [cleanZero(b.at[0] - a.at[0]), cleanZero(b.at[1] - a.at[1]), cleanZero(b.at[2] - a.at[2])];
  }

  // Planar face <-> Planar face
  if (planeA && planeB) {
    angle = angleBetweenUnitDeg(planeA.n, planeB.n);
    if (angle < ANGLE_EPS_DEG) {
      normalDistance = cleanZero(Math.abs(dot(planeA.n, sub(planeB.o, planeA.o))));
    }
  }
  // Straight edge <-> Straight edge
  else if (lineA && lineB) {
    angle = angleBetweenUnitDeg(lineA.dir, lineB.dir);
  }
  // Planar face <-> Straight edge
  else if ((planeA && lineB) || (planeB && lineA)) {
    const plane = (planeA ?? planeB)!;
    const line = (lineA ?? lineB)!;
    const deg = 90 - angleBetweenUnitDeg(plane.n, line.dir);
    angle = deg <= 1e-6 ? 0 : deg;
  }

  // Circle edge <-> Circle edge
  if (circleA && circleB) {
    centerDistance = cleanZero(len(sub(circleB.centre, circleA.centre)));
    const normalAngle = angleBetweenUnitDeg(circleA.normal, circleB.normal);
    angle = normalAngle;
    if (normalAngle < 1e-3) {
      const tol = 1e-3 * Math.max(1, circleA.radius, circleB.radius);
      const radialOff = len(cross(sub(circleB.centre, circleA.centre), circleA.normal));
      coaxial = radialOff <= tol;
    }
  }
  // Cylindrical/revolved face <-> Cylindrical/revolved face
  else if (axisA && axisB) {
    const axisAngle = angleBetweenUnitDeg(axisA.dir, axisB.dir);
    angle = axisAngle;
    const w = sub(axisB.point, axisA.point);
    if (axisAngle < 1e-3) {
      const perp = sub(w, scale(axisA.dir, dot(w, axisA.dir)));
      const offset = cleanZero(len(perp));
      centerDistance = offset;
      const tol = 1e-3 * Math.max(1, axisA.radius ?? 1, axisB.radius ?? 1);
      coaxial = offset <= tol;
    } else {
      const n = unit(cross(axisA.dir, axisB.dir));
      axisDistance = cleanZero(Math.abs(dot(w, n)));
    }
  }
  // Circle edge <-> Cylindrical/revolved face
  else if ((circleA && axisB) || (circleB && axisA)) {
    const circle = (circleA ?? circleB)!;
    const axis = (axisA ?? axisB)!;
    const axisAngle = angleBetweenUnitDeg(circle.normal, axis.dir);
    angle = axisAngle;
    const w = sub(circle.centre, axis.point);
    if (axisAngle < 1e-3) {
      const perp = sub(w, scale(axis.dir, dot(w, axis.dir)));
      const offset = cleanZero(len(perp));
      centerDistance = offset;
      const tol = 1e-3 * Math.max(1, circle.radius, axis.radius ?? 1);
      coaxial = offset <= tol;
    }
  }
  // Planar face <-> Cylindrical/revolved face
  else if ((planeA && axisB) || (planeB && axisA)) {
    const plane = (planeA ?? planeB)!;
    const axis = (axisA ?? axisB)!;
    const deg = 90 - angleBetweenUnitDeg(plane.n, axis.dir);
    angle = deg <= 1e-6 ? 0 : deg;
    if (angle < 1e-3) {
      axisDistance = cleanZero(Math.abs(dot(sub(axis.point, plane.o), plane.n)));
    }
  }
  // Planar face <-> Circle edge
  else if ((planeA && circleB) || (planeB && circleA)) {
    const plane = (planeA ?? planeB)!;
    const circle = (circleA ?? circleB)!;
    angle = angleBetweenUnitDeg(plane.n, circle.normal);
  }
  // Vertex <-> Circle edge
  else if ((a.kind === 'vertex' && circleB) || (b.kind === 'vertex' && circleA)) {
    const vertex = a.kind === 'vertex' ? a : b;
    if (vertex.kind === 'vertex') {
      const circle = (circleA ?? circleB)!;
      centerDistance = cleanZero(len(sub(vertex.at, circle.centre)));
    }
  }

  const parts: string[] = [`Dist ${lenText(minDistance)}`];
  const titleParts: string[] = [`Minimum distance ${lenText(minDistance)}`];

  if (normalDistance !== undefined && Math.abs(normalDistance - minDistance) > 1e-4) {
    parts.push(`Normal ${lenText(normalDistance)}`);
    titleParts.push(`Normal distance ${lenText(normalDistance)}`);
  }

  if (centerDistance !== undefined) {
    const cStr = lenText(centerDistance);
    parts.push(`Ctr ${cStr}${coaxial ? ' (coaxial)' : ''}`);
    titleParts.push(`Center-to-center ${cStr}${coaxial ? ' (coaxial)' : ''}`);
  } else if (axisDistance !== undefined) {
    const axStr = lenText(axisDistance);
    parts.push(`Axis ${axStr}`);
    titleParts.push(`Axis distance ${axStr}`);
  }

  if (delta) {
    const dStr = `Δ(${numLen(delta[0])}, ${numLen(delta[1])}, ${numLen(delta[2])})`;
    parts.push(dStr);
    titleParts.push(`Delta ${dStr} ${fmtSpec.lengthUnitLabel}`);
  }

  if (angle !== undefined && !coaxial) {
    const degStr = angleText(angle);
    parts.push(`∠ ${degStr}`);
    titleParts.push(`Angle ${degStr}`);
  }

  return {
    kind: 'pair',
    unit: fmtSpec.unit,
    text: parts.join(' · '),
    title: titleParts.join(' · '),
    metrics: {
      minDistanceMm: minDistance,
      ...(normalDistance !== undefined ? { normalDistanceMm: normalDistance } : {}),
      ...(centerDistance !== undefined ? { centerDistanceMm: centerDistance } : {}),
      ...(axisDistance !== undefined ? { axisDistanceMm: axisDistance } : {}),
      ...(angle !== undefined ? { angleDeg: angle } : {}),
      ...(coaxial !== undefined ? { coaxial } : {}),
      ...(delta ? { deltaMm: delta } : {}),
    },
  };
}

function buildEdgeDescriptor(mesh: DisplayMesh, edge: DisplayEdge): EntityDescriptor {
  if (edge.straight) {
    const dirVec = sub(edge.b, edge.a);
    const dirLen = len(dirVec);
    return {
      kind: 'edge',
      mesh,
      edge,
      ...(dirLen > 1e-12 ? { line: { a: edge.a, b: edge.b, dir: scale(dirVec, 1 / dirLen) } } : {}),
    };
  }
  const { circle, isFullCircle } = resolveEdgeCircleAndLength(mesh, edge);
  return {
    kind: 'edge',
    mesh,
    edge,
    ...(circle ? { circle, isFullCircle } : {}),
  };
}

function buildFaceDescriptor(mesh: DisplayMesh, face: DisplayFace): EntityDescriptor {
  return {
    kind: 'face',
    mesh,
    face,
    plane: facePlane(face),
    axis: faceAxis(mesh, face),
  };
}

/**
 * Compute a compact, unit-aware Quick Measurement readout for the current viewport selection:
 * - Single edge: length, or diameter/radius + center for circles/arcs
 * - Single face: area, plus diameter if cylindrical/hole
 * - Single vertex: XYZ coordinates
 * - Two entities (vertices/edges/faces/axes): minimum distance, center/axis distance, and angle
 */
export function computeQuickMeasurement({
  doc,
  bodies,
  selection,
}: QuickMeasurementInput): QuickMeasurementReadout | null {
  if (selection.bodies.length > 0 || (selection.sketches?.length ?? 0) > 0) return null;

  const verts = selection.vertices ?? [];
  const edges = selection.edges;
  const faces = selection.faces;
  const total = verts.length + edges.length + faces.length;
  if (total === 0 || total > 2) return null;

  const fmtSpec = resolveDisplayFormat(doc);

  if (total === 1) {
    if (verts.length === 1) {
      const v = verts[0];
      if (!isFiniteVec3(v.at)) return null;
      return measureSingleVertex(v.at, fmtSpec);
    }
    if (edges.length === 1) {
      const sel = edges[0];
      const mesh = bodies[sel.body]?.mesh;
      const edge = mesh?.edges[sel.edge];
      if (!mesh || !edge) return null;
      return measureSingleEdge(mesh, edge, fmtSpec);
    }
    if (faces.length === 1) {
      const sel = faces[0];
      const mesh = bodies[sel.body]?.mesh;
      const face = mesh?.faces[sel.face];
      if (!mesh || !face) return null;
      return measureSingleFace(mesh, face, fmtSpec);
    }
    return null;
  }

  // Two entities
  const descriptors: EntityDescriptor[] = [];
  for (const v of verts) {
    if (!isFiniteVec3(v.at)) return null;
    descriptors.push({ kind: 'vertex', at: v.at });
  }
  for (const eSel of edges) {
    const mesh = bodies[eSel.body]?.mesh;
    const edge = mesh?.edges[eSel.edge];
    if (!mesh || !edge) return null;
    descriptors.push(buildEdgeDescriptor(mesh, edge));
  }
  for (const fSel of faces) {
    const mesh = bodies[fSel.body]?.mesh;
    const face = mesh?.faces[fSel.face];
    if (!mesh || !face) return null;
    descriptors.push(buildFaceDescriptor(mesh, face));
  }

  if (descriptors.length !== 2) return null;
  return measurePair(descriptors[0], descriptors[1], fmtSpec);
}
