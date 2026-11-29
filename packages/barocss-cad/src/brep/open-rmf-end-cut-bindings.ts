import { curveDomain, evaluateSurface, surfaceDomain } from '../core/math.js';
import { maxOf, minOf } from '../core/extent.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { affinePlaneInverse } from './affine-plane-binding.js';
import { checkBrep, lineCurve, type Brep, type BrepCoedge, type BrepEdge, type BrepFace } from './brep-core.js';

interface Sources {
  readonly complete: boolean;
  readonly faceSources: ReadonlyMap<string, {
    readonly complete: boolean;
    readonly sources: readonly { readonly operand: 0 | 1; readonly faceId: string }[];
  }>;
}
interface Plane { origin: Point; normal: Point; face: BrepFace }
interface Seam { pcurve: Curve; end: number }
const angular = 1024 * Number.EPSILON;
const distance = (a: Point, b: Point) => len(sub(a, b));
const sameNumbers = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const samePoints = (a: readonly Point[], b: readonly Point[]) => a.length === b.length && a.every((p, i) => sameNumbers(p, b[i]));

/** Cheap selection only. The whole source, tool, result and edge checks below remain mandatory. */
export function openRmfEndCutCandidate(a: Brep, b: Brep): boolean {
  return a.source.family === 'sweep-curve' && a.bodies.length === 1 && a.bodies[0].kind === 'solid' && a.shells.length === 1
    && a.faces.length === 6 && a.loops.length === 6 && a.coedges.length === 24 && a.edges.length === 12 && a.vertices.length === 8
    && a.faces.filter(face => face.surface.kind === 'surface' && face.surface.degreeU === 1 && face.surface.degreeV === 5).length === 4
    && a.coedges.every(use => use.pcurve) && b.bodies.length === 1 && b.bodies[0].kind === 'solid' && b.shells.length === 1
    && b.faces.length === 6 && b.loops.length === 6 && b.coedges.length === 24 && b.edges.length === 12 && b.vertices.length === 8;
}

function sameChart(a: Surface, b: Surface): boolean {
  return a.degreeU === b.degreeU && a.degreeV === b.degreeV && sameNumbers(a.knotsU, b.knotsU) && sameNumbers(a.knotsV, b.knotsV)
    && a.weights.length === b.weights.length && a.weights.every((row, i) => sameNumbers(row, b.weights[i]))
    && a.controlPoints.length === b.controlPoints.length && a.controlPoints.every((row, i) => samePoints(row, b.controlPoints[i]));
}

function planeOf(face: BrepFace, roundoff: number): Plane | undefined {
  const s = face.surface;
  if (s.kind !== 'surface' || s.degreeU !== 1 || s.degreeV !== 1 || s.controlPoints.length !== 2
    || s.controlPoints.some(row => row.length !== 2) || s.weights.some(row => row.some(w => w !== 1))) return;
  const [[o, v], [u, uv]] = s.controlPoints, a = sub(u, o), b = sub(v, o);
  if (len(a) <= roundoff || len(b) <= roundoff || len(cross(a, b)) <= roundoff * Math.max(len(a), len(b))
    || distance(sub(uv, v), a) > roundoff) return;
  return { face, origin: o, normal: scale(unit(cross(a, b)), face.sense === 'forward' ? 1 : -1) };
}
const signed = (plane: Plane, p: Point) => dot(sub(p, plane.origin), plane.normal);

/** Six complete, outward, rectangular box supports; no infinite halfspace replacement. */
function readBox(b: Brep, roundoff: number): Plane[] | undefined {
  if (!b.shells[0].closed || !checkBrep(b, { strict: true }).valid || b.faces.some(f => f.loops.length !== 1)) return;
  const planes = b.faces.map(face => planeOf(face, roundoff));
  if (planes.some(p => !p)) return;
  const out = planes as Plane[];
  for (const plane of out) {
    const peers = out.filter(p => p !== plane).map(p => dot(p.normal, plane.normal));
    if (peers.filter(v => Math.abs(v + 1) <= angular).length !== 1 || peers.filter(v => Math.abs(v) <= angular).length !== 4
      || b.vertices.some(v => signed(plane, v.point) > roundoff)
      || b.vertices.filter(v => Math.abs(signed(plane, v.point)) <= roundoff).length !== 4) return;
    const loop = b.loops.find(l => l.id === plane.face.loops[0]);
    if (!loop || loop.kind !== 'outer' || loop.coedges.length !== 4) return;
    const s = plane.face.surface as Surface;
    if (s.controlPoints.flat().some(p => !b.vertices.some(v => distance(v.point, p) <= roundoff))) return;
  }
  if (b.vertices.some(v => out.filter(p => Math.abs(signed(p, v.point)) <= roundoff).length !== 3)) return;
  for (const edge of b.edges) {
    const c = edge.curve;
    if (c.degree !== 1 || c.controlPoints.length !== 2 || c.weights.some(w => w !== 1)
      || !edge.vertices.every((id, i) => b.vertices.some(v => v.id === id && distance(v.point, c.controlPoints[i]) <= roundoff))) return;
  }
  return out;
}

