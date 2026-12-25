import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { curveDomain, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, clamp } from '../core/vec3.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { affinePlaneQuadraticBinding } from './affine-plane-binding.js';
import type { Brep, BrepFace } from './brep-core.js';
import { circleOf } from './brep-tessellate.js';
import type { Plane } from './finite-box-binding.js';
import { circularBoundaryDirection, circularChartBinding, cylinderRulingBinding } from './native-chart-boundary.js';

export interface Sources {
  readonly complete: boolean;
  readonly faceSources: ReadonlyMap<string, {
    readonly complete: boolean;
    readonly sources: readonly { readonly operand: 0 | 1; readonly faceId: string }[];
  }>;
}
export interface Cylinder { face: BrepFace; surface: Surface; base: Curve; center: Point; axis: Point; radius: number; length: number }
const angular = 1024 * Number.EPSILON;
const distance = (a: Point, b: Point) => dist(a, b);

/** Two full quadratic quarter spans, translated by one common axial vector. */
export function readCylinder(face: BrepFace, roundoff: number): Cylinder | undefined {
  const s = face.surface;
  if (s.kind !== 'surface' || s.degreeU !== 2 || s.degreeV !== 1 || s.controlPoints.length !== 5
    || s.controlPoints.some(row => row.length !== 2) || s.weights.length !== 5
    || s.weights.some(row => row.length !== 2 || !(row[0] > 0 && Number.isFinite(row[0])) || row[0] !== row[1])) return;
  const { u, v } = surfaceDomain(s);
  if (!(u[0] < u[1] && v[0] < v[1]) || s.knotsU.length !== 8 || s.knotsV.length !== 4
    || !s.knotsU.slice(0, 3).every(k => k === u[0]) || !s.knotsU.slice(-3).every(k => k === u[1])
    || !(s.knotsU[3] > u[0] && s.knotsU[3] < u[1]) || s.knotsU[3] !== s.knotsU[4]
    || !s.knotsV.every((k, i) => k === v[i < 2 ? 0 : 1])) return;
  const base: Curve = { kind: 'curve', id: 'source-boundary', degree: 2, knots: s.knotsU,
    controlPoints: s.controlPoints.map(row => row[0]), weights: s.weights.map(row => row[0]) };
  const circle = circleOf(base), delta = sub(s.controlPoints[0][1], s.controlPoints[0][0]), length = len(delta);
  if (!circle || !(circle.r > roundoff && length > roundoff) || circle.spans.length !== 2
    || circle.spans.some(span => Math.abs(span.phi - Math.PI / 2) > angular)
    || s.controlPoints.some(row => distance(sub(row[1], row[0]), delta) > roundoff)) return;
  const axis = scale(delta, 1 / length), normal = scale(cross(circle.e1, circle.e2), circle.sign);
  if (len(cross(axis, normal)) > angular) return;
  // Check every original rational coefficient, including the tangent poles that circleOf does not certify.
  for (let i = 0; i < 2; i++) {
    const radial = sub(base.controlPoints[2 * i], circle.c), tangent = cross(normal, radial);
    if (Math.abs(len(radial) - circle.r) > roundoff || Math.abs(dot(radial, normal)) > roundoff
      || distance(sub(base.controlPoints[2 * i + 1], circle.c), add(radial, tangent)) > roundoff
      || distance(sub(base.controlPoints[2 * i + 2], circle.c), tangent) > roundoff) return;
  }
  const at = evaluateSurfaceD1(s, (u[0] + s.knotsU[3]) / 2, (v[0] + v[1]) / 2);
  const radial = subScaled(sub(at.point, circle.c), axis, dotSub(at.point, circle.c, axis));
  const outward = scale(cross(at.du, at.dv), face.sense === 'forward' ? 1 : -1);
  if (!(len(outward) > 0 && len(radial) > 0) || dot(unit(outward), unit(radial)) < 1 - angular) return;
  return { face, surface: s, base, center: circle.c, axis, radius: circle.r, length };
}

export function sameSupport(a: Cylinder, b: Cylinder, roundoff: number): boolean {
  return Math.abs(a.radius - b.radius) <= roundoff && len(cross(a.axis, b.axis)) <= angular
    && len(cross(sub(a.center, b.center), a.axis)) <= roundoff;
}

/** Same angular half and support; Boolean reconstruction can reverse U and shorten/reverse V. */
export function retainedChart(actual: Cylinder, original: Cylinder, roundoff: number): boolean {
  if (!sameSupport(actual, original, roundoff)) return false;
  const delta = sub(original.center, actual.center);
  const translated = { ...actual.base, controlPoints: actual.base.controlPoints.map(p => add(p, delta)) };
  return circularBoundaryDirection(translated, original.base, roundoff) !== undefined;
}

/** Both endpoints of one complete final line lie on one complete original seam. */
export function rulingSubsegment(edge: Curve, source: Curve, roundoff: number): boolean {
  const line = (curve: Curve) => {
    const [lo, hi] = curveDomain(curve);
    return curve.degree === 1 && curve.controlPoints.length === 2 && curve.weights.length === 2
      && curve.weights[0] > 0 && curve.weights[0] === curve.weights[1] && curve.knots.length === 4
      && lo < hi && curve.knots.every((k, i) => k === (i < 2 ? lo : hi));
  };
  if (!line(edge) || !line(source)) return false;
  const a = source.controlPoints[0], d = sub(source.controlPoints[1], a), dd = dot(d, d);
  if (!(dd > roundoff * roundoff)) return false;
  return edge.controlPoints.every(p => {
    const t = dotSub(p, a, d) / dd;
    return t >= -angular && t <= 1 + angular && distance(p, addScaled(a, d, clamp(t, 0, 1))) <= roundoff;
  });
}

