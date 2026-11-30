// Exact self-hit witnesses for a sampled silhouette on a coefficient-checked regular torus.
// These witnesses only reject hidden runs. Drawn points and every triangle query keep the
// original marching contour; no foreign occluder is tested at a displaced probe.
import type { Curve, Point } from '../types.js';
import { curveDomain, surfaceDomain } from '../core/math.js';
import { cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Brep, BrepCoedge, BrepEdge, BrepFace, BrepLoop, BrepVertex } from './brep-core.js';
import type { CircleSilhouetteSupport, CircularTorusSupport } from './brep-hidden-circle-support.js';
import { circularBoundaryDirection as directionOf } from './sweep-circular-join-bindings.js';

interface Topology {
  loops: Map<string, BrepLoop>; coedges: Map<string, BrepCoedge>;
  edges: Map<string, BrepEdge>; vertices: Map<string, BrepVertex>;
}
const TAU = 2 * Math.PI, EPS = Number.EPSILON;
const CORNERS = [[0, 1], [1, 2], [3, 2], [0, 3]] as const;
const wrap = (angle: number) => (angle % TAU + TAU) % TAU;
function margin(angle: number, start: number, span: number): number {
  const t = wrap(Math.sign(span) * (angle - start)), extent = Math.abs(span);
  return t <= extent ? Math.min(t, extent - t) : -Math.min(t - extent, TAU - t);
}

/** All setup and queries share one explicit budget across the projection's B-reps. */
export function torusSilhouetteVisibility(toward: Point, support: CircleSilhouetteSupport):
(body: Brep, face: BrepFace, correctionBound: number) => ((point: Point) => boolean) | undefined {
  const bodies = new Map<Brep, Topology>(), charts = new Map<Brep, Map<BrepFace, CircularTorusSupport | null>>();
  let work = 0;
  const charge = (count: number) => {
    work += count;
    if (work > 2000000) throw new Error('Torus contour self-visibility work budget exceeded.');
  };
  const topology = (body: Brep): Topology => {
    let result = bodies.get(body); if (result) return result;
    charge(body.loops.length + body.coedges.length + body.edges.length + body.vertices.length);
    result = { loops: new Map(), coedges: new Map(), edges: new Map(), vertices: new Map() };
    for (const loop of body.loops) result.loops.set(loop.id, loop);
    for (const use of body.coedges) result.coedges.set(use.id, use);
    for (const edge of body.edges) result.edges.set(edge.id, edge);
    for (const vertex of body.vertices) result.vertices.set(vertex.id, vertex);
    bodies.set(body, result); return result;
  };
  return (body, face, correctionBound) => {
    charge(1);
    let byFace = charts.get(body), chart = byFace?.get(face);
    if (chart === undefined) {
      chart = support.torus(face);
      if (chart && !fullChart(topology(body), face, chart, charge)) chart = null;
      if (!byFace) { byFace = new Map(); charts.set(body, byFace); }
      byFace.set(face, chart);
    }
    if (!chart || !(correctionBound > 0 && Number.isFinite(correctionBound))) return;
    const R = chart;
    return point => { charge(128); return selfHit(R, point, toward, correctionBound); };
  };
}

/** Four whole native boundary curves, one bijective outer UV rectangle, and no holes.
 * A BrepEdge uses its complete curve domain. Coedge sense and any pcurve must identify
 * that same complete interval; four names or four approximate samples are insufficient.
 */
