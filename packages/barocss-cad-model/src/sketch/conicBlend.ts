// 2D Conic Sections (ρ-parameterized rational quadratic Bézier) & G1/G2 Hermite Blend Curves (#2173 Part 4).
//
// - ConicCurve2D: start p0, tangent intersection apex, end p2, shoulder parameter rho ∈ (0, 1)
//   (elliptic rho < 0.5, parabolic rho = 0.5, hyperbolic rho > 0.5) with rational weight w = rho / (1 - rho).
// - G2 BlendCurve2D: exact degree-5 Hermite Bézier matching endpoint positions, unit tangents, AND
//   signed curvatures (k0, k1) to machine precision; G1 mode uses degree-3 Hermite Bézier.
// - Both convert directly to smooth G1 tangent-arc (`points`, `bulges`) outlines for immediate extrusion.
import type { P2 } from './profile';

export interface ConicCurve2D {
  readonly p0: P2;
  /** Intersection of the end tangents (control point P1). */
  readonly apex: P2;
  readonly p2: P2;
  /** Shoulder ratio rho ∈ (0, 1): < 0.5 ellipse, 0.5 parabola, > 0.5 hyperbola. */
  readonly rho: number;
}

export interface Curve2DEval {
  readonly point: P2;
  readonly derivative: P2;
  readonly tangent: P2;
  readonly curvature: number;
}

export interface BlendCurve2DSpec {
  readonly p0: P2;
  /** Outgoing tangent direction at p0 (normalized internally). */
  readonly t0: P2;
  /** Signed curvature at p0 (1/mm; 0 for straight line, ±1/R for circular arc). */
  readonly k0?: number;
  readonly p1: P2;
  /** Arriving tangent direction at p1 (normalized internally). */
  readonly t1: P2;
  /** Signed curvature at p1 (1/mm; 0 for straight line, ±1/R for circular arc). */
  readonly k1?: number;
  readonly continuity: 'g1' | 'g2';
  /** Optional handle speed multiplier at p0 (default 1.0, scaled against chord length). */
  readonly tension0?: number;
  /** Optional handle speed multiplier at p1 (default 1.0, scaled against chord length). */
  readonly tension1?: number;
}

export interface BlendCurve2D {
  readonly continuity: 'g1' | 'g2';
  /** Cubic (4 poles for G1) or quintic (6 poles for G2) Bézier control polygon. */
  readonly controlPoints: readonly P2[];
}

const isFiniteP2 = (p: P2): boolean => Number.isFinite(p[0]) && Number.isFinite(p[1]);
const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: P2, b: P2): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: P2, b: P2): number => a[0] * b[1] - a[1] * b[0];
const unit = (v: P2): P2 => {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 ? [v[0] / l, v[1] / l] : [1, 0];
};

function bulgeLeaving(a: P2, t: P2, b: P2): number {
  const ch = sub(b, a);
  if (!(Math.hypot(ch[0], ch[1]) > 1e-12)) return 0;
  const half = Math.atan2(cross(t, ch), dot(t, ch));
  return Math.abs(half) < 1e-9 ? 0 : Math.tan(half / 2);
}

function biarcSpan(p1: P2, t1: P2, p2: P2, t2: P2): [P2, number, number] | null {
  const v = sub(p2, p1);
  const t: P2 = [t1[0] + t2[0], t1[1] + t2[1]];
  const vt = dot(v, t), vv = dot(v, v), c = 1 - dot(t1, t2);
  if (!(vv > 1e-18)) return null;
  const S = Math.sqrt(Math.max(0, vt * vt + 2 * c * vv));
  const d = vt >= 0
    ? (vt + S > 1e-12 ? vv / (vt + S) : NaN)
    : c > 1e-12
      ? (S - vt) / (2 * c)
      : Math.abs(dot(v, t2)) > 1e-12
        ? vv / (4 * dot(v, t2))
        : NaN;
  if (!(d > 0) || !Number.isFinite(d)) return null;
  const q1: P2 = [p1[0] + d * t1[0], p1[1] + d * t1[1]];
  const q2: P2 = [p2[0] - d * t2[0], p2[1] - d * t2[1]];
  const joint: P2 = [(q1[0] + q2[0]) * 0.5, (q1[1] + q2[1]) * 0.5];
  const tm = unit(sub(q2, q1));
  return [joint, bulgeLeaving(p1, t1, joint), bulgeLeaving(joint, tm, p2)];
}

