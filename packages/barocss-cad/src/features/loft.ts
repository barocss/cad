// A ruled loft: closed profiles at increasing heights joined by straight rulings, each section's edge
// to the matching edge of the next. Sections with fewer edges have their longest edges halved until
// the counts agree, and each section's edges are turned to start where the previous section's start
// (about the centroids). Every side between two sections is one exact NURBS patch, linear across:
// planar or bilinear between parallel lines, otherwise a rational quadratic in u (a line meeting an
// arc takes the arc's weights). The section at a fraction λ of a span is (1 − λ)·C₀(s) + λ·C₁(s), so
// its area moments are polynomials of degree ≤ 4 in λ: the mass integrals are exact by three-point
// Gauss quadrature across, and to rounding along the (rational) edges by 24-point quadrature.
import { buildBrep, lineCurve, mergeBreps, BrepError, type Brep, type BrepFaceInput, type BrepLoopInput, brepInput, brepGeometry, isNurbsFace, checkBrepStrict, brepOuterLoop, brepUse } from '../brep/brep-core.js';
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
import { len2, dist2, cross2, lineSeg2 } from '../core/vec3.js';

import { incMapCount, isFiniteNum } from '../core/kernel-ssot-utils.js';

import { makeCurve, makeSurface } from '../core/math.js';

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
  /** Optional analytic start-cap tangency constraint ('free' | 'normal-to-profile', #6681). */
  readonly startContinuity?: 'free' | 'normal-to-profile';
  /** Optional analytic end-cap tangency constraint ('free' | 'normal-to-profile', #6681). */
  readonly endContinuity?: 'free' | 'normal-to-profile';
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
  if (q.kind === 'line') { const m: XY = [(q.a[0] + q.b[0]) / 2, (q.a[1] + q.b[1]) / 2]; return [lineSeg2(q.a, m), lineSeg2(m, q.b)]; }
  if (q.kind === 'arc') return [{ ...q, dt: q.dt / 2 }, { ...q, t0: q.t0 + q.dt / 2, dt: q.dt / 2 }];
  const [p0, p1, p2] = q.p, w = q.w[1], d = 1 + w;
  const p01: XY = [(p0[0] + w * p1[0]) / d, (p0[1] + w * p1[1]) / d];
  const p12: XY = [(w * p1[0] + p2[0]) / d, (w * p1[1] + p2[1]) / d];
  const pm: XY = [(p01[0] + p12[0]) / 2, (p01[1] + p12[1]) / 2], wh = Math.sqrt(d / 2);
  return [{ kind: 'conic', p: [p0, p01, pm], w: [1, wh, 1] }, { kind: 'conic', p: [pm, p12, p2], w: [1, wh, 1] }];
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
const curve3 = (b: Bezier, z: number, id: string): Curve => (makeCurve(id, b.p.length - 1, b.p.length === 2 ? [0, 0, 1, 1] : [0, 0, 0, 1, 1, 1], b.p.map(p => [p[0], p[1], z] as Point), [...b.w]));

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

function loopToPieces(loop: ReturnType<typeof buildProfileLoop>, src0?: number[]): Piece[] {
  const m = loop.segments.length;
  return loop.segments.flatMap((g, gi): Piece[] => {
    const from = loop.reversed ? m - 1 - gi : gi;
    if (g.kind === 'line') { if (src0) src0.push(from); return [lineSeg2(g.start, g.end)]; }
    if (g.kind === 'nurbs') {
      if (g.degree === 2 && g.controlPoints.length === 3 && g.knots.length === 6) {
        const wMid = g.weights[1] / Math.sqrt(g.weights[0] * g.weights[2]);
        if (src0) src0.push(from);
        return [{ kind: 'conic', p: [g.controlPoints[0], g.controlPoints[1], g.controlPoints[2]], w: [1, wMid, 1] }];
      }
      brepInput('loft requires line, circular arc, or rational quadratic conic profile segments');
    }
    const n = Math.max(1, Math.ceil(Math.abs(g.sweep) / (Math.PI / 2) - 1e-9));
    if (src0) for (let k = 0; k < n; k++) src0.push(from);
    return Array.from({ length: n }, (_, k) => ({ kind: 'arc' as const, c: g.center, r: g.radius, t0: g.startAngle + g.sweep * k / n, dt: g.sweep / n }));
  });
}

