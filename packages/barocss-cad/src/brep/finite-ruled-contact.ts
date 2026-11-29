import type { Brep, BrepFace } from './brep-core.js';
import { curveDomain, curveEvaluator, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, sub } from '../core/vec3.js';
import { curvePiece } from '../nurbs/curves/curve-segment.js';
import type { Curve, Point } from '../types.js';

type UV = [number, number];
type Edge = Brep['edges'][number];
const zero: Point = [0, 0, 0];
interface Rim { readonly edge: Edge; readonly cap: BrepFace; readonly end: 0 | 1 }
/** An unchanged finite rectangular wall, bound to all four original native edges and their twins. */
export interface FiniteRuledContactChart {
  readonly face: BrepFace; readonly rows: readonly [Curve, Curve]; readonly tracks: readonly [Edge, Edge];
  readonly rims: readonly [Rim, Rim]; readonly u: readonly [number, number]; readonly v: readonly [number, number];
  readonly roundoff: number;
}
export interface FiniteRuledRollingContact {
  readonly chart: FiniteRuledContactChart; readonly rim: FiniteRuledContactChart['rims'][number];
}
export interface FiniteRuledRollingTool {
  readonly stock: Brep; readonly contacts: readonly FiniteRuledRollingContact[];
}
// Runtime-only provenance. Serialized tools cannot acquire a continuation permission from names or coordinates.
const rollingTools = new WeakMap<Brep, FiniteRuledRollingTool>();
export function registerFiniteRuledRollingTool(tool: Brep, stock: Brep, contacts: readonly FiniteRuledRollingContact[]): void {
  if (!contacts.length || contacts.some(contact => !stock.faces.includes(contact.chart.face)
    || !contact.chart.rims.includes(contact.rim))) return;
  rollingTools.set(tool, { stock, contacts: contacts.map(contact => ({ chart: contact.chart, rim: contact.rim })) });
}
export function finiteRuledRollingTool(tool: Brep): FiniteRuledRollingTool | undefined { return rollingTools.get(tool); }
const samePoint = (a: Point, b: Point) => a.every((x, i) => x === b[i]);
const sameNumbers = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
function sameCurve(a: Curve, b: Curve): boolean {
  return a.degree === b.degree && sameNumbers(a.knots, b.knots) && sameNumbers(a.weights, b.weights)
    && a.controlPoints.length === b.controlPoints.length && a.controlPoints.every((p, i) => samePoint(p, b.controlPoints[i]));
}
function straight(c: Curve, a: Point, b: Point): boolean {
  return c.degree === 1 && c.controlPoints.length === 2 && c.weights.every(w => w === 1)
    && ((samePoint(c.controlPoints[0], a) && samePoint(c.controlPoints[1], b))
      || (samePoint(c.controlPoints[1], a) && samePoint(c.controlPoints[0], b)));
}
function nativePcurve(c: Curve | null, a: UV, b: UV, domain: readonly [number, number]): boolean {
  return !!c && c.degree === 1 && c.controlPoints.length === 2 && c.weights.length === 2 && c.weights.every(w => w === 1)
    && sameNumbers(c.knots, [domain[0], domain[0], domain[1], domain[1]])
    && samePoint(c.controlPoints[0], [a[0], a[1], 0]) && samePoint(c.controlPoints[1], [b[0], b[1], 0]);
}
function planarCap(face: BrepFace, tolerance: number): boolean {
  if (face.surface.kind !== 'surface') return false;
  const s = face.surface;
  if (s.degreeU !== 1 || s.degreeV !== 1 || s.controlPoints.length !== 2 || s.controlPoints.some(r => r.length !== 2)
    || s.weights.some(r => r.some(w => w !== 1))) return false;
  const p = s.controlPoints, n = cross(sub(p[1][0], p[0][0]), sub(p[0][1], p[0][0])), length = len(n);
  return length > tolerance && Math.abs(dot(sub(p[1][1], p[0][0]), n)) <= tolerance * length;
}
/** Narrow polynomial ruled-wall admission. No sampled trim or inferred unowned carrier is accepted. */
export function finiteRuledContactChart(body: Brep, face: BrepFace): FiniteRuledContactChart | undefined {
  if (body.source.family !== 'sweep-curve' || body.bodies.length !== 1 || body.bodies[0].kind !== 'solid'
    || body.shells.length !== 1 || !body.shells[0].closed || face.loops.length !== 1 || face.surface.kind !== 'surface') return;
  const s = face.surface;
  if (s.degreeU !== 1 || s.degreeV < 2 || s.degreeV > 5 || s.controlPoints.length !== 2
    || s.controlPoints[0].length !== s.controlPoints[1].length || s.controlPoints[0].length > 64
    || s.weights.some(r => r.some(w => w !== 1)) || s.controlPoints.some(r => r.some(p => p.some(x => !Number.isFinite(x))))) return;
  const { u, v } = surfaceDomain(s);
  if (!(u[1] > u[0] && v[1] > v[0]) || !sameNumbers(s.knotsU, [u[0], u[0], u[1], u[1]])) return;
  const loop = body.loops.find(l => l.id === face.loops[0]);
  if (!loop || loop.face !== face.id || loop.kind !== 'outer' || loop.coedges.length !== 4 || new Set(loop.coedges).size !== 4
    || face.shell !== body.shells[0].id || !body.shells[0].faces.includes(face.id)) return;
  const rows = s.controlPoints.map((controlPoints, i): Curve => ({ kind: 'curve', id: s.id, degree: s.degreeV,
    knots: s.knotsV, controlPoints, weights: s.weights[i] })) as [Curve, Curve];
  const tracks: (Edge | undefined)[] = [], rims: (Rim | undefined)[] = [];
  let magnitude = 1; for (const row of s.controlPoints) for (const point of row) for (const x of point) magnitude = Math.max(magnitude, Math.abs(x));
  const roundoff = 512 * Number.EPSILON * magnitude;
  for (const [index, id] of loop.coedges.entries()) {
    const use = body.coedges.find(c => c.id === id), edge = use && body.edges.find(e => e.id === use.edge);
    const twin = use?.twin && body.coedges.find(c => c.id === use.twin), peerLoop = twin && body.loops.find(l => l.id === twin.loop);
    const peer = peerLoop && body.faces.find(f => f.id === peerLoop.face);
    if (!use || use.loop !== loop.id || use.next !== loop.coedges[(index + 1) % 4] || use.prev !== loop.coedges[(index + 3) % 4]
      || !edge || !twin || twin.twin !== use.id || twin.edge !== edge.id || !peer || peer.id === face.id
      || !peer.loops.includes(twin.loop) || peerLoop!.coedges.filter(id => id === twin.id).length !== 1
      || use.sense === twin.sense || body.coedges.filter(c => c.edge === edge.id).length !== 2) return;
    const row = rows.findIndex(c => sameCurve(edge.curve, c));
    if (row !== -1) {
      if (tracks[row] || !nativePcurve(use.pcurve, [u[row], v[0]], [u[row], v[1]], curveDomain(edge.curve))) return;
      tracks[row] = edge; continue;
    }
    const end = [0, 1].find(i => straight(edge.curve, s.controlPoints[0][i ? s.controlPoints[0].length - 1 : 0],
      s.controlPoints[1][i ? s.controlPoints[1].length - 1 : 0]));
    if (end === undefined || rims[end] || !planarCap(peer, roundoff)) return;
    const forward = samePoint(edge.curve.controlPoints[0], s.controlPoints[0][end ? s.controlPoints[0].length - 1 : 0]);
    if (!nativePcurve(use.pcurve, [u[forward ? 0 : 1], v[end]], [u[forward ? 1 : 0], v[end]], curveDomain(edge.curve))) return;
    rims[end] = { edge, cap: peer, end: end as 0 | 1 };
  }
  if (!tracks[0] || !tracks[1] || !rims[0] || !rims[1]) return;
  // Exact endpoint ownership ties each continued row to both finite transverse trims.
  for (const track of tracks as Edge[]) for (const rim of rims as Rim[]) {
    const index = rim.end ? track.vertices.length - 1 : 0;
    if (!rim.edge.vertices.includes(track.vertices[index])) return;
  }
  for (const id of loop.coedges) {
    const use = body.coedges.find(c => c.id === id)!, next = body.coedges.find(c => c.id === use.next)!;
    const edge = body.edges.find(e => e.id === use.edge)!, nextEdge = body.edges.find(e => e.id === next.edge)!;
    if (edge.vertices[use.sense === 'forward' ? 1 : 0] !== nextEdge.vertices[next.sense === 'forward' ? 0 : 1]) return;
  }
  return { face, rows, tracks: tracks as [Edge, Edge], rims: rims as [Rim, Rim], u, v, roundoff };
}

