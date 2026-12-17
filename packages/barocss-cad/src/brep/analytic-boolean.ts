// Booleans of B-reps bounded by planes and circular cylinders of any axis (brep-core step 7): cross
// holes, pins lying along X, bodies turned about X or Y together with cylinders. Every intersection
// of two such faces handled here is a straight line or a circle:
//
//   plane × plane          a line (coplanar faces cut each other along their boundaries)
//   plane × cylinder       lines along the axis (plane parallel to it) or a circle (plane across it)
//   cylinder × cylinder    lines along the axes (parallel axes); one cylinder: boundaries cut each other
//   plane at an angle      an ellipse (a sinusoid in the cylinder's domain), as a parametric curve
//   crossing cylinders     full penetration (two closed quartics), equal-radius crossing ellipses,
//                          partial penetration (smooth closed loops via ψ-reparameterization), and
//                          internally tangent crossing branches (split at double zeros)
//   surfaces of revolution spheres, cones, tori vs planes/cylinders/coaxial/general NURBS patches
//
// Genuinely non-manifold results (pinched shells or self-touching boundaries on tangent subtractions)
// are refused cleanly with the contact location. Edges along parametric curves are stored as C¹ cubic Bézier chains
// fitted to within the tolerance. Each face is split in its own 2D domain: a plane in an
// orthonormal frame (lines and arcs), a cylinder in (U, V) = (±r·θ, height) where its boundaries are
// straight; both use the line + arc arrangement. Pieces are classified at an interior point (on a face
// of the other solid, or inside / outside by ray parity, retried on a degenerate ray), kept by the
// operation's rule, split at shared vertices and stitched into shells; negative shells are cavities.
// Works in binary64 with the numeric policy's tolerance at the inputs' scale.
import { revolutionOf, profileCrossings, patchMargin, patchMarginXYZ, type Revolution } from '../nurbs/surfaces/surface-revolution.js';
import { resolveCollapseTolerance } from '../core/kernel-ssot-utils.js';
import { isolatedSphereConeSeams } from './sphere-cone-seams.js';
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { BrepError, buildBrep, checkBrep, isFacetFace, lineCurve, mergeBreps, nurbsOf as surfaceOfFace, type Brep, type BrepFace } from './brep-core.js';
import { MESH_FACE_CONVERT_DIAGNOSTIC } from '../core/barocss-error.js';
import { transformBrep } from './brep-transform.js';
import { brepEnclosingBounds } from './brep-enclosing-bounds.js';
import { coincidentShellVertexIssue, edgeOnFaceShellSelfTouchIssue } from './brep-check-geometry.js';
import { analyticDescriptorForPiece, type AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import { reportStageProgress, throwIfCancelled } from '../core/cancel.js';
import { attachBooleanLineage, attachOperationLineage, pieceFaceOriginsFromTrace } from './brep-lineage.js';
import { cylinderRulingBinding, nativeRulingMatches, planarRulingBinding, rulingDirection } from './native-chart-boundary.js';
import { needsStrategyFaceTrace, prepareFiniteContactStrategy, runPostBooleanStrategies, runPreBooleanStrategies, type BooleanStrategyFaceSource } from './boolean-strategies.js';
import { circleOf, tessellateBrep } from './brep-tessellate.js';
import { booleanCurveRegions, regionBox, curveFaceRegions, intersectSegments, segmentsApart, segAt as segAtAny, locateInRegion, paramOf as paramOfCurve, regionArea, regionInteriorPoint, segDistance, segIntegral, segReverse, type CurveEval2, type CurveRegion2, type CurveSegment2, type XY, regionRings } from './curved-arrangement.js';
import { nameEdges } from './prismatic-solid.js';
import { baseName } from './polyhedral-boolean.js';
import { evaluateCurve, curveDomain, curveEvaluator, validateCurve } from '../core/math.js';
import { catmullRom, chainNeighbours, surfaceIsoclines } from '../nurbs/surfaces/surface-isocline.js';
import { chainCurve, intersectPatches, SurfaceIntersectionError, type IntersectionChain, type Patch } from '../intersect/surface-intersection.js';
import { triangulatePolygonWithHoles } from './brep-tessellate.js';
import { booleanTolerancesFromBase, booleanTolerancesMM, geometryScaleMM, linearToleranceMM, type BooleanTolerances } from '../numeric-policy.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { Bvh2, Bvh3, hashCell3, SpatialHash3 } from '../core/bvh.js';
import type { Curve, Surface } from '../types.js';
import { maxAt, maxOf, minAt, minOf } from '../core/extent.js';
import {
  arcAt, normalOut, nurbsNormal, nurbsParam, paramAt, readFaceGeometry, surfaceOf, to2, to2XYZInto, to3, to3Extended, TWO_PI, wrap,
  type Curve3, type Cylinder, type FaceGeometry, type GFace, type Nurbs, type P3, type Plane, type Surf,
} from './analytic-surface.js';

export type { FaceGeometry };
export function faceGeometry(face: BrepFace, scaleMM = 1): FaceGeometry { return readFaceGeometry(face, scaleMM); }
export type AnalyticBooleanOperation = 'union' | 'intersection' | 'difference';

// Fractions along a curve where it is checked (sample points, fixed).
const AT_QUARTERS: readonly number[] = [0, 0.25, 0.5, 0.75, 1], AT_FIFTHS: readonly number[] = [0, 0.2, 0.4, 0.6, 0.8, 1], AT_TENTHS: readonly number[] = [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1];
const INNER_QUARTERS: readonly number[] = [0.25, 0.5, 0.75], INNER_3: readonly number[] = [0.2, 0.5, 0.8], INNER_TENTHS: readonly number[] = [0.1, 0.3, 0.5, 0.7, 0.9], NEAR_ENDS_3: readonly number[] = [0.1, 0.5, 0.9];
const ZERO3: P3 = [0, 0, 0];
const _rateD1 = new Float64Array(9);
const _to2P3 = new Float64Array(3);
const _volP: [number, number] = [0, 0], _volA: [number, number] = [0, 0], _volB: [number, number] = [0, 0];
const VOL_GL8: readonly (readonly [number, number])[] = (() => {
  const x = [0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363];
  const w = [0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
  return [...x.map((v, i) => [(1 - v) / 2, w[i] / 2] as const), ...x.map((v, i) => [(1 + v) / 2, w[i] / 2] as const)];
})();

function appendAll<T>(dst: T[], src: readonly T[]): void {
  for (let i = 0; i < src.length; i++) dst.push(src[i]);
}
export { regionRings };
export function maxInputTolerance(...breps: readonly Brep[]): number {
  let m = 0;
  for (const b of breps) {
    for (const e of b.edges) m = Math.max(m, e.tolerance);
    for (const v of b.vertices) m = Math.max(m, v.tolerance);
  }
  return m;
}

/** A B-rep edge (oriented by a coedge) as a 3D line or arc. */
export function curve3(c: Curve, forward: boolean): Curve3 {
  const [t0, t1] = curveDomain(c), p = evaluateCurve(c, t0), q = evaluateCurve(c, t1);
  if (c.degree === 1 && c.controlPoints.length === 2) return forward ? { kind: 'line', p, q } : { kind: 'line', p: q, q: p };
  const k = circleOf(c);
  if (!k) { const at = curveEvaluator(c); return { kind: 'param', at, t0: forward ? t0 : t1, t1: forward ? t1 : t0, src: c }; }
  // The turning direction from the circle's own frame (robust for a full turn, where start = end).
  const total = k.spans.reduce((s, x) => s + x.phi, 0), n = scale(cross(k.e1, k.e2), k.sign);
  const from = forward ? p : q;
  return { kind: 'arc', c: k.c, n: forward ? n : scale(n, -1), r: k.r, u: unit(sub(from, k.c)), sweep: total };
}
/** A 3D curve in a face's 2D domain. */
export function curve2(f: { surf: Surf }, k: Curve3, tol: number, tag?: string): CurveSegment2 {
  const t = tag === undefined ? {} : { tag };
  const s = f.surf;
  // On a general surface every boundary is a curve in the domain; at a pole it takes the free
  // coordinate it arrives with (the pole is a whole side of the domain).
  if (s.kind === 'nurbs') {
    let at3: (x: number) => P3;
    let d3: ((x: number, out: Float64Array) => void) | undefined;
    if (k.kind === 'param') {
      at3 = k.at;
    } else if (k.kind === 'line') {
      const px = k.p[0], py = k.p[1], pz = k.p[2];
      const dx = k.q[0] - px, dy = k.q[1] - py, dz = k.q[2] - pz;
      at3 = (x: number): P3 => [px + dx * x, py + dy * x, pz + dz * x];
      d3 = (_x: number, out: Float64Array): void => { out[0] = dx; out[1] = dy; out[2] = dz; };
    } else {
      const cx = k.c[0], cy = k.c[1], cz = k.c[2], r = k.r;
      const ux = k.u[0] * r, uy = k.u[1] * r, uz = k.u[2] * r;
      const nx = k.n[0], ny = k.n[1], nz = k.n[2];
      const vx = (ny * k.u[2] - nz * k.u[1]) * r, vy = (nz * k.u[0] - nx * k.u[2]) * r, vz = (nx * k.u[1] - ny * k.u[0]) * r;
      at3 = (x: number): P3 => {
        const c = Math.cos(x), si = Math.sin(x);
        return [cx + ux * c + vx * si, cy + uy * c + vy * si, cz + uz * c + vz * si];
      };
      d3 = (x: number, out: Float64Array): void => {
        const c = Math.cos(x), si = Math.sin(x);
        out[0] = -ux * si + vx * c; out[1] = -uy * si + vy * c; out[2] = -uz * si + vz * c;
      };
    }
    const t0 = k.kind === 'param' ? k.t0 : 0, t1 = k.kind === 'param' ? k.t1 : k.kind === 'line' ? 1 : k.sweep, span = t1 - t0;
    // Projections warm-start from the curve's interior midpoint (stays safely away from endpoint poles).
    const hint = { p: nurbsParam(s, at3((t0 + t1) / 2)) };
    const poleTol = 1e-9 * (s.size + 1);
    const poleTol2 = poleTol * poleTol;
    const gAt = (x: number, P: P3): XY => {
      if (s.poles.length) {
        const px = P[0], py = P[1], pz = P[2];
        for (let pi = 0; pi < s.poles.length; pi++) {
          const o = s.poles[pi];
          const dx = px - o.point[0], dy = py - o.point[1], dz = pz - o.point[2];
          if (dx * dx + dy * dy + dz * dz <= poleTol2) {
            // The limit along the curve: extrapolated from two points a little inside it.
            const toward = Math.abs(x - t0) < Math.abs(x - t1) ? 1 : -1;
            const n1 = to2(f, at3(x + toward * 1e-3 * span), hint), n2 = to2(f, at3(x + toward * 2e-3 * span), hint);
            return o.along === 0 ? [2 * n1[0] - n2[0], o.at] : [o.at, 2 * n1[1] - n2[1]];
          }
        }
      }
      return to2(f, P, hint);
    };
    const g = (x: number): XY => gAt(x, at3(x));
    // (The source curve's interior knots as fractions of the range: its pieces' joins, D150.)
    const breaks = k.kind === 'param' && k.src ? [...new Set(k.src.knots)].map(x => (x - t0) / (t1 - t0)).filter(u => u > 0 && u < 1) : [];
    return { kind: 'curve', f: s.exactDomainMap ? memo(g) : tabulated(s, g, gAt, at3, t0, t1, breaks, 128, hint, d3), t0, t1, src: at3, ...t, ...(k.kind !== 'param' || k.exact ? { exact: true } : {}), ...(k.kind === 'param' && k.src ? { srcCurve: k.src } : {}) } as CurveSegment2;
  }
  if (k.kind === 'param') {
    const at = k.at as ((t: number) => P3) & { readonly into?: (t: number, out: Float64Array) => void };
    if (at.into) {
      const atInto = at.into;
      const fn = ((x: number): XY => {
        atInto(x, _to2P3);
        const out: [number, number] = [0, 0];
        to2XYZInto(f, _to2P3[0], _to2P3[1], _to2P3[2], out);
        return out;
      }) as CurveEval2 & { into?: (t: number, out: [number, number]) => void };
      fn.into = (x, out) => { atInto(x, _to2P3); to2XYZInto(f, _to2P3[0], _to2P3[1], _to2P3[2], out); };
      return { kind: 'curve', f: fn, t0: k.t0, t1: k.t1, src: k.at, ...t, ...(k.src ? { srcCurve: k.src } : {}) } as CurveSegment2;
    }
    return { kind: 'curve', f: cached(x => to2(f, k.at(x))), t0: k.t0, t1: k.t1, src: k.at, ...t, ...(k.src ? { srcCurve: k.src } : {}) } as CurveSegment2;
  }
  if (k.kind === 'line') {
    const a = to2(f, k.p), b = to2(f, k.q);
    if (s.kind === 'cylinder' && Math.abs(a[0] - b[0]) > Math.max(tol, 1e-9 * s.r)) {
      // A retained short chord can be within the native tolerance of the wall without being a generator.
      // Its radial squared distance is a convex quadratic: endpoints give the maximum, its vertex the minimum.
      const radial = (x: P3): P3 => { const d = sub(x, s.c); return sub(d, scale(s.a, dot(d, s.a))); };
      const p = radial(k.p), q = radial(k.q), radialStep = sub(q, p);
      const radialStepSquared = dot(radialStep, radialStep);
      const nearest = radialStepSquared ? Math.min(1, Math.max(0, -dot(p, radialStep) / radialStepSquared)) : 0;
      const minRadius = len(add(p, scale(radialStep, nearest))), maxRadius = Math.max(len(p), len(q));
      if (!(s.r > tol && Math.abs(a[0] - b[0]) < Math.PI * s.r
        && Math.max(Math.abs(minRadius - s.r), Math.abs(maxRadius - s.r)) <= tol))
        throw new BrepError('GEOMETRY', 'analytic Boolean: a straight edge on a cylinder runs across its axis direction');
      const chord = sub(k.q, k.p);
      const at = (u: number): P3 => add(k.p, scale(chord, u));
      s.mappedChord = true;
      return { kind: 'curve', f: cached(u => to2(f, at(u))), t0: 0, t1: 1, src: at, exact: true, ...t } as CurveSegment2 & { exact: true };
    }
    return { kind: 'line', a, b: s.kind === 'cylinder' ? [a[0], b[1]] : b, ...t };
  }
  const start = arcAt(k, 0);
  if (s.kind === 'plane') {
    const c2 = to2(f, k.c), a = to2(f, start), turn = dot(k.n, s.n);
    // (A short arc tilted off its face's plane, its points within the stitch's merge radius of it — rebuilt through end
    // vertices the stitch moved — maps into the plane as a curve, as one on a cylinder's wall does (D202). One farther
    // off is refused. L4 fuzz 20261024 #112, D262.)
    if (Math.abs(Math.abs(turn) - 1) > 1e-9) {
      if (!arcNearPlane(k, s, booleanTolerancesFromBase(tol).vertexMergeTol)) throw new BrepError('GEOMETRY', 'analytic Boolean: an arc does not lie in its plane');
      const at = (x: number) => arcAt(k, x); return { kind: 'curve', f: cached(x => to2(f, at(x))), t0: 0, t1: k.sweep, src: at, ...t } as CurveSegment2;
    }
    return { kind: 'arc', c: c2, r: k.r, t0: Math.atan2(a[1] - c2[1], a[0] - c2[0]), sweep: k.sweep * Math.sign(turn), ...t };
  }
  const along = dot(k.n, s.a);
  // (An arc on the wall that is no cross-section — a short piece of a traced curve made an exact arc within the tolerance,
  // as any curve's is: a sphere's meeting with the cylinder, 0.06 mm of it — maps into the domain as a curve does.
  // L4 fuzz 176, D202.)
  if (Math.abs(Math.abs(along) - 1) > 1e-9) { const at = (x: number) => arcAt(k, x); return { kind: 'curve', f: cached(x => to2(f, at(x))), t0: 0, t1: k.sweep, src: at, ...t } as CurveSegment2; }
  const a = to2(f, start);
  return { kind: 'line', a, b: [a[0] + s.s * s.r * k.sweep * Math.sign(along), a[1]], ...t };
}
/** Whether an arc's points (17 along it) all lie within `reach` of a plane. */
function arcNearPlane(k: Extract<Curve3, { kind: 'arc' }>, P: Plane, reach: number): boolean {
  for (let i = 0; i <= 16; i++) if (Math.abs(dot(sub(arcAt(k, k.sweep * i / 16), P.o), P.n)) > reach) return false;
  return true;
}
/**
 * A curve's map into a general patch's domain, tabulated once at 129 exact projections with exact
 * derivatives (the surface Jacobian's pseudo-inverse applied to the curve's tangent) and evaluated by
 * cubic Hermite interpolation: about (span / 128)⁴ off, far below tolerance, where every exact
 * evaluation would cost a Newton projection. Curves through a pole (a singular map) stay exact.
 * `breaks` (fractions of the range): the source curve's interior knots, made samples too, each with its
 * tangent from either side — a curve of C0 pieces (an edge of two fitted spans meeting at a corner) is
 * interpolated piece by piece; one sample's tangent averaged across such a knot put both intervals beside
 * it up to 4e-4 mm off (a bevel pair's toe edges, D150).
 */
function tabulated(s: Nurbs, g: (x: number) => XY, gAt: (x: number, P: P3) => XY, at3: (x: number) => P3, t0: number, t1: number, breaks: readonly number[] = [], N = 128, hint?: { p: XY }, d3?: (x: number, out: Float64Array) => void): CurveEval2 {
  const exact = memo(g), span = t1 - t0;
  // Sample fractions: the uniform 32 with the breaks among them (adaptive subdivision refines any steep span).
  const inner = breaks.filter(b => b > 1e-9 && b < 1 - 1e-9).sort((a, b) => a - b);
  const F: number[] = [], isBreak: boolean[] = [];
  for (let i = 0, k = 0; i <= N; i++) {
    const u = i / N;
    while (k < inner.length && inner[k] < u - 1e-9) { F.push(inner[k]); isBreak.push(true); k++; }
    if (k < inner.length && Math.abs(inner[k] - u) <= 1e-9) { F.push(inner[k]); isBreak.push(true); k++; continue; }
    F.push(u); isBreak.push(false);
  }
  let table: { p: XY[]; data: Float64Array; Farr: Float64Array; uniform: boolean; exactMask: Uint8Array | null } | null | false = null, n = F.length - 1, lastA = 0;
  const build = () => {
    // (Beside a pole the map turns fast — much of a turn of u where a curve passes a ball's pole 0.02 mm off, between two
    // samples — and the Hermite pieces overshoot there, a loop in the domain. Samples are added where the curve passes
    // nearer a pole than twice their spacing. L4 fuzz 20261024 #138, D250.)
    if (s.poles.length) { nearPoles(F, isBreak, s.poles, at3, t0, span, s.size); n = F.length - 1; }
    const p: XY[] = [], P3s: P3[] = [], dl: (XY | null)[] = [], dr: (XY | null)[] = [];
    const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
    const fit3dTol = 10 * linearToleranceMM(s.size), fit3dTol2 = fit3dTol * fit3dTol;
    const uMin = Math.min(s.U[0] * s.ku, s.U[1] * s.ku), uMax = Math.max(s.U[0] * s.ku, s.U[1] * s.ku);
    const vMin = Math.min(s.V[0] * s.kv, s.V[1] * s.kv), vMax = Math.max(s.V[0] * s.kv, s.V[1] * s.kv);
    const domainPad = 1e-12 * (s.size + 1);
    const inDomain = (ux: number, vx: number): boolean => ux >= uMin - domainPad && ux <= uMax + domainPad && vx >= vMin - domainPad && vx <= vMax + domainPad;
    const poleReach = 1e-3 * (s.size + 1), poleReach2 = poleReach * poleReach;
    const samplePoleTol = 1e-6 * (s.size + 1), samplePoleTol2 = samplePoleTol * samplePoleTol;
    const evInto = s.evInto;
    const eval3Err2 = (ux: number, vx: number, pm: P3): number => {
      const uu = Math.min(s.U[1], Math.max(s.U[0], ux / s.ku)), vv = Math.min(s.V[1], Math.max(s.V[0], vx / s.kv));
      if (evInto) {
        evInto(uu, vv, _abP0);
        const dx = _abP0[0] - pm[0], dy = _abP0[1] - pm[1], dz = _abP0[2] - pm[2];
        return dx * dx + dy * dy + dz * dz;
      }
      const q = s.ev(uu, vv);
      const dx = q[0] - pm[0], dy = q[1] - pm[1], dz = q[2] - pm[2];
      return dx * dx + dy * dy + dz * dz;
    };
    const rateXYZ = (q: XY, dPx: number, dPy: number, dPz: number, towardX?: number, towardY?: number): XY | null => {
      const u = Math.min(s.U[1], Math.max(s.U[0], q[0] / s.ku)), v = Math.min(s.V[1], Math.max(s.V[0], q[1] / s.kv));
      let su0: number, su1: number, su2: number, sv0: number, sv1: number, sv2: number;
      if (towardX === undefined && s.d1Into && s.d1Into(u, v, _rateD1)) {
        su0 = _rateD1[3]; su1 = _rateD1[4]; su2 = _rateD1[5];
        sv0 = _rateD1[6]; sv1 = _rateD1[7]; sv2 = _rateD1[8];
      } else {
        const hu = 1e-7 * (s.U[1] - s.U[0]), hv = 1e-7 * (s.V[1] - s.V[0]);
        const su = towardX !== undefined && towardX * s.ku < 0 ? -1 : 1, sv = towardY !== undefined && towardY * s.kv < 0 ? -1 : 1;
        const ua = u + su * hu <= s.U[1] && u + su * hu >= s.U[0] ? u + su * hu : u - su * hu;
        const va = v + sv * hv <= s.V[1] && v + sv * hv >= s.V[0] ? v + sv * hv : v - sv * hv;
        const invDu = 1 / (ua - u), invDv = 1 / (va - v);
        if (evInto) {
          evInto(ua, v, _abP1); evInto(u, v, _abP0); evInto(u, va, _abP2);
          su0 = (_abP1[0] - _abP0[0]) * invDu; su1 = (_abP1[1] - _abP0[1]) * invDu; su2 = (_abP1[2] - _abP0[2]) * invDu;
          sv0 = (_abP2[0] - _abP0[0]) * invDv; sv1 = (_abP2[1] - _abP0[1]) * invDv; sv2 = (_abP2[2] - _abP0[2]) * invDv;
        } else {
          const Q = s.ev(u, v), Qu = s.ev(ua, v), Qv = s.ev(u, va);
          su0 = (Qu[0] - Q[0]) * invDu; su1 = (Qu[1] - Q[1]) * invDu; su2 = (Qu[2] - Q[2]) * invDu;
          sv0 = (Qv[0] - Q[0]) * invDv; sv1 = (Qv[1] - Q[1]) * invDv; sv2 = (Qv[2] - Q[2]) * invDv;
        }
      }
      const g11 = su0 * su0 + su1 * su1 + su2 * su2, g12 = su0 * sv0 + su1 * sv1 + su2 * sv2, g22 = sv0 * sv0 + sv1 * sv1 + sv2 * sv2;
      const det = g11 * g22 - g12 * g12;
      if (!(g11 > 0 && g22 > 0 && det > 1e-12 * g11 * g22)) return null;
      const r1 = su0 * dPx + su1 * dPy + su2 * dPz, r2 = sv0 * dPx + sv1 * dPy + sv2 * dPz;
      return [(r1 * g22 - r2 * g12) / det * s.ku, (g11 * r2 - g12 * r1) / det * s.kv];
    };
    const poles = s.poles, hasPoles = poles.length > 0;
    const sampleInto = (frac: number, brk: boolean, idx: number): void => {
      const x = t0 + span * frac, P = at3(x), q = gAt(x, P);
      let l: XY | null = null, r: XY | null = null;
      let atPole = false;
      if (hasPoles) {
        const px = P[0], py = P[1], pz = P[2];
        for (let pi = 0; pi < poles.length; pi++) {
          const op = poles[pi].point;
          const dx = px - op[0], dy = py - op[1], dz = pz - op[2];
          if (dx * dx + dy * dy + dz * dz <= samplePoleTol2) { atPole = true; break; }
        }
      }
      if (!atPole) {
        const h = 1e-6 * span;
        if (brk) {
          const side = (sg: 1 | -1): XY | null => {
            const a = at3(x + sg * h), b = at3(x + sg * 2 * h), qa = gAt(x + sg * 2 * h, b);
            const inv = 1 / (2 * sg * h);
            return rateXYZ(
              q,
              (-3 * P[0] + 4 * a[0] - b[0]) * inv,
              (-3 * P[1] + 4 * a[1] - b[1]) * inv,
              (-3 * P[2] + 4 * a[2] - b[2]) * inv,
              qa[0] - q[0], qa[1] - q[1],
            );
          };
          l = side(-1); r = side(1);
        } else if (d3) {
          d3(x, _to2P3);
          const d = rateXYZ(q, _to2P3[0], _to2P3[1], _to2P3[2]);
          l = d; r = d;
        } else {
          const xa = Math.max(lo, Math.min(hi, x - h)), xb = Math.max(lo, Math.min(hi, x + h));
          const pa = at3(xa), pb = at3(xb), inv = 1 / (xb - xa);
          const d = rateXYZ(q, (pb[0] - pa[0]) * inv, (pb[1] - pa[1]) * inv, (pb[2] - pa[2]) * inv);
          l = d; r = d;
        }
      }
      if (idx >= p.length) {
        p.push(q); P3s.push(P); dl.push(l); dr.push(r);
      } else {
        F.splice(idx, 0, frac); isBreak.splice(idx, 0, brk);
        p.splice(idx, 0, q); P3s.splice(idx, 0, P); dl.splice(idx, 0, l); dr.splice(idx, 0, r);
      }
    };
    const invKu = 1 / s.ku, invKv = 1 / s.kv;
    const uLo = s.U[0], uHi = s.U[1], vLo = s.V[0], vHi = s.V[1];
    for (let i = 0; i <= n; i++) {
      // Linearly extrapolate Newton seed from the two prior samples so Newton converges in 1–2 steps.
      if (hint && i >= 2 && idxStepOk(F, i)) {
        const q1 = p[i - 1], q0 = p[i - 2];
        const ratio = (F[i] - F[i - 1]) / (F[i - 1] - F[i - 2]);
        const pu = (q1[0] + (q1[0] - q0[0]) * ratio) * invKu;
        const pv = (q1[1] + (q1[1] - q0[1]) * ratio) * invKv;
        if (pu >= uLo && pu <= uHi && pv >= vLo && pv <= vHi) {
          hint.p = [pu, pv];
        }
      }
      sampleInto(F[i], isBreak[i], i);
    }
    const tolUConst = 1e-3 * (Math.abs(uMax - uMin) + 1);
    const tolVConst = 1e-3 * (Math.abs(vMax - vMin) + 1);
    const intervalOvershoots = (p0: XY, r0: XY, p1: XY, l1: XY, H: number, P0: P3, P1: P3, xm: number): boolean => {
      if (!inDomain(p0[0], p0[1]) || !inDomain(p1[0], p1[1])) return false;
      let pmCached: P3 | null = null;
      if (hasPoles) {
        for (let pi = 0; pi < poles.length; pi++) {
          const op = poles[pi].point;
          let dx = P0[0] - op[0], dy = P0[1] - op[1], dz = P0[2] - op[2];
          if (dx * dx + dy * dy + dz * dz <= poleReach2) return false;
          dx = P1[0] - op[0]; dy = P1[1] - op[1]; dz = P1[2] - op[2];
          if (dx * dx + dy * dy + dz * dz <= poleReach2) return false;
        }
        pmCached = at3(xm);
        for (let pi = 0; pi < poles.length; pi++) {
          const op = poles[pi].point;
          const dx = pmCached[0] - op[0], dy = pmCached[1] - op[1], dz = pmCached[2] - op[2];
          if (dx * dx + dy * dy + dz * dz <= poleReach2) return false;
        }
      }
      const qm0 = 0.5 * (p0[0] + p1[0]) + 0.125 * (r0[0] - l1[0]) * H;
      const qm1 = 0.5 * (p0[1] + p1[1]) + 0.125 * (r0[1] - l1[1]) * H;
      if (!inDomain(qm0, qm1)) return true;
      if (!inDomain(p0[0] + r0[0] * H / 3, p0[1] + r0[1] * H / 3) || !inDomain(p1[0] - l1[0] * H / 3, p1[1] - l1[1] * H / 3)) return true;
      const dp0 = p1[0] - p0[0], dp1 = p1[1] - p0[1];
      const tolU = 0.5 * Math.abs(dp0) + tolUConst;
      const tolV = 0.5 * Math.abs(dp1) + tolVConst;
      const skewed = Math.abs(r0[0] * H - dp0) > tolU || Math.abs(l1[0] * H - dp0) > tolU
        || Math.abs(r0[1] * H - dp1) > tolV || Math.abs(l1[1] * H - dp1) > tolV;
      if (!skewed) return false;
      const pm = pmCached ?? at3(xm);
      return eval3Err2(qm0, qm1, pm) > fit3dTol2;
    };
    // Adaptively subdivide non-pole interior intervals where steep inverse Jacobians cause Hermite overshoot or 3D error.
    let hadNullRate = false;
    for (let i = 0; i <= n; i++) if (!dl[i] || !dr[i]) { hadNullRate = true; break; }
    let hitCap = false;
    for (let i = 0; i + 1 < F.length;) {
      const hFrac = F[i + 1] - F[i], H = hFrac * span, r0 = dr[i], l1 = dl[i + 1];
      if (r0 && l1) {
        if (hFrac > 1 / 32768 && F.length < 2048) {
          const fm = 0.5 * (F[i] + F[i + 1]);
          if (intervalOvershoots(p[i], r0, p[i + 1], l1, H, P3s[i], P3s[i + 1], t0 + span * fm)) {
            sampleInto(fm, false, i + 1);
            if (!dl[i + 1] || !dr[i + 1]) hadNullRate = true;
            continue;
          }
        } else {
          hitCap = true;
        }
      }
      i++;
    }
    n = F.length - 1;
    // Second-order one-sided differences over the (uneven) samples where the Jacobian is singular.
    const fill = (d: (XY | null)[]): XY[] | false => {
      const out: XY[] = [];
      for (let i = 0; i <= n; i++) {
        const di = d[i]; if (di) { out.push(di); continue; }
        const [j1, j2] = i + 2 <= n && (i === 0 || i < n / 2) ? [i + 1, i + 2] : i - 2 >= 0 ? [i - 1, i - 2] : [-1, -1];
        if (j1 < 0) return false;
        const h1 = span * (F[j1] - F[i]), h2 = span * (F[j2] - F[i]);
        out.push([0, 1].map(k => ((p[j1][k] - p[i][k]) * h2 * h2 - (p[j2][k] - p[i][k]) * h1 * h1) / (h1 * h2 * (h2 - h1))) as XY);
      }
      return out;
    };
    const L = hadNullRate ? fill(dl) : (dl as XY[]);
    const R = hadNullRate ? fill(dr) : (dr as XY[]);
    if (!L || !R) return false;
    // Only re-check intervals whose rates were filled via one-sided differences or where subdivision hit the cap.
    let exactMask: Uint8Array | null = null;
    if (hadNullRate || hitCap) {
      for (let i = 0; i < n; i++) {
        if (!hitCap && dr[i] && dl[i + 1]) continue;
        const H = (F[i + 1] - F[i]) * span;
        if (intervalOvershoots(p[i], R[i], p[i + 1], L[i + 1], H, P3s[i], P3s[i + 1], t0 + span * 0.5 * (F[i] + F[i + 1]))) {
          exactMask ??= new Uint8Array(n);
          exactMask[i] = 1;
        }
      }
    }
    const data = new Float64Array((n + 1) * 6);
    for (let i = 0, o = 0; i <= n; i++, o += 6) {
      data[o] = p[i][0]; data[o + 1] = p[i][1];
      data[o + 2] = L[i][0]; data[o + 3] = L[i][1];
      data[o + 4] = R[i][0]; data[o + 5] = R[i][1];
    }
    const Farr = Float64Array.from(F);
    return { p, data, Farr, uniform: inner.length === 0 && n === N, exactMask };
  };
  const evalInto = (x: number, out: [number, number]): void => {
    if (table === null) table = build();
    if (table === false || !(span !== 0)) {
      const r = exact(x);
      out[0] = r[0]; out[1] = r[1];
      return;
    }
    const f = (x - t0) / span;
    const Farr = table.Farr;
    // Fast-path cached interval hint (golden-search / monotonic sweeps), then uniform O(1) index, else binary search.
    let a = lastA, b = a + 1;
    if (!(f >= Farr[a] && f < Farr[b])) {
      let found = false;
      if (table.uniform && f >= 0 && f < 1) {
        const idx = (f * n) | 0;
        if (idx >= 0 && idx < n && f >= Farr[idx] && f < Farr[idx + 1]) {
          a = idx; b = idx + 1; found = true;
        }
      }
      if (!found) {
        a = 0; b = n;
        while (b - a > 1) { const m = (a + b) >> 1; if (Farr[m] <= f) a = m; else b = m; }
      }
      lastA = a;
    }
    const fa = Farr[a], h = Farr[b] - fa, u = (f - fa) / h;
    if (u <= 0) { const pa = table.p[a]; out[0] = pa[0]; out[1] = pa[1]; return; }
    if (u >= 1) { const pb = table.p[b]; out[0] = pb[0]; out[1] = pb[1]; return; }
    if (table.exactMask && table.exactMask[a]) { const r = exact(x); out[0] = r[0]; out[1] = r[1]; return; }
    const u2 = u * u, u3 = u2 * u, H = h * span;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = (u3 - 2 * u2 + u) * H, h01 = -2 * u3 + 3 * u2, h11 = (u3 - u2) * H;
    const d = table.data, oa = a * 6, ob = b * 6;
    out[0] = d[oa] * h00 + d[oa + 4] * h10 + d[ob] * h01 + d[ob + 2] * h11;
    out[1] = d[oa + 1] * h00 + d[oa + 5] * h10 + d[ob + 1] * h01 + d[ob + 3] * h11;
  };
  const fn = ((x: number): XY => {
    const out: [number, number] = [0, 0];
    evalInto(x, out);
    return out;
  }) as ((x: number) => XY) & { into?: (t: number, out: [number, number]) => void };
  fn.into = evalInto;
  return fn;
}
/** Whether F[i - 2] < F[i - 1] < F[i] with a bounded step ratio safe for linear Newton warm-start. */
function idxStepOk(F: readonly number[], i: number): boolean {
  const prev = F[i - 1] - F[i - 2], cur = F[i] - F[i - 1];
  return prev > 1e-12 && cur > 0 && cur <= 4 * prev;
}
/**
 * The sample fractions F (with `isBreak` alongside), each interval where the curve passes nearer a pole than twice its
 * length cut in up to 64, so the pieces there are a quarter of the way to the pole at most. Not where it reaches the pole
 * (within 1e-6 of the surface's size): the pole's parameter is the free one's limit there (D235), and samples beside it
 * would each take whatever u the projection settles on.
 */
function nearPoles(F: number[], isBreak: boolean[], poles: readonly { point: P3 }[], at3: (x: number) => P3, t0: number, span: number, size: number): void {
  const out: number[] = [], brk: boolean[] = [];
  const minPole = 1e-6 * (size + 1), minPole2 = minPole * minPole;
  let P0 = at3(t0 + span * F[0]);
  let anySubdiv = false;
  for (let i = 0; i + 1 < F.length; i++) {
    out.push(F[i]); brk.push(isBreak[i]);
    const P1 = at3(t0 + span * F[i + 1]);
    const sdx = P1[0] - P0[0], sdy = P1[1] - P0[1], sdz = P1[2] - P0[2];
    const seg2 = sdx * sdx + sdy * sdy + sdz * sdz;
    const thresh2 = 4 * seg2;
    let d2 = Infinity;
    for (let pi = 0; pi < poles.length; pi++) {
      const op = poles[pi].point;
      let dx = P0[0] - op[0], dy = P0[1] - op[1], dz = P0[2] - op[2];
      let v = dx * dx + dy * dy + dz * dz; if (v < d2) d2 = v;
      dx = P1[0] - op[0]; dy = P1[1] - op[1]; dz = P1[2] - op[2];
      v = dx * dx + dy * dy + dz * dz; if (v < d2) d2 = v;
    }
    // Only evaluate midpoint if endpoints are within 3*seg of a pole (conservative triangle inequality bound).
    if (d2 < 9 * seg2) {
      const Pm = at3(t0 + span * (F[i] + F[i + 1]) * 0.5);
      for (let pi = 0; pi < poles.length; pi++) {
        const op = poles[pi].point;
        const dx = Pm[0] - op[0], dy = Pm[1] - op[1], dz = Pm[2] - op[2];
        const v = dx * dx + dy * dy + dz * dz; if (v < d2) d2 = v;
      }
    }
    if (d2 < thresh2 && d2 > minPole2) {
      const m = Math.min(64, Math.ceil(4 * Math.sqrt(seg2 / d2)));
      for (let j = 1; j < m; j++) { out.push(F[i] + (F[i + 1] - F[i]) * j / m); brk.push(false); }
      anySubdiv = true;
    }
    P0 = P1;
  }
  if (!anySubdiv) return;
  out.push(F[F.length - 1]); brk.push(isBreak[isBreak.length - 1]);
  F.length = 0; appendAll(F, out); isBreak.length = 0; appendAll(isBreak, brk);
}
/** A curve's domain map, remembered per parameter (each one costs a surface projection on a general surface). */
function memo(g: (x: number) => XY): (x: number) => XY {
  const seen = new Map<number, XY>();
  return x => { let r = seen.get(x); if (!r) { r = g(x); if (seen.size < 1 << 16) seen.set(x, r); } return r; };
}
// One direct-mapped cache shared by every curve's analytic domain map (a pure function of the parameter): a slot holds
// the curve's id, the parameter and the point. A fixed size, unlike a Map a curve, so a long Boolean keeps no millions
// of entries alive; a slot taken by another (curve, parameter) only costs a recomputation of the same value.
const CACHE_BITS = 18, cacheX = new Float64Array(1 << CACHE_BITS), cacheId = new Int32Array(1 << CACHE_BITS), cacheP: (XY | undefined)[] = new Array(1 << CACHE_BITS);
const bitsF = new Float64Array(1), bitsU = new Uint32Array(bitsF.buffer);
let cacheNext = 0;
/** g remembered in the shared cache (g pure: a recomputation gives the same point), with zero-alloc `.into`. */
function cached(g: (x: number) => XY): CurveEval2 {
  const id = cacheNext = cacheNext === 0x7fffffff ? 1 : cacheNext + 1;
  const idMix = Math.imul(id, 0xc2b2ae35);
  const fn = ((x: number): XY => {
    bitsF[0] = x;
    const i = Math.imul(bitsU[0] ^ Math.imul(bitsU[1], 0x85ebca6b) ^ idMix, 0x9e3779b1) >>> (32 - CACHE_BITS);
    if (cacheId[i] === id && cacheX[i] === x) return cacheP[i]!;
    const r = g(x); cacheId[i] = id; cacheX[i] = x; cacheP[i] = r; return r;
  }) as CurveEval2 & { into?: (t: number, out: [number, number]) => void };
  fn.into = (x, out) => {
    bitsF[0] = x;
    const i = Math.imul(bitsU[0] ^ Math.imul(bitsU[1], 0x85ebca6b) ^ idMix, 0x9e3779b1) >>> (32 - CACHE_BITS);
    let r: XY;
    if (cacheId[i] === id && cacheX[i] === x) { r = cacheP[i]!; }
    else { r = g(x); cacheId[i] = id; cacheX[i] = x; cacheP[i] = r; }
    out[0] = r[0]; out[1] = r[1];
  };
  return fn;
}
/** A 2D segment of a face's domain as a 3D curve. */
function curve3Of(f: { surf: Surf }, g: CurveSegment2, tol = 1e-6): Curve3 {
  const s = f.surf;
  if (g.kind === 'curve') { const src = g.src as ((t: number) => P3) | undefined, curve = (g as { srcCurve?: Curve }).srcCurve; return { kind: 'param', at: src ?? (x => to3(f, g.f(x))), t0: g.t0, t1: g.t1, ...(src && (g as { exact?: boolean }).exact ? { exact: true } : {}), ...(src && curve ? { src: curve } : {}) }; }
  if (s.kind === 'nurbs') { const seg = g; return { kind: 'param', at: x => to3(f, segAtAny(seg, x)), t0: 0, t1: 1 }; }
  if (s.kind === 'plane') {
    if (g.kind === 'line') return { kind: 'line', p: to3(f, g.a), q: to3(f, g.b) };
    return { kind: 'arc', c: to3(f, g.c), n: scale(s.n, Math.sign(g.sweep)), r: g.r, u: unit(add(scale(s.e1, Math.cos(g.t0)), scale(s.e2, Math.sin(g.t0)))), sweep: Math.abs(g.sweep) };
  }
  if (g.kind !== 'line') {
    const seg = g;
    return { kind: 'param', at: x => to3(f, segAtAny(seg, x)), t0: 0, t1: 1 };
  }
  const du = Math.abs(g.b[0] - g.a[0]), dv = Math.abs(g.b[1] - g.a[1]);
  const minor = Math.min(du, dv);
  // Any oblique/helical cylinder (U, V) line segment whose minor delta exceeds modeling tolerance stays
  // an exact parametric helix on the cylinder wall instead of collapsing to a constant-Z arc or constant-U line.
  const collapseTol = resolveCollapseTolerance(tol, s.r, 1e-9);
  if (minor > collapseTol) {
    const seg = g;
    return { kind: 'param', at: x => to3(f, segAtAny(seg, x)), t0: 0, t1: 1 };
  }
  // Cylinder boundaries are horizontal (cross-section arcs) or vertical (generators) in (U, V); vertices
  // merged within tolerance can tilt them slightly, so the dominant direction decides.
  if (du > dv) {
    const th0 = g.a[0] / (s.s * s.r), th1 = g.b[0] / (s.s * s.r), c = add(s.c, scale(s.a, (g.a[1] + g.b[1]) / 2));
    return { kind: 'arc', c, n: scale(s.a, Math.sign(th1 - th0)), r: s.r, u: unit(add(scale(s.e1, Math.cos(th0)), scale(s.e2, Math.sin(th0)))), sweep: Math.abs(th1 - th0) };
  }
  const u = (g.a[0] + g.b[0]) / 2;
  return { kind: 'line', p: to3(f, [u, g.a[1]]), q: to3(f, [u, g.b[1]]) };
}

/** Cached analytic surface, AABB, area sign, and interior key for untouched frozen faces across Boolean chains. */
interface FrozenFaceMeta {
  readonly tol: number;
  readonly exactDomainMap: boolean;
  readonly surf: Surf;
  readonly initRef?: number;
  readonly min: P3;
  readonly max: P3;
  nonZeroArea?: boolean;
  key?: P3;
}
const frozenFaceCache = new WeakMap<BrepFaceRecord, FrozenFaceMeta>();
function cloneCachedSurf(meta: FrozenFaceMeta, face: BrepFaceRecord): Surf {
  const s = meta.surf;
  if (s.kind === 'plane') return s;
  if (s.kind === 'cylinder') return { kind: 'cylinder', ...(s.mappedChord ? { mappedChord: true } : {}), c: s.c, a: s.a, e1: s.e1, e2: s.e2, r: s.r, s: s.s, ref: meta.initRef! };
  return {
    kind: 'nurbs', S: surfaceOfFace(face, 'analytic Boolean'), ev: s.ev,
    ...(s.evInto ? { evInto: s.evInto } : {}),
    get d1Into() { return s.d1Into; },
    ...(s.rev !== undefined ? { rev: s.rev } : {}),
    ku: s.ku, kv: s.kv, U: s.U, V: s.V, sense: s.sense,
    last: { p: [(s.U[0] + s.U[1]) / 2, (s.V[0] + s.V[1]) / 2] },
    size: s.size, poles: s.poles, hullMin: s.hullMin, hullMax: s.hullMax,
    ...(meta.exactDomainMap ? { exactDomainMap: true } : {}),
    get grid() { return s.grid; },
  };
}
function cloneFrozenMeta(prev: FrozenFaceMeta): FrozenFaceMeta {
  return {
    tol: prev.tol,
    exactDomainMap: prev.exactDomainMap,
    surf: prev.surf,
    ...(prev.initRef === undefined ? {} : { initRef: prev.initRef }),
    min: prev.min,
    max: prev.max,
    ...(prev.nonZeroArea === undefined ? {} : { nonZeroArea: prev.nonZeroArea }),
    ...(prev.key === undefined ? {} : { key: prev.key }),
  };
}
function propagateFrozenFaceCache(
  result: Brep,
  frozenAt: readonly (FrozenFace | null)[],
  bodies: readonly { outer: { members: readonly number[] }; cavities: readonly { members: readonly number[] }[] }[],
  tol: number,
): void {
  let at = 0;
  for (let b = 0; b < bodies.length; b++) {
    const bd = bodies[b];
    for (let si = 0; si <= bd.cavities.length; si++) {
      const members = (si === 0 ? bd.outer : bd.cavities[si - 1]).members;
      for (let mi = 0; mi < members.length; mi++) {
        const pi = members[mi], outFace = result.faces[at++], z = frozenAt[pi];
        if (!z || !outFace) continue;
        const prev = frozenFaceCache.get(z.face);
        if (prev && prev.tol === tol) frozenFaceCache.set(outFace, cloneFrozenMeta(prev));
      }
    }
  }
}

function makeLazyGFace(
  solid: 0 | 1, surf: Surf, buildRegion: () => CurveRegion2, min: P3, max: P3,
  id: string, name: string | undefined, nativeRulings: readonly Curve[],
  analytic?: AnalyticSurfaceDescriptor,
): GFace {
  let cached: CurveRegion2 | null = null;
  const f = {
    solid, surf, out: 1 as const, min, max, cuts: [] as CurveSegment2[], id,
    ...(name === undefined ? {} : { name }),
    ...(analytic === undefined ? {} : { analytic }),
    ...(nativeRulings.length ? { nativeRulings } : {}),
  } as GFace;
  Object.defineProperty(f, 'region', {
    get: () => cached ?? (cached = buildRegion()),
    enumerable: true,
    configurable: true,
  });
  return f;
}

export function facesOf(brep: Brep, solid: 0 | 1, tol: number, exactDomainMap = false): GFace[] {
  const edges = new Map(brep.edges.map(e => [e.id, e])), coedges = new Map(brep.coedges.map(c => [c.id, c])), loops = new Map(brep.loops.map(l => [l.id, l]));
  const nativeSource = brep.source.family === 'sweep-curve';
  const owners = nativeSource ? new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face] as const))) : undefined;
  const roundoff = nativeSource ? 512 * Number.EPSILON * Math.max(1, geometryScaleMM(brep.vertices.map(vertex => vertex.point))) : 0;
  // Each edge is shared by two faces: parse its domain, endpoints, and circle fit once per edge.
  const edgeCache = new Map<string, { fwd: Curve3; rev: Curve3 }>();
  const edgeCurve3 = (edgeId: string, forward: boolean): Curve3 => {
    let pair = edgeCache.get(edgeId);
    if (!pair) {
      const c = edges.get(edgeId)!.curve;
      const [t0, t1] = curveDomain(c), p = evaluateCurve(c, t0), q = evaluateCurve(c, t1);
      if (c.degree === 1 && c.controlPoints.length === 2) {
        pair = { fwd: { kind: 'line', p, q }, rev: { kind: 'line', p: q, q: p } };
      } else {
        const k = circleOf(c);
        if (!k) {
          const at = curveEvaluator(c);
          pair = { fwd: { kind: 'param', at, t0, t1, src: c }, rev: { kind: 'param', at, t0: t1, t1: t0, src: c } };
        } else {
          const total = k.spans.reduce((s, x) => s + x.phi, 0), n = scale(cross(k.e1, k.e2), k.sign);
          pair = {
            fwd: { kind: 'arc', c: k.c, n, r: k.r, u: unit(sub(p, k.c)), sweep: total },
            rev: { kind: 'arc', c: k.c, n: scale(n, -1), r: k.r, u: unit(sub(q, k.c)), sweep: total },
          };
        }
      }
      edgeCache.set(edgeId, pair);
    }
    return forward ? pair.fwd : pair.rev;
  };
  return brep.faces.map(face => {
    const cachedMeta = frozenFaceCache.get(face);
    const cacheHit = cachedMeta && cachedMeta.tol === tol && cachedMeta.exactDomainMap === exactDomainMap ? cachedMeta : undefined;
    const surf = cacheHit ? cloneCachedSurf(cacheHit, face) : surfaceOf(face, tol, true), g = { surf };
    const initRef = !cacheHit && surf.kind === 'cylinder' ? surf.ref : undefined;
    if (!cacheHit && surf.kind === 'nurbs' && exactDomainMap) surf.exactDomainMap = true;
    const outer = face.loops.find(l => loops.get(l)!.kind === 'outer')!, ordered = [outer, ...face.loops.filter(l => l !== outer)];
    // A full-turn wall uses its seam (a generator) twice. Its domain is centred opposite the seam, so the
    // seam lies on both domain edges: the coedge going up (V increasing) on the right, down on the left
    // (loops run counter-clockwise in the domain), and curves leaving the seam start on the side they run into.
    const seam = new Set<string>();
    if (surf.kind === 'cylinder') for (const lid of ordered) { const used = loops.get(lid)!.coedges.map(cid => coedges.get(cid)!.edge); for (const e of used) if (used.indexOf(e) !== used.lastIndexOf(e)) seam.add(e); }
    if (surf.kind === 'cylinder' && seam.size) {
      const e = edges.get([...seam][0])!, d = sub(evaluateCurve(e.curve, curveDomain(e.curve)[0]), surf.c);
      surf.ref = Math.atan2(dot(d, surf.e2), dot(d, surf.e1)) + Math.PI;
    }
    const window = surf.kind === 'cylinder' ? [surf.s * surf.r * (surf.ref - Math.PI), surf.s * surf.r * (surf.ref + Math.PI)].sort((a, b) => a - b) : [0, 0];
    const onSeam = (u: number) => seam.size > 0 && (Math.abs(u - window[0]) <= tol || Math.abs(u - window[1]) <= tol);
    const map = (k: Curve3, edge: string): CurveSegment2 => {
      const g2 = curve2(g, k, tol);
      if (!seam.size) return g2;
      if (seam.has(edge) && g2.kind === 'line') { const u = g2.b[1] > g2.a[1] ? window[1] : window[0]; return { ...g2, a: [u, g2.a[1]], b: [u, g2.b[1]] }; }
      if (g2.kind === 'line' && onSeam(g2.a[0]) && (g2.b[0] < window[0] - tol || g2.b[0] > window[1] + tol)) {
        const shift = g2.b[0] > window[1] ? -(window[1] - window[0]) : window[1] - window[0];
        return { ...g2, a: [g2.a[0] + shift, g2.a[1]], b: [g2.b[0] + shift, g2.b[1]] };
      }
      if (g2.kind === 'arc') {
        const mid = segAtAny(g2, 0.5), W = window[1] - window[0];
        if (mid[0] < window[0] - tol || mid[0] > window[1] + tol) {
          const shift = Math.round(((window[0] + window[1]) * 0.5 - mid[0]) / W) * W;
          return shift ? { ...g2, c: [g2.c[0] + shift, g2.c[1]] } : g2;
        }
        return g2;
      }
      if (g2.kind === 'curve') {
        // Points on the seam take the side of their neighbours along the curve (using normalized fraction so reversed spans step inward).
        const f0 = g2.f, span = g2.t1 - g2.t0;
        return { ...g2, f: t => { const q = f0(t); if (!onSeam(q[0])) return q; const frac = span !== 0 ? (t - g2.t0) / span : 0; const n = f0(t + (frac < 0.5 ? 1 : -1) * 1e-4 * span); return [Math.abs(n[0] - window[0]) < Math.abs(n[0] - window[1]) ? window[0] : window[1], q[1]]; } };
      }
      return g2;
    };
    let min: P3, max: P3;
    if (cacheHit) {
      min = cacheHit.min;
      max = cacheHit.max;
    } else {
      min = [Infinity, Infinity, Infinity];
      max = [-Infinity, -Infinity, -Infinity];
      for (const lid of ordered) for (const cid of loops.get(lid)!.coedges) for (const p of edges.get(coedges.get(cid)!.edge)!.curve.controlPoints) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
      // A general patch bulges past its edges (a hemisphere bounded by two meridians in one plane): its
      // control net bounds it.
      if (surf.kind === 'nurbs') for (const row of surfaceOfFace(face).controlPoints) for (const p of row) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
      frozenFaceCache.set(face, { tol, exactDomainMap, surf, ...(initRef === undefined ? {} : { initRef }), min, max });
    }
    const buildRegion = (): CurveRegion2 => {
      let rings = ordered.map(lid => loops.get(lid)!.coedges.map(cid => { const c = coedges.get(cid)!; return map(edgeCurve3(c.edge, c.sense === 'forward'), c.edge); }));
      // A loop through a pole jumps along that side of the domain: the side joins the two ends.
      if (surf.kind === 'nurbs' && surf.poles.length) rings = rings.map(ring => ring.flatMap((seg, i) => {
        const a = segAtAny(seg, 1), b = segAtAny(ring[(i + 1) % ring.length], 0);
        return Math.hypot(a[0] - b[0], a[1] - b[1]) > tol ? [seg, { kind: 'line' as const, a, b }] : [seg];
      }));
      return { outer: rings[0], holes: rings.slice(1) };
    };
    const nativeRulings = owners && (surf.kind === 'cylinder' || surf.kind === 'plane') && face.surface.kind === 'surface'
      ? ordered.flatMap(lid => loops.get(lid)!.coedges.flatMap(cid => {
        const use = coedges.get(cid)!, edge = edges.get(use.edge)!, twin = use.twin ? coedges.get(use.twin) : undefined;
        const peer = twin ? owners.get(twin.loop) : undefined;
        return twin && peer?.surface.kind === 'surface'
          && (surf.kind === 'cylinder' || surfaceOf(peer, tol).kind === 'cylinder')
          && nativeRulingMatches(edge.curve, face.surface as Surface, use.pcurve, roundoff)
          && nativeRulingMatches(edge.curve, peer.surface, twin.pcurve, roundoff) ? [edge.curve] : [];
      })) : [];
    return makeLazyGFace(solid, surf, buildRegion, min, max, face.id, face.name === undefined ? undefined : baseName(face.name), nativeRulings, face.analytic);
  });
}

/**
 * The intervals of [lo, hi] (sampled at N + 1 points) where `margin` > 0 that lie between samples outside (margin < 0) and
 * inside no interval of `found`: at each sample outside where the margin peaks among its neighbours (one, at an end), its
 * maximum between them (golden section) and, when that is inside, the two crossings (bisection).
 */
const _patchMargins = new Float64Array(257);
function betweenSamples(margin: (t: number) => number, lo: number, hi: number, N: number, found: readonly [number, number][], precomputed?: Float64Array): [number, number][] {
  const out: [number, number][] = [];
  const step = (hi - lo) / N;
  let m: Float64Array;
  if (precomputed && precomputed.length >= N + 1) {
    m = precomputed;
  } else {
    m = N <= 256 ? _patchMargins : new Float64Array(N + 1);
    for (let i = 0; i <= N; i++) m[i] = margin(lo + step * i);
  }
  const stopTol = 1e-13 * Math.max(1, hi - lo);
  const biTol = 1e-14 * Math.max(1, hi - lo);
  for (let i = 0; i <= N; i++) {
    // (At an end the bracket is the one chord beside it.)
    const p = i > 0 ? i - 1 : 0, q = i < N ? i + 1 : N;
    const mi = m[i];
    if (!(mi < 0 && m[p] < 0 && m[q] < 0 && mi >= m[p] && mi >= m[q])) continue;
    let a = lo + step * p, b = lo + step * q;
    let overlap = false;
    for (let fi = 0; fi < found.length; fi++) { if (found[fi][0] < b && found[fi][1] > a) { overlap = true; break; } }
    if (overlap) continue;
    let c = b - (b - a) * 0.6180339887498949, d = a + (b - a) * 0.6180339887498949;
    let mc = margin(c), md = margin(d);
    let top = 0, topM = -1;
    if (mc > 0) { top = c; topM = mc; }
    else if (md > 0) { top = d; topM = md; }
    else {
      for (let k = 0; k < 64 && b - a > stopTol; k++) {
        if (mc > md) {
          b = d; d = c; md = mc;
          c = b - (b - a) * 0.6180339887498949;
          mc = margin(c);
          if (mc > 0) { top = c; topM = mc; break; }
        } else {
          a = c; c = d; mc = md;
          d = a + (b - a) * 0.6180339887498949;
          md = margin(d);
          if (md > 0) { top = d; topM = md; break; }
        }
      }
      if (!(topM > 0)) { top = (a + b) * 0.5; topM = margin(top); }
    }
    if (!(topM > 0)) continue;
    let l0 = lo + step * p, l1 = top, r0 = top, r1 = lo + step * q;
    for (let k = 0; k < 60 && (l1 - l0 > biTol || r1 - r0 > biTol); k++) {
      if (l1 - l0 > biTol) { const x = (l0 + l1) * 0.5; if (margin(x) > 0) l1 = x; else l0 = x; }
      if (r1 - r0 > biTol) { const y = (r0 + r1) * 0.5; if (margin(y) > 0) r0 = y; else r1 = y; }
    }
    out.push([(l0 + l1) * 0.5, (r0 + r1) * 0.5]);
  }
  return out;
}
/** One root of a crossing-cylinder quadratic as a curve in the smaller cylinder's angle. */
const branchOf = (point: (th: number, sign: number) => P3, sign: number) => (th: number) => point(th, sign);

// ---- intersections ---------------------------------------------------------------------------------
/** Parameter intervals of a curve (line: t along d from p; circle: φ from the frame's e1) inside a face. */
type Probe = { kind: 'line'; p: P3; d: P3; lo: number; hi: number } | { kind: 'circle'; c: P3; n: P3; e1: P3; r: number; lo: number } | { kind: 'param'; at: (t: number) => P3; lo: number; hi: number };
function intervals(f: GFace, k: Probe, tol: number, strict = false): [number, number][] {
  const params: number[] = [];
  let probe: CurveSegment2[], past: CurveSegment2[] = [], param: (x: P3) => number, at: (t: number) => P3;
  if (k.kind === 'param') {
    at = k.at;
    // In a cylinder domain the curve is cut where it crosses the domain's seam (θ = ref ± π), so each
    // piece maps continuously.
    const ranges = seamRanges(f, at, k.lo, k.hi);
    // (On a general face the probe's domain map is tabulated like any curve's.)
    const atWithInto = at as ((t: number) => P3) & { readonly into?: (t: number, out: Float64Array) => void };
    const makeDomEval = (): CurveEval2 => {
      if (atWithInto.into) {
        const atInto = atWithInto.into;
        const fn = ((x: number): XY => {
          atInto(x, _to2P3);
          const out: [number, number] = [0, 0];
          to2XYZInto(f, _to2P3[0], _to2P3[1], _to2P3[2], out);
          return out;
        }) as CurveEval2 & { into?: (t: number, out: [number, number]) => void };
        fn.into = (x, out) => { atInto(x, _to2P3); to2XYZInto(f, _to2P3[0], _to2P3[1], _to2P3[2], out); };
        return fn;
      }
      const fn = ((x: number): XY => to2(f, at(x))) as CurveEval2 & { into?: (t: number, out: [number, number]) => void };
      fn.into = (x, out) => { const p = at(x); to2XYZInto(f, p[0], p[1], p[2], out); };
      return fn;
    };
    const domEval = f.surf.kind === 'nurbs' ? null : makeDomEval();
    const pieces = ranges.map(([a, b]) => f.surf.kind === 'nurbs' ? { ...(curve2(f, { kind: 'param', at, t0: a, t1: b }, tol) as Extract<CurveSegment2, { kind: 'curve' }>), t0: a, t1: b } : { kind: 'curve' as const, f: domEval!, t0: a, t1: b });
    for (const [a, b] of ranges) params.push(a, b);
    const rings = regionRings(f.region);
    // (Against a plane face's straight edges a shallow graze inside a chord is looked for too, by bisection: RB K9, D187.
    // Not on a cylinder's domain lines: a cut running along a rounded tube's ruling would cross it at its rounding noise.)
    const graze = f.surf.kind === 'plane';
    for (const pr of pieces) for (const ring of rings) for (const g of ring) if (!segmentsApart(pr, g, tol)) for (const x of intersectSegments(pr, g, tol, graze && g.kind === 'line')) params.push(pr.t0 + (pr.t1 - pr.t0) * paramOfCurve(pr, x));
    return insideIntervals(f, params, at, tol, strict);
  }
  if (k.kind === 'line') {
    at = t => add(k.p, scale(k.d, t)); param = x => dot(sub(x, k.p), k.d) / dot(k.d, k.d);
    const a = to2(f, at(k.lo)), b = to2(f, at(k.hi));
    probe = [{ kind: 'line', a, b: f.surf.kind === 'cylinder' ? [a[0], b[1]] : b }];
    params.push(k.lo, k.hi);
  } else {
    const e2 = cross(k.n, k.e1); at = t => add(k.c, add(scale(k.e1, k.r * Math.cos(t)), scale(e2, k.r * Math.sin(t))));
    param = x => { const d = sub(x, k.c); let t = Math.atan2(dot(d, e2), dot(d, k.e1)); while (t < k.lo) t += TWO_PI; while (t >= k.lo + TWO_PI) t -= TWO_PI; return t; };
    // On a cylinder the probe's halves end a quarter turn either side of the face's centre: a point on
    // the domain's seam (θ = ref ± π) maps to either side of it, and a half starting there could land on
    // the wrong side whole (missing where the circle crosses the face).
    let s0 = k.lo;
    if (f.surf.kind === 'cylinder') { const c = f.surf; s0 = param(add(k.c, add(scale(c.e1, Math.cos(c.ref)), scale(c.e2, Math.sin(c.ref))))) - Math.PI / 2; }
    const norm = (t: number) => { while (t < k.lo) t += TWO_PI; while (t >= k.lo + TWO_PI) t -= TWO_PI; return t; };
    const arc: Curve3 = { kind: 'arc', c: k.c, n: k.n, r: k.r, u: unit(sub(at(s0), k.c)), sweep: Math.PI };
    const arc2: Curve3 = { ...arc, u: unit(sub(at(s0 + Math.PI), k.c)) };
    probe = [curve2(f, arc, tol), curve2(f, arc2, tol)];
    // (A cross-section's half that runs past the domain's seam — a line in (U, V) beyond the window — goes on from the
    // window's other side: a face over most of a turn has its edges there too, and the line past the window met none of
    // them. The part past the window is probed there too; the halves stay as they are. L4 fuzz 151, D206.)
    if (f.surf.kind === 'cylinder') { const c = f.surf; past = probe.flatMap(g => wrappedPast(g, c)); }
    params.push(k.lo, norm(s0), norm(s0 + Math.PI), k.lo + TWO_PI);
  }
  const rings = regionRings(f.region), found: P3[] = [], { curveSnapTol } = booleanTolerancesFromBase(tol);
  for (const pr of probe) for (const ring of rings) for (const g of ring) if (!segmentsApart(pr, g, tol)) for (const x of intersectSegments(pr, g, tol)) { const y = to3(f, x); found.push(y); params.push(param(y)); }
  // (Only crossings the halves did not find: on a face round the whole turn the seam's is found by both.)
  for (const pr of past) for (const ring of rings) for (const g of ring) if (!segmentsApart(pr, g, tol)) for (const x of intersectSegments(pr, g, tol)) { const y = to3(f, x); if (!found.some(q => len(sub(q, y)) <= curveSnapTol)) params.push(param(y)); }
  return insideIntervals(f, params, at, tol, strict);
}
/** The parts of a line along U in a cylinder's domain that run past its window's ends, each moved by a turn into the window. */
function wrappedPast(g: CurveSegment2, c: Cylinder): CurveSegment2[] {
  if (g.kind !== 'line' || g.a[1] !== g.b[1]) return [];
  const w0 = Math.min(c.s * c.r * (c.ref - Math.PI), c.s * c.r * (c.ref + Math.PI)), w1 = Math.max(c.s * c.r * (c.ref - Math.PI), c.s * c.r * (c.ref + Math.PI)), turn = w1 - w0;
  const lo = Math.min(g.a[0], g.b[0]), hi = Math.max(g.a[0], g.b[0]), v = g.a[1], out: CurveSegment2[] = [];
  if (hi > w1) { const b = Math.min(w1, hi - turn); if (b > w0) out.push({ ...g, a: [w0, v], b: [b, v] }); }
  if (lo < w0) { const a = Math.max(w0, lo + turn); if (w1 > a) out.push({ ...g, a: [a, v], b: [w1, v] }); }
  return out;
}
/**
 * A parameter strictly inside a traced curve where it passes within curveSnapTol of a pole of either face's surface
 * (nearest of 64 samples, then a golden-section search), or null; the curve's own ends are left to `toPoles` (D208).
 */
function throughPole(k: Extract<Curve3, { kind: 'param' }>, fa: GFace, fb: GFace, tols: BooleanTolerances): number | null {
  const span = k.t1 - k.t0, { curveSnapTol } = tols;
  for (const f of [fa, fb]) {
    if (f.surf.kind !== 'nurbs') continue;
    for (const pole of f.surf.poles) {
      let best = 0, bd = Infinity;
      for (let i = 0; i <= 64; i++) { const d = len(sub(k.at(k.t0 + span * i / 64), pole.point)); if (d < bd) { bd = d; best = i; } }
      if (best === 0 || best === 64) continue;
      let lo = k.t0 + span * (best - 1) / 64, hi = k.t0 + span * (best + 1) / 64;
      for (let it = 0; it < 60; it++) { const m1 = hi - (hi - lo) * 0.6180339887, m2 = lo + (hi - lo) * 0.6180339887; if (len(sub(k.at(m1), pole.point)) < len(sub(k.at(m2), pole.point))) hi = m2; else lo = m1; }
      const t = (lo + hi) / 2;
      if (len(sub(k.at(t), pole.point)) <= curveSnapTol && len(sub(k.at(t), k.at(k.t0))) > curveSnapTol && len(sub(k.at(t), k.at(k.t1))) > curveSnapTol) return t;
    }
  }
  return null;
}
/**
 * An open chain whose end stops short of a pole on both surfaces — a cone's apex on the other face — goes on to it.
 * (There one surface's normal is undefined, so the march stops a step's fraction away. The cut then ended 1e-4 short of
 * the domain's side at the pole and did not divide the face. L4 fuzz 158, D208.)
 */
/**
 * An open chain marched with `skipNear: alongWithin` can terminate a fraction of a step short of a
 * tangent shared curve in `along` (where `nA × nB → 0`, e.g. a swept cylinder meeting its own tangent
 * torus bend). Extend any open endpoint that aims directly at a curve in `along` within `2 * reach`
 * cleanly onto that curve so the face splits across the tangent seam instead of leaving a dangling cut.
 */
function toAlongBoundary(
  chain: IntersectionChain,
  along: readonly Curve3[],
  fa: GFace,
  fb: GFace,
  boxA: readonly [XY, XY],
  boxB: readonly [XY, XY],
  reach: number,
  tols: BooleanTolerances,
): IntersectionChain {
  if (chain.closed || chain.points.length < 2 || !along.length) return chain;
  const tol = tols.baseTol, maxDist = 2 * reach;
  let { points, tangents, uvA, uvB } = chain;
  for (const end of [0, 1] as const) {
    const i = end ? points.length - 1 : 0;
    const adj = end ? points.length - 2 : 1;
    const x = points[i];
    const dirRaw = sub(x, points[adj]);
    const dirLen = len(dirRaw);
    if (!(dirLen > 1e-12)) continue;
    const outDir = scale(dirRaw, 1 / dirLen);
    let bestQ: P3 | null = null;
    let bestD = maxDist;
    for (const k of along) {
      const N = 32;
      let u0 = 0, d0 = Infinity;
      for (let s = 0; s <= N; s++) {
        const d = len(sub(pointOf(k, s / N), x));
        if (d < d0) { d0 = d; u0 = s / N; }
      }
      if (d0 > maxDist + len(sub(pointOf(k, 1 / N), pointOf(k, 0)))) continue;
      let lo = Math.max(0, u0 - 1 / N), hi = Math.min(1, u0 + 1 / N);
      for (let it = 0; it < 48 && hi - lo > 1e-14; it++) {
        const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618;
        if (len(sub(pointOf(k, m1), x)) < len(sub(pointOf(k, m2), x))) hi = m2;
        else lo = m1;
      }
      const q = pointOf(k, 0.5 * (lo + hi));
      const diff = sub(q, x);
      const d = len(diff);
      if (d <= tol || d > bestD) continue;
      if (dot(diff, outDir) < 0.5 * d) continue;
      const pa = to2(fa, q), pb = to2(fb, q);
      if (!inBox(pa, boxA, tol * 10) || !inBox(pb, boxB, tol * 10)) continue;
      bestD = d;
      bestQ = q;
    }
    if (!bestQ) continue;
    // Insert intermediate points projected onto both surfaces so the cubic chain stays strictly
    // within surface tolerance across the gap to the tangent boundary curve (avoids chord sagitta).
    const bridgePts: P3[] = [];
    const bridgeUva: XY[] = [];
    const bridgeUvb: XY[] = [];
    const subSteps = Math.max(4, Math.min(8, Math.ceil(bestD / Math.max(reach * 0.15, tol * 100))));
    for (let si = 1; si < subSteps; si++) {
      const f = si / subSteps;
      let m: P3 = [x[0] + (bestQ[0] - x[0]) * f, x[1] + (bestQ[1] - x[1]) * f, x[2] + (bestQ[2] - x[2]) * f];
      let ma = to2(fa, m), mb = to2(fb, m);
      for (let it = 0; it < 12; it++) {
        m = to3(fa, ma);
        mb = to2(fb, m);
        m = to3(fb, mb);
        ma = to2(fa, m);
        const da = len(sub(to3(fa, ma), m));
        if (da <= tol * 0.1) break;
      }
      if (inBox(ma, boxA, tol * 10) && inBox(mb, boxB, tol * 10)) {
        bridgePts.push(m);
        bridgeUva.push(ma);
        bridgeUvb.push(mb);
      }
    }
    const pa = to2(fa, bestQ), pb = to2(fb, bestQ);
    const tailPts = [...bridgePts, bestQ];
    const tailUva = [...bridgeUva, pa];
    const tailUvb = [...bridgeUvb, pb];
    if (end) {
      const nextPts = [...points, ...tailPts];
      const nextTans = [...tangents];
      for (let k = points.length; k < nextPts.length; k++) {
        const prev = nextPts[k - 1];
        const next = k + 1 < nextPts.length ? nextPts[k + 1] : nextPts[k];
        const dv = sub(next, prev);
        nextTans.push(len(dv) > 1e-12 ? unit(dv) : tangents[tangents.length - 1]);
      }
      points = nextPts;
      tangents = nextTans;
      uvA = [...uvA, ...tailUva];
      uvB = [...uvB, ...tailUvb];
    } else {
      const headPts = [...tailPts].reverse();
      const headUva = [...tailUva].reverse();
      const headUvb = [...tailUvb].reverse();
      const nextPts = [...headPts, ...points];
      const headTans: P3[] = [];
      for (let k = 0; k < headPts.length; k++) {
        const prev = k > 0 ? nextPts[k - 1] : nextPts[k];
        const next = nextPts[k + 1];
        const dv = sub(next, prev);
        headTans.push(len(dv) > 1e-12 ? unit(dv) : tangents[0]);
      }
      points = nextPts;
      tangents = [...headTans, ...tangents];
      uvA = [...headUva, ...uvA];
      uvB = [...headUvb, ...uvB];
    }
  }
  return points === chain.points ? chain : { points, tangents, closed: false, uvA, uvB };
}

function toPoles(chain: IntersectionChain, fa: GFace, fb: GFace, boxA: readonly [XY, XY], boxB: readonly [XY, XY], reach: number, tols: BooleanTolerances): IntersectionChain {
  if (chain.closed || chain.points.length < 2) return chain;
  const tol = tols.baseTol, { curveSnapTol, broadPhasePadTol } = tols;
  let { points, tangents, uvA, uvB } = chain;
  for (const end of [0, 1] as const) {
    const i = end ? points.length - 1 : 0, x = points[i];
    for (const [f, g] of [[fa, fb], [fb, fa]] as const) {
      if (f.surf.kind !== 'nurbs') continue;
      const pole = f.surf.poles.find(o => len(sub(o.point, x)) > tol && len(sub(o.point, x)) <= reach && offSurface(g, o.point, curveSnapTol) <= tol);
      if (!pole) continue;
      // (A march that ran a little past the pole before it stopped — 4.4e-4 mm, where the patch's side collapses to it — is
      // cut back to its point nearest the pole first. The pole put after the overshoot made a hook: the cut passed the
      // pole, turned and came back to it, and the search for the nearest point on it found its own end 1.8e-4 off, so the
      // end lay on no edge and the piece's ring stayed open. Only a short overshoot, within broadPhasePadTol. L4 fuzz
      // 20261024 #154, D269.)
      // (Past it: the pole behind the last point, as the march ran.)
      let k = i;
      const march = points, behind = (j: number, from: number) => dot(sub(march[j], march[from]), sub(pole.point, march[j])) < 0;
      const overshootStep = (j: number, from: number) => len(sub(march[j], pole.point)) <= reach
        && (len(sub(march[from], pole.point)) <= len(sub(march[j], pole.point)) || dot(sub(march[from], pole.point), sub(march[j], pole.point)) <= 0);
      if (len(sub(x, pole.point)) <= broadPhasePadTol) {
        if (end) while (k > 1 && behind(k, k - 1)) k--;
        else while (k < points.length - 2 && behind(k, k + 1)) k++;
      } else {
        if (end) while (k > 1 && behind(k, k - 1) && overshootStep(k, k - 1)) k--;
        else while (k < points.length - 2 && behind(k, k + 1) && overshootStep(k, k + 1)) k++;
      }
      const own = (f === fa ? uvA : uvB)[k], at: XY = pole.along === 0 ? [own[0], pole.at] : [pole.at, own[1]], other = to2(g, pole.point);
      const [pa, pb] = f === fa ? [at, other] : [other, at];
      if (!inBox(pa, boxA, tol) || !inBox(pb, boxB, tol)) continue;
      if (k !== i) { const [s0, s1] = end ? [0, k + 1] : [k, points.length]; points = points.slice(s0, s1); tangents = tangents.slice(s0, s1); uvA = uvA.slice(s0, s1); uvB = uvB.slice(s0, s1); }
      const y = points[end ? points.length - 1 : 0], t = unit(end ? sub(pole.point, y) : sub(y, pole.point));
      if (points.length >= 2) {
        const adj = points[end ? points.length - 2 : 1];
        const prevDir = unit(end ? sub(y, adj) : sub(adj, y));
        if (dot(prevDir, t) < -0.5) continue;
      }
      if (end) { points = points.concat([pole.point]); tangents = tangents.concat([t]); uvA = uvA.concat([pa]); uvB = uvB.concat([pb]); }
      else { points = [pole.point].concat(points); tangents = [t].concat(tangents); uvA = [pa].concat(uvA); uvB = [pb].concat(uvB); }
      break;
    }
  }
  return points === chain.points ? chain : { points, tangents, closed: false, uvA, uvB };
}
const inBox = (p: XY, box: readonly [XY, XY], tol: number) => p[0] >= box[0][0] - tol && p[0] <= box[1][0] + tol && p[1] >= box[0][1] - tol && p[1] <= box[1][1] + tol;
/**
 * A piece's sampled domain polygon triangulated; one whose outer ring passes a point twice — a piece pinched at a vertex,
 * two lobes meeting there within the tolerance — is cut there into simple rings, each triangulated; a lobe turning
 * the other way (a hole touching the boundary at that point) is triangulated reversed and counts negatively. (Ear clipping failed on the pinch. L4
 * fuzz 137, D209.) A hole goes with the lobe it lies in (a cylinder wall's piece whose cut loop touches the seam, with the
 * ball's own cut as a hole beside it: L4 fuzz 20261023 #110, D270).
 */
function triangulatePinched(outer: readonly XY[], holes: readonly (readonly XY[])[], tol: number): [number, number, number][] {
  try { return triangulatePolygonWithHoles(outer, holes); } catch (e) {
    if (!(e instanceof BrepError)) throw e;
    const rings: number[][] = [], stack: number[] = [];
    for (let i = 0; i < outer.length; i++) {
      const at = stack.findIndex(k => Math.hypot(outer[k][0] - outer[i][0], outer[k][1] - outer[i][1]) <= tol);
      if (at >= 0) { rings.push(stack.splice(at)); }
      stack.push(i);
    }
    rings.push(stack);
    if (rings.length < 2) throw e;
    const out: [number, number, number][] = [], areas = rings.map(r => { let area = 0; for (let i = 0; i < r.length; i++) { const a = outer[r[i]], b = outer[r[(i + 1) % r.length]]; area += a[0] * b[1] - b[0] * a[1]; } return area; });
    // (Each hole with the counter-clockwise lobe holding its first point; its indices are the caller's, after the outer ring's.)
    const owner = holes.map(h => rings.findIndex((r, k) => areas[k] > 0 && inRing(h[0], r, outer)));
    if (owner.some(k => k < 0)) throw e;
    const starts: number[] = []; let at = outer.length; for (const h of holes) { starts.push(at); at += h.length; }
    rings.forEach((r, k) => {
      // (A lobe turning the other way is a hole touching the boundary there: its triangles count negatively.)
      const area = areas[k], ring = area < 0 ? r.slice().reverse() : r, mine = holes.map((_, j) => j).filter(j => owner[j] === k);
      const index = ring.concat(mine.flatMap(j => holes[j].map((_, i) => starts[j] + i)));
      for (const [a, b, c] of triangulatePolygonWithHoles(ring.map(q => outer[q]), mine.map(j => holes[j]))) out.push(area < 0 ? [index[a], index[c], index[b]] : [index[a], index[b], index[c]]);
    });
    return out;
  }
}
/** Whether p lies inside the ring of `pts` indexed by `ring` (even-odd). */
function inRing(p: XY, ring: readonly number[], pts: readonly XY[]): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = pts[ring[i]], b = pts[ring[j]]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; }
  return c;
}
/** A curve's parameter range cut where it crosses a cylinder face's domain seam (θ = ref ± π), so each piece maps continuously. */
function seamRanges(f: GFace, at: (t: number) => P3, lo: number, hi: number): [number, number][] {
  if (f.surf.kind !== 'cylinder') return [[lo, hi]];
  const ranges: [number, number][] = [], n = 256, U = (t: number) => to2(f, at(t))[0], jump = Math.PI * f.surf.r;
  let start = lo, prev = U(lo);
  for (let i = 1; i <= n; i++) {
    let t = lo + (hi - lo) * i / n; const u = U(t);
    if (Math.abs(u - prev) > jump) {
      let a = lo + (hi - lo) * (i - 1) / n, b = t; const ua = U(a);
      for (let it = 0; it < 60; it++) { const m = (a + b) / 2; if (Math.abs(U(m) - ua) > jump) b = m; else a = m; }
      ranges.push([start, a]); start = b; t = b;
    }
    prev = U(t);
  }
  ranges.push([start, hi]);
  return ranges;
}
/** Sorted parameters → the intervals between them whose middles lie in the face. */
function insideIntervals(f: GFace, params: number[], at: (t: number) => P3, tol: number, strict = false): [number, number][] {
  params.sort((a, b) => a - b);
  const out: [number, number][] = [], { curveSnapTol } = booleanTolerancesFromBase(tol);
  for (let i = 0; i + 1 < params.length; i++) {
    const a = params[i], b = params[i + 1]; if (b - a <= 1e-12 * Math.max(1, Math.abs(a))) continue;
    const x = at((a + b) / 2);
    if (locateInRegion(to2(f, x), f.region, tol) === 'out') continue;
    // On a general patch a point off it projects onto its edge: only points on the patch count.
    if (strict && f.surf.kind === 'nurbs' && len(sub(to3(f, to2(f, x)), x)) > curveSnapTol) continue;
    if (out.length && Math.abs(out[out.length - 1][1] - a) <= 1e-12 * Math.max(1, Math.abs(a))) out[out.length - 1][1] = b; else out.push([a, b]);
  }
  return out;
}
const overlaps = (A: [number, number][], B: [number, number][]) => A.flatMap(([a0, a1]) => B.flatMap(([b0, b1]) => { const lo = Math.max(a0, b0), hi = Math.min(a1, b1); return hi > lo ? [[lo, hi] as [number, number]] : []; }));

/** Where a cut is tested for lying along its face's boundary, and where, then, for running off it too (D258, #4283). */
const ON_BOUNDARY_AT = [0.2, 0.5, 0.8], PARTLY_OFF_AT = [0, 0.05, 0.1, 0.35, 0.65, 0.9, 0.95, 1];
class DegenerateRays extends BrepError { constructor() { super('GEOMETRY', 'analytic Boolean: every test ray was degenerate'); } }
class StitchIncidenceError extends BrepError { constructor(detail: string) { super('TOPOLOGY', detail); } }
class Refused extends BrepError { constructor(detail: string) { super('GEOMETRY', 'analytic Boolean: ' + detail); } }

/** The source curves already cut into a face along a contact (each once). */
const contactCuts = new WeakMap<GFace, Set<unknown>>();
/** Whether one of f's boundary edges lies on g's surface. */
function edgeOnSurface(f: GFace, g: GFace, tol: number): boolean {
  for (const ring of regionRings(f.region)) for (const seg of ring) {
    const k = curve3Of(f, seg, tol);
    if (AT_QUARTERS.every(u => offSurface(g, pointOf(k, u), tol) <= tol)) return true;
  }
  return false;
}
function finiteContactOn(stock: GFace, face: string): boolean {
  if (!stock.finiteContacts) return false;
  for (const record of stock.finiteContacts.values()) if (record.ranges.length && record.owners.includes(face)) return true;
  return false;
}

/** A face's domain box for marching (its boundary's samples, padded; a patch's clamped to its domain), made once a face. */
const marchBoxes = new WeakMap<GFace, [XY, XY]>();
const marchPatches = new WeakMap<GFace, Patch>();
/**
 * Whether a patch keeps more than `gap` from a plane or an infinite cylinder: every control point (the patch lies in their
 * hull, weights positive) on one side of the plane; or, about the cylinder's axis, every one inside it by `gap`, or every
 * one beyond a line tangent to its section, pushed out by `gap`, square to their mean direction. Conservative: false
 * whenever it cannot tell.
 */
function patchClearOf(n: Nurbs, s: Plane | Cylinder, gap: number): boolean {
  const P = n.S.controlPoints, W = n.S.weights;
  for (const row of W) for (const w of row) if (!(w > 0)) return false;
  if (s.kind === 'plane') {
    let above = 0, below = 0, count = 0;
    for (const row of P) for (const q of row) { const d = dot(sub(q, s.o), s.n); count++; if (d > gap) above++; else if (d < -gap) below++; else return false; }
    return above === count || below === count;
  }
  // Radial vectors of the control points (off the axis), their mean.
  let inside = true, mx = 0, my = 0, mz = 0; const R: P3[] = [];
  for (const row of P) for (const q of row) {
    const d = sub(q, s.c), w = sub(d, scale(s.a, dot(d, s.a)));
    R.push(w); mx += w[0]; my += w[1]; mz += w[2];
    if (!(len(w) < s.r - gap)) inside = false;
  }
  if (inside) return true;
  const m = Math.hypot(mx, my, mz); if (!(m > 0)) return false;
  const h: P3 = [mx / m, my / m, mz / m];
  for (const w of R) if (!(dot(w, h) > s.r + gap)) return false;
  return true;
}
function cutPair(fa: GFace, fb: GFace, tol: number, span: number, touching = false, touched: P3[] | null = null): void {
  const tols = booleanTolerancesFromBase(tol);
  const { curveSnapTol, marchStepMinTol, marchTol, broadPhasePadTol } = tols;
  // (Faces the caller says meet only along edges of one lying on the other — a fillet tool's contacts with the faces it
  // rounds, D89 — are cut there, and nothing is computed: their contact is tangent or along a face's own boundary.)
  if (touching) {
    // (As the edges are: made exact arcs, neighbouring pieces' ends would move apart by their fit. An edge shared by
    // two contact faces — the fillet and its wall — is one cut: two copies of a curve would cross all along it.)
    for (const [f, g] of [[fa, fb], [fb, fa]] as const) for (const ring of regionRings(f.region)) for (const seg of ring) {
      const k = curve3Of(f, seg, tol), key = (k.kind === 'param' && k.src) || null, seen = contactCuts.get(g) ?? new Set<unknown>();
      if (key && seen.has(key)) continue;
      const finite = k.kind === 'param' && k.src ? g.finiteContacts?.get(k.src) : undefined;
      if (finite && k.kind === 'param') {
        let added = false, clipped = false;
        for (const [a, b] of finite.ranges) {
          const lo = Math.max(Math.min(k.t0, k.t1), a), hi = Math.min(Math.max(k.t0, k.t1), b);
          if (!(hi > lo)) continue;
          const piece = { ...k, t0: k.t1 > k.t0 ? lo : hi, t1: k.t1 > k.t0 ? hi : lo };
          if (len(sub(startOf(piece), endOf(piece))) <= tol) continue;
          g.cuts.push(curve2(g, piece, tol)); added = true;
          clipped ||= lo > Math.min(k.t0, k.t1) || hi < Math.max(k.t0, k.t1);
        }
        if (key && added) { seen.add(key); contactCuts.set(g, seen); }
        if (clipped) for (const owner of finite.owners) g.clippedContactOwners?.add(owner);
        continue;
      }
      if (!AT_FIFTHS.every(u => offSurface(g, pointOf(k, u), tol) <= tol)) continue;
      const c2 = curve2(g, k, tol);
      if (g.surf.kind === 'plane' && INNER_3.every(u => locateInRegion(segAtAny(c2, u), g.region, curveSnapTol) === 'out')) {
        // A contact can cross a planar trim near the end of a loft patch, beyond all the interior samples.
        // Check its intervals before dropping it. The arrangement takes the whole cut and clips it to the face.
        const overlapsFace = intervals(g, { kind: 'param', at: u => pointOf(k, u), lo: 0, hi: 1 }, tol);
        if (!overlapsFace.length) continue;
      }
      g.cuts.push(c2); if (key) { seen.add(key); contactCuts.set(g, seen); }
    }
    return;
  }
  let sphereCylinderPair = false;
  const addCut = (k: Curve3): void => {
    // (A traced curve through a pole of either face — Viviani's curve through a ball's poles — is cut there: on the pole's
    // surface its two halves arrive at the pole's side of the domain at two places, and one curve across it left the face
    // with no region at all. L4 fuzz 110, D235.)
    if (k.kind === 'param') { const tp = throughPole(k, fa, fb, tols); if (tp !== null) { addCut({ ...k, t1: tp }); addCut({ ...k, t0: tp }); return; } }
    fa.cuts.push(curve2(fa, k, tol)); fb.cuts.push(curve2(fb, k, tol));
    if (sphereCylinderPair) {
      fa.sphereCylinderCut = true;
      fb.sphereCylinderCut = true;
    }
  };
  // (Each probe on fa first: where it misses fa, fb's search — on a cylinder, its seam scan — is skipped; the overlap is empty either way.)
  const lineCuts = (p: P3, d: P3) => {
    const ia = intervals(fa, { kind: 'line', p, d, lo: -span, hi: span }, tol); if (!ia.length) return;
    for (const [lo, hi] of overlaps(ia, intervals(fb, { kind: 'line', p, d, lo: -span, hi: span }, tol)))
      if ((hi - lo) * len(d) > tol) addCut({ kind: 'line', p: add(p, scale(d, lo)), q: add(p, scale(d, hi)) });
  };
  const circleCuts = (c: P3, n: P3, e1: P3, r: number, lo: number) => {
    const k = { kind: 'circle' as const, c, n, e1, r, lo }, ia = intervals(fa, k, tol); if (!ia.length) return;
    for (const [a, b] of overlaps(ia, intervals(fb, k, tol))) if ((b - a) * r > tol) {
      const e2 = cross(n, e1), u = unit(add(scale(e1, Math.cos(a)), scale(e2, Math.sin(a))));
      addCut({ kind: 'arc', c, n, r, u, sweep: b - a });
    }
  };
  const paramCuts = (at: (t: number) => P3, lo: number, hi: number, march = false) => {
    const ia = intervals(fa, { kind: 'param', at, lo, hi }, tol); if (!ia.length) return;
    for (const [a, b] of overlaps(ia, intervals(fb, { kind: 'param', at, lo, hi }, tol)))
      if (len(sub(at(b), at(a))) > tol || b - a > 1e-6 * (hi - lo)) {
        if (march && A.kind === 'nurbs' && B.kind === 'nurbs') {
          fa.tracedGeneralPair = true;
          fb.tracedGeneralPair = true;
        }
        addCut(march && (A.kind === 'plane' || B.kind === 'plane') ? snapEnds(fa, fb, at, a, b, tols) : { kind: 'param', at, t0: a, t1: b });
      }
  };
  const same = (g: GFace, into: GFace) => { for (const ring of regionRings(g.region)) for (const seg of ring) into.cuts.push(curve2(into, curve3Of(g, seg, tol), tol)); };
  const A = fa.surf, B = fb.surf;
  // General surfaces (and degenerate cylinder pairs): march the intersection over both faces' domain
  // boxes, then clip as any curve.
  const march = (): void => {
    // (Broad phase: a patch whose control points keep clear of the other surface — a plane, or the infinite cylinder —
    // by broadPhasePadTol lies clear of it (the patch lies in their hull), so nothing here can find a point on both: no
    // edge on the other surface, no seed, no traced chain. The march is skipped.)
    if ((A.kind === 'nurbs' && B.kind !== 'nurbs' && patchClearOf(A, B, broadPhasePadTol)) || (B.kind === 'nurbs' && A.kind !== 'nurbs' && patchClearOf(B, A, broadPhasePadTol))) return;
    const box = (f: GFace): [XY, XY] => { const kept = marchBoxes.get(f); if (kept) return kept; const xs: number[] = [], ys: number[] = [];
      for (const ring of regionRings(f.region)) for (const g of ring) for (let i = 0; i <= 8; i++) { const q = segAtAny(g, i / 8); xs.push(q[0]); ys.push(q[1]); }
      const minX = minOf(xs), maxX = maxOf(xs), minY = minOf(ys), maxY = maxOf(ys);
      const mx = (maxX - minX) * 0.02 + tol, my = (maxY - minY) * 0.02 + tol;
      const lo: XY = [minX - mx, minY - my], hi: XY = [maxX + mx, maxY + my], s = f.surf;
      // A patch ends at its domain: the march stops exactly there (its boundary is the face's edge).
      if (s.kind === 'nurbs') { const u0 = s.U[0] * s.ku, u1 = s.U[1] * s.ku, v0 = s.V[0] * s.kv, v1 = s.V[1] * s.kv;
        lo[0] = Math.max(lo[0], Math.min(u0, u1)); hi[0] = Math.min(hi[0], Math.max(u0, u1)); lo[1] = Math.max(lo[1], Math.min(v0, v1)); hi[1] = Math.min(hi[1], Math.max(v0, v1)); }
      const made: [XY, XY] = [lo, hi]; marchBoxes.set(f, made); return made; };
    const diag = Math.min(len(sub(fa.max, fa.min)), len(sub(fb.max, fb.min)));
    // Two general faces on one surface (a torus and its copy turned about its axis, or a sub-patch sitting
    // inside a larger coincident NURBS face) meet everywhere they overlap: each face's boundary, where it
    // runs inside the other face, cuts that face; nothing is marched.
    if (A.kind === 'nurbs' && B.kind === 'nurbs') {
      // Returns -1 if any interior projection onto g disagrees (> tol); otherwise count of interior hits
      // (with a 2D non-collinearity check when >= 3 hits are found so a 1D tangent line is never treated as 2D overlap).
      const overlapOn = (f: GFace, g: Nurbs): { status: number; spread2d: boolean } => {
        const [lo, hi] = box(f);
        const hits: P3[] = [];
        for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
          const x = to3(f, [lo[0] + (hi[0] - lo[0]) * (i + 0.5) / 5, lo[1] + (hi[1] - lo[1]) * (j + 0.5) / 5]), q = nurbsParam(g, x);
          const inner = q[0] > g.U[0] + 1e-9 * (g.U[1] - g.U[0]) && q[0] < g.U[1] - 1e-9 * (g.U[1] - g.U[0]) && q[1] > g.V[0] + 1e-9 * (g.V[1] - g.V[0]) && q[1] < g.V[1] - 1e-9 * (g.V[1] - g.V[0]);
          if (!inner) continue;
          if (len(sub(g.ev(q[0], q[1]), x)) > tol) return { status: -1, spread2d: false };
          hits.push(x);
        }
        let spread2d = false;
        if (hits.length >= 3) {
          const p0 = hits[0], minArea2 = Math.max(1e-12, 100 * tol * tol);
          for (let i = 1; i < hits.length - 1 && !spread2d; i++) {
            const e1 = sub(hits[i], p0);
            for (let j = i + 1; j < hits.length; j++) {
              const a2 = cross(e1, sub(hits[j], p0));
              if (dot(a2, a2) > minArea2) { spread2d = true; break; }
            }
          }
        }
        return { status: hits.length, spread2d };
      };
      const oAB = overlapOn(fa, B), oBA = overlapOn(fb, A);
      const coincident = (oAB.status > 0 && oBA.status > 0)
        || (oAB.status >= 0 && oBA.status >= 0 && (oAB.spread2d || oBA.spread2d));
      if (coincident) {
        for (const [g, into] of [[fb, fa], [fa, fb]] as const) for (const ring of regionRings(g.region)) for (const seg of ring) {
          // (A boundary only partly on it, or along that face's own boundary, adds nothing.)
          const k = curve3Of(g, seg, tol);
          if (!AT_TENTHS.every(u => offSurface(into, pointOf(k, u), tol) <= tol)) continue;
          if (INNER_QUARTERS.every(u => locateInRegion(to2(into, pointOf(k, u)), into.region, curveSnapTol) === 'boundary')) continue;
          into.cuts.push(curve2(into, k, tol));
        }
        return;
      }
    }
    // An edge of a general face lying on the other surface (a seam in a cutting plane) is part of the
    // intersection as it is: a cut of the other face; the march then skips seeds on it.
    const along: Curve3[] = [];
    for (const [f, g] of [[fa, fb], [fb, fa]] as const) if (f.surf.kind === 'nurbs') for (const ring of regionRings(f.region)) for (const seg of ring) {
      const k = exactly(curve3Of(f, seg, tol), tol);
      if (AT_FIFTHS.every(u => offSurface(g, pointOf(k, u), tol) <= tol)) { g.cuts.push(curve2(g, k, tol)); along.push(k); }
    }
    const alongWithin = (x: P3, r: number) => along.some(k => onCurve(k, x, r) !== null || len(sub(x, startOf(k))) <= r || len(sub(x, endOf(k))) <= r);
    const onAlong = (x: P3) => alongWithin(x, curveSnapTol);
    const patchOf = (f: GFace): Patch => {
      let p = marchPatches.get(f);
      if (!p) { p = { at: (q: XY) => to3Extended(f, q), box: box(f) }; marchPatches.set(f, p); }
      return p;
    };
    const PA = patchOf(fa), PB = patchOf(fb);
    let chains;
    // Ends of curves already found on either face (from their other neighbours) that lie on both surfaces.
    const given = [fa, fb].flatMap(f => f.cuts.flatMap(g => [0, 1].map(u => to3(f, segAtAny(g, u))))).filter(x => offSurface(fa, x, marchTol) <= marchTol && offSurface(fb, x, marchTol) <= marchTol);
    const reach = Math.max(diag / 80, marchStepMinTol);
    try { chains = intersectPatches(PA, PB, { step: reach, tolerance: marchTol, ...(along.length ? { skip: onAlong, skipNear: alongWithin } : {}), ...(given.length ? { seeds: given } : {}) }); }
    catch (e) {
      if (!(e instanceof SurfaceIntersectionError)) throw e;
      const detail = e.message.replace(/^Surface intersection: /, '');
      if (detail === 'boundary bracket has no inside starting point' && A.kind === 'nurbs' && B.kind === 'nurbs' && A.rev && B.rev) {
        const isolated = A.rev.profile.kind === 'arc'
          ? isolatedSphereConeSeams(A, B, A.rev, B.rev, tol)
          : isolatedSphereConeSeams(B, A, B.rev, A.rev, tol);
        if (isolated) { fa.isolatedSeam = true; return; }
      }
      throw new Refused(`the surfaces of ${fa.name ?? 'a face'} and ${fb.name ?? 'a face'} meet along a curve that cannot be traced (${detail})`);
    }
    for (const chain of chains) {
      // A chain running along such an edge is that edge again. The marcher itself only converges to
      // `marchTol`, so check the full chain against `Math.max(curveSnapTol, marchTol)` rather than
      // `curveSnapTol` alone — otherwise a single point drifting ~2e-5 mm (< marchTol) emits a
      // duplicate marched curve on top of the exact boundary edges (`along`) (#4206).
      const alongDupTol = Math.max(curveSnapTol, marchTol);
      if (along.length && chain.points.every(p => alongWithin(p, alongDupTol))) continue;
      if (touched && chain.touches) appendAll(touched, chain.touches);
      const extended = along.length
        ? toAlongBoundary(toPoles(chain, fa, fb, PA.box, PB.box, reach, tols), along, fa, fb, PA.box, PB.box, reach, tols)
        : toPoles(chain, fa, fb, PA.box, PB.box, reach, tols);
      paramCuts(chainCurve(extended, { A: PA, B: PB }), 0, 1, true);
    }
  };
  // Surfaces of revolution (cones, spheres, tori) meeting a plane square to their axis or through it,
  // a sphere meeting any plane, and coaxial ones meeting each other: exact circles, lines and arcs.
  const atProfileEdge = (R: Revolution, rho: number, h: number): boolean =>
    isAtRevolutionProfileEdge(R, rho, h, curveSnapTol);
  function revolutionCuts(): boolean {
    const revOf = (S: Surf): Revolution | null => S.kind === 'cylinder' ? { c: S.c, a: S.a, e1: S.e1, e2: S.e2, profile: { kind: 'line', p: [S.r, -span], q: [S.r, span] } } : S.kind === 'nurbs' ? (S.rev === undefined ? (S.rev = revolutionOf(S.S, S.size + 1)) : S.rev) : null;
    // A curve's parameter ranges on patches of revolution (off a patch its map into the domain
    // jumps); the faces' own intervals are found within them.
    const patchIntervalsMargin = (marginOf: (t: number) => number, lo: number, hi: number): [number, number][] => {
      const N = 256, out: [number, number][] = [];
      const step = (hi - lo) / N;
      const biTol = 1e-14 * Math.max(1, hi - lo);
      const m0 = marginOf(lo);
      _patchMargins[0] = m0;
      let start: number | null = m0 >= -1e-12 ? lo : null, prev = start !== null;
      for (let i = 1; i <= N; i++) {
        const t = lo + step * i, mv = marginOf(t);
        _patchMargins[i] = mv;
        const now = mv >= -1e-12;
        if (now !== prev) {
          let a = lo + step * (i - 1), b = t;
          for (let k = 0; k < 60 && b - a > biTol; k++) {
            const mid = (a + b) * 0.5;
            if ((marginOf(mid) >= -1e-12) === prev) a = mid; else b = mid;
          }
          const x = (a + b) * 0.5;
          if (now) start = x; else { out.push([start!, x]); start = null; }
        }
        prev = now;
      }
      if (start !== null) out.push([start, hi]);
      // (A curve that dips onto a patch between two samples — a plane's conic across a patch's corner, 0.035 mm of it, under
      // a 256th of the turn: L4 fuzz 2, D203 — is found where the patch's margin peaks between samples outside it.)
      appendAll(out, betweenSamples(marginOf, lo, hi, N, out, _patchMargins));
      out.sort((x, y) => x[0] - y[0]);
      return out.filter(([a, b]) => b - a > 1e-9 * Math.max(1, hi - lo));
    };
    const patchIntervals = (revs: readonly Revolution[], at: (t: number) => P3, lo: number, hi: number): [number, number][] => {
      if (!revs.length) return [[lo, hi]];
      if (revs.length === 1) {
        const R0 = revs[0];
        return patchIntervalsMargin(t => patchMargin(R0, at(t)), lo, hi);
      }
      return patchIntervalsMargin(t => {
        const p = at(t);
        let m = Infinity;
        for (let ri = 0; ri < revs.length; ri++) { const v = patchMargin(revs[ri], p); if (v < m) m = v; }
        return m;
      }, lo, hi);
    };
    const activePatchRevs = (): Revolution[] => {
      const revs: Revolution[] = [];
      if (A.kind === 'nurbs' && A.rev?.patch) revs.push(A.rev);
      if (B.kind === 'nurbs' && B.rev?.patch) revs.push(B.rev);
      return revs;
    };
    const onPatches = (at: (t: number) => P3, lo: number, hi: number): [number, number][] =>
      patchIntervals(activePatchRevs(), at, lo, hi);
    const piece = (at: (t: number) => P3, lo: number, hi: number, make: (a: number, b: number) => Curve3) => {
      // Probe the cheaper face (plane before cylinder before nurbs) first; overlaps(ia, ib) is commutative.
      const swap = A.kind === 'nurbs' && B.kind !== 'nurbs';
      const first = swap ? fb : fa, second = swap ? fa : fb;
      for (const [l, h] of onPatches(at, lo, hi)) {
        const ia = intervals(first, { kind: 'param', at, lo: l, hi: h }, tol, true); if (!ia.length) continue;
        for (const [a, b] of overlaps(ia, intervals(second, { kind: 'param', at, lo: l, hi: h }, tol, true))) if (len(sub(at(b), at(a))) > tol || b - a > 1e-6) addCut(make(a, b));
      }
    };
    const arcAround = (centre: P3, n: P3, e1: P3, r: number) => {
      if (r <= tol) return;
      // Tight 3D circle AABB early rejection against both faces before any interval/patch sampling.
      const c0 = centre[0], c1 = centre[1], c2 = centre[2];
      const n0 = n[0], n1 = n[1], n2 = n[2];
      const ex = r * Math.sqrt(Math.max(0, 1 - n0 * n0));
      const ey = r * Math.sqrt(Math.max(0, 1 - n1 * n1));
      const ez = r * Math.sqrt(Math.max(0, 1 - n2 * n2));
      if (c0 + ex < fa.min[0] - tol || c0 - ex > fa.max[0] + tol || c1 + ey < fa.min[1] - tol || c1 - ey > fa.max[1] + tol || c2 + ez < fa.min[2] - tol || c2 - ez > fa.max[2] + tol) return;
      if (c0 + ex < fb.min[0] - tol || c0 - ex > fb.max[0] + tol || c1 + ey < fb.min[1] - tol || c1 - ey > fb.max[1] + tol || c2 + ez < fb.min[2] - tol || c2 - ez > fb.max[2] + tol) return;
      const e2 = cross(n, e1);
      const e1x = e1[0], e1y = e1[1], e1z = e1[2], e2x = e2[0], e2y = e2[1], e2z = e2[2];
      const at = ((t: number): P3 => {
        const ct = r * Math.cos(t), st = r * Math.sin(t);
        return [c0 + e1x * ct + e2x * st, c1 + e1y * ct + e2y * st, c2 + e1z * ct + e2z * st];
      }) as ((t: number) => P3) & { into?: (t: number, out: Float64Array) => void };
      at.into = (t, out) => {
        const ct = r * Math.cos(t), st = r * Math.sin(t);
        out[0] = c0 + e1x * ct + e2x * st; out[1] = c1 + e1y * ct + e2y * st; out[2] = c2 + e1z * ct + e2z * st;
      };
      const revs = activePatchRevs();
      const onCirclePatches = (lo: number, hi: number): [number, number][] => {
        if (!revs.length) return [[lo, hi]];
        if (revs.length === 1) {
          const R0 = revs[0];
          return patchIntervalsMargin(t => {
            const ct = r * Math.cos(t), st = r * Math.sin(t);
            return patchMarginXYZ(R0, c0 + e1x * ct + e2x * st, c1 + e1y * ct + e2y * st, c2 + e1z * ct + e2z * st);
          }, lo, hi);
        }
        return patchIntervalsMargin(t => {
          const ct = r * Math.cos(t), st = r * Math.sin(t);
          const px = c0 + e1x * ct + e2x * st, py = c1 + e1y * ct + e2y * st, pz = c2 + e1z * ct + e2z * st;
          let m = Infinity;
          for (let ri = 0; ri < revs.length; ri++) { const v = patchMarginXYZ(revs[ri], px, py, pz); if (v < m) m = v; }
          return m;
        }, lo, hi);
      };
      // When one face is a plane containing the circle (or a coaxial cylinder), probe it once with exact
      // circle/line segments and restrict the other face's probe to only the overlapping parameter ranges.
      const isAnalyticCircleHost = (S: Surf) =>
        (S.kind === 'plane' && Math.abs(Math.abs(dot(S.n, n)) - 1) <= 1e-9)
        || (S.kind === 'cylinder' && Math.abs(Math.abs(dot(S.a, n)) - 1) <= 1e-9 && len(cross(sub(centre, S.c), S.a)) <= tol);
      const fastFace = isAnalyticCircleHost(A) ? fa : isAnalyticCircleHost(B) ? fb : null;
      if (fastFace) {
        const other = fastFace === fa ? fb : fa;
        const ip = intervals(fastFace, { kind: 'circle', c: centre, n, e1, r, lo: 0 }, tol, true);
        if (!ip.length) return;
        for (const [p0, p1] of ip) {
          for (const [l, h] of onCirclePatches(p0, p1)) {
            for (const [a, b] of intervals(other, { kind: 'param', at, lo: l, hi: h }, tol, true))
              if (len(sub(at(b), at(a))) > tol || b - a > 1e-6) addCut({ kind: 'arc', c: centre, n, r, u: unit(sub(at(a), centre)), sweep: b - a });
          }
        }
        return;
      }
      const swap = A.kind === 'nurbs' && B.kind !== 'nurbs';
      const first = swap ? fb : fa, second = swap ? fa : fb;
      for (const [l, h] of onCirclePatches(0, TWO_PI)) {
        const ia = intervals(first, { kind: 'param', at, lo: l, hi: h }, tol, true); if (!ia.length) continue;
        for (const [a, b] of overlaps(ia, intervals(second, { kind: 'param', at, lo: l, hi: h }, tol, true)))
          if (len(sub(at(b), at(a))) > tol || b - a > 1e-6) addCut({ kind: 'arc', c: centre, n, r, u: unit(sub(at(a), centre)), sweep: b - a });
      }
    };
    const circle = (centre: P3, n: P3, r: number) => arcAround(centre, n, unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n)), r);
    // A face's own edges lying on the other surface are cuts of the other (as the general path has it).
    // Clip to a bounded NURBS revolution patch or cylinder seam window so multi-segment seams (e.g. 4-quadrant loft cones) receive partial cuts.
    const pushEdgeOn = (into: GFace, k: Curve3, useWindow: boolean) => {
      if (!AT_FIFTHS.every(u => offSurface(into, pointOf(k, u), tol) <= tol)) return;
      if (INNER_QUARTERS.every(u => locateInRegion(to2(into, pointOf(k, u)), into.region, curveSnapTol) === 'boundary')) return;
      const c2 = curve2(into, k, tol);
      into.cuts.push(useWindow ? intoWindow(into, c2, tol) : c2);
    };
    const pushClipped = (into: GFace, k: Curve3, spans: readonly [number, number][], useWindow: boolean, keepWhole: boolean) => {
      for (const [a, b] of spans) {
        const p0 = pointOf(k, a), p1 = pointOf(k, b), pm = pointOf(k, (a + b) / 2);
        if (Math.max(len(sub(p1, p0)), len(sub(pm, p0))) <= tol) continue;
        pushEdgeOn(into, keepWhole && a <= 1e-12 && b >= 1 - 1e-12 ? k : part(k, a, b, p0, p1), useWindow);
      }
    };
    const edgesOn = (g: GFace, into: GFace) => {
      const rev = into.surf.kind === 'nurbs' ? into.surf.rev : null;
      const revList = rev?.patch ? [rev] : null;
      for (const ring of regionRings(g.region)) for (const seg of ring) {
        const k = exactly(curve3Of(g, seg, tol), tol);
        if (AT_FIFTHS.every(u => offSurface(into, pointOf(k, u), tol) <= tol)) {
          if (into.surf.kind === 'cylinder') {
            const spans = seamRanges(into, u => pointOf(k, u), 0, 1);
            if (spans.length > 1) pushClipped(into, k, spans, true, false);
            else pushEdgeOn(into, k, true);
            continue;
          }
          pushEdgeOn(into, k, false);
          continue;
        }
        if (revList) pushClipped(into, k, patchIntervals(revList, u => pointOf(k, u), 0, 1), false, true);
      }
    };
    const withPlane = (P: Plane, R: Revolution): boolean => {
      const fp = P === A ? fa : fb, fr = P === A ? fb : fa;
      const along = dot(P.n, R.a);
      const reach = R.profile.kind === 'line' ? Math.max(R.profile.p[0], R.profile.q[0], tol) : Math.max(R.profile.c[0] + R.profile.r, tol);
      if (Math.sqrt(Math.max(0, 1 - along * along)) * reach <= tol) {
        // Square to the axis: circles where the profile reaches the plane's height.
        const h0 = dot(sub(P.o, R.c), R.a), pr = R.profile;
        // (A circle where the profile only touches the plane — a fillet's tangent edge — is no cut.)
        const rs = pr.kind === 'line' ? (Math.abs(pr.q[1] - pr.p[1]) < 1e-12 ? [] : [pr.p[0] + (pr.q[0] - pr.p[0]) * (h0 - pr.p[1]) / (pr.q[1] - pr.p[1])])
          : (() => { const dh = h0 - pr.c[1], w = pr.r * pr.r - dh * dh; return w <= 4 * tol * pr.r ? [] : [pr.c[0] - Math.sqrt(w), pr.c[0] + Math.sqrt(w)]; })();
        // A circle along the patch's own edge (its rim in the plane): that edge is the cut.
        if (rs.some(r => atProfileEdge(R, r, h0))) edgesOn(fr, fp);
        for (const r of rs) if (r > tol && !atProfileEdge(R, r, h0)) circle(add(R.c, scale(R.a, h0)), R.a, r);
        return true;
      }
      const dAxis = dot(sub(R.c, P.o), P.n);
      if (Math.abs(along) <= 1e-9 && Math.abs(dAxis) <= tol) {
        // Through the axis: the profile on the two meridians in the plane.
        const m0 = unit(cross(R.a, P.n)), pr = R.profile;
        // A meridian along a patch's own edge (a seam in the cutting plane) is left to the general path.
        const edgeAngle = (S: Surf) => { if (S.kind !== 'nurbs' || !S.rev?.patch) return false; const pa = S.rev.patch, th = (m: P3) => Math.atan2(dot(m, S.rev!.e2), dot(m, S.rev!.e1)), near = (x: number, y: number) => Math.abs(((x - y) % TWO_PI + 3 * Math.PI) % TWO_PI - Math.PI) < 1e-9; return [m0, scale(m0, -1)].some(m => near(th(m), pa.th0) || near(th(m), pa.th0 + pa.span)); };
        if (edgeAngle(A) || edgeAngle(B)) return false;
        for (const m of [m0, scale(m0, -1)]) {
          const pt = (rho: number, h: number): P3 => add(R.c, add(scale(R.a, h), scale(m, rho)));
          if (pr.kind === 'line') { const at = (t: number) => pt(pr.p[0] + (pr.q[0] - pr.p[0]) * t, pr.p[1] + (pr.q[1] - pr.p[1]) * t); piece(at, -0.01, 1.01, (a, b) => ({ kind: 'line', p: at(a), q: at(b) })); }
          else {
            // The arc in the plane: about its centre, CCW about the normal m × a.
            arcAround(pt(pr.c[0], pr.c[1]), unit(cross(m, R.a)), m, pr.r);
          }
        }
        return true;
      }
      // A cone (a line profile) and any other plane: a conic, at angle θ the height where the ruling
      // meets the plane — n·(c + a h + e(θ)(ρ₀ + k h)) = d, linear in h.
      const pr = R.profile;
      if (pr.kind === 'line' && R.patch) {
        const dh = pr.q[1] - pr.p[1];
        if (Math.abs(dh) > 1e-12) {
          const k = (pr.q[0] - pr.p[0]) / dh, rho0 = pr.p[0] - k * pr.p[1], d = dot(P.n, P.o) - dot(P.n, R.c), na = dot(P.n, R.a);
          // Through the apex the plane meets the cone in rulings, not a curve in θ: the general path.
          if (Math.abs(k) > 1e-12 && Math.abs(dot(sub(add(R.c, scale(R.a, -rho0 / k)), P.o), P.n)) <= curveSnapTol) return false;
          // Parallel to the axis a cylinder's plane meets it in rulings too.
          if (Math.abs(k) <= 1e-12 && Math.abs(na) <= 1e-9) return false;
          const at = (th: number): P3 => {
            const e = add(scale(R.e1, Math.cos(th)), scale(R.e2, Math.sin(th))), ne = dot(P.n, e), den = na + k * ne;
            if (Math.abs(den) < 1e-12) return [Infinity, Infinity, Infinity];
            const h = (d - rho0 * ne) / den; return add(R.c, add(scale(R.a, h), scale(e, rho0 + k * h)));
          };
          const th0 = R.patch.th0;
          for (const [l, h] of onPatches(at, th0 - 1e-9, th0 + R.patch.span + 1e-9))
            for (const [a, b] of overlaps(intervals(fa, { kind: 'param', at, lo: l, hi: h }, tol, true), intervals(fb, { kind: 'param', at, lo: l, hi: h }, tol, true)))
              if (len(sub(at(b), at(a))) > tol) addCut({ kind: 'param', at, t0: a, t1: b, exact: true });
          return true;
        }
      }
      // A sphere and any plane: a circle.
      if (R.profile.kind === 'arc' && Math.abs(R.profile.c[0]) <= tol) {
        const po = dot(P.n, P.o);
        const dMin = P.n[0] * (P.n[0] >= 0 ? fr.min[0] : fr.max[0]) + P.n[1] * (P.n[1] >= 0 ? fr.min[1] : fr.max[1]) + P.n[2] * (P.n[2] >= 0 ? fr.min[2] : fr.max[2]) - po;
        const dMax = P.n[0] * (P.n[0] >= 0 ? fr.max[0] : fr.min[0]) + P.n[1] * (P.n[1] >= 0 ? fr.max[1] : fr.min[1]) + P.n[2] * (P.n[2] >= 0 ? fr.max[2] : fr.min[2]) - po;
        if (dMin > tol || dMax < -tol) return true;
        const C = add(R.c, scale(R.a, R.profile.c[1])), d = dot(sub(C, P.o), P.n), w = R.profile.r ** 2 - d * d;
        if (w > tol * tol) {
          if (dMin >= -tol || dMax <= tol) edgesOn(fr, fp);
          else circle(sub(C, scale(P.n, d)), P.n, Math.sqrt(w));
        }
        return true;
      }
      return false;
    };
    const RA = revOf(A), RB = revOf(B);
    const sphere = (R: Revolution | null) => R?.profile.kind === 'arc' && Math.abs(R.profile.c[0]) <= tol;
    sphereCylinderPair = (A.kind === 'cylinder' && sphere(RB)) || (B.kind === 'cylinder' && sphere(RA));
    if (A.kind === 'plane' && RB) return withPlane(A, RB);
    if (B.kind === 'plane' && RA) return withPlane(B, RA);
    // Exact analytic Sphere × Sphere (SO(3)-invariant): handles coincident hemispheres (#4310),
    // disjoint/nested/tangent spheres, and near-tangent/near-coincident transverse circles (#4302)
    // without falling back to general NURBS SSI marching.
    if (sphere(RA) && sphere(RB)) {
      const prA = RA!.profile as Extract<Revolution['profile'], { kind: 'arc' }>;
      const prB = RB!.profile as Extract<Revolution['profile'], { kind: 'arc' }>;
      const cA = add(RA!.c, scale(RA!.a, prA.c[1]));
      const cB = add(RB!.c, scale(RB!.a, prB.c[1]));
      const rA = prA.r, rB = prB.r;
      const diff = sub(cB, cA);
      const d = len(diff);
      if (d <= tol && Math.abs(rA - rB) <= tol) {
        // Coincident spheres (including opposite hemispheres meeting only along their meridian seam):
        // split only where one patch's boundary runs strictly inside the other patch.
        for (const [g, into] of [[fb, fa], [fa, fb]] as const) {
          for (const ring of regionRings(g.region)) {
            for (const seg of ring) {
              const k = curve3Of(g, seg, tol);
              if (!AT_TENTHS.every(u => offSurface(into, pointOf(k, u), tol) <= tol)) continue;
              if (INNER_QUARTERS.every(u => locateInRegion(to2(into, pointOf(k, u)), into.region, curveSnapTol) === 'boundary')) continue;
              into.cuts.push(curve2(into, k, tol));
            }
          }
        }
        return true;
      }
      if (d >= rA + rB - tol || d <= Math.abs(rA - rB) + tol) {
        return true;
      }
      const dir = scale(diff, 1 / d);
      const x = (d * d + rA * rA - rB * rB) / (2 * d);
      const r2 = rA * rA - x * x;
      if (r2 > tol * tol) {
        circle(add(cA, scale(dir, x)), dir, Math.sqrt(r2));
      }
      return true;
    }
    if (RA && RB && len(cross(RA.a, RB.a)) <= 1e-12 && len(cross(sub(RB.c, RA.c), RA.a)) <= tol) {
      // Coaxial: circles where the profiles cross (B's profile in A's meridian coordinates).
      const flip = dot(RA.a, RB.a) < 0 ? -1 : 1, dh = dot(sub(RB.c, RA.c), RA.a), mapB = (p: [number, number]): [number, number] => [p[0], dh + flip * p[1]];
      const pb = RB.profile.kind === 'line' ? { kind: 'line' as const, p: mapB(RB.profile.p), q: mapB(RB.profile.q) } : { kind: 'arc' as const, c: mapB(RB.profile.c), r: RB.profile.r };
      if (pb.kind === RA.profile.kind && (pb.kind === 'arc' ? Math.hypot(pb.c[0] - (RA.profile as typeof pb).c[0], pb.c[1] - (RA.profile as typeof pb).c[1]) <= tol && Math.abs(pb.r - (RA.profile as typeof pb).r) <= tol : false)) return false;
      const crossings = profileCrossings(RA.profile, pb, tol), edge = ([rho, h]: [number, number]) => atProfileEdge(RA, rho, h) || atProfileEdge(RB, rho, (h - dh) * flip);
      if (crossings.some(edge)) { edgesOn(fa, fb); edgesOn(fb, fa); }
      for (const c of crossings) if (!edge(c)) circle(add(RA.c, scale(RA.a, c[1])), RA.a, c[0]);
      return true;
    }
    // Exact analytic parallel-axis Cone × Cone / Cone × Cylinder intersection (#4387):
    // for any height h where both circular cross-sections intersect transversally (y²(h) > 0),
    // the two intersection branches are exact closed-form curves x(h) = (D² + rA² - rB²)/(2D),
    // y(h) = ±sqrt(rA² - x²) — avoiding SSI marching stall at micro-offsets dx ∈ [1e-4, 1e-2] mm.
    if (RA && RB && RA.profile.kind === 'line' && RB.profile.kind === 'line' && len(cross(RA.a, RB.a)) <= 1e-12) {
      const aAxis = RA.a, diffC = sub(RB.c, RA.c), dh = dot(diffC, aAxis), dPerp = sub(diffC, scale(aAxis, dh)), D = len(dPerp);
      if (D > tol) {
        const flip = dot(aAxis, RB.a) < 0 ? -1 : 1;
        const pA = RA.profile, pB = RB.profile;
        const hA0 = pA.p[1], hA1 = pA.q[1], hB0 = dh + flip * pB.p[1], hB1 = dh + flip * pB.q[1];
        if (Math.abs(hA1 - hA0) > 1e-12 && Math.abs(hB1 - hB0) > 1e-12) {
          const kA = (pA.q[0] - pA.p[0]) / (hA1 - hA0), rA0 = pA.p[0] - kA * hA0;
          const kB = (pB.q[0] - pB.p[0]) / (hB1 - hB0), rB0 = pB.p[0] - kB * hB0;
          const hLo = Math.max(Math.min(hA0, hA1), Math.min(hB0, hB1));
          const hHi = Math.min(Math.max(hA0, hA1), Math.max(hB0, hB1));
          if (hHi <= hLo + tol) return true;
          const y2At = (h: number) => {
            const ra = rA0 + kA * h, rb = rB0 + kB * h;
            if (ra <= tol || rb <= tol) return -1;
            const x = (D * D + ra * ra - rb * rb) / (2 * D);
            return ra * ra - x * x;
          };
          const y2Lo = y2At(hLo), y2Hi = y2At(hHi);
          const minY2 = (10 * tol) * (10 * tol);
          if (y2Lo > minY2 && y2Hi > minY2) {
            const ux = scale(dPerp, 1 / D), uy = cross(aAxis, ux);
            const padH = 1e-7 * Math.max(1, hHi - hLo);
            for (const sgn of [-1, 1] as const) {
              const at = (h: number): P3 => {
                const ra = rA0 + kA * h, rb = rB0 + kB * h;
                const x = (D * D + ra * ra - rb * rb) / (2 * D);
                const y = sgn * Math.sqrt(Math.max(0, ra * ra - x * x));
                return add(RA.c, add(scale(aAxis, h), add(scale(ux, x), scale(uy, y))));
              };
              piece(at, hLo - padH, hHi + padH, (t0, t1) => ({ kind: 'param', at, t0, t1, exact: true }));
            }
            return true;
          }
        }
      }
    }
    // A sphere is rotationally symmetric about every axis through its centre: when a cylinder's axis
    // passes through the sphere's centre, their intersection is empty (rc > rs), a tangent great circle
    // (rc ≈ rs, e.g. corner sphere tangent to fillet cylinders), or two parallel circles (rc < rs).
    if (sphereCylinderPair) {
      const sphFace = A.kind === 'cylinder' ? fb : fa;
      const cylFace = A.kind === 'cylinder' ? fa : fb;
      const sphRev = A.kind === 'cylinder' ? RB! : RA!;
      const cylSurf = cylFace.surf as Cylinder;
      const sphPr = sphRev.profile as Extract<Revolution['profile'], { kind: 'arc' }>;
      const sphC = add(sphRev.c, scale(sphRev.a, sphPr.c[1]));
      const sphR = sphPr.r;
      if (len(cross(sub(sphC, cylSurf.c), cylSurf.a)) <= tol) {
        if (cylSurf.r > sphR + tol) return true;
        if (Math.abs(cylSurf.r - sphR) <= tol) {
          const beforeA = fa.cuts.length, beforeB = fb.cuts.length;
          edgesOn(sphFace, cylFace);
          edgesOn(cylFace, sphFace);
          // The tangent great circle lies in the plane through sphC normal to cylSurf.a. If the
          // cylinder's tight AABB stays on one side of that plane, the circle cannot enter its
          // strict interior — boundary edges (already handled by edgesOn) are the only contacts.
          const ca = cylSurf.a, eq = dot(ca, sphC);
          const cMin = ca[0] * (ca[0] >= 0 ? cylFace.min[0] : cylFace.max[0]) + ca[1] * (ca[1] >= 0 ? cylFace.min[1] : cylFace.max[1]) + ca[2] * (ca[2] >= 0 ? cylFace.min[2] : cylFace.max[2]) - eq;
          const cMax = ca[0] * (ca[0] >= 0 ? cylFace.max[0] : cylFace.min[0]) + ca[1] * (ca[1] >= 0 ? cylFace.max[1] : cylFace.min[1]) + ca[2] * (ca[2] >= 0 ? cylFace.max[2] : cylFace.min[2]) - eq;
          if (cMin < -tol && cMax > tol && fa.cuts.length === beforeA && fb.cuts.length === beforeB) circle(sphC, cylSurf.a, sphR);
          return true;
        }
        const dh = Math.sqrt(Math.max(0, sphR * sphR - cylSurf.r * cylSurf.r));
        if (dh > tol) {
          circle(add(sphC, scale(cylSurf.a, dh)), cylSurf.a, cylSurf.r);
          circle(add(sphC, scale(cylSurf.a, -dh)), cylSurf.a, cylSurf.r);
          return true;
        }
      } else {
        // Non-coaxial sphere × cylinder: exact closed-form parameterization (including near-tangent Viviani band).
        const ca = cylSurf.a, cr = cylSurf.r;
        const proj = add(cylSurf.c, scale(ca, dot(sub(sphC, cylSurf.c), ca)));
        const off = sub(sphC, proj), d = len(off);
        const e1 = scale(off, 1 / d), e2 = cross(ca, e1);
        const dMin = Math.abs(d - cr), dMax = d + cr;
        const epsTang = 1e-10 * sphR;
        if (dMin > sphR + tol) return true;
        if (Math.abs(dMin - sphR) <= epsTang) return true; // external single-point tangency
        const emitCurve = (at: (t: number) => P3, lo: number, hi: number) =>
          piece(at, lo, hi, (a, b) => ({ kind: 'param', at, t0: a, t1: b }));
        // Octave splits near a tight bend (at 0) and/or near a sphere pole approach (at T) keep speed ratio <= 8 per piece.
        const octaveStops = (T: number, alphaStart: number, alphaEnd: number): number[] => {
          const pts = new Set<number>([0, T]);
          if (alphaStart > 0 && alphaStart < 0.05 * T) {
            for (let w = 8 * alphaStart; w < 0.25 * T; w *= 8) pts.add(w);
          }
          if (alphaEnd > 0 && alphaEnd < 0.05 * T) {
            for (let w = 8 * alphaEnd; w < 0.25 * T; w *= 8) pts.add(T - w);
          }
          return [...pts].sort((a, b) => a - b);
        };
        const twoSqrtDR = 2 * Math.sqrt(d * cr);
        // Check whether the curve approaches a sphere pole at θ = 0 (dist from pole <= 0.05 * sphR).
        let poleNear0 = Infinity;
        let poleNear0Neg = Infinity;
        if (sphFace.surf.kind === 'nurbs') {
          const zRad = Math.sqrt(Math.max(0, sphR * sphR - dMin * dMin));
          const pPos = add(proj, add(scale(e1, cr), scale(ca, zRad)));
          const pNeg = add(proj, add(scale(e1, cr), scale(ca, -zRad)));
          for (let pi = 0; pi < sphFace.surf.poles.length; pi++) {
            const pt = sphFace.surf.poles[pi].point;
            const d0 = len(sub(pt, pPos));
            if (d0 < poleNear0) poleNear0 = d0;
            const d1 = len(sub(pt, pNeg));
            if (d1 < poleNear0Neg) poleNear0Neg = d1;
          }
        }
        const poleAlpha = Math.min(poleNear0, poleNear0Neg) < 0.05 * sphR
          ? Math.max(1e-7, Math.min(poleNear0, poleNear0Neg) / Math.max(cr, 1e-6))
          : 0;
        if (dMax < sphR - epsTang) {
          // Cylinder strictly inside sphere: two smooth closed loops z = ±h(θ).
          const eps = (sphR - dMax) * (sphR + dMax);
          const alpha = Math.sqrt(eps / (d * cr));
          const stops = octaveStops(Math.PI, alpha, poleAlpha);
          for (const sgnZ of [-1, 1] as const) {
            for (const sgnY of [-1, 1] as const) {
              const at = (delta: number): P3 => {
                const th = sgnY * (Math.PI - delta);
                const sHalf = Math.sin(delta / 2);
                const z = sgnZ * Math.sqrt(Math.max(0, eps + 4 * d * cr * sHalf * sHalf));
                return add(proj, add(add(scale(e1, cr * Math.cos(th)), scale(e2, cr * Math.sin(th))), scale(ca, z)));
              };
              for (let i = 0; i + 1 < stops.length; i++) emitCurve(at, stops[i], stops[i + 1]);
            }
          }
          return true;
        }
        if (Math.abs(dMax - sphR) <= epsTang) {
          // Exact Viviani figure-8 tangency at T = proj − r·e1 (θ = π, z = 0).
          const touchPt = sub(proj, scale(e1, cr));
          if (touched) touched.push(touchPt);
          const vivAt = (phi: number): P3 => {
            const th = 2 * phi;
            const z = twoSqrtDR * Math.cos(phi);
            return add(proj, add(add(scale(e1, cr * Math.cos(th)), scale(e2, cr * Math.sin(th))), scale(ca, z)));
          };
          emitCurve(vivAt, -Math.PI / 2, 0);
          emitCurve(vivAt, 0, Math.PI / 2);
          emitCurve(vivAt, Math.PI / 2, Math.PI);
          emitCurve(vivAt, Math.PI, 1.5 * Math.PI);
          return true;
        }
        // Cylinder penetrates sphere equator: one smooth closed loop via singularity-free elliptic-angle φ ∈ [−π, π].
        const kp2 = Math.max(0, (dMax - sphR) * (dMax + sphR) / (4 * d * cr));
        const k2 = Math.max(0, (sphR - dMin) * (sphR + dMin) / (4 * d * cr));
        const k = Math.sqrt(k2), kp = Math.sqrt(kp2);
        const halfPi = Math.PI / 2;
        const stops = octaveStops(halfPi, kp, poleAlpha);
        const ptPhi = (phi: number): P3 => {
          const sp = Math.sin(phi), cp = Math.cos(phi);
          const sHalf = k * sp;
          const cHalf = Math.sqrt(Math.max(0, kp2 + k2 * cp * cp));
          const cosTh = 1 - 2 * sHalf * sHalf;
          const sinTh = 2 * sHalf * cHalf;
          const z = twoSqrtDR * k * cp;
          return add(proj, add(add(scale(e1, cr * cosTh), scale(e2, cr * sinTh)), scale(ca, z)));
        };
        for (const [phiCenter, dir] of [[-halfPi, -1], [-halfPi, 1], [halfPi, -1], [halfPi, 1]] as const) {
          const at = (delta: number): P3 => ptPhi(phiCenter + dir * delta);
          for (let i = 0; i + 1 < stops.length; i++) emitCurve(at, stops[i], stops[i + 1]);
        }
        return true;
      }
    }
    return false;
  }
  if ((A.kind === 'nurbs' || B.kind === 'nurbs') && revolutionCuts()) return;
  if (A.kind === 'nurbs' || B.kind === 'nurbs') { march(); return; }
  if (A.kind === 'plane' && B.kind === 'plane') {
    const D = cross(A.n, B.n);
    if (len(D) < 1e-12) { if (Math.abs(dot(A.n, sub(B.o, A.o))) <= tol) { same(fb, fa); same(fa, fb); } return; }
    const det = dot(D, D), da = dot(A.n, A.o), db = dot(B.n, B.o);
    lineCuts(scale(add(scale(cross(B.n, D), da), scale(cross(D, A.n), db)), 1 / det), unit(D));
    return;
  }
  if (A.kind === 'cylinder' && B.kind === 'cylinder') {
    if (len(cross(A.a, B.a)) > 1e-9) {
      // Crossing axes: apart, or a quartic. On the smaller cylinder S at angle θ, the points along its
      // axis on the larger cylinder L solve a quadratic in the axial coordinate; when it has two roots
      // for every θ, the curve is two closed branches.
      const w = cross(A.a, B.a), gap = Math.abs(dot(sub(B.c, A.c), unit(w)));
      if (gap >= A.r + B.r - tol) return;
      const mitreTol = Math.min(
        tol * 1e-2,
        Math.max(1e-11 * Math.max(1, A.r, B.r), (tol * tol) / Math.max(1e-6, 2 * Math.max(A.r, B.r))),
      );
      if (Math.abs(A.r - B.r) <= mitreTol && gap <= mitreTol) {
        // Equal radii, axes meeting at O (two fillets meeting in a mitre): the points equally far from both
        // axes lie on the planes through O normal to a₁ − a₂ and a₁ + a₂ — two ellipses, on either cylinder.
        const d = sub(B.c, A.c), k = dot(A.a, B.a), sa = (dot(d, A.a) - k * dot(d, B.a)) / (1 - k * k), O = add(A.c, scale(A.a, sa));
        const ac0 = A.c[0], ac1 = A.c[1], ac2 = A.c[2];
        const ae1x = A.e1[0], ae1y = A.e1[1], ae1z = A.e1[2];
        const ae2x = A.e2[0], ae2y = A.e2[1], ae2z = A.e2[2];
        const aax = A.a[0], aay = A.a[1], aaz = A.a[2], ar = A.r;
        for (const n of [unit(sub(A.a, B.a)), unit(add(A.a, B.a))]) {
          const nx = n[0], ny = n[1], nz = n[2];
          const invAlong = 1 / (nx * aax + ny * aay + nz * aaz);
          const nDotC = (nx * O[0] + ny * O[1] + nz * O[2]) - (nx * ac0 + ny * ac1 + nz * ac2);
          const nDotE1 = (nx * ae1x + ny * ae1y + nz * ae1z) * ar;
          const nDotE2 = (nx * ae2x + ny * ae2y + nz * ae2z) * ar;
          const ellipseAt = ((th: number): P3 => {
            const ct = Math.cos(th), st = Math.sin(th);
            const h = (nDotC - nDotE1 * ct - nDotE2 * st) * invAlong;
            const rc = ar * ct, rs = ar * st;
            return [ac0 + ae1x * rc + ae2x * rs + aax * h, ac1 + ae1y * rc + ae2y * rs + aay * h, ac2 + ae1z * rc + ae2z * rs + aaz * h];
          }) as ((th: number) => P3) & { into?: (th: number, out: Float64Array) => void };
          ellipseAt.into = (th, out) => {
            const ct = Math.cos(th), st = Math.sin(th);
            const h = (nDotC - nDotE1 * ct - nDotE2 * st) * invAlong;
            const rc = ar * ct, rs = ar * st;
            out[0] = ac0 + ae1x * rc + ae2x * rs + aax * h;
            out[1] = ac1 + ae1y * rc + ae2y * rs + aay * h;
            out[2] = ac2 + ae1z * rc + ae2z * rs + aaz * h;
          };
          paramCuts(ellipseAt, A.ref - Math.PI, A.ref + Math.PI);
        }
        return;
      }
      const [S, L] = A.r <= B.r ? [A, B] : [B, A], dPerp = sub(S.a, scale(L.a, dot(S.a, L.a))), qa = dot(dPerp, dPerp);
      const coeff = (th: number) => { const q = add(sub(S.c, L.c), add(scale(S.e1, S.r * Math.cos(th)), scale(S.e2, S.r * Math.sin(th)))), wp = sub(q, scale(L.a, dot(q, L.a))); return { q, b: dot(wp, dPerp), c: dot(wp, wp) - L.r * L.r }; };
      const disc = (th: number) => { const { b, c } = coeff(th); return b * b - qa * c; }, N = 720, margin = 1e-6 * L.r * L.r * qa;
      const ds = Array.from({ length: N }, (_, i) => disc(S.ref - Math.PI + TWO_PI * i / N));
      if (maxOf(ds) < -margin) return;
      const point = (th: number, sign: number): P3 => { const { q, b, c } = coeff(th), t = (-b + sign * Math.sqrt(Math.max(0, b * b - qa * c))) / qa; return add(add(L.c, q), scale(S.a, t)); };
      if (minOf(ds) > margin) {
        // The smaller cylinder passes right through: two closed branches over the whole turn.
        for (const sign of [-1, 1]) paramCuts(th => point(th, sign), S.ref - Math.PI, S.ref + Math.PI);
        return;
      }
      const emitPartialBranches = (rawZeros: number[]): void => {
        const sorted = [...rawZeros].sort((a, b) => a - b);
        const firstUp = disc(sorted[0] + Math.min(1e-6, (sorted[1] - sorted[0]) * 0.25)) > 0;
        const ordered = firstUp ? sorted : [...sorted.slice(1), sorted[0] + TWO_PI];
        for (let k = 0; k < ordered.length; k += 2) {
          const ta = ordered[k], tb = ordered[k + 1], mid = (ta + tb) / 2, half = (tb - ta) / 2;
          const at = (psi: number) => point(mid - half * Math.cos(psi), Math.sin(psi) >= 0 ? 1 : -1);
          // Keep each return branch open for trim lookup at the loop's coincident start and end.
          paramCuts(at, 0, Math.PI);
          paramCuts(at, Math.PI, TWO_PI);
        }
      };
      if (!ds.some(v => v < -margin)) {
        // The quadratic's discriminant either stays strictly positive, only touches zero (tangent
        // double zero), or dips strictly below zero in a narrow band narrower than -margin (#4296).
        const at = (i: number) => S.ref - Math.PI + TWO_PI * i / N, doubles: number[] = [];
        const narrowZeros: number[] = [];
        let hasAmbiguousDip = false;
        const doubleZeroTol = 1e-13 * L.r * L.r * qa + 1e-300;
        for (let i = 0; i < N; i++) {
          if (!(ds[i] <= ds[(i - 1 + N) % N] && ds[i] <= ds[(i + 1) % N] && ds[i] <= margin)) continue;
          const leftBound = at(i - 1), rightBound = at(i + 1);
          let lo = leftBound, hi = rightBound;
          for (let it = 0; it < 100; it++) { const m1 = hi - (hi - lo) * 0.6180339887, m2 = lo + (hi - lo) * 0.6180339887; if (disc(m1) < disc(m2)) hi = m2; else lo = m1; }
          const th = (lo + hi) / 2;
          const dMin = disc(th);
          if (dMin > doubleZeroTol) continue;
          if (dMin < -doubleZeroTol) {
            // Narrow strictly negative trough (e.g. equal-radius crossing cylinders with tiny axis offset, #4296):
            // bracket outward to the nearest strictly positive samples and bisect both zero crossings.
            let li = i - 1;
            while (li > i - N && !(disc(at(li)) > 0)) li--;
            let ri = i + 1;
            while (ri < i + N && !(disc(at(ri)) > 0)) ri++;
            if (!(disc(at(li)) > 0 && disc(at(ri)) > 0)) { hasAmbiguousDip = true; break; }
            let l1 = at(li), h1 = th;
            for (let it = 0; it < 80; it++) { const m = (l1 + h1) / 2; if (disc(m) > 0) l1 = m; else h1 = m; }
            let l2 = th, h2 = at(ri);
            for (let it = 0; it < 80; it++) { const m = (l2 + h2) / 2; if (disc(m) > 0) h2 = m; else l2 = m; }
            const z1 = (l1 + h1) / 2, z2 = (l2 + h2) / 2;
            if (!narrowZeros.some(z => Math.abs(z - z1) < 1e-11)) narrowZeros.push(z1);
            if (!narrowZeros.some(z => Math.abs(z - z2) < 1e-11)) narrowZeros.push(z2);
            continue;
          }
          if (!doubles.some(z => Math.abs(z - th) < 1e-6)) doubles.push(th);
        }
        if (hasAmbiguousDip) { march(); return; }
        if (narrowZeros.length >= 2 && narrowZeros.length % 2 === 0 && doubles.length === 0) {
          emitPartialBranches(narrowZeros);
          return;
        }
        if (narrowZeros.length === 0 && doubles.length === 0) {
          for (const sign of [-1, 1]) paramCuts(th => point(th, sign), S.ref - Math.PI, S.ref + Math.PI);
          return;
        }
        if (narrowZeros.length > 0) { march(); return; }
        // Unequal radii (equal ones meeting in a mitre are taken above): the smaller cylinder touches the
        // larger one's wall from inside at each double zero, the curve's two loops meeting there where the
        // walls are tangent. Each root t±(θ) is continuous but turns a corner at the touch, so each is cut
        // into pieces between consecutive double zeros: every piece then ends exactly at a touch point, and
        // the faces' arrangements and the stitch meet the four pieces there, not a curve passing through.
        // (A fillet's tool touching along its tangent edges — on edges of both faces — comes out as the
        // march made it; a touch outside either face is left to the march.)
        if (Math.abs(A.r - B.r) > tol) {
          let inside = false;
          for (const th of doubles) {
            const x = point(th, 1), wa = locateInRegion(to2(fa, x), fa.region, curveSnapTol), wb = locateInRegion(to2(fb, x), fb.region, curveSnapTol);
            if (wa !== 'out' && wb !== 'out') inside = true;
          }
          if (inside) {
            doubles.sort((a, b) => a - b);
            // (The result's boundary can touch itself there: checked strictly at the end, `touchChecked`.)
            if (touched) for (const th of doubles) touched.push(point(th, 1));
            for (const sign of [-1, 1]) for (let k = 0; k < doubles.length; k++)
              paramCuts(branchOf(point, sign), doubles[k], k + 1 < doubles.length ? doubles[k + 1] : doubles[0] + TWO_PI);
            return;
          }
        }
        if (!doubles.length || doubles.length % 2) { march(); return; }
        doubles.sort((a, b) => a - b);
        const sigma = (th: number) => { let k = 0; const t = ((th - (S.ref - Math.PI)) % TWO_PI + TWO_PI) % TWO_PI + S.ref - Math.PI; for (const z of doubles) if (z < t) k++; return k % 2 ? -1 : 1; };
        for (const sign of [-1, 1]) paramCuts(th => {
          const { q, b, c } = coeff(th), t = (-b + sign * sigma(th) * Math.sqrt(Math.max(0, b * b - qa * c))) / qa;
          return add(add(L.c, q), scale(S.a, t));
        }, S.ref - Math.PI, S.ref + Math.PI);
        return;
      }
      // It passes partly through: one closed loop per angular interval where the quadratic has roots. With
      // θ = θm − Δ·cos ψ the square root at the interval's ends becomes smooth (1 − cos ψ ≈ ψ²/2), and
      // the branch is the sign of sin ψ.
      const zeros: number[] = [];
      const zeroTol = 1e-12 * L.r * L.r * qa;
      for (let i = 0; i < N; i++) {
        const a0 = ds[i], a1 = ds[(i + 1) % N]; if ((a0 > 0) === (a1 > 0)) continue;
        if (Math.min(Math.abs(a0), Math.abs(a1)) < zeroTol && Math.abs(a0 - a1) < 2 * zeroTol) { march(); return; }
        let lo = S.ref - Math.PI + TWO_PI * i / N, hi = lo + TWO_PI / N; const up = a0 < a1;
        for (let it = 0; it < 80; it++) { const m = (lo + hi) / 2; if ((disc(m) > 0) === up) hi = m; else lo = m; }
        zeros.push((lo + hi) / 2);
      }
      if (zeros.length < 2 || zeros.length % 2) { march(); return; }
      emitPartialBranches(zeros);
      return;
    }
    const d = sub(B.c, A.c), dPerp = sub(d, scale(A.a, dot(d, A.a))), D = len(dPerp);
    if (D <= tol && Math.abs(A.r - B.r) <= tol) { same(fb, fa); same(fa, fb); return; }
    if (D <= tol || D > A.r + B.r + tol || D < Math.abs(A.r - B.r) - tol) return;
    const x = (D * D + A.r * A.r - B.r * B.r) / (2 * D), h = Math.sqrt(Math.max(0, A.r * A.r - x * x)), ux = scale(dPerp, 1 / D), uy = cross(A.a, ux);
    for (const sgn of h > tol ? [-1, 1] : [0]) lineCuts(add(A.c, add(scale(ux, x), scale(uy, sgn * h))), A.a);
    return;
  }
  const [P, C] = (A.kind === 'plane' ? [A, B] : [B, A]) as [Plane, Cylinder];
  const along = dot(P.n, C.a), extent = Math.max(len(sub(fa.max, fa.min)), len(sub(fb.max, fb.min)), C.r);
  // Parallel to the axis to within the tolerance over the faces (a plane turned by rounding meets the
  // cylinder in its rulings, not in an ellipse taller than the model).
  if (Math.abs(along) * extent <= tol) {
    const n = unit(sub(P.n, scale(C.a, along))), delta = dot(n, sub(C.c, P.o));
    if (Math.abs(delta) > C.r + tol) return;
    const foot = sub(C.c, scale(n, delta)), w = unit(cross(C.a, n)), h = Math.sqrt(Math.max(0, C.r * C.r - delta * delta));
    // (A plane tangent to the wall touches it along one ruling: on either side the wall lies to one side of the plane, so
    // the ruling divides neither face — cut in, it left a slit in the plane, two uses of one line, its loops touching.
    // L4 fuzz 191, D189. As a circle where a profile only touches a plane, above.)
    if (h <= tol) return;
    for (const sgn of [-1, 1]) lineCuts(add(foot, scale(w, sgn * h)), C.a);
    return;
  }
  // Square to the axis to within the tolerance across the cylinder: a cross-section circle.
  if (Math.sqrt(Math.max(0, 1 - along * along)) * C.r <= tol) {
    const h0 = (dot(P.n, P.o) - dot(P.n, C.c)) / along, centre = add(C.c, scale(C.a, h0));
    circleCuts(centre, C.a, C.e1, C.r, C.ref - Math.PI);
    return;
  }
  // A plane at an angle: the ellipse V(θ) = (d − n·(c + r ρ(θ))) / (n·a) over one turn.
  const dP = dot(P.n, P.o);
  paramCuts(th => { const rho = add(scale(C.e1, Math.cos(th)), scale(C.e2, Math.sin(th))), base = add(C.c, scale(rho, C.r)); return add(base, scale(C.a, (dP - dot(P.n, base)) / along)); }, C.ref - Math.PI, C.ref + Math.PI);
}

/** Distance from x to a face's (untrimmed) surface. */
/** Distance in a domain from a point to a line or arc cut. */
/**
 * A marched cut between t0 and t1 with its ends moved onto the exact points where they cross a boundary edge of either
 * face (that edge meeting the other face's surface). The march traces the curve to its own tolerance (100 × tol), so
 * the cuts of two faces sharing an edge — a lofted tool's patches — ended up to that far apart along it, and a loop of
 * cuts across them did not close (R10.B, D99). Within 300 × tol of such a crossing; the rest of the curve is carried
 * along linearly in t.
 */
function snapEnds(fa: GFace, fb: GFace, at: (t: number) => P3, t0: number, t1: number, tols: BooleanTolerances): Curve3 {
  const reach = tols.marchEndSnapTol, tol = tols.baseTol, moves: P3[] = [];
  for (const t of [t0, t1]) {
    const x = at(t); let best: P3 | null = null, bd = reach;
    for (const [f, g] of [[fa, fb], [fb, fa]] as const) for (const ring of regionRings(f.region)) for (const seg of ring) {
      const c = edgeCrossing(curve3Of(f, seg, tol), g, x, reach, tol), d = c ? len(sub(c, x)) : Infinity;
      if (c && d <= bd) { best = c; bd = d; }
    }
    moves.push(best ? sub(best, x) : ZERO3);
  }
  if (moves.every(m => m[0] === 0 && m[1] === 0 && m[2] === 0)) return { kind: 'param', at, t0, t1 };
  const [m0, m1] = moves, w = t1 - t0;
  return { kind: 'param', at: t => add(at(t), add(scale(m0, (t1 - t) / w), scale(m1, (t - t0) / w))), t0, t1 };
}
/** Where the edge k meets g's surface, near x (within r of it, along k); null if it does not, to rounding. */
function edgeCrossing(k: Curve3, g: GFace, x: P3, r: number, tol: number): P3 | null {
  if (!boxNear(g, x, r)) return null;
  const N = 32; let u0 = 0, d0 = Infinity;
  for (let i = 0; i <= N; i++) { const d = len(sub(pointOf(k, i / N), x)); if (d < d0) { d0 = d; u0 = i / N; } }
  if (d0 > r + len(sub(pointOf(k, 1 / N), pointOf(k, 0)))) return null;
  let lo = Math.max(0, u0 - 1 / N), hi = Math.min(1, u0 + 1 / N);
  for (let it = 0; it < 80 && hi - lo > 1e-15; it++) { const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618; if (len(sub(pointOf(k, m1), x)) < len(sub(pointOf(k, m2), x))) hi = m2; else lo = m1; }
  u0 = (lo + hi) / 2;
  if (len(sub(pointOf(k, u0), x)) > r) return null;
  const h = 1e-6, speed = len(sub(pointOf(k, Math.min(1, u0 + h)), pointOf(k, Math.max(0, u0 - h)))) / (Math.min(1, u0 + h) - Math.max(0, u0 - h));
  if (!(speed > 0)) return null;
  const off = (u: number) => offSurface(g, pointOf(k, u), Infinity);
  lo = Math.max(0, u0 - 2 * r / speed); hi = Math.min(1, u0 + 2 * r / speed);
  // (An edge lying on that surface — a face's edge in the plane it is cut by — crosses it nowhere in particular.)
  if (off(lo) <= tol && off(hi) <= tol) return null;
  for (let it = 0; it < 100 && hi - lo > 1e-16; it++) { const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618; if (off(m1) < off(m2)) hi = m2; else lo = m1; }
  const u = (lo + hi) / 2, c = pointOf(k, u);
  return off(u) <= tol && len(sub(c, x)) <= r ? c : null;
}
const boxNear = (f: GFace, x: P3, r: number) => [0, 1, 2].every(i => x[i] >= f.min[i] - r && x[i] <= f.max[i] + r);
function cutDistance(g: CurveSegment2, p: XY): number {
  if (g.kind === 'line') { const d = [g.b[0] - g.a[0], g.b[1] - g.a[1]], l2 = d[0] * d[0] + d[1] * d[1], t = l2 ? Math.max(0, Math.min(1, ((p[0] - g.a[0]) * d[0] + (p[1] - g.a[1]) * d[1]) / l2)) : 0; return Math.hypot(p[0] - g.a[0] - d[0] * t, p[1] - g.a[1] - d[1] * t); }
  if (g.kind === 'arc') {
    const a = Math.atan2(p[1] - g.c[1], p[0] - g.c[0]), lo = Math.min(g.t0, g.t0 + g.sweep), rel = ((a - lo) % TWO_PI + TWO_PI) % TWO_PI;
    if (rel <= Math.abs(g.sweep)) return Math.abs(Math.hypot(p[0] - g.c[0], p[1] - g.c[1]) - g.r);
    const e0 = segAtAny(g, 0), e1 = segAtAny(g, 1); return Math.min(Math.hypot(e0[0] - p[0], e0[1] - p[1]), Math.hypot(e1[0] - p[0], e1[1] - p[1]));
  }
  return Infinity;
}
function dedupeCuts(cuts: CurveSegment2[], tol: number, planar = false): CurveSegment2[] {
  const exact = cuts.filter(g => g.kind !== 'curve'), eps = booleanTolerancesFromBase(tol).curveSnapTol, at = (g: CurveSegment2, u: number) => segAtAny(g, u);
  const same = (g: CurveSegment2, h: CurveSegment2) => { const d = (x: XY, y: XY) => Math.hypot(x[0] - y[0], x[1] - y[1]) <= eps; return d(at(g, 0.5), at(h, 0.5)) && ((d(at(g, 0), at(h, 0)) && d(at(g, 1), at(h, 1))) || (d(at(g, 0), at(h, 1)) && d(at(g, 1), at(h, 0)))); };
  const curves = cuts.filter(g => g.kind === 'curve'), lengths = new Map(curves.map(g => [g, polyLength(g)])), rank = (g: CurveSegment2) => g.kind !== 'curve' ? 0 : ((g as { exact?: boolean }).exact ? 4 : 0) + ((g as { srcCurve?: Curve }).srcCurve ? 2 : 0) + (g.src ? 1 : 0);
  const apart = (g: CurveSegment2, h: CurveSegment2) => [0, 0.25, 0.5, 0.75, 1].every(u => curveDistance(h, at(g, u)) <= tol);
  return cuts.filter((g, i) => {
    if (g.kind === 'curve') {
      if (exact.length && INNER_TENTHS.every(u => { const p = at(g, u); return exact.some(e => cutDistance(e, p) <= eps); })) return false;
      // (Along a longer curve cut, end to end — a face's edge in the plane, copied whole as the coplanar face's boundary and
      // again up to where it leaves the other face — it is that cut again: two copies of one curve, apart by rounding
      // along it, would cross all along it, R10.B, D99.)
      const lg = lengths.get(g)!;
      // (On a plane, the same length and within rounding all along — one edge copied twice, the coplanar face's boundary
      // and that edge lying in the plane — one copy is kept, the most exact (an exact curve, then one with its own 3D curve, then
      // the earlier): the arrangement cut the two at every sample where they "crossed" and lost the cycles there.)
      return !curves.some(h => h !== g && ((lengths.get(h)! > lg + eps && AT_QUARTERS.every(u => curveDistance(h, at(g, u)) <= eps))
        || (planar && Math.abs(lengths.get(h)! - lg) <= eps && (rank(h) > rank(g) || (rank(h) === rank(g) && cuts.indexOf(h) < i)) && apart(g, h))));
    }
    return !cuts.slice(0, i).some(h => h.kind !== 'curve' && same(h, g));
  });
}
/** A curve cut's length along a 64-point polyline. */
function polyLength(g: CurveSegment2): number {
  let L = 0, p = segAtAny(g, 0);
  for (let i = 1; i <= 64; i++) { const q = segAtAny(g, i / 64); L += Math.hypot(q[0] - p[0], q[1] - p[1]); p = q; }
  return L;
}
/** The distance from p to a curve cut: nearest of 64 samples, refined by golden section either side. */
function curveDistance(g: CurveSegment2, p: XY): number {
  const d = (u: number) => { const q = segAtAny(g, u); return Math.hypot(q[0] - p[0], q[1] - p[1]); };
  let u0 = 0, d0 = Infinity;
  for (let i = 0; i <= 64; i++) { const x = d(i / 64); if (x < d0) { d0 = x; u0 = i / 64; } }
  let lo = Math.max(0, u0 - 1 / 64), hi = Math.min(1, u0 + 1 / 64);
  for (let it = 0; it < 60; it++) { const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618; if (d(m1) < d(m2)) hi = m2; else lo = m1; }
  return Math.min(d0, d((lo + hi) / 2));
}
/** A parametric curve that is a segment or a circular arc (to within `tol`), as one (exact domain maps, fast arrangements). */
function exactly(k: Curve3, tol: number): Curve3 {
  if (k.kind !== 'param') return k;
  const P = Array.from({ length: 17 }, (_, i) => paramAt(k, i / 16)), a = P[0], b = P[16], m = P[8];
  const ab = sub(b, a), l = len(ab);
  if (l > tol && P.every(p => len(cross(sub(p, a), ab)) / l <= tol)) return { kind: 'line', p: a, q: b };
  // The circle through its ends and middle (a closed curve through a quarter instead).
  // (Turning from the start through the middle to the end; a closed curve through its quarter to its middle — taken the
  // other way round, the turn of a whole circle came out reversed, D149.)
  const closed = len(sub(b, a)) <= tol, u = closed ? sub(P[4], a) : sub(m, a), v = closed ? sub(m, a) : sub(b, a), n = cross(u, v), nn = dot(n, n);
  if (nn <= tol * tol * tol * tol) return k;
  const c = add(a, scale(add(scale(cross(n, u), dot(v, v)), scale(cross(v, n), dot(u, u))), 1 / (2 * nn))), r = len(sub(a, c));
  if (!P.every(p => Math.abs(len(sub(p, c)) - r) <= tol && Math.abs(dot(sub(p, c), unit(n))) <= tol)) return k;
  // CCW about the normal from the start through the curve.
  const N = unit(n), U = unit(sub(a, c)), V = cross(N, U), ang = (p: P3) => { const d = sub(p, c); return Math.atan2(dot(d, V), dot(d, U)); };
  let sweep = ((ang(b) % TWO_PI) + TWO_PI) % TWO_PI; const mid = ((ang(P[8]) % TWO_PI) + TWO_PI) % TWO_PI;
  if (sweep <= tol / r || mid > sweep) sweep = len(sub(b, a)) <= tol ? TWO_PI : sweep;
  if (mid > sweep) return k;
  const arc: Curve3 = { kind: 'arc', c, n: N, r, u: U, sweep };
  // Its ends where the curve's are (a curve closing on itself only through its whole turn).
  if (len(sub(arcAt(arc, sweep), b)) > tol || len(sub(arcAt(arc, sweep / 2), paramAt(k, 0.5))) > tol) return k;
  return arc;
}
/**
 * The distance from x to a face's surface, for a comparison with `limit`: when x is farther than `limit`
 * from a NURBS patch's control-point box (which holds the patch), that box distance is returned instead
 * (a lower bound, also past the limit) without inverting the point.
 */
function offSurface(g: { surf: Surf }, x: P3, limit: number): number {
  const s = g.surf;
  if (s.kind === 'plane') return Math.abs(dot(s.n, sub(x, s.o)));
  if (s.kind === 'nurbs') {
    const dx = Math.max(s.hullMin[0] - x[0], 0, x[0] - s.hullMax[0]), dy = Math.max(s.hullMin[1] - x[1], 0, x[1] - s.hullMax[1]), dz = Math.max(s.hullMin[2] - x[2], 0, x[2] - s.hullMax[2]), out = Math.hypot(dx, dy, dz);
    if (out > limit) return out;
    return len(sub(to3(g, to2(g, x)), x));
  }
  const d = sub(x, s.c); return Math.abs(len(sub(d, scale(s.a, dot(d, s.a)))) - s.r);
}

// ---- classification --------------------------------------------------------------------------------
type Where = 'in' | 'out' | 'same' | 'opposite';
function buildFaceBvh(faces: readonly GFace[]): Bvh3 {
  return Bvh3.fromItems(faces, f => f);
}
/**
 * Whether a result's boundary touches itself at x (normal n of a surface there): the points a step either side along n
 * both outside it, or both inside one body of it.
 */
function selfTouch(result: Brep, x: P3, n: P3, tols: BooleanTolerances): boolean {
  const tol = tols.baseTol, faces = facesOf(result, 0, tol), body = new Map(result.shells.map(s => [s.id, s.body])), step = tols.broadPhasePadTol;
  // An input touch point eliminated by the Boolean (strictly inside or strictly outside the result,
  // e.g. a hollow pipe inner bore engulfed by a solid sweep in union, or a tangent rim removed by
  // difference) is not on the result's boundary and cannot be a boundary self-touch (#3878).
  const touchTol = tols.marchEndSnapTol;
  const onResultBoundary = faces.some(f => {
    if (x[0] < f.min[0] - touchTol || x[0] > f.max[0] + touchTol
      || x[1] < f.min[1] - touchTol || x[1] > f.max[1] + touchTol
      || x[2] < f.min[2] - touchTol || x[2] > f.max[2] + touchTol) return false;
    if (offSurface(f, x, touchTol) > touchTol) return false;
    return locateInRegion(to2(f, x), f.region, touchTol) !== 'out';
  });
  if (!onResultBoundary) return false;
  const of = result.faces.map(f => body.get(f.shell)), bodies = [...new Set(of)];
  const bodyEntries = bodies.map(bd => { const fs = faces.filter((_, k) => of[k] === bd); return { bd, fs, bvh: buildFaceBvh(fs) }; });
  const touchAt = (x: P3, shifted = false): boolean | null => {
    let boundaryProbe: DegenerateRays | undefined;
    const sideIn = (p: P3) => bodyEntries.filter(e => {
      try { return classify(p, null, e.fs, tols, e.bvh) === 'in'; }
      catch (error) {
        if (!(error instanceof DegenerateRays) || bodies.length !== 2 || boundaryProbe) throw error;
        // At a clipped tangent tip the normal probe may lie inside one planar face
        // (20261024:27). Its body owns the boundary. Require clearance from every
        // other support and a strict interior witness in the other body opposite it.
        const near = e.fs.filter(f => offSurface(f, p, tols.curveSnapTol) <= tols.curveSnapTol);
        if (near.length !== 1 || near[0].surf.kind !== 'plane'
          || locateInRegion(to2(near[0], p), near[0].region, tols.curveSnapTol) !== 'in') throw error;
        boundaryProbe = error;
        return true;
      }
    }).map(e => e.bd);
    const a = sideIn(add(x, scale(n, step))), b = sideIn(sub(x, scale(n, step)));
    if (boundaryProbe && !(a.length === 1 && b.length === 1 && a[0] !== b[0])) throw boundaryProbe;
    // (A shifted point with nothing either side may have left the boundary: it decides nothing.)
    if (shifted && !a.length && !b.length) return null;
    return (!a.length && !b.length) || a.some(bd => b.includes(bd));
  };
  try { return touchAt(x) === true; }
  catch (error) {
    if (!(error instanceof DegenerateRays)) throw error;
    // (A touch on another face's edge — a tangent graze within tolerance crossing a rim, #30866 — sends a probe along
    // that face's wall, on its boundary, where every ray is degenerate. The touch runs on along the surface: it is
    // judged a quarter step along it instead, by the first of four directions there whose probes are clear and find a
    // body on at least one side.)
    const e1 = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), e2 = cross(n, e1);
    for (const d of [e1, scale(e1, -1), e2, scale(e2, -1)]) {
      try { const got = touchAt(add(x, scale(d, step / 4)), true); if (got !== null) return got; }
      catch (retry) { if (!(retry instanceof DegenerateRays)) throw retry; }
    }
    throw error;
  }
}
/** Mesh edges (by position) not used exactly twice within one body's triangles, at 8 segments a quarter: how many. */
function openByBody(brep: Brep): number {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 }), P = mesh.positions, shellBody = new Map(brep.shells.map(s => [s.id, s.body])), faceBody = new Map(brep.faces.map(f => [f.id, shellBody.get(f.shell)])), uses = new Map<string, number>();
  for (const f of mesh.faces) for (let t = f.indexOffset; t < f.indexOffset + f.indexCount; t += 3) for (let k = 0; k < 3; k++) {
    const i = mesh.indices[t + k], j = mesh.indices[t + (k + 1) % 3], a = `${P[3 * i]},${P[3 * i + 1]},${P[3 * i + 2]}`, b = `${P[3 * j]},${P[3 * j + 1]},${P[3 * j + 2]}`, key = `${faceBody.get(f.faceId)}|${a < b ? a + '|' + b : b + '|' + a}`;
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  let open = 0; for (const u of uses.values()) if (u !== 2) open++;
  return open;
}
/** A piece's class at points of a 6 × 6 grid over its domain box that lie in it: the first in or out, or null. */
function clearWhere(f: GFace, region: CurveRegion2, faces: readonly GFace[], tols: BooleanTolerances, bvh: Bvh3): Where | null {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const ring of [region.outer, ...region.holes]) for (const g of ring) for (let i = 0; i <= 8; i++) { const q = segAtAny(g, i / 8); u0 = Math.min(u0, q[0]); u1 = Math.max(u1, q[0]); v0 = Math.min(v0, q[1]); v1 = Math.max(v1, q[1]); }
  for (let i = 1; i <= 6; i++) for (let j = 1; j <= 6; j++) {
    const q: XY = [u0 + (u1 - u0) * (i - 0.5) / 6, v0 + (v1 - v0) * (j - 0.5) / 6];
    if (locateInRegion(q, region, tols.curveSnapTol) !== 'in') continue;
    const x = to3(f, q);
    let w: Where;
    try { w = classify(x, normalOut(f, x), faces, tols, bvh); }
    catch (e) { if (e instanceof DegenerateRays) continue; throw e; }
    if (w === 'in' || w === 'out') return w;
  }
  return null;
}
/** Whether a domain point lies outside a region's box by more than `pad`. */
const outsideRegionBox = (region: CurveRegion2, q: XY, pad: number) => { const b = regionBox(region); return q[0] < b[0] - pad || q[0] > b[2] + pad || q[1] < b[1] - pad || q[1] > b[3] + pad; };
const RAYS: P3[] = [[0.5377, 0.3138, 0.7832], [-0.2961, 0.8573, 0.4213], [0.6993, -0.5126, 0.4982], [-0.4436, -0.3714, 0.8155], [0.1172, 0.9563, -0.2677], [0.8811, 0.2219, -0.4175]].map(v => unit(v as P3));
const classifyHits: number[] = [];
function classify(x: P3, normal: P3 | null, faces: readonly GFace[], tols: BooleanTolerances, bvh?: Bvh3): Where {
  const index = bvh ?? buildFaceBvh(faces);
  const { curveSnapTol, vertexMergeTol } = tols;
  if (normal) {
    classifyHits.length = 0;
    index.queryPoint(x[0], x[1], x[2], curveSnapTol, classifyHits);
    if (classifyHits.length > 1) classifyHits.sort((a, b) => a - b);
    for (let hi = 0; hi < classifyHits.length; hi++) {
      const g = faces[classifyHits[hi]];
      if (g.surf.kind === 'nurbs') void g.region;
      const dist = offSurface(g, x, curveSnapTol);
      if (dist > curveSnapTol || locateInRegion(to2(g, x), g.region, curveSnapTol) === 'out') continue;
      return dot(normal, normalOut(g, x)) > 0 ? 'same' : 'opposite';
    }
  }
  // (Two rays that agree decide; where they disagree — a ray passing a hair beside a patch it nearly touches, a tool
  // tangent to a cone along a circle, its grid's triangles missing the graze — the majority of all of them, R10.B, D99.)
  const votes: Where[] = [];
  for (const dir of RAYS) {
    let count = 0, bad = false;
    classifyHits.length = 0;
    index.queryRay(x[0], x[1], x[2], dir[0], dir[1], dir[2], vertexMergeTol, classifyHits);
    for (let hi = 0; hi < classifyHits.length; hi++) {
      const g = faces[classifyHits[hi]];
      const s = g.surf, hits: number[] = [];
      if (s.kind === 'plane') {
        const den = dot(s.n, dir); if (Math.abs(den) < 1e-9) { if (Math.abs(dot(s.n, sub(x, s.o))) <= curveSnapTol && locateInRegion(to2(g, x), g.region, curveSnapTol) !== 'out') bad = true; continue; }
        hits.push(dot(s.n, sub(s.o, x)) / den);
      } else if (s.kind === 'nurbs') {
        const r = rayHits(s, g.region, x, dir, tols); if (r === null) { bad = true; break; } appendAll(hits, r);
      } else {
        const w = sub(x, s.c), wp = sub(w, scale(s.a, dot(w, s.a))), dp = sub(dir, scale(s.a, dot(dir, s.a)));
        const A = dot(dp, dp), B = 2 * dot(wp, dp), C = dot(wp, wp) - s.r * s.r;
        if (A < 1e-12) { if (Math.abs(C) <= curveSnapTol * s.r) bad = true; continue; }
        const disc = B * B - 4 * A * C; if (disc < 0) continue;
        if (disc < 1e-12 * B * B + 1e-18) { bad = true; continue; }
        hits.push((-B - Math.sqrt(disc)) / (2 * A), (-B + Math.sqrt(disc)) / (2 * A));
      }
      for (const t of hits) {
        if (t < -curveSnapTol) continue;
        // (A hit outside the face's region box, by more than vertexMergeTol, is out of the region as locateInRegion reads it.)
        const q = to2(g, add(x, scale(dir, t))), where = outsideRegionBox(g.region, q, vertexMergeTol) ? 'out' : locateInRegion(q, g.region, curveSnapTol);
        // A hit at the origin only matters inside the face (outside it, the ray just starts on its plane).
        if (t <= curveSnapTol) { if (where !== 'out') bad = true; continue; }
        if (where === 'boundary') bad = true; else if (where === 'in') count++;
      }
      if (bad) break;
    }
    if (bad) continue;
    votes.push(count % 2 ? 'in' : 'out');
    if (votes.length === 2 && votes[0] === votes[1]) return votes[0];
  }
  if (votes.length) { const ins = votes.filter(w => w === 'in').length; return 2 * ins > votes.length ? 'in' : 2 * ins < votes.length ? 'out' : votes[0]; }
  throw new DegenerateRays();
}

const _abD1 = new Float64Array(9);
const _abP0 = new Float64Array(3);
const _abP1 = new Float64Array(3);
const _abP2 = new Float64Array(3);
// 6x6 macro-cell AABBs (each covering 4x4 grid quads of the 24x24 NURBS grid, padded by 12% of cell span for the
// u,v in [-0.1, 1.1] Möller–Trumbore triangle tolerance), cached lazily per grid array.
const gridMacroBoxes = new WeakMap<object, Float64Array>();
function macroBoxesOf(grid: readonly { readonly x: P3 }[]): Float64Array {
  let boxes = gridMacroBoxes.get(grid);
  if (boxes) return boxes;
  boxes = new Float64Array(36 * 6);
  for (let bi = 0; bi < 6; bi++) {
    const i0 = bi * 4, i1 = i0 + 4;
    for (let bj = 0; bj < 6; bj++) {
      const j0 = bj * 4, j1 = j0 + 4;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = i0; i <= i1; i++) {
        const row = i * 25;
        for (let j = j0; j <= j1; j++) {
          const p = grid[row + j].x;
          if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
          if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
          if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
        }
      }
      const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
      const pad = 0.12 * span + 1e-9;
      const o = (bi * 6 + bj) * 6;
      boxes[o] = minX - pad; boxes[o + 1] = minY - pad; boxes[o + 2] = minZ - pad;
      boxes[o + 3] = maxX + pad; boxes[o + 4] = maxY + pad; boxes[o + 5] = maxZ + pad;
    }
  }
  gridMacroBoxes.set(grid, boxes);
  return boxes;
}

/**
 * Ray parameters where x + t·dir meets a NURBS patch: candidate triangles of its grid, each refined by
 * Newton on (u, v, t). Null when a hit grazes the surface (degenerate ray).
 */
function rayHits(s: Nurbs, region: CurveRegion2, x: P3, dir: P3, tols: BooleanTolerances): number[] | null {
  const { curveSnapTol, vertexMergeTol, solveTol } = tols;
  // (The patch lies in its control points' box: a ray that misses the box, widened, meets nothing.)
  if (rayMissesBox(s.hullMin, s.hullMax, x, dir, curveSnapTol)) return [];
  const solveTolerance = solveTol;
  const atExcludedPole = (p0: number, p1: number, p2: number, f0: number, f1: number, f2: number, u: number, v: number) => {
    if (!s.poles.length || !(Math.hypot(f0, f1, f2) < solveTolerance)) return false;
    const bounds = regionBox(region);
    for (let pi = 0; pi < s.poles.length; pi++) {
      const pole = s.poles[pi];
      // The varying coordinate is undefined at a pole. Its fixed coordinate must exclude the whole collapsed side.
      const axis = pole.along === 0 ? 1 : 0;
      const fixed = axis === 1 ? v * s.kv : u * s.ku;
      if ((pole.at < bounds[axis] - vertexMergeTol || pole.at > bounds[axis + 2] + vertexMergeTol)
        && Math.abs(fixed - pole.at) <= solveTolerance
        && Math.hypot(p0 - pole.point[0], p1 - pole.point[1], p2 - pole.point[2]) <= solveTolerance) return true;
    }
    return false;
  };
  const atSkippedPole = (p0: number, p1: number, p2: number) => {
    if (!s.poles.length) return false;
    for (let pi = 0; pi < s.poles.length; pi++) {
      const pole = s.poles[pi];
      if (Math.hypot(p0 - pole.point[0], p1 - pole.point[1], p2 - pole.point[2]) > solveTolerance) continue;
      // If the ray misses this pole (or only approaches it strictly behind the origin), the vanishing Jacobian
      // is a collapsed-pole chart artifact from clamping a neighbouring pole triangle, not a forward graze.
      const rx = pole.point[0] - x0, ry = pole.point[1] - x1, rz = pole.point[2] - x2;
      const tPole = rx * dx + ry * dy + rz * dz;
      const px = rx - tPole * dx, py = ry - tPole * dy, pz = rz - tPole * dz;
      if (tPole < -curveSnapTol || px * px + py * py + pz * pz > curveSnapTol * curveSnapTol) return true;
    }
    return false;
  };
  const grid = s.grid, boxes = macroBoxesOf(grid), out: number[] = [];
  const x0 = x[0], x1 = x[1], x2 = x[2];
  const dx = dir[0], dy = dir[1], dz = dir[2];
  const hasDx = Math.abs(dx) >= 1e-300, hasDy = Math.abs(dy) >= 1e-300, hasDz = Math.abs(dz) >= 1e-300;
  const invDx = hasDx ? 1 / dx : 0, invDy = hasDy ? 1 / dy : 0, invDz = hasDz ? 1 / dz : 0;
  const uMin = s.U[0], uMax = s.U[1], vMin = s.V[0], vMax = s.V[1];
  const dU = 1e-7 * (uMax - uMin), dV = 1e-7 * (vMax - vMin);
  const evInto = s.evInto;
  let d1Into: Nurbs['d1Into'] | null = null;

  const refineTri = (
    a: { readonly p: readonly [number, number]; readonly x: P3 },
    b: { readonly p: readonly [number, number]; readonly x: P3 },
    c: { readonly p: readonly [number, number]; readonly x: P3 },
  ): boolean => {
    const ax = a.x[0], ay = a.x[1], az = a.x[2];
    const e1x = b.x[0] - ax, e1y = b.x[1] - ay, e1z = b.x[2] - az;
    const e2x = c.x[0] - ax, e2y = c.x[1] - ay, e2z = c.x[2] - az;
    const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
    const detA = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(detA) < 1e-300) return true;
    const invA = 1 / detA;
    const q0x = x0 - ax, q0y = x1 - ay, q0z = x2 - az;
    const u = invA * (q0x * hx + q0y * hy + q0z * hz);
    if (u < -0.1) return true;
    const q1x = q0y * e1z - q0z * e1y, q1y = q0z * e1x - q0x * e1z, q1z = q0x * e1y - q0y * e1x;
    const v = invA * (dx * q1x + dy * q1y + dz * q1z);
    if (v < -0.1 || u + v > 1.1) return true;

    let pu = a.p[0] + (b.p[0] - a.p[0]) * u + (c.p[0] - a.p[0]) * v;
    let pv = a.p[1] + (b.p[1] - a.p[1]) * u + (c.p[1] - a.p[1]) * v;
    let t = invA * (e2x * q1x + e2y * q1y + e2z * q1z);
    pu = Math.min(uMax, Math.max(uMin, pu));
    pv = Math.min(vMax, Math.max(vMin, pv));
    let ok = false;
    if (d1Into === null) d1Into = s.d1Into;
    for (let it = 0; it < 30; it++) {
      let p0: number, p1: number, p2: number;
      let su0: number, su1: number, su2: number, sv0: number, sv1: number, sv2: number;
      if (d1Into && d1Into(pu, pv, _abD1)) {
        p0 = _abD1[0]; p1 = _abD1[1]; p2 = _abD1[2];
        su0 = _abD1[3]; su1 = _abD1[4]; su2 = _abD1[5];
        sv0 = _abD1[6]; sv1 = _abD1[7]; sv2 = _abD1[8];
      } else {
        const ia = pu + dU <= uMax ? pu + dU : pu - dU;
        const ib = pv + dV <= vMax ? pv + dV : pv - dV;
        const invDu = 1 / (ia - pu), invDv = 1 / (ib - pv);
        if (evInto) {
          evInto(ia, pv, _abP1); evInto(pu, pv, _abP0); evInto(pu, ib, _abP2);
          p0 = _abP0[0]; p1 = _abP0[1]; p2 = _abP0[2];
          su0 = (_abP1[0] - p0) * invDu; su1 = (_abP1[1] - p1) * invDu; su2 = (_abP1[2] - p2) * invDu;
          sv0 = (_abP2[0] - p0) * invDv; sv1 = (_abP2[1] - p1) * invDv; sv2 = (_abP2[2] - p2) * invDv;
        } else {
          const P = s.ev(pu, pv), Pu = s.ev(ia, pv), Pv = s.ev(pu, ib);
          p0 = P[0]; p1 = P[1]; p2 = P[2];
          su0 = (Pu[0] - p0) * invDu; su1 = (Pu[1] - p1) * invDu; su2 = (Pu[2] - p2) * invDu;
          sv0 = (Pv[0] - p0) * invDv; sv1 = (Pv[1] - p1) * invDv; sv2 = (Pv[2] - p2) * invDv;
        }
      }
      const f0 = p0 - (x0 + dx * t), f1 = p1 - (x1 + dy * t), f2 = p2 - (x2 + dz * t);
      const m02 = -dx, m12 = -dy, m22 = -dz;
      const c00 = sv1 * m22 - m12 * sv2;
      const c10 = m02 * sv2 - sv0 * m22;
      const c20 = sv0 * m12 - m02 * sv1;
      const det = su0 * c00 + su1 * c10 + su2 * c20;
      if (det === 0 || Math.abs(det) < 1e-12 * Math.hypot(su0, su1, su2) * Math.hypot(sv0, sv1, sv2)) {
        if (atExcludedPole(p0, p1, p2, f0, f1, f2, pu, pv) || atSkippedPole(p0, p1, p2)) break;
        return false; // grazing
      }
      const invDet = 1 / det;
      const c01 = m12 * su2 - su1 * m22;
      const c11 = su0 * m22 - m02 * su2;
      const c21 = m02 * su1 - su0 * m12;
      const c02 = su1 * sv2 - sv1 * su2;
      const c12 = sv0 * su2 - su0 * sv2;
      const c22 = su0 * sv1 - sv0 * su1;
      const du = (c00 * f0 + c10 * f1 + c20 * f2) * invDet;
      const dv = (c01 * f0 + c11 * f1 + c21 * f2) * invDet;
      const dt = (c02 * f0 + c12 * f1 + c22 * f2) * invDet;
      if (!Number.isFinite(du) || !Number.isFinite(dv) || !Number.isFinite(dt)) {
        if (atExcludedPole(p0, p1, p2, f0, f1, f2, pu, pv) || atSkippedPole(p0, p1, p2)) break;
        return false;
      }
      pu = Math.min(uMax, Math.max(uMin, pu - du));
      pv = Math.min(vMax, Math.max(vMin, pv - dv));
      t -= dt;
      if (Math.hypot(f0, f1, f2) < solveTolerance) { ok = true; break; }
    }
    if (!ok || pu < uMin - 1e-9 || pu > uMax + 1e-9 || pv < vMin - 1e-9 || pv > vMax + 1e-9) return true;
    for (let k = 0; k < out.length; k++) if (Math.abs(out[k] - t) <= curveSnapTol) return true;
    out.push(t);
    return true;
  };

  for (let bi = 0; bi < 6; bi++) {
    for (let bj = 0; bj < 6; bj++) {
      const bo = (bi * 6 + bj) * 6;
      // Full-line AABB rejection against the padded 4x4 macro-cell box (preserves negative-t grazing behavior).
      let near = -Infinity, far = Infinity;
      if (hasDx) {
        let t0 = (boxes[bo] - x0) * invDx, t1 = (boxes[bo + 3] - x0) * invDx;
        if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
        if (t0 > near) near = t0; if (t1 < far) far = t1;
        if (near > far) continue;
      } else if (x0 < boxes[bo] || x0 > boxes[bo + 3]) continue;
      if (hasDy) {
        let t0 = (boxes[bo + 1] - x1) * invDy, t1 = (boxes[bo + 4] - x1) * invDy;
        if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
        if (t0 > near) near = t0; if (t1 < far) far = t1;
        if (near > far) continue;
      } else if (x1 < boxes[bo + 1] || x1 > boxes[bo + 4]) continue;
      if (hasDz) {
        let t0 = (boxes[bo + 2] - x2) * invDz, t1 = (boxes[bo + 5] - x2) * invDz;
        if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
        if (t0 > near) near = t0; if (t1 < far) far = t1;
        if (near > far) continue;
      } else if (x2 < boxes[bo + 2] || x2 > boxes[bo + 5]) continue;

      const iEnd = bi * 4 + 4, jEnd = bj * 4 + 4;
      for (let i = bi * 4; i < iEnd; i++) {
        const row0 = i * 25, row1 = row0 + 25;
        for (let j = bj * 4; j < jEnd; j++) {
          const g00 = grid[row0 + j], g10 = grid[row1 + j], g11 = grid[row1 + j + 1], g01 = grid[row0 + j + 1];
          if (!refineTri(g00, g10, g11)) return null;
          if (!refineTri(g00, g11, g01)) return null;
        }
      }
    }
  }
  return out;
}

/** Whether the half-line x + t·dir (t ≥ −pad) misses the box [lo − pad, hi + pad]. */
function rayMissesBox(lo: P3, hi: P3, x: P3, dir: P3, pad: number): boolean {
  let near = -pad, far = Infinity;
  for (let k = 0; k < 3; k++) {
    const a = lo[k] - pad, b = hi[k] + pad;
    if (Math.abs(dir[k]) < 1e-300) { if (x[k] < a || x[k] > b) return true; continue; }
    let t0 = (a - x[k]) / dir[k], t1 = (b - x[k]) / dir[k]; if (t0 > t1) { const t = t0; t0 = t1; t1 = t; }
    if (t0 > near) near = t0; if (t1 < far) far = t1;
    if (near > far) return true;
  }
  return false;
}

// ---- the Boolean -------------------------------------------------------------------------------------
export interface Piece { face: GFace; region: CurveRegion2; out: 1 | -1; key: P3 }
type BooleanFaceSource = BooleanStrategyFaceSource;
/** Exhaustive possible sources, not an exact area attribution after coplanar/cylindrical merging. */
interface BooleanFaceSourceSet { readonly sources: readonly BooleanFaceSource[]; readonly complete: boolean }
interface BooleanEdgeSourceOwner { readonly operand: 0 | 1; readonly edgeId: string }
/** The selected native carrier, in the returned edge's direction. This is not a coefficient-equality certificate:
 * pieceOf normalizes knots and replaces its end poles with stitched vertices. Consumers must verify that change. */
interface BooleanEdgeSource {
  readonly curve: Curve;
  readonly t0: number;
  readonly t1: number;
  readonly owners: readonly BooleanEdgeSourceOwner[];
}
interface BooleanFaceSourceReceipt {
  readonly faceSources: ReadonlyMap<string, BooleanFaceSourceSet>;
  readonly complete: boolean;
  /** Partial: absent for fitted/reconstructed edges or a shortcut with no selected-carrier receipt. */
  readonly edgeSources?: ReadonlyMap<string, BooleanEdgeSource>;
}
interface BooleanFaceSourceTrace {
  readonly inputs: WeakMap<GFace, BooleanFaceSourceSet>;
  readonly pieces: WeakMap<Piece, BooleanFaceSourceSet>;
  readonly results: WeakMap<Brep, BooleanFaceSourceReceipt>;
  readonly unknown: BooleanFaceSourceSet;
  /** Built only for an explicitly traced request. Curve identity, never a curve id or endpoint match. */
  readonly edgeOwners?: WeakMap<Curve, readonly BooleanEdgeSourceOwner[]>;
}
interface SourceShell { readonly members: readonly number[] }
interface SourceBody { readonly outer: SourceShell; readonly cavities: readonly SourceShell[] }
function faceSourceTrace(a: Brep, b: Brep, withEdges = false): BooleanFaceSourceTrace {
  const all: BooleanFaceSource[] = [];
  for (const face of a.faces) all.push({ operand: 0, faceId: face.id });
  for (const face of b.faces) all.push({ operand: 1, faceId: face.id });
  const trace: BooleanFaceSourceTrace = { inputs: new WeakMap(), pieces: new WeakMap(), results: new WeakMap(), unknown: { sources: all, complete: false } };
  if (!withEdges) return trace;
  const edgeOwners = new WeakMap<Curve, BooleanEdgeSourceOwner[]>();
  for (const [operand, brep] of [[0, a], [1, b]] as const) for (const edge of brep.edges) {
    const owners = edgeOwners.get(edge.curve), owner = { operand, edgeId: edge.id };
    if (owners) owners.push(owner); else edgeOwners.set(edge.curve, [owner]);
  }
  return { ...trace, edgeOwners };
}
function registerFaceSources(faces: readonly GFace[], trace: BooleanFaceSourceTrace): void {
  for (const face of faces) trace.inputs.set(face, { sources: [{ operand: face.solid, faceId: face.id }], complete: true });
}
function sourcesOfPiece(piece: Piece, trace: BooleanFaceSourceTrace): BooleanFaceSourceSet {
  // Every new Piece must inherit a receipt explicitly; shared GFace identity alone does not prove provenance.
  return trace.pieces.get(piece) ?? trace.unknown;
}
function sourcesOfCluster(group: readonly Piece[], cluster: readonly number[], trace: BooleanFaceSourceTrace): BooleanFaceSourceSet {
  const sources: BooleanFaceSource[] = [], a = new Set<string>(), b = new Set<string>();
  let complete = true;
  for (const index of cluster) {
    const set = sourcesOfPiece(group[index], trace);
    if (!set.complete) complete = false;
    for (const source of set.sources) {
      const seen = source.operand === 0 ? a : b;
      if (seen.has(source.faceId)) continue;
      seen.add(source.faceId); sources.push(source);
    }
  }
  return { sources, complete };
}
function recordFaceSources(result: Brep, pieces: readonly Piece[], bodies: readonly SourceBody[], id: string, trace: BooleanFaceSourceTrace, edgeSources?: ReadonlyMap<string, BooleanEdgeSource>): void {
  const faceSources = new Map<string, BooleanFaceSourceSet>();
  let at = 0, complete = true;
  // Check the body/shell/face ids supplied to buildBrep as well as its visitation order.
  for (let body = 0; body < bodies.length; body++) {
    const group = bodies[body];
    for (let shell = 0; shell <= group.cavities.length; shell++) {
      const own = shell === 0 ? group.outer : group.cavities[shell - 1];
      for (const member of own.members) {
        const face = result.faces[at++], expected = `${id}_body${body}/s${shell}/f${member}`;
        const sources = face?.id === expected ? sourcesOfPiece(pieces[member], trace) : trace.unknown;
        if (!face || !sources.complete) complete = false;
        if (face) faceSources.set(face.id, sources);
      }
    }
  }
  if (at !== result.faces.length || faceSources.size !== result.faces.length) complete = false;
  for (const face of result.faces) if (!faceSources.has(face.id)) faceSources.set(face.id, trace.unknown);
  trace.results.set(result, { faceSources, complete, ...(edgeSources ? { edgeSources } : {}) });
}
/** A post-stitch binding may change pcurves, but cannot transfer a carrier receipt to changed edge coefficients. */
function unchangedEdgeSources(stitched: Brep, result: Brep, sources: ReadonlyMap<string, BooleanEdgeSource>): ReadonlyMap<string, BooleanEdgeSource> {
  const before = new Map(stitched.edges.map(edge => [edge.id, edge.curve])), kept = new Map<string, BooleanEdgeSource>();
  for (const edge of result.edges) {
    const source = sources.get(edge.id), curve = before.get(edge.id), next = edge.curve;
    if (!source || !curve || curve.degree !== next.degree || curve.knots.length !== next.knots.length
      || curve.weights.length !== next.weights.length || curve.controlPoints.length !== next.controlPoints.length) continue;
    if (curve.knots.every((value, i) => Object.is(value, next.knots[i]))
      && curve.weights.every((value, i) => Object.is(value, next.weights[i]))
      && curve.controlPoints.every((point, i) => point.every((value, j) => Object.is(value, next.controlPoints[i][j])))) kept.set(edge.id, source);
  }
  return kept;
}
/** Whether far faces kept whole are frozen in the stitch (D283). A switch for the differential test against the full
 * rebuild (test/incremental-stitch-differential.test.mjs) only; not exported from the package. */
export const stitchFreezing = { on: true };
/** A B-rep's faces by id (made once a B-rep). */
const faceMaps = new WeakMap<Brep, Map<string, Brep['faces'][number]>>();
function faceById(b: Brep): Map<string, Brep['faces'][number]> { let m = faceMaps.get(b); if (!m) { m = new Map(b.faces.map(f => [f.id, f])); faceMaps.set(b, m); } return m; }
/** The box of a set of faces. */
function facesBox(F: readonly GFace[]): { min: P3; max: P3 } {
  const min: P3 = [Infinity, Infinity, Infinity], max: P3 = [-Infinity, -Infinity, -Infinity];
  for (const f of F) for (let k = 0; k < 3; k++) { if (f.min[k] < min[k]) min[k] = f.min[k]; if (f.max[k] > max[k]) max[k] = f.max[k]; }
  return { min, max };
}
/** Whether two boxes lie more than `gap` apart along some axis. */
const boxesApart = (a: { min: P3; max: P3 }, b: { min: P3; max: P3 }, gap: number) => a.max[0] + gap < b.min[0] || b.max[0] + gap < a.min[0] || a.max[1] + gap < b.min[1] || b.max[1] + gap < a.min[1] || a.max[2] + gap < b.min[2] || b.max[2] + gap < a.min[2];
/** A far piece whose region and interior key are both read lazily (untouched frozen faces avoid building 2D curves). */
function lazyFarPiece(face: GFace, meta?: FrozenFaceMeta): Piece & { where: Where } {
  let key: P3 | null = meta?.key ?? null;
  const p = { face, out: 1 as const, where: 'out' as Where } as Piece & { where: Where };
  Object.defineProperty(p, 'region', { get: () => face.region, enumerable: true });
  Object.defineProperty(p, 'key', {
    get: () => {
      if (key === null) {
        key = to3(face, regionInteriorPoint(face.region) ?? [0, 0]);
        if (meta && meta.key === undefined) meta.key = key;
      }
      return key;
    },
    enumerable: true,
  });
  return p;
}
/** A kept far piece preserving lazy region and key getters without eagerly materializing them. */
function lazyKeptPiece(p: Piece & { where: Where }): Piece {
  const q = { face: p.face, out: 1 as const } as Piece;
  Object.defineProperty(q, 'region', { get: () => p.region, enumerable: true });
  Object.defineProperty(q, 'key', { get: () => p.key, enumerable: true });
  return q;
}
/** A shell face view for BVH ray casting that keeps min/max eager and region lazy. */
function faceViewOf(p: Piece): GFace {
  const src = p.face;
  const f = { solid: src.solid, surf: src.surf, out: p.out, min: src.min, max: src.max, cuts: src.cuts, id: src.id } as GFace;
  Object.defineProperty(f, 'region', { get: () => p.region, enumerable: true });
  return f;
}

/**
 * Edges that are an exact curve's map onto a general face and lie on a circle are made that arc
 * (`exactEdges: false` keeps them fitted).
 */
/** Each Boolean's pieces and their classes (debugging and tests; unset in use). */
let booleanTrace: ((pieces: { face: string; solid: number; where: string; at: P3; area: number; cuts: number; ends: P3[][]; ring: P3[][]; raw: unknown }[]) => void) | null = null;
export function setBooleanTrace(f: typeof booleanTrace): void { booleanTrace = f; }
export type NonManifoldMode = 'refuse' | 'split' | 'keep';
export function booleanAnalytic(a: Brep, b: Brep, operation: AnalyticBooleanOperation, options: { readonly id?: string; readonly exactEdges?: boolean; /** A tighter fit for newly created parametric boundary edges only; topology tolerances stay unchanged. */ readonly edgeFitTolerance?: number; /** b's faces (ids) that meet a's faces named in `contactWith` (base names) only along their own edges lying on them (a fillet tool's contact faces and the faces it rounds, D89). */ readonly contactFaces?: readonly string[]; readonly contactWith?: readonly string[]; /** Non-manifold handling mode (#9): `'refuse'` (default, unchanged), `'split'` (separate valid solids per lump), or `'keep'` (return a `'general'` body preserving non-manifold edges/vertices and intermediates). */ readonly nonManifold?: NonManifoldMode } = {}): Brep {
  const trace = faceSourceTrace(a, b);
  const brep = analyticBoolean(a, b, operation, options, true, trace);
  const receipt = trace.results.get(brep);
  return attachBooleanLineage(brep, a, b, options.id ?? `analytic-${operation}`, operation, receipt ? pieceFaceOriginsFromTrace(a, b, receipt.faceSources) : undefined);
}

/**
 * Co-located multi-tool Boolean batching (#3382): partitions `tools` into conflict-free batches whose padded
 * 3D AABBs are pairwise disjoint, merges each disjoint batch into one multi-body tool via `mergeBreps`, and
 * executes one `booleanAnalytic` per batch instead of rebuilding & fingerprinting the growing solid per tool.
 * Automatically falls back to sequential per-tool execution if a combined batch hits a `BrepError`.
 */
export function booleanAnalyticBatch(
  target: Brep,
  tools: readonly Brep[],
  operation: 'union' | 'difference',
  options: AnalyticOptions = {},
): Brep {
  if (!tools.length) return target;
  if (tools.length === 1) return booleanAnalytic(target, tools[0], operation, options);
  const pad = 1e-3;
  const n = tools.length;
  const boxes = new Float64Array(6 * n);
  for (let i = 0; i < n; i++) {
    const eb = brepEnclosingBounds(tools[i]);
    const b = i * 6;
    boxes[b] = eb.min[0] - pad; boxes[b + 1] = eb.min[1] - pad; boxes[b + 2] = eb.min[2] - pad;
    boxes[b + 3] = eb.max[0] + pad; boxes[b + 4] = eb.max[1] + pad; boxes[b + 5] = eb.max[2] + pad;
  }
  // Greedy coloring over 3D AABB overlap graph -> minimal conflict-free disjoint tool batches.
  const batches: number[][] = [];
  for (let i = 0; i < n; i++) {
    const bi = i * 6;
    const ax0 = boxes[bi], ay0 = boxes[bi + 1], az0 = boxes[bi + 2];
    const ax1 = boxes[bi + 3], ay1 = boxes[bi + 4], az1 = boxes[bi + 5];
    let placed = false;
    for (let g = 0; g < batches.length; g++) {
      const group = batches[g];
      let overlaps = false;
      for (let j = 0; j < group.length; j++) {
        const bj = group[j] * 6;
        if (ax0 <= boxes[bj + 3] && ax1 >= boxes[bj]
          && ay0 <= boxes[bj + 4] && ay1 >= boxes[bj + 1]
          && az0 <= boxes[bj + 5] && az1 >= boxes[bj + 2]) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) { group.push(i); placed = true; break; }
    }
    if (!placed) batches.push([i]);
  }
  const baseId = options.id ?? `analytic-${operation}-batch`;
  let acc = target;
  for (let g = 0; g < batches.length; g++) {
    const group = batches[g];
    const stepId = g === batches.length - 1 ? baseId : `${baseId}_b${g}`;
    if (group.length === 1) {
      acc = booleanAnalytic(acc, tools[group[0]], operation, { ...options, id: stepId });
      continue;
    }
    try {
      const merged = mergeBreps(group.map(idx => tools[idx]), { family: 'analytic-boolean', id: `${stepId}_tools` });
      acc = booleanAnalytic(acc, merged, operation, { ...options, id: stepId });
    } catch (cause) {
      if (!(cause instanceof BrepError)) throw cause;
      for (let j = 0; j < group.length; j++) {
        acc = booleanAnalytic(acc, tools[group[j]], operation, { ...options, id: j === group.length - 1 ? stepId : `${stepId}_${j}` });
      }
    }
  }
  return acc;
}
type AnalyticOptions = { readonly id?: string; readonly exactEdges?: boolean; /** A tighter fit for newly created parametric boundary edges only; topology tolerances stay unchanged. */ readonly edgeFitTolerance?: number; /** b's faces (ids) that meet a's faces named in `contactWith` (base names) only along their own edges lying on them (a fillet tool's contact faces and the faces it rounds, D89). */ readonly contactFaces?: readonly string[]; readonly contactWith?: readonly string[]; readonly nonManifold?: NonManifoldMode };
/**
 * INTERNAL: the ordinary Boolean plus exhaustive possible input-face sources for each returned face.
 * Not exported from the package entrypoint or stored in B-rep JSON. A merged face may list extra sources from its
 * merge cluster; source presence does not prove full-face preservation. A consumer must reject incomplete receipts.
 * edgeSources is partial: it records only an input carrier actually used to build an edge, in that edge's direction.
 * Its source range is not a claim that the stitched end-pole changes preserve a native chart within tolerance.
 * Only the final returned B-rep's receipt is published, including after a rejudge or frozen-stitch retry.
 */
export function booleanAnalyticTraced(a: Brep, b: Brep, operation: AnalyticBooleanOperation, options: AnalyticOptions = {}): { readonly brep: Brep; readonly faceSources: ReadonlyMap<string, BooleanFaceSourceSet>; readonly edgeSources: ReadonlyMap<string, BooleanEdgeSource>; readonly complete: boolean } {
  const trace = faceSourceTrace(a, b, true), raw = analyticBoolean(a, b, operation, options, true, trace);
  const receipt = trace.results.get(raw);
  const opId = options.id ?? `analytic-${operation}`;
  if (receipt) {
    const brep = attachBooleanLineage(raw, a, b, opId, operation, pieceFaceOriginsFromTrace(a, b, receipt.faceSources));
    return { brep, faceSources: receipt.faceSources, edgeSources: receipt.edgeSources ?? new Map(), complete: receipt.complete };
  }
  const brep = attachBooleanLineage(raw, a, b, opId, operation);
  // A future shortcut that does not pass through stitch cannot silently claim complete provenance.
  const faceSources = new Map<string, BooleanFaceSourceSet>();
  for (const face of brep.faces) faceSources.set(face.id, trace.unknown);
  return { brep, faceSources, edgeSources: new Map(), complete: false };
}
/**
 * A closed sphere is SO(3)-invariant, so when one of its NURBS chart poles lies in the near-grazing band
 * (0 < dist(pole, cylinder) <= 2e-3 * R) of a cutting cylinder in the other operand, rotating the sphere in place
 * around its own center moves its poles onto the transverse axis e2 = cylAxis × offsetDir (maximally clear of the
 * cylinder and the Viviani tangent point) while preserving the exact sphere geometry, face IDs, and face names.
 */
const AB_X_AXIS: P3 = Object.freeze([1, 0, 0]) as P3;
const AB_Y_AXIS: P3 = Object.freeze([0, 1, 0]) as P3;

function rechartSphereAwayFromCylinderPole(candidate: Brep, other: Brep, scaleMM: number, tol: number): Brep {
  if (candidate.bodies.length !== 1 || candidate.shells.length !== 1 || !candidate.shells[0].closed || candidate.faces.length < 2 || candidate.faces.length > 4) return candidate;
  let sphC: P3 | null = null, sphR = 0, sphAxis: P3 | null = null;
  for (const f of candidate.faces) {
    if (f.surface.kind !== 'surface') return candidate;
    const rev = revolutionOf(f.surface, scaleMM + 1);
    if (!rev || rev.profile.kind !== 'arc' || Math.abs(rev.profile.c[0]) > tol) return candidate;
    const c = add(rev.c, scale(rev.a, rev.profile.c[1])), r = rev.profile.r;
    if (!sphC) { sphC = c; sphR = r; sphAxis = unit(rev.a); }
    else if (len(sub(c, sphC)) > 10 * tol || Math.abs(r - sphR) > 10 * tol) return candidate;
  }
  if (!sphC || !sphAxis || !(sphR > tol)) return candidate;
  const poles: [P3, P3] = [add(sphC, scale(sphAxis, sphR)), sub(sphC, scale(sphAxis, sphR))];
  const nearBand = 2e-3 * sphR;
  for (const oface of other.faces) {
    const g = readFaceGeometry(oface, scaleMM);
    if (g.kind !== 'cylinder') continue;
    const ca = unit(g.a);
    const proj = add(g.c, scale(ca, dot(sub(sphC, g.c), ca)));
    const off = sub(sphC, proj), d = len(off);
    if (!(d > tol)) continue;
    const minPoleDist = Math.min(
      Math.abs(len(cross(sub(poles[0], g.c), ca)) - g.r),
      Math.abs(len(cross(sub(poles[1], g.c), ca)) - g.r),
    );
    if (!(minPoleDist > 1e-10 * sphR && minPoleDist <= nearBand)) continue;
    const e1 = scale(off, 1 / d), targetAxis = unit(cross(ca, e1));
    if (Math.abs(dot(sphAxis, targetAxis)) > 0.99) continue;
    const u0 = unit(Math.abs(sphAxis[0]) < 0.9 ? cross(AB_X_AXIS, sphAxis) : cross(AB_Y_AXIS, sphAxis));
    const v0 = cross(sphAxis, u0);
    const u1 = unit(Math.abs(targetAxis[0]) < 0.9 ? cross(AB_X_AXIS, targetAxis) : cross(AB_Y_AXIS, targetAxis));
    const v1 = cross(targetAxis, u1);
    // R = [u1, v1, targetAxis] * [u0, v0, sphAxis]^T (proper orthogonal, det = +1, R * sphAxis = targetAxis).
    const m = (i: number, j: number) => u1[i] * u0[j] + v1[i] * v0[j] + targetAxis[i] * sphAxis![j];
    const matrix: [number, number, number, number, number, number, number, number, number] = [
      m(0, 0), m(0, 1), m(0, 2),
      m(1, 0), m(1, 1), m(1, 2),
      m(2, 0), m(2, 1), m(2, 2),
    ];
    const rotC: P3 = [
      matrix[0] * sphC[0] + matrix[1] * sphC[1] + matrix[2] * sphC[2],
      matrix[3] * sphC[0] + matrix[4] * sphC[1] + matrix[5] * sphC[2],
      matrix[6] * sphC[0] + matrix[7] * sphC[1] + matrix[8] * sphC[2],
    ];
    const rotated = transformBrep(candidate, { matrix, offset: sub(sphC, rotC) });
    return {
      ...rotated,
      faces: rotated.faces.map((rf, i) => ({ ...rf, id: candidate.faces[i].id, name: candidate.faces[i].name })),
    };
  }
  return candidate;
}

/**
 * Detects the smallest positive parallel-plane offset lying inside the Boolean tolerance dead-zone
 * `(minFloor, maxCeil]` between overlapping faces of `A` and `B`. When a near-coplanar offset sits
 * between `baseTol` and `vertexMergeTol`, tightening `baseTol` below `gap / 50` keeps `cutPair`,
 * `cleanCuts`, `stitch`, and `selfTouch` mutually consistent.
 */
function minParallelPlanarMicroGap(
  A: readonly GFace[],
  B: readonly GFace[],
  minFloor: number,
  maxCeil: number,
  includeGrazingVertices = false,
): number | null {
  let best = Infinity;
  for (let ia = 0; ia < A.length; ia++) {
    const fa = A[ia];
    if (fa.surf.kind !== 'plane') continue;
    const na = fa.surf.n, oa = fa.surf.o;
    for (let ib = 0; ib < B.length; ib++) {
      const fb = B[ib];
      if (fb.surf.kind !== 'plane') continue;
      if (fa.max[0] + maxCeil < fb.min[0] || fb.max[0] + maxCeil < fa.min[0]
        || fa.max[1] + maxCeil < fb.min[1] || fb.max[1] + maxCeil < fa.min[1]
        || fa.max[2] + maxCeil < fb.min[2] || fb.max[2] + maxCeil < fa.min[2]) continue;
      if (Math.abs(dot(na, fb.surf.n)) < 1 - 1e-10) continue;
      const gapAB = Math.abs(dot(na, sub(fb.surf.o, oa)));
      const gapBA = Math.abs(dot(fb.surf.n, sub(oa, fb.surf.o)));
      const gap = Math.max(gapAB, gapBA);
      if (gap > minFloor && gap <= maxCeil && gap < best) best = gap;
    }
  }
  if (!includeGrazingVertices) return best < Infinity ? best : null;
  // Detect grazing planar-face boundary vertex to planar-face micro-gaps from slight rotations (e.g. 0.05 deg, #4471).
  const checkPlanarVertsAgainstPlanes = (srcFaces: readonly GFace[], dstFaces: readonly GFace[]) => {
    for (let is = 0; is < srcFaces.length; is++) {
      const fs = srcFaces[is];
      if (fs.surf.kind !== 'plane') continue;
      const rings = regionRings(fs.region);
      for (let ri = 0; ri < rings.length; ri++) {
        const ring = rings[ri];
        for (let si = 0; si < ring.length; si++) {
          const p = to3(fs, segAtAny(ring[si], 0));
          for (let jd = 0; jd < dstFaces.length; jd++) {
            const fd = dstFaces[jd];
            if (fd.surf.kind !== 'plane') continue;
            if (p[0] < fd.min[0] - maxCeil || p[0] > fd.max[0] + maxCeil
              || p[1] < fd.min[1] - maxCeil || p[1] > fd.max[1] + maxCeil
              || p[2] < fd.min[2] - maxCeil || p[2] > fd.max[2] + maxCeil) continue;
            const gap = Math.abs(dot(fd.surf.n, sub(p, fd.surf.o)));
            if (gap > minFloor && gap <= maxCeil && gap < best) best = gap;
          }
        }
      }
    }
  };
  checkPlanarVertsAgainstPlanes(A, B);
  checkPlanarVertsAgainstPlanes(B, A);
  return best < Infinity ? best : null;
}

function analyticBoolean(a: Brep, b: Brep, operation: AnalyticBooleanOperation, options: AnalyticOptions, rejudge: boolean, trace?: BooleanFaceSourceTrace, exactDomainMap = false, baseTolOverride?: number): Brep {
  throwIfCancelled();
  // (An operation not named exactly is refused: it would otherwise fall through to another one's selection.)
  if (operation !== 'union' && operation !== 'intersection' && operation !== 'difference') throw new BrepError('INPUT', `analytic Boolean: operation must be union, intersection or difference, not ${String(operation)}`);
  const id = options.id ?? `analytic-${operation}`;
  for (const br of [a, b]) if (br.faces.some(isFacetFace)) throw new BrepError('GEOMETRY', 'analytic Boolean: faceted (mesh) faces are not supported yet', undefined, undefined, MESH_FACE_CONVERT_DIAGNOSTIC);
  let scale = 1; for (const br of [a, b]) for (const v of br.vertices) for (const x of v.point) scale = Math.max(scale, Math.abs(x));
  const tols = baseTolOverride !== undefined ? booleanTolerancesFromBase(baseTolOverride) : booleanTolerancesMM(scale), tol = tols.baseTol, span = 4 * scale + 1;
  const exactEdges = options.exactEdges !== false;
  // Qualified rebinds need the actual stitched face sources, including merged planar owners.
  // Reuse a caller's trace and carry it through the existing retry paths.
  if (needsStrategyFaceTrace({ a, b, operation, exactEdges })) trace ??= faceSourceTrace(a, b);
  if (options.edgeFitTolerance !== undefined && !(Number.isFinite(options.edgeFitTolerance) && options.edgeFitTolerance > 0)) throw new BrepError('INPUT', 'analytic Boolean: edge fit tolerance must be positive and finite');
  const edgeFit = options.edgeFitTolerance === undefined ? undefined : Math.min(tols.edgeFitTol, options.edgeFitTolerance);
  const shortcut = runPreBooleanStrategies({ a, b, operation, id, exactEdges, exactDomainMap });
  if (shortcut) {
    if (trace && shortcut.facePairs) {
      const faceSources = new Map<string, BooleanFaceSourceSet>();
      for (const [face, [first, second]] of shortcut.facePairs)
        faceSources.set(face, { complete: true, sources: [{ operand: 0, faceId: first }, { operand: 1, faceId: second }] });
      trace.results.set(shortcut.brep, { complete: true, faceSources });
    }
    return shortcut.brep;
  }
  const aWork = rechartSphereAwayFromCylinderPole(a, b, scale, tol);
  const bWork = rechartSphereAwayFromCylinderPole(b, aWork, scale, tol);
  const A = facesOf(aWork, 0, tol, exactDomainMap), B = facesOf(bWork, 1, tol, exactDomainMap);
  if (trace) { registerFaceSources(A, trace); registerFaceSources(B, trace); }
  // 1. Cuts (BVH broad-phase over A × B, sorted back into (ia, ib) order for deterministic cuts).
  const contact = new Set(options.contactFaces ?? []), rounded = new Set((options.contactWith ?? []).map(baseName));
  const finiteStrategy = prepareFiniteContactStrategy(a, b, operation, A, B, contact, rounded, tol, { curve3, offSurface, onCurve, cutPair });
  const finite = finiteStrategy?.plan;
  const touchedAt: P3[] = [], uncut = new Map<GFace, Set<GFace>>();
  const bvhA = buildFaceBvh(A), bvhB = buildFaceBvh(B);
  const candidatePairs: number[] = [], nB = B.length;
  if (A.length && nB) {
    bvhA.queryPairs(bvhB, tol, (ia, ib) => candidatePairs.push(ia * nB + ib));
    if (candidatePairs.length > 1) candidatePairs.sort((x, y) => x - y);
  }
  const pairTouching = new Uint8Array(candidatePairs.length);
  const addedByPair = new Map<number, { a: CurveSegment2[]; b: CurveSegment2[] }>();
  for (let pi = 0; pi < candidatePairs.length; pi++) {
    throwIfCancelled();
    if (candidatePairs.length >= 4 && (pi & 3) === 0) reportStageProgress('Boolean', pi, candidatePairs.length, id);
    const packed = candidatePairs[pi], ia = Math.floor(packed / nB), ib = packed - ia * nB;
    const fa = A[ia], fb = B[ib];
    if (fa.surf.kind === 'nurbs') void fa.region;
    if (fb.surf.kind === 'nurbs') void fb.region;
    const before = fa.cuts.length, beforeB = fb.cuts.length;
    const touching = contact.has(fb.id) && (!options.contactWith || rounded.has(fa.name ?? ''))
      && (finiteContactOn(fa, fb.id) || edgeOnSurface(fb, fa, tol));
    pairTouching[pi] = touching ? 1 : 0;
    cutPair(fa, fb, tol, span, touching, touchedAt);
    if (!touching && !(fa.surf.kind === 'plane' && fb.surf.kind === 'plane') && (fa.cuts.length > before || fb.cuts.length > beforeB)) {
      addedByPair.set(pi, { a: fa.cuts.slice(before), b: fb.cuts.slice(beforeB) });
    }
    if (finite?.neighbors.has(fa) && finite.blends.has(fb.id) && fa.cuts.length === before) {
      let candidates = uncut.get(fa);
      if (!candidates) uncut.set(fa, candidates = new Set<GFace>());
      candidates.add(fb);
    }
  }
  if (finiteStrategy) finiteStrategy.revisitSeams(uncut, tol, span, touchedAt);
  // A cut running along a face's own boundary (two finished edges meeting in a mitre already edged
  // there) adds nothing but slivers. (One that runs along it for most of its length and across the face for the rest —
  // a coplanar floor's line across a wall's foot, then along the floor's own edge — keeps the parts off the boundary,
  // when a point of it off the boundary is seen at 0.05 … 0.95. A cut wholly on it, as each of a coincident face's edges
  // is, is dropped without that search. L4 fuzz 20261026 #184, D258.)
  // A cut made twice (a face's edge on the other surface, and a coplanar face's boundary) is kept once,
  // the exact copy (a line or an arc) over a fitted one.
  const cleanCuts = (faces: readonly GFace[]) => {
    for (const f of faces) f.cuts = f.cuts.flatMap(g => !ON_BOUNDARY_AT.every(u => locateInRegion(segAtAny(g, u), f.region, tols.curveSnapTol) === 'boundary') ? [g]
      : PARTLY_OFF_AT.every(u => locateInRegion(segAtAny(g, u), f.region, tols.curveSnapTol) === 'boundary') ? [] : offBoundary(f, { source: 0, seg: g }, tols).map(c => c.seg));
    for (const f of faces) f.cuts = dedupeCuts(f.cuts, tol, f.surf.kind === 'plane');
  };
  cleanCuts([...A, ...B]);
  // Revisit only non-planar pairs with no surviving cut of their own when a neighbour later placed an uncovered
  // cut endpoint on both faces within marchTol (eliminates face-order misses between coarse grid samples).
  const hasCutEndNear = (f: GFace, p: P3, r: number): boolean => f.cuts.some(g =>
    len(sub(to3(f, segAtAny(g, 0)), p)) <= r || len(sub(to3(f, segAtAny(g, 1)), p)) <= r);
  const survivingSet = new WeakMap<GFace, Set<CurveSegment2>>();
  const cutsOf = (f: GFace) => {
    let s = survivingSet.get(f);
    if (!s) { s = new Set(f.cuts); survivingSet.set(f, s); }
    return s;
  };
  const seenCuts = new Int32Array(candidatePairs.length);
  for (let pi = 0; pi < candidatePairs.length; pi++) {
    const packed = candidatePairs[pi], ia = Math.floor(packed / nB), ib = packed - ia * nB;
    const added = addedByPair.get(pi);
    const fa = A[ia], fb = B[ib];
    if (added && (added.a.some(g => cutsOf(fa).has(g)) || added.b.some(g => cutsOf(fb).has(g)))) {
      seenCuts[pi] = -1;
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    let progressed = false;
    for (let pi = 0; pi < candidatePairs.length; pi++) {
      if (pairTouching[pi] || seenCuts[pi] < 0) continue;
      const packed = candidatePairs[pi], ia = Math.floor(packed / nB), ib = packed - ia * nB;
      const fa = A[ia], fb = B[ib];
      if (fa.surf.kind === 'plane' && fb.surf.kind === 'plane') continue;
      const totalCuts = fa.cuts.length + fb.cuts.length;
      if (totalCuts === 0 || totalCuts === seenCuts[pi]) continue;
      seenCuts[pi] = totalCuts;
      let needsRevisit = false;
      for (const f of [fa, fb]) {
        for (const g of f.cuts) for (const u of [0, 1] as const) {
          const p = to3(f, segAtAny(g, u));
          if (offSurface(fa, p, tols.marchTol) > tols.marchTol || offSurface(fb, p, tols.marchTol) > tols.marchTol) continue;
          if (locateInRegion(to2(fa, p), fa.region, tols.curveSnapTol) === 'out') continue;
          if (locateInRegion(to2(fb, p), fb.region, tols.curveSnapTol) === 'out') continue;
          if (!hasCutEndNear(fa, p, tols.marchTol) || !hasCutEndNear(fb, p, tols.marchTol)) { needsRevisit = true; break; }
        }
        if (needsRevisit) break;
      }
      if (!needsRevisit) continue;
      const prevA = fa.cuts.length, prevB = fb.cuts.length;
      cutPair(fa, fb, tol, span, false, touchedAt);
      const rawAddedA = fa.cuts.slice(prevA), rawAddedB = fb.cuts.slice(prevB);
      if (rawAddedA.length || rawAddedB.length) {
        cleanCuts([fa, fb]);
        survivingSet.delete(fa);
        survivingSet.delete(fb);
        if (rawAddedA.some(g => cutsOf(fa).has(g)) || rawAddedB.some(g => cutsOf(fb).has(g))) {
          seenCuts[pi] = -1;
          progressed = true;
        } else {
          seenCuts[pi] = fa.cuts.length + fb.cuts.length;
        }
      }
    }
    if (!progressed) break;
  }
  // 2–3. Pieces and their classes.
  const keep = (p: { face: GFace; where: Where }): 'keep' | 'flip' | null => {
    const fromA = p.face.solid === 0, w = p.where;
    if (operation === 'union') return w === 'out' || (w === 'same' && fromA) ? 'keep' : null;
    if (operation === 'intersection') return w === 'in' || (w === 'same' && fromA) ? 'keep' : null;
    if (fromA) return w === 'out' || w === 'opposite' ? 'keep' : null;
    return w === 'in' ? 'flip' : null;
  };
  const pieces: (Piece & { where: Where })[] = [], touches: { x: P3; n: P3 }[] = [];
  const boxA = facesBox(A), boxB = facesBox(B), far = new Set<Piece>();
  for (const f of [...A, ...B]) {
    // (Broad phase: a face with no cut whose box lies broadPhasePadTol clear of the other solid's box is outside it,
    // whole: no ray is cast, and its 2D region & point inside are materialized only if asked for.)
    if (!f.cuts.length && boxesApart(f, f.solid === 0 ? boxB : boxA, tols.broadPhasePadTol)) {
      const kFar = keep({ face: f, where: 'out' });
      if (!booleanTrace && kFar === null) continue;
      const srcFace = faceById(f.solid === 0 ? a : b).get(f.id);
      const cached = srcFace ? frozenFaceCache.get(srcFace) : undefined;
      const meta = cached && cached.tol === tol && cached.exactDomainMap === exactDomainMap ? cached : undefined;
      const deferNurbsArea = kFar === 'keep' && stitchFreezing.on && !booleanTrace && f.surf.kind === 'nurbs' && !f.surf.poles.length
        && (f.max[0] - f.min[0] > tol || f.max[1] - f.min[1] > tol || f.max[2] - f.min[2] > tol);
      if (!meta?.nonZeroArea && !deferNurbsArea) {
        if (Math.abs(regionArea(f.region)) <= tol * tol) continue;
        if (meta) meta.nonZeroArea = true;
      }
      const p = lazyFarPiece(f, meta); pieces.push(p); far.add(p);
      continue;
    }
    let regions: CurveRegion2[];
    if (!f.cuts.length) {
      regions = [f.region];
    } else if (!f.region.holes.length) {
      regions = curveFaceRegions(regionRings(f.region), f.cuts, tol);
    } else {
      // Partition inner hole loops into those touched by any cut vs completely disjoint holes.
      // Preserving untouched holes verbatim avoids re-running 2D arrangement on fine grazing-bore
      // loops far from the current cut (which can otherwise desynchronize micro-edges against frozen neighbours).
      const holePad = Math.max(tols.curveSnapTol, 1e-3);
      const segsBox = (segs: readonly CurveSegment2[]): [number, number, number, number] => {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const s of segs) {
          const steps = s.kind === 'line' ? 1 : 8;
          for (let k = 0; k <= steps; k++) {
            const p = segAtAny(s, k / steps);
            if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
            if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
          }
        }
        return [x0, y0, x1, y1];
      };
      const cutBoxes = f.cuts.map(c => segsBox([c]));
      const touchedHoles: (readonly CurveSegment2[])[] = [];
      const untouchedHoles: (readonly CurveSegment2[])[] = [];
      for (const h of f.region.holes) {
        const hb = segsBox(h);
        const overlapsCut = cutBoxes.some(cb =>
          hb[0] <= cb[2] + holePad && hb[2] >= cb[0] - holePad &&
          hb[1] <= cb[3] + holePad && hb[3] >= cb[1] - holePad,
        );
        if (overlapsCut) touchedHoles.push(h);
        else untouchedHoles.push(h);
      }
      const splitRegions = curveFaceRegions([f.region.outer, ...touchedHoles], f.cuts, tol);
      if (untouchedHoles.length) {
        regions = splitRegions.map(r => {
          const extra = untouchedHoles.filter(h => h.length > 0 && locateInRegion(segAtAny(h[0], 0.5), r, tol) === 'in');
          return extra.length ? { outer: r.outer, holes: r.holes.concat(extra) } : r;
        });
      } else {
        regions = splitRegions;
      }
    }
    for (const region of regions) {
      const p2 = regionInteriorPoint(region); if (!p2 || Math.abs(regionArea(region)) <= tol * tol) continue;
      const x = to3(f, p2), other = f.solid === 0 ? B : A, otherBvh = f.solid === 0 ? bvhB : bvhA;
      let where: Where;
      try { where = classify(x, normalOut(f, x), other, tols, otherBvh); }
      catch (e) {
        if (!(e instanceof DegenerateRays)) throw e;
        const recovered = clearWhere(f, region, other, tols, otherBvh);
        if (!recovered) throw e;
        where = recovered;
        if (rejudge) touches.push({ x, n: normalOut(f, x) });
      }
      // A narrow blend piece can fall between the sampled rays used for a fitted stock wall.
      // Only reclassify an affected tool face when its actual region witness is certified inside the original shell.
      if (where === 'out' && f.solid === 1 && finite?.clippedOwners.has(f.id)
        && f.name === finite.blendName && finite.insideStock(x)) where = 'in';
      // (A piece whose point lies on the other solid's surface where that surface only touches it — a plane tangent to
      // a cylinder along a ruling, the domain's middle on that line — is judged at other points of it, the first clear
      // one deciding; a piece on a coincident surface stays on it. L4 fuzz 56, D205. Planar pieces too: a box's face
      // the cylinder touches along a line through its middle. L4 fuzz 15, D210.)
      if (rejudge && (where === 'same' || where === 'opposite')) { const w = clearWhere(f, region, other, tols, otherBvh); if (w) { where = w; touches.push({ x, n: normalOut(f, x) }); } }
      pieces.push({ face: f, region, out: 1, key: x, where });
    }
  }
  booleanTrace?.(pieces.map(p => ({ face: p.face.name ?? p.face.id, solid: p.face.solid, where: p.where, at: p.key, area: regionArea(p.region), cuts: p.face.cuts.length, ends: p.face.cuts.map(c => [to3(p.face, segAtAny(c, 0)), to3(p.face, segAtAny(c, 1))]), ring: regionRings(p.face.region).map(r => r.map(c => to3(p.face, segAtAny(c, 0)))), raw: { region: p.face.region, cuts: p.face.cuts, tol } })));
  // 4. Keep, flip, stitch.
  const reverse = (ring: readonly CurveSegment2[]) => [...ring].reverse().map(segReverse);
  const frozen = new Map<Piece, FrozenFace>();
  const kept: Piece[] = pieces.flatMap(p => { const k = keep(p); if (!k) return [];
    // (The key and far region passed on lazily, found when first read.)
    let q: Piece;
    if (k === 'keep' && far.has(p)) {
      q = lazyKeptPiece(p);
    } else {
      q = { face: p.face, out: (k === 'flip' ? -1 : 1) as 1 | -1, region: k === 'flip' ? { outer: reverse(p.region.outer), holes: p.region.holes.map(reverse) } : p.region } as Piece;
      Object.defineProperty(q, 'key', { get: () => p.key, enumerable: true });
    }
    if (trace) trace.pieces.set(q, trace.inputs.get(p.face) ?? trace.unknown);
    // (A far face kept as it is is frozen: stitch takes its loops and edges from its input; not one through a pole,
    // and not during a tightened micro-gap retry where all edges must carry the tightened tolerance, #4587.)
    if (k === 'keep' && stitchFreezing.on && baseTolOverride === undefined && far.has(p) && !(p.face.surf.kind === 'nurbs' && p.face.surf.poles.length)) { const src = p.face.solid === 0 ? a : b, face = faceById(src).get(p.face.id); if (face) frozen.set(q, { face, brep: src }); }
    return [q]; });
  // (A tolerant input's — a fitted offset's, D110, D113 — pieces keep its tolerance: the result is tolerant as its worst.)
  const nonManifold: NonManifoldMode = options.nonManifold ?? 'refuse';
  const inputTol = baseTolOverride !== undefined ? Math.min(maxInputTolerance(a, b), tol) : maxInputTolerance(a, b);
  const tryTightenedMicroGapRetry = (includeGrazingVertices = false): Brep | null => {
    if (baseTolOverride !== undefined) return null;
    const microGap = minParallelPlanarMicroGap(A, B, 1e-11, tols.vertexMergeTol * 2, includeGrazingVertices);
    if (microGap === null) return null;
    const tightenedBaseTol = Math.max(1e-11, microGap / 50);
    if (!(tightenedBaseTol < tol)) return null;
    try {
      const retry = analyticBoolean(a, b, operation, options, rejudge, trace, exactDomainMap, tightenedBaseTol);
      if (retry.bodies.length && checkBrep(retry, { strict: true }).valid && !openByBody(retry)) return retry;
    } catch (retryFailure) {
      if (!(retryFailure instanceof BrepError)) throw retryFailure;
    }
    return null;
  };
  let stitched: Brep;
  try { stitched = stitch(mergePieces(kept, tols, trace), id, tols, exactEdges, inputTol, undefined, edgeFit, frozen, trace, nonManifold); }
  catch (failure) {
    if (failure instanceof StitchIncidenceError) {
      const microRetry = tryTightenedMicroGapRetry(true);
      if (microRetry) return microRetry;
    }
    if (operation !== 'intersection' || !(failure instanceof StitchIncidenceError) || exactDomainMap
      || !A.some(f => f.tracedGeneralPair) || !B.some(f => f.tracedGeneralPair)) throw failure;
    // A sampled inverse chart can overshoot near a singular flank. Rebuild with the original
    // surfaces and tolerance, evaluating the domain maps directly.
    try {
      const retry = analyticBoolean(a, b, operation, options, rejudge, trace, true);
      if (retry.bodies.length && checkBrep(retry, { strict: true }).valid && !openByBody(retry)) return retry;
    } catch (retryFailure) { if (!(retryFailure instanceof BrepError)) throw retryFailure; }
    throw failure;
  }
  const result = runPostBooleanStrategies({ a, b, stitched, operation, tol, exactEdges, sources: trace?.results.get(stitched) }) ?? stitched;
  if (trace && result !== stitched) {
    // Qualified rebinds preserve all stitched face IDs, including each face's source attribution.
    const sources = trace.results.get(stitched);
    if (sources) trace.results.set(result, { ...sources, ...(sources.edgeSources ? { edgeSources: unchangedEdgeSources(stitched, result, sources.edgeSources) } : {}) });
  }
  if (finiteStrategy) finiteStrategy.validateResult(result, openByBody);
  if (!touches.length) {
    const usedChord = (face: GFace) => face.surf.kind === 'cylinder' && face.surf.mappedChord;
    const curvedDifference = operation === 'difference' && A.some(f => f.sphereCylinderCut);
    const retainedChord = A.some(usedChord) || B.some(usedChord);
    if (nonManifold !== 'keep' && (curvedDifference || retainedChord || A.some(f => f.isolatedSeam))) {
      const report = checkBrep(result, { strict: true });
      const context = curvedDifference ? 'sphere/cylinder difference'
        : retainedChord ? 'result with a retained cylinder chord' : 'result after isolated sphere/cone seam checks';
      if (!report.valid) throw new BrepError('GEOMETRY', `analytic Boolean: ${context} is not a valid manifold solid: ${report.issues[0]}`, report);
    }
    if (nonManifold === 'keep') return result;
    try {
      return touchChecked(result, touchedAt);
    } catch (err) {
      if (err instanceof BrepError && err.code === 'TOPOLOGY') {
        const microRetry = tryTightenedMicroGapRetry(true);
        if (microRetry) return microRetry;
      }
      throw err;
    }
  }
  if (nonManifold === 'keep') {
    if (!checkBrep(result, { allowNonManifold: true }).valid) return analyticBoolean(a, b, operation, options, false, trace, exactDomainMap);
    return result;
  }
  // (A piece re-judged where a surface only touches it leaves the result's boundary touching there. Two lumps meeting
  // there are two bodies, as D204 has them; one lump touching itself — empty on both sides of the touch, or the same
  // body on both — is not a manifold solid: refused as such, even with no vertex there. A result that is not valid or
  // watertight body by body is not trusted: the Boolean as it was without the re-judging decides. L4 fuzz 56, D205.)
  for (const t of touches) {
    const self = selfTouch(result, t.x, t.n, tols);
    if (self) {
      const microRetry = tryTightenedMicroGapRetry();
      if (microRetry) return microRetry;
      throw new Refused(`the result's boundary touches itself at (${t.x.map(v => +v.toFixed(4)).join(', ')}), where one surface only touches another: not a manifold solid (the inputs touch along an edge or at a vertex)`);
    }
  }
  if (!checkBrep(result, { strict: true }).valid || openByBody(result)) {
    const microRetry = tryTightenedMicroGapRetry();
    if (microRetry) return microRetry;
    return analyticBoolean(a, b, operation, options, false, trace, exactDomainMap);
  }
  try {
    return touchChecked(result, touchedAt);
  } catch (err) {
    if (err instanceof BrepError && err.code === 'TOPOLOGY') {
      const microRetry = tryTightenedMicroGapRetry(true);
      if (microRetry) return microRetry;
    }
    throw err;
  }
}
/**
 * A result whose intersection curve crosses itself where the surfaces touch — a cylinder tangent inside a skew one (their
 * curve's loops cut at the touch, above), or a march through such a point (D238) — checked strictly: its boundary can
 * touch itself at that point alone (L4 fuzz 20261025 case 126, shrunk: a wall's loop touching itself, D248). One lump
 * touching itself is not a manifold solid (D205's ruling): refused, typed. A valid one (lumps meeting there, or no contact
 * left) is returned. (`touchedAt`: the touch points; none, no check.)
 */
function touchChecked(result: Brep, touchedAt: readonly P3[]): Brep {
  if (!touchedAt.length) {
    const pinch = coincidentShellVertexIssue(result) ?? edgeOnFaceShellSelfTouchIssue(result);
    if (pinch) {
      const report = checkBrep(result);
      throw new BrepError('TOPOLOGY', `analytic Boolean: the result is not a manifold solid (the inputs touch along an edge or at a vertex): geometry: ${pinch}`, { ...report, valid: false, issues: [...report.issues, `geometry: ${pinch}`] });
    }
    return result;
  }
  const strict = checkBrep(result, { strict: true });
  if (!strict.valid) throw new Refused(`the inputs touch at (${touchedAt[0].map(v => +v.toFixed(4)).join(', ')}), where their curve crosses itself, and the result there is not a manifold solid: ${strict.issues[0]}`);
  return result;
}

// ---- a face split along curves (D149) ---------------------------------------------------------------
// A face cut along curves lying on it, as the Boolean cuts a face along its intersection curves: the curves clipped to the
// face (`intervals`), mapped into its domain (`curve2`), the domain's region divided (`curveFaceRegions`) and every face
// stitched again (`stitch`) — nothing classified or merged, so only the one face changes. The isocline n·d = 0 is such a
// curve: closed form on a cylinder (two generators), traced on a general face (surface-isocline.ts), refused on a plane.
/**
 * One piece of a split face: its name in the result; `faces`, its result faces — one, or two either side of a closed
 * general face's seam (`name` and `name#2`); for an isocline split, `side` +1 where its outward normal has n·d > 0, −1 below.
 */
export interface FaceSplitPiece { readonly name: string; readonly faces: readonly string[]; readonly side?: 1 | -1 }
export interface FaceSplit { readonly brep: Brep; readonly pieces: readonly FaceSplitPiece[] }
export interface FaceSplitOptions {
  /** The result's id (its edges' and vertices' prefix; default `split`). */
  readonly id?: string;
  /** The pieces' names, in the order of `pieces` (default `<face>#1`, `<face>#2` …: the + side first, then by position). */
  readonly names?: readonly string[];
}
/** A cut in the face's domain and the input curve it comes from (one curve's pieces must not cross each other). */
interface SourcedCut { readonly seg: CurveSegment2; readonly source: number }
const splitError = (code: 'INPUT' | 'GEOMETRY', tag: string, detail: string) => new BrepError(code, `face split: [${tag}] ${detail}`);
const fmt3 = (x: readonly number[]) => `(${x.map(v => +v.toFixed(4)).join(', ')})`;

/**
 * The face (an id, a name, or a base name naming one face) cut along curves lying on it: each curve on its surface within
 * the tolerance (10 × the linear tolerance at the body's scale), clipped to the face, ending on its boundary at an angle
 * (or closed: a hole and a disc), not crossing itself. Every other face, edge name and the volume are kept.
 * Refusals (`face split: [TAG]`): NO_FACE, AMBIGUOUS, NOT_SOLID, CURVES (INPUT); OFF_SURFACE, OFF_FACE, ON_BOUNDARY,
 * OPEN_END, TANGENT (under 0.057° to the boundary, or touching it), SELF_CROSSING, NO_SPLIT (GEOMETRY).
 */
export function splitFaceAlongCurve(brep: Brep, face: string, curves: Curve | readonly Curve[], options: FaceSplitOptions = {}): FaceSplit {
  const list: readonly Curve[] = Array.isArray(curves) ? curves : [curves as Curve];
  if (!list.length || list.length > 64) throw splitError('INPUT', 'CURVES', 'give 1 to 64 curves');
  list.forEach((c, i) => { try { validateCurve(c); } catch (cause) { throw splitError('INPUT', 'CURVES', `curve ${i}: ${cause instanceof Error ? cause.message : String(cause)}`); } });
  return splitFace(brep, face, options, (f, tols) => list.flatMap((c, i) => curveCuts(f, c, i, tols)), null);
}
/**
 * The face cut along its isocline n·d = 0 for the pull `pull`: its pieces each on one side (`side`). Refused on a plane
 * (WALL when it lies along the pull, NO_ISOCLINE otherwise), on a cylinder along the pull (WALL), and where n·d keeps one
 * sign over the face (NO_ISOCLINE); otherwise as `splitFaceAlongCurve` (an isocline crossing itself at a saddle: SELF_CROSSING).
 */
export function splitFaceAlongIsocline(brep: Brep, face: string, pull: readonly number[], options: FaceSplitOptions = {}): FaceSplit {
  const l = Array.isArray(pull) && pull.length === 3 ? Math.hypot(pull[0], pull[1], pull[2]) : NaN;
  if (!(l > 0) || !Number.isFinite(l)) throw splitError('INPUT', 'PULL', 'the pull must be a finite, nonzero [x, y, z]');
  const d: P3 = [pull[0] / l, pull[1] / l, pull[2] / l];
  return splitFace(brep, face, options, (f, tols, span) => isoclineCuts(f, d, tols, span), d);
}

/** A curve's pieces on the face, as domain cuts (lines and arcs kept exact; a piece of the curve itself otherwise). */
function curveCuts(f: GFace, c: Curve, source: number, tols: BooleanTolerances): SourcedCut[] {
  const tol = tols.baseTol, [t0, t1] = curveDomain(c), at = curveEvaluator(c);
  const surfTol = f.surf.kind === 'nurbs' ? Math.max(tol, tols.marchTol) : tol;
  let worst = 0, where: P3 = at(t0);
  for (let k = 0; k <= 64; k++) { const x = at(t0 + (t1 - t0) * k / 64), e = offSurface(f, x, tols.broadPhasePadTol); if (e > worst) { worst = e; where = x; } }
  if (worst > surfTol) throw splitError('GEOMETRY', 'OFF_SURFACE', `curve ${source} is ${worst.toPrecision(3)} mm off the face's surface at ${fmt3(where)} (the tolerance ${surfTol} mm)`);
  const useProjected = f.surf.kind === 'nurbs' && worst > tol;
  const evalAt = useProjected ? (t: number): P3 => to3(f, to2(f, at(t))) : at;
  const spans = intervals(f, { kind: 'param', at: evalAt, lo: t0, hi: t1 }, tol, true);
  if (!spans.length) throw splitError('GEOMETRY', 'OFF_FACE', `curve ${source} lies on the face's surface but outside the face`);
  // (On a cylinder, pieces cut at its domain's seam, a piece of no length — a whole circle through the seam — left out.)
  return spans.flatMap(([a, b]) => seamRanges(f, evalAt, a, b)).filter(([a, b]) => Math.max(len(sub(evalAt(b), evalAt(a))), len(sub(evalAt((a + b) / 2), evalAt(a)))) > tol)
    .map(([a, b]) => ({ source, seg: intoWindow(f, curve2(f, exactly(useProjected ? { kind: 'param', at: evalAt, t0: a, t1: b, exact: true } : { kind: 'param', at: evalAt, t0: a, t1: b, exact: true, src: c }, tols.solveTol), tol), tol) }));
}
/**
 * A cut on a cylinder face in its domain's window: an end on the seam maps to either side of it, so a line takes the side
 * its middle has (moved whole by a turn), and a curve's points on the seam take their neighbours' side.
 */
function intoWindow(f: GFace, g: CurveSegment2, tol: number): CurveSegment2 {
  const s = f.surf;
  if (s.kind !== 'cylinder') return g;
  const W = TWO_PI * s.r, w = [s.s * s.r * (s.ref - Math.PI), s.s * s.r * (s.ref + Math.PI)].sort((x, y) => x - y);
  if (g.kind === 'line') {
    const mid = segAtAny(g, 0.5), shift = Math.round((to2(f, to3(f, mid))[0] - mid[0]) / W) * W;
    return shift ? { ...g, a: [g.a[0] + shift, g.a[1]], b: [g.b[0] + shift, g.b[1]] } : g;
  }
  if (g.kind === 'arc') {
    const mid = segAtAny(g, 0.5), shift = Math.round((to2(f, to3(f, mid))[0] - mid[0]) / W) * W;
    return shift ? { ...g, c: [g.c[0] + shift, g.c[1]] } : g;
  }
  if (g.kind !== 'curve') return g;
  const f0 = g.f, t0 = g.t0, span = g.t1 - g.t0;
  return { ...g, f: (t: number): XY => {
    const q = f0(t); if (Math.abs(q[0] - w[0]) > tol && Math.abs(q[0] - w[1]) > tol) return q;
    const frac = span !== 0 ? (t - t0) / span : 0;
    const n = f0(t + (frac < 0.5 ? 1 : -1) * 1e-4 * span);
    return [Math.abs(n[0] - w[0]) < Math.abs(n[0] - w[1]) ? w[0] : w[1], q[1]];
  } };
}
/** The isocline's pieces on the face, as domain cuts. */
function isoclineCuts(f: GFace, d: P3, tols: BooleanTolerances, span: number): SourcedCut[] {
  const s = f.surf, tol = tols.baseTol;
  if (s.kind === 'plane') {
    const nd = dot(s.n, d);
    if (Math.abs(nd) <= 1e-12) throw splitError('GEOMETRY', 'WALL', 'the face is flat and along the pull (n·d = 0 throughout): no isocline divides it');
    throw splitError('GEOMETRY', 'NO_ISOCLINE', `the face is flat (n·d = ${nd.toPrecision(3)} throughout): it lies wholly on one side`);
  }
  const out: SourcedCut[] = [];
  if (s.kind === 'cylinder') {
    // The generators where the radial direction is square to the pull: ±(a × d⊥).
    const perp = sub(d, scale(s.a, dot(d, s.a)));
    if (len(perp) <= 1e-12) throw splitError('GEOMETRY', 'WALL', 'the face is a cylinder along the pull (n·d = 0 throughout): no isocline divides it');
    const rho = unit(cross(s.a, perp));
    [1, -1].forEach((sg, source) => {
      const p = add(s.c, scale(rho, sg * s.r));
      for (const [lo, hi] of intervals(f, { kind: 'line', p, d: s.a, lo: -span, hi: span }, tol)) if (hi - lo > tol) out.push({ source, seg: curve2(f, { kind: 'line', p: add(p, scale(s.a, lo)), q: add(p, scale(s.a, hi)) }, tol) });
    });
    if (!out.length) throw splitError('GEOMETRY', 'NO_ISOCLINE', 'the isocline misses the face: it lies wholly on one side');
    return out;
  }
  // (n·d ≈ 0 all over: a general wall along the pull, a ruled sweep of the pull.)
  let most = 0; for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) { const u = s.U[0] + (s.U[1] - s.U[0]) * i / 8, v = s.V[0] + (s.V[1] - s.V[0]) * j / 8; most = Math.max(most, Math.abs(dot(nurbsNormal(s, [u, v]), d))); }
  if (most <= 1e-9) throw splitError('GEOMETRY', 'WALL', 'the face lies along the pull (n·d = 0 throughout): no isocline divides it');
  surfaceIsoclines(s.S, d, { tolerance: tols.edgeFitTol }).forEach((line, source) => {
    const P = line.uv, M = line.closed ? P.length : P.length - 1;
    if (M < 1) return;
    const uvAt = (t: number): XY => {
      const i = Math.min(M - 1, Math.max(0, Math.floor(t))), [p0, p1, p2, p3] = chainNeighbours(P, i, line.closed), q = catmullRom(p0, p1, p2, p3, t - i);
      return [Math.min(s.U[1], Math.max(s.U[0], q[0])), Math.min(s.V[1], Math.max(s.V[0], q[1]))];
    };
    const at3 = (t: number): P3 => { const q = uvAt(t); return s.ev(q[0], q[1]); };
    const seg = { kind: 'curve' as const, f: (t: number): XY => { const q = uvAt(t); return [q[0] * s.ku, q[1] * s.kv]; }, t0: 0, t1: M, src: at3, exact: true } as CurveSegment2 & { kind: 'curve' };
    const params = [0, M];
    for (const ring of regionRings(f.region)) for (const g of ring) if (!segmentsApart(seg, g, tol)) for (const x of intersectSegments(seg, g, tol)) params.push(M * paramOfCurve(seg, x));
    for (const [a, b] of insideIntervals(f, params, at3, tol, true)) out.push({ source, seg: Object.assign({}, seg, { t0: a, t1: b }) });
  });
  if (!out.length) throw splitError('GEOMETRY', 'NO_ISOCLINE', 'n·d keeps one sign over the face: it lies wholly on one side');
  return out;
}

/** The part of a segment between fractions u0 and u1. */
function subSegment(g: CurveSegment2, u0: number, u1: number): CurveSegment2 {
  if (g.kind === 'line') return { ...g, a: segAtAny(g, u0), b: segAtAny(g, u1) };
  if (g.kind === 'arc') return { ...g, t0: g.t0 + g.sweep * u0, sweep: g.sweep * (u1 - u0) };
  return { ...g, t0: g.t0 + (g.t1 - g.t0) * u0, t1: g.t0 + (g.t1 - g.t0) * u1 };
}
/**
 * A cut without its runs along the face's boundary (an isocline along a face's flat edge, where n·d = 0, before it turns in):
 * 256 samples, a run on the boundary (within curveSnapTol) longer than marchTol left out, its ends found by bisection to
 * boundaryBisectTol so the pieces left still end on the boundary. A cut wholly on it is left out.
 */
function offBoundary(f: GFace, c: SourcedCut, tols: BooleanTolerances): SourcedCut[] {
  const rings = regionRings(f.region), g = c.seg, N = 256;
  const { curveSnapTol, boundaryBisectTol, marchTol } = tols;
  const d = (u: number) => { const p = segAtAny(g, u); let m = Infinity; for (const ring of rings) for (const h of ring) m = Math.min(m, segDistance(h, p)); return m; };
  const on = Array.from({ length: N + 1 }, (_, k) => d(k / N) <= curveSnapTol);
  if (!on.some(x => x)) return [c];
  if (on.every(x => x)) return [];
  // Runs on the boundary, by sample index.
  const runs: [number, number][] = [];
  for (let k = 0; k <= N; k++) if (on[k] && (k === 0 || !on[k - 1])) { let e = k; while (e < N && on[e + 1]) e++; runs.push([k, e]); }
  const edge = (a: number, b: number) => { let lo = a, hi = b; for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (d(m) <= boundaryBisectTol) lo = m; else hi = m; } return lo; };
  const cuts: [number, number][] = [];
  let from = 0;
  for (const [a, b] of runs) {
    const u0 = a === 0 ? 0 : edge(a / N, (a - 1) / N), u1 = b === N ? 1 : edge(b / N, (b + 1) / N);
    if (len(sub(to3(f, segAtAny(g, u1)), to3(f, segAtAny(g, u0)))) <= marchTol) continue;
    if (u0 > from) cuts.push([from, u0]);
    from = u1;
  }
  if (from < 1) cuts.push([from, 1]);
  return cuts.filter(([a, b]) => len(sub(to3(f, segAtAny(g, b)), to3(f, segAtAny(g, a)))) > curveSnapTol || len(sub(to3(f, segAtAny(g, (a + b) / 2)), to3(f, segAtAny(g, a)))) > curveSnapTol)
    .map(([a, b]) => ({ source: c.source, seg: a === 0 && b === 1 ? g : subSegment(g, a, b) }));
}
/** A 3D tangent of a domain segment at u (∈ [0, 1]), by a central difference through the face's map. */
function tangent3(f: GFace, g: CurveSegment2, u: number): P3 {
  const h = 1e-5, a = Math.max(0, u - h), b = Math.min(1, u + h);
  return sub(to3(f, segAtAny(g, b)), to3(f, segAtAny(g, a)));
}
/** Whether segments ab and cd cross properly (each strictly across the other's line). */
function crossesProperly(a: XY, b: XY, c: XY, d: XY): boolean {
  const o = (p: XY, q: XY, r: XY) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
/** Check one curve source's 64-chord polylines for proper self-crossings via a 2D BVH. */
function checkPolylineSelfCrossings(f: GFace, polys: readonly (readonly XY[])[], ends: readonly XY[], eps: number, what: string): void {
  const segCount = polys.length * 64;
  if (segCount < 2) return;
  const boxes = new Float64Array(segCount * 4);
  for (let a = 0; a < polys.length; a++) {
    const poly = polys[a], base = a * 64;
    for (let i = 0; i < 64; i++) {
      const p0 = poly[i], p1 = poly[i + 1], o = (base + i) * 4;
      boxes[o] = p0[0] < p1[0] ? p0[0] : p1[0];
      boxes[o + 1] = p0[1] < p1[1] ? p0[1] : p1[1];
      boxes[o + 2] = p0[0] > p1[0] ? p0[0] : p1[0];
      boxes[o + 3] = p0[1] > p1[1] ? p0[1] : p1[1];
    }
  }
  const bvh = Bvh2.fromBoxes(boxes, segCount);
  const hits: { a: number; b: number; i: number; j: number; m: XY }[] = [];
  bvh.querySelfPairs(0, (idx1, idx2) => {
    const a = idx1 >> 6, i = idx1 & 63, b = idx2 >> 6, j = idx2 & 63;
    if (a === b && (j < i + 2 || (i === 0 && j === 63))) return;
    const A = polys[a], B = polys[b];
    if (!crossesProperly(A[i], A[i + 1], B[j], B[j + 1])) return;
    const m: XY = [(A[i][0] + A[i + 1][0]) / 2, (A[i][1] + A[i + 1][1]) / 2];
    if (ends.some(e => Math.hypot(e[0] - m[0], e[1] - m[1]) <= eps)) return;
    hits.push({ a, b, i, j, m });
  });
  if (!hits.length) return;
  hits.sort((x, y) => x.a - y.a || x.b - y.b || x.i - y.i || x.j - y.j);
  throw splitError('GEOMETRY', 'SELF_CROSSING', `the ${what} crosses itself near ${fmt3(to3(f, hits[0].m))}`);
}
/** The cuts' ends on the boundary at an angle (or on another cut), their insides off it, no curve across itself. */
function checkCuts(f: GFace, cuts: readonly SourcedCut[], tols: BooleanTolerances, what: string): void {
  const region = f.region, rings = [region.outer, ...region.holes], tol = tols.baseTol, eps = tols.curveSnapTol;
  for (const c of cuts) {
    const k = curve3Of(f, c.seg, tol);
    if (len(sub(startOf(k), endOf(k))) > eps) for (const u of [0, 1]) {
      const p = segAtAny(c.seg, u);
      if (locateInRegion(p, region, eps) === 'boundary') {
        const t1 = tangent3(f, c.seg, u);
        for (const ring of rings) for (const g of ring) if (segDistance(g, p) <= eps) {
          // (A domain side collapsed to a point — a pole — has no direction: nothing to meet at an angle.)
          const t2 = tangent3(f, g, Math.min(1, Math.max(0, paramOfCurve(g, p)))); if (len(t2) <= 1e-9 * len(t1)) continue;
          const sine = len(cross(t1, t2)) / (len(t1) * len(t2));
          if (!(sine >= 1e-3)) throw splitError('GEOMETRY', 'TANGENT', `the ${what} meets the face's boundary at ${fmt3(to3(f, p))} at ${(Math.asin(Math.min(1, sine)) * 180 / Math.PI).toPrecision(3)}° (under 0.057°: a sliver)`);
        }
        continue;
      }
      if (cuts.some(o => o !== c && segDistance(o.seg, p) <= eps)) continue;
      throw splitError('GEOMETRY', 'OPEN_END', `the ${what} ends inside the face at ${fmt3(to3(f, p))}: it must run to the boundary or close on itself`);
    }
    for (let i = 2; i <= 62; i++) {
      const p = segAtAny(c.seg, i / 64);
      if (locateInRegion(p, region, tol) === 'boundary') throw splitError('GEOMETRY', 'TANGENT', `the ${what} touches the face's boundary at ${fmt3(to3(f, p))}`);
    }
  }
  // One curve's pieces, as 64-chord polylines in the domain, crossing each other (not at their ends).
  const sources = [...new Set(cuts.map(c => c.source))];
  for (const s of sources) {
    const mine = cuts.filter(c => c.source === s), polys = mine.map(c => Array.from({ length: 65 }, (_, i) => segAtAny(c.seg, i / 64))), ends = polys.flatMap(p => [p[0], p[64]]);
    checkPolylineSelfCrossings(f, polys, ends, eps, what);
  }
}
/** The fraction along k of the point nearest x, and its distance (64 samples, then a golden-section search). */
function nearestOn(k: Curve3, x: P3): { t: number; d: number } {
  let best = 0, bd = Infinity; for (let i = 0; i <= 64; i++) { const v = distanceOn(k, x, i / 64); if (v < bd) { bd = v; best = i / 64; } }
  let lo = Math.max(0, best - 1 / 64), hi = Math.min(1, best + 1 / 64);
  for (let i = 0; i < 60; i++) { const m1 = hi - (hi - lo) * 0.6180339887, m2 = lo + (hi - lo) * 0.6180339887; if (distanceOn(k, x, m1) < distanceOn(k, x, m2)) hi = m2; else lo = m1; }
  const t = (lo + hi) / 2, dt = distanceOn(k, x, t);
  return dt < bd ? { t, d: dt } : { t: best, d: bd };
}
/** |k(u) − x| (module level, not a closure per call: R5.2, D219). */
const distanceOn = (k: Curve3, x: P3, u: number) => len(sub(pointOf(k, u), x));
/** Domain pieces grouped by meeting across the face's seam (an edge its loops use twice): each group one piece of the face. */
function seamGroups(brep: Brep, target: BrepFace, pieces: readonly Piece[], tols: BooleanTolerances): Piece[][] {
  const loops = new Map(brep.loops.map(l => [l.id, l])), coedges = new Map(brep.coedges.map(c => [c.id, c])), edges = new Map(brep.edges.map(e => [e.id, e]));
  const used = target.loops.flatMap(l => loops.get(l)!.coedges.map(c => coedges.get(c)!.edge));
  const seams = [...new Set(used.filter((e, i) => used.indexOf(e) !== i))].map(e => curve3(edges.get(e)!.curve, true));
  const root = pieces.map((_, i) => i), find = (x: number): number => { while (root[x] !== x) x = root[x] = root[root[x]]; return x; };
  if (seams.length) {
    // Each piece's spans along each seam (fractions of the seam edge), swept per seam in O(K log K).
    const bySeam: { piece: number; lo: number; hi: number }[][] = seams.map(() => []);
    for (let pi = 0; pi < pieces.length; pi++) {
      const p = pieces[pi];
      for (const ring of regionRings(p.region)) for (const g of ring) {
        const k = curve3Of(p.face, g, tols.baseTol);
        for (let si = 0; si < seams.length; si++) {
          const sk = seams[si];
          if (!NEAR_ENDS_3.every(u => nearestOn(sk, pointOf(k, u)).d <= tols.curveSnapTol)) continue;
          const a = nearestOn(sk, pointOf(k, 0)).t, b = nearestOn(sk, pointOf(k, 1)).t;
          const lo = a < b ? a : b, hi = a < b ? b : a;
          if (hi - lo > 1e-9) bySeam[si].push({ piece: pi, lo, hi });
        }
      }
    }
    for (let si = 0; si < bySeam.length; si++) {
      const intervalsOnSeam = bySeam[si];
      if (intervalsOnSeam.length < 2) continue;
      intervalsOnSeam.sort((a, b) => a.lo - b.lo || a.hi - b.hi);
      let maxHi = intervalsOnSeam[0].hi, maxPiece = intervalsOnSeam[0].piece;
      for (let k = 1; k < intervalsOnSeam.length; k++) {
        const cur = intervalsOnSeam[k];
        if (maxHi - cur.lo > 1e-9) {
          const rx = find(maxPiece), ry = find(cur.piece);
          if (rx !== ry) root[rx] = ry;
        }
        if (cur.hi > maxHi) { maxHi = cur.hi; maxPiece = cur.piece; }
      }
    }
  }
  const groups = new Map<number, Piece[]>();
  pieces.forEach((p, i) => { const r = find(i), list = groups.get(r); if (list) list.push(p); else groups.set(r, [p]); });
  return [...groups.values()];
}
const byKey = (a: Piece, b: Piece) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2];

function splitFace(brep: Brep, ref: string, options: FaceSplitOptions, cutsOf: (f: GFace, tols: BooleanTolerances, span: number) => SourcedCut[], pull: P3 | null): FaceSplit {
  const what = pull ? 'isocline' : 'curve';
  if (typeof ref !== 'string' || !ref) throw splitError('INPUT', 'NO_FACE', 'name the face to split (its id or name)');
  if (brep.faces.some(isFacetFace)) throw new BrepError('GEOMETRY', 'face split: faceted (mesh) faces are not supported yet', undefined, undefined, MESH_FACE_CONVERT_DIAGNOSTIC);
  const isSheet = brep.bodies.length > 0 && brep.bodies.every(b => b.kind === 'sheet') && brep.shells.every(s => !s.closed);
  const isSolid = brep.bodies.length > 0 && brep.bodies.every(b => b.kind === 'solid') && brep.shells.every(s => s.closed);
  if (!isSolid && !isSheet) throw splitError('INPUT', 'NOT_SOLID', 'the body must be a closed solid or open sheet');
  const byBase = brep.faces.filter(x => x.name !== undefined && baseName(x.name) === ref);
  const target = brep.faces.find(x => x.id === ref) ?? brep.faces.find(x => x.name === ref) ?? (byBase.length === 1 ? byBase[0] : undefined);
  if (!target) throw splitError('INPUT', byBase.length ? 'AMBIGUOUS' : 'NO_FACE', byBase.length ? `${ref} names ${byBase.length} faces (${byBase.map(x => x.name).join(', ')}): name one` : `no face ${ref}`);
  let scaleMM = 1; for (const v of brep.vertices) for (const x of v.point) scaleMM = Math.max(scaleMM, Math.abs(x));
  const tols = booleanTolerancesMM(scaleMM), tol = tols.baseTol, span = 4 * scaleMM + 1, index = brep.faces.indexOf(target);
  const F = facesOf(brep, 0, tol), f = F[index];
  // A cut along the face's own boundary divides nothing: those runs of it are left out.
  const cuts = cutsOf(f, tols, span).flatMap(c => offBoundary(f, c, tols));
  if (!cuts.length) throw splitError('GEOMETRY', 'ON_BOUNDARY', pull ? 'the isocline runs along the face\'s boundary: the face lies wholly on one side' : 'the curve runs along the face\'s boundary');
  checkCuts(f, cuts, tols, what);
  const segs = dedupeCuts(cuts.map(c => c.seg), tol, f.surf.kind === 'plane');
  const regions = curveFaceRegions(regionRings(f.region), segs, tol).filter(r => regionInteriorPoint(r) !== null && Math.abs(regionArea(r)) > tol * tol);
  const mine: Piece[] = regions.map(region => ({ face: f, region, out: 1 as const, key: to3(f, regionInteriorPoint(region)!) }));
  let groups = seamGroups(brep, target, mine, tols);
  if (groups.length < 2) throw splitError('GEOMETRY', 'NO_SPLIT', `the ${what} does not divide the face (it only opens it along its seam)`);
  // A piece across a cylinder's seam joins in one face (its domain centred in the gap the other pieces leave).
  groups = groups.map(g => (g.length > 1 && f.surf.kind === 'cylinder' ? mergePieces(g, tols) : g).sort(byKey));
  const sideOf = (g: Piece[]): 1 | -1 | undefined => pull ? (dot(normalOut({ ...g[0].face, out: g[0].out }, g[0].key), pull) >= 0 ? 1 : -1) : undefined;
  const sides = new Map(groups.map(g => [g, sideOf(g)]));
  groups.sort((a, b) => (sides.get(b) ?? 0) - (sides.get(a) ?? 0) || byKey(a[0], b[0]));
  const base = target.name ?? target.id, given = options.names;
  if (given !== undefined && (!Array.isArray(given) || given.length !== groups.length || !given.every(n => typeof n === 'string' && n) || new Set(given).size !== given.length))
    throw splitError('INPUT', 'NAMES', `give ${groups.length} distinct names for the ${groups.length} pieces`);
  const names = given ?? groups.map((_, k) => `${base}#${k + 1}`), taken = new Set(brep.faces.filter(x => x !== target).map(x => x.name));
  const pieces: FaceSplitPiece[] = groups.map((g, k) => ({ name: names[k], faces: g.map((_, j) => j ? `${names[k]}#${j + 1}` : names[k]), ...(pull ? { side: sides.get(g)! } : {}) }));
  for (const p of pieces) for (const n of p.faces) if (taken.has(n)) throw splitError('INPUT', 'NAMES', `${n} is already a face's name: give the pieces other names`);
  const others = F.flatMap((g, i) => i === index ? [] : [{ face: g, region: g.region, out: 1 as const, key: to3(g, regionInteriorPoint(g.region) ?? segAtAny(g.region.outer[0], 0)) }]);
  const all: Piece[] = [...others, ...groups.flat()];
  const faceNames = [...brep.faces.filter((_, i) => i !== index).map(x => x.name), ...pieces.flatMap(p => p.faces)];
  const inputTol = maxInputTolerance(brep);
  const opId = options.id ?? 'split';
  return { brep: attachOperationLineage(stitch(all, opId, tols, true, inputTol, faceNames, undefined, undefined, undefined, isSheet ? 'sheet' : 'refuse'), [brep], opId, 'split-face'), pieces };
}

// ---- merging ----------------------------------------------------------------------------------------
/**
 * Pieces on one plane, or one cylinder, facing the same way become one face: their regions are joined
 * in a common domain (the first piece's; for a cylinder, centred so its seam falls in a gap between
 * the pieces). Only pieces that meet are joined (their domain boxes, padded by 10 tolerances, meeting directly or
 * through others): each joined face keeps the name of the first piece in it, and a piece apart from the rest keeps its
 * own — the top faces of a row of bosses, one plane, stay each boss's own (they were all renamed after the first piece
 * at every Boolean, and a union of all of them was made each time). A full turn of pieces stays as it is.
 */
/**
 * A domain box [x0, y0, x1, y1] of rings, padded by `pad`: a line's ends; an arc's ends and the extremes of its circle it
 * passes; a general curve's samples (eighths) padded by its longest chord.
 */
function ringsBox(rings: readonly (readonly CurveSegment2[])[], pad: number): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const take = (q: readonly number[], r: number) => { if (q[0] - r < x0) x0 = q[0] - r; if (q[0] + r > x1) x1 = q[0] + r; if (q[1] - r < y0) y0 = q[1] - r; if (q[1] + r > y1) y1 = q[1] + r; };
  for (const ring of rings) for (const g of ring) {
    if (g.kind === 'line') { take(g.a, 0); take(g.b, 0); continue; }
    if (g.kind === 'arc') {
      take(segAtAny(g, 0), 0); take(segAtAny(g, 1), 0);
      const lo = Math.min(g.t0, g.t0 + g.sweep), hi = Math.max(g.t0, g.t0 + g.sweep);
      for (let k = Math.ceil(lo / (Math.PI / 2)); k * (Math.PI / 2) <= hi; k++) take([g.c[0] + g.r * Math.cos(k * Math.PI / 2), g.c[1] + g.r * Math.sin(k * Math.PI / 2)], 0);
      continue;
    }
    let prev: XY | null = null, chord = 0; const qs: XY[] = [];
    for (let i = 0; i <= 8; i++) { const q = segAtAny(g, i / 8); qs.push(q); if (prev) chord = Math.max(chord, Math.hypot(q[0] - prev[0], q[1] - prev[1])); prev = q; }
    for (const q of qs) take(q, chord);
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}
/** Whether every ring of a region closes: each segment's end at the next one's start (to 1e-12 of their size). */
function regionCloses(region: CurveRegion2): boolean {
  for (const ring of [region.outer, ...region.holes]) for (let i = 0; i < ring.length; i++) {
    const a = segAtAny(ring[i], 1), b = segAtAny(ring[(i + 1) % ring.length], 0);
    if (!(Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-12 * (1 + Math.abs(a[0]) + Math.abs(a[1])))) return false;
  }
  return true;
}
/** Index clusters of boxes that meet, directly or through others; each cluster ascending, clusters by their first index. */
function clustersOf(boxes: readonly (readonly number[])[]): number[][] {
  const n = boxes.length;
  const up = new Int32Array(n);
  for (let i = 0; i < n; i++) up[i] = i;
  const root = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  if (n <= 8) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = boxes[i], b = boxes[j];
      // (Apart only when provably apart: a NaN coordinate keeps them together.)
      if (!(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1])) { const x = root(i), y = root(j); if (x !== y) up[x > y ? x : y] = x < y ? x : y; }
    }
  } else {
    Bvh2.fromTuples(boxes).querySelfPairs(0, (i, j) => {
      const x = root(i), y = root(j);
      if (x !== y) up[x > y ? x : y] = x < y ? x : y;
    });
  }
  const byRoot = new Map<number, number[]>(), out: number[][] = [];
  for (let i = 0; i < n; i++) { const r = root(i); let c = byRoot.get(r); if (!c) { c = []; byRoot.set(r, c); out.push(c); } c.push(i); }
  return out;
}
/** A bucket key of four integers (collisions only cost a check). */
const planeKey = (a: number, b: number, c: number, d: number) => (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791) ^ Math.imul(d, 2654435761)) >>> 0;
function mergePieces(pieces: Piece[], tols: BooleanTolerances, trace?: BooleanFaceSourceTrace): Piece[] {
  const tol = tols.baseTol;
  const facing = (p: Piece): P3 => { const s = p.face.surf; return s.kind === 'plane' ? scale(s.n, p.out) : s.kind === 'cylinder' ? scale(s.a, s.s * p.out) : [0, 0, 0]; };
  const same = (a: Piece, b: Piece) => {
    const A = a.face.surf, B = b.face.surf;
    if (A.kind === 'plane' && B.kind === 'plane') {
      if (dot(facing(a), facing(b)) <= 1 - 1e-12) return false;
      // Symmetric coplanarity check over the combined piece extent so micro-tilted faces
      // (e.g. 1e-6 rad over 20 mm = 2e-5 mm > tol) are never asymmetrically merged (#4249).
      const sinTilt = len(cross(A.n, B.n));
      if (sinTilt > 0) {
        const dx = Math.max(a.face.max[0], b.face.max[0]) - Math.min(a.face.min[0], b.face.min[0]);
        const dy = Math.max(a.face.max[1], b.face.max[1]) - Math.min(a.face.min[1], b.face.min[1]);
        const dz = Math.max(a.face.max[2], b.face.max[2]) - Math.min(a.face.min[2], b.face.min[2]);
        if (sinTilt * Math.hypot(dx, dy, dz) > tol) return false;
      }
      return Math.abs(dot(A.n, sub(b.key, A.o))) <= tol && Math.abs(dot(B.n, sub(a.key, B.o))) <= tol;
    }
    if (A.kind === 'nurbs' || B.kind === 'nurbs') return false;
    if (A.kind === 'cylinder' && B.kind === 'cylinder') {
      const d = sub(B.c, A.c);
      return Math.abs(Math.abs(dot(A.a, B.a)) - 1) <= 1e-12 && Math.abs(A.r - B.r) <= tol && len(sub(d, scale(A.a, dot(d, A.a)))) <= tol && dot(facing(a), facing(b)) > 0;
    }
    return false;
  };
  // (Planes indexed by facing normal & offset; cylinders indexed by axis foot & radius, quantized coarsely:
  // each piece checks its bucket and neighbours and joins the earliest matching group; NURBS pieces never merge.)
  const groups: Piece[][] = [], planes = new Map<number, number[]>(), cylinders = new Map<number, number[]>();
  let planeSize = 1, cylSize = 1;
  for (const p of pieces) {
    const S = p.face.surf;
    if (S.kind === 'plane') planeSize = Math.max(planeSize, Math.abs(dot(S.n, S.o)));
    else if (S.kind === 'cylinder') cylSize = Math.max(cylSize, Math.abs(S.c[0]), Math.abs(S.c[1]), Math.abs(S.c[2]), S.r);
  }
  const qn = 1e-4, qc = Math.max(1e-4 * planeSize, tols.broadPhasePadTol);
  const qCylFoot = Math.max(1e-3 * cylSize, tols.broadPhasePadTol), qCylR = Math.max(1e-4 * cylSize, tols.broadPhasePadTol);
  for (const p of pieces) {
    const S = p.face.surf;
    if (S.kind === 'nurbs') { groups.push([p]); continue; }
    if (S.kind === 'cylinder') {
      const ca = dot(S.c, S.a);
      const vx = (S.c[0] - S.a[0] * ca) / qCylFoot, fx = Math.round(vx);
      const vy = (S.c[1] - S.a[1] * ca) / qCylFoot, fy = Math.round(vy);
      const vz = (S.c[2] - S.a[2] * ca) / qCylFoot, fz = Math.round(vz);
      const vr = S.r / qCylR, fr = Math.round(vr);
      const ax0 = vx - fx < -0.4 ? -1 : 0, ax1 = vx - fx > 0.4 ? 1 : 0;
      const ay0 = vy - fy < -0.4 ? -1 : 0, ay1 = vy - fy > 0.4 ? 1 : 0;
      const az0 = vz - fz < -0.4 ? -1 : 0, az1 = vz - fz > 0.4 ? 1 : 0;
      const ar0 = vr - fr < -0.4 ? -1 : 0, ar1 = vr - fr > 0.4 ? 1 : 0;
      let g = -1;
      for (let a = ax0; a <= ax1; a++) for (let b = ay0; b <= ay1; b++) for (let d = az0; d <= az1; d++) for (let e = ar0; e <= ar1; e++) {
        const list = cylinders.get(planeKey(fx + a, fy + b, fz + d, fr + e)); if (!list) continue;
        for (const i of list) if ((g < 0 || i < g) && same(groups[i][0], p)) g = i;
      }
      if (g >= 0) { groups[g].push(p); continue; }
      const k = planeKey(fx, fy, fz, fr), list = cylinders.get(k);
      if (list) list.push(groups.length); else cylinders.set(k, [groups.length]);
      groups.push([p]);
      continue;
    }
    const f = facing(p), c = dot(f, S.o);
    const vx = f[0] / qn, kx = Math.round(vx), vy = f[1] / qn, ky = Math.round(vy), vz = f[2] / qn, kz = Math.round(vz), vc = c / qc, kc = Math.round(vc);
    const ax0 = vx - kx < -0.4 ? -1 : 0, ax1 = vx - kx > 0.4 ? 1 : 0;
    const ay0 = vy - ky < -0.4 ? -1 : 0, ay1 = vy - ky > 0.4 ? 1 : 0;
    const az0 = vz - kz < -0.4 ? -1 : 0, az1 = vz - kz > 0.4 ? 1 : 0;
    const ac0 = vc - kc < -0.4 ? -1 : 0, ac1 = vc - kc > 0.4 ? 1 : 0;
    let g = -1;
    for (let a = ax0; a <= ax1; a++) for (let b = ay0; b <= ay1; b++) for (let d = az0; d <= az1; d++) for (let e = ac0; e <= ac1; e++) {
      const list = planes.get(planeKey(kx + a, ky + b, kz + d, kc + e)); if (!list) continue;
      for (const i of list) if ((g < 0 || i < g) && same(groups[i][0], p)) g = i;
    }
    if (g >= 0) { groups[g].push(p); continue; }
    const k = planeKey(kx, ky, kz, kc), list = planes.get(k);
    if (list) list.push(groups.length); else planes.set(k, [groups.length]);
    groups.push([p]);
  }
  return groups.flatMap(group => joinPieces(group, tols, true, trace));
}
/** Clone a GFace with an updated bounding box (helper outside iteration callbacks for code-shape). */
function withFaceBox(face: GFace, min: P3, max: P3): GFace {
  return { ...face, min, max };
}
/** Clone a GFace with a different name (helper outside iteration callbacks for code-shape). */
function withFaceName(face: GFace, name: string | undefined): GFace {
  return name === face.name ? face : { ...face, name };
}
/** One group's pieces (one plane or cylinder) joined into as few faces as their union makes. */
function joinPieces(group: Piece[], tols: BooleanTolerances, split: boolean, trace?: BooleanFaceSourceTrace): Piece[] {
  if (group.length === 1) return group;
  const tol = tols.baseTol, first = group[0], s0 = first.face.surf;
  let host: GFace = { ...first.face, cuts: [] };
  if (s0.kind === 'cylinder') {
    // Angular coverage: each piece's θ interval (exact in its own domain), joined around the circle;
    // the domain's seam goes in the middle of the largest uncovered gap.
    const spans = group.map(p => {
      const sf = p.face.surf as Cylinder, us: number[] = [];
      for (const ring of regionRings(p.region)) for (const g of ring) for (let i = 0; i <= 16; i++) { const q = segAtAny(g, i / 16); us.push(q[0]); }
      const a = minOf(us) / (sf.s * sf.r), b = maxOf(us) / (sf.s * sf.r);
      return [Math.min(a, b), Math.max(a, b)] as [number, number];
    });
    if (spans.some(([a, b]) => b - a >= TWO_PI - 1e-9)) return group;
    const norm = spans.map(([a, b]) => { const a0 = ((a % TWO_PI) + TWO_PI) % TWO_PI; return [a0, a0 + (b - a)] as [number, number]; }).sort((x, y) => x[0] - y[0]);
    const merged: [number, number][] = [];
    for (const iv of norm) { const last = merged[merged.length - 1]; if (last && iv[0] <= last[1] + 1e-9) last[1] = Math.max(last[1], iv[1]); else merged.push([iv[0], iv[1]]); }
    if (merged.length > 1 && merged[merged.length - 1][1] >= merged[0][0] + TWO_PI - 1e-9) { const lastIv = merged.pop()!; merged[0] = [lastIv[0] - TWO_PI, Math.max(merged[0][1], lastIv[1] - TWO_PI)]; }
    let gap = 0, at = 0;
    for (let i = 0; i < merged.length; i++) { const next = i + 1 < merged.length ? merged[i + 1][0] : merged[0][0] + TWO_PI, g = next - merged[i][1]; if (g > gap) { gap = g; at = merged[i][1] + g / 2; } }
    // (Round the whole turn — a pipe's wall in a restored corner's pieces, F2, D287 — there is no gap for one face's
    // seam: the pieces are cut at two seams half a turn apart, the widest piece's start and its opposite, and each half
    // joined on its own, as an extruded circle's wall is two faces.)
    if (gap < 1e-6) { const halves = split ? seamHalves(group, spans, tols, trace) : null; return halves ? halves.flatMap(h => joinPieces(h, tols, false, trace)) : group; }
    host = { ...host, surf: { ...s0, ref: at + Math.PI } };
  }
  // Rings in the host domain, made counter-clockwise (material left) for the union.
  const flipped = first.out < 0, orient = (r: CurveSegment2[]) => flipped ? [...r].reverse().map(segReverse) : r;
  const ringsOf = group.map(p => regionRings(p.region).map(r => orient(r.map(g => curve2(host, curve3Of(p.face, g, tol), tol)))));
  // (The pieces' rings as `curveFaceRegions` made them: where it joined a cut's loose end, a few tolerances short of a
  // segment, a ring is closed to within that. The union closes them so, or drops the piece: L4 fuzz 20261026 #112, D252,
  // a wall's piece inside the other copy's cavity, its ring 6.7e-6 open. A piece alone goes through it too.)
  return clustersOf(ringsOf.map(rs => ringsBox(rs, tols.curveSnapTol))).flatMap(cluster => {
    // (A piece apart from the rest whose rings close is its own face as it is; one left open goes through the union.)
    if (cluster.length === 1 && regionCloses(group[cluster[0]].region)) return [group[cluster[0]]];
    const joined = booleanCurveRegions(cluster.flatMap(i => ringsOf[i]), [], 'union', tol, true);
    // Conservative union AABB over all faces in the cluster so downstream BVH queries cover the merged region.
    const cMin: P3 = [Infinity, Infinity, Infinity], cMax: P3 = [-Infinity, -Infinity, -Infinity];
    for (let ci = 0; ci < cluster.length; ci++) {
      const fm = group[cluster[ci]].face;
      if (fm.min[0] < cMin[0]) cMin[0] = fm.min[0]; if (fm.min[1] < cMin[1]) cMin[1] = fm.min[1]; if (fm.min[2] < cMin[2]) cMin[2] = fm.min[2];
      if (fm.max[0] > cMax[0]) cMax[0] = fm.max[0]; if (fm.max[1] > cMax[1]) cMax[1] = fm.max[1]; if (fm.max[2] > cMax[2]) cMax[2] = fm.max[2];
    }
    const clusterHost = withFaceBox(host, cMin, cMax);
    // One cluster can yield several regions. Its source union is a conservative bound for every returned region.
    const sources = trace ? sourcesOfCluster(group, cluster, trace) : null;
    return joined.map(region => {
      const back = flipped ? { outer: region.outer.slice().reverse().map(segReverse), holes: region.holes.map(h => h.slice().reverse().map(segReverse)) } : region;
      const p2 = regionInteriorPoint(region) ?? [0, 0];
      // (Named after the first piece lying in it: a cluster can join into more than one face.)
      const own = cluster.length === 1 ? group[cluster[0]] : cluster.map(i => group[i]).find(p => locateInRegion(to2(host, p.key), region, tols.curveSnapTol) === 'in') ?? group[cluster[0]];
      const piece: Piece = { face: withFaceName(clusterHost, own.face.name), region: back, out: first.out, key: to3(host, p2) };
      if (trace && sources) trace.pieces.set(piece, sources);
      return piece;
    });
  });
}
/**
 * A whole turn's pieces of one cylinder in two halves, cut at the widest piece's start and half a turn on (each piece in
 * its own domain, only where a seam crosses it); null when a cut leaves nothing, the pieces then kept as they are.
 */
function seamHalves(group: readonly Piece[], spans: readonly (readonly [number, number])[], tols: BooleanTolerances, trace?: BooleanFaceSourceTrace): Piece[][] | null {
  const tol = tols.baseTol;
  let w = 0; for (let i = 1; i < spans.length; i++) if (spans[i][1] - spans[i][0] > spans[w][1] - spans[w][0]) w = i;
  const sw = group[w].face.surf as Cylinder, a0 = spans[w][0], dir = add(scale(sw.e1, Math.cos(a0)), scale(sw.e2, Math.sin(a0))), axis = sw.a;
  const halves: Piece[][] = [[], []];
  const sideOf = (p: Piece) => { const sf = p.face.surf as Cylinder, d = sub(p.key, sf.c); return dot(cross(dir, d), axis) >= 0 ? 0 : 1; };
  for (let i = 0; i < group.length; i++) {
    const p = group[i], sf = p.face.surf as Cylinder, [a, b] = spans[i], margin = tols.curveSnapTol / sf.r;
    const seamAngles: number[] = [];
    // The two seams' angles in this piece's own frame, each where it falls strictly inside the piece's span.
    for (const sgn of [1, -1]) {
      const d = scale(dir, sgn), phi = Math.atan2(dot(d, sf.e2), dot(d, sf.e1));
      for (let k = -2; k <= 2; k++) { const t = phi + k * TWO_PI; if (t > a + margin && t < b - margin) seamAngles.push(t); }
    }
    if (!seamAngles.length) {
      // Uncut piece lies wholly on one side of the seam plane; derive side from span midpoint without materializing p.key.
      let side: 0 | 1;
      if (b - a > 2 * margin && b - a < TWO_PI - 2 * margin) {
        const mid = 0.5 * (a + b), rad = add(scale(sf.e1, Math.cos(mid)), scale(sf.e2, Math.sin(mid)));
        const s = dot(cross(dir, rad), axis);
        side = Math.abs(s) > 1e-3 ? (s >= 0 ? 0 : 1) : sideOf(p);
      } else {
        side = sideOf(p);
      }
      halves[side].push(p);
      continue;
    }
    let v0 = Infinity, v1 = -Infinity;
    for (const ring of regionRings(p.region)) for (const g of ring) for (let k = 0; k <= 8; k++) { const q = segAtAny(g, k / 8); v0 = Math.min(v0, q[1]); v1 = Math.max(v1, q[1]); }
    const cuts: CurveSegment2[] = [];
    for (let si = 0; si < seamAngles.length; si++) { const U = sf.s * sf.r * seamAngles[si]; cuts.push({ kind: 'line', a: [U, v0 - 1], b: [U, v1 + 1] }); }
    const regions = curveFaceRegions(regionRings(p.region), cuts, tol).filter(r => regionInteriorPoint(r) !== null && Math.abs(regionArea(r)) > tol * tol);
    if (!regions.length) return null;
    for (const region of regions) {
      const q: Piece = { face: p.face, region, out: p.out, key: to3(p.face, regionInteriorPoint(region)!) };
      if (trace) trace.pieces.set(q, sourcesOfPiece(p, trace));
      halves[sideOf(q)].push(q);
    }
  }
  return halves.filter(h => h.length);
}

// ---- stitching ---------------------------------------------------------------------------------------
function hypotWithin3(dx: number, dy: number, dz: number, eps: number): boolean {
  if (dx === 0 && dy === 0 && dz === 0) return eps >= 0;
  const ax = dx < 0 ? -dx : dx, ay = dy < 0 ? -dy : dy, az = dz < 0 ? -dz : dz;
  if (ax > eps || ay > eps || az > eps) return false;
  if (eps > 1e-100 && eps < 1e100) {
    const d2 = dx * dx + dy * dy + dz * dz, eps2 = eps * eps;
    if (d2 < eps2 * 0.9999999999) return true;
    if (d2 > eps2 * 1.0000000001) return false;
  }
  return Math.hypot(dx, dy, dz) <= eps;
}
class PointSet3 {
  readonly points: P3[] = []; private readonly grid = new Map<number, number[]>(); private readonly cell: number;
  constructor(readonly eps: number) { this.cell = eps * 16; }
  // (Integer cell hash avoids string allocations; adjacent cells never collide and distance ≤ eps rejects far collisions.
  // A neighbour cell is checked only when p lies within 2 eps of the shared wall.)
  find(p: P3): number {
    const px = p[0], py = p[1], pz = p[2], c = this.cell, P = this.points, eps = this.eps, r = 2 * eps;
    const gx = Math.floor(px / c), gy = Math.floor(py / c), gz = Math.floor(pz / c);
    const x0 = px - gx * c <= r ? -1 : 0, x1 = (gx + 1) * c - px <= r ? 1 : 0;
    const y0 = py - gy * c <= r ? -1 : 0, y1 = (gy + 1) * c - py <= r ? 1 : 0;
    const z0 = pz - gz * c <= r ? -1 : 0, z1 = (gz + 1) * c - pz <= r ? 1 : 0;
    if (x0 === 0 && x1 === 0 && y0 === 0 && y1 === 0 && z0 === 0 && z1 === 0) {
      const g = this.grid.get(hashCell3(gx, gy, gz));
      if (g) for (let k = 0; k < g.length; k++) {
        const v = g[k], q = P[v];
        if (hypotWithin3(q[0] - px, q[1] - py, q[2] - pz, eps)) return v;
      }
      return -1;
    }
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) for (let m = z0; m <= z1; m++) {
      const g = this.grid.get(hashCell3(gx + i, gy + j, gz + m));
      if (g) for (let k = 0; k < g.length; k++) {
        const v = g[k], q = P[v];
        if (hypotWithin3(q[0] - px, q[1] - py, q[2] - pz, eps)) return v;
      }
    }
    return -1;
  }
  add(p: P3): number {
    const px = p[0], py = p[1], pz = p[2], c = this.cell, P = this.points, eps = this.eps, r = 2 * eps;
    const gx = Math.floor(px / c), gy = Math.floor(py / c), gz = Math.floor(pz / c);
    const x0 = px - gx * c <= r ? -1 : 0, x1 = (gx + 1) * c - px <= r ? 1 : 0;
    const y0 = py - gy * c <= r ? -1 : 0, y1 = (gy + 1) * c - py <= r ? 1 : 0;
    const z0 = pz - gz * c <= r ? -1 : 0, z1 = (gz + 1) * c - pz <= r ? 1 : 0;
    if (x0 === 0 && x1 === 0 && y0 === 0 && y1 === 0 && z0 === 0 && z1 === 0) {
      const key = hashCell3(gx, gy, gz);
      const g = this.grid.get(key);
      if (g) {
        for (let k = 0; k < g.length; k++) {
          const v = g[k], q = P[v];
          if (hypotWithin3(q[0] - px, q[1] - py, q[2] - pz, eps)) return v;
        }
        const v = P.length; P.push(p); g.push(v); return v;
      }
      const v = P.length; P.push(p); this.grid.set(key, [v]); return v;
    }
    const f = this.find(p); if (f >= 0) return f;
    const v = P.length, k = hashCell3(gx, gy, gz);
    P.push(p); const g = this.grid.get(k); if (g) g.push(v); else this.grid.set(k, [v]); return v;
  }
}
const pointOf = (k: Curve3, u: number): P3 => k.kind === 'line' ? add(k.p, scale(sub(k.q, k.p), u)) : k.kind === 'param' ? paramAt(k, u) : arcAt(k, k.sweep * u);
const startOf = (k: Curve3): P3 => k.kind === 'line' ? k.p : k.kind === 'param' ? k.at(k.t0) : arcAt(k, 0);
const endOf = (k: Curve3): P3 => k.kind === 'line' ? k.q : k.kind === 'param' ? k.at(k.t1) : arcAt(k, k.sweep);
const midOf = (k: Curve3): P3 => k.kind === 'line' ? scale(add(k.p, k.q), 0.5) : k.kind === 'param' ? paramAt(k, 0.5) : arcAt(k, k.sweep / 2);
/** Build a 3D point BVH over stitched vertices for O(log V) T-junction queries. */
function buildVertexBvh(points: readonly P3[]): Bvh3 {
  const n = points.length, boxes = new Float64Array(n * 6);
  for (let i = 0; i < n; i++) {
    const p = points[i], o = i * 6;
    boxes[o] = boxes[o + 3] = p[0];
    boxes[o + 1] = boxes[o + 4] = p[1];
    boxes[o + 2] = boxes[o + 5] = p[2];
  }
  return Bvh3.fromBoxes(boxes, n);
}
/** The box lo–hi grown to take p padded by pad. */
function widen(lo: P3, hi: P3, p: P3, pad: number): void { for (let i = 0; i < 3; i++) { if (p[i] - pad < lo[i]) lo[i] = p[i] - pad; if (p[i] + pad > hi[i]) hi[i] = p[i] + pad; } }
/** The vertices whose positions fall in the curve's box widened by eps (every vertex onCurve could take). */
function nearCurve(bvh: Bvh3, k: Curve3, eps: number, out: number[]): number[] {
  const lo: P3 = [Infinity, Infinity, Infinity], hi: P3 = [-Infinity, -Infinity, -Infinity];
  if (k.kind === 'line') { widen(lo, hi, k.p, eps); widen(lo, hi, k.q, eps); }
  else if (k.kind === 'arc') widen(lo, hi, k.c, k.r + eps);
  else { const pre = sampledOf(k); widen(lo, hi, pre.min, eps); widen(lo, hi, pre.max, eps); }
  out.length = 0;
  return bvh.queryBox(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2], 0, out);
}
/** Parameter in [0, 1] of a point on the curve, or null when it is not on it (within eps). */
const sampled = new WeakMap<Curve3, { ps: P3[]; min: P3; max: P3 }>();
function sampledOf(k: Extract<Curve3, { kind: 'param' }>): { ps: P3[]; min: P3; max: P3 } {
  let pre = sampled.get(k);
  if (!pre) { const ps = Array.from({ length: 65 }, (_, i) => paramAt(k, i / 64)), pad = len(sub(ps[1], ps[0])) + len(sub(ps[64], ps[63]));
    pre = { ps, min: [minAt(ps, 0) - pad, minAt(ps, 1) - pad, minAt(ps, 2) - pad], max: [maxAt(ps, 0) + pad, maxAt(ps, 1) + pad, maxAt(ps, 2) + pad] }; sampled.set(k, pre); }
  return pre;
}
function onCurve(k: Curve3, x: P3, eps: number): number | null {
  if (k.kind === 'param') {
    // Samples and their box, once per curve: most vertices are far from most curves.
    const pre = sampledOf(k);
    if (![0, 1, 2].every(a => x[a] >= pre!.min[a] - eps && x[a] <= pre!.max[a] + eps)) return null;
    const d2 = (u: number) => { const p = paramAt(k, u); return (p[0] - x[0]) ** 2 + (p[1] - x[1]) ** 2 + (p[2] - x[2]) ** 2; };
    let best = 0, bd = Infinity; for (let i = 0; i <= 64; i++) { const p = pre.ps[i], v = (p[0] - x[0]) ** 2 + (p[1] - x[1]) ** 2 + (p[2] - x[2]) ** 2; if (v < bd) { bd = v; best = i; } }
    let lo = Math.max(0, (best - 1) / 64), hi = Math.min(1, (best + 1) / 64);
    for (let i = 0; i < 60; i++) { const m1 = hi - (hi - lo) * 0.6180339887, m2 = lo + (hi - lo) * 0.6180339887; if (d2(m1) < d2(m2)) hi = m2; else lo = m1; }
    const u = (lo + hi) / 2;
    return Math.sqrt(d2(u)) <= eps && len(sub(paramAt(k, u), startOf(k))) > eps && len(sub(paramAt(k, u), endOf(k))) > eps ? u : null;
  }
  if (k.kind === 'line') { const d = sub(k.q, k.p), t = dot(sub(x, k.p), d) / dot(d, d); return t > 0 && t < 1 && len(sub(add(k.p, scale(d, t)), x)) <= eps ? t : null; }
  const d = sub(x, k.c), h = dot(d, k.n), inPlane = sub(d, scale(k.n, h));
  if (Math.abs(h) > eps || Math.abs(len(inPlane) - k.r) > eps) return null;
  let phi = Math.atan2(dot(inPlane, cross(k.n, k.u)), dot(inPlane, k.u)); if (phi < 0) phi += TWO_PI;
  const t = phi / k.sweep; return t > 0 && t < 1 && phi * k.r > eps && (k.sweep - phi) * k.r > eps ? t : null;
}
function part(k: Curve3, t0: number, t1: number, p: P3, q: P3): Curve3 {
  if (k.kind === 'line') return { kind: 'line', p, q };
  if (k.kind === 'param') return { ...k, t0: k.t0 + (k.t1 - k.t0) * t0, t1: k.t0 + (k.t1 - k.t0) * t1 };
  const e2 = cross(k.n, k.u), phi = k.sweep * t0;
  return { ...k, u: unit(add(scale(k.u, Math.cos(phi)), scale(e2, Math.sin(phi)))), sweep: k.sweep * (t1 - t0) };
}
/** An input edge's curve between two of its parameters (either order), exactly, its ends at the stitched vertices p, q. */
function pieceOf(src: Curve, t0: number, t1: number, id: string, p: P3, q: P3): Curve {
  const piece = curvePiece(src, Math.min(t0, t1), Math.max(t0, t1), id), c = t0 <= t1 ? piece : curveReversed(piece), cp = c.controlPoints.map(x => [...x] as P3);
  cp[0] = p; cp[cp.length - 1] = q;
  // (On [0, 1], as the kernel's other edges: a walk back along a coedge then ends on its domain, not an ulp off it.)
  const lo = c.knots[0], span = c.knots[c.knots.length - 1] - lo;
  return { ...c, id, controlPoints: cp, knots: c.knots.map((k, i) => i === c.knots.length - 1 ? 1 : (k - lo) / span) };
}
/** A curve as a NURBS edge: lines degree 1; arcs rational quadratic in spans of at most a quarter turn. */
function nurbs(k: Curve3, id: string, p: P3, q: P3, tol = 0, strict = false, endTol = tol): Curve {
  if (k.kind === 'line') return lineCurve(id, p, q);
  if (k.kind === 'param' && k.src) return pieceOf(k.src, k.t0, k.t1, id, p, q);
  if (k.kind === 'param') return fitCubic(k, id, p, q, tol, strict, endTol);
  const spans = Math.max(1, Math.ceil(k.sweep / (Math.PI / 2) - 1e-12)), dt = k.sweep / spans, w = Math.cos(dt / 2);
  const cp: P3[] = [p], wt = [1], knots = [0, 0, 0];
  for (let s = 0; s < spans; s++) {
    const mid = arcAt(k, dt * (s + 0.5)), ctr = add(k.c, scale(unit(sub(mid, k.c)), k.r / w));
    cp.push(ctr, s === spans - 1 ? q : arcAt(k, dt * (s + 1))); wt.push(w, 1);
    if (s < spans - 1) knots.push((s + 1) / spans, (s + 1) / spans);
  }
  knots.push(1, 1, 1);
  return { kind: 'curve', id, degree: 2, knots, controlPoints: cp, weights: wt };
}

const FIT_PIECES = 16; // 49 control points: within the legacy 64-point curve profile
const FIT_REFINEMENT_PIECES: readonly number[] = Object.freeze([21, 32, 64]); // 64, 97, 193 poles (within CadNurbsLimits.maxCurvePoles = 1024)
const FIT_MAX_DEPTH = 14;
type FitTangentMode = 'five-point' | 'catmull' | 'fd';
/** 3-point Gauss–Legendre nodes and weights on [0, 1] for exact oblique-line Green's integrals in cylinder domains. */
const GL3_U: readonly number[] = Object.freeze([0.11270166537925831, 0.5, 0.8872983346207417]);
const GL3_W: readonly number[] = Object.freeze([0.2777777777777778, 0.4444444444444444, 0.2777777777777778]);
/** A C¹ cubic Bézier chain through the curve (Hermite data at n + 1 points), adaptively refined when a single 16-span fit exceeds `tol`. */
function fitCubic(k: Extract<Curve3, { kind: 'param' }>, id: string, p: P3, q: P3, tol: number, strict = false, endTol = tol): Curve {
  let best = fitWith(k, id, p, q, FIT_PIECES, strict, strict ? 'five-point' : 'fd');
  if (!strict) return best.curve;
  if (best.endShift > Math.max(tol, endTol)) {
    throw new BrepError('GEOMETRY', `analytic Boolean: stitched parametric edge fit exceeds requested accuracy (t0=${k.t0}, t1=${k.t1}, achievedMM=${best.endShift}, requestedMM=${Math.max(tol, endTol)})`);
  }
  if (best.interiorError <= tol) return best.curve;
  const alt = fitWith(k, id, p, q, FIT_PIECES, true, 'catmull');
  if (alt.interiorError < best.interiorError) best = alt;
  if (best.interiorError <= tol) return best.curve;
  for (let ri = 0; ri < FIT_REFINEMENT_PIECES.length; ri++) {
    const n = FIT_REFINEMENT_PIECES[ri];
    const primary = fitWith(k, id, p, q, n, true, 'five-point');
    if (primary.interiorError < best.interiorError) best = primary;
    if (best.interiorError <= tol) return best.curve;
    const secondary = fitWith(k, id, p, q, n, true, 'catmull');
    if (secondary.interiorError < best.interiorError) best = secondary;
    if (best.interiorError <= tol) return best.curve;
  }
  throw new BrepError('GEOMETRY', `analytic Boolean: stitched parametric edge fit exceeds requested accuracy (t0=${k.t0}, t1=${k.t1}, achievedMM=${best.interiorError}, requestedMM=${tol})`);
}
/** Five-point first-derivative stencils (×12h) at a grid's two ends, next to them, and inside: the strict edge fit's tangents (D175, D182). */
const FIVE_POINT_START: readonly number[] = Object.freeze([-25, 48, -36, 16, -3]);
const FIVE_POINT_SECOND: readonly number[] = Object.freeze([-3, -10, 18, -6, 1]);
const FIVE_POINT_PENULTIMATE: readonly number[] = Object.freeze([-1, 6, -18, 10, 3]);
const FIVE_POINT_END: readonly number[] = Object.freeze([3, -16, 36, -48, 25]);
const FIVE_POINT_CENTRAL: readonly number[] = Object.freeze([1, -8, 0, 8, -1]);
function fitWith(
  k: Extract<Curve3, { kind: 'param' }>,
  id: string,
  p: P3,
  q: P3,
  n: number,
  strict = false,
  mode: FitTangentMode = strict ? 'five-point' : 'fd',
): { curve: Curve; error: number; interiorError: number; endShift: number; worstSpan: number } {
  const k0 = paramAt(k, 0), k1 = paramAt(k, 1);
  const dp = sub(p, k0), dq = sub(q, k1);
  const endShift = Math.max(len(dp), len(dq));
  const blendEnds = strict && endShift > 0;
  const at = (u: number): P3 => {
    if (u <= 0) return p;
    if (u >= 1) return q;
    const base = paramAt(k, u);
    return blendEnds ? add(base, add(scale(dp, 1 - u), scale(dq, u))) : base;
  };
  const h = 1e-6;
  const d = (u: number) => {
    const ua = Math.max(0, u - h), ub = Math.min(1, u + h);
    const a = blendEnds ? at(ua) : paramAt(k, ua), b = blendEnds ? at(ub) : paramAt(k, ub);
    return scale(sub(b, a), 1 / (ub - ua));
  };
  let handles: P3[] | undefined;
  if (mode !== 'fd') {
    const samples: P3[] = [];
    for (let i = 0; i <= n; i++) samples.push(at(i / n));
    handles = [];
    if (mode === 'five-point') {
      // Fourth-order five-point tangents on the actual Bezier grid. A handle is
      // (span / 3) * derivative: the grid spacing cancels to 1/36. Subtract the
      // local point before weighting, without dividing coordinate noise by 1e-6.
      // Reuse each handle on both sides of a node to retain the C1 chain.
      // (Plain loops, the stencils at module level: this runs per fitted edge, D182.)
      for (let i = 0; i <= n; i++) {
        const p0 = samples[i], start = Math.max(0, Math.min(n - 4, i - 2));
        const coefficients = i === 0 ? FIVE_POINT_START : i === 1 ? FIVE_POINT_SECOND : i === n - 1 ? FIVE_POINT_PENULTIMATE : i === n ? FIVE_POINT_END : FIVE_POINT_CENTRAL;
        let hx = 0, hy = 0, hz = 0;
        for (let j = 0; j < 5; j++) { const sq = samples[start + j], w = coefficients[j] / 36; hx += (sq[0] - p0[0]) * w; hy += (sq[1] - p0[1]) * w; hz += (sq[2] - p0[2]) * w; }
        handles.push([hx, hy, hz]);
      }
    } else {
      // Local second-order Bessel / Catmull-Rom tangents (1/6 of centered chord; 3-point one-sided at ends):
      // avoids 5-point Gibbs overshoot across piecewise C1 junctions in marched curves.
      for (let i = 0; i <= n; i++) {
        if (i === 0) {
          const s0 = samples[0], s1 = samples[1], s2 = samples[2];
          handles.push([(-3 * s0[0] + 4 * s1[0] - s2[0]) / 6, (-3 * s0[1] + 4 * s1[1] - s2[1]) / 6, (-3 * s0[2] + 4 * s1[2] - s2[2]) / 6]);
        } else if (i === n) {
          const sn = samples[n], sm1 = samples[n - 1], sm2 = samples[n - 2];
          handles.push([(3 * sn[0] - 4 * sm1[0] + sm2[0]) / 6, (3 * sn[1] - 4 * sm1[1] + sm2[1]) / 6, (3 * sn[2] - 4 * sm1[2] + sm2[2]) / 6]);
        } else {
          const prev = samples[i - 1], next = samples[i + 1];
          handles.push([(next[0] - prev[0]) / 6, (next[1] - prev[1]) / 6, (next[2] - prev[2]) / 6]);
        }
      }
    }
  }
  {
    const cp: P3[] = [at(0)], knots = [0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      const u0 = i / n, u1 = (i + 1) / n, P0 = at(u0), P1 = at(u1), du = (u1 - u0) / 3;
      let h0 = handles ? handles[i] : scale(d(u0), du);
      let h1 = handles ? handles[i + 1] : scale(d(u1), du);
      if (!handles) {
        // Guard finite-difference Hermite handles against derivative blow-up at grazing/sqrt branch points
        // (e.g. tangent cylinder×cylinder cusps where |d(u)| → ∞ and a huge handle creates a backwards loop).
        const chordVec = sub(P1, P0), chord = len(chordVec);
        if (len(h0) > 2 * chord) h0 = scale(chordVec, 1 / 3);
        if (len(h1) > 2 * chord) h1 = scale(chordVec, 1 / 3);
      }
      cp.push(add(P0, h0), sub(P1, h1), P1);
      if (i < n - 1) knots.push(u1, u1, u1);
    }
    knots.push(1, 1, 1, 1);
    const curve: Curve = { kind: 'curve', id, degree: 3, knots, controlPoints: cp, weights: cp.map(() => 1) };
    const ev = curveEvaluator(curve);
    let err = strict ? endShift : 0, interiorError = 0, worstSpan = Math.floor(n / 2), worstInterior = -1;
    for (let i = 0; i < n; i++) for (const f of INNER_QUARTERS) {
      const u = (i + f) / n, pt = ev(u);
      const interior = len(sub(pt, at(u)));
      if (interior > interiorError) interiorError = interior;
      if (interior > worstInterior) { worstInterior = interior; worstSpan = i; }
      const dRaw = endShift > 0 && strict ? len(sub(pt, paramAt(k, u))) : interior;
      if (dRaw > err) err = dRaw;
    }
    return { curve, error: err, interiorError, endShift, worstSpan };
  }
}
/** A parametric curve in pieces (adaptively subdividing its parameter range) each of which one fit holds within tol. */
function fitPieces(k: Curve3, tol: number, depth = 0, strict = false): Curve3[] {
  if (k.kind !== 'param') return [k];
  const p0 = k.at(k.t0), p1 = k.at(k.t1);
  let fit = fitWith(k, 'fit', p0, p1, FIT_PIECES, strict, strict ? 'five-point' : 'fd');
  if (fit.error <= tol) return [k];
  if (depth >= FIT_MAX_DEPTH || (!strict && depth >= 10)) {
    for (let ri = 0; ri < FIT_REFINEMENT_PIECES.length; ri++) {
      const n = FIT_REFINEMENT_PIECES[ri];
      const refined = fitWith(k, 'fit', p0, p1, n, strict, strict ? 'five-point' : 'catmull');
      if (refined.error < fit.error) fit = refined;
      if (fit.error <= tol) return [k];
      const alt = fitWith(k, 'fit', p0, p1, n, strict, strict ? 'catmull' : 'fd');
      if (alt.error < fit.error) fit = alt;
      if (fit.error <= tol) return [k];
    }
    if (!strict) return [k];
    throw new BrepError('GEOMETRY', `analytic Boolean: parametric edge fit did not meet the requested accuracy (t0=${k.t0}, t1=${k.t1}, depth=${depth}, achievedMM=${fit.error}, requestedMM=${tol})`);
  }
  const splitFrac = depth >= 6 ? Math.min(0.75, Math.max(0.25, (fit.worstSpan + 0.5) / FIT_PIECES)) : 0.5;
  const m = k.t0 + (k.t1 - k.t0) * splitFrac;
  return [...fitPieces({ ...k, t1: m }, tol, depth + 1, strict), ...fitPieces({ ...k, t0: m }, tol, depth + 1, strict)];
}

/** A region's boundary length (exact for lines and arcs; 16 chords for general curves). */
function regionLength(region: CurveRegion2): number {
  let total = 0;
  for (const ring of regionRings(region)) for (const g of ring) {
    if (g.kind === 'line') { total += Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]); continue; }
    if (g.kind === 'arc') { total += Math.abs(g.sweep) * g.r; continue; }
    let last = segAtAny(g, 0);
    for (let k = 1; k <= 16; k++) { const q = segAtAny(g, k / 16); total += Math.hypot(q[0] - last[0], q[1] - last[1]); last = q; }
  }
  return total;
}

/** Conservative O(edges) check directly on input B-rep loops that a frozen face keeps its loops 1:1 without ringsOf(). */
function frozenFaceKeepsLoops(
  surf: Surf,
  L: readonly (readonly Brep['coedges'][number][])[],
  R: { edges: Map<string, Brep['edges'][number]>; vertices: Map<string, Brep['vertices'][number]> },
  tol: number,
  exactEdges: boolean,
): boolean {
  if (surf.kind === 'cylinder' && surf.mappedChord) return false;
  if (surf.kind === 'nurbs' && (!exactEdges || surf.poles.length > 0)) return false;
  const minChord = 2 * tol;
  for (let i = 0; i < L.length; i++) {
    const loop = L[i];
    for (let j = 0; j < loop.length; j++) {
      const e = R.edges.get(loop[j].edge)!;
      if (e.vertices[0] === e.vertices[1]) return false;
      const p0 = R.vertices.get(e.vertices[0])!.point as P3;
      const p1 = R.vertices.get(e.vertices[1])!.point as P3;
      if (!(len(sub(p0, p1)) > minChord)) return false;
      // On a plane, a degree-2 edge slightly tilted off the plane maps as a fitted curve rather than an exact arc.
      if (surf.kind === 'plane' && e.curve.degree === 2) {
        const cps = e.curve.controlPoints;
        for (let ci = 0; ci < cps.length; ci++) {
          if (Math.abs(dot(sub(cps[ci], surf.o), surf.n)) > tol) return false;
        }
      }
      // On a cylinder, only axis-aligned generators (degree 1) and cross-section arcs (degree 2, constant axial height)
      // map to exact 1:1 segments; short chords or tilted curves can split during rebuild.
      if (surf.kind === 'cylinder') {
        if (e.curve.degree === 1 && e.curve.controlPoints.length === 2) {
          const d = sub(p1, p0), axial = dot(d, surf.a);
          if (len(sub(d, scale(surf.a, axial))) > Math.max(tol, 1e-9 * surf.r)) return false;
        } else if (e.curve.degree === 2) {
          const cps = e.curve.controlPoints, h0 = dot(cps[0], surf.a);
          for (let ci = 1; ci < cps.length; ci++) {
            if (Math.abs(dot(cps[ci], surf.a) - h0) > tol) return false;
          }
        } else {
          return false;
        }
      }
    }
  }
  return true;
}

/** `names`: per piece, its face's name as given (a face split keeps every other face's name exactly, D149). */
/**
 * Each edge whose uses fall in separate lumps (pieces joined through edges used once each way), exactly one forward
 * and one reversed use in each lump: every further lump's uses move to a copy of the edge.
 */
function splitTouchingEdges(loops: { edge: string; sense: string; index: number }[][][], edges: { id: string }[], id: string, count: number): void {
  const uses = new Map<number, { piece: number; use: { edge: string; sense: string; index: number } }[]>();
  loops.forEach((ls, pi) => { for (const ring of ls) for (const u of ring) { const l = uses.get(u.index); if (l) l.push({ piece: pi, use: u }); else uses.set(u.index, [{ piece: pi, use: u }]); } });
  const root = Array.from({ length: count }, (_, i) => i), find = (x: number): number => { while (root[x] !== x) x = root[x] = root[root[x]]; return x; };
  for (const l of uses.values()) if (l.length === 2 && l[0].use.sense !== l[1].use.sense) root[find(l[0].piece)] = find(l[1].piece);
  for (const [edge, incidences] of uses) {
    if (incidences.length < 4 || incidences.length % 2 !== 0) continue;
    const byComponent = new Map<number, typeof incidences>();
    for (const incidence of incidences) {
      const component = find(incidence.piece), group = byComponent.get(component);
      if (group) group.push(incidence);
      else byComponent.set(component, [incidence]);
    }
    const groups = Array.from(byComponent.values());
    if (groups.length !== incidences.length / 2 ||
      groups.some(group => group.length !== 2 || group[0].use.sense === group[1].use.sense)) continue;
    for (let i = 1; i < groups.length; i++) {
      const index = edges.length, copy = Object.assign({}, edges[edge], { id: `${id}_e${index}` });
      edges.push(copy);
      for (const { use } of groups[i]) {
        use.edge = copy.id;
        use.index = index;
      }
    }
  }
}
/**
 * A loop's uses of one edge out and straight back (consecutive, either sense first, round its end) taken out, again until
 * none (or `keep` uses are left). With a cylinder's face, an edge on its seam stays: the face meets it both ways.
 */
function unspike(ring: { index: number; sense: string }[], keep: number, seamOf?: { surf: Surf }, edges?: readonly { k?: Curve3; mid?: P3; curve?: Curve }[], seamTol = 0): void {
  for (let again = true; again && ring.length >= Math.max(2, keep);) {
    again = false;
    for (let i = 0; i < ring.length && ring.length >= Math.max(2, keep); i++) {
      const j = (i + 1) % ring.length;
      if (ring[i].index !== ring[j].index || ring[i].sense === ring[j].sense) continue;
      if (seamOf && edges) {
        const rec = edges[ring[i].index];
        const mid = rec.mid ?? (rec.mid = midOf(rec.k ?? (rec.k = curve3(rec.curve!, true))));
        if (onFaceSeam(seamOf, mid, seamTol)) continue;
      }
      if (j > i) ring.splice(i, 2); else { ring.splice(i, 1); ring.splice(0, 1); }
      again = true; break;
    }
  }
}
/** A point a face's loops pass at two distinct vertices (within `tol` of each other), or null. */
function twicePassed(rings: readonly (readonly { index: number; sense: string }[])[], edgeList: readonly { vertices: readonly [string, string] }[], vertexPoints: ReadonlyMap<string, P3>, tol: number): P3 | null {
  const seen = new Set<string>(), pts: P3[] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length; i++) {
      const u = ring[i], v = edgeList[u.index].vertices, vid = u.sense === 'forward' ? v[0] : v[1];
      if (seen.has(vid)) continue;
      seen.add(vid);
      const pt = vertexPoints.get(vid);
      if (pt) pts.push(pt);
    }
  }
  const n = pts.length;
  if (n < 2) return null;
  if (n <= 16) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (len(sub(pts[i], pts[j])) <= tol) return pts[i];
    return null;
  }
  const hash = new SpatialHash3(tol > 0 ? tol * 4 : 1e-6);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const match = hash.findFirstInRadius(p[0], p[1], p[2], tol, k => len(sub(pts[k], p)) <= tol);
    if (match >= 0) return pts[match];
    hash.insert(p[0], p[1], p[2], i);
  }
  return null;
}
/** Whether x lies on a cylinder face's seam (θ = ref ± π), within seamTol along its wall. */
function onCylinderSeam(f: { surf: Surf }, x: P3, seamTol: number): boolean {
  const s = f.surf; if (s.kind !== 'cylinder') return false;
  const d = sub(x, s.c), th = Math.atan2(dot(d, s.e2), dot(d, s.e1));
  return (Math.PI - Math.abs(wrap(th - s.ref))) * s.r <= seamTol;
}
/** Whether x lies on a face's closed periodic seam where the same face meets both sides of the edge. */
function onFaceSeam(f: { surf: Surf }, x: P3, seamTol: number): boolean {
  if (f.surf.kind === 'cylinder') return onCylinderSeam(f, x, seamTol);
  if (f.surf.kind !== 'nurbs') return false;
  const s = f.surf;
  const closesU = INNER_QUARTERS.every(t => len(sub(s.ev(s.U[0], s.V[0] + t * (s.V[1] - s.V[0])), s.ev(s.U[1], s.V[0] + t * (s.V[1] - s.V[0])))) <= seamTol);
  const closesV = INNER_QUARTERS.every(t => len(sub(s.ev(s.U[0] + t * (s.U[1] - s.U[0]), s.V[0]), s.ev(s.U[0] + t * (s.U[1] - s.U[0]), s.V[1]))) <= seamTol);
  if (!closesU && !closesV) return false;
  const p = nurbsParam(s, x);
  if (closesU && len(sub(s.ev(s.U[0], p[1]), x)) <= seamTol) return true;
  if (closesV && len(sub(s.ev(p[0], s.V[0]), x)) <= seamTol) return true;
  return false;
}
/**
 * Hierarchically sorts indices by 3D coordinates (x, then y, then z) using transitive gap clustering
 * within `eps` on each axis so tied groups advance strictly to the next axis without comparator non-transitivity.
 */
function clusterSortAxis(
  indices: readonly number[],
  coordsOf: (i: number) => P3,
  axis: number,
  eps: number,
  fallback?: (group: readonly number[]) => number[],
): number[] {
  if (indices.length <= 1) return [...indices];
  const sorted = [...indices].sort((a, b) => coordsOf(a)[axis] - coordsOf(b)[axis]);
  if (axis >= 2 && !fallback) return sorted;
  const out: number[] = [];
  let start = 0;
  for (let k = 1; k <= sorted.length; k++) {
    if (k < sorted.length && coordsOf(sorted[k])[axis] - coordsOf(sorted[k - 1])[axis] <= eps) continue;
    const group = sorted.slice(start, k);
    if (group.length > 1) {
      const resolved = axis < 2 ? clusterSortAxis(group, coordsOf, axis + 1, eps, fallback) : fallback!(group);
      for (let j = 0; j < resolved.length; j++) out.push(resolved[j]);
    } else out.push(group[0]);
    start = k;
  }
  return out;
}
/** A kept piece that is an input face as it was (`frozen`): its loops and edges are taken from its B-rep, not rebuilt. */
export interface FrozenFace { readonly face: BrepFaceRecord; readonly brep: Brep }
type BrepFaceRecord = Brep['faces'][number];
/** Interior fractions at which the two sides of a lens are checked against each other, both ways (#30866). */
const LENS_SAMPLES: readonly number[] = Object.freeze([0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]);
const LENS_KEY_STRIDE = 67108864;

/**
 * Collapses each thin lens left open by a Boolean (#30866): two edges between the same two vertices, each used once, by
 * two different faces, run opposite ways, and within `lensTol` (tolA + tolB) of each other at every sample both ways,
 * become one edge used once each way. A pair apart by more is left (the rollback guard). Returns how many collapsed.
 */
function collapseThinLensEdges(
  edges: readonly { readonly id: string; readonly v: readonly [number, number] }[],
  loops: readonly (readonly { edge: string; sense: 'forward' | 'reversed'; index: number }[][])[],
  useCount: Int32Array, usePiece0: Int32Array, usePiece1: Int32Array, useSense0: Int8Array, useSense1: Int8Array,
  fwdCount: Int32Array, revCount: Int32Array,
  curveOf: (e: number) => Curve3, lensTol: number,
): number {
  const once = new Map<number, number[]>();
  for (let e = 0; e < edges.length; e++) {
    if (useCount[e] !== 1) continue;
    const a = edges[e].v[0], b = edges[e].v[1];
    if (a === b) continue;
    const key = (a < b ? a : b) * LENS_KEY_STRIDE + (a < b ? b : a), list = once.get(key);
    if (list) list.push(e); else once.set(key, [e]);
  }
  const from = (e: number) => (useSense0[e] > 0 ? edges[e].v[0] : edges[e].v[1]);
  let n = 0;
  for (const list of once.values()) {
    if (list.length !== 2) continue;
    const keep = list[0], drop = list[1];
    if (usePiece0[keep] === usePiece0[drop] || from(keep) === from(drop)) continue;
    const kk = curveOf(keep), kd = curveOf(drop);
    if (!LENS_SAMPLES.every(u => onCurve(kk, pointOf(kd, u), lensTol) !== null && onCurve(kd, pointOf(kk, u), lensTol) !== null)) continue;
    // drop's one use, from its start to keep's start, onto keep: keep is then run once each way.
    const pi = usePiece0[drop], start = from(drop), sense: 'forward' | 'reversed' = edges[keep].v[0] === start ? 'forward' : 'reversed';
    for (const ring of loops[pi]) for (let k = 0; k < ring.length; k++) if (ring[k].index === drop) ring[k] = { edge: edges[keep].id, sense, index: keep };
    const sgn = sense === 'forward' ? 1 : -1;
    usePiece1[keep] = pi; useSense1[keep] = sgn; useCount[keep] = 2;
    if (sgn > 0) fwdCount[keep]++; else revCount[keep]++;
    useCount[drop] = 0; fwdCount[drop] = 0; revCount[drop] = 0;
    n++;
  }
  return n;
}

export function stitch(pieces: Piece[], id: string, tols: BooleanTolerances, exactEdges = false, inputTol = 0, names?: readonly (string | undefined)[], edgeFitTolerance?: number, frozen?: ReadonlyMap<Piece, FrozenFace>, trace?: BooleanFaceSourceTrace, nonManifold: NonManifoldMode | 'sheet' = 'refuse'): Brep {
  // (Frozen faces — far from the other operand, kept whole — keep their input loops; their edges are put in first, and a
  // neighbour's boundary along one finds it as a copy of a curve is found. If that does not close up, the whole is rebuilt.)
  if (frozen?.size) { try { return stitchWith(pieces, id, tols, exactEdges, inputTol, names, edgeFitTolerance, frozen, trace, nonManifold); } catch (e) { if (!(e instanceof BrepError)) throw e; } }
  return stitchWith(pieces, id, tols, exactEdges, inputTol, names, edgeFitTolerance, undefined, trace, nonManifold);
}
function stitchWith(pieces: Piece[], id: string, tols: BooleanTolerances, exactEdges = false, inputTol = 0, names?: readonly (string | undefined)[], edgeFitTolerance?: number, frozen?: ReadonlyMap<Piece, FrozenFace>, trace?: BooleanFaceSourceTrace, nonManifold: NonManifoldMode | 'sheet' = 'refuse'): Brep {
  const tol = tols.baseTol, { solveTol, edgeFitTol, curveSnapTol, vertexMergeTol, marchTol, broadPhasePadTol } = tols;
  const frozenAt = pieces.map(p => frozen?.get(p) ?? null);
  // Vertices merge a little more loosely than curves are fitted: an edge meeting a surface it touches
  // (a double root, as where a fillet meets a sloping side) lands within √ε of its true point.
  const set = new PointSet3(vertexMergeTol);
  // A closed curve (a full circle as one edge) starts and ends at one vertex: split it in halves.
  const open = (k: Curve3): Curve3[] => {
    if (len(sub(startOf(k), endOf(k))) > tol) return [k];
    if (k.kind === 'arc') return [{ ...k, sweep: k.sweep / 2 }, { ...k, u: unit(sub(arcAt(k, k.sweep / 2), k.c)), sweep: k.sweep / 2 }];
    if (k.kind === 'param') { const m = (k.t0 + k.t1) / 2; return [{ ...k, t1: m }, { ...k, t0: m }]; }
    return [k];
  };
  // Curves of no length (a domain side at a pole) are not edges.
  const point = (k: Curve3) => [0.25, 0.5, 0.75, 1].every(u => len(sub(pointOf(k, u), startOf(k))) <= tol);
  // (A piece of an input edge's own curve stays that curve: no fit, D90.)
  const fitTol = edgeFitTolerance ?? edgeFitTol;
  const ringsOf = (p: Piece) => regionRings(p.region).map(r => r.flatMap(g => { const k = curve3Of(p.face, g, solveTol); return point(k) ? [] : open(exactEdges && k.kind === 'param' && k.exact ? exactly(k, solveTol) : k).flatMap(x => x.kind === 'param' && x.src ? [x] : fitPieces(x, fitTol, 0, edgeFitTolerance !== undefined)); }));
  // (A frozen face's input records, its loops outer first.)
  const recordsOf = new Map<Brep, { edges: Map<string, Brep['edges'][number]>; vertices: Map<string, Brep['vertices'][number]>; loops: Map<string, Brep['loops'][number]>; coedges: Map<string, Brep['coedges'][number]> }>();
  const records = (b: Brep) => { let r = recordsOf.get(b); if (!r) { r = { edges: new Map(b.edges.map(e => [e.id, e])), vertices: new Map(b.vertices.map(v => [v.id, v])), loops: new Map(b.loops.map(l => [l.id, l])), coedges: new Map(b.coedges.map(c => [c.id, c])) }; recordsOf.set(b, r); } return r; };
  const loopsOf = new Map<FrozenFace, Brep['coedges'][number][][]>();
  const frozenLoops = (z: FrozenFace) => { let L = loopsOf.get(z); if (!L) { const R = records(z.brep), outer = z.face.loops.find(l => R.loops.get(l)!.kind === 'outer')!; L = [outer, ...z.face.loops.filter(l => l !== outer)].map(l => R.loops.get(l)!.coedges.map(c => R.coedges.get(c)!)); loopsOf.set(z, L); } return L; };
  // (A frozen face stays frozen only where its rebuilt boundary would be its input loops one for one — no curve left out,
  // halved or fitted in pieces — so the result's edges are the full rebuild's.)
  const rings = pieces.map((p, pi) => {
    const z = frozenAt[pi];
    if (!z) return ringsOf(p);
    const L = frozenLoops(z);
    if (edgeFitTolerance === undefined && frozenFaceKeepsLoops(p.face.surf, L, records(z.brep), tol, exactEdges)) return [];
    const rs = ringsOf(p);
    if (rs.length !== L.length || rs.some((r, i) => r.length !== L[i].length)) { frozenAt[pi] = null; return rs; }
    return [];
  });
  // (Frozen faces' vertices go in as their pieces come, at their input points. Non-frozen curve endpoint IDs are cached
  // in ringEnds so alias merging and loop building avoid redundant startOf/endOf + PointSet3.find calls.)
  const addedVertex = new Map<Brep, Set<string>>();
  const ringEnds: (Int32Array[] | null)[] = new Array(rings.length);
  for (let pi = 0; pi < rings.length; pi++) {
    const z = frozenAt[pi];
    if (z) {
      ringEnds[pi] = null;
      const R = records(z.brep); let seen = addedVertex.get(z.brep); if (!seen) { seen = new Set(); addedVertex.set(z.brep, seen); }
      for (const loop of frozenLoops(z)) for (const c of loop) for (const v of R.edges.get(c.edge)!.vertices) if (!seen.has(v)) { seen.add(v); set.add(R.vertices.get(v)!.point as P3); }
      continue;
    }
    const ps = rings[pi];
    const re: Int32Array[] = new Array(ps.length);
    for (let ri = 0; ri < ps.length; ri++) {
      const ring = ps[ri], ev = new Int32Array(ring.length * 2);
      for (let ki = 0; ki < ring.length; ki++) {
        const k = ring[ki];
        ev[ki * 2] = set.add(startOf(k));
        ev[ki * 2 + 1] = set.add(endOf(k));
      }
      re[ri] = ev;
    }
    ringEnds[pi] = re;
  }
  const P = set.points;
  // Consecutive pieces of one ring meet at one vertex: a traced curve's end lands within its tracing
  // tolerance of the exact curve it meets, more loosely than vertices merge.
  const alias = new Int32Array(P.length);
  for (let i = 0; i < P.length; i++) alias[i] = i;
  const canon = (i: number): number => { while (alias[i] !== i) i = alias[i] = alias[alias[i]]; return i; };
  for (let pi = 0; pi < rings.length; pi++) {
    const re = ringEnds[pi];
    if (!re) continue;
    for (let ri = 0; ri < re.length; ri++) {
      const ev = re[ri], rLen = ev.length >> 1;
      for (let i = 0; i < rLen; i++) {
        const nextI = i + 1 < rLen ? i + 1 : 0;
        const a = canon(ev[i * 2 + 1]), b = canon(ev[nextI * 2]);
        if (a !== b && len(sub(P[a], P[b])) <= marchTol) alias[b] = a;
      }
    }
  }
  const vertexOf = (x: P3) => canon(set.find(x));
  // Split at every vertex lying on a curve (T-junctions between neighbouring pieces).
  const edges: { id: string; k?: Curve3; v: [number, number]; mid?: P3; by: number; curve?: Curve }[] = [], between = new Map<number, number[]>();
  const edgeCurveOf = (rec: { k?: Curve3; curve?: Curve }): Curve3 => rec.k ?? (rec.k = curve3(rec.curve!, true));
  const edgeMidOf = (rec: { k?: Curve3; mid?: P3; curve?: Curve }): P3 => rec.mid ?? (rec.mid = midOf(edgeCurveOf(rec)));
  // (A traced curve met again by the piece that made it is two curves within the tolerance of each other — a lens the
  // inputs' graze left, collapsed into one edge used both ways by one face. Such a result is checked strictly before it
  // is returned: RB K9, D186. A seam met twice only adds that check.)
  let piece = -1, collapsed = 0;
  const EDGE_KEY_STRIDE = 67108864;
  const edgeOf = (k: Curve3, a: number, b: number) => {
    const lo = a < b ? a : b, hi = a < b ? b : a, key = lo * EDGE_KEY_STRIDE + hi, list = between.get(key);
    // The same curve from either face: a parametric piece's midpoint depends on the face that
    // parametrized it, so it is looked for on the other copy rather than compared.
    // A traced curve is within its tracing tolerance of the exact one it copies.
    let e = -1;
    let mid: P3 | undefined;
    if (list !== undefined) {
      const kLoose = k.kind === 'param' && !k.exact;
      for (let li = 0; li < list.length; li++) {
        const i = list[li], ek = edgeCurveOf(edges[i]);
        const eps = kLoose || (ek.kind === 'param' && !ek.exact) ? marchTol : curveSnapTol;
        if (mid === undefined) mid = midOf(k);
        const em = edgeMidOf(edges[i]);
        if (hypotWithin3(em[0] - mid[0], em[1] - mid[1], em[2] - mid[2], eps) || onCurve(ek, mid, eps) !== null) {
          e = i;
          break;
        }
      }
    }
    if (e < 0) {
      e = edges.length;
      edges.push(mid !== undefined ? { id: `${id}_e${e}`, k, v: [a, b], mid, by: piece } : { id: `${id}_e${e}`, k, v: [a, b], by: piece });
      if (list) list.push(e); else between.set(key, [e]);
    } else if (edges[e].by === piece && (k.kind === 'param' || edgeCurveOf(edges[e]).kind === 'param')) collapsed++;
    return { edge: edges[e].id, sense: (edges[e].v[0] === a ? 'forward' : 'reversed') as 'forward' | 'reversed', index: e };
  };
  // (Frozen faces' edges first, each once: their input curves, between their vertices; k/mid materialized lazily on collision.)
  const frozenEdge = new Map<Brep, Map<string, number>>();
  pieces.forEach((_, pi) => {
    const z = frozenAt[pi]; if (!z) return;
    const R = records(z.brep); let seen = frozenEdge.get(z.brep); if (!seen) { seen = new Map(); frozenEdge.set(z.brep, seen); }
    for (const loop of frozenLoops(z)) for (const c of loop) {
      if (seen.has(c.edge)) continue;
      const e = R.edges.get(c.edge)!, a = vertexOf(R.vertices.get(e.vertices[0])!.point as P3), b = vertexOf(R.vertices.get(e.vertices[1])!.point as P3);
      if (a === b) throw new BrepError('TOPOLOGY', 'analytic Boolean: a frozen face has a closed edge');
      const i = edges.length, lo = a < b ? a : b, hi = a < b ? b : a, key = lo * EDGE_KEY_STRIDE + hi, list = between.get(key);
      edges.push({ id: `${id}_e${i}`, v: [a, b], by: -1, curve: e.curve });
      if (list) list.push(i); else between.set(key, [i]);
      seen.set(c.edge, i);
    }
  });
  // (Only the vertices in a curve's box can lie on it: a 3D point BVH over P, so flat/elongated bodies are O(log V).)
  const vertexBvh = buildVertexBvh(P), nearHits: number[] = [];
  const loops = rings.map((ps, pi) => {
    const z = frozenAt[pi];
    if (z) {
      const fMap = frozenEdge.get(z.brep)!;
      return frozenLoops(z).map(loop => loop.map(c => { const i = fMap.get(c.edge)!; return { edge: edges[i].id, sense: c.sense, index: i }; }));
    }
    piece = pi;
    const re = ringEnds[pi]!;
    return ps.map((ring, ri) => {
      const ev = re[ri];
      const out: ReturnType<typeof edgeOf>[] = [];
      for (let ki = 0; ki < ring.length; ki++) {
        const k = ring[ki], a = canon(ev[ki * 2]), b = canon(ev[ki * 2 + 1]);
        const hits = nearCurve(vertexBvh, k, tol, nearHits);
        let stops: { t: number; v: number }[] | null = null;
        for (let hi = 0; hi < hits.length; hi++) {
          const v = hits[hi];
          if (v === a || v === b || alias[v] !== v) continue;
          const t = onCurve(k, P[v], tol);
          if (t !== null) {
            if (stops === null) stops = [{ t: 0, v: a }];
            stops.push({ t, v });
          }
        }
        if (stops === null) {
          if (a !== b) out.push(edgeOf(part(k, 0, 1, P[a], P[b]), a, b));
        } else {
          stops.sort((x, y) => x.t - y.t);
          stops.push({ t: 1, v: b });
          for (let i = 0; i + 1 < stops.length; i++) {
            if (stops[i].v !== stops[i + 1].v) out.push(edgeOf(part(k, stops[i].t, stops[i + 1].t, P[stops[i].v], P[stops[i + 1].v]), stops[i].v, stops[i + 1].v));
          }
        }
      }
      return out;
    });
  });
  // (A planar piece's loop that runs out along an edge and straight back along it — a cut ending inside the face, the tip
  // it cut off too small to keep — bounds nothing there: both uses go, and the edge with them; a hole that is nothing
  // else — a slit where a body touches the face along a line — goes whole. Planes, and cylinders off their seam: a seam
  // of a periodic face is met both ways, a cone's even one after the other at its apex. L4 fuzz seed 20261024 #41,
  // 20261023 #149, D201. On a cylinder: a ruling lying along another face's edge cut the wall there and divided nothing,
  // a slit up the wall; the commutativity check's 20261024 #96, D273.)
  loops.forEach((ls, pi) => {
    const f = pieces[pi].face;
    if (frozenAt[pi]) return;
    ls.forEach((ring, k) => unspike(ring, k > 0 ? 0 : 3, f.surf.kind !== 'plane' ? f : undefined, edges, marchTol));
    for (let k = ls.length - 1; k > 0; k--) if (!ls[k].length) ls.splice(k, 1);
  });
  const keepNonManifold = nonManifold === 'keep';
  const sheetMode = nonManifold === 'sheet';
  // (Lumps touching along a curve: its edge uses are paired by lump — the pieces joined through every edge used once
  // each way — and every further lump's pair gets an edge of its own, so each lump is a body on its own, as lumps apart
  // are. In `nonManifold: 'keep'` mode, keep shared 2k-use edges intact for general bodies (#9).)
  if (!keepNonManifold && !sheetMode) splitTouchingEdges(loops, edges, id, pieces.length);
  // Vertices: one per disc of faces around a point in solid/split modes; shared geometric vertex in `keep` mode (#9).
  const vSlots = edges.length * 2;
  const vparent = new Int32Array(vSlots);
  for (let i = 0; i < vSlots; i++) vparent[i] = i;
  const vfind = (x: number): number => { while (vparent[x] !== x) x = vparent[x] = vparent[vparent[x]]; return x; };
  const slotOf = (p: number, e: number): number => (p === edges[e].v[0] ? (e << 1) : (e << 1) | 1);
  if (!keepNonManifold) {
    for (let pi = 0; pi < loops.length; pi++) {
      const ls = loops[pi];
      for (let li = 0; li < ls.length; li++) {
        const ring = ls[li], rLen = ring.length;
        for (let k = 0; k < rLen; k++) {
          const u = ring[k], n = ring[k + 1 < rLen ? k + 1 : 0];
          const uv = edges[u.index].v, nv = edges[n.index].v;
          const pu = u.sense === 'forward' ? uv[1] : uv[0];
          const pn = n.sense === 'forward' ? nv[0] : nv[1];
          const ra = vfind(slotOf(pu, u.index)), rb = vfind(slotOf(pn, n.index));
          if (ra !== rb) vparent[ra] = rb;
        }
      }
    }
  }
  const vertexIds = new Array<string | undefined>(keepNonManifold ? P.length : vSlots), vertexList: { id: string; point: P3 }[] = [];
  const vertexAt = (p: number, e: number) => {
    const r = keepNonManifold ? p : vfind(slotOf(p, e));
    let v = vertexIds[r];
    if (v === undefined) { v = `${id}_v${vertexList.length}`; vertexIds[r] = v; vertexList.push({ id: v, point: P[p] }); }
    return v;
  };
  // Every edge is used once in each direction (or 2k balanced uses in `keep` mode).
  const edgeLen = edges.length;
  const useCount = new Int32Array(edgeLen);
  const fwdCount = new Int32Array(edgeLen);
  const revCount = new Int32Array(edgeLen);
  const usePiece0 = new Int32Array(edgeLen), usePiece1 = new Int32Array(edgeLen);
  const useSense0 = new Int8Array(edgeLen), useSense1 = new Int8Array(edgeLen);
  for (let pi = 0; pi < loops.length; pi++) {
    const ls = loops[pi];
    for (let li = 0; li < ls.length; li++) {
      const ring = ls[li];
      for (let k = 0; k < ring.length; k++) {
        const u = ring[k], idx = u.index, cnt = useCount[idx], sgn = u.sense === 'forward' ? 1 : -1;
        if (cnt === 0) { usePiece0[idx] = pi; useSense0[idx] = sgn; }
        else if (cnt === 1) { usePiece1[idx] = pi; useSense1[idx] = sgn; }
        useCount[idx] = cnt + 1;
        if (sgn > 0) fwdCount[idx]++; else revCount[idx]++;
      }
    }
  }
  // (#30866: the two sides of a lens thinner than the two operands' curve tolerances together — two edges between the
  // same two vertices, each used once, by two faces, run opposite ways, and lying within tolA + tolB of each other all
  // along — are collapsed into one edge used both ways, rather than refused as an open edge. The rollback guard: a pair
  // apart anywhere by more than that is left as it is (and refused below), and a collapsed result is checked strictly
  // before it is returned, as the merged slivers above are.)
  if (!keepNonManifold && !sheetMode) collapsed += collapseThinLensEdges(edges, loops, useCount, usePiece0, usePiece1, useSense0, useSense1, fwdCount, revCount, e => edgeCurveOf(edges[e]), 2 * Math.max(curveSnapTol, inputTol));
  let hasNonManifoldEdge = false;
  for (let e = 0; e < edgeLen; e++) {
    const cnt = useCount[e];
    if (cnt === 0) continue;
    if (keepNonManifold) {
      if (cnt < 2 || cnt % 2 !== 0 || fwdCount[e] !== revCount[e]) {
        throw new StitchIncidenceError(`analytic Boolean: the result has an open or unbalanced edge (edge ${e} from ${P[edges[e].v[0]].map(x => +x.toFixed(4))} to ${P[edges[e].v[1]].map(x => +x.toFixed(4))} has ${cnt} uses: fwd ${fwdCount[e]}, rev ${revCount[e]})`);
      }
      if (cnt > 2) hasNonManifoldEdge = true;
    } else if (sheetMode) {
      if (cnt > 2 || (cnt === 2 && useSense0[e] === useSense1[e])) {
        throw new StitchIncidenceError(`analytic Boolean: the result is not a manifold sheet (edge ${e} from ${P[edges[e].v[0]].map(x => +x.toFixed(4))} to ${P[edges[e].v[1]].map(x => +x.toFixed(4))} has ${cnt} uses)`);
      }
    } else if (cnt !== 2 || useSense0[e] === useSense1[e]) {
      throw new StitchIncidenceError(`analytic Boolean: the result is not a manifold solid (edge ${e} from ${P[edges[e].v[0]].map(x => +x.toFixed(4))} to ${P[edges[e].v[1]].map(x => +x.toFixed(4))} has ${cnt} uses; the inputs touch along an edge or at a vertex)`);
    }
  }
  // Shells by connectivity, signed volume by the divergence theorem (exact on these pieces).
  const root = new Int32Array(pieces.length);
  for (let i = 0; i < pieces.length; i++) root[i] = i;
  const find = (x: number): number => { while (root[x] !== x) x = root[x] = root[root[x]]; return x; };
  for (let e = 0; e < edgeLen; e++) if (useCount[e] === 2) root[find(usePiece0[e])] = find(usePiece1[e]);
  const volume = (pi: number) => {
    const p = pieces[pi], s = p.face.surf, region = p.region;
    if (s.kind === 'plane') return dot(s.n, s.o) * regionArea(region) / 3;
    if (s.kind === 'nurbs') {
      // Tetrahedra from the origin over the piece triangulated in its domain (the shell's sign and size).
      const sample = (r: readonly CurveSegment2[]) => r.flatMap(g => Array.from({ length: 16 }, (_, k) => segAtAny(g, k / 16)));
      let outer = sample(region.outer), holes = region.holes.map(sample);
      let area = 0; for (let i = 0; i < outer.length; i++) { const a = outer[i], b = outer[(i + 1) % outer.length]; area += a[0] * b[1] - b[0] * a[1]; }
      const flip = area < 0; if (flip) { outer = outer.slice().reverse(); holes = holes.map(h => h.slice().reverse()); }
      const pts = outer.concat(holes.flat()).map(q => to3(p.face, q)); let v = 0;
      for (const [a, b, c] of triangulatePinched(outer, holes, tol)) v += dot(pts[a], cross(pts[b], pts[c])) / 6;
      return flip ? -v : v;
    }
    // ∫ x·n dA over the piece by Green's theorem in (U, V): ∮ F(U) dV for lines, arcs, and parametric curves.
    const cperpA = dot(s.c, s.e1), cperpB = dot(s.c, s.e2);
    const F = (U: number) => { const th = U / (s.s * s.r); return s.s * s.r * (cperpA * Math.sin(th) - cperpB * Math.cos(th)) + s.r * U; };
    const G = (U: number) => { const th = U / (s.s * s.r); return s.r * s.r * (-cperpA * Math.cos(th) - cperpB * Math.sin(th)) + 0.5 * s.r * U * U; };
    let acc = 0;
    for (const ring of [region.outer, ...region.holes]) for (const g of ring) {
      if (g.kind === 'line') {
        const dv = g.b[1] - g.a[1];
        if (dv === 0) continue;
        const du = g.b[0] - g.a[0];
        if (Math.abs(du) <= 1e-12 * Math.max(1, s.r)) acc += F(0.5 * (g.a[0] + g.b[0])) * dv;
        else if (Math.abs(du) >= 1e-3 * s.r) acc += (dv / du) * (G(g.b[0]) - G(g.a[0]));
        else {
          for (let qi = 0; qi < 3; qi++) acc += F(g.a[0] + du * GL3_U[qi]) * dv * GL3_W[qi];
        }
      } else if (g.kind === 'curve' && g.f.into) {
        // Fast 4-piece × 8-point Gauss divergence integral for shell sign/volume (exact to <1e-12 on smooth curves).
        const fInto = g.f.into, gt0 = g.t0, gdt = g.t1 - gt0;
        const piecesN = 4, h = 1e-6;
        for (let k = 0; k < piecesN; k++) {
          for (let gi = 0; gi < VOL_GL8.length; gi++) {
            const u = (k + VOL_GL8[gi][0]) / piecesN;
            const ua = u > h ? u - h : 0, ub = u + h < 1 ? u + h : 1;
            fInto(gt0 + gdt * u, _volP);
            fInto(gt0 + gdt * ua, _volA);
            fInto(gt0 + gdt * ub, _volB);
            acc += F(_volP[0]) * ((_volB[1] - _volA[1]) / (ub - ua)) * VOL_GL8[gi][1] / piecesN;
          }
        }
      } else {
        acc += segIntegral(g, (x, dx) => F(x[0]) * dx[1]);
      }
    }
    return s.s * acc / 3;
  };
  const shells = new Map<number, number[]>(); pieces.forEach((_, i) => { const r = find(i), list = shells.get(r); if (list) list.push(i); else shells.set(r, [i]); });
  // Drop detached 0-volume degenerate 1-face spur shells (e.g. a single non-spherical face whose
  // only loop traverses one open edge forward and backward, #4368) when real shells exist.
  const droppedSpurPieces = new Set<number>();
  if (!sheetMode && shells.size > 1) {
    const spurRoots: number[] = [];
    for (const [root, members] of shells) {
      if (members.length !== 1) continue;
      const pi = members[0];
      const fl = loops[pi];
      const allSpurLoops = fl.length > 0 && fl.every(
        ring => ring.length === 2 && ring[0].index === ring[1].index && ring[0].sense !== ring[1].sense,
      );
      if (!allSpurLoops) continue;
      // A single plane or cylinder (Gaussian curvature K = 0) can never bound a closed 3D solid
      // shell; after collapseThinLensEdges its pre-collapse 2D region can still report a tiny
      // residual integral even though its collapsed boundary is a single forward/reversed spur.
      // For NURBS, guard by volume so real closed 1-face spheres (polar seam) are always kept.
      const sk = pieces[pi].face.surf.kind;
      if (sk !== 'nurbs' || Math.abs(volume(pi)) <= Math.max(1e-9, tol * tol * tol)) {
        spurRoots.push(root);
      }
    }
    if (spurRoots.length > 0 && spurRoots.length < shells.size) {
      for (const root of spurRoots) {
        for (const pi of shells.get(root)!) droppedSpurPieces.add(pi);
        shells.delete(root);
      }
    }
  }
  const asFaces = (members: number[]): GFace[] => members.map(i => faceViewOf(pieces[i]));
  const shellIndexCache = new Map<number[], { faces: GFace[]; bvh: Bvh3 }>();
  const shellIndex = (members: number[]) => {
    let entry = shellIndexCache.get(members);
    if (!entry) { const faces = asFaces(members); entry = { faces, bvh: buildFaceBvh(faces) }; shellIndexCache.set(members, entry); }
    return entry;
  };
  // With general surfaces the volume is approximate (domain-triangulated pieces): its sign comes from
  // whether a point just outside a face lies within the shell (a cavity's faces face its void); exact
  // triangulated volume is evaluated lazily only on a vote tie or multi-body cavity nesting tie-break.
  const reach = P.reduce((r, x) => Math.max(r, len(x)), 1);
  interface ShellGroup { readonly members: number[]; volume: number; unsure: boolean; readonly getVolume?: () => number }
  const groups: ShellGroup[] = sheetMode ? [] : [...shells.values()].map(m => {
    if (!m.some(i => pieces[i].face.surf.kind === 'nurbs')) {
      const v = m.reduce((acc, i) => acc + volume(i), 0);
      return { members: m, volume: v, unsure: Math.abs(v) <= tol * reach * m.reduce((acc, i) => acc + regionLength(pieces[i].region), 0) };
    }
    // (A point by a seam or an edge can be misjudged: several pieces vote, the volume's sign breaks a tie.)
    const { faces, bvh } = shellIndex(m), voters = m.filter((_, k) => k % Math.max(1, Math.floor(m.length / 7)) === 0).slice(0, 7);
    const votes = voters.reduce((acc, i) => { const p = pieces[i], x = p.key, n = normalOut(Object.assign({}, p.face, { out: p.out }), x); return acc + (classify(add(x, scale(n, broadPhasePadTol)), null, faces, tols, bvh) === 'in' ? 1 : -1); }, 0);
    let cachedVol: number | undefined;
    const rawVol = () => cachedVol ?? (cachedVol = m.reduce((acc, i) => acc + volume(i), 0));
    const inward = votes > 0 || (votes === 0 && rawVol() < 0);
    const sign = inward ? -1 : 1;
    return { members: m, volume: sign * tol, unsure: false, getVolume: () => sign * Math.max(Math.abs(rawVol()), tol) };
  });
  const shellContainsPiece = (pi: number, idx: { faces: readonly GFace[]; bvh: Bvh3 }): boolean => {
    const p = pieces[pi];
    try { return classify(p.key, null, idx.faces, tols, idx.bvh) === 'in'; }
    catch (e) {
      if (!(e instanceof DegenerateRays)) throw e;
      return clearWhere(p.face, p.region, idx.faces, tols, idx.bvh) === 'in';
    }
  };
  // A shell without a sure sign is a cavity when an odd number of the other shells enclose it, else an outer one.
  for (const g of groups) {
    if (!g.unsure) continue;
    const depth = groups.filter(o => { if (o === g) return false; return shellContainsPiece(g.members[0], shellIndex(o.members)); }).length;
    g.volume = (depth % 2 ? -1 : 1) * Math.max(Math.abs(g.volume), tol * tol * tol);
  }
  const volumeOfGroup = (g: ShellGroup) => g.getVolume ? g.getVolume() : g.volume;
  const bodies = groups.filter(g => g.volume > 0).map(g => ({ outer: g, cavities: [] as ShellGroup[] }));
  for (const c of groups.filter(g => g.volume <= 0)) {
    let best = -1;
    bodies.forEach((bd, k) => { if (shellContainsPiece(c.members[0], shellIndex(bd.outer.members)) && (best < 0 || volumeOfGroup(bd.outer) < volumeOfGroup(bodies[best].outer))) best = k; });
    if (best < 0) throw new BrepError('TOPOLOGY', 'analytic Boolean: a cavity lies in no outer shell');
    bodies[best].cavities.push(c);
  }
  // Names: the piece's face name (numbered canonically by edge bbox centre, falling back to key on ties); edges by their two faces.
  const edgeCurves = edges.map(e => e.curve ? Object.assign({}, e.curve, { id: e.id }) : nurbs(e.k!, e.id, P[e.v[0]], P[e.v[1]], fitTol, edgeFitTolerance !== undefined, vertexMergeTol));
  const pieceCenters: (P3 | undefined)[] = new Array(pieces.length);
  const centerAt = (pi: number): P3 => {
    let c = pieceCenters[pi];
    if (c) return c;
    let lo0 = Infinity, lo1 = Infinity, lo2 = Infinity, hi0 = -Infinity, hi1 = -Infinity, hi2 = -Infinity;
    const faceLoops = loops[pi];
    for (let li = 0; li < faceLoops.length; li++) {
      const ring = faceLoops[li];
      for (let ui = 0; ui < ring.length; ui++) {
        const cps = edgeCurves[ring[ui].index].controlPoints;
        for (let ci = 0; ci < cps.length; ci++) {
          const q = cps[ci];
          if (q[0] < lo0) lo0 = q[0]; if (q[0] > hi0) hi0 = q[0];
          if (q[1] < lo1) lo1 = q[1]; if (q[1] > hi1) hi1 = q[1];
          if (q[2] < lo2) lo2 = q[2]; if (q[2] > hi2) hi2 = q[2];
        }
      }
    }
    c = lo0 <= hi0 ? [(lo0 + hi0) * 0.5, (lo1 + hi1) * 0.5, (lo2 + hi2) * 0.5] : pieces[pi].key;
    pieceCenters[pi] = c;
    return c;
  };
  const keyAt = (pi: number): P3 => pieces[pi].key;
  const fallbackByKey = (group: readonly number[]) => clusterSortAxis(group, keyAt, 0, marchTol);
  const faceNames: string[] = [], byName = new Map<string, number[]>();
  pieces.forEach((p, i) => { const n = p.face.name ?? `${id}.face`, list = byName.get(n); if (list) list.push(i); else byName.set(n, [i]); });
  for (const [n, list] of byName) {
    if (list.length === 1) { faceNames[list[0]] = n; continue; }
    clusterSortAxis(list, centerAt, 0, marchTol, fallbackByKey).forEach((i, k) => { faceNames[i] = `${n}#${k + 1}`; });
  }
  if (names) names.forEach((n, i) => { if (n !== undefined) faceNames[i] = n; });
  const edgeList = edges.map((e, i) => {
    let edgeName = '';
    if (useCount[i] === 2) {
      const n0 = faceNames[usePiece0[i]], n1 = faceNames[usePiece1[i]];
      edgeName = n0 === n1 ? n0 : n0 < n1 ? `${n0}|${n1}` : `${n1}|${n0}`;
    } else if (useCount[i] === 1) {
      edgeName = faceNames[usePiece0[i]];
    }
    return {
      id: e.id,
      curve: edgeCurves[i],
      vertices: [vertexAt(e.v[0], i), vertexAt(e.v[1], i)] as [string, string],
      name: edgeName,
    };
  });
  nameEdges(edgeList);
  // (A planar face whose boundary passes one point at two vertices: two of the inputs touch along a line there, apart,
  // and the body they make touches itself along it — not a manifold solid, though every edge is used once each way. Its
  // face's loops touch there: refused, typed, rather than returned failing the strict check. The commutativity check's
  // 20261024 #51 and 20261023 #114, D275.)
  const vertexPoints = new Map<string, P3>();
  for (let vi = 0; vi < vertexList.length; vi++) vertexPoints.set(vertexList[vi].id, vertexList[vi].point);
  let hadPinchedFace = false;
  loops.forEach((ls, pi) => {
    if (!frozenAt[pi] && pieces[pi].face.surf.kind === 'plane') {
      const at = twicePassed(ls, edgeList, vertexPoints, vertexMergeTol);
      if (at) {
        if (keepNonManifold) { hadPinchedFace = true; }
        else throw new BrepError('GEOMETRY', `analytic Boolean: the result touches itself at (${at.map(x => +x.toFixed(4))}): a face's boundary passes that point twice; the inputs touch along a line there`);
      }
    }
  });
  const surface = (pi: number): { surface: Surface; sense: 'forward' | 'reversed' } => {
    const p = pieces[pi], s = p.face.surf, z = frozenAt[pi];
    if (z) return { surface: { ...(z.face.surface as Surface), id: `${id}_s${pi}` }, sense: z.face.sense };
    if (s.kind === 'nurbs') return { surface: s.S, sense: s.sense * p.out > 0 ? 'forward' : 'reversed' };
    // (A plane or cylinder piece is spanned over its edges' control points in its own coordinates.)
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    const faceLoops = loops[pi];
    if (s.kind === 'plane') {
      const ox = s.o[0], oy = s.o[1], oz = s.o[2];
      const e1x = s.e1[0], e1y = s.e1[1], e1z = s.e1[2];
      const e2x = s.e2[0], e2y = s.e2[1], e2z = s.e2[2];
      for (let li = 0; li < faceLoops.length; li++) {
        const ring = faceLoops[li];
        for (let ui = 0; ui < ring.length; ui++) {
          const cps = edgeList[ring[ui].index].curve.controlPoints;
          for (let ci = 0; ci < cps.length; ci++) {
            const x = cps[ci], dx = x[0] - ox, dy = x[1] - oy, dz = x[2] - oz;
            const u = dx * e1x + dy * e1y + dz * e1z, v = dx * e2x + dy * e2y + dz * e2z;
            if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
          }
        }
      }
      const at = (u: number, v: number) => to3(p.face, [u, v]), pad = tol;
      // ∂S/∂u × ∂S/∂v = e1 × e2 = n.
      return { surface: { kind: 'surface', id: `${id}_s${pi}`, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
        controlPoints: [[at(u0 - pad, v0 - pad), at(u0 - pad, v1 + pad)], [at(u1 + pad, v0 - pad), at(u1 + pad, v1 + pad)]], weights: [[1, 1], [1, 1]] }, sense: p.out > 0 ? 'forward' : 'reversed' };
    }
    const cx = s.c[0], cy = s.c[1], cz = s.c[2];
    const ax = s.a[0], ay = s.a[1], az = s.a[2];
    const e1x = s.e1[0], e1y = s.e1[1], e1z = s.e1[2];
    const e2x = s.e2[0], e2y = s.e2[1], e2z = s.e2[2];
    const sr = s.s * s.r, ref = s.ref;
    const angleOf = (x: readonly number[]): number => {
      const dx = x[0] - cx, dy = x[1] - cy, dz = x[2] - cz;
      return Math.atan2(dx * e2x + dy * e2y + dz * e2z, dx * e1x + dy * e1y + dz * e1z);
    };
    for (let li = 0; li < faceLoops.length; li++) {
      const ring = faceLoops[li];
      for (let ui = 0; ui < ring.length; ui++) {
        const cps = edgeList[ring[ui].index].curve.controlPoints;
        for (let ci = 0; ci < cps.length; ci++) {
          const x = cps[ci], dx = x[0] - cx, dy = x[1] - cy, dz = x[2] - cz;
          const th = Math.atan2(dx * e2x + dy * e2y + dz * e2z, dx * e1x + dy * e1y + dz * e1z);
          const u = sr * (ref + wrap(th - ref)), v = dx * ax + dy * ay + dz * az;
          if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
        }
      }
    }
    // An arc of the cylinder from the smallest to the largest θ (CCW about a) extruded along a: ∂u × ∂v is radial.
    let th0 = Math.min(u0, u1) / (s.s * s.r), th1 = Math.max(u0, u1) / (s.s * s.r);
    let lo = Math.min(th0, th1), hi = Math.max(th0, th1);
    // When s.ref ± π cuts through a partial cylinder face (e.g. near-tangent cylinder intersections, #4594),
    // wrap(th - ref) splits the loop across -π/+π and produces a near-360° open chart with its seam slicing
    // through an interior edge. Continuously unwrapping each loop along its coedge traversal yields the exact
    // branch-cut-free angular span [uLo, uHi] whenever the face is null-homotopic on S¹ and spans < 2π.
    if (faceLoops.length > 0 && faceLoops[0].length > 0) {
      const unwrapRing = (ring: readonly (typeof faceLoops)[number][number][], seedTh: number | null): { lo: number; hi: number; delta: number } | null => {
        let curTh: number | null = null;
        let firstTh = 0;
        let rLo = Infinity, rHi = -Infinity;
        for (let ui = 0; ui < ring.length; ui++) {
          const use = ring[ui];
          const curve = edgeList[use.index].curve;
          const cps = curve.controlPoints;
          const [t0, t1] = curveDomain(curve);
          const ev = curve.degree > 1 ? curveEvaluator(curve) : null;
          const nSamp = ev ? Math.max(8, Math.min(32, cps.length)) : Math.max(1, cps.length - 1);
          let edgeLo = Infinity, edgeHi = -Infinity;
          for (let k = 0; k <= nSamp; k++) {
            const frac = use.sense === 'forward' ? k / nSamp : 1 - k / nSamp;
            const pt = ev ? ev(t0 + (t1 - t0) * frac) : cps[Math.round(frac * (cps.length - 1))];
            const raw = angleOf(pt);
            if (curTh === null) {
              curTh = seedTh === null ? raw : seedTh + wrap(raw - seedTh);
              firstTh = curTh;
            } else {
              curTh += wrap(raw - curTh);
            }
            if (curTh < edgeLo) edgeLo = curTh;
            if (curTh > edgeHi) edgeHi = curTh;
            if (curTh < rLo) rLo = curTh;
            if (curTh > rHi) rHi = curTh;
          }
          // Also include control points snapped to this edge's continuously unwrapped angle span.
          if (curTh !== null) {
            const edgeMid = 0.5 * (edgeLo + edgeHi);
            for (let ci = 0; ci < cps.length; ci++) {
              const raw = angleOf(cps[ci]);
              const uTh = edgeMid + wrap(raw - edgeMid);
              if (uTh < rLo) rLo = uTh;
              if (uTh > rHi) rHi = uTh;
            }
          }
        }
        return curTh === null ? null : { lo: rLo, hi: rHi, delta: curTh - firstTh };
      };
      const outerSpan = unwrapRing(faceLoops[0], null);
      if (outerSpan && Math.abs(outerSpan.delta) < 1e-3 && outerSpan.hi - outerSpan.lo < TWO_PI - 1e-5) {
        let uLo = outerSpan.lo, uHi = outerSpan.hi;
        let ok = true;
        const mid = 0.5 * (uLo + uHi);
        for (let li = 1; li < faceLoops.length; li++) {
          const innerSpan = unwrapRing(faceLoops[li], mid);
          if (!innerSpan || Math.abs(innerSpan.delta) >= 1e-3) { ok = false; break; }
          if (innerSpan.lo < uLo) uLo = innerSpan.lo;
          if (innerSpan.hi > uHi) uHi = innerSpan.hi;
        }
        if (ok && uHi - uLo < TWO_PI - 1e-5) {
          lo = uLo;
          hi = uHi;
        }
      }
    }
    const base: Curve3 = { kind: 'arc', c: add(s.c, scale(s.a, v0)), n: s.a, r: s.r, u: unit(add(scale(s.e1, Math.cos(lo)), scale(s.e2, Math.sin(lo)))), sweep: Math.max(hi - lo, 1e-9) };
    const curve = nurbs(base, `${id}_b${pi}`, arcAt(base, 0), arcAt(base, base.sweep));
    return { surface: { kind: 'surface', id: `${id}_s${pi}`, degreeU: curve.degree, degreeV: 1, knotsU: [...curve.knots], knotsV: [0, 0, 1, 1],
      controlPoints: curve.controlPoints.map(q => [q, add(q, scale(s.a, v1 - v0))]), weights: curve.weights.map(w => [w, w]) }, sense: s.s * p.out > 0 ? 'forward' : 'reversed' };
  };
  const faceInput = (pi: number) => {
    const chart = surface(pi), inherited = pieces[pi].face.nativeRulings, z = frozenAt[pi];
    const analytic = z ? z.face.analytic : analyticDescriptorForPiece(pieces[pi].face.surf, pieces[pi].out, pieces[pi].face.analytic, chart.surface);
    const roundoff = inherited ? 512 * Number.EPSILON * Math.max(1, geometryScaleMM(chart.surface.controlPoints.flat())) : 0;
    return { id: 'f' + pi, name: faceNames[pi], ...chart, ...(analytic ? { analytic } : {}), loops: loops[pi].map((uses2, li) => ({
      kind: li === 0 ? 'outer' as const : 'inner' as const,
      uses: uses2.map(u => {
        const edge = edgeList[u.index].curve;
        // The Boolean rebuilds the retained cylinder or planar peer. Rebind its inherited whole
        // ruling to that final chart, never copy the old UV coordinates onto the new surface.
        const pcurve = inherited?.some(source => rulingDirection(edge, source.controlPoints, roundoff) !== undefined)
          ? cylinderRulingBinding(edge, chart.surface, roundoff) ?? planarRulingBinding(edge, chart.surface, roundoff) : undefined;
        return pcurve ? { edge: u.edge, sense: u.sense, pcurve } : { edge: u.edge, sense: u.sense };
      }),
    })) };
  };
  if (droppedSpurPieces.size > 0) {
    for (const pi of droppedSpurPieces) {
      for (const ring of loops[pi]) {
        for (const u of ring) useCount[u.index] = Math.max(0, useCount[u.index] - 1);
      }
    }
  }
  const usedEdges: (typeof edgeList)[number][] = [];
  const usedVertices = new Set<string>();
  for (let i = 0; i < edgeList.length; i++) {
    if (useCount[i] === 0) continue;
    const e = edgeList[i];
    usedEdges.push(e);
    usedVertices.add(e.vertices[0]);
    usedVertices.add(e.vertices[1]);
  }
  let builtBodies: { id: string; kind: 'solid' | 'general' | 'sheet'; shells: { id: string; closed: boolean; faces: ReturnType<typeof faceInput>[] }[] }[];
  if (sheetMode) {
    builtBodies = [{
      id: `${id}_body0`,
      kind: 'sheet',
      shells: [...shells.values()].map((members, si) => ({ id: 's' + si, closed: false, faces: members.map(faceInput) })),
    }];
  } else if (!keepNonManifold) {
    builtBodies = bodies.map((bd, k) => ({
      id: `${id}_body${k}`,
      kind: 'solid' as const,
      shells: [bd.outer].concat(bd.cavities).map((g, si) => ({ id: 's' + si, closed: true, faces: g.members.map(faceInput) })),
    }));
  } else {
    // Group touching lumps (sharing any non-manifold edge or shared vertex) into one `'general'` body (#9).
    const bParent = Array.from({ length: bodies.length }, (_, i) => i);
    const bFind = (x: number): number => { while (bParent[x] !== x) x = bParent[x] = bParent[bParent[x]]; return x; };
    const bUnion = (x: number, y: number) => { const rx = bFind(x), ry = bFind(y); if (rx !== ry) bParent[rx] = ry; };
    const pieceBody = new Int32Array(pieces.length).fill(-1);
    bodies.forEach((bd, bi) => {
      for (const g of [bd.outer].concat(bd.cavities)) for (const pi of g.members) pieceBody[pi] = bi;
    });
    const edgeOwners = new Map<number, number>();
    const vertOwners = new Map<string, number>();
    for (let pi = 0; pi < loops.length; pi++) {
      const bi = pieceBody[pi];
      if (bi < 0) continue;
      for (const ring of loops[pi]) {
        for (const u of ring) {
          const prevE = edgeOwners.get(u.index);
          if (prevE !== undefined && prevE !== bi) bUnion(prevE, bi);
          else edgeOwners.set(u.index, bi);
          const ev = edgeList[u.index].vertices;
          for (let vk = 0; vk < 2; vk++) {
            const prevV = vertOwners.get(ev[vk]);
            if (prevV !== undefined && prevV !== bi) bUnion(prevV, bi);
            else vertOwners.set(ev[vk], bi);
          }
        }
      }
    }
    const grouped = new Map<number, number[]>();
    for (let bi = 0; bi < bodies.length; bi++) {
      const r = bFind(bi);
      const list = grouped.get(r);
      if (list) list.push(bi); else grouped.set(r, [bi]);
    }
    let outIdx = 0;
    builtBodies = [];
    for (const members of grouped.values()) {
      const allShells: ShellGroup[] = [];
      for (const bi of members) allShells.push(bodies[bi].outer, ...bodies[bi].cavities);
      const isGeneral = members.length > 1 || hasNonManifoldEdge || hadPinchedFace;
      builtBodies.push({
        id: `${id}_body${outIdx++}`,
        kind: isGeneral ? 'general' : 'solid',
        shells: allShells.map((g, si) => ({ id: 's' + si, closed: true, faces: g.members.map(faceInput) })),
      });
    }
  }
  const result = buildBrep({ source: { family: 'analytic-boolean', id },
    vertices: vertexList.filter(v => usedVertices.has(v.id)),
    edges: usedEdges,
    bodies: builtBodies,
    tolerance: Math.max(tol, inputTol) });
  // Solids that touch at a vertex give a non-manifold result; refuse it plainly (unless `nonManifold: 'keep'`).
  const report = checkBrep(result, keepNonManifold ? { allowNonManifold: true } : undefined);
  if (!report.valid) throw new BrepError('TOPOLOGY', `analytic Boolean: the result is not a manifold solid (the inputs touch along an edge or at a vertex): ${report.issues[0]}`, report);
  // A collapsed sliver (above) can leave a face's loops crossing — a wrong body, its volume off: refused, typed (D186).
  if (collapsed && !keepNonManifold) {
    const strict = checkBrep(result, { strict: true });
    if (!strict.valid) throw new BrepError('GEOMETRY', `analytic Boolean: the inputs graze within ${+(vertexMergeTol).toPrecision(3)} mm (the merge radius) and the sliver between them cannot be built: ${strict.issues[0]}`, strict);
  }
  if (!sheetMode) propagateFrozenFaceCache(result, frozenAt, bodies, tol);
  if (trace) {
    const edgeSources = trace.edgeOwners ? new Map<string, BooleanEdgeSource>() : undefined;
    if (edgeSources) {
      const outputIds = new Set(result.edges.map(edge => edge.id));
      for (const edge of edges) {
        if (!outputIds.has(edge.id)) continue;
        // The first selected edge wins in edgeOf. A later coincident native copy does not supply its provenance.
        let curve: Curve, t0: number, t1: number;
        if (edge.curve) { curve = edge.curve; [t0, t1] = curveDomain(curve); }
        else if (edge.k?.kind === 'param' && edge.k.src) { curve = edge.k.src; t0 = edge.k.t0; t1 = edge.k.t1; }
        else continue;
        const owners = trace.edgeOwners!.get(curve);
        if (owners) edgeSources.set(edge.id, { curve, t0, t1, owners });
      }
    }
    recordFaceSources(result, pieces, bodies, id, trace, edgeSources);
  }
  return result;
}

/** Build analytic/NURBS face descriptors and 2D trimmed parameter regions for every face of a B-rep. */
export function buildAnalyticFaces(brep: Brep, tol: number): GFace[] {
  return facesOf(brep, 0, tol);
}

/** Whether the meridian point (ρ, h) lies at an end of a revolution patch's profile. */
function isAtRevolutionProfileEdge(R: Revolution, rho: number, h: number, curveSnapTol: number): boolean {
  if (!R.patch) return false;
  const pr = R.profile, P = R.patch;
  if (pr.kind === 'line') {
    const L = Math.hypot(pr.q[0] - pr.p[0], pr.q[1] - pr.p[1]);
    const s = ((rho - pr.p[0]) * (pr.q[0] - pr.p[0]) + (h - pr.p[1]) * (pr.q[1] - pr.p[1])) / (L * L);
    return Math.abs(s - P.s0) * L <= curveSnapTol || Math.abs(s - P.s1) * L <= curveSnapTol;
  }
  const a = Math.atan2(h - pr.c[1], rho - pr.c[0]);
  const near = (x: number) => Math.abs(((a - x) % TWO_PI + 3 * Math.PI) % TWO_PI - Math.PI) * pr.r <= curveSnapTol;
  return near(P.s0) || near(P.s1);
}
