// Self-intersecting Sweep path & Loft guide-rail validator (#30698).
// Samples 3D curves/polylines and uses exact 3D segment-segment minimum distance to catch
// figure-8s, knotted loops, and crossing multi-rail loft guides with actionable KernelDiagnostics.
import { BrepError } from './brep-core.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import type { Curve, Point } from '../types.js';
import { clamp } from '../core/vec3.js';

/** Minimum Euclidean distance between 3D segments [p0, p1] and [q0, q1], plus closest midpoint witness. */
function segmentSegmentDist3D(
  p0: Point,
  p1: Point,
  q0: Point,
  q1: Point,
): { readonly dist: number; readonly witness: Point } {
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const vx = q1[0] - q0[0], vy = q1[1] - q0[1], vz = q1[2] - q0[2];
  const wx = p0[0] - q0[0], wy = p0[1] - q0[1], wz = p0[2] - q0[2];
  const a = ux * ux + uy * uy + uz * uz;
  const b = ux * vx + uy * vy + uz * vz;
  const c = vx * vx + vy * vy + vz * vz;
  const d = ux * wx + uy * wy + uz * wz;
  const e = vx * wx + vy * wy + vz * wz;
  const D = a * c - b * b;

  let sN: number, sD = D;
  let tN: number, tD = D;
  const EPS = 1e-12;

  if (D < EPS) {
    sN = 0;
    sD = 1;
    tN = e;
    tD = c;
  } else {
    sN = b * e - c * d;
    tN = a * e - b * d;
    if (sN < 0) {
      sN = 0;
      tN = e;
      tD = c;
    } else if (sN > sD) {
      sN = sD;
      tN = e + b;
      tD = c;
    }
  }

  if (tN < 0) {
    tN = 0;
    if (-d < 0) {
      sN = 0;
    } else if (-d > a) {
      sN = sD;
    } else {
      sN = -d;
      sD = a;
    }
  } else if (tN > tD) {
    tN = tD;
    if (-d + b < 0) {
      sN = 0;
    } else if (-d + b > a) {
      sN = sD;
    } else {
      sN = -d + b;
      sD = a;
    }
  }

  const sc = Math.abs(sN) < EPS ? 0 : sN / sD;
  const tc = Math.abs(tN) < EPS ? 0 : tN / tD;

  const cx = p0[0] + sc * ux;
  const cy = p0[1] + sc * uy;
  const cz = p0[2] + sc * uz;
  const dx = q0[0] + tc * vx;
  const dy = q0[1] + tc * vy;
  const dz = q0[2] + tc * vz;

  return {
    dist: Math.hypot(cx - dx, cy - dy, cz - dz),
    witness: [0.5 * (cx + dx), 0.5 * (cy + dy), 0.5 * (cz + dz)],
  };
}

/** Sample a 3D Bezier control polygon or NURBS curve into N+1 uniform parameter points. */
export function sampleGuideControlPoints(
  controlPoints: readonly (readonly [number, number, number])[],
  samples = 48,
): Point[] {
  const n = controlPoints.length;
  if (n < 2) return [];
  const out: Point[] = [];
  for (let k = 0; k <= samples; k++) {
    const t = k / samples;
    // De Casteljau evaluation for any polynomial Bezier degree >= 1
    const work: [number, number, number][] = controlPoints.map(p => [p[0], p[1], p[2]]);
    for (let r = 1; r < n; r++) {
      for (let i = 0; i < n - r; i++) {
        work[i][0] = (1 - t) * work[i][0] + t * work[i + 1][0];
        work[i][1] = (1 - t) * work[i][1] + t * work[i + 1][1];
        work[i][2] = (1 - t) * work[i][2] + t * work[i + 1][2];
      }
    }
    out.push([work[0][0], work[0][1], work[0][2]]);
  }
  return out;
}

/** Sample a general NURBS `Curve` into N+1 parameter points. */
export function sampleNurbsCurve(curve: Curve, samples = 64): Point[] {
  const [t0, t1] = curveDomain(curve);
  const out: Point[] = [];
  for (let k = 0; k <= samples; k++) {
    out.push(evaluateCurve(curve, t0 + ((t1 - t0) * k) / samples));
  }
  return out;
}

/**
 * Refuse a sampled 3D sweep path or loft guide rail that self-intersects (figure-8, knotted loop,
 * or sharp fold-back touching itself) with a structured `SELF_INTERSECTING_RAIL` `KernelDiagnostic` (#30698).
 */
