// Exact analytic mitered thicken for linear-extrusion sheets (`surface_extrude`) composed of
// line and circular-arc profile segments — including C0 sharp-corner junctions where independent
// surface offsetting separates adjacent faces. Produces exact planar/cylindrical B-Rep solids
// via `extrudeProfileWithHoles` instead of falling back to faceted mesh thickening.
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { cross, div3, dot, len, reject3, scale, sub, unit, unitCross } from '../core/vec3.js';
import { brepGeometry, nurbsOf as surfaceOfFace, type Brep, checkBrepStrict } from '../brep/brep-core.js';
import { simplifyAnalyticFaces } from '../brep/brep-heal/analytic-simplify.js';
import { normalizeBrepEdgeNames } from '../brep/freeform-surface-utils.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { extrudeProfileWithHoles } from '../brep/brep-sweep.js';
import { transformBrep } from '../brep/brep-transform.js';
import { extractSurfaceIsoCurveGeometry } from '../nurbs/surfaces/surface-isocurve.js';
import { signedArea2D } from '../core/vec3.js';
import type { ProfileSegmentInput, XY } from '../brep/profile-loop-core.js';
import type { Point } from '../types.js';

type ExtrudedSeg =
  | {
      readonly kind: 'line';
      readonly a: XY;
      readonly b: XY;
      readonly n: XY; // unit offset normal in 2D
      readonly len: number;
    }
  | {
      readonly kind: 'arc';
      readonly a: XY;
      readonly b: XY;
      readonly center: XY;
      readonly radius: number;
      readonly direction: 'ccw' | 'cw';
      readonly sweep: number; // positive radians in `direction`
      readonly radSign: 1 | -1; // +1 outward from center, -1 inward toward center
    };

type OffsetCurve =
  | { readonly kind: 'line'; readonly a: XY; readonly b: XY; readonly t: XY; readonly origLen: number }
  | {
      readonly kind: 'arc';
      readonly a: XY;
      readonly b: XY;
      readonly center: XY;
      readonly radius: number;
      readonly direction: 'ccw' | 'cw';
      readonly origSweep: number;
    };

const hypot2 = (p: XY, q: XY): number => Math.hypot(p[0] - q[0], p[1] - q[1]);

function wrapPositiveAngle(rad: number): number {
  const tau = 2 * Math.PI;
  let r = rad % tau;
  if (r < 0) r += tau;
  return r;
}

function directedSweep(center: XY, a: XY, b: XY, dir: 'ccw' | 'cw'): number {
  const angA = Math.atan2(a[1] - center[1], a[0] - center[0]);
  const angB = Math.atan2(b[1] - center[1], b[0] - center[0]);
  return wrapPositiveAngle(dir === 'ccw' ? angB - angA : angA - angB);
}

