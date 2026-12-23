// Class-A Curve Fairing (Variational Thin-Beam Energy Minimization),
// Curvature-Comb / Jerk Diagnostics, & Tangent-Preserving G1 Biarc CNC Arc-Spline Approximation.
//
// Reference formulation: Meek & Walton (1992) G1 optimal equal-chord biarcs & variational biharmonic fairing.

export type FairingPoint = readonly [number, number] | readonly [number, number, number];
export type FairingPoint2D = readonly [number, number];
export type FairingPoint3D = readonly [number, number, number];

export interface CurveFairingCombSample {
  readonly index: number;
  readonly arcLength: number;
  readonly point: FairingPoint3D;
  readonly tangent: FairingPoint3D;
  readonly normal: FairingPoint3D;
  /** Unsigned curvature |kappa| in 1/mm. */
  readonly curvature: number;
  /** Orientation-coherent signed curvature in 1/mm (planar XY or 3D tracked osculating plane). */
  readonly signedCurvature2D: number;
  readonly radiusOfCurvature: number;
  /** Curvature derivative d(kappa)/ds in 1/mm^2 (jerk / fairness metric). */
  readonly curvatureDerivative: number;
  readonly combTip: FairingPoint3D;
}

export interface CurveFairingCombResult {
  readonly samples: readonly CurveFairingCombSample[];
  readonly totalArcLength: number;
  readonly maxCurvature: number;
  readonly minRadiusOfCurvature: number;
  /** Elastic bending energy integral int kappa(s)^2 ds. */
  readonly bendingEnergy: number;
  /** Class-A fairness / jerk energy integral int (d kappa / ds)^2 ds. */
  readonly jerkEnergy: number;
  /** Number of curvature sign-reversal inflection points. */
  readonly inflectionCount: number;
}

export interface CurveFairingCombOptions {
  /** Visual comb tooth scale multiplier (default: 10). */
  readonly combScale?: number;
  /** Minimum curvature magnitude to count a genuine inflection sign change (default: 1e-6). */
  readonly inflectionThreshold?: number;
}

function to3D(p: FairingPoint): [number, number, number] {
  return [p[0], p[1], p.length >= 3 ? (p[2] ?? 0) : 0];
}

function sub3(a: FairingPoint3D, b: FairingPoint3D): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot3(a: FairingPoint3D, b: FairingPoint3D): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: FairingPoint3D, b: FairingPoint3D): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm3(v: FairingPoint3D): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function unit3(v: FairingPoint3D, fallback: [number, number, number] = [1, 0, 0]): [number, number, number] {
  const l = norm3(v);
  return l > 1e-15 ? [v[0] / l, v[1] / l, v[2] / l] : fallback;
}

/**
 * Computes discrete Menger curvature comb, arc-length parameterization, bending energy,
 * Class-A jerk energy int (dk/ds)^2 ds, and inflection point count for a 2D or 3D curve.
 */
