// A sketch's closed shapes as one profile: each shape a closed loop; loops inside another are holes, the
// rest are separate regions of material (the first drawn is the main profile).
import type { SketchShape } from './types';
import { dimFromExpression, isDimExpr, isDimLinear, type Dim, type LoopSegment as DocSegment, type RegionLengths, type SketchNode, type SketchOutline } from '../doc/types';
import { arcOf, openOutlineSegments, outlineSegments, sampleOutline, sampleSlot, slotSegments, type P2 } from './profile';
import { segmentDistance as segDist, insideRing as inside } from '../engine/geom2';
import { sideTagsFor, withIds } from './entityIds';
import { splineMatches } from './spline';
import { ellipseMatches } from './ellipse';
import { bezierCurve, bezierPoint, bezierSamples, cubicBezierToNurbsSegment, wellFormedBezier, wellFormedBezierSegment } from './bezier';
import type { SketchBezierSegment } from './types';
import { xyPlane, type SketchPlane } from './plane';
import {
  equationCurveError,
  equationCurveProfileToLoopSegments,
  equationCurveSamples,
  evaluateEquationCurveShape,
  resolveEquationCurveInput,
  wellFormedEquationCurve,
} from './equationCurve';
import { matchesRegionLengths } from './internal/regionLengths';
import { matchesHoleOutline } from './internal/holeOutline';
import { derivedPatternCircles, linearPatternsProblem } from './linearPattern';
import { profileOfRegions } from './autoRegions';
export { extractPlanarLoops3D, type ExtractedPlanarLoop3D, type ExtractPlanarLoops3DInput, type ExtractPlanarLoops3DOptions, type MixedSketch2DSource } from './planarLoops3d';

export function isConvex(points: [number, number][]) {
  let sign = 0; const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n], c = points[(i + 2) % n];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (cr !== 0) { if (sign === 0) sign = Math.sign(cr); else if (Math.sign(cr) !== sign) return false; }
  }
  return true;
}

/** The sketch node of a closed shape (null while it is open or degenerate). */
function scaleDimExpr(expr: string, factor: number, neg = false): Dim {
  const base = dimFromExpression(expr);
  if (isDimLinear(base)) {
    const scale = neg ? -factor : factor;
    return scale === 1 ? base : { parameter: base.parameter, scale };
  }
  if (!isDimExpr(base)) return base;
  const inner = base.expr;
  if (neg && factor === 0.5) return { expr: `-(${inner}) * 0.5` };
  if (factor === 0.5) return { expr: `(${inner}) * 0.5` };
  if (neg) return { expr: `-(${inner})` };
  return base;
}

