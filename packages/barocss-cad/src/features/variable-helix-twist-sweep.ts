/**
 * #3471 — Variable-Pitch, Tapered/Conical, Barrel & Multi-Start Helices
 * + Guide-Surface Normal & Twist-Law φ(s) Controlled 3D Sweeps.
 */
import type { Curve, Point, Surface } from '../types.js';
import { BarocssError } from '../core/barocss-error.js';
import { evalSafeExpressionAst, parseSafeExpression, type SafeExprAst } from '../core/safe-expression.js';
import { curveDomain, curveEvaluator, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { evaluateSurfaceD1, nudgeOffSingularInteriorKnot } from '../core/derivatives.js';
import { analyticPlane } from '../brep/analytic-descriptor.js';
import {
  buildBrep,
  checkBrep,
  lineCurve,
  type Brep,
  type BrepCheckReport,
  type BrepFaceInput,
} from '../brep/brep-core.js';
import {
  averagedKnots,
  chordParameters,
  interpolateCurvePlain,
  type PlainPoint,
} from './fit-plain.js';
import { dist, clamp, sub, dot, div3 } from '../core/vec3.js';

// ─── Public Types: Variable-Pitch / Conical / Barrel / Multi-Start Helices ───

export type HelixRadiusLaw =
  | { readonly kind: 'constant'; readonly radiusMM: number }
  | { readonly kind: 'tapered'; readonly startRadiusMM: number; readonly endRadiusMM: number }
  | { readonly kind: 'barrel'; readonly endRadiusMM: number; readonly midRadiusMM: number }
  | { readonly kind: 'piecewise'; readonly stations: readonly { readonly s: number; readonly radiusMM: number }[] }
  | { readonly kind: 'expression'; readonly expr: string; readonly parameters?: Readonly<Record<string, number>> };

export type HelixPitchLaw =
  | { readonly kind: 'constant'; readonly pitchMM: number }
  | { readonly kind: 'linear'; readonly startPitchMM: number; readonly endPitchMM: number }
  | { readonly kind: 'piecewise'; readonly stations: readonly { readonly s: number; readonly pitchMM: number }[] }
  | { readonly kind: 'expression'; readonly expr: string; readonly parameters?: Readonly<Record<string, number>> };

export interface VariableHelixRequest {
  readonly id?: string;
  readonly turns: number;
  readonly radiusLaw: HelixRadiusLaw;
  readonly pitchLaw: HelixPitchLaw;
  /** Number of equally phased helix starts (default 1; e.g. 2 or 3 for multi-start threads/augers). */
  readonly starts?: number;
  readonly handedness?: 'right' | 'left';
  readonly startAngleDeg?: number;
  readonly axisOrigin?: readonly [number, number, number];
  readonly axisDirection?: readonly [number, number, number];
  readonly samplesPerTurn?: number;
}

export interface VariableHelixStartResult {
  readonly startIndex: number;
  readonly phaseAngleDeg: number;
  readonly curve: Curve;
  /** Analytic carrier p-curve in (theta_rad, z_mm, 0) chart coordinates. */
  readonly pcurve: Curve;
  readonly arcLengthMM: number;
  readonly maxRadialErrorMM: number;
}

export interface VariableHelixResult {
  readonly starts: readonly VariableHelixStartResult[];
  readonly totalHeightMM: number;
  readonly totalAngleRad: number;
  readonly minRadiusMM: number;
  readonly maxRadiusMM: number;
}

// ─── Public Types: Twist-Law φ(s) & Guide-Surface Controlled 3D Sweeps ───────

export type SweepTwistLaw =
  | { readonly kind: 'constant'; readonly angleDeg: number }
  | { readonly kind: 'linear'; readonly startAngleDeg: number; readonly endAngleDeg: number }
  | { readonly kind: 'cubic-ease'; readonly startAngleDeg: number; readonly endAngleDeg: number }
  | { readonly kind: 'expression'; readonly expr: string; readonly angleUnit?: 'deg' | 'rad'; readonly parameters?: Readonly<Record<string, number>> };

export type SweepProfile2D =
  | { readonly kind: 'circle'; readonly radiusMM: number; readonly segments?: number }
  | { readonly kind: 'rectangle'; readonly widthMM: number; readonly heightMM: number }
  | { readonly kind: 'polygon'; readonly points: readonly (readonly [number, number])[] };

export type SweepFrameMode = 'rmf' | 'guide-surface';

export interface TwistLawSweepRequest {
  readonly id?: string;
  readonly spineCurve: Curve;
  readonly profile: SweepProfile2D;
  readonly twistLaw: SweepTwistLaw;
  readonly frameMode?: SweepFrameMode;
  readonly guideSurface?: Surface;
  readonly startScale?: number;
  readonly endScale?: number;
  readonly stationCount?: number;
  readonly capped?: boolean;
}

export interface TwistLawSweepResult {
  readonly brep: Brep;
  readonly valid: boolean;
  readonly checkReport: BrepCheckReport;
  readonly frameMode: SweepFrameMode;
  readonly stationCount: number;
  readonly totalTwistDeg: number;
  readonly volumeEstimateMM3: number;
}

// ─── Module-Level Helpers (Zero Nested Functions) ────────────────────────────

function helixFail(msg: string): never {
  throw new BarocssError('INVALID_INPUT', msg);
}

function helixOrthonormalBasis(dir: readonly [number, number, number]): {
  readonly axis: PlainPoint;
  readonly u: PlainPoint;
  readonly v: PlainPoint;
} {
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!Number.isFinite(len) || len < 1e-12) {
    helixFail('axisDirection must be a non-zero finite vector');
  }
  const ax = dir[0] / len;
  const ay = dir[1] / len;
  const az = dir[2] / len;
  const refX = Math.abs(ax) < 0.9 ? 1 : 0;
  const refY = Math.abs(ax) < 0.9 ? 0 : 1;
  const refZ = 0;
  let ux = ay * refZ - az * refY;
  let uy = az * refX - ax * refZ;
  let uz = ax * refY - ay * refX;
  const uLen = Math.hypot(ux, uy, uz);
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  const vx = ay * uz - az * uy;
  const vy = az * ux - ax * uz;
  const vz = ax * uy - ay * ux;
  return {
    axis: [ax, ay, az],
    u: [ux, uy, uz],
    v: [vx, vy, vz],
  };
}

function helixEvalPiecewise(
  stations: readonly { readonly s: number; readonly val: number }[],
  s: number,
): number {
  if (s <= stations[0].s) return stations[0].val;
  const last = stations.length - 1;
  if (s >= stations[last].s) return stations[last].val;
  for (let i = 0; i < last; i++) {
    const a = stations[i];
    const b = stations[i + 1];
    if (s >= a.s && s <= b.s) {
      const span = b.s - a.s;
      const t = span > 1e-12 ? (s - a.s) / span : 0;
      return a.val + (b.val - a.val) * t;
    }
  }
  return stations[last].val;
}

function helixCompileExpr(expr: string, label: string): SafeExprAst {
  const parsed = parseSafeExpression(expr);
  if (!parsed) helixFail(`Invalid expression for ${label}: ${expr}`);
  return parsed.ast;
}

function helixEvalRadius(
  law: HelixRadiusLaw,
  s: number,
  ast: SafeExprAst | null,
): number {
  if (law.kind === 'constant') return law.radiusMM;
  if (law.kind === 'tapered') return law.startRadiusMM + (law.endRadiusMM - law.startRadiusMM) * s;
  if (law.kind === 'barrel') return law.endRadiusMM + (law.midRadiusMM - law.endRadiusMM) * Math.sin(Math.PI * s);
  if (law.kind === 'piecewise') {
    const mapped: { readonly s: number; readonly val: number }[] = [];
    for (let i = 0; i < law.stations.length; i++) {
      mapped.push({ s: law.stations[i].s, val: law.stations[i].radiusMM });
    }
    return helixEvalPiecewise(mapped, s);
  }
  const res = evalSafeExpressionAst(ast!, { ...(law.parameters ?? {}), s, t: s });
  if (!res.ok) helixFail(`Failed evaluating radius expression: ${res.error}`);
  return res.value;
}