export function computeCurveCurvatureComb(
  points: readonly FairingPoint[],
  options: CurveFairingCombOptions = {},
): CurveFairingCombResult {
  const n = points.length;
  if (n < 3) {
    throw new Error('computeCurveCurvatureComb requires at least 3 points.');
  }
  const combScale = options.combScale ?? 10;
  const inflThresh = options.inflectionThreshold ?? 1e-6;
  const pts = points.map(to3D);

  const s = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    s[i] = s[i - 1] + norm3(sub3(pts[i], pts[i - 1]));
  }

  const tangents: [number, number, number][] = new Array(n);
  const normals: [number, number, number][] = new Array(n);
  const kappas = new Float64Array(n);
  const signedK2D = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    if (i === 0) {
      tangents[i] = unit3(sub3(pts[1], pts[0]));
    } else if (i === n - 1) {
      tangents[i] = unit3(sub3(pts[n - 1], pts[n - 2]));
    } else {
      tangents[i] = unit3(sub3(pts[i + 1], pts[i - 1]));
    }
  }

  // Determine initial 3D binormal reference orientation:
  // +Z for pure XY curves (exact 2D parity), or dominant osculating binormal for 3D curves (XZ, YZ, tilted, spatial)
  const z0 = pts[0][2];
  let isPureXY = true;
  for (let i = 1; i < n; i++) {
    if (Math.abs(pts[i][2] - z0) > 1e-12) {
      isPureXY = false;
      break;
    }
  }

  let orientedB: [number, number, number] = [0, 0, 1];
  if (!isPureXY) {
    let bestArea2 = 0;
    for (let i = 1; i < n - 1; i++) {
      const a = sub3(pts[i], pts[i - 1]);
      const b = sub3(pts[i + 1], pts[i]);
      const cr = cross3(a, b);
      const area2 = norm3(cr);
      if (area2 > bestArea2) {
        bestArea2 = area2;
        orientedB = unit3(cr, [0, 0, 1]);
        break; // anchor sign to first non-degenerate interior osculating plane
      }
    }
    if (bestArea2 <= 1e-15) {
      for (let i = 1; i < n - 1; i++) {
        const cr = cross3(sub3(pts[i], pts[i - 1]), sub3(pts[i + 1], pts[i]));
        const area2 = norm3(cr);
        if (area2 > bestArea2) {
          bestArea2 = area2;
          orientedB = unit3(cr, [0, 0, 1]);
        }
      }
    }
  }

  for (let i = 1; i < n - 1; i++) {
    const a = sub3(pts[i], pts[i - 1]);
    const b = sub3(pts[i + 1], pts[i]);
    const c = sub3(pts[i + 1], pts[i - 1]);
    const la = norm3(a);
    const lb = norm3(b);
    const lc = norm3(c);
    const cr = cross3(a, b);
    const area2 = norm3(cr);
    const denom = la * lb * lc;
    const k = denom > 1e-18 ? (2 * area2) / denom : 0;
    kappas[i] = k;

    if (area2 > 1e-15 * Math.max(1e-18, la * lb)) {
      const binormal = unit3(cr);
      const align = dot3(binormal, orientedB);
      if (align >= 0) {
        signedK2D[i] = k;
        if (!isPureXY) orientedB = binormal;
      } else {
        signedK2D[i] = -k;
        if (!isPureXY) orientedB = [-binormal[0], -binormal[1], -binormal[2]];
      }
      normals[i] = unit3(cross3(binormal, tangents[i]));
    } else {
      signedK2D[i] = 0;
      const fallbackN = cross3(orientedB, tangents[i]);
      normals[i] = norm3(fallbackN) > 1e-12
        ? unit3(fallbackN)
        : unit3([-tangents[i][1], tangents[i][0], 0], [0, 1, 0]);
    }
  }
  // Extrapolate endpoints from adjacent interior vertices
  kappas[0] = kappas[1];
  signedK2D[0] = signedK2D[1];
  normals[0] = normals[1];
  kappas[n - 1] = kappas[n - 2];
  signedK2D[n - 1] = signedK2D[n - 2];
  normals[n - 1] = normals[n - 2];

  const dkds = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      const ds = Math.max(1e-12, s[1] - s[0]);
      dkds[i] = (signedK2D[1] - signedK2D[0]) / ds;
    } else if (i === n - 1) {
      const ds = Math.max(1e-12, s[n - 1] - s[n - 2]);
      dkds[i] = (signedK2D[n - 1] - signedK2D[n - 2]) / ds;
    } else {
      const ds = Math.max(1e-12, s[i + 1] - s[i - 1]);
      dkds[i] = (signedK2D[i + 1] - signedK2D[i - 1]) / ds;
    }
  }

  let bendingEnergy = 0;
  let jerkEnergy = 0;
  let maxCurvature = 0;
  let inflectionCount = 0;
  let lastSign = 0;

  const samples: CurveFairingCombSample[] = [];
  for (let i = 0; i < n; i++) {
    if (kappas[i] > maxCurvature) maxCurvature = kappas[i];
    if (Math.abs(signedK2D[i]) >= inflThresh) {
      const sgn = signedK2D[i] > 0 ? 1 : -1;
      if (lastSign !== 0 && sgn !== lastSign) inflectionCount++;
      lastSign = sgn;
    }
    if (i > 0) {
      const ds = s[i] - s[i - 1];
      bendingEnergy += 0.5 * (kappas[i - 1] * kappas[i - 1] + kappas[i] * kappas[i]) * ds;
      jerkEnergy += 0.5 * (dkds[i - 1] * dkds[i - 1] + dkds[i] * dkds[i]) * ds;
    }
    const p = pts[i];
    const nm = normals[i];
    const toothLen = combScale * kappas[i];
    samples.push({
      index: i,
      arcLength: s[i],
      point: p,
      tangent: tangents[i],
      normal: nm,
      curvature: kappas[i],
      signedCurvature2D: signedK2D[i],
      radiusOfCurvature: kappas[i] > 1e-12 ? 1 / kappas[i] : Infinity,
      curvatureDerivative: dkds[i],
      combTip: [p[0] - nm[0] * toothLen, p[1] - nm[1] * toothLen, p[2] - nm[2] * toothLen],
    });
  }

  return {
    samples,
    totalArcLength: s[n - 1],
    maxCurvature,
    minRadiusOfCurvature: maxCurvature > 1e-12 ? 1 / maxCurvature : Infinity,
    bendingEnergy,
    jerkEnergy,
    inflectionCount,
  };
}

