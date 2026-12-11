import { basis, curveDomain, surfaceDomain } from '../core/math.js';
import type { Curve, Point, Surface } from '../types.js';

export interface NurbsSplitCandidate {
  readonly parameter: number;
  readonly leftPoles: number;
  readonly rightPoles: number;
}

type Homogeneous = [number, number, number, number];

function findSpanLocal(knots: readonly number[], degree: number, count: number, t: number): number {
  const right = knots[count];
  if (t >= right) return count - 1;
  let lo = degree;
  let hi = count;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (knots[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

function knotBoundsAt(knots: readonly number[], t: number): { readonly first: number; readonly last: number; readonly multiplicity: number } {
  let first = -1;
  let last = -1;
  for (let i = 0; i < knots.length; i++) {
    if (knots[i] === t) {
      if (first < 0) first = i;
      last = i;
    }
  }
  return { first, last, multiplicity: first < 0 ? 0 : last - first + 1 };
}

/**
 * List distinct interior knot split candidates ordered by best pole balance (`max(leftPoles, rightPoles)` ascending).
 * Returns an empty list if `count <= degree + 1` (single Bezier span whose pole count cannot decrease under knot insertion).
 */
export function rankSplitCandidates(knots: readonly number[], degree: number, count: number): NurbsSplitCandidate[] {
  if (count <= degree + 1) return [];
  const left = knots[degree];
  const right = knots[count];
  const distinct: NurbsSplitCandidate[] = [];
  let i = degree + 1;
  while (i < count) {
    const value = knots[i];
    let last = i;
    while (last + 1 < count && knots[last + 1] === value) last++;
    if (value > left && value < right) {
      const leftPoles = i;
      const rightPoles = knots.length - 1 - last;
      if (leftPoles < count && rightPoles < count) {
        distinct.push({ parameter: value, leftPoles, rightPoles });
      }
    }
    i = last + 1;
  }
  distinct.sort((a, b) => {
    const worstA = Math.max(a.leftPoles, a.rightPoles);
    const worstB = Math.max(b.leftPoles, b.rightPoles);
    if (worstA !== worstB) return worstA - worstB;
    return Math.abs(a.leftPoles - a.rightPoles) - Math.abs(b.leftPoles - b.rightPoles);
  });
  return distinct;
}

/** Pick the balanced interior knot that strictly reduces both sides' control-point counts. */
export function chooseSplitParameter(knots: readonly number[], degree: number, count: number): NurbsSplitCandidate | null {
  return rankSplitCandidates(knots, degree, count)[0] ?? null;
}

function clonePoint(p: Point): Point {
  return [p[0], p[1], p[2]];
}

function splitHomogeneousSequence(
  knotsInput: readonly number[],
  degree: number,
  t: number,
  strips: readonly Homogeneous[][],
  rational: boolean,
): {
  readonly leftKnots: number[];
  readonly rightKnots: number[];
  readonly leftStrips: Homogeneous[][];
  readonly rightStrips: Homogeneous[][];
} {
  const U = [...knotsInput];
  let currentStrips = strips.map(strip => strip.map((h): Homogeneous => [h[0], h[1], h[2], h[3]]));
  const { multiplicity } = knotBoundsAt(U, t);
  let { last } = knotBoundsAt(U, t);
  const insertions = degree - multiplicity;
  if (insertions > 0) {
    for (let step = 0; step < insertions; step++) {
      const n = currentStrips[0].length;
      const span = findSpanLocal(U, degree, n, t);
      const { multiplicity: curMult } = knotBoundsAt(U, t);
      const nextStrips: Homogeneous[][] = currentStrips.map(strip => {
        const next: Homogeneous[] = new Array(n + 1);
        for (let i = 0; i <= span - degree; i++) {
          const p = strip[i];
          next[i] = [p[0], p[1], p[2], p[3]];
        }
        for (let i = span - degree + 1; i <= span - curMult; i++) {
          const den = U[i + degree] - U[i];
          const alpha = den === 0 ? 0 : (t - U[i]) / den;
          const beta = 1 - alpha;
          const prev = strip[i - 1];
          const curr = strip[i];
          next[i] = [
            beta * prev[0] + alpha * curr[0],
            beta * prev[1] + alpha * curr[1],
            beta * prev[2] + alpha * curr[2],
            rational ? beta * prev[3] + alpha * curr[3] : 1,
          ];
        }
        for (let i = span - curMult + 1; i <= n; i++) {
          const p = strip[i - 1];
          next[i] = [p[0], p[1], p[2], p[3]];
        }
        return next;
      });
      U.splice(span + 1, 0, t);
      currentStrips = nextStrips;
    }
    last = knotBoundsAt(U, t).last;
  }
  const splitPole = last - degree;
  const leftKnots = [...U.slice(0, last + 1), t];
  const rightKnots = [t, ...U.slice(last - degree + 1)];
  const leftStrips = currentStrips.map(strip => strip.slice(0, splitPole + 1));
  const rightStrips = currentStrips.map(strip => strip.slice(splitPole));
  return { leftKnots, rightKnots, leftStrips, rightStrips };
}

function projectStrip(strip: readonly Homogeneous[], rational: boolean): { readonly controlPoints: Point[]; readonly weights: number[] } {
  const controlPoints: Point[] = new Array(strip.length);
  const weights: number[] = new Array(strip.length);
  for (let i = 0; i < strip.length; i++) {
    const h = strip[i];
    if (!rational) {
      controlPoints[i] = [h[0], h[1], h[2]];
      weights[i] = 1;
    } else {
      const w = h[3];
      controlPoints[i] = [h[0] / w, h[1] / w, h[2] / w];
      weights[i] = w;
    }
  }
  return { controlPoints, weights };
}

/** Exact homogeneous knot-insertion split of a NURBS curve of arbitrary degree `1..9`. */
export function splitCurveAtParameterExact(
  curve: Curve,
  parameter: number,
  leftId = `${curve.id}_l`,
  rightId = `${curve.id}_r`,
): readonly [Curve, Curve] {
  const [left, right] = curveDomain(curve);
  if (!(Number.isFinite(parameter) && parameter > left && parameter < right)) {
    throw new RangeError(`Cannot split curve ${curve.id} at parameter ${parameter} outside (${left}, ${right})`);
  }
  const rational = curve.weights.some(w => w !== 1);
  const hStrip: Homogeneous[] = curve.controlPoints.map((p, i) => {
    const w = rational ? curve.weights[i] : 1;
    return [p[0] * w, p[1] * w, p[2] * w, w];
  });
  const { leftKnots, rightKnots, leftStrips, rightStrips } = splitHomogeneousSequence(
    curve.knots,
    curve.degree,
    parameter,
    [hStrip],
    rational,
  );
  const leftProj = projectStrip(leftStrips[0], rational);
  const rightProj = projectStrip(rightStrips[0], rational);
  return [
    { kind: 'curve', id: leftId, degree: curve.degree, knots: leftKnots, controlPoints: leftProj.controlPoints, weights: leftProj.weights },
    { kind: 'curve', id: rightId, degree: curve.degree, knots: rightKnots, controlPoints: rightProj.controlPoints, weights: rightProj.weights },
  ];
}

/** Exact sub-curve trimmed to closed subinterval `[t0, t1]` within `curve`'s domain via knot insertion. */
export function trimCurveDomainExact(curve: Curve, t0: number, t1: number, id = curve.id): Curve {
  const [left, right] = curveDomain(curve);
  let cur: Curve = {
    kind: 'curve',
    id,
    degree: curve.degree,
    knots: [...curve.knots],
    controlPoints: curve.controlPoints.map(clonePoint),
    weights: [...curve.weights],
  };
  const eps = 1e-13 * (right - left);
  if (t0 > left + eps) cur = splitCurveAtParameterExact(cur, Math.min(t0, right - eps), id, id)[1];
  const [, curRight] = curveDomain(cur);
  if (t1 < curRight - eps) {
    const [curLeft] = curveDomain(cur);
    cur = splitCurveAtParameterExact(cur, Math.max(t1, curLeft + eps), id, id)[0];
  }
  return cur;
}

/** Exact homogeneous knot-insertion split of a NURBS surface along `'u'` or `'v'` of arbitrary degree `1..9`. */
export function splitSurfaceAtParameterExact(
  surface: Surface,
  axis: 'u' | 'v',
  parameter: number,
  leftId = `${surface.id}_l`,
  rightId = `${surface.id}_r`,
): readonly [Surface, Surface] {
  const dom = surfaceDomain(surface);
  const [left, right] = axis === 'u' ? dom.u : dom.v;
  if (!(Number.isFinite(parameter) && parameter > left && parameter < right)) {
    throw new RangeError(`Cannot split surface ${surface.id} along ${axis} at ${parameter} outside (${left}, ${right})`);
  }
  const rational = surface.weights.some(row => row.some(w => w !== 1));
  const nu = surface.controlPoints.length;
  const nv = surface.controlPoints[0].length;
  if (axis === 'u') {
    const strips: Homogeneous[][] = [];
    for (let j = 0; j < nv; j++) {
      const col: Homogeneous[] = new Array(nu);
      for (let i = 0; i < nu; i++) {
        const p = surface.controlPoints[i][j];
        const w = rational ? surface.weights[i][j] : 1;
        col[i] = [p[0] * w, p[1] * w, p[2] * w, w];
      }
      strips.push(col);
    }
    const { leftKnots, rightKnots, leftStrips, rightStrips } = splitHomogeneousSequence(
      surface.knotsU,
      surface.degreeU,
      parameter,
      strips,
      rational,
    );
    const build = (cols: Homogeneous[][], knotsU: number[], id: string): Surface => {
      const rows = cols[0].length;
      const controlPoints: Point[][] = Array.from({ length: rows }, () => new Array<Point>(nv));
      const weights: number[][] = Array.from({ length: rows }, () => new Array<number>(nv));
      for (let j = 0; j < nv; j++) {
        const proj = projectStrip(cols[j], rational);
        for (let i = 0; i < rows; i++) {
          controlPoints[i][j] = proj.controlPoints[i];
          weights[i][j] = proj.weights[i];
        }
      }
      return {
        kind: 'surface',
        id,
        degreeU: surface.degreeU,
        degreeV: surface.degreeV,
        knotsU,
        knotsV: [...surface.knotsV],
        controlPoints,
        weights,
      };
    };
    return [build(leftStrips, leftKnots, leftId), build(rightStrips, rightKnots, rightId)];
  }
  const strips: Homogeneous[][] = [];
  for (let i = 0; i < nu; i++) {
    const row: Homogeneous[] = new Array(nv);
    for (let j = 0; j < nv; j++) {
      const p = surface.controlPoints[i][j];
      const w = rational ? surface.weights[i][j] : 1;
      row[j] = [p[0] * w, p[1] * w, p[2] * w, w];
    }
    strips.push(row);
  }
  const { leftKnots, rightKnots, leftStrips, rightStrips } = splitHomogeneousSequence(
    surface.knotsV,
    surface.degreeV,
    parameter,
    strips,
    rational,
  );
  const build = (rows: Homogeneous[][], knotsV: number[], id: string): Surface => {
    const controlPoints: Point[][] = new Array(nu);
    const weights: number[][] = new Array(nu);
    for (let i = 0; i < nu; i++) {
      const proj = projectStrip(rows[i], rational);
      controlPoints[i] = proj.controlPoints;
      weights[i] = proj.weights;
    }
    return {
      kind: 'surface',
      id,
      degreeU: surface.degreeU,
      degreeV: surface.degreeV,
      knotsU: [...surface.knotsU],
      knotsV,
      controlPoints,
      weights,
    };
  };
  return [build(leftStrips, leftKnots, leftId), build(rightStrips, rightKnots, rightId)];
}

/** A closed, bi-polar NURBS patch cut into two seam-free halves along its periodic direction. */
export interface ClosedBipolarSplit {
  /** Halves over [u0, um] and [um, u1] of the (possibly transposed) patch whose periodic direction is `u`. */
  readonly halves: readonly [Surface, Surface];
  /** Exact meridians at u0 (≡ u1, the original closing column) and um, each running from `poles[0]` to `poles[1]`. */
  readonly meridians: readonly [Curve, Curve];
  /** Collapsed `v`-start and `v`-end sides. */
  readonly poles: readonly [Point, Point];
  /** The patch was transposed (periodic in `v` originally): its normal Su × Sv is reversed. */
  readonly transposed: boolean;
}

function transposeSurface(s: Surface): Surface {
  const nu = s.controlPoints.length, nv = s.controlPoints[0].length;
  const controlPoints: Point[][] = Array.from({ length: nv }, (_, j) => Array.from({ length: nu }, (_, i) => s.controlPoints[i][j]));
  const weights: number[][] = Array.from({ length: nv }, (_, j) => Array.from({ length: nu }, (_, i) => s.weights[i][j]));
  return { ...s, degreeU: s.degreeV, degreeV: s.degreeU, knotsU: [...s.knotsV], knotsV: [...s.knotsU], controlPoints, weights };
}

/**
 * Split a NURBS patch that closes on itself in one parameter direction and collapses to a point at both ends of the
 * other (an exported ellipsoid, ovoid or spheroid face bounded only by VERTEX_LOOPs) into two seam-free halves by
 * exact knot insertion. Returns null when the patch is not closed and bi-polar within `tolerance`.
 */
export function splitClosedBipolarSurface(surface: Surface, tolerance: number, idPrefix: string): ClosedBipolarSplit | null {
  const dist = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const closedAlongU = (s: Surface): boolean => {
    const first = s.controlPoints[0], last = s.controlPoints[s.controlPoints.length - 1];
    const w0 = s.weights[0], w1 = s.weights[s.weights.length - 1];
    return first.every((p, j) => dist(p, last[j]) <= tolerance && Math.abs(w0[j] - w1[j]) <= 1e-9 * Math.max(1, Math.abs(w0[j])));
  };
  const collapsedV = (s: Surface, j: number): Point | null => {
    const p0 = s.controlPoints[0][j];
    return s.controlPoints.every(row => dist(row[j], p0) <= tolerance) ? p0 : null;
  };
  const bipolar = (s: Surface): readonly [Point, Point] | null => {
    if (s.controlPoints.length < 3 || s.controlPoints[0].length < 2 || !closedAlongU(s)) return null;
    const a = collapsedV(s, 0), b = collapsedV(s, s.controlPoints[0].length - 1);
    return a && b && dist(a, b) > tolerance ? [a, b] : null;
  };
  let s = surface, transposed = false, poles = bipolar(s);
  if (!poles) {
    const t = transposeSurface(surface), tp = bipolar(t);
    if (!tp) return null;
    s = t; transposed = true; poles = tp;
  }
  const [u0, u1] = surfaceDomain(s).u;
  const um = 0.5 * (u0 + u1);
  const halves = splitSurfaceAtParameterExact(s, 'u', um, `${idPrefix}_a`, `${idPrefix}_b`);
  const snap = (c: Curve): Curve => {
    const controlPoints = c.controlPoints.map(p => [p[0], p[1], p[2]] as Point);
    controlPoints[0] = [poles![0][0], poles![0][1], poles![0][2]];
    controlPoints[controlPoints.length - 1] = [poles![1][0], poles![1][1], poles![1][2]];
    return { ...c, controlPoints };
  };
  const m0 = snap(surfaceIsoCurveExact(s, 'u', u0, `${idPrefix}_m0`));
  const mM = snap(surfaceIsoCurveExact(s, 'u', um, `${idPrefix}_m1`));
  return { halves, meridians: [m0, mM], poles, transposed };
}

/** Exact isoparametric NURBS curve on `surface` at fixed `axis === 'u'` or `'v'` value `parameter`. */
export function surfaceIsoCurveExact(surface: Surface, axis: 'u' | 'v', parameter: number, id: string): Curve {
  const nu = surface.controlPoints.length;
  const nv = surface.controlPoints[0].length;
  const rational = surface.weights.some(row => row.some(w => w !== 1));
  if (axis === 'u') {
    const { start, values } = basis(surface.knotsU, surface.degreeU, nu, parameter);
    const controlPoints: Point[] = new Array(nv);
    const weights: number[] = new Array(nv);
    for (let j = 0; j < nv; j++) {
      let hx = 0, hy = 0, hz = 0, hw = 0;
      for (let k = 0; k < values.length; k++) {
        const b = values[k];
        if (b === 0) continue;
        const w = rational ? surface.weights[start + k][j] : 1;
        const p = surface.controlPoints[start + k][j];
        const f = b * w;
        hx += f * p[0];
        hy += f * p[1];
        hz += f * p[2];
        hw += f;
      }
      if (!rational) {
        controlPoints[j] = [hx, hy, hz];
        weights[j] = 1;
      } else {
        controlPoints[j] = [hx / hw, hy / hw, hz / hw];
        weights[j] = hw;
      }
    }
    return { kind: 'curve', id, degree: surface.degreeV, knots: [...surface.knotsV], controlPoints, weights };
  }
  const { start, values } = basis(surface.knotsV, surface.degreeV, nv, parameter);
  const controlPoints: Point[] = new Array(nu);
  const weights: number[] = new Array(nu);
  for (let i = 0; i < nu; i++) {
    let hx = 0, hy = 0, hz = 0, hw = 0;
    for (let k = 0; k < values.length; k++) {
      const b = values[k];
      if (b === 0) continue;
      const w = rational ? surface.weights[i][start + k] : 1;
      const p = surface.controlPoints[i][start + k];
      const f = b * w;
      hx += f * p[0];
      hy += f * p[1];
      hz += f * p[2];
      hw += f;
    }
    if (!rational) {
      controlPoints[i] = [hx, hy, hz];
      weights[i] = 1;
    } else {
      controlPoints[i] = [hx / hw, hy / hw, hz / hw];
      weights[i] = hw;
    }
  }
  return { kind: 'curve', id, degree: surface.degreeU, knots: [...surface.knotsU], controlPoints, weights };
}