function helixEvalPitch(
  law: HelixPitchLaw,
  s: number,
  ast: SafeExprAst | null,
): number {
  if (law.kind === 'constant') return law.pitchMM;
  if (law.kind === 'linear') return law.startPitchMM + (law.endPitchMM - law.startPitchMM) * s;
  if (law.kind === 'piecewise') {
    const mapped: { readonly s: number; readonly val: number }[] = [];
    for (let i = 0; i < law.stations.length; i++) {
      mapped.push({ s: law.stations[i].s, val: law.stations[i].pitchMM });
    }
    return helixEvalPiecewise(mapped, s);
  }
  const res = evalSafeExpressionAst(ast!, { ...(law.parameters ?? {}), s, t: s });
  if (!res.ok) helixFail(`Failed evaluating pitch expression: ${res.error}`);
  return res.value;
}

function helixFitUniformCubicCurve(pts: readonly PlainPoint[], id: string): Curve {
  const n = pts.length;
  const deg = Math.min(3, n - 1);
  const params: number[] = [];
  for (let i = 0; i < n; i++) params.push(i / (n - 1));
  const knots = averagedKnots(params, deg);
  const fitted = interpolateCurvePlain(pts, deg, params, knots);
  return {
    kind: 'curve',
    id,
    degree: fitted.degree,
    knots: fitted.knots.slice(),
    controlPoints: fitted.points.map(helixClonePt),
    weights: fitted.weights.slice(),
  };
}

function helixClonePt(p: PlainPoint): Point {
  return [p[0], p[1], p[2]];
}

// ─── Public API 1: Variable-Pitch / Conical / Barrel / Multi-Start Helices ───

/**
 * Generates exact C² cubic NURBS 3D curves and analytic carrier p-curves for variable-pitch,
 * tapered/conical, barrel/hourglass, and multi-start helices.
 */
export function buildVariableHelixCurves(req: VariableHelixRequest): VariableHelixResult {
  if (!req || !Number.isFinite(req.turns) || req.turns <= 0) {
    helixFail('VariableHelixRequest requires positive finite turns');
  }
  const startsCount = req.starts ?? 1;
  if (!Number.isInteger(startsCount) || startsCount < 1 || startsCount > 32) {
    helixFail('starts must be an integer in [1, 32]');
  }

  const rAst = req.radiusLaw.kind === 'expression' ? helixCompileExpr(req.radiusLaw.expr, 'radiusLaw') : null;
  const pAst = req.pitchLaw.kind === 'expression' ? helixCompileExpr(req.pitchLaw.expr, 'pitchLaw') : null;
  if (req.radiusLaw.kind === 'piecewise' && req.radiusLaw.stations.length < 2) {
    helixFail('piecewise radiusLaw requires at least 2 stations');
  }
  if (req.pitchLaw.kind === 'piecewise' && req.pitchLaw.stations.length < 2) {
    helixFail('piecewise pitchLaw requires at least 2 stations');
  }

  const origin = req.axisOrigin ?? [0, 0, 0];
  const basis = helixOrthonormalBasis(req.axisDirection ?? [0, 0, 1]);
  const sign = req.handedness === 'left' ? -1 : 1;
  const startAngleRad = ((req.startAngleDeg ?? 0) * Math.PI) / 180;
  const totalAngleRad = 2 * Math.PI * req.turns;
  const samplesPerTurn = clamp(req.samplesPerTurn ?? 24, 12, 64);
  const totalSamples = Math.max(13, Math.ceil(req.turns * samplesPerTurn) + 1);

  // Precompute s_i, r(s_i), and exact integrated z(s_i) via Simpson quadrature
  const sArr: number[] = [];
  const rArr: number[] = [];
  const zArr: number[] = [];
  let minR = Infinity;
  let maxR = -Infinity;
  let zAccum = 0;

  for (let i = 0; i < totalSamples; i++) {
    const s = i / (totalSamples - 1);
    const r = helixEvalRadius(req.radiusLaw, s, rAst);
    const p = helixEvalPitch(req.pitchLaw, s, pAst);
    if (!Number.isFinite(r) || r <= 0) helixFail(`Helix radius must remain positive (got ${r} at s=${s})`);
    if (!Number.isFinite(p) || p <= 0) helixFail(`Helix pitch must remain positive (got ${p} at s=${s})`);
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (i > 0) {
      const sPrev = sArr[i - 1];
      const sMid = 0.5 * (sPrev + s);
      const pPrev = helixEvalPitch(req.pitchLaw, sPrev, pAst);
      const pMid = helixEvalPitch(req.pitchLaw, sMid, pAst);
      const ds = s - sPrev;
      zAccum += (ds * req.turns * (pPrev + 4 * pMid + p)) / 6;
    }
    sArr.push(s);
    rArr.push(r);
    zArr.push(zAccum);
  }

  const baseId = req.id ?? 'variable_helix';
  const startResults: VariableHelixStartResult[] = [];

  for (let k = 0; k < startsCount; k++) {
    const phaseRad = (2 * Math.PI * k) / startsCount;
    const pts3D: PlainPoint[] = [];
    const ptsUV: PlainPoint[] = [];
    let arcLen = 0;

    for (let i = 0; i < totalSamples; i++) {
      const theta = startAngleRad + phaseRad + sign * totalAngleRad * sArr[i];
      const r = rArr[i];
      const z = zArr[i];
      const c = Math.cos(theta);
      const sn = Math.sin(theta);
      const px = origin[0] + r * (c * basis.u[0] + sn * basis.v[0]) + z * basis.axis[0];
      const py = origin[1] + r * (c * basis.u[1] + sn * basis.v[1]) + z * basis.axis[1];
      const pz = origin[2] + r * (c * basis.u[2] + sn * basis.v[2]) + z * basis.axis[2];
      const pt: PlainPoint = [px, py, pz];
      if (i > 0) {
        const prev = pts3D[i - 1];
        arcLen += Math.hypot(px - prev[0], py - prev[1], pz - prev[2]);
      }
      pts3D.push(pt);
      ptsUV.push([theta, z, 0]);
    }

    const curve = helixFitUniformCubicCurve(pts3D, `${baseId}_start${k}`);
    const pcurve = helixFitUniformCubicCurve(ptsUV, `${baseId}_pcurve${k}`);

    // Verify midpoint radial accuracy of fitted NURBS curve against exact helix law
    const ev = curveEvaluator(curve);
    const [t0, t1] = curveDomain(curve);
    let maxRadErr = 0;
    for (let i = 0; i < totalSamples - 1; i++) {
      const sMid = 0.5 * (sArr[i] + sArr[i + 1]);
      const pFit = ev(t0 + (t1 - t0) * sMid);
      const dx = pFit[0] - origin[0];
      const dy = pFit[1] - origin[1];
      const dz = pFit[2] - origin[2];
      const axial = dx * basis.axis[0] + dy * basis.axis[1] + dz * basis.axis[2];
      const rx = dx - axial * basis.axis[0];
      const ry = dy - axial * basis.axis[1];
      const rz = dz - axial * basis.axis[2];
      const rFit = Math.hypot(rx, ry, rz);
      const rExact = helixEvalRadius(req.radiusLaw, sMid, rAst);
      const err = Math.abs(rFit - rExact);
      if (err > maxRadErr) maxRadErr = err;
    }

    startResults.push({
      startIndex: k,
      phaseAngleDeg: (phaseRad * 180) / Math.PI,
      curve,
      pcurve,
      arcLengthMM: arcLen,
      maxRadialErrorMM: maxRadErr,
    });
  }

  return {
    starts: startResults,
    totalHeightMM: zAccum,
    totalAngleRad,
    minRadiusMM: minR,
    maxRadiusMM: maxR,
  };
}

