// Explicit constraints and dimensions on a closed outline: what the selection allows, applying one,
// listing and removing them, committing a dimension value. Every addition is solved first: a conflict
// or a constraint the others already imply (it would over-define the sketch) is refused with a reason,
// so the shape on screen always satisfies exactly what the list shows.
import type { SketchShape } from './types';
import { arcOf, canBeTangent, inferredHV, samePair, solveOutline, type ArcPair, type ConstraintResidualSummary, type OutlineConstraints, type P2, type SolveReport, type SolveResult } from './profile';
import { cubicBezierArcLength, wellFormedBezierSegment } from './bezier';
import { edgeAngle, type SketchRule } from './terms';
import { circleRelation } from './loops';
import { fixedTriangleLengthSeed } from './fixedTriangleLength';
import { isPinnedLineArcRadiusEdit, matchesPinnedRound, planPinnedLineArcRadiusEdit } from './internal/pinnedLineArcRound';
import { endpointPerpendicular } from './endpointPerpendicular';
import { EDGE_CIRCLE_GAP_MIN_MM, edgeCircleGapEndpoints, edgeCircleGapGeometry, edgeCircleGapProblem, type EdgeCircleGapEndpoints, type EdgeCircleGapGeometry } from './edgeCircleGap';
import {
  AXIS_DIAMETER_MIN_MM, axisDiameterEndpoints, axisDiameterGeometry, axisDiameterKey, axisDiameterProblem, parseAxisDiameterKey,
  type AxisDiameterEndpoints, type AxisDiameterGeometry, type ParsedAxisDiameterKey,
} from './axisDiameter';
import {
  derivedPatternCircles, findDerivedPatternCircle, linearPatternsProblem, nextPatternId, parsePatternCopyKey,
  patternCopyDimensionKeys, patternCopySideId, patternOffset, patternParamProblem, patternReferencingRuleIndices,
  patternsWithoutCircle, SKETCH_PATTERN_MAX_COUNT, SKETCH_PATTERN_MIN_COUNT, SKETCH_PATTERN_MIN_SPACING,
  type DerivedPatternCircle, type ParsedPatternCopyKey, type SketchLinearPattern, type SketchPatternAxis,
} from './linearPattern';
import {
  autoScaleSketchByRatio, findSingleFirstDrivingDimension, hasDrivingDimensionalConstraint, sketchScaleAnchor,
} from './autoScale';
export { hasDrivingDimensionalConstraint, sketchScaleAnchor };
export {
  edgeCircleGapEndpoints, edgeCircleGapGeometry, type EdgeCircleGapEndpoints, type EdgeCircleGapGeometry,
  AXIS_DIAMETER_MIN_MM, axisDiameterEndpoints, axisDiameterGeometry, axisDiameterKey, parseAxisDiameterKey,
  type AxisDiameterEndpoints, type AxisDiameterGeometry, type ParsedAxisDiameterKey,
  derivedPatternCircles, findDerivedPatternCircle, linearPatternsProblem, nextPatternId, parsePatternCopyKey,
  patternCopyDimensionKeys, patternCopySideId, patternOffset, patternParamProblem, patternReferencingRuleIndices,
  patternsWithoutCircle, SKETCH_PATTERN_MAX_COUNT, SKETCH_PATTERN_MIN_COUNT, SKETCH_PATTERN_MIN_SPACING,
  type DerivedPatternCircle, type ParsedPatternCopyKey, type SketchLinearPattern, type SketchPatternAxis,
};

export type Polygon = Extract<SketchShape, { kind: 'polygon' }>;
/**
 * A picked outline point, segment (line or arc), circle by index, or derived linear pattern copy
 * (`kind: 'pattern-circle'`, `pattern`: stable pattern ID, `i`: 1-based ordinal).
 */
export interface SketchPick { kind: 'point' | 'edge' | 'circle' | 'pattern-circle'; i: number; done?: true; pattern?: string }
export type ConstraintKind = 'horizontal' | 'vertical' | 'parallel' | 'perpendicular' | 'equal' | 'fix' | 'coincident' | 'tangent' | 'symmetric';

export const isSettled = (s: SketchShape | null | undefined): s is Polygon => s?.kind === 'polygon' && s.closed && !s.pending;
export const samePick = (a: SketchPick, b: SketchPick) => a.kind === b.kind && a.i === b.i && !a.done === !b.done && (a.pattern ?? '') === (b.pattern ?? '');
const isFiniteBulge = (b: number | undefined): boolean => b === undefined || Number.isFinite(b);
const isArc = (s: Polygon, i: number) => {
  if (s.beziers?.[i]) return false;
  const b = s.bulges?.[i];
  return b !== undefined && Number.isFinite(b) && b !== 0;
};
const isBezier = (s: Polygon, i: number) => !!s.beziers?.[i];
const isLine = (s: Polygon, i: number) =>
  i >= 0 && i < s.points.length && !isBezier(s, i) && isFiniteBulge(s.bulges?.[i]) && !isArc(s, i);
const edgeName = (s: Polygon, i: number) => `${isBezier(s, i) ? 'curve' : isArc(s, i) ? 'arc' : 'edge'} ${i + 1}`;
const list = (names: string[]) => names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
const round = (v: number) => Math.round(v * 1e4) / 1e4;

/** Horizontal / vertical edges: kept on the outline once it is closed, else as drawn. */
export const hvOf = (s: Polygon) => s.hv ?? inferredHV(s.points as P2[], s.bulges, s.beziers);

export const constraintsOf = (s: Polygon): OutlineConstraints => ({
  lengths: s.lengths, radii: s.radii, tangents: s.tangents, equalRadii: s.equalRadii, concentric: s.concentric, hv: hvOf(s), rules: s.rules,
  circles: s.circles?.map(c => c.c), circleRadii: s.circles?.map(c => c.r), patterns: s.patterns,
});

const solved = new WeakMap<Polygon, SolveResult>();
const fixedTriangleSources = new WeakMap<Polygon, Polygon>();

/** Reuse an exact recovery only for the same source and accepted shape. */
export function isVerifiedFixedTriangleEdit(shape: Polygon, source: SketchShape | null): boolean {
  return source !== null && fixedTriangleSources.get(shape) === source;
}
/** The outline solved with all its constraints (cached per shape object). */
export function solveShape(s: Polygon): SolveResult {
  let r = solved.get(s);
  if (!r) { r = solveOutline(s.points as P2[], constraintsOf(s), s.bulges); solved.set(s, r); }
  return r;
}
/** Redundant scalar constraints: those the others already imply. */
export const redundancy = (r: SolveResult) => r.ok ? Math.max(0, r.rows - r.rank) : 0;

export type EditRefusalClassification = 'redundant' | 'inconsistent' | 'unsolved' | 'invalid';
export type EditResult =
  | { ok: true; shape: Polygon; report: SolveReport }
  | { ok: false; reason: string; classification?: EditRefusalClassification; solverReport?: SolveReport };
/**
 * Solves a candidate outline. Refused: constraints that cannot hold together, and an edit that makes
 * more constraints redundant than `prev` had (`what` names the addition in the reason).
 */
export function checkEdit(candidate: Polygon, prev: Polygon | null, what = 'That'): EditResult {
  const round = prev && planPinnedLineArcRadiusEdit(candidate, prev);
  if (!round) return checkedEdit(candidate, prev, what, solveShape(candidate));
  if ('error' in round) return { ok: false, reason: `${what}: ${round.error}`, classification: 'invalid' };
  const seeded = { ...candidate, points: round.plan.points, bulges: round.plan.bulges };
  const edit = checkedEdit(seeded, prev, what, solveShape(seeded));
  if (edit.ok && !matchesPinnedRound(edit.shape, round.plan)) {
    return { ok: false, reason: `${what}: The settled round would change the source circle or lose tangency.`, classification: 'inconsistent' };
  }
  return edit;
}

