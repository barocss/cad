// A ruled loft: closed profiles at increasing heights joined by straight rulings, each section's edge
// to the matching edge of the next. Sections with fewer edges have their longest edges halved until
// the counts agree, and each section's edges are turned to start where the previous section's start
// (about the centroids). Every side between two sections is one exact NURBS patch, linear across:
// planar or bilinear between parallel lines, otherwise a rational quadratic in u (a line meeting an
// arc takes the arc's weights). The section at a fraction λ of a span is (1 − λ)·C₀(s) + λ·C₁(s), so
// its area moments are polynomials of degree ≤ 4 in λ: the mass integrals are exact by three-point
// Gauss quadrature across, and to rounding along the (rational) edges by 24-point quadrature.
import { buildBrep, checkBrep, lineCurve, mergeBreps, BrepError, type Brep, type BrepFaceInput, type BrepLoopInput } from '../brep/brep-core.js';
import {
  assertNoCrossingGuideRails,
  assertNoSelfIntersectingRailPoints,
  sampleGuideControlPoints,
  sampleNurbsCurve,
} from '../brep/rail-validation-internal.js';
import { buildProfileLoop, capSurface, type ProfileSegmentInput } from './extruded-profile-solid.js';
import { classifyNestedProfileLoops, validateLoftSlice2D, validateProfileHoles2D } from './holed-profile.js';
import { brepMassProperties, combineMassProperties, solidMassFromIntegrals, type MassProperties } from '../brep/solid-mass.js';
import type { Curve, Point, Surface, XY } from '../types.js';
import { gauss } from '../core/quadrature.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { LoftGuideFactory } from './loft-guide.js';
import { admitNurbsGuide, type LoftNurbsGuideInput, type LoftNurbsGuideSpan } from './loft-nurbs-guide.js';
import { orientedLoftSolid } from './oriented-loft.js';
import { inlineEllipseToNurbsSegments } from './framed-nurbs-loft.js';
import { patchLoftGuideSides } from './loft-guide-patches.js';
import { twoGuideLoftSolid } from './loft-two-guides.js';
import { multiGuideLoftSolid, type LoftMultiGuideCurve } from './loft-multi-guides.js';
import { fitCircularScrew, fitConvexPolygonScrew, fitLineArcScrew, fitLineArcTurn, fitRectangularScrew, fitRectangularTurn, fitTriangularScrew, fitTriangularTurn } from './loft-rectangular-turn.js';
import { len2 } from '../core/vec3.js';

type Piece =
  | { readonly kind: 'line'; readonly a: XY; readonly b: XY }
  | { readonly kind: 'arc'; readonly c: XY; readonly r: number; readonly t0: number; readonly dt: number }
  | { readonly kind: 'conic'; readonly p: readonly [XY, XY, XY]; readonly w: readonly [number, number, number] };
/** One span of a piece as a Bézier curve in the plane: control points and weights. */
interface Bezier { readonly p: readonly XY[]; readonly w: readonly number[] }
type H = [number, number, number, number];

/** Explicit world-space section frame. Coordinates are mm; the perpendicular unit axes include twist. */
export interface LoftSectionFrame {
  readonly origin: readonly [number, number, number];
  readonly xAxis: readonly [number, number, number];
  readonly yAxis: readonly [number, number, number];
}
/** Polygon/arc loops keep their existing z path. Two to eight conic sections can use explicit identical-axis parallel frames or z heights. */
export type LoftSectionInput = ({ readonly profile: readonly ProfileSegmentInput[]; readonly holes?: readonly (readonly ProfileSegmentInput[])[] } & (
  | { readonly z: number; readonly frame?: never }
  | { readonly frame: LoftSectionFrame; readonly z?: never }
)) | ({
  /** Loft-only conic on identical-axis parallel frames or z heights; +X seam, clockwise normalized to ccw. */
  readonly profile: { readonly kind: 'ellipse'; readonly center: readonly [number, number]; readonly radii: readonly [number, number]; readonly direction?: 'ccw' | 'cw' };
} & (
  | { readonly frame: LoftSectionFrame; readonly z?: never }
  | { readonly z: number; readonly frame?: never }
));
export interface LoftQuadraticGuide {
  readonly kind: 'quadratic-bezier';
  readonly controlPoints: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
}

export interface LoftInput {
  readonly id: string; readonly sections: readonly LoftSectionInput[];
  /** Names faces `${name}.bottom`, `.top` and `.side${i}` (two sections, or smooth) or `.s${k}.side${i}`. */
  readonly name: string;
  /** Through three or more sections: one smooth (C1) side per edge instead of a ruled side per span. */
  readonly smooth?: boolean;
  /** One seam guide: polynomial NURBS on 2–8 height or identical-axis rigid frames; Bezier on its existing two-frame path. */
  readonly guide?: LoftQuadraticGuide | {
    readonly kind: 'cubic-bezier';
    readonly controlPoints: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
  } | LoftNurbsGuideInput;
  /** Two quadratic guides (legacy ruled two-guide loft) or 3+ guide rails for single-wall continuous multi-rail loft (#27846). */
  readonly guides?: readonly LoftMultiGuideCurve[];
  /**
   * The first section's segment tags (R10a, D86): each side named `side[t]` by the segment of the first section it
   * runs from (several from one segment numbered `#k`), instead of by position.
   */
  readonly sideTags?: readonly string[];
  /** Optional segment tags per hole loop of section 0 when sections contain inner holes. */
  readonly holeTags?: readonly (readonly string[])[];
}

const startOf = (q: Piece): XY => q.kind === 'line' ? q.a : q.kind === 'conic' ? q.p[0] : [q.c[0] + q.r * Math.cos(q.t0), q.c[1] + q.r * Math.sin(q.t0)];
/** Returns circle geometry when a normalized CCW loop is a single continuous smooth full circle. */
function fullCircleOf(loop: ReturnType<typeof buildProfileLoop>): { readonly c: XY; readonly r: number } | null {
  if (loop.segments.length === 0) return null;
  const first = loop.segments[0];
  if (first.kind !== 'arc' || !(first.radius > 0)) return null;
  const c: XY = first.center, r = first.radius;
  const tol = 1e-9 * Math.max(1, r, Math.abs(c[0]), Math.abs(c[1]));
  let totalSweep = 0;
  for (const g of loop.segments) {
    if (g.kind !== 'arc' || !(g.sweep > 0)) return null;
    if (Math.hypot(g.center[0] - c[0], g.center[1] - c[1]) > tol) return null;
    if (Math.abs(g.radius - r) > tol) return null;
    totalSweep += g.sweep;
  }
  return Math.abs(totalSweep - 2 * Math.PI) <= 1e-6 ? { c, r } : null;
}
/** Continuous minimum-twist starting phase θ₀ for n uniform CCW circle vertices against target directions. */
function circleMinimumTwistPhase(target: readonly XY[]): number {
  const n = target.length, dt = (2 * Math.PI) / n;
  let cosSum = 0, sinSum = 0;
  for (let i = 0; i < n; i++) {
    const phi = dt * i, cp = Math.cos(phi), sp = Math.sin(phi);
    cosSum += target[i][0] * cp + target[i][1] * sp;
    sinSum += target[i][1] * cp - target[i][0] * sp;
  }
  return Math.hypot(cosSum, sinSum) > 1e-12 ? Math.atan2(sinSum, cosSum) : 0;
}
/** A shared guide displacement preserves the distances between ruling midpoints within a span. */
function collapsesQuadSpan(lower: readonly Piece[], upper: readonly Piece[]): boolean {
  if (lower.length !== 4 || lower.some(piece => piece.kind !== 'line') || upper.some(piece => piece.kind !== 'line')) return false;
  const [ax, ay] = startOf(lower[0]), [bx, by] = startOf(upper[0]);
  let size = 0, spread = 0;
  for (let corner = 1; corner < lower.length; corner++) {
    const [x, y] = startOf(lower[corner]), [u, v] = startOf(upper[corner]);
    const dx = x - ax, dy = y - ay, du = u - bx, dv = v - by;
    size = Math.max(size, Math.hypot(dx, dy), Math.hypot(du, dv));
    spread = Math.max(spread, Math.hypot(dx + du, dy + dv) / 2);
  }
  return spread <= linearToleranceMM(size);
}