// ---------------------------------------------------------------------------
// Variational Class-A Curve Fairing (Thin-Beam Biharmonic Energy Minimization)
// ---------------------------------------------------------------------------

export interface CurveFairingOptions {
  /** Number of smoothing iterations (default: 40). */
  readonly iterations?: number;
  /** Relaxation step size in (0, 0.5] (default: 0.25). */
  readonly stepSize?: number;
  /** Maximum allowed pointwise displacement from the original curve in mm (default: Infinity). */
  readonly maxDeviationMM?: number;
  /** Pin start and end vertices G0 (default: true). */
  readonly pinEndpoints?: boolean;
  /** Also pin second and penultimate vertices to preserve G1 end tangents (default: false). */
  readonly pinEndTangents?: boolean;
}

export interface CurveFairingResult {
  readonly points: readonly FairingPoint3D[];
  readonly maxDeviationMM: number;
  readonly rmsDeviationMM: number;
  readonly initialBendingEnergy: number;
  readonly finalBendingEnergy: number;
  readonly initialJerkEnergy: number;
  readonly finalJerkEnergy: number;
  readonly jerkEnergyReductionPercent: number;
}

/**
 * Fairs a 2D or 3D polyline / sampled spline by minimizing discrete thin-beam bending &
 * curvature-jerk energy using clamped fourth-order biharmonic relaxation (non-shrinking).
 */
