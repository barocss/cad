/**
 * Face-Finish Draft solver for curved faces and smooth tangent-chain wall groups (#803).
 *
 * Handles:
 *  - Complete closed loops of smooth/mixed walls (NURBS ovals/cams, racetracks/obrounds, filleted prisms,
 *    tilted cylinders/tangent chains, holed straight prisms along cardinal or arbitrary pull vectors).
 *  - Open smooth tangent chains and single curved faces (cylinder arcs or NURBS walls) terminating at
 *    transverse G0 corners against unselected stationary planar walls via #6 SSI (`intersectPatches` + `chainCurve`).
 *  - Explicit typed refusals for invalid partial tangent-chain selections (`DRAFT_INVALID_CHAIN_TRANSITION`),
 *    curvature folds (`OFFSET_FOLDS`), vertex/neighbor conflicts (`DRAFT_TOPOLOGY_CHANGE`), and bad neutral/pull bounds.
 */
import { buildBrep, checkBrep, loopVectorArea, surfaceNormalAtCentre, type AnalyticSurfaceDescriptor, type Brep, type BrepEdge, type BrepFace, type BrepFaceInput } from '../brep/brep-core.js';
import { analyticCone, analyticCylinder, analyticPlane, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { circleOf } from '../brep/brep-tessellate.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { curveDomain, evaluateCurve, evaluateSurface, validateCurve, validateSurface } from '../core/math.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { chainCurve, intersectPatches, type IntersectionChain, type Patch } from '../intersect/surface-intersection.js';
import { CadNumericPolicy, linearToleranceMM } from '../numeric-policy.js';
import { basisFuns, evaluateNurbs2, evaluateNurbs2D1, findSpan, normalizeNurbs2Knots, nurbs2Domain, nurbs2LengthAndMoments, nurbs2Weights, restrictNurbs2Interval, reverseNurbs2, type NurbsCurve2 } from '../nurbs/curves/nurbs-subcurve-2d.js';
import { segmentCurve, type ProfileSegment, type XY } from './extruded-profile-solid.js';
import { checkNurbsOffsetFolds, evaluateNurbs2D2, fitCompanionOffsetOnSameBasis, fitDraftedNurbsSegment, validateAndOffsetCurveLoop, validateNurbsCurveSmooth2D, validateSectionRegionWithNurbs } from './nurbs-draft.js';
import type { Curve, Point, Surface } from '../types.js';

type Fail = (
  code: 'INPUT' | 'CAPABILITY' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'PARAMETER',
  detail: string,
  diagnostic?: KernelDiagnostic,
) => never;

type PatchWithD1 = Patch & { readonly d1?: (p: readonly [number, number], out: Float64Array | number[]) => boolean };

const TANGENT_COS_TOL = 1 - 1e-6;
const QUADRATIC_KNOTS = [0, 0, 0, 1, 1, 1] as const;

function pullBasis(d: Point): readonly [Point, Point, Point] {
  const n = unit(d);
  if (n[0] === 0 && n[1] === 0) return n[2] >= 0 ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]] : [[1, 0, 0], [0, -1, 0], [0, 0, -1]];
  if (n[0] === 0 && n[2] === 0) return n[1] >= 0 ? [[0, 0, 1], [1, 0, 0], [0, 1, 0]] : [[1, 0, 0], [0, 0, 1], [0, -1, 0]];
  if (n[1] === 0 && n[2] === 0) return n[0] >= 0 ? [[0, 1, 0], [0, 0, 1], [1, 0, 0]] : [[0, 0, 1], [0, 1, 0], [-1, 0, 0]];
  const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit(cross(ref, n)), e2 = cross(n, e1);
  return [e1, e2, n];
}

function wrapPi(angle: number): number {
  let a = angle;
  while (a <= -Math.PI) a += 2 * Math.PI;
  while (a > Math.PI) a -= 2 * Math.PI;
  return a;
}

function unit2(x: number, y: number): XY {
  const l = Math.hypot(x, y);
  return l > 0 ? [x / l, y / l] : [0, 0];
}

function segEndpointsAndTangents(s: ProfileSegment): { startTangent: XY; endTangent: XY; outNormal0: XY; outNormal1: XY; signedAreaContrib: number } {
  if (s.kind === 'line') {
    const t = unit2(s.end[0] - s.start[0], s.end[1] - s.start[1]);
    return {
      startTangent: t,
      endTangent: t,
      outNormal0: [t[1], -t[0]],
      outNormal1: [t[1], -t[0]],
      signedAreaContrib: 0.5 * (s.start[0] * s.end[1] - s.end[0] * s.start[1]),
    };
  }
  if (s.kind === 'arc') {
    const sign = s.sweep >= 0 ? 1 : -1;
    const t0: XY = [-sign * Math.sin(s.startAngle), sign * Math.cos(s.startAngle)];
    const a1 = s.startAngle + s.sweep;
    const t1: XY = [-sign * Math.sin(a1), sign * Math.cos(a1)];
    let area = 0;
    const steps = Math.max(12, Math.ceil(Math.abs(s.sweep) / (Math.PI / 24)));
    for (let i = 0; i < steps; i++) {
      const th0 = s.startAngle + s.sweep * i / steps;
      const th1 = s.startAngle + s.sweep * (i + 1) / steps;
      const x0 = s.center[0] + s.radius * Math.cos(th0), y0 = s.center[1] + s.radius * Math.sin(th0);
      const x1 = s.center[0] + s.radius * Math.cos(th1), y1 = s.center[1] + s.radius * Math.sin(th1);
      area += 0.5 * (x0 * y1 - x1 * y0);
    }
    return { startTangent: t0, endTangent: t1, outNormal0: [t0[1], -t0[0]], outNormal1: [t1[1], -t1[0]], signedAreaContrib: area };
  }
  const c: NurbsCurve2 = { degree: s.degree, knots: s.knots, controlPoints: s.controlPoints, weights: s.weights };
  const [u0, u1] = nurbs2Domain(c);
  const d0 = evaluateNurbs2D1(c, u0), d1 = evaluateNurbs2D1(c, u1);
  const t0 = unit2(d0.derivative[0], d0.derivative[1]);
  const t1 = unit2(d1.derivative[0], d1.derivative[1]);
  const { area } = nurbs2LengthAndMoments({ ...c, weights: nurbs2Weights(c) });
  return { startTangent: t0, endTangent: t1, outNormal0: [t0[1], -t0[0]], outNormal1: [t1[1], -t1[0]], signedAreaContrib: area };
}

function reverseProfileSeg(s: ProfileSegment): ProfileSegment {
  if (s.kind === 'line') return { kind: 'line', start: s.end, end: s.start, length: s.length };
  if (s.kind === 'arc') {
    const aEnd = s.startAngle + s.sweep;
    return {
      kind: 'arc',
      center: s.center,
      radius: s.radius,
      start: s.end,
      end: s.start,
      startAngle: aEnd,
      sweep: -s.sweep,
      length: s.length,
    };
  }
  const rev = reverseNurbs2({ degree: s.degree, knots: s.knots, controlPoints: s.controlPoints, weights: s.weights });
  return {
    kind: 'nurbs',
    start: s.end,
    end: s.start,
    degree: rev.degree,
    knots: rev.knots,
    controlPoints: rev.controlPoints,
    weights: rev.weights,
    length: s.length,
  };
}

function curve3DToSegment2D(
  curve: Curve,
  forward: boolean,
  e1: Point,
  e2: Point,
  o3: Point,
  sizeScale: number,
): ProfileSegment {
  const to2 = (p: Point): XY => {
    const d = sub(p, o3);
    return [dot(d, e1), dot(d, e2)];
  };
  const [t0, t1] = curveDomain(curve);
  const pA = to2(evaluateCurve(curve, forward ? t0 : t1));
  const pB = to2(evaluateCurve(curve, forward ? t1 : t0));
  if (curve.degree === 1 && curve.controlPoints.length === 2) {
    return { kind: 'line', start: pA, end: pB, length: Math.hypot(pB[0] - pA[0], pB[1] - pA[1]) };
  }
  const circ = circleOf(curve);
  const dDir = cross(e1, e2);
  if (circ && Math.abs(dot(cross(circ.e1, circ.e2), dDir)) >= 1 - 1e-6) {
    const c2 = to2(circ.c);
    const r = circ.r;
    const total = circ.spans.reduce((acc, s) => acc + s.phi, 0);
    const circleDirSign = (dot(cross(circ.e1, circ.e2), dDir) * circ.sign) >= 0 ? 1 : -1;
    const sweep = (forward ? 1 : -1) * circleDirSign * total;
    const a0 = Math.atan2(pA[1] - c2[1], pA[0] - c2[0]);
    const midP = to2(evaluateCurve(curve, 0.5 * (t0 + t1)));
    const midExpected: XY = [c2[0] + r * Math.cos(a0 + 0.5 * sweep), c2[1] + r * Math.sin(a0 + 0.5 * sweep)];
    const midOther: XY = [c2[0] + r * Math.cos(a0 - 0.5 * sweep), c2[1] + r * Math.sin(a0 - 0.5 * sweep)];
    const fixedSweep = Math.hypot(midP[0] - midOther[0], midP[1] - midOther[1]) < Math.hypot(midP[0] - midExpected[0], midP[1] - midExpected[1])
      ? -sweep : sweep;
    // Also verify all curve points stay within tolerance of circle (avoid misclassifying near-circular NURBS splines).
    let maxDev = 0;
    for (const f of [0.25, 0.5, 0.75]) {
      const q = to2(evaluateCurve(curve, t0 + (t1 - t0) * f));
      maxDev = Math.max(maxDev, Math.abs(Math.hypot(q[0] - c2[0], q[1] - c2[1]) - r));
    }
    if (maxDev <= Math.max(1e-7 * sizeScale, 1e-9)) {
      return {
        kind: 'arc',
        center: c2,
        radius: r,
        start: pA,
        end: pB,
        startAngle: a0,
        sweep: fixedSweep,
        length: r * Math.abs(fixedSweep),
      };
    }
  }
  const baseNurbs: NurbsCurve2 = {
    degree: curve.degree,
    knots: normalizeNurbs2Knots(curve.knots),
    controlPoints: curve.controlPoints.map(to2),
    weights: [...curve.weights],
  };
  const oriented = forward ? baseNurbs : reverseNurbs2(baseNurbs);
  const weights = nurbs2Weights(oriented);
  const { length } = nurbs2LengthAndMoments({ ...oriented, weights });
  return {
    kind: 'nurbs',
    start: pA,
    end: pB,
    degree: oriented.degree,
    knots: [...oriented.knots],
    controlPoints: oriented.controlPoints.map(p => [p[0], p[1]]),
    weights,
    length,
  };
}

