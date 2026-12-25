// Round a sketch corner with a circular arc tangent to the two trimmed sides. Straight-edge rounds carry
// direction rules and drop trimmed length locks. The bounded line–arc round requires pinned carriers.
import { buildProfileLoop, ExtrudedProfileLimits, isExtrudedProfileError } from '@barocss/cad';
import { circleRelation } from './loops';
import { arcOf, outlineSegments } from './profile';
import { matchesPinnedRound, preparePinnedLineArcRound } from './internal/pinnedLineArcRound';
import { settleShape } from './settle';
import type { SketchShape } from './types';
import { edgeAngle, type SketchRule } from './terms';
import { hvOf } from './rules';
import { arcMeetsOtherOutline, sideMeetsOtherOutline } from './trim';
import { r6Signed as r6 } from '../util/round';
import type { XY as P2 } from '../doc/drawingTypes';

type Polygon = Extract<SketchShape, { kind: 'polygon' }>;

const ERR_LINE_ARC_ROUND = { error: 'The settled round would change the source circle or lose tangency.' } as const;
const ERR_PICK_CORNER = { error: 'Pick a corner between two edges.' } as const;
const ERR_GIVE_RADIUS = { error: 'Give the round a radius.' } as const;
const ERR_STRAIGHT_EDGES = { error: 'The edges there run straight on: there is no corner to round.' } as const;
const ERR_CLOSED_CORNER = { error: 'Select a corner on a closed outline.' } as const;
const ERR_MIN_RADIUS = { error: `Enter a finite radius of at least ${ExtrudedProfileLimits.minimumRadiusMM} mm.` } as const;
const ERR_INDEPENDENT_STRAIGHT_CORNER = { error: 'Select a corner between two straight edges of an independent outline.' } as const;
const ERR_REMOVE_CONSTRAINT = { error: 'The round would remove a constraint on the original corner or its trimmed edges.' } as const;
const ERR_TOUCH_OTHER_EDGE = { error: 'The round would touch another edge.' } as const;
const ERR_ROUND_NOT_SETTLED = { error: 'The round could not be settled.' } as const;
const ERR_LOST_RADIUS_OR_TANGENCY = { error: 'The settled arc would lose the requested radius or tangency to its original edges.' } as const;
const ERR_ROUND_MOVE_OTHER = { error: 'The round would move other sketch geometry.' } as const;
const ERR_CHAMFER_POSITIVE_DIST = { error: 'Enter a positive chamfer distance that the sketch can resolve.' } as const;
const ERR_CHAMFER_STRAIGHT_CORNER = { error: 'Select a corner between two straight edges.' } as const;
const ERR_CHAMFER_TWO_PERP = { error: 'Two chamfer distances need perpendicular straight edges.' } as const;
const ERR_CHAMFER_NO_CORNER = { error: 'The edges do not form a usable corner.' } as const;
const ERR_CHAMFER_SHORTER_BOTH = { error: 'The chamfer distance must be shorter than both edges.' } as const;
const ERR_CHAMFER_SHORTER_EACH = { error: 'Each chamfer distance must be shorter than its edge.' } as const;
const ERR_BEVEL_TOO_SHORT = { error: 'The bevel would be too short to keep as a separate edge.' } as const;
const ERR_CHAMFER_REMOVE_CONSTRAINTS = { error: 'Remove the constraints on this corner or the trimmed lengths before chamfering.' } as const;
const ERR_CHAMFER_NOT_SETTLED = { error: 'The chamfer could not be settled.' } as const;
const ERR_CHAMFER_MOVE_OTHER = { error: 'The chamfer would move other sketch geometry or lose the requested distance.' } as const;
const ERR_CHAMFER_TWO_CORNERS = { error: 'The settled bevel does not form two distinct corners.' } as const;
const ERR_BEVEL_TOUCH_OR_CIRCLE = { error: 'The bevel would touch another edge or change a circle’s region.' } as const;
const ERR_BEZIER_CORNER = { error: 'Cannot round a corner adjacent to a cubic Bézier edge.' } as const;
const EMPTY_DROP: readonly number[] = [];
const EMPTY_RULES: SketchRule[] = [];

