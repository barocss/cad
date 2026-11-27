// Private permission for native probes on complete convex cylinder/cap rims.
// Recognition and the projection-wide work budget belong to circle support.
import { binary64Dyadic } from '../core/dyadic.js';
import type { Curve, Point } from '../types.js';
import type { FaceGeometry } from './analytic-boolean.js';
import type { Brep, BrepCoedge, BrepEdge, BrepFace, BrepLoop } from './brep-core.js';
import type { circleOf } from './brep-tessellate.js';
import { directionOf } from './sweep-circular-join-bindings.js';

type Circle = NonNullable<ReturnType<typeof circleOf>>;
type Plane = Extract<FaceGeometry, { kind: 'plane' }>;
type Primitive = Exclude<FaceGeometry, { kind: 'other' }>;
type Front = (point: Point) => boolean;
export interface ConvexRimContext {
  circle(curve: Curve): Circle | null;
  primitive(face: BrepFace): Primitive | null;
  inPlane(circle: Circle, plane: Plane): boolean;
  charge(count: number): void;
}
interface Use { coedge: BrepCoedge; loop: BrepLoop }
interface Topology {
  valid: boolean;
  edges: Map<string, BrepEdge>;
  faces: Map<string, BrepFace>;
  faceLoops: Map<BrepFace, Set<string>>;
  uses: Map<string, Use[]>;
  fronts: Map<BrepEdge, Front | null>;
}
const ENDS = [0, 1] as const;

function topology(body: Brep, charge: ConvexRimContext['charge']): Topology {
  charge(body.edges.length + body.faces.length + body.loops.length + body.coedges.length);
  const edges = new Map<string, BrepEdge>(), faces = new Map<string, BrepFace>();
  const faceLoops = new Map<BrepFace, Set<string>>(), uses = new Map<string, Use[]>();
  const loops = new Map<string, { loop: BrepLoop; members: Set<string> }>();
  let valid = true;
  for (const edge of body.edges) { if (edges.has(edge.id)) valid = false; edges.set(edge.id, edge); }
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
    loops.set(loop.id, { loop, members });
  }
  const ids = new Set<string>();
  for (const coedge of body.coedges) {
    if (ids.has(coedge.id)) valid = false;
    ids.add(coedge.id);
    const entry = loops.get(coedge.loop);
    if (!entry || !entry.members.has(coedge.id)) { valid = false; continue; }
    let list = uses.get(coedge.edge);
    if (!list) { list = []; uses.set(coedge.edge, list); }
    list.push({ coedge, loop: entry.loop });
  }
  return { valid, edges, faces, faceLoops, uses, fronts: new Map() };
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
    const direction = directionOf(edge.curve, boundary, 0);
    if (direction && pcurveMatches(edge, face, use, end, direction, charge)) matches++;
  }
  return matches === 1;
}

/** Exact sign of (point - circle center) dot view from stored binary64 values. */
function front(point: Point, center: Point, toward: Point): boolean {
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
    // A plane pcurve needs its own complete affine/rational mapping proof. Until
    // then it keeps the original path rather than trusting sampled agreement.
    const result = !planeUse.coedge.pcurve && wholeEnd(edge, cylinder, use, charge)
      ? (point: Point) => { charge(64); return front(point, circle.c, toward); } : null;
    table.fronts.set(edge, result); return result;
  };
}