// ─── Sweep Helpers ───────────────────────────────────────────────────────────

function sweepNormalize(v: PlainPoint): PlainPoint {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-15) return [0, 0, 1];
  return div3(v, len);
}

function sweepCross(a: PlainPoint, b: PlainPoint): PlainPoint {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function sweepDot(a: PlainPoint, b: PlainPoint): number {
  return dot(a, b);
}

function sweepEvalTwistRad(law: SweepTwistLaw, s: number, ast: SafeExprAst | null): number {
  if (law.kind === 'constant') {
    if (typeof law.angleDeg !== 'number' || !Number.isFinite(law.angleDeg)) {
      helixFail('twistLaw constant angleDeg must be a finite number');
    }
    return (law.angleDeg * Math.PI) / 180;
  }
  if (law.kind === 'linear') {
    if (
      typeof law.startAngleDeg !== 'number' ||
      !Number.isFinite(law.startAngleDeg) ||
      typeof law.endAngleDeg !== 'number' ||
      !Number.isFinite(law.endAngleDeg)
    ) {
      helixFail('twistLaw linear startAngleDeg and endAngleDeg must be finite numbers');
    }
    const deg = law.startAngleDeg + (law.endAngleDeg - law.startAngleDeg) * s;
    const rad = (deg * Math.PI) / 180;
    if (!Number.isFinite(rad)) helixFail('twistLaw linear evaluated to a non-finite angle');
    return rad;
  }
  if (law.kind === 'cubic-ease') {
    if (
      typeof law.startAngleDeg !== 'number' ||
      !Number.isFinite(law.startAngleDeg) ||
      typeof law.endAngleDeg !== 'number' ||
      !Number.isFinite(law.endAngleDeg)
    ) {
      helixFail('twistLaw cubic-ease startAngleDeg and endAngleDeg must be finite numbers');
    }
    const ease = s * s * (3 - 2 * s);
    const deg = law.startAngleDeg + (law.endAngleDeg - law.startAngleDeg) * ease;
    const rad = (deg * Math.PI) / 180;
    if (!Number.isFinite(rad)) helixFail('twistLaw cubic-ease evaluated to a non-finite angle');
    return rad;
  }
  const res = evalSafeExpressionAst(ast!, { ...(law.parameters ?? {}), s, t: s });
  if (!res.ok) helixFail(`Failed evaluating twistLaw expression: ${res.error}`);
  if (!Number.isFinite(res.value)) {
    helixFail(`twistLaw expression evaluated to a non-finite value at s=${s}`);
  }
  const rad = law.angleUnit === 'rad' ? res.value : (res.value * Math.PI) / 180;
  if (!Number.isFinite(rad)) {
    helixFail(`twistLaw expression angle overflowed at s=${s}`);
  }
  return rad;
}

function sweepBuildProfile2D(profile: SweepProfile2D): PlainPoint[] {
  const out: PlainPoint[] = [];
  if (profile.kind === 'circle') {
    if (!Number.isFinite(profile.radiusMM) || profile.radiusMM <= 0) {
      helixFail('Circular sweep profile radiusMM must be positive');
    }
    if (profile.segments !== undefined && !Number.isFinite(profile.segments)) {
      helixFail('Circular sweep profile segments must be a finite number');
    }
    const segs = clamp(profile.segments ?? 12, 6, 64);
    for (let i = 0; i < segs; i++) {
      const a = (2 * Math.PI * i) / segs;
      out.push([profile.radiusMM * Math.cos(a), profile.radiusMM * Math.sin(a), 0]);
    }
    return out;
  }
  if (profile.kind === 'rectangle') {
    if (
      !Number.isFinite(profile.widthMM) ||
      !Number.isFinite(profile.heightMM) ||
      profile.widthMM <= 0 ||
      profile.heightMM <= 0
    ) {
      helixFail('Rectangular sweep profile dimensions must be positive');
    }
    const hw = profile.widthMM * 0.5;
    const hh = profile.heightMM * 0.5;
    out.push([-hw, -hh, 0], [hw, -hh, 0], [hw, hh, 0], [-hw, hh, 0]);
    return out;
  }
  if (!Array.isArray(profile.points) || profile.points.length < 3) {
    helixFail('Polygon sweep profile requires at least 3 vertices');
  }
  for (let i = 0; i < profile.points.length; i++) {
    const pt = profile.points[i];
    if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      helixFail(`Polygon sweep profile point[${i}] must have finite [x, y] coordinates`);
    }
    out.push([pt[0], pt[1], 0]);
  }
  let signedArea2 = 0;
  for (let i = 0; i < out.length; i++) {
    const next = (i + 1) % out.length;
    signedArea2 += out[i][0] * out[next][1] - out[next][0] * out[i][1];
  }
  if (!Number.isFinite(signedArea2) || Math.abs(signedArea2) <= 1e-12) {
    helixFail('Polygon sweep profile must have non-zero area');
  }
  if (signedArea2 < 0) {
    out.reverse();
  }
  return out;
}

function sweepClamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function sweepTransportRmf(
  prevP: PlainPoint,
  prevT: PlainPoint,
  prevN: PlainPoint,
  p: PlainPoint,
  T: PlainPoint,
): PlainPoint {
  const v1: PlainPoint = sub(p, prevP);
  const c1 = sweepDot(v1, v1);
  let rL = prevN;
  let tL = prevT;
  if (c1 > 1e-18) {
    const k1 = (2 / c1) * sweepDot(v1, prevN);
    rL = [prevN[0] - k1 * v1[0], prevN[1] - k1 * v1[1], prevN[2] - k1 * v1[2]];
    const k2 = (2 / c1) * sweepDot(v1, prevT);
    tL = [prevT[0] - k2 * v1[0], prevT[1] - k2 * v1[1], prevT[2] - k2 * v1[2]];
  }
  const v2: PlainPoint = sub(T, tL);
  const c2 = sweepDot(v2, v2);
  let nextN = rL;
  if (c2 > 1e-18) {
    const k3 = (2 / c2) * sweepDot(v2, rL);
    nextN = [rL[0] - k3 * v2[0], rL[1] - k3 * v2[1], rL[2] - k3 * v2[2]];
  }
  const dT = sweepDot(nextN, T);
  const orth: PlainPoint = [nextN[0] - dT * T[0], nextN[1] - dT * T[1], nextN[2] - dT * T[2]];
  return Math.hypot(orth[0], orth[1], orth[2]) > 1e-12
    ? sweepNormalize(orth)
    : helixOrthonormalBasis(T).u;
}

function sweepEvalSurfaceD1Safe(surface: Surface, u: number, v: number) {
  const su = nudgeOffSingularInteriorKnot(surface.knotsU, surface.degreeU, u, surface.degreeU);
  const sv = nudgeOffSingularInteriorKnot(surface.knotsV, surface.degreeV, v, surface.degreeV);
  return evaluateSurfaceD1(surface, su, sv);
}

function sweepFindClosedTwistShift(
  profPts: readonly PlainPoint[],
  twistDeltaRad: number,
  maxProfRadius: number,
): number | null {
  const twoPi = 2 * Math.PI;
  const delta = ((twistDeltaRad % twoPi) + twoPi) % twoPi;
  if (Math.min(delta, twoPi - delta) <= 1e-4) {
    return 0;
  }
  const nProf = profPts.length;
  const c = Math.cos(delta);
  const s = Math.sin(delta);
  const tol = 1e-4 * Math.max(1e-6, maxProfRadius);
  for (let shift = 1; shift < nProf; shift++) {
    let allMatch = true;
    for (let k = 0; k < nProf; k++) {
      const x = profPts[k][0];
      const y = profPts[k][1];
      const rx = x * c - y * s;
      const ry = x * s + y * c;
      const target = profPts[(k + shift) % nProf];
      if (Math.hypot(rx - target[0], ry - target[1]) > tol) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) return shift;
  }
  return null;
}

