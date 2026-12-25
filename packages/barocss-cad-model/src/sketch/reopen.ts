// A finished sketch node back as sketcher shapes, to edit it in place: the main profile as the current
// shape (its kept outline with all constraints when it has one), more regions and holes beside it.
import { evaluateSafeExpression } from '@barocss/cad';
import { dimParameterNames, isDimExpr, isDimLinear, isDimObject, NODE_EXTRA_FIELDS, resolveDim, type DimExpr, type DimLinear, type LoopSegment, type SketchBand, type SketchNode, type SketchOffsetSpec, type SketchOutline } from '../doc/types';
import type { SketchShape } from './types';
import { openOutlineSegments, outlineSegments, slotSegments, type P2 } from './profile';
import { toLocal, xyPlane } from './plane';
import { commitDimension, dimensionValue, drivingDimensionValue, rulesWithoutCircle, type Polygon } from './rules';
import { loopOf, openProfileOf, outlineOf, profileOf } from './loops';
import { nextIdOf, tagsOf } from './entityIds';
import { syncAssociativeSketchPatterns } from './associativePattern';
import { nurbsSegmentToCubicBezier, wellFormedBezier, wellFormedBezierSegment } from './bezier';
import { wellFormedEquationCurve } from './equationCurve';
import type { SplineDef } from './spline';
import { ellipseMatches, wellFormedEllipse } from './ellipse';
import { refusal } from '../engine/refusal';
import { matchesRegionLengths } from './internal/regionLengths';
import { matchesHoleOutline } from './internal/holeOutline';
import { derivedPatternCircles, linearPatternsProblem, patternsWithoutCircle } from './linearPattern';
import { sketchTextsToShapes } from './explodeText';
import { hasMultiInstanceOffset, rebuildSketchNodeWithOffsets, tagReopenedOffsetShapes } from './offsets';

type Params = Readonly<Record<string, number>>;

/** Replace the profile and its editing hints while preserving sketch placement and metadata. */
export function replaceSketchProfile(old: SketchNode, next: SketchNode): SketchNode {
  const out: Record<string, unknown> = { ...next };
  // Legacy sketches retain their positional wall names.
  if (!old.sideTags) delete out.sideTags;
  const from = old as unknown as Record<string, unknown>;
  for (const key of ['plane', 'on', 'construction', ...NODE_EXTRA_FIELDS])
    if (from[key] !== undefined) out[key] = from[key];
  return out as unknown as SketchNode;
}
const isRef = (v: unknown): v is DimLinear | DimExpr => isDimObject(v);

function withoutOutlineHints(node: SketchNode): SketchNode {
  if (!Object.hasOwn(node, 'regionLengths') && !Object.hasOwn(node, 'holeOutlines')
    && !(node.profile === 'loop' && Object.hasOwn(node, 'slot'))) return node;
  const geometry = { ...node };
  if (geometry.profile === 'loop') delete geometry.slot;
  delete geometry.regionLengths;
  delete geometry.holeOutlines;
  return geometry;
}

