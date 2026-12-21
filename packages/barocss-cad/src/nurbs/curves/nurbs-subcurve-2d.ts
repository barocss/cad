// Layer-1 2D NURBS / B-spline utilities: evaluation, exact derivatives, Gauss-Legendre moments,
// clamped cubic B-spline interpolation, and exact homogeneous Boehm knot insertion / splitting.

export type XY2 = readonly [number, number];

export interface NurbsCurve2 {
  readonly degree: number;
  readonly knots: readonly number[];
  readonly controlPoints: readonly XY2[];
  readonly weights?: readonly number[];
}

// 12-point Gauss-Legendre rule on [-1, 1].
const GL_X = [
  -0.9815606342467192, -0.9041172563704749, -0.7699026741943047, -0.5873179542866175,
  -0.3678314989981802, -0.1252334085114689, 0.1252334085114689, 0.3678314989981802,
  0.5873179542866175, 0.7699026741943047, 0.9041172563704749, 0.9815606342467192,
] as const;
const GL_W = [
  0.0471753363865118, 0.1069393259953184, 0.1600783285433462, 0.2031674267230659,
  0.2334925365383548, 0.2491470458134028, 0.2491470458134028, 0.2334925365383548,
  0.2031674267230659, 0.1600783285433462, 0.1069393259953184, 0.0471753363865118,
] as const;

export function nurbs2Domain(c: Pick<NurbsCurve2, 'degree' | 'knots' | 'controlPoints'>): [number, number] {
  return [c.knots[c.degree], c.knots[c.controlPoints.length]];
}

export function nurbs2Weights(c: Pick<NurbsCurve2, 'controlPoints' | 'weights'>): number[] {
  return c.weights ? c.weights.slice() : c.controlPoints.map(() => 1);
}

export function findSpan(n: number, p: number, u: number, U: readonly number[]): number {
  if (u >= U[n + 1]) return n;
  if (u <= U[p]) return p;
  let lo = p;
  let hi = n + 1;
  let mid = (lo + hi) >>> 1;
  while (u < U[mid] || u >= U[mid + 1]) {
    if (u < U[mid]) hi = mid;
    else lo = mid;
    mid = (lo + hi) >>> 1;
  }
  return mid;
}

export function basisFuns(span: number, u: number, p: number, U: readonly number[]): number[] {
  const N = new Array<number>(p + 1).fill(0);
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[span + 1 - j];
    right[j] = U[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom === 0 ? 0 : N[r] / denom;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  return N;
}

/** Basis functions N_{i,p}(u) and first derivatives dN_{i,p}/du (NURBS Book A2.3). */
export function dersBasisFuns(span: number, u: number, p: number, U: readonly number[]): { N: number[]; dN: number[] } {
  const ndu: number[][] = Array.from({ length: p + 1 }, () => new Array<number>(p + 1).fill(0));
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  ndu[0][0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[span + 1 - j];
    right[j] = U[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j][r] = right[r + 1] + left[j - r];
      const temp = ndu[j][r] === 0 ? 0 : ndu[r][j - 1] / ndu[j][r];
      ndu[r][j] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    ndu[j][j] = saved;
  }
  const N = new Array<number>(p + 1);
  for (let j = 0; j <= p; j++) N[j] = ndu[j][p];
  const dN = new Array<number>(p + 1).fill(0);
  if (p === 0) return { N, dN };
  const pk = p - 1;
  for (let r = 0; r <= p; r++) {
    let val = 0;
    if (r >= 1) {
      const denomLeft = ndu[p][r - 1];
      if (denomLeft !== 0) val += ndu[r - 1][pk] / denomLeft;
    }
    if (r <= pk) {
      const denomRight = ndu[p][r];
      if (denomRight !== 0) val -= ndu[r][pk] / denomRight;
    }
    dN[r] = p * val;
  }
  return { N, dN };
}

/** Evaluate 2D rational or non-rational NURBS curve position at parameter `u`. */
export function evaluateNurbs2(c: NurbsCurve2, u: number): [number, number] {
  const p = c.degree;
  const U = c.knots;
  const P = c.controlPoints;
  const W = c.weights;
  const n = P.length - 1;
  const span = findSpan(n, p, u, U);
  const N = basisFuns(span, u, p, U);
  let wx = 0;
  let wy = 0;
  let wSum = 0;
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const weight = W ? W[idx] : 1;
    const nw = N[j] * weight;
    wx += nw * P[idx][0];
    wy += nw * P[idx][1];
    wSum += nw;
  }
  return [wx / wSum, wy / wSum];
}