function sampledCurveToBiarcOutline(
  evalAt: (t: number) => Curve2DEval,
  spans: number,
): { readonly points: P2[]; readonly bulges: number[] } {
  const count = Math.max(1, Math.min(64, Math.round(spans)));
  const samples = Array.from({ length: count + 1 }, (_, i) => evalAt(i / count));
  const points: P2[] = [];
  const bulges: number[] = [];
  for (let i = 0; i < count; i++) {
    const a = samples[i], b = samples[i + 1];
    points.push(a.point);
    const ba = biarcSpan(a.point, a.tangent, b.point, b.tangent);
    if (!ba || (Math.abs(ba[1]) < 1e-9 && Math.abs(ba[2]) < 1e-9)) {
      points.push([(a.point[0] + b.point[0]) * 0.5, (a.point[1] + b.point[1]) * 0.5]);
      bulges.push(0, 0);
    } else {
      points.push(ba[0]);
      bulges.push(ba[1], ba[2]);
    }
  }
  points.push(samples[count].point);
  bulges.push(0);
  return { points, bulges };
}

/**
 * Evaluates a ρ-parameterized 2D conic section (exact rational quadratic Bézier) at `t ∈ [0, 1]`,
 * returning point, first derivative, unit tangent, and exact signed curvature.
 */
export function evaluateConic2D(conic: ConicCurve2D, t: number): Curve2DEval {
  if (!Number.isFinite(t)) {
    throw new RangeError(`ConicCurve2D: parameter t must be finite (got ${String(t)})`);
  }
  if (!isFiniteP2(conic.p0) || !isFiniteP2(conic.apex) || !isFiniteP2(conic.p2)) {
    throw new RangeError('ConicCurve2D: p0, apex, and p2 must have finite coordinates.');
  }
  if (!Number.isFinite(conic.rho) || !(conic.rho > 0 && conic.rho < 1)) {
    throw new Error(`ConicCurve2D: rho must lie strictly in (0, 1) (got ${conic.rho})`);
  }
  const u = Math.max(0, Math.min(1, t));
  const m = 1 - u;
  const w = conic.rho / (1 - conic.rho);
  const { p0, apex: p1, p2 } = conic;

  const b0 = m * m, b1 = 2 * u * m * w, b2 = u * u;
  const W = b0 + b1 + b2;
  const Nx = b0 * p0[0] + b1 * p1[0] + b2 * p2[0];
  const Ny = b0 * p0[1] + b1 * p1[1] + b2 * p2[1];
  const px = Nx / W, py = Ny / W;

  const db0 = -2 * m, db1 = 2 * (1 - 2 * u) * w, db2 = 2 * u;
  const dW = db0 + db1 + db2;
  const dNx = db0 * p0[0] + db1 * p1[0] + db2 * p2[0];
  const dNy = db0 * p0[1] + db1 * p1[1] + db2 * p2[1];
  const dx = (dNx * W - Nx * dW) / (W * W);
  const dy = (dNy * W - Ny * dW) / (W * W);

  const ddb0 = 2, ddb1 = -4 * w, ddb2 = 2;
  const ddW = ddb0 + ddb1 + ddb2;
  const ddNx = ddb0 * p0[0] + ddb1 * p1[0] + ddb2 * p2[0];
  const ddNy = ddb0 * p0[1] + ddb1 * p1[1] + ddb2 * p2[1];
  const ddx = (ddNx - 2 * dx * dW - px * ddW) / W;
  const ddy = (ddNy - 2 * dy * dW - py * ddW) / W;

  const speed = Math.hypot(dx, dy);
  const curvature = speed > 1e-12 ? (dx * ddy - dy * ddx) / (speed * speed * speed) : 0;
  return {
    point: [px, py],
    derivative: [dx, dy],
    tangent: speed > 1e-12 ? [dx / speed, dy / speed] : unit(sub(p2, p0)),
    curvature,
  };
}

