import type { Brep } from '../brep/brep-core.js';
import { curveDomain, evaluateCurve, validateCurve, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import { SectionRationalContext, type SectionRational } from '../section-rational-internal.js';
import type { StepFrameLike } from './step-assembly-graph-internal.js';
import type { OffsetSupport } from './step-offset-internal.js';
import { trimCurveDomainExact } from './step-nurbs-split.js';
import { periodicCoords, resolveCircularGap } from './step-periodic-internal.js';
import { DERIVED, recipeEnum, recipeReference, stepRefuse, type StepEntity, type StepValue } from './step-parse-internal.js';
import { renumbered } from './step-tessellated-internal.js';

export const MAX_STEP_BSPLINE_KNOTS = 200_000;
export const expand = (
  values: readonly number[],
  mults: readonly number[],
  degree: number,
  cpCount: number,
): number[] => {
  if (!Number.isInteger(degree) || degree < 1 || cpCount < degree + 1) {
    stepRefuse(`B-spline degree (${degree}) and control point count (${cpCount}) are invalid`);
  }
  if (values.length === 0 || values.length !== mults.length) {
    stepRefuse(`B-spline knot values (${values.length}) and multiplicities (${mults.length}) must have matching non-empty lengths`);
  }
  const expectedTotal = cpCount + degree + 1;
  if (!Number.isSafeInteger(expectedTotal) || expectedTotal > MAX_STEP_BSPLINE_KNOTS) {
    stepRefuse(`B-spline knot count (${expectedTotal}) exceeds maximum safe limit (${MAX_STEP_BSPLINE_KNOTS})`);
  }
  let total = 0;
  for (let k = 0; k < mults.length; k++) {
    const m = mults[k];
    if (!Number.isInteger(m) || m < 1 || m > expectedTotal) {
      stepRefuse(`B-spline knot multiplicity ${m} at index ${k} must be an integer in [1, ${expectedTotal}]`);
    }
    total += m;
    if (total > expectedTotal) {
      stepRefuse(`B-spline knot multiplicity sum exceeds expected knot count (${expectedTotal})`);
    }
  }
  if (total !== expectedTotal) {
    stepRefuse(`B-spline knot multiplicity sum (${total}) does not match controlPoints + degree + 1 (${expectedTotal})`);
  }
  const out = new Array<number>(total);
  let pos = 0;
  for (let k = 0; k < values.length; k++) {
    const v = values[k];
    const m = mults[k];
    for (let j = 0; j < m; j++) out[pos++] = v;
  }
  return out;
};
export const TAU = 2 * Math.PI;
export const wrap = (a: number) => ((a % TAU) + TAU) % TAU;
/** Deduplicate periodic angles in `[0, 2π)` with angular tolerance so sub-`1e-7` rad wrap-around seam slivers merge cleanly. */
export function dedupPeriodicAngles(rawAngles: readonly number[], tol = 1e-7): number[] {
  const sorted = rawAngles.map(wrap).sort((a, b) => a - b);
  const merged: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    if (merged.length === 0 || a - merged[merged.length - 1] > tol) merged.push(a);
  }
  if (merged.length > 1 && merged[0] + TAU - merged[merged.length - 1] <= tol) {
    merged.pop();
  }
  return merged;
}

// ---- geometry ----------------------------------------------------------------------------------------
export type Frame = StepFrameLike;
/** An edge's geometry, in its own direction: a line, a conic over an angle range, or a B-spline. */
export type Geo = { kind: 'line'; p: Point; q: Point } | { kind: 'conic'; f: Frame; a: number; b: number; t0: number; sweep: number } | { kind: 'curve'; c: Curve };
/** A swept curve: a B-spline over its whole domain, or a conic (param: its angle). */
export type Swept = { kind: 'curve'; c: Curve } | { kind: 'conic'; f: Frame; a: number; b: number };
export type SurfDef = { kind: 'plane'; f: Frame } | { kind: 'cylinder'; f: Frame; r: number } | { kind: 'cone'; f: Frame; r: number; tan: number } | { kind: 'sphere'; f: Frame; r: number } | { kind: 'torus'; f: Frame; R: number; r: number } | { kind: 'bspline'; s: Surface }
  /** σ(u, v) = C(u) + v·d. */
  | { kind: 'extrusion'; swept: Swept; d: Point }
  /** C(v) turned u about f.z through f.o; C lies in the half-plane of f.x (and f.z). */
  | { kind: 'revolution'; swept: Swept; f: Frame };
export type Analytic = Exclude<SurfDef, { kind: 'plane' } | { kind: 'bspline' } | { kind: 'extrusion' } | { kind: 'revolution' }>;