function fullChart(topology: Topology, face: BrepFace, R: CircularTorusSupport, charge: (count: number) => void): boolean {
  if (face.surface.kind !== 'surface' || face.loops.length !== 1) return false;
  const angular = Math.abs(R.angularSpan), profile = Math.abs(R.profileSpan);
  if (!(angular > 1024 * EPS && angular <= TAU && profile > 1024 * EPS && profile <= TAU)) return false;
  const S = face.surface, loop = topology.loops.get(face.loops[0]);
  if (!loop || loop.kind !== 'outer' || loop.coedges.length !== 4 || new Set(loop.coedges).size !== 4) return false;
  const grid = S.controlPoints, W = S.weights, nu = grid.length, nv = grid[0].length, D = surfaceDomain(S);
  charge(8 * (nu + nv) + S.knotsU.length + S.knotsV.length);
  const boundaries: Curve[] = [
    { kind: 'curve', id: 'v0', degree: S.degreeU, knots: S.knotsU, controlPoints: grid.map(row => row[0]), weights: W.map(row => row[0]) },
    { kind: 'curve', id: 'u1', degree: S.degreeV, knots: S.knotsV, controlPoints: grid[nu - 1], weights: W[nu - 1] },
    { kind: 'curve', id: 'v1', degree: S.degreeU, knots: S.knotsU, controlPoints: grid.map(row => row[nv - 1]), weights: W.map(row => row[nv - 1]) },
    { kind: 'curve', id: 'u0', degree: S.degreeV, knots: S.knotsV, controlPoints: grid[0], weights: W[0] },
  ];
  let magnitude = Math.max(1, R.major, R.minor);
  // The complete net has already been charged and certified by support.torus.
  charge(nu * nv);
  for (const row of grid) for (const p of row) for (let k = 0; k < 3; k++) magnitude = Math.max(magnitude, Math.abs(p[k]));
  const eps = 1024 * EPS * magnitude; if (eps > R.minor * 1e-6) return false;
  const uv: Point[] = [[D.u[0], D.v[0], 0], [D.u[1], D.v[0], 0], [D.u[1], D.v[1], 0], [D.u[0], D.v[1], 0]];
  const visited = new Set<number>(), steps: [number, number][] = [];
  for (let k = 0; k < 4; k++) {
    const use = topology.coedges.get(loop.coedges[k]);
    if (!use || use.loop !== loop.id || use.next !== loop.coedges[(k + 1) % 4] || use.prev !== loop.coedges[(k + 3) % 4]) return false;
    const edge = topology.edges.get(use.edge); if (!edge) return false;
    let side = -1, direction: 1 | -1 | undefined;
    for (let j = 0; j < 4; j++) {
      charge(edge.curve.knots.length + 4 * edge.curve.controlPoints.length + edge.curve.weights.length + 1);
      const match = directionOf(edge.curve, boundaries[j], eps);
      if (match) { if (side !== -1) return false; side = j; direction = match; }
    }
    if (side < 0 || !direction || visited.has(side)) return false;
    visited.add(side);
    const first = topology.vertices.get(edge.vertices[0]), last = topology.vertices.get(edge.vertices[1]);
    if (!first || !last || len(sub(first.point, edge.curve.controlPoints[0])) > eps || len(sub(last.point, edge.curve.controlPoints.at(-1)!)) > eps) return false;
    const forward = direction * (use.sense === 'forward' ? 1 : -1) === 1;
    steps.push(forward ? [CORNERS[side][0], CORNERS[side][1]] : [CORNERS[side][1], CORNERS[side][0]]);
    if (use.pcurve) {
      const pc = use.pcurve, [a, b] = curveDomain(edge.curve);
      charge(pc.controlPoints.length + pc.knots.length + pc.weights.length);
      if (pc.degree !== 1 || pc.controlPoints.length !== 2 || pc.weights.length !== 2 || !(pc.weights[0] > 0) || pc.weights[0] !== pc.weights[1]
        || pc.knots.length !== 4 || pc.knots[0] !== a || pc.knots[1] !== a || pc.knots[2] !== b || pc.knots[3] !== b) return false;
      const start = direction === 1 ? CORNERS[side][0] : CORNERS[side][1], end = direction === 1 ? CORNERS[side][1] : CORNERS[side][0];
      const uvError = 1024 * EPS * Math.max(1, Math.abs(D.u[0]), Math.abs(D.u[1]), Math.abs(D.v[0]), Math.abs(D.v[1]));
      if (len(sub(pc.controlPoints[0], uv[start])) > uvError || len(sub(pc.controlPoints[1], uv[end])) > uvError) return false;
    }
  }
  return steps.every((step, k) => step[1] === steps[(k + 1) % 4][0]);
}

