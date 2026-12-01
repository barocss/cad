// Private permission for native probes on complete convex cylinder/cap rims.
// Whole boundary bindings restrict this support to the original native rim.
import { binary64Dyadic } from '../core/dyadic.js';
import { add, cross, dot, len, scale, sub, unit as normalize } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';
import type { FaceGeometry } from './analytic-boolean.js';
import type { Brep, BrepCoedge, BrepEdge, BrepFace, BrepLoop } from './brep-core.js';
import type { circleOf } from './brep-tessellate.js';
import { circularBoundaryDirection } from './sweep-circular-join-bindings.js';

type Circle = NonNullable<ReturnType<typeof circleOf>>;
type Plane = Extract<FaceGeometry, { kind: 'plane' }>;
type Primitive = Exclude<FaceGeometry, { kind: 'other' }>;
type Front = ((point: Point) => boolean) & { nativeHidden?: (nativePoint: Point, epsilon: number) => boolean };
export interface ConvexRimContext {
  circle(curve: Curve): Circle | null;
  primitive(face: BrepFace): Primitive | null;
  inPlane(circle: Circle, plane: Plane): boolean;
  charge(count: number): void;
  chargeQuery?(count: 64 | 128, body: Brep, edge: BrepEdge): void;
}
interface Use { coedge: BrepCoedge; loop: BrepLoop }
interface Topology {
  valid: boolean;
  edges: Map<string, BrepEdge>;
  faces: Map<string, BrepFace>;
  loops: Map<string, BrepLoop>;
  coedges: Map<string, BrepCoedge>;
  vertices: Map<string, Brep['vertices'][number]>;
  faceLoops: Map<BrepFace, Set<string>>;
  uses: Map<string, Use[]>;
  fronts: Map<BrepEdge, Front | null>;
}
const ENDS = [0, 1] as const;
const SIDE_TRAVERSAL = [-1, 1, 1, -1] as const;

function topology(body: Brep, charge: ConvexRimContext['charge']): Topology {
  charge(body.edges.length + body.faces.length + body.loops.length + body.coedges.length + body.vertices.length);
  const edges = new Map<string, BrepEdge>(), faces = new Map<string, BrepFace>();
  const loopMap = new Map<string, BrepLoop>(), coedges = new Map<string, BrepCoedge>();
  const vertices = new Map<string, Brep['vertices'][number]>();
  const faceLoops = new Map<BrepFace, Set<string>>(), uses = new Map<string, Use[]>();
  const loops = new Map<string, { loop: BrepLoop; members: Set<string> }>();
  let valid = true;
  for (const edge of body.edges) { if (edges.has(edge.id)) valid = false; edges.set(edge.id, edge); }
  for (const vertex of body.vertices) { if (vertices.has(vertex.id)) valid = false; vertices.set(vertex.id, vertex); }
  for (const face of body.faces) {
    charge(face.loops.length);
    const members = new Set(face.loops);
    if (faces.has(face.id) || members.size !== face.loops.length) valid = false;
    faces.set(face.id, face); faceLoops.set(face, members);
  }
  for (const loop of body.loops) {
    charge(loop.coedges.length);
    const members = new Set(loop.coedges);
    if (loops.has(loop.id) || members.size !== loop.coedges.length) valid = false;
    loops.set(loop.id, { loop, members }); loopMap.set(loop.id, loop);
  }
  for (const coedge of body.coedges) {
    if (coedges.has(coedge.id)) valid = false;
    coedges.set(coedge.id, coedge);
    const entry = loops.get(coedge.loop);
    if (!entry || !entry.members.has(coedge.id)) { valid = false; continue; }
    let list = uses.get(coedge.edge);
    if (!list) { list = []; uses.set(coedge.edge, list); }
    list.push({ coedge, loop: entry.loop });
  }
  return { valid, edges, faces, loops: loopMap, coedges, vertices, faceLoops, uses, fronts: new Map() };
}

/** A provided cylinder pcurve follows the edge parameter, not its loop traversal. */
function pcurveMatches(edge: BrepEdge, face: BrepFace, use: Use, end: 0 | 1, direction: 1 | -1,
  charge: ConvexRimContext['charge']): boolean {
  const pc = use.coedge.pcurve;
  if (!pc || face.surface.kind !== 'surface') return !pc;
  charge(pc.controlPoints.length + pc.weights.length + pc.knots.length);
  if (pc.degree !== 1 || pc.controlPoints.length !== 2 || pc.weights.length !== 2 || pc.knots.length !== 4
    || !Number.isFinite(pc.weights[0]) || !(pc.weights[0] > 0) || pc.weights[0] !== pc.weights[1]) return false;
  const c = edge.curve, S = face.surface, a = c.knots[c.degree], b = c.knots[c.knots.length - c.degree - 1];
  const u0 = S.knotsU[S.degreeU], u1 = S.knotsU[S.knotsU.length - S.degreeU - 1];
  const first = direction === 1 ? u0 : u1, last = direction === 1 ? u1 : u0, v = S.knotsV[end === 0 ? 1 : 2];
  return pc.knots[0] === a && pc.knots[1] === a && pc.knots[2] === b && pc.knots[3] === b
    && pc.controlPoints[0][0] === first && pc.controlPoints[1][0] === last
    && pc.controlPoints[0][1] === v && pc.controlPoints[1][1] === v
    && pc.controlPoints[0][2] === 0 && pc.controlPoints[1][2] === 0;
}