const conicAt = (g: Extract<Geo, { kind: 'conic' }>, t: number): Point => add(g.f.o, add(scale(g.f.x, g.a * Math.cos(t)), scale(g.f.y, g.b * Math.sin(t))));
export function geoAt(g: Geo, u: number): Point {
  if (g.kind === 'line') return add(g.p, scale(sub(g.q, g.p), u));
  if (g.kind === 'conic') return conicAt(g, g.t0 + g.sweep * u);
  const [t0, t1] = curveDomain(g.c); return evaluateCurve(g.c, t0 + (t1 - t0) * u);
}
/** The part of an edge's geometry from fraction u0 to u1. */
export function geoPart(g: Geo, u0: number, u1: number, p: Point, q: Point): Geo {
  if (g.kind === 'line') return { kind: 'line', p, q };
  if (g.kind === 'conic') return { ...g, t0: g.t0 + g.sweep * u0, sweep: g.sweep * (u1 - u0) };
  const [t0, t1] = curveDomain(g.c);
  const a = Math.max(t0, Math.min(t1, t0 + (t1 - t0) * u0));
  const b = Math.max(t0, Math.min(t1, t0 + (t1 - t0) * u1));
  if (!(b - a > 1e-13 * (t1 - t0))) stepRefuse('cannot split a B-spline edge at a zero-length interval');
  const trimmed = trimCurveDomainExact(g.c, a, b, `${g.c.id}_p`);
  trimmed.controlPoints[0] = [p[0], p[1], p[2]];
  trimmed.controlPoints[trimmed.controlPoints.length - 1] = [q[0], q[1], q[2]];
  return { kind: 'curve', c: trimmed };
}
/** Rational quadratic arc points of a conic from t0 through sweep (spans of at most a quarter turn). */
export function conicCurve(g: Extract<Geo, { kind: 'conic' }>, id: string): Curve {
  const spans = Math.max(1, Math.ceil(Math.abs(g.sweep) / (Math.PI / 2) - 1e-12)), dt = g.sweep / spans, w = Math.cos(dt / 2), cps: Point[] = [], ws: number[] = [], knots = [0, 0, 0];
  const at = (t: number, k: number): Point => add(g.f.o, add(scale(g.f.x, g.a * k * Math.cos(t)), scale(g.f.y, g.b * k * Math.sin(t))));
  for (let s = 0; s < spans; s++) { const ta = g.t0 + dt * s; if (!s) { cps.push(at(ta, 1)); ws.push(1); } cps.push(at(ta + dt / 2, 1 / w), at(ta + dt, 1)); ws.push(w, 1); if (s < spans - 1) knots.push((s + 1) / spans, (s + 1) / spans); }
  knots.push(1, 1, 1);
  return { kind: 'curve', id, degree: 2, controlPoints: cps, knots, weights: ws };
}
export function toCurve(g: Geo, id: string): Curve {
  if (g.kind === 'line') return { kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [g.p, g.q], weights: [1, 1] };
  if (g.kind === 'conic') return conicCurve(g, id);
  return {
    ...g.c,
    id,
    knots: [...g.c.knots],
    controlPoints: g.c.controlPoints.map(pt => [pt[0], pt[1], pt[2]] as Point),
    weights: [...g.c.weights],
  };
}
export function reverseCurve(c: Curve): Curve {
  const [t0, t1] = curveDomain(c);
  return { ...c, controlPoints: [...c.controlPoints].reverse(), weights: [...c.weights].reverse(), knots: [...c.knots].reverse().map(k => t0 + t1 - k) };
}

/** A surface's natural coordinates of a point (u: angle about the axis; v: height or latitude). */
export const natural = (sd: SurfDef, p: Point, overrideFrame?: Frame): [number, number] => periodicCoords(sd, p, overrideFrame);
/** On (within round-off of) the axis of frame f, where an angle about it is undefined: a pole, an apex. */
export const onAxis = (f: Frame, p: Point): boolean => {
  const d = sub(p, f.o);
  return Math.hypot(dot(d, f.x), dot(d, f.y)) <= 1e-9 * Math.max(1, Math.abs(dot(d, f.z)), len(f.o));
};
/** `flat` (the rings' samples in order) cut back into rings; undefined when the counts disagree. */
export function ringSlices<T>(flat: readonly T[], rings: readonly (readonly unknown[])[]): T[][] | undefined {
  let k = 0;
  const out = rings.map(r => { const s = flat.slice(k, k + r.length); k += r.length; return s; });
  return k === flat.length ? out : undefined;
}

// Swept curves.
export const sweptAt = (w: Swept, t: number): Point => w.kind === 'curve' ? evaluateCurve(w.c, t) : add(w.f.o, add(scale(w.f.x, w.a * Math.cos(t)), scale(w.f.y, w.b * Math.sin(t))));
/** The swept curve as NURBS: a B-spline whole, a conic from angle t0 to t1. */
export const sweptCurve = (w: Swept, t0: number, t1: number): Curve => w.kind === 'curve' ? w.c : conicCurve({ kind: 'conic', f: w.f, a: w.a, b: w.b, t0, sweep: t1 - t0 }, 'w');
const GOLDEN_INV = (Math.sqrt(5) - 1) / 2;
const GOLDEN_COMP = 1 - GOLDEN_INV;