/** Evaluate 2D NURBS position and first parameter derivative dC/du at `u`. */
export function evaluateNurbs2D1(c: NurbsCurve2, u: number): { point: [number, number]; derivative: [number, number] } {
  const p = c.degree;
  const U = c.knots;
  const P = c.controlPoints;
  const W = c.weights;
  const n = P.length - 1;
  const span = findSpan(n, p, u, U);
  const { N, dN } = dersBasisFuns(span, u, p, U);
  let wx = 0;
  let wy = 0;
  let wSum = 0;
  let dwx = 0;
  let dwy = 0;
  let dwSum = 0;
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const weight = W ? W[idx] : 1;
    const nw = N[j] * weight;
    const dnw = dN[j] * weight;
    wx += nw * P[idx][0];
    wy += nw * P[idx][1];
    wSum += nw;
    dwx += dnw * P[idx][0];
    dwy += dnw * P[idx][1];
    dwSum += dnw;
  }
  const px = wx / wSum;
  const py = wy / wSum;
  return {
    point: [px, py],
    derivative: [(dwx - px * dwSum) / wSum, (dwy - py * dwSum) / wSum],
  };
}

/** Basis functions N_{i,p}(u) and derivatives up to order `order` (<= 2) (NURBS Book A2.3). */
export function dersBasisFunsOrder(
  span: number,
  u: number,
  p: number,
  order: number,
  U: readonly number[],
): number[][] {
  const maxK = Math.min(order, p);
  const ndu: number[][] = Array.from({ length: p + 1 }, () => new Array<number>(p + 1).fill(0));
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  ndu[0][0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[span + 1 - j];
    right[j] = U[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j][r] = right[r + 1] + left[j - r];
      const temp = ndu[j][r] === 0 ? 0 : ndu[r][j - 1] / ndu[j][r];
      ndu[r][j] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    ndu[j][j] = saved;
  }
  const ders: number[][] = Array.from({ length: order + 1 }, () => new Array<number>(p + 1).fill(0));
  for (let j = 0; j <= p; j++) ders[0][j] = ndu[j][p];
  const a: [number[], number[]] = [new Array<number>(p + 1).fill(0), new Array<number>(p + 1).fill(0)];
  for (let r = 0; r <= p; r++) {
    let s1 = 0, s2 = 1;
    a[0][0] = 1;
    for (let k = 1; k <= maxK; k++) {
      let d = 0;
      const rk = r - k;
      const pk = p - k;
      if (r >= k) {
        const denom = ndu[pk + 1][rk];
        a[s2][0] = denom === 0 ? 0 : a[s1][0] / denom;
        d = a[s2][0] * ndu[rk][pk];
      }
      const j1 = rk >= -1 ? 1 : -rk;
      const j2 = r - 1 <= pk ? k - 1 : p - r;
      for (let j = j1; j <= j2; j++) {
        const denom = ndu[pk + 1][rk + j];
        a[s2][j] = denom === 0 ? 0 : (a[s1][j] - a[s1][j - 1]) / denom;
        d += a[s2][j] * ndu[rk + j][pk];
      }
      if (r <= pk) {
        const denom = ndu[pk + 1][r];
        a[s2][k] = denom === 0 ? 0 : -a[s1][k - 1] / denom;
        d += a[s2][k] * ndu[r][pk];
      }
      ders[k][r] = d;
      const tmp = s1; s1 = s2; s2 = tmp;
    }
  }
  let rFac = p;
  for (let k = 1; k <= maxK; k++) {
    for (let j = 0; j <= p; j++) ders[k][j] *= rFac;
    rFac *= (p - k);
  }
  return ders;
}