function chartCurve(s: Surface, row: number): Curve {
  return { kind: 'curve', id: 'source-boundary', degree: 5, knots: s.knotsV, weights: s.weights[row], controlPoints: s.controlPoints[row] };
}
function uvLine(edge: Curve, a: Point, b: Point): Curve {
  const [lo, hi] = curveDomain(edge);
  return { kind: 'curve', id: 'pcurve', degree: 1, knots: [lo, lo, hi, hi], controlPoints: [a, b], weights: [1, 1] };
}

/** Recover the actual affine parameter map from every retained internal knot and compare every pole. */
function seamBinding(edge: Curve, surface: Surface, allowance: number): Seam | undefined {
  const p = 5, n = edge.controlPoints.length, own = edge.knots.slice(p + 1, n), original = surface.knotsV.slice(p + 1, surface.controlPoints[0].length);
  if (edge.degree !== p || n !== surface.controlPoints[0].length || own.length < 2 || edge.weights.some(w => w !== 1)) return;
  const matches: Seam[] = [];
  for (const row of [0, 1]) for (const direction of [1, -1]) {
    const corresponding = direction === 1 ? original : original.slice().reverse();
    const beta = (corresponding.at(-1)! - corresponding[0]) / (own.at(-1)! - own[0]);
    const offset = corresponding[0] - beta * own[0], [lo, hi] = curveDomain(edge);
    let first = offset + beta * lo, last = offset + beta * hi;
    if (Math.abs(Math.min(first, last)) > angular || !(Math.max(first, last) > .5 && Math.max(first, last) < 1 - angular)) continue;
    if (first < last) first = 0; else last = 0;
    const end = Math.max(first, last), source = chartCurve(surface, row);
    let piece = curvePiece(source, 0, end, 'retained-boundary');
    if (direction < 0) piece = curveReversed(piece);
    if (piece.controlPoints.length !== n || piece.knots.length !== edge.knots.length) continue;
    const [a, b] = curveDomain(piece), normalized = piece.knots.map(k => lo + (hi - lo) * (k - a) / (b - a));
    const knotGap = maxOf(normalized.map((k, i) => Math.abs(k - edge.knots[i]))) / (hi - lo);
    const distinct = Array.from(new Set(normalized)), minimumSpan = minOf(distinct.slice(1).map((k, i) => (k - distinct[i]) / (hi - lo)));
    if (!(minimumSpan > 1e-4 && knotGap <= angular)) continue;
    const poleGap = maxOf(piece.controlPoints.map((point, i) => distance(point, edge.controlPoints[i])));
    const diameter = maxOf(piece.controlPoints.map(point => distance(point, piece.controlPoints[0]))) * 2;
    // A conservative de Boor perturbation allowance. All positive spans stay separated, and the
    // same bounded coefficients are checked on both sides of each moved knot.
    const knotAllowance = 16 * p * diameter * knotGap / minimumSpan;
    if (!(poleGap + knotAllowance <= allowance)) continue;
    matches.push({ pcurve: uvLine(edge, [row, first, 0], [row, last, 0]), end });
  }
  if (matches.length === 1) return matches[0];
}