function wholeEnd(edge: BrepEdge, face: BrepFace, use: Use, charge: ConvexRimContext['charge']): boolean {
  if (face.surface.kind !== 'surface') return false;
  const S = face.surface;
  let matches = 0;
  for (const end of ENDS) {
    charge(8 * S.controlPoints.length + 4 * S.knotsU.length + 32);
    const boundary: Curve = { kind: 'curve', id: 'rim-boundary', degree: S.degreeU, knots: S.knotsU,
      controlPoints: S.controlPoints.map(row => row[end]), weights: S.weights.map(row => row[end]) };
    // Complete coefficients, with no new spatial tolerance for native welding.
    const direction = circularBoundaryDirection(edge.curve, boundary, 0);
    if (direction && pcurveMatches(edge, face, use, end, direction, charge)) matches++;
  }
  return matches === 1;
}

/** Exact sign of (point - circle center) dot view from stored binary64 values. */
export function nativeRimFront(point: Point, center: Point, toward: Point): boolean {
  const values = [point[0], point[1], point[2], center[0], center[1], center[2], toward[0], toward[1], toward[2]];
  const parts: ReturnType<typeof binary64Dyadic>[] = [];
  let exponent = 0;
  for (const value of values) {
    if (!Number.isFinite(value)) return false;
    const part = binary64Dyadic(value); parts.push(part);
    if (part.k > exponent) exponent = part.k;
  }
  const integers: bigint[] = [];
  for (const part of parts) integers.push(part.m << BigInt(exponent - part.k));
  return (integers[0] - integers[3]) * integers[6] + (integers[1] - integers[4]) * integers[7]
    + (integers[2] - integers[5]) * integers[8] > 0n;
}

/**
 * Certified front-arc probe permission for a concave circular bore rim where an
 * inward cylinder (`out === -1`) meets a front-facing planar cap (`dot(n, toward) > 0`)
 * and the entire cylinder control net lies strictly behind the plane (`dot(p - o, n) <= eps`).
 *
 * Neither the coplanar cap nor the rear bore wall can stand in front of `at(s)` along
 * `toward`, so testing exact `at(s)` on the front arc prevents a zero-clearance shaft
 * tessellation chord inside the bore from fragmenting the visible bore rim while keeping
 * every genuine foreground occluder active.
 */
export function concaveBoreRimFront(
  circle: Circle,
  faceA: BrepFace,
  faceB: BrepFace,
  geomA: FaceGeometry,
  geomB: FaceGeometry,
  toward: Point,
  eps: number,
): ((point: Point) => boolean) | null {
  const cylinderFace = geomA.kind === 'cylinder' && geomA.out === -1 && geomB.kind === 'plane' ? faceA
    : geomB.kind === 'cylinder' && geomB.out === -1 && geomA.kind === 'plane' ? faceB : null;
  if (!cylinderFace || cylinderFace.surface.kind !== 'surface') return null;
  const cylinder = cylinderFace === faceA ? geomA : geomB;
  const plane = cylinderFace === faceA ? geomB : geomA;
  if (cylinder.kind !== 'cylinder' || plane.kind !== 'plane') return null;
  if (!(dot(plane.n, toward) > 1e-6)) return null;
  if (Math.abs(dot(plane.n, cylinder.a)) < 1 - 1e-9) return null;
  const circleNormal = normalize(cross(circle.e1, circle.e2));
  if (Math.abs(dot(circleNormal, cylinder.a)) < 1 - 1e-9) return null;
  const scaleTol = Math.max(eps, 1e-5 * Math.max(1, circle.r));
  if (Math.abs(circle.r - cylinder.r) > scaleTol) return null;
  if (Math.abs(dot(sub(circle.c, plane.o), plane.n)) > scaleTol) return null;
  const axisDelta = sub(circle.c, cylinder.c);
  if (len(sub(axisDelta, scale(cylinder.a, dot(axisDelta, cylinder.a)))) > scaleTol) return null;
  const surface = cylinderFace.surface;
  if (surface.controlPoints.length > 128) return null;
  for (let i = 0; i < surface.controlPoints.length; i++) {
    const row = surface.controlPoints[i], wRow = surface.weights[i];
    if (!wRow || row.length !== wRow.length || row.length > 128) return null;
    for (let j = 0; j < row.length; j++) {
      if (!(wRow[j] > 0) || !Number.isFinite(wRow[j])) return null;
      if (dot(sub(row[j], plane.o), plane.n) > scaleTol) return null;
    }
  }
  return (point: Point) => nativeRimFront(point, circle.c, toward);
}

