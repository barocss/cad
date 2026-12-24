// Surface Sweep (layer 3 feature):
// Sweeps an open or closed 3D profile curve chain along an open or closed 3D path curve chain
// into a strict zero-thickness sheet B-rep using Wang et al. double-reflection Rotation-Minimizing
// Frames (Bishop parallel transport) or constant-orientation Parallel translation, with optional
// linear twist (-720°..+720°) and linear end scale (0.05..20×).
import { KernelError } from '../core/barocss-error.js';
import { curveD1Evaluator } from '../core/derivatives.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub } from '../core/vec3.js';

function normalize(v: Point): Point {
  const l = len(v);
  if (!(l > 1e-12)) throw new SurfaceSweepError('GEOMETRY', 'degenerate zero-length vector in surface sweep');
  return scale(v, 1 / l);
}
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Brep } from '../brep/brep-core.js';
import type { Curve, Point } from '../types.js';
import { loftSurfaceSheet, SurfaceLoftError } from './surface-loft.js';

export type SurfaceSweepOrientation = 'perpendicular' | 'parallel';

export interface SurfaceSweepProfileFrame {
  readonly origin: Point;
  readonly uAxis: Point;
  readonly vAxis: Point;
  readonly normal: Point;
}

export interface SweepSurfaceSheetOptions {
  readonly id?: string;
  /** Connected open chain or closed loop of 3D curves for the cross-section profile. */
  readonly profile: readonly Curve[];
  /** Connected open chain or closed loop of 3D curves for the sweep path (spine). */
  readonly path: readonly Curve[];
  /** Optional explicit plane frame of the profile sketch (derived automatically when omitted). */
  readonly profileFrame?: SurfaceSweepProfileFrame;
  /** 'perpendicular' follows the path with a rotation-minimizing frame; 'parallel' keeps the profile orientation fixed. */
  readonly orientation?: SurfaceSweepOrientation;
  /** Linear twist around the path tangent from 0° at path start to twistAngle° at path end. */
  readonly twistAngle?: number;
  /** Linear scale factor of the profile from 1.0 at path start to endScale at path end. */
  readonly endScale?: number;
  readonly tolerance?: number;
}

export interface SweepSurfaceSheetReport {
  readonly stationCount: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly closedProfile: boolean;
  readonly closedPath: boolean;
  readonly orientation: SurfaceSweepOrientation;
  readonly twistAngle: number;
  readonly endScale: number;
}

export interface SweepSurfaceSheetResult {
  readonly brep: Brep;
  readonly report: SweepSurfaceSheetReport;
}

export class SurfaceSweepError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`surface sweep: ${detail}`, { code: refusal });
    this.name = 'SurfaceSweepError';
  }
}

interface PathSampler {
  readonly closed: boolean;
  readonly totalLength: number;
  evalAt(sNorm: number): Point;
  tangentAt(sNorm: number, window?: number): Point;
}

function safeCurveUnitTangent(
  c: Curve,
  d1Eval: (u: number) => { point: Point; derivative: Point },
  u: number,
  t0: number,
  t1: number,
): Point | null {
  const clamped = Math.max(t0, Math.min(t1, u));
  try {
    const d = d1Eval(clamped).derivative;
    if (len(d) > 1e-12) return normalize(d);
  } catch {
    // Exact interior C0 knot: fall back to symmetric/one-sided offset
  }
  const span = t1 - t0;
  const eps = Math.max(span * 1e-6, 1e-9);
  const uLeft = Math.max(t0, clamped - eps);
  const uRight = Math.min(t1, clamped + eps);
  if (uRight > uLeft) {
    const d = sub(evaluateCurve(c, uRight), evaluateCurve(c, uLeft));
    if (len(d) > 1e-12) return normalize(d);
  }
  return null;
}