/** Same native basis and positive weights: the maximum pole residual bounds the entire mapped edge. */
function rulingBinding(edge: Curve, s: Surface, at: number, allowance: number): Curve | undefined {
  if (!edge.weights.every(w => w > 0) || edge.controlPoints.length > 64) return;
  const { u } = surfaceDomain(s), a = evaluateSurface(s, u[0], at), b = evaluateSurface(s, u[1], at), d = sub(b, a), dd = dot(d, d);
  if (!(dd > allowance * allowance)) return;
  const points: Point[] = [];
  for (const pole of edge.controlPoints) {
    const fraction = dot(sub(pole, a), d) / dd;
    if (fraction < -angular || fraction > 1 + angular) return;
    const withinChart = Math.max(0, Math.min(1, fraction));
    if (distance(pole, add(a, scale(d, withinChart))) > allowance) return;
    points.push([u[0] + (u[1] - u[0]) * withinChart, at, 0]);
  }
  return { ...edge, id: 'pcurve', controlPoints: points };
}
function planeBinding(edge: Curve, surface: Surface, allowance: number): Curve | undefined {
  if (!edge.weights.every(w => w > 0) || edge.controlPoints.length > 64) return;
  const inverse = affinePlaneInverse(surface, allowance);
  if (!inverse) return;
  const points = edge.controlPoints.map(inverse);
  if (points.every((p): p is Point => p !== undefined)) return { ...edge, id: 'pcurve', controlPoints: points };
}

function keepOrBind(use: BrepCoedge, pcurve: Curve): BrepCoedge {
  return use.pcurve ? use : { ...use, pcurve };
}

/** Bound the geometric locus of a marched cubic. Its parameter speed can change. */
export function straightRimCurve(curve: Curve, a: Point, b: Point, allowance: number, roundoff: number): Curve | undefined {
  const poles = curve.controlPoints, [lo, hi] = curveDomain(curve);
  if (curve.degree !== 3 || curve.weights.some(w => w !== 1)
    || !sameNumbers(a, poles[0]) || !sameNumbers(b, poles[poles.length - 1])) return;
  const chord = sub(b, a), length = len(chord);
  if (!(length > allowance)) return;
  const direction = scale(chord, 1 / length);
  let previous = 0;
  for (const pole of poles.slice(1, -1)) {
    const offset = sub(pole, a), along = dot(offset, direction);
    // The positive projected differences keep the spline monotone. The convex hull of
    // the perpendicular residuals bounds the whole curve, including between knots.
    if (!(along > previous + roundoff && along < length - roundoff
      && len(sub(offset, scale(direction, along))) + roundoff <= allowance)) return;
    previous = along;
  }
  return { ...lineCurve(curve.id, a, b), knots: [lo, lo, hi, hi] };
}

function straightenCutRim(rebound: Brep, original: Brep, cut: readonly BrepEdge[], cap: BrepFace,
  owner: ReadonlyMap<string, BrepFace>, limits: { end: number; allowance: number; roundoff: number }): Brep | undefined {
  const { end, allowance, roundoff } = limits;
  const lines = new Map<string, Curve>();
  for (const edge of cut) {
    const [a, b] = edge.vertices.map(id => rebound.vertices.find(v => v.id === id)?.point);
    const line = a && b && straightRimCurve(edge.curve, a, b, allowance, roundoff);
    if (!line) return;
    lines.set(edge.id, line);
  }
  const bindings = new Map<string, Curve>();
  for (const use of original.coedges) {
    const line = lines.get(use.edge);
    if (!line) continue;
    const face = owner.get(use.loop)!;
    if (use.pcurve) return;
    const pcurve = face === cap ? planeBinding(line, face.surface as Surface, allowance)
      : rulingBinding(line, face.surface as Surface, end, allowance);
    if (!pcurve) return;
    bindings.set(use.id, pcurve);
  }
  const edges = rebound.edges.map(edge => {
    const curve = lines.get(edge.id);
    return curve ? Object.assign({}, edge, { curve }) : edge;
  });
  const coedges = rebound.coedges.map(use => {
    const pcurve = bindings.get(use.id);
    return pcurve ? Object.assign({}, use, { pcurve }) : use;
  });
  const result = { ...rebound, edges, coedges }, report = checkBrep(result, { strict: true });
  if (report.valid && report.maximumPcurveGap <= allowance) return result;
}

/** Bernstein hulls cover all four bilinear volume-chart corners on every original span. */
function terminalOnly(tracks: Curve[], end: number, planes: Plane[], active: Plane, allowance: number): boolean {
  const breaks = [...new Set([...tracks[0].knots, end])].sort((a, b) => a - b);
  if (breaks.length > 18) return false;
  let kept = 0, removed = 0;
  for (let i = 0; i + 1 < breaks.length; i++) {
    const [lo, hi] = [breaks[i], breaks[i + 1]];
    const points = tracks.flatMap(curve => curvePiece(curve, lo, hi, 'cut-span').controlPoints);
    if (points.length !== 24) return false;
    if (breaks[i + 1] <= end) {
      if (!planes.some(plane => points.every(p => signed(plane, p) >= -allowance))) return false;
      kept++;
    } else {
      if (!planes.every(plane => points.every(p => signed(plane, p) <= (plane === active ? allowance : -allowance)))) return false;
      removed++;
    }
  }
  return kept > 0 && removed > 0;
}