function isFinitePt2(p: readonly number[] | undefined): p is [number, number] {
  return Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

export function shapeNode(s: SketchShape, parameters: Readonly<Record<string, number>> = {}): SketchNode | null {
  if (s.kind === 'rectangle') {
    if (!isFinitePt2(s.a) || !isFinitePt2(s.b)) return null;
    if (Math.abs(s.a[0] - s.b[0]) < 1 || Math.abs(s.a[1] - s.b[1]) < 1) return null;
    const loX = Math.min(s.a[0], s.b[0]), hiX = Math.max(s.a[0], s.b[0]);
    const loY = Math.min(s.a[1], s.b[1]), hiY = Math.max(s.a[1], s.b[1]);
    let min0: Dim = loX, max0: Dim = hiX;
    let min1: Dim = loY, max1: Dim = hiY;
    if (s.expressions?.width) {
      if (Math.abs(loX + hiX) < 1e-6) {
        min0 = scaleDimExpr(s.expressions.width, 0.5, true);
        max0 = scaleDimExpr(s.expressions.width, 0.5, false);
      } else {
        const rhs = dimFromExpression(s.expressions.width);
        max0 = loX === 0 ? rhs : { expr: `${loX} + (${s.expressions.width})` };
      }
    }
    if (s.expressions?.height) {
      if (Math.abs(loY + hiY) < 1e-6) {
        min1 = scaleDimExpr(s.expressions.height, 0.5, true);
        max1 = scaleDimExpr(s.expressions.height, 0.5, false);
      } else {
        const rhs = dimFromExpression(s.expressions.height);
        max1 = loY === 0 ? rhs : { expr: `${loY} + (${s.expressions.height})` };
      }
    }
    return { kind: 'sketch', profile: 'rectangle', min: [min0, min1], max: [max0, max1] };
  }
  if (s.kind === 'circle') {
    if (!isFinitePt2(s.c) || !Number.isFinite(s.r) || !(s.r > 0)) return null;
    let radius: Dim = s.r;
    if (s.expressions?.diameter) radius = scaleDimExpr(s.expressions.diameter, 0.5, false);
    else if (s.expressions?.radius) radius = dimFromExpression(s.expressions.radius);
    return { kind: 'sketch', profile: 'circle', center: s.c, radius };
  }
  if (s.kind === 'bezier' || s.kind === 'text') return null;
  if (s.kind === 'equation-curve') {
    if (!wellFormedEquationCurve(s)) return null;
    const ev = evaluateEquationCurveShape(s, parameters);
    if (!ev.ok || !ev.result.closedProfile) return null;
    return {
      kind: 'sketch',
      profile: 'equation-curve',
      mode: s.mode,
      ...(s.mode === 'parametric' ? { xExpr: s.xExpr, tMin: s.tMin, tMax: s.tMax } : { xMin: s.xMin, xMax: s.xMax }),
      yExpr: s.yExpr,
      ...(s.rangeUnit !== undefined ? { rangeUnit: s.rangeUnit } : {}),
      ...(s.samples !== undefined ? { samples: s.samples } : {}),
      ...(s.close !== undefined ? { close: s.close } : {}),
    };
  }
  if (s.kind === 'slot') {
    if (!isFinitePt2(s.a) || !isFinitePt2(s.b) || !Number.isFinite(s.r) || !(s.r > 0 && (s.a[0] !== s.b[0] || s.a[1] !== s.b[1]))) return null;
    const exprs = s.expressions && (s.expressions.length || s.expressions.width) ? { ...s.expressions } : undefined;
    return { kind: 'sketch', profile: 'loop', segments: slotSegments(s.a, s.b, s.r), slot: { a: [...s.a], b: [...s.b], r: s.r, ...(exprs ? { expressions: exprs } : {}) } };
  }
  if (!s.closed || s.pending) return null;
  if (s.points.length < 2 || !s.points.every(isFinitePt2) || (s.bulges && !s.bulges.every(Number.isFinite)) || (s.beziers && !s.beziers.every(b => b == null || wellFormedBezierSegment(b)))) return null;
  const rect = rectangleNode(s); if (rect) return rect;
  // Straight convex outlines keep the polygon path (all features); concave or curved ones become a line + arc + NURBS loop.
  const hasBeziers = (s.beziers ?? []).some(Boolean);
  const node: SketchNode = !(s.bulges ?? []).some(Boolean) && !hasBeziers && s.points.length >= 3 && s.points.length <= 8 && isConvex(s.points)
    ? { kind: 'sketch', profile: 'polygon', points: s.points }
    : { kind: 'sketch', profile: 'loop', segments: outlineSegments(s.points as P2[], s.bulges, s.beziers) };
  const outline = outlineOf(s);
  return outline ? { ...node, outline } : node;
}

/**
 * A Rectangle-tool outline that is still exactly a rectangle (four straight edges kept horizontal and
 * vertical, nothing else but edge lengths, which its width and depth carry) is saved as a rectangle, so the
 * feature editor offers its width, depth and corner; null otherwise.
 */
export function rectangleNode(s: Extract<SketchShape, { kind: 'polygon' }>): SketchNode | null {
  if (!s.fromRectangle || s.points.length !== 4 || s.bulges?.some(Boolean) || s.beziers?.some(Boolean)) return null;
  if ([s.radii, s.tangents, s.equalRadii, s.concentric, s.rules, s.patterns].some(v => v && (Array.isArray(v) ? v.length : Object.keys(v).length))) return null;
  const hv = s.hv, p = s.points, eq = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  if (!hv || hv.h.length + hv.v.length !== 4 || ![0, 1, 2, 3].every(i => hv.h.includes(i) || hv.v.includes(i))) return null;
  const aligned = hv.h.includes(0)
    ? eq(p[0][1], p[1][1]) && eq(p[1][0], p[2][0]) && eq(p[2][1], p[3][1]) && eq(p[3][0], p[0][0])
    : eq(p[0][0], p[1][0]) && eq(p[1][1], p[2][1]) && eq(p[2][0], p[3][0]) && eq(p[3][1], p[0][1]);
  if (!aligned) return null;
  const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
  // Keep only authored driving dimensions or explicit persistent references; an ordinary rectangle must not acquire locks.
  const outline = Object.keys(s.lengths ?? {}).length || Object.keys(s.expressions ?? {}).length || (s.references?.length ?? 0) > 0 ? outlineOf(s) : null;
  return { kind: 'sketch', profile: 'rectangle', min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)], ...(outline ? { outline } : {}) };
}

