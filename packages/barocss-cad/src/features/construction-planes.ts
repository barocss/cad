import { KernelError } from '../core/barocss-error.js';
import {
  curveDomain,
  evaluateCurve,
  evaluateSurface,
  surfaceDomain,
} from '../core/math.js';
import { add, cross, dist, dot, len, lerp, scale, sub, unit } from '../core/vec3.js';
import { type Brep, type BrepEdge, type BrepFace, type BrepVertex } from '../brep/brep-core.js';
import { canonicalFrame, readFaceGeometry } from '../brep/analytic-surface.js';
import { revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import type { Point, Surface } from '../types.js';

export const ConstructionPlaneDiagnosticCode = Object.freeze({
  TANGENT_PLANE_SURFACE: 'TANGENT_PLANE_SURFACE',
  TANGENT_PLANE_NO_SOLUTION: 'TANGENT_PLANE_NO_SOLUTION',
  TANGENT_PLANE_NOT_PARALLEL: 'TANGENT_PLANE_NOT_PARALLEL',
  PLANE_AT_ANGLE_AXIS: 'PLANE_AT_ANGLE_AXIS',
  PLANE_AT_ANGLE_PERPENDICULAR: 'PLANE_AT_ANGLE_PERPENDICULAR',
  THREE_POINT_PLANE_COINCIDENT: 'THREE_POINT_PLANE_COINCIDENT',
  THREE_POINT_PLANE_COLLINEAR: 'THREE_POINT_PLANE_COLLINEAR',
  MIDPLANE_NOT_PLANAR: 'MIDPLANE_NOT_PLANAR',
  MIDPLANE_COINCIDENT: 'MIDPLANE_COINCIDENT',
  INVALID_INPUT: 'INVALID_INPUT',
} as const);

export type ConstructionPlaneDiagnosticCode =
  typeof ConstructionPlaneDiagnosticCode[keyof typeof ConstructionPlaneDiagnosticCode];

export class ConstructionPlaneError extends KernelError {
  readonly code: ConstructionPlaneDiagnosticCode;
  readonly details: { readonly diagnosticCode: ConstructionPlaneDiagnosticCode };

  constructor(code: ConstructionPlaneDiagnosticCode, message: string) {
    const normalized = message.startsWith(`[${code}]`) ? message : `[${code}] ${message.replace(/^\[[A-Z0-9_]+\]\s*/, '')}`;
    super(normalized, {
      code,
      details: { diagnosticCode: code },
    });
    this.name = 'ConstructionPlaneError';
    this.code = code;
    this.details = { diagnosticCode: code };
  }
}

export interface ConstructionPlaneFrame {
  readonly origin: Point;
  readonly normal: Point;
  readonly xAxis: Point;
}

export type CurvedSurfaceCarrier =
  | {
      readonly kind: 'cylinder';
      readonly origin: Point;
      readonly axis: Point;
      readonly radius: number;
      readonly outward: 1 | -1;
      readonly sMid: number;
    }
  | {
      readonly kind: 'cone';
      readonly origin: Point;
      readonly axis: Point;
      readonly radius: number;
      readonly halfAngle: number;
      readonly outward: 1 | -1;
      readonly sMid: number;
    }
  | {
      readonly kind: 'sphere';
      readonly center: Point;
      readonly radius: number;
      readonly outward: 1 | -1;
    };

export interface PlanarSupport {
  readonly origin: Point;
  readonly normal: Point;
  readonly xAxis: Point;
}

export interface AxisLine {
  readonly origin: Point;
  readonly direction: Point;
}

export interface TangentPlaneOptions {
  readonly angle?: number;
  readonly elevation?: number;
  readonly referencePoint?: Point;
  readonly parallelPlane?: { readonly origin?: Point; readonly normal: Point };
  readonly flip?: boolean;
  readonly toleranceMm?: number;
}

export interface TangentPlaneResult {
  readonly plane: ConstructionPlaneFrame;
  readonly contactPoint: Point;
  readonly angle: number;
}

export interface PlaneAtAngleOptions {
  readonly axis: AxisLine;
  readonly angle: number;
  readonly referencePlane?: { readonly origin?: Point; readonly normal: Point; readonly xAxis?: Point };
  readonly flip?: boolean;
  readonly toleranceMm?: number;
}

export interface PlaneAtAngleResult {
  readonly plane: ConstructionPlaneFrame;
  readonly axis: AxisLine;
  readonly angle: number;
}

export interface ThreePointPlaneOptions {
  readonly points: readonly [Point, Point, Point];
  readonly flip?: boolean;
  readonly toleranceMm?: number;
}

export interface ThreePointPlaneResult {
  readonly plane: ConstructionPlaneFrame;
  readonly points: readonly [Point, Point, Point];
}

export interface MidplaneOptions {
  readonly a: { readonly origin: Point; readonly normal: Point };
  readonly b: { readonly origin: Point; readonly normal: Point };
  readonly alternate?: boolean;
  readonly flip?: boolean;
  readonly toleranceMm?: number;
}

export interface MidplaneResult {
  readonly plane: ConstructionPlaneFrame;
  readonly parallel: boolean;
}

const DEFAULT_TOL = 1e-6;

function assertFinitePoint(p: unknown, label: string): Point {
  if (!Array.isArray(p) || p.length !== 3 || !p.every(v => typeof v === 'number' && Number.isFinite(v))) {
    throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, `[INVALID_INPUT] ${label} must be a finite [x, y, z] point.`);
  }
  return [p[0], p[1], p[2]];
}

function assertFiniteUnit(v: unknown, label: string, code: ConstructionPlaneDiagnosticCode): Point {
  const p = assertFinitePoint(v, label);
  const l = len(p);
  if (l <= 1e-12) {
    throw new ConstructionPlaneError(code, `[${code}] ${label} must be non-zero.`);
  }
  return scale(p, 1 / l);
}