/** Fit an exact 2D circle through three non-collinear points; returns null if collinear/degenerate. */
function circumcircleFrom3Points2D(p0: XY, pM: XY, p1: XY): { center: XY; radius: number } | null {
  const ax = pM[0] - p0[0], ay = pM[1] - p0[1];
  const bx = p1[0] - p0[0], by = p1[1] - p0[1];
  const det = 2 * (ax * by - ay * bx);
  if (!(Math.abs(det) > 1e-9)) return null;
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by;
  const cx = p0[0] + (by * a2 - ay * b2) / det;
  const cy = p0[1] + (ax * b2 - bx * a2) / det;
  const r = Math.hypot(p0[0] - cx, p0[1] - cy);
  if (!Number.isFinite(r) || r <= 1e-6 || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  return { center: [cx, cy], radius: r };
}

function intersectLineLine(
  p1: XY,
  t1: XY,
  p2: XY,
  t2: XY,
): XY | 'antiparallel' | 'parallel' {
  const det = t2[0] * t1[1] - t1[0] * t2[1];
  if (Math.abs(det) < 1e-8) {
    return t1[0] * t2[0] + t1[1] * t2[1] < 0 ? 'antiparallel' : 'parallel';
  }
  const u = ((p1[0] - p2[0]) * t2[1] - (p1[1] - p2[1]) * t2[0]) / det;
  return [p1[0] + u * t1[0], p1[1] + u * t1[1]];
}

function intersectLineCircle(
  p: XY,
  t: XY,
  center: XY,
  radius: number,
  vNom: XY,
): XY | null {
  const ocx = p[0] - center[0], ocy = p[1] - center[1];
  const b = ocx * t[0] + ocy * t[1];
  const c = ocx * ocx + ocy * ocy - radius * radius;
  const disc = b * b - c;
  if (disc < -Math.max(1e-6, radius * radius * 1e-9)) return null;
  const sq = Math.sqrt(Math.max(0, disc));
  const q1: XY = [p[0] + (-b - sq) * t[0], p[1] + (-b - sq) * t[1]];
  const q2: XY = [p[0] + (-b + sq) * t[0], p[1] + (-b + sq) * t[1]];
  return hypot2(q1, vNom) <= hypot2(q2, vNom) ? q1 : q2;
}

function intersectCircleCircle(
  c1: XY,
  r1: number,
  c2: XY,
  r2: number,
  vNom: XY,
  tol: number,
): XY | null {
  const dx = c2[0] - c1[0], dy = c2[1] - c1[1];
  const d = Math.hypot(dx, dy);
  if (d <= 1e-9) {
    return Math.abs(r1 - r2) <= Math.max(tol * 20, 1e-5) ? vNom : null;
  }
  const eps = Math.max(1e-6, Math.max(r1, r2) * 1e-9);
  if (d > r1 + r2 + eps || d < Math.abs(r1 - r2) - eps) return null;
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const mx = c1[0] + (a * dx) / d, my = c1[1] + (a * dy) / d;
  const px = -dy / d, py = dx / d;
  const q1: XY = [mx + h * px, my + h * py];
  const q2: XY = [mx - h * px, my - h * py];
  return hypot2(q1, vNom) <= hypot2(q2, vNom) ? q1 : q2;
}

function reverseSeg(s: ExtrudedSeg): ExtrudedSeg {
  if (s.kind === 'line') return { ...s, a: s.b, b: s.a };
  return { ...s, a: s.b, b: s.a, direction: s.direction === 'ccw' ? 'cw' : 'ccw' };
}

function offsetOneSeg(s: ExtrudedSeg, d: number): OffsetCurve {
  if (s.kind === 'line') {
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
    const t: XY = [dx / s.len, dy / s.len];
    return {
      kind: 'line',
      a: [s.a[0] + d * s.n[0], s.a[1] + d * s.n[1]],
      b: [s.b[0] + d * s.n[0], s.b[1] + d * s.n[1]],
      t,
      origLen: s.len,
    };
  }
  const newR = s.radius + s.radSign * d;
  if (!(Number.isFinite(newR) && newR > 1e-6)) {
    brepGeometry(`CAPABILITY: thicken: [OFFSET_FOLDS] extruded arc offset collapses radius (${newR.toFixed(6)} mm)`);
  }
  const scaleA = newR / s.radius;
  const a: XY = [s.center[0] + (s.a[0] - s.center[0]) * scaleA, s.center[1] + (s.a[1] - s.center[1]) * scaleA];
  const b: XY = [s.center[0] + (s.b[0] - s.center[0]) * scaleA, s.center[1] + (s.b[1] - s.center[1]) * scaleA];
  return { kind: 'arc', a, b, center: s.center, radius: newR, direction: s.direction, origSweep: s.sweep };
}

function joinOffsetPair(prev: OffsetCurve, curr: OffsetCurve, tol: number): XY {
  const vNom: XY = [0.5 * (prev.b[0] + curr.a[0]), 0.5 * (prev.b[1] + curr.a[1])];
  if (hypot2(prev.b, curr.a) <= Math.max(tol * 20, 1e-5)) {
    return vNom;
  }
  if (prev.kind === 'line' && curr.kind === 'line') {
    const hit = intersectLineLine(prev.b, prev.t, curr.a, curr.t);
    if (hit === 'antiparallel') brepGeometry('CAPABILITY: thicken: [OFFSET_FOLDS] extruded wall folds back');
    if (hit === 'parallel') return vNom;
    return hit;
  }
  if (prev.kind === 'line' && curr.kind === 'arc') {
    const hit = intersectLineCircle(prev.b, prev.t, curr.center, curr.radius, vNom);
    if (!hit) brepGeometry('CAPABILITY: thicken: [OFFSET_FOLDS] extruded line-arc offset fails to intersect');
    return hit;
  }
  if (prev.kind === 'arc' && curr.kind === 'line') {
    const hit = intersectLineCircle(curr.a, curr.t, prev.center, prev.radius, vNom);
    if (!hit) brepGeometry('CAPABILITY: thicken: [OFFSET_FOLDS] extruded arc-line offset fails to intersect');
    return hit;
  }
  // Both arcs
  const hit = intersectCircleCircle(
    (prev as Extract<OffsetCurve, { kind: 'arc' }>).center,
    (prev as Extract<OffsetCurve, { kind: 'arc' }>).radius,
    (curr as Extract<OffsetCurve, { kind: 'arc' }>).center,
    (curr as Extract<OffsetCurve, { kind: 'arc' }>).radius,
    vNom,
    tol,
  );
  if (!hit) brepGeometry('CAPABILITY: thicken: [OFFSET_FOLDS] extruded arc-arc offset fails to intersect');
  return hit;
}

function buildOffsetChain(chain: readonly ExtrudedSeg[], d: number, closed: boolean, tol: number): {
  segs: OffsetCurve[];
  pts: XY[];
} {
  const N = chain.length;
  const raw = chain.map(s => offsetOneSeg(s, d));
  const pts: XY[] = closed
    ? Array.from({ length: N }, (_, i) => joinOffsetPair(raw[(i + N - 1) % N], raw[i], tol))
    : [
        raw[0].a,
        ...Array.from({ length: N - 1 }, (_, i) => joinOffsetPair(raw[i], raw[i + 1], tol)),
        raw[N - 1].b,
      ];

  for (let i = 0; i < N; i++) {
    const p0 = pts[i];
    const p1 = pts[closed ? (i + 1) % N : i + 1];
    const r = raw[i];
    if (!Number.isFinite(p0[0]) || !Number.isFinite(p0[1]) || !Number.isFinite(p1[0]) || !Number.isFinite(p1[1])) {
      brepGeometry(`CAPABILITY: thicken: [OFFSET_FOLDS] extruded offset produces non-finite vertex at segment ${i}`);
    }
    if (r.kind === 'line') {
      const proj = (p1[0] - p0[0]) * r.t[0] + (p1[1] - p0[1]) * r.t[1];
      if (proj <= 1e-6 * r.origLen) {
        brepGeometry(`CAPABILITY: thicken: [OFFSET_FOLDS] extruded offset collapses line segment ${i}`);
      }
    } else {
      const sw = directedSweep(r.center, p0, p1, r.direction);
      if (!(sw > 1e-6 && sw < 2 * Math.PI - 1e-6) || Math.abs(sw - r.origSweep) > Math.PI) {
        brepGeometry(`CAPABILITY: thicken: [OFFSET_FOLDS] extruded offset collapses arc segment ${i}`);
      }
    }
  }
  return { segs: raw, pts };
}

function chainToProfileSegments(
  segs: readonly OffsetCurve[],
  pts: readonly XY[],
  closed: boolean,
  reverse: boolean,
): ProfileSegmentInput[] {
  const N = segs.length;
  const out: ProfileSegmentInput[] = [];
  for (let k = 0; k < N; k++) {
    const i = reverse ? N - 1 - k : k;
    const s = segs[i];
    const startIdx = reverse ? (closed ? (i + 1) % N : i + 1) : i;
    const start = pts[startIdx];
    if (s.kind === 'line') {
      out.push({ kind: 'line', start });
    } else {
      const direction = reverse ? (s.direction === 'ccw' ? 'cw' : 'ccw') : s.direction;
      out.push({ kind: 'arc', start, center: s.center, direction });
    }
  }
  return out;
}

function projectPointToExtrude2D(
  p: Point,
  origin: Point,
  e1: Point,
  e2: Point,
  axis: Point,
  planeTol: number,
): XY | null {
  const rel = sub(p, origin);
  if (Math.abs(dot(rel, axis)) > planeTol) return null;
  return [dot(rel, e1), dot(rel, e2)];
}

function sampleOffsetChain2D(segs: readonly OffsetCurve[], pts: readonly XY[]): XY[] {
  const N = segs.length;
  const out: XY[] = [];
  for (let i = 0; i < N; i++) {
    out.push(pts[i]);
    const s = segs[i];
    if (s.kind === 'arc') {
      const ang0 = Math.atan2(pts[i][1] - s.center[1], pts[i][0] - s.center[0]);
      const sw = directedSweep(s.center, pts[i], pts[(i + 1) % N], s.direction);
      const sign = s.direction === 'ccw' ? 1 : -1;
      for (let k = 1; k < 8; k++) {
        const ang = ang0 + sign * (sw * k) / 8;
        out.push([s.center[0] + s.radius * Math.cos(ang), s.center[1] + s.radius * Math.sin(ang)]);
      }
    }
  }
  return out;
}

/**
 * Exact analytic mitered thicken for linear-extrusion sheets (`surface_extrude`) built from
 * lines and circular arcs. Returns `null` if `src` is not a supported extruded line+arc sheet.
 * Throws `CAPABILITY: thicken: [OFFSET_FOLDS] ...` when the requested thickness folds or collapses
 * a segment.
 */
export function tryThickenExtrudedSheetExact(
  src: Brep,
  lo: number,
  hi: number,
  id: string,
  tol: number,
): Brep | null {
  if (!src.faces.length) return null;

  let origin: Point | null = null;
  let axis: Point | null = null;
  let e1: Point | null = null;
  let e2: Point | null = null;
  let extLen = 0;
  let scaleMM = 1;
  const segs: ExtrudedSeg[] = [];

  for (let fi = 0; fi < src.faces.length; fi++) {
    const f = src.faces[fi];
    const s = surfaceOfFace(f, 'thicken');
    if (s.degreeV !== 1 || s.controlPoints[0].length !== 2) return null;
    const dom = surfaceDomain(s);
    const u0 = dom.u[0], u1 = dom.u[1], v0 = dom.v[0], v1 = dom.v[1];

    // Check constant straight ruling along v across u samples.
    const r0 = sub(evaluateSurface(s, u0, v1), evaluateSurface(s, u0, v0));
    const rLen = len(r0);
    if (!(rLen > Math.max(tol * 10, 1e-5))) return null;
    const rAxis = div3(r0, rLen);
    if (!axis) {
      axis = rAxis;
      extLen = rLen;
      origin = evaluateSurface(s, u0, v0);
      const ref: Point = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      e1 = unit(reject3(ref, axis));
      e2 = unitCross(axis, e1);
    } else {
      if (dot(rAxis, axis) < 1 - 1e-7 || Math.abs(rLen - extLen) > Math.max(tol * 20, extLen * 1e-5)) {
        return null;
      }
    }

    const rulerTol = Math.max(tol * 20, extLen * 1e-5);
    for (const frac of [0.25, 0.5, 0.75, 1]) {
      const u = u0 + (u1 - u0) * frac;
      const ri = sub(evaluateSurface(s, u, v1), evaluateSurface(s, u, v0));
      if (len(sub(ri, r0)) > rulerTol) return null;
    }

    const baseCurve = extractSurfaceIsoCurveGeometry(s, { fixedAxis: 'v', parameter: v0, curveId: `${id}_bc${fi}` });
    const [t0, t1] = curveDomain(baseCurve);
    const planeTol = Math.max(tol * 20, extLen * 1e-5, scaleMM * 1e-5);
    const pA = projectPointToExtrude2D(evaluateCurve(baseCurve, t0), origin!, e1!, e2!, axis!, planeTol);
    const pB = projectPointToExtrude2D(evaluateCurve(baseCurve, t1), origin!, e1!, e2!, axis!, planeTol);
    if (!pA || !pB) return null;
    scaleMM = Math.max(scaleMM, Math.abs(pA[0]), Math.abs(pA[1]), Math.abs(pB[0]), Math.abs(pB[1]));

    // Sample midpoint normal in world space and project to 2D.
    const uMid = 0.5 * (u0 + u1), vMid = 0.5 * (v0 + v1);
    let d1;
    try {
      d1 = evaluateSurfaceD1(s, uMid, vMid);
    } catch {
      // Nudge slightly off interior C0 knot if needed.
      try {
        d1 = evaluateSurfaceD1(s, u0 + 0.37 * (u1 - u0), vMid);
      } catch {
        return null;
      }
    }
    const nRaw = cross(d1.du, d1.dv), nl = len(nRaw);
    if (!(nl > 1e-12)) return null;
    const nW = scale(div3(nRaw, nl), f.sense === 'reversed' ? -1 : 1);
    if (Math.abs(dot(nW, axis)) > 1e-5) return null;
    const nx = dot(nW, e1!), ny = dot(nW, e2!), mn = Math.hypot(nx, ny);
    if (mn < 1 - 1e-5) return null;
    const nMid2D: XY = [nx / mn, ny / mn];
    const pMidCheck = projectPointToExtrude2D(evaluateSurface(s, uMid, v0), origin!, e1!, e2!, axis!, planeTol);
    if (!pMidCheck) return null;
    scaleMM = Math.max(scaleMM, Math.abs(pMidCheck[0]), Math.abs(pMidCheck[1]));

    if (baseCurve.degree === 1 && baseCurve.controlPoints.length === 2) {
      const segLen = hypot2(pA, pB);
      if (!(segLen > Math.max(tol * 10, 1e-5))) return null;
      segs.push({ kind: 'line', a: pA, b: pB, n: nMid2D, len: segLen });
    } else if (baseCurve.degree === 2 && baseCurve.controlPoints.length >= 3) {
      // Recognize exact rational circular arc (single span or multi-span <= 90°).
      const qM = projectPointToExtrude2D(evaluateCurve(baseCurve, t0 + 0.37 * (t1 - t0)), origin!, e1!, e2!, axis!, planeTol);
      if (!qM) return null;
      const fit = circumcircleFrom3Points2D(pA, qM, pB);
      if (!fit) return null;
      const radTol = Math.max(tol * 20, fit.radius * 1e-4);
      for (let si = 1; si <= 7; si++) {
        const sp = projectPointToExtrude2D(evaluateCurve(baseCurve, t0 + ((t1 - t0) * si) / 8), origin!, e1!, e2!, axis!, planeTol);
        if (!sp || Math.abs(hypot2(sp, fit.center) - fit.radius) > radTol) return null;
      }
      // Determine direction (ccw vs cw) from midpoint angular position.
      const angA = Math.atan2(pA[1] - fit.center[1], pA[0] - fit.center[0]);
      const angM = Math.atan2(qM[1] - fit.center[1], qM[0] - fit.center[0]);
      const angB = Math.atan2(pB[1] - fit.center[1], pB[0] - fit.center[0]);
      const ccwB = wrapPositiveAngle(angB - angA);
      const ccwM = wrapPositiveAngle(angM - angA);
      const direction: 'ccw' | 'cw' = ccwM < ccwB ? 'ccw' : 'cw';
      const sweep = directedSweep(fit.center, pA, pB, direction);
      if (!(sweep > 1e-5 && sweep < 2 * Math.PI - 1e-5)) return null;

      // Determine whether face outward normal points away from (+1) or toward (-1) circle center.
      const rVec: XY = [pMidCheck[0] - fit.center[0], pMidCheck[1] - fit.center[1]];
      const rLen2 = Math.hypot(rVec[0], rVec[1]);
      if (!(rLen2 > 1e-9)) return null;
      const dotRad = nMid2D[0] * (rVec[0] / rLen2) + nMid2D[1] * (rVec[1] / rLen2);
      if (Math.abs(dotRad) < 0.9) return null;
      const radSign: 1 | -1 = dotRad > 0 ? 1 : -1;

      segs.push({ kind: 'arc', a: pA, b: pB, center: fit.center, radius: fit.radius, direction, sweep, radSign });
    } else {
      return null;
    }
  }

  // Chain segments end-to-end.
  const ptTol = Math.max(tol * 20, 1e-4 * Math.max(1, scaleMM * 0.01));
  const used = new Uint8Array(segs.length);
  const chain: ExtrudedSeg[] = [segs[0]];
  used[0] = 1;
  for (let extended = true; extended;) {
    extended = false;
    const head = chain[0].a;
    const tail = chain[chain.length - 1].b;
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      const s = segs[i];
      if (hypot2(s.a, tail) <= ptTol) chain.push(s);
      else if (hypot2(s.b, tail) <= ptTol) chain.push(reverseSeg(s));
      else if (hypot2(s.b, head) <= ptTol) chain.unshift(s);
      else if (hypot2(s.a, head) <= ptTol) chain.unshift(reverseSeg(s));
      else continue;
      used[i] = 1;
      extended = true;
      break;
    }
  }
  if (chain.length !== segs.length) return null;

  // Verify consistent normal side across all segments of the oriented chain.
  let sideSign = 0;
  for (const s of chain) {
    let segSide: number;
    if (s.kind === 'line') {
      const tx = (s.b[0] - s.a[0]) / s.len, ty = (s.b[1] - s.a[1]) / s.len;
      // Left normal is (-ty, tx).
      segSide = -ty * s.n[0] + tx * s.n[1] > 0 ? 1 : -1;
    } else {
      // Moving CCW around center: left normal points inward (-1). Moving CW: left normal points outward (+1).
      const leftPointsOut = s.direction === 'cw' ? 1 : -1;
      segSide = s.radSign === leftPointsOut ? 1 : -1;
    }
    if (sideSign === 0) sideSign = segSide;
    else if (segSide !== sideSign) return null;
  }

  const N = chain.length;
  const closed = N >= 2 && hypot2(chain[0].a, chain[N - 1].b) <= ptTol;

  const loOff = buildOffsetChain(chain, lo, closed, tol);
  const hiOff = buildOffsetChain(chain, hi, closed, tol);

  let outer: ProfileSegmentInput[];
  let holes: ProfileSegmentInput[][] | undefined;
  if (closed) {
    const areaLo = Math.abs(signedArea2D(sampleOffsetChain2D(loOff.segs, loOff.pts)));
    const areaHi = Math.abs(signedArea2D(sampleOffsetChain2D(hiOff.segs, hiOff.pts)));
    if (Math.abs(areaLo - areaHi) <= 1e-6) return null;
    if (areaHi >= areaLo) {
      outer = chainToProfileSegments(hiOff.segs, hiOff.pts, true, false);
      holes = [chainToProfileSegments(loOff.segs, loOff.pts, true, false)];
    } else {
      outer = chainToProfileSegments(loOff.segs, loOff.pts, true, false);
      holes = [chainToProfileSegments(hiOff.segs, hiOff.pts, true, false)];
    }
  } else {
    const loSegs = chainToProfileSegments(loOff.segs, loOff.pts, false, false);
    const hiSegs = chainToProfileSegments(hiOff.segs, hiOff.pts, false, true);
    outer = [
      ...loSegs,
      { kind: 'line', start: loOff.pts[N] },
      ...hiSegs,
      { kind: 'line', start: hiOff.pts[0] },
    ];
  }

  let raw: Brep;
  try {
    raw = extrudeProfileWithHoles({ id, outer, ...(holes ? { holes } : {}), from: 0, height: extLen });
  } catch {
    return null;
  }

  const transformed = transformBrep(raw, {
    matrix: [
      e1![0], e2![0], axis![0],
      e1![1], e2![1], axis![1],
      e1![2], e2![2], axis![2],
    ],
    offset: origin!,
  });

  const simplified = simplifyAnalyticFaces(transformed, { toleranceMM: Math.max(tol * 10, 1e-5) }).brep;
  const namedFaces = simplified.faces.map((f, i) => (f.name ? f : { ...f, name: `${id}.face${i}` }));
  const solid: Brep = { ...simplified, faces: namedFaces };
  normalizeBrepEdgeNames(solid);

  return checkBrepStrict(solid).valid && brepMassProperties(solid, 1).volume > 1e-9 ? solid : null;
}
