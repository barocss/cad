// Illustrative face guides for native SubD bodies, not physical B-rep edges.
// Planar knot cells provide rotation-invariant, outward normal-region directions.
import type { Brep } from './brep-core.js';
import type { Point, Surface } from '../types.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { cross, dot, len, sub, unit } from '../core/vec3.js';

interface Plane { origin: Point; normal: Point; tolerance: number }

function cellPlane(s: Surface, i: number, j: number): Plane | null {
  const origin = s.controlPoints[i - s.degreeU][j - s.degreeV];
  let reach = 0, coordinate = 1, direction: Point = [0, 0, 0];
  for (let u = i - s.degreeU; u <= i; u++) for (let v = j - s.degreeV; v <= j; v++) {
    const point = s.controlPoints[u][v], relative = sub(point, origin), distance = len(relative);
    if (distance > reach) { reach = distance; direction = relative; }
    coordinate = Math.max(coordinate, Math.abs(point[0]), Math.abs(point[1]), Math.abs(point[2]));
  }
  let area = 0, normal: Point = [0, 0, 0];
  for (let u = i - s.degreeU; u <= i; u++) for (let v = j - s.degreeV; v <= j; v++) {
    const candidate = cross(direction, sub(s.controlPoints[u][v], origin)), magnitude = len(candidate);
    if (magnitude > area) { area = magnitude; normal = candidate; }
  }
  // A binary64 coefficient-plane test, not an adjustable modelling tolerance.
  const tolerance = 64 * Number.EPSILON * coordinate;
  if (!(area > tolerance * reach) || !(reach > tolerance)) return null;
  normal = unit(normal);
  for (let u = i - s.degreeU; u <= i; u++) for (let v = j - s.degreeV; v <= j; v++) {
    if (!(s.weights[u][v] > 0) || Math.abs(dot(normal, sub(s.controlPoints[u][v], origin))) > tolerance) return null;
  }
  return { origin, normal, tolerance };
}
/** Native SubD only: arbitrary trimmed or merged NURBS bodies need authored regions. */
export function nativeSubdFaceDirections(brep: Brep): Point[] {
  if (brep.source.family !== 'subd') return [];
  const result: Point[] = [];
  let work = 0;
  for (const face of brep.faces) {
    const s = face.surface; if (s.kind !== 'surface') continue;
    for (let i = s.degreeU; i < s.controlPoints.length; i++) for (let j = s.degreeV; j < s.controlPoints[0].length; j++) {
      if (!(s.knotsU[i] < s.knotsU[i + 1] && s.knotsV[j] < s.knotsV[j + 1])) continue;
      if (++work > 65536) throw new Error('Face guides: knot-cell work budget exceeded.');
      const plane = cellPlane(s, i, j); if (!plane) continue;
      const d1 = evaluateSurfaceD1(s, s.knotsU[i] + (s.knotsU[i + 1] - s.knotsU[i]) / 2, s.knotsV[j] + (s.knotsV[j + 1] - s.knotsV[j]) / 2);
      const outward = cross(d1.du, d1.dv), sign = (face.sense === 'forward' ? 1 : -1) * (dot(plane.normal, outward) < 0 ? -1 : 1);
      const normal: Point = [sign * plane.normal[0], sign * plane.normal[1], sign * plane.normal[2]];
      if (!result.some(existing => dot(existing, normal) > 1 - 1e-10)) result.push(normal);
      if (result.length > 32) throw new Error('Face guides: outward normal-region budget exceeded.');
    }
  }
  // Two end-cap directions do not define logical side faces (e.g. a cylinder).
  // Admit only a well-separated, three-dimensional set of flat-region normals.
  if (result.length < 4 || result.some(a => !result.some(b => dot(a, b) < -.25))) return [];
  let spansSpace = false;
  for (let a = 0; a < result.length; a++) for (let b = a + 1; b < result.length; b++) for (let c = b + 1; c < result.length; c++) {
    if (Math.abs(dot(cross(result[a], result[b]), result[c])) > .1) spansSpace = true;
  }
  return spansSpace ? result : [];
}

interface NormalPoint { point: Point; normal: Point }
const interpolate = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
function edgeCrossing(a: NormalPoint, b: NormalPoint, d: Point): NormalPoint | null {
  // Canonical arithmetic shared by triangles and native patch endpoints.
  if (a.point[0] > b.point[0] || a.point[0] === b.point[0] && (a.point[1] > b.point[1] || a.point[1] === b.point[1] && a.point[2] > b.point[2])) return edgeCrossing(b, a, d);
  const rawX = dot(a.normal, d), rawY = dot(b.normal, d), x = Math.abs(rawX) < 1e-12 ? 0 : rawX, y = Math.abs(rawY) < 1e-12 ? 0 : rawY;
  if (x === 0 && y === 0 || x * y > 0) return null;
  const t = x / (x - y);
  return { point: interpolate(a.point, b.point, t), normal: interpolate(a.normal, b.normal, t) };
}
/** A linearly interpolated normal-region bisector on one actual mesh triangle.
 * Clip it to where the chosen two directions tie for the maximum dot product.
 */
export function normalRegionSegment(vertices: readonly NormalPoint[], directions: readonly Point[], first: number, second: number, front: Point | null): [Point, Point] | null {
  const d = sub(directions[first], directions[second]), crossings: NormalPoint[] = [];
  for (let edge = 0; edge < 3; edge++) {
    const point = edgeCrossing(vertices[edge], vertices[(edge + 1) % 3], d);
    if (point && !crossings.some(existing => len(sub(existing.point, point.point)) < 1e-12)) crossings.push(point);
  }
  if (crossings.length !== 2) return null;
  const [a, b] = crossings;
  let lo = 0, hi = 1;
  for (let i = 0; i < directions.length; i++) {
    if (i === first || i === second) continue;
    const difference = sub(directions[first], directions[i]), x = dot(a.normal, difference), y = dot(b.normal, difference);
    if (x < 0 && y < 0) return null;
    if (x < 0) lo = Math.max(lo, x / (x - y));
    if (y < 0) hi = Math.min(hi, x / (x - y));
    if (!(hi > lo)) return null;
  }
  // A guide is a mark on the actual surface, not a silhouette. On a closed,
  // outward-oriented solid its back-facing surface is never visible from outside.
  // Open sheets stay two-sided. Use the same interpolated smooth normal field as
  // the existing silhouette tracer, with no depth or spatial epsilon expansion.
  if (front) {
    const x = dot(a.normal, front), y = dot(b.normal, front);
    if (x < 0 && y < 0) return null;
    if (x < 0) lo = Math.max(lo, x / (x - y));
    if (y < 0) hi = Math.min(hi, x / (x - y));
    if (!(hi > lo)) return null;
  }
  return [interpolate(a.point, b.point, lo), interpolate(a.point, b.point, hi)];
}
