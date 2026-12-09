// Surface Sweep (layer 3 feature):
// Sweeps an open or closed 3D profile curve chain along an open or closed 3D path curve chain
// into a strict zero-thickness sheet B-rep using Wang et al. double-reflection Rotation-Minimizing
// Frames (Bishop parallel transport) or constant-orientation Parallel translation, with optional
// linear twist (-720°..+720°) and linear end scale (0.05..20×).
import { KernelError } from '../core/barocss-error.js';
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

function buildPathSampler(curves: readonly Curve[], tol: number): PathSampler {
  if (!curves.length) throw new SurfaceSweepError('INPUT', 'path has no curves');
  const samplesPerCurve = 48;
  const pts: Point[] = [];
  const cumLen: number[] = [0];
  let total = 0;

  for (let ci = 0; ci < curves.length; ci++) {
    const c = curves[ci];
    const [t0, t1] = curveDomain(c);
    const startIdx = ci === 0 ? 0 : 1;
    if (ci > 0) {
      const prevEnd = pts[pts.length - 1];
      const nextStart = evaluateCurve(c, t0);
      if (len(sub(prevEnd, nextStart)) > Math.max(tol * 20, 1e-3)) {
        throw new SurfaceSweepError('GEOMETRY', `path curves are disconnected between segment ${ci - 1} and ${ci}`);
      }
    }
    for (let k = startIdx; k <= samplesPerCurve; k++) {
      const u = t0 + ((t1 - t0) * k) / samplesPerCurve;
      const p = evaluateCurve(c, u);
      if (pts.length > 0) {
        total += len(sub(p, pts[pts.length - 1]));
        cumLen.push(total);
      }
      pts.push(p);
    }
  }
  if (!(total > tol * 10)) {
    throw new SurfaceSweepError('GEOMETRY', 'path has zero arc length');
  }
  const closed = len(sub(pts[0], pts[pts.length - 1])) <= Math.max(tol * 20, 1e-3);

  const evalAt = (sNorm: number): Point => {
    const clamped = closed
      ? ((sNorm % 1) + 1) % 1
      : Math.max(0, Math.min(1, sNorm));
    const target = clamped * total;
    let lo = 0, hi = cumLen.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= target) lo = mid;
      else hi = mid;
    }
    const segLen = cumLen[hi] - cumLen[lo];
    const f = segLen > 1e-12 ? (target - cumLen[lo]) / segLen : 0;
    return add(scale(pts[lo], 1 - f), scale(pts[hi], f));
  };

  const tangentAt = (sNorm: number, window = 1e-3): Point => {
    const h = window;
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
  let normal: Point | null = null;
  let bestArea = 0;
  for (const p of samples) {
    const cr = cross(uAxis, sub(p, centroid));
    const a = len(cr);
    if (a > bestArea) {
      bestArea = a;
      normal = normalize(cr);
    }
  }
  if (!normal || bestArea < maxR * 1e-5) {
    // Straight line profile: pick a canonical normal perpendicular to uAxis
    normal = anyPerp(uAxis);
  }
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
  const anchor: Point = distToProfPlane <= Math.max(tol * 50, 0.5) && distToCentroid <= Math.max(inferred.radius * 3, 10)
    ? p0
    : inferred.centroid;

  // Express profile control points in 2D profile plane coordinates (u, v) + out-of-plane offset w
  const profileLocal = options.profile.map(c => ({
    curve: c,
    coords: c.controlPoints.map(pt => {
      const rel = sub(pt, anchor);
      return [
        dot(rel, profFrame.uAxis),
        dot(rel, profFrame.vAxis),
        dot(rel, profFrame.normal),
      ] as [number, number, number];
    }),
  }));

  // Compute (X_i, Y_i, N_i) frames at every station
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