function roundLineArc(s: Polygon, i: number, r: number): { shape: Polygon } | { error: string } {
  const prepared = preparePinnedLineArcRound(s, i, r);
  if ('error' in prepared) return prepared;
  const { shape, error } = settleShape(prepared.shape, s);
  if (error || shape?.kind !== 'polygon' || !matchesPinnedRound(shape, prepared.plan)) {
    return error ? { error } : ERR_LINE_ARC_ROUND;
  }
  return { shape };
}

/** The outline with corner `i` rounded to radius `r`, or why it cannot be. */
export function roundCorner(s: Polygon, i: number, r: number): { shape: Polygon } | { error: string } {
  const n = s.points.length, bulges = s.bulges ?? s.points.map(() => 0);
  if (n < 2 || !Number.isInteger(i) || i < 0 || i >= n) return ERR_PICK_CORNER;
  if (!s.closed && (i === 0 || i === n - 1)) return ERR_PICK_CORNER;
  if (!Number.isFinite(r) || !(r > 0)) return ERR_GIVE_RADIUS;
  const prev = (i - 1 + n) % n, next = (i + 1) % n;
  const p = s.points[i], a = s.points[prev], b = s.points[next];
  if (
    !p || !a || !b ||
    !Number.isFinite(p[0]) || !Number.isFinite(p[1]) ||
    !Number.isFinite(a[0]) || !Number.isFinite(a[1]) ||
    !Number.isFinite(b[0]) || !Number.isFinite(b[1])
  ) {
    return ERR_PICK_CORNER;
  }
  if (s.beziers?.[prev] || s.beziers?.[i]) return ERR_BEZIER_CORNER;
  if (!Number.isFinite(bulges[prev]) || !Number.isFinite(bulges[i]) || (s.bulges && !s.bulges.every(Number.isFinite))) {
    return ERR_PICK_CORNER;
  }
  if (bulges[prev] || bulges[i]) return roundLineArc(s, i, r);
  const la = Math.hypot(a[0] - p[0], a[1] - p[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
  if (!Number.isFinite(la) || !Number.isFinite(lb) || la <= 1e-9 || lb <= 1e-9) return ERR_STRAIGHT_EDGES;
  const ua: P2 = [(a[0] - p[0]) / la, (a[1] - p[1]) / la], ub: P2 = [(b[0] - p[0]) / lb, (b[1] - p[1]) / lb];
  const theta = Math.acos(Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1])));
  if (!Number.isFinite(theta) || theta < 1e-3 || Math.PI - theta < 1e-3) return ERR_STRAIGHT_EDGES;
  const t = r / Math.tan(theta / 2);
  if (!Number.isFinite(t) || t >= la - 1e-6 || t >= lb - 1e-6) return { error: `R${r} does not fit there: the edges are too short (at most R${Math.floor(Math.min(la, lb) * Math.tan(theta / 2) * 10) / 10}).` };
  const A: P2 = [r6(p[0] + ua[0] * t), r6(p[1] + ua[1] * t)], B: P2 = [r6(p[0] + ub[0] * t), r6(p[1] + ub[1] * t)];
  // The arc turns as the outline turns there (left: a positive bulge), through π − θ.
  const din: P2 = [-ua[0], -ua[1]], turn = Math.sign(din[0] * ub[1] - din[1] * ub[0]), bulge = turn * Math.tan((Math.PI - theta) / 4);
  if (!Number.isFinite(A[0]) || !Number.isFinite(A[1]) || !Number.isFinite(B[0]) || !Number.isFinite(B[1]) || !Number.isFinite(bulge)) {
    return ERR_STRAIGHT_EDGES;
  }
  const out = replaceCorner(s, i, A, B, bulge);
  out.radii = { ...out.radii, [i]: r };
  out.tangents = [...(out.tangents ?? []), i, i + 1];
  return { shape: out };
}