function checkedEdit(candidate: Polygon, prev: Polygon | null, what: string, r: SolveResult): EditResult {
  if (!r.ok) {
    return {
      ok: false,
      reason: `${what}: ${r.reason}`,
      classification: r.conflict ? 'inconsistent' : (r.classification ?? 'unsolved'),
    };
  }
  if (prev && !r.recoveredFixedTriangle && redundancy(r) > redundancy(solveShape(prev))) {
    return {
      ok: false,
      reason: `${what} is already implied by the other constraints — adding it would over-define the sketch`,
      classification: 'redundant',
      solverReport: r,
    };
  }
  const shape: Polygon = { ...candidate, points: r.points, bulges: r.bulges, ...(candidate.circles ? { circles: candidate.circles.map((c, j) => ({ ...c, c: r.circles[j] ?? c.c })) } : {}) };
  // An attached circle is a hole (inside) or a boss (outside): an edit must not push it across the edge or off the outline.
  if (prev) for (const [j, c] of (shape.circles ?? []).entries()) {
    const before = prev.circles?.[j]; if (!before) continue;
    const was = circleRelation(prev, before), now = circleRelation(shape, c);
    if (now === 'crossing' && was !== 'crossing') return { ok: false, reason: `${what} would put circle ${j + 1} across the edge of the outline`, classification: 'inconsistent' };
    if (was === 'inside' && now === 'outside') return { ok: false, reason: `${what} would move circle ${j + 1} off the outline`, classification: 'inconsistent' };
  }
  for (const rule of shape.rules ?? []) {
    if (rule.kind === 'cgap') {
      const problem = edgeCircleGapProblem(shape, rule);
      if (problem) return { ok: false, reason: `${what}: ${problem}`, classification: 'invalid' };
    } else if (rule.kind === 'adia') {
      const problem = axisDiameterProblem(shape, rule);
      if (problem) return { ok: false, reason: `${what}: ${problem}`, classification: 'invalid' };
    }
  }
  const patProblem = linearPatternsProblem(shape);
  if (patProblem) return { ok: false, reason: `${what}: ${patProblem}`, classification: 'invalid' };
  solved.set(shape, r);
  return { ok: true, shape, report: r };
}

function split(s: Polygon, picks: readonly SketchPick[]) {
  const points = picks.filter(p => p.kind === 'point').map(p => p.i), edges = picks.filter(p => p.kind === 'edge').map(p => p.i);
  return { points, edges, lines: edges.filter(i => isLine(s, i)), arcs: edges.filter(i => isArc(s, i)), circles: picks.filter(p => p.kind === 'circle' && !p.done).map(p => p.i) };
}
const hasRule = (s: Polygon, test: (r: SketchRule) => boolean) => (s.rules ?? []).some(test);
const pairRule = (kind: SketchRule['kind'], a: number, b: number) => (r: SketchRule) =>
  r.kind === kind && 'b' in r && ((r.a === a && r.b === b) || (r.a === b && r.b === a));

const tangentSelectionHint = 'Select two adjacent segments with an arc, a straight edge or arc and a circle, or two circles';
const ERR_ALREADY_EQUAL: EditResult = { ok: false, reason: 'Already equal' };
const ERR_TANGENT_HINT: EditResult = { ok: false, reason: tangentSelectionHint };
const ERR_DIM_POSITIVE: EditResult = { ok: false, reason: 'A dimension must be greater than 0', classification: 'invalid' };
const ERR_PATTERN_MISSING: EditResult = { ok: false, reason: 'Pattern copy no longer exists on this outline', classification: 'invalid' };
const ERR_AXIS_DIAM_MIN: EditResult = { ok: false, reason: 'An axis diameter must be at least 0.002 mm', classification: 'invalid' };
const ERR_GAP_POSITIVE: EditResult = { ok: false, reason: 'A circumference gap must be greater than 0', classification: 'invalid' };
const ERR_GAP_TARGET: EditResult = { ok: false, reason: 'Measure a circumference gap from a horizontal or vertical edge whose perpendicular foot lies strictly inside the edge, to a circle clear of the edge', classification: 'invalid' };
const ERR_CIRCLE_EDGE_TARGET: EditResult = { ok: false, reason: 'Measure a circle from a horizontal or vertical edge (or from a point)', classification: 'invalid' };
const ERR_UNKNOWN_DIM: EditResult = { ok: false, reason: 'Unknown dimension', classification: 'invalid' };
const ERR_ANGLE_RANGE: EditResult = { ok: false, reason: 'An angle must be between 0° and 180° (use Parallel for 0° or 180°)', classification: 'invalid' };

function selectedTangentJoint(s: Polygon, picks: readonly SketchPick[]): number | null {
  const n = s.points.length;
  if (!isSettled(s) || n < 3 || picks.length !== 2
    || !picks.every(p => p.kind === 'edge' && !p.done && Number.isInteger(p.i) && p.i >= 0 && p.i < n)) return null;
  const [a, b] = picks.map(p => p.i);
  if (!isArc(s, a) && !isArc(s, b)) return null;
  const joint = (a + 1) % n === b ? b : (b + 1) % n === a ? a : null;
  return joint !== null && canBeTangent(s.points, s.bulges, joint) ? joint : null;
}

// Admit the entire selection before reading point coordinates or authoring constraints. The solver
// filters out-of-range H/V rows, so it cannot detect a stale pick after authoring.
function outlineConstraintPickProblem(s: Polygon, picks: readonly SketchPick[]): string | null {
  for (const { kind, i, done } of picks) {
    if (kind !== 'point' && kind !== 'edge') continue;
    const limit = s.points.length - (kind === 'edge' && !s.closed ? 1 : 0);
    if (done || !Number.isSafeInteger(i) || i < 0 || i >= limit) {
      return `The selected ${kind} does not belong to the current outline. Select it again.`;
    }
  }
  return null;
}

const blockedOptions = (why: string): Record<ConstraintKind, string> => ({
  horizontal: why, vertical: why, parallel: why, perpendicular: why, equal: why, fix: why, coincident: why, tangent: why, symmetric: why,
});

/** Why each constraint cannot apply to the selection (null: it can). */
export function constraintOptions(s: Polygon, picks: readonly SketchPick[]): Record<ConstraintKind, string | null> {
  const invalid = outlineConstraintPickProblem(s, picks);
  if (invalid) return blockedOptions(invalid);
  if (picks.some(p => p.kind === 'pattern-circle')) {
    return blockedOptions('A linear pattern copy is derived from its seed: select it with an outline point to add a Horizontal or Vertical driving dimension');
  }
  if (picks.some(p => p.kind === 'circle')) {
    const why = 'A circle takes dimensions: its diameter, or its centre from an outline point (Dimension)';
    // Concentric (two circles, or an arc and a circle), tangent (line/arc + circle, or two circles), symmetric (two circles across a line).
    const { points, edges, lines, arcs, circles } = split(s, picks), loose = picks.some(p => p.kind === 'circle' && p.done);
    const coincident = loose ? 'Circles drawn on their own move freely: attach them to the outline (draw them inside it) to constrain them'
      : circles.length === 2 && !points.length && !edges.length ? (hasRule(s, r => r.kind === 'cconc' && ((r.a === circles[0] && r.b === circles[1]) || (r.a === circles[1] && r.b === circles[0]))) ? 'Already concentric' : null)
        : circles.length === 1 && edges.length === 1 && arcs.length === 1 && !points.length ? (hasRule(s, r => r.kind === 'carcconc' && r.arc === arcs[0] && r.circle === circles[0]) ? 'Already concentric' : null)
          : 'Select two circles, or an arc and a circle (same centre)';
    const tangent = loose ? 'Circles drawn on their own move freely: attach them to the outline to constrain them'
      : circles.length === 1 && edges.length === 1 && lines.length === 1 && !points.length ? (hasRule(s, r => r.kind === 'ctan' && r.edge === lines[0] && r.circle === circles[0]) ? 'Already tangent' : null)
        : circles.length === 1 && edges.length === 1 && arcs.length === 1 && !points.length ? (hasRule(s, r => r.kind === 'actan' && r.arc === arcs[0] && r.circle === circles[0]) ? 'Already tangent' : null)
          : circles.length === 2 && !edges.length && !points.length ? (hasRule(s, r => r.kind === 'cctan' && ((r.a === circles[0] && r.b === circles[1]) || (r.a === circles[1] && r.b === circles[0]))) ? 'Already tangent' : null)
            : 'Select a straight edge and a circle, an arc and a circle, or two circles';
    const symmetric = loose ? 'Circles drawn on their own move freely: attach them to the outline to constrain them'
      : circles.length === 2 && edges.length === 1 && lines.length === 1 && !points.length ? (hasRule(s, r => r.kind === 'csym' && r.line === lines[0] && ((r.a === circles[0] && r.b === circles[1]) || (r.a === circles[1] && r.b === circles[0]))) ? 'Already symmetric' : null)
        : why;
    return { horizontal: why, vertical: why, parallel: why, perpendicular: why, equal: why, fix: why, coincident, tangent, symmetric };
  }
  const { points, edges, lines, arcs } = split(s, picks), hv = hvOf(s);
  const tangentJoint = selectedTangentJoint(s, picks);
  const onlyLines = (min: number, max = Infinity) => points.length === 0 && arcs.length === 0 && lines.length === edges.length && lines.length >= min && lines.length <= max;
  const axis = (key: 'h' | 'v', name: string) => !onlyLines(1) ? 'Select one or more straight edges'
    : lines.every(i => hv[key].includes(i)) ? `Already ${name}` : null;
  const pair = (kind: 'parallel' | 'perpendicular') => !onlyLines(2, 2) ? 'Select two straight edges'
    : hasRule(s, pairRule(kind, lines[0], lines[1])) ? `Already ${kind}` : null;
  const endpoint = isSettled(s) && picks.length === 2 && picks.every(p => p.kind === 'edge' && !p.done)
    && lines.length === 1 && arcs.length === 1
    && endpointPerpendicular(s.points, s.bulges ?? [], edges[0], edges[1]);
  const fixable = points.filter(i => i !== 0 && !hasRule(s, r => r.kind === 'fix' && r.point === i));
  const coincident = points.length === 1 && edges.length === 1 && arcs.length === 1 ? (pointOnArcEnd(s, points[0], arcs[0]) ?? (hasRule(s, r => r.kind === 'coincident' && r.point === points[0] && r.arc === arcs[0]) ? 'Already coincident' : null))
    : points.length === 0 && edges.length === 2 && arcs.length === 2 ? ((s.concentric ?? []).some(p => samePair(p, pairOf(arcs[0], arcs[1]))) ? 'Already concentric' : null)
      : 'Select a point and an arc (point on its centre), or two arcs (same centre)';
  return {
    horizontal: axis('h', 'horizontal'), vertical: axis('v', 'vertical'),
    parallel: pair('parallel'), perpendicular: endpoint
      ? hasRule(s, pairRule('perpendicular', edges[0], edges[1])) ? 'Already perpendicular' : null : pair('perpendicular'),
    equal: points.length || edges.length < 2 || (lines.length !== edges.length && arcs.length !== edges.length) ? 'Select two or more lines (same length) or arcs (same radius)' : null,
    fix: !points.length || edges.length ? 'Select one or more points' : !fixable.length ? (points.includes(0) && points.length === 1 ? 'Point 1 is the sketch anchor: it is already fixed' : 'Already fixed') : null,
    coincident, tangent: tangentJoint === null ? tangentSelectionHint : s.tangents?.includes(tangentJoint) ? 'Already tangent' : null,
    symmetric: points.length !== 2 || edges.length !== 1 || lines.length !== 1 ? 'Select two points and a straight edge (the line they mirror across)'
      : [lines[0], (lines[0] + 1) % s.points.length].some(i => points.includes(i)) ? 'The points must not be the edge’s own ends'
        : hasRule(s, r => r.kind === 'symmetric' && r.line === lines[0] && ((r.a === points[0] && r.b === points[1]) || (r.a === points[1] && r.b === points[0]))) ? 'Already symmetric' : null,
  };
}
const pairOf = (a: number, b: number): ArcPair => a < b ? [a, b] : [b, a];
function pointOnArcEnd(s: Polygon, point: number, arc: number): string | null {
  const n = s.points.length;
  return point === arc || point === (arc + 1) % n ? `Point ${point + 1} is an end of arc ${arc + 1}: it cannot sit on its centre` : null;
}

