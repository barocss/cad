import { BrepError } from '../brep/brep-core.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import type { StepFrameLike } from './step-assembly-graph-internal.js';

export type PeriodicFrame = StepFrameLike;

export type PeriodicGeo =
  | { kind: 'line'; p: Point; q: Point }
  | { kind: 'conic'; f: PeriodicFrame; a: number; b: number; t0: number; sweep: number }
  | { kind: 'curve'; c: Curve };

export type PeriodicSwept =
  | { kind: 'curve'; c: Curve }
  | { kind: 'conic'; f: PeriodicFrame; a: number; b: number };

export type PeriodicSurfDef =
  | { kind: 'plane'; f: PeriodicFrame }
  | { kind: 'cylinder'; f: PeriodicFrame; r: number }
  | { kind: 'cone'; f: PeriodicFrame; r: number; tan: number }
  | { kind: 'sphere'; f: PeriodicFrame; r: number }
  | { kind: 'torus'; f: PeriodicFrame; R: number; r: number }
  | { kind: 'bspline'; s: Surface }
  | { kind: 'extrusion'; swept: PeriodicSwept; d: Point }
  | { kind: 'revolution'; swept: PeriodicSwept; f: PeriodicFrame };

export interface PeriodicEdge {
  id: string;
  geo: PeriodicGeo;
  v: [string, string];
  name?: string;
}

export interface PeriodicUse {
  edge: string;
  fwd: boolean;
}

export interface PeriodicLoop {
  outer: boolean;
  uses: PeriodicUse[];
}

export interface PeriodicFace {
  id: string;
  sd: PeriodicSurfDef;
  same: boolean;
  loops: PeriodicLoop[];
  vertexPoles?: string[];
  effectiveFrame?: PeriodicFrame;
  name?: string;
}

const TAU = 2 * Math.PI;
const wrapAngle = (a: number): number => ((a % TAU) + TAU) % TAU;
const angleDist = (a: number, b: number): number => {
  const d = wrapAngle(a - b);
  return Math.min(d, TAU - d);
};

function refuse(detail: string): never {
  throw new BrepError('INPUT', `STEP: ${detail}`);
}

export function isPeriodicCarrier(sd: PeriodicSurfDef): boolean {
  if (sd.kind === 'cylinder' || sd.kind === 'cone' || sd.kind === 'sphere' || sd.kind === 'torus' || sd.kind === 'revolution') {
    return true;
  }
  if (sd.kind === 'extrusion') {
    if (sd.swept.kind === 'conic') return true;
    const c = sd.swept.c;
    const [t0, t1] = curveDomain(c);
    const p0 = evaluateCurve(c, t0), p1 = evaluateCurve(c, t1);
    const extent = Math.max(1, ...c.controlPoints.flat().map(Math.abs));
    return len(sub(p0, p1)) <= 1e-6 * extent;
  }
  return false;
}

function edgeGeoAt(g: PeriodicGeo, u: number): Point {
  if (g.kind === 'line') return add(g.p, scale(sub(g.q, g.p), u));
  if (g.kind === 'conic') {
    const t = g.t0 + g.sweep * u;
    return add(g.f.o, add(scale(g.f.x, g.a * Math.cos(t)), scale(g.f.y, g.b * Math.sin(t))));
  }
  const [t0, t1] = curveDomain(g.c);
  return evaluateCurve(g.c, t0 + (t1 - t0) * u);
}

/** Natural periodic (angle, profile) coordinates of `p` on `sd`, using `overrideFrame` if re-oriented. */
export function periodicCoords(
  sd: PeriodicSurfDef,
  p: Point,
  overrideFrame?: PeriodicFrame,
): [number, number] {
  if (sd.kind === 'plane' || sd.kind === 'bspline') return [0, 0];
  if (sd.kind === 'extrusion') {
    const d = sd.d;
    if (sd.swept.kind === 'conic') {
      const f = sd.swept.f, denom = dot(d, f.z);
      const q = sub(p, f.o);
      const v = Math.abs(denom) > 1e-9 ? dot(q, f.z) / denom : dot(q, d);
      const onPlane = sub(q, scale(d, v));
      const u = Math.atan2(dot(onPlane, f.y) / sd.swept.b, dot(onPlane, f.x) / sd.swept.a);
      return [u, v];
    }
    const c = sd.swept.c, [t0, t1] = curveDomain(c);
    let bestT = t0, bestD = Infinity;
    for (let k = 0; k <= 64; k++) {
      const t = t0 + (t1 - t0) * k / 64, w = sub(p, evaluateCurve(c, t));
      const perp = len(sub(w, scale(d, dot(w, d))));
      if (perp < bestD) { bestD = perp; bestT = t; }
    }
    const u = TAU * (bestT - t0) / Math.max(1e-30, t1 - t0) - Math.PI;
    return [u, dot(sub(p, evaluateCurve(c, bestT)), d)];
  }
  const f = overrideFrame ?? sd.f;
  const d = sub(p, f.o), u = Math.atan2(dot(d, f.y), dot(d, f.x)), h = dot(d, f.z);
  if (sd.kind === 'revolution') return [u, h];
  const rho = Math.hypot(dot(d, f.x), dot(d, f.y));
  if (sd.kind === 'cylinder' || sd.kind === 'cone') return [u, h];
  if (sd.kind === 'sphere') return [u, Math.atan2(h, rho)];
  return [u, Math.atan2(h, rho - sd.R)];
}

/** An empty arc of a periodic coordinate: `size` radians wide, ending (the face starting again) at `start`. */
export interface PeriodicGap {
  readonly size: number;
  readonly start: number;
}

/** Below this a gap is no gap: the boundary covers the whole turn (a face once round, or a seam split elsewhere). */
const COVERAGE_FULL_TURN_EPS = 1e-6;

/**
 * The empty arcs left by a face's boundary in one periodic coordinate (#30287), widest first. Each ring is the loop's
 * boundary samples in walking order (`null` where the coordinate is undefined — on the axis, at a pole); consecutive
 * samples cover the shorter arc between them, so a long arc sampled more coarsely than the true gap (a 330° wall with
 * 9 samples per edge leaves 41° between samples but only a 30° gap) is still read as covered. A pair exactly half a
 * turn apart is ambiguous and covers nothing. Returns `[]` when no sample is defined, and one zero-size gap when the
 * boundary covers the whole turn.
 */
export function periodicCoverageGaps(angleRings: readonly (readonly (number | null)[])[]): PeriodicGap[] {
  const iv: [number, number][] = [];
  for (const ring of angleRings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      if (a === null || !Number.isFinite(a)) continue;
      iv.push([wrapAngle(a), 0]);
      const b = ring[(i + 1) % n];
      if (b === null || b === undefined || !Number.isFinite(b)) continue;
      let d = wrapAngle(b - a);
      if (d > Math.PI) d -= TAU;
      if (Math.abs(Math.abs(d) - Math.PI) < 1e-9) continue;
      iv.push(d >= 0 ? [wrapAngle(a), d] : [wrapAngle(b), -d]);
    }
  }
  if (!iv.length) return [];
  iv.sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const [s, l] of iv) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1] + 1e-12) last[1] = Math.max(last[1], s + l);
    else merged.push([s, s + l]);
  }
  // Only the last merged arc can run past a full turn (an earlier one doing so would have swallowed every later start).
  const tail = merged[merged.length - 1];
  while (merged.length > 1 && merged[0][0] <= tail[1] - TAU) {
    tail[1] = Math.max(tail[1], merged[0][1] + TAU);
    merged.shift();
  }
  if (merged.length === 1 && merged[0][1] - merged[0][0] >= TAU - COVERAGE_FULL_TURN_EPS) return [{ size: 0, start: merged[0][0] }];
  const gaps: PeriodicGap[] = merged.map((m, i) => {
    const next = i + 1 < merged.length ? merged[i + 1][0] : merged[0][0] + TAU;
    return { size: next - m[1], start: wrapAngle(next) };
  });
  return gaps.sort((x, y) => y.size - x.size);
}

/**
 * The gaps to read a face's angular extent from: the boundary's coverage (#30287) when it leaves a gap, else the
 * empty arcs between the sample points themselves (the previous reading, kept for boundaries covering the whole turn).
 */
export function periodicGapsOf(
  angles: readonly number[],
  angleRings?: readonly (readonly (number | null)[])[],
): PeriodicGap[] {
  if (angleRings) {
    const covered = periodicCoverageGaps(angleRings);
    if (covered.length && covered[0].size > COVERAGE_FULL_TURN_EPS) return covered;
  }
  const unique = [...new Set(angles.map(wrapAngle))].sort((a, b) => a - b);
  return unique
    .map((a, i) => ({ size: i ? a - unique[i - 1] : a + TAU - unique[unique.length - 1], start: a }))
    .sort((x, y) => y.size - x.size);
}