/** Build a right-handed plane frame with unit normal and orthogonal unit xAxis. */
export function buildOrthonormalPlaneFrame(origin: Point, normal: Point, preferredX?: Point): ConstructionPlaneFrame {
  const nLen = len(normal);
  if (!Number.isFinite(nLen) || nLen <= 1e-12) {
    throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, '[INVALID_INPUT] Plane normal must be non-zero.');
  }
  const n = scale(normal, 1 / nLen);

  let xAxis: Point | null = null;
  if (preferredX) {
    const xProj = sub(preferredX, scale(n, dot(preferredX, n)));
    const xLen = len(xProj);
    if (xLen > 1e-9) xAxis = scale(xProj, 1 / xLen);
  }
  if (!xAxis) {
    const cand: Point = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const xProj = sub(cand, scale(n, dot(cand, n)));
    const xLen = len(xProj);
    if (xLen > 1e-9) {
      xAxis = scale(xProj, 1 / xLen);
    } else {
      xAxis = unit(canonicalFrame(n).e1);
    }
  }
  return {
    origin: [origin[0], origin[1], origin[2]],
    normal: n,
    xAxis,
  };
}

export function resolveBrepFacesByNames(brep: Brep, faceNames: readonly string[], role: string): BrepFace[] {
  if (!Array.isArray(faceNames) || faceNames.length === 0) {
    throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, `[INVALID_INPUT] ${role}: at least one face name is required.`);
  }
  const found: BrepFace[] = [];
  const seen = new Set<string>();
  for (const name of faceNames) {
    if (typeof name !== 'string' || !name) {
      throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, `[INVALID_INPUT] ${role}: face name must be a non-empty string.`);
    }
    let matches = brep.faces.filter(f => f.name === name || f.id === name);
    if (matches.length === 0) {
      matches = brep.faces.filter(f => f.name !== undefined && f.name.split('#')[0] === name);
    }
    if (matches.length === 0) {
      throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, `[INVALID_INPUT] ${role}: face '${name}' was not found.`);
    }
    for (const face of matches) {
      if (!seen.has(face.id)) {
        seen.add(face.id);
        found.push(face);
      }
    }
  }
  return found;
}

export function resolveBrepEdgeByName(brep: Brep, edgeName: string, role: string): BrepEdge {
  if (typeof edgeName !== 'string' || !edgeName) {
    throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, `[INVALID_INPUT] ${role}: edge name must be a non-empty string.`);
  }
  let matches = brep.edges.filter(e => e.name === edgeName || e.id === edgeName);
  if (matches.length === 0) {
    matches = brep.edges.filter(e => e.name !== undefined && e.name.split('#')[0] === edgeName);
  }
  if (matches.length !== 1) {
    throw new ConstructionPlaneError(
      ConstructionPlaneDiagnosticCode.PLANE_AT_ANGLE_AXIS,
      matches.length > 1 ? `[PLANE_AT_ANGLE_AXIS] ${role}: edge '${edgeName}' is ambiguous.` : `[PLANE_AT_ANGLE_AXIS] ${role}: edge '${edgeName}' was not found.`,
    );
  }
  return matches[0];
}

export function resolveBrepVertexById(brep: Brep, vertexId: string, role: string): BrepVertex {
  if (typeof vertexId !== 'string' || !vertexId) {
    throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, `[INVALID_INPUT] ${role}: vertex id must be a non-empty string.`);
  }
  const match = brep.vertices.find(v => v.id === vertexId);
  if (!match) {
    throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, `[INVALID_INPUT] ${role}: vertex '${vertexId}' was not found.`);
  }
  return match;
}

function collectFaceSamplePoints(brep: Brep, face: BrepFace): Point[] {
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertexById = new Map(brep.vertices.map(v => [v.id, v]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));

  const pts: Point[] = [];
  const seenVert = new Set<string>();
  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    for (const coedgeId of loop.coedges) {
      const coedge = coedgeById.get(coedgeId);
      if (!coedge) continue;
      const edge = edgeById.get(coedge.edge);
      if (!edge) continue;
      for (const vid of edge.vertices) {
        if (!seenVert.has(vid)) {
          seenVert.add(vid);
          const v = vertexById.get(vid);
          if (v) pts.push(v.point);
        }
      }
      const [t0, t1] = curveDomain(edge.curve);
      pts.push(evaluateCurve(edge.curve, 0.5 * (t0 + t1)));
    }
  }
  if (face.surface.kind !== 'facets') {
    const dom = surfaceDomain(face.surface);
    pts.push(evaluateSurface(face.surface, 0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1])));
  }
  return pts;
}

function surfaceNormalAt(surface: Surface, sense: 'forward' | 'reversed', u: number, v: number): Point | null {
  const dom = surfaceDomain(surface);
  const duSpan = Math.max(1e-7, (dom.u[1] - dom.u[0]) * 1e-4);
  const dvSpan = Math.max(1e-7, (dom.v[1] - dom.v[0]) * 1e-4);
  const u0 = Math.max(dom.u[0], u - duSpan);
  const u1 = Math.min(dom.u[1], u + duSpan);
  const v0 = Math.max(dom.v[0], v - dvSpan);
  const v1 = Math.min(dom.v[1], v + dvSpan);
  if (u1 <= u0 || v1 <= v0) return null;
  const du = scale(sub(evaluateSurface(surface, u1, v), evaluateSurface(surface, u0, v)), 1 / (u1 - u0));
  const dv = scale(sub(evaluateSurface(surface, u, v1), evaluateSurface(surface, u, v0)), 1 / (v1 - v0));
  const n = cross(du, dv);
  const nLen = len(n);
  if (nLen <= 1e-12) return null;
  const oriented = scale(n, (sense === 'reversed' ? -1 : 1) / nLen);
  return oriented;
}

