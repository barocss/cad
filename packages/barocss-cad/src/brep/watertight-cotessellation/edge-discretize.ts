import { curveDomain, curveEvaluator } from '../../core/math.js';
import { dot, len, sub, clamp } from '../../core/vec3.js';
import type { Curve, Point } from '../../types.js';
import type { Brep, BrepEdge } from '../brep-core.js';
import { isFiniteNum } from '../../core/kernel-ssot-utils.js';
import { cotessIsLineCurve, cotessPointToSegmentDist3, cotessInputError } from './geometry.js';
import type { EdgeDiscretizationOptions, EdgeFirstDiscretizationResult, DiscretizedEdgeRecord } from './types.js';

function cotessSubdivideCurveAdaptive(
  curve: Curve,
  startPoint: Point | undefined,
  endPoint: Point | undefined,
  maxChordErrorMM: number,
  maxAngleRad: number,
  minCurvedSegments: number,
  maxSegments: number,
): { readonly params: number[]; readonly points: Point[]; readonly maxChordError: number } {
  const [t0, t1] = curveDomain(curve);
  const ev = curveEvaluator(curve);

  if (cotessIsLineCurve(curve)) {
    const p0: Point = startPoint ? [startPoint[0], startPoint[1], startPoint[2]] : ev(t0);
    const p1: Point = endPoint ? [endPoint[0], endPoint[1], endPoint[2]] : ev(t1);
    return { params: [t0, t1], points: [p0, p1], maxChordError: 0 };
  }

  // Polyline (degree 1 with multiple knots): preserve exact knot corners.
  if (curve.degree === 1) {
    const params: number[] = [];
    for (let i = 0; i < curve.knots.length; i++) {
      const k = curve.knots[i];
      if (params.length === 0 || params[params.length - 1] !== k) params.push(k);
    }
    const pts = params.map((t) => ev(t));
    if (startPoint && pts.length > 0) pts[0] = [startPoint[0], startPoint[1], startPoint[2]];
    if (endPoint && pts.length > 1) pts[pts.length - 1] = [endPoint[0], endPoint[1], endPoint[2]];
    return { params, points: pts, maxChordError: 0 };
  }

  // Start with uniform seed parameters at `minCurvedSegments` so closed/symmetric arcs never miss curvature.
  const initSegs = clamp(minCurvedSegments, 2, maxSegments);
  let params: number[] = [];
  for (let i = 0; i <= initSegs; i++) {
    params.push(i === initSegs ? t1 : t0 + ((t1 - t0) * i) / initSegs);
  }

  let measuredMaxChord = 0;
  for (let pass = 0; pass < 10; pass++) {
    const nextParams: number[] = [params[0]];
    let subdivided = false;
    measuredMaxChord = 0;

    for (let i = 0; i < params.length - 1; i++) {
      const ta = params[i];
      const tb = params[i + 1];
      const tm = 0.5 * (ta + tb);
      const pa = ev(ta);
      const pb = ev(tb);
      const pm = ev(tm);

      const chordDist = cotessPointToSegmentDist3(pm, pa, pb).dist;
      if (chordDist > measuredMaxChord) measuredMaxChord = chordDist;

      // Tangent angle estimate across [ta, tm] and [tm, tb]
      const v1 = sub(pm, pa);
      const v2 = sub(pb, pm);
      const l1 = len(v1);
      const l2 = len(v2);
      let turnAngle = 0;
      if (l1 > 1e-12 && l2 > 1e-12) {
        const c = clamp(dot(v1, v2) / (l1 * l2), -1, 1);
        turnAngle = Math.acos(c);
      }

      const needsSplit =
        (chordDist > maxChordErrorMM || turnAngle > maxAngleRad) &&
        nextParams.length + (params.length - i) <= maxSegments;

      if (needsSplit) {
        nextParams.push(tm);
        subdivided = true;
      }
      nextParams.push(tb);
    }

    params = nextParams;
    if (!subdivided || params.length - 1 >= maxSegments) break;
  }

  const pts = params.map((t) => ev(t));
  if (startPoint && pts.length > 0) pts[0] = [startPoint[0], startPoint[1], startPoint[2]];
  if (endPoint && pts.length > 1) pts[pts.length - 1] = [endPoint[0], endPoint[1], endPoint[2]];

  return { params, points: pts, maxChordError: measuredMaxChord };
}