/** Evaluate 2D NURBS position and analytic 1st and 2nd parameter derivatives dC/du, d²C/du² at `u`. */
export function evaluateNurbs2D2(c: NurbsCurve2, u: number): {
  point: [number, number];
  d1: [number, number];
  d2: [number, number];
} {
  const p = c.degree;
  const U = c.knots;
  const P = c.controlPoints;
  const W = c.weights;
  const n = P.length - 1;
  const span = findSpan(n, p, u, U);
  const ders = dersBasisFunsOrder(span, u, p, 2, U);
  const N0 = ders[0], N1 = ders[1], N2 = ders[2];
  let ax = 0, ay = 0, w0 = 0;
  let dax = 0, day = 0, w1 = 0;
  let ddax = 0, dday = 0, w2 = 0;
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const weight = W ? W[idx] : 1;
    const px = P[idx][0], py = P[idx][1];
    const b0 = N0[j] * weight;
    const b1 = N1[j] * weight;
    const b2 = N2[j] * weight;
    ax += b0 * px; ay += b0 * py; w0 += b0;
    dax += b1 * px; day += b1 * py; w1 += b1;
    ddax += b2 * px; dday += b2 * py; w2 += b2;
  }
  const cx = ax / w0;
  const cy = ay / w0;
  const d1x = (dax - w1 * cx) / w0;
  const d1y = (day - w1 * cy) / w0;
  const d2x = (ddax - 2 * w1 * d1x - w2 * cx) / w0;
  const d2y = (dday - 2 * w1 * d1y - w2 * cy) / w0;
  return {
    point: [cx, cy],
    d1: [d1x, d1y],
    d2: [d2x, d2y],
  };
}

/** Distinct strictly-increasing knot span endpoints within the active domain. */
export function nurbs2KnotBreaks(c: Pick<NurbsCurve2, 'degree' | 'knots' | 'controlPoints'>): number[] {
  const [t0, t1] = nurbs2Domain(c);
  const out = [t0];
  for (let i = c.degree + 1; i < c.controlPoints.length; i++) {
    const k = c.knots[i];
    if (k > out[out.length - 1] && k < t1) out.push(k);
  }
  if (t1 > out[out.length - 1]) out.push(t1);
  return out;
}

/** Compute Green's theorem integrals `[area, mx, my, mxx, myy, mxy]` and arc length for a 2D NURBS segment. */
export function nurbs2LengthAndMoments(c: NurbsCurve2): {
  length: number;
  area: number;
  mx: number;
  my: number;
  mxx: number;
  myy: number;
  mxy: number;
} {
  const breaks = nurbs2KnotBreaks(c);
  const quadSpan = (a: number, b: number) => {
    const half = 0.5 * (b - a);
    const mid = 0.5 * (a + b);
    let length = 0, area = 0, mx = 0, my = 0, mxx = 0, myy = 0, mxy = 0;
    for (let q = 0; q < GL_X.length; q++) {
      const u = mid + half * GL_X[q];
      const w = GL_W[q] * half;
      const { point: [x, y], derivative: [dx, dy] } = evaluateNurbs2D1(c, u);
      length += Math.hypot(dx, dy) * w;
      area += 0.5 * (x * dy - y * dx) * w;
      mx += 0.5 * x * x * dy * w;
      my += -0.5 * y * y * dx * w;
      mxx += (x * x * x / 3) * dy * w;
      myy += -(y * y * y / 3) * dx * w;
      mxy += 0.5 * x * x * y * dy * w;
    }
    return { length, area, mx, my, mxx, myy, mxy };
  };

  let length = 0;
  let area = 0;
  let mx = 0;
  let my = 0;
  let mxx = 0;
  let myy = 0;
  let mxy = 0;
  const MAX_ADAPT_DEPTH = 6;

  // Adaptive Gauss-Legendre subdivision per knot span (#4287) so rational NURBS curves with sharp speed peaks
  // reach < 1e-10 relative accuracy instead of fixed 12-point 0.35% underestimation.
  const integrate = (a: number, b: number, whole: ReturnType<typeof quadSpan>, depth: number): void => {
    const mid = 0.5 * (a + b);
    const left = quadSpan(a, mid);
    const right = quadSpan(mid, b);
    const lenSum = left.length + right.length;
    const areaSum = left.area + right.area;
    const lenTol = 1e-11 * Math.max(1, Math.abs(lenSum));
    const areaTol = 1e-11 * Math.max(1, Math.abs(areaSum));
    if (
      depth >= MAX_ADAPT_DEPTH
      || (Math.abs(lenSum - whole.length) <= lenTol && Math.abs(areaSum - whole.area) <= areaTol)
    ) {
      length += lenSum;
      area += areaSum;
      mx += left.mx + right.mx;
      my += left.my + right.my;
      mxx += left.mxx + right.mxx;
      myy += left.myy + right.myy;
      mxy += left.mxy + right.mxy;
      return;
    }
    integrate(a, mid, left, depth + 1);
    integrate(mid, b, right, depth + 1);
  };

  for (let s = 0; s + 1 < breaks.length; s++) {
    const a = breaks[s];
    const b = breaks[s + 1];
    if (!(b > a)) continue;
    const whole = quadSpan(a, b);
    // Degree-1 straight spans are exact in a single pass; higher degrees adaptively refine if needed.
    if (c.degree <= 1) {
      length += whole.length;
      area += whole.area;
      mx += whole.mx;
      my += whole.my;
      mxx += whole.mxx;
      myy += whole.myy;
      mxy += whole.mxy;
    } else {
      integrate(a, b, whole, 0);
    }
  }
  return { length, area, mx, my, mxx, myy, mxy };
}