function axialMidpointOnPoints(origin: Point, axis: Point, points: readonly Point[]): number {
  if (points.length === 0) return 0;
  let minS = Infinity;
  let maxS = -Infinity;
  for (const p of points) {
    const s = dot(sub(p, origin), axis);
    if (s < minS) minS = s;
    if (s > maxS) maxS = s;
  }
  if (!Number.isFinite(minS) || !Number.isFinite(maxS)) return 0;
  return 0.5 * (minS + maxS);
}

function sameLine(o1: Point, a1: Point, o2: Point, a2: Point, tol: number): boolean {
  const dotA = dot(a1, a2);
  if (Math.abs(Math.abs(dotA) - 1) > 1e-5) return false;
  const diff = sub(o2, o1);
  const perp = sub(diff, scale(a1, dot(diff, a1)));
  return len(perp) <= Math.max(tol * 100, 1e-4);
}

function carrierMatches(a: CurvedSurfaceCarrier, b: CurvedSurfaceCarrier, tol: number): boolean {
  if (a.kind !== b.kind || a.outward !== b.outward) return false;
  if (a.kind === 'sphere' && b.kind === 'sphere') {
    return dist(a.center, b.center) <= Math.max(tol * 100, 1e-4) && Math.abs(a.radius - b.radius) <= Math.max(tol * 100, 1e-4);
  }
  if (a.kind === 'cylinder' && b.kind === 'cylinder') {
    return sameLine(a.origin, a.axis, b.origin, b.axis, tol) && Math.abs(a.radius - b.radius) <= Math.max(tol * 100, 1e-4);
  }
  if (a.kind === 'cone' && b.kind === 'cone') {
    if (dot(a.axis, b.axis) < 1 - 1e-5) return false;
    if (Math.abs(a.halfAngle - b.halfAngle) > 1e-5) return false;
    if (!sameLine(a.origin, a.axis, b.origin, b.axis, tol)) return false;
    const sDiff = dot(sub(b.origin, a.origin), a.axis);
    const rExpectedAtB = a.radius + sDiff * Math.tan(a.halfAngle);
    return Math.abs(rExpectedAtB - b.radius) <= Math.max(tol * 100, 1e-4);
  }
  return false;
}

