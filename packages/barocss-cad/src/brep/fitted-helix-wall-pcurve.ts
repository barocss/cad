import { curveD1Evaluator } from '../core/derivatives.js';
import { curveDomain, surfaceDomain, validateCurve, validateSurface } from '../core/math.js';
import { add, dot, len, scale, sub } from '../core/vec3.js';
import { curvePiece } from '../nurbs/curves/curve-segment.js';
import type { Curve, Point, Surface } from '../types.js';
import { elevateBernstein as elevate, multiplyBernstein as product } from './bernstein-polynomial.js';

type UV = [number, number];
interface Sample { t: number; uv: Point; derivative: Point }
interface Span { a: Sample; b: Sample }
interface RowSpan { lo: number; hi: number; rows: [Curve, Curve] }
const MAX_SPANS = 31; // A C1 cubic has 2N+2 poles, within the unchanged 64-pole limit.
const MAX_WORK = 8192;
const ROUNDING = 512 * Number.EPSILON;

function gram(du: Point, dv: Point, vector: Point): UV | undefined {
  const lu = len(du), lv = len(dv);
  if (!(lu > 0 && lv > 0 && Number.isFinite(lu + lv))) return;
  const a = scale(du, 1 / lu), b = scale(dv, 1 / lv), c = dot(a, b), det = 1 - c * c;
  if (!(det > 256 * Number.EPSILON)) return;
  const x = dot(a, vector), y = dot(b, vector);
  const q: UV = [(x - c * y) / (det * lu), (y - c * x) / (det * lv)];
  return q.every(Number.isFinite) ? q : undefined;
}

/** Symbolic de Casteljau substitution of a cubic native V path into one polynomial row. */
function compose(row: readonly Point[], v: readonly number[]): Point[] {
  let level = row.map(point => [point]);
  while (level.length > 1) {
    const previous = level;
    level = previous.slice(1).map((right, i) => {
      const a = product(previous[i], v.map(x => 1 - x)), b = product(right, v);
      return a.map((point, j) => add(point, b[j]));
    });
  }
  return level[0];
}

function composite(spans: readonly Span[]): Curve {
  const poles: Point[] = [], knots: number[] = [];
  const first = spans[0].a.t, last = spans[spans.length - 1].b.t;
  knots.push(first, first, first, first);
  for (let i = 0; i < spans.length; i++) {
    const { a, b } = spans[i], h = (b.t - a.t) / 3;
    if (i === 0) poles.push(a.uv);
    poles.push(add(a.uv, scale(a.derivative, h)), sub(b.uv, scale(b.derivative, h)));
    if (i === spans.length - 1) poles.push(b.uv);
    else knots.push(b.t, b.t);
  }
  knots.push(last, last, last, last);
  return { kind: 'curve', id: 'fitted_helix_wall_pcurve', degree: 3, knots, controlPoints: poles, weights: poles.map(() => 1) };
}

/** Whole-range position enclosure for one actual final pcurve span, not inversion samples. */
function covered(edge: Curve, uv: Curve, wall: readonly RowSpan[], u: readonly [number, number],
  tolerance: number, roundoff: number): boolean {
  if (edge.controlPoints.length !== edge.degree + 1 || uv.controlPoints.length !== 4) return false;
  const points = uv.controlPoints;
  if (points.some(p => p[0] < u[0] || p[0] > u[1] || p[2] !== 0)) return false;
  let lo = Infinity, hi = -Infinity;
  for (const p of points) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }
  // Do not extrapolate a row through a representation seam. Contacts spanning a native
  // V knot require a separately owned chart split and remain outside this helper.
  const span = wall.find(s => lo >= s.lo && hi <= s.hi);
  if (!span) return false;
  const v = points.map(p => (p[1] - span.lo) / (span.hi - span.lo));
  const s = points.map(p => (p[0] - u[0]) / (u[1] - u[0]));
  const origin = edge.controlPoints[0];
  const first = compose(span.rows[0].controlPoints.map(p => sub(p, origin)), v);
  const second = compose(span.rows[1].controlPoints.map(p => sub(p, origin)), v);
  const left = product(first, s.map(x => 1 - x)), right = product(second, s);
  const native = left.map((p, i) => add(p, right[i]));
  const source = elevate(edge.controlPoints.map(p => sub(p, origin)), native.length - 1);
  const residual = source.map((p, i) => sub(p, native[i]));
  // The positive polynomial Bernstein basis sums to one. This bounds every t,
  // including all positions between the inversion and continuity-reader samples.
  return residual.every(p => len(p) + roundoff <= tolerance / 4);
}