/** Rebind a single terminal box cut and straighten its rim when every new edge is qualified. */
export function bindOpenRmfEndCutBindings(a: Brep, b: Brep, result: Brep, tolerance: number, sources: Sources | undefined): Brep | undefined {
  if (!sources?.complete || !openRmfEndCutCandidate(a, b) || sources.faceSources.size !== result.faces.length
    || result.bodies.length !== 1 || result.shells.length !== 1 || !result.shells[0].closed
    || result.faces.length !== 6 || result.loops.length !== 6 || result.coedges.length !== 24 || result.edges.length !== 12 || result.vertices.length !== 8) return;
  const size = Math.max(1, geometryScaleMM(a.faces.flatMap(f => f.surface.kind === 'surface' ? f.surface.controlPoints.flat() : [])), geometryScaleMM(b.vertices.map(v => v.point)));
  const roundoff = 1024 * Number.EPSILON * size, allowance = Math.min(1e-7, tolerance) / 8;
  const box = readBox(b, roundoff);
  if (!box || !a.shells[0].closed || !checkBrep(a, { strict: true }).valid || !checkBrep(result, { strict: true }).valid) return;
  const native = new Map(a.faces.map(f => [f.id, f])), tool = new Map(b.faces.map(f => [f.id, f]));
  const walls: BrepFace[] = [];
  let oldCap: BrepFace | undefined, newCap: BrepFace | undefined, active: Plane | undefined;
  const represented = new Set<string>();
  for (const face of result.faces) {
    const receipt = sources.faceSources.get(face.id);
    if (!receipt?.complete || receipt.sources.length !== 1 || face.surface.kind !== 'surface' || face.loops.length !== 1) return;
    const source = receipt.sources[0], parent = (source.operand === 0 ? native : tool).get(source.faceId);
    if (!parent || parent.surface.kind !== 'surface' || represented.has(parent.id)) return;
    represented.add(parent.id);
    if (source.operand === 1) {
      if (newCap || face.sense === parent.sense) return;
      const boundary = box.find(p => p.face.id === parent.id);
      const actual = planeOf(face, roundoff);
      if (!boundary || !actual || len(add(actual.normal, boundary.normal)) > angular
        || face.surface.controlPoints.flat().some(p => Math.abs(signed(boundary, p)) > roundoff)) return;
      active = boundary;
      newCap = face;
    } else {
      if (face.sense !== parent.sense || !sameChart(face.surface, parent.surface)) return;
      if (face.surface.degreeU === 1 && face.surface.degreeV === 5) walls.push(face);
      else if (!oldCap && planeOf(face, roundoff)) oldCap = face;
      else return;
    }
  }
  if (walls.length !== 4 || !oldCap || !newCap || !active) return;
  const allOriginalWalls = a.faces.filter(f => f.surface.kind === 'surface' && f.surface.degreeU === 1 && f.surface.degreeV === 5);
  if (allOriginalWalls.length !== 4 || a.faces.filter(f => planeOf(f, roundoff)).length !== 2) return;
  const first = walls[0].surface as Surface, count = first.controlPoints[0].length;
  if (count < 8 || count > 16 || first.knotsU.length !== 4 || !sameNumbers(first.knotsU, [0, 0, 1, 1])
    || first.knotsV.slice(0, 6).some(k => k !== 0) || first.knotsV.slice(-6).some(k => k !== 1)
    || first.knotsV.slice(6, -6).some((k, i) => !(k > first.knotsV[i + 5] && k < 1))) return;
  for (const face of walls) {
    const s = face.surface as Surface;
    if (s.controlPoints.length !== 2 || s.controlPoints.some(row => row.length !== count)
      || !sameNumbers(s.knotsU, first.knotsU) || !sameNumbers(s.knotsV, first.knotsV) || s.weights.some(row => row.some(w => w !== 1))) return;
  }
  const tracks: Curve[] = [chartCurve(first, 0)];
  let next = chartCurve(first, 1);
  const remaining = new Set(walls.filter(f => f !== walls[0]));
  while (remaining.size) {
    const current = next;
    tracks.push(current);
    const peers = Array.from(remaining).filter(f => samePoints((f.surface as Surface).controlPoints[0], current.controlPoints));
    if (peers.length !== 1) return;
    remaining.delete(peers[0]); next = chartCurve(peers[0].surface as Surface, 1);
  }
  if (!samePoints(next.controlPoints, tracks[0].controlPoints) || tracks.length !== 4) return;
  const owner = new Map(result.faces.flatMap(face => face.loops.map(loop => [loop, face] as const))), edges = new Map(result.edges.map(edge => [edge.id, edge]));
  const wallIds = new Set(walls.map(f => f.id)), edgeOwners = new Map<string, BrepFace[]>();
  for (const use of result.coedges) {
    const f = owner.get(use.loop);
    if (!f) return;
    const list = edgeOwners.get(use.edge) ?? []; list.push(f); edgeOwners.set(use.edge, list);
  }
  const bindings = new Map<string, Curve>(), ends: number[] = [];
  const cutEdges: BrepEdge[] = [];
  let seamEdges = 0, startEdges = 0;
  for (const edge of result.edges) {
    const pair = edgeOwners.get(edge.id);
    if (!pair || pair.length !== 2 || pair[0] === pair[1]) return;
    const bothWalls = pair.every(f => wallIds.has(f.id));
    if (bothWalls) {
      seamEdges++;
      for (const face of pair) {
        const bound = seamBinding(edge.curve, face.surface as Surface, allowance);
        if (!bound) return;
        ends.push(bound.end);
        const use = result.coedges.find(u => u.edge === edge.id && owner.get(u.loop) === face)!;
        bindings.set(use.id, bound.pcurve);
      }
    } else if (pair.includes(oldCap) && pair.some(f => wallIds.has(f.id)) && edge.curve.degree === 1) startEdges++;
    else if (pair.includes(newCap) && pair.some(f => wallIds.has(f.id)) && edge.curve.degree === 3) cutEdges.push(edge);
    else return;
  }
  if (seamEdges !== 4 || startEdges !== 4 || cutEdges.length !== 4 || ends.length !== 8) return;
  const end = ends.reduce((sum, value) => sum + value, 0) / ends.length;
  const parameterGap = maxOf(ends.map(t => Math.abs(t - end)));
  const minSpan = minOf(first.knotsV.slice(6, count + 1).map((k, i) => k - first.knotsV[5 + i]).filter(w => w > 0));
  const speed = 5 * maxOf(tracks.flatMap(c => c.controlPoints.slice(1).map((p, i) => distance(p, c.controlPoints[i])))) / minSpan;
  if (parameterGap * speed > allowance || !terminalOnly(tracks, end, box, active, allowance)) return;
  // The one kept cap must be the original V-min cap, and every whole section edge stays in the active plane.
  const oldSurface = oldCap.surface as Surface;
  if (tracks.some(c => !oldSurface.controlPoints.flat().some(p => distance(p, c.controlPoints[0]) <= roundoff))
    || tracks.some(c => Math.abs(signed(active!, evaluateSurface(walls.find(f => samePoints((f.surface as Surface).controlPoints[0], c.controlPoints))!.surface as Surface, 0, end))) > allowance)) return;
  for (const use of result.coedges) {
    if (bindings.has(use.id)) continue;
    const face = owner.get(use.loop)!, edge = edges.get(use.edge)!, pair = edgeOwners.get(edge.id)!;
    const pcurve = wallIds.has(face.id)
      ? rulingBinding(edge.curve, face.surface as Surface, pair.includes(oldCap) ? 0 : end, allowance)
      : planeBinding(edge.curve, face.surface as Surface, allowance);
    if (!pcurve) return;
    bindings.set(use.id, pcurve);
  }
  // Existing user/operation bindings are never overwritten, even in an otherwise qualified result.
  const coedges = result.coedges.map(use => keepOrBind(use, bindings.get(use.id)!));
  const rebound = { ...result, coedges }, report = checkBrep(rebound, { strict: true });
  if (report.valid && report.topology.length === 1 && report.topology[0].genus === 0 && report.maximumPcurveGap <= allowance)
    return straightenCutRim(rebound, result, cutEdges, newCap, owner, { end, allowance, roundoff }) ?? rebound;
}