/** Resolve every parameterized `Dim` on a sketch node without re-evaluating associative offsets. */
function resolveBaseSketchDims(node: SketchNode, params: Params = {}): SketchNode {
  const walk = (v: unknown): unknown => {
    if (isRef(v)) {
      const resolved = resolveDim(v, params);
      if (resolved !== null) return resolved;
      if (isDimLinear(v)) {
        const x = Object.hasOwn(params, v.parameter) ? params[v.parameter] : undefined;
        if (typeof x !== 'number') throw refusal('PARAMETER_UNKNOWN', `the sketch uses parameter ${v.parameter}, which this document does not have`);
        throw refusal('PARAMETER_UNKNOWN', `the sketch uses parameter ${v.parameter}, which has no finite value`);
      }
      const names = dimParameterNames(v);
      const missing = names.find(name => !Object.hasOwn(params, name));
      if (missing) throw refusal('PARAMETER_UNKNOWN', `the sketch uses parameter ${missing}, which this document does not have`);
      throw refusal('PARAMETER_UNKNOWN', `the sketch uses expression ${JSON.stringify(v.expr)}, which has no finite value`);
    }
    if (ArrayBuffer.isView(v)) return v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  // Editing hints have no parameter fields. Resolve geometry independently.
  const resolved = walk(withoutOutlineHints(node)) as SketchNode;
  if (resolved.profile === 'loop' && node.profile === 'loop' && Object.hasOwn(node, 'slot')) resolved.slot = node.slot;
  if (Object.hasOwn(node, 'regionLengths')) resolved.regionLengths = node.regionLengths;
  if (Object.hasOwn(node, 'holeOutlines')) resolved.holeOutlines = node.holeOutlines;
  return resolveSketchExpressions(resolved, params);
}

function evalSketchParamExpr(expr: string, params: Params): number {
  const trimmed = expr.trim();
  const res = evaluateSafeExpression(trimmed, params, { maxLength: 256, maxTokens: 96, maxDepth: 16 });
  if (res.ok && Number.isFinite(res.value)) return res.value;
  const names = dimParameterNames({ expr: trimmed });
  const missing = names.find(name => !Object.hasOwn(params, name));
  if (missing) throw refusal('PARAMETER_UNKNOWN', `the sketch uses parameter ${missing}, which this document does not have`);
  throw refusal('PARAMETER_UNKNOWN', `the sketch uses expression ${JSON.stringify(trimmed)}, which has no finite value`);
}

function resolveSketchExpressions(node: SketchNode, params: Params): SketchNode {
  let out = node;
  if (out.outline?.expressions && Object.keys(out.outline.expressions).length) {
    const exprs = out.outline.expressions;
    const isClosed = (out.profile === 'polygon' || out.profile === 'loop') ? out.closed !== false : true;
    let poly = outlinePolygon(out.outline, isClosed);
    let dirty = false;
    for (const [key, expr] of Object.entries(exprs)) {
      if (typeof expr !== 'string' || !expr.trim()) continue;
      const targetVal = evalSketchParamExpr(expr, params);
      const current = drivingDimensionValue(poly, key) ?? dimensionValue(poly, key);
      if (current !== null && current !== undefined && Math.abs(current - targetVal) <= 1e-9) continue;
      const edited = commitDimension(poly, key, targetVal);
      if (!edited.ok) throw refusal('VALUE', `Cannot solve sketch constraint ${key} = ${targetVal}: ${edited.reason}`);
      poly = edited.shape;
      dirty = true;
    }
    if (dirty) {
      const nextOutline = outlineOf(poly);
      if (nextOutline) nextOutline.expressions = { ...exprs };
      if (out.profile === 'rectangle') {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of poly.points) {
          if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
          if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
        }
        out = { ...out, min: [minX, minY], max: [maxX, maxY], ...(nextOutline ? { outline: nextOutline } : {}) };
      } else if (out.profile === 'polygon') {
        out = { ...out, points: poly.points.map(p => [p[0], p[1]]), ...(nextOutline ? { outline: nextOutline } : {}) };
      } else if (out.profile === 'loop') {
        const segs = isClosed
          ? outlineSegments(poly.points as P2[], poly.bulges, poly.beziers)
          : openOutlineSegments(poly.points as P2[], poly.bulges, poly.beziers);
        out = {
          ...out,
          segments: segs,
          ...(!isClosed && poly.points.length >= 2 ? { end: [poly.points[poly.points.length - 1][0], poly.points[poly.points.length - 1][1]] as [number, number] } : {}),
          ...(nextOutline ? { outline: nextOutline } : {}),
        };
      }
    }
  }
  if (out.profile === 'loop' && out.slot?.expressions && (out.slot.expressions.length || out.slot.expressions.width)) {
    const { a, b, r, expressions } = out.slot;
    const curLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const curWidth = r * 2;
    const nextLen = expressions.length ? evalSketchParamExpr(expressions.length, params) : curLen;
    const nextWidth = expressions.width ? evalSketchParamExpr(expressions.width, params) : curWidth;
    if (!(nextLen > 0 && nextWidth > 0)) {
      throw refusal('VALUE', 'Slot dimensions must be greater than zero.');
    }
    if (Math.abs(nextLen - curLen) > 1e-9 || Math.abs(nextWidth - curWidth) > 1e-9) {
      const ux = curLen > 0 ? (b[0] - a[0]) / curLen : 1;
      const uy = curLen > 0 ? (b[1] - a[1]) / curLen : 0;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      const a2: [number, number] = [mx - ux * nextLen * 0.5, my - uy * nextLen * 0.5];
      const b2: [number, number] = [mx + ux * nextLen * 0.5, my + uy * nextLen * 0.5];
      const r2 = nextWidth * 0.5;
      out = {
        ...out,
        segments: slotSegments(a2, b2, r2),
        slot: { a: a2, b: b2, r: r2, expressions: { ...expressions } },
      };
    }
  }
  return out;
}

function rebuildSketchNodeWithPatterns(
  resolvedBaseNode: SketchNode,
  extractedShapes: readonly SketchShape[],
  params: Params,
): SketchNode {
  const patterns = resolvedBaseNode.patterns;
  if (!patterns?.length) return resolvedBaseNode;
  const synced = syncAssociativeSketchPatterns(extractedShapes, patterns);
  const allShapes = synced.shapes;
  const construction = allShapes.filter(s => s.construction);
  const activeShapes = allShapes.filter(s => !s.construction);
  const hasOpen = activeShapes.some(s => (s.kind === 'polygon' && !s.closed) || s.kind === 'bezier');
  let rebuilt: SketchNode;
  if (hasOpen) {
    const plane = resolvedBaseNode.plane
      ? {
          origin: resolvedBaseNode.plane.origin as [number, number, number],
          normal: resolvedBaseNode.plane.normal as [number, number, number],
          xAxis: resolvedBaseNode.plane.xAxis as [number, number, number],
        }
      : xyPlane();
    const res = openProfileOf(activeShapes, plane, params);
    if ('error' in res) throw refusal('VALUE', res.error);
    rebuilt = res.node;
  } else {
    const res = profileOf(activeShapes, params, {
      allowNested: hasMultiInstanceOffset(resolvedBaseNode.offsets, params),
    });
    if ('error' in res) throw refusal('VALUE', res.error);
    rebuilt = res.node;
  }
  const extraMeta = resolvedBaseNode as SketchNode & { id?: string; name?: string; suppressed?: boolean };
  const planeFields: Partial<SketchNode> = resolvedBaseNode.planeRef !== undefined
    ? { planeRef: resolvedBaseNode.planeRef }
    : resolvedBaseNode.plane !== undefined
      ? { plane: resolvedBaseNode.plane }
      : resolvedBaseNode.on !== undefined
        ? { on: resolvedBaseNode.on }
        : {};
  return {
    ...rebuilt,
    ...planeFields,
    ...(extraMeta.id !== undefined ? { id: extraMeta.id } : {}),
    ...(extraMeta.name !== undefined ? { name: extraMeta.name } : {}),
    ...(extraMeta.suppressed !== undefined ? { suppressed: extraMeta.suppressed } : {}),
    ...(resolvedBaseNode.references?.length ? { references: resolvedBaseNode.references } : {}),
    ...(resolvedBaseNode.texts?.length ? { texts: resolvedBaseNode.texts } : {}),
    ...(resolvedBaseNode.projectedRefs?.length ? { projectedRefs: resolvedBaseNode.projectedRefs } : {}),
    ...(construction.length ? { construction } : {}),
    ...(resolvedBaseNode.offsets?.length ? { offsets: resolvedBaseNode.offsets } : {}),
    ...(resolvedBaseNode.offsetSeq !== undefined ? { offsetSeq: resolvedBaseNode.offsetSeq } : {}),
    ...(synced.patterns.length ? { patterns: synced.patterns } : {}),
  } as SketchNode;
}

