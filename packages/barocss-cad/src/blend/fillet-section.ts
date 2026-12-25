// R10.1 (D88): a fillet's cross-section where its two faces are lines or circles in the section — the translational
// case (planes along the edge, cylinders whose axis runs along it: the section square to the edge) and the coaxial
// case (surfaces of revolution about the edge's circle's axis: the meridian section). The rolling ball's centre is
// where the two curves offset by r towards the corner meet, its contacts the centre's feet on the curves (exact:
// lines and circles offset to lines and circles). The tool is the region between the faces and the fillet arc,
// grown by g outside the corner along the faces' own outward offsets (exact lines and concentric arcs), so no
// tool face lies on a face of the body and the growth stays on the faces' far side however they curve.
import { BrepError } from '../brep/brep-core.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';
import type { XY } from '../types.js';
import { len2 } from '../core/vec3.js';

export type { XY };
/** A face in the section: a line through p along d (unit), or a circle about c of radius r. */
export type SectionCurve = { readonly kind: 'line'; readonly p: XY; readonly d: XY } | { readonly kind: 'circle'; readonly c: XY; readonly r: number };
/** A face at the edge's point X: its curve, the direction into it (w, square to the edge) and its outward normal n. */
export interface SectionSide { readonly curve: SectionCurve; readonly w: XY; readonly n: XY }
export interface FilletSection {
  /** The tool's profile; its last segment is the fillet arc (tags `t0`–`t3`, `f`). */
  readonly profile: ProfileSegmentInput[];
  readonly tags: string[];
  /** The ball's centre and its contacts on face 1 and face 2. */
  readonly centre: XY; readonly contacts: [XY, XY];
  readonly convex: boolean;
  /** The growth used (reduced from the one asked for where a face's circle would shrink past half its radius). */
  readonly g: number;
}
/** Why a fillet has no closed-form section here (R10.1's typed refusals + #3865 G2 / edgeRadii refusals). */
export type FilletRefusal =
  | 'TANGENT_FACES'
  | 'RADIUS_EXCEEDS_FACE'
  | 'RADIUS_EXCEEDS_CURVATURE'
  | 'NOT_ANALYTIC_PAIR'
  | 'CONTACT_LEAVES_FACE'
  | 'APPROX_TOLERANCE_NOT_MET'
  | 'G2_FILLET_UNSUPPORTED_TOPOLOGY'
  | 'EDGE_RADII_INVALID'
  | 'EDGE_RADII_LENGTH_MISMATCH';
const KIND: Record<FilletRefusal, 'SELECTION' | 'CAPABILITY' | 'PARAMETER'> = {
  TANGENT_FACES: 'SELECTION',
  RADIUS_EXCEEDS_FACE: 'PARAMETER',
  RADIUS_EXCEEDS_CURVATURE: 'PARAMETER',
  NOT_ANALYTIC_PAIR: 'CAPABILITY',
  CONTACT_LEAVES_FACE: 'PARAMETER',
  APPROX_TOLERANCE_NOT_MET: 'CAPABILITY',
  G2_FILLET_UNSUPPORTED_TOPOLOGY: 'CAPABILITY',
  EDGE_RADII_INVALID: 'PARAMETER',
  EDGE_RADII_LENGTH_MISMATCH: 'PARAMETER',
};
/** A typed refusal: `B-rep: <SELECTION|CAPABILITY|PARAMETER>: [<code>] <detail>` (finishEdges maps it to the part error). */
export const refuseFillet = (code: FilletRefusal, detail: string, diagnostic?: KernelDiagnostic): never => {
  throw new BrepError(KIND[code] === 'PARAMETER' ? 'INPUT' : 'GEOMETRY', `${KIND[code]}: [${code}] ${detail}`, undefined, undefined, diagnostic);
};