const lengthOf = (q: Piece): number => {
  if (q.kind === 'line') return Math.hypot(q.b[0] - q.a[0], q.b[1] - q.a[1]);
  if (q.kind === 'arc') return q.r * Math.abs(q.dt);
  let len = 0;
  for (let i = 0; i < G6.x.length; i++) {
    const [, d] = at(q, G6.x[i]);
    len += G6.w[i] * len2(d);
  }
  return len;
};
const half = (q: Piece): [Piece, Piece] => {
  if (q.kind === 'line') { const m: XY = [(q.a[0] + q.b[0]) / 2, (q.a[1] + q.b[1]) / 2]; return [{ kind: 'line', a: q.a, b: m }, { kind: 'line', a: m, b: q.b }]; }
  if (q.kind === 'arc') return [{ ...q, dt: q.dt / 2 }, { ...q, t0: q.t0 + q.dt / 2, dt: q.dt / 2 }];
  const [p0, p1, p2] = q.p, w = q.w[1], denom = 1 + w;
  const p01: XY = [(p0[0] + w * p1[0]) / denom, (p0[1] + w * p1[1]) / denom];
  const p12: XY = [(w * p1[0] + p2[0]) / denom, (w * p1[1] + p2[1]) / denom];
  const pm: XY = [(p01[0] + p12[0]) / 2, (p01[1] + p12[1]) / 2];
  const wHalf = Math.sqrt(denom / 2);
  return [
    { kind: 'conic', p: [p0, p01, pm], w: [1, wHalf, 1] },
    { kind: 'conic', p: [pm, p12, p2], w: [1, wHalf, 1] },
  ];
};
const bezier = (q: Piece): Bezier => {
  if (q.kind === 'line') return { p: [q.a, q.b], w: [1, 1] };
  if (q.kind === 'conic') return { p: q.p, w: q.w };
  const t1 = q.t0 + q.dt, tm = q.t0 + q.dt / 2, w = Math.cos(Math.abs(q.dt) / 2), rm = q.r / w;
  return { p: [startOf(q), [q.c[0] + rm * Math.cos(tm), q.c[1] + rm * Math.sin(tm)], [q.c[0] + q.r * Math.cos(t1), q.c[1] + q.r * Math.sin(t1)]], w: [1, w, 1] };
};
const pieceBezier = (row: readonly Piece[], i: number): Bezier => {
  const b = bezier(row[i]);
  return { p: [...b.p.slice(0, -1), startOf(row[(i + 1) % row.length])], w: b.w };
};
/** Degree 2 with the given middle weight (a line stays straight). */
const quadratic = (b: Bezier, w: number): Bezier => b.p.length === 3 ? b : { p: [b.p[0], [(b.p[0][0] + b.p[1][0]) / 2, (b.p[0][1] + b.p[1][1]) / 2], b.p[1]], w: [1, w, 1] };
const curve3 = (b: Bezier, z: number, id: string): Curve => ({ kind: 'curve', id, degree: b.p.length - 1, knots: b.p.length === 2 ? [0, 0, 1, 1] : [0, 0, 0, 1, 1, 1], controlPoints: b.p.map(p => [p[0], p[1], z] as Point), weights: [...b.w] });

const G3 = gauss(3), G4 = gauss(4), G6 = gauss(6), G24 = gauss(24);
const HOLED_SLICE_US = [0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9] as const;

interface AlignedLoopSection {
  readonly loops: ReturnType<typeof buildProfileLoop>[];
  readonly sections: Piece[][];
  readonly src0: number[];
  readonly n: number;
}

interface LoftLoopBuild {
  readonly holeIndex: number;
  readonly rows: Bezier[][];
  readonly tagged: string[] | null;
}

const loopPrefix = (holeIndex: number) => holeIndex < 0 ? '' : `h${holeIndex}_`;
const loopRuledSideName = (nm: string, holeIndex: number, K: number, k: number, i: number, tagged: string[] | null) => {
  const tagPart = tagged ? tagged[i] : holeIndex < 0 ? `side${i}` : `hole${holeIndex}.side${i}`;
  return K === 1 ? `${nm}.${tagPart}` : `${nm}.s${k}.${tagPart}`;
};
const loopSmoothSideName = (nm: string, holeIndex: number, i: number, tagged: string[] | null) =>
  `${nm}.${tagged ? tagged[i] : holeIndex < 0 ? `side${i}` : `hole${holeIndex}.side${i}`}`;

function reverseBezierRow(row: readonly Bezier[]): Bezier[] {
  return [...row].reverse().map(b => ({ p: [...b.p].reverse(), w: [...b.w].reverse() }));
}

function alignLoopSections(
  profileSections: readonly (readonly ProfileSegmentInput[])[],
  z: readonly number[],
  hasSection0Tags: boolean,
  autoAlign: boolean,
): AlignedLoopSection {
  const src0: number[] = [];
  const loops = profileSections.map(profile => buildProfileLoop(profile));
  const sections = loops.map((loop, si) => {
    const m = loop.segments.length;
    return loop.segments.flatMap((g, gi): Piece[] => {
      const from = loop.reversed ? m - 1 - gi : gi;
      if (g.kind === 'line') { if (si === 0) src0.push(from); return [{ kind: 'line', a: g.start, b: g.end }]; }
      if (g.kind === 'nurbs') {
        if (g.degree === 2 && g.controlPoints.length === 3 && g.knots.length === 6) {
          const wMid = g.weights[1] / Math.sqrt(g.weights[0] * g.weights[2]);
          if (si === 0) src0.push(from);
          return [{ kind: 'conic', p: [g.controlPoints[0], g.controlPoints[1], g.controlPoints[2]], w: [1, wMid, 1] }];
        }
        throw new BrepError('INPUT', 'loft requires line, circular arc, or rational quadratic conic profile segments');
      }
      const n = Math.max(1, Math.ceil(Math.abs(g.sweep) / (Math.PI / 2) - 1e-9));
      if (si === 0) for (let k = 0; k < n; k++) src0.push(from);
      return Array.from({ length: n }, (_, k) => ({ kind: 'arc' as const, c: g.center, r: g.radius, t0: g.startAngle + g.sweep * k / n, dt: g.sweep / n }));
    });
  });
  const n = Math.max(...sections.map(p => p.length));
  const circles = autoAlign ? loops.map((loop, si) => (si === 0 && hasSection0Tags) ? null : fullCircleOf(loop)) : loops.map(() => null);
  const hasMixedCircleAnchor = circles.some(c => c !== null) && circles.some(c => c === null);
  for (let si = 0; si < sections.length; si++) {
    if (hasMixedCircleAnchor && circles[si] !== null) continue;
    const p = sections[si];
    while (p.length < n) {
      let i = 0;
      p.forEach((q, j) => { if (lengthOf(q) > lengthOf(p[i])) i = j; });
      p.splice(i, 1, ...half(p[i]));
      if (si === 0) src0.splice(i, 1, src0[i], src0[i]);
    }
  }
  const shape = (p: Piece[]): XY[] => {
    const pts = p.map(startOf);
    const c = pts.reduce((m, q) => [m[0] + q[0] / n, m[1] + q[1] / n], [0, 0]);
    const rms = Math.sqrt(pts.reduce((m, q) => m + (q[0] - c[0]) ** 2 + (q[1] - c[1]) ** 2, 0) / n) || 1;
    return pts.map(q => [(q[0] - c[0]) / rms, (q[1] - c[1]) / rms]);
  };
  const alignCyclic = (prev: Piece[], cur: Piece[]): Piece[] => {
    const a = shape(prev), b = shape(cur);
    let best = 0, cost = Infinity;
    for (let sh = 0; sh < n; sh++) {
      const c = a.reduce((m, q, i) => m + (q[0] - b[(i + sh) % n][0]) ** 2 + (q[1] - b[(i + sh) % n][1]) ** 2, 0);
      if (c < cost - 1e-12) { cost = c; best = sh; }
    }
    return [...cur.slice(best), ...cur.slice(0, best)];
  };
  if (hasMixedCircleAnchor) {
    let lastAnchor = -1;
    for (let k = 0; k < sections.length; k++) {
      if (circles[k] !== null) continue;
      if (lastAnchor >= 0) sections[k] = alignCyclic(sections[lastAnchor], sections[k]);
      lastAnchor = k;
    }
    const dt = (2 * Math.PI) / n;
    for (let k = 0; k < sections.length; k++) {
      const circle = circles[k];
      if (!circle) continue;
      let prev = -1, next = -1;
      for (let j = k - 1; j >= 0; j--) if (circles[j] === null) { prev = j; break; }
      for (let j = k + 1; j < sections.length; j++) if (circles[j] === null) { next = j; break; }
      let target: XY[];
      if (prev >= 0 && next >= 0) {
        const sp = shape(sections[prev]), sn = shape(sections[next]);
        const lam = (z[k] - z[prev]) / (z[next] - z[prev]);
        target = sp.map((p, i) => [(1 - lam) * p[0] + lam * sn[i][0], (1 - lam) * p[1] + lam * sn[i][1]]);
      } else {
        target = shape(sections[prev >= 0 ? prev : next]);
      }
      const theta0 = circleMinimumTwistPhase(target);
      sections[k] = Array.from({ length: n }, (_, i) => ({ kind: 'arc' as const, c: circle.c, r: circle.r, t0: theta0 + dt * i, dt }));
    }
  } else if (autoAlign) {
    for (let k = 1; k < sections.length; k++) sections[k] = alignCyclic(sections[k - 1], sections[k]);
  }
  return { loops, sections, src0, n };
}