function sweepGuideNormalAtPoint(
  guide: Surface,
  target: PlainPoint,
  seedU?: number,
  seedV?: number,
): { readonly normal: PlainPoint; readonly u: number; readonly v: number } {
  const dom = surfaceDomain(guide);
  const uMin = dom.u[0];
  const uMax = dom.u[1];
  const vMin = dom.v[0];
  const vMax = dom.v[1];
  const ev = surfaceEvaluator(guide);
  let bestU = 0.5 * (uMin + uMax);
  let bestV = 0.5 * (vMin + vMax);
  let bestD2 = Infinity;

  if (seedU !== undefined && seedV !== undefined) {
    const su = sweepClamp(seedU, uMin, uMax);
    const sv = sweepClamp(seedV, vMin, vMax);
    const ps = ev(su, sv);
    const dx = ps[0] - target[0];
    const dy = ps[1] - target[1];
    const dz = ps[2] - target[2];
    bestD2 = dx * dx + dy * dy + dz * dz;
    bestU = su;
    bestV = sv;
  }

  const gridN = 12;
  for (let i = 0; i <= gridN; i++) {
    const u = uMin + ((uMax - uMin) * i) / gridN;
    for (let j = 0; j <= gridN; j++) {
      const v = vMin + ((vMax - vMin) * j) / gridN;
      const p = ev(u, v);
      const dx = p[0] - target[0];
      const dy = p[1] - target[1];
      const dz = p[2] - target[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestU = u;
        bestV = v;
      }
    }
  }

  // 2D damped Gauss-Newton closest-point refinement (up to 8 iterations)
  const spanU = Math.max(uMax - uMin, 1e-12);
  const spanV = Math.max(vMax - vMin, 1e-12);
  for (let iter = 0; iter < 8; iter++) {
    const d1 = sweepEvalSurfaceD1Safe(guide, bestU, bestV);
    const rx = d1.point[0] - target[0];
    const ry = d1.point[1] - target[1];
    const rz = d1.point[2] - target[2];
    const curD2 = rx * rx + ry * ry + rz * rz;
    const su = d1.du;
    const sv = d1.dv;
    const gu = su[0] * rx + su[1] * ry + su[2] * rz;
    const gv = sv[0] * rx + sv[1] * ry + sv[2] * rz;
    const E = dot(su, su);
    const F = dot(su, sv);
    const G = dot(sv, sv);
    const damp = 1e-12 * Math.max(E + G, 1);
    const Ed = E + damp;
    const Gd = G + damp;
    const det = Ed * Gd - F * F;
    if (det <= 1e-24) break;

    const duStep = -(Gd * gu - F * gv) / det;
    const dvStep = -(-F * gu + Ed * gv) / det;
    if (Math.abs(duStep) <= spanU * 1e-11 && Math.abs(dvStep) <= spanV * 1e-11) break;

    let stepScale = 1;
    let improved = false;
    for (let ls = 0; ls < 5; ls++) {
      const candU = sweepClamp(bestU + stepScale * duStep, uMin, uMax);
      const candV = sweepClamp(bestV + stepScale * dvStep, vMin, vMax);
      const pc = ev(candU, candV);
      const cx = pc[0] - target[0];
      const cy = pc[1] - target[1];
      const cz = pc[2] - target[2];
      const candD2 = cx * cx + cy * cy + cz * cz;
      if (candD2 <= curD2 + 1e-18) {
        bestU = candU;
        bestV = candV;
        bestD2 = candD2;
        improved = true;
        break;
      }
      stepScale *= 0.5;
    }
    if (!improved) break;
  }

  const d1Final = sweepEvalSurfaceD1Safe(guide, bestU, bestV);
  let crossN = sweepCross(d1Final.du, d1Final.dv);
  if (Math.hypot(crossN[0], crossN[1], crossN[2]) <= 1e-12) {
    const nudgeU = bestU + (0.5 * (uMin + uMax) - bestU) * 1e-4;
    const nudgeV = bestV + (0.5 * (vMin + vMax) - bestV) * 1e-4;
    const d1Nudge = sweepEvalSurfaceD1Safe(guide, nudgeU, nudgeV);
    crossN = sweepCross(d1Nudge.du, d1Nudge.dv);
  }
  return { normal: sweepNormalize(crossN), u: bestU, v: bestV };
}

function sweepMakeBilinearQuadSurface(
  p00: PlainPoint,
  p10: PlainPoint,
  p11: PlainPoint,
  p01: PlainPoint,
  id: string,
): Surface {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [p00, p01],
      [p10, p11],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

function sweepMakePlanarCapSurface(
  center: PlainPoint,
  uVec: PlainPoint,
  vVec: PlainPoint,
  radius: number,
  flipNormal: boolean,
  id: string,
): Surface {
  const s = Math.max(1, radius * 2);
  const uA = flipNormal ? [-uVec[0], -uVec[1], -uVec[2]] : uVec;
  const p00: PlainPoint = [
    center[0] - s * uA[0] - s * vVec[0],
    center[1] - s * uA[1] - s * vVec[1],
    center[2] - s * uA[2] - s * vVec[2],
  ];
  const p10: PlainPoint = [
    center[0] + s * uA[0] - s * vVec[0],
    center[1] + s * uA[1] - s * vVec[1],
    center[2] + s * uA[2] - s * vVec[2],
  ];
  const p01: PlainPoint = [
    center[0] - s * uA[0] + s * vVec[0],
    center[1] - s * uA[1] + s * vVec[1],
    center[2] - s * uA[2] + s * vVec[2],
  ];
  const p11: PlainPoint = [
    center[0] + s * uA[0] + s * vVec[0],
    center[1] + s * uA[1] + s * vVec[1],
    center[2] + s * uA[2] + s * vVec[2],
  ];
  return sweepMakeBilinearQuadSurface(p00, p10, p11, p01, id);
}

const CIRCLE_ARC_WEIGHT = Math.SQRT1_2;

function sweepMakeQuarterCircleArcCurve(
  p0: PlainPoint,
  p1: PlainPoint,
  p2: PlainPoint,
  id: string,
): Curve {
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [p0[0], p0[1], p0[2]],
      [p1[0], p1[1], p1[2]],
      [p2[0], p2[1], p2[2]],
    ],
    weights: [1, CIRCLE_ARC_WEIGHT, 1],
  };
}

function sweepMakeSkinnedQuarterCircleSurface(
  rail0: readonly PlainPoint[],
  rail1: readonly PlainPoint[],
  rail2: readonly PlainPoint[],
  vParams: readonly number[],
  knotsV: readonly number[],
  degV: number,
  id: string,
): { readonly surface: Surface; readonly startRailCurve: Curve; readonly endRailCurve: Curve } {
  const c0 = interpolateCurvePlain(rail0, degV, vParams, knotsV);
  const c1 = interpolateCurvePlain(rail1, degV, vParams, knotsV);
  const c2 = interpolateCurvePlain(rail2, degV, vParams, knotsV);
  const nv = c0.points.length;
  const wOnes: number[] = [];
  const wMids: number[] = [];
  for (let j = 0; j < nv; j++) {
    wOnes.push(1);
    wMids.push(CIRCLE_ARC_WEIGHT);
  }
  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: degV,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: knotsV.slice(),
    controlPoints: [
      c0.points.map(helixClonePt),
      c1.points.map(helixClonePt),
      c2.points.map(helixClonePt),
    ],
    weights: [wOnes, wMids, wOnes.slice()],
  };
  const startRailCurve: Curve = {
    kind: 'curve',
    id: `${id}_u0`,
    degree: degV,
    knots: knotsV.slice(),
    controlPoints: c0.points.map(helixClonePt),
    weights: wOnes.slice(),
  };
  const endRailCurve: Curve = {
    kind: 'curve',
    id: `${id}_u1`,
    degree: degV,
    knots: knotsV.slice(),
    controlPoints: c2.points.map(helixClonePt),
    weights: wOnes.slice(),
  };
  return { surface, startRailCurve, endRailCurve };
}