/** Converts a 2D conic section into a smooth G1 tangent-arc (`points`, `bulges`) outline. */
export function conicToBiarcOutline(
  conic: ConicCurve2D,
  spans = 4,
): { readonly points: P2[]; readonly bulges: number[] } {
  if (!Number.isFinite(spans) || spans < 1) {
    throw new RangeError(`ConicCurve2D: spans must be a finite number >= 1 (got ${String(spans)})`);
  }
  return sampledCurveToBiarcOutline(t => evaluateConic2D(conic, t), spans);
}

/**
 * Builds an exact G1 (cubic) or G2 (quintic) Hermite Bézier blend curve connecting `(p0, t0, k0)`
 * to `(p1, t1, k1)`. In G2 mode, both endpoint tangents AND signed curvatures match analytically.
 */
export function buildBlendCurve2D(spec: BlendCurve2DSpec): BlendCurve2D {
  if (!isFiniteP2(spec.p0) || !isFiniteP2(spec.p1) || !isFiniteP2(spec.t0) || !isFiniteP2(spec.t1)) {
    throw new RangeError('BlendCurve2D: p0, p1, t0, and t1 must have finite coordinates.');
  }
  if (spec.k0 !== undefined && !Number.isFinite(spec.k0)) {
    throw new RangeError(`BlendCurve2D: k0 must be finite (got ${String(spec.k0)})`);
  }
  if (spec.k1 !== undefined && !Number.isFinite(spec.k1)) {
    throw new RangeError(`BlendCurve2D: k1 must be finite (got ${String(spec.k1)})`);
  }
  if (spec.tension0 !== undefined && (!Number.isFinite(spec.tension0) || spec.tension0 <= 0)) {
    throw new RangeError(`BlendCurve2D: tension0 must be a finite positive number (got ${String(spec.tension0)})`);
  }
  if (spec.tension1 !== undefined && (!Number.isFinite(spec.tension1) || spec.tension1 <= 0)) {
    throw new RangeError(`BlendCurve2D: tension1 must be a finite positive number (got ${String(spec.tension1)})`);
  }
  const t0 = unit(spec.t0);
  const t1 = unit(spec.t1);
  const chord = Math.hypot(spec.p1[0] - spec.p0[0], spec.p1[1] - spec.p0[1]);
  if (!Number.isFinite(chord) || !(chord > 1e-9)) {
    throw new Error('BlendCurve2D: endpoints p0 and p1 must be distinct.');
  }
  const ten0 = Math.max(0.1, spec.tension0 ?? 1);
  const ten1 = Math.max(0.1, spec.tension1 ?? 1);

  if (spec.continuity === 'g1') {
    const d0 = (chord / 3) * ten0;
    const d1 = (chord / 3) * ten1;
    return {
      continuity: 'g1',
      controlPoints: [
        [spec.p0[0], spec.p0[1]],
        [spec.p0[0] + d0 * t0[0], spec.p0[1] + d0 * t0[1]],
        [spec.p1[0] - d1 * t1[0], spec.p1[1] - d1 * t1[1]],
        [spec.p1[0], spec.p1[1]],
      ],
    };
  }

  // Exact degree-5 G2 Hermite Bézier:
  // B'(0) = 5(P1 - P0) = s0 * t0,   B''(0) = 20(P2 - 2P1 + P0) = k0 * s0² * n0  => κ(0) = k0
  // B'(1) = 5(P5 - P4) = s1 * t1,   B''(1) = 20(P5 - 2P4 + P3) = k1 * s1² * n1  => κ(1) = k1
  const s0 = chord * ten0;
  const s1 = chord * ten1;
  const k0 = spec.k0 ?? 0;
  const k1 = spec.k1 ?? 0;
  const n0: P2 = [-t0[1], t0[0]];
  const n1: P2 = [-t1[1], t1[0]];

  const p0: P2 = [spec.p0[0], spec.p0[1]];
  const p5: P2 = [spec.p1[0], spec.p1[1]];
  const p1: P2 = [p0[0] + (s0 / 5) * t0[0], p0[1] + (s0 / 5) * t0[1]];
  const p4: P2 = [p5[0] - (s1 / 5) * t1[0], p5[1] - (s1 / 5) * t1[1]];
  const p2: P2 = [
    2 * p1[0] - p0[0] + (k0 * s0 * s0 / 20) * n0[0],
    2 * p1[1] - p0[1] + (k0 * s0 * s0 / 20) * n0[1],
  ];
  const p3: P2 = [
    2 * p4[0] - p5[0] + (k1 * s1 * s1 / 20) * n1[0],
    2 * p4[1] - p5[1] + (k1 * s1 * s1 / 20) * n1[1],
  ];

  return {
    continuity: 'g2',
    controlPoints: [p0, p1, p2, p3, p4, p5],
  };
}