function sliceBezierRuled(lo: Bezier, hi: Bezier, l: number): Bezier {
  const m = lo.p.length;
  const p: XY[] = [], w: number[] = [];
  for (let j = 0; j < m; j++) {
    const w0 = (1 - l) * lo.w[j], w1 = l * hi.w[j], ws = w0 + w1;
    w.push(ws);
    p.push([(w0 * lo.p[j][0] + w1 * hi.p[j][0]) / ws, (w0 * lo.p[j][1] + w1 * hi.p[j][1]) / ws]);
  }
  return { p, w };
}

function sliceBezierSpline(net: readonly H[][], k: number, u: number): Bezier {
  const o = 1 - u;
  const b0 = o * o * o, b1 = 3 * u * o * o, b2 = 3 * u * u * o, b3 = u * u * u;
  const p: XY[] = [], w: number[] = [];
  for (let j = 0; j < net.length; j++) {
    const col = net[j];
    const h0 = col[3 * k], h1 = col[3 * k + 1], h2 = col[3 * k + 2], h3 = col[3 * k + 3];
    const hx = b0 * h0[0] + b1 * h1[0] + b2 * h2[0] + b3 * h3[0];
    const hy = b0 * h0[1] + b1 * h1[1] + b2 * h2[1] + b3 * h3[1];
    const hw = b0 * h0[3] + b1 * h1[3] + b2 * h2[3] + b3 * h3[3];
    if (!(hw > 0)) throw new BrepError('GEOMETRY', 'loft: the sections are too far apart for a smooth side (a weight turned negative)');
    w.push(hw);
    p.push([hx / hw, hy / hw]);
  }
  return { p, w };
}

function sampleLoopBeziersCCW(row: readonly Bezier[], isHole: boolean): XY[] {
  const out: XY[] = [];
  for (const b of row) {
    const sub = b.p.length === 2 && Math.abs(b.w[0] - b.w[1]) < 1e-12 ? 1 : 12;
    for (let j = 0; j < sub; j++) out.push(j === 0 ? b.p[0] : at(b, j / sub)[0]);
  }
  if (isHole) out.reverse();
  return out;
}

/** A rational Bézier's point and derivative at s. */
function at(b: Bezier, s: number): [XY, XY] {
  const n = b.p.length - 1, B = n === 1 ? [1 - s, s] : [(1 - s) ** 2, 2 * s * (1 - s), s * s], dB = n === 1 ? [-1, 1] : [-2 * (1 - s), 2 - 4 * s, 2 * s];
  let W = 0, dW = 0, X = 0, Y = 0, dX = 0, dY = 0;
  for (let j = 0; j <= n; j++) { const c = B[j] * b.w[j], d = dB[j] * b.w[j]; W += c; dW += d; X += c * b.p[j][0]; Y += c * b.p[j][1]; dX += d * b.p[j][0]; dY += d * b.p[j][1]; }
  const x = X / W, y = Y / W;
  return [[x, y], [(dX - x * dW) / W, (dY - y * dW) / W]];
}

function trySampleGuideRail(raw: unknown, curveId: string): Point[] | null {
  if (!raw || typeof raw !== 'object' || !('controlPoints' in raw)) return null;
  const g = raw as { readonly controlPoints?: unknown; readonly degree?: unknown; readonly knots?: unknown; readonly weights?: unknown };
  if (!Array.isArray(g.controlPoints) || g.controlPoints.length < 2 || g.controlPoints.length > 64) return null;
  const cps: Point[] = [];
  for (let i = 0; i < g.controlPoints.length; i++) {
    const p = g.controlPoints[i];
    if (!Array.isArray(p) || p.length !== 3) return null;
    const x = p[0], y = p[1], z = p[2];
    if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    if (Math.abs(x) > 10000 || Math.abs(y) > 10000 || Math.abs(z) > 10000) return null;
    cps.push([x, y, z]);
  }
  if (typeof g.degree === 'number' && Array.isArray(g.knots)) {
    if (!Number.isInteger(g.degree) || g.degree < 1 || g.knots.length !== cps.length + g.degree + 1) return null;
    const knots: number[] = [];
    for (let i = 0; i < g.knots.length; i++) {
      const kv = g.knots[i];
      if (typeof kv !== 'number' || !Number.isFinite(kv) || (i > 0 && kv < knots[i - 1])) return null;
      knots.push(kv);
    }
    if (!(knots[knots.length - 1] > knots[0])) return null;
    let weights: number[];
    if (g.weights !== undefined) {
      if (!Array.isArray(g.weights) || g.weights.length !== cps.length) return null;
      weights = [];
      for (let i = 0; i < g.weights.length; i++) {
        const w = g.weights[i];
        if (typeof w !== 'number' || !Number.isFinite(w) || !(w > 0)) return null;
        weights.push(w);
      }
    } else {
      weights = cps.map(() => 1);
    }
    try {
      return sampleNurbsCurve({ kind: 'curve', id: curveId, degree: g.degree, knots, controlPoints: cps, weights }, 48);
    } catch {
      return null;
    }
  }
  return sampleGuideControlPoints(cps, 48);
}