function alignLoopSections(
  profileSections: readonly (readonly ProfileSegmentInput[])[],
  z: readonly number[],
  hasSection0Tags: boolean,
  autoAlign: boolean,
): AlignedLoopSection {
  const src0: number[] = [];
  const loops = profileSections.map(profile => buildProfileLoop(profile));
  const sections = loops.map((loop, si) => loopToPieces(loop, si === 0 ? src0 : undefined));
  const n = Math.max(...sections.map(p => p.length));
  const circles = autoAlign ? loops.map((loop, si) => (si === 0 && hasSection0Tags) ? null : fullCircleOf(loop)) : loops.map(() => null);
  const hasMixedCircleAnchor = circles.some(c => c !== null) && circles.some(c => c === null);

  const normPts = (pts: readonly XY[]): XY[] => {
    const m = pts.length, c = pts.reduce<XY>((a, q) => [a[0] + q[0] / m, a[1] + q[1] / m], [0, 0]);
    const rms = Math.sqrt(pts.reduce((a, q) => a + (q[0] - c[0]) ** 2 + (q[1] - c[1]) ** 2, 0) / m) || 1;
    return pts.map(q => [(q[0] - c[0]) / rms, (q[1] - c[1]) / rms]);
  };
  const bestCyclicShift = (a: readonly XY[], b: readonly XY[]): number => {
    const m = a.length;
    let best = 0, cost = Infinity;
    for (let sh = 0; sh < m; sh++) {
      let c = 0;
      for (let i = 0; i < m; i++) { const p = a[i], q = b[(i + sh) % m]; c += (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2; }
      if (c < cost - 1e-12) { cost = c; best = sh; }
    }
    return best;
  };
  const isSmoothLoop = (p: readonly Piece[]): boolean => p.length >= 4 && p.every((q, i) => {
    if (q.kind === 'line') return false;
    const [, dA] = at(bezier(q), 1), [, dB] = at(bezier(p[(i + 1) % p.length]), 0), lA = len2(dA), lB = len2(dB);
    return lA > 1e-9 && lB > 1e-9 && (dA[0] * dB[0] + dA[1] * dB[1]) / (lA * lB) >= 1 - 1e-3;
  });
  if (autoAlign && !hasMixedCircleAnchor && !hasSection0Tags && sections.some(p => p.length !== n) && sections.every(isSmoothLoop)) {
    const evalArc = (p: readonly Piece[], cum: readonly number[], u01: number): XY => {
      const u = u01 - Math.floor(u01);
      let j = 0;
      while (j + 1 < p.length && cum[j + 1] <= u) j++;
      return at(bezier(p[j]), Math.max(0, Math.min(1, (u - cum[j]) / (cum[j + 1] - cum[j] || 1))))[0];
    };
    const cums = sections.map(p => {
      const lens = p.map(lengthOf), tot = lens.reduce((a, b) => a + b, 0) || 1, cum = [0];
      for (const l of lens) cum.push(cum[cum.length - 1] + l / tot);
      cum[cum.length - 1] = 1;
      return cum;
    });
    const S = 64, refIdx = sections.findIndex(p => p.length === n);
    const sigOf = (si: number) => normPts(Array.from({ length: S }, (_, k) => evalArc(sections[si], cums[si], k / S)));
    const refSig = sigOf(refIdx);
    for (let si = 0; si < sections.length; si++) {
      const shift = si === refIdx ? 0 : bestCyclicShift(refSig, sigOf(si)) / S;
      const P = Array.from({ length: n }, (_, j) => evalArc(sections[si], cums[si], (j + 0.5) / n + shift));
      const Q: [number, number][] = P.map(pt => [pt[0], pt[1]]);
      for (let it = 0; it < 16; it++) {
        for (let j = 0; j < n; j++) {
          const prev = Q[(j + n - 1) % n], next = Q[(j + 1) % n];
          Q[j] = [(8 * P[j][0] - prev[0] - next[0]) / 6, (8 * P[j][1] - prev[1] - next[1]) / 6];
        }
      }
      sections[si] = Array.from({ length: n }, (_, j): Piece => {
        const a = Q[(j + n - 1) % n], b = Q[j], c = Q[(j + 1) % n];
        return { kind: 'conic', p: [[0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])], b, [0.5 * (b[0] + c[0]), 0.5 * (b[1] + c[1])]], w: [1, 1, 1] };
      });
    }
  }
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
  const shape = (p: Piece[]): XY[] => normPts(p.map(startOf));
  const alignCyclic = (prev: Piece[], cur: Piece[]): Piece[] => {
    const best = bestCyclicShift(shape(prev), shape(cur));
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
    if (!(hw > 0)) brepGeometry('loft: the sections are too far apart for a smooth side (a weight turned negative)');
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
  for (const p of g.controlPoints) {
    if (!Array.isArray(p) || p.length !== 3 || !p.every(v => isFiniteNum(v) && Math.abs(v) <= 10000)) return null;
    cps.push([p[0], p[1], p[2]]);
  }
  if (typeof g.degree === 'number' && Array.isArray(g.knots)) {
    const knots = g.knots as number[];
    if (!Number.isInteger(g.degree) || g.degree < 1 || knots.length !== cps.length + g.degree + 1
      || !knots.every((k, i) => isFiniteNum(k) && (i === 0 || k >= knots[i - 1])) || !(knots[knots.length - 1] > knots[0])) return null;
    const weights = g.weights !== undefined ? (Array.isArray(g.weights) && g.weights.length === cps.length && g.weights.every(w => isFiniteNum(w) && w > 0) ? g.weights as number[] : null) : cps.map(() => 1);
    if (!weights) return null;
    try { return sampleNurbsCurve(makeCurve(curveId, g.degree, [...knots], cps, [...weights]), 48); } catch { return null; }
  }
  return sampleGuideControlPoints(cps, 48);
}