/** Break angular ties (`gap0 ≈ gap1 ≈ π`) via loop vector area dotted against probe surface normal. */
export function resolveCircularGap(
  angles: readonly number[],
  rings: readonly (readonly Point[])[],
  same: boolean,
  probeNormal: (start: number, span: number) => Point,
  angleRings?: readonly (readonly (number | null)[])[],
): { start: number; span: number; size: number; ties: boolean } {
  const gaps = periodicGapsOf(angles, angleRings);
  let pick = gaps[0];
  const ties = gaps.length > 1 && gaps[0].size - gaps[1].size < 1e-6;
  if (ties) {
    let area: Point = [0, 0, 0];
    for (const ring of rings) {
      const origin = ring[0];
      if (!origin) continue;
      for (let i = 0; i < ring.length; i++) {
        area = add(area, scale(cross(sub(ring[i], origin), sub(ring[(i + 1) % ring.length], origin)), 0.5));
      }
    }
    const score = (g: { size: number; start: number }) =>
      dot(area, probeNormal(g.start, TAU - g.size)) * (same ? 1 : -1);
    if (score(gaps[1]) > score(gaps[0])) pick = gaps[1];
  }
  return { start: pick.start, span: TAU - pick.size, size: pick.size, ties };
}

/** Validates a VERTEX_LOOP point against the host surface geometry; refuses non-singular pinholes. */
export function validateVertexLoopOnSurface(
  sd: PeriodicSurfDef,
  polePoint: Point,
  poleVertexId: string,
  loops: readonly PeriodicLoop[],
  edges: ReadonlyMap<string, PeriodicEdge>,
  tolerance: number,
  faceLabel: string,
): { keepPole: boolean } {
  const edgeVertices = new Set<string>();
  for (const l of loops) for (const us of l.uses) {
    const e = edges.get(us.edge)!;
    edgeVertices.add(e.v[0]);
    edgeVertices.add(e.v[1]);
  }
  const alreadyInEdges = edgeVertices.has(poleVertexId);
  const scaleRef = Math.max(tolerance, 1e-5 * Math.max(1, len(polePoint)));
  if (sd.kind === 'plane' || sd.kind === 'cylinder' || sd.kind === 'extrusion') {
    return refuse(`VERTEX_LOOP bounds on non-singular ${sd.kind} face ${faceLabel} are not supported yet`);
  }
  if (sd.kind === 'torus') {
    const d = sub(polePoint, sd.f.o), h = dot(d, sd.f.z), rho = Math.hypot(dot(d, sd.f.x), dot(d, sd.f.y));
    const pinched = sd.r >= sd.R - scaleRef && Math.abs(Math.hypot(rho - sd.R, h) - sd.r) <= scaleRef && rho <= scaleRef;
    if (!pinched) {
      return refuse(`VERTEX_LOOP bounds on non-singular TOROIDAL_SURFACE ${faceLabel} are not supported yet`);
    }
    return { keepPole: !alreadyInEdges };
  }
  if (sd.kind === 'bspline') {
    const S = sd.s;
    const isCollapsedSide = (points: readonly Point[]) => points.every(pt => len(sub(pt, polePoint)) <= scaleRef);
    const cols0 = S.controlPoints.map(r => r[0]), cols1 = S.controlPoints.map(r => r[r.length - 1]);
    if (!isCollapsedSide(S.controlPoints[0]) && !isCollapsedSide(S.controlPoints[S.controlPoints.length - 1])
      && !isCollapsedSide(cols0) && !isCollapsedSide(cols1)) {
      return refuse(`VERTEX_LOOP pinhole on non-singular B_SPLINE_SURFACE ${faceLabel} is not supported yet`);
    }
    return { keepPole: false };
  }
  if (sd.kind === 'cone') {
    if (Math.abs(sd.tan) < 1e-12) return refuse(`VERTEX_LOOP on zero-slope cone ${faceLabel} is not supported yet`);
    const apex = add(sd.f.o, scale(sd.f.z, -sd.r / sd.tan));
    if (len(sub(polePoint, apex)) > scaleRef) {
      return refuse(`VERTEX_LOOP on CONICAL_SURFACE ${faceLabel} must lie at the cone apex (not supported yet)`);
    }
    return { keepPole: !alreadyInEdges };
  }
  if (sd.kind === 'sphere') {
    const radErr = Math.abs(len(sub(polePoint, sd.f.o)) - sd.r);
    if (radErr > scaleRef) {
      throw new BrepError('GEOMETRY', `STEP: VERTEX_LOOP vertex is separated from SPHERICAL_SURFACE (${faceLabel})`);
    }
    return { keepPole: !alreadyInEdges };
  }
  // Surface of revolution: pole must sit on axis of revolution at an endpoint of swept meridian.
  const q = sub(polePoint, sd.f.o), radial = len(sub(q, scale(sd.f.z, dot(q, sd.f.z))));
  if (radial > scaleRef) {
    return refuse(`VERTEX_LOOP on SURFACE_OF_REVOLUTION ${faceLabel} must lie on the revolution axis (not supported yet)`);
  }
  return { keepPole: !alreadyInEdges };
}

/** Signed winding count (~0 for contractible holes, ±1 for 2pi boundary loops) around the periodic axis. */
function loopAngularWinding(
  loop: PeriodicLoop,
  edges: ReadonlyMap<string, PeriodicEdge>,
  angleOf: (p: Point) => number,
): number {
  let total = 0;
  let prev: number | undefined;
  let first: number | undefined;
  for (const us of loop.uses) {
    const e = edges.get(us.edge)!;
    const steps = e.geo.kind === 'line' ? 2 : 12;
    for (let k = 0; k < steps; k++) {
      const u = us.fwd ? k / steps : 1 - k / steps;
      const a = angleOf(edgeGeoAt(e.geo, u));
      if (prev !== undefined) {
        total += wrapAngle(a - prev + Math.PI) - Math.PI;
      } else {
        first = a;
      }
      prev = a;
    }
  }
  if (prev !== undefined && first !== undefined) {
    total += wrapAngle(first - prev + Math.PI) - Math.PI;
  }
  return Math.round(total / TAU);
}

/** Orthogonal frame on sphere aligned cleanly with `poleAxis`. */
export function alignedSphereFrame(center: Point, poleAxis: Point): PeriodicFrame {
  const z = unit(poleAxis);
  const seed: Point = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const x = unit(sub(seed, scale(z, dot(seed, z))));
  return { o: center, x, y: cross(z, x), z };
}

export interface PeriodicSplitContext {
  readonly edges: Map<string, PeriodicEdge>;
  readonly points: Map<string, Point>;
  readonly trackOffsets: boolean;
  readonly generatedEdges: Set<string>;
  readonly edgeToLoops: Map<string, Set<PeriodicLoop>>;
  readonly indexLoop: (l: PeriodicLoop) => void;
  readonly unindexLoop: (l: PeriodicLoop) => void;
  readonly splitEdge: (eid: string, u: number) => string;
  readonly turnedGeo: (g: PeriodicGeo, o: Point, z: Point, angle: number) => PeriodicGeo;
  readonly reverseCurve: (c: Curve) => Curve;
  readonly sweptAt: (w: PeriodicSwept, t: number) => Point;
  readonly sweptCurve: (w: PeriodicSwept, t0: number, t1: number) => Curve;
  readonly nextId: (prefix: string) => string;
}