export function assertNoSelfIntersectingRailPoints(
  pts: readonly Point[],
  label: string,
  closed?: boolean,
): void {
  const segCount = pts.length - 1;
  if (segCount < 3) return;

  const cumArc = new Float64Array(segCount + 1);
  let totalLen = 0;
  for (let i = 0; i < segCount; i++) {
    totalLen += Math.hypot(
      pts[i + 1][0] - pts[i][0],
      pts[i + 1][1] - pts[i][1],
      pts[i + 1][2] - pts[i][2],
    );
    cumArc[i + 1] = totalLen;
  }
  if (!(totalLen > 1e-9)) return;

  const endGap = Math.hypot(
    pts[segCount][0] - pts[0][0],
    pts[segCount][1] - pts[0][1],
    pts[segCount][2] - pts[0][2],
  );
  const isClosed = closed ?? (endGap <= 1e-6 * Math.max(1, totalLen));

  // An open curve strictly monotonic along any coordinate axis cannot self-intersect in 3D.
  if (!isClosed) {
    for (let axis = 0; axis < 3; axis++) {
      let inc = true, dec = true;
      for (let i = 0; i < segCount && (inc || dec); i++) {
        const delta = pts[i + 1][axis] - pts[i][axis];
        if (!(delta > 0)) inc = false;
        if (!(delta < 0)) dec = false;
      }
      if (inc || dec) return;
    }
  }

  const hitTol = clamp(1e-6 * totalLen, 1e-5, 1e-2);
  const minArcSep = 4 * hitTol;

  // Skip immediate neighbors (and wraparound end-to-start pair when closed)
  for (let i = 0; i < segCount; i++) {
    for (let j = i + 2; j < segCount; j++) {
      if (isClosed && i === 0 && j === segCount - 1) continue;
      // Also skip the near-wraparound neighbors on very short closed loops
      if (isClosed && (i === 0 && j === segCount - 2 || i === 1 && j === segCount - 1)) continue;
      // Skip pairs that are still within the local arc-length neighborhood (clustered non-uniform samples)
      if (cumArc[j] - cumArc[i + 1] <= minArcSep) continue;
      if (isClosed && (totalLen - (cumArc[j + 1] - cumArc[i])) <= minArcSep) continue;
      const { dist, witness } = segmentSegmentDist3D(pts[i], pts[i + 1], pts[j], pts[j + 1]);
      if (dist <= hitTol) {
        throw new BrepError(
          'GEOMETRY',
          `${label} self-intersects near (${witness[0].toFixed(3)}, ${witness[1].toFixed(3)}, ${witness[2].toFixed(3)}): split or reshape the rail so it does not cross itself`,
          undefined,
          undefined,
          {
            diagnosticCode: 'SELF_INTERSECTING_RAIL',
            measured: Number(dist.toFixed(6)),
            limit: Number(hitTol.toFixed(6)),
            unit: 'mm',
            location: witness,
            recoveryHint: 'Reshape control points or split the sweep path / loft guide rail into non-crossing segments.',
          },
        );
      }
    }
  }
}

/** Refuse a NURBS sweep path or loft guide curve that crosses itself (#30698). */
export function assertNoSelfIntersectingCurve(curve: Curve, label = 'sweep path'): void {
  const pts = sampleNurbsCurve(curve, 64);
  assertNoSelfIntersectingRailPoints(pts, label);
}

/**
 * Refuse a set of distinct Loft guide rails that cross each other in the interior (`[2%..98%]`),
 * which would invert the lofted skin into a self-intersecting bowtie (#30698).
 */
export function assertNoCrossingGuideRails(
  sampledRails: readonly (readonly Point[])[],
  label = 'loft guide rails',
): void {
  if (sampledRails.length < 2) return;
  for (let rA = 0; rA < sampledRails.length; rA++) {
    const a = sampledRails[rA];
    const segA = a.length - 1;
    if (segA < 2) continue;
    let lenA = 0;
    for (let i = 0; i < segA; i++) {
      lenA += Math.hypot(a[i + 1][0] - a[i][0], a[i + 1][1] - a[i][1], a[i + 1][2] - a[i][2]);
    }
    const trimA = Math.max(1, Math.floor(segA * 0.04));
    for (let rB = rA + 1; rB < sampledRails.length; rB++) {
      const b = sampledRails[rB];
      const segB = b.length - 1;
      if (segB < 2) continue;
      const trimB = Math.max(1, Math.floor(segB * 0.04));
      const hitTol = Math.max(1e-3, 1e-4 * Math.max(1, lenA));
      for (let i = trimA; i < segA - trimA; i++) {
        for (let j = trimB; j < segB - trimB; j++) {
          const { dist, witness } = segmentSegmentDist3D(a[i], a[i + 1], b[j], b[j + 1]);
          if (dist <= hitTol) {
            throw new BrepError(
              'GEOMETRY',
              `${label} #${rA + 1} and #${rB + 1} intersect near (${witness[0].toFixed(3)}, ${witness[1].toFixed(3)}, ${witness[2].toFixed(3)}): guide rails must stay disjoint`,
              undefined,
              undefined,
              {
                diagnosticCode: 'CROSSING_GUIDE_RAILS',
                measured: Number(dist.toFixed(6)),
                limit: Number(hitTol.toFixed(6)),
                unit: 'mm',
                location: witness,
                recoveryHint: 'Keep loft guide rails separated along the entire span so the loft surface does not fold through itself.',
              },
            );
          }
        }
      }
    }
  }
}