/** The selection's dimension: an edge's length, an arc's radius, or the distance between two points (null: none). */
export function dimensionKey(s: Polygon, picks: readonly SketchPick[]): string | null {
  const patCopies = picks.filter(p => p.kind === 'pattern-circle');
  if (patCopies.length) {
    if (patCopies.length === 1 && picks.length === 2) {
      const pt = picks.find(p => p.kind === 'point');
      const pc = patCopies[0];
      if (pt && pc.pattern && findDerivedPatternCircle(s, pc.pattern, pc.i)) {
        return patternCopyDimensionKeys(pt.i, pc.pattern, pc.i).dx;
      }
    }
    return null;
  }
  const { points, edges, circles } = split(s, picks);
  if (circles.length === 1 && !edges.length && points.length <= 1) return points.length ? `cdist${points[0]}_${circles[0]}` : `cdia${circles[0]}`;
  if (circles.length === 1 && edges.length === 1 && !points.length) return edgeCircleKey(s, edges[0], circles[0]);
  if (circles.length === 2 && !edges.length && !points.length) return circlePairKeys(circles[0], circles[1]).dist;
  if (circles.length) return null;
  if (edges.length === 1 && !points.length) {
    const e = edges[0];
    if (isArc(s, e)) return 'rad' + e;
    if (isLine(s, e) || isBezier(s, e)) return 'len' + e;
    return null;
  }
  if (points.length === 2 && !edges.length) return distanceKey(s, points[0], points[1]);
  if (edges.length === 2 && !points.length && edges.every(i => isLine(s, i))) return angleKey(edges[0], edges[1]);
  return null;
}
/** The straight, horizontal and vertical dimension keys between two points (dist / dx / dy <lo>_<hi>). */
export function pointDimensionKeys(a: number, b: number): { dist: string; dx: string; dy: string } {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return { dist: `dist${lo}_${hi}`, dx: `dx${lo}_${hi}`, dy: `dy${lo}_${hi}` };
}
/** Two straight edges' angle dimension key (ang<lo>_<hi>). */
export const angleKey = (a: number, b: number) => `ang${Math.min(a, b)}_${Math.max(a, b)}`;
type PointDim = 'dist' | 'dx' | 'dy';
const ruleKind = { dist: 'distance', dx: 'dx', dy: 'dy' } as const;
const pointDimName = { dist: 'Distance', dx: 'Horizontal distance', dy: 'Vertical distance' } as const;
/** Two points' dimension key: the edge between them when they are its ends, else a point distance. */
export function distanceKey(s: Polygon, a: number, b: number): string {
  const n = s.points.length, [lo, hi] = a < b ? [a, b] : [b, a];
  const edge = hi === lo + 1 ? lo : lo === 0 && hi === n - 1 ? hi : -1;
  return edge >= 0 && isLine(s, edge) ? 'len' + edge : `dist${lo}_${hi}`;
}

/** Applies one constraint to the selection: the solved outline, or why it is refused. */
export function applyConstraint(s: Polygon, picks: readonly SketchPick[], kind: ConstraintKind): EditResult {
  const why = constraintOptions(s, picks)[kind];
  if (why) return outlineConstraintPickProblem(s, picks) ? { ok: false, reason: why, classification: 'invalid' } : { ok: false, reason: why };
  const { points, lines, arcs, circles } = split(s, picks), hv = hvOf(s), rules = s.rules ?? [];
  if (circles.length) {
    if (kind === 'tangent') {
      if (circles.length === 2) return checkEdit({ ...s, hv, rules: [...rules, { kind: 'cctan', a: Math.min(circles[0], circles[1]), b: Math.max(circles[0], circles[1]) }] }, s, `Circle ${circles[0] + 1} tangent to circle ${circles[1] + 1}`);
      if (arcs.length === 1) return checkEdit({ ...s, hv, rules: [...rules, { kind: 'actan', arc: arcs[0], circle: circles[0] }] }, s, `Arc ${arcs[0] + 1} tangent to circle ${circles[0] + 1}`);
      return checkEdit({ ...s, hv, rules: [...rules, { kind: 'ctan', edge: lines[0], circle: circles[0] }] }, s, `Edge ${lines[0] + 1} tangent to circle ${circles[0] + 1}`);
    }
    if (kind === 'symmetric') {
      return checkEdit({ ...s, hv, rules: [...rules, { kind: 'csym', a: Math.min(circles[0], circles[1]), b: Math.max(circles[0], circles[1]), line: lines[0] }] }, s, `Circle ${circles[0] + 1} and circle ${circles[1] + 1} symmetric about ${edgeName(s, lines[0])}`);
    }
    if (arcs.length === 1) return checkEdit({ ...s, hv, rules: [...rules, { kind: 'carcconc', arc: arcs[0], circle: circles[0] }] }, s, `Concentric arc ${arcs[0] + 1} and circle ${circles[0] + 1}`);
    return checkEdit({ ...s, hv, rules: [...rules, { kind: 'cconc', a: Math.min(circles[0], circles[1]), b: Math.max(circles[0], circles[1]) }] }, s, `Concentric circle ${circles[0] + 1} and circle ${circles[1] + 1}`);
  }
  switch (kind) {
    case 'horizontal': case 'vertical': {
      const key = kind === 'horizontal' ? 'h' : 'v', other = kind === 'horizontal' ? 'v' : 'h';
      const clash = lines.filter(i => hv[other].includes(i));
      if (clash.length) return { ok: false, reason: `${list(clash.map(i => edgeName(s, i)))} ${clash.length > 1 ? 'are' : 'is'} ${other === 'h' ? 'horizontal' : 'vertical'}: remove that constraint first`, classification: 'inconsistent' };
      const add = lines.filter(i => !hv[key].includes(i));
      const next = { ...hv, [key]: [...hv[key], ...add].sort((x, y) => x - y) };
      return checkEdit({ ...s, hv: next }, s, `${kind === 'horizontal' ? 'Horizontal' : 'Vertical'} ${list(add.map(i => edgeName(s, i)))}`);
    }
    case 'perpendicular':
      // Save line then arc regardless of the user's pick order.
      if (lines.length === 1 && arcs.length === 1) return checkEdit({ ...s, hv, rules: [...rules,
        { kind, a: lines[0], b: arcs[0], at: 'shared-endpoint' }] }, s, `Perpendicular ${edgeName(s, lines[0])} and ${edgeName(s, arcs[0])}`);
      // Two straight edges retain their original unmarked rule and solve.
      return checkEdit({ ...s, hv, rules: [...rules, { kind, a: lines[0], b: lines[1] }] }, s,
        `Perpendicular ${edgeName(s, lines[0])} and ${edgeName(s, lines[1])}`);
    case 'parallel':
      return checkEdit({ ...s, hv, rules: [...rules, { kind, a: lines[0], b: lines[1] }] }, s,
        `Parallel ${edgeName(s, lines[0])} and ${edgeName(s, lines[1])}`);
    case 'equal': {
      if (arcs.length) {
        const pairs = arcs.slice(1).map(b => pairOf(arcs[0], b)).filter(p => !(s.equalRadii ?? []).some(q => samePair(p, q)));
        if (!pairs.length) return ERR_ALREADY_EQUAL;
        return checkEdit({ ...s, hv, equalRadii: [...(s.equalRadii ?? []), ...pairs] }, s, `Equal radius ${list(arcs.map(i => edgeName(s, i)))}`);
      }
      const added = lines.slice(1).filter(b => !hasRule(s, pairRule('equal', lines[0], b))).map((b): SketchRule => ({ kind: 'equal', a: lines[0], b }));
      if (!added.length) return ERR_ALREADY_EQUAL;
      return checkEdit({ ...s, hv, rules: [...rules, ...added] }, s, `Equal length ${list(lines.map(i => edgeName(s, i)))}`);
    }
    case 'symmetric':
      return checkEdit({ ...s, hv, rules: [...rules, { kind: 'symmetric', a: points[0], b: points[1], line: lines[0] }] }, s, `Point ${points[0] + 1} and point ${points[1] + 1} symmetric about ${edgeName(s, lines[0])}`);
    case 'fix': {
      const add = points.filter(i => i !== 0 && !hasRule(s, r => r.kind === 'fix' && r.point === i));
      return checkEdit({ ...s, hv, rules: [...rules, ...add.map((i): SketchRule => ({ kind: 'fix', point: i, at: [...s.points[i]] as P2 }))] }, s,
        `Fix ${list(add.map(i => `point ${i + 1}`))}`);
    }
    case 'tangent': {
      const joint = selectedTangentJoint(s, picks);
      if (joint === null) return ERR_TANGENT_HINT;
      const tangents = [...(s.tangents ?? []), joint].sort((a, b) => a - b);
      return checkEdit({ ...s, hv, tangents }, s, `Tangent at point ${joint + 1}`);
    }
    case 'coincident':
      if (arcs.length === 2) return checkEdit({ ...s, hv, concentric: [...(s.concentric ?? []), pairOf(arcs[0], arcs[1])] }, s, `Concentric ${edgeName(s, arcs[0])} and ${edgeName(s, arcs[1])}`);
      return checkEdit({ ...s, hv, rules: [...rules, { kind: 'coincident', point: points[0], arc: arcs[0] }] }, s, `Point ${points[0] + 1} on the centre of arc ${arcs[0] + 1}`);
  }
}

