import { curveDomain, surfaceDomain } from '../core/math.js';
import { dist } from '../core/vec3.js';
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { affinePlaneInverse } from './affine-plane-binding.js';
import type { booleanAnalyticTraced } from './analytic-boolean.js';
import { checkBrep, type Brep, type BrepEdge, type BrepFace, type BrepVertex } from './brep-core.js';
import { measureBrepEdgeContinuity } from './edge-continuity.js';
import { fitQuarterSweepTorusPcurve } from './quarter-sweep-contact-uv.js';
import { sameSurfaceChart } from './surface-chart-identity.js';

const ROUNDING = 512 * Number.EPSILON;
type Trace = ReturnType<typeof booleanAnalyticTraced>;
type Range = readonly [number, number];

function coefficientsMatch(edge: Curve, piece: Curve, roundoff: number, tolerance: number): boolean {
  if (edge.degree !== piece.degree || edge.knots.length !== piece.knots.length
    || edge.controlPoints.length !== piece.controlPoints.length || edge.weights.length !== piece.weights.length) return false;
  const [a, b] = curveDomain(edge), [c, d] = curveDomain(piece);
  return a < b && c < d && edge.knots.every((k, i) => Math.abs((k - a) / (b - a) - (piece.knots[i] - c) / (d - c)) <= ROUNDING)
    && edge.weights.every((w, i) => w > 0 && Number.isFinite(w) && piece.weights[i] > 0 && Number.isFinite(piece.weights[i])
      && Math.abs(w / edge.weights[0] - piece.weights[i] / piece.weights[0]) <= ROUNDING)
    && edge.controlPoints.every((p, i) => dist(p, piece.controlPoints[i]) <=
      // The Boolean replaces only the two end poles by its stitched native vertices.
      (i === 0 || i === edge.controlPoints.length - 1 ? tolerance : roundoff));
}

/** Recover the original boundary interval from the complete interior knot sequence, then verify every coefficient. */
function matchedBoundaryPiece(edge: Curve, boundary: Curve, roundoff: number, tolerance: number): Curve | undefined {
  const [lo, hi] = curveDomain(boundary), [a, b] = curveDomain(edge);
  if (!(a < b && lo < hi) || edge.degree !== 3 || boundary.degree !== 3) return;
  const attempts: Range[] = [[lo, hi]];
  const interior = edge.knots.filter(k => k > a && k < b).map(k => (k - a) / (b - a));
  const source = boundary.knots.filter(k => k > lo && k < hi);
  if (interior.length >= 2 && interior[0] < interior[interior.length - 1]) {
    for (let i = 0; i + interior.length <= source.length; i++) {
      const span = (source[i + interior.length - 1] - source[i]) / (interior[interior.length - 1] - interior[0]);
      const start = source[i] - interior[0] * span, end = start + span;
      const knotRoundoff = ROUNDING * Math.max(1, Math.abs(lo), Math.abs(hi), hi - lo);
      if (start < lo - knotRoundoff || end > hi + knotRoundoff || !(start < end)) continue;
      attempts.push([Math.max(lo, start), Math.min(hi, end)]);
    }
  }
  for (const range of attempts) {
    const piece = curvePiece(boundary, range[0], range[1], edge.id);
    if (coefficientsMatch(edge, piece, roundoff, tolerance)) return piece;
  }
}

function endpointsMatch(curve: Curve, vertices: readonly [BrepVertex, BrepVertex], tolerance: number): boolean {
  return dist(curve.controlPoints[0], vertices[0].point) <= tolerance
    && dist(curve.controlPoints.at(-1)!, vertices[1].point) <= tolerance;
}

function restoreWholeBoundary(
  piece: Curve, boundary: Curve, vertices: readonly [BrepVertex, BrepVertex], roundoff: number, stitchTolerance: number,
): Curve {
  if (!endpointsMatch(boundary, vertices, roundoff)) return piece;
  const [lo, hi] = curveDomain(boundary), [start, end] = curveDomain(piece);
  // Restore only source tails contained in the existing stitch tolerance, using their positive-weight hulls.
  const tails = [{ from: lo, to: start, vertex: vertices[0] }, { from: end, to: hi, vertex: vertices[1] }];
  for (const { from, to, vertex } of tails) {
    if (from === to) continue;
    const tail = curvePiece(boundary, from, to, piece.id);
    if (tail.weights.some(w => !(w > 0 && Number.isFinite(w)))
      || tail.controlPoints.some(p => !(dist(p, vertex.point) <= stitchTolerance))) return piece;
  }
  return { ...boundary, id: piece.id };
}

