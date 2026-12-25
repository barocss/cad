// Exact analytic 2D tangent circle filleting for Line-Line, Line-Arc, Arc-Line, and Arc-Arc
// polygon vertices (including major arcs |Δθ| > π such as 270° cut circles) via `arcOf` (#3563).
import { arcOf, type Arc, type P2 } from './profile';
import type { SketchShape } from './types';

type SketchPolygon = Extract<SketchShape, { kind: 'polygon' }>;

const EPS = 1e-9;
const TWO_PI = Math.PI * 2;
const MIN_FILLET_RADIUS_MM = 0.05;

/** Cosine threshold below which two away-tangents at a vertex are already G1 smooth (~5.7° of 180°). */
export const G1_TANGENT_COS_THRESHOLD = -0.995;

export interface ArcFilletSolution {
  readonly center: P2;
  readonly pIn: P2;
  readonly pOut: P2;
  readonly radius: number;
  readonly filletBulge: number;
  readonly remBulge1: number;
  readonly remBulge2: number;
}

export interface VertexCornerHandle {
  readonly vertexIndex: number;
  readonly vertex: P2;
  readonly handlePosition: P2;
  readonly bisector: P2;
  readonly maxRadius: number;
  readonly currentRadius: number;
}

export interface AnalyticFilletResult {
  readonly ok: true;
  readonly shape: SketchPolygon;
  readonly appliedRadius: number;
  readonly solution: ArcFilletSolution;
}

export type AnalyticFilletOutcome =
  | AnalyticFilletResult
  | { readonly ok: false; readonly reason: string };

export interface VertexCornerRadiusBatchResult {
  readonly ok: true;
  readonly shape: SketchPolygon;
  readonly appliedCount: number;
  readonly readout: string;
}

export type VertexCornerRadiusBatchOutcome =
  | VertexCornerRadiusBatchResult
  | { readonly ok: false; readonly reason: string };

function cleanZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

