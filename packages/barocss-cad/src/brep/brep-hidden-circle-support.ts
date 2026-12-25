import { cubicCylinderRimFront, cubicRimControlPlane } from './brep-hidden-cubic-rim-support.js';
import type { NativeRectangle } from './brep-hidden-native-iso-binding.js';
import type { Brep, BrepEdge } from './brep-core.js';
// Conservative, coefficient-checked circular silhouettes. Existing curve/surface recognizers
// propose a carrier; this optional HLR path independently checks its complete rational net.
import type { Curve, Point, Surface } from '../types.js';
import { cross, dot, len, scale, sub, unit, dist, subScaled, dotSub, unitCross } from '../core/vec3.js';
import { revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import type { BrepFace } from './brep-core.js';
import { faceGeometry } from './analytic-boolean.js';
import { circleOf } from './brep-tessellate.js';
import { convexCylinderRimSupport } from './brep-hidden-rim-support.js';
import { createCircularQueryBudget } from './brep-hidden-circle-query-budget.js';

type Circle = NonNullable<ReturnType<typeof circleOf>>;
type Geometry = ReturnType<typeof faceGeometry>;
export interface CircularTorusSupport { kind: 'torus'; center: Point; axis: Point; major: number; minor: number; radial: Point; angularStart: number; angularSpan: number; profileStart: number; profileSpan: number }
type Torus = CircularTorusSupport;
export interface CircleSilhouetteSupport {
  (curve: Curve, a: BrepFace, b: BrepFace): boolean;
  torus(face: BrepFace): CircularTorusSupport | null;
  exactProbe(curve: Curve): boolean;
  readonly convexRim: ReturnType<typeof convexCylinderRimSupport>;
  cubicPlane(face: BrepFace): Extract<Geometry, { kind: 'plane' }> | null;
  cubicRim(body: Brep, edge: BrepEdge, plane: NativeRectangle, cylinder: BrepFace): ((point: Point) => boolean) | null;
  readonly queryBudget: ReturnType<typeof createCircularQueryBudget>;
}
type Support = Geometry | Torus;
const ANGULAR = 1024 * Number.EPSILON;

/** Per-call caches cannot retain a stale certificate after a caller edits its native arrays. */
export function circleSilhouetteSupport(toward: Point): CircleSilhouetteSupport {
  const circles = new WeakMap<Curve, Circle | null>(), supports = new WeakMap<BrepFace, Support | null>(), exactProbes = new WeakSet<Curve>();
  const queryBudget = createCircularQueryBudget(), charge = queryBudget.charge;
  const circle = (curve: Curve): Circle | null => {
    if (circles.has(curve)) return circles.get(curve)!;
    charge(4 * (curve.controlPoints.length + curve.knots.length + curve.weights.length) + 64);
    const result = checkedCircle(curve); circles.set(curve, result); return result;
  };
  const support = (face: BrepFace): Support | null => {
    if (supports.has(face)) return supports.get(face)!;
    charge(1);
    if (face.surface.kind !== 'surface') { supports.set(face, null); return null; }
    const S = face.surface;
    charge(16 * S.controlPoints.length * S.controlPoints[0].length + 4 * (S.knotsU.length + S.knotsV.length) + 64);
    let geometry: Geometry;
    try { geometry = faceGeometry(face); } catch { supports.set(face, null); return null; }
    const eps = roundoff(S.controlPoints.flat());
    let result: Support | null = null;
    if (geometry.kind === 'plane') {
      let valid = true;
      for (let i = 0; i < S.controlPoints.length; i++) for (let j = 0; j < S.controlPoints[i].length; j++)
        if (!(S.weights[i][j] > 0) || Math.abs(dotSub(S.controlPoints[i][j], geometry.o, geometry.n)) > eps) valid = false;
      if (valid) result = geometry;
    } else if (geometry.kind === 'cylinder') {
      if (S.degreeV === 1 && S.controlPoints[0].length === 2 && S.knotsV.length === 4
        && S.knotsV[0] === S.knotsV[1] && S.knotsV[2] === S.knotsV[3] && S.knotsV[1] < S.knotsV[2]) {
        const base = circle({ kind: 'curve', id: 'base', degree: S.degreeU, knots: S.knotsU,
          controlPoints: S.controlPoints.map(row => row[0]), weights: S.weights.map(row => row[0]) });
        const delta = sub(S.controlPoints[0][1], S.controlPoints[0][0]);
        let valid = !!base && len(delta) > 0 && len(cross(unit(delta), geometry.a)) <= ANGULAR
          && len(cross(unitCross(base.e1, base.e2), geometry.a)) <= ANGULAR;
        for (let i = 0; i < S.controlPoints.length && valid; i++)
          if (dist(sub(S.controlPoints[i][1], S.controlPoints[i][0]), delta) > eps
            || Math.abs(S.weights[i][1] - S.weights[i][0]) > ANGULAR * Math.max(1, Math.abs(S.weights[i][0]))) valid = false;
        if (valid) result = geometry;
      }
    } else result = checkedTorus(S, circle);
    supports.set(face, result); return result;
  };
  const rimContext = { circle, charge, chargeQuery: queryBudget.query,
    primitive(face: BrepFace) { const g = support(face); return g?.kind === 'plane' || g?.kind === 'cylinder' ? g : null; },
    inPlane(c: Circle, plane: Extract<Geometry, { kind: 'plane' }>) { return tangentCircle(c, plane, c.e1); },
  };
  const convexRim = convexCylinderRimSupport(toward, rimContext);
  const cubicPlanes = new WeakMap<BrepFace, Extract<Geometry, { kind: 'plane' }> | null>();
  const cubicPlane = (face: BrepFace): Extract<Geometry, { kind: 'plane' }> | null => {
    if (cubicPlanes.has(face)) return cubicPlanes.get(face)!;
    const native = cubicRimControlPlane(face, charge);
    if (native) { cubicPlanes.set(face, native); return native; }
    let geometry: Geometry;
    try { geometry = faceGeometry(face); } catch { cubicPlanes.set(face, null); return null; }
    const ordinary = geometry.kind === 'plane' ? support(face) : null;
    const result = ordinary?.kind === 'plane' ? ordinary : null;
    cubicPlanes.set(face, result); return result;
  };
  const qualifies = (curve: Curve, a: BrepFace, b: BrepFace) => {
    charge(1);
    const c = circle(curve); if (!c) return false;
    const ga = support(a), gb = support(b);
    const result = !!ga && !!gb && tangentCircle(c, ga, toward) && tangentCircle(c, gb, toward);
    const safe = (g: Support) => g.kind === 'cylinder' || outerEquator(c, g, toward);
    if (result && safe(ga!) && safe(gb!) && (ga!.kind === 'torus' || gb!.kind === 'torus')) exactProbes.add(curve);
    else exactProbes.delete(curve);
    return result;
  };
  return Object.assign(qualifies, { convexRim, queryBudget, cubicPlane, cubicRim: (body: Brep, edge: BrepEdge, plane: NativeRectangle, cylinder: BrepFace) => cubicCylinderRimFront(toward, rimContext, body, edge, plane, cylinder, cubicPlane(plane.face)), exactProbe(curve: Curve) { return exactProbes.has(curve); }, torus(face: BrepFace): CircularTorusSupport | null {
    if (face.surface.kind !== 'surface' || face.surface.degreeU !== 2 || face.surface.degreeV !== 2) return null;
    const g = support(face); return g?.kind === 'torus' ? g : null;
  } });
}

export function roundoff(points: readonly Point[], radius = 0): number {
  let magnitude = Math.max(1, radius);
  for (const p of points) for (let k = 0; k < 3; k++) magnitude = Math.max(magnitude, Math.abs(p[k]));
  return 1024 * Number.EPSILON * magnitude;
}
function quadraticSpans(curve: Curve): boolean {
  const count = (curve.controlPoints.length - 1) / 2, K = curve.knots;
  if (curve.degree !== 2 || !Number.isInteger(count) || count < 1 || K.length !== 2 * count + 4) return false;
  if (K[0] !== K[1] || K[1] !== K[2] || K[K.length - 1] !== K[K.length - 2] || K[K.length - 2] !== K[K.length - 3]) return false;
  for (let i = 0; i < count; i++) {
    if (!(K[2 + 2 * i] < K[3 + 2 * i])) return false;
    if (i && K[1 + 2 * i] !== K[2 + 2 * i]) return false;
  }
  return true;
}
export function checkedCircle(curve: Curve): Circle | null {
  if (!quadraticSpans(curve)) return null;
  const c = circleOf(curve); if (!c || !(c.r > 0)) return null;
  const eps = roundoff(curve.controlPoints, c.r), n = unitCross(c.e1, c.e2);
  // At unresolved coordinate/radius ratios, preserve the existing generic route.
  if (eps > c.r * 1e-6) return null;
  for (let i = 0; i < curve.controlPoints.length; i += 2) {
    const d = sub(curve.controlPoints[i], c.c);
    if (Math.abs(len(d) - c.r) > eps || Math.abs(dot(d, n)) > eps || Math.abs(curve.weights[i] - 1) > ANGULAR) return null;
  }
  for (let i = 1; i < curve.controlPoints.length; i += 2) {
    const w = curve.weights[i]; if (!(w > 0 && w < 1)) return null;
    const a = sub(curve.controlPoints[i - 1], c.c), b = sub(curve.controlPoints[i + 1], c.c);
    const expected: Point = [c.c[0] + (a[0] + b[0]) / (2 * w * w), c.c[1] + (a[1] + b[1]) / (2 * w * w), c.c[2] + (a[2] + b[2]) / (2 * w * w)];
    if (dist(curve.controlPoints[i], expected) > eps || dot(cross(a, b), n) * c.sign <= 0
      || Math.abs(dot(a, b) / (c.r * c.r) - (2 * w * w - 1)) > 8 * eps / c.r) return null;
  }
  return c;
}
function checkedTorus(S: Surface, circle: (curve: Curve) => Circle | null): Torus | null {
  if (S.degreeU !== 2 || S.degreeV !== 2) return null;
  const eps = roundoff(S.controlPoints.flat()), R = revolutionOf(S, Math.max(1, eps / (1024 * Number.EPSILON)));
  if (!R || R.profile.kind !== 'arc' || !(R.profile.c[0] > R.profile.r && R.profile.r > 0) || eps > R.profile.r * 1e-6) return null;
  const major = R.profile.c[0], minor = R.profile.r, center: Point = [R.c[0] + R.a[0] * R.profile.c[1], R.c[1] + R.a[1] * R.profile.c[1], R.c[2] + R.a[2] * R.profile.c[1]];
  for (let axis = 0; axis < 2; axis++) {
    const angularCount = axis ? S.controlPoints[0].length : S.controlPoints.length, profileCount = axis ? S.controlPoints.length : S.controlPoints[0].length;
    const point = (i: number, j: number): Point => axis ? S.controlPoints[j][i] : S.controlPoints[i][j];
    const weight = (i: number, j: number) => axis ? S.weights[j][i] : S.weights[i][j];
    const firstWeight = weight(0, 0), angularPoints: Point[] = [], profilePoints: Point[] = [], angularWeights: number[] = [], profileWeights: number[] = [];
    if (!(firstWeight > 0)) continue;
    for (let i = 0; i < angularCount; i++) { angularPoints.push(point(i, 0)); angularWeights.push(weight(i, 0) / firstWeight); }
    for (let j = 0; j < profileCount; j++) { profilePoints.push(point(0, j)); profileWeights.push(weight(0, j) / firstWeight); }
    const angular = circle({ kind: 'curve', id: 'angular', degree: 2, knots: axis ? S.knotsV : S.knotsU, controlPoints: angularPoints, weights: angularWeights });
    const profile = circle({ kind: 'curve', id: 'profile', degree: 2, knots: axis ? S.knotsU : S.knotsV, controlPoints: profilePoints, weights: profileWeights });
    if (!angular || !profile || len(cross(unitCross(angular.e1, angular.e2), R.a)) > ANGULAR || Math.abs(profile.r - minor) > eps) continue;
    const d0 = sub(point(0, 0), center), h0 = dot(d0, R.a), radial0 = subScaled(d0, R.a, h0), rho0 = len(radial0), E = unit(radial0);
    if (!(rho0 > 0) || dist(profile.c, [center[0] + major * E[0], center[1] + major * E[1], center[2] + major * E[2]]) > eps) continue;
    let valid = true;
    for (let j = 0; j < profileCount && valid; j++) {
      const d = sub(point(0, j), center), h = dot(d, R.a), rho = dot(d, E);
      if (!(rho > 0) || dist(d, [rho * E[0] + h * R.a[0], rho * E[1] + h * R.a[1], rho * E[2] + h * R.a[2]]) > eps) { valid = false; break; }
      for (let i = 0; i < angularCount; i++) {
        const radial = subScaled(sub(point(i, 0), center), R.a, h0);
        const expected: Point = [center[0] + h * R.a[0] + rho / rho0 * radial[0], center[1] + h * R.a[1] + rho / rho0 * radial[1], center[2] + h * R.a[2] + rho / rho0 * radial[2]];
        const w = weight(i, j) / firstWeight, expectedWeight = angularWeights[i] * profileWeights[j];
        if (!(w > 0) || Math.abs(w - expectedWeight) > ANGULAR * Math.max(1, Math.abs(w), Math.abs(expectedWeight)) || dist(point(i, j), expected) > eps) { valid = false; break; }
      }
    }
    if (valid) {
      const angularSpan = angular.spans.reduce((sum, span) => sum + span.phi, 0) * angular.sign * Math.sign(dot(cross(angular.e1, angular.e2), R.a));
      const profileSpan = profile.spans.reduce((sum, span) => sum + span.phi, 0) * profile.sign * Math.sign(dot(cross(profile.e1, profile.e2), cross(E, R.a)));
      return { kind: 'torus', center, axis: R.a, major, minor, radial: E, angularStart: 0, angularSpan, profileStart: Math.atan2(h0, rho0 - major), profileSpan };
    }
  }
  return null;
}
function tangentCircle(c: Circle, g: Support, toward: Point): boolean {
  const n = unitCross(c.e1, c.e2), eps = roundoff([c.c], c.r);
  if (g.kind === 'plane') return Math.abs(dotSub(c.c, g.o, g.n)) <= eps && Math.abs(dot(c.e1, g.n)) <= ANGULAR && Math.abs(dot(c.e2, g.n)) <= ANGULAR && Math.abs(dot(g.n, toward)) <= ANGULAR;
  if (g.kind === 'cylinder') return len(cross(n, g.a)) <= ANGULAR && len(cross(sub(c.c, g.c), g.a)) <= eps && Math.abs(c.r - g.r) <= eps && len(cross(toward, g.a)) <= ANGULAR;
  if (g.kind !== 'torus') return false;
  const d = sub(c.c, g.center), h = dot(d, g.axis), radial = subScaled(d, g.axis, h);
  if (len(cross(n, g.axis)) <= ANGULAR && len(radial) <= eps && Math.abs(Math.hypot(c.r - g.major, h) - g.minor) <= eps) {
    // Dimensionless normal coefficients: scene scale/translation never loosens view tangency.
    const a = (c.r - g.major) / g.minor, b = h / g.minor;
    // Circle/revolution reconstruction can lose a few thousand ulps at a fillet's
    // extremal ring. Bound coefficients in local dimensionless carrier units;
    // neither an unrelated body nor a world translation changes this bound.
    const error = 8192 * Number.EPSILON * Math.max(1, g.major / g.minor);
    return Math.abs(a * dot(c.e1, toward)) <= error && Math.abs(a * dot(c.e2, toward)) <= error && Math.abs(b * dot(g.axis, toward)) <= error;
  }
  return Math.abs(h) <= eps && Math.abs(len(radial) - g.major) <= eps && Math.abs(c.r - g.minor) <= eps
    && Math.abs(dot(n, g.axis)) <= ANGULAR && Math.abs(dot(n, unit(radial))) <= ANGULAR && len(cross(n, toward)) <= ANGULAR;
}

/** Only the convex outer equator needs an exact probe. The inner torus's mesh can
 * project into its hole, so its native circle must retain the existing chord probe.
 */
function outerEquator(c: Circle, g: Support, toward: Point): boolean {
  if (g.kind !== 'torus') return false;
  const n = unitCross(c.e1, c.e2), d = sub(c.c, g.center), height = dot(d, g.axis);
  const error = 8192 * Number.EPSILON * Math.max(g.major, g.minor, c.r);
  return len(cross(n, g.axis)) <= ANGULAR && len(cross(toward, g.axis)) <= ANGULAR
    && Math.abs(height) <= error && dist(d, scale(g.axis, height)) <= error && Math.abs(c.r - g.major - g.minor) <= error;
}