/** The sketch node with every parameterized `Dim` reference/expression replaced by its value now and associative offsets/patterns recomputed. */
export function resolveSketchDims(node: SketchNode, params: Params = {}): SketchNode {
  let out = resolveBaseSketchDims(node, params);
  if (out.offsets?.length) {
    const extracted = extractSketchShapes(out, out, params);
    const all = [...(extracted.shape ? [extracted.shape] : []), ...extracted.done];
    out = rebuildSketchNodeWithOffsets(out, all, out.offsets, params);
  }
  if (out.patterns?.length) {
    const extracted = extractSketchShapes(out, out, params);
    const all = [...(extracted.shape ? [extracted.shape] : []), ...extracted.done];
    out = rebuildSketchNodeWithPatterns(out, all, params);
  }
  return out;
}

const sameIds = (a: readonly string[] | undefined, b: readonly string[]) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);
const dropCircleAt = (p: Extract<SketchShape, { kind: 'polygon' }>, j: number): SketchShape => {
  const rest: Record<string, unknown> = { ...p }, circles = (p.circles ?? []).filter((_, k) => k !== j), circleIds = (p.circleIds ?? []).filter((_, k) => k !== j);
  const droppedPatterns = new Set((p.patterns ?? []).filter(pat => pat.seedCircle === j).map(pat => pat.id));
  const patterns = patternsWithoutCircle(p.patterns ?? [], j);
  delete rest.circles; delete rest.circleIds; delete rest.rules; delete rest.patterns;
  const rules = rulesWithoutCircle(p.rules ?? [], j).filter(r => !((r.kind === 'pcdx' || r.kind === 'pcdy') && droppedPatterns.has(r.pattern)));
  return { ...rest, ...(circles.length ? { circles } : {}), ...(circleIds.length ? { circleIds } : {}), ...(patterns.length ? { patterns } : {}), ...(p.rules ? { rules } : {}) } as SketchShape;
};
/** The stored main circle that a click attached to a polygon's outline, as a circle shape of its own (with the polygon minus it), or null. */
function attachedMain(shape: SketchShape | null, done: readonly SketchShape[], id: string): SketchShape[] | null {
  const poly = [...(shape ? [shape] : []), ...done].find((x): x is Extract<SketchShape, { kind: 'polygon' }> => x.kind === 'polygon' && !!x.circles && !!x.circleIds?.includes(id));
  if (!poly?.circles) return null;
  const j = poly.circleIds!.indexOf(id), c = poly.circles[j];
  if (!c) return null;
  const rest = dropCircleAt(poly, j), keep = (x: SketchShape) => x === poly ? rest : x;
  return [{ kind: 'circle', c: [c.c[0], c.c[1]], r: c.r, ids: [id] }, ...done.map(keep), ...(shape ? [keep(shape)] : [])];
}
/**
 * A reopened sketch's shapes in Finish order: the shape with the stored main profile's side ids first, then the other
 * finished shapes in their order, then the shape Select edits (the stored order of a round trip). A main circle a click
 * attached to the outline comes back as its own shape. With no ids or no such shape, `[shape, ...done]`.
 */
export function reopenedOrder(shape: SketchShape | null, done: readonly SketchShape[], mainIds?: readonly string[]): SketchShape[] {
  const all = [...(shape ? [shape] : []), ...done];
  if (!mainIds?.length) return all;
  const main = all.find(x => sameIds(x.ids, mainIds));
  if (main) return [main, ...done.filter(x => x !== main), ...(shape && shape !== main ? [shape] : [])];
  return (mainIds.length === 1 ? attachedMain(shape, done, mainIds[0]) : null) ?? all;
}

