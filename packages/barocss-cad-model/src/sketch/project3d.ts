// Project / Convert Entities from 3D B-Rep face loops and edges onto a 2D SketchPlane (#3484).
//
// Projects 3D segments, polylines, circular edges (analytic-first: exact 2D circle when parallel
// to the sketch plane), and closed 3D B-Rep face boundary loops (outer + inner holes) onto the
// active sketch plane, pruning degenerate edge-on projections and assigning fresh side IDs.

import type { XY as P2 } from '../doc/drawingTypes';
import type { Vec3 } from '../engine/mesh';
import { cross, dot, unit } from '../engine/vec3';
import { withIds } from './entityIds';
import { toLocal, type SketchPlane } from './plane';
import type { SketchShape } from './types';

export type ProjectableEdge3D =
  | { readonly kind: 'segment'; readonly start: Vec3; readonly end: Vec3 }
  | { readonly kind: 'polyline'; readonly points: readonly Vec3[]; readonly closed?: boolean }
  | { readonly kind: 'circle'; readonly center: Vec3; readonly normal: Vec3; readonly radius: number };

export interface ProjectableFace3D {
  readonly outerLoop: readonly Vec3[];
  readonly innerLoops?: readonly (readonly Vec3[])[];
  readonly normal?: Vec3;
}

export interface Project3DOptions {
  /** Mark projected entities as dashed construction geometry. */
  readonly construction?: boolean;
  /** Minimum 2D point separation when deduplicating projected vertices (mm). */
  readonly deduplicateTolerance?: number;
  /** Discretization segments when projecting a tilted 3D circle onto a non-parallel plane. */
  readonly circleSegments?: number;
}

export interface Project3DFaceResult {
  readonly shapes: SketchShape[];
  readonly projectedLoopCount: number;
  readonly skippedDegenerateCount: number;
}

function deduplicate2DPoints(pts: readonly P2[], closed: boolean, tol: number): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (out.length > 0) {
      const prev = out[out.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) <= tol) continue;
    }
    out.push([p[0], p[1]]);
  }
  if (closed && out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= tol) {
      out.pop();
    }
  }
  return out;
}

function signedArea2D(pts: readonly P2[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    acc += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * acc;
}

function buildOrthonormalBasis(normal: Vec3): readonly [Vec3, Vec3] {
  const n = unit(normal);
  const seed: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(n, seed));
  const v = unit(cross(n, u));
  return [u, v];
}