/**
 * Certified front-arc probe permission for a convex circular cylinder rim where an
 * outward cylinder (`out === 1`) meets a perpendicular planar cap along a coaxial,
 * coplanar arc (including multi-edge split rims such as full-round fillets) and the
 * entire cylinder control net lies strictly on one side of the cap plane.
 *
 * On the front half (`dot(point - center, toward) > 0`), the viewing ray moves radially
 * outward from the cylinder, so neither the cylinder itself nor the coplanar cap can
 * legitimately occlude `at(s)`. Probing exact `at(s)` avoids inscribed-chord self-occlusion
 * near the silhouette tangency while keeping every real foreground occluder active.
 */
export function convexCylinderRimFront(
  circle: Circle,
  faceA: BrepFace,
  faceB: BrepFace,
  geomA: FaceGeometry,
  geomB: FaceGeometry,
  toward: Point,
  eps: number,
): ((point: Point) => boolean) | null {
  const cylinderFace = geomA.kind === 'cylinder' && geomA.out === 1 && geomB.kind === 'plane' ? faceA
    : geomB.kind === 'cylinder' && geomB.out === 1 && geomA.kind === 'plane' ? faceB : null;
  if (!cylinderFace || cylinderFace.surface.kind !== 'surface') return null;
  const cylinder = cylinderFace === faceA ? geomA : geomB;
  const plane = cylinderFace === faceA ? geomB : geomA;
  if (cylinder.kind !== 'cylinder' || plane.kind !== 'plane') return null;
  if (Math.abs(dot(plane.n, cylinder.a)) < 1 - 1e-9) return null;
  const circleNormal = normalize(cross(circle.e1, circle.e2));
  if (Math.abs(dot(circleNormal, cylinder.a)) < 1 - 1e-9) return null;
  const scaleTol = Math.max(eps, 1e-5 * Math.max(1, circle.r));
  if (Math.abs(circle.r - cylinder.r) > scaleTol) return null;
  if (Math.abs(dot(sub(circle.c, plane.o), plane.n)) > scaleTol) return null;
  const axisDelta = sub(circle.c, cylinder.c);
  if (len(sub(axisDelta, scale(cylinder.a, dot(axisDelta, cylinder.a)))) > scaleTol) return null;
  const surface = cylinderFace.surface;
  if (surface.controlPoints.length > 128) return null;
  let minSide = Infinity, maxSide = -Infinity;
  for (let i = 0; i < surface.controlPoints.length; i++) {
    const row = surface.controlPoints[i], wRow = surface.weights[i];
    if (!wRow || row.length !== wRow.length || row.length > 128) return null;
    for (let j = 0; j < row.length; j++) {
      if (!(wRow[j] > 0) || !Number.isFinite(wRow[j])) return null;
      const d = dot(sub(row[j], plane.o), plane.n);
      if (d < minSide) minSide = d;
      if (d > maxSide) maxSide = d;
    }
  }
  if (minSide < -scaleTol && maxSide > scaleTol) return null;
  return (point: Point) => nativeRimFront(point, circle.c, toward);
}

/** Bind every native rational coefficient through the complete planar affine chart. */
function planePcurveMatches(edge: BrepEdge, plane: BrepFace, use: Use, charge: ConvexRimContext['charge']): boolean {
  const pc = use.coedge.pcurve, S = plane.surface, c = edge.curve;
  if (!pc || S.kind !== 'surface') return !pc;
  charge(32 + pc.controlPoints.length * 8 + pc.knots.length + pc.weights.length);
  const unit = (knots: readonly number[]) => knots.length === 4 && knots[0] === 0 && knots[1] === 0 && knots[2] === 1 && knots[3] === 1;
  if (S.degreeU !== 1 || S.degreeV !== 1 || !unit(S.knotsU) || !unit(S.knotsV)
    || S.controlPoints.length !== 2 || S.controlPoints.some(row => row.length !== 2)
    || S.weights.length !== 2 || S.weights.some(row => row.length !== 2 || row.some(w => w !== 1))
    || S.controlPoints.some(row => row.some(p => p.some(x => !Number.isFinite(x))))) return false;
  const origin = S.controlPoints[0][0], u = sub(S.controlPoints[1][0], origin), v = sub(S.controlPoints[0][1], origin);
  const end = S.controlPoints[1][1], magnitude = Math.max(1, len(origin), len(end), len(u), len(v));
  const error = 512 * Number.EPSILON * magnitude;
  if (!(len(cross(u, v)) > error * Math.max(len(u), len(v))) || !(len(sub(end, add(origin, add(u, v)))) <= error)) return false;
  if (pc.degree !== c.degree || pc.knots.length !== c.knots.length || pc.weights.length !== c.weights.length
    || pc.controlPoints.length !== c.controlPoints.length
    || pc.knots.some((x, k) => x !== c.knots[k]) || pc.weights.some((x, k) => x !== c.weights[k])) return false;
  return pc.controlPoints.every(([s,t,z], k) => z === 0 && Number.isFinite(s) && Number.isFinite(t)
    && len(sub(c.controlPoints[k], add(origin, add(scale(u, s), scale(v, t))))) <= error * Math.max(1, Math.abs(s), Math.abs(t)));
}