function sweepCircleStationQuarterFrames(
  spinePts: readonly PlainPoint[],
  uRots: readonly PlainPoint[],
  vRots: readonly PlainPoint[],
  scales: readonly number[],
  radiusMM: number,
): {
  readonly corners: readonly (readonly PlainPoint[])[];
  readonly mids: readonly (readonly PlainPoint[])[];
} {
  const nStations = spinePts.length;
  const corners: PlainPoint[][] = [];
  const mids: PlainPoint[][] = [];
  const cosQ = [1, 0, -1, 0];
  const sinQ = [0, 1, 0, -1];
  for (let i = 0; i < nStations; i++) {
    const r = radiusMM * scales[i];
    const sp = spinePts[i];
    const u = uRots[i];
    const v = vRots[i];
    const cRow: PlainPoint[] = [];
    const mRow: PlainPoint[] = [];
    for (let q = 0; q < 4; q++) {
      const qn = (q + 1) & 3;
      const c0 = cosQ[q];
      const s0 = sinQ[q];
      const c1 = cosQ[qn];
      const s1 = sinQ[qn];
      cRow.push([
        sp[0] + r * (c0 * u[0] + s0 * v[0]),
        sp[1] + r * (c0 * u[1] + s0 * v[1]),
        sp[2] + r * (c0 * u[2] + s0 * v[2]),
      ]);
      const cm = c0 + c1;
      const sm = s0 + s1;
      mRow.push([
        sp[0] + r * (cm * u[0] + sm * v[0]),
        sp[1] + r * (cm * u[1] + sm * v[1]),
        sp[2] + r * (cm * u[2] + sm * v[2]),
      ]);
    }
    corners.push(cRow);
    mids.push(mRow);
  }
  return { corners, mids };
}