export function normalizeNurbs2Knots(knots: readonly number[]): number[] {
  const lo = knots[0];
  const hi = knots[knots.length - 1];
  const span = hi - lo;
  if (!(span > 0)) return [...knots];
  return knots.map(k => {
    const t = (k - lo) / span;
    if (t <= 1e-15) return 0;
    if (t >= 1 - 1e-15) return 1;
    return t;
  });
}

export function reverseNurbs2(c: NurbsCurve2): {
  degree: number;
  knots: number[];
  controlPoints: [number, number][];
  weights: number[];
} {
  const [a, b] = nurbs2Domain(c);
  const w = nurbs2Weights(c).reverse();
  return {
    degree: c.degree,
    knots: [...c.knots].reverse().map(k => a + b - k),
    controlPoints: [...c.controlPoints].reverse().map(p => [p[0], p[1]]),
    weights: w,
  };
}

export function transformNurbs2(
  c: NurbsCurve2,
  map: (p: XY2) => [number, number],
  flipOrientation = false,
): {
  degree: number;
  knots: number[];
  controlPoints: [number, number][];
  weights: number[];
} {
  const mapped: NurbsCurve2 = {
    degree: c.degree,
    knots: [...c.knots],
    controlPoints: c.controlPoints.map(map),
    weights: nurbs2Weights(c),
  };
  return flipOrientation
    ? reverseNurbs2(mapped)
    : {
        degree: mapped.degree,
        knots: [...mapped.knots],
        controlPoints: mapped.controlPoints.map(p => [p[0], p[1]]),
        weights: [...mapped.weights!],
      };
}

function solveLinear2D(A: number[][], B: [number, number][]): [number, number][] {
  const n = A.length;
  const M = A.map((row, i) => [...row, B[i][0], B[i][1]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) {
      if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    }
    if (Math.abs(M[piv][c]) < 1e-14) throw new RangeError('Singular spline interpolation matrix');
    if (piv !== c) [M[c], M[piv]] = [M[piv], M[c]];
    const diag = M[c][c];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / diag;
      if (f !== 0) {
        for (let k = c; k < n + 2; k++) M[r][k] -= f * M[c][k];
      }
    }
  }
  return M.map((row, i) => [row[n] / row[i], row[n + 1] / row[i]]);
}

/**
 * Clamped cubic B-spline interpolation with prescribed endpoint derivatives `d0, d1` (NURBS Book §9.2.2).
 * Produces `points.length + 2` poles and clamped knots `[0,0,0,0, params[1..M-1], 1,1,1,1]`.
 */
export function interpolateCubicClamped2D(
  points: readonly XY2[],
  params: readonly number[],
  d0: XY2,
  d1: XY2,
): { degree: 3; knots: number[]; controlPoints: [number, number][]; weights: number[] } {
  const M = points.length - 1;
  if (M < 1) throw new RangeError('Cubic B-spline interpolation requires at least 2 points');
  const n = M + 2;
  const knots = [0, 0, 0, 0, ...params.slice(1, M), 1, 1, 1, 1];
  const p0: [number, number] = [points[0][0], points[0][1]];
  const pLast: [number, number] = [points[M][0], points[M][1]];
  const p1: [number, number] = [p0[0] + (knots[4] / 3) * d0[0], p0[1] + (knots[4] / 3) * d0[1]];
  const pPrev: [number, number] = [pLast[0] - ((1 - knots[M + 2]) / 3) * d1[0], pLast[1] - ((1 - knots[M + 2]) / 3) * d1[1]];
  if (M === 1) {
    return { degree: 3, knots, controlPoints: [p0, p1, pPrev, pLast], weights: [1, 1, 1, 1] };
  }
  const inner = M - 1;
  const A: number[][] = Array.from({ length: inner }, () => new Array<number>(inner).fill(0));
  const rhs: [number, number][] = Array.from({ length: inner }, () => [0, 0]);
  for (let k = 1; k < M; k++) {
    const u = params[k];
    const span = findSpan(n, 3, u, knots);
    const N = basisFuns(span, u, 3, knots);
    const r = k - 1;
    let tx = points[k][0];
    let ty = points[k][1];
    for (let j = 0; j <= 3; j++) {
      const idx = span - 3 + j;
      const w = N[j];
      if (!w) continue;
      if (idx === 0) { tx -= w * p0[0]; ty -= w * p0[1]; }
      else if (idx === 1) { tx -= w * p1[0]; ty -= w * p1[1]; }
      else if (idx === n - 1) { tx -= w * pPrev[0]; ty -= w * pPrev[1]; }
      else if (idx === n) { tx -= w * pLast[0]; ty -= w * pLast[1]; }
      else A[r][idx - 2] = w;
    }
    rhs[r] = [tx, ty];
  }
  const mid = solveLinear2D(A, rhs);
  const controlPoints: [number, number][] = [p0, p1, ...mid, pPrev, pLast];
  return {
    degree: 3,
    knots,
    controlPoints,
    weights: controlPoints.map(() => 1),
  };
}