export function extractCurvedSurfaceCarrier(
  brep: Brep,
  faceNames: readonly string[],
  toleranceMm = DEFAULT_TOL,
): CurvedSurfaceCarrier {
  const faces = resolveBrepFacesByNames(brep, faceNames, 'Tangent plane');
  const carriers: CurvedSurfaceCarrier[] = [];
  const allPoints: Point[] = [];

  for (const face of faces) {
    const pts = collectFaceSamplePoints(brep, face);
    allPoints.push(...pts);

    const analytic = face.analytic;
    if (analytic) {
      if (analytic.kind === 'cylinder') {
        const axis = unit(analytic.axis);
        carriers.push({
          kind: 'cylinder',
          origin: analytic.origin,
          axis,
          radius: analytic.radius,
          outward: analytic.outward,
          sMid: axialMidpointOnPoints(analytic.origin, axis, pts),
        });
        continue;
      }
      if (analytic.kind === 'cone') {
        const axis = unit(analytic.axis);
        let sMid = axialMidpointOnPoints(analytic.origin, axis, pts);
        if (analytic.radius + sMid * Math.tan(analytic.halfAngle) <= toleranceMm) {
          sMid = Math.max(sMid, (Math.max(1e-3, analytic.radius * 0.1) - analytic.radius) / Math.tan(analytic.halfAngle));
        }
        carriers.push({
          kind: 'cone',
          origin: analytic.origin,
          axis,
          radius: analytic.radius,
          halfAngle: analytic.halfAngle,
          outward: analytic.outward,
          sMid,
        });
        continue;
      }
      if (analytic.kind === 'sphere') {
        carriers.push({
          kind: 'sphere',
          center: analytic.center,
          radius: analytic.radius,
          outward: analytic.outward,
        });
        continue;
      }
      throw new ConstructionPlaneError(
        ConstructionPlaneDiagnosticCode.TANGENT_PLANE_SURFACE,
        `[TANGENT_PLANE_SURFACE] Tangent plane requires a cylindrical, conical, or spherical face; '${face.name ?? face.id}' is ${analytic.kind}.`,
      );
    }

    if (face.surface.kind === 'facets') {
      throw new ConstructionPlaneError(
        ConstructionPlaneDiagnosticCode.TANGENT_PLANE_SURFACE,
        `[TANGENT_PLANE_SURFACE] Tangent plane does not support facet face '${face.name ?? face.id}'.`,
      );
    }

    const geom = readFaceGeometry(face, toleranceMm);
    if (geom.kind === 'cylinder') {
      const axis = unit(geom.a);
      carriers.push({
        kind: 'cylinder',
        origin: geom.c,
        axis,
        radius: geom.r,
        outward: geom.out,
        sMid: axialMidpointOnPoints(geom.c, axis, pts),
      });
      continue;
    }
    if (geom.kind === 'plane') {
      throw new ConstructionPlaneError(
        ConstructionPlaneDiagnosticCode.TANGENT_PLANE_SURFACE,
        `[TANGENT_PLANE_SURFACE] Tangent plane requires a cylindrical, conical, or spherical face; '${face.name ?? face.id}' is planar.`,
      );
    }

    const rev = revolutionOf(face.surface, Math.max(1000, toleranceMm * 1e6));
    if (!rev) {
      throw new ConstructionPlaneError(
        ConstructionPlaneDiagnosticCode.TANGENT_PLANE_SURFACE,
        `[TANGENT_PLANE_SURFACE] Tangent plane requires an analytic cylinder, cone, or sphere face; '${face.name ?? face.id}' is not supported.`,
      );
    }

    const revAxis = unit(rev.a);
    const dom = surfaceDomain(face.surface);
    const uMid = 0.5 * (dom.u[0] + dom.u[1]);
    const vMid = 0.5 * (dom.v[0] + dom.v[1]);
    const samplePt = evaluateSurface(face.surface, uMid, vMid);
    const sampleN = surfaceNormalAt(face.surface, face.sense, uMid, vMid);

    if (rev.profile.kind === 'line') {
      const p0 = rev.profile.p;
      const p1 = rev.profile.q;
      const dr = Math.abs(p1[0] - p0[0]);
      const dz = Math.abs(p1[1] - p0[1]);
      if (dz <= toleranceMm) {
        throw new ConstructionPlaneError(
          ConstructionPlaneDiagnosticCode.TANGENT_PLANE_SURFACE,
          `[TANGENT_PLANE_SURFACE] Tangent plane requires a cylindrical, conical, or spherical face; '${face.name ?? face.id}' is planar.`,
        );
      }
      if (dr <= toleranceMm * 10) {
        const origin = add(rev.c, scale(revAxis, p0[1]));
        const radial = unit(sub(sub(samplePt, origin), scale(revAxis, dot(sub(samplePt, origin), revAxis))));
        const outward: 1 | -1 = sampleN && dot(sampleN, radial) < 0 ? -1 : 1;
        carriers.push({
          kind: 'cylinder',
          origin,
          axis: revAxis,
          radius: 0.5 * (p0[0] + p1[0]),
          outward,
          sMid: axialMidpointOnPoints(origin, revAxis, pts),
        });
        continue;
      }

      const [low, high] = p0[0] <= p1[0] ? [p0, p1] : [p1, p0];
      const incAxis = high[1] >= low[1] ? revAxis : scale(revAxis, -1);
      const halfAngle = Math.atan2(high[0] - low[0], Math.abs(high[1] - low[1]));
      const origin = add(rev.c, scale(revAxis, low[1]));
      const radial = unit(sub(sub(samplePt, origin), scale(incAxis, dot(sub(samplePt, origin), incAxis))));
      const refNormal = sub(scale(radial, Math.cos(halfAngle)), scale(incAxis, Math.sin(halfAngle)));
      const outward: 1 | -1 = sampleN && dot(sampleN, refNormal) < 0 ? -1 : 1;
      let sMid = axialMidpointOnPoints(origin, incAxis, pts);
      if (low[0] + sMid * Math.tan(halfAngle) <= toleranceMm) {
        sMid = (Math.max(1e-3, low[0]) - low[0]) / Math.tan(halfAngle);
      }
      carriers.push({
        kind: 'cone',
        origin,
        axis: incAxis,
        radius: low[0],
        halfAngle,
        outward,
        sMid,
      });
      continue;
    }

    if (rev.profile.kind === 'arc' && Math.abs(rev.profile.c[0]) <= toleranceMm * 10) {
      const center = add(rev.c, scale(revAxis, rev.profile.c[1]));
      const radial = unit(sub(samplePt, center));
      const outward: 1 | -1 = sampleN && dot(sampleN, radial) < 0 ? -1 : 1;
      carriers.push({
        kind: 'sphere',
        center,
        radius: rev.profile.r,
        outward,
      });
      continue;
    }

    throw new ConstructionPlaneError(
      ConstructionPlaneDiagnosticCode.TANGENT_PLANE_SURFACE,
      `[TANGENT_PLANE_SURFACE] Tangent plane requires a cylindrical, conical, or spherical face; '${face.name ?? face.id}' is not supported.`,
    );
  }

  const base = carriers[0];
  for (let i = 1; i < carriers.length; i++) {
    if (!carrierMatches(base, carriers[i], toleranceMm)) {
      throw new ConstructionPlaneError(
        ConstructionPlaneDiagnosticCode.TANGENT_PLANE_SURFACE,
        '[TANGENT_PLANE_SURFACE] Tangent plane faces must belong to the same cylindrical, conical, or spherical carrier surface.',
      );
    }
  }

  if (base.kind === 'cylinder') {
    return { ...base, sMid: axialMidpointOnPoints(base.origin, base.axis, allPoints) };
  }
  if (base.kind === 'cone') {
    let sMid = axialMidpointOnPoints(base.origin, base.axis, allPoints);
    if (base.radius + sMid * Math.tan(base.halfAngle) <= toleranceMm) {
      sMid = (Math.max(1e-3, base.radius * 0.5) - base.radius) / Math.tan(base.halfAngle);
    }
    return { ...base, sMid };
  }
  return base;
}

export function extractPlanarSupport(
  brep: Brep,
  faceNames: readonly string[],
  toleranceMm = DEFAULT_TOL,
  errorCode: ConstructionPlaneDiagnosticCode = ConstructionPlaneDiagnosticCode.MIDPLANE_NOT_PLANAR,
): PlanarSupport {
  const faces = resolveBrepFacesByNames(brep, faceNames, 'Planar face');
  let baseOrigin: Point | null = null;
  let baseNormal: Point | null = null;
  const pts: Point[] = [];

  for (const face of faces) {
    let fOrigin: Point;
    let fNormal: Point;
    if (face.analytic?.kind === 'plane') {
      fOrigin = face.analytic.origin;
      fNormal = unit(face.analytic.normal);
    } else {
      const geom = readFaceGeometry(face, toleranceMm);
      if (geom.kind !== 'plane') {
        const tag = errorCode === ConstructionPlaneDiagnosticCode.MIDPLANE_NOT_PLANAR ? '[MIDPLANE_NOT_PLANAR]' : `[${errorCode}]`;
        throw new ConstructionPlaneError(errorCode, `${tag} Face '${face.name ?? face.id}' is not planar.`);
      }
      fOrigin = geom.o;
      fNormal = unit(geom.n);
    }
    if (baseNormal === null || baseOrigin === null) {
      baseNormal = fNormal;
      baseOrigin = fOrigin;
    } else {
      if (len(cross(baseNormal, fNormal)) > 1e-5 || Math.abs(dot(sub(fOrigin, baseOrigin), baseNormal)) > Math.max(toleranceMm * 100, 1e-4)) {
        const tag = errorCode === ConstructionPlaneDiagnosticCode.MIDPLANE_NOT_PLANAR ? '[MIDPLANE_NOT_PLANAR]' : `[${errorCode}]`;
        throw new ConstructionPlaneError(errorCode, `${tag} Referenced planar face pieces are not coplanar.`);
      }
    }
    pts.push(...collectFaceSamplePoints(brep, face));
  }

  const normal = baseNormal!;
  let origin = baseOrigin!;
  if (pts.length > 0) {
    let sx = 0, sy = 0, sz = 0;
    for (const p of pts) { sx += p[0]; sy += p[1]; sz += p[2]; }
    const avg: Point = [sx / pts.length, sy / pts.length, sz / pts.length];
    const offset = dot(sub(avg, baseOrigin!), normal);
    origin = sub(avg, scale(normal, offset));
  }
  return buildOrthonormalPlaneFrame(origin, normal);
}