function buildPathSampler(curves: readonly Curve[], tol: number): PathSampler {
  if (!curves.length) throw new SurfaceSweepError('INPUT', 'path has no curves');
  const samplesPerCurve = 48;
  const pts: Point[] = [];
  const cumLen: number[] = [0];
  const sampleSeg: number[] = [];
  const sampleU: number[] = [];
  const domains: Array<readonly [number, number]> = [];
  const d1Evals: Array<(u: number) => { point: Point; derivative: Point }> = [];
  const junctionIndices: number[] = [];
  let total = 0;

  for (let ci = 0; ci < curves.length; ci++) {
    const c = curves[ci];
    const dom = curveDomain(c);
    domains.push(dom);
    d1Evals.push(curveD1Evaluator(c));
    const [t0, t1] = dom;
    const startIdx = ci === 0 ? 0 : 1;
    if (ci > 0) {
      const prevEnd = pts[pts.length - 1];
      const nextStart = evaluateCurve(c, t0);
      if (len(sub(prevEnd, nextStart)) > Math.max(tol * 20, 1e-3)) {
        throw new SurfaceSweepError('GEOMETRY', `path curves are disconnected between segment ${ci - 1} and ${ci}`);
      }
      junctionIndices.push(pts.length - 1);
    }
    for (let k = startIdx; k <= samplesPerCurve; k++) {
      const u = t0 + ((t1 - t0) * k) / samplesPerCurve;
      const p = evaluateCurve(c, u);
      if (pts.length > 0) {
        total += len(sub(p, pts[pts.length - 1]));
        cumLen.push(total);
      }
      pts.push(p);
      sampleSeg.push(ci);
      sampleU.push(u);
    }
  }
  if (!(total > tol * 10)) {
    throw new SurfaceSweepError('GEOMETRY', 'path has zero arc length');
  }
  const closed = len(sub(pts[0], pts[pts.length - 1])) <= Math.max(tol * 20, 1e-3);

  // Detect C0 corners (segment junctions with tangent discontinuity > 2 deg, or interior C0 knots)
  // so smooth curves keep exact 0-deg analytic tangents while sharp elbows retain local smoothing (#3684).
  const cornerCosThreshold = Math.cos((2 * Math.PI) / 180);
  const cornerFracs: number[] = [];
  for (let ji = 0; ji < junctionIndices.length; ji++) {
    const prevCi = ji;
    const nextCi = ji + 1;
    const tOut = safeCurveUnitTangent(curves[prevCi], d1Evals[prevCi], domains[prevCi][1], domains[prevCi][0], domains[prevCi][1]);
    const tIn = safeCurveUnitTangent(curves[nextCi], d1Evals[nextCi], domains[nextCi][0], domains[nextCi][0], domains[nextCi][1]);
    if (tOut && tIn && dot(tOut, tIn) < cornerCosThreshold) {
      cornerFracs.push(cumLen[junctionIndices[ji]] / total);
    }
  }
  if (closed) {
    const lastCi = curves.length - 1;
    const tOut = safeCurveUnitTangent(curves[lastCi], d1Evals[lastCi], domains[lastCi][1], domains[lastCi][0], domains[lastCi][1]);
    const tIn = safeCurveUnitTangent(curves[0], d1Evals[0], domains[0][0], domains[0][0], domains[0][1]);
    if (tOut && tIn && dot(tOut, tIn) < cornerCosThreshold) {
      cornerFracs.push(0);
    }
  }
  // Also detect interior C0 knots inside individual curves (e.g. degree-1 polyline NURBS)
  for (let ci = 0; ci < curves.length; ci++) {
    const c = curves[ci];
    const [t0, t1] = domains[ci];
    const span = t1 - t0;
    const eps = Math.max(span * 1e-5, 1e-8);
    let idx = c.degree + 1;
    while (idx < c.controlPoints.length) {
      const uk = c.knots[idx];
      let mult = 1;
      while (idx + mult < c.controlPoints.length && c.knots[idx + mult] === uk) mult++;
      if (mult >= c.degree && uk > t0 + eps && uk < t1 - eps) {
        const tLeft = safeCurveUnitTangent(c, d1Evals[ci], uk - eps, t0, t1);
        const tRight = safeCurveUnitTangent(c, d1Evals[ci], uk + eps, t0, t1);
        if (tLeft && tRight && dot(tLeft, tRight) < cornerCosThreshold) {
          // Approximate arc-length fraction for this interior knot
          const segStartIdx = ci * samplesPerCurve;
          const segEndIdx = segStartIdx + samplesPerCurve;
          const fracInSeg = (uk - t0) / span;
          const approxS = cumLen[segStartIdx] + fracInSeg * (cumLen[segEndIdx] - cumLen[segStartIdx]);
          cornerFracs.push(approxS / total);
        }
      }
      idx += mult;
    }
  }

  const locateOnCurve = (sNorm: number): { ci: number; u: number; lo: number; hi: number; f: number } => {
    const clamped = closed
      ? ((sNorm % 1) + 1) % 1
      : Math.max(0, Math.min(1, sNorm));
    const target = clamped * total;
    let lo = 0;
    let hi = cumLen.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= target) lo = mid;
      else hi = mid;
    }
    const segLen = cumLen[hi] - cumLen[lo];
    const f = segLen > 1e-12 ? (target - cumLen[lo]) / segLen : 0;
    const ci = sampleSeg[hi];
    const uLo = sampleSeg[lo] === ci ? sampleU[lo] : domains[ci][0];
    const uHi = sampleU[hi];
    const u = uLo + (uHi - uLo) * f;
    return { ci, u, lo, hi, f };
  };

  const evalAt = (sNorm: number): Point => {
    const { ci, u } = locateOnCurve(sNorm);
    return evaluateCurve(curves[ci], u);
  };

  const secantTangentAt = (sNorm: number, h: number): Point => {
    let p0: Point;
    let p1: Point;
    if (closed) {
      p0 = evalAt(sNorm - h);
      p1 = evalAt(sNorm + h);
    } else if (sNorm <= h) {
      p0 = evalAt(0);
      p1 = evalAt(Math.min(1, 2 * h));
    } else if (sNorm >= 1 - h) {
      p0 = evalAt(Math.max(0, 1 - 2 * h));
      p1 = evalAt(1);
    } else {
      p0 = evalAt(sNorm - h);
      p1 = evalAt(sNorm + h);
    }
    const d = sub(p1, p0);
    if (!(len(d) > 1e-12)) {
      throw new SurfaceSweepError('GEOMETRY', 'path has a degenerate zero-length tangent');
    }
    return normalize(d);
  };

  const tangentAt = (sNorm: number, cornerWindow = 0): Point => {
    const sWrapped = closed
      ? ((sNorm % 1) + 1) % 1
      : Math.max(0, Math.min(1, sNorm));
    // Apply local corner smoothing ONLY near actual C0 segment junctions / sharp elbows (#3684).
    if (cornerWindow > 0 && cornerFracs.length > 0) {
      let nearCorner = false;
      for (let i = 0; i < cornerFracs.length; i++) {
        const diff = Math.abs(sWrapped - cornerFracs[i]);
        const d = closed ? Math.min(diff, 1 - diff) : diff;
        if (d < cornerWindow) {
          nearCorner = true;
          break;
        }
      }
      if (nearCorner) {
        const effectiveH = closed
          ? cornerWindow
          : Math.min(cornerWindow, sWrapped, 1 - sWrapped);
        if (effectiveH > 1e-4) {
          return secantTangentAt(sWrapped, effectiveH);
        }
      }
    }

    // Smooth curve segment or exact open endpoint: use exact analytic derivative (0-deg error!).
    const { ci, u } = locateOnCurve(sWrapped);
    const analytic = safeCurveUnitTangent(curves[ci], d1Evals[ci], u, domains[ci][0], domains[ci][1]);
    if (analytic) return analytic;
    return secantTangentAt(sWrapped, 1e-3);
  };

  return { closed, totalLength: total, evalAt, tangentAt };
}