function fit3DIntersectionCurve(
  chain: IntersectionChain,
  onA: PatchWithD1,
  onB: PatchWithD1,
  pStart3: Point,
  pEnd3: Point,
  id: string,
  tolMM: number,
): Curve {
  const sampleFn = chainCurve(chain, { A: onA, B: onB });
  const totalSamples = Math.min(32, Math.max(8, chain.points.length));
  const rawPts: Point[] = [];
  for (let i = 0; i < totalSamples; i++) {
    const t = i / (totalSamples - 1);
    rawPts.push(i === 0 ? pStart3 : i === totalSamples - 1 ? pEnd3 : sampleFn(t));
  }
  // If chord deviation is already linear within `tolMM`, emit a crisp 2-pole linear edge.
  let maxLineDev = 0;
  const chord = sub(pEnd3, pStart3);
  const chordL2 = dot(chord, chord);
  for (let i = 1; i + 1 < rawPts.length; i++) {
    const frac = chordL2 > 1e-18 ? dot(sub(rawPts[i], pStart3), chord) / chordL2 : 0;
    const proj = add(pStart3, scale(chord, Math.max(0, Math.min(1, frac))));
    maxLineDev = Math.max(maxLineDev, len(sub(rawPts[i], proj)));
  }
  if (maxLineDev <= tolMM * 0.25) {
    return {
      kind: 'curve',
      id,
      degree: 1,
      knots: [0, 0, 1, 1],
      controlPoints: [pStart3, pEnd3],
      weights: [1, 1],
    };
  }
  // Global cubic B-spline interpolation through chords `[pStart3 .. pEnd3]`.
  const m = rawPts.length - 1;
  const params: number[] = [0];
  let cum = 0;
  for (let i = 1; i <= m; i++) {
    cum += Math.max(1e-9, len(sub(rawPts[i], rawPts[i - 1])));
    params.push(cum);
  }
  const totalLen = Math.max(1e-9, cum);
  for (let i = 0; i <= m; i++) params[i] /= totalLen;
  params[m] = 1;

  const p = Math.min(3, m);
  const n = m + 1;
  const knots: number[] = [];
  for (let i = 0; i <= p; i++) knots.push(0);
  if (p === 3 && n > 4) {
    for (let j = 1; j <= n - p - 1; j++) {
      knots.push((params[j] + params[j + 1] + params[j + 2]) / 3);
    }
  } else if (n > p + 1) {
    for (let j = 1; j <= n - p - 1; j++) {
      let sum = 0;
      for (let i = j; i < j + p; i++) sum += params[i];
      knots.push(sum / p);
    }
  }
  for (let i = 0; i <= p; i++) knots.push(1);

  // Solve N * Q = rawPts with Gaussian elimination.
  const N = new Float64Array(n * n);
  for (let r = 0; r < n; r++) {
    const u = params[r];
    const span = findSpan(n - 1, p, u, knots);
    const ders = basisFuns(span, u, p, knots);
    for (let c = 0; c <= p; c++) N[r * n + (span - p + c)] = ders[c];
  }
  const solveAxis = (axis: 0 | 1 | 2): number[] => {
    const M = new Float64Array(N);
    const rhs = new Float64Array(rawPts.map(pt => pt[axis]));
    for (let col = 0; col < n; col++) {
      let piv = col, best = Math.abs(M[col * n + col]);
      for (let row = col + 1; row < n; row++) {
        const v = Math.abs(M[row * n + col]);
        if (v > best) { best = v; piv = row; }
      }
      if (piv !== col) {
        for (let k = col; k < n; k++) {
          const tmp = M[col * n + k]; M[col * n + k] = M[piv * n + k]; M[piv * n + k] = tmp;
        }
        const rt = rhs[col]; rhs[col] = rhs[piv]; rhs[piv] = rt;
      }
      const d = M[col * n + col];
      if (!(Math.abs(d) > 1e-18)) continue;
      for (let row = col + 1; row < n; row++) {
        const f = M[row * n + col] / d;
        for (let k = col; k < n; k++) M[row * n + k] -= f * M[col * n + k];
        rhs[row] -= f * rhs[col];
      }
    }
    const out = new Array<number>(n);
    for (let row = n - 1; row >= 0; row--) {
      let sum = rhs[row];
      for (let col = row + 1; col < n; col++) sum -= M[row * n + col] * out[col];
      out[row] = Math.abs(M[row * n + row]) > 1e-18 ? sum / M[row * n + row] : rawPts[row][axis];
    }
    return out;
  };
  const cx = solveAxis(0), cy = solveAxis(1), cz = solveAxis(2);
  const cps: Point[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0) cps.push(pStart3);
    else if (i === n - 1) cps.push(pEnd3);
    else cps.push([cx[i], cy[i], cz[i]]);
  }
  return {
    kind: 'curve',
    id,
    degree: p,
    knots,
    controlPoints: cps,
    weights: new Array(n).fill(1),
  };
}

function safeId(raw: string): string {
  const s = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : `_${s}`;
}

function makeRuledSurfaceFrom2DCurves(
  id: string,
  cBot: Curve,
  cTop: Curve,
): Surface {
  const surface: Surface = {
    kind: 'surface',
    id: safeId(id),
    degreeU: cBot.degree,
    degreeV: 1,
    knotsU: [...cBot.knots],
    knotsV: [0, 0, 1, 1],
    controlPoints: cBot.controlPoints.map((p, i) => [p, cTop.controlPoints[i]]),
    weights: cBot.weights.map((w, i) => [w, cTop.weights[i]]),
  };
  validateSurface(surface);
  return surface;
}

/** Build a C1-smooth extended PatchWithD1 for a ruled surface `s(u, v) = (1-v)*b(u) + v*t(u)`. */
function makeRuledExtendedPatch(
  surface: Surface,
  uPadLeft: number,
  uPadRight: number,
): PatchWithD1 {
  const [u0, u1] = [surface.knotsU[surface.degreeU], surface.knotsU[surface.controlPoints.length]];
  const [v0, v1] = [surface.knotsV[surface.degreeV], surface.knotsV[surface.controlPoints[0].length]];
  const d00 = evaluateSurfaceD1(surface, u0, v0), d01 = evaluateSurfaceD1(surface, u0, v1);
  const d10 = evaluateSurfaceD1(surface, u1, v0), d11 = evaluateSurfaceD1(surface, u1, v1);
  const uSpan = u1 - u0;
  const vSpan = v1 - v0;
  const duLeftBot = scale(d00.du, uSpan), duLeftTop = scale(d01.du, uSpan);
  const duRightBot = scale(d10.du, uSpan), duRightTop = scale(d11.du, uSpan);
  const at = ([u, v]: readonly [number, number]): Point => {
    const vNorm = (v - v0) / vSpan;
    if (u < u0) {
      const s = (u - u0) / uSpan;
      const pBot = add(d00.point, scale(duLeftBot, s));
      const pTop = add(d01.point, scale(duLeftTop, s));
      return add(scale(pBot, 1 - vNorm), scale(pTop, vNorm));
    }
    if (u > u1) {
      const s = (u - u1) / uSpan;
      const pBot = add(d10.point, scale(duRightBot, s));
      const pTop = add(d11.point, scale(duRightTop, s));
      return add(scale(pBot, 1 - vNorm), scale(pTop, vNorm));
    }
    const vc = Math.min(v1, Math.max(v0, v));
    if (vc === v) return evaluateSurface(surface, u, v);
    const r = evaluateSurfaceD1(surface, u, vc);
    return add(r.point, scale(r.dv, v - vc));
  };
  const d1 = ([u, v]: readonly [number, number], out: Float64Array | number[]): boolean => {
    const vNorm = (v - v0) / vSpan;
    const dvScale = 1 / vSpan;
    if (u < u0) {
      const s = (u - u0) / uSpan;
      const pBot = add(d00.point, scale(duLeftBot, s));
      const pTop = add(d01.point, scale(duLeftTop, s));
      const pt = add(scale(pBot, 1 - vNorm), scale(pTop, vNorm));
      const duVec = add(scale(d00.du, 1 - vNorm), scale(d01.du, vNorm));
      const dvVec = scale(sub(pTop, pBot), dvScale);
      out[0] = pt[0]; out[1] = pt[1]; out[2] = pt[2];
      out[3] = duVec[0]; out[4] = duVec[1]; out[5] = duVec[2];
      out[6] = dvVec[0]; out[7] = dvVec[1]; out[8] = dvVec[2];
      return true;
    }
    if (u > u1) {
      const s = (u - u1) / uSpan;
      const pBot = add(d10.point, scale(duRightBot, s));
      const pTop = add(d11.point, scale(duRightTop, s));
      const pt = add(scale(pBot, 1 - vNorm), scale(pTop, vNorm));
      const duVec = add(scale(d10.du, 1 - vNorm), scale(d11.du, vNorm));
      const dvVec = scale(sub(pTop, pBot), dvScale);
      out[0] = pt[0]; out[1] = pt[1]; out[2] = pt[2];
      out[3] = duVec[0]; out[4] = duVec[1]; out[5] = duVec[2];
      out[6] = dvVec[0]; out[7] = dvVec[1]; out[8] = dvVec[2];
      return true;
    }
    const vc = Math.min(v1, Math.max(v0, v));
    const r = evaluateSurfaceD1(surface, u, vc);
    const pt = vc === v ? r.point : add(r.point, scale(r.dv, v - vc));
    out[0] = pt[0]; out[1] = pt[1]; out[2] = pt[2];
    out[3] = r.du[0]; out[4] = r.du[1]; out[5] = r.du[2];
    out[6] = r.dv[0]; out[7] = r.dv[1]; out[8] = r.dv[2];
    return true;
  };
  return {
    at,
    d1,
    box: [[u0 - uPadLeft, v0], [u1 + uPadRight, v1]],
  };
}

/** Extend a 2D conic/circular drafted arc wall analytically for exact SSI (`#6`) with no spline approximation. */
function makeConeExtendedPatch(
  center2: XY,
  rBot: number,
  rTop: number,
  a0: number,
  a1: number,
  sBot: number,
  sTop: number,
  to3: (x: number, y: number, s: number) => Point,
  e1: Point,
  e2: Point,
  d: Point,
): PatchWithD1 {
  const spanA = a1 - a0;
  const ds = sTop - sBot;
  const dr = rTop - rBot;
  const ptAt = (a: number, v: number): Point => {
    const r = rBot + v * dr;
    const x = center2[0] + r * Math.cos(a);
    const y = center2[1] + r * Math.sin(a);
    return to3(x, y, sBot + v * ds);
  };
  const d1 = ([u, v]: readonly [number, number], out: Float64Array | number[]): boolean => {
    const a = a0 + u * spanA;
    const ca = Math.cos(a), sa = Math.sin(a);
    const r = rBot + v * dr;
    const pt = ptAt(a, v);
    const du2X = -r * sa * spanA, du2Y = r * ca * spanA;
    const du = add(scale(e1, du2X), scale(e2, du2Y));
    const dv = add(add(scale(e1, dr * ca), scale(e2, dr * sa)), scale(d, ds));
    out[0] = pt[0]; out[1] = pt[1]; out[2] = pt[2];
    out[3] = du[0]; out[4] = du[1]; out[5] = du[2];
    out[6] = dv[0]; out[7] = dv[1]; out[8] = dv[2];
    return true;
  };
  return {
    at: ([u, v]) => ptAt(a0 + u * spanA, v),
    d1,
    box: [[0, 0], [1, 1]],
  };
}