export function extractAxisLineFromEdge(edge: BrepEdge, toleranceMm = DEFAULT_TOL): AxisLine {
  const curve = edge.curve;
  const [t0, t1] = curveDomain(curve);
  const p0 = evaluateCurve(curve, t0);
  const p1 = evaluateCurve(curve, t1);
  const chord = sub(p1, p0);
  const chordLen = len(chord);
  if (chordLen <= toleranceMm) {
    throw new ConstructionPlaneError(
      ConstructionPlaneDiagnosticCode.PLANE_AT_ANGLE_AXIS,
      `[PLANE_AT_ANGLE_AXIS] Edge '${edge.name ?? edge.id}' is closed or degenerate and cannot define a rotation axis.`,
    );
  }
  const direction = scale(chord, 1 / chordLen);
  const devTol = Math.max(toleranceMm * 10, chordLen * 1e-6);
  const sampleCount = 8;
  for (let i = 1; i < sampleCount; i++) {
    const t = t0 + ((t1 - t0) * i) / sampleCount;
    const pt = evaluateCurve(curve, t);
    const perp = len(cross(sub(pt, p0), direction));
    if (perp > devTol) {
      throw new ConstructionPlaneError(
        ConstructionPlaneDiagnosticCode.PLANE_AT_ANGLE_AXIS,
        `[PLANE_AT_ANGLE_AXIS] Edge '${edge.name ?? edge.id}' is curved; plane at angle requires a linear edge.`,
      );
    }
  }
  return {
    origin: lerp(p0, p1, 0.5),
    direction,
  };
}