/** The outline recipe kept by the sketch node. Spline and ellipse definitions must still match the shape. */
export function outlineOf(s: Extract<SketchShape, { kind: 'polygon' }>): SketchOutline | null {
  const { points, bulges, beziers, lengths, radii, tangents, equalRadii, concentric, hv, rules, expressions, references, circles, patterns, patternSeq } = s;
  const has = (v: unknown) => Array.isArray(v) ? v.length > 0 : !!v && Object.keys(v).length > 0;
  const hasBeziers = !!beziers?.some(Boolean);
  const spline = s.spline && splineMatches(s) ? s.spline : undefined, ellipse = s.ellipse && ellipseMatches(s) ? s.ellipse : undefined;
  // An empty H/V recipe prevents legacy coordinate-based inference when the outline reopens.
  if (!spline && !ellipse && !hasBeziers && ![lengths, radii, tangents, equalRadii, concentric, rules, expressions, references, circles, patterns].some(has) && hv === undefined && !patternSeq) return null;
  const out: SketchOutline = { points: points.map(p => [p[0], p[1]] as [number, number]) };
  if (bulges?.some(Boolean)) out.bulges = [...bulges];
  if (hasBeziers) {
    out.beziers = beziers!.map(b => (b && wellFormedBezierSegment(b)
      ? { cp1: [b.cp1[0], b.cp1[1]], cp2: [b.cp2[0], b.cp2[1]] }
      : null));
  }
  if (has(lengths)) out.lengths = { ...lengths }; if (has(radii)) out.radii = { ...radii }; if (has(tangents)) out.tangents = [...tangents!];
  if (has(equalRadii)) out.equalRadii = equalRadii!.map(p => [...p] as [number, number]); if (has(concentric)) out.concentric = concentric!.map(p => [...p] as [number, number]);
  if (hv) out.hv = { h: [...hv.h], v: [...hv.v] }; if (has(rules)) out.rules = rules!.map(r => ({ ...r }));
  if (has(expressions)) out.expressions = { ...expressions };
  if (has(references)) out.references = references!.map(r => ({ ...r }));
  if (has(circles)) out.circles = circles!.map(c => ({ c: [c.c[0], c.c[1]], r: c.r }));
  if (has(patterns)) out.patterns = patterns!.map(p => ({ ...p }));
  if (patternSeq && Number.isInteger(patternSeq) && patternSeq > 0) out.patternSeq = patternSeq;
  if (spline) out.spline = { fit: spline.fit.map(p => [p[0], p[1]] as [number, number]), closed: spline.closed, ...(spline.handles ? { handles: [...spline.handles] } : {}) };
  if (ellipse) out.ellipse = { center: [ellipse.center[0], ellipse.center[1]], rx: ellipse.rx, ry: ellipse.ry, angle: ellipse.angle };
  return out;
}

/** Whether two closed rings (sampled outlines) cross: a segment of one properly intersects a segment of the other. */
export function ringsCross(a: P2[], b: P2[]): boolean {
  const side = (p: P2, q: P2, r: P2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = a[(i + 1) % a.length];
    const lo = [Math.min(p[0], q[0]), Math.min(p[1], q[1])], hi = [Math.max(p[0], q[0]), Math.max(p[1], q[1])];
    for (let j = 0; j < b.length; j++) {
      const r = b[j], t = b[(j + 1) % b.length];
      if (Math.max(r[0], t[0]) < lo[0] || Math.min(r[0], t[0]) > hi[0] || Math.max(r[1], t[1]) < lo[1] || Math.min(r[1], t[1]) > hi[1]) continue;
      const d1 = side(p, q, r), d2 = side(p, q, t), d3 = side(r, t, p), d4 = side(r, t, q);
      if (((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))) return true;
    }
  }
  return false;
}

/** The distance from a point to a closed ring's boundary. */
export const ringDistance = (p: P2, ring: P2[]) => ring.reduce((d, a, i) => Math.min(d, segDist(p, a, ring[(i + 1) % ring.length])), Infinity);

/**
 * Whether two closed rings overlap: their edges cross, or one has corners clearly inside and clearly
 * outside the other (a corner landing exactly on the other's edge is not a proper crossing, so the
 * crossing test alone misses it). Rings that only touch, or nest, do not overlap.
 */
export function ringsOverlap(a: P2[], b: P2[]): boolean {
  if (ringsCross(a, b)) return true;
  const mixed = (ring: P2[], of: P2[]) => {
    let sides = 0;
    for (const p of of) if (ringDistance(p, ring) > 1e-6) { sides |= inside(p, ring) ? 1 : 2; if (sides === 3) return true; }
    return false;
  };
  return mixed(a, b) || mixed(b, a);
}

