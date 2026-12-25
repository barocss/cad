import { surfaceD1Evaluator } from '../core/derivatives.js';
import { surfaceDomain } from '../core/math.js';
import { dot, sub, dotSub } from '../core/vec3.js';
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { elevateBernstein, multiplyBernstein } from './bernstein-polynomial.js';

type Homogeneous = [number, number, number, number];
const product = (a: readonly number[], b: readonly number[]) => multiplyBernstein(a.map(x => [x]), b).map(p => p[0]);
const rowIndices = [0, 1, 2];

function homogeneousRow(surface: Surface, row: number, from: number, to: number, origin: Point): Homogeneous[] | undefined {
  const boundary: Curve = { kind: 'curve', id: 'blend-row', degree: 3, knots: surface.knotsV,
    weights: surface.weights[row], controlPoints: surface.controlPoints[row] };
  const piece = curvePiece(boundary, Math.min(from, to), Math.max(from, to), boundary.id);
  const ordered = from < to ? piece : curveReversed(piece);
  if (ordered.controlPoints.length !== 4 || ordered.weights.some(w => !(w > 0 && Number.isFinite(w)))) return;
  return ordered.controlPoints.map(([x, y, z], i) => {
    const w = ordered.weights[i];
    return [(x - origin[0]) * w, (y - origin[1]) * w, (z - origin[2]) * w, w];
  });
}

function covered(edge: Curve, path: Curve, surface: Surface, from: number, to: number,
  domainU: readonly [number, number], tolerance: number, roundoff: number): boolean {
  if (edge.controlPoints.length !== 4 || path.controlPoints.length !== 4) return false;
  const u = path.controlPoints.map(p => (p[0] - domainU[0]) / (domainU[1] - domainU[0]));
  if (u.some(t => !(t >= 0 && t <= 1))) return false;
  for (let i = 0; i < path.controlPoints.length; i++) {
    // The V coordinate is affine. Restrict each native row to this exact parameter interval.
    const v = from * (1 - i / 3) + to * i / 3;
    if (Math.abs(path.controlPoints[i][1] - v) > 32 * Number.EPSILON * Math.max(1, Math.abs(from), Math.abs(to))) return false;
  }
  const origin = edge.controlPoints[0], q = u.map(x => 1 - x);
  const factors = [product(q, q), product(u, q).map(x => 2 * x), product(u, u)];
  const rows = rowIndices.map(row => homogeneousRow(surface, row, from, to, origin));
  if (!(rows[0] && rows[1] && rows[2])) return false;
  const a = multiplyBernstein(rows[0], factors[0]), b = multiplyBernstein(rows[1], factors[1]), c = multiplyBernstein(rows[2], factors[2]);
  const xyz = a.map(([x, y, z], i): Point => [x + b[i][0] + c[i][0], y + b[i][1] + c[i][1], z + b[i][2] + c[i][2]]);
  const weights = a.map((p, i) => p[3] + b[i][3] + c[i][3]);
  let lower = Infinity; for (const w of weights) lower = Math.min(lower, w);
  if (!(Number.isFinite(lower) && lower > 0)) return false;
  const target = multiplyBernstein(edge.controlPoints.map(p => sub(p, origin)), weights);
  const carrier = elevateBernstein(xyz, target.length - 1);
  // The numerator is a polynomial. Its coefficient hull and the positive weight floor
  // bound the position error on the complete interval, between the reader's D1 samples.
  return target.every((p, i) => Math.hypot(...sub(p, carrier[i])) / lower + roundoff <= tolerance);
}

/** Use the existing edge and its source V interval. The endpoint pole motion proposes an inward U path. */
export function fitNearbyBlendPcurve(edge: Curve, surface: Surface, u: number, t0: number, t1: number, tolerance: number): Curve | undefined {
  const { u: domainU, v } = surfaceDomain(surface), at = surfaceD1Evaluator(surface);
  if (t0 < v[0] || t0 > v[1] || t1 < v[0] || t1 > v[1] || domainU[0] >= domainU[1]) return;
  const propose = (point: Point, t: number) => {
    const source = at(u, t);
    const shift = dotSub(point, source.point, source.du) / dot(source.du, source.du);
    return Math.min(domainU[1], Math.max(domainU[0], u + shift));
  };
  const last = edge.controlPoints.length - 1;
  const u0 = propose(edge.controlPoints[0], t0), u1 = propose(edge.controlPoints[last], t1);
  if (!Number.isFinite(u0 + u1) || u0 === u && u1 === u) return;
  const controlPoints = edge.controlPoints.map((_, i): Point => {
    const g = (edge.knots[i + 1] + edge.knots[i + 2] + edge.knots[i + 3]) / 3;
    return [i === 0 ? u0 : i === last ? u1 : u, t0 * (1 - g) + t1 * g, 0];
  });
  const path = { ...edge, id: 'pcurve', controlPoints };
  const split = [...new Set(edge.knots)], low = Math.min(t0, t1), high = Math.max(t0, t1);
  const native = [...new Set([low, ...surface.knotsV.filter(k => k > low && k < high), high])];
  if (t1 < t0) native.reverse();
  if (split.length !== native.length) return;
  const roundoff = 512 * Number.EPSILON * Math.max(1, geometryScaleMM(edge.controlPoints));
  for (let i = 1; i < split.length; i++) {
    const a = split[i - 1], b = split[i];
    if (!covered(curvePiece(edge, a, b, edge.id), curvePiece(path, a, b, path.id), surface,
      native[i - 1], native[i], domainU, tolerance, roundoff)) return;
  }
  return path;
}