const dot2 = (a: XY, b: XY) => a[0] * b[0] + a[1] * b[1];
const cross2 = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];
const at2 = (p: XY, d: XY, k: number): XY => [p[0] + d[0] * k, p[1] + d[1] * k];
const sub2 = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const unit2 = (v: XY): XY => { const l = len2(v); return [v[0] / l, v[1] / l]; };
const dist2 = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** +1 when the side's outward normal at X points away from its circle's centre, −1 towards it; 0 for a line. */
function outwardOf(s: SectionSide, X: XY): number {
  return s.curve.kind === 'line' ? 0 : Math.sign(dot2(s.n, sub2(X, s.curve.c)));
}
/** The side's curve moved k along its outward normal (k < 0: inward), or null when a circle shrinks to nothing. */
function offsetCurve(s: SectionSide, tau: number, k: number): SectionCurve | null {
  if (s.curve.kind === 'line') return { kind: 'line', p: at2(s.curve.p, s.n, k), d: s.curve.d };
  const r = s.curve.r + tau * k;
  return r > 0 ? { kind: 'circle', c: s.curve.c, r } : null;
}
/** Where two section curves meet (lines whole, circles whole). */
function meet(a: SectionCurve, b: SectionCurve): XY[] {
  if (a.kind === 'line' && b.kind === 'line') {
    const det = cross2(a.d, b.d);
    if (Math.abs(det) < 1e-14) return [];
    return [at2(a.p, a.d, cross2(sub2(b.p, a.p), b.d) / det)];
  }
  if (a.kind === 'circle' && b.kind === 'line') return meet(b, a);
  if (a.kind === 'line' && b.kind === 'circle') {
    const f = at2(a.p, a.d, dot2(sub2(b.c, a.p), a.d)), h2 = b.r * b.r - dot2(sub2(b.c, f), sub2(b.c, f));
    if (h2 < -1e-12 * b.r * b.r) return [];
    const h = Math.sqrt(Math.max(0, h2));
    return h === 0 ? [f] : [at2(f, a.d, -h), at2(f, a.d, h)];
  }
  const A = a as Extract<SectionCurve, { kind: 'circle' }>, B = b as Extract<SectionCurve, { kind: 'circle' }>;
  const D = dist2(A.c, B.c);
  if (D < 1e-14 * Math.max(A.r, B.r)) return [];
  const x = (D * D + A.r * A.r - B.r * B.r) / (2 * D), h2 = A.r * A.r - x * x;
  if (h2 < -1e-12 * A.r * A.r) return [];
  const e = unit2(sub2(B.c, A.c)), f = at2(A.c, e, x), h = Math.sqrt(Math.max(0, h2)), m: XY = [-e[1], e[0]];
  return h === 0 ? [f] : [at2(f, m, -h), at2(f, m, h)];
}
/** The point of the side's curve nearest y (a circle's in y's direction from its centre). */
function footOn(c: SectionCurve, y: XY): XY {
  if (c.kind === 'line') return at2(c.p, c.d, dot2(sub2(y, c.p), c.d));
  return at2(c.c, unit2(sub2(y, c.c)), c.r);
}
/** The side's outward normal at a point of its curve. */
function normalAt(s: SectionSide, tau: number, y: XY): XY {
  if (s.curve.kind === 'line') return s.n;
  const u = unit2(sub2(y, s.curve.c));
  return [u[0] * tau, u[1] * tau];
}
/** The short way about c from a to b. */
const shortWay = (c: XY, a: XY, b: XY): 'ccw' | 'cw' => cross2(sub2(a, c), sub2(b, c)) > 0 ? 'ccw' : 'cw';
/** The segment from `start` along the curve (a line, or an arc of a circle the short way) to the next segment's start. */
function along(c: SectionCurve, start: XY, end: XY): ProfileSegmentInput {
  return c.kind === 'line' ? { kind: 'line', start } : { kind: 'arc', start, center: c.c, direction: shortWay(c.c, start, end) };
}
/** Of points, the one nearest X (or null). */
function nearest(points: XY[], X: XY): XY | null {
  let best: XY | null = null, d = Infinity;
  for (const p of points) { const e = dist2(p, X); if (e < d) { d = e; best = p; } }
  return best;
}