export function evaluateTangentPlane(
  carrier: CurvedSurfaceCarrier,
  options: TangentPlaneOptions = {},
): TangentPlaneResult {
  const tol = options.toleranceMm ?? DEFAULT_TOL;
  const flip = options.flip ?? false;
  const hasRefPoint = options.referencePoint !== undefined;
  const hasParallel = options.parallelPlane !== undefined;
  const hasAngle = options.angle !== undefined || options.elevation !== undefined;
  if ([hasRefPoint, hasParallel, hasAngle].filter(Boolean).length > 1) {
    throw new ConstructionPlaneError(
      ConstructionPlaneDiagnosticCode.INVALID_INPUT,
      '[INVALID_INPUT] Tangent plane accepts at most one of angle/elevation, referencePoint, or parallelPlane.',
    );
  }

  if (carrier.kind === 'cylinder') {
    const { origin: c, axis: a, radius: r, outward: sgn, sMid } = carrier;
    const { e1, e2 } = canonicalFrame(a);
    let u: Point;
    let contact: Point;
    let normal: Point;
    let resolvedAngle: number;

    if (hasParallel) {
      const nRef = assertFiniteUnit(options.parallelPlane!.normal, 'parallelPlane.normal', ConstructionPlaneDiagnosticCode.INVALID_INPUT);
      if (Math.abs(dot(nRef, a)) > 1e-5) {
        throw new ConstructionPlaneError(
          ConstructionPlaneDiagnosticCode.TANGENT_PLANE_NOT_PARALLEL,
          '[TANGENT_PLANE_NOT_PARALLEL] Parallel reference plane normal must be perpendicular to the cylinder axis.',
        );
      }
      const nProj = unit(sub(nRef, scale(a, dot(nRef, a))));
      const targetN = flip ? scale(nProj, -1) : nProj;
      u = scale(targetN, sgn);
      contact = add(add(c, scale(a, sMid)), scale(u, r));
      normal = targetN;
      resolvedAngle = Math.atan2(dot(u, e2), dot(u, e1));
    } else if (hasRefPoint) {
      const q = assertFinitePoint(options.referencePoint, 'referencePoint');
      const rel = sub(q, c);
      const qAx = dot(rel, a);
      const qRad = sub(rel, scale(a, qAx));
      const d = len(qRad);
      if (d < r - tol) {
        throw new ConstructionPlaneError(
          ConstructionPlaneDiagnosticCode.TANGENT_PLANE_NO_SOLUTION,
          '[TANGENT_PLANE_NO_SOLUTION] Reference point lies strictly inside the cylinder; no tangent plane passes through it.',
        );
      }
      const eQ = unit(qRad);
      const ePerp = cross(a, eQ);
      if (d <= r + tol) {
        u = eQ;
        contact = add(add(c, scale(a, sMid)), scale(u, r));
        normal = flip ? scale(u, -sgn) : scale(u, sgn);
      } else {
        const cosPhi = Math.min(1, Math.max(-1, r / d));
        const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
        u = unit(flip ? sub(scale(eQ, cosPhi), scale(ePerp, sinPhi)) : add(scale(eQ, cosPhi), scale(ePerp, sinPhi)));
        contact = add(add(c, scale(a, sMid)), scale(u, r));
        normal = scale(u, sgn);
      }
      resolvedAngle = Math.atan2(dot(u, e2), dot(u, e1));
    } else {
      const theta = options.angle ?? 0;
      if (typeof theta !== 'number' || !Number.isFinite(theta)) {
        throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, '[INVALID_INPUT] Tangent plane angle must be finite.');
      }
      u = unit(add(scale(e1, Math.cos(theta)), scale(e2, Math.sin(theta))));
      contact = add(add(c, scale(a, sMid)), scale(u, r));
      normal = flip ? scale(u, -sgn) : scale(u, sgn);
      resolvedAngle = theta;
    }

    const prefX = cross(a, u);
    const frame = buildOrthonormalPlaneFrame(contact, normal, len(prefX) > 1e-8 ? prefX : undefined);
    return { plane: frame, contactPoint: contact, angle: resolvedAngle };
  }

  if (carrier.kind === 'cone') {
    const { origin: c, axis: a, radius: r0, halfAngle, outward: sgn, sMid } = carrier;
    const { e1, e2 } = canonicalFrame(a);
    const ca = Math.cos(halfAngle);
    const sa = Math.sin(halfAngle);
    const ta = Math.tan(halfAngle);
    const rMid = r0 + sMid * ta;
    const coneNormal = (uDir: Point): Point => scale(sub(scale(uDir, ca), scale(a, sa)), sgn);

    let u: Point;
    let contact: Point;
    let normal: Point;
    let resolvedAngle: number;

    if (hasParallel) {
      const nRef = assertFiniteUnit(options.parallelPlane!.normal, 'parallelPlane.normal', ConstructionPlaneDiagnosticCode.INVALID_INPUT);
      if (Math.abs(Math.abs(dot(nRef, a)) - sa) > 1e-5) {
        throw new ConstructionPlaneError(
          ConstructionPlaneDiagnosticCode.TANGENT_PLANE_NOT_PARALLEL,
          '[TANGENT_PLANE_NOT_PARALLEL] Parallel reference plane does not match the cone half-angle.',
        );
      }
      // Orient reference normal to align with dot(coneNormal(u), a) = -sgn * sa
      const signedN = dot(nRef, a) * sgn <= 0 ? nRef : scale(nRef, -1);
      const uProj = sub(scale(signedN, sgn), scale(a, dot(scale(signedN, sgn), a)));
      u = unit(uProj);
      contact = add(add(c, scale(a, sMid)), scale(u, rMid));
      normal = flip ? scale(coneNormal(u), -1) : coneNormal(u);
      resolvedAngle = Math.atan2(dot(u, e2), dot(u, e1));
    } else if (hasRefPoint) {
      const q = assertFinitePoint(options.referencePoint, 'referencePoint');
      const apex = sub(c, scale(a, r0 / ta));
      const relApex = sub(q, apex);
      const hQ = dot(relApex, a);
      const qRad = sub(relApex, scale(a, hQ));
      const d = len(qRad);
      const rCone = r0 + dot(sub(q, c), a) * ta;
      if (d <= tol && Math.abs(rCone) <= tol) {
        throw new ConstructionPlaneError(
          ConstructionPlaneDiagnosticCode.TANGENT_PLANE_NO_SOLUTION,
          '[TANGENT_PLANE_NO_SOLUTION] Reference point coincides with the cone apex; tangent plane is ambiguous.',
        );
      }
      if (d < Math.abs(rCone) - tol) {
        throw new ConstructionPlaneError(
          ConstructionPlaneDiagnosticCode.TANGENT_PLANE_NO_SOLUTION,
          '[TANGENT_PLANE_NO_SOLUTION] Reference point lies strictly inside the cone; no tangent plane passes through it.',
        );
      }
      const eQ = unit(qRad);
      const ePerp = cross(a, eQ);
      if (Math.abs(d - Math.abs(rCone)) <= tol) {
        u = rCone >= 0 ? eQ : scale(eQ, -1);
        contact = add(add(c, scale(a, sMid)), scale(u, rMid));
        normal = flip ? scale(coneNormal(u), -1) : coneNormal(u);
      } else {
        const cosPhi = Math.min(1, Math.max(-1, rCone / d));
        const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
        u = unit(flip ? sub(scale(eQ, cosPhi), scale(ePerp, sinPhi)) : add(scale(eQ, cosPhi), scale(ePerp, sinPhi)));
        contact = add(add(c, scale(a, sMid)), scale(u, rMid));
        normal = coneNormal(u);
      }
      resolvedAngle = Math.atan2(dot(u, e2), dot(u, e1));
    } else {
      const theta = options.angle ?? 0;
      if (typeof theta !== 'number' || !Number.isFinite(theta)) {
        throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, '[INVALID_INPUT] Tangent plane angle must be finite.');
      }
      u = unit(add(scale(e1, Math.cos(theta)), scale(e2, Math.sin(theta))));
      contact = add(add(c, scale(a, sMid)), scale(u, rMid));
      normal = flip ? scale(coneNormal(u), -1) : coneNormal(u);
      resolvedAngle = theta;
    }

    const prefX = cross(a, u);
    const frame = buildOrthonormalPlaneFrame(contact, normal, len(prefX) > 1e-8 ? prefX : undefined);
    return { plane: frame, contactPoint: contact, angle: resolvedAngle };
  }

  // Sphere
  const { center, radius: r, outward: sgn } = carrier;
  let u: Point;
  let normal: Point;
  let contact: Point;
  let resolvedAngle = 0;

  if (hasParallel) {
    const nRef = assertFiniteUnit(options.parallelPlane!.normal, 'parallelPlane.normal', ConstructionPlaneDiagnosticCode.INVALID_INPUT);
    const targetN = flip ? scale(nRef, -1) : nRef;
    u = scale(targetN, sgn);
    contact = add(center, scale(u, r));
    normal = targetN;
    resolvedAngle = Math.atan2(u[1], u[0]);
  } else if (hasRefPoint) {
    const q = assertFinitePoint(options.referencePoint, 'referencePoint');
    const rel = sub(q, center);
    const d = len(rel);
    if (d < r - tol) {
      throw new ConstructionPlaneError(
        ConstructionPlaneDiagnosticCode.TANGENT_PLANE_NO_SOLUTION,
        '[TANGENT_PLANE_NO_SOLUTION] Reference point lies strictly inside the sphere; no tangent plane passes through it.',
      );
    }
    const eQ = unit(rel);
    if (d <= r + tol) {
      u = eQ;
      contact = add(center, scale(u, r));
      normal = flip ? scale(u, -sgn) : scale(u, sgn);
    } else {
      const aux: Point = Math.abs(eQ[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const ePerp = unit(sub(aux, scale(eQ, dot(aux, eQ))));
      const cosPhi = Math.min(1, Math.max(-1, r / d));
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      u = unit(flip ? sub(scale(eQ, cosPhi), scale(ePerp, sinPhi)) : add(scale(eQ, cosPhi), scale(ePerp, sinPhi)));
      contact = add(center, scale(u, r));
      normal = scale(u, sgn);
    }
    resolvedAngle = Math.atan2(u[1], u[0]);
  } else {
    const theta = options.angle ?? 0;
    const elev = options.elevation ?? 0;
    if (typeof theta !== 'number' || !Number.isFinite(theta) || typeof elev !== 'number' || !Number.isFinite(elev)) {
      throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, '[INVALID_INPUT] Sphere tangent plane angles must be finite.');
    }
    const ce = Math.cos(elev);
    const se = Math.sin(elev);
    u = unit([ce * Math.cos(theta), ce * Math.sin(theta), se]);
    contact = add(center, scale(u, r));
    normal = flip ? scale(u, -sgn) : scale(u, sgn);
    resolvedAngle = theta;
  }

  const prefX = cross([0, 0, 1], normal);
  const frame = buildOrthonormalPlaneFrame(contact, normal, len(prefX) > 1e-8 ? prefX : undefined);
  return { plane: frame, contactPoint: contact, angle: resolvedAngle };
}