/** Insert a single knot `u` into a clamped 2D rational/non-rational NURBS curve (Boehm A5.1 in homogeneous 2D). */
function insertKnotOnceHomogeneous(
  p: number,
  knots: readonly number[],
  hom: readonly [number, number, number][],
  u: number,
): { knots: number[]; hom: [number, number, number][] } {
  const n = hom.length - 1;
  let k = p;
  for (let i = p; i <= n; i++) {
    if (knots[i] <= u && u < knots[i + 1]) { k = i; break; }
  }
  const newKnots = [...knots.slice(0, k + 1), u, ...knots.slice(k + 1)];
  const newHom: [number, number, number][] = new Array(n + 2);
  for (let i = 0; i <= k - p; i++) newHom[i] = hom[i];
  for (let i = k - p + 1; i <= k; i++) {
    const denom = knots[i + p] - knots[i];
    const alpha = denom > 0 ? (u - knots[i]) / denom : 0;
    const prev = hom[i - 1];
    const curr = hom[i];
    newHom[i] = [
      (1 - alpha) * prev[0] + alpha * curr[0],
      (1 - alpha) * prev[1] + alpha * curr[1],
      (1 - alpha) * prev[2] + alpha * curr[2],
    ];
  }
  for (let i = k + 1; i <= n + 1; i++) newHom[i] = hom[i - 1];
  return { knots: newKnots, hom: newHom };
}

function homToCurve(
  degree: number,
  knots: readonly number[],
  hom: readonly [number, number, number][],
  normalize = true,
): { degree: number; knots: number[]; controlPoints: [number, number][]; weights: number[] } {
  const controlPoints = hom.map(([wx, wy, w]): [number, number] => [wx / w, wy / w]);
  const weights = hom.map(([, , w]) => w);
  return {
    degree,
    knots: normalize ? normalizeNurbs2Knots(knots) : [...knots],
    controlPoints,
    weights,
  };
}

function splitNurbs2AtInternal(
  c: NurbsCurve2,
  u: number,
  normalize: boolean,
): [
  { degree: number; knots: number[]; controlPoints: [number, number][]; weights: number[] },
  { degree: number; knots: number[]; controlPoints: [number, number][]; weights: number[] },
] {
  const p = c.degree;
  const W = nurbs2Weights(c);
  let knots = [...c.knots];
  let hom: [number, number, number][] = c.controlPoints.map((pt, i) => [pt[0] * W[i], pt[1] * W[i], W[i]]);
  const [dom0, dom1] = nurbs2Domain(c);
  if (!(u > dom0 && u < dom1)) {
    throw new RangeError(`Split parameter ${u} must lie strictly inside [${dom0}, ${dom1}]`);
  }
  const n = hom.length - 1;
  const knotSnapTol = 1e-12 * (dom1 - dom0);
  let uSplit = u;
  let bestDist = knotSnapTol;
  for (let i = p + 1; i <= n; i++) {
    const ki = knots[i];
    if (ki > dom0 && ki < dom1) {
      const dist = Math.abs(ki - u);
      if (dist <= bestDist) {
        bestDist = dist;
        uSplit = ki;
      }
    }
  }
  let mult = 0;
  for (let i = p + 1; i <= n; i++) {
    if (knots[i] === uSplit) mult++;
  }
  const need = Math.max(0, p - mult);
  for (let r = 0; r < need; r++) {
    ({ knots, hom } = insertKnotOnceHomogeneous(p, knots, hom, uSplit));
  }
  let kEnd = -1;
  for (let i = p + 1; i < hom.length; i++) {
    if (knots[i] === uSplit) kEnd = i;
  }
  if (kEnd < p + 1) throw new RangeError('Failed to locate split multiplicity');
  const splitIdx = kEnd - p;
  const leftHom = hom.slice(0, splitIdx + 1);
  const leftKnots = [...knots.slice(0, kEnd + 1), knots[kEnd]];
  const rightHom = hom.slice(splitIdx);
  const rightKnots = [knots[kEnd], ...knots.slice(kEnd - p + 1)];
  // Snap exact junction weights and points to avoid LSB split differences.
  rightHom[0] = [...leftHom[leftHom.length - 1]];
  return [
    homToCurve(p, leftKnots, leftHom, normalize),
    homToCurve(p, rightKnots, rightHom, normalize),
  ];
}

