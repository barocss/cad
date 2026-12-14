// First-class serializable analytic surface descriptors (issue #912).
//
// Backwards-compatible optional metadata on BrepFace (`face.analytic`) describing exact analytic
// carriers (`plane | cylinder | cone | sphere | torus`) directly at creation time so downstream
// consumers (`analytic-surface.ts`, STEP/Boolean/fillet/shell queries) avoid repeated NURBS
// control-net reverse-engineering while keeping legacy B-rep JSON without `analytic` fully valid.
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { FacetPatch, Point, Surface } from '../types.js';

export type AnalyticSurfaceKind = 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus';

export interface AnalyticPlaneDescriptor {
  readonly kind: 'plane';
  readonly origin: Point;
  /** Unit outward normal of the face. */
  readonly normal: Point;
  readonly xAxis?: Point;
  readonly yAxis?: Point;
}

export interface AnalyticCylinderDescriptor {
  readonly kind: 'cylinder';
  /** A point on the cylinder axis. */
  readonly origin: Point;
  /** Unit axis direction. */
  readonly axis: Point;
  readonly radius: number;
  /** +1 when the face's outward normal points away from the axis, -1 when toward it (a bore). */
  readonly outward: 1 | -1;
}

export interface AnalyticConeDescriptor {
  readonly kind: 'cone';
  /** Reference point on the cone axis (at which the cross-section radius is `radius`; apex when `radius === 0`). */
  readonly origin: Point;
  /** Unit axis direction pointing in the direction of increasing radius. */
  readonly axis: Point;
  /** Cross-section radius at `origin` (>= 0). */
  readonly radius: number;
  /** Cone semi-angle in radians, strictly in (0, pi/2). */
  readonly halfAngle: number;
  /** +1 when the face's outward normal points away from the axis, -1 when toward it. */
  readonly outward: 1 | -1;
}

export interface AnalyticSphereDescriptor {
  readonly kind: 'sphere';
  readonly center: Point;
  readonly radius: number;
  /** +1 when the face's outward normal points away from center, -1 for a spherical cavity. */
  readonly outward: 1 | -1;
}

export interface AnalyticTorusDescriptor {
  readonly kind: 'torus';
  readonly center: Point;
  /** Unit axis of revolution. */
  readonly axis: Point;
  readonly majorRadius: number;
  readonly minorRadius: number;
  /** +1 when the face's outward normal points away from the tube centerline, -1 for a concave fillet/groove. */
  readonly outward: 1 | -1;
}

export type AnalyticSurfaceDescriptor =
  | AnalyticPlaneDescriptor
  | AnalyticCylinderDescriptor
  | AnalyticConeDescriptor
  | AnalyticSphereDescriptor
  | AnalyticTorusDescriptor;

const finitePoint = (p: readonly number[]): p is Point =>
  Array.isArray(p) && p.length === 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);

const nz = (x: number): number => (x === 0 ? 0 : x);
const clonePoint = (p: readonly number[]): Point => [nz(p[0]), nz(p[1]), nz(p[2])];

function safeUnit(v: readonly number[]): Point | null {
  if (!finitePoint(v)) return null;
  const l = len(v);
  if (!(l > 1e-15)) return null;
  return [nz(v[0] / l), nz(v[1] / l), nz(v[2] / l)];
}

export function analyticPlane(origin: Point, normal: Point, xAxis?: Point, yAxis?: Point): AnalyticPlaneDescriptor {
  const n = unit(normal);
  const x = xAxis ? safeUnit(xAxis) : null;
  const y = yAxis ? safeUnit(yAxis) : null;
  const ortho = x && Math.abs(dot(x, n)) < 1e-6;
  return {
    kind: 'plane',
    origin: clonePoint(origin),
    normal: clonePoint(n),
    ...(ortho ? { xAxis: x, yAxis: y && Math.abs(dot(y, n)) < 1e-6 && Math.abs(dot(y, x)) < 1e-6 ? y : unit(cross(n, x)) } : {}),
  };
}

export function analyticCylinder(origin: Point, axis: Point, radius: number, outward: 1 | -1): AnalyticCylinderDescriptor {
  return { kind: 'cylinder', origin: clonePoint(origin), axis: clonePoint(unit(axis)), radius, outward };
}