function round2(v: number): number {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Exact unit tangent vector pointing AWAY from a corner vertex along segment `(a -> b, bulge)`:
 * - `atEnd === 'start'`: leaving `a` toward `b`
 * - `atEnd === 'end'`: leaving `b` back toward `a`
 */
export function unitAwayTangentAtCorner(
  a: P2,
  b: P2,
  bulge: number,
  atEnd: 'start' | 'end',
): P2 | null {
  if (Math.abs(bulge) > 1e-6) {
    const arc = arcOf(a, b, bulge);
    if (Number.isFinite(arc.radius) && arc.radius > 1e-6) {
      const sign = arc.sweep >= 0 ? 1 : -1;
      const theta = atEnd === 'start' ? arc.start : arc.start + arc.sweep;
      // Forward unit tangent along a -> b at theta is sign * [-sin(theta), cos(theta)].
      // Away from vertex: at start -> +forward; at end -> -forward.
      const dir = atEnd === 'start' ? sign : -sign;
      return [cleanZero(-Math.sin(theta) * dir), cleanZero(Math.cos(theta) * dir)];
    }
  }
  const dx = atEnd === 'start' ? b[0] - a[0] : a[0] - b[0];
  const dy = atEnd === 'start' ? b[1] - a[1] : a[1] - b[1];
  const len = Math.hypot(dx, dy);
  return len > 1e-7 ? [cleanZero(dx / len), cleanZero(dy / len)] : null;
}

/** Signed sweep from `fromAngle` to `toAngle` following the orientation sign of `arcSweep`. */
function directedSweepDelta(fromAngle: number, toAngle: number, arcSweep: number): number {
  if (arcSweep >= 0) {
    return (((toAngle - fromAngle) % TWO_PI) + TWO_PI) % TWO_PI;
  }
  return -((((fromAngle - toAngle) % TWO_PI) + TWO_PI) % TWO_PI);
}

function offsetArcRadius(arc: Arc, curr: P2, interiorNormal: P2, r: number): number | null {
  const rx = curr[0] - arc.center[0];
  const ry = curr[1] - arc.center[1];
  const rLen = Math.hypot(rx, ry);
  if (rLen < EPS) return null;
  const dotNR = (interiorNormal[0] * rx + interiorNormal[1] * ry) / rLen;
  // Internal tangency (R - r) when normal points inward toward center; external (R + r) when outward.
  const rt = dotNR < 0 ? arc.radius - r : arc.radius + r;
  return rt > 1e-5 ? rt : null;
}

/**
 * Solve the exact analytic 2D tangent circle fillet of radius `r` at polygon vertex `curr`
 * between incoming segment `(prev -> curr, prevBulge)` and outgoing segment `(curr -> next, nextBulge)`.
 *
 * Supports all 4 curve pairs: **Line-Line**, **Line-Arc**, **Arc-Line**, and **Arc-Arc**
 * (including major arcs `|Δθ| > π` such as 270° cut circles). Returns `null` when the corner
 * is already G1 smooth (`u1 · u2 <= -0.995`) or the radius cannot fit geometrically.
 */
export function solveAnalyticCornerFillet(
  prev: P2,
  curr: P2,
  next: P2,
  prevBulge: number,
  nextBulge: number,
  r: number,
): ArcFilletSolution | null {
  if (!Number.isFinite(r) || r < MIN_FILLET_RADIUS_MM) return null;
  const u1 = unitAwayTangentAtCorner(prev, curr, prevBulge, 'end');
  const u2 = unitAwayTangentAtCorner(curr, next, nextBulge, 'start');
  if (!u1 || !u2) return null;

  const dot12 = u1[0] * u2[0] + u1[1] * u2[1];
  if (dot12 <= G1_TANGENT_COS_THRESHOLD || dot12 >= 0.9995) return null;

  // Incoming forward tangent tIn = -u1, outgoing forward tangent tOut = u2
  const tInX = -u1[0];
  const tInY = -u1[1];
  const tOutX = u2[0];
  const tOutY = u2[1];
  const turnCross = tInX * tOutY - tInY * tOutX;
  if (Math.abs(turnCross) < 1e-6) return null;

  const leftTurn = turnCross > 0;
  const n1: P2 = leftTurn ? [-tInY, tInX] : [tInY, -tInX];
  const n2: P2 = leftTurn ? [-tOutY, tOutX] : [tOutY, -tOutX];
  const bx = u1[0] + u2[0];
  const by = u1[1] + u2[1];
  const bLen = Math.hypot(bx, by);
  if (bLen < EPS) return null;
  const bisector: P2 = [bx / bLen, by / bLen];

  const isArc1 = Math.abs(prevBulge) > 1e-6;
  const isArc2 = Math.abs(nextBulge) > 1e-6;
  const len1 = Math.hypot(prev[0] - curr[0], prev[1] - curr[1]);
  const len2 = Math.hypot(next[0] - curr[0], next[1] - curr[1]);

  // Exact closed-form Line-Line solution
  if (!isArc1 && !isArc2) {
    const theta = Math.acos(Math.max(-1, Math.min(1, dot12)));
    const tanHalf = Math.tan(theta * 0.5);
    if (tanHalf < 1e-6) return null;
    const setback = r / tanHalf;
    if (!(setback > 1e-5 && setback < len1 * 0.98 && setback < len2 * 0.98)) return null;
    const pIn: P2 = [cleanZero(curr[0] + u1[0] * setback), cleanZero(curr[1] + u1[1] * setback)];
    const pOut: P2 = [cleanZero(curr[0] + u2[0] * setback), cleanZero(curr[1] + u2[1] * setback)];
    const center: P2 = [cleanZero(pIn[0] + n1[0] * r), cleanZero(pIn[1] + n1[1] * r)];
    const filletSweep = (leftTurn ? 1 : -1) * (Math.PI - theta);
    return {
      center,
      pIn,
      pOut,
      radius: r,
      filletBulge: Math.tan(filletSweep * 0.25),
      remBulge1: 0,
      remBulge2: 0,
    };
  }

  const arc1 = isArc1 ? arcOf(prev, curr, prevBulge) : null;
  const arc2 = isArc2 ? arcOf(curr, next, nextBulge) : null;
  if (arc1 && (!Number.isFinite(arc1.radius) || arc1.radius <= 1e-6)) return null;
  if (arc2 && (!Number.isFinite(arc2.radius) || arc2.radius <= 1e-6)) return null;

  const candidates: P2[] = [];

  if (!arc1 && arc2) {
    // Line (prev -> curr) + Arc (curr -> next)
    const rt = offsetArcRadius(arc2, curr, n2, r);
    if (rt === null) return null;
    const p0x = curr[0] + n1[0] * r;
    const p0y = curr[1] + n1[1] * r;
    const mx = p0x - arc2.center[0];
    const my = p0y - arc2.center[1];
    const bCoef = 2 * (mx * u1[0] + my * u1[1]);
    const cCoef = mx * mx + my * my - rt * rt;
    const disc = bCoef * bCoef - 4 * cCoef;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    const roots = [(-bCoef - sq) * 0.5, (-bCoef + sq) * 0.5];
    for (let k = 0; k < roots.length; k++) {
      const t = roots[k];
      if (t > 1e-5 && t < len1 * 0.98) {
        candidates.push([p0x + u1[0] * t, p0y + u1[1] * t]);
      }
    }
  } else if (arc1 && !arc2) {
    // Arc (prev -> curr) + Line (curr -> next)
    const rt = offsetArcRadius(arc1, curr, n1, r);
    if (rt === null) return null;
    const p0x = curr[0] + n2[0] * r;
    const p0y = curr[1] + n2[1] * r;
    const mx = p0x - arc1.center[0];
    const my = p0y - arc1.center[1];
    const bCoef = 2 * (mx * u2[0] + my * u2[1]);
    const cCoef = mx * mx + my * my - rt * rt;
    const disc = bCoef * bCoef - 4 * cCoef;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    const roots = [(-bCoef - sq) * 0.5, (-bCoef + sq) * 0.5];
    for (let k = 0; k < roots.length; k++) {
      const t = roots[k];
      if (t > 1e-5 && t < len2 * 0.98) {
        candidates.push([p0x + u2[0] * t, p0y + u2[1] * t]);
      }
    }
  } else if (arc1 && arc2) {
    // Arc + Arc exact two-circle offset intersection
    const r1 = offsetArcRadius(arc1, curr, n1, r);
    const r2 = offsetArcRadius(arc2, curr, n2, r);
    if (r1 === null || r2 === null) return null;
    const dx = arc2.center[0] - arc1.center[0];
    const dy = arc2.center[1] - arc1.center[1];
    const d = Math.hypot(dx, dy);
    if (d < 1e-7 || d > r1 + r2 + 1e-7 || d < Math.abs(r1 - r2) - 1e-7) return null;
    const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    const h2 = Math.max(0, r1 * r1 - a * a);
    const h = Math.sqrt(h2);
    const xm = arc1.center[0] + (a * dx) / d;
    const ym = arc1.center[1] + (a * dy) / d;
    const rx = (-dy * h) / d;
    const ry = (dx * h) / d;
    candidates.push([xm + rx, ym + ry]);
    if (h > 1e-9) candidates.push([xm - rx, ym - ry]);
  }

  let best: { readonly sol: ArcFilletSolution; readonly score: number } | null = null;
  const idealCenter: P2 = [curr[0] + bisector[0] * r, curr[1] + bisector[1] * r];
  const filletSign = leftTurn ? 1 : -1;

  for (let i = 0; i < candidates.length; i++) {
    const cf = candidates[i];

    // Exact tangency point pIn on incoming segment (prev -> curr)
    let pIn: P2;
    let remBulge1 = 0;
    let inForwardTan: P2;
    if (arc1) {
      const vx = cf[0] - arc1.center[0];
      const vy = cf[1] - arc1.center[1];
      const vLen = Math.hypot(vx, vy);
      if (vLen < 1e-7) continue;
      pIn = [arc1.center[0] + (vx / vLen) * arc1.radius, arc1.center[1] + (vy / vLen) * arc1.radius];
      const angPin = Math.atan2(pIn[1] - arc1.center[1], pIn[0] - arc1.center[0]);
      const remSweep1 = directedSweepDelta(arc1.start, angPin, arc1.sweep);
      const frac1 = Math.abs(remSweep1) / Math.abs(arc1.sweep);
      if (!(frac1 > 0.02 && frac1 < 0.995)) continue;
      remBulge1 = Math.tan(remSweep1 * 0.25);
      const s1 = arc1.sweep >= 0 ? 1 : -1;
      inForwardTan = [-Math.sin(angPin) * s1, Math.cos(angPin) * s1];
    } else {
      const tProj = (cf[0] - curr[0]) * u1[0] + (cf[1] - curr[1]) * u1[1];
      if (!(tProj > 1e-4 && tProj < len1 * 0.98)) continue;
      pIn = [curr[0] + u1[0] * tProj, curr[1] + u1[1] * tProj];
      inForwardTan = [tInX, tInY];
    }

    // Exact tangency point pOut on outgoing segment (curr -> next)
    let pOut: P2;
    let remBulge2 = 0;
    let outForwardTan: P2;
    if (arc2) {
      const vx = cf[0] - arc2.center[0];
      const vy = cf[1] - arc2.center[1];
      const vLen = Math.hypot(vx, vy);
      if (vLen < 1e-7) continue;
      pOut = [arc2.center[0] + (vx / vLen) * arc2.radius, arc2.center[1] + (vy / vLen) * arc2.radius];
      const angPout = Math.atan2(pOut[1] - arc2.center[1], pOut[0] - arc2.center[0]);
      const angNext = arc2.start + arc2.sweep;
      const remSweep2 = directedSweepDelta(angPout, angNext, arc2.sweep);
      const frac2 = Math.abs(remSweep2) / Math.abs(arc2.sweep);
      if (!(frac2 > 0.02 && frac2 < 0.995)) continue;
      remBulge2 = Math.tan(remSweep2 * 0.25);
      const s2 = arc2.sweep >= 0 ? 1 : -1;
      outForwardTan = [-Math.sin(angPout) * s2, Math.cos(angPout) * s2];
    } else {
      const tProj = (cf[0] - curr[0]) * u2[0] + (cf[1] - curr[1]) * u2[1];
      if (!(tProj > 1e-4 && tProj < len2 * 0.98)) continue;
      pOut = [curr[0] + u2[0] * tProj, curr[1] + u2[1] * tProj];
      outForwardTan = [tOutX, tOutY];
    }

    // Verify exact distance from fillet center to both tangency points equals r
    if (Math.abs(Math.hypot(pIn[0] - cf[0], pIn[1] - cf[1]) - r) > 1e-4) continue;
    if (Math.abs(Math.hypot(pOut[0] - cf[0], pOut[1] - cf[1]) - r) > 1e-4) continue;

    // Verify exact G1 tangent alignment at both pIn and pOut (rejects inverted/cusp branches!)
    const angIn = Math.atan2(pIn[1] - cf[1], pIn[0] - cf[0]);
    const angOut = Math.atan2(pOut[1] - cf[1], pOut[0] - cf[0]);
    const filletTanIn: P2 = [-Math.sin(angIn) * filletSign, Math.cos(angIn) * filletSign];
    const filletTanOut: P2 = [-Math.sin(angOut) * filletSign, Math.cos(angOut) * filletSign];
    if (filletTanIn[0] * inForwardTan[0] + filletTanIn[1] * inForwardTan[1] < 0.99) continue;
    if (filletTanOut[0] * outForwardTan[0] + filletTanOut[1] * outForwardTan[1] < 0.99) continue;

    const filletSweep = leftTurn
      ? (((angOut - angIn) % TWO_PI) + TWO_PI) % TWO_PI
      : -((((angIn - angOut) % TWO_PI) + TWO_PI) % TWO_PI);
    if (Math.abs(filletSweep) < 1e-4 || Math.abs(filletSweep) > Math.PI * 1.1) continue;

    const score = Math.hypot(cf[0] - idealCenter[0], cf[1] - idealCenter[1]);
    if (!best || score < best.score) {
      best = {
        score,
        sol: {
          center: [cleanZero(cf[0]), cleanZero(cf[1])],
          pIn: [cleanZero(pIn[0]), cleanZero(pIn[1])],
          pOut: [cleanZero(pOut[0]), cleanZero(pOut[1])],
          radius: r,
          filletBulge: Math.tan(filletSweep * 0.25),
          remBulge1,
          remBulge2,
        },
      };
    }
  }

  return best?.sol ?? null;
}

/**
 * Compute corner radius handle metadata for selected vertices of a closed polygon,
 * supporting Line-Line, Line-Arc, Arc-Line, and Arc-Arc vertices.
 * Automatically skips G1-smooth tangent junctions (`u1 · u2 <= -0.995`).
 */
export function computeVertexCornerHandles(
  poly: SketchPolygon,
  vertexIndices: readonly number[],
): VertexCornerHandle[] {
  if (!poly.closed || poly.points.length < 3) return [];
  const n = poly.points.length;
  const handles: VertexCornerHandle[] = [];
  for (let k = 0; k < vertexIndices.length; k++) {
    const idx = vertexIndices[k];
    if (!Number.isInteger(idx) || idx < 0 || idx >= n) continue;
    const prevIdx = (idx - 1 + n) % n;
    const nextIdx = (idx + 1) % n;
    const prevBulge = poly.bulges?.[prevIdx] ?? 0;
    const nextBulge = poly.bulges?.[idx] ?? 0;
    const prev = poly.points[prevIdx] as P2;
    const curr = poly.points[idx] as P2;
    const next = poly.points[nextIdx] as P2;
    const l1 = Math.hypot(prev[0] - curr[0], prev[1] - curr[1]);
    const l2 = Math.hypot(next[0] - curr[0], next[1] - curr[1]);
    if (l1 < 0.2 || l2 < 0.2) continue;
    const u1 = unitAwayTangentAtCorner(prev, curr, prevBulge, 'end');
    const u2 = unitAwayTangentAtCorner(curr, next, nextBulge, 'start');
    if (!u1 || !u2) continue;
    const rawDot = u1[0] * u2[0] + u1[1] * u2[1];
    if (rawDot <= G1_TANGENT_COS_THRESHOLD || rawDot >= 0.9995) continue;
    const dot = Math.max(-0.9995, Math.min(0.9995, rawDot));
    const halfAngle = Math.acos(dot) * 0.5;
    const bx = u1[0] + u2[0];
    const by = u1[1] + u2[1];
    const bLen = Math.hypot(bx, by);
    if (bLen < EPS) continue;
    const bisector: P2 = [bx / bLen, by / bLen];
    const maxSetback = Math.min(l1, l2) * 0.45;
    const maxRadius = round2(maxSetback * Math.tan(halfAngle));
    if (maxRadius < MIN_FILLET_RADIUS_MM) continue;
    const handleOffset = Math.min(maxSetback * 0.5, Math.max(3, Math.min(l1, l2) * 0.18));
    handles.push({
      vertexIndex: idx,
      vertex: [curr[0], curr[1]],
      handlePosition: [curr[0] + bisector[0] * handleOffset, curr[1] + bisector[1] * handleOffset],
      bisector,
      maxRadius,
      currentRadius: 0,
    });
  }
  return handles;
}

/**
 * Apply an exact analytic tangent fillet to a single polygon vertex (`Line-Line`, `Line-Arc`,
 * `Arc-Line`, or `Arc-Arc`). When `clampToMax` is true (default), smoothly binary-searches
 * down to the maximum geometrically valid tangent radius instead of failing or spiking.
 */
export function applyAnalyticCornerFillet(
  poly: SketchPolygon,
  vertexIndex: number,
  radius: number,
  opts: { readonly clampToMax?: boolean } = {},
): AnalyticFilletOutcome {
  const n = poly.points.length;
  if (!poly.closed || n < 3) {
    return { ok: false, reason: 'Analytic corner fillet requires a closed polygon with at least 3 vertices.' };
  }
  if (!Number.isInteger(vertexIndex) || vertexIndex < 0 || vertexIndex >= n) {
    return { ok: false, reason: 'Corner vertex index out of bounds.' };
  }
  if (!Number.isFinite(radius) || radius < MIN_FILLET_RADIUS_MM) {
    return { ok: false, reason: `Corner radius must be at least ${MIN_FILLET_RADIUS_MM} mm.` };
  }

  const prevIdx = (vertexIndex - 1 + n) % n;
  const nextIdx = (vertexIndex + 1) % n;
  if (poly.beziers?.[prevIdx] || poly.beziers?.[vertexIndex]) {
    return { ok: false, reason: 'Analytic corner fillet does not support corners adjacent to a cubic Bézier edge.' };
  }
  const prevBulge = poly.bulges?.[prevIdx] ?? 0;
  const nextBulge = poly.bulges?.[vertexIndex] ?? 0;
  const prev = poly.points[prevIdx] as P2;
  const curr = poly.points[vertexIndex] as P2;
  const next = poly.points[nextIdx] as P2;

  let sol = solveAnalyticCornerFillet(prev, curr, next, prevBulge, nextBulge, radius);
  if (!sol && opts.clampToMax !== false) {
    let lo = MIN_FILLET_RADIUS_MM;
    let hi = radius;
    let best: ArcFilletSolution | null = null;
    for (let iter = 0; iter < 16; iter++) {
      const mid = (lo + hi) * 0.5;
      const cand = solveAnalyticCornerFillet(prev, curr, next, prevBulge, nextBulge, mid);
      if (cand) {
        best = cand;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    sol = best;
  }

  if (!sol) {
    return { ok: false, reason: 'Corner is already tangent-smooth or radius cannot fit between adjacent segments.' };
  }

  const nextPoints: [number, number][] = [];
  const nextBulges: number[] = [];
  const origBulges = poly.bulges ?? poly.points.map(() => 0);
  const hasBeziers = !!poly.beziers?.some(Boolean);
  const nextBeziers: ({ readonly cp1: [number, number]; readonly cp2: [number, number] } | null)[] | undefined = hasBeziers ? [] : undefined;
  for (let i = 0; i < n; i++) {
    if (i === vertexIndex) {
      nextPoints.push([sol.pIn[0], sol.pIn[1]], [sol.pOut[0], sol.pOut[1]]);
      nextBulges.push(sol.filletBulge, sol.remBulge2);
      nextBeziers?.push(null, null);
    } else {
      nextPoints.push([poly.points[i][0], poly.points[i][1]]);
      nextBulges.push(i === prevIdx ? sol.remBulge1 : (origBulges[i] ?? 0));
      if (nextBeziers) {
        const bz = poly.beziers?.[i];
        nextBeziers.push(bz ? { cp1: [bz.cp1[0], bz.cp1[1]], cp2: [bz.cp2[0], bz.cp2[1]] } : null);
      }
    }
  }

  const shape: SketchPolygon = {
    ...poly,
    points: nextPoints,
    bulges: nextBulges,
    beziers: nextBeziers,
    lengths: undefined,
    radii: undefined,
    expressions: undefined,
  };
  return { ok: true, shape, appliedRadius: sol.radius, solution: sol };
}

/**
 * Apply an exact analytic corner radius across 1 or more selected polygon vertices
 * (supporting Line-Line, Line-Arc, Arc-Line, and Arc-Arc corners). Processes indices in
 * descending order so earlier vertex indices remain stable.
 */
export function applyVertexCornerRadius(
  poly: SketchPolygon,
  vertexIndices: readonly number[],
  radius: number,
  opts: { readonly clampToMax?: boolean } = {},
): VertexCornerRadiusBatchOutcome {
  if (!Number.isFinite(radius) || radius < MIN_FILLET_RADIUS_MM) {
    return { ok: false, reason: `Corner radius must be at least ${MIN_FILLET_RADIUS_MM} mm.` };
  }
  const uniqueDesc = [...new Set(vertexIndices)].sort((a, b) => b - a);
  if (uniqueDesc.length === 0) {
    return { ok: false, reason: 'Select at least one sketch vertex to round.' };
  }

  let current = poly;
  for (let i = 0; i < uniqueDesc.length; i++) {
    const res = applyAnalyticCornerFillet(current, uniqueDesc[i], radius, opts);
    if (!res.ok) return res;
    current = res.shape;
  }

  return {
    ok: true,
    shape: current,
    appliedCount: uniqueDesc.length,
    readout: `Corner R ${round2(radius)} mm (${uniqueDesc.length} ${uniqueDesc.length === 1 ? 'vertex' : 'vertices'})`,
  };
}