/** A dimension's current value in the drawing (len<i>, rad<i>, dist / dx / dy <a>_<b>). */
export function dimensionValue(s: Polygon, key: string): number | null {
  const finiteOrNull = (v: number): number | null => (Number.isFinite(v) ? v : null);
  const pk = parsePatternCopyKey(key);
  if (pk) {
    const a = s.points[pk.a], dc = findDerivedPatternCircle(s, pk.pattern, pk.ordinal);
    if (!a || !dc) return null;
    const axis = pk.kind === 'pcdx' ? 0 : 1;
    return finiteOrNull(Math.abs(dc.c[axis] - a[axis]));
  }
  const ad = parseAxisDiameterKey(key);
  if (ad) {
    const v = axisDiameterGeometry(s, ad.point, ad.axis)?.diameter;
    return v !== undefined && Number.isFinite(v) ? v : null;
  }
  const l = parseLinkKey(key);
  if (l) {
    if (l.kind === 'cedge') { const c = s.circles?.[l.j], p = s.points[l.edge]; if (!c || !p || !edgeCircleKey(s, l.edge, l.j)) return null; const m = edgeAxis(s, l.edge); return finiteOrNull(Math.abs(c.c[m] - p[m])); }
    if (l.kind === 'cgap') {
      const v = edgeCircleGapGeometry(s, l.edge, l.j)?.gap;
      return v !== undefined && Number.isFinite(v) ? v : null;
    }
    const a = s.circles?.[l.a]?.c, b = s.circles?.[l.b]?.c; if (!a || !b || l.a === l.b) return null;
    return finiteOrNull(l.kind === 'ccdist' ? Math.hypot(b[0] - a[0], b[1] - a[1]) : Math.abs(b[l.kind === 'ccdx' ? 0 : 1] - a[l.kind === 'ccdx' ? 0 : 1]));
  }
  const c = parseCircleKey(key);
  if (c) {
    const circle = s.circles?.[c.j]; if (!circle) return null;
    if (c.kind === 'cdia') return finiteOrNull(circle.r * 2);
    const a = s.points[c.a]; if (!a) return null;
    return finiteOrNull(c.kind === 'cdist' ? Math.hypot(circle.c[0] - a[0], circle.c[1] - a[1]) : Math.abs(circle.c[c.kind === 'cdx' ? 0 : 1] - a[c.kind === 'cdx' ? 0 : 1]));
  }
  const d = parseKey(key), n = s.points.length; if (!d) return null;
  if (d.kind === 'ang') return isLine(s, d.a) && isLine(s, d.b) && d.a !== d.b ? finiteOrNull(edgeAngle(s.points as P2[], d.a, d.b).degrees) : null;
  if ('a' in d) {
    const a = s.points[d.a], b = s.points[d.b]; if (!a || !b) return null;
    return finiteOrNull(d.kind === 'dist' ? Math.hypot(b[0] - a[0], b[1] - a[1]) : Math.abs(b[d.kind === 'dx' ? 0 : 1] - a[d.kind === 'dx' ? 0 : 1]));
  }
  const a = s.points[d.i] as P2 | undefined, b = s.points[(d.i + 1) % n] as P2 | undefined;
  if (!a || !b || !Number.isFinite(a[0]) || !Number.isFinite(a[1]) || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) return null;
  const bez = s.beziers?.[d.i];
  if (bez) {
    if (!wellFormedBezierSegment(bez) || d.kind === 'rad') return null;
    return finiteOrNull(cubicBezierArcLength(a, bez.cp1, bez.cp2, b));
  }
  const bulge = s.bulges?.[d.i] ?? 0;
  if (!Number.isFinite(bulge) || (d.kind === 'rad') !== (bulge !== 0)) return null;
  if (!bulge) return finiteOrNull(Math.hypot(b[0] - a[0], b[1] - a[1]));
  try {
    return finiteOrNull(arcOf(a, b, bulge).radius);
  } catch {
    return null;
  }
}
/** The authored value of a driving dimension, independent of the solved geometry. */
export function drivingDimensionValue(s: Polygon, key: string): number | undefined {
  const authored = (matches: (r: SketchRule) => boolean) => {
    const rule = s.rules?.find(matches);
    return rule && 'value' in rule ? rule.value : undefined;
  };
  const pk = parsePatternCopyKey(key);
  if (pk) return authored(r => r.kind === pk.kind && r.a === pk.a && r.pattern === pk.pattern && r.ordinal === pk.ordinal);
  const ad = parseAxisDiameterKey(key);
  if (ad) return authored(r => r.kind === 'adia' && r.point === ad.point && r.axis === ad.axis);
  const l = parseLinkKey(key);
  if (l) {
    if (l.kind === 'cedge') return authored(r => r.kind === 'cedge' && r.edge === l.edge && r.circle === l.j);
    if (l.kind === 'cgap') return authored(r => r.kind === 'cgap' && r.edge === l.edge && r.circle === l.j);
    return authored(r => r.kind === l.kind && r.a === l.a && r.b === l.b);
  }
  const c = parseCircleKey(key);
  if (c) {
    if (c.kind === 'cdia') return undefined;
    return authored(r => r.kind === c.kind && r.a === c.a && r.circle === c.j);
  }
  const d = parseKey(key);
  if (!d) return undefined;
  if (d.kind === 'ang') return authored(r => r.kind === 'angle' && r.a === d.a && r.b === d.b);
  if ('a' in d) {
    const kind = ruleKind[d.kind];
    return authored(r => r.kind === kind && 'b' in r && r.a === d.a && r.b === d.b);
  }
  return (d.kind === 'rad' ? s.radii : s.lengths)?.[d.i];
}

/** Whether a dimension is driving (locked). */
export const isDriving = (s: Polygon, key: string): boolean => drivingDimensionValue(s, key) !== undefined;
type LinkDim =
  | { kind: 'cedge'; edge: number; j: number }
  | { kind: 'cgap'; edge: number; j: number }
  | { kind: 'ccdist' | 'ccdx' | 'ccdy'; a: number; b: number };