const SECTION_TAGS: readonly string[] = Object.freeze(['t0', 't1', 't2', 't3', 'f']);

/** The point at arc-length `d` along a section side from X in direction `s.w` (exact for lines and circles). */
function pointAtDistance(X: XY, s: SectionSide, d: number, name: string, faceIndex: number): XY {
  if (s.curve.kind === 'line') return at2(X, s.w, d);
  const { c, r } = s.curve;
  const maxArc = 0.5 * Math.PI * r;
  if (!(d < maxArc - 1e-9 * r)) {
    refuseFillet('RADIUS_EXCEEDS_CURVATURE', `edge ${name}: chamfer distance ${+d.toFixed(6)} mm exceeds quarter-arc curvature limit ${+maxArc.toFixed(6)} mm on face ${faceIndex}`, {
      diagnosticCode: 'RADIUS_EXCEEDS_CURVATURE',
      entityIds: [name],
      measured: d,
      limit: maxArc,
      unit: 'mm',
      recoveryHint: 'Use a smaller chamfer distance along the curved face.',
    });
  }
  const ux = X[0] - c[0], uy = X[1] - c[1];
  const dir = Math.sign(cross2([ux, uy], s.w)) || 1;
  const ang = dir * (d / r);
  const ca = Math.cos(ang), sa = Math.sin(ang);
  return [c[0] + ux * ca - uy * sa, c[1] + ux * sa + uy * ca];
}

/**
 * The chamfer of distances (d1, d2) along two section sides (lines or circles) meeting at X, its tool
 * grown by g outside the corner along both sides' outward offsets so no tool face lies on the body.
 */
export function chamferSection(X: XY, s1: SectionSide, s2: SectionSide, d1: number, d2: number, g: number, name: string, scale: number): FilletSection {
  if (dot2(s1.w, s2.w) < -1 + 1e-9) refuseFillet('TANGENT_FACES', `edge ${name}: its faces meet tangentially; there is no corner to finish`);
  const convex = dot2(s2.w, s1.n) < 0, sigma = convex ? -1 : 1, tau1 = outwardOf(s1, X), tau2 = outwardOf(s2, X);
  const sides = [s1, s2], taus = [tau1, tau2];
  const T1 = pointAtDistance(X, s1, d1, name, 1);
  const T2 = pointAtDistance(X, s2, d2, name, 2);
  const n1 = normalAt(s1, tau1, T1), n2 = normalAt(s2, tau2, T2);
  const tol = 1e-9 * Math.max(1, scale);
  if (dist2(T1, T2) <= tol || dot2(sub2(T2, T1), n1) * sigma <= tol || dot2(sub2(T1, T2), n2) * sigma <= tol) {
    refuseFillet('RADIUS_EXCEEDS_CURVATURE', `edge ${name}: chamfer (${+d1.toFixed(6)}, ${+d2.toFixed(6)}) mm cannot form a valid bevel across the curved corner`, {
      diagnosticCode: 'RADIUS_EXCEEDS_CURVATURE',
      entityIds: [name],
      measured: Math.max(d1, d2),
      unit: 'mm',
      recoveryHint: 'Use a smaller chamfer distance so the bevel enters both faces cleanly.',
    });
  }
  for (let k = 0; k < 2; k++) { const curve = sides[k].curve; if (curve.kind === 'circle' && taus[k] * -sigma < 0) g = Math.min(g, curve.r / 2); }
  let O: XY | null = null, g1: SectionCurve | null = null, g2: SectionCurve | null = null;
  for (let tries = 0; tries < 8 && !O; tries++) {
    g1 = offsetCurve(s1, tau1, -sigma * g); g2 = offsetCurve(s2, tau2, -sigma * g);
    O = g1 && g2 ? nearest(meet(g1, g2), X) : null;
    if (!O) g /= 2;
  }
  if (!O) throw new BrepError('GEOMETRY', `edge ${name}: the chamfer tool's grown corner was not found`);
  const T1o = at2(T1, n1, -sigma * g), T2o = at2(T2, n2, -sigma * g);
  const profile: ProfileSegmentInput[] = [
    { kind: 'line', start: T1 }, along(g1!, T1o, O), along(g2!, O, T2o), { kind: 'line', start: T2o },
    { kind: 'line', start: T2 },
  ];
  return { profile, tags: [...SECTION_TAGS], centre: [(T1[0] + T2[0]) / 2, (T1[1] + T2[1]) / 2], contacts: [T1, T2], convex, g };
}