/** Prepare a straight-corner edit of a saved outline without removing driving inputs. */
export function roundStraightCornerForEdit(s: Polygon, i: number, radius: number): { shape: Polygon } | { error: string } {
  const n = s.points.length;
  if (!s.closed || s.pending || n < 3 || !Number.isInteger(i) || i < 0 || i >= n)
    return ERR_CLOSED_CORNER;
  if (!Number.isFinite(radius) || radius < ExtrudedProfileLimits.minimumRadiusMM)
    return ERR_MIN_RADIUS;
  const prev = (i - 1 + n) % n;
  if (s.bulges?.[prev] || s.bulges?.[i] || s.beziers?.[prev] || s.beziers?.[i] || s.spline || s.ellipse || s.circles?.length)
    return ERR_INDEPENDENT_STRAIGHT_CORNER;
  const planned = roundCorner({ ...s, hv: hvOf(s) }, i, radius);
  if ('error' in planned) return planned;
  const candidate = planned.shape;
  if (s.lengths?.[prev] !== undefined || s.lengths?.[i] !== undefined || s.tangents?.includes(i)
    || (s.rules?.length ?? 0) !== (candidate.rules?.length ?? 0))
    return ERR_REMOVE_CONSTRAINT;

  // Settlement can snap an unrelated tip off a touching arc by a fraction of a micron.
  if (arcMeetsOtherOutline(candidate, i)) return ERR_TOUCH_OTHER_EDGE;
  const { shape, error } = settleShape(candidate, s);
  if (error || shape?.kind !== 'polygon') return error ? { error } : ERR_ROUND_NOT_SETTLED;
  const tolerance = 2e-6;
  const bulge = shape.bulges?.[i] ?? 0;
  const from = shape.points[i], to = shape.points[i + 1];
  const arc = arcOf(from, to, bulge);
  if (!bulge || Math.abs(bulge) >= 1 || Math.sign(bulge) !== Math.sign(candidate.bulges![i]) || !(Math.abs(arc.radius - radius) <= tolerance)
    || !tangentToCarrier(arc.center, from, s.points[i], s.points[prev], tolerance)
    || !tangentToCarrier(arc.center, to, s.points[i], s.points[(i + 1) % n], tolerance))
    return ERR_LOST_RADIUS_OR_TANGENCY;
  const movedOther = shape.points.some((point, index) => index !== i && index !== i + 1
    && Math.hypot(point[0] - candidate.points[index][0], point[1] - candidate.points[index][1]) > tolerance);
  const changedOtherArc = candidate.bulges?.some((before, index) => index !== i
    && Math.abs((shape.bulges?.[index] ?? 0) - before) > 1e-9);
  if (movedOther || changedOtherArc) return ERR_ROUND_MOVE_OTHER;

  const keys = new Set(shape.points.map(point => point.map(value => value.toFixed(6)).join(',')));
  if (keys.size !== shape.points.length || arcMeetsOtherOutline(shape, i))
    return ERR_TOUCH_OTHER_EDGE;
  try { buildProfileLoop(outlineSegments(shape.points, shape.bulges), { maximumSegments: 1024 }); }
  catch (cause) {
    if (!isExtrudedProfileError(cause)) throw cause;
    return { error: cause.message };
  }
  return { shape };
}

function tangentToCarrier(center: P2, contact: P2, corner: P2, other: P2, tolerance: number): boolean {
  const carrier = unitFrom(corner, other);
  if (!carrier) return false;
  const [x, y] = carrier.direction;
  const dx = contact[0] - corner[0], dy = contact[1] - corner[1];
  const along = dx * x + dy * y;
  const tangentError = (center[0] - contact[0]) * x + (center[1] - contact[1]) * y;
  return along > tolerance && along < carrier.length - tolerance
    && Math.abs(dx * y - dy * x) <= tolerance && Math.abs(tangentError) <= tolerance;
}

function perpendicularCarriers(s: Polygon, incoming: number, outgoing: number, hv = hvOf(s)): boolean {
  return (hv.h.includes(incoming) && hv.v.includes(outgoing)) || (hv.v.includes(incoming) && hv.h.includes(outgoing))
    || !!s.rules?.some(rule => rule.kind === 'perpendicular' &&
      ((rule.a === incoming && rule.b === outgoing) || (rule.a === outgoing && rule.b === incoming)));
}