/** Edge-to-circle (cedge<edge>_<circle>, cgap<edge>_<circle>) and circle-to-circle (ccdist / ccdx / ccdy <lo>_<hi>) dimension keys. */
function parseLinkKey(key: string): LinkDim | null {
  const e = /^(cedge|cgap)(\d+)_(\d+)$/.exec(key);
  if (e) return e[1] === 'cgap'
    ? { kind: 'cgap', edge: Number(e[2]), j: Number(e[3]) }
    : { kind: 'cedge', edge: Number(e[2]), j: Number(e[3]) };
  const c = /^(ccdist|ccdx|ccdy)(\d+)_(\d+)$/.exec(key); return c ? { kind: c[1] as 'ccdist' | 'ccdx' | 'ccdy', a: Number(c[2]), b: Number(c[3]) } : null;
}
/** The straight, horizontal and vertical dimension keys between the outline's circles a and b. */
export const circlePairKeys = (a: number, b: number) => { const [lo, hi] = a < b ? [a, b] : [b, a]; return { dist: `ccdist${lo}_${hi}`, dx: `ccdx${lo}_${hi}`, dy: `ccdy${lo}_${hi}` }; };
/** An edge's distance key to circle j, when the edge is kept horizontal or vertical (null otherwise). */
export function edgeCircleKey(s: Polygon, edge: number, j: number): string | null {
  const hv = hvOf(s); return isLine(s, edge) && (hv.h.includes(edge) || hv.v.includes(edge)) ? `cedge${edge}_${j}` : null;
}
/** An edge's circumference gap key to circle j, when the edge is H/V straight, the perpendicular foot lies strictly inside it, and the circle clears the edge (null otherwise). */
export function edgeCircleGapKey(s: Polygon, edge: number, j: number): string | null {
  return edgeCircleGapGeometry(s, edge, j) ? `cgap${edge}_${j}` : null;
}
const edgeAxis = (s: Polygon, edge: number): 0 | 1 => hvOf(s).h.includes(edge) ? 1 : 0;
const pairName = { ccdist: 'Distance', ccdx: 'Horizontal distance', ccdy: 'Vertical distance' } as const;
type CircleDim = { kind: 'cdist' | 'cdx' | 'cdy'; a: number; j: number } | { kind: 'cdia'; j: number };
/** Circle dimension keys: cdist / cdx / cdy <point>_<circle>, cdia<circle>. */
function parseCircleKey(key: string): CircleDim | null {
  const d = /^(cdist|cdx|cdy)(\d+)_(\d+)$/.exec(key); if (d) return { kind: d[1] as 'cdist' | 'cdx' | 'cdy', a: Number(d[2]), j: Number(d[3]) };
  const r = /^cdia(\d+)$/.exec(key); return r ? { kind: 'cdia', j: Number(r[1]) } : null;
}
/** The straight, horizontal and vertical dimension keys from point `a` to the outline's circle `j`. */
export const circleDimensionKeys = (a: number, j: number) => ({ dist: `cdist${a}_${j}`, dx: `cdx${a}_${j}`, dy: `cdy${a}_${j}` });
const circleDimName = { cdist: 'Distance', cdx: 'Horizontal distance', cdy: 'Vertical distance' } as const;
function parseKey(key: string): { kind: 'len' | 'rad'; i: number } | { kind: PointDim | 'ang'; a: number; b: number } | null {
  const g = /^ang(\d+)_(\d+)$/.exec(key); if (g) return { kind: 'ang', a: Number(g[1]), b: Number(g[2]) };
  const m = /^(len|rad)(\d+)$/.exec(key); if (m) return { kind: m[1] as 'len' | 'rad', i: Number(m[2]) };
  const d = /^(dist|dx|dy)(\d+)_(\d+)$/.exec(key); return d ? { kind: d[1] as PointDim, a: Number(d[2]), b: Number(d[3]) } : null;
}
export function dimensionLabel(s: Polygon, key: string): string {
  const pk = parsePatternCopyKey(key);
  if (pk) return `${pk.kind === 'pcdx' ? 'Horizontal' : 'Vertical'} distance point ${pk.a + 1} – pattern ${pk.pattern} copy #${pk.ordinal}`;
  const ad = parseAxisDiameterKey(key);
  if (ad) return `Diameter of point ${ad.point + 1} about ${ad.axis.toUpperCase()} axis`;
  const l = parseLinkKey(key);
  if (l) return l.kind === 'cedge' ? `Distance edge ${l.edge + 1} – circle ${l.j + 1}` : l.kind === 'cgap' ? `Gap edge ${l.edge + 1} – circle ${l.j + 1}` : `${pairName[l.kind]} circle ${l.a + 1} – circle ${l.b + 1}`;
  const c = parseCircleKey(key);
  if (c) return c.kind === 'cdia' ? `Diameter of circle ${c.j + 1}` : `${circleDimName[c.kind]} point ${c.a + 1} – circle ${c.j + 1}`;
  const d = parseKey(key); if (!d) return key;
  if (d.kind === 'ang') return `Angle edge ${d.a + 1} – edge ${d.b + 1}`;
  return 'a' in d ? `${pointDimName[d.kind]} point ${d.a + 1} – point ${d.b + 1}` : d.kind === 'rad' ? `Radius of arc ${d.i + 1}` : `Length of edge ${d.i + 1}`;
}

export interface CommitDimensionOptions {
  /** Proportionally scale an unconstrained sketch around its anchor on the first driving dimension. Default `true`. */
  autoScale?: boolean;
}

/** Sets a driving dimension to `value` mm (adding it if new): the solved outline, or why it is refused. */
export function commitDimension(s: Polygon, key: string, value: number, options?: CommitDimensionOptions): EditResult {
  return editDimension(s, key, value, false, options);
}

/** The inline editor can recover a verified existing fixed-vertex triangle's third edge. */
export function commitInlineDimension(s: Polygon, key: string, value: number, options?: CommitDimensionOptions): EditResult {
  return editDimension(s, key, value, true, options);
}

/** Replace a matching rule in place so existing `rule:<k>` constraint IDs never shift on edit. */
function upsertRule(rules: readonly SketchRule[] | undefined, match: (r: SketchRule) => boolean, next: SketchRule): SketchRule[] {
  const current = rules ?? [];
  const idx = current.findIndex(match);
  if (idx < 0) return [...current, next];
  return current.map((r, i) => (i === idx ? next : r)).filter((r, i) => i === idx || !match(r));
}

function maybeScaleFirstDimension(s: Polygon, key: string, value: number, autoScale: boolean): Polygon {
  if (!autoScale || hasDrivingDimensionalConstraint(s)) return s;
  const d = parseKey(key);
  if (!d || d.kind === 'ang') return s;
  if ('i' in d && !s.closed && d.i >= s.points.length - 1) return s;
  if (d.kind === 'rad' && isPinnedLineArcRadiusEdit({ ...s, radii: { ...(s.radii ?? {}), [d.i]: value } }, s)) {
    return s;
  }
  return autoScaleSketchByRatio(s, dimensionValue(s, key), value);
}

/** Applies proportional first-dimension auto-scaling to a pending constraint addition before settling. */
export function autoScalePendingFirstDimension(prev: SketchShape | null, next: SketchShape): SketchShape {
  if (!prev || prev.kind !== 'polygon' || next.kind !== 'polygon') return next;
  const first = findSingleFirstDrivingDimension(prev, next);
  if (!first) return next;
  const scaled = maybeScaleFirstDimension(prev, first.key, first.value, true);
  if (scaled === prev) return next;
  return {
    ...next,
    points: scaled.points,
    ...(scaled.circles !== undefined ? { circles: scaled.circles } : {}),
    ...(scaled.patterns !== undefined ? { patterns: scaled.patterns } : {}),
    ...(scaled.spline !== undefined ? { spline: scaled.spline } : {}),
    ...(scaled.ellipse !== undefined ? { ellipse: scaled.ellipse } : {}),
  };
}