/** Same B-spline basis and a bounded perturbation of all positive rational coefficients. */
export function reconstructedBoundary(edge: Curve, boundary: Curve, reversed: boolean, limit: number): number | undefined {
  if (edge.degree !== boundary.degree || edge.controlPoints.length !== boundary.controlPoints.length
    || edge.knots.length !== boundary.knots.length || edge.weights.length !== boundary.weights.length) return;
  const degree = edge.degree, domain = (knots: readonly number[]) =>
    knots.slice(0, degree + 1).every(knot => knot === 0) && knots.slice(-degree - 1).every(knot => knot === 1);
  if (!domain(edge.knots) || !domain(boundary.knots)) return;
  const index = (i: number, count: number) => reversed ? count - 1 - i : i;
  // Check reflections both ways so a rounded parameter change cannot pass as a reversal.
  if (edge.knots.some((knot, i, all) => {
    const other = boundary.knots[index(i, all.length)];
    return reversed ? knot !== 1 - other || other !== 1 - knot : knot !== other;
  })) return;
  let minimumWeight = Infinity, weightError = 0;
  for (const [i, weight] of edge.weights.entries()) {
    const other = boundary.weights[index(i, edge.weights.length)];
    if (!(Number.isFinite(weight) && Number.isFinite(other) && weight > 0 && other > 0)) return;
    minimumWeight = Math.min(minimumWeight, weight, other);
    weightError = Math.max(weightError, Math.abs(weight - other));
  }
  if (!(weightError <= 8 * Number.EPSILON * minimumWeight)) return;
  const origin = boundary.controlPoints[0];
  let separation = 0, reach = 0;
  for (const [i, point] of edge.controlPoints.entries()) {
    const other = boundary.controlPoints[index(i, boundary.controlPoints.length)];
    separation = Math.max(separation, len(sub(point, other)));
    reach = Math.max(reach, len(sub(other, origin)));
  }
  // Positive basis weights bound the pole error by their maximum. Changing the weights adds
  // at most the control hull diameter times the weight error over the smallest denominator.
  const residual = separation + (2 * reach) * (weightError / minimumWeight);
  if (residual <= limit) return residual;
}