export function loftSolid(input: LoftInput): { brep: Brep; mass: (density: number) => MassProperties } {
  if (input.startContinuity !== undefined && input.startContinuity !== 'free' && input.startContinuity !== 'normal-to-profile') {
    brepInput(`loft: invalid startContinuity "${String(input.startContinuity)}"`);
  }
  if (input.endContinuity !== undefined && input.endContinuity !== 'free' && input.endContinuity !== 'normal-to-profile') {
    brepInput(`loft: invalid endContinuity "${String(input.endContinuity)}"`);
  }
  const hasNormalEnd = input.startContinuity === 'normal-to-profile' || input.endContinuity === 'normal-to-profile';
  if (hasNormalEnd && (input.guide !== undefined || input.guides !== undefined)) {
    brepInput('loft: startContinuity/endContinuity cannot be combined with guide curves');
  }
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
  if (hasNormalEnd && hasFrames) {
    brepInput('loft: startContinuity/endContinuity require parallel z-stacked sections');
  }
  const allZ = !hasFrames && input.sections.every(s => typeof s.z === 'number');
  const zPath = allZ && !input.sections.some(s => !Array.isArray(s.profile));
  const hasHoles = input.sections.some(s => 'holes' in s && Boolean(s.holes?.length));
  if (hasHoles) {
    if (!zPath || input.guide !== undefined || Object.hasOwn(input, 'guides')) {
      brepInput('loft: sections with holes do not support guides or tilted section frames yet');
    }
    const holeCounts = input.sections.map(s => ('holes' in s && s.holes ? s.holes.length : 0));
    if (holeCounts.some(c => c !== holeCounts[0])) {
      brepInput(`loft: all sections must have the same number of holes`);
    }
    if (input.holeTags !== undefined && input.holeTags.length !== holeCounts[0]) {
      brepInput('loft: holeTags must have one list per hole');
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
          brepGeometry(`loft section ${si}: nested island hierarchy must match section 0`);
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
          ...(input.startContinuity !== undefined ? { startContinuity: input.startContinuity } : {}),
          ...(input.endContinuity !== undefined ? { endContinuity: input.endContinuity } : {}),
          ...(subSideTags ? { sideTags: subSideTags } : {}),
          ...(subHoleTags ? { holeTags: subHoleTags } : {}),
        });
      });
      const prefixBrepIds = (b: Brep, pfx: string): Brep => {
        const P = (s: string) => pfx + s;
        return {
          ...b,
          bodies: b.bodies.map(body => ({ ...body, id: P(body.id), shells: body.shells.map(P) })),
          shells: b.shells.map(sh => ({ ...sh, id: P(sh.id), body: P(sh.body), faces: sh.faces.map(P) })),
          faces: b.faces.map(f => ({ ...f, id: P(f.id), shell: P(f.shell), loops: f.loops.map(P), surface: isNurbsFace(f) ? { ...f.surface, id: P(f.surface.id) } : f.surface })),
          loops: b.loops.map(l => ({ ...l, id: P(l.id), face: P(l.face), coedges: l.coedges.map(P) })),
          coedges: b.coedges.map(c => ({ ...c, id: P(c.id), edge: P(c.edge), loop: P(c.loop), next: P(c.next), prev: P(c.prev), twin: c.twin === null ? null : P(c.twin), pcurve: c.pcurve ? { ...c.pcurve, id: P(c.pcurve.id) } : null })),
          edges: b.edges.map(e => ({ ...e, id: P(e.id), vertices: [P(e.vertices[0]), P(e.vertices[1])] as [string, string], curve: { ...e.curve, id: P(e.curve.id) } })),
          vertices: b.vertices.map(v => ({ ...v, id: P(v.id) })),
        };
      };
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
            brepInput(`loft: inline ellipse ${detail}`);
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
  for (let k = 0; k < S.length; k++) if (!isFiniteNum(S[k].z)) fail(`section ${k} height must be finite`);
  for (let k = 1; k < S.length; k++) if (!(S[k].z > S[k - 1].z)) fail(`section ${k} must lie above section ${k - 1}`);

  const holeCount = S[0].holes?.length ?? 0;
  for (let k = 1; k < S.length; k++) {
    if ((S[k].holes?.length ?? 0) !== holeCount) fail('all sections must have the same number of holes');
  }
  if (input.holeTags && input.holeTags.length !== holeCount) fail('holeTags must have one list per hole');

  const K = S.length - 1, z = S.map(s => s.z), id = input.id, nm = input.name;
  const loops = S.map(s => buildProfileLoop(s.profile));
  const outerPreSections = loops.map(loop => loopToPieces(loop));
  const nOuterRaw = Math.max(...outerPreSections.map(p => p.length));
  const uniformStations = Array.from({ length: K + 1 }, (_, i) => i / K);
  const hasNormalEnd = input.startContinuity === 'normal-to-profile' || input.endContinuity === 'normal-to-profile';
  // A proved polygon Screw owns the authored corner order. Nearest cyclic matching can reverse
  // its winding once a polygon's half-sector is smaller than an admitted 30-degree station step.
  const authoredScrew = !hasNormalEnd && holeCount === 0 && input.smooth && !guideFactory && !nurbsGuide && nOuterRaw >= 4
    && outerPreSections.every(row => row.length === nOuterRaw && row.every(piece => piece.kind === 'line'))
    ? fitConvexPolygonScrew(outerPreSections.map(row => row.map(startOf)), z, uniformStations) : null;
  let authoredLineArc: ReturnType<typeof fitLineArcScrew> = null;
  if (!hasNormalEnd && holeCount === 0 && input.smooth && !guideFactory && !nurbsGuide && K >= 6 && K <= 24) {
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
              if (dist2(pt, proj) <= hitTol) {
                return { pieces: [...p.slice(0, i), lineSeg2(q.a, proj), lineSeg2(proj, q.b), ...p.slice(i + 1)], at: i + 1, srcIdx: i };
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

  if ((input.smooth && K >= 2) || (hasNormalEnd && K >= 1)) {
    return smoothLoft(
      loopBuilds, z, id, nm,
      authoredScrew,
      authoredLineArc,
      input.startContinuity,
      input.endContinuity,
    );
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
            ? makeCurve(lid(k, i), guide.degree, [...guide.knots], guide.controls(p0, p1), Array(guide.knots.length - guide.degree - 1).fill(1))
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
          const nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = cross2(u, v), nl = Math.hypot(nx, ny, nz);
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
        const surface: Surface = makeSurface(fid, lo.p.length - 1, guide ? guide.degree : 1, lo.p.length === 2 ? [0, 0, 1, 1] : [0, 0, 0, 1, 1, 1], guide ? [...guide.knots] : [0, 0, 1, 1], controlPoints, weights);
        faces.push({
          id: fid, surface, sense: 'forward', name: sName(k, i),
          loops: [brepOuterLoop([
            brepUse(rid(k, i), 'forward'),
            brepUse(lid(k, i + 1), 'forward'),
            brepUse(rid(k + 1, i), 'reversed'),
            brepUse(lid(k, i), 'reversed'),
          ])],
        });
      }
      if (holeCount > 0) spanLoopPairs[k].push(spanEdgeLoHi);
    }

    const kind = holeIndex < 0 ? 'outer' as const : 'inner' as const;
    bottomLoops.push({ kind, uses: Array.from({ length: ln }, (_, j) => (brepUse(rid(0, ln - 1 - j), 'reversed'))) });
    topLoops.push({ kind, uses: Array.from({ length: ln }, (_, j) => (brepUse(rid(K, j), 'forward'))) });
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

  pushLoftCaps(faces, outerRows[0], outerRows[K], z[0], z[K], nm, bottomLoops, topLoops);
  if (nurbsSpans) patchLoftGuideSides(vertices, edges, faces);
  const brep = buildBrep({ source: { family: 'loft', id }, vertices, edges, bodies: [{ id, kind: 'solid', shells: [{ id: `${id}.shell`, faces, closed: true }] }] });
  if (holeCount > 0) {
    const check = checkBrepStrict(brep);
    if (!check.valid) fail(check.issues[0] ?? 'invalid holed loft B-rep', 'GEOMETRY');
  }

  // Volume integrals [V, ∫x, ∫y, ∫z, ∫x², ∫y², ∫z², ∫xy, ∫xz, ∫yz] by sections (Green's theorem along them).
  // When rational weights differ across a span (e.g. straight line lofted to circular arc), homogeneous
  // interpolation warps z(u, v) out of constant-z planes, so integrate directly over the exact 3D B-rep.
  if (spans.some(s => s.differW)) {
    return { brep, mass: density => brepMassProperties(brep, density) };
  }
  const guide1Outer = guideFactory?.(vertices[0].point, vertices[n].point);
  const I = Array(10).fill(0) as number[];
  for (const { lo, hi, z0, z1, nurbs } of spans) {
    if (nurbs) { guidedSpanMoments(I, lo, hi, nurbs); continue; }
    const h = z1 - z0, G = guide1Outer ? (guide1Outer.degree === 3 ? G6 : G4) : G3;
    G.x.forEach((l, a) => accumSpanSliceMoments(I, lo, hi, l, z0 + l * h, G.w[a] * h, guide1Outer?.offset(l)));
  }
  return { brep, mass: density => solidMassFromIntegrals(I, density, 'quadrature') };
}