export function fairCurveEnergyMin(
  points: readonly FairingPoint[],
  options: CurveFairingOptions = {},
): CurveFairingResult {
  const n = points.length;
  if (n < 5) {
    throw new Error('fairCurveEnergyMin requires at least 5 points.');
  }
  const iterations = Math.max(1, Math.floor(options.iterations ?? 40));
  const step = Math.max(0.01, Math.min(0.45, options.stepSize ?? 0.22));
  const maxDev = options.maxDeviationMM ?? Infinity;
  const pinEndpoints = options.pinEndpoints ?? true;
  const pinEndTangents = options.pinEndTangents ?? false;

  const orig = points.map(to3D);
  const cur: [number, number, number][] = orig.map((p) => [p[0], p[1], p[2]]);
  const next: [number, number, number][] = orig.map((p) => [p[0], p[1], p[2]]);

  const initialComb = computeCurveCurvatureComb(orig);

  const startIdx = pinEndTangents ? 2 : pinEndpoints ? 1 : 0;
  const endIdx = pinEndTangents ? n - 3 : pinEndpoints ? n - 2 : n - 1;

  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < n; i++) {
      next[i][0] = cur[i][0];
      next[i][1] = cur[i][1];
      next[i][2] = cur[i][2];
    }

    for (let i = startIdx; i <= endIdx; i++) {
      for (let c = 0; c < 3; c++) {
        let target: number;
        if (i >= 2 && i <= n - 3) {
          // 4th-order cubic-interpolating biharmonic target (preserves circles & cubics without shrinking!):
          // p_i* = (4*(p_{i-1} + p_{i+1}) - (p_{i-2} + p_{i+2})) / 6
          target = (4 * (cur[i - 1][c] + cur[i + 1][c]) - (cur[i - 2][c] + cur[i + 2][c])) / 6;
        } else if (i === 1 && n >= 4) {
          // Boundary 2nd-order smooth blend preserving arc shape
          target = 0.5 * (cur[0][c] + cur[2][c]);
        } else if (i === n - 2 && n >= 4) {
          target = 0.5 * (cur[n - 3][c] + cur[n - 1][c]);
        } else {
          target = cur[i][c];
        }
        next[i][c] = cur[i][c] + step * (target - cur[i][c]);
      }

      if (Number.isFinite(maxDev)) {
        const dx = next[i][0] - orig[i][0];
        const dy = next[i][1] - orig[i][1];
        const dz = next[i][2] - orig[i][2];
        const dist = Math.hypot(dx, dy, dz);
        if (dist > maxDev && dist > 1e-15) {
          const s = maxDev / dist;
          next[i][0] = orig[i][0] + dx * s;
          next[i][1] = orig[i][1] + dy * s;
          next[i][2] = orig[i][2] + dz * s;
        }
      }
    }

    for (let i = 0; i < n; i++) {
      cur[i][0] = next[i][0];
      cur[i][1] = next[i][1];
      cur[i][2] = next[i][2];
    }
  }

  let maxMeasuredDev = 0;
  let sumSqDev = 0;
  for (let i = 0; i < n; i++) {
    const d = norm3(sub3(cur[i], orig[i]));
    if (d > maxMeasuredDev) maxMeasuredDev = d;
    sumSqDev += d * d;
  }
  const rmsDeviationMM = Math.sqrt(sumSqDev / n);
  const finalComb = computeCurveCurvatureComb(cur);
  const jerkRed = initialComb.jerkEnergy > 1e-15
    ? ((initialComb.jerkEnergy - finalComb.jerkEnergy) / initialComb.jerkEnergy) * 100
    : 0;

  return {
    points: cur,
    maxDeviationMM: maxMeasuredDev,
    rmsDeviationMM,
    initialBendingEnergy: initialComb.bendingEnergy,
    finalBendingEnergy: finalComb.bendingEnergy,
    initialJerkEnergy: initialComb.jerkEnergy,
    finalJerkEnergy: finalComb.jerkEnergy,
    jerkEnergyReductionPercent: jerkRed,
  };
}

// ---------------------------------------------------------------------------
// Tangent-Preserving G1 Biarc CNC Arc-Spline Approximation (2D)
// ---------------------------------------------------------------------------

export interface ParametricCurve2DState {
  readonly point: FairingPoint2D;
  /** Non-zero tangent vector (automatically normalized). */
  readonly tangent: FairingPoint2D;
}

export type ParametricCurve2DEvaluator = (t: number) => ParametricCurve2DState;

export interface BiarcSegment2D {
  readonly kind: 'arc' | 'line';
  readonly start: FairingPoint2D;
  readonly end: FairingPoint2D;
  readonly startTangent: FairingPoint2D;
  readonly endTangent: FairingPoint2D;
  readonly center?: FairingPoint2D;
  readonly radius?: number;
  readonly startAngleRad?: number;
  readonly endAngleRad?: number;
  readonly ccw?: boolean;
  readonly arcLength: number;
  readonly gcode: 'G01' | 'G02' | 'G03';
}