function editDimension(
  originalS: Polygon,
  key: string,
  value: number,
  recoverTriangle: boolean,
  options?: CommitDimensionOptions,
): EditResult {
  const s = maybeScaleFirstDimension(originalS, key, value, options?.autoScale !== false);
  const pk = parsePatternCopyKey(key);
  if (pk) {
    if (!Number.isFinite(value) || value < 0.001) return ERR_DIM_POSITIVE;
    const a = s.points[pk.a], dc = findDerivedPatternCircle(s, pk.pattern, pk.ordinal);
    if (!a || !dc) return ERR_PATTERN_MISSING;
    const axis: 0 | 1 = pk.kind === 'pcdx' ? 0 : 1;
    const what = `${dimensionLabel(s, key)} = ${round(value)}`, base = { ...s, hv: hvOf(s) };
    const match = (r: SketchRule) => r.kind === pk.kind && r.a === pk.a && r.pattern === pk.pattern && r.ordinal === pk.ordinal;
    const existing = (s.rules ?? []).find(match);
    const side: -1 | 1 = existing && (existing.kind === 'pcdx' || existing.kind === 'pcdy')
      ? existing.side
      : dc.c[axis] >= a[axis] ? 1 : -1;
    const rules = upsertRule(s.rules, match, { kind: pk.kind, a: pk.a, pattern: pk.pattern, ordinal: pk.ordinal, side, value });
    return checkEdit({ ...base, rules }, originalS, what);
  }
  const ad = parseAxisDiameterKey(key);
  if (ad) {
    if (!Number.isFinite(value) || value < AXIS_DIAMETER_MIN_MM) return ERR_AXIS_DIAM_MIN;
    const geom = axisDiameterGeometry(s, ad.point, ad.axis);
    if (!geom) return { ok: false, reason: `Point ${ad.point + 1} lies on the ${ad.axis.toUpperCase()} revolution axis — select a point off the axis`, classification: 'invalid' };
    const what = `${dimensionLabel(s, key)} = Ø${round(value)}`, base = { ...s, hv: hvOf(s) };
    const match = (r: SketchRule) => r.kind === 'adia' && r.point === ad.point && r.axis === ad.axis;
    const existing = (s.rules ?? []).find(match);
    const side = existing && existing.kind === 'adia' ? existing.side : geom.side;
    const rules = upsertRule(s.rules, match, { kind: 'adia', point: ad.point, axis: ad.axis, side, value });
    return checkEdit({ ...base, rules }, originalS, what);
  }
  const l = parseLinkKey(key);
  if (l) {
    if (l.kind === 'cgap') {
      if (!Number.isFinite(value) || value < EDGE_CIRCLE_GAP_MIN_MM) return ERR_GAP_POSITIVE;
      const geom = edgeCircleGapGeometry(s, l.edge, l.j);
      if (!geom) return ERR_GAP_TARGET;
      if ((s.rules ?? []).some(r => r.kind === 'cedge' && r.edge === l.edge && r.circle === l.j)) {
        return { ok: false, reason: `Edge ${l.edge + 1} – circle ${l.j + 1} already has a centre distance constraint — remove it before adding a circumference gap`, classification: 'inconsistent' };
      }
      const what = `${dimensionLabel(s, key)} = ${round(value)}`, base = { ...s, hv: hvOf(s) };
      const match = (r: SketchRule) => r.kind === 'cgap' && r.edge === l.edge && r.circle === l.j;
      const existing = (s.rules ?? []).find(match);
      const side = existing && existing.kind === 'cgap' ? existing.side : geom.side;
      const rules = upsertRule(s.rules, match, { kind: 'cgap', edge: l.edge, circle: l.j, axis: geom.axis, side, value });
      return checkEdit({ ...base, rules }, originalS, what);
    }
    if (dimensionValue(s, key) === null) return l.kind === 'cedge' ? ERR_CIRCLE_EDGE_TARGET : ERR_UNKNOWN_DIM;
    if (!Number.isFinite(value) || value < 0.001) return ERR_DIM_POSITIVE;
    const what = `${dimensionLabel(s, key)} = ${round(value)}`, base = { ...s, hv: hvOf(s) };
    if (l.kind === 'cedge') {
      if ((s.rules ?? []).some(r => r.kind === 'cgap' && r.edge === l.edge && r.circle === l.j)) {
        return { ok: false, reason: `Edge ${l.edge + 1} – circle ${l.j + 1} already has a circumference gap constraint — remove it before adding a centre distance`, classification: 'inconsistent' };
      }
      const rules = upsertRule(s.rules, r => r.kind === 'cedge' && r.edge === l.edge && r.circle === l.j, { kind: 'cedge', edge: l.edge, circle: l.j, axis: edgeAxis(s, l.edge), value });
      return checkEdit({ ...base, rules }, originalS, what);
    }
    const rules = upsertRule(s.rules, r => r.kind === l.kind && r.a === l.a && r.b === l.b, { kind: l.kind, a: l.a, b: l.b, value });
    return checkEdit({ ...base, rules }, originalS, what);
  }
  const c = parseCircleKey(key);
  if (c) {
    if (!s.circles?.[c.j] || (c.kind !== 'cdia' && !s.points[c.a])) return ERR_UNKNOWN_DIM;
    if (!Number.isFinite(value) || value < 0.001) return ERR_DIM_POSITIVE;
    const what = `${dimensionLabel(s, key)} = ${round(value)}`, base = { ...s, hv: hvOf(s) };
    if (c.kind === 'cdia') return checkEdit({ ...base, circles: s.circles.map((x, j) => j === c.j ? { ...x, r: value / 2 } : x) }, originalS, what);
    const rules = upsertRule(s.rules, r => r.kind === c.kind && r.a === c.a && r.circle === c.j, { kind: c.kind, a: c.a, circle: c.j, value });
    return checkEdit({ ...base, rules }, originalS, what);
  }
  const d = parseKey(key); if (!d) return ERR_UNKNOWN_DIM;
  if (d.kind === 'ang') {
    if (!isLine(s, d.a) || !isLine(s, d.b) || d.a === d.b) return ERR_UNKNOWN_DIM;
    if (!Number.isFinite(value) || value <= 0 || value >= 180) return ERR_ANGLE_RANGE;
    const rules = upsertRule(s.rules, r => r.kind === 'angle' && r.a === d.a && r.b === d.b, { kind: 'angle', a: d.a, b: d.b, value });
    return checkEdit({ ...s, hv: hvOf(s), rules }, originalS, `${dimensionLabel(s, key)} = ${round(value)}°`);
  }
  if (!Number.isFinite(value) || value < 0.001) return ERR_DIM_POSITIVE;
  if ('a' in d && (!s.points[d.a] || !s.points[d.b] || d.a === d.b)) return ERR_UNKNOWN_DIM;
  if ('i' in d && (d.i >= s.points.length || (d.kind === 'rad') !== isArc(s, d.i))) return ERR_UNKNOWN_DIM;
  const what = `${dimensionLabel(s, key)} = ${round(value)}`, base = { ...s, hv: hvOf(s) };
  if ('a' in d) {
    const kind = ruleKind[d.kind];
    const rules = upsertRule(s.rules, r => r.kind === kind && 'b' in r && r.a === d.a && r.b === d.b, { kind, a: d.a, b: d.b, value });
    return checkEdit({ ...base, rules }, originalS, what);
  }
  const field = d.kind === 'rad' ? 'radii' : 'lengths';
  const candidate = { ...base, [field]: { ...(s[field] ?? {}), [d.i]: value } };
  if (recoverTriangle && key === 'len2') {
    const report = solveOutline(candidate.points, constraintsOf(candidate), candidate.bulges, () => fixedTriangleLengthSeed(originalS, value));
    const edit = checkedEdit(candidate, originalS, what, report);
    if (edit.ok && edit.report.recoveredFixedTriangle) fixedTriangleSources.set(edit.shape, originalS);
    return edit;
  }
  return checkEdit(candidate, originalS, what);
}

export interface ConstraintEntry { id: string; label: string; detail: string; removable: boolean; involves: SketchPick[] }
const E = (i: number): SketchPick => ({ kind: 'edge', i }), P = (i: number): SketchPick => ({ kind: 'point', i }), C = (i: number): SketchPick => ({ kind: 'circle', i });