interface RimChart {
  base: Circle; height: number; span: number; positionError: number;
  readonly frontOnly?: boolean;
  point(p: Point): Point;
  vector(v: Point): Point;
}
function separatedInteriorRimLoops(face: BrepFace, table: Topology, origin: Point, axis: Point, height: number, error: number, charge: ConvexRimContext['charge']): boolean {
  // This grants only a front native point on the proved OUTER rim. It does not
  // certify opacity through a hole or bind an inner edge as a rendered conic.
  const { loops, coedges: uses, edges, vertices, faces } = table;
  if (!table.valid || new Set(face.loops).size !== face.loops.length) return false;
  const S = face.surface;
  if (S.kind !== 'surface') return false;
  const u0 = S.knotsU[S.degreeU], u1 = S.knotsU[S.knotsU.length - S.degreeU - 1];
  const guard = 1024 * Number.EPSILON * Math.max(1, Math.abs(u0), Math.abs(u1));
  for (const id of face.loops.slice(1)) {
    charge(32);
    const loop = loops.get(id);
    if (!loop || loop.face !== face.id || loop.kind !== 'inner' || loop.coedges.length !== 4 || new Set(loop.coedges).size !== 4) return false;
    const ordered: (readonly Point[])[] = [];
    for (let k = 0; k < 4; k++) {
      charge(64);
      const use = uses.get(loop.coedges[k]), next = uses.get(loop.coedges[(k + 1) % 4]);
      if (!use || !next || use.loop !== loop.id || use.next !== next.id || use.prev !== loop.coedges[(k + 3) % 4]
        || (use.sense !== 'forward' && use.sense !== 'reversed')) return false;
      const edge = edges.get(use.edge), twin = use.twin && uses.get(use.twin), other = twin && loops.get(twin.loop);
      const peer = other && faces.get(other.face), nextEdge = edges.get(next.edge);
      if (!edge || !twin || !other || !peer || peer === face || peer.shell !== face.shell) return false;
      charge(peer.loops.length + other.coedges.length);
      if (!table.faceLoops.get(peer)?.has(other.id) || !other.coedges.includes(twin.id)
        || twin.twin !== use.id || twin.edge !== edge.id || twin.sense !== (use.sense === 'forward' ? 'reversed' : 'forward') || !nextEdge
        || table.uses.get(edge.id)?.length !== 2
        || edge.vertices[use.sense === 'forward' ? 1 : 0] !== nextEdge.vertices[next.sense === 'forward' ? 0 : 1]) return false;
      const pc = use.pcurve, c = edge.curve;
      charge(32 + 16 * c.controlPoints.length + 4 * c.knots.length + 4 * c.weights.length
        + (pc ? 16 * pc.controlPoints.length + 4 * pc.knots.length + 4 * pc.weights.length : 0));
      if (!pc || pc.kind !== 'curve' || c.kind !== 'curve' || !Number.isInteger(c.degree) || c.degree < 1 || c.degree > 3 || c.controlPoints.length !== c.weights.length
        || c.knots.length !== c.controlPoints.length + c.degree + 1 || c.knots.some((x, i, a) => !Number.isFinite(x) || i > 0 && x < a[i - 1])
        || c.weights.some(w => !(Number.isFinite(w) && w > 0))) return false;
      const a = c.knots[c.degree], b = c.knots[c.controlPoints.length];
      if (!(a < b) || !c.knots.slice(0, c.degree + 1).every(x => x === a) || !c.knots.slice(-c.degree - 1).every(x => x === b)
        || pc.degree !== 1 || pc.controlPoints.length !== 2 || pc.weights.length !== 2 || !(Number.isFinite(pc.weights[0]) && pc.weights[0] > 0)
        || pc.weights[0] !== pc.weights[1] || pc.knots.length !== 4 || pc.knots[0] !== a || pc.knots[1] !== a || pc.knots[2] !== b || pc.knots[3] !== b) return false;
      for (const p of pc.controlPoints) if (p.length !== 3 || !p.every(Number.isFinite) || p[2] !== 0
        || !(p[0] > u0 + guard && p[0] < u1 - guard && p[1] > guard && p[1] < 1 - guard)) return false;
      for (const p of c.controlPoints) {
        if (p.length !== 3 || !p.every(Number.isFinite)) return false;
        const h = dot(sub(p, origin), axis), roundoff = Math.max(error, 1024 * Number.EPSILON * Math.max(1, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])));
        if (!(h > roundoff && h < height - roundoff)) return false;
      }
      for (const end of ENDS) {
        const vertex = vertices.get(edge.vertices[end]), p = c.controlPoints[end ? c.controlPoints.length - 1 : 0];
        if (!vertex || vertex.point.length !== 3 || !vertex.point.every(Number.isFinite) || !(Number.isFinite(edge.tolerance) && edge.tolerance > 0)
          || len(sub(vertex.point, p)) > Math.min(error, edge.tolerance)) return false;
      }
      const ends = use.sense === 'forward' ? pc.controlPoints : [pc.controlPoints[1], pc.controlPoints[0]];
      if ((ends[0][0] === ends[1][0]) === (ends[0][1] === ends[1][1])) return false;
      ordered.push(ends);
    }
    if (!ordered.every((ends, k) => ends[1].every((x, d) => x === ordered[(k + 1) % 4][0][d]))) return false;
    const us = new Set(ordered.map(ends => ends[0][0])), vs = new Set(ordered.map(ends => ends[0][1]));
    if (us.size !== 2 || vs.size !== 2 || new Set(ordered.map(ends => `${ends[0][0]},${ends[0][1]}`)).size !== 4) return false;
    const a = ordered[0], b = ordered[1], turn = (a[1][0] - a[0][0]) * (b[1][1] - b[0][1]) - (a[1][1] - a[0][1]) * (b[1][0] - b[0][0]);
    if (!(turn * (face.sense === 'forward' ? 1 : -1) < 0)) return false;
  }
  return true;
}

