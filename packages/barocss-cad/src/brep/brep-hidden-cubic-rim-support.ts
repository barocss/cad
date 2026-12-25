// Private coefficient admission for a native cubic on a rectangular cylinder trim.
// This grants a front D0 probe only. It neither replaces the curve nor proves opacity.
import type { Curve, Point } from '../types.js';
import type { Brep, BrepEdge, BrepFace } from './brep-core.js';
import type { FaceGeometry } from './analytic-boolean.js';
import { binary64Dyadic } from '../core/dyadic.js';
import type { NativeRectangle } from './brep-hidden-native-iso-binding.js';
import { nativeRimFront, reconstructedBoundary, type ConvexRimContext } from './brep-hidden-rim-support.js';
import { splitPositiveBezierPoles, type HomogeneousBezierPole } from '../nurbs/curves/positive-rational-bezier.js';
import { add, cross, len, scale, sub, unit as normalize, dist, addScaled } from '../core/vec3.js';

import { flipSense } from './brep-core.js';

type Front = (point: Point) => boolean;
const unit = (k: readonly number[], degree: number) => k.length === 2 * degree + 2 && k.every((x, i) => x === (i <= degree ? 0 : 1));
const samePoint = (a: Point, b: Point) => a.every((x, i) => x === b[i]);

/** Local support only: positive full native net, exact stored-coordinate coplanarity.
 * No new Surface/affine chart is built and no samples propose the admission. */
export function cubicRimControlPlane(face: BrepFace, charge: ConvexRimContext['charge']): Extract<FaceGeometry, { kind: 'plane' }> | null {
  charge(64);
  const S = face.surface;
  if (S.kind !== 'surface' || S.degreeU !== 3 || S.degreeV !== 1 || S.controlPoints.length !== 4 || S.weights.length !== 4
    || !unit(S.knotsU, 3) || !unit(S.knotsV, 1)) return null;
  charge(2048); // Before all8 poles/24 dyadic copies and fixed-degree integer work.
  if (!S.controlPoints.every(row => row.length === 2 && row.every(p => p.length === 3 && p.every(Number.isFinite)))
    || !S.weights.every(row => row.length === 2 && row.every(w => Number.isFinite(w) && w > 0))) return null;
  const points = S.controlPoints.flat(), origin = points[0];
  let magnitude = 1, length = 0, first = 0, second = 0, proposal: Point = [0, 0, 0];
  for (const p of points) for (const x of p) magnitude = Math.max(magnitude, Math.abs(x));
  for (let i = 1; i < 8; i++) for (let j = i + 1; j < 8; j++) {
    const normal = cross(sub(points[i], origin), sub(points[j], origin)), size = len(normal);
    if (Number.isFinite(size) && size > length) { length = size; first = i; second = j; proposal = normal; }
  }
  if (!(length > 1024 * Number.EPSILON * magnitude * magnitude)) return null;
  const parts = points.map(p => p.map(binary64Dyadic)); let exponent = 0;
  for (const p of parts) for (const part of p) exponent = Math.max(exponent, part.k);
  const integers = parts.map(p => p.map(part => part.m << BigInt(exponent - part.k)));
  const delta = (i: number) => integers[i].map((x, axis) => x - integers[0][axis]);
  const a = delta(first), b = delta(second), n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  if (n.every(x => x === 0n)) return null;
  // Finite binary64 input + fixed3D degree bounds these exact products below6400 bits.
  for (let i = 0; i < 8; i++) { const p = delta(i); if (p[0] * n[0] + p[1] * n[1] + p[2] * n[2] !== 0n) return null; }
  return { kind: 'plane', o: origin, n: normalize(proposal) }; // Unsigned support; no outward-normal/Boolean permission.
}

/** Every coefficient is compared; generated poles are comparison data, never CAD input/output. */
function matches(curve: Curve, poles: readonly HomogeneousBezierPole[], error: number): boolean {
  if (curve.degree !== 3 || curve.controlPoints.length !== 4 || curve.weights.length !== 4 || !unit(curve.knots, 3)
    || curve.weights.some(w => !Number.isFinite(w) || w <= 0) || poles.length !== 4) return false;
  const weights = poles.map(p => p[3]);
  if (weights.some(w => !Number.isFinite(w) || w <= 0)) return false;
  const normalized: Curve = { ...curve, weights: curve.weights.map(w => w / curve.weights[0]) };
  const boundary: Curve = { kind: 'curve', id: 'comparison-only', degree: 3, knots: curve.knots,
    weights: weights.map(w => w / weights[0]), controlPoints: poles.map(p => [p[0] / p[3], p[1] / p[3], p[2] / p[3]]) };
  return reconstructedBoundary(normalized, boundary, false, error) !== undefined;
}