const SAME = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** One closed loop of a sketch: its representation, its dimension values (numbers or references) in order, and how a rebound copy of `value` is written into a node. `named`: each bound value is restored on its own (a band's offset and width, a construction shape's values). */
interface Slot { slot: string; sig: string; value: unknown; leaves: unknown[]; named?: true; put(out: Record<string, unknown>, v: unknown): void }
const segmentsSig = (l: readonly LoopSegment[]) => 'loop:' + l.map(s => s.kind === 'arc' ? 'a' + s.direction : s.kind === 'nurbs' ? `n${s.degree}:${s.controlPoints.length}` : 'l').join(',');
const segmentLeaves = (l: readonly LoopSegment[]) => l.flatMap(s => s.kind === 'arc' ? [...s.start, ...s.center] : s.kind === 'nurbs' ? [...s.start, ...s.controlPoints.flat()] : [...s.start]);
/** A band sketch's slots (B1): its offset and width, and each construction shape under its first side id (by position when it has none). */
function bandSlots(node: Extract<SketchNode, { profile: 'band' }>): Slot[] {
  const band = node.band, value = { ...(band.offset === undefined ? {} : { offset: band.offset }), ...(band.width === undefined ? {} : { width: band.width }) };
  const out: Slot[] = [{ slot: 'band', sig: 'band', value, leaves: Object.values(value), named: true, put: (o, v) => { o.band = { ...(o.band as object), ...(v as object) }; } }];
  (node.construction ?? []).forEach((c, i) => {
    const s = c as SketchShape;
    if (!s || typeof s !== 'object') return;
    const id = (s as { ids?: string[] }).ids?.[0] ?? `#${i}`;
    out.push({ slot: 'c:' + id, sig: s.kind + (s.kind === 'polygon' ? ':' + s.points.length : ''), value: s, leaves: [], named: true,
      put: (o, v) => { o.construction = (o.construction as unknown[]).map((x, k) => k === i ? v : x); } });
  });
  return out;
}
function slotsOf(node: SketchNode): Slot[] {
  if (node.profile === 'band') return bandSlots(node);
  if (node.profile === 'curve' || node.profile === 'text') return [];
  const into = (out: Record<string, unknown>, v: unknown) => Object.assign(out, v);
  const main: Slot = node.profile === 'rectangle' ? { slot: 'main', sig: 'rectangle', value: { min: node.min, max: node.max }, leaves: [...node.min, ...node.max], put: into }
    : node.profile === 'circle' ? { slot: 'main', sig: 'circle', value: { center: node.center, radius: node.radius }, leaves: [...node.center, node.radius], put: into }
    : node.profile === 'polygon' ? { slot: 'main', sig: 'polygon:' + node.points.length, value: { points: node.points }, leaves: node.points.flat(), put: into }
    : node.profile === 'equation-curve' ? {
        slot: 'main',
        sig: 'equation-curve:' + node.mode,
        value: {
          mode: node.mode,
          ...(node.xExpr !== undefined ? { xExpr: node.xExpr } : {}),
          yExpr: node.yExpr,
          ...(node.tMin !== undefined ? { tMin: node.tMin } : {}),
          ...(node.tMax !== undefined ? { tMax: node.tMax } : {}),
          ...(node.xMin !== undefined ? { xMin: node.xMin } : {}),
          ...(node.xMax !== undefined ? { xMax: node.xMax } : {}),
          ...(node.rangeUnit !== undefined ? { rangeUnit: node.rangeUnit } : {}),
          ...(node.samples !== undefined ? { samples: node.samples } : {}),
          ...(node.close !== undefined ? { close: node.close } : {}),
        },
        leaves: [],
        named: true,
        put: into,
      }
    : { slot: 'main', sig: segmentsSig(node.segments), value: node.segments, leaves: segmentLeaves(node.segments), put: (out, v) => { out.segments = v; } };
  const more = (ls: LoopSegment[][] | undefined, key: 'regions' | 'holes'): Slot[] => (ls ?? []).map((l, i) => ({ slot: key + i, sig: segmentsSig(l), value: l, leaves: segmentLeaves(l),
    put: (out, v) => { out[key] = (out[key] as unknown[]).map((x, k) => k === i ? v : x); } }));
  return [main, ...more(node.regions, 'regions'), ...more(node.holes, 'holes')];
}
/** The same loop with only its bound values possibly changed: every unbound value of `a` is the value of `b` at the same place. */
const named = (s: Slot) => s.named === true || s.sig === 'rectangle' || s.sig === 'circle';
const sameLoop = (a: Slot, b: Slot) => a.sig === b.sig && a.leaves.every((x, i) => isRef(x) || (typeof x === 'number' && typeof b.leaves[i] === 'number' && SAME(x, b.leaves[i] as number)));
const hasRef = (v: unknown): boolean => isRef(v) || (Array.isArray(v) ? v.some(hasRef) : !!v && typeof v === 'object' && !ArrayBuffer.isView(v) && Object.values(v).some(hasRef));
/** Every reference in `v`, deep (the stored node's, wherever it is kept). */
const refsIn = (v: unknown): (DimLinear | DimExpr)[] => isRef(v) ? [v] : Array.isArray(v) ? v.flatMap(refsIn) : v && typeof v === 'object' && !ArrayBuffer.isView(v) ? Object.values(v).flatMap(refsIn) : [];

/**
 * The new node with `{ parameter }` restored where a loop of the stored node is still the same loop (same form and size,
 * every unbound value unchanged — only its bound values may differ) and the parameter's value equals the new value there.
 * A rectangle or circle (same slot, same form) needs no more: each bound value is restored on its own, whatever else changed;
 * a changed bound value stays a number. Loops pair by slot first, then by any slot of the same form that matches.
 * `dropped`: the parameters that had a binding which could not be restored (changed value, or the loop changed form),
 * each once, so the caller can say they are numbers now.
 */
export function rebindDims(stored: SketchNode, next: SketchNode, params: Params = {}): { node: SketchNode; dropped: string[] } {
  const kept = new Set<unknown>();
  const walk = (a: unknown, b: unknown): unknown => {
    if (isRef(a)) {
      const resolved = resolveDim(a, params);
      const ok = typeof b === 'number' && resolved !== null && SAME(resolved, b);
      if (ok) kept.add(a);
      return ok ? a : b;
    }
    // (Paired loops have the same form and size, so `a` has a value wherever `b` does.)
    if (Array.isArray(b)) return Array.isArray(a) ? b.map((x, i) => walk(a[i], x)) : b;
    if (b && typeof b === 'object' && a && typeof a === 'object' && !Array.isArray(a)) return Object.fromEntries(Object.entries(b).map(([k, x]) => [k, walk((a as Record<string, unknown>)[k], x)]));
    return b;
  };
  // Only loops holding a binding are candidates; each is used once.
  const old = slotsOf(stored).filter(s => hasRef(s.value)), out: Record<string, unknown> = { ...next };
  for (const n of slotsOf(next)) {
    // A rectangle's or circle's positions are independent named values: paired by form in the same slot, each bound one is restored on its own.
    const at = old.findIndex(o => o.slot === n.slot && (named(n) ? o.sig === n.sig : sameLoop(o, n))), i = at >= 0 ? at : named(n) ? -1 : old.findIndex(o => sameLoop(o, n));
    if (i < 0) continue;
    const [o] = old.splice(i, 1);
    n.put(out, walk(o.value, n.value));
  }
  const dropped = [...new Set(refsIn(withoutOutlineHints(stored)).filter(r => !kept.has(r)).flatMap(r => dimParameterNames(r)))];
  return { node: out as unknown as SketchNode, dropped };
}