/** Build the meridian/generator cut edge geometry at `cutAngle` between `P1` and `P2`. */
function buildCutGeo(
  sd: PeriodicSurfDef,
  ctx: PeriodicSplitContext,
  overrideFrame: PeriodicFrame | undefined,
  cutAngle: number,
  seamGeo: PeriodicGeo | undefined,
  seamAngle: number | undefined,
  p1: Point,
  p2: Point,
  vStartIsP1: boolean,
): PeriodicGeo {
  if (sd.kind === 'revolution') {
    if (seamGeo && seamAngle !== undefined) {
      const g = ctx.turnedGeo(seamGeo, sd.f.o, sd.f.z, cutAngle - seamAngle);
      const directed = vStartIsP1 ? g : flipGeo(g, ctx.reverseCurve);
      if (len(sub(edgeGeoAt(directed, 0), p1)) <= 1e-6 * Math.max(1, len(p1))
        && len(sub(edgeGeoAt(directed, 1), p2)) <= 1e-6 * Math.max(1, len(p2))) {
        return directed;
      }
    }
    const baseK = sd.swept.kind === 'curve' ? sd.swept.c : ctx.sweptCurve(sd.swept, 0, TAU);
    const turnedBase = ctx.turnedGeo({ kind: 'curve', c: baseK }, sd.f.o, sd.f.z, cutAngle);
    const pStart = edgeGeoAt(turnedBase, 0), pEnd = edgeGeoAt(turnedBase, 1);
    const tol = 1e-5 * Math.max(1, len(p1), len(p2));
    if (len(sub(pStart, p1)) <= tol && len(sub(pEnd, p2)) <= tol) return turnedBase;
    if (len(sub(pEnd, p1)) <= tol && len(sub(pStart, p2)) <= tol) return flipGeo(turnedBase, ctx.reverseCurve);
    refuse('a surface of revolution cut could not match its meridian endpoints');
  }
  if (sd.kind === 'cylinder' || sd.kind === 'cone' || sd.kind === 'extrusion') {
    return { kind: 'line', p: p1, q: p2 };
  }
  const s = sd as Extract<PeriodicSurfDef, { kind: 'sphere' | 'torus' }>;
  const frame = overrideFrame ?? s.f;
  const e1 = add(scale(frame.x, Math.cos(cutAngle)), scale(frame.y, Math.sin(cutAngle)));
  const centre = s.kind === 'sphere' ? frame.o : add(frame.o, scale(e1, s.R));
  const fr: PeriodicFrame = { o: centre, x: e1, y: frame.z, z: cross(e1, frame.z) };
  const ang = (p: Point) => Math.atan2(dot(sub(p, centre), fr.y), dot(sub(p, centre), fr.x));
  const t0 = ang(p1), t1 = ang(p2);
  if (len(sub(p1, p2)) <= 1e-9 * Math.max(1, s.r)) {
    return { kind: 'conic', f: fr, a: s.r, b: s.r, t0, sweep: TAU };
  }
  const ccw = wrapAngle(t1 - t0);
  if (seamGeo) {
    const [, midLat] = periodicCoords(sd, edgeGeoAt(seamGeo, 0.5), overrideFrame);
    const via = wrapAngle(midLat - t0);
    return { kind: 'conic', f: fr, a: s.r, b: s.r, t0, sweep: via <= ccw ? ccw : ccw - TAU };
  }
  // Without a seam edge: pass through +fr.x (angle 0) when endpoints are antipodal poles.
  if (Math.abs(ccw - Math.PI) < 1e-6) {
    const via = wrapAngle(0 - t0);
    return { kind: 'conic', f: fr, a: s.r, b: s.r, t0, sweep: via <= ccw + 1e-12 ? ccw : ccw - TAU };
  }
  return { kind: 'conic', f: fr, a: s.r, b: s.r, t0, sweep: ccw <= Math.PI ? ccw : ccw - TAU };
}

function flipGeo(g: PeriodicGeo, reverseCurve: (c: Curve) => Curve): PeriodicGeo {
  if (g.kind === 'line') return { kind: 'line', p: g.q, q: g.p };
  if (g.kind === 'conic') return { ...g, t0: g.t0 + g.sweep, sweep: -g.sweep };
  return { kind: 'curve', c: reverseCurve(g.c) };
}

/** Find/split vertex along directed chain `uses` where `angleOf(pt) === cutAngle`. */
export function splitChainAtAngle(
  uses: readonly PeriodicUse[],
  cutAngle: number,
  ctx: PeriodicSplitContext,
  angleOf: (p: Point) => number,
): string | null {
  if (!uses.length) return null;
  const tol = 1e-9;
  for (const us of uses) {
    const e = ctx.edges.get(us.edge)!;
    const g = (u: number) => wrapAngle(angleOf(edgeGeoAt(e.geo, u)) - cutAngle + Math.PI) - Math.PI;
    const N = 64;
    let prev = g(0);
    if (Math.abs(prev) < 1e-12) return e.v[0];
    for (let s = 1; s <= N; s++) {
      const cur = g(s / N);
      if (Math.abs(cur) < 1e-12) return s === N ? e.v[1] : ctx.splitEdge(e.id, s / N);
      if (prev * cur < 0 && Math.abs(prev - cur) < Math.PI) {
        let lo = (s - 1) / N, hi = s / N;
        for (let it = 0; it < 80; it++) {
          const m = (lo + hi) / 2;
          if (g(m) * prev > 0) lo = m;
          else hi = m;
        }
        const u = (lo + hi) / 2;
        const hit = edgeGeoAt(e.geo, u);
        if (u < 1e-6 && len(sub(hit, ctx.points.get(e.v[0])!)) < tol) return e.v[0];
        if (u > 1 - 1e-6 && len(sub(hit, ctx.points.get(e.v[1])!)) < tol) return e.v[1];
        return ctx.splitEdge(e.id, u);
      }
      prev = cur;
    }
  }
  return null;
}

/** Select two hole-free angles (thetaA, thetaB) around [0, 2pi), with pi/6 <= Δθ <= 11pi/6. */
function pickClearCutPair(
  extents: readonly { start: number; span: number }[],
  preferredA?: number,
): readonly [number, number] | null {
  const inside = (a: number, x: { start: number; span: number }) => wrapAngle(a - x.start) <= x.span + 1e-6;
  const clearance = (a: number) =>
    extents.length === 0
      ? Math.PI
      : Math.min(...extents.map(x => inside(a, x) ? -1 : Math.min(wrapAngle(x.start - a), wrapAngle(a - x.start - x.span))));
  const cand0 = preferredA ?? 0;
  if (clearance(cand0) > 1e-5 && clearance(cand0 + Math.PI) > 1e-5) {
    return [wrapAngle(cand0), wrapAngle(cand0 + Math.PI)];
  }
  const N = 360;
  let bestScore = -1, bestPair: [number, number] | null = null;
  for (let i = 0; i < N; i++) {
    const a = (TAU * i) / N, ca = clearance(a);
    if (!(ca > 1e-5)) continue;
    // Prefer opposing angle near a + pi; fall back to any clear j in [30 deg, 330 deg].
    for (const offset of [180, 150, 210, 120, 240, 90, 270, 60, 300, 45, 315]) {
      const b = wrapAngle(a + (TAU * offset) / 360), cb = clearance(b);
      if (!(cb > 1e-5)) continue;
      const balancePenalty = 1 - Math.abs(offset - 180) / 360;
      const score = Math.min(ca, cb) * balancePenalty;
      if (score > bestScore) { bestScore = score; bestPair = [a, b]; }
    }
  }
  return bestPair;
}