export interface BiarcApproximationOptions {
  /** Parameter domain start and end (default: [0, 1]). */
  readonly tStart?: number;
  readonly tEnd?: number;
  /** Maximum allowable chordal deviation in mm (default: 0.05). */
  readonly toleranceMM?: number;
  /** Maximum recursive subdivision depth (default: 8). */
  readonly maxDepth?: number;
  /** Minimum initial spans before adaptive testing (default: 2). */
  readonly initialSpans?: number;
}

export interface BiarcApproximationResult {
  readonly segments: readonly BiarcSegment2D[];
  readonly segmentCount: number;
  readonly arcCount: number;
  readonly lineCount: number;
  readonly totalArcLength: number;
  readonly maxDeviationMM: number;
  /** Peak G1 tangent discontinuity across all interior segment joins in degrees. */
  readonly maxTangentJumpDeg: number;
}

function unit2(v: FairingPoint2D): [number, number] {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-15 ? [v[0] / l, v[1] / l] : [1, 0];
}

function buildSingleArcOrLine(
  p0: FairingPoint2D,
  t0: FairingPoint2D,
  p1: FairingPoint2D,
  t1: FairingPoint2D,
): BiarcSegment2D {
  const vx = p1[0] - p0[0];
  const vy = p1[1] - p0[1];
  const chord = Math.hypot(vx, vy);
  const cross = t0[0] * t1[1] - t0[1] * t1[0];
  const dot = Math.max(-1, Math.min(1, t0[0] * t1[0] + t0[1] * t1[1]));

  // Straight line when tangents are nearly parallel and aligned with chord
  if (Math.abs(cross) < 1e-9 && dot > 0.999999) {
    return {
      kind: 'line',
      start: p0,
      end: p1,
      startTangent: t0,
      endTangent: t1,
      arcLength: chord,
      gcode: 'G01',
    };
  }

  // Exact circle from chord and start tangent: center lies on normal n0 = (-t0y, t0x)
  // Let C = p0 + r_signed * n0. |C - p1|^2 = r_signed^2 => r_signed = |v|^2 / (2 * (v . n0)).
  const n0x = -t0[1];
  const n0y = t0[0];
  const vDotN = vx * n0x + vy * n0y;
  if (Math.abs(vDotN) < 1e-12) {
    return {
      kind: 'line',
      start: p0,
      end: p1,
      startTangent: t0,
      endTangent: t1,
      arcLength: chord,
      gcode: 'G01',
    };
  }

  const rSigned = (chord * chord) / (2 * vDotN);
  const radius = Math.abs(rSigned);
  if (radius > 1e7) {
    return {
      kind: 'line',
      start: p0,
      end: p1,
      startTangent: t0,
      endTangent: t1,
      arcLength: chord,
      gcode: 'G01',
    };
  }

  const cx = p0[0] + rSigned * n0x;
  const cy = p0[1] + rSigned * n0y;
  const ccw = rSigned > 0;
  const a0 = Math.atan2(p0[1] - cy, p0[0] - cx);
  const a1 = Math.atan2(p1[1] - cy, p1[0] - cx);
  let sweep = ccw ? a1 - a0 : a0 - a1;
  while (sweep < 0) sweep += 2 * Math.PI;
  while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;

  return {
    kind: 'arc',
    start: p0,
    end: p1,
    startTangent: t0,
    endTangent: t1,
    center: [cx, cy],
    radius,
    startAngleRad: a0,
    endAngleRad: a1,
    ccw,
    arcLength: radius * sweep,
    gcode: ccw ? 'G03' : 'G02',
  };
}