export function analyticCone(origin: Point, axis: Point, radius: number, halfAngle: number, outward: 1 | -1): AnalyticConeDescriptor {
  return { kind: 'cone', origin: clonePoint(origin), axis: clonePoint(unit(axis)), radius, halfAngle, outward };
}

export function analyticSphere(center: Point, radius: number, outward: 1 | -1): AnalyticSphereDescriptor {
  return { kind: 'sphere', center: clonePoint(center), radius, outward };
}

export function analyticTorus(center: Point, axis: Point, majorRadius: number, minorRadius: number, outward: 1 | -1): AnalyticTorusDescriptor {
  return { kind: 'torus', center: clonePoint(center), axis: clonePoint(unit(axis)), majorRadius, minorRadius, outward };
}

/** Reverses the outward normal orientation of an analytic descriptor (e.g. when flipping face sense or building a void shell). */
export function flipAnalyticDescriptor(d: AnalyticSurfaceDescriptor): AnalyticSurfaceDescriptor {
  if (d.kind === 'plane') {
    const normal: Point = [nz(-d.normal[0]), nz(-d.normal[1]), nz(-d.normal[2])];
    return {
      kind: 'plane',
      origin: clonePoint(d.origin),
      normal,
      ...(d.xAxis ? { xAxis: clonePoint(d.xAxis) } : {}),
      ...(d.yAxis ? { yAxis: [nz(-d.yAxis[0]), nz(-d.yAxis[1]), nz(-d.yAxis[2])] as Point } : {}),
    };
  }
  const outward: 1 | -1 = d.outward === 1 ? -1 : 1;
  return { ...d, outward };
}

/**
 * Applies an invertible 3x3 affine map x' = M*x + t to an analytic descriptor.
 * Planes are preserved under any invertible affine map (outward normal maps via M^-T).
 * Circular quadrics/tori (cylinder, cone, sphere, torus) are preserved under similarity maps
 * (rotation/reflection times uniform positive scale) and return `undefined` under non-uniform
 * scale or shear so callers gracefully fall back to NURBS.
 */