/** Only a complete original single-span degree(2,1) extrusion and affine UV line. */
function liftedLine(surface: Extract<BrepFace['surface'], { kind: 'surface' }>, pc: Curve): HomogeneousBezierPole[] | undefined {
  const start = pc.controlPoints[0], end = pc.controlPoints[1], grid = surface.controlPoints, weights = surface.weights;
  const [u0, u1] = [surface.knotsU[2], surface.knotsU[3]];
  const normalized = (u: number) => (u - u0) / (u1 - u0);
  const low = normalized(Math.min(start[0], end[0])), high = normalized(Math.max(start[0], end[0]));
  if (!(low >= 0 && high <= 1 && Number.isFinite(low) && Number.isFinite(high))) return;
  const atV = (v: number): HomogeneousBezierPole[] => grid.map((row, i) => {
    const p = addScaled(row[0], sub(row[1], row[0]), v), w = weights[i][0];
    return [p[0] * w, p[1] * w, p[2] * w, w];
  });
  let poles: HomogeneousBezierPole[];
  if (start[1] === end[1] && low < high) {
    poles = atV(start[1]);
    if (high < 1) poles = splitPositiveBezierPoles(poles, high, 1 - high).lower;
    if (low > 0) poles = splitPositiveBezierPoles(poles, low / high, (high - low) / high).upper;
    if (start[0] > end[0]) poles.reverse();
    // Homogeneous degree elevation for comparison only; native D0 remains cubic.
    const a = poles[0], b = poles[1], c = poles[2];
    return [a, a.map((x, i) => x / 3 + 2 * b[i] / 3) as HomogeneousBezierPole,
      b.map((x, i) => 2 * x / 3 + c[i] / 3) as HomogeneousBezierPole, c];
  }
  if (start[0] === end[0] && start[1] !== end[1]) {
    const u = low;
    const at = (v: number): HomogeneousBezierPole => {
      const net = atV(v); return u === 0 ? net[0] : u === 1 ? net[2] : splitPositiveBezierPoles(net, u, 1 - u).lower[2];
    };
    const a = at(start[1]), b = at(end[1]);
    return [a, a.map((x, i) => 2 * x / 3 + b[i] / 3) as HomogeneousBezierPole,
      a.map((x, i) => x / 3 + 2 * b[i] / 3) as HomogeneousBezierPole, b];
  }
}