function buildEqualChordBiarc(
  p0: FairingPoint2D,
  t0: FairingPoint2D,
  p1: FairingPoint2D,
  t1: FairingPoint2D,
): [BiarcSegment2D, BiarcSegment2D] {
  const vx = p1[0] - p0[0];
  const vy = p1[1] - p0[1];
  const v2 = vx * vx + vy * vy;
  const tx = t0[0] + t1[0];
  const ty = t0[1] + t1[1];
  const vDotT = vx * tx + vy * ty;
  const t0DotT1 = Math.max(-1, Math.min(1, t0[0] * t1[0] + t0[1] * t1[1]));

  // Meek-Walton singularity-free equal-chord biarc parameter d:
  const disc = Math.max(0, vDotT * vDotT + 2 * (1 - t0DotT1) * v2);
  const denom = vDotT + Math.sqrt(disc);
  const d = Math.abs(denom) > 1e-15 ? v2 / denom : Math.sqrt(v2) * 0.25;

  const q0: [number, number] = [p0[0] + d * t0[0], p0[1] + d * t0[1]];
  const q1: [number, number] = [p1[0] - d * t1[0], p1[1] - d * t1[1]];
  const join: [number, number] = [0.5 * (q0[0] + q1[0]), 0.5 * (q0[1] + q1[1])];
  const tJoin = unit2([q1[0] - q0[0], q1[1] - q0[1]]);

  return [
    buildSingleArcOrLine(p0, t0, join, tJoin),
    buildSingleArcOrLine(join, tJoin, p1, t1),
  ];
}

function pointToSegmentDistance(p: FairingPoint2D, seg: BiarcSegment2D): number {
  if (
    seg.kind === 'line' ||
    !seg.center ||
    seg.radius === undefined ||
    seg.startAngleRad === undefined ||
    seg.endAngleRad === undefined ||
    seg.ccw === undefined
  ) {
    const dx = seg.end[0] - seg.start[0];
    const dy = seg.end[1] - seg.start[1];
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-18) return Math.hypot(p[0] - seg.start[0], p[1] - seg.start[1]);
    const u = Math.max(0, Math.min(1, ((p[0] - seg.start[0]) * dx + (p[1] - seg.start[1]) * dy) / l2));
    return Math.hypot(p[0] - (seg.start[0] + u * dx), p[1] - (seg.start[1] + u * dy));
  }

  // Verify polar angle of p lies within the finite directed arc sweep [startAngleRad, endAngleRad]
  const ang = Math.atan2(p[1] - seg.center[1], p[0] - seg.center[0]);
  let sweep = seg.ccw ? seg.endAngleRad - seg.startAngleRad : seg.startAngleRad - seg.endAngleRad;
  while (sweep < 0) sweep += 2 * Math.PI;
  while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;

  let rel = seg.ccw ? ang - seg.startAngleRad : seg.startAngleRad - ang;
  while (rel < -1e-12) rel += 2 * Math.PI;
  while (rel > 2 * Math.PI) rel -= 2 * Math.PI;

  if (rel <= sweep + 1e-12) {
    const distToCenter = Math.hypot(p[0] - seg.center[0], p[1] - seg.center[1]);
    return Math.abs(distToCenter - seg.radius);
  }
  return Math.min(
    Math.hypot(p[0] - seg.start[0], p[1] - seg.start[1]),
    Math.hypot(p[0] - seg.end[0], p[1] - seg.end[1]),
  );
}

/**
 * Approximates any smooth 2D parametric curve with a G1 tangent-continuous biarc spline
 * (`G02`/`G03`/`G01` CNC segments) within a specified chordal tolerance `toleranceMM`.
 */