/**
 * The fillet of radius r between two sides meeting at X, its tool grown by g outside the corner (g is reduced
 * where a face's outward offset would shrink a circle past half its radius). `scale` sets the tolerances.
 */
export function filletSection(X: XY, s1: SectionSide, s2: SectionSide, r: number, g: number, name: string, scale: number): FilletSection {
  if (dot2(s1.w, s2.w) < -1 + 1e-9) refuseFillet('TANGENT_FACES', `edge ${name}: its faces meet tangentially; there is no corner to finish`);
  const convex = dot2(s2.w, s1.n) < 0, sigma = convex ? -1 : 1, tau1 = outwardOf(s1, X), tau2 = outwardOf(s2, X), sides = [s1, s2], taus = [tau1, tau2];
  // The ball's centre: r from both faces on the corner's side.
  const o1 = offsetCurve(s1, tau1, sigma * r), o2 = offsetCurve(s2, tau2, sigma * r);
  for (const [k, o] of [o1, o2].entries()) if (!o) {
    const c = sides[k].curve as Extract<SectionCurve, { kind: 'circle' }>;
    refuseFillet('RADIUS_EXCEEDS_CURVATURE', `edge ${name}: a fillet of ${r} mm does not fit inside the ${+c.r.toFixed(6)} mm radius of face ${k + 1}`, {
      diagnosticCode: 'RADIUS_EXCEEDS_CURVATURE',
      entityIds: [name],
      measured: r,
      limit: c.r,
      unit: 'mm',
      recoveryHint: 'A fillet inside a curved face must be smaller than that face’s radius. Use a smaller radius.',
    });
  }
  // Of the centres, those whose contacts lie ahead of X on both faces; the nearest.
  const tol = 1e-9 * scale, ahead = (C: XY) => sides.every(s => dot2(sub2(footOn(s.curve, C), X), s.w) > -tol);
  const C = nearest(meet(o1!, o2!).filter(ahead), X);
  if (!C) refuseFillet('RADIUS_EXCEEDS_CURVATURE', `edge ${name}: no ball of ${r} mm touches both faces at this edge`, {
    diagnosticCode: 'RADIUS_EXCEEDS_CURVATURE',
    entityIds: [name],
    measured: r,
    unit: 'mm',
    recoveryHint: 'A fillet inside a curved face must be smaller than that face’s radius. Use a smaller radius.',
  });
  const T1 = footOn(s1.curve, C!), T2 = footOn(s2.curve, C!);
  // The growth, outside the corner: no circle shrunk past half its radius.
  for (const [k, s] of sides.entries()) if (s.curve.kind === 'circle' && taus[k] * -sigma < 0) g = Math.min(g, s.curve.r / 2);
  let O: XY | null = null, g1: SectionCurve | null = null, g2: SectionCurve | null = null;
  for (let tries = 0; tries < 8 && !O; tries++) {
    g1 = offsetCurve(s1, tau1, -sigma * g); g2 = offsetCurve(s2, tau2, -sigma * g);
    O = g1 && g2 ? nearest(meet(g1, g2), X) : null;
    if (!O) g /= 2;
  }
  if (!O) throw new BrepError('GEOMETRY', `edge ${name}: the fillet tool's grown corner was not found`);
  const T1o = at2(T1, normalAt(s1, tau1, T1), -sigma * g), T2o = at2(T2, normalAt(s2, tau2, T2), -sigma * g);
  // The fillet arc from T2 back to T1, the way past X's side.
  const ang = (p: XY) => Math.atan2(p[1] - C![1], p[0] - C![0]), TAU = 2 * Math.PI;
  const sweep = ((ang(T1) - ang(T2)) % TAU + TAU) % TAU, mid = ((ang(X) - ang(T2)) % TAU + TAU) % TAU;
  const profile: ProfileSegmentInput[] = [
    { kind: 'line', start: T1 }, along(g1!, T1o, O), along(g2!, O, T2o), { kind: 'line', start: T2o },
    { kind: 'arc', start: T2, center: C!, direction: mid < sweep ? 'ccw' : 'cw' },
  ];
  return { profile, tags: [...SECTION_TAGS], centre: C!, contacts: [T1, T2], convex, g };
}