const pt = (p: readonly unknown[]): P2 => [Number(p[0]), Number(p[1])];
const isFinitePt = (p: P2): boolean => Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** A stored spline definition only when well-formed (else ignored). */
function wellFormedSpline(x: unknown): SplineDef | null {
  const d = x as Partial<SplineDef> | null | undefined, num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (!d || typeof d !== 'object' || !Array.isArray(d.fit) || d.fit.length < 2 || typeof d.closed !== 'boolean') return null;
  if (!d.fit.every(p => Array.isArray(p) && p.length === 2 && num(p[0]) && num(p[1]))) return null;
  if (d.handles !== undefined && !(Array.isArray(d.handles) && d.handles.length === d.fit.length && d.handles.every(h => h === null || num(h)))) return null;
  return { fit: d.fit.map(p => [p[0], p[1]] as [number, number]), closed: d.closed, ...(d.handles ? { handles: [...d.handles] } : {}) };
}
/** A kept outline as the sketcher's polygon (a stored ellipse definition comes back only when well-formed and still what the points make). */
export const outlinePolygon = (o: SketchOutline, closed = true): Polygon => {
  const restoredBeziers = o.beziers?.some(Boolean)
    ? o.points.map((_, i) => {
        const b = o.beziers?.[i];
        return b && wellFormedBezierSegment(b) ? { cp1: [b.cp1[0], b.cp1[1]] as [number, number], cp2: [b.cp2[0], b.cp2[1]] as [number, number] } : null;
      })
    : undefined;
  const poly: Polygon = {
    kind: 'polygon', closed, points: o.points.map(p => [p[0], p[1]] as [number, number]), bulges: o.bulges ? [...o.bulges] : o.points.map(() => 0),
    ...(restoredBeziers ? { beziers: restoredBeziers } : {}),
    ...(o.lengths ? { lengths: o.lengths } : {}), ...(o.radii ? { radii: o.radii } : {}), ...(o.tangents ? { tangents: o.tangents } : {}),
    ...(o.equalRadii ? { equalRadii: o.equalRadii } : {}), ...(o.concentric ? { concentric: o.concentric } : {}), ...(o.hv ? { hv: o.hv } : {}), ...(o.rules ? { rules: o.rules } : {}),
    ...(o.expressions && Object.keys(o.expressions).length ? { expressions: { ...o.expressions } } : {}),
    ...(o.references?.length ? { references: o.references.map(r => ({ ...r })) } : {}),
    ...(wellFormedSpline(o.spline) ? { spline: wellFormedSpline(o.spline)!, fromSpline: true as const } : {}),
    ...(o.circles ? { circles: o.circles.map(c => ({ c: [c.c[0], c.c[1]] as [number, number], r: c.r })) } : {}),
    ...(o.patterns?.length ? { patterns: o.patterns.map(p => ({ ...p })) } : {}),
    ...(o.patternSeq && Number.isInteger(o.patternSeq) && o.patternSeq > 0 ? { patternSeq: o.patternSeq } : {}),
  };
  const ellipse = wellFormedEllipse(o.ellipse);
  return ellipse && ellipseMatches({ ...poly, ellipse }) ? { ...poly, ellipse, fromEllipse: true } : poly;
};

/** An open line + arc + cubic Bézier loop as an open sketcher polygon. */
export function openLoopShape(segments: readonly LoopSegment[], end?: readonly [unknown, unknown]): SketchShape | null {
  if (!segments.length) return null;
  const last = segments[segments.length - 1];
  const endPt = end
    ? pt(end)
    : last.kind === 'nurbs'
      ? (last.controlPoints.length ? pt(last.controlPoints[last.controlPoints.length - 1]) : null)
      : last.end ? pt(last.end) : null;
  if (!endPt || !isFinitePt(endPt)) return null;
  const starts = segments.map(s => pt(s.start));
  if (!starts.every(isFinitePt)) return null;
  const points = [...starts, endPt];
  const beziers: ({ cp1: P2; cp2: P2 } | null)[] = [];
  let hasBeziers = false;
  const bulges: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (s.kind === 'nurbs') {
      const bz = nurbsSegmentToCubicBezier(s);
      if (!bz) return null;
      beziers.push(bz);
      hasBeziers = true;
      bulges.push(0);
      continue;
    }
    beziers.push(null);
    if (s.kind !== 'arc') { bulges.push(0); continue; }
    const c = pt(s.center), a = points[i], b = points[i + 1];
    if (!isFinitePt(c)) return null;
    const u = [a[0] - c[0], a[1] - c[1]], w = [b[0] - c[0], b[1] - c[1]];
    let sweep = Math.atan2(u[0] * w[1] - u[1] * w[0], u[0] * w[0] + u[1] * w[1]);
    if (s.direction === 'ccw' && sweep <= 0) sweep += 2 * Math.PI;
    if (s.direction === 'cw' && sweep >= 0) sweep -= 2 * Math.PI;
    const bulge = Math.tan(sweep / 4);
    if (!Number.isFinite(bulge)) return null;
    bulges.push(bulge);
  }
  bulges.push(0);
  beziers.push(null);
  return { kind: 'polygon', points, closed: false, bulges, ...(hasBeziers ? { beziers } : {}) };
}