/** Split one face across an internal or seamless once-round periodic configuration; returns [A, B] or null if unnecessary. */
export function trySplitPeriodicFace(
  f: PeriodicFace,
  ctx: PeriodicSplitContext,
): readonly [PeriodicFace, PeriodicFace] | null {
  const sd = f.sd;
  if (!isPeriodicCarrier(sd)) return null;

  const useFrom = (us: PeriodicUse) => { const e = ctx.edges.get(us.edge)!; return us.fwd ? e.v[0] : e.v[1]; };
  const useTo = (us: PeriodicUse) => { const e = ctx.edges.get(us.edge)!; return us.fwd ? e.v[1] : e.v[0]; };

  // Re-align sphere polar axis ONLY when no seam edge exists and pole vertices / circle rim dictate axis.
  let overrideFrame: PeriodicFrame | undefined = f.effectiveFrame;
  if (!overrideFrame && sd.kind === 'sphere' && f.vertexPoles?.length && !f.loops.some(l => l.uses.some((u, i, arr) => arr.findIndex(x => x.edge === u.edge) !== i))) {
    const poles = f.vertexPoles.map(vid => ctx.points.get(vid)!);
    const axis = poles.length >= 2 ? sub(poles[1], poles[0]) : sub(poles[0], sd.f.o);
    if (len(axis) > 1e-12) overrideFrame = alignedSphereFrame(sd.f.o, axis);
  }
  const angleOf = (p: Point) => periodicCoords(sd, p, overrideFrame)[0];
  const latOf = (p: Point) => periodicCoords(sd, p, overrideFrame)[1];

  // Check if any loop repeats an edge (a seam edge used twice inside this face).
  const li = f.loops.findIndex(l => {
    const ids = l.uses.map(u => u.edge);
    return ids.some((x, i) => ids.indexOf(x) !== i);
  });

  if (li >= 0) {
    const loop = f.loops[li], holes = f.loops.filter((_, k) => k !== li);
    const ids = loop.uses.map(u => u.edge);
    const seam = ids.find((x, i) => ids.indexOf(x) !== i)!;
    const i1 = ids.indexOf(seam), i2 = ids.lastIndexOf(seam);
    const n = loop.uses.length, rot = [...loop.uses.slice(i1), ...loop.uses.slice(0, i1)], jj = (i2 - i1 + n) % n;
    const sPlus = rot[0], c1 = rot.slice(1, jj), c2 = rot.slice(jj + 1);
    const seamEdge = ctx.edges.get(seam)!;
    const u0 = angleOf(edgeGeoAt(seamEdge.geo, 0)), uMid = angleOf(edgeGeoAt(seamEdge.geo, 0.25));
    const v0 = latOf(edgeGeoAt(seamEdge.geo, 0)), vMid = latOf(edgeGeoAt(seamEdge.geo, 0.25));
    const isTubeVSeam = (sd.kind === 'torus' || (sd.kind === 'revolution' && sd.swept.kind === 'conic'))
      && angleDist(u0, uMid) > 0.1 && angleDist(v0, vMid) < 1e-3;
    if (isTubeVSeam) {
      return splitTorusTubeSeam(f, loop, holes, seam, i1, i2, ctx);
    }

    const seamAngle = angleOf(edgeGeoAt(seamEdge.geo, 0.5));
    const holeExtents = holes.map(h => {
      const angs = h.uses.flatMap(us => Array.from({ length: 9 }, (_, i) => angleOf(edgeGeoAt(ctx.edges.get(us.edge)!.geo, i / 8))));
      const u = [...new Set(angs.map(wrapAngle))].sort((x, y) => x - y);
      const gs = u.map((x, i) => ({ size: i ? x - u[i - 1] : x + TAU - u[u.length - 1], start: x })).sort((x, y) => y.size - x.size);
      return { start: gs[0].start, span: TAU - gs[0].size };
    });
    const inside = (a: number, x: { start: number; span: number }) => wrapAngle(a - x.start) <= x.span;
    const seamBlocked = holeExtents.some(x => inside(seamAngle, x));

    if (!seamBlocked) {
      const clearance = (a: number) => Math.min(
        wrapAngle(a - seamAngle), wrapAngle(seamAngle - a),
        ...holeExtents.map(x => inside(a, x) ? -1 : Math.min(wrapAngle(x.start - a), wrapAngle(a - x.start - x.span))),
      );
      let cut = seamAngle + Math.PI;
      if (holeExtents.length && holeExtents.some(x => inside(cut, x) || clearance(cut) < 1e-3)) {
        let best = -Infinity;
        for (let k = 1; k < 720; k++) {
          const a = seamAngle + TAU * k / 720, c = clearance(a);
          if (c > best) { best = c; cut = a; }
        }
        if (!(best > 1e-6)) {
          // Every opposing cut touches at least one hole -> cut directly through crossed holes if needed.
          return cutSeamedFaceAcrossHoles(f, li, seam, sPlus, c1, c2, holes, seamAngle, cut, overrideFrame, ctx, angleOf, latOf);
        }
      }
      const Q1 = useFrom(sPlus), Q2 = useTo(sPlus);
      const P2 = splitChainAtAngle(c1, cut, ctx, angleOf) ?? Q2;
      const midUses = f.loops[li].uses, ms1 = midUses.findIndex(u => u.edge === seam && u.fwd === sPlus.fwd);
      const mRot = [...midUses.slice(ms1), ...midUses.slice(0, ms1)], mJ2 = mRot.findIndex((u, i) => i > 0 && u.edge === seam);
      const P1 = splitChainAtAngle(mRot.slice(mJ2 + 1), cut, ctx, angleOf) ?? Q1;
      const fresh = f.loops[li].uses;
      const s1 = fresh.findIndex(u => u.edge === seam && u.fwd === sPlus.fwd);
      const R = [...fresh.slice(s1), ...fresh.slice(0, s1)], j2 = R.findIndex((u, i) => i > 0 && u.edge === seam);
      const C1 = R.slice(1, j2), C2 = R.slice(j2 + 1);
      const cutAt = (chain: PeriodicUse[], P: string) => {
        const at = chain.findIndex(u => useFrom(u) === P);
        return at < 0 ? [chain, []] : [chain.slice(0, at), chain.slice(at)];
      };
      const [C1a, C1b] = cutAt(C1, P2), [C2a, C2b] = cutAt(C2, P1);
      const p1 = ctx.points.get(P1)!, p2 = ctx.points.get(P2)!, sid = ctx.nextId(`${f.id}_cut`);
      const geo = buildCutGeo(sd, ctx, overrideFrame, cut, seamEdge.geo, seamAngle, p1, p2, useFrom(sPlus) === seamEdge.v[0]);
      ctx.edges.set(sid, { id: sid, geo, v: [P1, P2] });
      if (ctx.trackOffsets) ctx.generatedEdges.add(sid);
      const half = (uses: PeriodicUse[], suffix: string, k: number): PeriodicFace => {
        const res: PeriodicFace = {
          ...f,
          id: `${f.id}${suffix}`,
          loops: [{ outer: true, uses }],
          ...(f.name ? { name: `${f.name}#${k}` } : {}),
        };
        delete res.vertexPoles;
        return res;
      };
      const A = half([R[0], ...C1a, { edge: sid, fwd: false }, ...C2b], '_a', 1);
      const B = half([{ edge: sid, fwd: true }, ...C1b, R[j2], ...C2a], '_b', 2);
      if (holes.length) {
        const relCut = wrapAngle(cut - seamAngle), probe = [...C1a, ...C2b][0];
        const aLow = probe ? wrapAngle(angleOf(edgeGeoAt(ctx.edges.get(probe.edge)!.geo, 0.5)) - seamAngle) < relCut : true;
        holes.forEach((h, k) => {
          const x = holeExtents[k], mid = x.start + x.span / 2, low = wrapAngle(mid - seamAngle) < relCut;
          (low === aLow ? A : B).loops.push({ outer: false, uses: h.uses });
        });
      }
      for (const l of f.loops) ctx.unindexLoop(l);
      for (const l of A.loops) ctx.indexLoop(l);
      for (const l of B.loops) ctx.indexLoop(l);
      return [A, B];
    }

    // Seam angle IS crossed by a hole!
    // If internal seam belongs solely to this face, drop the seam edge cleanly:
    // use a hole-free (thetaA, thetaB) pair if available, or cut across crossed holes otherwise.
    const seamShared = (ctx.edgeToLoops.get(seam)?.size ?? 0) > 1;
    const clearPair = !seamShared ? pickClearCutPair(holeExtents) : null;
    if (!seamShared) {
      ctx.unindexLoop(loop);
      ctx.edges.delete(seam);
      const convertedLoops: PeriodicLoop[] = [];
      const extraPoles: string[] = [...(f.vertexPoles ?? [])];
      if (c1.length) convertedLoops.push({ outer: false, uses: c1 });
      else { const q2 = useTo(sPlus); if (!extraPoles.includes(q2)) extraPoles.push(q2); }
      if (c2.length) convertedLoops.push({ outer: true, uses: c2 });
      else { const q1 = useFrom(sPlus); if (!extraPoles.includes(q1)) extraPoles.push(q1); }
      for (const l of convertedLoops) ctx.indexLoop(l);
      const seamless: PeriodicFace = {
        ...f,
        loops: [...convertedLoops, ...holes],
        ...(extraPoles.length ? { vertexPoles: extraPoles } : {}),
      };
      if (clearPair) return splitSeamlessOnceRound(seamless, clearPair[0], clearPair[1], overrideFrame, ctx, angleOf);
      const [thetaA, thetaB] = pickAcrossHoleCutPair(holes, ctx, angleOf);
      return cutSeamlessFaceAcrossHoles(seamless, thetaA, thetaB, overrideFrame, ctx, angleOf, latOf);
    }
    return cutSeamedFaceAcrossHoles(f, li, seam, sPlus, c1, c2, holes, seamAngle, seamAngle + Math.PI, overrideFrame, ctx, angleOf, latOf);
  }

  // No repeated seam edge in loops: check whether the face still wraps 2pi around its periodic axis!
  const axisPointAndDir = (): { o: Point; z: Point } | null => {
    if (sd.kind === 'cylinder' || sd.kind === 'cone' || sd.kind === 'sphere' || sd.kind === 'torus' || sd.kind === 'revolution') {
      const f0 = overrideFrame ?? sd.f;
      return { o: f0.o, z: f0.z };
    }
    if (sd.kind === 'extrusion') {
      if (sd.swept.kind === 'conic') return { o: sd.swept.f.o, z: sd.swept.f.z };
      return null;
    }
    return null;
  };
  const axisRef = axisPointAndDir();
  const isLoopOnceRound = (l: PeriodicLoop): boolean => {
    if (Math.abs(loopAngularWinding(l, ctx.edges, angleOf)) < 1) return false;
    const samples: number[] = [];
    for (const us of l.uses) {
      const e = ctx.edges.get(us.edge)!;
      const steps = e.geo.kind === 'line' ? 4 : 24;
      for (let i = 0; i < steps; i++) {
        const pt = edgeGeoAt(e.geo, i / steps);
        if (axisRef) {
          const q = sub(pt, axisRef.o), perp = sub(q, scale(axisRef.z, dot(q, axisRef.z)));
          if (len(perp) <= 1e-6 * Math.max(1, len(q))) continue;
        }
        samples.push(wrapAngle(angleOf(pt)));
      }
    }
    if (samples.length < 3) return false;
    const uniq = [...new Set(samples)].sort((a, b) => a - b);
    const maxGap = Math.max(...uniq.map((a, i) => (i ? a - uniq[i - 1] : a + TAU - uniq[uniq.length - 1])));
    return maxGap < Math.PI - 1e-4;
  };
  const needsAxisSplit = (f.vertexPoles?.length ?? 0) >= 2 || f.loops.some(isLoopOnceRound);
  if (!needsAxisSplit) return null;

  const windingLoops: PeriodicLoop[] = [];
  const holes: PeriodicLoop[] = [];
  for (const l of f.loops) {
    if (isLoopOnceRound(l)) windingLoops.push(l);
    else holes.push(l);
  }
  const holeExtents = holes.map(h => {
    const angs = h.uses.flatMap(us => Array.from({ length: 9 }, (_, i) => angleOf(edgeGeoAt(ctx.edges.get(us.edge)!.geo, i / 8))));
    const u = [...new Set(angs.map(wrapAngle))].sort((x, y) => x - y);
    const gs = u.map((x, i) => ({ size: i ? x - u[i - 1] : x + TAU - u[u.length - 1], start: x })).sort((x, y) => y.size - x.size);
    return { start: gs[0].start, span: TAU - gs[0].size };
  });
  const preferredA = windingLoops.length
    ? angleOf(edgeGeoAt(ctx.edges.get(windingLoops[0].uses[0].edge)!.geo, windingLoops[0].uses[0].fwd ? 0 : 1))
    : 0;
  const pair = pickClearCutPair(holeExtents, preferredA);
  if (pair) {
    return splitSeamlessOnceRound({ ...f, loops: [...windingLoops, ...holes] }, pair[0], pair[1], overrideFrame, ctx, angleOf);
  }
  const [thetaA, thetaB] = pickAcrossHoleCutPair(holes, ctx, angleOf);
  return cutSeamlessFaceAcrossHoles({ ...f, loops: [...windingLoops, ...holes] }, thetaA, thetaB, overrideFrame, ctx, angleOf, latOf);
}