/** Whole outer charts; separated interior rectangles grant front-only rim probes. */
function completeCylinderChart(face: BrepFace, table: Topology, context: ConvexRimContext,
  reconstruction?: { rim: BrepEdge; table: Topology }): RimChart | null {
  const S = face.surface, { charge } = context;
  if (S.kind !== 'surface' || S.degreeU !== 2 || S.degreeV !== 1 || S.controlPoints[0].length !== 2 || face.loops.length < 1 || face.loops.length > 17 || reconstruction && face.loops.length !== 1) return null;
  charge(32 + 16 * S.controlPoints.length);
  const { loops, coedges: uses, edges, vertices } = table;
  const loop = loops.get(face.loops[0]);
  if (!loop || loop.face !== face.id || loop.kind !== 'outer' || loop.coedges.length !== 4 || new Set(loop.coedges).size !== 4) return null;
  const unit = (K: readonly number[]) => K.length === 4 && K[0] === 0 && K[1] === 0 && K[2] === 1 && K[3] === 1;
  if (!unit(S.knotsV)) return null;
  const grid = S.controlPoints, weights = S.weights, delta = sub(grid[0][1], grid[0][0]);
  const height = len(delta);
  let magnitude = Math.max(1, height);
  for (const row of grid) for (const point of row) magnitude = Math.max(magnitude, len(point));
  const error = 1024 * Number.EPSILON * magnitude;
  if (!(height > error) || !grid.every((row, i) => row.length === 2 && row[0].every(Number.isFinite) && row[1].every(Number.isFinite)
    && len(sub(sub(row[1], row[0]), delta)) <= error && weights[i].length === 2 && weights[i][0] === weights[i][1])) return null;
  const iso: Curve[] = [
    { kind: 'curve', id: 'u0', degree: 1, knots: S.knotsV, controlPoints: grid[0], weights: weights[0] },
    { kind: 'curve', id: 'u1', degree: 1, knots: S.knotsV, controlPoints: grid[grid.length - 1], weights: weights[weights.length - 1] },
    { kind: 'curve', id: 'v0', degree: 2, knots: S.knotsU, controlPoints: grid.map(row => row[0]), weights: weights.map(row => row[0]) },
    { kind: 'curve', id: 'v1', degree: 2, knots: S.knotsU, controlPoints: grid.map(row => row[1]), weights: weights.map(row => row[1]) },
  ];
  const base = context.circle(iso[2]); if (!base) return null;
  const span = base.spans.reduce((sum, s) => sum + s.phi, 0);
  if (!(span > 0 && span <= 2 * Math.PI)) return null;
  const [u0, u1] = [S.knotsU[S.degreeU], S.knotsU[S.knotsU.length - S.degreeU - 1]];
  const corners: readonly (readonly Point[])[] = [ [[u0, 0, 0], [u0, 1, 0]], [[u1, 0, 0], [u1, 1, 0]], [[u0, 0, 0], [u1, 0, 0]], [[u0, 1, 0], [u1, 1, 0]] ];
  const occupied = new Set<number>(), reconstructionLimit = 8 * Number.EPSILON * magnitude;
  let reconstructedEnd = false, residual = 0;
  for (let k = 0; k < 4; k++) {
    const use = uses.get(loop.coedges[k]);
    if (!use || use.loop !== loop.id || use.next !== loop.coedges[(k + 1) % 4] || use.prev !== loop.coedges[(k + 3) % 4]) return null;
    const edge = edges.get(use.edge); if (!edge) return null;
    if (reconstruction || !use.pcurve) {
      charge(24);
      const ownerTable = reconstruction?.table ?? table, pair = ownerTable.uses.get(edge.id);
      if (pair?.length !== 2) return null;
      const peer = pair.find(entry => entry.coedge !== use);
      if (!peer) return null;
      const { coedge: twin, loop: other } = peer, otherFace = ownerTable.faces.get(other.face);
      const next = uses.get(loop.coedges[(k + 1) % 4]), nextEdge = next && edges.get(next.edge);
      if (use.twin !== twin.id || twin.twin !== use.id || twin.sense === use.sense || (reconstruction && (use.pcurve || twin.pcurve))
        || !otherFace || otherFace === face || !ownerTable.faceLoops.get(otherFace)?.has(other.id)
        || !next || !nextEdge || edge.vertices[use.sense === 'forward' ? 1 : 0] !== nextEdge.vertices[next.sense === 'forward' ? 0 : 1]) return null;
    }
    const c = edge.curve, matches: { side: number; direction: 1 | -1; distance?: number }[] = [];
    for (let side = 0; side < 4; side++) {
      charge(c.controlPoints.length * 8 + c.knots.length + c.weights.length + 16);
      const boundary = iso[side]; let direction: 1 | -1 | undefined;
      if (reconstruction) {
        charge(c.controlPoints.length * 8 + c.knots.length + c.weights.length);
        const forward = reconstructedBoundary(c, boundary, false, reconstructionLimit);
        const backward = reconstructedBoundary(c, boundary, true, reconstructionLimit);
        if (forward !== undefined) matches.push({ side, direction: 1, distance: forward });
        if (backward !== undefined) matches.push({ side, direction: -1, distance: backward });
      } else if (boundary.degree === 2) direction = circularBoundaryDirection(c, boundary, 0);
      else if (c.degree === 1 && c.controlPoints.length === 2 && c.weights.length === 2 && unit(c.knots)
        && c.weights[0] > 0 && c.weights[0] === c.weights[1]) {
        const same = (reverse: boolean) => c.controlPoints.every((p, n) => p.every((x, d) => x === boundary.controlPoints[reverse ? 1 - n : n][d]));
        if (same(false) !== same(true)) direction = same(false) ? 1 : -1;
      }
      if (direction) matches.push({ side, direction });
    }
    if (matches.length !== 1) return null;
    const { side, direction, distance } = matches[0]; if (occupied.has(side)) return null; occupied.add(side);
    if (direction * (use.sense === 'forward' ? 1 : -1) !== SIDE_TRAVERSAL[side] * (face.sense === 'forward' ? 1 : -1)) return null;
    if (reconstruction && distance !== undefined) {
      if (edge === reconstruction.rim && side >= 2) reconstructedEnd = true;
      residual = Math.max(residual, distance);
      for (const end of ENDS) {
        const vertex = vertices.get(edge.vertices[end]), point = c.controlPoints[end ? c.controlPoints.length - 1 : 0];
        if (!vertex) return null;
        const separation = len(sub(vertex.point, point));
        if (!(separation <= reconstructionLimit)) return null;
        residual = Math.max(residual, separation);
      }
    } else {
      for (const end of ENDS) if (!vertices.get(edge.vertices[end])?.point.every((x, d) => x === c.controlPoints[end ? c.controlPoints.length - 1 : 0][d])) return null;
    }
    const pc = use.pcurve;
    if (pc) {
      const a = c.knots[c.degree], b = c.knots[c.knots.length - c.degree - 1];
      if (pc.degree !== 1 || pc.knots.length !== 4 || pc.knots[0] !== a || pc.knots[1] !== a || pc.knots[2] !== b || pc.knots[3] !== b
        || pc.weights.length !== 2 || !(pc.weights[0] > 0) || pc.weights[0] !== pc.weights[1]
        || pc.controlPoints.length !== 2 || !pc.controlPoints.every((p, n) => p.every((x, d) => x === corners[side][direction === 1 ? n : 1 - n][d]))) return null;
    }
  }
  if (reconstruction && !reconstructedEnd) return null;
  const axis = normalize(delta);
  if (Math.abs(dot(base.e1, axis)) > 512 * Number.EPSILON || Math.abs(dot(base.e2, axis)) > 512 * Number.EPSILON) return null;
  const e1 = normalize(sub(base.e1, scale(axis, dot(axis, base.e1)))), e2 = cross(axis, e1);
  const vector = (p: Point): Point => [dot(p, e1), dot(p, e2), dot(p, axis)];
  const point = (p: Point): Point => vector(sub(p, base.c));
  if (face.loops.length > 1 && !separatedInteriorRimLoops(face, table, grid[0][0], axis, height, error, charge)) return null;
  return { frontOnly: face.loops.length > 1, base: { ...base, c: [0,0,0], e1: vector(base.e1), e2: vector(base.e2) }, height, span,
    positionError: 4 * error + 2 * residual, point, vector };
}