/** A line + arc + cubic Bézier loop as a closed outline; one full arc is a circle. */
export function loopShape(segments: readonly LoopSegment[]): SketchShape | null {
  if (!segments.length) return null;
  if (segments.length === 1) {
    const s = segments[0]; if (s.kind !== 'arc') return null;
    const c = pt(s.center), a = pt(s.start);
    if (!isFinitePt(c) || !isFinitePt(a)) return null;
    const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
    if (!Number.isFinite(r) || !(r > 0)) return null;
    return { kind: 'circle', c, r };
  }
  const points = segments.map(s => pt(s.start)), n = points.length;
  if (!points.every(isFinitePt)) return null;
  const beziers: ({ cp1: P2; cp2: P2 } | null)[] = [];
  let hasBeziers = false;
  const bulges: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (s.kind === 'nurbs') {
      const bz = nurbsSegmentToCubicBezier(s);
      if (!bz) return null;
      beziers.push(bz);
      hasBeziers = true;
      bulges.push(0);
      continue;
    }
    beziers.push(null);
    if (s.kind !== 'arc') { bulges.push(0); continue; }
    const c = pt(s.center), a = points[i], b = points[(i + 1) % n];
    if (!isFinitePt(c)) return null;
    const u = [a[0] - c[0], a[1] - c[1]], w = [b[0] - c[0], b[1] - c[1]];
    let sweep = Math.atan2(u[0] * w[1] - u[1] * w[0], u[0] * w[0] + u[1] * w[1]);
    if (s.direction === 'ccw' && sweep <= 0) sweep += 2 * Math.PI;
    if (s.direction === 'cw' && sweep >= 0) sweep -= 2 * Math.PI;
    const bulge = Math.tan(sweep / 4);
    if (!Number.isFinite(bulge)) return null;
    bulges.push(bulge);
  }
  return { kind: 'polygon', points, closed: true, bulges, ...(hasBeziers ? { beziers } : {}) };
}

/** Restore Slot editing only if its authored data reproduces the authoritative loop. */
function authoredSlot(node: SketchNode): Extract<SketchShape, { kind: 'slot' }> | null {
  if (node.profile !== 'loop' || node.outline || !node.slot || node.segments.length !== 4) return null;
  const { a, b, r } = node.slot;
  const point = (value: unknown): value is P2 => Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);
  if (!point(a) || !point(b) || !Number.isFinite(r) || r <= 0) return null;
  const distance = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!Number.isFinite(distance) || distance === 0) return null;
  const samePoint = (actual: unknown, expected: unknown): boolean => point(actual) && point(expected)
    && actual[0] === expected[0] && actual[1] === expected[1];
  const expected = slotSegments(a, b, r);
  if (!expected.every((want, i) => {
    const actual = node.segments[i];
    if (!actual || !samePoint(actual.start, want.start)) return false;
    if (actual.kind === 'line') return want.kind === 'line';
    return actual.kind === 'arc' && want.kind === 'arc' && actual.direction === want.direction && samePoint(actual.center, want.center);
  })) return null;
  return { kind: 'slot', a: [...a], b: [...b], r, ...(node.slot.expressions ? { expressions: { ...node.slot.expressions } } : {}) };
}

/** The node's main profile as a shape. */
export function mainShape(node: SketchNode): SketchShape | null {
  if (node.outline) {
    const isClosed = (node.profile === 'polygon' || node.profile === 'loop') ? node.closed !== false : true;
    const shape = outlinePolygon(node.outline, isClosed);
    if (node.profile !== 'rectangle') return shape;
    // The compact profile owns the geometry. Field edits and parameter changes move its
    // authored metadata to the current bounds without adding any new driving dimensions.
    const lo: P2 = [Infinity, Infinity], hi: P2 = [-Infinity, -Infinity];
    for (const point of shape.points) for (let k = 0; k < 2; k++) {
      lo[k] = Math.min(lo[k], point[k]); hi[k] = Math.max(hi[k], point[k]);
    }
    const min = pt(node.min), max = pt(node.max), points: [number, number][] = [];
    for (const point of shape.points) {
      const next: [number, number] = [point[0], point[1]];
      for (let k = 0; k < 2; k++) if (min[k] !== lo[k] || max[k] !== hi[k])
        next[k] = point[k] === lo[k] ? min[k] : point[k] === hi[k] ? max[k]
          : min[k] + (point[k] - lo[k]) * (max[k] - min[k]) / (hi[k] - lo[k]);
      points.push(next);
    }
    const lengths = shape.lengths && { ...shape.lengths };
    if (lengths) for (const key of Object.keys(lengths)) {
      const i = Number(key), a = shape.points[i], b = shape.points[(i + 1) % points.length];
      const axis = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 0 : 1;
      // Preserve typed decimals on unchanged dimensions, including pure translations.
      if (max[axis] - min[axis] !== hi[axis] - lo[axis]) lengths[i] = Math.abs(max[axis] - min[axis]);
    }
    return { ...shape, points, ...(lengths ? { lengths } : {}), fromRectangle: true };
  }
  switch (node.profile) {
    case 'rectangle': return { kind: 'rectangle', a: pt(node.min), b: pt(node.max) };
    case 'circle': return { kind: 'circle', c: pt(node.center), r: Number(node.radius) };
    case 'polygon': return { kind: 'polygon', points: node.points.map(pt), closed: node.closed !== false, bulges: node.points.map(() => 0) };
    case 'loop': return node.closed === false ? openLoopShape(node.segments, node.end) : loopShape(node.segments);
    case 'curve': {
      if (node.curves.length === 1 && !node.closed) {
        const cur = node.curves[0];
        if (cur.degree === cur.controlPoints.length - 1 && cur.weights.every(w => w === 1)) {
          const plane = node.plane ? { origin: node.plane.origin, normal: node.plane.normal, xAxis: node.plane.xAxis } : xyPlane();
          return { kind: 'bezier', poles: cur.controlPoints.map(([x, y, z]) => toLocal(plane, [Number(x), Number(y), Number(z)])) };
        }
      }
      return null;
    }
    case 'equation-curve': return {
      kind: 'equation-curve',
      mode: node.mode,
      ...(node.xExpr !== undefined ? { xExpr: node.xExpr } : {}),
      yExpr: node.yExpr,
      ...(node.tMin !== undefined ? { tMin: Number(node.tMin) } : {}),
      ...(node.tMax !== undefined ? { tMax: Number(node.tMax) } : {}),
      ...(node.xMin !== undefined ? { xMin: Number(node.xMin) } : {}),
      ...(node.xMax !== undefined ? { xMax: Number(node.xMax) } : {}),
      ...(node.rangeUnit !== undefined ? { rangeUnit: node.rangeUnit } : {}),
      ...(node.samples !== undefined ? { samples: node.samples } : {}),
      ...(node.close !== undefined ? { close: node.close } : {}),
    };
    case 'band':
    case 'text':
      return null;
  }
}