function pushLoftCaps(
  faces: BrepFaceInput[], botRow: readonly Bezier[], topRow: readonly Bezier[], z0: number, z1: number, nm: string,
  bottomLoops: BrepLoopInput[], topLoops: BrepLoopInput[],
): void {
  const bounds = (row: readonly Bezier[]) => {
    const pts = row.flatMap(b => b.p);
    return { min: [Math.min(...pts.map(q => q[0])) - 1, Math.min(...pts.map(q => q[1])) - 1] as XY, max: [Math.max(...pts.map(q => q[0])) + 1, Math.max(...pts.map(q => q[1])) + 1] as XY };
  };
  faces.push({ id: 'bottom', surface: capSurface(bounds(botRow), z0, 'bottom', false), sense: 'forward', name: `${nm}.bottom`, loops: bottomLoops });
  faces.push({ id: 'top', surface: capSurface(bounds(topRow), z1, 'top', true), sense: 'forward', name: `${nm}.top`, loops: topLoops });
}

function accumGreen6(m: number[], x: number, y: number, dx: number, dy: number, w: number): void {
  m[0] += w * x * dy; m[1] += w * x * x / 2 * dy; m[2] -= w * y * y / 2 * dx;
  m[3] += w * x ** 3 / 3 * dy; m[4] -= w * y ** 3 / 3 * dx; m[5] += w * x * x * y / 2 * dy;
}