function isFiniteVec3(v: Vec3 | undefined): v is Vec3 {
  return Array.isArray(v) && v.length >= 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function isFiniteP2(p: P2 | undefined): p is P2 {
  return Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

/**
 * Projects a single 3D edge (segment, polyline, or analytic circle) onto `plane`.
 * Returns `null` if the projected entity collapses to a degenerate point (e.g. edge-on segment)
 * or contains non-finite coordinates.
 */
export function project3DEdgeToSketch(
  edge: ProjectableEdge3D,
  plane: SketchPlane,
  options: Project3DOptions = {},
): SketchShape | null {
  const tol = options.deduplicateTolerance ?? 1e-6;
  if (!Number.isFinite(tol) || tol < 0) return null;
  const constructionMeta = options.construction ? { construction: true as const } : {};

  if (edge.kind === 'segment') {
    if (!isFiniteVec3(edge.start) || !isFiniteVec3(edge.end)) return null;
    const a = toLocal(plane, edge.start);
    const b = toLocal(plane, edge.end);
    if (!isFiniteP2(a) || !isFiniteP2(b)) return null;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!Number.isFinite(len) || !(len > tol)) return null;
    return {
      kind: 'polygon',
      points: [a, b],
      closed: false,
      ...constructionMeta,
    };
  }

  if (edge.kind === 'polyline') {
    if (!edge.points.every(isFiniteVec3)) return null;
    const closed = edge.closed ?? false;
    const projected = edge.points.map(pt => toLocal(plane, pt));
    if (!projected.every(isFiniteP2)) return null;
    const cleaned = deduplicate2DPoints(projected, closed, tol);
    if (closed ? cleaned.length < 3 : cleaned.length < 2) return null;
    if (closed && !(Math.abs(signedArea2D(cleaned)) > tol * tol)) return null;
    return {
      kind: 'polygon',
      points: cleaned,
      closed,
      ...constructionMeta,
    };
  }

  // Analytic circle projection
  if (!Number.isFinite(edge.radius) || !(edge.radius > tol)) return null;
  if (!isFiniteVec3(edge.center) || !isFiniteVec3(edge.normal)) return null;
  if (!isFiniteVec3(plane.normal)) return null;
  if (!(Math.hypot(edge.normal[0], edge.normal[1], edge.normal[2]) > 1e-12)) return null;
  if (!(Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]) > 1e-12)) return null;
  const cn = unit(edge.normal);
  const pn = unit(plane.normal);
  const cosAngle = Math.abs(dot(cn, pn));
  if (!Number.isFinite(cosAngle)) return null;
  if (cosAngle >= 1 - 1e-5) {
    // Coplanar or parallel plane: preserve exact analytic 2D circle!
    const c = toLocal(plane, edge.center);
    if (!isFiniteP2(c)) return null;
    return {
      kind: 'circle',
      c,
      r: edge.radius,
      ...constructionMeta,
    };
  }
  if (cosAngle <= 1e-5) {
    // Edge-on circle projects to a 2D diameter line segment.
    const [u] = buildOrthonormalBasis(cn);
    const p0: Vec3 = [
      edge.center[0] - u[0] * edge.radius,
      edge.center[1] - u[1] * edge.radius,
      edge.center[2] - u[2] * edge.radius,
    ];
    const p1: Vec3 = [
      edge.center[0] + u[0] * edge.radius,
      edge.center[1] + u[1] * edge.radius,
      edge.center[2] + u[2] * edge.radius,
    ];
    const a = toLocal(plane, p0);
    const b = toLocal(plane, p1);
    if (!isFiniteP2(a) || !isFiniteP2(b)) return null;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!Number.isFinite(len) || !(len > tol)) return null;
    return { kind: 'polygon', points: [a, b], closed: false, ...constructionMeta };
  }

  // Tilted circle projects to a closed ellipse polygon.
  const segs = Math.max(12, Math.min(128, options.circleSegments ?? 36));
  const [u, v] = buildOrthonormalBasis(cn);
  const pts: P2[] = [];
  for (let i = 0; i < segs; i++) {
    const theta = (2 * Math.PI * i) / segs;
    const ct = Math.cos(theta) * edge.radius;
    const st = Math.sin(theta) * edge.radius;
    const w: Vec3 = [
      edge.center[0] + u[0] * ct + v[0] * st,
      edge.center[1] + u[1] * ct + v[1] * st,
      edge.center[2] + u[2] * ct + v[2] * st,
    ];
    const p = toLocal(plane, w);
    if (!isFiniteP2(p)) return null;
    pts.push(p);
  }
  const cleaned = deduplicate2DPoints(pts, true, tol);
  if (cleaned.length < 3 || !(Math.abs(signedArea2D(cleaned)) > tol * tol)) return null;
  return {
    kind: 'polygon',
    points: cleaned,
    closed: true,
    ...constructionMeta,
  };
}

/**
 * Projects a 3D B-Rep face's outer boundary loop and inner hole loops onto `plane`.
 * Skips degenerate edge-on loops cleanly.
 */
export function project3DFaceToSketch(
  face: ProjectableFace3D,
  plane: SketchPlane,
  options: Project3DOptions = {},
): Project3DFaceResult {
  const allLoops: readonly (readonly Vec3[])[] = [face.outerLoop, ...(face.innerLoops ?? [])];
  const shapes: SketchShape[] = [];
  let skippedDegenerateCount = 0;

  for (const loop of allLoops) {
    const sh = project3DEdgeToSketch({ kind: 'polyline', points: loop, closed: true }, plane, options);
    if (sh) shapes.push(sh);
    else skippedDegenerateCount++;
  }

  return {
    shapes,
    projectedLoopCount: shapes.length,
    skippedDegenerateCount,
  };
}

/**
 * Converts and merges projected 3D entities into an existing sketch shape list,
 * assigning fresh non-colliding side IDs.
 */
export function convertEntitiesIntoSketch(
  existingShapes: readonly SketchShape[],
  projectedShapes: readonly SketchShape[],
): SketchShape[] {
  if (projectedShapes.length === 0) return [...existingShapes];
  return withIds([...existingShapes, ...projectedShapes]);
}