/** A node's construction shapes as the sketcher keeps them (a Bézier / Equation Curve only when well-formed). */
const constructionOf = (node: SketchNode): SketchShape[] => ((node.construction ?? []) as SketchShape[]).filter(x => (x?.kind !== 'bezier' || wellFormedBezier(x)) && (x?.kind !== 'equation-curve' || wellFormedEquationCurve(x)));

/** A saved recipe decorates one exact literal native region. The native loop owns its points and order. */
function regionShape(stored: SketchNode, index: number, loop: LoopSegment[], ids: string[]): SketchShape | null {
  const shape = loopShape(loop), raw = stored.regions?.[index], saved = stored.sideTags?.regions?.[index];
  if (shape?.kind !== 'polygon' || !raw || !saved || !Array.isArray(stored.regionLengths)
    || !sameIds(saved, ids) || new Set(ids).size !== ids.length) return shape;
  const matches = stored.regionLengths.filter(item => Array.isArray(item?.sides) && sameIds(item.sides, ids));
  const recipe = matches[0];
  if (matches.length !== 1 || !matchesRegionLengths(recipe, raw, ids)) return shape;
  const { hv } = recipe;
  return { ...shape, hv: { h: [...hv.h], v: [...hv.v] }, lengths: { ...recipe.lengths } };
}

function holeShape(stored: SketchNode, index: number, loop: LoopSegment[], ids: string[]): SketchShape | null {
  const raw = stored.holes?.[index], saved = stored.sideTags?.holes?.[index];
  if (raw && sameIds(saved, ids) && Array.isArray(stored.holeOutlines)) {
    const matching = stored.holeOutlines.filter(recipe => Array.isArray(recipe?.sides) && sameIds(recipe.sides, ids));
    if (matching.length === 1 && matchesHoleOutline(matching[0], raw, ids)) return outlinePolygon(structuredClone(matching[0].outline));
  }
  return loopShape(loop);
}

function sameOpenPolygonGeometry(a: Polygon, b: Polygon, tol = 1e-5): boolean {
  if (a.closed || b.closed || a.points.length !== b.points.length || a.points.length < 2) return false;
  const n = a.points.length;
  const ptEq = (p: readonly [number, number], q: readonly [number, number]) =>
    Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol;
  const bulgeEq = (ba: number, bb: number) => Math.abs(ba - bb) <= 1e-5 * Math.max(1, Math.abs(ba), Math.abs(bb));
  let forward = true;
  for (let i = 0; i < n; i++) {
    if (!ptEq(a.points[i], b.points[i])) { forward = false; break; }
    if (i < n - 1 && !bulgeEq(a.bulges?.[i] ?? 0, b.bulges?.[i] ?? 0)) { forward = false; break; }
  }
  if (forward) return true;
  for (let i = 0; i < n; i++) {
    if (!ptEq(a.points[i], b.points[n - 1 - i])) return false;
    if (i < n - 1 && !bulgeEq(a.bulges?.[i] ?? 0, -(b.bulges?.[n - 2 - i] ?? 0))) return false;
  }
  return true;
}

/**
 * The shapes of a sketch node: the main profile, then its other regions and holes — each with its sides' ids (R10a,
 * D86): the node's `sideTags`, or, for a node from before them, new ones in the order its loops run, with `positional`
 * saying which positional wall name (`side<k>`, `region<r>.side<k>`, `hole<h>.side<k>`) each id takes over.
 */