function buildSkinnedCircleSweepBrep(
  bodyId: string,
  spinePts: readonly PlainPoint[],
  tangents: readonly PlainPoint[],
  baseN: readonly PlainPoint[],
  baseB: readonly PlainPoint[],
  uRots: readonly PlainPoint[],
  vRots: readonly PlainPoint[],
  scales: readonly number[],
  radiusMM: number,
  isClosedSpine: boolean,
  closeShiftQuad: number,
  capped: boolean,
): Brep {
  const stationCount = spinePts.length;
  const { corners, mids } = sweepCircleStationQuarterFrames(spinePts, uRots, vRots, scales, radiusMM);
  const vertices: { id: string; point: Point }[] = [];
  const edges: { id: string; vertices: readonly [string, string]; curve: Curve }[] = [];
  const faces: BrepFaceInput[] = [];

  if (!isClosedSpine) {
    const lastIdx = stationCount - 1;
    const vParams = chordParameters(spinePts);
    const degV = Math.min(3, stationCount - 1);
    const knotsV = averagedKnots(vParams, degV);

    for (let q = 0; q < 4; q++) {
      vertices.push({ id: `v_0_${q}`, point: helixClonePt(corners[0][q]) });
      vertices.push({ id: `v_1_${q}`, point: helixClonePt(corners[lastIdx][q]) });
    }
    for (let q = 0; q < 4; q++) {
      const qn = (q + 1) & 3;
      edges.push({
        id: `er_0_${q}`,
        vertices: [`v_0_${q}`, `v_0_${qn}`],
        curve: sweepMakeQuarterCircleArcCurve(corners[0][q], mids[0][q], corners[0][qn], `${bodyId}_er_0_${q}`),
      });
      edges.push({
        id: `er_1_${q}`,
        vertices: [`v_1_${q}`, `v_1_${qn}`],
        curve: sweepMakeQuarterCircleArcCurve(
          corners[lastIdx][q],
          mids[lastIdx][q],
          corners[lastIdx][qn],
          `${bodyId}_er_1_${q}`,
        ),
      });
    }

    const railCurves: Curve[] = [];
    const surfaces: Surface[] = [];
    for (let q = 0; q < 4; q++) {
      const qn = (q + 1) & 3;
      const r0: PlainPoint[] = [];
      const r1: PlainPoint[] = [];
      const r2: PlainPoint[] = [];
      for (let i = 0; i < stationCount; i++) {
        r0.push(corners[i][q]);
        r1.push(mids[i][q]);
        r2.push(corners[i][qn]);
      }
      const skinned = sweepMakeSkinnedQuarterCircleSurface(
        r0,
        r1,
        r2,
        vParams,
        knotsV,
        degV,
        `${bodyId}_wall_0_${q}_s`,
      );
      surfaces.push(skinned.surface);
      railCurves.push(skinned.startRailCurve);
    }

    for (let q = 0; q < 4; q++) {
      edges.push({
        id: `el_0_${q}`,
        vertices: [`v_0_${q}`, `v_1_${q}`],
        curve: { ...railCurves[q], id: `${bodyId}_el_0_${q}` },
      });
    }

    for (let q = 0; q < 4; q++) {
      const qn = (q + 1) & 3;
      faces.push({
        id: `wall_0_${q}`,
        surface: surfaces[q],
        sense: 'forward',
        loops: [
          {
            kind: 'outer',
            uses: [
              { edge: `er_0_${q}`, sense: 'forward' },
              { edge: `el_0_${qn}`, sense: 'forward' },
              { edge: `er_1_${q}`, sense: 'reversed' },
              { edge: `el_0_${q}`, sense: 'reversed' },
            ],
          },
        ],
      });
    }

    if (capped) {
      const t0 = tangents[0];
      const tLast = tangents[lastIdx];
      faces.push({
        id: 'cap_start',
        surface: sweepMakePlanarCapSurface(
          spinePts[0],
          baseN[0],
          baseB[0],
          radiusMM * scales[0],
          true,
          `${bodyId}_cap_start_s`,
        ),
        sense: 'forward',
        analytic: analyticPlane(helixClonePt(spinePts[0]), [-t0[0], -t0[1], -t0[2]]),
        loops: [
          {
            kind: 'outer',
            uses: [
              { edge: 'er_0_3', sense: 'reversed' },
              { edge: 'er_0_2', sense: 'reversed' },
              { edge: 'er_0_1', sense: 'reversed' },
              { edge: 'er_0_0', sense: 'reversed' },
            ],
          },
        ],
      });
      faces.push({
        id: 'cap_end',
        surface: sweepMakePlanarCapSurface(
          spinePts[lastIdx],
          baseN[lastIdx],
          baseB[lastIdx],
          radiusMM * scales[lastIdx],
          false,
          `${bodyId}_cap_end_s`,
        ),
        sense: 'forward',
        analytic: analyticPlane(helixClonePt(spinePts[lastIdx]), [tLast[0], tLast[1], tLast[2]]),
        loops: [
          {
            kind: 'outer',
            uses: [
              { edge: 'er_1_0', sense: 'forward' },
              { edge: 'er_1_1', sense: 'forward' },
              { edge: 'er_1_2', sense: 'forward' },
              { edge: 'er_1_3', sense: 'forward' },
            ],
          },
        ],
      });
    }
  } else {
    // Closed spine: split into 2 smooth longitudinal spans [0..mid] and [mid..stationCount->0]
    const midIdx = Math.max(2, Math.floor(stationCount / 2));
    for (let q = 0; q < 4; q++) {
      vertices.push({ id: `v_0_${q}`, point: helixClonePt(corners[0][q]) });
      vertices.push({ id: `v_1_${q}`, point: helixClonePt(corners[midIdx][q]) });
    }
    for (let q = 0; q < 4; q++) {
      const qn = (q + 1) & 3;
      edges.push({
        id: `er_0_${q}`,
        vertices: [`v_0_${q}`, `v_0_${qn}`],
        curve: sweepMakeQuarterCircleArcCurve(corners[0][q], mids[0][q], corners[0][qn], `${bodyId}_er_0_${q}`),
      });
      edges.push({
        id: `er_1_${q}`,
        vertices: [`v_1_${q}`, `v_1_${qn}`],
        curve: sweepMakeQuarterCircleArcCurve(
          corners[midIdx][q],
          mids[midIdx][q],
          corners[midIdx][qn],
          `${bodyId}_er_1_${q}`,
        ),
      });
    }

    const spanSpine0 = spinePts.slice(0, midIdx + 1);
    const spanSpine1 = [...spinePts.slice(midIdx), spinePts[0]];
    const vParams0 = chordParameters(spanSpine0);
    const vParams1 = chordParameters(spanSpine1);
    const degV0 = Math.min(3, spanSpine0.length - 1);
    const degV1 = Math.min(3, spanSpine1.length - 1);
    const knotsV0 = averagedKnots(vParams0, degV0);
    const knotsV1 = averagedKnots(vParams1, degV1);

    const span0Surfaces: Surface[] = [];
    const span1Surfaces: Surface[] = [];
    const span0Rails: Curve[] = [];
    const span1Rails: Curve[] = [];

    for (let q = 0; q < 4; q++) {
      const qn = (q + 1) & 3;
      const r0a: PlainPoint[] = [];
      const r1a: PlainPoint[] = [];
      const r2a: PlainPoint[] = [];
      for (let i = 0; i <= midIdx; i++) {
        r0a.push(corners[i][q]);
        r1a.push(mids[i][q]);
        r2a.push(corners[i][qn]);
      }
      const sk0 = sweepMakeSkinnedQuarterCircleSurface(
        r0a,
        r1a,
        r2a,
        vParams0,
        knotsV0,
        degV0,
        `${bodyId}_wall_0_${q}_s`,
      );
      span0Surfaces.push(sk0.surface);
      span0Rails.push(sk0.startRailCurve);

      const r0b: PlainPoint[] = [];
      const r1b: PlainPoint[] = [];
      const r2b: PlainPoint[] = [];
      for (let i = midIdx; i < stationCount; i++) {
        r0b.push(corners[i][q]);
        r1b.push(mids[i][q]);
        r2b.push(corners[i][qn]);
      }
      const qEnd = (q + closeShiftQuad) & 3;
      const qnEnd = (qn + closeShiftQuad) & 3;
      r0b.push(corners[0][qEnd]);
      r1b.push(mids[0][qEnd]);
      r2b.push(corners[0][qnEnd]);
      const sk1 = sweepMakeSkinnedQuarterCircleSurface(
        r0b,
        r1b,
        r2b,
        vParams1,
        knotsV1,
        degV1,
        `${bodyId}_wall_1_${q}_s`,
      );
      span1Surfaces.push(sk1.surface);
      span1Rails.push(sk1.startRailCurve);
    }

    for (let q = 0; q < 4; q++) {
      const qEnd = (q + closeShiftQuad) & 3;
      edges.push({
        id: `el_0_${q}`,
        vertices: [`v_0_${q}`, `v_1_${q}`],
        curve: { ...span0Rails[q], id: `${bodyId}_el_0_${q}` },
      });
      edges.push({
        id: `el_1_${q}`,
        vertices: [`v_1_${q}`, `v_0_${qEnd}`],
        curve: { ...span1Rails[q], id: `${bodyId}_el_1_${q}` },
      });
    }

    for (let q = 0; q < 4; q++) {
      const qn = (q + 1) & 3;
      const qEnd = (q + closeShiftQuad) & 3;
      faces.push({
        id: `wall_0_${q}`,
        surface: span0Surfaces[q],
        sense: 'forward',
        loops: [
          {
            kind: 'outer',
            uses: [
              { edge: `er_0_${q}`, sense: 'forward' },
              { edge: `el_0_${qn}`, sense: 'forward' },
              { edge: `er_1_${q}`, sense: 'reversed' },
              { edge: `el_0_${q}`, sense: 'reversed' },
            ],
          },
        ],
      });
      faces.push({
        id: `wall_1_${q}`,
        surface: span1Surfaces[q],
        sense: 'forward',
        loops: [
          {
            kind: 'outer',
            uses: [
              { edge: `er_1_${q}`, sense: 'forward' },
              { edge: `el_1_${qn}`, sense: 'forward' },
              { edge: `er_0_${qEnd}`, sense: 'reversed' },
              { edge: `el_1_${q}`, sense: 'reversed' },
            ],
          },
        ],
      });
    }
  }

  const isClosedSolid = isClosedSpine || capped;
  return buildBrep({
    source: { family: 'twist-law-sweep', id: bodyId },
    vertices,
    edges,
    bodies: [
      {
        id: bodyId,
        kind: isClosedSolid ? 'solid' : 'sheet',
        shells: [{ id: 'sweep_shell', closed: isClosedSolid, faces }],
      },
    ],
  });
}

// ─── Public API 2: Twist-Law φ(s) & Guide-Surface Controlled 3D Sweeps ───────

/**
 * Sweeps a 2D closed profile along an arbitrary 3D spine curve using either a Rotation-Minimizing
 * Frame (RMF) or a Guide-Surface normal frame, modulated by an analytic twist law φ(s), producing
 * a strict-valid watertight B-Rep solid (or open sheet when `capped: false`).
 */