/** Exact split of a clamped 2D NURBS curve at strictly interior parameter `u` into normalized `[0, 1]` halves. */
export function splitNurbs2At(c: NurbsCurve2, u: number): [
  { degree: number; knots: number[]; controlPoints: [number, number][]; weights: number[] },
  { degree: number; knots: number[]; controlPoints: [number, number][]; weights: number[] },
] {
  return splitNurbs2AtInternal(c, u, true);
}

/** Split any NURBS curve into consecutive chunks each with at most `maxPoles` control points and at least `minChunks` pieces. */
export function splitNurbs2ToMaxPoles(
  c: NurbsCurve2,
  maxPoles = 16,
  minChunks = 1,
): { degree: number; knots: number[]; controlPoints: [number, number][]; weights: number[] }[] {
  const base = homToCurve(
    c.degree,
    c.knots,
    c.controlPoints.map((pt, i) => {
      const w = c.weights ? c.weights[i] : 1;
      return [pt[0] * w, pt[1] * w, w];
    }),
    true,
  );
  if (base.controlPoints.length <= maxPoles && minChunks <= 1) return [base];
  const breaks = nurbs2KnotBreaks(base);
  const queue: typeof base[] = [base];
  // First ensure enough chunks if minChunks > 1 (for closed loops -> >= 2 distinct edges).
  const out: typeof base[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const needMoreChunks = out.length + queue.length + 1 < minChunks;
    if (cur.controlPoints.length <= maxPoles && !needMoreChunks) {
      out.push(cur);
      continue;
    }
    const curBreaks = nurbs2KnotBreaks(cur);
    if (curBreaks.length <= 2) {
      // Single Bezier span (no interior knots): split at parameter midpoint only when minChunks requires it or > maxPoles.
      const [a, b] = nurbs2Domain(cur);
      const mid = 0.5 * (a + b);
      const [l, r] = splitNurbs2At(cur, mid);
      queue.unshift(r);
      queue.unshift(l);
      continue;
    }
    // Split near median interior knot to keep chunk sizes balanced and <= maxPoles.
    const midKnot = curBreaks[Math.floor(curBreaks.length / 2)];
    const [l, r] = splitNurbs2At(cur, midKnot);
    queue.unshift(r);
    queue.unshift(l);
  }
  void breaks;
  return out;
}

/** Restrict a 2D NURBS curve to sub-interval `[tA, tB]` (handles reversed orientation `tA > tB`), normalized and chunked `<= maxPoles`. */
export function restrictNurbs2Interval(
  c: NurbsCurve2,
  tA: number,
  tB: number,
  maxPoles = 16,
): { degree: number; knots: number[]; controlPoints: [number, number][]; weights: number[] }[] {
  const [dom0, dom1] = nurbs2Domain(c);
  const rev = tA > tB;
  const u0 = rev ? tB : tA;
  const u1 = rev ? tA : tB;
  const tol = Math.max(1e-12 * (dom1 - dom0), 1e-14 * Math.max(1, Math.abs(dom0), Math.abs(dom1)));
  let cur: NurbsCurve2 = c;
  if (u0 > dom0 + tol) {
    const [, right] = splitNurbs2AtInternal(cur, u0, false);
    const [nextDom0, nextDom1] = nurbs2Domain(right);
    cur = right;
    if (u1 > nextDom0 + tol && u1 < nextDom1 - tol) {
      cur = splitNurbs2AtInternal(cur, u1, false)[0];
    }
  } else if (u1 < dom1 - tol) {
    cur = splitNurbs2AtInternal(cur, u1, false)[0];
  }
  const chunks = splitNurbs2ToMaxPoles(cur, maxPoles, 1);
  return rev ? chunks.reverse().map(reverseNurbs2) : chunks;
}