/** Called during existing request preparation; every scan has a fixed owning budget charge. */
export function cubicCylinderRimFront(toward: Point, context: ConvexRimContext,
  body: Brep, edge: BrepEdge, plane: NativeRectangle, cylinder: BrepFace, gp: Extract<FaceGeometry, { kind: 'plane' }> | null): Front | null {
  const { charge } = context;
  charge(64);
  const S = cylinder.surface, gc = context.primitive(cylinder);
  if (gp?.kind !== 'plane' || gc?.kind !== 'cylinder' || gc.out !== 1 || S.kind !== 'surface'
    || S.degreeU !== 2 || S.degreeV !== 1 || S.controlPoints.length !== 3 || S.controlPoints.some(row => row.length !== 2)
    || S.knotsU.length !== 6 || !S.knotsU.every((x, i) => x === S.knotsU[i < 3 ? 2 : 3])
    || !(S.knotsU[2] < S.knotsU[3]) || !unit(S.knotsV, 1) || cylinder.loops.length !== 1
    || plane.boundaries.some(b => !b.coedge.pcurve) || !plane.boundaries.some(b => b.edge === edge) || edge.curve.degree !== 3) return null;
  charge(128 + 16 * (body.loops.length + body.coedges.length + body.edges.length + body.vertices.length + body.faces.length + body.shells.length + body.bodies.length));
  let references = 0;
  for (const nativeBody of body.bodies) references += nativeBody.shells.length;
  for (const shell of body.shells) references += shell.faces.length;
  for (const face of body.faces) references += face.loops.length;
  for (const loop of body.loops) references += loop.coedges.length;
  if (!Number.isSafeInteger(references) || references > 32768) return null;
  charge(16 * references); // Before repeated membership scans, using the existing iso reference limit.
  const loops = new Map(body.loops.map(x => [x.id, x])), uses = new Map(body.coedges.map(x => [x.id, x])), edges = new Map(body.edges.map(x => [x.id, x]));
  const vertices = new Map(body.vertices.map(x => [x.id, x])), faces = new Map(body.faces.map(x => [x.id, x]));
  if (loops.size !== body.loops.length || uses.size !== body.coedges.length || edges.size !== body.edges.length
    || vertices.size !== body.vertices.length || faces.size !== body.faces.length || edges.get(edge.id) !== edge || faces.get(cylinder.id) !== cylinder) return null;
  const loop = loops.get(cylinder.loops[0]);
  if (!loop || loop.face !== cylinder.id || loop.kind !== 'outer' || loop.coedges.length !== 4 || new Set(loop.coedges).size !== 4
    || body.faces.reduce((n, f) => n + f.loops.filter(id => id === loop.id).length, 0) !== 1) return null;
  const delta = sub(S.controlPoints[0][1], S.controlPoints[0][0]);
  let magnitude = Math.max(1, len(delta));
  for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) {
    if (S.controlPoints[i][j].length !== 3 || !S.controlPoints[i][j].every(Number.isFinite) || !(Number.isFinite(S.weights[i][j]) && S.weights[i][j] > 0)) return null;
    magnitude = Math.max(magnitude, len(S.controlPoints[i][j]));
  }
  const error = 1024 * Number.EPSILON * magnitude;
  if (!(len(delta) > error) || len(cross(gp.n, gc.a)) > 512 * Number.EPSILON
    || !S.controlPoints.every((row, i) => S.weights[i][0] === S.weights[i][1] && dist(sub(row[1], row[0]), delta) <= error)) return null;
  const base = context.circle({ kind: 'curve', id: 'comparison-base', degree: 2, knots: S.knotsU,
    controlPoints: S.controlPoints.map(row => row[0]), weights: S.weights.map(row => row[0]) });
  if (!base || len(cross(gc.a, delta)) > error || len(cross(sub(base.c, gc.c), gc.a)) > error) return null;
  const ordered: (readonly Point[])[] = [];
  let ownerHeight: number | undefined;
  for (let k = 0; k < 4; k++) {
    charge(256 + body.coedges.length + body.loops.length + body.faces.length);
    const use = uses.get(loop.coedges[k]), next = uses.get(loop.coedges[(k + 1) % 4]);
    if (!use || !next || use.loop !== loop.id || use.next !== next.id || use.prev !== loop.coedges[(k + 3) % 4]
      || (use.sense !== 'forward' && use.sense !== 'reversed')) return null;
    const e = edges.get(use.edge), nextEdge = edges.get(next.edge), twin = use.twin && uses.get(use.twin), peerLoop = twin && loops.get(twin.loop), peer = peerLoop && faces.get(peerLoop.face);
    if (!e || !nextEdge || !twin || !peerLoop || !peer || peer === cylinder || peer.shell !== cylinder.shell
      || body.shells.reduce((n, shell) => n + shell.faces.filter(id => id === peer.id).length, 0) !== 1 || !body.shells.find(shell => shell.id === cylinder.shell)?.faces.includes(peer.id)
      || !peer.loops.includes(peerLoop.id) || !peerLoop.coedges.includes(twin.id) || twin.twin !== use.id || twin.edge !== e.id || twin.sense !== (flipSense(use.sense))
      || body.coedges.filter(c => c.edge === e.id).length !== 2 || body.loops.reduce((n, l) => n + l.coedges.filter(id => id === use.id).length, 0) !== 1
      || body.loops.reduce((n, l) => n + l.coedges.filter(id => id === twin.id).length, 0) !== 1 || body.faces.reduce((n, f) => n + f.loops.filter(id => id === peerLoop.id).length, 0) !== 1
      || e.vertices[use.sense === 'forward' ? 1 : 0] !== nextEdge.vertices[next.sense === 'forward' ? 0 : 1]) return null;
    const pc = use.pcurve;
    if (!pc || pc.degree !== 1 || !unit(pc.knots, 1) || pc.controlPoints.length !== 2 || pc.weights.length !== 2
      || !(pc.weights[0] > 0 && Number.isFinite(pc.weights[0])) || pc.weights[0] !== pc.weights[1]
      || !pc.controlPoints.every(p => p.length === 3 && p.every(Number.isFinite) && p[2] === 0
        && p[0] >= S.knotsU[2] && p[0] <= S.knotsU[3] && p[1] >= 0 && p[1] <= 1)) return null;
    charge(512 + 32 * e.curve.controlPoints.length + 8 * e.curve.knots.length);
    const poles = liftedLine(S, pc);
    if (!poles || !matches(e.curve, poles, error) || e.vertices.length !== 2 || e.vertices[0] === e.vertices[1]
      || !(Number.isFinite(e.tolerance) && e.tolerance > 0)) return null;
    for (const end of [0, 1]) {
      const vertex = vertices.get(e.vertices[end]), p = e.curve.controlPoints[end ? 3 : 0];
      if (!vertex || !Number.isFinite(vertex.tolerance) || vertex.tolerance < 0 || vertex.point.length !== 3 || !vertex.point.every(Number.isFinite) || dist(vertex.point, p) > Math.min(error, e.tolerance)) return null;
    }
    if (e === edge) {
      if (pc.controlPoints[0][1] !== pc.controlPoints[1][1]) return null;
      ownerHeight = pc.controlPoints[0][1];
    }
    ordered.push(use.sense === 'forward' ? pc.controlPoints : [pc.controlPoints[1], pc.controlPoints[0]]);
  }
  if (ownerHeight === undefined || !ordered.every((p, k) => samePoint(p[1], ordered[(k + 1) % 4][0]))) return null;
  const us = new Set(ordered.map(p => p[0][0])), vs = new Set(ordered.map(p => p[0][1]));
  if (us.size !== 2 || vs.size !== 2 || new Set(ordered.map(p => `${p[0][0]},${p[0][1]}`)).size !== 4) return null;
  const a = ordered[0], b = ordered[1], turn = (a[1][0] - a[0][0]) * (b[1][1] - b[0][1]) - (a[1][1] - a[0][1]) * (b[1][0] - b[0][0]);
  if (!(turn * (cylinder.sense === 'forward' ? 1 : -1) > 0)) return null;
  const center = addScaled(base.c, delta, ownerHeight);
  return point => nativeRimFront(point, center, toward);
}
