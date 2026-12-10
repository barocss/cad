// Shared frame-member placement and gusset geometry helpers used by both part-frame.ts and part-frame-beads.ts.
import { add, dot, scale } from '@barocss/cad/internal/part-kernel';
import { transformBrep, type BrepAffine } from '@barocss/cad/internal/part-kernel';
import type { XY } from '@barocss/cad/internal/part-kernel';
import type { SideTags } from '@barocss/cad/internal/part-kernel';
import type { ProfileSegmentInput } from '@barocss/cad/internal/part-kernel';
import type { Point } from '@barocss/cad/internal/part-kernel';
import type { Part, Result, Solid, Tools } from '@barocss/cad/internal/part-kernel';
import { moveAll } from '@barocss/cad/internal/part-kernel';

export const MEMBER_MIN_MM = 1e-6;

export type MemberShape = {
  readonly kind: string; readonly label: string; readonly outer: readonly ProfileSegmentInput[];
  readonly holes: readonly (readonly ProfileSegmentInput[])[]; readonly tags?: SideTags;
  readonly outerNames?: readonly string[]; readonly holeNames?: readonly (readonly string[])[];
  readonly areaMM2?: number; readonly centroid?: XY; readonly box?: { readonly min: XY; readonly max: XY };
  readonly derived?: Readonly<Record<string, string>>;
};

export type MemberPlace = {
  readonly shape: MemberShape; readonly area: number; readonly centroid: XY;
  readonly box: { readonly min: XY; readonly max: XY }; readonly u: Point;
  readonly F: { x: Point; y: Point; fallback?: Point }; readonly q: XY;
};

/** A member at a joint: its index, its direction away from the joint, how far it reaches that way, and where its line lies. */
export type GussetArm = { readonly k: number; readonly away: Point; readonly reach: number; readonly part: Part };

export const sectionPoint = (F: { x: Point; y: Point }, sx: number, sy: number, base: Point): Point =>
  add(base, add(scale(F.x, sx), scale(F.y, sy)));

export const boxCorners = (P: MemberPlace, at: Point): Point[] =>
  [[P.box.min[0], P.box.min[1]], [P.box.max[0], P.box.min[1]], [P.box.max[0], P.box.max[1]], [P.box.min[0], P.box.max[1]]]
    .map(c => sectionPoint(P.F, c[0] - P.q[0], c[1] - P.q[1], at));

export const endName = (e: 0 | 1) => e ? 'end' : 'start';

export function sideContact(P: MemberPlace, axis: 0 | 1, at: number): [number, number][] {
  const loop = P.shape.outer, spans: [number, number][] = [], other = 1 - axis, tol = 1e-9 * Math.max(1, P.box.max[0] - P.box.min[0], P.box.max[1] - P.box.min[1]);
  for (let i = 0; i < loop.length; i++) {
    const g = loop[i], e = loop[(i + 1) % loop.length].start;
    if (g.kind === 'line' && Math.abs(g.start[axis] - at) <= tol && Math.abs(e[axis] - at) <= tol) spans.push([Math.min(g.start[other], e[other]), Math.max(g.start[other], e[other])]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const sp of spans) { const last = merged[merged.length - 1]; if (last && sp[0] <= last[1] + tol) last[1] = Math.max(last[1], sp[1]); else merged.push([sp[0], sp[1]]); }
  return merged;
}

/**
 * Where a member's side facing `w` (square to its line) lies, and whether it is flat over a plate's span (`n`-ward from
 * the line, lo to hi): its distance from the line, and the name of the straight face there. Refused `GUSSET_FIT` at an
 * edge of its section (turned) and where the side has no flat material over the span (a round tube, a round corner).
 */
export function gussetSide(arm: GussetArm, w: Point, n: Point, lo: number, hi: number, fail: Tools['fail']): { h: number; face?: string } {
  const { place: P, at } = arm.part.memberPlace!, wx = dot(w, P.F.x), wy = dot(w, P.F.y);
  const axis = Math.abs(Math.abs(wx) - 1) < 1e-9 ? 0 : Math.abs(Math.abs(wy) - 1) < 1e-9 ? 1 : -1;
  if (axis < 0) fail('PARAMETER', `[GUSSET_FIT] member ${arm.k} meets the gusset at an edge of its section, not a face (turn the member a quarter, or leave the gusset out)`);
  const ax = axis as 0 | 1, sign = (ax === 0 ? wx : wy) > 0 ? 1 : -1, boxAt = sign > 0 ? P.box.max[ax] : P.box.min[ax], other = 1 - ax;
  const nd = dot(n, ax === 0 ? P.F.y : P.F.x), a = P.q[other] + nd * lo, b = P.q[other] + nd * hi, s0 = Math.min(a, b), s1 = Math.max(a, b);
  const tol = 1e-9 * Math.max(1, P.box.max[0] - P.box.min[0], P.box.max[1] - P.box.min[1]), loop = P.shape.outer;
  for (let i = 0; i < loop.length; i++) {
    const g = loop[i], e = loop[(i + 1) % loop.length].start;
    if (g.kind !== 'line' || Math.abs(g.start[ax] - boxAt) > tol || Math.abs(e[ax] - boxAt) > tol) continue;
    if (Math.min(g.start[other], e[other]) <= s0 + tol && Math.max(g.start[other], e[other]) >= s1 - tol) return { h: sign * (boxAt - P.q[ax]), ...(P.shape.outerNames ? { face: `${at}.${P.shape.outerNames[i]}` } : {}) };
  }
  const spans = sideContact(P, ax, boxAt).map(([p, q]) => `${+p.toFixed(3)} to ${+q.toFixed(3)}`).join(', ') || 'none';
  return fail('PARAMETER', `[GUSSET_FIT] member ${arm.k} has no flat face under the gusset: it spans ${+s0.toFixed(3)} to ${+s1.toFixed(3)} mm across that side, whose flat material is at ${spans} (a round tube or a round corner)`);
}

/** A B-rep or a prism moved from a local frame (its columns X, Y, W) at `o` into the part. */
export function placedSolid(s: Solid, X: Point, Y: Point, W: Point, o: Point): Solid {
  const m: BrepAffine['matrix'] = [X[0], Y[0], W[0], X[1], Y[1], W[1], X[2], Y[2], W[2]];
  return s.kind === 'upright' ? (moveAll([{ solid: s }], m, o) as Extract<Result, { kind: 'solid' }>).parts[0].solid : { kind: 'brep', brep: transformBrep(s.brep, { matrix: m, offset: [o[0], o[1], o[2]] }) };
}