/** Exact distance from a point to a polygon's boundary, measuring circular arcs analytically instead of by chords. */
function exactPolygonBoundaryDistance(s: Extract<SketchShape, { kind: 'polygon' }>, p: P2): number {
  const n = s.points.length;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const a = s.points[i] as P2, b = s.points[(i + 1) % n] as P2;
    const bez = s.beziers?.[i];
    if (bez && wellFormedBezierSegment(bez)) {
      const poles: readonly P2[] = [a, bez.cp1, bez.cp2, b];
      let prev = a;
      for (let k = 1; k <= 32; k++) {
        const cur = k === 32 ? b : bezierPoint(poles, k / 32);
        best = Math.min(best, segDist(p, prev, cur));
        prev = cur;
      }
      continue;
    }
    const bulge = s.bulges?.[i] ?? 0;
    if (!bulge) {
      best = Math.min(best, segDist(p, a, b));
      continue;
    }
    const arc = arcOf(a, b, bulge);
    let delta = Math.atan2(p[1] - arc.center[1], p[0] - arc.center[0]) - arc.start;
    while (delta < 0) delta += 2 * Math.PI;
    while (delta >= 2 * Math.PI) delta -= 2 * Math.PI;
    const onArc = arc.sweep > 0 ? delta <= arc.sweep : delta >= 2 * Math.PI + arc.sweep || delta === 0;
    if (onArc) {
      best = Math.min(best, Math.abs(Math.hypot(p[0] - arc.center[0], p[1] - arc.center[1]) - arc.radius));
    } else {
      best = Math.min(best, Math.hypot(p[0] - a[0], p[1] - a[1]), Math.hypot(p[0] - b[0], p[1] - b[1]));
    }
  }
  return best;
}

/** Where an attached circle lies against its outline: inside it, outside it, or across its edge. */
export function circleRelation(s: Extract<SketchShape, { kind: 'polygon' }>, c: { c: [number, number]; r: number }): 'inside' | 'outside' | 'crossing' {
  if (!isFinitePt2(c.c) || !Number.isFinite(c.r) || !(c.r > 0)) {
    throw new RangeError('circleRelation requires a finite circle center and positive finite radius.');
  }
  const ring = shapeOutline(s);
  if (ring.length < 3) {
    throw new RangeError('circleRelation requires a valid finite closed polygon outline.');
  }
  const dist = exactPolygonBoundaryDistance(s, c.c);
  if (!Number.isFinite(dist)) {
    throw new RangeError('circleRelation encountered non-finite boundary distance.');
  }
  if (dist < c.r - 1e-6) return 'crossing';
  return inside(c.c, ring) ? 'inside' : 'outside';
}

/** A closed shape's outline, sampled (for drawing and for telling holes from regions). */
export function shapeOutline(s: SketchShape, parameters: Readonly<Record<string, number>> = {}): P2[] {
  if (s.kind === 'rectangle') {
    if (!isFinitePt2(s.a) || !isFinitePt2(s.b)) return [];
    return [s.a, [s.b[0], s.a[1]], s.b, [s.a[0], s.b[1]]];
  }
  if (s.kind === 'circle') {
    if (!isFinitePt2(s.c) || !Number.isFinite(s.r) || !(s.r > 0)) return [];
    return Array.from({ length: 48 }, (_, i) => [s.c[0] + s.r * Math.cos(i * Math.PI / 24), s.c[1] + s.r * Math.sin(i * Math.PI / 24)] as P2);
  }
  if (s.kind === 'slot') {
    if (!isFinitePt2(s.a) || !isFinitePt2(s.b) || !Number.isFinite(s.r) || !(s.r > 0) || (s.a[0] === s.b[0] && s.a[1] === s.b[1])) return [];
    return sampleSlot(s.a, s.b, s.r);
  }
  if (s.kind === 'bezier') return wellFormedBezier(s) ? bezierSamples(s.poles) : [];
  if (s.kind === 'equation-curve') return wellFormedEquationCurve(s) ? equationCurveSamples(s, parameters) : [];
  if (s.kind === 'text') return [];
  if (!s.points.length || !s.points.every(isFinitePt2) || (s.bulges && !s.bulges.every(Number.isFinite)) || (s.beziers && !s.beziers.every(b => b == null || wellFormedBezierSegment(b)))) return [];
  return sampleOutline(s.points as P2[], s.bulges, true, s.beziers);
}