/** The parameter of the swept curve's point nearest by `dist` (sampled, then refined by golden sections). */
export function nearestOn(w: Swept, dist: (x: Point) => number): number {
  const [t0, t1] = w.kind === 'curve' ? curveDomain(w.c) : [-Math.PI, Math.PI], N = 128;
  let best = t0, d = Infinity;
  for (let k = 0; k <= N; k++) { const t = t0 + (t1 - t0) * k / N, e = dist(sweptAt(w, t)); if (e < d) { d = e; best = t; } }
  let lo = best - (t1 - t0) / N, hi = best + (t1 - t0) / N;
  if (w.kind === 'curve') { lo = Math.max(t0, lo); hi = Math.min(t1, hi); }
  let a = lo + (hi - lo) * GOLDEN_COMP, b = lo + (hi - lo) * GOLDEN_INV;
  let fa = dist(sweptAt(w, a)), fb = dist(sweptAt(w, b));
  for (let it = 0; it < 80; it++) {
    if (fa < fb) {
      hi = b; b = a; fb = fa;
      a = lo + (hi - lo) * GOLDEN_COMP;
      fa = dist(sweptAt(w, a));
    } else {
      lo = a; a = b; fa = fb;
      b = lo + (hi - lo) * GOLDEN_INV;
      fb = dist(sweptAt(w, b));
    }
  }
  return (lo + hi) / 2;
}
/** Where a point of a surface swept by a curve lies: the curve's parameter there and the sweep's (height along d, or angle). */
function sweptCoords(sd: Extract<SurfDef, { kind: 'extrusion' } | { kind: 'revolution' }>, p: Point): [number, number] {
  if (sd.kind === 'extrusion') {
    const d = sd.d, t = nearestOn(sd.swept, x => { const w = sub(p, x); return len(sub(w, scale(d, dot(w, d)))); });
    return [t, dot(sub(p, sweptAt(sd.swept, t)), d)];
  }
  const f = sd.f, q = sub(p, f.o), h = dot(q, f.z), rho = Math.hypot(dot(q, f.x), dot(q, f.y)), m = add(f.o, add(scale(f.x, rho), scale(f.z, h)));
  return [nearestOn(sd.swept, x => len(sub(x, m))), Math.atan2(dot(q, f.y), dot(q, f.x))];
}
/** A surface swept by a curve over the face's extent (its points `pts`), parametrized as STEP has it. */
export function sweptPatch(
  sd: Extract<SurfDef, { kind: 'extrusion' } | { kind: 'revolution' }>,
  pts: readonly Point[],
  rings: readonly (readonly Point[])[],
  same: boolean,
  id: string,
  name: string,
): Surface {
  const coords = pts.map(p => sweptCoords(sd, p)), w = sd.swept;
  // The boundary's samples ring by ring (pts is the rings in order), so the angular extent is read from what the loops
  // cover rather than from the gaps between their samples (#30287).
  const ringCoords = ringSlices(coords, rings);
  // The swept curve: a B-spline whole; a conic over the arc holding the face (a little more).
  let K: Curve;
  if (w.kind === 'curve') K = w.c;
  else {
    const h = resolveCircularGap(coords.map(c => c[0]), rings, same, (start, span) => {
      const mid = start + span / 2;
      const dx = add(scale(w.f.x, -w.a * Math.sin(mid)), scale(w.f.y, w.b * Math.cos(mid)));
      if (sd.kind === 'extrusion') return unit(cross(dx, sd.d));
      const p = sweptAt(w, mid), q = sub(p, sd.f.o);
      const revU = cross(sd.f.z, sub(q, scale(sd.f.z, dot(q, sd.f.z))));
      return len(revU) > 1e-12 ? unit(cross(revU, dx)) : unit(dx);
    }, ringCoords?.map(r => r.map(c => c[0])));
    const m = Math.min(1e-3, (TAU - h.span) / 4);
    if (h.span > TAU - 1e-6) stepRefuse(`a face once round a swept circle is not supported yet (${name})`);
    K = sweptCurve(w, h.start - m, h.start + h.span + m);
  }
  const cps = K.controlPoints as Point[];
  if (sd.kind === 'extrusion') {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < coords.length; i++) {
      const v = coords[i][1];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const pad = Math.max(1e-6, 0.01 * (hi - lo)), v0 = lo - pad, v1 = hi + pad;
    return { kind: 'surface', id, degreeU: K.degree, degreeV: 1, knotsU: [...K.knots], knotsV: [0, 0, 1, 1], controlPoints: cps.map(P => [add(P, scale(sd.d, v0)), add(P, scale(sd.d, v1))]), weights: K.weights.map(x => [x, x]) };
  }
  const f = sd.f;
  const h = resolveCircularGap(coords.map(c => c[1]), rings, same, (start, span) => {
    const midAngle = start + span / 2;
    const [k0, k1] = curveDomain(K), km = (k0 + k1) / 2, eps = 1e-4 * Math.max(1, k1 - k0);
    const pMid = evaluateCurve(K, km), dv = sub(evaluateCurve(K, Math.min(k1, km + eps)), evaluateCurve(K, Math.max(k0, km - eps)));
    const rad = sub(pMid, f.o), rhoVec = add(scale(f.x, Math.cos(midAngle)), scale(f.y, Math.sin(midAngle)));
    const pOn = add(f.o, add(scale(f.z, dot(rad, f.z)), scale(rhoVec, dot(rad, f.x))));
    const du = cross(f.z, sub(pOn, f.o));
    const dvRot = add(scale(f.z, dot(dv, f.z)), scale(rhoVec, dot(dv, f.x)));
    const nVec = cross(du, dvRot);
    return len(nVec) > 1e-12 ? unit(nVec) : [0, 0, 0];
  }, ringCoords && rings.map((r, i) => r.map((p, j) => (onAxis(f, p) ? null : ringCoords[i][j][1]))));
  if (h.span > TAU - 1e-6) stepRefuse(`a face of revolution going once round without a seam is not supported (${name})`);
  const m = Math.min(1e-3, (TAU - h.span) / 4);
  const ring = conicCurve({ kind: 'conic', f: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, a: 1, b: 1, t0: h.start - m, sweep: h.span + 2 * m }, 'r');
  // Each control point turns on its own circle: its radial part along the ring's (cos, sin)/w points.
  const at = (r: Point, P: Point): Point => { const q = sub(P, f.o), x = dot(q, f.x), z = dot(q, f.z); return add(f.o, add(scale(f.z, z), add(scale(f.x, x * r[0]), scale(f.y, x * r[1])))); };
  return { kind: 'surface', id, degreeU: 2, degreeV: K.degree, knotsU: ring.knots, knotsV: [...K.knots], controlPoints: ring.controlPoints.map(r => cps.map(P => at(r as Point, P))), weights: ring.weights.map(wu => K.weights.map(wv => wu * wv)) };
}
/** A geometry turned by `angle` about the axis through o along z. */
export function turned(g: Geo, o: Point, z: Point, angle: number): Geo {
  const c = Math.cos(angle), sn = Math.sin(angle);
  const vec = (v: Point): Point => add(add(scale(v, c), scale(cross(z, v), sn)), scale(z, dot(z, v) * (1 - c)));
  const pt = (p: Point): Point => add(o, vec(sub(p, o)));
  if (g.kind === 'line') return { kind: 'line', p: pt(g.p), q: pt(g.q) };
  if (g.kind === 'conic') return { ...g, f: { o: pt(g.f.o), x: vec(g.f.x), y: vec(g.f.y), z: vec(g.f.z) } };
  return { kind: 'curve', c: { ...g.c, controlPoints: g.c.controlPoints.map(p => pt(p as Point)) } };
}