function evalBezier(pts: readonly P2[], t: number): P2 {
  const work = pts.map(p => [p[0], p[1]] as P2);
  for (let r = work.length - 1; r > 0; r--) {
    for (let i = 0; i < r; i++) {
      work[i] = [
        work[i][0] * (1 - t) + work[i + 1][0] * t,
        work[i][1] * (1 - t) + work[i + 1][1] * t,
      ];
    }
  }
  return work[0];
}

/** Evaluates a G1 cubic or G2 quintic `BlendCurve2D` at `t ∈ [0, 1]`, returning point, tangent, and signed curvature. */
export function evaluateBlendCurve2D(blend: BlendCurve2D, t: number): Curve2DEval {
  if (!Number.isFinite(t)) {
    throw new RangeError(`BlendCurve2D: parameter t must be finite (got ${String(t)})`);
  }
  if (blend.controlPoints.length < 2 || blend.controlPoints.some(p => !isFiniteP2(p))) {
    throw new RangeError('BlendCurve2D: controlPoints must contain at least 2 finite points.');
  }
  const u = Math.max(0, Math.min(1, t));
  const pts = blend.controlPoints;
  const deg = pts.length - 1;
  const point = evalBezier(pts, u);
  const d1Pts: P2[] = [];
  for (let i = 0; i < deg; i++) {
    d1Pts.push([deg * (pts[i + 1][0] - pts[i][0]), deg * (pts[i + 1][1] - pts[i][1])]);
  }
  const derivative = evalBezier(d1Pts, u);
  const d2Pts: P2[] = [];
  for (let i = 0; i < deg - 1; i++) {
    d2Pts.push([(deg - 1) * (d1Pts[i + 1][0] - d1Pts[i][0]), (deg - 1) * (d1Pts[i + 1][1] - d1Pts[i][1])]);
  }
  const second = evalBezier(d2Pts, u);
  const speed = Math.hypot(derivative[0], derivative[1]);
  const curvature = speed > 1e-12 ? (derivative[0] * second[1] - derivative[1] * second[0]) / (speed * speed * speed) : 0;
  return {
    point,
    derivative,
    tangent: speed > 1e-12 ? [derivative[0] / speed, derivative[1] / speed] : [1, 0],
    curvature,
  };
}

/** Converts a G1/G2 `BlendCurve2D` into a smooth G1 tangent-arc (`points`, `bulges`) outline. */
export function blendCurveToBiarcOutline(
  blend: BlendCurve2D,
  spans = 6,
): { readonly points: P2[]; readonly bulges: number[] } {
  if (!Number.isFinite(spans) || spans < 1) {
    throw new RangeError(`BlendCurve2D: spans must be a finite number >= 1 (got ${String(spans)})`);
  }
  return sampledCurveToBiarcOutline(t => evaluateBlendCurve2D(blend, t), spans);
}