function extractSketchShapes(
  node: SketchNode,
  stored: SketchNode,
  params: Params,
): { shape: SketchShape | null; done: SketchShape[]; positional?: Record<string, string>; band?: SketchBand } {
  // A band sketch (B1) holds only its construction sources; the band comes back resolved, its ids seed the fresh ones.
  if (node.profile === 'band') return { shape: null, done: constructionOf(node), band: node.band };
  if (node.profile === 'text') return { shape: null, done: [...sketchTextsToShapes(node.texts, params), ...constructionOf(node)] };
  // Circles the outline keeps (and derived linear pattern copies) come back on it, not beside it.
  if (node.outline && (node.outline.patterns?.length || node.outline.rules?.some(r => r.kind === 'pcdx' || r.kind === 'pcdy'))) {
    const patErr = linearPatternsProblem(node.outline);
    if (patErr) throw refusal('VALUE', `Sketch linear pattern is invalid: ${patErr}`);
  }
  const attached = node.outline?.circles ?? [], sameCircle = (s: SketchShape | null, c: { c: [number, number]; r: number }) => !!s && s.kind === 'circle' && Math.hypot(c.c[0] - s.c[0], c.c[1] - s.c[1]) < 1e-6 && Math.abs(c.r - s.r) < 1e-6;
  const derived = node.outline ? derivedPatternCircles(node.outline) : [];
  const tags = node.sideTags, positional: Record<string, string> = {};
  let k = nextIdOf(constructionOf(node));
  for (const t of [...(tags?.outer ?? []), ...(tags?.regions ?? []).flat(), ...(tags?.holes ?? []).flat()]) { const m = /^e(\d+)$/.exec(t); if (m) k = Math.max(k, Number(m[1]) + 1); }
  const idsFor = (n: number, given: string[] | undefined, name: (i: number) => string) => {
    if (given?.length === n) return [...given];
    const out = Array.from({ length: n }, () => `e${k++}`);
    out.forEach((t, i) => { positional[name(i)] = `side[${t}]`; });
    return out;
  };
  const main = authoredSlot(stored) ?? mainShape(node), outer = idsFor(loopOf(node, params).length, tags?.outer, i => `side${i}`);
  const regions = (node.regions ?? []).map((loop, r) => {
    const ids = idsFor(loop.length, tags?.regions?.[r], i => `region${r}.side${i}`);
    return { s: regionShape(stored, r, loop, ids), ids };
  });
  const holes = (node.holes ?? []).map((loop, h) => {
    const ids = idsFor(loop.length, tags?.holes?.[h], i => `hole${h}.side${i}`);
    return { s: holeShape(stored, h, loop, ids), ids };
  });
  const loops = [...regions, ...holes];
  // Native rectangle sides run in canonical order; an authored outline may start at
  // another corner or run clockwise. Reattach its IDs by endpoints, not by array index.
  let authoredOuter = outer;
  if (main?.kind === 'polygon' && node.profile === 'rectangle' && node.outline) {
    const outline: LoopSegment[] = [];
    for (const start of main.points) outline.push({ kind: 'line', start });
    const remapped = tagsOf({ kind: 'rectangle', a: pt(node.min), b: pt(node.max), ids: outer }, outline);
    if (!remapped) throw refusal('VALUE', 'the authored rectangle outline does not match its profile sides');
    authoredOuter = remapped;
  }
  let shape: SketchShape | null = main && { ...main, ids: authoredOuter };
  if (shape?.kind === 'circle' && stored.profile === 'circle' && isDimObject(stored.radius)) {
    const r = stored.radius;
    if (isDimLinear(r) && (r.offset ?? 0) === 0 && Math.abs((r.scale ?? 1) - 0.5) < 1e-9) {
      shape = { ...shape, dimHints: { diameter: r.parameter } };
    } else if (isDimLinear(r) && (r.offset ?? 0) === 0 && (r.scale ?? 1) === 1) {
      shape = { ...shape, dimHints: { radius: r.parameter, diameter: `${r.parameter} * 2` } };
    } else if (isDimExpr(r)) {
      shape = { ...shape, dimHints: { radius: r.expr, diameter: `(${r.expr}) * 2` } };
    }
  } else if (shape?.kind === 'rectangle' && stored.profile === 'rectangle') {
    const rectHints: Record<string, string> = {};
    const extractSpan = (lo: unknown, hi: unknown): string | null => {
      if (isDimLinear(lo) && isDimLinear(hi) && lo.parameter === hi.parameter && (lo.offset ?? 0) === (hi.offset ?? 0) && Math.abs((lo.scale ?? 1) + 0.5) < 1e-9 && Math.abs((hi.scale ?? 1) - 0.5) < 1e-9) {
        return hi.parameter;
      }
      if (typeof lo === 'number' && lo === 0 && isDimLinear(hi) && (hi.offset ?? 0) === 0 && (hi.scale ?? 1) === 1) {
        return hi.parameter;
      }
      if (typeof lo === 'number' && lo === 0 && isDimExpr(hi)) return hi.expr;
      return null;
    };
    const wExpr = extractSpan(stored.min[0], stored.max[0]);
    const hExpr = extractSpan(stored.min[1], stored.max[1]);
    if (wExpr) rectHints.width = wExpr;
    if (hExpr) rectHints.height = hExpr;
    if (Object.keys(rectHints).length) shape = { ...shape, dimHints: rectHints };
  }
  if (shape?.kind === 'polygon' && attached.length) shape = { ...shape, circleIds: attached.map(c => loops.find(x => sameCircle(x.s, c))?.ids[0] ?? `e${k++}`) };
  const done = loops.filter(x => !!x.s
    && !attached.some(c => sameCircle(x.s, c))
    && !derived.some(d => d.sideId === x.ids[0] || sameCircle(x.s, d))).map(x => ({ ...x.s!, ids: x.ids }) as SketchShape);
  const mainOpenPoly = shape?.kind === 'polygon' && !shape.closed ? shape : null;
  const constructionShapes = mainOpenPoly
    ? constructionOf(node).filter(c => !(c.kind === 'polygon' && !c.construction && sameOpenPolygonGeometry(mainOpenPoly, c)))
    : constructionOf(node);
  return { shape, done: [...done, ...sketchTextsToShapes(node.texts, params), ...constructionShapes], ...(Object.keys(positional).length && !tags ? { positional } : {}) };
}

export function sketchShapes(stored: SketchNode, params: Params = {}): {
  shape: SketchShape | null;
  done: SketchShape[];
  positional?: Record<string, string>;
  band?: SketchBand;
  offsets?: SketchOffsetSpec[];
  offsetSeq?: number;
} {
  const node = resolveSketchDims(stored, params);
  const extracted = extractSketchShapes(node, stored.offsets?.length ? node : stored, params);
  if (!stored.offsets?.length) return extracted;
  const taggedAll = tagReopenedOffsetShapes(
    [...(extracted.shape ? [extracted.shape] : []), ...extracted.done],
    node.offsets ?? stored.offsets,
  );
  const shape = extracted.shape ? taggedAll[0] : null;
  const done = extracted.shape ? taggedAll.slice(1) : taggedAll;
  const preservedOffsets = stored.offsets.map((o, idx) => ({
    ...o,
    ...(node.offsets?.[idx]?.tags ? { tags: node.offsets[idx].tags } : {}),
  }));
  return {
    ...extracted,
    shape,
    done,
    offsets: preservedOffsets,
    ...(stored.offsetSeq !== undefined ? { offsetSeq: stored.offsetSeq } : {}),
  };
}