export function openShapeNode(
  s: SketchShape,
  plane: SketchPlane = xyPlane(),
  parameters: Readonly<Record<string, number>> = {},
): SketchNode | null {
  if (s.kind === 'bezier') {
    if (!wellFormedBezier(s)) return null;
    try {
      const c = bezierCurve(plane, s.poles);
      return {
        kind: 'sketch',
        profile: 'curve',
        closed: false,
        curves: [{ degree: c.degree, knots: c.knots, controlPoints: c.points, weights: c.weights }],
      };
    } catch {
      return null;
    }
  }
  if (s.kind !== 'polygon' || s.closed || s.pending || s.points.length < 2) return shapeNode(s, parameters);
  if (!s.points.every(isFinitePt2) || (s.bulges && !s.bulges.every(Number.isFinite)) || (s.beziers && !s.beziers.every(b => b == null || wellFormedBezierSegment(b)))) return null;
  const hasSpan = s.points.some((p, i) => i > 0 && Math.hypot(p[0] - s.points[i - 1][0], p[1] - s.points[i - 1][1]) > 1e-5);
  if (!hasSpan) return null;
  const hasOpenBeziers = (s.beziers ?? []).some(Boolean);
  const node: SketchNode = !(s.bulges ?? []).some(Boolean) && !hasOpenBeziers
    ? { kind: 'sketch', profile: 'polygon', points: s.points, closed: false }
    : {
        kind: 'sketch',
        profile: 'loop',
        segments: openOutlineSegments(s.points as P2[], s.bulges, s.beziers),
        end: s.points[s.points.length - 1],
        closed: false,
      };
  const outline = outlineOf(s);
  return outline ? { ...node, outline } : node;
}

/** A sketch node's outline as line, arc, and NURBS segments (a circle: one full arc). */
export function loopOf(n: SketchNode, parameters: Readonly<Record<string, number>> = {}): DocSegment[] {
  const num = (p: readonly unknown[]) => {
    const out: [number, number] = [Number(p[0]), Number(p[1])];
    if (!Number.isFinite(out[0]) || !Number.isFinite(out[1])) {
      throw new RangeError('Non-finite 2D coordinate in sketch node.');
    }
    return out;
  };
  const checkRawPt = (p: readonly unknown[]) => {
    if ((typeof p[0] === 'number' && !Number.isFinite(p[0])) || (typeof p[1] === 'number' && !Number.isFinite(p[1]))) {
      throw new RangeError('Non-finite 2D coordinate in sketch node.');
    }
  };
  switch (n.profile) {
    case 'rectangle': { const a = num(n.min), b = num(n.max); return [a, [b[0], a[1]], b, [a[0], b[1]]].map(start => ({ kind: 'line', start: start as [number, number] })); }
    case 'circle': {
      const c = num(n.center), r = Number(n.radius);
      if (!Number.isFinite(r) || !(r > 0)) throw new RangeError('Non-finite or non-positive circle radius in sketch node.');
      return [{ kind: 'arc', start: [c[0] + r, c[1]], center: c, direction: 'ccw' }];
    }
    case 'polygon': return (n.closed === false ? n.points.slice(0, -1) : n.points).map(p => ({ kind: 'line', start: num(p) }));
    case 'loop': {
      for (const seg of n.segments) {
        checkRawPt(seg.start);
        if (seg.kind === 'arc') checkRawPt(seg.center);
        else if (seg.kind === 'nurbs') {
          for (const cp of seg.controlPoints) checkRawPt(cp);
        }
      }
      return n.segments;
    }
    case 'equation-curve': {
      const input = resolveEquationCurveInput(n, parameters);
      if ('error' in input) throw new Error(input.error);
      const ev = evaluateEquationCurveShape(input, parameters);
      if (!ev.ok) throw new Error(ev.error);
      if (!ev.result.closedProfile) throw new Error('Equation curve must form a closed profile.');
      return equationCurveProfileToLoopSegments(ev.result.segments);
    }
    case 'curve': return [];
    case 'band': throw new Error('a band sketch must be resolved first (bandProfile)');
    case 'text': throw new Error('explode sketch text first (explode-text)');
  }
}

function openPolySegments(
  pts: readonly P2[],
  bulges: readonly number[] | undefined,
  beziers?: readonly (SketchBezierSegment | null)[],
): DocSegment[] {
  const out: DocSegment[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], bez = beziers?.[i];
    if (bez && wellFormedBezierSegment(bez)) {
      out.push(cubicBezierToNurbsSegment(a, bez.cp1, bez.cp2, b));
      continue;
    }
    const bulge = bulges?.[i] ?? 0;
    if (!bulge) {
      out.push({ kind: 'line', start: [a[0], a[1]] });
    } else {
      const arc = arcOf(a, b, bulge);
      out.push({ kind: 'arc', start: [a[0], a[1]], center: arc.center, direction: arc.sweep > 0 ? 'ccw' : 'cw' });
    }
  }
  return out;
}