export function loftSolid(input: LoftInput): { brep: Brep; mass: (density: number) => MassProperties } {
  if (input.guide !== undefined) {
    const pts = trySampleGuideRail(input.guide, '_loft_guide');
    if (pts) assertNoSelfIntersectingRailPoints(pts, 'loft guide rail', false);
  }
  if (Array.isArray(input.guides) && input.guides.length >= 2) {
    const sampledRails: Point[][] = [];
    for (let gi = 0; gi < input.guides.length; gi++) {
      const pts = trySampleGuideRail(input.guides[gi], `_loft_guide_${gi}`);
      if (!pts) continue;
      assertNoSelfIntersectingRailPoints(pts, `loft guide rail #${gi + 1}`, false);
      sampledRails.push(pts);
    }
    if (sampledRails.length >= 2) assertNoCrossingGuideRails(sampledRails, 'loft guide rails');
  }
  const hasFrames = input.sections.some(s => s.frame !== undefined);
  const allZ = !hasFrames && input.sections.every(s => typeof s.z === 'number');
  const zPath = allZ && !input.sections.some(s => !Array.isArray(s.profile));
  const hasHoles = input.sections.some(s => 'holes' in s && Boolean(s.holes?.length));
  if (hasHoles) {
    if (!zPath || input.guide !== undefined || Object.hasOwn(input, 'guides')) {
      throw new BrepError('INPUT', 'loft: sections with holes do not support guides or tilted section frames yet');
    }
    const holeCounts = input.sections.map(s => ('holes' in s && s.holes ? s.holes.length : 0));
    if (holeCounts.some(c => c !== holeCounts[0])) {
      throw new BrepError('INPUT', `loft: all sections must have the same number of holes`);
    }
    if (input.holeTags !== undefined && input.holeTags.length !== holeCounts[0]) {
      throw new BrepError('INPUT', 'loft: holeTags must have one list per hole');
    }
    const zSections = input.sections as readonly { readonly profile: readonly ProfileSegmentInput[]; readonly holes?: readonly (readonly ProfileSegmentInput[])[]; readonly z: number }[];
    const classified = zSections.map((sec, si) => classifyNestedProfileLoops(
      buildProfileLoop(sec.profile),
      (sec.holes ?? []).map(h => buildProfileLoop(h)),
      `loft section ${si}`,
    ).regions);
    const baseRegions = classified[0];
    if (baseRegions.length > 1) {
      for (let si = 1; si < classified.length; si++) {
        const cur = classified[si];
        const same = cur.length === baseRegions.length && cur.every((r, idx) =>
          r.outerIndex === baseRegions[idx].outerIndex
          && r.holeIndices.length === baseRegions[idx].holeIndices.length
          && r.holeIndices.every((h, hi) => h === baseRegions[idx].holeIndices[hi]));
        if (!same) {
          throw new BrepError('GEOMETRY', `loft section ${si}: nested island hierarchy must match section 0`);
        }
      }
      const built = baseRegions.map((reg, rIdx) => {
        const subSections = zSections.map(sec => {
          const regOuter = reg.outerIndex === 0 ? sec.profile : sec.holes![reg.outerIndex - 1];
          const regHoles = reg.holeIndices.length ? reg.holeIndices.map(hIdx => sec.holes![hIdx - 1]) : undefined;
          return { profile: regOuter, ...(regHoles ? { holes: regHoles } : {}), z: sec.z };
        });
        const subSideTags = input.sideTags
          ? (reg.outerIndex === 0 ? input.sideTags : input.holeTags?.[reg.outerIndex - 1])
          : undefined;
        const subHoleTags = input.holeTags && reg.holeIndices.length
          ? reg.holeIndices.map(hIdx => input.holeTags![hIdx - 1])
          : undefined;
        return legacyLoft({
          id: rIdx === 0 ? input.id : `${input.id}_island${rIdx}`,
          name: rIdx === 0 ? input.name : `${input.name}.island${rIdx}`,
          sections: subSections,
          ...(input.smooth !== undefined ? { smooth: input.smooth } : {}),
          ...(subSideTags ? { sideTags: subSideTags } : {}),
          ...(subHoleTags ? { holeTags: subHoleTags } : {}),
        });
      });
      const prefixBrepIds = (b: Brep, pfx: string): Brep => ({
        ...b,
        bodies: b.bodies.map(body => ({ ...body, id: `${pfx}${body.id}`, shells: body.shells.map(s => `${pfx}${s}`) })),
        shells: b.shells.map(sh => ({ ...sh, id: `${pfx}${sh.id}`, body: `${pfx}${sh.body}`, faces: sh.faces.map(f => `${pfx}${f}`) })),
        faces: b.faces.map(f => ({
          ...f,
          id: `${pfx}${f.id}`,
          shell: `${pfx}${f.shell}`,
          loops: f.loops.map(l => `${pfx}${l}`),
          surface: f.surface.kind === 'surface' ? { ...f.surface, id: `${pfx}${f.surface.id}` } : f.surface,
        })),
        loops: b.loops.map(l => ({ ...l, id: `${pfx}${l.id}`, face: `${pfx}${l.face}`, coedges: l.coedges.map(c => `${pfx}${c}`) })),
        coedges: b.coedges.map(c => ({
          ...c,
          id: `${pfx}${c.id}`,
          edge: `${pfx}${c.edge}`,
          loop: `${pfx}${c.loop}`,
          next: `${pfx}${c.next}`,
          prev: `${pfx}${c.prev}`,
          twin: c.twin === null ? null : `${pfx}${c.twin}`,
          pcurve: c.pcurve ? { ...c.pcurve, id: `${pfx}${c.pcurve.id}` } : null,
        })),
        edges: b.edges.map(e => ({
          ...e,
          id: `${pfx}${e.id}`,
          vertices: [`${pfx}${e.vertices[0]}`, `${pfx}${e.vertices[1]}`] as [string, string],
          curve: { ...e.curve, id: `${pfx}${e.curve.id}` },
        })),
        vertices: b.vertices.map(v => ({ ...v, id: `${pfx}${v.id}` })),
      });
      const idAxes: [Point, Point, Point] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      const zeroOffset: Point = [0, 0, 0];
      return {
        brep: mergeBreps(built.map((item, rIdx) => (rIdx === 0 ? item.brep : prefixBrepIds(item.brep, `i${rIdx}_`))), { family: 'loft', id: input.id }),
        mass: density => combineMassProperties(built.map(item => ({ props: item.mass(density), axes: idAxes, offset: zeroOffset }))),
      };
    }
    return legacyLoft(input);
  }
  if (Object.hasOwn(input, 'guides')) {
    if (Array.isArray(input.guides) && input.guides.length >= 3) return multiGuideLoftSolid(input);
    return twoGuideLoftSolid(input);
  }
  if (allZ && !zPath) {
    const expanded: LoftSectionInput[] = input.sections.map(s => (
      Array.isArray(s.profile)
        ? s
        : {
          profile: inlineEllipseToNurbsSegments(s.profile, [0, 0], detail => {
            throw new BrepError('INPUT', `loft: inline ellipse ${detail}`);
          }),
          z: s.z as number,
        }
    ));
    const normalized: LoftInput = { ...input, sections: expanded };
    if (normalized.guide?.kind === 'nurbs') return legacyLoft({ ...normalized, guide: undefined }, undefined, normalized.guide);
    if (normalized.guide !== undefined) return orientedLoftSolid(normalized, legacyLoft);
    return legacyLoft(normalized);
  }
  // (CG1.3: a general guide on sections stacked along z, ruled; the Bézier guides keep their framed paths.)
  if (input.guide?.kind === 'nurbs' && zPath) return legacyLoft({ ...input, guide: undefined }, undefined, input.guide);
  if (input.guide !== undefined || !zPath) return orientedLoftSolid(input, legacyLoft);
  return legacyLoft(input);
}