/** The profile of a surface of revolution between v0 and v1, as (ρ, h) control points, weights and knots. */
function profileOf(sd: Analytic, v0: number, v1: number): { pts: [number, number][]; w: number[]; knots: number[]; degree: number } {
  if (sd.kind === 'cylinder') return { pts: [[sd.r, v0], [sd.r, v1]], w: [1, 1], knots: [0, 0, 1, 1], degree: 1 };
  if (sd.kind === 'cone') return { pts: [[sd.r + v0 * sd.tan, v0], [sd.r + v1 * sd.tan, v1]], w: [1, 1], knots: [0, 0, 1, 1], degree: 1 };
  const [c, r] = sd.kind === 'sphere' ? [0, sd.r] : [sd.R, sd.r];
  const arc = conicCurve({ kind: 'conic', f: { o: [c, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, a: r, b: r, t0: v0, sweep: v1 - v0 }, 'p');
  return { pts: arc.controlPoints.map(p => [p[0], p[1]] as [number, number]), w: arc.weights, knots: arc.knots, degree: 2 };
}
/** The patch of a surface of revolution over angles [u0, u1] and profile [v0, v1]. */
export function revolutionPatch(sd: Analytic, u0: number, u1: number, v0: number, v1: number, id: string): Surface {
  const ring = conicCurve({ kind: 'conic', f: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, a: 1, b: 1, t0: u0, sweep: u1 - u0 }, 'r'), prof = profileOf(sd, v0, v1), f = sd.f;
  const at = (ring2: Point, rho: number, h: number): Point => add(f.o, add(scale(f.x, rho * ring2[0]), add(scale(f.y, rho * ring2[1]), scale(f.z, h))));
  return { kind: 'surface', id, degreeU: 2, degreeV: prof.degree, knotsU: ring.knots, knotsV: prof.knots,
    controlPoints: ring.controlPoints.map(rp => prof.pts.map(([rho, h]) => at(rp, rho, h))), weights: ring.weights.map(wu => prof.w.map(wv => wu * wv)) };
}
/** The surface's own outward normal at a point (for the face's sense). */
export function naturalNormal(sd: SurfDef, p: Point): Point {
  if (sd.kind === 'plane') return sd.f.z;
  if (sd.kind === 'bspline' || sd.kind === 'extrusion' || sd.kind === 'revolution') return [0, 0, 0];
  const d = sub(p, sd.f.o), h = dot(d, sd.f.z), radial = unit(sub(d, scale(sd.f.z, h)));
  if (sd.kind === 'cylinder') return radial;
  if (sd.kind === 'cone') return unit(sub(radial, scale(sd.f.z, sd.tan)));
  if (sd.kind === 'sphere') return unit(d);
  return unit(sub(d, scale(radial, sd.R)));
}

/** A sphere patch cannot retain a two-dimensional spherical image in a plane. */
export function spherePrecisionUnavailable(): never {
  return stepRefuse('SPHERICAL_SURFACE patch precision is not supported at its stored coordinates (the sphere would lose its three-dimensional shape)');
}
function sphereControlDelta(q: SectionRationalContext, p: readonly number[], origin: readonly SectionRational[]): SectionRational[] {
  return [q.sub(q.from(p[0]), origin[0]), q.sub(q.from(p[1]), origin[1]), q.sub(q.from(p[2]), origin[2])];
}
function sphereControlCross(q: SectionRationalContext, a: readonly SectionRational[], b: readonly SectionRational[]): SectionRational[] {
  return [q.sub(q.mul(a[1], b[2]), q.mul(a[2], b[1])), q.sub(q.mul(a[2], b[0]), q.mul(a[0], b[2])), q.sub(q.mul(a[0], b[1]), q.mul(a[1], b[0]))];
}
export function assertSphereRepresentation(surface: Surface): void {
  const q = new SectionRationalContext(spherePrecisionUnavailable), anchor = surface.controlPoints[0][0];
  const origin = [q.from(anchor[0]), q.from(anchor[1]), q.from(anchor[2])], zero = q.integer(0);
  let line: SectionRational[] | undefined, normal: SectionRational[] | undefined;
  for (const row of surface.controlPoints) for (const p of row) {
    const v = sphereControlDelta(q, p, origin);
    if (!line) {
      if (q.compare(v[0], zero) !== 0 || q.compare(v[1], zero) !== 0 || q.compare(v[2], zero) !== 0) line = v;
      continue;
    }
    if (!normal) {
      const n = sphereControlCross(q, line, v);
      if (q.compare(n[0], zero) !== 0 || q.compare(n[1], zero) !== 0 || q.compare(n[2], zero) !== 0) normal = n;
      continue;
    }
    const triple = q.add(q.add(q.mul(normal[0], v[0]), q.mul(normal[1], v[1])), q.mul(normal[2], v[2]));
    if (q.compare(triple, zero) !== 0) return;
  }
  spherePrecisionUnavailable();
}

// Exact-zero cone identity is a separate, regular-frustum profile, not a cone offset construction.
type EntityLookup = (value: StepValue | undefined) => StepEntity;
export function coneIdentityUnsupported(detail: string): never { return stepRefuse(`OFFSET_SURFACE exact-zero cone is not supported yet (${detail})`); }
function coneIdentityPrecisionUnavailable(): never { return coneIdentityUnsupported('the frustum would lose its three-dimensional shape or cannot be certified at its stored coordinates'); }
export function coneRecord(e: StepEntity, type: string, count: number): void {
  if (e.type !== type || e.args.length !== count || typeof e.args[0] !== 'string') stepRefuse(`OFFSET_SURFACE exact-zero cone requires ${type} with a name and ${count} attributes`);
}
export function coneBoolean(value: StepValue): void {
  if (!value || typeof value !== 'object' || !('enum' in value) || value.enum !== 'T' && value.enum !== 'F') stepRefuse('OFFSET_SURFACE exact-zero cone orientation must be BOOLEAN T or F');
}

/** A cone semi-angle is in radians. Consult only contexts that own the imported solid directly. */
export function checkConeAngleUnits(data: ReadonlyMap<number, StepEntity>): (solid: number) => void {
  let contexts: Map<number, Set<number | undefined>> | undefined;
  const checked = new Set<number>();
  const ambiguous = () => stepRefuse('CONICAL_SURFACE plane-angle unit declaration is missing or ambiguous in its representation context');
  return solid => {
    if (checked.has(solid)) return;
    if (!contexts) {
      contexts = new Map();
      for (const entity of data.values()) {
        const representation = entity.parts?.find(part => part.type === 'REPRESENTATION') ?? entity;
        if (representation.type !== 'REPRESENTATION' && representation.type !== 'SHAPE_REPRESENTATION' &&
            !representation.type.endsWith('_SHAPE_REPRESENTATION')) continue;
        const [, items, context] = representation.args;
        if (!Array.isArray(items)) continue;
        for (const item of items) {
          const number = recipeReference(item);
          if (number === undefined) continue;
          const type = data.get(number)?.type;
          if (type !== 'MANIFOLD_SOLID_BREP' && type !== 'BREP_WITH_VOIDS' && type !== 'SHELL_BASED_SURFACE_MODEL') continue;
          const owners = contexts.get(number) ?? new Set();
          owners.add(recipeReference(context));
          contexts.set(number, owners);
        }
      }
    }
    for (const owner of contexts.get(solid) ?? []) {
      const context = data.get(owner ?? -1);
      if (!context) return ambiguous();
      const contextParts = context.parts ?? [context];
      if (!contextParts.some(part => ['REPRESENTATION_CONTEXT', 'GEOMETRIC_REPRESENTATION_CONTEXT',
        'GLOBAL_UNIT_ASSIGNED_CONTEXT'].includes(part.type))) return ambiguous();
      const assignments = contextParts.filter(part => part.type === 'GLOBAL_UNIT_ASSIGNED_CONTEXT');
      if (!assignments.length) continue;
      const units = assignments[0].args[0];
      if (assignments.length !== 1 || assignments[0].args.length !== 1 || !Array.isArray(units)) return ambiguous();
      let declared = false;
      for (const ref of units) {
        const unit = data.get(recipeReference(ref) ?? -1);
        if (!unit) return ambiguous();
        const parts = unit.parts ?? [unit];
        const angles = parts.filter(part => part.type === 'PLANE_ANGLE_UNIT');
        if (!angles.length) continue;
        if (declared || angles.length !== 1 || angles[0].args.length !== 0 ||
            parts.some(part => part.type === 'LENGTH_UNIT' || part.type === 'SOLID_ANGLE_UNIT')) return ambiguous();
        declared = true;
        const si = parts.filter(part => part.type === 'SI_UNIT');
        if (si.length !== 1 || si[0].args.length !== 2 || si[0].args[0] !== null ||
            !recipeEnum(si[0].args[1], 'RADIAN') || parts.some(part => part.type === 'CONVERSION_BASED_UNIT'))
          return stepRefuse('CONICAL_SURFACE plane-angle unit is not supported. Use radians for the cone semi-angle');
      }
    }
    checked.add(solid);
  };
}
export function conePoint(e: StepEntity, direction = false): void {
  coneRecord(e, direction ? 'DIRECTION' : 'CARTESIAN_POINT', 2);
  const p = e.args[1];
  if (!Array.isArray(p) || p.length !== 3) stepRefuse('OFFSET_SURFACE exact-zero cone requires finite three-dimensional frame values');
  for (const v of p as StepValue[]) if (typeof v !== 'number' || !Number.isFinite(v)) stepRefuse('OFFSET_SURFACE exact-zero cone requires finite three-dimensional frame values');
  if (direction && (!(len(p as Point) > 0) || !Number.isFinite(len(p as Point)))) stepRefuse('OFFSET_SURFACE exact-zero cone direction must be finite and nonzero');
}
export function coneFrame(value: StepValue, get: EntityLookup): void {
  const e = get(value); coneRecord(e, 'AXIS2_PLACEMENT_3D', 4); conePoint(get(e.args[1]));
  for (const v of [e.args[2], e.args[3]]) if (v !== null) conePoint(get(v), true);
}
export function coneEdge(e: StepEntity, get: EntityLookup): void {
  coneRecord(e, 'EDGE_CURVE', 5); coneBoolean(e.args[4]);
  for (const value of [e.args[1], e.args[2]]) { const vertex = get(value); coneRecord(vertex, 'VERTEX_POINT', 2); conePoint(get(vertex.args[1])); }
}
export function conePrimitive(e: StepEntity, get: EntityLookup): void {
  if (e.type === 'LINE') {
    coneRecord(e, 'LINE', 3); conePoint(get(e.args[1]));
    const v = get(e.args[2]); coneRecord(v, 'VECTOR', 3); conePoint(get(v.args[1]), true);
  } else if (e.type === 'CIRCLE') { coneRecord(e, 'CIRCLE', 3); coneFrame(e.args[1], get); }
  else coneIdentityUnsupported(`boundary ${e.type}`);
}
export function coneWrapper(e: StepEntity): void {
  coneRecord(e, e.type, e.type === 'TRIMMED_CURVE' ? 6 : 4);
  const enumAt = e.args[e.type === 'TRIMMED_CURVE' ? 5 : 3];
  if (!enumAt || typeof enumAt !== 'object' || !('enum' in enumAt)) stepRefuse('OFFSET_SURFACE exact-zero cone curve representation must be an enumeration');
  if (e.type === 'TRIMMED_CURVE') {
    coneBoolean(e.args[4]);
    if (!Array.isArray(e.args[2]) || !Array.isArray(e.args[3]) || !['CARTESIAN', 'PARAMETER', 'UNSPECIFIED'].includes((enumAt as { enum: string }).enum)) stepRefuse('OFFSET_SURFACE exact-zero cone trimmed curve requires trim lists and a master representation');
  } else if (!Array.isArray(e.args[2]) || !['CURVE_3D', 'PCURVE_S1', 'PCURVE_S2'].includes((enumAt as { enum: string }).enum)) stepRefuse('OFFSET_SURFACE exact-zero cone surface curve requires an associated geometry list and representation');
}
export function coneFrustumLoop(loops: IFace['loops'], edges: ReadonlyMap<string, IEdge>): void {
  if (loops.length !== 1 || !loops[0].outer || loops[0].uses.length !== 4) coneIdentityUnsupported('one outer loop with two circular rims and one seam is required');
  const uses = loops[0].uses, ids: string[] = [], counts = new Map<string, number>();
  for (let i = 0; i < uses.length; i++) {
    const use = uses[i], next = uses[(i + 1) % uses.length], a = edges.get(use.edge)!, b = edges.get(next.edge)!;
    if (a.v[use.fwd ? 1 : 0] !== b.v[next.fwd ? 0 : 1]) coneIdentityUnsupported('the frustum loop must be cyclically connected');
  }
  for (const use of uses) { if (!counts.has(use.edge)) ids.push(use.edge); counts.set(use.edge, (counts.get(use.edge) ?? 0) + 1); }
  if (ids.length !== 3) coneIdentityUnsupported('two distinct circular rims and one seam are required');
  let seamId: string | undefined; for (const id of ids) if (counts.get(id) === 2) seamId = id;
  if (!seamId) coneIdentityUnsupported('the seam must be used twice');
  const seam = edges.get(seamId)!, seamUses: IUse[] = []; for (const use of uses) if (use.edge === seamId) seamUses.push(use);
  if (seam.geo.kind !== 'line' || seam.v[0] === seam.v[1] || seamUses[0].fwd === seamUses[1].fwd) coneIdentityUnsupported('a nonzero LINE seam must be used in opposite directions');
  const rims: IEdge[] = []; for (const id of ids) if (id !== seamId) rims.push(edges.get(id)!);
  for (const rim of rims) if (rim.geo.kind !== 'conic' || rim.geo.a !== rim.geo.b || rim.v[0] !== rim.v[1]) coneIdentityUnsupported('both rims must be closed CIRCLE edges');
  if (rims[0].v[0] === rims[1].v[0]) coneIdentityUnsupported('the seam must connect the two rim vertices');
  for (const rim of rims) if (!seam.v.includes(rim.v[0])) coneIdentityUnsupported('the seam must connect the two rim vertices');
}
export function coneProfile(sd: Extract<SurfDef, { kind: 'cone' }>, u0: number, u1: number, v0: number, v1: number): void {
  if (![u0, u1, v0, v1].every(Number.isFinite) || !(u1 > u0) || !(v1 > v0)) coneIdentityUnsupported('the stored patch must have nonzero finite parameter spans');
  const q = new SectionRationalContext(coneIdentityPrecisionUnavailable), r = q.from(sd.r), t = q.from(sd.tan);
  for (const v of [v0, v1]) {
    const stored = sd.r + v * sd.tan;
    if (!Number.isFinite(stored) || !(stored > 0) || q.add(r, q.mul(q.from(v), t)).n <= 0n) coneIdentityUnsupported('the padded patch reaches the apex or another nappe');
  }
}
/** Necessary affine-rank witness only; no immersion, trim or accuracy theorem. */
export function assertConeIdentityRepresentation(surface: Surface): void {
  for (let i = 0; i < surface.controlPoints.length; i++) {
    if (surface.weights[i]?.length !== surface.controlPoints[i].length) coneIdentityPrecisionUnavailable();
    for (let j = 0; j < surface.controlPoints[i].length; j++) {
      const p = surface.controlPoints[i][j], weight = surface.weights[i][j];
      if (!p.every(Number.isFinite) || !Number.isFinite(weight) || !(weight > 0)) coneIdentityPrecisionUnavailable();
    }
  }
  const q = new SectionRationalContext(coneIdentityPrecisionUnavailable), anchor = surface.controlPoints[0][0];
  const origin = [q.from(anchor[0]), q.from(anchor[1]), q.from(anchor[2])];
  let line: SectionRational[] | undefined, normal: SectionRational[] | undefined;
  for (let i = 0; i < surface.controlPoints.length; i++) for (let j = 0; j < surface.controlPoints[i].length; j++) {
    const p = surface.controlPoints[i][j];
    const v = sphereControlDelta(q, p, origin);
    if (!line) { if (v[0].n !== 0n || v[1].n !== 0n || v[2].n !== 0n) line = v; continue; }
    if (!normal) { const n = sphereControlCross(q, line, v); if (n[0].n !== 0n || n[1].n !== 0n || n[2].n !== 0n) normal = n; continue; }
    const triple = q.add(q.add(q.mul(normal[0], v[0]), q.mul(normal[1], v[1])), q.mul(normal[2], v[2]));
    if (triple.n !== 0n) return;
  }
  coneIdentityPrecisionUnavailable();
}

// ---- import ------------------------------------------------------------------------------------------
export interface IEdge { id: string; geo: Geo; v: [string, string]; name?: string }
export interface IUse { edge: string; fwd: boolean }
export interface ILoop { outer: boolean; uses: IUse[] }
export interface IFace { color?: string; id: string; sd: SurfDef; same: boolean; loops: ILoop[]; vertexPoles?: string[]; bsplinePoles?: string[]; effectiveFrame?: Frame; name?: string }

/** Read an AXIS2_PLACEMENT_3D reference into a right-handed orthonormal frame. */
export function stepFrameOf(data: ReadonlyMap<number, StepEntity>, v: unknown): Frame {
  const get = (val: unknown): StepEntity => {
    if (!val || typeof val !== 'object' || !('ref' in val)) stepRefuse('expected a reference');
    const e = data.get((val as { ref: number }).ref);
    if (!e) stepRefuse(`#${(val as { ref: number }).ref} is missing`);
    return e!;
  };
  const pointOf = (val: unknown): Point => {
    const e = get(val);
    if (e.type !== 'CARTESIAN_POINT') stepRefuse(`expected a point, found ${e.type}`);
    return (e.args[1] as number[]) as Point;
  };
  const dirOf = (val: unknown): Point => unit((get(val).args[1] as number[]) as Point);
  const e = get(v);
  if (e.type !== 'AXIS2_PLACEMENT_3D') stepRefuse(`expected AXIS2_PLACEMENT_3D, found ${e.type}`);
  const a = e.args;
  const z = a[2] === null ? [0, 0, 1] as Point : dirOf(a[2]);
  let x = a[3] === null || a[3] === undefined ? (Math.abs(z[0]) < 0.9 ? [1, 0, 0] as Point : [0, 1, 0] as Point) : dirOf(a[3]);
  x = unit(sub(x, scale(z, dot(x, z))));
  return { o: pointOf(a[1]), x, y: cross(z, x), z };
}

/** Prefix every internal topology id of a B-rep so repeated occurrences of a shared definition stay disjoint in mergeBreps. */
export function prefixBrepIds(brep: Brep, prefix: string): Brep {
  const p = (s: string) => `${prefix}${s}`;
  let lineage = brep.lineage;
  if (lineage?.entries.length) {
    const unnamedFaces = new Set<string>();
    const unnamedEdges = new Set<string>();
    for (const f of brep.faces) if (f.name === undefined) unnamedFaces.add(f.id);
    for (const e of brep.edges) if (e.name === undefined) unnamedEdges.add(e.id);
    if (unnamedFaces.size > 0 || unnamedEdges.size > 0) {
      const mapId = (id: string, kind?: 'face' | 'edge') => {
        if (kind === 'face') return unnamedFaces.has(id) ? p(id) : id;
        if (kind === 'edge') return unnamedEdges.has(id) ? p(id) : id;
        return unnamedFaces.has(id) || unnamedEdges.has(id) ? p(id) : id;
      };
      lineage = {
        version: 1,
        entries: lineage.entries.map(entry => ({
          ...entry,
          sourceEntityIds: entry.sourceEntityIds.map(id => mapId(id, entry.entityKind)),
          targetEntityIds: entry.targetEntityIds.map(id => mapId(id, entry.entityKind)),
        })),
      };
    }
  }
  return {
    ...brep,
    bodies: brep.bodies.map(b => ({ ...b, id: p(b.id), shells: b.shells.map(p) })),
    shells: brep.shells.map(s => ({ ...s, id: p(s.id), body: p(s.body), faces: s.faces.map(p) })),
    faces: brep.faces.map(f => ({
      ...f,
      id: p(f.id),
      shell: p(f.shell),
      loops: f.loops.map(p),
      surface: { ...f.surface, id: p(f.surface.id) },
    })),
    loops: brep.loops.map(l => ({ ...l, id: p(l.id), face: p(l.face), coedges: l.coedges.map(p) })),
    coedges: brep.coedges.map(c => ({
      ...c,
      id: p(c.id),
      loop: p(c.loop),
      edge: p(c.edge),
      next: p(c.next),
      prev: p(c.prev),
      twin: c.twin === null ? null : p(c.twin),
      pcurve: c.pcurve === null ? null : { ...c.pcurve, id: p(c.pcurve.id) },
    })),
    edges: brep.edges.map(e => ({ ...e, id: p(e.id), vertices: [p(e.vertices[0]), p(e.vertices[1])] as [string, string], curve: { ...e.curve, id: p(e.curve.id) } })),
    vertices: brep.vertices.map(v => ({ ...v, id: p(v.id) })),
    ...(lineage !== undefined ? { lineage } : {}),
  };
}

/** Disambiguate repeated persistent face and edge names across merged bodies without colliding with existing names. */
export function renumberDuplicateNames(brep: Brep): Brep {
  const faceNames = renumbered(brep.faces.map(f => f.name));
  const edgeNames = renumbered(brep.edges.map(e => e.name));
  const facesChanged = brep.faces.some((f, i) => faceNames[i] !== f.name);
  const edgesChanged = brep.edges.some((e, i) => edgeNames[i] !== e.name);
  if (!facesChanged && !edgesChanged) return brep;
  return {
    ...brep,
    ...(facesChanged ? { faces: brep.faces.map((f, i) => (faceNames[i] === f.name ? f : { ...f, name: faceNames[i] })) } : {}),
    ...(edgesChanged ? { edges: brep.edges.map((e, i) => (edgeNames[i] === e.name ? e : { ...e, name: edgeNames[i] })) } : {}),
  };
}


export type OffsetBasisKind = 'plane' | 'cylinder' | 'sphere' | 'cone' | 'torus' | 'bspline';