/**
 * Edge-First Discretization Pass:
 * Samples every B-Rep `Edge` ONCE according to chordal and angular error bounds, assigning
 * globally shared vertex indices so adjacent faces always receive bit-identical boundary vertices.
 */
export function discretizeBrepEdgesFirst(
  brep: Brep,
  options: EdgeDiscretizationOptions = {},
): EdgeFirstDiscretizationResult {
  if (!brep || brep.format !== 'barocss-brep' || !Array.isArray(brep.edges)) {
    throw cotessInputError('brep must be a valid barocss-brep');
  }

  const maxChordErrorMM =
    isFiniteNum(options.maxChordErrorMM) && options.maxChordErrorMM > 0
      ? options.maxChordErrorMM
      : 0.05;
  const maxAngleRad =
    isFiniteNum(options.maxAngleRad) && options.maxAngleRad > 0
      ? options.maxAngleRad
      : Math.PI / 16;
  const minCurvedSegments =
    isFiniteNum(options.minCurvedSegments) && options.minCurvedSegments >= 2
      ? Math.floor(options.minCurvedSegments)
      : 4;
  const maxSegmentsPerEdge =
    isFiniteNum(options.maxSegmentsPerEdge) && options.maxSegmentsPerEdge >= 2
      ? Math.floor(options.maxSegmentsPerEdge)
      : 256;

  const vertices: Point[] = [];
  const brepVertexToGlobal = new Map<string, number>();
  const vertexPointById = new Map<string, Point>();

  for (let i = 0; i < brep.vertices.length; i++) {
    const v = brep.vertices[i];
    const p: Point = [v.point[0], v.point[1], v.point[2]];
    vertexPointById.set(v.id, p);
    brepVertexToGlobal.set(v.id, vertices.length);
    vertices.push(p);
  }

  const edges: DiscretizedEdgeRecord[] = [];
  const edgeById = new Map<string, DiscretizedEdgeRecord>();
  let totalEdgeSamples = 0;
  let worstChord = 0;

  for (let i = 0; i < brep.edges.length; i++) {
    const edge: BrepEdge = brep.edges[i];
    const vStart = edge.vertices[0];
    const vEnd = edge.vertices[1];
    const pStart = vertexPointById.get(vStart);
    const pEnd = vertexPointById.get(vEnd);

    const disc = cotessSubdivideCurveAdaptive(
      edge.curve,
      pStart,
      pEnd,
      maxChordErrorMM,
      maxAngleRad,
      minCurvedSegments,
      maxSegmentsPerEdge,
    );

    const globalIds: number[] = [];
    for (let k = 0; k < disc.points.length; k++) {
      if (k === 0 && brepVertexToGlobal.has(vStart)) {
        globalIds.push(brepVertexToGlobal.get(vStart)!);
      } else if (k === disc.points.length - 1 && brepVertexToGlobal.has(vEnd)) {
        globalIds.push(brepVertexToGlobal.get(vEnd)!);
      } else {
        globalIds.push(vertices.length);
        vertices.push(disc.points[k]);
      }
    }

    if (disc.maxChordError > worstChord) worstChord = disc.maxChordError;
    totalEdgeSamples += disc.points.length;

    const record: DiscretizedEdgeRecord = {
      edgeId: edge.id,
      startVertexId: vStart,
      endVertexId: vEnd,
      parameters: disc.params,
      points: disc.points,
      globalVertexIds: globalIds,
      maxMeasuredChordErrorMM: disc.maxChordError,
      segmentCount: Math.max(0, disc.points.length - 1),
    };
    edges.push(record);
    edgeById.set(edge.id, record);
  }

  return {
    vertices,
    edges,
    edgeById,
    totalEdgeSamples,
    uniqueVertexCount: vertices.length,
    maxChordErrorMM: worstChord,
  };
}