function selfHit(R: CircularTorusSupport, p: Point, view: Point, correctionBound: number): boolean {
  const d = sub(p, R.center), height = dot(d, R.axis), radial = sub(d, scale(R.axis, height)), rho = len(radial);
  const magnitude = Math.max(1, len(p), len(R.center), R.major, R.minor), positionError = 1024 * EPS * magnitude;
  if (!(rho > positionError) || positionError > R.minor * 1e-6) return false;
  const E = unit(radial), a = dot(R.axis, view), b = dot(E, view), L = Math.hypot(a, b);
  const eE = 32 * EPS + 8 * positionError / rho, ea = 32 * EPS, eb = 32 * EPS + eE;
  if (!(L > 16 * (ea + eb))) return false; // the whole meridian is tangent: branch is ambiguous
  let co = a / L, si = -b / L;
  if (co * (rho - R.major) + si * height < 0) { co = -co; si = -si; }
  const eco = 8 * (ea + eb) / L;
  const q: Point = [R.center[0] + (R.major + R.minor * co) * E[0] + R.minor * si * R.axis[0],
    R.center[1] + (R.major + R.minor * co) * E[1] + R.minor * si * R.axis[1],
    R.center[2] + (R.major + R.minor * co) * E[2] + R.minor * si * R.axis[2]];
  const E2 = cross(R.axis, R.radial), theta = Math.atan2(dot(E, E2), dot(E, R.radial)), phi = Math.atan2(si, co);
  const qError = 8 * (positionError + R.minor * eco) / Math.min(R.major - R.minor, R.minor);
  if (len(sub(q, p)) > correctionBound || margin(theta, R.angularStart, R.angularSpan) <= qError || margin(phi, R.profileStart, R.profileSpan) <= qError) return false;

  // At q, F(q+t*v) = t²*(t²+4*B*t+C2). Construct B and the discriminant
  // in the local carrier frame, avoiding subtraction of large translated worlds.
  const B = R.major * b, eB = R.major * eb + 32 * EPS * Math.abs(B);
  const discriminant = -4 * R.major * (R.major * a * a + R.minor * co);
  const error = 128 * EPS * 4 * R.major * (R.major * a * a + R.minor * Math.abs(co))
    + 4 * R.major * (2 * R.major * Math.abs(a) * ea + R.minor * eco);
  if (!(discriminant > error)) return false; // absent or numerically double hit
  const low = Math.sqrt(discriminant - error), high = Math.sqrt(discriminant + error), root = Math.sqrt(discriminant);
  const stable = -2 * B - (B >= 0 ? 1 : -1) * root, C2 = 4 * B * B - discriminant;
  if (stable === 0) return false;
  for (let k = 0; k < 2; k++) {
    const t = k ? C2 / stable : stable, positive = t + 2 * B >= 0;
    const lo = -2 * (B + eB) + (positive ? low : -high), hi = -2 * (B - eB) + (positive ? high : -low);
    if (!(lo > positionError && t >= lo && t <= hi)) continue;
    const hit: Point = [q[0] + t * view[0], q[1] + t * view[1], q[2] + t * view[2]];
    const x = sub(hit, R.center), h = dot(x, R.axis), r = sub(x, scale(R.axis, h)), radialLength = len(r);
    const angle = Math.atan2(dot(r, E2), dot(r, R.radial)), meridian = Math.atan2(h, radialLength - R.major);
    const angularError = 8 * (hi - lo + positionError + R.minor * eco) / Math.min(R.major - R.minor, R.minor);
    // Only a strict interior hit on this proven whole chart is an occluder.
    // Hits on a trim/chart boundary or near t=0 keep the original sampled result.
    if (margin(angle, R.angularStart, R.angularSpan) > angularError && margin(meridian, R.profileStart, R.profileSpan) > angularError) return true;
  }
  return false;
}