function accumSpanSliceMoments(I: number[], lo: Bezier, hi: Bezier, f: number, zz: number, wl: number, offset?: readonly number[]): void {
  const m = [0, 0, 0, 0, 0, 0], ox = offset ? offset[0] : 0, oy = offset ? offset[1] : 0;
  for (let b = 0; b < G24.x.length; b++) {
    const [p0, d0] = at(lo, G24.x[b]), [p1, d1] = at(hi, G24.x[b]);
    accumGreen6(m, (1 - f) * p0[0] + f * p1[0] + ox, (1 - f) * p0[1] + f * p1[1] + oy, (1 - f) * d0[0] + f * d1[0], (1 - f) * d0[1] + f * d1[1], G24.w[b]);
  }
  const [A, Sx, Sy, Sxx, Syy, Sxy] = m;
  I[0] += wl * A; I[1] += wl * Sx; I[2] += wl * Sy; I[3] += wl * zz * A; I[4] += wl * Sxx; I[5] += wl * Syy; I[6] += wl * zz * zz * A; I[7] += wl * Sxy; I[8] += wl * zz * Sx; I[9] += wl * zz * Sy;
}

/**
 * A span under a general guide (CG1.3) into the volume integrals: the slice at λ is the ruled one moved by the guide's
 * departure from its chord, at the guide's height, so dz = rise(λ) dλ.
 */