export function approximateCurveWithBiarcs2D(
  evaluate: ParametricCurve2DEvaluator,
  options: BiarcApproximationOptions = {},
): BiarcApproximationResult {
  const tStart = options.tStart ?? 0;
  const tEnd = options.tEnd ?? 1;
  const tol = options.toleranceMM ?? 0.05;
  const maxDepth = Math.max(1, Math.floor(options.maxDepth ?? 8));
  const initialSpans = Math.max(1, Math.floor(options.initialSpans ?? 2));
  if (!(tol > 0) || !(tEnd > tStart)) {
    throw new Error('approximateCurveWithBiarcs2D requires positive toleranceMM and tEnd > tStart.');
  }

  const segments: BiarcSegment2D[] = [];
  let maxDeviationMM = 0;

  const evalUnit = (t: number) => {
    const st = evaluate(t);
    return { point: st.point, tangent: unit2(st.tangent) };
  };

  const subdivide = (t0: number, t1: number, depth: number): void => {
    const s0 = evalUnit(t0);
    const s1 = evalUnit(t1);
    const dotT = s0.tangent[0] * s1.tangent[0] + s0.tangent[1] * s1.tangent[1];

    // Accumulate incremental tangent turning & polyline length to prevent multi-turn modulo-2*pi aliasing
    let totalTurnRad = 0;
    let polyLen = 0;
    let prevSt = s0;
    const turnSteps = 16;
    for (let k = 1; k <= turnSteps; k++) {
      const curSt = k === turnSteps ? s1 : evalUnit(t0 + (k / turnSteps) * (t1 - t0));
      const c = Math.max(-1, Math.min(1, prevSt.tangent[0] * curSt.tangent[0] + prevSt.tangent[1] * curSt.tangent[1]));
      const s = prevSt.tangent[0] * curSt.tangent[1] - prevSt.tangent[1] * curSt.tangent[0];
      totalTurnRad += Math.abs(Math.atan2(s, c));
      polyLen += Math.hypot(curSt.point[0] - prevSt.point[0], curSt.point[1] - prevSt.point[1]);
      prevSt = curSt;
    }

    // Split immediately if turning angle exceeds 85 degrees so biarc stays well-behaved
    if ((dotT < 0.087 || totalTurnRad > (85 * Math.PI) / 180) && depth < maxDepth) {
      const tm = 0.5 * (t0 + t1);
      subdivide(t0, tm, depth + 1);
      subdivide(tm, t1, depth + 1);
      return;
    }

    const [arcA, arcB] = buildEqualChordBiarc(s0.point, s0.tangent, s1.point, s1.tangent);
    const biarcLen = arcA.arcLength + arcB.arcLength;

    let spanErr = Math.max(0, polyLen - biarcLen - tol);
    const checks = 9;
    for (let k = 1; k < checks; k++) {
      const u = k / checks;
      const p = evaluate(t0 + u * (t1 - t0)).point;
      const d = Math.min(pointToSegmentDistance(p, arcA), pointToSegmentDistance(p, arcB));
      if (d > spanErr) spanErr = d;
    }

    if (spanErr > tol && depth < maxDepth) {
      const tm = 0.5 * (t0 + t1);
      subdivide(t0, tm, depth + 1);
      subdivide(tm, t1, depth + 1);
      return;
    }

    if (spanErr > maxDeviationMM) maxDeviationMM = spanErr;
    segments.push(arcA, arcB);
  };

  for (let i = 0; i < initialSpans; i++) {
    const a = tStart + (i / initialSpans) * (tEnd - tStart);
    const b = tStart + ((i + 1) / initialSpans) * (tEnd - tStart);
    subdivide(a, b, 0);
  }

  let arcCount = 0;
  let lineCount = 0;
  let totalArcLength = 0;
  let maxTangentJumpDeg = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.kind === 'arc') arcCount++;
    else lineCount++;
    totalArcLength += seg.arcLength;

    if (i > 0) {
      const prev = segments[i - 1].endTangent;
      const cur = seg.startTangent;
      const dot = prev[0] * cur[0] + prev[1] * cur[1];
      const cross = Math.abs(prev[0] * cur[1] - prev[1] * cur[0]);
      const jumpDeg = (Math.atan2(cross, dot) * 180) / Math.PI;
      if (jumpDeg > maxTangentJumpDeg) maxTangentJumpDeg = jumpDeg;
    }
  }

  return {
    segments,
    segmentCount: segments.length,
    arcCount,
    lineCount,
    totalArcLength,
    maxDeviationMM,
    maxTangentJumpDeg,
  };
}