export function buildTwistLawSweepSolid(req: TwistLawSweepRequest): TwistLawSweepResult {
  if (!req || !req.spineCurve || !req.profile || !req.twistLaw) {
    helixFail('TwistLawSweepRequest requires spineCurve, profile, and twistLaw');
  }
  const frameMode: SweepFrameMode = req.frameMode ?? 'rmf';
  if (frameMode === 'guide-surface' && !req.guideSurface) {
    helixFail('guide-surface frameMode requires a guideSurface');
  }
  if (
    req.twistLaw.kind !== 'constant' &&
    req.twistLaw.kind !== 'linear' &&
    req.twistLaw.kind !== 'cubic-ease' &&
    req.twistLaw.kind !== 'expression'
  ) {
    helixFail(`Unsupported twistLaw kind "${String((req.twistLaw as { kind?: unknown }).kind)}"`);
  }
  if (req.twistLaw.kind === 'expression' && req.twistLaw.parameters !== undefined) {
    for (const [k, v] of Object.entries(req.twistLaw.parameters)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        helixFail(`twistLaw expression parameter "${k}" must be a finite number`);
      }
    }
  }
  const twistAst = req.twistLaw.kind === 'expression'
    ? helixCompileExpr(req.twistLaw.expr, 'twistLaw')
    : null;

  const startScale = req.startScale ?? 1;
  const endScale = req.endScale ?? 1;
  if (!Number.isFinite(startScale) || startScale <= 0 || !Number.isFinite(endScale) || endScale <= 0) {
    helixFail('startScale and endScale must be positive finite numbers');
  }
  if (req.stationCount !== undefined && (!Number.isFinite(req.stationCount) || req.stationCount <= 0)) {
    helixFail('stationCount must be a positive finite number');
  }

  const profPts = sweepBuildProfile2D(req.profile);
  const nProf = profPts.length;
  let maxProfRadius = 1;
  for (let k = 0; k < nProf; k++) {
    const r = Math.hypot(profPts[k][0], profPts[k][1]);
    if (r > maxProfRadius) maxProfRadius = r;
  }
  const twistStartRad = sweepEvalTwistRad(req.twistLaw, 0, twistAst);
  const twistMidRad = sweepEvalTwistRad(req.twistLaw, 0.5, twistAst);
  const twistEndRad = sweepEvalTwistRad(req.twistLaw, 1, twistAst);
  const estTwistSpanDeg =
    (Math.max(Math.abs(twistEndRad - twistStartRad), Math.abs(twistMidRad - twistStartRad) * 2) * 180) / Math.PI;
  const defaultStations = clamp(Math.ceil(estTwistSpanDeg / 15) + 4, 20, 512);
  const stationCount = clamp(Math.round(req.stationCount ?? defaultStations), 4, 512);
  const capped = req.capped !== false;

  const [t0, t1] = curveDomain(req.spineCurve);
  const ev = curveEvaluator(req.spineCurve);
  const arcSamples = 32;
  let spineArcLength = 0;
  let prevSample = ev(t0);
  const pSpine0 = prevSample;
  for (let k = 1; k <= arcSamples; k++) {
    const curSample = ev(t0 + ((t1 - t0) * k) / arcSamples);
    spineArcLength += dist(prevSample, curSample);
    prevSample = curSample;
  }
  if (!Number.isFinite(spineArcLength) || spineArcLength <= 1e-6) {
    helixFail('spineCurve must have positive non-degenerate arc length (> 1e-6 mm)');
  }
  const dt = (t1 - t0) * 1e-4;
  const pSpine1 = prevSample;
  const isClosedSpine =
    dist(pSpine1, pSpine0) <= 1e-6;
  const segCount = isClosedSpine ? stationCount : stationCount - 1;

  let closeShift = 0;
  if (isClosedSpine) {
    if (Math.abs(endScale - startScale) > 1e-6) {
      helixFail('Closed spine sweep requires startScale === endScale for periodic closure');
    }
    if (req.profile.kind === 'circle') {
      const delta = twistEndRad - twistStartRad;
      const qExact = delta / (Math.PI / 2);
      if (Math.abs(qExact - Math.round(qExact)) > 1e-4) {
        helixFail('Closed spine circular sweep twist span must be a multiple of 90° for quarter-span seam closure');
      }
      closeShift = ((Math.round(qExact) % 4) + 4) & 3;
    } else {
      const matchedShift = sweepFindClosedTwistShift(profPts, twistEndRad - twistStartRad, maxProfRadius);
      if (matchedShift === null) {
        helixFail('Closed spine twist span must be a multiple of 360° or match a rotational symmetry of the 2D profile');
      }
      closeShift = matchedShift;
    }
  }

  const spinePts: PlainPoint[] = [];
  const tangents: PlainPoint[] = [];
  const baseN: PlainPoint[] = [];
  const baseB: PlainPoint[] = [];
  const twistRads: number[] = [];
  let prevGuideU: number | undefined;
  let prevGuideV: number | undefined;

  for (let i = 0; i < stationCount; i++) {
    const s = isClosedSpine ? i / stationCount : i / (stationCount - 1);
    const t = t0 + (t1 - t0) * s;
    const p = ev(t);
    spinePts.push([p[0], p[1], p[2]]);

    let T: PlainPoint;
    if (isClosedSpine && i === 0) {
      const pFwd = ev(t0 + dt);
      const pBwd = ev(t1 - dt);
      const tFwd = sweepNormalize(sub(pFwd, p));
      const tBwd = sweepNormalize(sub(p, pBwd));
      T = sweepDot(tFwd, tBwd) > 0.5
        ? sweepNormalize(sub(pFwd, pBwd))
        : tFwd;
    } else {
      const tp = ev(Math.min(t1, t + dt));
      const tm = ev(Math.max(t0, t - dt));
      T = sweepNormalize(sub(tp, tm));
    }
    tangents.push(T);
    twistRads.push(sweepEvalTwistRad(req.twistLaw, s, twistAst));

    if (frameMode === 'guide-surface') {
      const guideSample = sweepGuideNormalAtPoint(req.guideSurface!, [p[0], p[1], p[2]], prevGuideU, prevGuideV);
      prevGuideU = guideSample.u;
      prevGuideV = guideSample.v;
      const gN = guideSample.normal;
      const d = sweepDot(gN, T);
      const proj: PlainPoint = [gN[0] - d * T[0], gN[1] - d * T[1], gN[2] - d * T[2]];
      const projLen = Math.hypot(proj[0], proj[1], proj[2]);
      let N: PlainPoint;
      if (i === 0) {
        N = projLen > 1e-6 ? sweepNormalize(proj) : helixOrthonormalBasis(T).u;
      } else {
        const rmfN = sweepTransportRmf(spinePts[i - 1], tangents[i - 1], baseN[i - 1], [p[0], p[1], p[2]], T);
        if (projLen <= 1e-6) {
          N = rmfN;
        } else {
          let candN = sweepNormalize(proj);
          if (sweepDot(candN, rmfN) < 0) {
            candN = [-candN[0], -candN[1], -candN[2]];
          }
          if (projLen < 0.05) {
            const uBlend = (projLen - 1e-6) / (0.05 - 1e-6);
            const wBlend = uBlend * uBlend * (3 - 2 * uBlend);
            const mixed: PlainPoint = [
              (1 - wBlend) * rmfN[0] + wBlend * candN[0],
              (1 - wBlend) * rmfN[1] + wBlend * candN[1],
              (1 - wBlend) * rmfN[2] + wBlend * candN[2],
            ];
            const md = sweepDot(mixed, T);
            N = sweepNormalize([mixed[0] - md * T[0], mixed[1] - md * T[1], mixed[2] - md * T[2]]);
          } else {
            N = candN;
          }
        }
      }
      const B = sweepNormalize(sweepCross(T, N));
      baseN.push(N);
      baseB.push(B);
    } else if (i === 0) {
      const basis = helixOrthonormalBasis(T);
      baseN.push(basis.u);
      baseB.push(basis.v);
    } else {
      const orthN = sweepTransportRmf(spinePts[i - 1], tangents[i - 1], baseN[i - 1], [p[0], p[1], p[2]], T);
      baseN.push(orthN);
      baseB.push(sweepNormalize(sweepCross(T, orthN)));
    }
  }

  // Distribute 3D RMF holonomy mismatch smoothly around closed spines so ring[stationCount] closes seamlessly onto ring[0]
  if (isClosedSpine && stationCount > 1) {
    const closeN = sweepTransportRmf(
      spinePts[stationCount - 1],
      tangents[stationCount - 1],
      baseN[stationCount - 1],
      spinePts[0],
      tangents[0],
    );
    const holAngle = Math.atan2(sweepDot(closeN, baseB[0]), sweepDot(closeN, baseN[0]));
    if (Math.abs(holAngle) > 1e-9) {
      for (let i = 1; i < stationCount; i++) {
        const corr = (-holAngle * i) / stationCount;
        const cc = Math.cos(corr);
        const sc = Math.sin(corr);
        const nOld = baseN[i];
        const bOld = baseB[i];
        const nNew: PlainPoint = [
          cc * nOld[0] + sc * bOld[0],
          cc * nOld[1] + sc * bOld[1],
          cc * nOld[2] + sc * bOld[2],
        ];
        baseN[i] = sweepNormalize(nNew);
        baseB[i] = sweepNormalize(sweepCross(tangents[i], baseN[i]));
      }
    }
  }

  const isCircleProfile = req.profile.kind === 'circle';
  const rings: PlainPoint[][] = [];
  const uRots: PlainPoint[] = [];
  const vRots: PlainPoint[] = [];
  const scales: number[] = [];

  let profArea2D = 0;
  if (isCircleProfile) {
    profArea2D = Math.PI * req.profile.radiusMM * req.profile.radiusMM;
  } else {
    for (let k = 0; k < nProf; k++) {
      const kn = (k + 1) % nProf;
      profArea2D += profPts[k][0] * profPts[kn][1] - profPts[kn][0] * profPts[k][1];
    }
    profArea2D = 0.5 * Math.abs(profArea2D);
  }

  for (let i = 0; i < stationCount; i++) {
    const s = isClosedSpine ? i / stationCount : i / (stationCount - 1);
    const sc = startScale + (endScale - startScale) * s;
    const phi = twistRads[i];
    const cp = Math.cos(phi);
    const sp = Math.sin(phi);
    const N = baseN[i];
    const B = baseB[i];
    const uRot: PlainPoint = [cp * N[0] + sp * B[0], cp * N[1] + sp * B[1], cp * N[2] + sp * B[2]];
    const vRot: PlainPoint = [-sp * N[0] + cp * B[0], -sp * N[1] + cp * B[1], -sp * N[2] + cp * B[2]];
    uRots.push(uRot);
    vRots.push(vRot);
    scales.push(sc);
    if (!isCircleProfile) {
      const ring: PlainPoint[] = [];
      for (let k = 0; k < nProf; k++) {
        const lx = profPts[k][0] * sc;
        const ly = profPts[k][1] * sc;
        ring.push([
          spinePts[i][0] + lx * uRot[0] + ly * vRot[0],
          spinePts[i][1] + lx * uRot[1] + ly * vRot[1],
          spinePts[i][2] + lx * uRot[2] + ly * vRot[2],
        ]);
      }
      rings.push(ring);
    }
  }

  let volEst = 0;
  for (let i = 0; i < segCount; i++) {
    const iNext = (i + 1) % stationCount;
    const segLen = Math.hypot(
      spinePts[iNext][0] - spinePts[i][0],
      spinePts[iNext][1] - spinePts[i][1],
      spinePts[iNext][2] - spinePts[i][2],
    );
    const sMid = (i + 0.5) / segCount;
    const scMid = startScale + (endScale - startScale) * sMid;
    volEst += profArea2D * scMid * scMid * segLen;
  }

  const bodyId = req.id ?? 'twist_law_sweep';

  if (isCircleProfile) {
    const brep = buildSkinnedCircleSweepBrep(
      bodyId,
      spinePts,
      tangents,
      baseN,
      baseB,
      uRots,
      vRots,
      scales,
      req.profile.radiusMM,
      isClosedSpine,
      closeShift,
      capped,
    );
    const checkReport = checkBrep(brep, { strict: true });
    const totalTwistDeg = (((isClosedSpine ? twistEndRad : twistRads[stationCount - 1]) - twistRads[0]) * 180) / Math.PI;
    return {
      brep,
      valid: checkReport.valid,
      checkReport,
      frameMode,
      stationCount,
      totalTwistDeg,
      volumeEstimateMM3: volEst,
    };
  }
  const vertices: { id: string; point: Point }[] = [];
  for (let i = 0; i < stationCount; i++) {
    for (let k = 0; k < nProf; k++) {
      const p = rings[i][k];
      vertices.push({ id: `v_${i}_${k}`, point: [p[0], p[1], p[2]] });
    }
  }

  const edges: { id: string; vertices: readonly [string, string]; curve: Curve }[] = [];
  for (let i = 0; i < stationCount; i++) {
    for (let k = 0; k < nProf; k++) {
      const kn = (k + 1) % nProf;
      const eid = `er_${i}_${k}`;
      edges.push({
        id: eid,
        vertices: [`v_${i}_${k}`, `v_${i}_${kn}`],
        curve: lineCurve(`${bodyId}_${eid}`, rings[i][k], rings[i][kn]),
      });
    }
  }
  for (let i = 0; i < segCount; i++) {
    const iNext = (i + 1) % stationCount;
    const shift = isClosedSpine && i === stationCount - 1 ? closeShift : 0;
    for (let k = 0; k < nProf; k++) {
      const kTarget = (k + shift) % nProf;
      const eid = `el_${i}_${k}`;
      edges.push({
        id: eid,
        vertices: [`v_${i}_${k}`, `v_${iNext}_${kTarget}`],
        curve: lineCurve(`${bodyId}_${eid}`, rings[i][k], rings[iNext][kTarget]),
      });
    }
  }

  const faces: BrepFaceInput[] = [];
  for (let i = 0; i < segCount; i++) {
    const iNext = (i + 1) % stationCount;
    const shift = isClosedSpine && i === stationCount - 1 ? closeShift : 0;
    for (let k = 0; k < nProf; k++) {
      const kn = (k + 1) % nProf;
      const kTarget = (k + shift) % nProf;
      const knTarget = (kn + shift) % nProf;
      const p00 = rings[i][k];
      const p10 = rings[i][kn];
      const p11 = rings[iNext][knTarget];
      const p01 = rings[iNext][kTarget];
      const fid = `wall_${i}_${k}`;
      faces.push({
        id: fid,
        surface: sweepMakeBilinearQuadSurface(p00, p10, p11, p01, `${bodyId}_${fid}_s`),
        sense: 'forward',
        loops: [
          {
            kind: 'outer',
            uses: [
              { edge: `er_${i}_${k}`, sense: 'forward' },
              { edge: `el_${i}_${kn}`, sense: 'forward' },
              { edge: `er_${iNext}_${kTarget}`, sense: 'reversed' },
              { edge: `el_${i}_${k}`, sense: 'reversed' },
            ],
          },
        ],
      });
    }
  }

  if (capped && !isClosedSpine) {
    const startUses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
    for (let k = nProf - 1; k >= 0; k--) {
      startUses.push({ edge: `er_0_${k}`, sense: 'reversed' });
    }
    faces.push({
      id: 'cap_start',
      surface: sweepMakePlanarCapSurface(
        spinePts[0],
        baseN[0],
        baseB[0],
        maxProfRadius * startScale,
        true,
        `${bodyId}_cap_start_s`,
      ),
      sense: 'forward',
      loops: [{ kind: 'outer', uses: startUses }],
    });

    const lastIdx = stationCount - 1;
    const endUses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
    for (let k = 0; k < nProf; k++) {
      endUses.push({ edge: `er_${lastIdx}_${k}`, sense: 'forward' });
    }
    faces.push({
      id: 'cap_end',
      surface: sweepMakePlanarCapSurface(
        spinePts[lastIdx],
        baseN[lastIdx],
        baseB[lastIdx],
        maxProfRadius * endScale,
        false,
        `${bodyId}_cap_end_s`,
      ),
      sense: 'forward',
      loops: [{ kind: 'outer', uses: endUses }],
    });
  }

  const isClosedSolid = isClosedSpine || capped;
  const brep = buildBrep({
    source: { family: 'twist-law-sweep', id: bodyId },
    vertices,
    edges,
    bodies: [
      {
        id: bodyId,
        kind: isClosedSolid ? 'solid' : 'sheet',
        shells: [{ id: 'sweep_shell', closed: isClosedSolid, faces }],
      },
    ],
  });

  const checkReport = checkBrep(brep, { strict: true });
  const totalTwistDeg = (((isClosedSpine ? twistEndRad : twistRads[stationCount - 1]) - twistRads[0]) * 180) / Math.PI;

  return {
    brep,
    valid: checkReport.valid,
    checkReport,
    frameMode,
    stationCount,
    totalTwistDeg,
    volumeEstimateMM3: volEst,
  };
}