/** Build a C1-smooth extended 3D Surface for an open-run drafted curve trimmed at `[uLo, uHi]` outside `[0, 1]`. */
function widenRuledSurfaceForOpenTrim(
  id: string,
  baseBot2Raw: NurbsCurve2,
  baseTop2Raw: NurbsCurve2,
  uMinKeep: number,
  uMaxKeep: number,
  sBot: number,
  sTop: number,
  to3: (x: number, y: number, s: number) => Point,
): Surface {
  const baseBot2: NurbsCurve2 = {
    degree: baseBot2Raw.degree,
    knots: normalizeNurbs2Knots(baseBot2Raw.knots),
    controlPoints: baseBot2Raw.controlPoints.map(p => [p[0], p[1]]),
    weights: nurbs2Weights(baseBot2Raw),
  };
  const baseTop2: NurbsCurve2 = {
    degree: baseTop2Raw.degree,
    knots: normalizeNurbs2Knots(baseTop2Raw.knots),
    controlPoints: baseTop2Raw.controlPoints.map(p => [p[0], p[1]]),
    weights: nurbs2Weights(baseTop2Raw),
  };
  const [u0, u1] = nurbs2Domain(baseBot2);
  if (uMinKeep >= u0 - 1e-12 && uMaxKeep <= u1 + 1e-12) {
    const cB: Curve = {
      kind: 'curve', id: `${id}_ub`, degree: baseBot2.degree, knots: [...baseBot2.knots],
      controlPoints: baseBot2.controlPoints.map(p => to3(p[0], p[1], sBot)),
      weights: nurbs2Weights(baseBot2),
    };
    const cT: Curve = {
      kind: 'curve', id: `${id}_ut`, degree: baseTop2.degree, knots: [...baseTop2.knots],
      controlPoints: baseTop2.controlPoints.map(p => to3(p[0], p[1], sTop)),
      weights: nurbs2Weights(baseTop2),
    };
    return makeRuledSurfaceFrom2DCurves(id, cB, cT);
  }
  const b0 = evaluateNurbs2D1(baseBot2, u0), b1 = evaluateNurbs2D1(baseBot2, u1);
  const t0 = evaluateNurbs2D1(baseTop2, u0), t1 = evaluateNurbs2D1(baseTop2, u1);
  const span = u1 - u0;
  const needLeft = uMinKeep < u0 - 1e-12 ? (u0 - uMinKeep) : 0;
  const needRight = uMaxKeep > u1 + 1e-12 ? (uMaxKeep - u1) : 0;
  const sLo = u0 - needLeft, sHi = u1 + needRight;
  const extraPoles = (needLeft > 0 ? baseBot2.degree : 0) + (needRight > 0 ? baseBot2.degree : 0);

  // Exact piecewise C1 tangent-apron concatenation preserving baseBot2/baseTop2 identically inside [u0, u1].
  if (baseBot2.controlPoints.length + extraPoles <= 16) {
    const deg = baseBot2.degree;
    const wArr = nurbs2Weights(baseBot2);
    const wStart = wArr[0], wEnd = wArr[wArr.length - 1];
    const pB0 = baseBot2.controlPoints[0], pBEnd = baseBot2.controlPoints[baseBot2.controlPoints.length - 1];
    const pT0 = baseTop2.controlPoints[0], pTEnd = baseTop2.controlPoints[baseTop2.controlPoints.length - 1];
    const pBLo: XY = [pB0[0] - needLeft * b0.derivative[0], pB0[1] - needLeft * b0.derivative[1]];
    const pTLo: XY = [pT0[0] - needLeft * t0.derivative[0], pT0[1] - needLeft * t0.derivative[1]];
    const pBHi: XY = [pBEnd[0] + needRight * b1.derivative[0], pBEnd[1] + needRight * b1.derivative[1]];
    const pTHi: XY = [pTEnd[0] + needRight * t1.derivative[0], pTEnd[1] + needRight * t1.derivative[1]];

    const leftB: XY[] = [], leftT: XY[] = [], leftW: number[] = [];
    if (needLeft > 0) {
      for (let k = 0; k < deg; k++) {
        const f = k / deg;
        leftB.push([pBLo[0] + f * (pB0[0] - pBLo[0]), pBLo[1] + f * (pB0[1] - pBLo[1])]);
        leftT.push([pTLo[0] + f * (pT0[0] - pTLo[0]), pTLo[1] + f * (pT0[1] - pTLo[1])]);
        leftW.push(wStart);
      }
    }
    const rightB: XY[] = [], rightT: XY[] = [], rightW: number[] = [];
    if (needRight > 0) {
      for (let k = 1; k <= deg; k++) {
        const f = k / deg;
        rightB.push([pBEnd[0] + f * (pBHi[0] - pBEnd[0]), pBEnd[1] + f * (pBHi[1] - pBEnd[1])]);
        rightT.push([pTEnd[0] + f * (pTHi[0] - pTEnd[0]), pTEnd[1] + f * (pTHi[1] - pTEnd[1])]);
        rightW.push(wEnd);
      }
    }
    const midInnerKnots = baseBot2.knots.slice(deg + 1, baseBot2.knots.length - (deg + 1));
    const rawKnots: number[] = [
      ...(needLeft > 0 ? [...new Array(deg + 1).fill(sLo), ...new Array(deg).fill(u0)] : new Array(deg + 1).fill(u0)),
      ...midInnerKnots,
      ...(needRight > 0 ? [...new Array(deg).fill(u1), ...new Array(deg + 1).fill(sHi)] : new Array(deg + 1).fill(u1)),
    ];
    const totalSpan = sHi - sLo;
    const normKnots = rawKnots.map(k => (k - sLo) / totalSpan);
    const allB = [...leftB, ...baseBot2.controlPoints, ...rightB];
    const allT = [...leftT, ...baseTop2.controlPoints, ...rightT];
    const allW = [...leftW, ...wArr, ...rightW];
    const cBExact: Curve = {
      kind: 'curve', id: `${id}_eb`, degree: deg, knots: normKnots,
      controlPoints: allB.map(p => to3(p[0], p[1], sBot)),
      weights: allW,
    };
    const cTExact: Curve = {
      kind: 'curve', id: `${id}_et`, degree: deg, knots: normKnots,
      controlPoints: allT.map(p => to3(p[0], p[1], sTop)),
      weights: allW,
    };
    return makeRuledSurfaceFrom2DCurves(id, cBExact, cTExact);
  }
  const evalBot = (s: number): XY => s < u0
    ? [b0.point[0] + ((s - u0) / span) * b0.derivative[0] * span, b0.point[1] + ((s - u0) / span) * b0.derivative[1] * span]
    : s > u1
      ? [b1.point[0] + ((s - u1) / span) * b1.derivative[0] * span, b1.point[1] + ((s - u1) / span) * b1.derivative[1] * span]
      : evaluateNurbs2(baseBot2, s);
  const evalTop = (s: number): XY => s < u0
    ? [t0.point[0] + ((s - u0) / span) * t0.derivative[0] * span, t0.point[1] + ((s - u0) / span) * t0.derivative[1] * span]
    : s > u1
      ? [t1.point[0] + ((s - u1) / span) * t1.derivative[0] * span, t1.point[1] + ((s - u1) / span) * t1.derivative[1] * span]
      : evaluateNurbs2(baseTop2, s);
  const N = 16;
  const deg = Math.min(3, baseBot2.degree);
  const totalSpanS = sHi - sLo;
  const tL = needLeft > 0 ? needLeft / totalSpanS : 0;
  const tR = needRight > 0 ? (totalSpanS - needRight) / totalSpanS : 1;
  const leftBreakMult = needLeft > 0 ? deg : 0;
  const rightBreakMult = needRight > 0 ? deg : 0;
  const midInnerCount = Math.max(1, N - deg - 1 - leftBreakMult - rightBreakMult);
  const knots: number[] = [];
  for (let k = 0; k <= deg; k++) knots.push(0);
  for (let k = 0; k < leftBreakMult; k++) knots.push(tL);
  for (let k = 1; k <= midInnerCount; k++) knots.push(tL + (k / (midInnerCount + 1)) * (tR - tL));
  for (let k = 0; k < rightBreakMult; k++) knots.push(tR);
  for (let k = 0; k <= deg; k++) knots.push(1);
  const actualN = knots.length - deg - 1;
  const mat = new Float64Array(actualN * actualN);
  const greville: number[] = [];
  for (let i = 0; i < actualN; i++) {
    let sum = 0;
    for (let j = 1; j <= deg; j++) sum += knots[i + j];
    greville.push(sum / deg);
  }
  for (let r = 0; r < actualN; r++) {
    const u = greville[r];
    const sp = findSpan(actualN - 1, deg, u, knots);
    const bfs = basisFuns(sp, u, deg, knots);
    for (let c = 0; c <= deg; c++) mat[r * actualN + (sp - deg + c)] = bfs[c];
  }
  const solveGrid = (pts: XY[]): XY[] => {
    const outX = new Array<number>(actualN), outY = new Array<number>(actualN);
    for (const [axis, dst] of [[0, outX], [1, outY]] as const) {
      const M = new Float64Array(mat);
      const rhs = new Float64Array(pts.map(p => p[axis]));
      for (let col = 0; col < actualN; col++) {
        let piv = col, best = Math.abs(M[col * actualN + col]);
        for (let row = col + 1; row < actualN; row++) {
          const v = Math.abs(M[row * actualN + col]);
          if (v > best) { best = v; piv = row; }
        }
        if (piv !== col) {
          for (let k = col; k < actualN; k++) { const tmp = M[col * actualN + k]; M[col * actualN + k] = M[piv * actualN + k]; M[piv * actualN + k] = tmp; }
          const rt = rhs[col]; rhs[col] = rhs[piv]; rhs[piv] = rt;
        }
        const d = M[col * actualN + col];
        if (!(Math.abs(d) > 1e-18)) continue;
        for (let row = col + 1; row < actualN; row++) {
          const f = M[row * actualN + col] / d;
          for (let k = col; k < actualN; k++) M[row * actualN + k] -= f * M[col * actualN + k];
          rhs[row] -= f * rhs[col];
        }
      }
      for (let row = actualN - 1; row >= 0; row--) {
        let s = rhs[row];
        for (let col = row + 1; col < actualN; col++) s -= M[row * actualN + col] * dst[col];
        dst[row] = Math.abs(M[row * actualN + row]) > 1e-18 ? s / M[row * actualN + row] : pts[row][axis];
      }
    }
    return outX.map((x, idx) => [x, outY[idx]] as XY);
  };
  const sampleBots = greville.map(g => evalBot(sLo + g * (sHi - sLo)));
  const sampleTops = greville.map(g => evalTop(sLo + g * (sHi - sLo)));
  const cpB = solveGrid(sampleBots), cpT = solveGrid(sampleTops);
  const wOnes = new Array(actualN).fill(1);
  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: deg,
    degreeV: 1,
    knotsU: knots,
    knotsV: [0, 0, 1, 1],
    controlPoints: cpB.map((p, i) => [to3(p[0], p[1], sBot), to3(cpT[i][0], cpT[i][1], sTop)]),
    weights: wOnes.map(() => [1, 1]),
  };
  validateSurface(surface);
  return surface;
}

interface ExtractedLoopSeg {
  readonly seg: ProfileSegment;
  readonly sideFace: BrepFace;
  readonly faceName: string;
  readonly botEdge: BrepEdge;
  readonly selected: boolean;
}

/**
 * Draft selected curved walls and/or smooth tangent-chain walls on a straight prismatic solid
 * along cardinal or arbitrary pull `pullDir` about `neutralS` (coordinate along unit `pullDir`).
 */