/** Shared ruled builder; the optional guide factory is internal to admitted framed mixed lofts. */
function legacyLoft(input: LoftInput, guideFactory?: LoftGuideFactory, nurbsGuide?: LoftNurbsGuideInput): ReturnType<typeof loftSolid> {
  const fail = (detail: string, code: 'INPUT' | 'GEOMETRY' = 'INPUT'): never => { throw new BrepError(code, `loft: ${detail}`); };
  const S = input.sections as readonly { readonly profile: readonly ProfileSegmentInput[]; readonly holes?: readonly (readonly ProfileSegmentInput[])[]; readonly z: number }[];
  if (S.length < 2) fail('needs at least two sections');
  for (let k = 1; k < S.length; k++) if (!(S[k].z > S[k - 1].z)) fail(`section ${k} must lie above section ${k - 1}`);

  const holeCount = S[0].holes?.length ?? 0;
  for (let k = 1; k < S.length; k++) {
    if ((S[k].holes?.length ?? 0) !== holeCount) fail('all sections must have the same number of holes');
  }
  if (input.holeTags && input.holeTags.length !== holeCount) fail('holeTags must have one list per hole');

  const K = S.length - 1, z = S.map(s => s.z), id = input.id, nm = input.name;
  const src0: number[] = [];
  const loops = S.map(s => buildProfileLoop(s.profile));
  const outerPreSections = loops.map((loop, si) => {
    const m = loop.segments.length;
    return loop.segments.flatMap((g, gi): Piece[] => {
      const from = loop.reversed ? m - 1 - gi : gi;
      if (g.kind === 'line') { if (si === 0) src0.push(from); return [{ kind: 'line', a: g.start, b: g.end }]; }
      if (g.kind === 'nurbs') {
        if (g.degree === 2 && g.controlPoints.length === 3 && g.knots.length === 6) {
          const wMid = g.weights[1] / Math.sqrt(g.weights[0] * g.weights[2]);
          if (si === 0) src0.push(from);
          return [{ kind: 'conic', p: [g.controlPoints[0], g.controlPoints[1], g.controlPoints[2]], w: [1, wMid, 1] }];
        }
        throw new BrepError('INPUT', 'loft requires line, circular arc, or rational quadratic conic profile segments');
      }
      const n = Math.max(1, Math.ceil(Math.abs(g.sweep) / (Math.PI / 2) - 1e-9));
      if (si === 0) for (let k = 0; k < n; k++) src0.push(from);
      return Array.from({ length: n }, (_, k) => ({ kind: 'arc' as const, c: g.center, r: g.radius, t0: g.startAngle + g.sweep * k / n, dt: g.sweep / n }));
    });
  });
  const nOuterRaw = Math.max(...outerPreSections.map(p => p.length));
  const uniformStations = Array.from({ length: K + 1 }, (_, i) => i / K);
  // A proved polygon Screw owns the authored corner order. Nearest cyclic matching can reverse
  // its winding once a polygon's half-sector is smaller than an admitted 30-degree station step.
  const authoredScrew = holeCount === 0 && input.smooth && !guideFactory && !nurbsGuide && nOuterRaw >= 4
    && outerPreSections.every(row => row.length === nOuterRaw && row.every(piece => piece.kind === 'line'))
    ? fitConvexPolygonScrew(outerPreSections.map(row => row.map(startOf)), z, uniformStations) : null;
  let authoredLineArc: ReturnType<typeof fitLineArcScrew> = null;
  if (holeCount === 0 && input.smooth && !guideFactory && !nurbsGuide && K >= 6 && K <= 24) {
    if (loops[0].segments.length === 2 && loops[0].segments.filter(segment => segment.kind === 'line').length === 1) {
      const rows = outerPreSections.map(row => row.map((_, i) => pieceBezier(row, i)));
      authoredLineArc = fitLineArcScrew(loops, rows, z, uniformStations) ?? fitLineArcTurn(loops, rows, z, uniformStations);
    } else if (loops[0].segments.length === 1 && loops[0].segments[0].kind === 'arc') {
      const rows = outerPreSections.map(row => row.map((_, i) => pieceBezier(row, i)));
      authoredLineArc = fitCircularScrew(loops, rows, z, uniformStations);
    }
  }
  const autoAlign = !authoredScrew && !authoredLineArc && !guideFactory && !nurbsGuide;
  const outerAligned = alignLoopSections(S.map(s => s.profile), z, input.sideTags !== undefined, autoAlign);
  const sections = outerAligned.sections;
  const n = outerAligned.n;

  const holeAligned = Array.from({ length: holeCount }, (_, h) =>
    alignLoopSections(S.map(s => s.holes![h]), z, input.holeTags?.[h] !== undefined, autoAlign));

  if (holeCount > 0) {
    for (let k = 0; k <= K; k++) {
      validateProfileHoles2D(outerAligned.loops[k], holeAligned.map(ha => ha.loops[k]), `loft section ${k}`);
    }
  }

  const scale = Math.max(1, ...sections.flat().map(q => Math.max(...startOf(q).map(Math.abs))), ...z.map(Math.abs)), tol = 1e-9 * scale;
  let nurbsSpans: LoftNurbsGuideSpan[] | null = null;
  if (nurbsGuide) {
    if (input.smooth && K >= 2) fail('a guide takes ruled sections (not smooth)');
    const { spans, through } = admitNurbsGuide(nurbsGuide, z, tol);
    const vertexHits = sections.map((p, k) =>
      p.findIndex(q => { const v = startOf(q); return Math.hypot(v[0] - through[k][0], v[1] - through[k][1]) <= tol; }),
    );
    if (vertexHits.every(at => at >= 0)) {
      sections.forEach((p, k) => {
        const at = vertexHits[k];
        sections[k] = [...p.slice(at), ...p.slice(0, at)];
        if (k === 0) outerAligned.src0.splice(0, outerAligned.src0.length, ...outerAligned.src0.slice(at), ...outerAligned.src0.slice(0, at));
      });
    } else if (vertexHits.every(at => at < 0)) {
      // Split every section's edge at its guide crossing when the guide passes through edge interiors (e.g. midpoints, #5319).
      const hitTol = Math.max(tol * 100, 1e-4);
      const splits = sections.map((p, k) => {
        const pt: XY = [through[k][0], through[k][1]];
        for (let i = 0; i < p.length; i++) {
          const q = p[i];
          if (q.kind === 'line') {
            const dx = q.b[0] - q.a[0], dy = q.b[1] - q.a[1], l2 = dx * dx + dy * dy;
            if (l2 <= 0) continue;
            const t = ((pt[0] - q.a[0]) * dx + (pt[1] - q.a[1]) * dy) / l2;
            if (t > 1e-6 && t < 1 - 1e-6) {
              const proj: XY = [q.a[0] + t * dx, q.a[1] + t * dy];
              if (Math.hypot(pt[0] - proj[0], pt[1] - proj[1]) <= hitTol) {
                return { pieces: [...p.slice(0, i), { kind: 'line' as const, a: q.a, b: proj }, { kind: 'line' as const, a: proj, b: q.b }, ...p.slice(i + 1)], at: i + 1, srcIdx: i };
              }
            }
          } else if (q.kind === 'arc') {
            if (Math.abs(Math.hypot(pt[0] - q.c[0], pt[1] - q.c[1]) - q.r) <= hitTol) {
              let delta = Math.atan2(pt[1] - q.c[1], pt[0] - q.c[0]) - q.t0;
              if (q.dt > 0) { while (delta <= 0) delta += 2 * Math.PI; while (delta > 2 * Math.PI) delta -= 2 * Math.PI; }
              else { while (delta >= 0) delta -= 2 * Math.PI; while (delta < -2 * Math.PI) delta += 2 * Math.PI; }
              const frac = delta / q.dt;
              if (frac > 1e-6 && frac < 1 - 1e-6) {
                return { pieces: [...p.slice(0, i), { ...q, dt: delta }, { ...q, t0: q.t0 + delta, dt: q.dt - delta }, ...p.slice(i + 1)], at: i + 1, srcIdx: i };
              }
            }
          }
        }
        return null;
      });
      const failedIdx = splits.findIndex(s => s === null);
      if (failedIdx >= 0) fail(`guide must pass through a vertex of section ${failedIdx} (it crosses it at ${through[failedIdx].map(x => +x.toPrecision(9)).join(', ')})`);
      splits.forEach((sp, k) => {
        const { pieces: nextP, at, srcIdx } = sp!;
        sections[k] = [...nextP.slice(at), ...nextP.slice(0, at)];
        if (k === 0) {
          const nextSrc = [...outerAligned.src0.slice(0, srcIdx), outerAligned.src0[srcIdx], outerAligned.src0[srcIdx], ...outerAligned.src0.slice(srcIdx + 1)];
          outerAligned.src0.splice(0, outerAligned.src0.length, ...nextSrc.slice(at), ...nextSrc.slice(0, at));
        }
      });
    } else {
      const missK = vertexHits.findIndex(at => at < 0);
      fail(`guide must pass through a vertex of section ${missK} (it crosses it at ${through[missK].map(x => +x.toPrecision(9)).join(', ')})`);
    }
    for (let k = 0; k < K; k++) {
      if (collapsesQuadSpan(sections[k], sections[k + 1]))
        fail(`guide collapses the span between sections ${k + 1} and ${k + 2} to one point`);
    }
    nurbsSpans = spans;
  }

  const outerRows = sections.map(row => row.map((_, i) => pieceBezier(row, i)));
  const loopBuilds: LoftLoopBuild[] = [
    { holeIndex: -1, rows: outerRows, tagged: taggedSides(outerAligned.src0, input.sideTags) },
    ...holeAligned.map((ha, h) => {
      if (input.holeTags?.[h] && input.holeTags[h].length !== S[0].holes![h].length) {
        fail(`holeTags[${h}] must match section 0 hole ${h} segment count`);
      }
      const reversedSrc0 = [...ha.src0].reverse();
      return {
        holeIndex: h,
        rows: ha.sections.map(row => reverseBezierRow(row.map((_, i) => pieceBezier(row, i)))),
        tagged: taggedSides(reversedSrc0, input.holeTags?.[h]),
      };
    }),
  ];

  if (input.smooth && K >= 2) {
    return smoothLoft(loopBuilds, z, id, nm, authoredScrew, authoredLineArc);
  }

  const vertices: { id: string; point: Point }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string]; name?: string }[] = [];
  const faces: BrepFaceInput[] = [];
  const spans: { lo: Bezier; hi: Bezier; z0: number; z1: number; nurbs?: LoftNurbsGuideSpan; differW: boolean }[] = [];
  const spanLoopPairs: { lo: Bezier; hi: Bezier }[][][] = Array.from({ length: K }, () => []);
  const bottomLoops: BrepLoopInput[] = [];
  const topLoops: BrepLoopInput[] = [];

  for (const lb of loopBuilds) {
    const { holeIndex, rows, tagged: loopTagged } = lb;
    const pfx = loopPrefix(holeIndex), ln = rows[0].length;
    const vid = (k: number, i: number) => `${pfx}v${k}_${i % ln}`;
    const rid = (k: number, i: number) => `${pfx}r${k}_${i % ln}`;
    const lid = (k: number, i: number) => `${pfx}l${k}_${i % ln}`;
    const sName = (k: number, i: number) => loopRuledSideName(nm, holeIndex, K, k, i, loopTagged);

    const loopVertStart = vertices.length;
    rows.forEach((row, k) => row.forEach((b, i) => {
      vertices.push({ id: vid(k, i), point: [b.p[0][0], b.p[0][1], z[k]] });
    }));
    const guide1 = holeIndex < 0 ? guideFactory?.(vertices[loopVertStart].point, vertices[loopVertStart + ln].point) : undefined;
    const guideOf = (k: number): Pick<LoftNurbsGuideSpan, 'degree' | 'knots' | 'controls'> | undefined =>
      holeIndex < 0 ? (nurbsSpans ? nurbsSpans[k] : guide1) : undefined;

    rows.forEach((row, k) => row.forEach((b, i) => {
      const below = k > 0 ? sName(k - 1, i) : `${nm}.bottom`, above = k < K ? sName(k, i) : `${nm}.top`;
      edges.push({ id: rid(k, i), curve: curve3(b, z[k], rid(k, i)), vertices: [vid(k, i), vid(k, i + 1)], name: [below, above].sort().join('|') });
      const guide = k < K ? guideOf(k) : undefined;
      if (k < K) {
        const p0 = vertices[loopVertStart + k * ln + i].point, p1 = vertices[loopVertStart + (k + 1) * ln + i].point;
        edges.push({
          id: lid(k, i),
          curve: guide
            ? { kind: 'curve', id: lid(k, i), degree: guide.degree, knots: [...guide.knots], controlPoints: guide.controls(p0, p1), weights: Array(guide.knots.length - guide.degree - 1).fill(1) }
            : lineCurve(lid(k, i), p0, p1),
          vertices: [vid(k, i), vid(k + 1, i)],
          name: [sName(k, (i + ln - 1) % ln), sName(k, i)].sort().join('|') + (ln <= 2 ? `#${lid(k, i)}` : ''),
        });
      }
    }));

    for (let k = 0; k < K; k++) {
      const spanEdgeLoHi: { lo: Bezier; hi: Bezier }[] = [];
      for (let i = 0; i < ln; i++) {
        const guide = guideOf(k);
        let lo = rows[k][i], hi = rows[k + 1][i];
        if (lo.p.length !== hi.p.length) { const w = (lo.p.length === 3 ? lo : hi).w[1]; lo = quadratic(lo, w); hi = quadratic(hi, w); }
        else if (lo.p.length === 2) {
          const [a0, b0] = lo.p.map(p => [p[0], p[1], z[k]]), [a1, b1] = hi.p.map(p => [p[0], p[1], z[k + 1]]);
          const u = [b0[0] - a0[0], b0[1] - a0[1], 0], v = [a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]], d = [b1[0] - a0[0], b1[1] - a0[1], b1[2] - a0[2]];
          const nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0], nl = Math.hypot(nx, ny, nz);
          if (Math.abs(nx * d[0] + ny * d[1] + nz * d[2]) / nl > tol) { lo = quadratic(lo, 1); hi = quadratic(hi, 1); }
        }
        const hasDifferW = lo.w.some((w, j) => Math.abs(w - hi.w[j]) > 1e-12);
        const differW = hasDifferW;
        spans.push({ lo, hi, z0: z[k], z1: z[k + 1], ...(nurbsSpans && holeIndex < 0 ? { nurbs: nurbsSpans[k] } : {}), differW });
        spanEdgeLoHi.push({ lo, hi });
        const fid = `${pfx}f${k}_${i}`;
        let controlPoints: Point[][];
        let weights: number[][];
        if (guide && hasDifferW) {
          const ref = guide.controls([0, 0, z[k]], [0, 0, z[k + 1]]);
          const dz = z[k + 1] - z[k];
          controlPoints = [];
          weights = [];
          for (let j = 0; j < lo.p.length; j++) {
            const w0 = lo.w[j], w1 = hi.w[j];
            const p0 = lo.p[j], p1 = hi.p[j];
            const rowP: Point[] = [];
            const rowW: number[] = [];
            for (let c = 0; c < ref.length; c++) {
              const a = c === 0 ? 0 : c === ref.length - 1 ? 1 : (ref[c][2] - z[k]) / dz;
              const b = 1 - a;
              const wc = b * w0 + a * w1;
              rowW.push(wc);
              rowP.push([
                (b * w0 * p0[0] + a * w1 * p1[0]) / wc + ref[c][0],
                (b * w0 * p0[1] + a * w1 * p1[1]) / wc + ref[c][1],
                ref[c][2],
              ]);
            }
            controlPoints.push(rowP);
            weights.push(rowW);
          }
        } else {
          controlPoints = lo.p.map((p, j) => {
            const a: Point = [p[0], p[1], z[k]], b: Point = [hi.p[j][0], hi.p[j][1], z[k + 1]];
            return guide ? guide.controls(a, b) : [a, b];
          });
          weights = lo.w.map((w, j) => guide ? Array(guide.knots.length - guide.degree - 1).fill(w) : [w, hi.w[j]]);
        }
        const surface: Surface = {
          kind: 'surface', id: fid, degreeU: lo.p.length - 1, degreeV: guide ? guide.degree : 1,
          knotsU: lo.p.length === 2 ? [0, 0, 1, 1] : [0, 0, 0, 1, 1, 1],
          knotsV: guide ? [...guide.knots] : [0, 0, 1, 1],
          controlPoints,
          weights,
        };
        faces.push({
          id: fid, surface, sense: 'forward', name: sName(k, i),
          loops: [{ kind: 'outer', uses: [
            { edge: rid(k, i), sense: 'forward' },
            { edge: lid(k, i + 1), sense: 'forward' },
            { edge: rid(k + 1, i), sense: 'reversed' },
            { edge: lid(k, i), sense: 'reversed' },
          ] }],
        });
      }
      if (holeCount > 0) spanLoopPairs[k].push(spanEdgeLoHi);
    }

    const kind = holeIndex < 0 ? 'outer' as const : 'inner' as const;
    bottomLoops.push({ kind, uses: Array.from({ length: ln }, (_, j) => ({ edge: rid(0, ln - 1 - j), sense: 'reversed' as const })) });
    topLoops.push({ kind, uses: Array.from({ length: ln }, (_, j) => ({ edge: rid(K, j), sense: 'forward' as const })) });
  }

  if (holeCount > 0) {
    const sliceTol = Math.max(1e-7, 1e-7 * scale);
    for (let k = 0; k < K; k++) {
      const pairs = spanLoopPairs[k];
      for (const l of HOLED_SLICE_US) {
        const outerCCW = sampleLoopBeziersCCW(pairs[0].map(({ lo, hi }) => sliceBezierRuled(lo, hi, l)), false);
        const holesCCW = pairs.slice(1).map(loopPairs =>
          sampleLoopBeziersCCW(loopPairs.map(({ lo, hi }) => sliceBezierRuled(lo, hi, l)), true));
        validateLoftSlice2D(outerCCW, holesCCW, sliceTol, `loft span ${k}`);
      }
    }
  }

  const bounds = (row: Bezier[]) => { const pts = row.flatMap(b => b.p); return { min: [Math.min(...pts.map(q => q[0])) - 1, Math.min(...pts.map(q => q[1])) - 1] as XY, max: [Math.max(...pts.map(q => q[0])) + 1, Math.max(...pts.map(q => q[1])) + 1] as XY }; };
  faces.push({ id: 'bottom', surface: capSurface(bounds(outerRows[0]), z[0], 'bottom', false), sense: 'forward', name: `${nm}.bottom`, loops: bottomLoops });
  faces.push({ id: 'top', surface: capSurface(bounds(outerRows[K]), z[K], 'top', true), sense: 'forward', name: `${nm}.top`, loops: topLoops });
  if (nurbsSpans) patchLoftGuideSides(vertices, edges, faces);
  const brep = buildBrep({ source: { family: 'loft', id }, vertices, edges, bodies: [{ id, kind: 'solid', shells: [{ id: `${id}.shell`, faces, closed: true }] }] });
  if (holeCount > 0) {
    const check = checkBrep(brep, { strict: true });
    if (!check.valid) fail(check.issues[0] ?? 'invalid holed loft B-rep', 'GEOMETRY');
  }

  // Volume integrals [V, ∫x, ∫y, ∫z, ∫x², ∫y², ∫z², ∫xy, ∫xz, ∫yz] by sections (Green's theorem along them).
  if (spans.some(s => s.differW && (s.nurbs !== undefined || guideFactory !== undefined))) {
    return { brep, mass: density => brepMassProperties(brep, density) };
  }
  const guide1Outer = guideFactory?.(vertices[0].point, vertices[n].point);
  const I = Array(10).fill(0) as number[];
  for (const { lo, hi, z0, z1, nurbs, differW } of spans) {
    if (nurbs) { guidedSpanMoments(I, lo, hi, nurbs); continue; }
    const h = z1 - z0;
    const G = guide1Outer ? (guide1Outer.degree === 3 ? G6 : G4) : differW ? G6 : G3;
    G.x.forEach((l, a) => {
      const zz = z0 + l * h, wl = G.w[a] * h, offset = guide1Outer?.offset(l);
      let A = 0, Sx = 0, Sy = 0, Sxx = 0, Syy = 0, Sxy = 0;
      const slice = differW ? sliceBezierRuled(lo, hi, l) : null;
      G24.x.forEach((s, b) => {
        const ws = G24.w[b];
        let baseX: number, baseY: number, dx: number, dy: number;
        if (slice) {
          const [p, d] = at(slice, s);
          baseX = p[0]; baseY = p[1]; dx = d[0]; dy = d[1];
        } else {
          const [p0, d0] = at(lo, s), [p1, d1] = at(hi, s);
          baseX = (1 - l) * p0[0] + l * p1[0]; baseY = (1 - l) * p0[1] + l * p1[1];
          dx = (1 - l) * d0[0] + l * d1[0]; dy = (1 - l) * d0[1] + l * d1[1];
        }
        const x = offset ? baseX + offset[0] : baseX, y = offset ? baseY + offset[1] : baseY;
        A += ws * x * dy; Sx += ws * x * x / 2 * dy; Sy -= ws * y * y / 2 * dx; Sxx += ws * x ** 3 / 3 * dy; Syy -= ws * y ** 3 / 3 * dx; Sxy += ws * x * x * y / 2 * dy;
      });
      I[0] += wl * A; I[1] += wl * Sx; I[2] += wl * Sy; I[3] += wl * zz * A; I[4] += wl * Sxx; I[5] += wl * Syy; I[6] += wl * zz * zz * A; I[7] += wl * Sxy; I[8] += wl * zz * Sx; I[9] += wl * zz * Sy;
    });
  }
  return { brep, mass: density => solidMassFromIntegrals(I, density, 'quadrature') };
}