export function sameBinding(actual: Curve, expected: Curve): boolean {
  return actual.degree === expected.degree && actual.knots.length === expected.knots.length
    && actual.knots.every((k, i) => k === expected.knots[i]) && actual.weights.length === expected.weights.length
    && actual.weights.every((w, i) => w > 0 && Number.isFinite(w)
      && Math.abs(w / actual.weights[0] - expected.weights[i] / expected.weights[0]) <= angular)
    && actual.controlPoints.length === expected.controlPoints.length
    && actual.controlPoints.every((p, i) => distance(p, expected.controlPoints[i]) <= angular * Math.max(1, geometryScaleMM(expected.controlPoints)));
}

/** All twelve uses cover their complete final chart boundaries and have reciprocal directed topology. */
export function completeBindings(body: Brep, walls: Cylinder[], caps: Plane[], roundoff: number,
  originalSeams?: readonly Curve[]): Map<string, Curve> | undefined {
  const owner = new Map(body.faces.flatMap(face => face.loops.map(loop => [loop, face] as const)));
  if (owner.size !== 4 || body.loops.some(loop => loop.kind !== 'outer' || owner.get(loop.id)?.id !== loop.face)) return;
  const byWall = new Map(walls.map(wall => [wall.face.id, wall])), byCap = new Map(caps.map(cap => [cap.face.id, cap]));
  const bindings = new Map<string, Curve>(), capAngles = new Map(caps.map(cap => [cap.face.id, 0]));
  let seams = 0, rims = 0;
  for (const edge of body.edges) {
    const uses = body.coedges.filter(use => use.edge === edge.id);
    if (uses.length !== 2 || uses[0].twin !== uses[1].id || uses[1].twin !== uses[0].id || uses[0].sense === uses[1].sense) return;
    const firstFace = owner.get(uses[0].loop), secondFace = owner.get(uses[1].loop);
    if (!firstFace || !secondFace || firstFace === secondFace) return;
    const faces = [firstFace, secondFace];
    const wallPair = faces.map(face => byWall.get(face.id));
    if (wallPair[0] && wallPair[1]) {
      if (originalSeams && originalSeams.filter(source => rulingSubsegment(edge.curve, source, roundoff)).length !== 1) return;
      seams++;
      for (let i = 0; i < 2; i++) {
        const bound = cylinderRulingBinding(edge.curve, wallPair[i]!.surface, roundoff);
        if (!bound) return;
        bindings.set(uses[i].id, bound);
      }
    } else {
      const wallIndex = wallPair[0] ? 0 : wallPair[1] ? 1 : -1;
      if (wallIndex < 0) return;
      const capIndex = 1 - wallIndex, cap = byCap.get(faces[capIndex]!.id), wall = wallPair[wallIndex]!;
      if (!cap) return;
      const circle = circleOf(edge.curve), wallBinding = circularChartBinding(edge.curve, wall.surface, roundoff);
      const capBinding = affinePlaneQuadraticBinding(edge.curve, cap.face.surface as Surface, roundoff);
      if (!circle || !wallBinding || !capBinding) return;
      const normal = scale(cross(circle.e1, circle.e2), circle.sign * (uses[capIndex].sense === 'forward' ? 1 : -1));
      if (dist(normal, cap.normal) > angular) return;
      capAngles.set(cap.face.id, capAngles.get(cap.face.id)! + circle.spans.reduce((sum, span) => sum + span.phi, 0));
      bindings.set(uses[wallIndex].id, wallBinding); bindings.set(uses[capIndex].id, capBinding); rims++;
    }
  }
  if (seams !== 2 || rims !== 4 || bindings.size !== 12
    || [...capAngles.values()].some(angle => Math.abs(angle - 2 * Math.PI) > angular)) return;
  for (const wall of walls) {
    const loop = body.loops.find(loop => loop.id === wall.face.loops[0]);
    if (!loop || loop.coedges.length !== 4) return;
    const { u, v } = surfaceDomain(wall.surface);
    let area = 0;
    for (const id of loop.coedges) {
      const use = body.coedges.find(use => use.id === id), binding = bindings.get(id);
      if (!use || !binding || use.loop !== loop.id || binding.degree !== 1 || binding.controlPoints.length !== 2) return;
      const [a, b] = binding.controlPoints.map(p => [(p[0] - u[0]) / (u[1] - u[0]), (p[1] - v[0]) / (v[1] - v[0])]);
      area += (a[0] * b[1] - b[0] * a[1]) * (use.sense === 'forward' ? 1 : -1);
    }
    if (area * (wall.face.sense === 'forward' ? 1 : -1) < 2 - angular) return;
  }
  if (caps.some(cap => body.loops.find(loop => loop.id === cap.face.loops[0])?.coedges.length !== 2)) return;
  if (body.coedges.some(use => !bindings.has(use.id) || (use.pcurve && !sameBinding(use.pcurve, bindings.get(use.id)!)))) return;
  return bindings;
}