/** Independent setbacks require a single corner held by two perpendicular straight carriers. */
export function canChamferWithTwoSetbacks(s: Polygon, i: number): boolean {
  const n = s.points.length, prev = (i - 1 + n) % n;
  return s.closed && !s.pending && n >= 3 && Number.isInteger(i) && i >= 0 && i < n &&
    !s.bulges?.[prev] && !s.bulges?.[i] && !s.beziers?.[prev] && !s.beziers?.[i] && perpendicularCarriers(s, prev, i);
}

/** Join the trimmed carrier ends. A second setback applies to the outgoing edge in outline order. */
export function chamferCorner(s: Polygon, i: number, distance: number, outgoingDistance?: number): { shape: Polygon } | { error: string } {
  const n = s.points.length;
  // Outline settlement can snap points to the 1e-6 mm grid.
  const grid = 1e-6, tolerance = 2 * grid, minimum = ExtrudedProfileLimits.minimumLengthMM;
  if (!s.closed || s.pending || n < 3 || !Number.isInteger(i) || i < 0 || i >= n)
    return ERR_CLOSED_CORNER;
  const outgoingSetback = outgoingDistance === undefined ? distance : outgoingDistance;
  if (!Number.isFinite(distance) || distance <= tolerance || !Number.isFinite(outgoingSetback) || outgoingSetback <= tolerance)
    return ERR_CHAMFER_POSITIVE_DIST;
  const prev = (i - 1 + n) % n;
  if (s.bulges?.[prev] || s.bulges?.[i] || s.beziers?.[prev] || s.beziers?.[i])
    return ERR_CHAMFER_STRAIGHT_CORNER;
  const hv = hvOf(s);
  const orthogonal = perpendicularCarriers(s, prev, i, hv);
  if (outgoingDistance !== undefined && !orthogonal)
    return ERR_CHAMFER_TWO_PERP;
  const p = s.points[i], a = s.points[prev], b = s.points[(i + 1) % n];
  const u = unitFrom(p, a), v = unitFrom(p, b);
  if (!u || !v || Math.abs(turn(u.direction, v.direction)) <= 1e-6)
    return ERR_CHAMFER_NO_CORNER;
  if (Math.min(u.length - distance, v.length - outgoingSetback) < minimum)
    return outgoingDistance === undefined ? ERR_CHAMFER_SHORTER_BOTH : ERR_CHAMFER_SHORTER_EACH;

  const A: P2 = [p[0] + u.direction[0] * distance, p[1] + u.direction[1] * distance];
  const B: P2 = [p[0] + v.direction[0] * outgoingSetback, p[1] + v.direction[1] * outgoingSetback];
  const delta = (x: P2, y: P2) => Math.hypot(x[0] - y[0], x[1] - y[1]);
  if (delta(A, B) < minimum) return ERR_BEVEL_TOO_SHORT;

  const candidate = replaceCorner({ ...s, hv }, i, A, B, 0, true);
  const angleAtCorner = s.rules?.find(rule => rule.kind === 'angle' &&
    ((rule.a === prev && rule.b === i) || (rule.a === i && rule.b === prev)));
  const obliqueAngle = angleAtCorner?.kind === 'angle' && Number.isFinite(angleAtCorner.value)
    && angleAtCorner.value > 0 && angleAtCorner.value < 180 && Math.abs(angleAtCorner.value - 90) * Math.PI / 180 > 1e-6
    && Math.abs(edgeAngle(s.points, prev, i).degrees - angleAtCorner.value) * Math.PI / 180 <= 1e-6 ? angleAtCorner.value : undefined;
  if ((angleAtCorner && obliqueAngle === undefined) || s.tangents?.includes(i) || (s.rules?.length ?? 0) !== (candidate.rules?.length ?? 0) ||
    s.lengths?.[prev] !== undefined || s.lengths?.[i] !== undefined)
    return ERR_CHAMFER_REMOVE_CONSTRAINTS;
  if (orthogonal) {
    // Length and the incoming joint angle determine the two setbacks. The solver takes the turn sign from the outline.
    const equal = outgoingSetback === distance;
    candidate.lengths = { ...candidate.lengths, [i]: equal ? distance * Math.SQRT2 : Math.hypot(distance, outgoingSetback) };
    candidate.rules = [...(candidate.rules ?? []), {
      kind: 'angle', a: i === 0 ? n : prev, b: i,
      value: equal ? 135 : 180 - Math.atan2(outgoingSetback, distance) * 180 / Math.PI,
    }];
  } else if (obliqueAngle !== undefined) {
    // The carried angle holds the two lines. These two dimensions retain equal setbacks.
    candidate.lengths = { ...candidate.lengths, [i]: delta(A, B) };
    candidate.rules = [...(candidate.rules ?? []), { kind: 'angle', a: i === 0 ? n : prev, b: i, value: (180 + obliqueAngle) / 2 }];
  }
  const { shape, error } = settleShape(candidate, s);
  if (error || shape?.kind !== 'polygon') return error ? { error } : ERR_CHAMFER_NOT_SETTLED;
  if (shape.points.some((point, j) => delta(point, candidate.points[j]) > grid) ||
    Math.abs(delta(shape.points[i], p) - distance) > tolerance ||
    Math.abs(delta(shape.points[i + 1], p) - outgoingSetback) > tolerance ||
    shape.bulges?.some((bulge, j) => Math.abs(bulge - (candidate.bulges?.[j] ?? 0)) > 1e-9) ||
    shape.circles?.some((circle, j) => delta(circle.c, s.circles![j].c) > grid))
    return ERR_CHAMFER_MOVE_OTHER;

  const incoming = unitFrom(shape.points[(i - 1 + shape.points.length) % shape.points.length], shape.points[i]);
  const bevel = unitFrom(shape.points[i], shape.points[i + 1]);
  const outgoing = unitFrom(shape.points[i + 1], shape.points[(i + 2) % shape.points.length]);
  const orientation = Math.sign(-turn(u.direction, v.direction));
  if (!incoming || !bevel || !outgoing || orientation * turn(incoming.direction, bevel.direction) <= 1e-7 ||
    orientation * turn(bevel.direction, outgoing.direction) <= 1e-7)
    return ERR_CHAMFER_TWO_CORNERS;

  // Side tags are matched by six-decimal XY keys at sketch Finish.
  const unique = new Set(shape.points.map(point => point.map(value => value.toFixed(6)).join(',')));
  const movedCircle = shape.circles?.some((circle, j) => circleRelation(shape, circle) !== circleRelation(s, s.circles![j]));
  if (unique.size !== shape.points.length || sideMeetsOtherOutline(shape, i) || movedCircle)
    return ERR_BEVEL_TOUCH_OR_CIRCLE;
  try { buildProfileLoop(outlineSegments(shape.points, shape.bulges), { maximumSegments: 1024 }); }
  catch (cause) {
    if (!isExtrudedProfileError(cause)) throw cause;
    return { error: cause.message };
  }
  return { shape };
}

