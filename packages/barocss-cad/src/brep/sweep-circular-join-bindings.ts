import { curveDomain, evaluateCurve, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, sub } from '../core/vec3.js';
import { revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { affinePlaneQuadraticBinding } from './affine-plane-binding.js';
import { faceGeometry, type booleanAnalyticTraced } from './analytic-boolean.js';
import type { Brep, BrepCoedge, BrepEdge, BrepFace, BrepVertex } from './brep-core.js';
import { circleOf } from './brep-tessellate.js';

/** Compare the complete rational coefficients, allowing only reconstruction roundoff and edge reversal. */
export function circularBoundaryDirection(edge: Curve, boundary: Curve, roundoff: number): 1 | -1 | undefined {
  if (edge.degree !== 2 || boundary.degree !== 2 || edge.knots.length !== boundary.knots.length
    || edge.controlPoints.length !== boundary.controlPoints.length || edge.weights.length !== boundary.weights.length) return;
  const [a, b] = curveDomain(edge), [c, d] = curveDomain(boundary);
  if (!(a < b && c < d) || edge.weights.some(w => !(w > 0)) || boundary.weights.some(w => !(w > 0))) return;
  const same = (reverse: boolean) => edge.knots.every((knot, i) => {
    const j = reverse ? boundary.knots.length - 1 - i : i;
    const at = (boundary.knots[j] - c) / (d - c);
    return Math.abs((knot - a) / (b - a) - (reverse ? 1 - at : at)) <= 64 * Number.EPSILON;
  }) && edge.weights.every((weight, i) => {
    const j = reverse ? edge.weights.length - 1 - i : i, first = reverse ? boundary.weights.at(-1)! : boundary.weights[0];
    return Math.abs(weight / edge.weights[0] - boundary.weights[j] / first) <= 64 * Number.EPSILON
      && len(sub(edge.controlPoints[i], boundary.controlPoints[j])) <= roundoff;
  });
  const forward = same(false), reversed = same(true);
  if (forward !== reversed) return forward ? 1 : -1;
}

interface ChartCurve { curve: Curve; fixed: number; domain: readonly [number, number]; varying: 'u' | 'v' }

function clampedBoundaries(surface: Surface): ChartCurve[] {
  const { u, v } = surfaceDomain(surface), boundaries: ChartCurve[] = [], grid = surface.controlPoints;
  const boundary = (degree: number, knots: number[], controlPoints: Point[], weights: number[], fixed: number,
    domain: readonly [number, number], varying: 'u' | 'v') => {
    boundaries.push({ curve: { kind: 'curve', id: 'boundary', degree, knots, controlPoints, weights }, fixed, domain, varying });
  };
  for (const end of [0, 1]) {
    const row = end ? grid.length - 1 : 0, col = end ? grid[0].length - 1 : 0;
    const clamped = (knots: number[], degree: number, at: number) =>
      (end ? knots.slice(-degree - 1) : knots.slice(0, degree + 1)).every(knot => knot === at);
    if (clamped(surface.knotsU, surface.degreeU, u[end]))
      boundary(surface.degreeV, surface.knotsV, grid[row], surface.weights[row], u[end], v, 'v');
    if (clamped(surface.knotsV, surface.degreeV, v[end]))
      boundary(surface.degreeU, surface.knotsU, grid.map(row => row[col]), surface.weights.map(row => row[col]), v[end], u, 'u');
  }
  return boundaries;
}

function chartBinding(edge: Curve, { fixed, domain, varying }: ChartCurve, direction: 1 | -1): Curve {
  const [a, b] = curveDomain(edge), range = direction === 1 ? domain : [domain[1], domain[0]];
  const point = (at: number): Point => varying === 'u' ? [at, fixed, 0] : [fixed, at, 0];
  return { kind: 'curve', id: 'pcurve', degree: 1, knots: [a, a, b, b],
    controlPoints: [point(range[0]), point(range[1])], weights: [1, 1] };
}

/** A whole circular boundary of a clamped chart. No inverse map, sampled fit or interior isocurve is admitted. */
function circularBinding(edge: Curve, surface: Surface, roundoff: number): Curve | undefined {
  const matches = clampedBoundaries(surface).flatMap(chart => {
    const direction = circularBoundaryDirection(edge, chart.curve, roundoff);
    return direction ? [chartBinding(edge, chart, direction)] : [];
  });
  if (matches.length === 1) return matches[0];
}

function boundAs(actual: Curve | null, expected: Curve | undefined): boolean {
  return !!actual && !!expected && actual.degree === expected.degree && actual.weights.length === expected.weights.length
    && actual.weights.every((weight, i) => weight > 0 && Number.isFinite(weight)
      && weight / actual.weights[0] === expected.weights[i] / expected.weights[0])
    && actual.knots.length === expected.knots.length && actual.knots.every((knot, i) => knot === expected.knots[i])
    && actual.controlPoints.length === expected.controlPoints.length && actual.controlPoints.every((point, i) =>
      len(sub(point, expected.controlPoints[i])) <= 512 * Number.EPSILON * Math.max(1, geometryScaleMM(expected.controlPoints)));
}

function sameSurfaceChart(a: Surface, b: Surface): boolean {
  const equal = (left: readonly number[], right: readonly number[]) =>
    left.length === right.length && left.every((value, i) => value === right[i]);
  return a.degreeU === b.degreeU && a.degreeV === b.degreeV && equal(a.knotsU, b.knotsU) && equal(a.knotsV, b.knotsV)
    && a.weights.length === b.weights.length && a.weights.every((row, i) => equal(row, b.weights[i]))
    && a.controlPoints.length === b.controlPoints.length && a.controlPoints.every((row, i) =>
      row.length === b.controlPoints[i].length && row.every((point, j) => equal(point, b.controlPoints[i][j])));
}

function joinOwners(body: Brep, edge: string, scaleMM: number, allowConeBlend = false) {
  const uses = body.coedges.filter(use => use.edge === edge);
  if (uses.length !== 2 || uses[0].twin !== uses[1].id || uses[1].twin !== uses[0].id || uses[0].sense === uses[1].sense) return;
  const owners = uses.map(use => {
    const faces = body.faces.filter(face => face.loops.includes(use.loop));
    if (faces.length !== 1 || faces[0].surface.kind !== 'surface') return;
    const face = faces[0], surface = face.surface as Surface;
    const geometry = faceGeometry(face, scaleMM), revolution = geometry.kind === 'other' ? revolutionOf(surface, scaleMM) : undefined;
    const profile = revolution?.profile;
    const roundoff = 512 * Number.EPSILON * scaleMM;
    const cone = profile?.kind === 'line' && Math.min(profile.p[0], profile.q[0]) > roundoff
      && Math.abs(profile.p[0] - profile.q[0]) > roundoff && Math.abs(profile.p[1] - profile.q[1]) > roundoff ? revolution : undefined;
    const plane = geometry.kind === 'plane' ? geometry : undefined;
    const kind = geometry.kind === 'cylinder' ? 'cylinder' : profile?.kind === 'arc' ? 'torus' : cone ? 'cone' : plane ? 'plane' : undefined;
    const torus = revolution?.profile.kind === 'arc' ? {
      center: add(revolution.c, scale(revolution.a, revolution.profile.c[1])), axis: revolution.a,
      major: revolution.profile.c[0], minor: revolution.profile.r,
    } : undefined;
    const cylinder = geometry.kind === 'cylinder' ? geometry : undefined;
    return kind ? { use, face, surface, kind, torus, cylinder, cone, plane } : undefined;
  });
  const [first, second] = owners;
  if (!first || !second || first.face.id === second.face.id) return;
  const cone = first.cone ?? second.cone, cylinder = first.cylinder ?? second.cylinder;
  const plane = first.plane ?? second.plane;
  if (plane) {
    if (cone && len(cross(cone.a, plane.n)) <= 512 * Number.EPSILON) return [first, second];
    return;
  }
  if (cone) {
    const roundoff = 512 * Number.EPSILON * scaleMM;
    if (cylinder && len(cross(cone.a, cylinder.a)) * cylinder.r <= roundoff
      && len(cross(sub(cone.c, cylinder.c), cylinder.a)) <= roundoff) return [first, second];
    const torus = first.torus ?? second.torus;
    if (allowConeBlend && torus && torus.major > torus.minor && torus.minor > 0
      && len(cross(cone.a, torus.axis)) * torus.major <= roundoff
      && len(cross(sub(cone.c, torus.center), torus.axis)) <= roundoff) return [first, second];
    return;
  }
  if (first.kind !== second.kind) return [first, second];
  // Two perpendicular quarter carriers have no cylinder owner to distinguish the two uses.
  // Keep only regular tori with perpendicular native axes; signed use and carrier identity
  // below must independently identify each inherited owner after reconstruction.
  const a = first.torus, b = second.torus, roundoff = 512 * Number.EPSILON * scaleMM;
  if (a && b && a.major > a.minor && b.major > b.minor && a.minor > 0 && b.minor > 0
    && Math.abs(dot(a.axis, b.axis)) * Math.max(a.major, b.major) <= roundoff) return [first, second];
}

function circularOwnerBinding(edge: Curve, owner: NonNullable<ReturnType<typeof joinOwners>>[number], roundoff: number): Curve | undefined {
  return owner.kind === 'plane' ? affinePlaneQuadraticBinding(edge, owner.surface, roundoff) : circularBinding(edge, owner.surface, roundoff);
}

function applyCircularBindings(result: Brep, bindings: ReadonlyMap<string, Curve>): Brep {
  if (!bindings.size) return result;
  return { ...result, coedges: result.coedges.map((use): BrepCoedge => {
    const pcurve = bindings.get(use.id);
    return pcurve ? { ...use, pcurve } : use;
  }) };
}

function circularHalf(edge: BrepEdge, authority = edge.curve) {
  const circle = circleOf(authority);
  if (!circle || Math.abs(circle.spans.reduce((sum, span) => sum + span.phi, 0) - Math.PI) > 512 * Number.EPSILON) return;
  const [lo, hi] = curveDomain(authority);
  return { edge, circle, middle: evaluateCurve(authority, (lo + hi) / 2) };
}

function oppositeHalves(a: ReturnType<typeof circularHalf>, b: ReturnType<typeof circularHalf>, roundoff: number): boolean {
  return !!a && !!b && a.edge.id !== b.edge.id && a.edge.vertices[0] !== a.edge.vertices[1]
    && a.edge.vertices.every(vertex => b.edge.vertices.includes(vertex))
    && len(sub(a.circle.c, b.circle.c)) <= roundoff && Math.abs(a.circle.r - b.circle.r) <= roundoff
    && len(sub(add(a.middle, b.middle), scale(a.circle.c, 2))) <= 2 * roundoff;
}

function sameNormalizedKnots(a: Curve, b: Curve, direction: 1 | -1): boolean {
  if (a.degree !== 2 || b.degree !== 2 || a.knots.length !== b.knots.length) return false;
  const [lo, hi] = curveDomain(a), [start, end] = curveDomain(b);
  return a.knots.every((knot, i) => (knot - lo) / (hi - lo) === (direction === 1
    ? (b.knots[i] - start) / (end - start) : (end - b.knots[b.knots.length - 1 - i]) / (end - start)));
}

/** Only reconstructed endpoints may use the original vertex and edge allowances. */
function contactEdgeDirection(edge: BrepEdge, boundary: Curve, vertices: ReadonlyMap<string, BrepVertex>, roundoff: number): 1 | -1 | undefined {
  const raw = edge.curve, last = raw.controlPoints.length - 1;
  if (!Number.isFinite(edge.tolerance) || raw.controlPoints.length !== boundary.controlPoints.length
    || [...raw.weights, ...boundary.weights].some(weight => !(weight > 0 && Number.isFinite(weight)))) return;
  const start = vertices.get(edge.vertices[0]), end = vertices.get(edge.vertices[1]);
  if (!start || !end || !Number.isFinite(start.tolerance) || !Number.isFinite(end.tolerance)) return;
  const matches = ([1, -1] as const).filter(direction => {
    if (!sameNormalizedKnots(raw, boundary, direction)) return false;
    const points = direction === 1 ? boundary.controlPoints : [...boundary.controlPoints].reverse();
    const weights = direction === 1 ? boundary.weights : [...boundary.weights].reverse();
    const endpoints = [start, end].every((vertex, side) => {
      const index = side === 0 ? 0 : last, tolerance = Math.min(vertex.tolerance, edge.tolerance);
      const native = points[index], rebuilt = raw.controlPoints[index];
      return len(sub(native, vertex.point)) <= tolerance && len(sub(rebuilt, vertex.point)) <= tolerance
        && len(sub(native, rebuilt)) <= tolerance;
    });
    if (!endpoints) return false;
    const gaps = points.map((point, i) => len(sub(point, raw.controlPoints[i])));
    if (gaps.slice(1, -1).some(gap => gap > roundoff)) return false;
    const weightError = Math.max(...weights.map((weight, i) => Math.abs((weight / weights[0]) / (raw.weights[i] / raw.weights[0]) - 1)));
    if (!(weightError <= 64 * Number.EPSILON)) return false;
    // Positive weights bound the positional residual by the pole gap and the change in normalized basis contributions.
    const diameter = Math.max(...points.flatMap(a => points.map(b => len(sub(a, b)))));
    return Math.max(...gaps) + 2 * weightError * diameter / (1 - weightError) + 4 * roundoff <= edge.tolerance;
  });
  if (matches.length === 1) return matches[0];
}

function coneInteriorChart(surface: Surface, axis: Point, boundary: Curve, roundoff: number): ChartCurve | undefined {
  const { u, v } = surfaceDomain(surface);
  if (surface.degreeU !== 2 || surface.degreeV !== 1 || surface.knotsV.length !== 4
    || surface.knotsV.some((knot, i) => knot !== v[i < 2 ? 0 : 1])
    || surface.controlPoints.some(row => row.length !== 2)
    || surface.weights.some(row => row[0] !== row[1] || !(row[0] > 0))) return;
  const [[start, end]] = surface.controlPoints, delta = dot(sub(end, start), axis);
  if (Math.abs(delta) <= roundoff) return;
  const t = dot(sub(boundary.controlPoints[0], start), axis) / delta;
  if (!(t > 0 && t < 1)) return;
  const curve: Curve = { kind: 'curve', id: 'cone-contact', degree: 2, knots: surface.knotsU,
    controlPoints: surface.controlPoints.map(([a, b]) => add(a, scale(sub(b, a), t))), weights: surface.weights.map(row => row[0]) };
  return { curve, fixed: v[0] + t * (v[1] - v[0]), domain: u, varying: 'u' };
}

function coneFilletBindings(edge: BrepEdge, cone: Surface, axis: Point, torus: Surface,
  vertices: ReadonlyMap<string, BrepVertex>, roundoff: number) {
  const matches = clampedBoundaries(torus).flatMap(boundary => {
    const rawDirection = contactEdgeDirection(edge, boundary.curve, vertices, roundoff);
    if (!rawDirection) return [];
    const chart = coneInteriorChart(cone, axis, boundary.curve, roundoff);
    if (!chart) return [];
    const direction = circularBoundaryDirection(boundary.curve, chart.curve, roundoff);
    if (!direction || !sameNormalizedKnots(boundary.curve, chart.curve, direction)) return [];
    const weights = direction === 1 ? chart.curve.weights : [...chart.curve.weights].reverse();
    if (!boundary.curve.weights.every((weight, i) => weight / boundary.curve.weights[0] === weights[i] / weights[0])) return [];
    const coneDirection = rawDirection === direction ? 1 : -1;
    if (contactEdgeDirection(edge, chart.curve, vertices, roundoff) !== coneDirection) return [];
    return [{ half: circularHalf(edge, boundary.curve), bindings: [
      chartBinding(edge.curve, chart, coneDirection), chartBinding(edge.curve, boundary, rawDirection),
    ] }];
  });
  if (matches.length === 1 && matches[0].half) return matches[0];
}

/** Bind both native semicircles of each proved contact of one traced full-circle Fillet. */
export function retainCircularFilletContacts(trace: ReturnType<typeof booleanAnalyticTraced>, originalRim: readonly BrepEdge[],
  stock: { cylinders: readonly BrepFace[]; cones: readonly BrepFace[] }, blends: readonly BrepFace[]): Brep {
  const { brep, faceSources, complete } = trace;
  if (!complete || originalRim.length !== 2 || stock.cylinders.length !== 2 || blends.length !== 2) return brep;
  const extent = Math.max(1, geometryScaleMM(brep.vertices.map(vertex => vertex.point)));
  const roundoff = 512 * Number.EPSILON * extent;
  if (!oppositeHalves(circularHalf(originalRim[0]), circularHalf(originalRim[1]), roundoff)) return brep;
  const vertices = new Map(brep.vertices.map(vertex => [vertex.id, vertex]));
  const original = (face: BrepFace, operand: 0 | 1, allowed: readonly BrepFace[]) => {
    const set = faceSources.get(face.id);
    if (!set?.complete || set.sources.length !== 1 || set.sources[0].operand !== operand) return;
    return allowed.find(candidate => candidate.id === set.sources[0].faceId);
  };
  const contacts = brep.edges.flatMap(edge => {
    if (edge.curve.degree !== 2) return [];
    const owners = joinOwners(brep, edge.id, extent, true);
    const support = owners?.find(owner => owner.kind === 'cylinder' || owner.kind === 'cone'), torus = owners?.find(owner => owner.kind === 'torus');
    if (!support || !torus?.torus) return [];
    const kind = support.cone ? 'cone' : 'cylinder';
    const oldSupport = original(support.face, 0, kind === 'cone' ? stock.cones : stock.cylinders), toolBlend = original(torus.face, 1, blends);
    if (!oldSupport || !toolBlend || toolBlend.surface.kind !== 'surface' || toolBlend.sense === torus.face.sense
      || !sameSurfaceChart(toolBlend.surface, torus.surface)) return [];
    if (support.cone) {
      if (oldSupport.surface.kind !== 'surface' || oldSupport.sense !== support.face.sense
        || !sameSurfaceChart(oldSupport.surface, support.surface)) return [];
    } else {
      const old = faceGeometry(oldSupport, extent), current = support.cylinder;
      if (!current || old.kind !== 'cylinder' || old.out !== current.out || Math.abs(old.r - current.r) > roundoff
        || len(cross(old.a, current.a)) * old.r > roundoff || len(cross(sub(old.c, current.c), old.a)) > roundoff) return [];
    }
    const curves = support.cone ? coneFilletBindings(edge, support.surface, support.cone.a, torus.surface, vertices, roundoff) : {
      half: circularHalf(edge), bindings: [circularBinding(edge.curve, support.surface, roundoff), circularBinding(edge.curve, torus.surface, roundoff)],
    };
    if (!curves?.half) return [];
    const bindings = [support, torus].map((owner, i) => {
      const binding = curves.bindings[i];
      return binding && (!owner.use.pcurve || boundAs(owner.use.pcurve, binding)) ? [owner.use.id, binding] as const : undefined;
    });
    const [first, second] = bindings;
    if (!first || !second) return [];
    return [{ kind, half: curves.half, oldSupport, toolBlend, bindings: [first, second] }];
  });
  const proven = ['cylinder', 'cone'].flatMap(kind => {
    const pair = contacts.filter(contact => contact.kind === kind);
    if (pair.length !== 2) return [];
    const [a, b] = pair;
    if (a.oldSupport === b.oldSupport || a.toolBlend === b.toolBlend || !oppositeHalves(a.half, b.half, roundoff)) return [];
    return [...a.bindings, ...b.bindings];
  });
  return applyCircularBindings(brep, new Map(proven));
}

/** Retain inherited whole circular joints on proved analytic face pairs after a native rebuild. */
export function retainSweepCircularJoinBindings(source: Brep, result: Brep): Brep {
  return source.source.family === 'sweep-curve' ? retainInheritedCircularBindings(source, result) : result;
}

type CircularBooleanTrace = ReturnType<typeof booleanAnalyticTraced>;

/** Retain an existing joint only when each new owner came from its exact input face. */
export function retainTracedCircularJoinBindings(source: Brep, trace: CircularBooleanTrace): Brep {
  return source.source.family === 'analytic-boolean' && trace.complete
    ? retainInheritedCircularBindings(source, trace.brep, trace.faceSources) : trace.brep;
}

function retainInheritedCircularBindings(source: Brep, result: Brep, faceSources?: CircularBooleanTrace['faceSources']): Brep {
  const scaleMM = Math.max(1, geometryScaleMM(source.vertices.map(vertex => vertex.point)),
    geometryScaleMM(result.vertices.map(vertex => vertex.point)));
  const roundoff = 512 * Number.EPSILON * scaleMM;
  const originals = source.edges.flatMap(edge => {
    if (edge.curve.degree !== 2 || !circleOf(edge.curve)) return [];
    const owners = joinOwners(source, edge.id, scaleMM);
    if (!owners || !owners.every(owner => boundAs(owner.use.pcurve, circularOwnerBinding(edge.curve, owner, roundoff)))) return [];
    return [{ edge, owners }];
  });
  const pairs = result.edges.flatMap(edge => {
    const matches = originals.flatMap(original => {
      const direction = circularBoundaryDirection(edge.curve, original.edge.curve, roundoff);
      return direction ? [{ original, direction }] : [];
    });
    return matches.length === 1 ? [{ edge, original: matches[0].original, direction: matches[0].direction }] : [];
  });
  const keep = new Map<string, Curve>();
  for (const { edge, original, direction } of pairs) {
    if (pairs.filter(pair => pair.original === original).length !== 1) continue;
    const owners = joinOwners(result, edge.id, scaleMM);
    if (!owners) continue;
    const bindings = owners.map(owner => {
      const candidates = original.owners.filter(candidate => candidate.kind === owner.kind
        && (candidate.use.sense === owner.use.sense) === (direction === 1));
      if (candidates.length !== 1) return;
      const old = candidates[0];
      if (faceSources) {
        const lineage = faceSources.get(owner.face.id);
        if (!lineage?.complete || lineage.sources.length !== 1 || lineage.sources[0].operand !== 0
          || lineage.sources[0].faceId !== old.face.id) return;
      }
      if (owner.kind === 'torus') {
        const a = old.torus, b = owner.torus;
        if (!a || !b || len(sub(a.center, b.center)) > roundoff || Math.abs(a.major - b.major) > roundoff
          || Math.abs(a.minor - b.minor) > roundoff || len(cross(a.axis, b.axis)) * Math.max(a.major, b.major) > roundoff) return;
      } else if (owner.kind === 'cylinder') {
        const a = old.cylinder, b = owner.cylinder;
        if (!a || !b || a.out !== b.out || Math.abs(a.r - b.r) > roundoff
          || len(cross(a.a, b.a)) * Math.max(a.r, b.r) > roundoff || len(cross(sub(a.c, b.c), a.a)) > roundoff) return;
      } else if (owner.kind === 'plane') {
        const a = old.plane, b = owner.plane;
        if (!a || !b || dot(a.n, b.n) <= 0 || len(cross(a.n, b.n)) * scaleMM > roundoff
          || Math.abs(dot(sub(a.o, b.o), a.n)) > roundoff) return;
      } else if (old.face.sense !== owner.face.sense || !sameSurfaceChart(old.surface, owner.surface)) {
        return;
      }
      const binding = circularOwnerBinding(edge.curve, owner, roundoff);
      return binding && (!owner.use.pcurve || boundAs(owner.use.pcurve, binding)) ? binding : undefined;
    });
    if (bindings.every((binding): binding is Curve => !!binding))
      owners.forEach((owner, i) => keep.set(owner.use.id, bindings[i]));
  }
  return applyCircularBindings(result, keep);
}