/** Parameter-only continuation across the selected transverse rim's actual end vertices. */
export function finiteRuledEndContact(chart: FiniteRuledContactChart, rim: Rim, uv: UV,
  ends: readonly { o: Point }[]): boolean {
  if (uv[0] >= 0 && uv[0] <= 1 || uv[0] < -2 || uv[0] > 3 || uv[1] < chart.v[0] || uv[1] > chart.v[1]) return false;
  const row = uv[0] < 0 ? chart.rows[0] : chart.rows[1], p = row.controlPoints[rim.end ? row.controlPoints.length - 1 : 0];
  return ends.some(e => len(sub(e.o, p)) <= chart.roundoff);
}

function evaluator(chart: FiniteRuledContactChart) {
  const a = curveEvaluator(chart.rows[0]), b = curveEvaluator(chart.rows[1]);
  return (u: number, v: number): Point => add(a(v), scale(sub(b(v), a(v)), u));
}
/** Inversion proposes a chart path; the complete coefficient enclosure below authorizes it. */
function inverse(chart: FiniteRuledContactChart, at: (u: number, v: number) => Point, p: Point): UV | undefined {
  let best = Infinity, u = 0, v = chart.v[0];
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 16; j++) {
    const a = -2 + 5 * i / 4, b = chart.v[0] + (chart.v[1] - chart.v[0]) * j / 16, d = len(sub(at(a, b), p));
    if (d < best) { best = d; u = a; v = b; }
  }
  for (let i = 0; i < 40; i++) {
    const h = 1e-6 * (chart.v[1] - chart.v[0]), next = v + h <= chart.v[1] ? v + h : v - h;
    const x = at(u, v), du = sub(at(1, v), at(0, v)), dv = scale(sub(at(u, next), x), 1 / (next - v)), error = sub(p, x);
    const aa = dot(du, du), ab = dot(du, dv), bb = dot(dv, dv), det = aa * bb - ab * ab;
    if (!(det > 0 && Number.isFinite(det))) return;
    const da = (bb * dot(error, du) - ab * dot(error, dv)) / det, db = (aa * dot(error, dv) - ab * dot(error, du)) / det;
    u = Math.max(-2, Math.min(3, u + da)); v = Math.max(chart.v[0], Math.min(chart.v[1], v + db));
    if (Math.abs(da) < 1e-14 && Math.abs(db) < 1e-14 * (chart.v[1] - chart.v[0])) break;
  }
  return Number.isFinite(u + v) ? [u, v] : undefined;
}
function elevate(p: readonly Point[], target: number): Point[] {
  let q = [...p];
  while (q.length <= target) {
    const previous = q, n = previous.length;
    q = Array.from({ length: n + 1 }, (_, i) => i === 0 ? previous[0] : i === n ? previous[n - 1]
      : add(scale(previous[i - 1], i / n), scale(previous[i], 1 - i / n)));
  }
  return q;
}
function rowPiece(row: Curve, a: number, b: number): Point[] | undefined {
  if (a === b) return Array.from({ length: row.degree + 1 }, () => curveEvaluator(row)(a));
  const piece = curvePiece(row, Math.min(a, b), Math.max(a, b), row.id);
  if (piece.controlPoints.length !== row.degree + 1 || piece.weights.some(w => w !== 1)) return;
  return a < b ? piece.controlPoints : [...piece.controlPoints].reverse();
}
/** Convex-hull bound for C(t)-S(linear U(t),linear V(t)), on the complete original parameter interval. */
function bound(chart: FiniteRuledContactChart, c: Curve, lo: number, hi: number, a: UV, b: UV): number {
  const first = rowPiece(chart.rows[0], a[1], b[1]), second = rowPiece(chart.rows[1], a[1], b[1]);
  const source = curvePiece(c, lo, hi, c.id), p = chart.rows[0].degree;
  if (!first || !second || source.controlPoints.length !== c.degree + 1 || source.weights.some(w => w !== 1)) return Infinity;
  const composed: Point[] = [];
  for (let i = 0; i <= p + 1; i++) {
    let q = zero;
    if (i <= p) q = add(q, scale(add(scale(first[i], 1 - a[0]), scale(second[i], a[0])), (p + 1 - i) / (p + 1)));
    if (i > 0) q = add(q, scale(add(scale(first[i - 1], 1 - b[0]), scale(second[i - 1], b[0])), i / (p + 1)));
    composed.push(q);
  }
  const target = Math.max(p + 1, c.degree), x = elevate(source.controlPoints, target), y = elevate(composed, target);
  let maximum = 0; for (let i = 0; i < x.length; i++) maximum = Math.max(maximum, len(sub(x[i], y[i])));
  return maximum + chart.roundoff;
}

