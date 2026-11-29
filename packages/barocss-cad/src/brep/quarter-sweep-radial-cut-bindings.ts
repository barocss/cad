import { surfaceDomain } from '../core/math.js';
import { add, cross, len, scale, sub } from '../core/vec3.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { affinePlaneQuadraticBinding } from './affine-plane-binding.js';
import { checkBrep, type Brep, type BrepFace } from './brep-core.js';
import { circleOf } from './brep-tessellate.js';
import { readAffineBoxPlane, signedPlaneDistance, type Plane } from './finite-box-binding.js';
import { bindQuarterCutIsoBoundary, isoCurve } from './quarter-sweep-radial-curve.js';
import { proveQuarterSweepRadialCut } from './quarter-sweep-radial-cut-proof.js';
import { sameSurfaceChart } from './surface-chart-identity.js';

interface Sources {
  readonly complete: boolean;
  readonly faceSources: ReadonlyMap<string, {
    readonly complete: boolean;
    readonly sources: readonly { readonly operand: 0 | 1; readonly faceId: string }[];
  }>;
}
interface Wall { face: BrepFace; interval: readonly [number, number] }
const angular = 1024 * Number.EPSILON;
const distance = (a: Point, b: Point) => len(sub(a, b));

/** Selection only. Native coefficients, signed supports and finite removal are proved separately. */
export function quarterSweepRadialCutCandidate(a: Brep, b: Brep): boolean {
  return a.source.family === 'sweep-curve' && a.bodies.length === 1 && a.bodies[0].kind === 'solid'
    && a.shells.length === 1 && a.shells[0].closed && a.faces.length === 4 && a.loops.length === 4
    && a.coedges.length === 12 && a.edges.length === 6 && a.vertices.length === 4
    && a.faces.filter(face => face.surface.kind === 'surface' && face.surface.degreeU === 2 && face.surface.degreeV === 2
      && face.surface.controlPoints.length === 3 && face.surface.controlPoints.every(row => row.length === 5)).length === 2
    && b.bodies.length === 1 && b.bodies[0].kind === 'solid' && b.shells.length === 1 && b.shells[0].closed
    && b.faces.length === 6 && b.loops.length === 6 && b.coedges.length === 24 && b.edges.length === 12 && b.vertices.length === 8;
}

function sameBinding(actual: Curve, expected: Curve): boolean {
  const size = Math.max(1, geometryScaleMM(expected.controlPoints));
  return actual.degree === expected.degree && actual.knots.length === expected.knots.length
    && actual.knots.every((k, i) => k === expected.knots[i]) && actual.weights.length === expected.weights.length
    && actual.weights.every((w, i) => w > 0 && Number.isFinite(w)
      && Math.abs(w / actual.weights[0] - expected.weights[i] / expected.weights[0]) <= angular)
    && actual.controlPoints.length === expected.controlPoints.length
    && actual.controlPoints.every((p, i) => distance(p, expected.controlPoints[i]) <= angular * size);
}