export function evaluatePlaneAtAngle(options: PlaneAtAngleOptions): PlaneAtAngleResult {
  const tol = options.toleranceMm ?? DEFAULT_TOL;
  const origin = assertFinitePoint(options.axis.origin, 'axis.origin');
  const k = assertFiniteUnit(options.axis.direction, 'axis.direction', ConstructionPlaneDiagnosticCode.PLANE_AT_ANGLE_AXIS);
  if (typeof options.angle !== 'number' || !Number.isFinite(options.angle)) {
    throw new ConstructionPlaneError(ConstructionPlaneDiagnosticCode.INVALID_INPUT, '[INVALID_INPUT] Plane at angle: angle must be finite.');
  }

  let baseNormal: Point;
  if (options.referencePlane !== undefined) {
    const nRef = assertFiniteUnit(options.referencePlane.normal, 'referencePlane.normal', ConstructionPlaneDiagnosticCode.INVALID_INPUT);
    const nProj = sub(nRef, scale(k, dot(nRef, k)));
    const projLen = len(nProj);
    if (projLen <= 1e-5) {
      throw new ConstructionPlaneError(
        ConstructionPlaneDiagnosticCode.PLANE_AT_ANGLE_PERPENDICULAR,
        '[PLANE_AT_ANGLE_PERPENDICULAR] Reference plane cannot be perpendicular to the rotation axis.',
      );
    }
    baseNormal = scale(nProj, 1 / projLen);
  } else {
    // Deterministic 0-deg reference normal orthogonal to rotation axis k: Z if not parallel, else Y.
    const worldPref: Point = Math.abs(dot(k, [0, 0, 1])) < 1 - tol ? [0, 0, 1] : [0, 1, 0];
    baseNormal = unit(sub(worldPref, scale(k, dot(worldPref, k))));
  }

  const theta = options.flip ? -options.angle : options.angle;
  const rotatedNormal = unit(
    add(scale(baseNormal, Math.cos(theta)), scale(cross(k, baseNormal), Math.sin(theta))),
  );
  const frame = buildOrthonormalPlaneFrame(origin, rotatedNormal, k);
  return {
    plane: frame,
    axis: { origin, direction: k },
    angle: theta,
  };
}

export function evaluateThreePointPlane(options: ThreePointPlaneOptions): ThreePointPlaneResult {
  const tol = options.toleranceMm ?? DEFAULT_TOL;
  const p0 = assertFinitePoint(options.points[0], 'points[0]');
  const p1 = assertFinitePoint(options.points[1], 'points[1]');
  const p2 = assertFinitePoint(options.points[2], 'points[2]');

  if (dist(p0, p1) <= tol || dist(p1, p2) <= tol || dist(p2, p0) <= tol) {
    throw new ConstructionPlaneError(
      ConstructionPlaneDiagnosticCode.THREE_POINT_PLANE_COINCIDENT,
      '[THREE_POINT_PLANE_COINCIDENT] Three-point plane requires three distinct points.',
    );
  }

  const v1 = sub(p1, p0);
  const v2 = sub(p2, p0);
  const v3 = sub(p2, p1);
  const nRaw = cross(v1, v2);
  const maxEdge = Math.max(len(v1), len(v2), len(v3));
  const area2 = len(nRaw);
  const altitude = area2 / maxEdge;
  if (altitude <= tol) {
    throw new ConstructionPlaneError(
      ConstructionPlaneDiagnosticCode.THREE_POINT_PLANE_COLLINEAR,
      '[THREE_POINT_PLANE_COLLINEAR] Three points are collinear and do not define a unique plane.',
    );
  }

  let normal = scale(nRaw, 1 / area2);
  if (options.flip) normal = scale(normal, -1);
  const origin: Point = [
    (p0[0] + p1[0] + p2[0]) / 3,
    (p0[1] + p1[1] + p2[1]) / 3,
    (p0[2] + p1[2] + p2[2]) / 3,
  ];
  const frame = buildOrthonormalPlaneFrame(origin, normal, unit(v1));
  return {
    plane: frame,
    points: [p0, p1, p2],
  };
}