function openPolyOutlineSamples(
  pts: readonly P2[],
  bulges: readonly number[] | undefined,
  beziers?: readonly (SketchBezierSegment | null)[],
): P2[] {
  const out: P2[] = [[pts[0][0], pts[0][1]]];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], bez = beziers?.[i];
    if (bez && wellFormedBezierSegment(bez)) {
      const poles: readonly P2[] = [a, bez.cp1, bez.cp2, b];
      for (let k = 1; k <= 16; k++) out.push(k === 16 ? [b[0], b[1]] : bezierPoint(poles, k / 16));
      continue;
    }
    const bulge = bulges?.[i] ?? 0;
    if (!bulge) {
      out.push([b[0], b[1]]);
    } else {
      const arc = arcOf(a, b, bulge);
      const n = Math.max(4, Math.ceil(Math.abs(arc.sweep) / (Math.PI / 18)));
      for (let k = 1; k <= n; k++) {
        const ang = arc.start + (arc.sweep * k) / n;
        out.push([arc.center[0] + arc.radius * Math.cos(ang), arc.center[1] + arc.radius * Math.sin(ang)]);
      }
    }
  }
  return out;
}

function joinOpenEquationChains(
  shapes: readonly SketchShape[],
  parameters: Readonly<Record<string, number>>,
): { s: SketchShape; node: SketchNode; ring: P2[] }[] {
  const openEqs = shapes.filter((s): s is Extract<SketchShape, { kind: 'equation-curve' }> => s.kind === 'equation-curve' && !shapeNode(s, parameters));
  const openPolys = shapes.filter((s): s is Extract<SketchShape, { kind: 'polygon' }> => s.kind === 'polygon' && !s.closed && !s.pending && s.points.length >= 2);
  if (!openEqs.length || !openPolys.length) return [];
  const usedPolys = new Set<number>();
  const joined: { s: SketchShape; node: SketchNode; ring: P2[] }[] = [];
  const near = (a: readonly [number, number], b: readonly [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-3;
  for (const eq of openEqs) {
    if (!wellFormedEquationCurve(eq)) continue;
    const ev = evaluateEquationCurveShape(eq, parameters);
    if (!ev.ok || ev.result.closedProfile) continue;
    const segments: DocSegment[] = equationCurveProfileToLoopSegments(ev.result.segments);
    const ring: P2[] = ev.result.sampledPoints.map(p => [p[0], p[1]]);
    const startPt: P2 = [ev.result.start[0], ev.result.start[1]];
    let endPt: P2 = [ev.result.end[0], ev.result.end[1]];
    const picked: number[] = [];
    let progress = true;
    while (progress && !near(endPt, startPt)) {
      progress = false;
      for (let i = 0; i < openPolys.length; i++) {
        if (usedPolys.has(i) || picked.includes(i)) continue;
        const p = openPolys[i], n = p.points.length;
        const p0 = p.points[0] as P2, p1 = p.points[n - 1] as P2;
        if (near(p0, endPt)) {
          segments.push(...openPolySegments(p.points as P2[], p.bulges, p.beziers));
          ring.push(...openPolyOutlineSamples(p.points as P2[], p.bulges, p.beziers).slice(1));
          endPt = p1;
          picked.push(i);
          progress = true;
          break;
        }
        if (near(p1, endPt)) {
          const revPts = [...p.points].reverse() as P2[];
          const revBulges = (p.bulges ? p.bulges.slice(0, n - 1) : Array(n - 1).fill(0)).reverse().map(b => -b);
          const revBeziers = p.beziers
            ? p.beziers.slice(0, n - 1).reverse().map(bz => (bz ? { cp1: [bz.cp2[0], bz.cp2[1]] as P2, cp2: [bz.cp1[0], bz.cp1[1]] as P2 } : null))
            : undefined;
          segments.push(...openPolySegments(revPts, revBulges, revBeziers));
          ring.push(...openPolyOutlineSamples(revPts, revBulges, revBeziers).slice(1));
          endPt = p0;
          picked.push(i);
          progress = true;
          break;
        }
      }
    }
    if (picked.length && near(endPt, startPt) && segments.length >= 2) {
      for (const idx of picked) usedPolys.add(idx);
      joined.push({ s: eq, node: { kind: 'sketch', profile: 'loop', segments }, ring });
    }
  }
  return joined;
}

/**
 * Accepts closed profiles (delegating to `profileOf`) OR a single open chain / polyline / arc / spline / Bézier curve
 * (closing nothing, for Thin Extrude). Keeps `profileOf` strict for closed solid commands.
 */
export function openProfileOf(
  all: SketchShape[],
  plane: SketchPlane = xyPlane(),
  parameters: Readonly<Record<string, number>> = {},
  options?: { allowNested?: boolean; autoRegions?: boolean; selectedRegionIds?: readonly string[] },
): { node: SketchNode } | { error: string } {
  const shapes = withIds(all).filter(s => !s.construction);
  const openShapes = shapes.filter(s => (s.kind === 'polygon' && !s.closed && !s.pending) || s.kind === 'bezier');
  if (!openShapes.length) return profileOf(all, parameters, options);
  if (shapes.length > 1) {
    const closedRes = profileOf(all, parameters, options);
    if (!('error' in closedRes)) return closedRes;
    const autoRes = profileOfRegions(all, options?.selectedRegionIds);
    if (!('error' in autoRes)) return { node: autoRes.node };
    return { error: 'Open-path Thin Extrude requires one continuous open polyline, arc, spline, or curve in the sketch.' };
  }
  const node = openShapeNode(openShapes[0], plane, parameters);
  if (!node) return { error: 'Draw a valid open line, arc, spline, or closed profile on the sketch plane.' };
  return { node };
}

/**
 * One sketch node of the closed shapes: a shape inside another is a hole of it, the others are regions;
 * the first region is the main profile. With `allowNested`, even/odd nesting depth allows concentric islands/walls.
 */
export function profileOf(
  all: SketchShape[],
  parameters: Readonly<Record<string, number>> = {},
  options?: { allowNested?: boolean; autoRegions?: boolean; selectedRegionIds?: readonly string[] },
): { node: SketchNode } | { error: string } {
  if (options?.selectedRegionIds?.length) {
    const res = profileOfRegions(all, options.selectedRegionIds);
    return 'error' in res ? res : { node: res.node };
  }
  // (Construction shapes, Bézier curves, and unexploded text entities make no profile geometry until exploded. Every side has its id, R10a.)
  let shapes = withIds(all).filter(s => !s.construction && s.kind !== 'bezier' && s.kind !== 'text');
  for (const s of shapes) {
    if (s.kind === 'polygon' && s.closed && s.patterns?.length) {
      const err = linearPatternsProblem(s);
      if (err) return { error: err };
    }
  }
  // An outline's attached circles (and any derived linear pattern copies) are shapes of the profile beside it.
  shapes = shapes.flatMap(s => s.kind === 'polygon' && s.closed && (s.circles?.length || s.patterns?.length)
    ? [
      s,
      ...(s.circles ?? []).map((c, i): SketchShape => ({ kind: 'circle', c: c.c, r: c.r, ...(s.circleIds?.[i] ? { ids: [s.circleIds[i]] } : {}) })),
      ...derivedPatternCircles(s).map((dc): SketchShape => ({ kind: 'circle', c: dc.c, r: dc.r, ids: [dc.sideId] })),
    ]
    : [s]);
  const directClosed = shapes.map(s => ({ s, node: shapeNode(s, parameters), ring: null as P2[] | null })).filter((x): x is { s: SketchShape; node: SketchNode; ring: P2[] | null } => !!x.node);
  const joinedClosed = joinOpenEquationChains(shapes, parameters);
  const closed = [...directClosed, ...joinedClosed];
  if (!closed.length) {
    if (options?.autoRegions) {
      const auto = profileOfRegions(all);
      if (!('error' in auto)) return { node: auto.node };
    }
    const eq = shapes.find((s): s is Extract<SketchShape, { kind: 'equation-curve' }> => s.kind === 'equation-curve');
    if (eq) {
      if (!wellFormedEquationCurve(eq)) return { error: 'Equation curve has incomplete or non-finite bounds or formulas.' };
      const err = equationCurveError(eq, parameters);
      if (err) return { error: err };
      return { error: 'Equation curve is open: enable closure (chord, x-axis, y-axis) or join its endpoints with lines/arcs.' };
    }
    return { error: 'Draw a closed rectangle, circle, slot or outline on the sketch plane.' };
  }
  const hasOpenDivider = options?.autoRegions === true
    && all.some(s => !s.construction && ((s.kind === 'polygon' && !s.closed && !s.pending) || s.kind === 'bezier'));
  if (closed.length === 1) {
    if (hasOpenDivider) {
      const auto = profileOfRegions(all);
      if (!('error' in auto) && auto.regions.length > 1) return { node: auto.node };
    }
    return { node: tagged(closed[0].node, closed[0].s, [], [], parameters) };
  }
  const rings = closed.map(x => x.ring ?? shapeOutline(x.s, parameters));
  // Overlapping shapes would silently become a cut or a bump depending on where each starts: refuse them
  // unless trim-free auto-region profile extraction (`options.autoRegions`) is explicitly requested.
  for (let i = 0; i < rings.length; i++) for (let j = i + 1; j < rings.length; j++)
    if (ringsOverlap(rings[i], rings[j])) {
      if (options?.autoRegions) {
        const auto = profileOfRegions(all);
        if (!('error' in auto)) return { node: auto.node };
      }
      return { error: `Shapes ${i + 1} and ${j + 1} overlap: draw them as one outline, or put one in its own sketch.` };
    }
  // (Tested at a point of the ring off the other's boundary: a hole touching the outline's edge from inside
  // has its first sample on that edge.)
  const within = (ring: P2[], other: P2[]) => inside(ring.find(p => ringDistance(p, other) > 1e-6) ?? ring[0], other);
  const depth = rings.map((ring, i) => rings.filter((other, j) => j !== i && within(ring, other)).length);
  if (!options?.allowNested && depth.some(d => d > 1)) return { error: 'A shape inside a hole is not supported yet: draw it as its own sketch.' };
  const ordered = closed.map((item, idx) => ({ item, depth: depth[idx], idx })).sort((a, b) => a.depth - b.depth || a.idx - b.idx);
  const outers = ordered.filter(x => x.depth % 2 === 0).map(x => x.item);
  const holes = ordered.filter(x => x.depth % 2 === 1).map(x => x.item);
  if (!outers.length) return { error: 'Every shape lies inside another: draw the outer shape so it encloses the others.' };
  if (hasOpenDivider) {
    const auto = profileOfRegions(all);
    if (!('error' in auto) && auto.regions.length > outers.length) return { node: auto.node };
  }
  const [main, ...rest] = outers;
  const node = { ...main.node, ...(rest.length ? { regions: rest.map(x => loopOf(x.node, parameters)) } : {}), ...(holes.length ? { holes: holes.map(x => loopOf(x.node, parameters)) } : {}) } as SketchNode;
  return { node: tagged(node, main.s, rest.map(x => x.s), holes.map(x => x.s), parameters) };
}
function regionLengthRecipe(shape: SketchShape, loop: DocSegment[], sides: string[], compactRectangle: boolean): RegionLengths | null {
  if (shape.kind !== 'polygon' || !shape.ids || !shape.hv || !Object.keys(shape.lengths ?? {}).length
    || shape.bulges?.some(bulge => bulge !== 0) || shape.rules?.length || shape.circles?.length
    || Object.keys(shape.radii ?? {}).length || shape.tangents?.length || shape.equalRadii?.length
    || shape.concentric?.length || shape.ellipse || shape.spline) return null;
  const samePoint = (a: P2, b: DocSegment['start']) => a.every((v, i) =>
    v === b[i] || (compactRectangle && typeof b[i] === 'number' && Math.abs(v - Number(b[i])) < 1e-9));
  if (shape.points.length !== loop.length || loop.length < 3 || !samePoint(shape.points[0], loop[0].start)) return null;
  const points: P2[] = [];
  const lengths: Record<number, number> = {};
  const hv: RegionLengths['hv'] = { h: [], v: [] };
  for (const [i, segment] of loop.entries()) {
    const side = shape.ids.indexOf(sides[i]);
    if (side < 0 || segment.kind !== 'line') return null;
    const [x, y] = segment.start;
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const a = shape.points[side], b = shape.points[(side + 1) % shape.points.length];
    const end = loop[(i + 1) % loop.length].start;
    const matches = (u: P2, v: P2) => samePoint(u, segment.start) && samePoint(v, end);
    if (!matches(a, b) && !matches(b, a)) return null;
    points.push([x, y]);
    const length = shape.lengths?.[side];
    if (length !== undefined) lengths[i] = length;
    if (shape.hv.h.includes(side)) hv.h.push(i);
    if (shape.hv.v.includes(side)) hv.v.push(i);
  }
  const recipe = { sides: [...sides], points, lengths, hv };
  return matchesRegionLengths(recipe, loop, sides) ? recipe : null;
}

/** The node with its sides' tags (R10a, D86), from the shapes that make it. */
function tagged(node: SketchNode, main: SketchShape, regions: SketchShape[], holes: SketchShape[], parameters: Readonly<Record<string, number>> = {}): SketchNode {
  const tags = sideTagsFor(node, main, regions, holes, n => loopOf(n, parameters));
  if (!tags) return node;
  const recipes = regions.flatMap((shape, i) => {
    const loop = node.regions?.[i], sides = tags.regions?.[i];
    const recipe = loop && sides && regionLengthRecipe(shape, loop, sides, shape.kind === 'polygon' && !!rectangleNode(shape));
    return recipe ? [recipe] : [];
  });
  const holeOutlines = holes.flatMap((shape, i) => {
    if (shape.kind !== 'polygon') return [];
    const loop = node.holes?.[i], sides = tags.holes?.[i], outline = outlineOf(shape);
    const recipe = sides && outline && { sides: [...sides], outline };
    return loop && sides && matchesHoleOutline(recipe, loop, sides) ? [recipe] : [];
  });
  return { ...node, sideTags: tags, ...(recipes.length ? { regionLengths: recipes } : {}),
    ...(holeOutlines.length ? { holeOutlines } : {}) };
}