/** Match all four native wall boundaries and both complete, signed disk loops. */
function completeBindings(body: Brep, walls: readonly Wall[], caps: readonly Plane[], allowance: number): Map<string, Curve> | undefined {
  const owners = new Map(body.faces.flatMap(face => face.loops.map(id => [id, face] as const)));
  const loops = new Map(body.loops.map(loop => [loop.id, loop]));
  const uses = new Map(body.coedges.map(use => [use.id, use]));
  const edges = new Map(body.edges.map(edge => [edge.id, edge]));
  const vertices = new Map(body.vertices.map(vertex => [vertex.id, vertex]));
  if (owners.size !== 4 || loops.size !== 4 || uses.size !== 12 || edges.size !== 6 || vertices.size !== 4
    || body.faces.some(face => face.loops.length !== 1) || walls.length !== 2 || caps.length !== 2
    || new Set([...walls.map(wall => wall.face.id), ...caps.map(cap => cap.face.id)]).size !== 4) return;
  const bindings = new Map<string, Curve>();
  const wallIds = new Set(walls.map(wall => wall.face.id)), capIds = new Set(caps.map(cap => cap.face.id));
  const topology = (face: BrepFace, count: number) => {
    const loop = loops.get(face.loops[0]);
    if (!loop || loop.face !== face.id || loop.kind !== 'outer' || owners.get(loop.id) !== face
      || loop.coedges.length !== count || new Set(loop.coedges).size !== count) return;
    for (let i = 0; i < count; i++) {
      const use = uses.get(loop.coedges[i]), next = uses.get(loop.coedges[(i + 1) % count]);
      const edge = use && edges.get(use.edge), nextEdge = next && edges.get(next.edge);
      if (!use || !next || !edge || !nextEdge || use.loop !== loop.id
        || use.next !== next.id || next.prev !== use.id) return;
      const end = edge.vertices[use.sense === 'forward' ? 1 : 0];
      if (end !== nextEdge.vertices[next.sense === 'forward' ? 0 : 1]) return;
    }
    return loop;
  };
  for (const wall of walls) {
    if (wall.face.surface.kind !== 'surface') return;
    const surface = wall.face.surface, { v } = surfaceDomain(surface), [lo, hi] = wall.interval;
    if (!(lo < hi)) return;
    const charts = [
      { varying: 'v' as const, fixed: lo, interval: v },
      { varying: 'v' as const, fixed: hi, interval: v },
      { varying: 'u' as const, fixed: v[0], interval: wall.interval },
      { varying: 'u' as const, fixed: v[1], interval: wall.interval },
    ].map(chart => Object.assign(chart, { curve: isoCurve(surface, chart.varying, chart.fixed) }));
    const loop = topology(wall.face, 4);
    if (!loop) return;
    const matched = new Set<number>();
    const points: [Point, Point][] = [];
    for (const id of loop.coedges) {
      const use = uses.get(id)!, edge = edges.get(use.edge)!;
      const matches = charts.flatMap((chart, index) => {
        const binding = bindQuarterCutIsoBoundary(edge.curve, chart.curve, chart.varying, chart.fixed, chart.interval, allowance);
        return binding ? [{ index, binding }] : [];
      });
      if (matches.length !== 1 || matched.has(matches[0].index)) return;
      const { index, binding } = matches[0];
      if (binding.degree !== 1 || binding.controlPoints.length < 2 || binding.weights.some(w => !(w > 0 && Number.isFinite(w)))) return;
      matched.add(index); bindings.set(id, binding);
      const normalize = (p: Point): Point => [(p[0] - lo) / (hi - lo), (p[1] - v[0]) / (v[1] - v[0]), 0];
      const first = normalize(binding.controlPoints[0]), last = normalize(binding.controlPoints.at(-1)!);
      points.push(use.sense === 'forward' ? [first, last] : [last, first]);
    }
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const [a, b] = points[i];
      if (distance(b, points[(i + 1) % points.length][0]) > angular) return;
      area += a[0] * b[1] - b[0] * a[1];
    }
    if (Math.abs(area * (wall.face.sense === 'forward' ? 1 : -1) - 2) > angular) return;
  }
  for (const cap of caps) {
    const loop = topology(cap.face, 2);
    if (!loop || cap.face.surface.kind !== 'surface') return;
    let angle = 0, angularAllowance = angular;
    for (const id of loop.coedges) {
      const use = uses.get(id)!, edge = edges.get(use.edge)!, circle = circleOf(edge.curve);
      const binding = affinePlaneQuadraticBinding(edge.curve, cap.face.surface, allowance);
      if (!circle || !binding || !(circle.r > allowance)) return;
      const normal = scale(cross(circle.e1, circle.e2), circle.sign * (use.sense === 'forward' ? 1 : -1));
      if (distance(normal, cap.normal) > angular + allowance / circle.r) return;
      angle += circle.spans.reduce((sum, span) => sum + span.phi, 0);
      // The actual canonical rim retains the Boolean's bounded coefficient roundoff.
      angularAllowance += 8 * allowance / circle.r;
      bindings.set(id, binding);
    }
    if (Math.abs(angle - 2 * Math.PI) > angularAllowance) return;
  }
  let seams = 0, rims = 0;
  for (const edge of body.edges) {
    const pair = body.coedges.filter(use => use.edge === edge.id);
    if (pair.length !== 2 || pair[0].twin !== pair[1].id || pair[1].twin !== pair[0].id || pair[0].sense === pair[1].sense) return;
    const first = owners.get(pair[0].loop), second = owners.get(pair[1].loop);
    if (!first || !second || first === second) return;
    if (wallIds.has(first.id) && wallIds.has(second.id)) seams++;
    else if ((wallIds.has(first.id) && capIds.has(second.id)) || (capIds.has(first.id) && wallIds.has(second.id))) rims++;
    else return;
  }
  if (seams !== 2 || rims !== 4 || bindings.size !== 12
    || body.coedges.some(use => !bindings.has(use.id) || (use.pcurve && !sameBinding(use.pcurve, bindings.get(use.id)!)))) return;
  return bindings;
}