/**
 * A span under a general guide (CG1.3) into the volume integrals: the slice at λ is the ruled one moved by the guide's
 * departure from its chord, at the guide's height, so dz = rise(λ) dλ. Between the guide's knots each moment is a
 * polynomial in λ of degree at most 5p - 1, including dz (p is the guide degree). The Gauss rule
 * therefore needs at least ceil(5p / 2) points; retain the previous rule where it already suffices.
 */
function guidedSpanMoments(I: number[], lo: Bezier, hi: Bezier, g: LoftNurbsGuideSpan): void {
  const G = gaussFor(Math.max(2 * g.degree + 2, Math.ceil(5 * g.degree / 2)));
  for (let c = 0; c + 1 < g.breaks.length; c++) {
    const c0 = g.breaks[c], c1 = g.breaks[c + 1], d = c1 - c0;
    for (let a = 0; a < G.x.length; a++) {
      const l = c0 + G.x[a] * d, zz = g.height(l), wl = G.w[a] * d * g.rise(l), offset = g.offset(l), fraction = (zz - g.start[2]) / (g.end[2] - g.start[2]);
      let A = 0, Sx = 0, Sy = 0, Sxx = 0, Syy = 0, Sxy = 0;
      for (let b = 0; b < G24.x.length; b++) {
        const s = G24.x[b], [p0, d0] = at(lo, s), [p1, d1] = at(hi, s), ws = G24.w[b];
        const x = (1 - fraction) * p0[0] + fraction * p1[0] + offset[0], y = (1 - fraction) * p0[1] + fraction * p1[1] + offset[1], dx = (1 - fraction) * d0[0] + fraction * d1[0], dy = (1 - fraction) * d0[1] + fraction * d1[1];
        A += ws * x * dy; Sx += ws * x * x / 2 * dy; Sy -= ws * y * y / 2 * dx; Sxx += ws * x ** 3 / 3 * dy; Syy -= ws * y ** 3 / 3 * dx; Sxy += ws * x * x * y / 2 * dy;
      }
      I[0] += wl * A; I[1] += wl * Sx; I[2] += wl * Sy; I[3] += wl * zz * A; I[4] += wl * Sxx; I[5] += wl * Syy; I[6] += wl * zz * zz * A; I[7] += wl * Sxy; I[8] += wl * zz * Sx; I[9] += wl * zz * Sy;
    }
  }
}
const gaussRules = new Map<number, { x: number[]; w: number[] }>();
const gaussFor = (n: number) => { let r = gaussRules.get(n); if (!r) gaussRules.set(n, r = gauss(n)); return r; };