/**
 * Exact analytic G2 curvature-continuous cross-section between two planar (line) section sides meeting at X (#3865).
 * Uses a degree-4 Bézier `[T2, P3, X, P1, T1]` with `P3 = T2 + tension*(X - T2)` and `P1 = T1 + tension*(X - T1)`,
 * which shares the exact equivalent-radius rolling-ball contacts `(T1, T2)` and has analytically zero boundary
 * curvature `κ(0) = κ(1) = 0` at both rails (since `T2, P3, X` and `X, P1, T1` are collinear along the planes).
 * Explicitly refuses curved section sides with `G2_FILLET_UNSUPPORTED_TOPOLOGY` (never falls back to G1).
 */
export function g2PlanarFilletSection(
  X: XY,
  s1: SectionSide,
  s2: SectionSide,
  r: number,
  g: number,
  name: string,
  scale: number,
  tension = 0.5,
): FilletSection {
  if (s1.curve.kind !== 'line' || s2.curve.kind !== 'line') {
    refuseFillet(
      'G2_FILLET_UNSUPPORTED_TOPOLOGY',
      `edge ${name}: G2 curvature-continuous fillet section requires planar-planar straight edges`,
      {
        diagnosticCode: 'G2_FILLET_UNSUPPORTED_TOPOLOGY',
        entityIds: [name],
        recoveryHint: 'Use tangent/G1 continuity for curved edges or non-planar adjacent faces.',
      },
    );
  }
  if (!Number.isFinite(tension) || !(tension > 0 && tension < 1)) {
    throw new BrepError('INPUT', `PARAMETER: a G2 section's tension must lie between 0 and 1 (not ${tension})`);
  }
  const base = filletSection(X, s1, s2, r, g, name, scale);
  const [T1, T2] = base.contacts;
  const P1: XY = [T1[0] + (X[0] - T1[0]) * tension, T1[1] + (X[1] - T1[1]) * tension];
  const P3: XY = [T2[0] + (X[0] - T2[0]) * tension, T2[1] + (X[1] - T2[1]) * tension];
  const profile: ProfileSegmentInput[] = [
    ...base.profile.slice(0, 4),
    {
      kind: 'nurbs',
      start: T2,
      degree: 4,
      knots: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
      controlPoints: [T2, P3, X, P1, T1],
      weights: [1, 1, 1, 1, 1],
    },
  ];
  return { ...base, profile };
}

/** How far a point lies into a side from X, along its curve: a line's distance along w, a circle's angle towards w (0 to 2π). */
export function acrossOf(s: SectionSide, X: XY, y: XY): number {
  if (s.curve.kind === 'line') return dot2(sub2(y, X), s.w);
  const a = sub2(X, s.curve.c), b = sub2(y, s.curve.c), dir = Math.sign(cross2(a, s.w)) || 1;
  const t = Math.atan2(cross2(a, b), dot2(a, b)) * dir, TAU = 2 * Math.PI;
  return ((t % TAU) + TAU) % TAU;
}