export function draftTangentCurvedWallGroup(
  brep: Brep,
  names: readonly string[],
  pullDir: Point,
  neutralS: number | undefined,
  angleRad: number,
  rawId: string,
  fail: Fail,
): Brep | undefined {
  const id = safeId(rawId);
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.shells.length !== 1 || !brep.shells[0].closed) {
    return undefined;
  }
  const [e1, e2, d] = pullBasis(pullDir);
  let sMin = Infinity, sMax = -Infinity;
  for (const v of brep.vertices) {
    const s = dot(v.point, d);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }
  const H = sMax - sMin;
  if (!(H > 1e-7)) return undefined;
  const sizeScale = Math.max(1, H, ...brep.vertices.flatMap(v => v.point.map(Math.abs)));
  const tol = linearToleranceMM(sizeScale);

  const selectedIds = new Set<string>();
  const resolvedByInput: BrepFace[] = [];
  for (const req of names) {
    const matches = brep.faces.filter(f => f.name === req || (f.name ?? '').split('#')[0] === req);
    if (!matches.length) fail('REFERENCE', `no face named ${req} on the target body`, { diagnosticCode: 'DRAFT_FACE_MISSING', entityIds: [req] });
    for (const m of matches) {
      selectedIds.add(m.id);
      resolvedByInput.push(m);
    }
  }

  // Locate bottom and top planar caps perpendicular to pull direction `d`.
  const capCandidates = brep.faces.filter(f => {
    try {
      const g = faceGeometry(f, sizeScale);
      return g.kind === 'plane' && Math.abs(dot(g.n, d)) >= 1 - 1e-6;
    } catch { return false; }
  });
  const botCap = capCandidates.find(f => Math.abs(dot(faceGeometry(f, sizeScale).kind === 'plane' ? (faceGeometry(f, sizeScale) as { o: Point }).o : [0, 0, 0], d) - sMin) <= Math.max(1e-5 * H, 1e-6));
  const topCap = capCandidates.find(f => Math.abs(dot(faceGeometry(f, sizeScale).kind === 'plane' ? (faceGeometry(f, sizeScale) as { o: Point }).o : [0, 0, 0], d) - sMax) <= Math.max(1e-5 * H, 1e-6));
  if (!botCap || !topCap || botCap.id === topCap.id) return undefined;

  if (selectedIds.has(botCap.id) || selectedIds.has(topCap.id)) {
    fail('SELECTION', 'A draft takes side faces square to the pull, not an end cap.', {
      diagnosticCode: 'DRAFT_CAP_SELECTED',
    });
  }

  // Verify every selected face is strictly perpendicular to `d` over its entire interior domain (sampling within smooth spans away from C0 knots).
  for (const f of resolvedByInput) {
    if (f.surface.kind !== 'surface') return undefined;
    const uniqueU = [...new Set(f.surface.knotsU)].sort((a, b) => a - b);
    const uniqueV = [...new Set(f.surface.knotsV)].sort((a, b) => a - b);
    const uSamples: number[] = [];
    for (let s = 0; s + 1 < uniqueU.length; s++) {
      const a = uniqueU[s], b = uniqueU[s + 1];
      if (b - a > 1e-12) uSamples.push(a + 0.15 * (b - a), a + 0.5 * (b - a), a + 0.85 * (b - a));
    }
    const vSamples: number[] = [];
    for (let s = 0; s + 1 < uniqueV.length; s++) {
      const a = uniqueV[s], b = uniqueV[s + 1];
      if (b - a > 1e-12) vSamples.push(a + 0.25 * (b - a), a + 0.75 * (b - a));
    }
    for (const u of uSamples) {
      for (const v of vSamples) {
        const d1 = evaluateSurfaceD1(f.surface, u, v);
        const cr = cross(d1.du, d1.dv);
        const l = len(cr);
        if (l > 1e-12 && Math.abs(dot(cr, d) / l) > 1e-5) {
          fail('CAPABILITY', `Face ${f.name ?? f.id} is not square to the pull direction.`, {
            diagnosticCode: 'DRAFT_NON_SQUARE_PULL',
            entityIds: [f.name ?? f.id],
            measured: Math.acos(Math.min(1, Math.abs(dot(cr, d) / l))) * 180 / Math.PI,
            limit: 90,
            unit: 'deg',
          });
        }
      }
    }
  }

  const resolvedNeutral = neutralS ?? sMin;
  if (!Number.isFinite(resolvedNeutral) || resolvedNeutral < sMin - 1e-6 * H || resolvedNeutral > sMax + 1e-6 * H) {
    fail('SELECTION', `The Draft neutral plane (${+resolvedNeutral.toPrecision(6)} mm) must lie within the original caps [${+sMin.toPrecision(6)}, ${+sMax.toPrecision(6)}] mm.`, {
      diagnosticCode: 'DRAFT_NEUTRAL_RANGE',
      measured: resolvedNeutral,
      unit: 'mm',
    });
  }

  const slope = Math.tan(angleRad);
  const dBot = (sMin - resolvedNeutral) * slope;
  const dTop = (sMax - resolvedNeutral) * slope;

  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const facesByEdge = new Map<string, BrepFace[]>();
  for (const f of brep.faces) {
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid)!.coedges) {
        const eid = coedgeById.get(cid)!.edge;
        const arr = facesByEdge.get(eid) ?? [];
        arr.push(f);
        facesByEdge.set(eid, arr);
      }
    }
  }

  // Require all side walls connected to botCap/topCap to run as straight prismatic walls bridging caps.
  for (const f of brep.faces) {
    if (f.id === botCap.id || f.id === topCap.id) continue;
    const isSideBound = f.loops.some(lid => loopById.get(lid)!.coedges.some(cid => {
      const fs = facesByEdge.get(coedgeById.get(cid)!.edge) ?? [];
      return fs.some(x => x.id === botCap.id);
    }));
    if (!isSideBound) return undefined; // Body has stepped shoulders or extra fillets outside straight prism scope.
  }

  // Anchor 2D coordinate system on s=0 projection of first cap vertex for optimal numerical conditioning.
  const firstV = brep.vertices[0]?.point ?? [0, 0, 0];
  const o3: Point = sub(firstV, scale(d, dot(firstV, d)));
  const to3 = (x: number, y: number, s: number): Point => add(add(o3, add(scale(e1, x), scale(e2, y))), scale(d, s));

  // Extract outer & inner loops from `botCap` normalized to CCW (+d view).
  const extractedLoops: { isHole: boolean; outSign: 1 | -1; items: ExtractedLoopSeg[] }[] = [];
  for (const lid of botCap.loops) {
    const loop = loopById.get(lid)!;
    const rawItems: ExtractedLoopSeg[] = [];
    let areaSum = 0;
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid)!;
      const edge = edgeById.get(ce.edge)!;
      const incident = (facesByEdge.get(edge.id) ?? []).filter(f => f.id !== botCap.id);
      if (incident.length !== 1) return undefined;
      const sideFace = incident[0];
      const seg = curve3DToSegment2D(edge.curve, ce.sense === 'forward', e1, e2, o3, sizeScale);
      areaSum += segEndpointsAndTangents(seg).signedAreaContrib;
      rawItems.push({
        seg,
        sideFace,
        faceName: sideFace.name ?? sideFace.id,
        botEdge: edge,
        selected: selectedIds.has(sideFace.id),
      });
    }
    const items = areaSum >= 0
      ? rawItems
      : rawItems.slice().reverse().map(item => ({ ...item, seg: reverseProfileSeg(item.seg) }));
    const isHole = loop.kind === 'inner';
    const outSign: 1 | -1 = isHole ? -1 : 1;
    extractedLoops.push({ isHole, outSign, items });
  }

  // Verify ALL selected faces belong to extracted prismatic loops.
  const foundSelected = new Set(extractedLoops.flatMap(l => l.items.filter(it => it.selected).map(it => it.sideFace.id)));
  if (foundSelected.size !== selectedIds.size) {
    return undefined;
  }

  // Check tangent continuity transitions on every loop BEFORE building geometry.
  for (const loop of extractedLoops) {
    const items = loop.items, n = items.length;
    if (n === 1 && items[0].selected && items[0].seg.kind === 'nurbs') {
      // Closed 1-segment NURBS validation happens smoothly in validateAndOffsetCurveLoop.
      continue;
    }
    for (let i = 0; i < n; i++) {
      const curr = items[i], next = items[(i + 1) % n];
      const dCurr = segEndpointsAndTangents(curr.seg), dNext = segEndpointsAndTangents(next.seg);
      const cosJoint = dCurr.endTangent[0] * dNext.startTangent[0] + dCurr.endTangent[1] * dNext.startTangent[1];
      const isTangent = cosJoint >= TANGENT_COS_TOL;
      const jointPt3 = to3(curr.seg.end[0], curr.seg.end[1], resolvedNeutral);

      if (curr.selected !== next.selected && isTangent) {
        fail(
          'GEOMETRY',
          `Selected wall ${curr.selected ? curr.faceName : next.faceName} meets ${curr.selected ? next.faceName : curr.faceName} tangentially along (${+jointPt3[0].toFixed(4)}, ${+jointPt3[1].toFixed(4)}, ${+jointPt3[2].toFixed(4)}); invalid partial tangent-chain selection.`,
          {
            diagnosticCode: 'DRAFT_INVALID_CHAIN_TRANSITION',
            entityIds: [curr.faceName, next.faceName],
            location: jointPt3,
            recoveryHint: 'Select the complete G1 tangent chain of connected faces before applying Draft.',
          },
        );
      }
      if (curr.selected && next.selected && !isTangent && (curr.seg.kind === 'nurbs' || next.seg.kind === 'nurbs' || (curr.seg.kind === 'arc' && next.seg.kind === 'arc'))) {
        fail(
          'GEOMETRY',
          `The transition between ${curr.faceName} and ${next.faceName} at (${+jointPt3[0].toFixed(4)}, ${+jointPt3[1].toFixed(4)}, ${+jointPt3[2].toFixed(4)}) is not tangent.`,
          {
            diagnosticCode: 'DRAFT_INVALID_CHAIN_TRANSITION',
            entityIds: [curr.faceName, next.faceName],
            location: jointPt3,
            recoveryHint: 'Ensure G1 tangent continuity between curved walls in the chain.',
          },
        );
      }
    }
  }

  // Solve each loop: full-loop via `validateAndOffsetCurveLoop`, unselected kept verbatim, partial via #6 SSI trimming.
  interface SolvedWallPiece {
    readonly faceName: string;
    readonly origFaceId: string;
    readonly surface: Surface;
    readonly outNormal0: XY;
    readonly botSeg: ProfileSegment;
    readonly topSeg: ProfileSegment;
    readonly botCurve3: Curve;
    readonly topCurve3: Curve;
    readonly seamStartCurve3: Curve; // connects botStart -> topStart
    readonly startBotPt: Point;
    readonly startTopPt: Point;
    readonly analytic?: AnalyticSurfaceDescriptor;
    readonly sense: 'forward' | 'reversed';
  }
  const solvedLoops: { isHole: boolean; outSign: 1 | -1; walls: SolvedWallPiece[] }[] = [];

  const toCurve3 = (seg: ProfileSegment, n2: NurbsCurve2 | null, sVal: number, cid: string): Curve => {
    if (n2) {
      return {
        kind: 'curve',
        id: cid,
        degree: n2.degree,
        knots: [...n2.knots],
        controlPoints: n2.controlPoints.map(p => to3(p[0], p[1], sVal)),
        weights: nurbs2Weights(n2),
      };
    }
    if (seg.kind === 'line') {
      return {
        kind: 'curve',
        id: cid,
        degree: 1,
        knots: [0, 0, 1, 1],
        controlPoints: [to3(seg.start[0], seg.start[1], sVal), to3(seg.end[0], seg.end[1], sVal)],
        weights: [1, 1],
      };
    }
    if (seg.kind === 'arc') {
      const localC = segmentCurve(seg, 0, cid);
      return {
        kind: 'curve',
        id: cid,
        degree: localC.degree,
        knots: [...localC.knots],
        controlPoints: localC.controlPoints.map(p => to3(p[0], p[1], sVal)),
        weights: [...localC.weights],
      };
    }
    const c2: NurbsCurve2 = { degree: seg.degree, knots: seg.knots, controlPoints: seg.controlPoints, weights: seg.weights };
    return {
      kind: 'curve',
      id: cid,
      degree: c2.degree,
      knots: [...c2.knots],
      controlPoints: c2.controlPoints.map(p => to3(p[0], p[1], sVal)),
      weights: nurbs2Weights(c2),
    };
  };

  for (let li = 0; li < extractedLoops.length; li++) {
    const loop = extractedLoops[li];
    const allSel = loop.items.every(it => it.selected);
    const noneSel = loop.items.every(it => !it.selected);

    if (allSel || noneSel) {
      const deltaBot = allSel ? dBot : 0, deltaTop = allSel ? dTop : 0;
      const offsetRes = validateAndOffsetCurveLoop(
        loop.items.map(it => it.seg),
        loop.items.map(it => it.faceName),
        loop.outSign,
        deltaBot,
        deltaTop,
        sMin,
        sMax,
        sizeScale,
      );
      const walls: SolvedWallPiece[] = [];
      for (let i = 0; i < offsetRes.bottomSegments.length; i++) {
        const bSeg = offsetRes.bottomSegments[i], tSeg = offsetRes.topSegments[i];
        const pair = offsetRes.nurbsPairs[i];
        const cBot3 = toCurve3(bSeg, pair ? pair[0] : null, sMin, `${id}_l${li}_bc${i}`);
        const cTop3 = toCurve3(tSeg, pair ? pair[1] : null, sMax, `${id}_l${li}_tc${i}`);
        const pStartBot = to3(bSeg.start[0], bSeg.start[1], sMin);
        const pStartTop = to3(tSeg.start[0], tSeg.start[1], sMax);
        const seamCurve: Curve = {
          kind: 'curve',
          id: `${id}_l${li}_sc${i}`,
          degree: 1,
          knots: [0, 0, 1, 1],
          controlPoints: [pStartBot, pStartTop],
          weights: [1, 1],
        };
        const outN2 = offsetRes.startOutNormals[i];
        const outW3 = add(scale(e1, outN2[0]), scale(e2, outN2[1]));
        const surface = makeRuledSurfaceFrom2DCurves(`${id}_l${li}_s${i}`, cBot3, cTop3);
        const sense: 'forward' | 'reversed' = dot(surfaceNormalAtCentre(surface), outW3) >= 0 ? 'forward' : 'reversed';
        let analytic: AnalyticSurfaceDescriptor | undefined;
        if (bSeg.kind === 'line') {
          analytic = planeDescriptorFromBilinear(surface, sense);
        } else if (bSeg.kind === 'arc' && tSeg.kind === 'arc') {
          const arcOutSign = loop.outSign * (bSeg.sweep >= 0 ? 1 : -1) >= 0 ? 1 : -1;
          if (Math.abs(tSeg.radius - bSeg.radius) <= 1e-12 * Math.max(1, bSeg.radius, tSeg.radius)) {
            analytic = analyticCylinder(to3(bSeg.center[0], bSeg.center[1], sMin), d, bSeg.radius, arcOutSign);
          } else {
            const halfA = Math.atan2(Math.abs(tSeg.radius - bSeg.radius), H);
            if (halfA > 0 && halfA < Math.PI / 2) {
              analytic = tSeg.radius > bSeg.radius
                ? analyticCone(to3(bSeg.center[0], bSeg.center[1], sMin), d, bSeg.radius, halfA, arcOutSign)
                : analyticCone(to3(bSeg.center[0], bSeg.center[1], sMax), scale(d, -1), tSeg.radius, halfA, arcOutSign);
            }
          }
        }
        walls.push({
          faceName: offsetRes.sideFaceNames[i],
          origFaceId: loop.items[Math.min(i, loop.items.length - 1)].sideFace.id,
          surface,
          outNormal0: outN2,
          botSeg: bSeg,
          topSeg: tSeg,
          botCurve3: cBot3,
          topCurve3: cTop3,
          seamStartCurve3: seamCurve,
          startBotPt: pStartBot,
          startTopPt: pStartTop,
          analytic,
          sense,
        });
      }
      solvedLoops.push({ isHole: loop.isHole, outSign: loop.outSign, walls });
      continue;
    }

    // Partial selection (open runs separated by G0 corners against unselected stationary planar/curved neighbors).
    const items = loop.items, n = items.length;
    const posTol = Math.min(1e-5 * Math.max(1, sizeScale), 1e-4);
    const normalTol = 1e-4;
    const marginDist = 4 * Math.max(Math.abs(dBot), Math.abs(dTop)) + 2;

    interface SegmentModel {
      readonly baseItem: ExtractedLoopSeg;
      readonly dBotSeg: number;
      readonly dTopSeg: number;
      // Full unclipped 2D segment curves at `sMin` and `sMax`, plus 3D surface (`u in [0,1]`) and optional extended Patch for SSI.
      readonly botFull: ProfileSegment;
      readonly topFull: ProfileSegment;
      readonly botNurbs2?: NurbsCurve2;
      readonly topNurbs2?: NurbsCurve2;
      readonly fullSurface: Surface;
      readonly patch: PatchWithD1;
      readonly uPadLeft: number;
      readonly uPadRight: number;
      readonly extArcLo?: number;
      readonly extArcHi?: number;
      readonly extLineDir?: XY;
      readonly extLineLen?: number;
      readonly outNormalAt: (uNorm: number) => XY;
    }

    const models: SegmentModel[] = items.map((item, itemIdx) => {
      const s = item.seg;
      const dB = item.selected ? dBot : 0;
      const dT = item.selected ? dTop : 0;
      const diff = segEndpointsAndTangents(s);
      if (s.kind === 'line') {
        const dir = diff.startTangent;
        const nOut: XY = [loop.outSign * dir[1], -loop.outSign * dir[0]];
        const pB0: XY = [s.start[0] - dB * nOut[0], s.start[1] - dB * nOut[1]];
        const pB1: XY = [s.end[0] - dB * nOut[0], s.end[1] - dB * nOut[1]];
        const pT0: XY = [s.start[0] - dT * nOut[0], s.start[1] - dT * nOut[1]];
        const pT1: XY = [s.end[0] - dT * nOut[0], s.end[1] - dT * nOut[1]];
        const segB: ProfileSegment = { kind: 'line', start: pB0, end: pB1, length: s.length };
        const segT: ProfileSegment = { kind: 'line', start: pT0, end: pT1, length: s.length };
        const uPad = marginDist / Math.max(1e-6, s.length);
        const exB0: XY = [pB0[0] - marginDist * dir[0], pB0[1] - marginDist * dir[1]];
        const exB1: XY = [pB1[0] + marginDist * dir[0], pB1[1] + marginDist * dir[1]];
        const exT0: XY = [pT0[0] - marginDist * dir[0], pT0[1] - marginDist * dir[1]];
        const exT1: XY = [pT1[0] + marginDist * dir[0], pT1[1] + marginDist * dir[1]];
        const extSurf = makeRuledSurfaceFrom2DCurves(
          `${id}_ext_w${itemIdx}`,
          toCurve3({ kind: 'line', start: exB0, end: exB1, length: s.length + 2 * marginDist }, null, sMin, `${id}_elb_w${itemIdx}`),
          toCurve3({ kind: 'line', start: exT0, end: exT1, length: s.length + 2 * marginDist }, null, sMax, `${id}_elt_w${itemIdx}`),
        );
        const baseSurf = makeRuledSurfaceFrom2DCurves(
          `${id}_base_w${itemIdx}`,
          toCurve3(segB, null, sMin, `${id}_blb_w${itemIdx}`),
          toCurve3(segT, null, sMax, `${id}_blt_w${itemIdx}`),
        );
        const patch = makeRuledExtendedPatch(baseSurf, uPad, uPad);
        void extSurf;
        return {
          baseItem: item,
          dBotSeg: dB,
          dTopSeg: dT,
          botFull: segB,
          topFull: segT,
          fullSurface: baseSurf,
          patch,
          uPadLeft: uPad,
          uPadRight: uPad,
          extLineDir: dir,
          extLineLen: s.length,
          outNormalAt: () => nOut,
        };
      }
      if (s.kind === 'arc') {
        const arcSign = s.sweep >= 0 ? 1 : -1;
        for (const delta of [dB, dT]) {
          const r = s.radius - loop.outSign * delta * arcSign;
          if (!(r > 1e-4 * s.radius && r > tol)) {
            fail('GEOMETRY', `[OFFSET_FOLDS] curved wall ${item.faceName} collapses at draft offset.`, {
              diagnosticCode: 'OFFSET_FOLDS',
              entityIds: [item.faceName],
              measured: r,
              limit: Math.max(1e-4 * s.radius, tol),
              unit: 'mm',
            });
          }
        }
        const rB = s.radius - loop.outSign * dB * arcSign;
        const rT = s.radius - loop.outSign * dT * arcSign;
        const padA = Math.min(Math.PI / 3, marginDist / Math.max(0.5, Math.min(rB, rT)));
        const aExt0 = s.startAngle - (arcSign >= 0 ? padA : -padA);
        const extSweep = s.sweep + (arcSign >= 0 ? 2 * padA : -2 * padA);
        const segB: ProfileSegment = {
          kind: 'arc', center: s.center, radius: rB,
          start: [s.center[0] + rB * Math.cos(s.startAngle), s.center[1] + rB * Math.sin(s.startAngle)],
          end: [s.center[0] + rB * Math.cos(s.startAngle + s.sweep), s.center[1] + rB * Math.sin(s.startAngle + s.sweep)],
          startAngle: s.startAngle, sweep: s.sweep, length: rB * Math.abs(s.sweep),
        };
        const segT: ProfileSegment = {
          kind: 'arc', center: s.center, radius: rT,
          start: [s.center[0] + rT * Math.cos(s.startAngle), s.center[1] + rT * Math.sin(s.startAngle)],
          end: [s.center[0] + rT * Math.cos(s.startAngle + s.sweep), s.center[1] + rT * Math.sin(s.startAngle + s.sweep)],
          startAngle: s.startAngle, sweep: s.sweep, length: rT * Math.abs(s.sweep),
        };
        const patch = makeConeExtendedPatch(
          s.center, rB, rT, aExt0, aExt0 + extSweep, sMin, sMax, to3, e1, e2, d,
        );
        const baseSurf = makeRuledSurfaceFrom2DCurves(
          `${id}_base_w${itemIdx}`,
          toCurve3(segB, null, sMin, `${id}_ab_w${itemIdx}`),
          toCurve3(segT, null, sMax, `${id}_at_w${itemIdx}`),
        );
        return {
          baseItem: item,
          dBotSeg: dB,
          dTopSeg: dT,
          botFull: segB,
          topFull: segT,
          fullSurface: baseSurf,
          patch,
          uPadLeft: 0,
          uPadRight: 0,
          extArcLo: aExt0,
          extArcHi: aExt0 + extSweep,
          outNormalAt: (u: number) => {
            const ang = s.startAngle + u * s.sweep;
            const tang: XY = [-arcSign * Math.sin(ang), arcSign * Math.cos(ang)];
            return [loop.outSign * tang[1], -loop.outSign * tang[0]];
          },
        };
      }
      // `nurbs` face (single curve or open boundary face): fit bounded ruled NURBS surface.
      const nc: NurbsCurve2 = { degree: s.degree, knots: s.knots, controlPoints: s.controlPoints, weights: s.weights };
      if (!item.selected) {
        const cB3 = toCurve3(s, nc, sMin, `${id}_nb_w${itemIdx}`);
        const cT3 = toCurve3(s, nc, sMax, `${id}_nt_w${itemIdx}`);
        const surf = makeRuledSurfaceFrom2DCurves(`${id}_ns_w${itemIdx}`, cB3, cT3);
        const uPad = marginDist / Math.max(1e-6, s.length);
        return {
          baseItem: item, dBotSeg: 0, dTopSeg: 0,
          botFull: s, topFull: s, botNurbs2: nc, topNurbs2: nc,
          fullSurface: surf, patch: makeRuledExtendedPatch(surf, uPad, uPad),
          uPadLeft: uPad, uPadRight: uPad,
          outNormalAt: (u: number) => {
            const [u0, u1] = nurbs2Domain(nc);
            const ev = evaluateNurbs2D1(nc, u0 + u * (u1 - u0));
            const tang = unit2(ev.derivative[0], ev.derivative[1]);
            return [loop.outSign * tang[1], -loop.outSign * tang[0]];
          },
        };
      }
      validateNurbsCurveSmooth2D(nc, sizeScale, item.faceName, resolvedNeutral);
      checkNurbsOffsetFolds(nc, loop.outSign * dB, loop.outSign * dT, item.faceName, resolvedNeutral);
      // Fit bot & top on one shared knot basis so ruled patch stays clean on `[0, 1]^2`.
      const dMaxAbs = Math.abs(dB) >= Math.abs(dT) ? dB : dT;
      const pcs = fitDraftedNurbsSegment(nc, loop.outSign, dMaxAbs, sMin, sMax, sizeScale, posTol, normalTol, item.faceName);
      let botN2: NurbsCurve2, topN2: NurbsCurve2;
      if (pcs.length === 1) {
        const refB = pcs[0].baseCurve2;
        if (Math.abs(dB) <= 1e-14) {
          botN2 = refB;
          topN2 = pcs[0].offsetCurve2;
        } else {
          const fitSingleAt = (deltaVal: number): NurbsCurve2 => {
            if (Math.abs(deltaVal) <= 1e-14) return refB;
            return fitCompanionOffsetOnSameBasis(refB, loop.outSign * deltaVal, (u: number) => {
              const ev = evaluateNurbs2D2(refB, u, false);
              const outN: XY = [loop.outSign * ev.tangent[1], -loop.outSign * ev.tangent[0]];
              const factor = 1 - loop.outSign * deltaVal * ev.kappaLeft;
              return {
                pt: [ev.p[0] - deltaVal * outN[0], ev.p[1] - deltaVal * outN[1]] as XY,
                d1: [factor * ev.d1[0], factor * ev.d1[1]] as XY,
              };
            });
          };
          botN2 = Math.abs(dB - dMaxAbs) <= 1e-14 ? pcs[0].offsetCurve2 : fitSingleAt(dB);
          topN2 = Math.abs(dT - dMaxAbs) <= 1e-14 ? pcs[0].offsetCurve2 : fitSingleAt(dT);
        }
      } else {
        // Multi-span high curvature open NURBS wall: refuse split ambiguity unless full-loop; wait — combine into degree 3 16-pole approximation if within tolerance, else split pieces!
        // Note: most CAD NURBS wall edges fit in <= 16 poles on 1 piece; if > 1 piece, fail with actionable tolerance note.
        fail('CAPABILITY', `Curved spline wall ${item.faceName} requires internal patch splitting along an open sharp boundary; split the spline first or select the closed chain.`, {
          diagnosticCode: 'APPROX_TOLERANCE_NOT_MET',
          entityIds: [item.faceName],
        });
      }
      const cBot3 = toCurve3(s, botN2, sMin, `${id}_ob_w${itemIdx}`);
      const cTop3 = toCurve3(s, topN2, sMax, `${id}_ot_w${itemIdx}`);
      const surf = makeRuledSurfaceFrom2DCurves(`${id}_os_w${itemIdx}`, cBot3, cTop3);
      const uPad = marginDist / Math.max(1e-6, s.length);
      return {
        baseItem: item, dBotSeg: dB, dTopSeg: dT,
        botFull: s, topFull: s, botNurbs2: botN2, topNurbs2: topN2,
        fullSurface: surf, patch: makeRuledExtendedPatch(surf, uPad, uPad),
        uPadLeft: uPad, uPadRight: uPad,
        outNormalAt: (u: number) => {
          const [u0, u1] = nurbs2Domain(nc);
          const ev = evaluateNurbs2D1(nc, u0 + u * (u1 - u0));
          const tang = unit2(ev.derivative[0], ev.derivative[1]);
          return [loop.outSign * tang[1], -loop.outSign * tang[0]];
        },
      };
    });

    // Helper: intersect model `A` (ending around its u=1 end) and model `B` (starting around its u=0 end) cleanly.
    interface CornerTrim {
      readonly endBotParamA: number;
      readonly endTopParamA: number;
      readonly startBotParamB: number;
      readonly startTopParamB: number;
      readonly botPt3: Point;
      readonly topPt3: Point;
      readonly botPt2: XY;
      readonly topPt2: XY;
      readonly seamCurve3: Curve; // connects botPt3 -> topPt3
    }

    const trims: CornerTrim[] = [];
    for (let i = 0; i < n; i++) {
      const mA = models[i], mB = models[(i + 1) % n];
      const jointXYOrig = mA.baseItem.seg.end;
      const neutralPt3D = to3(jointXYOrig[0], jointXYOrig[1], resolvedNeutral);

      if (!mA.baseItem.selected && !mB.baseItem.selected) {
        const b3 = to3(jointXYOrig[0], jointXYOrig[1], sMin), t3 = to3(jointXYOrig[0], jointXYOrig[1], sMax);
        const sCurve: Curve = { kind: 'curve', id: `${id}_l${li}_j${i}`, degree: 1, knots: [0, 0, 1, 1], controlPoints: [b3, t3], weights: [1, 1] };
        trims.push({ endBotParamA: 1, endTopParamA: 1, startBotParamB: 0, startTopParamB: 0, botPt3: b3, topPt3: t3, botPt2: jointXYOrig, topPt2: jointXYOrig, seamCurve3: sCurve });
        continue;
      }

      if (mA.baseItem.selected && mB.baseItem.selected) {
        if (mA.botFull.kind === 'line' && mB.botFull.kind === 'line') {
          const intersect2D = (a: Extract<ProfileSegment, { kind: 'line' }>, b: Extract<ProfileSegment, { kind: 'line' }>): XY => {
            const da = unit2(a.end[0] - a.start[0], a.end[1] - a.start[1]);
            const db = unit2(b.end[0] - b.start[0], b.end[1] - b.start[1]);
            const det = da[0] * db[1] - da[1] * db[0];
            if (Math.abs(det) <= 1e-12) return [0.5 * (a.end[0] + b.start[0]), 0.5 * (a.end[1] + b.start[1])];
            const rx = b.start[0] - a.end[0], ry = b.start[1] - a.end[1];
            const s = (rx * db[1] - ry * db[0]) / det;
            return [a.end[0] + s * da[0], a.end[1] + s * da[1]];
          };
          const b2 = intersect2D(mA.botFull, mB.botFull);
          const t2 = intersect2D(mA.topFull as Extract<ProfileSegment, { kind: 'line' }>, mB.topFull as Extract<ProfileSegment, { kind: 'line' }>);
          const b3 = to3(b2[0], b2[1], sMin), t3 = to3(t2[0], t2[1], sMax);
          const uABot = 1 + dot2(b2, mA.botFull.end, mA.extLineDir!) / mA.extLineLen!;
          const uATop = 1 + dot2(t2, (mA.topFull as Extract<ProfileSegment, { kind: 'line' }>).end, mA.extLineDir!) / mA.extLineLen!;
          const uBBot = dot2(b2, mB.botFull.start, mB.extLineDir!) / mB.extLineLen!;
          const uBTop = dot2(t2, (mB.topFull as Extract<ProfileSegment, { kind: 'line' }>).start, mB.extLineDir!) / mB.extLineLen!;
          const sCurve: Curve = { kind: 'curve', id: `${id}_l${li}_j${i}`, degree: 1, knots: [0, 0, 1, 1], controlPoints: [b3, t3], weights: [1, 1] };
          trims.push({ endBotParamA: uABot, endTopParamA: uATop, startBotParamB: uBBot, startTopParamB: uBTop, botPt3: b3, topPt3: t3, botPt2: b2, topPt2: t2, seamCurve3: sCurve });
          continue;
        }
        // Smooth G1 tangent selected curve join: shared offset endpoint at sMin and sMax.
        const nOut = mA.outNormalAt(1);
        const b2: XY = [jointXYOrig[0] - dBot * nOut[0], jointXYOrig[1] - dBot * nOut[1]];
        const t2: XY = [jointXYOrig[0] - dTop * nOut[0], jointXYOrig[1] - dTop * nOut[1]];
        const b3 = to3(b2[0], b2[1], sMin), t3 = to3(t2[0], t2[1], sMax);
        const sCurve: Curve = { kind: 'curve', id: `${id}_l${li}_j${i}`, degree: 1, knots: [0, 0, 1, 1], controlPoints: [b3, t3], weights: [1, 1] };
        trims.push({ endBotParamA: 1, endTopParamA: 1, startBotParamB: 0, startTopParamB: 0, botPt3: b3, topPt3: t3, botPt2: b2, topPt2: t2, seamCurve3: sCurve });
        continue;
      }

      // Boundary between selected and unselected wall at sharp G0 corner: run #6 SSI (`intersectPatches`).
      if (mA.botFull.kind === 'line' && mB.botFull.kind === 'line') {
        const intersect2D = (a: Extract<ProfileSegment, { kind: 'line' }>, b: Extract<ProfileSegment, { kind: 'line' }>): XY => {
          const da = unit2(a.end[0] - a.start[0], a.end[1] - a.start[1]);
          const db = unit2(b.end[0] - b.start[0], b.end[1] - b.start[1]);
          const det = da[0] * db[1] - da[1] * db[0];
          if (Math.abs(det) <= 1e-12) {
            fail('GEOMETRY', `Collinear boundary corner between ${mA.baseItem.faceName} and ${mB.baseItem.faceName} cannot form a sharp draft seam.`, {
              diagnosticCode: 'DRAFT_INVALID_CHAIN_TRANSITION',
            });
          }
          const rx = b.start[0] - a.end[0], ry = b.start[1] - a.end[1];
          const s = (rx * db[1] - ry * db[0]) / det;
          return [a.end[0] + s * da[0], a.end[1] + s * da[1]];
        };
        const b2 = intersect2D(mA.botFull, mB.botFull);
        const t2 = intersect2D(mA.topFull as Extract<ProfileSegment, { kind: 'line' }>, mB.topFull as Extract<ProfileSegment, { kind: 'line' }>);
        const b3 = to3(b2[0], b2[1], sMin), t3 = to3(t2[0], t2[1], sMax);
        const uABot = 1 + dot2(b2, mA.botFull.end, mA.extLineDir!) / mA.extLineLen!;
        const uATop = 1 + dot2(t2, (mA.topFull as Extract<ProfileSegment, { kind: 'line' }>).end, mA.extLineDir!) / mA.extLineLen!;
        const uBBot = dot2(b2, mB.botFull.start, mB.extLineDir!) / mB.extLineLen!;
        const uBTop = dot2(t2, (mB.topFull as Extract<ProfileSegment, { kind: 'line' }>).start, mB.extLineDir!) / mB.extLineLen!;
        const sCurve: Curve = { kind: 'curve', id: `${id}_l${li}_j${i}`, degree: 1, knots: [0, 0, 1, 1], controlPoints: [b3, t3], weights: [1, 1] };
        trims.push({ endBotParamA: uABot, endTopParamA: uATop, startBotParamB: uBBot, startTopParamB: uBTop, botPt3: b3, topPt3: t3, botPt2: b2, topPt2: t2, seamCurve3: sCurve });
        continue;
      }

      const chains = intersectPatches(mA.patch, mB.patch, {
        step: Math.max(H, sizeScale) / 48,
        tolerance: Math.min(1e-7 * sizeScale, 1e-6),
        grid: 24,
        seeds: [neutralPt3D],
      });
      const nearChain = chains
        .filter(c => c.points.length >= 2 && !c.touches?.length)
        .map(c => {
          let bestD = Infinity;
          for (const p of c.points) bestD = Math.min(bestD, len(sub(p, neutralPt3D)));
          return { chain: c, dist: bestD };
        })
        .sort((a, b) => a.dist - b.dist)[0];

      if (!nearChain || nearChain.dist > Math.max(5e-3 * sizeScale, 5e-3)) {
        fail('GEOMETRY', `Selected wall ${mA.baseItem.faceName} fails to maintain a valid intersection seam with ${mB.baseItem.faceName}.`, {
          diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE',
          entityIds: [mA.baseItem.faceName, mB.baseItem.faceName],
          location: neutralPt3D,
          recoveryHint: 'Reduce the draft angle or adjust neutral plane so adjacent walls intersect cleanly across the full height.',
        });
      }

      // Orient chain strictly from v = 0 (bottom sMin) -> v = 1 (top sMax).
      const ch = nearChain.chain;
      const flip = ch.uvA[ch.uvA.length - 1][1] < ch.uvA[0][1];
      const orderedChain: IntersectionChain = flip ? {
        points: ch.points.slice().reverse(),
        tangents: ch.tangents.slice().reverse().map(t => scale(t, -1)),
        closed: false,
        uvA: ch.uvA.slice().reverse(),
        uvB: ch.uvB.slice().reverse(),
      } : ch;

      if (orderedChain.uvA[0][1] > 1e-3 || orderedChain.uvA[orderedChain.uvA.length - 1][1] < 1 - 1e-3) {
        fail('GEOMETRY', `Draft intersection seam between ${mA.baseItem.faceName} and ${mB.baseItem.faceName} terminates prematurely before reaching the caps (vertex conflict).`, {
          diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE',
          entityIds: [mA.baseItem.faceName, mB.baseItem.faceName],
          location: orderedChain.points[0],
        });
      }

      // Refine 1D exact u-parameters at `v = 0` and `v = 1` on both patches via 2D damped Gauss-Newton.
      const solveBoundaryPair = (v: number, seedUA: number, seedUB: number): { uA: number; uB: number; p3: Point } => {
        let uA = seedUA, uB = seedUB;
        const dA = new Float64Array(9), dB = new Float64Array(9);
        const [aMin, aMax] = [mA.patch.box[0][0], mA.patch.box[1][0]];
        const [bMin, bMax] = [mB.patch.box[0][0], mB.patch.box[1][0]];
        for (let it = 0; it < 20; it++) {
          mA.patch.d1!([uA, v], dA);
          mB.patch.d1!([uB, v], dB);
          const rx = dB[0] - dA[0], ry = dB[1] - dA[1], rz = dB[2] - dA[2];
          if (Math.hypot(rx, ry, rz) <= 1e-13 * sizeScale) break;
          // Solve min ||r + uB_d * duB - uA_d * duA||^2 (in XY components projected on e1, e2).
          const a11 = dA[3] * e1[0] + dA[4] * e1[1] + dA[5] * e1[2];
          const a21 = dA[3] * e2[0] + dA[4] * e2[1] + dA[5] * e2[2];
          const b11 = -(dB[3] * e1[0] + dB[4] * e1[1] + dB[5] * e1[2]);
          const b21 = -(dB[3] * e2[0] + dB[4] * e2[1] + dB[5] * e2[2]);
          const f1 = rx * e1[0] + ry * e1[1] + rz * e1[2];
          const f2 = rx * e2[0] + ry * e2[1] + rz * e2[2];
          const det = a11 * b21 - a21 * b11;
          if (Math.abs(det) <= 1e-18) break;
          const stepA = (f1 * b21 - f2 * b11) / det;
          const stepB = (a11 * f2 - a21 * f1) / det;
          uA = Math.max(aMin, Math.min(aMax, uA + stepA));
          uB = Math.max(bMin, Math.min(bMax, uB + stepB));
          if (Math.abs(stepA) < 1e-13 && Math.abs(stepB) < 1e-13) break;
        }
        const p3 = mA.patch.at([uA, v]);
        const err = len(sub(p3, mB.patch.at([uB, v])));
        if (err > Math.max(1e-4 * sizeScale, 1e-4)) {
          fail('GEOMETRY', `Drafted wall ${mA.baseItem.faceName} fails to intersect ${mB.baseItem.faceName} at the cap.`, {
            diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE',
            entityIds: [mA.baseItem.faceName, mB.baseItem.faceName],
            measured: err,
            limit: Math.max(1e-4 * sizeScale, 1e-4),
            unit: 'mm',
          });
        }
        return { uA, uB, p3 };
      };

      const solBot = solveBoundaryPair(0, orderedChain.uvA[0][0], orderedChain.uvB[0][0]);
      const solTop = solveBoundaryPair(1, orderedChain.uvA[orderedChain.uvA.length - 1][0], orderedChain.uvB[orderedChain.uvB.length - 1][0]);

      const toRealU = (m: SegmentModel, patchU: number): number => {
        if (m.extArcLo !== undefined && m.extArcHi !== undefined) {
          const sArc = m.baseItem.seg as Extract<ProfileSegment, { kind: 'arc' }>;
          const ang = m.extArcLo + patchU * (m.extArcHi - m.extArcLo);
          const midA = sArc.startAngle + 0.5 * sArc.sweep;
          return (wrapPi(ang - midA) + 0.5 * sArc.sweep) / sArc.sweep;
        }
        return patchU;
      };
      const seamCurve = fit3DIntersectionCurve(
        orderedChain,
        mA.patch,
        mB.patch,
        solBot.p3,
        solTop.p3,
        `${id}_l${li}_j${i}`,
        Math.min(1e-6 * sizeScale, 1e-5),
      );
      const bot2: XY = [dot(sub(solBot.p3, o3), e1), dot(sub(solBot.p3, o3), e2)];
      const top2: XY = [dot(sub(solTop.p3, o3), e1), dot(sub(solTop.p3, o3), e2)];
      trims.push({
        endBotParamA: toRealU(mA, solBot.uA),
        endTopParamA: toRealU(mA, solTop.uA),
        startBotParamB: toRealU(mB, solBot.uB),
        startTopParamB: toRealU(mB, solTop.uB),
        botPt3: solBot.p3,
        topPt3: solTop.p3,
        botPt2: bot2,
        topPt2: top2,
        seamCurve3: seamCurve,
      });
    }

    // Build trimmed walls and validate non-collapsed parameter intervals (`start < end` -> no vertex conflict!).
    const walls: SolvedWallPiece[] = [];
    for (let i = 0; i < n; i++) {
      const m = models[i];
      const trimPrev = trims[(i - 1 + n) % n];
      const trimNext = trims[i];
      const uStartBot = trimPrev.startBotParamB, uEndBot = trimNext.endBotParamA;
      const uStartTop = trimPrev.startTopParamB, uEndTop = trimNext.endTopParamA;
      const uMinSpan = Math.min(uEndBot - uStartBot, uEndTop - uStartTop);
      if (!(uMinSpan > 1e-5)) {
        fail('GEOMETRY', `vertex conflict: adjacent wall ${m.baseItem.faceName} collapses or flips across the drafted intersection.`, {
          diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE',
          entityIds: [m.baseItem.faceName],
          measured: uMinSpan,
          limit: 1e-5,
          unit: 'ratio',
          location: trimPrev.topPt3,
        });
      }

      const uLoAll = Math.min(0, uStartBot, uStartTop);
      const uHiAll = Math.max(1, uEndBot, uEndTop);
      const widLo = uLoAll < -1e-12 ? uLoAll - 0.02 : 0;
      const widHi = uHiAll > 1 + 1e-12 ? uHiAll + 0.02 : 1;
      const wasWidened = widLo < 0 || widHi > 1;
      let surf: Surface;
      if (m.baseItem.seg.kind === 'line') {
        const minU = Math.min(uStartBot, uStartTop) - 0.05;
        const maxU = Math.max(uEndBot, uEndTop) + 0.05;
        const pB = (u: number): XY => [m.botFull.start[0] + u * (m.botFull.end[0] - m.botFull.start[0]), m.botFull.start[1] + u * (m.botFull.end[1] - m.botFull.start[1])];
        const pT = (u: number): XY => [m.topFull.start[0] + u * (m.topFull.end[0] - m.topFull.start[0]), m.topFull.start[1] + u * (m.topFull.end[1] - m.topFull.start[1])];
        surf = makeRuledSurfaceFrom2DCurves(
          `${id}_l${li}_sf${i}`,
          toCurve3({ kind: 'line', start: pB(minU), end: pB(maxU), length: 1 }, null, sMin, `${id}_slb`),
          toCurve3({ kind: 'line', start: pT(minU), end: pT(maxU), length: 1 }, null, sMax, `${id}_slt`),
        );
      } else if (m.baseItem.seg.kind === 'arc') {
        const sOrig = m.baseItem.seg;
        const arcB = m.botFull as Extract<ProfileSegment, { kind: 'arc' }>;
        const arcT = m.topFull as Extract<ProfileSegment, { kind: 'arc' }>;
        const aLo = sOrig.startAngle + uLoAll * sOrig.sweep - (sOrig.sweep >= 0 ? 0.02 : -0.02);
        const aHi = sOrig.startAngle + uHiAll * sOrig.sweep + (sOrig.sweep >= 0 ? 0.02 : -0.02);
        const envSw = aHi - aLo;
        const unitArc = segmentCurve({
          kind: 'arc', center: [0, 0], radius: 1,
          start: [Math.cos(aLo), Math.sin(aLo)], end: [Math.cos(aHi), Math.sin(aHi)],
          startAngle: aLo, sweep: envSw, length: Math.abs(envSw),
        }, 0, `${id}_uarc_${i}`);
        surf = {
          kind: 'surface', id: `${id}_l${li}_sf${i}`, degreeU: unitArc.degree, degreeV: 1, knotsU: unitArc.knots, knotsV: [0, 0, 1, 1],
          controlPoints: unitArc.controlPoints.map(([ux, uy]) => [
            to3(arcB.center[0] + ux * arcB.radius, arcB.center[1] + uy * arcB.radius, sMin),
            to3(arcT.center[0] + ux * arcT.radius, arcT.center[1] + uy * arcT.radius, sMax),
          ]),
          weights: unitArc.weights.map(w => [w, w]),
        };
        validateSurface(surf);
      } else {
        surf = widenRuledSurfaceForOpenTrim(
          `${id}_l${li}_sf${i}`,
          m.botNurbs2!,
          m.topNurbs2!,
          widLo,
          widHi,
          sMin,
          sMax,
          to3,
        );
      }

      const clipSeg = (origSeg: ProfileSegment, rowIdx: 0 | 1, nurbsC: NurbsCurve2 | undefined, uA: number, uB: number, pStart: XY, pEnd: XY): { seg: ProfileSegment; nurbs?: NurbsCurve2 } => {
        if (origSeg.kind === 'line') {
          return { seg: { kind: 'line', start: pStart, end: pEnd, length: Math.hypot(pEnd[0] - pStart[0], pEnd[1] - pStart[1]) } };
        }
        if (origSeg.kind === 'arc') {
          const sA = origSeg.startAngle + uA * origSeg.sweep;
          const sw = (uB - uA) * origSeg.sweep;
          return {
            seg: {
              kind: 'arc', center: origSeg.center, radius: origSeg.radius,
              start: pStart, end: pEnd, startAngle: sA, sweep: sw,
              length: origSeg.radius * Math.abs(sw),
            },
          };
        }
        const [d0, d1] = nurbs2Domain(nurbsC!);
        if (!wasWidened && uA >= -1e-9 && uB <= 1 + 1e-9) {
          const lo = d0 + uA * (d1 - d0), hi = d0 + uB * (d1 - d0);
          const chunks = restrictNurbs2Interval(nurbsC!, Math.max(d0, lo), Math.min(d1, hi), 16);
          const c = chunks[0];
          const w = nurbs2Weights(c);
          const nextC: NurbsCurve2 = {
            degree: c.degree, knots: [...c.knots], weights: w,
            controlPoints: c.controlPoints.map((pt, idx) => idx === 0 ? pStart : idx === c.controlPoints.length - 1 ? pEnd : [pt[0], pt[1]]),
          };
          const { length } = nurbs2LengthAndMoments({ ...nextC, weights: w });
          return {
            nurbs: nextC,
            seg: { kind: 'nurbs', start: pStart, end: pEnd, degree: nextC.degree, knots: nextC.knots, controlPoints: nextC.controlPoints.map(pt => [pt[0], pt[1]] as XY), weights: w, length },
          };
        }
        const fA = (uA - widLo) / Math.max(1e-12, widHi - widLo);
        const fB = (uB - widLo) / Math.max(1e-12, widHi - widLo);
        const surfRowCurve: NurbsCurve2 = {
          degree: surf.degreeU,
          knots: [...surf.knotsU],
          controlPoints: surf.controlPoints.map(col => {
            const p = col[rowIdx];
            const diff3 = sub(p, o3);
            return [dot(diff3, e1), dot(diff3, e2)] as [number, number];
          }),
          weights: surf.weights.map(col => col[rowIdx]),
        };
        const [rLo, rHi] = nurbs2Domain(surfRowCurve);
        const uLo = rLo + fA * (rHi - rLo);
        const uHi = rLo + fB * (rHi - rLo);
        const chunks = restrictNurbs2Interval(surfRowCurve, Math.max(rLo, Math.min(rHi, uLo)), Math.max(rLo, Math.min(rHi, uHi)), 16);
        const c = chunks[0];
        const w = nurbs2Weights(c);
        const nextC: NurbsCurve2 = {
          degree: c.degree, knots: [...c.knots], weights: w,
          controlPoints: c.controlPoints.map((pt, idx) => idx === 0 ? pStart : idx === c.controlPoints.length - 1 ? pEnd : [pt[0], pt[1]]),
        };
        const { length } = nurbs2LengthAndMoments({ ...nextC, weights: w });
        return {
          nurbs: nextC,
          seg: { kind: 'nurbs', start: pStart, end: pEnd, degree: nextC.degree, knots: nextC.knots, controlPoints: nextC.controlPoints.map(pt => [pt[0], pt[1]] as XY), weights: w, length },
        };
      };

      const cBot = clipSeg(m.botFull, 0, m.botNurbs2, uStartBot, uEndBot, trimPrev.botPt2, trimNext.botPt2);
      const cTop = clipSeg(m.topFull, 1, m.topNurbs2, uStartTop, uEndTop, trimPrev.topPt2, trimNext.topPt2);
      const cBot3 = toCurve3(cBot.seg, cBot.nurbs ?? null, sMin, `${id}_l${li}_tb${i}`);
      const cTop3 = toCurve3(cTop.seg, cTop.nurbs ?? null, sMax, `${id}_l${li}_tt${i}`);
      const outN = m.outNormalAt(0.5);
      const outW3 = add(scale(e1, outN[0]), scale(e2, outN[1]));
      const sense: 'forward' | 'reversed' = dot(surfaceNormalAtCentre(surf), outW3) >= 0 ? 'forward' : 'reversed';
      let analytic: AnalyticSurfaceDescriptor | undefined;
      if (m.baseItem.seg.kind === 'line') {
        analytic = planeDescriptorFromBilinear(surf, sense);
      } else if (m.baseItem.seg.kind === 'arc') {
        const arcB = m.botFull as Extract<ProfileSegment, { kind: 'arc' }>;
        const arcT = m.topFull as Extract<ProfileSegment, { kind: 'arc' }>;
        const arcOutSign = loop.outSign * (arcB.sweep >= 0 ? 1 : -1) >= 0 ? 1 : -1;
        if (Math.abs(arcT.radius - arcB.radius) <= 1e-12 * Math.max(1, arcB.radius, arcT.radius)) {
          analytic = analyticCylinder(to3(arcB.center[0], arcB.center[1], sMin), d, arcB.radius, arcOutSign);
        } else {
          const halfA = Math.atan2(Math.abs(arcT.radius - arcB.radius), H);
          if (halfA > 0 && halfA < Math.PI / 2) {
            analytic = arcT.radius > arcB.radius
              ? analyticCone(to3(arcB.center[0], arcB.center[1], sMin), d, arcB.radius, halfA, arcOutSign)
              : analyticCone(to3(arcB.center[0], arcB.center[1], sMax), scale(d, -1), arcT.radius, halfA, arcOutSign);
          }
        }
      }

      walls.push({
        faceName: m.baseItem.faceName,
        origFaceId: m.baseItem.sideFace.id,
        surface: surf,
        outNormal0: outN,
        botSeg: cBot.seg,
        topSeg: cTop.seg,
        botCurve3: cBot3,
        topCurve3: cTop3,
        seamStartCurve3: trimPrev.seamCurve3,
        startBotPt: trimPrev.botPt3,
        startTopPt: trimPrev.topPt3,
        analytic,
        sense,
      });
    }
    solvedLoops.push({ isHole: loop.isHole, outSign: loop.outSign, walls });
  }

  // Validate outer vs hole loops and hole vs hole clearance across all solved caps.
  const outerSolved = solvedLoops.find(l => !l.isHole);
  if (!outerSolved) return undefined;
  const holeSolved = solvedLoops.filter(l => l.isHole);
  validateSectionRegionWithNurbs(
    outerSolved.walls.map(w => w.botSeg),
    holeSolved.map(h => h.walls.map(w => w.botSeg)),
    tol,
    'bottom',
  );
  validateSectionRegionWithNurbs(
    outerSolved.walls.map(w => w.topSeg),
    holeSolved.map(h => h.walls.map(w => w.topSeg)),
    tol,
    'top',
  );

  // Build final B-rep preserving native face names and cap identities.
  const vertices: { id: string; point: Point; tolerance?: number }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string]; tolerance?: number }[] = [];
  const faces: BrepFaceInput[] = [];
  const curveOf = new Map<string, Curve>();
  const addEdge = (eid: string, vs: [string, string], curve: Curve) => {
    validateCurve(curve);
    curveOf.set(eid, curve);
    edges.push({ id: eid, vertices: vs, curve, tolerance: 1e-6 });
  };
  const orient = (uses: { edge: string; sense: 'forward' | 'reversed' }[], outward: Point) =>
    dot(loopVectorArea(uses.map(u => ({ curve: curveOf.get(u.edge)!, sense: u.sense }))), outward) >= 0
      ? uses
      : uses.slice().reverse().map(u => ({ edge: u.edge, sense: (u.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' }));
  const senseFor = (surf: Surface, outward: Point): 'forward' | 'reversed' =>
    dot(surfaceNormalAtCentre(surf), outward) >= 0 ? 'forward' : 'reversed';

  const botLoopUses: { isHole: boolean; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
  const topLoopUses: { isHole: boolean; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

  for (let li = 0; li < solvedLoops.length; li++) {
    const sl = solvedLoops[li], prefix = `${id}_l${li}_`;
    const m = sl.walls.length, next = (k: number) => (k + 1) % m;
    for (let k = 0; k < m; k++) {
      const w = sl.walls[k];
      vertices.push(
        { id: `${prefix}bv${k}`, point: w.startBotPt, tolerance: 1e-6 },
        { id: `${prefix}tv${k}`, point: w.startTopPt, tolerance: 1e-6 },
      );
      addEdge(`${prefix}be${k}`, [`${prefix}bv${k}`, `${prefix}bv${next(k)}`], w.botCurve3);
      addEdge(`${prefix}te${k}`, [`${prefix}tv${k}`, `${prefix}tv${next(k)}`], w.topCurve3);
      addEdge(`${prefix}se${k}`, [`${prefix}bv${k}`, `${prefix}tv${k}`], w.seamStartCurve3);
      for (const p3 of [...w.botCurve3.controlPoints, ...w.topCurve3.controlPoints]) {
        const d3 = sub(p3, o3);
        const x = dot(d3, e1), y = dot(d3, e2);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    for (let k = 0; k < m; k++) {
      const w = sl.walls[k];
      const uses: { edge: string; sense: 'forward' | 'reversed' }[] = !sl.isHole
        ? [
            { edge: `${prefix}be${k}`, sense: 'forward' },
            { edge: `${prefix}se${next(k)}`, sense: 'forward' },
            { edge: `${prefix}te${k}`, sense: 'reversed' },
            { edge: `${prefix}se${k}`, sense: 'reversed' },
          ]
        : [
            { edge: `${prefix}se${k}`, sense: 'forward' },
            { edge: `${prefix}te${k}`, sense: 'forward' },
            { edge: `${prefix}se${next(k)}`, sense: 'reversed' },
            { edge: `${prefix}be${k}`, sense: 'reversed' },
          ];
      faces.push({
        id: `${prefix}f${k}`,
        name: w.faceName,
        surface: w.surface,
        sense: w.sense,
        ...(w.analytic ? { analytic: w.analytic } : {}),
        loops: [{ kind: 'outer', uses }],
      });
    }
    const bOut = scale(d, -1), bIn = d;
    botLoopUses.push({
      isHole: sl.isHole,
      uses: orient(sl.walls.map((_, k) => ({ edge: `${prefix}be${k}`, sense: 'forward' as const })), sl.isHole ? bIn : bOut),
    });
    topLoopUses.push({
      isHole: sl.isHole,
      uses: orient(sl.walls.map((_, k) => ({ edge: `${prefix}te${k}`, sense: 'forward' as const })), sl.isHole ? bOut : bIn),
    });
  }

  const pad = 1;
  const x0 = minX - pad, x1 = maxX + pad, y0 = minY - pad, y1 = maxY + pad;
  for (const [capFace, sVal, outward, loopsList] of [
    [botCap, sMin, scale(d, -1), botLoopUses] as const,
    [topCap, sMax, d, topLoopUses] as const,
  ]) {
    const capId = `${id}_${sVal === sMin ? 'botCap' : 'topCap'}`;
    const surface: Surface = {
      kind: 'surface',
      id: capId,
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [
        [to3(x0, y0, sVal), to3(x0, y1, sVal)],
        [to3(x1, y0, sVal), to3(x1, y1, sVal)],
      ],
      weights: [[1, 1], [1, 1]],
    };
    faces.push({
      id: capId,
      name: capFace.name,
      surface,
      sense: senseFor(surface, outward),
      analytic: analyticPlane(to3(x0, y0, sVal), outward),
      loops: loopsList.map(l => ({ kind: l.isHole ? 'inner' : 'outer', uses: l.uses })),
    });
  }

  for (const v of vertices) {
    if (!v.point.every(c => Math.abs(c) <= CadNumericPolicy.geometryCoordinateAbs)) {
      fail('PARAMETER', 'The drafted solid exceeds the ±10000 mm modeling coordinate range.', { diagnosticCode: 'DRAFT_RANGE_OVERFLOW' });
    }
  }

  const rawBrep = buildBrep({
    source: { family: 'draft', id },
    vertices,
    edges,
    bodies: [{ id: `${id}_body`, kind: 'solid', shells: [{ id: 's', closed: true, faces }] }],
  });

  const faceName = new Map(rawBrep.faces.map(f => [f.id, f.name!]));
  const loopFace = new Map(rawBrep.loops.map(l => [l.id, l.face]));
  const byEdge = new Map<string, string[]>();
  for (const c of rawBrep.coedges) {
    const arr = byEdge.get(c.edge) ?? [];
    arr.push(faceName.get(loopFace.get(c.loop)!)!);
    byEdge.set(c.edge, arr);
  }
  const baseName = (e: Brep['edges'][number]) => [...new Set(byEdge.get(e.id))].sort().join('|');
  const count = new Map<string, number>(), seen = new Map<string, number>();
  for (const e of rawBrep.edges) count.set(baseName(e), (count.get(baseName(e)) ?? 0) + 1);
  const named: Brep = {
    ...rawBrep,
    edges: rawBrep.edges.map(e => {
      const b = baseName(e);
      const k = (seen.get(b) ?? 0) + 1;
      seen.set(b, k);
      return { ...e, name: (count.get(b) ?? 1) > 1 ? `${b}#${k}` : b };
    }),
  };

  const report = checkBrep(named, { strict: true });
  if (!report.valid) {
    fail('GEOMETRY', `The drafted solid is invalid: ${report.issues[0]}`, { diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE' });
  }
  void wrapPi;
  void QUADRATIC_KNOTS;
  return named;
}

function dot2(pt: XY, origin: XY, dir: XY): number {
  return (pt[0] - origin[0]) * dir[0] + (pt[1] - origin[1]) * dir[1];
}