function guidedSpanMoments(I: number[], lo: Bezier, hi: Bezier, g: LoftNurbsGuideSpan): void {
  const G = gaussFor(Math.max(2 * g.degree + 2, Math.ceil(5 * g.degree / 2)));
  for (let c = 0; c + 1 < g.breaks.length; c++) {
    const c0 = g.breaks[c], d = g.breaks[c + 1] - c0;
    for (let a = 0; a < G.x.length; a++) {
      const l = c0 + G.x[a] * d, zz = g.height(l);
      accumSpanSliceMoments(I, lo, hi, (zz - g.start[2]) / (g.end[2] - g.start[2]), zz, G.w[a] * d * g.rise(l), g.offset(l));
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
  for (const g of src0) incMapCount(count, g);
  return src0.map(g => { const k = (seen.get(g) ?? 0) + 1; seen.set(g, k); return count.get(g)! > 1 ? `side[${tags[g]}]#${k}` : `side[${tags[g]}]`; });
}
function smoothLoft(loopBuilds: readonly LoftLoopBuild[], z: number[], id: string, nm: string,
  authoredScrew: ReturnType<typeof fitConvexPolygonScrew> = null,
  authoredLineArc: ReturnType<typeof fitLineArcScrew> = null,
  startContinuity?: 'free' | 'normal-to-profile',
  endContinuity?: 'free' | 'normal-to-profile'): { brep: Brep; mass: (density: number) => MassProperties } {
  const outer = loopBuilds[0], rows = outer.rows, tagged = outer.tagged, hasHoles = loopBuilds.length > 1;
  const hasNormalEnd = startContinuity === 'normal-to-profile' || endContinuity === 'normal-to-profile';
  const K = rows.length - 1, n = rows[0].length, v = z.map(x => (x - z[0]) / (z[K] - z[0]));
  if (!hasNormalEnd && !hasHoles && authoredLineArc) {
    const caps = rows.slice();
    caps[0] = authoredLineArc.caps[0];
    caps[K] = authoredLineArc.caps[1];
    const brep = smoothLoftBoundary([{ holeIndex: -1, rows: caps, tagged }], z, id, nm, [authoredLineArc.nets], authoredLineArc.knots, n === 2);
    return { brep, mass: density => brepMassProperties(brep, density) };
  }
  let fit = (hasNormalEnd || hasHoles) ? null : authoredScrew;
  if (!hasNormalEnd && !hasHoles && !fit && K >= 6 && K <= 24 && (n === 3 || n === 4) && rows.every(row => row.every(piece => piece.p.length === 2))) {
    const corners = rows.map(row => row.map(piece => piece.p[0]));
    const uniformV = Array.from({ length: K + 1 }, (_, i) => i / K);
    fit = n === 3 ? fitTriangularTurn(corners, z, uniformV) ?? fitTriangularScrew(corners, z, uniformV)
      : fitRectangularTurn(corners, z, uniformV) ?? fitRectangularScrew(corners, z, uniformV);
  }
  if (!hasNormalEnd && !hasHoles && fit) {
    const rails = fit.rails.map(rail => rail.map(([x, y, zz]): H => [x, y, zz, 1]));
    const nets = rails.map((rail, i) => [rail, rails[(i + 1) % n]]);
    const brep = smoothLoftBoundary([outer], z, id, nm, [nets], fit.knots);
    return { brep, mass: density => brepMassProperties(brep, density) };
  }
  const hom = (p: XY, zz: number, w: number): H => [p[0] * w, p[1] * w, zz * w, w];
  const totalHeight = z[K] - z[0];
  const spline = (pts: H[]): H[] => {
    const T = pts.map((_, k) => {
      if (k === 0 && startContinuity === 'normal-to-profile') {
        return [0, 0, pts[0][3] * totalHeight, 0] as H;
      }
      if (k === K && endContinuity === 'normal-to-profile') {
        return [0, 0, pts[K][3] * totalHeight, 0] as H;
      }
      const a = Math.max(0, k - 1), b = Math.min(K, k + 1);
      return pts[b].map((x, c) => (x - pts[a][c]) / (v[b] - v[a])) as H;
    });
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
    for (const net of loopNets) for (const col of net) for (const h of col) if (!(h[3] > 0)) brepGeometry('loft: the sections are too far apart for a smooth side (a weight turned negative)');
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
    const check = checkBrepStrict(brep);
    if (!check.valid) brepGeometry(`loft: ${check.issues[0] ?? 'invalid holed smooth loft B-rep'}`);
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
      const nz = cross2(Su, Sv), wgt = G.w[ia] * G.w[ib] * dv, g = gOf(P[0], P[1], P[2]);
      for (let q = 0; q < 10; q++) I[q] += wgt * g[q] * nz;
    }));
  }
  // The caps: down at the bottom, up at the top (section moments by Green's theorem; outer CCW adds, holes CW subtract).
  for (const [k, sign] of [[0, -1], [K, 1]] as const) {
    const mm = [0, 0, 0, 0, 0, 0];
    for (const lb of loopBuilds) for (const b of lb.rows[k]) G24.x.forEach((t, j) => { const [p, d] = at(b, t); accumGreen6(mm, p[0], p[1], d[0], d[1], G24.w[j]); });
    const [A, Sx, Sy, Sxx, Syy, Sxy] = mm, zc = z[k];
    const m = [zc * A, zc * Sx, zc * Sy, zc * zc / 2 * A, zc * Sxx, zc * Syy, zc ** 3 / 3 * A, zc * Sxy, zc * zc / 2 * Sx, zc * zc / 2 * Sy];
    for (let q = 0; q < 10; q++) I[q] += sign * m[q];
  }
  return { brep, mass: density => solidMassFromIntegrals(I, density, 'quadrature') };
}