/**
 * A smooth loft: each edge's pieces through the sections joined by a cubic in v, C1 — non-uniform
 * Catmull–Rom tangents on the homogeneous control points (so it passes through every section exactly),
 * as Bézier spans (triple knots). Adjacent sides share their columns, so their edges are exact. The
 * mass is the divergence theorem over the sides (Gauss quadrature on each span) and the caps (exact
 * section moments).
 */
/** Side names from the first section's pieces' source segments and the tags (`side[t]`, `#k` when one segment gives several), or null untagged. */
function taggedSides(src0: readonly number[], tags: readonly string[] | undefined): string[] | null {
  if (!tags) return null;
  const count = new Map<number, number>(), seen = new Map<number, number>();
  for (const g of src0) count.set(g, (count.get(g) ?? 0) + 1);
  return src0.map(g => { const k = (seen.get(g) ?? 0) + 1; seen.set(g, k); return count.get(g)! > 1 ? `side[${tags[g]}]#${k}` : `side[${tags[g]}]`; });
}
function smoothLoft(loopBuilds: readonly LoftLoopBuild[], z: number[], id: string, nm: string,
  authoredScrew: ReturnType<typeof fitConvexPolygonScrew> = null,
  authoredLineArc: ReturnType<typeof fitLineArcScrew> = null): { brep: Brep; mass: (density: number) => MassProperties } {
  const outer = loopBuilds[0], rows = outer.rows, tagged = outer.tagged, hasHoles = loopBuilds.length > 1;
  const K = rows.length - 1, n = rows[0].length, v = z.map(x => (x - z[0]) / (z[K] - z[0]));
  if (!hasHoles && authoredLineArc) {
    const caps = rows.slice();
    caps[0] = authoredLineArc.caps[0];
    caps[K] = authoredLineArc.caps[1];
    const brep = smoothLoftBoundary([{ holeIndex: -1, rows: caps, tagged }], z, id, nm, [authoredLineArc.nets], authoredLineArc.knots, n === 2);
    return { brep, mass: density => brepMassProperties(brep, density) };
  }
  let fit = hasHoles ? null : authoredScrew;
  if (!hasHoles && !fit && K >= 6 && K <= 24 && (n === 3 || n === 4) && rows.every(row => row.every(piece => piece.p.length === 2))) {
    const corners = rows.map(row => row.map(piece => piece.p[0]));
    const uniformV = Array.from({ length: K + 1 }, (_, i) => i / K);
    fit = n === 3 ? fitTriangularTurn(corners, z, uniformV) ?? fitTriangularScrew(corners, z, uniformV)
      : fitRectangularTurn(corners, z, uniformV) ?? fitRectangularScrew(corners, z, uniformV);
  }
  if (!hasHoles && fit) {
    const rails = fit.rails.map(rail => rail.map(([x, y, zz]): H => [x, y, zz, 1]));
    const nets = rails.map((rail, i) => [rail, rails[(i + 1) % n]]);
    const brep = smoothLoftBoundary([outer], z, id, nm, [nets], fit.knots);
    return { brep, mass: density => brepMassProperties(brep, density) };
  }
  const hom = (p: XY, zz: number, w: number): H => [p[0] * w, p[1] * w, zz * w, w];
  const spline = (pts: H[]): H[] => {
    const T = pts.map((_, k) => { const a = Math.max(0, k - 1), b = Math.min(K, k + 1); return pts[b].map((x, c) => (x - pts[a][c]) / (v[b] - v[a])) as H; });
    const out: H[] = [pts[0]];
    for (let k = 0; k < K; k++) { const d = (v[k + 1] - v[k]) / 3; out.push(pts[k].map((x, c) => x + T[k][c] * d) as H, pts[k + 1].map((x, c) => x - T[k + 1][c] * d) as H, pts[k + 1]); }
    return out;
  };
  const knotsV = [0, 0, 0, 0, ...v.slice(1, K).flatMap(x => [x, x, x]), 1, 1, 1, 1];
  const buildNets = (loopRows: readonly Bezier[][]): H[][][] => {
    const ln = loopRows[0].length;
    const columns = Array.from({ length: ln }, (_, i) => {
      const deg = Math.max(...loopRows.map(r => r[i].p.length - 1)), pcs = loopRows.map(r => deg === 2 ? quadratic(r[i], 1) : r[i]);
      return Array.from({ length: deg + 1 }, (_, j) => pcs.map((b, k) => hom(b.p[j], z[k], b.w[j])));
    });
    const loopNets = columns.map(cols => cols.map(spline));
    for (const net of loopNets) for (const col of net) for (const h of col) if (!(h[3] > 0)) throw new BrepError('GEOMETRY', 'loft: the sections are too far apart for a smooth side (a weight turned negative)');
    return loopNets;
  };
  const loopNets = loopBuilds.map(lb => buildNets(lb.rows));
  if (hasHoles) {
    const scale = Math.max(1, ...rows.flat().flatMap(b => b.p.flatMap(p => [Math.abs(p[0]), Math.abs(p[1])])), ...z.map(Math.abs));
    const sliceTol = Math.max(1e-7, 1e-7 * scale);
    for (let k = 0; k < K; k++) {
      for (const u of HOLED_SLICE_US) {
        const outerCCW = sampleLoopBeziersCCW(loopNets[0].map(net => sliceBezierSpline(net, k, u)), false);
        const holesCCW = loopNets.slice(1).map(nets => sampleLoopBeziersCCW(nets.map(net => sliceBezierSpline(net, k, u)), true));
        validateLoftSlice2D(outerCCW, holesCCW, sliceTol, `loft smooth span ${k}`);
      }
    }
  }
  const brep = smoothLoftBoundary(loopBuilds, z, id, nm, loopNets, knotsV);
  if (hasHoles) {
    const check = checkBrep(brep, { strict: true });
    if (!check.valid) throw new BrepError('GEOMETRY', `loft: ${check.issues[0] ?? 'invalid holed smooth loft B-rep'}`);
  }

  // ∫f dV = ∮ g n_z dA with ∂g/∂z = f, for f in [1, x, y, z, x², y², z², xy, xz, yz].
  const gOf = (x: number, y: number, zz: number) => [zz, x * zz, y * zz, zz * zz / 2, x * x * zz, y * y * zz, zz ** 3 / 3, x * y * zz, x * zz * zz / 2, y * zz * zz / 2];
  const I = Array(10).fill(0) as number[], G = gauss(16);
  const bern = (d: number, t: number): [number[], number[]] => d === 1 ? [[1 - t, t], [-1, 1]] : d === 2 ? [[(1 - t) ** 2, 2 * t * (1 - t), t * t], [-2 * (1 - t), 2 - 4 * t, 2 * t]] : [[(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3], [-3 * (1 - t) ** 2, 3 * (1 - t) ** 2 - 6 * t * (1 - t), 6 * t * (1 - t) - 3 * t * t, 3 * t * t]];
  for (const nets of loopNets) for (const net of nets) for (let k = 0; k < K; k++) {
    const dv = v[k + 1] - v[k], du = net.length - 1;
    G.x.forEach((a, ia) => G.x.forEach((b, ib) => {
      const [Bu, dBu] = bern(du, a), [Bv, dBv] = bern(3, b), N = [0, 0, 0, 0], Nu = [0, 0, 0, 0], Nv = [0, 0, 0, 0];
      for (let j = 0; j <= du; j++) for (let m = 0; m < 4; m++) { const h = net[j][3 * k + m]; for (let c = 0; c < 4; c++) { N[c] += Bu[j] * Bv[m] * h[c]; Nu[c] += dBu[j] * Bv[m] * h[c]; Nv[c] += Bu[j] * dBv[m] * h[c] / dv; } }
      const P = [N[0] / N[3], N[1] / N[3], N[2] / N[3]], Su = [0, 1, 2].map(c => (Nu[c] - P[c] * Nu[3]) / N[3]), Sv = [0, 1, 2].map(c => (Nv[c] - P[c] * Nv[3]) / N[3]);
      const nz = Su[0] * Sv[1] - Su[1] * Sv[0], wgt = G.w[ia] * G.w[ib] * dv, g = gOf(P[0], P[1], P[2]);
      for (let q = 0; q < 10; q++) I[q] += wgt * g[q] * nz;
    }));
  }
  // The caps: down at the bottom, up at the top (section moments by Green's theorem; outer CCW adds, holes CW subtract).
  for (const [k, sign] of [[0, -1], [K, 1]] as const) {
    let A = 0, Sx = 0, Sy = 0, Sxx = 0, Syy = 0, Sxy = 0;
    for (const lb of loopBuilds) {
      for (const b of lb.rows[k]) G24.x.forEach((t, j) => { const [p, d] = at(b, t), w = G24.w[j], [x, y] = p; A += w * x * d[1]; Sx += w * x * x / 2 * d[1]; Sy -= w * y * y / 2 * d[0]; Sxx += w * x ** 3 / 3 * d[1]; Syy -= w * y ** 3 / 3 * d[0]; Sxy += w * x * x * y / 2 * d[1]; });
    }
    const zc = z[k], m = [zc * A, zc * Sx, zc * Sy, zc * zc / 2 * A, zc * Sxx, zc * Syy, zc ** 3 / 3 * A, zc * Sxy, zc * zc / 2 * Sx, zc * zc / 2 * Sy];
    for (let q = 0; q < 10; q++) I[q] += sign * m[q];
  }
  return { brep, mass: density => solidMassFromIntegrals(I, density, 'quadrature') };
}


function smoothLoftBoundary(loopBuilds: readonly LoftLoopBuild[], z: number[], id: string, nm: string,
  loopNets: readonly H[][][][], knotsV: number[], uniqueRailNames = false): Brep {
  const outerRows = loopBuilds[0].rows;
  const K = outerRows.length - 1;
  const point = (h: H): Point => [h[0] / h[3], h[1] / h[3], h[2] / h[3]];
  const curveOf = (col: H[], cid: string): Curve => ({ kind: 'curve', id: cid, degree: 3, knots: [...knotsV], controlPoints: col.map(point), weights: col.map(h => h[3]) });
  const vertices: { id: string; point: Point }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string]; name?: string }[] = [];
  const faces: BrepFaceInput[] = [];
  const bottomLoops: BrepLoopInput[] = [];
  const topLoops: BrepLoopInput[] = [];

  loopBuilds.forEach((lb, loopIdx) => {
    const { holeIndex, rows, tagged } = lb;
    const pfx = loopPrefix(holeIndex), ln = rows[0].length, nets = loopNets[loopIdx];
    const side = (i: number) => loopSmoothSideName(nm, holeIndex, i, tagged);
    const vid = (k: number, i: number) => `${pfx}v${k}_${i}`;
    const rid = (k: number, i: number) => `${pfx}r${k}_${i}`;
    const cid = (i: number) => `${pfx}c${i}`;

    for (const k of [0, K]) {
      rows[k].forEach((b, i) => vertices.push({ id: vid(k, i), point: [b.p[0][0], b.p[0][1], z[k]] }));
      rows[k].forEach((b, i) => edges.push({
        id: rid(k, i),
        curve: curve3(b, z[k], rid(k, i)),
        vertices: [vid(k, i), vid(k, (i + 1) % ln)],
        name: [k ? `${nm}.top` : `${nm}.bottom`, side(i)].sort().join('|'),
      }));
    }
    nets.forEach((net, i) => {
      const cName = [side((i + ln - 1) % ln), side(i)].sort().join('|') + (uniqueRailNames || ln <= 2 ? `#${cid(i)}` : '');
      edges.push({ id: cid(i), curve: curveOf(net[0], cid(i)), vertices: [vid(0, i), vid(K, i)], name: cName });
      faces.push({
        id: `${pfx}f${i}`,
        sense: 'forward' as const,
        name: side(i),
        surface: {
          kind: 'surface' as const,
          id: `${pfx}f${i}`,
          degreeU: net.length - 1,
          degreeV: 3,
          knotsU: net.length === 2 ? [0, 0, 1, 1] : [0, 0, 0, 1, 1, 1],
          knotsV: [...knotsV],
          controlPoints: net.map(col => col.map(point)),
          weights: net.map(col => col.map(h => h[3])),
        },
        loops: [{ kind: 'outer' as const, uses: [{ edge: rid(0, i), sense: 'forward' as const }, { edge: cid((i + 1) % ln), sense: 'forward' as const }, { edge: rid(K, i), sense: 'reversed' as const }, { edge: cid(i), sense: 'reversed' as const }] }],
      });
    });

    const kind = holeIndex < 0 ? 'outer' as const : 'inner' as const;
    bottomLoops.push({ kind, uses: Array.from({ length: ln }, (_, j) => ({ edge: rid(0, ln - 1 - j), sense: 'reversed' as const })) });
    topLoops.push({ kind, uses: Array.from({ length: ln }, (_, j) => ({ edge: rid(K, j), sense: 'forward' as const })) });
  });

  const bounds = (r: Bezier[]) => { const pts = r.flatMap(b => b.p); return { min: [Math.min(...pts.map(q => q[0])) - 1, Math.min(...pts.map(q => q[1])) - 1] as XY, max: [Math.max(...pts.map(q => q[0])) + 1, Math.max(...pts.map(q => q[1])) + 1] as XY }; };
  faces.push({ id: 'bottom', surface: capSurface(bounds(outerRows[0]), z[0], 'bottom', false), sense: 'forward', name: `${nm}.bottom`, loops: bottomLoops });
  faces.push({ id: 'top', surface: capSurface(bounds(outerRows[K]), z[K], 'top', true), sense: 'forward', name: `${nm}.top`, loops: topLoops });
  return buildBrep({ source: { family: 'loft', id }, vertices, edges, bodies: [{ id, kind: 'solid', shells: [{ id: `${id}.shell`, faces, closed: true }] }] });
}