/** Every constraint of a closed outline, in a stable order, with what each one involves. */
export function constraintEntries(s: Polygon): ConstraintEntry[] {
  const out: ConstraintEntry[] = [], add = (id: string, label: string, detail: string, involves: SketchPick[], removable = true) => out.push({ id, label, detail, removable, involves });
  add('anchor', 'Anchor', 'point 1', [P(0)], false);
  const hv = hvOf(s);
  for (const i of hv.h) add('h:' + i, 'Horizontal', `edge ${i + 1}`, [E(i)]);
  for (const i of hv.v) add('v:' + i, 'Vertical', `edge ${i + 1}`, [E(i)]);
  for (const [i, l] of Object.entries(s.lengths ?? {})) add('len:' + i, 'Length', `edge ${Number(i) + 1} = ${round(l)}`, [E(Number(i))]);
  for (const [i, r] of Object.entries(s.radii ?? {})) add('rad:' + i, 'Radius', `arc ${Number(i) + 1} = R${round(r)}`, [E(Number(i))]);
  for (const j of s.tangents ?? []) add('tan:' + j, 'Tangent', `point ${j + 1}`, [P(j)]);
  for (const [a, b] of s.equalRadii ?? []) add(`eqr:${a}_${b}`, 'Equal radius', `arc ${a + 1} = arc ${b + 1}`, [E(a), E(b)]);
  for (const [a, b] of s.concentric ?? []) add(`con:${a}_${b}`, 'Concentric', `arc ${a + 1} · arc ${b + 1}`, [E(a), E(b)]);
  (s.rules ?? []).forEach((r, k) => {
    const id = 'rule:' + k;
    if (r.kind === 'parallel') add(id, 'Parallel', `edge ${r.a + 1} ∥ edge ${r.b + 1}`, [E(r.a), E(r.b)]);
    else if (r.kind === 'perpendicular') add(id, 'Perpendicular', r.at === 'shared-endpoint'
      ? `${edgeName(s, r.a)} ⊥ ${edgeName(s, r.b)} at shared endpoint` : `edge ${r.a + 1} ⊥ edge ${r.b + 1}`, [E(r.a), E(r.b)]);
    else if (r.kind === 'equal') add(id, 'Equal length', `edge ${r.a + 1} = edge ${r.b + 1}`, [E(r.a), E(r.b)]);
    else if (r.kind === 'fix') add(id, 'Fixed', `point ${r.point + 1}`, [P(r.point)]);
    else if (r.kind === 'coincident') add(id, 'Coincident', `point ${r.point + 1} · arc ${r.arc + 1} centre`, [P(r.point), E(r.arc)]);
    else if (r.kind === 'cedge') add(id, 'Distance', `edge ${r.edge + 1} – circle ${r.circle + 1} = ${round(r.value)}`, [E(r.edge), C(r.circle)]);
    else if (r.kind === 'cgap') add(id, 'Gap', `edge ${r.edge + 1} – circle ${r.circle + 1} = ${round(r.value)}`, [E(r.edge), C(r.circle)]);
    else if (r.kind === 'ccdist' || r.kind === 'ccdx' || r.kind === 'ccdy') add(id, pairName[r.kind], `circle ${r.a + 1} – circle ${r.b + 1} = ${round(r.value)}`, [C(r.a), C(r.b)]);
    else if (r.kind === 'cdist' || r.kind === 'cdx' || r.kind === 'cdy') add(id, circleDimName[r.kind], `point ${r.a + 1} – circle ${r.circle + 1} = ${round(r.value)}`, [P(r.a), C(r.circle)]);
    else if (r.kind === 'ctan') add(id, 'Tangent', `edge ${r.edge + 1} · circle ${r.circle + 1}`, [E(r.edge), C(r.circle)]);
    else if (r.kind === 'actan') add(id, 'Tangent', `arc ${r.arc + 1} · circle ${r.circle + 1}`, [E(r.arc), C(r.circle)]);
    else if (r.kind === 'cctan') add(id, 'Tangent', `circle ${r.a + 1} · circle ${r.b + 1}`, [C(r.a), C(r.b)]);
    else if (r.kind === 'symmetric') add(id, 'Symmetric', `point ${r.a + 1} · point ${r.b + 1} about edge ${r.line + 1}`, [P(r.a), P(r.b), E(r.line)]);
    else if (r.kind === 'csym') add(id, 'Symmetric', `circle ${r.a + 1} · circle ${r.b + 1} about edge ${r.line + 1}`, [C(r.a), C(r.b), E(r.line)]);
    else if (r.kind === 'cconc') add(id, 'Concentric', `circle ${r.a + 1} · circle ${r.b + 1}`, [C(r.a), C(r.b)]);
    else if (r.kind === 'carcconc') add(id, 'Concentric', `arc ${r.arc + 1} · circle ${r.circle + 1}`, [E(r.arc), C(r.circle)]);
    else if (r.kind === 'angle') add(id, 'Angle', `edge ${r.a + 1} ∠ edge ${r.b + 1} = ${round(r.value)}°`, [E(r.a), E(r.b)]);
    else if (r.kind === 'adia') add(id, 'Axis diameter', `point ${r.point + 1} about ${r.axis.toUpperCase()} = Ø${round(r.value)}`, [P(r.point)]);
    else if (r.kind === 'pcdx' || r.kind === 'pcdy') add(
      id,
      r.kind === 'pcdx' ? 'Horizontal distance' : 'Vertical distance',
      `point ${r.a + 1} – pattern ${r.pattern} copy #${r.ordinal} = ${round(r.value)}`,
      [P(r.a), { kind: 'pattern-circle', pattern: r.pattern, i: r.ordinal }],
    );
    else if (r.kind === 'distance' || r.kind === 'dx' || r.kind === 'dy') add(id, pointDimName[r.kind === 'distance' ? 'dist' : r.kind], `point ${r.a + 1} – point ${r.b + 1} = ${round(r.value)}`, [P(r.a), P(r.b)]);
  });
  s.bulges?.forEach((b, i) => { if (b) add('arc:' + i, 'Arc', `edge ${i + 1} ${b > 0 ? 'ccw' : 'cw'}`, [E(i)], false); });
  return out;
}

/** The outline without one constraint (removing never conflicts: the drawing already satisfies the rest). */
export function removeConstraint(s: Polygon, id: string): Polygon {
  const [kind, arg = ''] = id.split(':'), i = Number(arg), hv = hvOf(s);
  const without = <T extends Record<number, number>>(rec: T | undefined) => { const next = { ...(rec ?? {}) } as Record<number, number>; delete next[i]; return next; };
  const dropDimExpr = (key: string | null) => {
    if (!key || !s.expressions || !Object.hasOwn(s.expressions, key)) return s.expressions;
    const next = { ...s.expressions };
    delete next[key];
    return Object.keys(next).length ? next : undefined;
  };
  const dimKey = constraintDimensionKey(s, id);
  const nextExprs = dropDimExpr(dimKey);
  const pair = arg.split('_').map(Number) as ArcPair;
  let next: Polygon;
  switch (kind) {
    case 'h': next = { ...s, hv: { ...hv, h: hv.h.filter(x => x !== i) } }; break;
    case 'v': next = { ...s, hv: { ...hv, v: hv.v.filter(x => x !== i) } }; break;
    case 'len': next = { ...s, hv, lengths: without(s.lengths) }; break;
    case 'rad': next = { ...s, hv, radii: without(s.radii) }; break;
    case 'tan': next = { ...s, hv, tangents: (s.tangents ?? []).filter(x => x !== i) }; break;
    case 'eqr': next = { ...s, hv, equalRadii: (s.equalRadii ?? []).filter(p => !samePair(p, pair)) }; break;
    case 'con': next = { ...s, hv, concentric: (s.concentric ?? []).filter(p => !samePair(p, pair)) }; break;
    case 'rule': next = { ...s, hv, rules: (s.rules ?? []).filter((_, k) => k !== i) }; break;
    default: return s;
  }
  if (nextExprs) next.expressions = nextExprs;
  else if ('expressions' in next) delete next.expressions;
  return next;
}

/** Maps an exact constraint ID (from `constraintEntries`) to its editable driving dimension key, or null for geometric constraints. */
export function constraintDimensionKey(s: Polygon, id: string): string | null {
  const [kind, arg = ''] = id.split(':');
  if (!/^(0|[1-9][0-9]*)$/.test(arg)) return null;
  const i = Number(arg);
  if (kind === 'len') return s.lengths && Object.hasOwn(s.lengths, i) && isLine(s, i) ? 'len' + i : null;
  if (kind === 'rad') return s.radii && Object.hasOwn(s.radii, i) && isArc(s, i) ? 'rad' + i : null;
  if (kind !== 'rule') return null;
  const r = s.rules?.[i];
  if (!r) return null;
  switch (r.kind) {
    case 'distance': return pointDimensionKeys(r.a, r.b).dist;
    case 'dx': return pointDimensionKeys(r.a, r.b).dx;
    case 'dy': return pointDimensionKeys(r.a, r.b).dy;
    case 'angle': return angleKey(r.a, r.b);
    case 'cdist': return circleDimensionKeys(r.a, r.circle).dist;
    case 'cdx': return circleDimensionKeys(r.a, r.circle).dx;
    case 'cdy': return circleDimensionKeys(r.a, r.circle).dy;
    case 'cedge': return edgeCircleKey(s, r.edge, r.circle);
    case 'cgap': return edgeCircleGapKey(s, r.edge, r.circle);
    case 'ccdist': return circlePairKeys(r.a, r.b).dist;
    case 'ccdx': return circlePairKeys(r.a, r.b).dx;
    case 'ccdy': return circlePairKeys(r.a, r.b).dy;
    case 'adia': return axisDiameterKey(r.point, r.axis);
    case 'pcdx': return patternCopyDimensionKeys(r.a, r.pattern, r.ordinal).dx;
    case 'pcdy': return patternCopyDimensionKeys(r.a, r.pattern, r.ordinal).dy;
    default: return null;
  }
}

/** Edits a single driving-dimension constraint by its exact constraint ID, preserving its ID in place. */
export function editConstraintById(s: Polygon, id: string, value: number): EditResult {
  const key = constraintDimensionKey(s, id);
  if (!key) return { ok: false, reason: `Constraint "${id}" is not an editable driving dimension`, classification: 'invalid' };
  return commitDimension(s, key, value);
}