function smoothLoftBoundary(loopBuilds: readonly LoftLoopBuild[], z: number[], id: string, nm: string,
  loopNets: readonly H[][][][], knotsV: number[], uniqueRailNames = false): Brep {
  const outerRows = loopBuilds[0].rows;
  const K = outerRows.length - 1;
  const point = (h: H): Point => [h[0] / h[3], h[1] / h[3], h[2] / h[3]];
  const curveOf = (col: H[], cid: string): Curve => (makeCurve(cid, 3, [...knotsV], col.map(point), col.map(h => h[3])));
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
        surface: makeSurface(`${pfx}f${i}`, net.length - 1, 3, net.length === 2 ? [0, 0, 1, 1] : [0, 0, 0, 1, 1, 1], [...knotsV], net.map(col => col.map(point)), net.map(col => col.map(h => h[3]))),
        loops: [{ kind: 'outer' as const, uses: [brepUse(rid(0, i), 'forward'), brepUse(cid((i + 1) % ln), 'forward'), brepUse(rid(K, i), 'reversed'), brepUse(cid(i), 'reversed')] }],
      });
    });

    const kind = holeIndex < 0 ? 'outer' as const : 'inner' as const;
    bottomLoops.push({ kind, uses: Array.from({ length: ln }, (_, j) => (brepUse(rid(0, ln - 1 - j), 'reversed'))) });
    topLoops.push({ kind, uses: Array.from({ length: ln }, (_, j) => (brepUse(rid(K, j), 'forward'))) });
  });

  pushLoftCaps(faces, outerRows[0], outerRows[K], z[0], z[K], nm, bottomLoops, topLoops);
  return buildBrep({ source: { family: 'loft', id }, vertices, edges, bodies: [{ id, kind: 'solid', shells: [{ id: `${id}.shell`, faces, closed: true }] }] });
}