export function evaluateMidplane(options: MidplaneOptions): MidplaneResult {
  const tol = options.toleranceMm ?? DEFAULT_TOL;
  const pA = assertFinitePoint(options.a.origin, 'a.origin');
  const nA = assertFiniteUnit(options.a.normal, 'a.normal', ConstructionPlaneDiagnosticCode.MIDPLANE_NOT_PLANAR);
  const pB = assertFinitePoint(options.b.origin, 'b.origin');
  const nB = assertFiniteUnit(options.b.normal, 'b.normal', ConstructionPlaneDiagnosticCode.MIDPLANE_NOT_PLANAR);

  // Align unit normals so n1 · n2 >= 0; the primary bisector is then (n1 + n2) · p = d1 + d2
  // when pA and pB lie in the acute-normal sector, or (n1 - n2) · p = d1 - d2 across an obtuse wedge.
  const n1 = nA;
  const n2 = dot(nA, nB) >= 0 ? nB : scale(nB, -1);
  const cVec = cross(n1, n2);
  const sinAngle = len(cVec);
  const deltaP = sub(pB, pA);

  if (sinAngle <= 1e-12) {
    // Truly parallel planes: coincident only when separation along the normal is within tolerance.
    const uAvg = unit(add(n1, n2));
    const sep = Math.abs(dot(deltaP, uAvg));
    if (sep <= tol) {
      throw new ConstructionPlaneError(
        ConstructionPlaneDiagnosticCode.MIDPLANE_COINCIDENT,
        '[MIDPLANE_COINCIDENT] Selected planes are coincident and have no unique midplane.',
      );
    }
    if (options.alternate) {
      throw new ConstructionPlaneError(
        ConstructionPlaneDiagnosticCode.INVALID_INPUT,
        '[INVALID_INPUT] Alternate bisector requires non-parallel planes.',
      );
    }
    const origin = lerp(pA, pB, 0.5);
    const nOriented = dot(deltaP, uAvg) >= 0 ? uAvg : scale(uAvg, -1);
    const normal = options.flip ? scale(nOriented, -1) : nOriented;
    return {
      plane: buildOrthonormalPlaneFrame(origin, normal),
      parallel: true,
    };
  }

  // Non-parallel intersecting planes:
  // uPlus  = unit(n1 + n2) has ||n1 + n2|| >= sqrt(2) (no cancellation).
  // uMinus = unit(n1 - n2) === uPlus × lDir (avoids 1 - cos(theta) cancellation at shallow angles).
  const lDir = scale(cVec, 1 / sinAngle);
  const sPlus = add(n1, n2);
  const lenPlus = len(sPlus);
  const uPlus = scale(sPlus, 1 / lenPlus);
  const uMinus = unit(cross(uPlus, lDir));

  // Signed offsets of pB from Plane A (s1) and pA from Plane B (s2) select the wedge sector
  // without computing the intersection point q via 1 - (n1 · n2)^2.
  const s1 = dot(n1, deltaP);
  const s2 = dot(n2, deltaP);
  const plusIsPrimary = Math.abs(s1) <= tol || Math.abs(s2) <= tol || s1 * s2 >= 0;
  const usePlus = options.alternate ? !plusIsPrimary : plusIsPrimary;

  const cMid = lerp(pA, pB, 0.5);
  // Project cMid onto the exact bisector plane:
  //   uPlus  · cMid - (d1 + d2)/||n1 + n2|| = (sinAngle / lenPlus^2) * (uMinus · (pB - pA))
  //   uMinus · cMid - (d1 - d2)/||n1 - n2|| = (lenPlus^2 / (4 * sinAngle)) * (uPlus · (pB - pA))
  const baseNormal = usePlus ? uPlus : uMinus;
  const signedErr = usePlus
    ? (sinAngle / (lenPlus * lenPlus)) * dot(uMinus, deltaP)
    : ((lenPlus * lenPlus) / (4 * sinAngle)) * dot(uPlus, deltaP);
  const origin = sub(cMid, scale(baseNormal, signedErr));

  let normal = baseNormal;
  if (dot(deltaP, normal) < 0) normal = scale(normal, -1);
  if (options.flip) normal = scale(normal, -1);

  return {
    plane: buildOrthonormalPlaneFrame(origin, normal, lDir),
    parallel: false,
  };
}

export interface OffsetPlaneOptions {
  readonly source: PlanarSupport;
  readonly offset: number;
  readonly flip?: boolean;
}

export interface OffsetPlaneResult {
  readonly plane: ConstructionPlaneFrame;
  readonly offset: number;
}

export function evaluateOffsetPlane(options: OffsetPlaneOptions): OffsetPlaneResult {
  const p0 = assertFinitePoint(options.source.origin, 'source.origin');
  const n0 = assertFiniteUnit(options.source.normal, 'source.normal', ConstructionPlaneDiagnosticCode.INVALID_INPUT);
  if (!Number.isFinite(options.offset)) {
    throw new ConstructionPlaneError(
      ConstructionPlaneDiagnosticCode.INVALID_INPUT,
      '[INVALID_INPUT] Offset distance must be finite.',
    );
  }
  const normal = options.flip ? scale(n0, -1) : n0;
  const origin = add(p0, scale(normal, options.offset));
  return {
    plane: buildOrthonormalPlaneFrame(origin, normal, options.source.xAxis),
    offset: options.offset,
  };
}