/** Resolves the solver residual summary for an exact constraint entry ID from a solved report. */
export function constraintSolverResidual(report: SolveReport, id: string): ConstraintResidualSummary | null {
  const byConstraint = report.diagnostics?.residualsByConstraint;
  if (!byConstraint) return null;
  if (id === 'anchor') return byConstraint['anchor'] ?? null;
  const [kind, arg = ''] = id.split(':');
  const direct = (solverId: string) => byConstraint[solverId] ?? null;
  switch (kind) {
    case 'h': return direct('h' + arg);
    case 'v': return direct('v' + arg);
    case 'len': return direct('l' + arg);
    case 'rad': return direct('r' + arg);
    case 'tan': return direct('t' + arg);
    case 'eqr': return direct('q' + arg);
    case 'con': return direct('o' + arg);
    case 'arc': return direct('e' + arg);
    case 'rule': {
      if (!/^(0|[1-9][0-9]*)$/.test(arg)) return null;
      const prefix = 'u' + arg;
      let worst: ConstraintResidualSummary | null = null;
      for (const [key, summary] of Object.entries(byConstraint)) {
        if (key !== prefix && !(key.startsWith(prefix) && !/[0-9]/.test(key[prefix.length] ?? ''))) continue;
        if (!worst || summary.maxAbs > worst.maxAbs) worst = summary;
      }
      return worst;
    }
    default: return null;
  }
}

/** One rule's circle indices as [field, index] pairs (every kind that names an outline circle by index). */
const CIRCLE_FIELDS: Partial<Record<SketchRule['kind'], readonly string[]>> = { cdist: ['circle'], cdx: ['circle'], cdy: ['circle'], cedge: ['circle'], cgap: ['circle'], ctan: ['circle'], actan: ['circle'], carcconc: ['circle'], ccdist: ['a', 'b'], ccdx: ['a', 'b'], ccdy: ['a', 'b'], cconc: ['a', 'b'], cctan: ['a', 'b'], csym: ['a', 'b'] };
const renumberCircle = (r: SketchRule, fields: readonly string[]): SketchRule => {
  const out: Record<string, unknown> = { ...r };
  for (const f of fields) { out[f] = (out[f] as number) - 1; }
  return out as unknown as SketchRule;
};
/** An outline's rules once its circle `j` is removed: rules naming circle `j` go, higher circle indices step down by one. */
export function rulesWithoutCircle(rules: readonly SketchRule[], j: number): SketchRule[] {
  const out: SketchRule[] = [];
  for (const r of rules) {
    const fields = CIRCLE_FIELDS[r.kind];
    if (!fields) { out.push(r); continue; }
    const rec = r as unknown as Record<string, number>;
    if (fields.some(f => rec[f] === j)) continue;
    out.push(renumberCircle(r, fields.filter(f => rec[f] > j)));
  }
  return out;
}

export interface LinearPatternInput {
  seedCircle: number;
  axis: SketchPatternAxis;
  sign: -1 | 1;
  spacing: number;
  count: number;
}

export interface LinearPatternPatch {
  axis?: SketchPatternAxis;
  sign?: -1 | 1;
  spacing?: number;
  count?: number;
}

export interface PatternEditOptions {
  dropReferencedConstraints?: boolean;
}

export type PatternEditResult =
  | { ok: true; shape: Polygon; report: SolveReport; patternId: string; removedRuleIndices: number[] }
  | { ok: false; reason: string; blockingRuleIndices?: number[] };

/** Adds one derived 1D linear pattern from an attached seed circle, validating containment and non-overlap. */
export function addLinearPattern(s: Polygon, input: LinearPatternInput): PatternEditResult {
  const { id, seq } = nextPatternId(s);
  const pattern: SketchLinearPattern = {
    id,
    seedCircle: input.seedCircle,
    axis: input.axis,
    sign: input.sign,
    spacing: input.spacing,
    count: input.count,
  };
  const paramErr = patternParamProblem(pattern, s.circles?.length ?? 0);
  if (paramErr) return { ok: false, reason: paramErr };
  if ((s.patterns ?? []).some(p => p.seedCircle === input.seedCircle)) {
    return { ok: false, reason: `Circle ${input.seedCircle + 1} already belongs to a linear pattern` };
  }
  const candidate: Polygon = {
    ...s,
    hv: hvOf(s),
    patterns: [...(s.patterns ?? []), pattern],
    patternSeq: seq,
  };
  const edit = checkEdit(candidate, s, `Linear pattern ${id}`);
  if (!edit.ok) return edit;
  return { ok: true, shape: edit.shape, report: edit.report, patternId: id, removedRuleIndices: [] };
}

/**
 * Updates a linear pattern's count, spacing, or direction.
 * Reducing `count` while a removed copy is referenced by a constraint is explicitly refused unless
 * `options.dropReferencedConstraints` is true (which removes those constraints in the same atomic transaction).
 */
export function updateLinearPattern(
  s: Polygon,
  patternId: string,
  patch: LinearPatternPatch,
  options?: PatternEditOptions,
): PatternEditResult {
  const idx = (s.patterns ?? []).findIndex(p => p.id === patternId);
  if (idx < 0) return { ok: false, reason: `Pattern "${patternId}" does not exist` };
  const current = s.patterns![idx];
  const next: SketchLinearPattern = {
    ...current,
    ...(patch.axis !== undefined ? { axis: patch.axis } : {}),
    ...(patch.sign !== undefined ? { sign: patch.sign } : {}),
    ...(patch.spacing !== undefined ? { spacing: patch.spacing } : {}),
    ...(patch.count !== undefined ? { count: patch.count } : {}),
  };
  const paramErr = patternParamProblem(next, s.circles?.length ?? 0);
  if (paramErr) return { ok: false, reason: paramErr };
  const blocking = patternReferencingRuleIndices(s.rules, patternId, next.count);
  if (blocking.length && !options?.dropReferencedConstraints) {
    const names = blocking.map(i => {
      const r = s.rules![i];
      return r.kind === 'pcdx' || r.kind === 'pcdy' ? `copy #${r.ordinal} (${r.kind === 'pcdx' ? 'Horizontal' : 'Vertical'} = ${round(r.value)})` : `rule ${i + 1}`;
    });
    return {
      ok: false,
      reason: `Cannot reduce pattern ${patternId} count to ${next.count}: referenced by ${list(names)}. Remove the referencing constraint(s) first or confirm removal together.`,
      blockingRuleIndices: blocking,
    };
  }
  const removeSet = new Set(blocking);
  const rules = (s.rules ?? []).filter((_, i) => !removeSet.has(i));
  const patterns = s.patterns!.map((p, i) => (i === idx ? next : p));
  const candidate: Polygon = {
    ...s,
    hv: hvOf(s),
    patterns,
    ...(rules.length ? { rules } : { rules: [] }),
  };
  const edit = checkEdit(candidate, s, `Update pattern ${patternId}`);
  if (!edit.ok) return edit;
  return { ok: true, shape: edit.shape, report: edit.report, patternId, removedRuleIndices: blocking };
}

/**
 * Removes a linear pattern (preserving `patternSeq` so its ID is never reused by a later pattern).
 * Refused if any constraint references a copy of the pattern unless `options.dropReferencedConstraints` is true.
 */
export function removeLinearPattern(
  s: Polygon,
  patternId: string,
  options?: PatternEditOptions,
): PatternEditResult {
  const exists = (s.patterns ?? []).some(p => p.id === patternId);
  if (!exists) return { ok: false, reason: `Pattern "${patternId}" does not exist` };
  const blocking = patternReferencingRuleIndices(s.rules, patternId, 1);
  if (blocking.length && !options?.dropReferencedConstraints) {
    const names = blocking.map(i => {
      const r = s.rules![i];
      return r.kind === 'pcdx' || r.kind === 'pcdy' ? `copy #${r.ordinal} (${r.kind === 'pcdx' ? 'Horizontal' : 'Vertical'} = ${round(r.value)})` : `rule ${i + 1}`;
    });
    return {
      ok: false,
      reason: `Cannot remove pattern ${patternId}: referenced by ${list(names)}. Remove the referencing constraint(s) first or confirm removal together.`,
      blockingRuleIndices: blocking,
    };
  }
  const removeSet = new Set(blocking);
  const rules = (s.rules ?? []).filter((_, i) => !removeSet.has(i));
  const patterns = (s.patterns ?? []).filter(p => p.id !== patternId);
  const seq = Math.max(s.patternSeq ?? 0, ...(s.patterns ?? []).map(p => {
    const m = /^sp(\d+)$/.exec(p.id);
    return m ? Number(m[1]) : 0;
  }));
  const candidate: Polygon = {
    ...s,
    hv: hvOf(s),
    patterns,
    patternSeq: seq,
    rules,
  };
  const edit = checkEdit(candidate, s, `Remove pattern ${patternId}`);
  if (!edit.ok) return edit;
  return { ok: true, shape: edit.shape, report: edit.report, patternId, removedRuleIndices: blocking };
}