/** A bounded tolerance correspondence, covering every original t before its finite native subranges are retained. */
export function finiteRuledContactIntervals(chart: FiniteRuledContactChart, curve: Curve, tolerance: number): readonly [number, number][] | undefined {
  if (curve.degree < 1 || curve.degree > 3 || curve.controlPoints.length > 64 || curve.weights.some(w => w !== 1)) return;
  const [lo, hi] = curveDomain(curve), at = curveEvaluator(curve), surface = evaluator(chart), cache = new Map<number, UV>();
  const uv = (t: number): UV | undefined => { const saved = cache.get(t); if (saved) return saved; const q = inverse(chart, surface, at(t)); if (q) cache.set(t, q); return q; };
  const divisions = [...new Set([lo, hi, ...curve.knots.filter(t => t > lo && t < hi)])].sort((a, b) => a - b);
  const cells: { a: number; b: number; qa: UV; qb: UV }[] = [], result: [number, number][] = [];
  let work = 0;
  const cover = (a: number, b: number, depth: number): boolean => {
    if (++work > 8192 || depth > 20) return false;
    const qa = uv(a), qb = uv(b); if (!qa || !qb) return false;
    if (len(sub(surface(qa[0], qa[1]), at(a))) > tolerance / 4
      || len(sub(surface(qb[0], qb[1]), at(b))) > tolerance / 4) return false;
    if (bound(chart, curve, a, b, qa, qb) <= tolerance / 4) { cells.push({ a, b, qa, qb }); return true; }
    const m = a + (b - a) / 2; return m > a && m < b && cover(a, m, depth + 1) && cover(m, b, depth + 1);
  };
  for (let i = 1; i < divisions.length; i++) if (!cover(divisions[i - 1], divisions[i], 0)) return;
  for (const { a, b, qa, qb } of cells) {
    let start = 0, end = 1;
    const delta = qb[0] - qa[0];
    if (delta === 0) { if (qa[0] < 0 || qa[0] > 1) continue; }
    else { const x = -qa[0] / delta, y = (1 - qa[0]) / delta; start = Math.max(0, Math.min(x, y)); end = Math.min(1, Math.max(x, y)); }
    if (!(end > start)) continue;
    const lower = start === 0 ? a : a + (b - a) * start, upper = end === 1 ? b : a + (b - a) * end;
    const last = result[result.length - 1];
    if (last && last[1] === lower) last[1] = upper; else result.push([lower, upper]);
  }
  return result;
}