function blendBinding(
  edge: BrepEdge, vertices: readonly [BrepVertex, BrepVertex], surface: Surface, roundoff: number, tolerance: number,
): { curve: Curve; pcurve: Curve } | undefined {
  const stitchTolerance = Math.min(edge.tolerance, vertices[0].tolerance, vertices[1].tolerance);
  const { u, v } = surfaceDomain(surface), [a, b] = curveDomain(edge.curve);
  if (!(Number.isFinite(stitchTolerance) && stitchTolerance > 0) || !endpointsMatch(edge.curve, vertices, tolerance)) return;
  if (surface.degreeU !== 2 || surface.degreeV !== 3 || surface.controlPoints.length !== 3
    || !surface.knotsU.slice(0, 3).every(k => k === u[0]) || !surface.knotsU.slice(-3).every(k => k === u[1])
    || !surface.knotsV.slice(0, 4).every(k => k === v[0]) || !surface.knotsV.slice(-4).every(k => k === v[1])) return;
  const matches: { curve: Curve; pcurve: Curve }[] = [];
  for (const row of [0, 2]) {
    const boundary: Curve = { kind: 'curve', id: 'quarter_fillet_boundary', degree: 3, knots: surface.knotsV,
      controlPoints: surface.controlPoints[row], weights: surface.weights[row] };
    for (const reversed of [false, true]) {
      const oriented = reversed ? curveReversed(boundary) : boundary;
      const trimmed = matchedBoundaryPiece(edge.curve, oriented, roundoff, stitchTolerance);
      if (!trimmed) continue;
      const piece = restoreWholeBoundary(trimmed, oriented, vertices, roundoff, stitchTolerance);
      if (!endpointsMatch(piece, vertices, tolerance)) continue;
      const original = (t: number) => reversed ? v[0] + v[1] - t : t;
      const [lo, hi] = curveDomain(piece);
      const knots = piece.knots.map(k => k === lo ? a : k === hi ? b : a + (b - a) * ((k - lo) / (hi - lo)));
      const curve = Object.assign({}, piece, { knots });
      const pcurve: Curve = { kind: 'curve', id: 'pcurve', degree: 1, knots: [a, a, b, b],
        controlPoints: [[u[row === 0 ? 0 : 1], original(lo), 0], [u[row === 0 ? 0 : 1], original(hi), 0]], weights: [1, 1] };
      matches.push({ curve, pcurve });
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
}

function planarBinding(edge: Curve, surface: Surface, tolerance: number): Curve | undefined {
  if (edge.weights.some(w => !(w > 0 && Number.isFinite(w)))
    || !(surface.weights[0]?.[0] > 0 && Number.isFinite(surface.weights[0][0]))) return;
  const inverse = affinePlaneInverse(surface, tolerance / 2);
  if (!inverse) return;
  const points = edge.controlPoints.map(inverse);
  if (!points.every((p): p is Point => p !== undefined)) return;
  return { kind: 'curve', id: 'pcurve', degree: edge.degree, knots: [...edge.knots], controlPoints: points, weights: [...edge.weights] };
}

/** Persist both contacts of every proved rolling patch. Incomplete provenance or a failed binding leaves the result unchanged. */
export function bindQuarterSweepFilletContacts(stock: Brep, tool: Brep, capId: string, trace: Trace): Brep {
  const result = trace.brep, cap = stock.faces.find(f => f.id === capId);
  const blends = tool.faces.filter(f => f.name === `${tool.source.id}.face`);
  if (!trace.complete || trace.faceSources.size !== result.faces.length || !cap || cap.surface.kind !== 'surface'
    || blends.length === 0 || blends.some(f => f.surface.kind !== 'surface')) return result;
  const extent = Math.max(1, geometryScaleMM(result.vertices.map(v => v.point))), roundoff = ROUNDING * extent;
  const original = (face: BrepFace, operand: 0 | 1, allowed: readonly BrepFace[]) => {
    const sources = trace.faceSources.get(face.id);
    if (!sources?.complete || sources.sources.length !== 1 || sources.sources[0].operand !== operand) return;
    return allowed.find(f => f.id === sources.sources[0].faceId);
  };
  const currentBlends = result.faces.flatMap(face => {
    const source = original(face, 1, blends);
    return source ? [{ face, source }] : [];
  });
  if (currentBlends.length !== blends.length || new Set(currentBlends.map(b => b.source.id)).size !== blends.length) return result;
  const loops = new Map(result.loops.map(loop => [loop.id, loop]));
  const owners = new Map(result.faces.flatMap(face => face.loops.map(id => [id, face] as const)));
  const uses = new Map(result.coedges.map(use => [use.id, use]));
  const edges = new Map(result.edges.map(edge => [edge.id, edge]));
  const vertices = new Map(result.vertices.map(vertex => [vertex.id, vertex]));
  const staged = new Map<string, Curve>();
  const changedEdges = new Map<string, Curve>();
  for (const { face, source } of currentBlends) {
    if (face.surface.kind !== 'surface' || source.surface.kind !== 'surface' || face.sense === source.sense
      || !sameSurfaceChart(face.surface, source.surface) || face.loops.length !== 1) return result;
    const loop = loops.get(face.loops[0]);
    if (!loop || loop.face !== face.id || loop.kind !== 'outer') return result;
    const contacts = new Set<string>();
    for (const id of loop.coedges) {
      const blendUse = uses.get(id), supportUse = blendUse?.twin ? uses.get(blendUse.twin) : undefined;
      const edge = blendUse && edges.get(blendUse.edge), support = supportUse && owners.get(supportUse.loop);
      if (!blendUse || !supportUse || !edge || !support || support === face || blendUse.loop !== loop.id
        || supportUse.twin !== id || supportUse.edge !== edge.id || blendUse.sense === supportUse.sense) return result;
      const oldSupport = original(support, 0, stock.faces);
      if (!oldSupport) continue; // Adjacent blend patches keep their existing section seam.
      if (support.surface.kind !== 'surface' || oldSupport.surface.kind !== 'surface' || support.sense !== oldSupport.sense
        || blendUse.pcurve || supportUse.pcurve || contacts.has(oldSupport.id)
        || !(Number.isFinite(edge.tolerance) && edge.tolerance > 0)) return result;
      const tolerance = Math.min(edge.tolerance, linearToleranceMM(extent));
      if (oldSupport.id !== capId && !sameSurfaceChart(support.surface, oldSupport.surface)) return result;
      const start = vertices.get(edge.vertices[0]), end = vertices.get(edge.vertices[1]);
      if (!start || !end) return result;
      const binding = blendBinding(edge, [start, end], face.surface, roundoff, tolerance);
      if (!binding || staged.has(blendUse.id) || staged.has(supportUse.id) || changedEdges.has(edge.id)) return result;
      // Stitching can move the end poles within tolerance and still spoil the derivative. Use
      // the matched native blend boundary on the same canonical domain and retain the vertices.
      const supportCurve = oldSupport.id === capId ? planarBinding(binding.curve, support.surface, tolerance)
        : fitQuarterSweepTorusPcurve(binding.curve, support.surface, tolerance);
      if (!supportCurve) return result;
      staged.set(blendUse.id, binding.pcurve); staged.set(supportUse.id, supportCurve);
      changedEdges.set(edge.id, binding.curve);
      contacts.add(oldSupport.id);
    }
    if (contacts.size !== 2 || !contacts.has(capId)) return result;
  }
  const coedges = result.coedges.map(use => {
    const pcurve = staged.get(use.id);
    return pcurve ? Object.assign({}, use, { pcurve }) : use;
  });
  const rebound = { ...result, coedges, edges: result.edges.map(edge => {
    const curve = changedEdges.get(edge.id);
    return curve ? Object.assign({}, edge, { curve }) : edge;
  }) };
  if (!checkBrep(rebound, { strict: true }).valid) return result;
  // The stored pair must also pass the canonical continuity reader after Boolean endpoint stitching.
  for (const id of changedEdges.keys()) if (measureBrepEdgeContinuity(rebound, id).status !== 'measured') return result;
  return rebound;
}