/** Splits a seamless once-round face along opposing angles (thetaA, thetaB) into two half-faces. */
function splitSeamlessOnceRound(
  f: PeriodicFace,
  thetaA: number,
  thetaB: number,
  overrideFrame: PeriodicFrame | undefined,
  ctx: PeriodicSplitContext,
  angleOf: (p: Point) => number,
): readonly [PeriodicFace, PeriodicFace] {
  const sd = f.sd;
  const poles = f.vertexPoles ?? [];
  const useFrom = (us: PeriodicUse) => { const e = ctx.edges.get(us.edge)!; return us.fwd ? e.v[0] : e.v[1]; };
  const useTo = (us: PeriodicUse) => { const e = ctx.edges.get(us.edge)!; return us.fwd ? e.v[1] : e.v[0]; };

  const windingLoops: PeriodicLoop[] = [];
  const holes: PeriodicLoop[] = [];
  for (const l of f.loops) {
    if (Math.abs(loopAngularWinding(l, ctx.edges, angleOf)) >= 1) windingLoops.push(l);
    else holes.push(l);
  }
  if (windingLoops.length + poles.length !== 2) {
    return refuse(`periodic face without seam requires two boundary caps/poles (${f.name || f.id})`);
  }

  const splitRing = (ring: PeriodicLoop): { ab: PeriodicUse[]; ba: PeriodicUse[]; vA: string; vB: string } => {
    const vA = splitChainAtAngle(ring.uses, thetaA, ctx, angleOf)
      ?? refuse(`periodic boundary did not cross cut angle ${thetaA} (${f.name || f.id})`);
    const vB = splitChainAtAngle(ring.uses, thetaB, ctx, angleOf)
      ?? refuse(`periodic boundary did not cross cut angle ${thetaB} (${f.name || f.id})`);
    if (vA === vB) refuse(`periodic boundary collapsed at opposing cuts (${f.name || f.id})`);
    const uses = ring.uses, start = uses.findIndex(u => useFrom(u) === vA);
    if (start < 0) refuse(`split vertex disconnected from loop (${f.name || f.id})`);
    const rotated = [...uses.slice(start), ...uses.slice(0, start)];
    const splitAt = rotated.findIndex(u => useFrom(u) === vB);
    if (splitAt <= 0) refuse(`opposing split vertex disconnected from loop (${f.name || f.id})`);
    const seg1 = rotated.slice(0, splitAt), seg2 = rotated.slice(splitAt);
    const midAngle = (seg: PeriodicUse[]) => {
      const m = seg[Math.floor(seg.length / 2)], e = ctx.edges.get(m.edge)!;
      return angleOf(edgeGeoAt(e.geo, 0.5));
    };
    const relSpan = wrapAngle(thetaB - thetaA);
    const inAB = wrapAngle(midAngle(seg1) - thetaA) < relSpan;
    return inAB ? { ab: seg1, ba: seg2, vA, vB } : { ab: seg2, ba: seg1, vA, vB };
  };

  type EndCap = { isPole: true; pole: string } | { isPole: false; split: { ab: PeriodicUse[]; ba: PeriodicUse[]; vA: string; vB: string } };
  const caps: EndCap[] = [
    ...windingLoops.map(r => ({ isPole: false as const, split: splitRing(r) })),
    ...poles.map(p => ({ isPole: true as const, pole: p })),
  ];
  const [cap0, cap1] = caps;
  const vA0 = cap0.isPole ? cap0.pole : cap0.split.vA;
  const vB0 = cap0.isPole ? cap0.pole : cap0.split.vB;
  const vA1 = cap1.isPole ? cap1.pole : cap1.split.vA;
  const vB1 = cap1.isPole ? cap1.pole : cap1.split.vB;
  const idA = ctx.nextId(`${f.id}_seamA`), idB = ctx.nextId(`${f.id}_seamB`);
  ctx.edges.set(idA, {
    id: idA,
    geo: buildCutGeo(sd, ctx, overrideFrame, thetaA, undefined, undefined, ctx.points.get(vA0)!, ctx.points.get(vA1)!, true),
    v: [vA0, vA1],
  });
  ctx.edges.set(idB, {
    id: idB,
    geo: buildCutGeo(sd, ctx, overrideFrame, thetaB, undefined, undefined, ctx.points.get(vB0)!, ctx.points.get(vB1)!, true),
    v: [vB0, vB1],
  });
  if (ctx.trackOffsets) { ctx.generatedEdges.add(idA); ctx.generatedEdges.add(idB); }

  const makeHalfUses = (c0: PeriodicUse[], c1: PeriodicUse[]): PeriodicUse[] => {
    if (c0.length && c1.length) {
      const end0 = useTo(c0[c0.length - 1]);
      const useBFirst = end0 === vB0;
      const cutOut: PeriodicUse = { edge: useBFirst ? idB : idA, fwd: true };
      const cutBack: PeriodicUse = { edge: useBFirst ? idA : idB, fwd: false };
      if (useFrom(c1[0]) !== useTo(cutOut) || useTo(c1[c1.length - 1]) !== useFrom(cutBack) || useTo(cutBack) !== useFrom(c0[0])) {
        // Handle loops whose opposite cap ran in the same parametric orientation rather than opposite.
        const revC1 = [...c1].reverse().map(u => ({ edge: u.edge, fwd: !u.fwd }));
        if (useFrom(revC1[0]) === useTo(cutOut) && useTo(revC1[revC1.length - 1]) === useFrom(cutBack)) {
          return [...c0, cutOut, ...revC1, cutBack];
        }
        return refuse(`periodic caps have incompatible loop connectivity (${f.name || f.id})`);
      }
      return [...c0, cutOut, ...c1, cutBack];
    }
    if (!c0.length && c1.length) {
      const start1 = useFrom(c1[0]);
      const cutIn = start1 === vA1 ? { edge: idA, fwd: true } : { edge: idB, fwd: true };
      const cutOut = useTo(c1[c1.length - 1]) === vB1 ? { edge: idB, fwd: false } : { edge: idA, fwd: false };
      return [cutIn, ...c1, cutOut];
    }
    if (c0.length && !c1.length) {
      const end0 = useTo(c0[c0.length - 1]);
      const cutOut = end0 === vB0 ? { edge: idB, fwd: true } : { edge: idA, fwd: true };
      const cutIn = useFrom(c0[0]) === vA0 ? { edge: idA, fwd: false } : { edge: idB, fwd: false };
      return [...c0, cutOut, cutIn];
    }
    return [{ edge: idA, fwd: true }, { edge: idB, fwd: false }];
  };

  const uses1 = makeHalfUses(cap0.isPole ? [] : cap0.split.ab, cap1.isPole ? [] : cap1.split.ab);
  const uses2 = cap0.isPole && cap1.isPole
    ? [{ edge: idB, fwd: true }, { edge: idA, fwd: false }]
    : makeHalfUses(cap0.isPole ? [] : cap0.split.ba, cap1.isPole ? [] : cap1.split.ba);

  const half = (uses: PeriodicUse[], suffix: string, k: number): PeriodicFace => ({
    ...f,
    id: `${f.id}${suffix}`,
    loops: [{ outer: true, uses }],
    vertexPoles: undefined,
    ...(overrideFrame ? { effectiveFrame: overrideFrame } : {}),
    ...(f.name ? { name: `${f.name}#${k}` } : {}),
  });
  const A = half(uses1, '_a', 1), B = half(uses2, '_b', 2);
  const relSpan = wrapAngle(thetaB - thetaA);
  for (const h of holes) {
    const angs = h.uses.flatMap(us => Array.from({ length: 9 }, (_, i) => angleOf(edgeGeoAt(ctx.edges.get(us.edge)!.geo, i / 8))));
    const uniq = [...new Set(angs.map(wrapAngle))].sort((a, b) => a - b);
    const g0 = uniq.map((x, i) => ({ size: i ? x - uniq[i - 1] : x + TAU - uniq[uniq.length - 1], start: x })).sort((x, y) => y.size - x.size)[0];
    const mid = g0.start + (TAU - g0.size) / 2;
    (wrapAngle(mid - thetaA) < relSpan ? A : B).loops.push({ outer: false, uses: h.uses });
  }
  for (const l of f.loops) ctx.unindexLoop(l);
  for (const l of A.loops) ctx.indexLoop(l);
  for (const l of B.loops) ctx.indexLoop(l);
  return [A, B];
}