const turn = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];

function unitFrom(p: P2, q: P2): { length: number; direction: P2 } | null {
  const x = q[0] - p[0], y = q[1] - p[1], length = Math.hypot(x, y);
  return Number.isFinite(length) && length > 0 ? { length, direction: [x / length, y / length] } : null;
}

/** Copy the outline with one corner replaced by two ends and a new segment. */
function replaceCorner(s: Polygon, i: number, A: P2, B: P2, bulge: number, chamfer = false): Polygon {
  const n = s.points.length, prev = (i - 1 + n) % n, bulges = s.bulges ?? s.points.map(() => 0);
  const pt = (j: number) => j < i ? j : j === i ? -1 : j + 1, seg = (k: number) => k < i ? k : k + 1; // old → new numbering
  const points = [...s.points.slice(0, i), A, B, ...s.points.slice(i + 1)];
  const nb = [...bulges.slice(0, i), bulge, ...bulges.slice(i)];
  const out: Polygon = { ...s, points, bulges: nb };
  if (s.beziers) {
    const orig = Array.from({ length: n }, (_, k) => s.beziers?.[k] ?? null);
    const mapped = [...orig.slice(0, i), null, ...orig.slice(i)]
      .map(bz => (bz ? { cp1: [bz.cp1[0], bz.cp1[1]] as [number, number], cp2: [bz.cp2[0], bz.cp2[1]] as [number, number] } : null));
    if (mapped.some(Boolean)) out.beziers = mapped;
    else delete out.beziers;
  }
  delete out.fromRectangle;
  delete out.fromSpline; delete out.spline; delete out.fromEllipse; delete out.ellipse; // (A rounded corner makes a spline or ellipse an ordinary outline.)
  // (Ids, R10a: the edges either side keep theirs — the one leaving the corner now from B; the new segment's is given with the
  // sketch's others, unique in it: withIds.)
  if (s.ids?.length === s.points.length) out.ids = [...s.ids.slice(0, i), '', ...s.ids.slice(i)];
  const remap = <T,>(rec: Record<number, T> | undefined, drop: readonly number[]) => rec && Object.fromEntries(Object.entries(rec).filter(([k]) => !drop.includes(+k)).map(([k, v]) => [seg(+k), v]));
  out.lengths = remap(s.lengths, [prev, i]);
  out.radii = remap(s.radii, EMPTY_DROP);
  out.tangents = (s.tangents ?? []).filter(j => j !== i).map(pt);
  if (s.hv) out.hv = { h: s.hv.h.map(seg), v: s.hv.v.map(seg) };
  if (s.equalRadii) out.equalRadii = s.equalRadii.map(([x, y]) => [seg(x), seg(y)] as [number, number]);
  if (s.concentric) out.concentric = s.concentric.map(([x, y]) => [seg(x), seg(y)] as [number, number]);
  if (s.references?.length) out.references = s.references.map(r => ({ ...r }));
  if (s.rules) out.rules = s.rules.flatMap((rule): SketchRule[] => {
    switch (rule.kind) {
      case 'fix': case 'adia': return pt(rule.point) < 0 ? EMPTY_RULES : [{ ...rule, point: pt(rule.point) }];
      case 'distance': case 'dx': case 'dy': return pt(rule.a) < 0 || pt(rule.b) < 0 ? EMPTY_RULES : [{ ...rule, a: pt(rule.a), b: pt(rule.b) }];
      case 'coincident': return pt(rule.point) < 0 ? EMPTY_RULES : [{ ...rule, point: pt(rule.point), arc: seg(rule.arc) }];
      case 'equal': {
        const trimsA = rule.a === prev || rule.a === i, trimsB = rule.b === prev || rule.b === i;
        return (trimsA || trimsB) && !(chamfer && trimsA && trimsB) ? EMPTY_RULES : [{ ...rule, a: seg(rule.a), b: seg(rule.b) }];
      }
      // Point to circle centre; edge to circle centre (the edge's direction is kept); circle to circle.
      case 'cdist': case 'cdx': case 'cdy': case 'pcdx': case 'pcdy': return pt(rule.a) < 0 ? EMPTY_RULES : [{ ...rule, a: pt(rule.a) }];
      case 'cedge': case 'cgap': return [{ ...rule, edge: seg(rule.edge) }];
      case 'ccdist': case 'ccdx': case 'ccdy': case 'cconc': case 'cctan': return [rule];
      case 'carcconc': case 'actan': return [{ ...rule, arc: seg(rule.arc) }];
      case 'ctan': return [prev, i].includes(rule.edge) ? EMPTY_RULES : [{ ...rule, edge: seg(rule.edge) }];
      case 'symmetric': return pt(rule.a) < 0 || pt(rule.b) < 0 || (!chamfer && [prev, i].includes(rule.line)) ? EMPTY_RULES : [{ ...rule, a: pt(rule.a), b: pt(rule.b), line: seg(rule.line) }];
      case 'csym': return !chamfer && [prev, i].includes(rule.line) ? EMPTY_RULES : [{ ...rule, line: seg(rule.line) }];
      case 'angle': {
        // These carriers shared the removed corner. Once separated by a new edge, the same
        // physical included angle is stored between drawn directions (terms.edgeAngle).
        const separated = (rule.a === prev && rule.b === i) || (rule.a === i && rule.b === prev);
        return [{ ...rule, a: seg(rule.a), b: seg(rule.b), value: separated ? 180 - rule.value : rule.value }];
      }
      default: return [{ ...rule, a: seg(rule.a), b: seg(rule.b) }];
    }
  });
  return out;
}
