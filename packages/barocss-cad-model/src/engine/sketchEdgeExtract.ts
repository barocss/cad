// Selective 2D Sketch Edge Extraction (#134).
//
// Extracts one or more selected edge indices from any 2D SketchNode (`rectangle`, `polygon`,
// `loop`, `curve`, or `driven-sketch`) into an ordered open-path `SketchNode` on the exact same
// plane (`plane`, `planeRef`, `on`), ready for `surface-extrude` or `thin-extrude` without
// requiring the user to redraw the edge(s) as a separate open sketch.
import { evaluateCurve, type Curve } from '@barocss/cad';
import { dimNumber } from '../doc/dim';
import type { Dim, DrivenSketchNode, LoopSegment, SketchNode, ThinExtrudeCurveInput } from '../doc/types';
import { getDrivenSketchResolver } from './drivenSketchResolver';
import { refusal } from './refusal';

export type SketchEdgeSource = SketchNode | DrivenSketchNode;

export interface ExtractedSketchEdgeChain {
  readonly kind: 'open-sketch' | 'full-sketch';
  readonly sketch: SketchNode;
  readonly edgeCount: number;
  readonly orderedIndices: readonly number[];
  readonly midpoint2d: readonly [number, number];
}

interface NormalizedEdge {
  readonly index: number;
  readonly segment: LoopSegment;
  readonly start: [number, number];
  readonly end: [number, number];
  readonly endDim: [Dim, Dim];
}

interface NormalizedCurve {
  readonly index: number;
  readonly curve: ThinExtrudeCurveInput;
  readonly start: [number, number];
  readonly end: [number, number];
  readonly numericCurve: Curve;
}

const CHAIN_TOL = 1e-4;

function evalCoord(d: Dim, params: Readonly<Record<string, number>>): number {
  const v = typeof d === 'number' ? d : dimNumber(d, params);
  if (!Number.isFinite(v)) {
    throw refusal('VALUE', 'Selected sketch edge contains a non-finite or unresolved dimension expression.');
  }
  return v;
}

function evalPt2(pt: readonly [Dim, Dim], params: Readonly<Record<string, number>>): [number, number] {
  return [evalCoord(pt[0], params), evalCoord(pt[1], params)];
}