/** Splits a periodic face along `v` when a torus or closed-conic revolution seam runs circumferentially around the tube. */
function splitTorusTubeSeam(
  f: PeriodicFace,
  loop: PeriodicLoop,
  holes: PeriodicLoop[],
  seam: string,
  i1: number,
  i2: number,
  ctx: PeriodicSplitContext,
): readonly [PeriodicFace, PeriodicFace] {
  const sd = f.sd;
  const useFrom = (us: PeriodicUse) => { const e = ctx.edges.get(us.edge)!; return us.fwd ? e.v[0] : e.v[1]; };
  const useTo = (us: PeriodicUse) => { const e = ctx.edges.get(us.edge)!; return us.fwd ? e.v[1] : e.v[0]; };
  const n = loop.uses.length, rot = [...loop.uses.slice(i1), ...loop.uses.slice(0, i1)], jj = (i2 - i1 + n) % n;
  const sPlus = rot[0], c1 = rot.slice(1, jj), c2 = rot.slice(j1Or(jj));
  const vCoord = (p: Point) => periodicCoords(sd, p)[1];
  const seamEdge = ctx.edges.get(seam)!;
  const seamV = vCoord(edgeGeoAt(seamEdge.geo, 0.5)), cutV = seamV + Math.PI;
  const holeExtents = holes.map(h => {
    const angs = h.uses.flatMap(us => Array.from({ length: 9 }, (_, i) => vCoord(edgeGeoAt(ctx.edges.get(us.edge)!.geo, i / 8))));
    const u = [...new Set(angs.map(wrapAngle))].sort((x, y) => x - y);
    const gs = u.map((x, i) => ({ size: i ? x - u[i - 1] : x + TAU - u[u.length - 1], start: x })).sort((x, y) => y.size - x.size);
    return { start: gs[0].start, span: TAU - gs[0].size };
  });
  const Q1 = useFrom(sPlus), Q2 = useTo(sPlus);
  const P2 = splitChainAtAngle(c1, cutV, ctx, vCoord) ?? Q2;
  const midUses = loop.uses, ms1 = midUses.findIndex(u => u.edge === seam && u.fwd === sPlus.fwd);
  const mRot = [...midUses.slice(ms1), ...midUses.slice(0, ms1)], mj = mRot.findIndex((u, i) => i > 0 && u.edge === seam);
  const P1 = splitChainAtAngle(mRot.slice(mj + 1), cutV, ctx, vCoord) ?? Q1;
  void c2;
  const fresh = loop.uses, s1 = fresh.findIndex(u => u.edge === seam && u.fwd === sPlus.fwd);
  const R = [...fresh.slice(s1), ...fresh.slice(0, s1)], j2 = R.findIndex((u, i) => i > 0 && u.edge === seam);
  const C1 = R.slice(1, j2), C2 = R.slice(j2 + 1);
  const cutAt = (chain: PeriodicUse[], P: string) => {
    const at = chain.findIndex(u => useFrom(u) === P);
    return at < 0 ? [chain, []] : [chain.slice(0, at), chain.slice(at)];
  };
  const [C1a, C1b] = cutAt(C1, P2), [C2a, C2b] = cutAt(C2, P1);
  const p1 = ctx.points.get(P1)!, p2 = ctx.points.get(P2)!, sid = ctx.nextId(`${f.id}_vcut`);
  let geo: PeriodicGeo;
  if (sd.kind === 'torus') {
    const zVal = sd.r * Math.sin(cutV), ringR = Math.max(1e-9, sd.R + sd.r * Math.cos(cutV));
    const o = add(sd.f.o, scale(sd.f.z, zVal));
    const fr: PeriodicFrame = { o, x: sd.f.x, y: sd.f.y, z: sd.f.z };
    const ang = (p: Point) => Math.atan2(dot(sub(p, o), fr.y), dot(sub(p, o), fr.x));
    const t0 = ang(p1), t1 = ang(p2), sameDir = useFrom(sPlus) === seamEdge.v[0];
    let sweep = sameDir ? wrapAngle(t1 - t0) : -wrapAngle(t0 - t1);
    if (Math.abs(sweep) <= 1e-12) sweep = sameDir ? TAU : -TAU;
    geo = { kind: 'conic', f: fr, a: ringR, b: ringR, t0, sweep };
  } else {
    const r0 = ctx.sweptAt((sd as Extract<PeriodicSurfDef, { kind: 'revolution' }>).swept, cutV);
    const fRev = (sd as Extract<PeriodicSurfDef, { kind: 'revolution' }>).f;
    const d = sub(r0, fRev.o), h = dot(d, fRev.z), ringR = len(sub(d, scale(fRev.z, h)));
    const o = add(fRev.o, scale(fRev.z, h));
    const fr: PeriodicFrame = { o, x: fRev.x, y: fRev.y, z: fRev.z };
    const ang = (p: Point) => Math.atan2(dot(sub(p, o), fr.y), dot(sub(p, o), fr.x));
    const t0 = ang(p1), t1 = ang(p2), sameDir = useFrom(sPlus) === seamEdge.v[0];
    let sweep = sameDir ? wrapAngle(t1 - t0) : -wrapAngle(t0 - t1);
    if (Math.abs(sweep) <= 1e-12) sweep = sameDir ? TAU : -TAU;
    geo = { kind: 'conic', f: fr, a: ringR, b: ringR, t0, sweep };
  }
  ctx.edges.set(sid, { id: sid, geo, v: [P1, P2] });
  if (ctx.trackOffsets) ctx.generatedEdges.add(sid);
  const half = (uses: PeriodicUse[], suffix: string, k: number): PeriodicFace => {
    const res: PeriodicFace = {
      ...f, id: `${f.id}${suffix}`, loops: [{ outer: true, uses }],
      ...(f.name ? { name: `${f.name}#${k}` } : {}),
    };
    delete res.vertexPoles;
    return res;
  };
  const A = half([R[0], ...C1a, { edge: sid, fwd: false }, ...C2b], '_va', 1);
  const B = half([{ edge: sid, fwd: true }, ...C1b, R[j2], ...C2a], '_vb', 2);
  if (holes.length) {
    const relCut = wrapAngle(cutV - seamV), probe = [...C1a, ...C2b][0];
    const aLow = probe ? wrapAngle(vCoord(edgeGeoAt(ctx.edges.get(probe.edge)!.geo, 0.5)) - seamV) < relCut : true;
    holes.forEach((h, k) => {
      const x = holeExtents[k], mid = x.start + x.span / 2, low = wrapAngle(mid - seamV) < relCut;
      (low === aLow ? A : B).loops.push({ outer: false, uses: h.uses });
    });
  }
  for (const l of f.loops) ctx.unindexLoop(l);
  for (const l of A.loops) ctx.indexLoop(l);
  for (const l of B.loops) ctx.indexLoop(l);
  return [A, B];
}