/** Add only the twelve missing bindings after a complete radial terminal-cut proof. */
export function bindQuarterSweepRadialCutBindings(a: Brep, b: Brep, result: Brep, tolerance: number, sources: Sources | undefined): Brep | undefined {
  if (!sources?.complete || !quarterSweepRadialCutCandidate(a, b) || sources.faceSources.size !== 4
    || result.bodies.length !== 1 || result.bodies[0].kind !== 'solid' || result.shells.length !== 1 || !result.shells[0].closed
    || result.faces.length !== 4 || result.loops.length !== 4 || result.coedges.length !== 12 || result.edges.length !== 6 || result.vertices.length !== 4
    || !checkBrep(a, { strict: true }).valid || !checkBrep(result, { strict: true }).valid) return;
  const native = new Map(a.faces.map(face => [face.id, face])), tool = new Map(b.faces.map(face => [face.id, face]));
  const represented = new Set<string>(), parents = new Map<string, BrepFace>();
  let newCap: BrepFace | undefined, active: BrepFace | undefined;
  for (const face of result.faces) {
    const receipt = sources.faceSources.get(face.id);
    if (!receipt?.complete || receipt.sources.length !== 1 || face.loops.length !== 1 || face.surface.kind !== 'surface') return;
    const source = receipt.sources[0], parent = (source.operand === 0 ? native : tool).get(source.faceId);
    const key = `${source.operand}:${source.faceId}`;
    if (!parent || represented.has(key)) return;
    represented.add(key); parents.set(face.id, parent);
    if (source.operand === 1) {
      if (newCap) return;
      newCap = face; active = parent;
    }
  }
  if (!newCap || !active) return;
  const proof = proveQuarterSweepRadialCut(a, b, active, tolerance);
  if (!proof) return;
  const { roundoff, allowance } = proof;
  const sourceCaps = a.faces.flatMap(face => { const cap = readAffineBoxPlane(face, roundoff); return cap ? [cap] : []; });
  const sourceWalls = proof.walls.map(face => ({ face, interval: surfaceDomain(face.surface as Surface).u }));
  if (sourceCaps.length !== 2 || !completeBindings(a, sourceWalls, sourceCaps, allowance)) return;
  const caps: Plane[] = [], walls: Wall[] = [];
  for (const face of result.faces) {
    const parent = parents.get(face.id)!;
    if (face === newCap) {
      const cap = readAffineBoxPlane(face, roundoff), cutter = readAffineBoxPlane(active, roundoff);
      if (!cap || !cutter || len(add(cap.normal, cutter.normal)) > angular
        || (face.surface as Surface).controlPoints.flat().some(p => Math.abs(signedPlaneDistance(cutter, p)) > allowance)) return;
      caps.push(cap);
    } else if (proof.walls.includes(parent)) {
      if (parent.surface.kind !== 'surface' || face.surface.kind !== 'surface' || parent.sense !== face.sense
        || !sameSurfaceChart(parent.surface, face.surface)) return;
      const { u } = surfaceDomain(face.surface);
      walls.push({ face, interval: proof.retainedU === 0 ? [u[0], proof.cutU] : [proof.cutU, u[1]] });
    } else {
      if (parent !== proof.retainedCap) return;
      const cap = readAffineBoxPlane(face, roundoff), original = sourceCaps.find(cap => cap.face === parent);
      if (!cap || !original || distance(cap.normal, original.normal) > angular
        || (face.surface as Surface).controlPoints.flat().some(p => Math.abs(signedPlaneDistance(original, p)) > allowance)) return;
      caps.push(cap);
    }
  }
  if (walls.length !== 2 || caps.length !== 2) return;
  const bindings = completeBindings(result, walls, caps, allowance);
  if (!bindings) return;
  const rebound = { ...result, coedges: result.coedges.map(use => use.pcurve ? use : Object.assign({}, use, { pcurve: bindings.get(use.id)! })) };
  const report = checkBrep(rebound, { strict: true });
  if (report.valid && report.topology.length === 1 && report.topology[0].genus === 0 && report.maximumPcurveGap <= allowance) return rebound;
}