export function transformAnalyticDescriptor(
  d: AnalyticSurfaceDescriptor,
  map: { readonly matrix: readonly [number, number, number, number, number, number, number, number, number]; readonly offset?: readonly [number, number, number] },
): AnalyticSurfaceDescriptor | undefined {
  const m = map.matrix, t = map.offset ?? [0, 0, 0];
  const det =
    m[0] * (m[4] * m[8] - m[5] * m[7])
    - m[1] * (m[3] * m[8] - m[5] * m[6])
    + m[2] * (m[3] * m[7] - m[4] * m[6]);
  if (!(Number.isFinite(det) && Math.abs(det) > 1e-30)) return undefined;
  const pt = (p: readonly number[]): Point => [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + t[0],
    m[3] * p[0] + m[4] * p[1] + m[5] * p[2] + t[1],
    m[6] * p[0] + m[7] * p[1] + m[8] * p[2] + t[2],
  ];
  const vec = (v: readonly number[]): Point => [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
  if (d.kind === 'plane') {
    // Outward normal transforms by M^-T = (1 / det) * cofactor(M), preserving the outward half-space
    // regardless of whether det > 0 (proper) or det < 0 (reflection).
    const c00 = m[4] * m[8] - m[5] * m[7], c01 = -(m[3] * m[8] - m[5] * m[6]), c02 = m[3] * m[7] - m[4] * m[6];
    const c10 = -(m[1] * m[8] - m[2] * m[7]), c11 = m[0] * m[8] - m[2] * m[6], c12 = -(m[0] * m[7] - m[1] * m[6]);
    const c20 = m[1] * m[5] - m[2] * m[4], c21 = -(m[0] * m[5] - m[2] * m[3]), c22 = m[0] * m[4] - m[1] * m[3];
    const invDet = 1 / det;
    const rawN: Point = [
      (c00 * d.normal[0] + c01 * d.normal[1] + c02 * d.normal[2]) * invDet,
      (c10 * d.normal[0] + c11 * d.normal[1] + c12 * d.normal[2]) * invDet,
      (c20 * d.normal[0] + c21 * d.normal[1] + c22 * d.normal[2]) * invDet,
    ];
    const normal = safeUnit(rawN);
    if (!normal) return undefined;
    const x = d.xAxis ? safeUnit(vec(d.xAxis)) : null;
    const y = d.yAxis ? safeUnit(vec(d.yAxis)) : null;
    const ortho = x && Math.abs(dot(x, normal)) < 1e-6;
    return {
      kind: 'plane',
      origin: pt(d.origin),
      normal,
      ...(ortho ? { xAxis: x, yAxis: y && Math.abs(dot(y, normal)) < 1e-6 && Math.abs(dot(y, x)) < 1e-6 ? y : unit(cross(normal, x)) } : {}),
    };
  }
  // Axisymmetric radial scaling preserves circular cylinders (e.g. uniform XY scale with independent Z scale).
  if (d.kind === 'cylinder') {
    const axis = safeUnit(vec(d.axis));
    if (!axis) return undefined;
    const a0 = d.axis;
    const ref: Point = Math.abs(a0[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e1 = safeUnit(cross(a0, ref));
    if (!e1) return undefined;
    const e2 = unit(cross(a0, e1));
    const me1 = vec(e1), me2 = vec(e2);
    const l1 = len(me1), l2 = len(me2);
    if (!(l1 > 0 && l2 > 0)) return undefined;
    const radialTol = 1e-7 * Math.max(l1, l2);
    if (Math.abs(l1 - l2) <= radialTol
      && Math.abs(dot(me1, me2)) <= radialTol * Math.max(l1, l2)
      && Math.abs(dot(me1, axis)) <= radialTol
      && Math.abs(dot(me2, axis)) <= radialTol) {
      return { kind: 'cylinder', origin: clonePoint(pt(d.origin)), axis, radius: d.radius * (l1 + l2) / 2, outward: d.outward };
    }
    return undefined;
  }
  // Check that M is a similarity transform: M^T * M = k^2 * I.
  const c0: Point = [m[0], m[3], m[6]], c1: Point = [m[1], m[4], m[7]], c2: Point = [m[2], m[5], m[8]];
  const s0 = dot(c0, c0), s1 = dot(c1, c1), s2 = dot(c2, c2);
  const k2 = (s0 + s1 + s2) / 3;
  if (!(k2 > 0)) return undefined;
  const tol = 1e-7 * k2;
  if (Math.abs(s0 - k2) > tol || Math.abs(s1 - k2) > tol || Math.abs(s2 - k2) > tol) return undefined;
  if (Math.abs(dot(c0, c1)) > tol || Math.abs(dot(c0, c2)) > tol || Math.abs(dot(c1, c2)) > tol) return undefined;
  const k = Math.sqrt(k2);
  if (d.kind === 'sphere') {
    return { kind: 'sphere', center: pt(d.center), radius: d.radius * k, outward: d.outward };
  }
  const axis = safeUnit(vec(d.axis));
  if (!axis) return undefined;
  if (d.kind === 'cone') {
    return { kind: 'cone', origin: pt(d.origin), axis, radius: d.radius * k, halfAngle: d.halfAngle, outward: d.outward };
  }
  return { kind: 'torus', center: pt(d.center), axis, majorRadius: d.majorRadius * k, minorRadius: d.minorRadius * k, outward: d.outward };
}

/** Validates structural well-formedness of an analytic surface descriptor; returns null when valid. */
export function validateAnalyticDescriptor(d: AnalyticSurfaceDescriptor): string | null {
  if (!d || typeof d !== 'object') return 'analytic descriptor must be an object';
  switch (d.kind) {
    case 'plane': {
      if (!finitePoint(d.origin)) return 'plane origin must be finite';
      if (!finitePoint(d.normal) || Math.abs(len(d.normal) - 1) > 1e-3) return 'plane normal must be a unit vector';
      if (d.xAxis !== undefined && (!finitePoint(d.xAxis) || Math.abs(len(d.xAxis) - 1) > 1e-3)) return 'plane xAxis must be a unit vector';
      if (d.yAxis !== undefined && (!finitePoint(d.yAxis) || Math.abs(len(d.yAxis) - 1) > 1e-3)) return 'plane yAxis must be a unit vector';
      return null;
    }
    case 'cylinder': {
      if (!finitePoint(d.origin)) return 'cylinder origin must be finite';
      if (!finitePoint(d.axis) || Math.abs(len(d.axis) - 1) > 1e-3) return 'cylinder axis must be a unit vector';
      if (!(typeof d.radius === 'number' && Number.isFinite(d.radius) && d.radius > 0)) return 'cylinder radius must be positive';
      if (d.outward !== 1 && d.outward !== -1) return 'cylinder outward must be 1 or -1';
      return null;
    }
    case 'cone': {
      if (!finitePoint(d.origin)) return 'cone origin must be finite';
      if (!finitePoint(d.axis) || Math.abs(len(d.axis) - 1) > 1e-3) return 'cone axis must be a unit vector';
      if (!(typeof d.radius === 'number' && Number.isFinite(d.radius) && d.radius >= 0)) return 'cone radius must be non-negative';
      if (!(typeof d.halfAngle === 'number' && Number.isFinite(d.halfAngle) && d.halfAngle > 0 && d.halfAngle < Math.PI / 2)) return 'cone halfAngle must be in (0, pi/2)';
      if (d.outward !== 1 && d.outward !== -1) return 'cone outward must be 1 or -1';
      return null;
    }
    case 'sphere': {
      if (!finitePoint(d.center)) return 'sphere center must be finite';
      if (!(typeof d.radius === 'number' && Number.isFinite(d.radius) && d.radius > 0)) return 'sphere radius must be positive';
      if (d.outward !== 1 && d.outward !== -1) return 'sphere outward must be 1 or -1';
      return null;
    }
    case 'torus': {
      if (!finitePoint(d.center)) return 'torus center must be finite';
      if (!finitePoint(d.axis) || Math.abs(len(d.axis) - 1) > 1e-3) return 'torus axis must be a unit vector';
      if (!(typeof d.majorRadius === 'number' && Number.isFinite(d.majorRadius) && d.majorRadius > 0)) return 'torus majorRadius must be positive';
      if (!(typeof d.minorRadius === 'number' && Number.isFinite(d.minorRadius) && d.minorRadius > 0)) return 'torus minorRadius must be positive';
      if (d.outward !== 1 && d.outward !== -1) return 'torus outward must be 1 or -1';
      return null;
    }
    default:
      return `unknown analytic descriptor kind ${String((d as { kind?: unknown }).kind)}`;
  }
}

/** Derives a plane descriptor from a 2x2 bilinear NURBS patch and its face sense. */
export function planeDescriptorFromBilinear(surface: Surface, sense: 'forward' | 'reversed'): AnalyticPlaneDescriptor | undefined {
  if (surface.degreeU !== 1 || surface.degreeV !== 1 || surface.controlPoints.length !== 2 || surface.controlPoints[0]?.length !== 2) return undefined;
  const [[p00, p01], [p10, p11]] = surface.controlPoints as Point[][];
  const e1 = safeUnit(sub(p10, p00));
  const raw = cross(add(sub(p10, p00), sub(p11, p01)), add(sub(p01, p00), sub(p11, p10)));
  const n0 = safeUnit(raw);
  if (!e1 || !n0) return undefined;
  const sign = sense === 'forward' ? 1 : -1;
  const normal = clonePoint(scale(n0, sign));
  const span = Math.max(1, len(sub(p10, p00)), len(sub(p01, p00)));
  if (Math.abs(dot(sub(p11, p00), normal)) > 1e-6 * span) return undefined;
  return { kind: 'plane', origin: clonePoint(p00), normal, xAxis: e1, yAxis: clonePoint(unit(cross(normal, e1))) };
}

/**
 * Thin hook for analytic-boolean stitch: derives the exact output analytic descriptor for a
 * stitched face piece without duplicating descriptor logic inside analytic-boolean.ts.
 */
export function analyticDescriptorForPiece(
  surf:
    | { readonly kind: 'plane'; readonly o: Point; readonly n: Point; readonly e1: Point; readonly e2: Point }
    | { readonly kind: 'cylinder'; readonly c: Point; readonly a: Point; readonly r: number; readonly s: 1 | -1 }
    | { readonly kind: 'nurbs' },
  out: 1 | -1,
  inherited?: AnalyticSurfaceDescriptor,
  surface?: Surface,
): AnalyticSurfaceDescriptor | undefined {
  if (surf.kind === 'plane') {
    const normal = out > 0 ? clonePoint(surf.n) : clonePoint([-surf.n[0], -surf.n[1], -surf.n[2]]);
    const yAxis = out > 0 ? clonePoint(surf.e2) : clonePoint([-surf.e2[0], -surf.e2[1], -surf.e2[2]]);
    const origin = surface && surface.degreeU === 1 && surface.degreeV === 1 && surface.controlPoints.length === 2 && surface.controlPoints[0]?.length === 2
      ? clonePoint(surface.controlPoints[0][0])
      : clonePoint(surf.o);
    return { kind: 'plane', origin, normal, xAxis: clonePoint(surf.e1), yAxis };
  }
  if (surf.kind === 'cylinder') {
    const outward: 1 | -1 = surf.s * out > 0 ? 1 : -1;
    let origin = clonePoint(surf.c);
    if (surface && surface.controlPoints.length > 0 && surface.controlPoints[0]?.length > 0) {
      const p00 = surface.controlPoints[0][0] as Point;
      const along = dot(sub(p00, surf.c), surf.a);
      origin = clonePoint([surf.c[0] + surf.a[0] * along, surf.c[1] + surf.a[1] * along, surf.c[2] + surf.a[2] * along]);
    }
    return { kind: 'cylinder', origin, axis: clonePoint(surf.a), radius: surf.r, outward };
  }
  if (!inherited) return undefined;
  return out > 0 ? inherited : flipAnalyticDescriptor(inherited);
}

/** Returns a face's first-class analytic descriptor when recorded (null if absent). */
export function analyticOfFace(
  face: { readonly surface: Surface | FacetPatch; readonly analytic?: AnalyticSurfaceDescriptor },
): AnalyticSurfaceDescriptor | null {
  return face.analytic ?? null;
}

/**
 * Exact non-negative Euclidean distance (mm) from 3D point `pt` to an analytic surface carrier
 * across all 5 analytic surface families (`plane | cylinder | cone | sphere | torus`).
 *
 * For a single-nappe cone (`radius >= 0` at `origin`, increasing along `+axis`), projects `(r, zFromApex)`
 * onto the positive generator ray `(sin α, cos α)`: points with generator parameter `s <= 0` return
 * exact Euclidean distance to the apex, while `s > 0` returns perpendicular distance to the generator —
 * yielding a C¹-continuous exact distance field to the positive nappe everywhere in R³ while staying
 * strictly positive on the opposite nappe.
 */
export function pointOnAnalyticSurfaceDist(desc: AnalyticSurfaceDescriptor, pt: Point): number {
  if (!finitePoint(pt)) return Infinity;
  switch (desc.kind) {
    case 'plane': {
      const n = safeUnit(desc.normal);
      if (!n) return Infinity;
      return Math.abs(dot(sub(pt, desc.origin), n));
    }
    case 'cylinder': {
      const a = safeUnit(desc.axis);
      if (!a || !(desc.radius > 0)) return Infinity;
      const rel = sub(pt, desc.origin);
      const perp = sub(rel, scale(a, dot(rel, a)));
      return Math.abs(len(perp) - desc.radius);
    }
    case 'cone': {
      const a = safeUnit(desc.axis);
      if (!a || !(desc.radius >= 0) || !(desc.halfAngle > 0 && desc.halfAngle < Math.PI / 2)) return Infinity;
      const tanA = Math.tan(desc.halfAngle);
      const cosA = Math.cos(desc.halfAngle);
      const sinA = Math.sin(desc.halfAngle);
      const rel = sub(pt, desc.origin);
      const axial = dot(rel, a);
      const radial = len(sub(rel, scale(a, axial)));
      const zFromApex = axial + desc.radius / tanA;
      const s = zFromApex * cosA + radial * sinA;
      return s <= 0 ? Math.hypot(zFromApex, radial) : Math.abs(radial * cosA - zFromApex * sinA);
    }
    case 'sphere': {
      if (!(desc.radius > 0)) return Infinity;
      return Math.abs(len(sub(pt, desc.center)) - desc.radius);
    }
    case 'torus': {
      const a = safeUnit(desc.axis);
      if (!a || !(desc.majorRadius > 0) || !(desc.minorRadius > 0)) return Infinity;
      const rel = sub(pt, desc.center);
      const axial = dot(rel, a);
      const radial = len(sub(rel, scale(a, axial)));
      return Math.abs(Math.hypot(radial - desc.majorRadius, axial) - desc.minorRadius);
    }
  }
}

export interface SameAnalyticCarrierOptions {
  /** Angular cosine tolerance `1 - |dot|` for plane normals and quadric/torus axes (default `1e-4`). */
  readonly angleTol?: number;
  /** Cone half-angle tolerance in radians (default `1e-3`). */
  readonly halfAngleTol?: number;
  /** Require same normal/outward orientation sense (default `false` for unsigned carrier equivalence). */
  readonly checkOrientation?: boolean;
}

/**
 * Single-Source-of-Truth analytic surface carrier equivalence across all 5 analytic families
 * (`plane | cylinder | cone | sphere | torus`), verifying coaxiality, radius/half-angle parity,
 * and normal carrier shift within `tol` mm.
 */
export function sameAnalyticCarrier(
  a: AnalyticSurfaceDescriptor,
  b: AnalyticSurfaceDescriptor,
  tol: number,
  options: SameAnalyticCarrierOptions = {},
): boolean {
  if (a.kind !== b.kind) return false;
  if (!(Number.isFinite(tol) && tol >= 0)) return false;
  const angleTol = options.angleTol ?? 1e-4;
  const halfAngleTol = options.halfAngleTol ?? 1e-3;
  const checkOrientation = options.checkOrientation === true;

  switch (a.kind) {
    case 'plane': {
      const pb = b as AnalyticPlaneDescriptor;
      const nA = safeUnit(a.normal);
      const nB = safeUnit(pb.normal);
      if (!nA || !nB) return false;
      const d = dot(nA, nB);
      if (checkOrientation ? d < 1 - angleTol : Math.abs(d) < 1 - angleTol) return false;
      return Math.abs(dot(sub(pb.origin, a.origin), nA)) <= tol;
    }
    case 'cylinder': {
      const cb = b as AnalyticCylinderDescriptor;
      if (checkOrientation && a.outward !== cb.outward) return false;
      const axA = safeUnit(a.axis);
      const axB = safeUnit(cb.axis);
      if (!axA || !axB) return false;
      if (Math.abs(dot(axA, axB)) < 1 - angleTol) return false;
      if (Math.abs(a.radius - cb.radius) > tol) return false;
      const diff = sub(cb.origin, a.origin);
      const perp = sub(diff, scale(axA, dot(diff, axA)));
      return len(perp) <= tol;
    }
    case 'cone': {
      const kb = b as AnalyticConeDescriptor;
      if (checkOrientation && a.outward !== kb.outward) return false;
      const axA = safeUnit(a.axis);
      const axB = safeUnit(kb.axis);
      if (!axA || !axB) return false;
      // Cone descriptor axis always points in the direction of increasing radius.
      if (dot(axA, axB) < 1 - angleTol) return false;
      if (Math.abs(a.halfAngle - kb.halfAngle) > halfAngleTol) return false;
      const originDiff = sub(kb.origin, a.origin);
      const axisPerp = sub(originDiff, scale(axA, dot(originDiff, axA)));
      if (len(axisPerp) > tol) return false;
      const hAtA = dot(sub(a.origin, kb.origin), axB);
      const candRadAtA = kb.radius + hAtA * Math.tan(kb.halfAngle);
      const normalShift = Math.abs(candRadAtA - a.radius) * Math.cos(a.halfAngle);
      return normalShift <= tol;
    }
    case 'sphere': {
      const sb = b as AnalyticSphereDescriptor;
      if (checkOrientation && a.outward !== sb.outward) return false;
      if (Math.abs(a.radius - sb.radius) > tol) return false;
      return len(sub(a.center, sb.center)) <= tol;
    }
    case 'torus': {
      const tb = b as AnalyticTorusDescriptor;
      if (checkOrientation && a.outward !== tb.outward) return false;
      const axA = safeUnit(a.axis);
      const axB = safeUnit(tb.axis);
      if (!axA || !axB) return false;
      if (Math.abs(dot(axA, axB)) < 1 - angleTol) return false;
      if (Math.abs(a.majorRadius - tb.majorRadius) > tol) return false;
      if (Math.abs(a.minorRadius - tb.minorRadius) > tol) return false;
      return len(sub(a.center, tb.center)) <= tol;
    }
  }
}