function j1Or(n: number): number { return n + 1; }

/** Pick an angle pair (thetaA, thetaB) maximizing clearance from hole vertices so cuts cross holes transversely. */
function pickAcrossHoleCutPair(
  holes: readonly PeriodicLoop[],
  ctx: PeriodicSplitContext,
  angleOf: (p: Point) => number,
): readonly [number, number] {
  const avoidAngles: number[] = [];
  for (const h of holes) {
    for (const us of h.uses) {
      const e = ctx.edges.get(us.edge)!;
      const a0 = wrapAngle(angleOf(ctx.points.get(e.v[0])!));
      const a1 = wrapAngle(angleOf(ctx.points.get(e.v[1])!));
      avoidAngles.push(a0, a1);
    }
  }
  if (!avoidAngles.length) return [0, Math.PI];
  let bestA = Math.PI / 2, bestScore = -1;
  for (let i = 0; i < 360; i++) {
    const a = (TAU * i) / 360, b = wrapAngle(a + Math.PI);
    const minDist = Math.min(
      ...avoidAngles.map(v => Math.min(angleDist(a, v), angleDist(b, v))),
    );
    if (minDist > bestScore) { bestScore = minDist; bestA = a; }
  }
  return [bestA, wrapAngle(bestA + Math.PI)];
}

/** Splits every edge in `loop` that crosses `cutAngle`; returns deduplicated crossing vertices. */
function splitLoopAtAngle(
  loop: PeriodicLoop,
  cutAngle: number,
  ctx: PeriodicSplitContext,
  angleOf: (p: Point) => number,
  faceLabel: string,
): string[] {
  const crossed: string[] = [];
  let guard = 0;
  while (guard++ < 32) {
    let found = false;
    for (const us of [...loop.uses]) {
      const e = ctx.edges.get(us.edge)!;
      const g = (u: number) => wrapAngle(angleOf(edgeGeoAt(e.geo, u)) - cutAngle + Math.PI) - Math.PI;
      const N = 64;
      let prev = g(0);
      if (Math.abs(prev) < 1e-12 && !crossed.includes(e.v[0])) { crossed.push(e.v[0]); }
      for (let s = 1; s <= N; s++) {
        const cur = g(s / N);
        if (Math.abs(cur) < 1e-12) {
          if (s === N) {
            if (!crossed.includes(e.v[1])) crossed.push(e.v[1]);
            prev = cur; continue;
          }
          const vid = ctx.splitEdge(e.id, s / N);
          if (!crossed.includes(vid)) crossed.push(vid);
          found = true; break;
        }
        if (prev * cur < 0 && Math.abs(prev - cur) < Math.PI) {
          let lo = (s - 1) / N, hi = s / N;
          for (let it = 0; it < 80; it++) {
            const m = (lo + hi) / 2;
            if (g(m) * prev > 0) lo = m; else hi = m;
          }
          const u = (lo + hi) / 2, hit = edgeGeoAt(e.geo, u);
          const vid = u < 1e-6 && len(sub(hit, ctx.points.get(e.v[0])!)) < 1e-9 ? e.v[0]
            : u > 1 - 1e-6 && len(sub(hit, ctx.points.get(e.v[1])!)) < 1e-9 ? e.v[1]
            : ctx.splitEdge(e.id, u);
          if (!crossed.includes(vid)) crossed.push(vid);
          found = true; break;
        }
        prev = cur;
      }
      if (found) break;
    }
    if (!found) break;
  }
  if (crossed.length === 1) refuse(`hole grazed cut angle orthogonally on ${faceLabel}`);
  return crossed;
}

function connectCutIntervals(
  crossings: readonly string[],
  cutAngle: number,
  seamGeo: PeriodicGeo | undefined,
  seamAngle: number | undefined,
  sd: PeriodicSurfDef,
  overrideFrame: PeriodicFrame | undefined,
  dirA: PeriodicUse[],
  dirB: PeriodicUse[],
  edgePrefix: string,
  poleFallbackAForward: boolean,
  ctx: PeriodicSplitContext,
  useFrom: (us: PeriodicUse) => string,
  useTo: (us: PeriodicUse) => string,
  latOf: (p: Point) => number,
  faceLabel: string,
): void {
  if (!crossings.length) return;
  if (crossings.length < 2 || crossings.length % 2 !== 0) {
    refuse(`a hole across the seam left invalid crossings on ${faceLabel}`);
  }
  const sorted = [...crossings].sort((a, b) => latOf(ctx.points.get(a)!) - latOf(ctx.points.get(b)!));
  const netBalance = (pool: readonly PeriodicUse[], vid: string) => {
    let bal = 0;
    for (const u of pool) {
      if (useTo(u) === vid) bal++;
      if (useFrom(u) === vid) bal--;
    }
    return bal;
  };
  for (let m = 0; m < sorted.length; m += 2) {
    const va = sorted[m], vb = sorted[m + 1];
    const eid = ctx.nextId(`${edgePrefix}_${m / 2}`);
    const geo = buildCutGeo(sd, ctx, overrideFrame, cutAngle, seamGeo, seamAngle, ctx.points.get(va)!, ctx.points.get(vb)!, true);
    ctx.edges.set(eid, { id: eid, geo, v: [va, vb] });
    if (ctx.trackOffsets) ctx.generatedEdges.add(eid);
    const balA = netBalance(dirA, va), balB = netBalance(dirA, vb);
    const aOutFromVa = balA !== 0 ? balA > 0 : balB !== 0 ? balB < 0 : poleFallbackAForward;
    dirA.push({ edge: eid, fwd: aOutFromVa });
    dirB.push({ edge: eid, fwd: !aOutFromVa });
  }
}

function traceEdgeCycles(
  pool: PeriodicUse[],
  useFrom: (us: PeriodicUse) => string,
  useTo: (us: PeriodicUse) => string,
  faceLabel: string,
): PeriodicUse[][] {
  const byFrom = new Map<string, PeriodicUse[]>();
  for (const u of pool) {
    const k = useFrom(u);
    byFrom.set(k, [...(byFrom.get(k) ?? []), u]);
  }
  const cycles: PeriodicUse[][] = [], used = new Set<PeriodicUse>();
  for (const seed of pool) {
    if (used.has(seed)) continue;
    const cyc: PeriodicUse[] = [];
    let cur: PeriodicUse | undefined = seed;
    while (cur && !used.has(cur)) {
      used.add(cur); cyc.push(cur);
      const nxtList: PeriodicUse[] = (byFrom.get(useTo(cur)) ?? []).filter(x => !used.has(x));
      cur = nxtList[0];
    }
    if (!cyc.length || useTo(cyc[cyc.length - 1]) !== useFrom(cyc[0])) {
      refuse(`crossed hole cut produced an unclosed boundary loop on ${faceLabel}`);
    }
    cycles.push(cyc);
  }
  return cycles;
}