function dist2(a: readonly [number, number], b: readonly [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function reverseSegment(edge: NormalizedEdge): NormalizedEdge {
  const seg = edge.segment;
  if (seg.kind === 'line') {
    return {
      index: edge.index,
      segment: { kind: 'line', start: edge.endDim },
      start: edge.end,
      end: edge.start,
      endDim: seg.start,
    };
  }
  if (seg.kind === 'arc') {
    return {
      index: edge.index,
      segment: {
        kind: 'arc',
        start: edge.endDim,
        center: seg.center,
        direction: seg.direction === 'ccw' ? 'cw' : 'ccw',
      },
      start: edge.end,
      end: edge.start,
      endDim: seg.start,
    };
  }
  // NURBS segment: reverse control points, weights, and knots (mapped u -> 1 - u normalized)
  const kMin = seg.knots[0] ?? 0;
  const kMax = seg.knots[seg.knots.length - 1] ?? 1;
  const revKnots = [...seg.knots].reverse().map(k => kMin + kMax - k);
  const revCps = [...seg.controlPoints].reverse();
  const revWeights = seg.weights ? [...seg.weights].reverse() : undefined;
  return {
    index: edge.index,
    segment: {
      kind: 'nurbs',
      start: edge.endDim,
      degree: seg.degree,
      knots: revKnots,
      controlPoints: revCps,
      ...(revWeights ? { weights: revWeights } : {}),
    },
    start: edge.end,
    end: edge.start,
    endDim: seg.start,
  };
}

function toNumericCurve(
  curve: ThinExtrudeCurveInput,
  index: number,
  params: Readonly<Record<string, number>>,
): Curve {
  const { degree, knots, controlPoints, weights } = curve;
  if (!Number.isInteger(degree) || degree < 1) {
    throw refusal('VALUE', `Selected sketch curve ${index} has invalid degree ${String(degree)}.`);
  }
  if (!Array.isArray(controlPoints) || controlPoints.length < degree + 1) {
    throw refusal('VALUE', `Selected sketch curve ${index} must have at least ${degree + 1} control points.`);
  }
  if (!Array.isArray(knots) || knots.length !== controlPoints.length + degree + 1) {
    throw refusal('VALUE', `Selected sketch curve ${index} has invalid knot vector length.`);
  }
  if (!Array.isArray(weights) || weights.length !== controlPoints.length) {
    throw refusal('VALUE', `Selected sketch curve ${index} has mismatched weights length.`);
  }
  for (let i = 0; i < knots.length; i++) {
    if (!Number.isFinite(knots[i]) || (i > 0 && knots[i] < knots[i - 1])) {
      throw refusal('VALUE', `Selected sketch curve ${index} has non-monotonic or non-finite knots.`);
    }
  }
  for (let i = 0; i < weights.length; i++) {
    if (!Number.isFinite(weights[i]) || weights[i] <= 0) {
      throw refusal('VALUE', `Selected sketch curve ${index} has non-positive or non-finite weight.`);
    }
  }
  const numCps: [number, number, number][] = controlPoints.map(cp => [
    evalCoord(cp[0], params),
    evalCoord(cp[1], params),
    evalCoord(cp[2], params),
  ]);
  return {
    kind: 'curve',
    id: `sketch_edge_${index}`,
    degree,
    knots: [...knots],
    controlPoints: numCps,
    weights: [...weights],
  };
}

function reverseCurveInput(item: NormalizedCurve): NormalizedCurve {
  const c = item.curve;
  const kMin = c.knots[0] ?? 0;
  const kMax = c.knots[c.knots.length - 1] ?? 1;
  const revKnots = [...c.knots].reverse().map(k => kMin + kMax - k);
  const revCps = [...c.controlPoints].reverse();
  const revWeights = [...c.weights].reverse();
  const revNumCps = [...item.numericCurve.controlPoints].reverse();
  return {
    index: item.index,
    curve: {
      degree: c.degree,
      knots: revKnots,
      controlPoints: revCps,
      weights: revWeights,
    },
    start: item.end,
    end: item.start,
    numericCurve: {
      ...item.numericCurve,
      knots: revKnots,
      controlPoints: revNumCps,
      weights: revWeights,
    },
  };
}

function planeFieldsOf(source: SketchEdgeSource): Pick<SketchNode, 'plane' | 'planeRef' | 'on'> {
  const out: { plane?: SketchNode['plane']; planeRef?: number; on?: SketchNode['on'] } = {};
  if (source.plane !== undefined) out.plane = source.plane;
  if ('planeRef' in source && source.planeRef !== undefined) out.planeRef = source.planeRef;
  if (source.on !== undefined) out.on = source.on;
  return out;
}

function normalizedEdgesOf(
  source: SketchNode,
  params: Readonly<Record<string, number>>,
): { edges: NormalizedEdge[]; isClosedSource: boolean } | { curves: NormalizedCurve[]; isClosedSource: boolean } {
  switch (source.profile) {
    case 'rectangle': {
      const [x0, y0] = source.min;
      const [x1, y1] = source.max;
      const corners: [Dim, Dim][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      const pts = corners.map(c => evalPt2(c, params));
      const edges: NormalizedEdge[] = corners.map((c, i) => ({
        index: i,
        segment: { kind: 'line', start: c },
        start: pts[i],
        end: pts[(i + 1) % 4],
        endDim: corners[(i + 1) % 4],
      }));
      return { edges, isClosedSource: true };
    }
    case 'polygon': {
      const closed = source.closed !== false;
      const n = source.points.length;
      const edgeCount = closed ? n : Math.max(0, n - 1);
      const pts = source.points.map(p => evalPt2(p, params));
      const edges: NormalizedEdge[] = [];
      for (let i = 0; i < edgeCount; i++) {
        const j = (i + 1) % n;
        edges.push({
          index: i,
          segment: { kind: 'line', start: source.points[i] },
          start: pts[i],
          end: pts[j],
          endDim: source.points[j],
        });
      }
      return { edges, isClosedSource: closed };
    }
    case 'loop': {
      const closed = source.closed !== false;
      const segs = source.segments;
      const n = segs.length;
      const edges: NormalizedEdge[] = [];
      for (let i = 0; i < n; i++) {
        const seg = segs[i];
        const endDim: [Dim, Dim] | undefined = i < n - 1
          ? segs[i + 1].start
          : closed
            ? segs[0]?.start
            : source.end;
        if (!endDim) {
          throw refusal('VALUE', `Open loop sketch segment ${i} is missing its endpoint.`);
        }
        edges.push({
          index: i,
          segment: seg,
          start: evalPt2(seg.start, params),
          end: evalPt2(endDim, params),
          endDim,
        });
      }
      return { edges, isClosedSource: closed };
    }
    case 'curve': {
      const curves: NormalizedCurve[] = source.curves.map((c, index) => {
        const numericCurve = toNumericCurve(c, index, params);
        const t0 = numericCurve.knots[numericCurve.degree];
        const t1 = numericCurve.knots[numericCurve.knots.length - 1 - numericCurve.degree];
        let p0: [number, number, number];
        let p1: [number, number, number];
        try {
          p0 = evaluateCurve(numericCurve, t0);
          p1 = evaluateCurve(numericCurve, t1);
        } catch (err) {
          throw refusal('VALUE', `Selected sketch curve ${index} is invalid: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (!Number.isFinite(p0[0]) || !Number.isFinite(p0[1]) || !Number.isFinite(p1[0]) || !Number.isFinite(p1[1])) {
          throw refusal('VALUE', `Selected sketch curve ${index} evaluated to non-finite endpoints.`);
        }
        return {
          index,
          curve: c,
          start: [p0[0], p0[1]],
          end: [p1[0], p1[1]],
          numericCurve,
        };
      });
      return { curves, isClosedSource: source.closed === true };
    }
    default:
      throw refusal(
        'VALUE',
        `Selective edge extraction is supported for rectangle, polygon, loop, and curve sketches (got "${source.profile}").`,
      );
  }
}

/** Returns the number of selectable edges on a 2D sketch node (0 for non-edge profiles such as circle/text). */
export function sketchEdgeCount(source: SketchEdgeSource): number {
  if (source.kind === 'driven-sketch') return source.seed.segments.length;
  switch (source.profile) {
    case 'rectangle': return 4;
    case 'polygon': return source.closed === false ? Math.max(0, source.points.length - 1) : source.points.length;
    case 'loop': return source.segments.length;
    case 'curve': return source.curves.length;
    default: return 0;
  }
}

function dedupeEdgeIndices(edgeIndices: readonly number[], totalCount: number): number[] {
  if (!Array.isArray(edgeIndices) || edgeIndices.length === 0) {
    throw refusal('VALUE', 'edgeIndices must contain at least one non-negative sketch edge index.');
  }
  const seen = new Set<number>();
  const out: number[] = [];
  for (const idx of edgeIndices) {
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= totalCount) {
      throw refusal('VALUE', `Sketch edge index ${String(idx)} is out of range (sketch has ${totalCount} edges: 0..${Math.max(0, totalCount - 1)}).`);
    }
    if (!seen.has(idx)) {
      seen.add(idx);
      out.push(idx);
    }
  }
  return out;
}

/** Chains an arbitrary subset of edges or curves into a single contiguous ordered sequence (handling wrap-around & reversals). */
function orderChain<T extends { readonly start: [number, number]; readonly end: [number, number] }>(
  picked: readonly T[],
  reverse: (item: T) => T,
): T[] {
  if (picked.length <= 1) return [...picked];
  const remaining = [...picked];
  const chain: T[] = [remaining.shift()!];

  let progress = true;
  while (remaining.length > 0 && progress) {
    progress = false;
    const head = chain[0];
    const tail = chain[chain.length - 1];
    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      if (dist2(tail.end, cand.start) <= CHAIN_TOL) {
        chain.push(cand);
        remaining.splice(i, 1);
        progress = true;
        break;
      }
      if (dist2(tail.end, cand.end) <= CHAIN_TOL) {
        chain.push(reverse(cand));
        remaining.splice(i, 1);
        progress = true;
        break;
      }
      if (dist2(cand.end, head.start) <= CHAIN_TOL) {
        chain.unshift(cand);
        remaining.splice(i, 1);
        progress = true;
        break;
      }
      if (dist2(cand.start, head.start) <= CHAIN_TOL) {
        chain.unshift(reverse(cand));
        remaining.splice(i, 1);
        progress = true;
        break;
      }
    }
  }

  if (remaining.length > 0) {
    throw refusal(
      'VALUE',
      'Selected sketch edges must form a single connected chain (select adjacent edges or extrude disconnected edges separately).',
    );
  }
  return chain;
}

function midpointOfChain(chain: readonly NormalizedEdge[]): [number, number] {
  const midEdge = chain[Math.floor(chain.length / 2)];
  return [
    (midEdge.start[0] + midEdge.end[0]) / 2,
    (midEdge.start[1] + midEdge.end[1]) / 2,
  ];
}

function midpointOfCurve(curve: NormalizedCurve): [number, number] {
  const nc = curve.numericCurve;
  const t0 = nc.knots[nc.degree];
  const t1 = nc.knots[nc.knots.length - 1 - nc.degree];
  const mid = evaluateCurve(nc, 0.5 * (t0 + t1));
  return [mid[0], mid[1]];
}

/**
 * Extracts `edgeIndices` from `source` into an open-path `SketchNode` on the exact same plane.
 * When every edge of a closed source sketch is selected, returns `kind: 'full-sketch'`.
 */
export function extractSketchEdgeChain(
  source: SketchEdgeSource,
  edgeIndices: readonly number[],
  params: Readonly<Record<string, number>> = {},
): ExtractedSketchEdgeChain {
  let resolvedSource: SketchNode;
  if (source.kind === 'driven-sketch') {
    const resolve = getDrivenSketchResolver();
    if (!resolve) {
      throw refusal('VALUE', 'Driven sketch resolver is unavailable; resolve the driven sketch before edge extraction.');
    }
    resolvedSource = resolve(source, params);
  } else {
    resolvedSource = source;
  }
  const planeFields = planeFieldsOf(resolvedSource);
  const norm = normalizedEdgesOf(resolvedSource, params);

  if ('curves' in norm) {
    const indices = dedupeEdgeIndices(edgeIndices, norm.curves.length);
    const picked = indices.map(i => norm.curves[i]);
    const ordered = orderChain(picked, reverseCurveInput);
    const orderedCurves = ordered.map(c => c.curve);
    const isSingleClosedCurve = ordered.length === 1
      && dist2(ordered[0].start, ordered[0].end) <= CHAIN_TOL
      && ordered[0].numericCurve.controlPoints.some(cp => dist2(ordered[0].start, [cp[0], cp[1]]) > CHAIN_TOL);
    const isClosedLoop = isSingleClosedCurve
      || (ordered.length >= 2 && dist2(ordered[0].start, ordered[ordered.length - 1].end) <= CHAIN_TOL);
    const isFullClosed = norm.isClosedSource && ordered.length === norm.curves.length;
    const closed = isClosedLoop || isFullClosed;
    const sketch: SketchNode = {
      kind: 'sketch',
      profile: 'curve',
      curves: orderedCurves,
      closed,
      ...planeFields,
    };
    const mid = midpointOfCurve(ordered[Math.floor(ordered.length / 2)]);
    return {
      kind: isFullClosed ? 'full-sketch' : 'open-sketch',
      sketch,
      edgeCount: ordered.length,
      orderedIndices: ordered.map(c => c.index),
      midpoint2d: mid,
    };
  }

  const indices = dedupeEdgeIndices(edgeIndices, norm.edges.length);
  const picked = indices.map(i => norm.edges[i]);
  const ordered = orderChain(picked, reverseSegment);
  const mid = midpointOfChain(ordered);

  if (norm.isClosedSource && ordered.length === norm.edges.length) {
    return {
      kind: 'full-sketch',
      sketch: resolvedSource,
      edgeCount: ordered.length,
      orderedIndices: ordered.map(e => e.index),
      midpoint2d: mid,
    };
  }

  const last = ordered[ordered.length - 1];
  const isClosedLoop = ordered.length >= 2 && dist2(ordered[0].start, last.end) <= CHAIN_TOL;
  const openSketch: SketchNode = isClosedLoop
    ? {
        kind: 'sketch',
        profile: 'loop',
        segments: ordered.map(e => e.segment),
        ...planeFields,
      }
    : {
        kind: 'sketch',
        profile: 'loop',
        segments: ordered.map(e => e.segment),
        end: last.endDim,
        closed: false,
        ...planeFields,
      };

  return {
    kind: 'open-sketch',
    sketch: openSketch,
    edgeCount: ordered.length,
    orderedIndices: ordered.map(e => e.index),
    midpoint2d: mid,
  };
}

/** Computes a 2D midpoint on the selected sketch edge(s) for placing 3D drag handles. */
export function sketchEdgeSelectionMidpoint(
  source: SketchEdgeSource,
  edgeIndices: readonly number[],
  params: Readonly<Record<string, number>> = {},
): [number, number] {
  const extracted = extractSketchEdgeChain(source, edgeIndices, params);
  return [extracted.midpoint2d[0], extracted.midpoint2d[1]];
}