/** Bind the SAME canonical edge t to an unchanged finite polynomial ruled wall.
 * The caller must prove original stock ownership, trim provenance and chart identity.
 * Inversion/Hermite data only propose UV. Every admitted final span has a complete
 * polynomial coefficient position enclosure; sampled native D1 is a separate gate.
 * No carrier, edge, parameter domain or existing tolerance is changed. */
export function fitFittedHelixWallPcurve(edge: Curve, surface: Surface, tolerance: number): Curve | undefined {
  const ordinary = fitWallPcurve(edge, surface, tolerance, false);
  return ordinary ?? fitWallPcurve(edge, surface, tolerance, true);
}

function fitWallPcurve(edge: Curve, surface: Surface, tolerance: number, translateU: boolean): Curve | undefined {
  // This helper is optional qualification. Unsupported or malformed native DTOs
  // must not turn an otherwise unchanged Boolean result into an exception.
  try { validateCurve(edge); validateSurface(surface); } catch { return; }
  if (!(Number.isFinite(tolerance) && tolerance > 0) || edge.degree < 1 || edge.degree > 3
    || edge.weights.some(w => w !== 1) || surface.degreeU !== 1 || surface.degreeV < 2 || surface.degreeV > 5
    || surface.controlPoints.length !== 2 || surface.controlPoints[0].length !== surface.controlPoints[1].length
    || surface.weights.some(row => row.some(w => w !== 1))) return;
  const { u, v } = surfaceDomain(surface), [lo, hi] = curveDomain(edge);
  if (!(lo < hi && u[0] < u[1] && v[0] < v[1]) || surface.knotsU.length !== 4
    || surface.knotsU[0] !== u[0] || surface.knotsU[1] !== u[0]
    || surface.knotsU[2] !== u[1] || surface.knotsU[3] !== u[1]) return;
  // Adjacent transverse traces and exact C0 source joins need separate ownership
  // and one-sided D1 handling. They cannot acquire contact permission here.
  if (edge.knots.some(t => t > lo && t < hi && edge.knots.filter(k => k === t).length >= edge.degree)) return;
  const rows = surface.controlPoints.map((poles, i): Curve => ({ kind: 'curve', id: 'fitted_helix_wall_row',
    degree: surface.degreeV, knots: surface.knotsV, controlPoints: poles, weights: surface.weights[i] }));
  const boundaries = [...new Set(surface.knotsV.filter(t => t >= v[0] && t <= v[1]))];
  const wall: RowSpan[] = boundaries.slice(1).map((end, i) => ({ lo: boundaries[i], hi: end,
    rows: rows.map(row => curvePiece(row, boundaries[i], end, row.id)) as [Curve, Curve] }));
  if (wall.some(span => span.rows.some(row => row.controlPoints.length !== row.degree + 1
    || row.weights.some(w => w !== 1)))) return;
  const evaluators = wall.map(span => span.rows.map(curveD1Evaluator));
  const at = (a: number, b: number) => {
    const index = wall.findIndex(span => b >= span.lo && b <= span.hi), s = (a - u[0]) / (u[1] - u[0]);
    if (index === -1) return;
    const first = evaluators[index][0](b), second = evaluators[index][1](b);
    return { point: add(scale(first.point, 1 - s), scale(second.point, s)),
      du: scale(sub(second.point, first.point), 1 / (u[1] - u[0])),
      dv: add(scale(first.derivative, 1 - s), scale(second.derivative, s)) };
  };
  const edgeAt = curveD1Evaluator(edge), cache = new Map<number, Sample>();
  let work = 0, uTranslation = 0;
  const inside = (q: Point) => q[0] >= u[0] && q[0] <= u[1] && q[1] >= v[0] && q[1] <= v[1] && q[2] === 0;
  const clamp = (q: UV): UV => [Math.max(u[0], Math.min(u[1], q[0])), Math.max(v[0], Math.min(v[1], q[1]))];
  const sample = (t: number, hint?: Point): Sample | undefined => {
    const saved = cache.get(t); if (saved) return saved;
    if (++work > MAX_WORK) return;
    const target = edgeAt(t); let q: UV = hint ? [hint[0], hint[1]] : [u[0], v[0]], best = Infinity;
    if (!hint) for (let i = 0; i <= 4; i++) for (let j = 0; j <= 32; j++) {
      const proposed: UV = [u[0] + (u[1] - u[0]) * i / 4, v[0] + (v[1] - v[0]) * j / 32];
      const native = at(...proposed); if (!native) return;
      const distance = len(sub(target.point, native.point)); if (distance < best) { best = distance; q = proposed; }
    }
    for (let iteration = 0; iteration < 40; iteration++) {
      const native = at(...q); if (!native) return;
      const error = sub(target.point, native.point), distance = len(error), step = gram(native.du, native.dv, error);
      if (!step) return;
      let moved = false;
      for (let damping = 1; damping >= 1 / 1024; damping /= 2) {
        const proposed = clamp([q[0] + damping * step[0], q[1] + damping * step[1]]), next = at(...proposed);
        if (next && len(sub(target.point, next.point)) < distance) { q = proposed; moved = true; break; }
      }
      if (!moved) break;
    }
    let native = at(...q); if (!native || len(sub(target.point, native.point)) > tolerance / 4) return;
    if (translateU && t === lo) {
      // An endpoint just outside a finite U boundary can be position-qualified,
      // but independently clamping it spoils the Hermite derivative. Propose one
      // constant inward UV translation instead. This is not chart permission:
      // all final poles and complete polynomial spans must pass the usual gates.
      const correction = gram(native.du, native.dv, sub(target.point, native.point));
      if (!correction || !((q[0] === u[0] && correction[0] < 0) || (q[0] === u[1] && correction[0] > 0))) return;
      const displacement = add(scale(native.du, correction[0]), scale(native.dv, correction[1]));
      if (!(len(displacement) <= tolerance / 16)) return;
      const proposed: UV = [q[0] + correction[0], q[1] + correction[1]], refined = at(...proposed);
      if (proposed[1] < v[0] || proposed[1] > v[1] || !refined
        || len(sub(target.point, refined.point)) > len(sub(target.point, native.point))) return;
      uTranslation = proposed[0] - q[0];
      if (uTranslation === 0) return;
      q = proposed; native = refined;
    }
    const derivative = gram(native.du, native.dv, target.derivative); if (!derivative) return;
    const result: Sample = { t, uv: [q[0] - uTranslation, q[1], 0], derivative: [derivative[0], derivative[1], 0] };
    cache.set(t, result); return result;
  };
  const divisions = [...new Set(edge.knots.filter(t => t >= lo && t <= hi))];
  if (divisions.length - 1 > MAX_SPANS) return;
  const values: Sample[] = [];
  for (const t of divisions) { const value = sample(t, values.at(-1)?.uv); if (!value) return; values.push(value); }
  const spans: Span[] = values.slice(1).map((b, i) => ({ a: values[i], b }));
  let magnitude = 1;
  for (const row of surface.controlPoints) for (const p of row) for (const x of p) magnitude = Math.max(magnitude, Math.abs(x));
  const roundoff = ROUNDING * magnitude;
  for (;;) {
    const fit = composite(spans); if (fit.controlPoints.length > 64 || fit.controlPoints.some(p => !inside(p))) return;
    try { validateCurve(fit); } catch { return; }
    const bad: number[] = [], uvAt = curveD1Evaluator(fit);
    for (let i = 0; i < spans.length; i++) {
      const { a, b } = spans[i], source = curvePiece(edge, a.t, b.t, edge.id), path = curvePiece(fit, a.t, b.t, fit.id);
      let accepted = covered(source, path, wall, u, tolerance, roundoff);
      // Native D1 remains a numerical observation, independently of the position enclosure.
      for (let k = 0; accepted && k <= 16; k++) {
        const t = k === 0 ? a.t : k === 16 ? b.t : a.t + (b.t - a.t) * k / 16;
        const uv = uvAt(t), target = edgeAt(t), native = at(uv.point[0], uv.point[1]), speed = len(target.derivative);
        if (!native || !(speed > 0)) { accepted = false; break; }
        const chain = add(scale(native.du, uv.derivative[0]), scale(native.dv, uv.derivative[1]));
        accepted = len(sub(chain, target.derivative)) / speed <= 5e-8;
      }
      if (!accepted) bad.push(i);
    }
    if (!bad.length) return fit;
    if (spans.length + bad.length > MAX_SPANS) return;
    for (const i of bad.reverse()) {
      const { a, b } = spans[i], t = a.t + (b.t - a.t) / 2;
      if (!(a.t < t && t < b.t)) return;
      const middle = sample(t, scale(add(a.uv, b.uv), .5)); if (!middle) return;
      spans.splice(i, 1, { a, b: middle }, { a: middle, b });
    }
  }
}