/** Splits a seamed face along `cutAngle` directly across holes when no hole-free angle pair exists. */
function cutSeamedFaceAcrossHoles(
  f: PeriodicFace,
  li: number,
  seam: string,
  sPlus: PeriodicUse,
  c1Orig: PeriodicUse[],
  c2Orig: PeriodicUse[],
  holes: PeriodicLoop[],
  seamAngle: number,
  cutAngle: number,
  overrideFrame: PeriodicFrame | undefined,
  ctx: PeriodicSplitContext,
  angleOf: (p: Point) => number,
  latOf: (p: Point) => number,
): readonly [PeriodicFace, PeriodicFace] {
  const sd = f.sd, faceLabel = f.name || f.id;
  const useFrom = (us: PeriodicUse) => { const e = ctx.edges.get(us.edge)!; return us.fwd ? e.v[0] : e.v[1]; };
  const useTo = (us: PeriodicUse) => { const e = ctx.edges.get(us.edge)!; return us.fwd ? e.v[1] : e.v[0]; };

  const loop = f.loops[li];
  const p2 = splitChainAtAngle(c1Orig, cutAngle, ctx, angleOf);
  const p1 = splitChainAtAngle(c2Orig, cutAngle, ctx, angleOf);
  const holeCrossings = new Map<PeriodicLoop, string[]>();
  const uncutHoles: PeriodicLoop[] = [];
  for (const h of holes) {
    const cs = splitLoopAtAngle(h, cutAngle, ctx, angleOf, faceLabel);
    if (cs.length >= 2) holeCrossings.set(h, cs);
    else uncutHoles.push(h);
  }
  const allCrossings = [...new Set([...(p1 ? [p1] : []), ...(p2 ? [p2] : []), ...[...holeCrossings.values()].flat()])];
  const seamEdge = ctx.edges.get(seam)!;
  const fresh = loop.uses, s1 = fresh.findIndex(u => u.edge === seam && u.fwd === sPlus.fwd);
  const R = [...fresh.slice(s1), ...fresh.slice(0, s1)], j2 = R.findIndex((u, i) => i > 0 && u.edge === seam);
  const C1 = R.slice(1, j2), C2 = R.slice(j2 + 1);
  const cutAt = (chain: PeriodicUse[], P: string | null) => {
    if (!P) return [chain, []] as [PeriodicUse[], PeriodicUse[]];
    const at = chain.findIndex(u => useFrom(u) === P);
    return at < 0 ? [chain, []] : [chain.slice(0, at), chain.slice(at)];
  };
  const [C1a, C1b] = cutAt(C1, p2), [C2a, C2b] = cutAt(C2, p1);
  const relCut = wrapAngle(cutAngle - seamAngle);
  const probe = [...C1a, ...C2b][0];
  const aLow = probe ? wrapAngle(angleOf(edgeGeoAt(ctx.edges.get(probe.edge)!.geo, 0.5)) - seamAngle) < relCut : true;
  const sideOfUse = (us: PeriodicUse): 'A' | 'B' => {
    const e = ctx.edges.get(us.edge)!, u = angleOf(edgeGeoAt(e.geo, 0.5));
    const low = wrapAngle(u - seamAngle) < relCut;
    return low === aLow ? 'A' : 'B';
  };
  const dirA: PeriodicUse[] = [R[0], ...C1a, ...C2b];
  const dirB: PeriodicUse[] = [...C1b, R[j2], ...C2a];
  for (const h of holeCrossings.keys()) {
    for (const us of h.uses) (sideOfUse(us) === 'A' ? dirA : dirB).push(us);
  }
  connectCutIntervals(allCrossings, cutAngle, seamEdge.geo, seamAngle, sd, overrideFrame, dirA, dirB, `${f.id}_hcut`, true, ctx, useFrom, useTo, latOf, faceLabel);
  const cyclesA = traceEdgeCycles(dirA, useFrom, useTo, faceLabel);
  const cyclesB = traceEdgeCycles(dirB, useFrom, useTo, faceLabel);
  if (cyclesA.length !== 1 || cyclesB.length !== 1) {
    refuse(`multiple disconnected components across seam hole are not supported yet (${faceLabel})`);
  }
  const makeHalf = (uses: PeriodicUse[], suffix: string, k: number): PeriodicFace => {
    const res: PeriodicFace = { ...f, id: `${f.id}${suffix}`, loops: [{ outer: true, uses }], ...(f.name ? { name: `${f.name}#${k}` } : {}) };
    delete res.vertexPoles;
    return res;
  };
  const A = makeHalf(cyclesA[0], '_a', 1), B = makeHalf(cyclesB[0], '_b', 2);
  for (const h of uncutHoles) {
    const ang = angleOf(edgeGeoAt(ctx.edges.get(h.uses[0].edge)!.geo, 0.5));
    (wrapAngle(ang - seamAngle) < relCut ? (aLow ? A : B) : (aLow ? B : A)).loops.push({ outer: false, uses: h.uses });
  }
  for (const l of f.loops) ctx.unindexLoop(l);
  for (const l of A.loops) ctx.indexLoop(l);
  for (const l of B.loops) ctx.indexLoop(l);
  return [A, B];
}

/** Splits a seamless once-round face along opposing (thetaA, thetaB) directly across crossed holes. */
function cutSeamlessFaceAcrossHoles(
  f: PeriodicFace,
  thetaA: number,
  thetaB: number,
  overrideFrame: PeriodicFrame | undefined,
  ctx: PeriodicSplitContext,
  angleOf: (p: Point) => number,
  latOf: (p: Point) => number,
): readonly [PeriodicFace, PeriodicFace] {
  const sd = f.sd, faceLabel = f.name || f.id;
  const poles = f.vertexPoles ?? [];
  const useFrom = (us: PeriodicUse) => { const e = ctx.edges.get(us.edge)!; return us.fwd ? e.v[0] : e.v[1]; };
  const useTo = (us: PeriodicUse) => { const e = ctx.edges.get(us.edge)!; return us.fwd ? e.v[1] : e.v[0]; };

  const windingLoops: PeriodicLoop[] = [];
  const holes: PeriodicLoop[] = [];
  for (const l of f.loops) {
    if (Math.abs(loopAngularWinding(l, ctx.edges, angleOf)) >= 1) windingLoops.push(l);
    else holes.push(l);
  }
  if (windingLoops.length + poles.length !== 2) {
    return refuse(`periodic face without seam requires two boundary caps/poles (${faceLabel})`);
  }

  const crossA: string[] = [...poles];
  const crossB: string[] = [...poles];
  const dirA: PeriodicUse[] = [];
  const dirB: PeriodicUse[] = [];
  const relSpan = wrapAngle(thetaB - thetaA);

  for (const ring of windingLoops) {
    const vA = splitChainAtAngle(ring.uses, thetaA, ctx, angleOf)
      ?? refuse(`periodic boundary did not cross cut angle ${thetaA} (${faceLabel})`);
    const vB = splitChainAtAngle(ring.uses, thetaB, ctx, angleOf)
      ?? refuse(`periodic boundary did not cross cut angle ${thetaB} (${faceLabel})`);
    if (vA === vB) refuse(`periodic boundary collapsed at opposing cuts (${faceLabel})`);
    crossA.push(vA); crossB.push(vB);
    const start = ring.uses.findIndex(u => useFrom(u) === vA);
    const rotated = [...ring.uses.slice(start), ...ring.uses.slice(0, start)];
    const splitAt = rotated.findIndex(u => useFrom(u) === vB);
    if (start < 0 || splitAt <= 0) refuse(`split vertex disconnected from loop (${faceLabel})`);
    const seg1 = rotated.slice(0, splitAt), seg2 = rotated.slice(splitAt);
    const m = seg1[Math.floor(seg1.length / 2)], eMid = ctx.edges.get(m.edge)!;
    const inA = wrapAngle(angleOf(edgeGeoAt(eMid.geo, 0.5)) - thetaA) < relSpan;
    dirA.push(...(inA ? seg1 : seg2));
    dirB.push(...(inA ? seg2 : seg1));
  }

  const uncutHoles: PeriodicLoop[] = [];
  for (const h of holes) {
    const csA = splitLoopAtAngle(h, thetaA, ctx, angleOf, faceLabel);
    const csB = splitLoopAtAngle(h, thetaB, ctx, angleOf, faceLabel);
    if (!csA.length && !csB.length) {
      uncutHoles.push(h);
      continue;
    }
    crossA.push(...csA);
    crossB.push(...csB);
    for (const us of h.uses) {
      const mid = angleOf(edgeGeoAt(ctx.edges.get(us.edge)!.geo, 0.5));
      (wrapAngle(mid - thetaA) < relSpan ? dirA : dirB).push(us);
    }
  }

  const uniqA = [...new Set(crossA)];
  const uniqB = [...new Set(crossB)];
  connectCutIntervals(uniqA, thetaA, undefined, undefined, sd, overrideFrame, dirA, dirB, `${f.id}_hcutA`, true, ctx, useFrom, useTo, latOf, faceLabel);
  connectCutIntervals(uniqB, thetaB, undefined, undefined, sd, overrideFrame, dirA, dirB, `${f.id}_hcutB`, false, ctx, useFrom, useTo, latOf, faceLabel);

  const cyclesA = traceEdgeCycles(dirA, useFrom, useTo, faceLabel);
  const cyclesB = traceEdgeCycles(dirB, useFrom, useTo, faceLabel);
  if (cyclesA.length !== 1 || cyclesB.length !== 1) {
    refuse(`multiple disconnected components across periodic holes are not supported yet (${faceLabel})`);
  }
  const makeHalf = (uses: PeriodicUse[], suffix: string, k: number): PeriodicFace => {
    const res: PeriodicFace = {
      ...f,
      id: `${f.id}${suffix}`,
      loops: [{ outer: true, uses }],
      ...(overrideFrame ? { effectiveFrame: overrideFrame } : {}),
      ...(f.name ? { name: `${f.name}#${k}` } : {}),
    };
    delete res.vertexPoles;
    return res;
  };
  const A = makeHalf(cyclesA[0], '_a', 1), B = makeHalf(cyclesB[0], '_b', 2);
  for (const h of uncutHoles) {
    const ang = angleOf(edgeGeoAt(ctx.edges.get(h.uses[0].edge)!.geo, 0.5));
    (wrapAngle(ang - thetaA) < relSpan ? A : B).loops.push({ outer: false, uses: h.uses });
  }
  for (const l of f.loops) ctx.unindexLoop(l);
  for (const l of A.loops) ctx.indexLoop(l);
  for (const l of B.loops) ctx.indexLoop(l);
  return [A, B];
}