/** A native point and a proved forward hit: never a global visible permission. */
function nativeRimHidden(chart: RimChart, center: Point, cap: 1 | -1, toward: Point, point: Point, eps: number): boolean {
  const k = 2, error = chart.positionError;
  if (!(cap * toward[k] < 0) || Math.abs(center[k] - (cap < 0 ? 0 : chart.height)) > error
    || !(Number.isFinite(eps) && eps >= 0)) return false;
  const [x,y] = point, [vx,vy] = toward, radius = chart.base.r;
  // This also rejects accidentally passing the old chord probe to the native hook.
  if (!point.every(Number.isFinite) || Math.abs(point[k] - center[k]) > error || Math.abs(Math.hypot(x, y) - radius) > error) return false;
  const A = vx * vx + vy * vy, B = x * vx + y * vy;
  const eA = 32 * Number.EPSILON * A, eB = 64 * Number.EPSILON * (Math.abs(x * vx) + Math.abs(y * vy)) + 2 * error * (Math.abs(vx) + Math.abs(vy));
  if (!(A - eA > 0 && B + eB < 0)) return false;
  // Retain the small native-point/radius reconstruction residual in the quadratic.
  // Omitting C would understate root uncertainty near tangency.
  const C = x * x + y * y - radius * radius;
  const eC = 64 * Number.EPSILON * (x * x + y * y + radius * radius) + 4 * error * (Math.abs(x) + Math.abs(y) + radius) + 4 * error * error;
  const discriminant = B * B - A * C;
  const eD = 64 * Number.EPSILON * (B * B + Math.abs(A * C)) + 2 * Math.abs(B) * eB + eB * eB + A * eC + Math.abs(C) * eA + eA * eC;
  if (!(discriminant > eD)) return false;
  let low = (-B - eB + Math.sqrt(discriminant - eD)) / (A + eA), high = (-B + eB + Math.sqrt(discriminant + eD)) / (A - eA);
  const quotientError = 64 * Number.EPSILON * Math.max(1, Math.abs(low), Math.abs(high)); low -= quotientError; high += quotientError;
  if (!(low > 0 && Number.isFinite(high))) return false;
  const t = (-B + Math.sqrt(discriminant)) / A, hit = point.map((x, a) => x + t * toward[a]) as Point;
  const hitError = 4 * error + (high - low) * Math.max(Math.abs(toward[0]), Math.abs(toward[1]), Math.abs(toward[2])) + 64 * Number.EPSILON * Math.max(1, Math.abs(point[0]), Math.abs(point[1]), Math.abs(point[2]), Math.abs(hit[0]), Math.abs(hit[1]), Math.abs(hit[2]));
  const speed = toward.reduce((sum, v) => sum + v * v, 0), depthError = 64 * Number.EPSILON * (point.reduce((sum, v, a) => sum + Math.abs(v * toward[a]), 0) + hit.reduce((sum, v, a) => sum + Math.abs(v * toward[a]), 0)) + hitError * toward.reduce((sum, v) => sum + Math.abs(v), 0);
  if (!(low * (speed - 32 * Number.EPSILON * speed) > eps + depthError && hit[k] > hitError && hit[k] < chart.height - hitError)) return false;
  const d = hit.map((x, a) => x - chart.base.c[a]);
  const angle = Math.atan2(d.reduce((s, x, a) => s + x * chart.base.e2[a], 0), d.reduce((s, x, a) => s + x * chart.base.e1[a], 0));
  const s = ((chart.base.sign * (angle - chart.base.a0)) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  const angularError = 8 * (hitError + error) / radius + 64 * Number.EPSILON;
  return s > angularError && s < chart.span - angularError;
}

/** Per-projection native topology and permissions; all work uses the caller's existing cap. */
export function convexCylinderRimSupport(toward: Point, context: ConvexRimContext):
(body: Brep, edge: BrepEdge, a: BrepFace, b: BrepFace) => Front | null {
  const tables = new WeakMap<Brep, Topology>(), { charge } = context;
  return (body, edge, a, b) => {
    charge(64); // Failed and cached queries also consume the shared projection budget.
    const circle = context.circle(edge.curve); if (!circle) return null;
    const ga = context.primitive(a), gb = context.primitive(b);
    const cylinder = ga?.kind === 'cylinder' && ga.out === 1 && gb?.kind === 'plane' ? a
      : gb?.kind === 'cylinder' && gb.out === 1 && ga?.kind === 'plane' ? b : null;
    const plane = cylinder === a ? b : a, planeGeometry = cylinder === a ? gb : ga;
    if (!cylinder || planeGeometry?.kind !== 'plane' || !context.inPlane(circle, planeGeometry)) return null;
    let table = tables.get(body);
    if (!table) { table = topology(body, charge); tables.set(body, table); }
    if (!table.valid || table.edges.get(edge.id) !== edge || table.faces.get(a.id) !== a
      || table.faces.get(b.id) !== b || a === b) return null;
    const uses = table.uses.get(edge.id);
    if (!uses || uses.length !== 2) return null;
    const ua = uses[0].loop.face === a.id ? uses[0] : uses[1].loop.face === a.id ? uses[1] : null;
    const ub = uses[0].loop.face === b.id ? uses[0] : uses[1].loop.face === b.id ? uses[1] : null;
    if (!ua || !ub || ua === ub || ua.loop.kind !== 'outer' || ub.loop.kind !== 'outer'
      || ua.coedge.twin !== ub.coedge.id || ub.coedge.twin !== ua.coedge.id
      || !table.faceLoops.get(a)!.has(ua.loop.id) || !table.faceLoops.get(b)!.has(ub.loop.id)) return null;
    if (table.fronts.has(edge)) return table.fronts.get(edge)!;
    const use = cylinder === a ? ua : ub, planeUse = plane === a ? ua : ub;
    const planeBound = planePcurveMatches(edge, plane, planeUse, charge);
    const exact = planeBound ? completeCylinderChart(cylinder, table, context) : null;
    const exactEnd = !!exact && wholeEnd(edge, cylinder, use, charge);
    // Stored Boolean boundaries may have roundoff in their duplicated coefficients and no pcurves.
    const chart = exactEnd ? exact : !use.coedge.pcurve && !planeUse.coedge.pcurve
      ? completeCylinderChart(cylinder, table, context, { rim: edge, table }) : null;
    let result: Front | null = null;
    if (chart) {
      const n = chart.vector(planeGeometry.n), cap = n[2] < 0 ? -1 : 1;
      if (Math.abs(n[0]) <= 512 * Number.EPSILON && Math.abs(n[1]) <= 512 * Number.EPSILON
        && Math.abs(n[2] - cap) <= 512 * Number.EPSILON) {
        const center = chart.point(circle.c), ray = chart.vector(toward);
        const margin = exactEnd ? 0 : chart.positionError * len(toward);
        const query = (count: 64 | 128) => context.chargeQuery ? context.chargeQuery(count, body, edge) : charge(count);
        result = Object.assign((point: Point) => { query(64); return nativeRimFront(point, circle.c, toward)
          && (margin === 0 || dot(sub(point, circle.c), toward) > margin); },
        chart.frontOnly ? {} : { nativeHidden: (point: Point, epsilon: number) => { query(128); return nativeRimHidden(chart, center, cap, ray, chart.point(point), epsilon); } });
      }
    }
    table.fronts.set(edge, result); return result;
  };
}