function anyPerp(v: Point): Point {
  const ref: Point = Math.abs(v[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  return normalize(cross(v, ref));
}

function inferProfileFrame(profile: readonly Curve[], tol: number): {
  frame: SurfaceSweepProfileFrame;
  centroid: Point;
  radius: number;
  closed: boolean;
} {
  if (!profile.length) throw new SurfaceSweepError('INPUT', 'profile has no curves');
  const samples: Point[] = [];
  for (let ci = 0; ci < profile.length; ci++) {
    const c = profile[ci];
    const [t0, t1] = curveDomain(c);
    const startIdx = ci === 0 ? 0 : 1;
    if (ci > 0) {
      const prevEnd = samples[samples.length - 1];
      const nextStart = evaluateCurve(c, t0);
      if (len(sub(prevEnd, nextStart)) > Math.max(tol * 20, 1e-3)) {
        throw new SurfaceSweepError('GEOMETRY', `profile curves are disconnected between segment ${ci - 1} and ${ci}`);
      }
    }
    for (let k = startIdx; k <= 16; k++) {
      samples.push(evaluateCurve(c, t0 + ((t1 - t0) * k) / 16));
    }
  }
  const closed = len(sub(samples[0], samples[samples.length - 1])) <= Math.max(tol * 20, 1e-3);

  // Centroid
  let cx = 0, cy = 0, cz = 0;
  const n = closed ? Math.max(1, samples.length - 1) : samples.length;
  for (let i = 0; i < n; i++) {
    cx += samples[i][0]; cy += samples[i][1]; cz += samples[i][2];
  }
  const centroid: Point = [cx / n, cy / n, cz / n];

  let maxR = 0;
  let farVec: Point = [1, 0, 0];
  for (const p of samples) {
    const v = sub(p, centroid);
    const r = len(v);
    if (r > maxR) { maxR = r; farVec = v; }
  }
  if (!(maxR > tol * 5)) {
    throw new SurfaceSweepError('GEOMETRY', 'profile has zero extent');
  }
  const uAxis = normalize(farVec);

  // Find a second independent direction in the profile plane
  let bestCr: Point | null = null;
  let bestArea = maxR * 1e-5;
  for (const p of samples) {
    const cr = cross(uAxis, sub(p, centroid));
    const a = len(cr);
    if (a > bestArea) {
      bestArea = a;
      bestCr = cr;
    }
  }
  const normal: Point = bestCr ? normalize(bestCr) : anyPerp(uAxis);
  const vAxis = normalize(cross(normal, uAxis));

  return {
    frame: { origin: centroid, uAxis, vAxis, normal },
    centroid,
    radius: maxR,
    closed,
  };
}

function projectOrthonormal(hintU: Point, hintV: Point, tangent: Point): { x: Point; y: Point } {
  let proj = sub(hintU, scale(tangent, dot(hintU, tangent)));
  if (len(proj) < 1e-5) {
    proj = sub(hintV, scale(tangent, dot(hintV, tangent)));
  }
  const x = len(proj) >= 1e-5 ? normalize(proj) : anyPerp(tangent);
  const y = normalize(cross(tangent, x));
  return { x, y };
}

/**
 * Sweeps an open or closed profile curve chain along an open or closed path curve chain
 * into a strict zero-thickness sheet B-rep.
 */
export function sweepSurfaceSheet(options: SweepSurfaceSheetOptions): SweepSurfaceSheetResult {
  const id = options.id ?? 'surface_sweep';
  const orientation: SurfaceSweepOrientation = options.orientation ?? 'perpendicular';
  if (orientation !== 'perpendicular' && orientation !== 'parallel') {
    throw new SurfaceSweepError('PARAMETER', `unsupported orientation "${String(orientation)}"`);
  }
  const twistAngle = options.twistAngle ?? 0;
  if (!Number.isFinite(twistAngle) || Math.abs(twistAngle) > 720 + 1e-6) {
    throw new SurfaceSweepError('PARAMETER', `twistAngle must be within [-720°, 720°] (got ${twistAngle}°)`);
  }
  const endScale = options.endScale ?? 1;
  if (!Number.isFinite(endScale) || endScale < 0.05 - 1e-9 || endScale > 20 + 1e-9) {
    throw new SurfaceSweepError('PARAMETER', `endScale must be within [0.05, 20] (got ${endScale})`);
  }

  const allPts = [
    ...options.profile.flatMap(c => c.controlPoints),
    ...options.path.flatMap(c => c.controlPoints),
  ];
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));

  const pathSampler = buildPathSampler(options.path, tol);
  if (pathSampler.closed && Math.abs(endScale - 1) > 1e-6) {
    throw new SurfaceSweepError(
      'PARAMETER',
      `closed sweep path requires endScale = 1 (got ${endScale}) so start and end sections join without a step`,
    );
  }
  if (pathSampler.closed) {
    const nearest360 = Math.round(twistAngle / 360) * 360;
    if (Math.abs(twistAngle - nearest360) > 1e-6) {
      throw new SurfaceSweepError(
        'PARAMETER',
        `closed sweep path requires twistAngle to be a multiple of 360° (got ${twistAngle}°) so start and end sections join without reverse-twist pinching`,
      );
    }
  }
  const inferred = inferProfileFrame(options.profile, tol);
  const profFrame: SurfaceSweepProfileFrame = options.profileFrame
    ? {
        origin: options.profileFrame.origin,
        uAxis: normalize(options.profileFrame.uAxis),
        vAxis: normalize(options.profileFrame.vAxis),
        normal: normalize(options.profileFrame.normal),
      }
    : inferred.frame;

  // Estimate path turning angle to pick an accurate, compact station count
  const probeN = 32;
  let totalTurn = 0;
  let prevT = pathSampler.tangentAt(0);
  for (let i = 1; i <= probeN; i++) {
    const curT = pathSampler.tangentAt(i / probeN);
    const cosA = Math.max(-1, Math.min(1, dot(prevT, curT)));
    totalTurn += Math.acos(cosA);
    prevT = curT;
  }

  const rawStations = Math.max(
    pathSampler.closed ? 12 : 7,
    Math.ceil(totalTurn / (Math.PI / 10)) + Math.ceil(Math.abs(twistAngle) / 30) + 5,
  );
  const stationCount = Math.min(25, rawStations);

  // Sample path positions & curvature-bounded tangents:
  // On smooth arcs/lines, a symmetric window gives the exact tangent; at sharp polyline elbows,
  // blending the tangent over ~1.2× profile radius prevents cross-section planes from intersecting
  // on the inside of the bend (eliminating surface normal fold-over so Thicken stays watertight).
  const positions: Point[] = [];
  const tangents: Point[] = [];
  const tanWindow = Math.min(
    0.2,
    Math.max(0.5 / stationCount, (inferred.radius * 1.2) / Math.max(pathSampler.totalLength, 1e-6)),
  );
  for (let i = 0; i < stationCount; i++) {
    const s = pathSampler.closed ? i / stationCount : i / (stationCount - 1);
    positions.push(pathSampler.evalAt(s));
    tangents.push(pathSampler.tangentAt(s, tanWindow));
  }

  // Determine anchor point in the profile plane:
  // If path start lies near the profile plane and near the profile, preserve exact profile offset from P0;
  // otherwise center the profile onto P0 so profiles drawn on any sketch plane sweep cleanly.
  const p0 = positions[0];
  const distToProfPlane = Math.abs(dot(sub(p0, inferred.centroid), profFrame.normal));
  const distToCentroid = len(sub(p0, inferred.centroid));
  const anchoredAtP0 = distToProfPlane <= Math.max(tol * 50, 0.5) && distToCentroid <= Math.max(inferred.radius * 3, 10);
  const anchor: Point = anchoredAtP0 ? p0 : inferred.centroid;

  // Compute (X_i, Y_i, N_i) frames at every station FIRST so profile projection can bind directly
  // to the start frame (preventing mirror flips on -N / -Z paths or uAxis || tangents[0], #3684).
  const frameX: Point[] = [];
  const frameY: Point[] = [];
  const frameN: Point[] = [];

  if (orientation === 'perpendicular') {
    const init = projectOrthonormal(profFrame.uAxis, profFrame.vAxis, tangents[0]);
    frameX.push(init.x);
    frameY.push(init.y);
    frameN.push(tangents[0]);

    // Wang et al. (2008) double-reflection Rotation-Minimizing Frame (RMF)
    for (let i = 0; i < stationCount - 1; i++) {
      const v1 = sub(positions[i + 1], positions[i]);
      const c1 = dot(v1, v1);
      if (c1 < 1e-18) {
        frameX.push(frameX[i]);
        frameY.push(frameY[i]);
        frameN.push(tangents[i + 1]);
        continue;
      }
      const rL = sub(frameX[i], scale(v1, (2 / c1) * dot(v1, frameX[i])));
      const tL = sub(tangents[i], scale(v1, (2 / c1) * dot(v1, tangents[i])));
      const v2 = sub(tangents[i + 1], tL);
      const c2 = dot(v2, v2);
      const rNext = c2 > 1e-18
        ? sub(rL, scale(v2, (2 / c2) * dot(v2, rL)))
        : rL;
      // Re-orthogonalize against tangents[i + 1]
      const xNext = normalize(sub(rNext, scale(tangents[i + 1], dot(rNext, tangents[i + 1]))));
      const yNext = normalize(cross(tangents[i + 1], xNext));
      frameX.push(xNext);
      frameY.push(yNext);
      frameN.push(tangents[i + 1]);
    }

    // Closed 3D path RMF holonomy closure (#3684): compute the closing double-reflection step
    // (stationCount - 1 -> 0) and distribute -Δθ smoothly around the loop so start/end join G1/G2 cleanly.
    if (pathSampler.closed && stationCount >= 3) {
      const last = stationCount - 1;
      const v1 = sub(positions[0], positions[last]);
      const c1 = dot(v1, v1);
      let xClosed: Point;
      if (c1 < 1e-18) {
        xClosed = frameX[last];
      } else {
        const rL = sub(frameX[last], scale(v1, (2 / c1) * dot(v1, frameX[last])));
        const tL = sub(tangents[last], scale(v1, (2 / c1) * dot(v1, tangents[last])));
        const v2 = sub(tangents[0], tL);
        const c2 = dot(v2, v2);
        const rNext = c2 > 1e-18
          ? sub(rL, scale(v2, (2 / c2) * dot(v2, rL)))
          : rL;
        xClosed = normalize(sub(rNext, scale(tangents[0], dot(rNext, tangents[0]))));
      }
      const holonomyRad = Math.atan2(dot(xClosed, frameY[0]), dot(xClosed, frameX[0]));
      if (Math.abs(holonomyRad) > 1e-9) {
        for (let i = 1; i < stationCount; i++) {
          const corr = -holonomyRad * (i / stationCount);
          const cosC = Math.cos(corr);
          const sinC = Math.sin(corr);
          const xi = frameX[i];
          const yi = frameY[i];
          frameX[i] = add(scale(xi, cosC), scale(yi, sinC));
          frameY[i] = add(scale(xi, -sinC), scale(yi, cosC));
        }
      }
    }
  } else {
    // Parallel orientation: keep profile plane orientation fixed across all stations
    const maxNormalComp = tangents.reduce((m, t) => Math.max(m, Math.abs(dot(t, profFrame.normal))), 0);
    if (maxNormalComp < 1e-3) {
      throw new SurfaceSweepError(
        'GEOMETRY',
        'path lies entirely within the profile plane — switch Orientation to Perpendicular to sweep along this path',
      );
    }
    for (let i = 0; i < stationCount; i++) {
      frameX.push(profFrame.uAxis);
      frameY.push(profFrame.vAxis);
      frameN.push(profFrame.normal);
    }
  }

  // Express profile control points in local (u, v, w) coordinates.
  // When perpendicular and either anchored at P0 or aligned with ±normal, project directly onto
  // the exact start orthonormal triad (frameX[0], frameY[0], frameN[0]) so s = 0 matches the input
  // profile to machine precision with ZERO mirror flip on -N / -Z paths (#3684).
  const useExactStartFrame =
    orientation === 'perpendicular'
    && (anchoredAtP0 || Math.abs(dot(profFrame.normal, tangents[0])) > 0.7);
  const projU = useExactStartFrame ? frameX[0] : profFrame.uAxis;
  const projV = useExactStartFrame ? frameY[0] : profFrame.vAxis;
  const projN = useExactStartFrame ? frameN[0] : profFrame.normal;
  const profileLocal = options.profile.map(c => ({
    curve: c,
    coords: c.controlPoints.map(pt => {
      const rel = sub(pt, anchor);
      return [
        dot(rel, projU),
        dot(rel, projV),
        dot(rel, projN),
      ] as [number, number, number];
    }),
  }));

  // Transform profile curves to every station (applying linear twist and linear end scale)
  const twistRadTotal = (twistAngle * Math.PI) / 180;
  const sections: Curve[][] = [];
  for (let i = 0; i < stationCount; i++) {
    const f = pathSampler.closed ? i / stationCount : i / (stationCount - 1);
    const theta = twistRadTotal * f;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const sc = 1 + (endScale - 1) * f;

    const xi = frameX[i];
    const yi = frameY[i];
    const ni = frameN[i];
    const xRot: Point = add(scale(xi, cosT), scale(yi, sinT));
    const yRot: Point = add(scale(xi, -sinT), scale(yi, cosT));
    const origin = positions[i];

    const stationCurves: Curve[] = profileLocal.map((item, ci) => ({
      ...item.curve,
      id: `${id}_st${i}_c${ci}`,
      controlPoints: item.coords.map(([u, v, w]) => {
        const p = add(origin, add(scale(xRot, sc * u), scale(yRot, sc * v)));
        return Math.abs(w) > 1e-12 ? add(p, scale(ni, sc * w)) : p;
      }),
    }));
    sections.push(stationCurves);
  }

  try {
    const loft = loftSurfaceSheet({
      id,
      sections,
      smooth: true,
      closed: pathSampler.closed,
      preserveAlignment: true,
      tolerance: tol,
    });
    return {
      brep: loft.brep,
      report: {
        stationCount,
        faceCount: loft.report.faceCount,
        edgeCount: loft.report.edgeCount,
        closedProfile: inferred.closed,
        closedPath: pathSampler.closed,
        orientation,
        twistAngle,
        endScale,
      },
    };
  } catch (cause) {
    if (cause instanceof SurfaceLoftError) {
      throw new SurfaceSweepError(cause.refusal, cause.message.replace(/^surface loft:\s*/i, ''));
    }
    throw cause;
  }
}
