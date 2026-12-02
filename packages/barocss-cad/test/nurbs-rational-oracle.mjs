// Independent exact-rational (BigInt) de Boor NURBS evaluator.
// Intentionally imports ZERO @barocss/cad kernel modules.

const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);

function bigAbs(x) {
  return x < 0n ? -x : x;
}

function bigGcd(a, b) {
  a = bigAbs(a);
  b = bigAbs(b);
  while (b !== 0n) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

function qMake(n, d = 1n) {
  if (d === 0n) throw new RangeError('Exact rational division by zero');
  if (n === 0n) return { n: 0n, d: 1n };
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  // Normalize large intermediates so repeated de Boor recursion stays bounded.
  if (d > 1n && (n > (1n << 128n) || n < -(1n << 128n) || d > (1n << 128n))) {
    const g = bigGcd(n, d);
    return { n: n / g, d: d / g };
  }
  return { n, d };
}

function qReduce(a) {
  if (a.n === 0n) return { n: 0n, d: 1n };
  const g = bigGcd(a.n, a.d);
  return g === 1n ? a : { n: a.n / g, d: a.d / g };
}

function qFromFloat(x) {
  if (!Number.isFinite(x)) throw new RangeError(`Non-finite float in rational oracle: ${x}`);
  if (x === 0) return { n: 0n, d: 1n };
  f64View.setFloat64(0, x, false);
  const bits = f64View.getBigUint64(0, false);
  const sign = (bits >> 63n) !== 0n ? -1n : 1n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  let mant = expBits === 0 ? frac : (1n << 52n) | frac;
  let exp = (expBits === 0 ? 1 - 1023 : expBits - 1023) - 52;
  // Strip trailing factors of 2 so dyadic fractions stay compact.
  while (exp < 0 && (mant & 1n) === 0n) {
    mant >>= 1n;
    exp++;
  }
  if (exp >= 0) return { n: sign * (mant << BigInt(exp)), d: 1n };
  return { n: sign * mant, d: 1n << BigInt(-exp) };
}

function qAdd(a, b) {
  if (a.n === 0n) return b;
  if (b.n === 0n) return a;
  if (a.d === b.d) return qMake(a.n + b.n, a.d);
  return qMake(a.n * b.d + b.n * a.d, a.d * b.d);
}

function qSub(a, b) {
  if (b.n === 0n) return a;
  if (a.n === 0n) return { n: -b.n, d: b.d };
  if (a.d === b.d) return qMake(a.n - b.n, a.d);
  return qMake(a.n * b.d - b.n * a.d, a.d * b.d);
}

function qMul(a, b) {
  if (a.n === 0n || b.n === 0n) return { n: 0n, d: 1n };
  return qMake(a.n * b.n, a.d * b.d);
}

function qDiv(a, b) {
  if (b.n === 0n) throw new RangeError('Exact rational division by zero');
  if (a.n === 0n) return { n: 0n, d: 1n };
  return qMake(a.n * b.d, a.d * b.n);
}

function bitLength(n) {
  n = bigAbs(n);
  return n === 0n ? 0 : n.toString(2).length;
}

function qToFloat(q) {
  const r = qReduce(q);
  if (r.n === 0n) return 0;
  const neg = r.n < 0n;
  const an = bigAbs(r.n);
  const ad = r.d;
  const shift = 60 - (bitLength(an) - bitLength(ad));
  const scaled = shift >= 0 ? (an << BigInt(shift)) / ad : an / (ad << BigInt(-shift));
  const val = Number(scaled) * (2 ** (-shift));
  return neg ? -val : val;
}

function findSpan(knots, degree, count, t) {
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

function qDeBoorHomogeneous(knotsQ, degree, hPoles, span, tQ) {
  const d = Array.from({ length: degree + 1 }, (_, j) => {
    const h = hPoles[span - degree + j];
    return [h[0], h[1], h[2], h[3]];
  });
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = span - degree + j;
      const denom = qSub(knotsQ[i + degree + 1 - r], knotsQ[i]);
      const alpha = denom.n === 0n ? { n: 0n, d: 1n } : qReduce(qDiv(qSub(tQ, knotsQ[i]), denom));
      const beta = qSub({ n: 1n, d: 1n }, alpha);
      const prev = d[j - 1];
      const curr = d[j];
      d[j] = [
        qReduce(qAdd(qMul(beta, prev[0]), qMul(alpha, curr[0]))),
        qReduce(qAdd(qMul(beta, prev[1]), qMul(alpha, curr[1]))),
        qReduce(qAdd(qMul(beta, prev[2]), qMul(alpha, curr[2]))),
        qReduce(qAdd(qMul(beta, prev[3]), qMul(alpha, curr[3]))),
      ];
    }
  }
  return d[degree];
}

function toHomogeneousQ(point, weight) {
  const w = qFromFloat(weight);
  return [
    qMul(qFromFloat(point[0]), w),
    qMul(qFromFloat(point[1]), w),
    qMul(qFromFloat(point[2]), w),
    w,
  ];
}

/** Exact rational de Boor evaluation of a NURBS curve at `t`, returned as [x, y, z]. */
export function exactRationalEvaluateCurve(curve, t) {
  const p = curve.degree;
  const n = curve.controlPoints.length;
  const knotsQ = curve.knots.map(qFromFloat);
  const tQ = qFromFloat(t);
  const span = findSpan(curve.knots, p, n, t);
  const active = new Array(n);
  for (let k = span - p; k <= span; k++) {
    active[k] = toHomogeneousQ(curve.controlPoints[k], curve.weights[k]);
  }
  const h = qDeBoorHomogeneous(knotsQ, p, active, span, tQ);
  return [
    qToFloat(qDiv(h[0], h[3])),
    qToFloat(qDiv(h[1], h[3])),
    qToFloat(qDiv(h[2], h[3])),
  ];
}

/** Exact rational tensor de Boor evaluation of a NURBS surface at `(u, v)`, returned as [x, y, z]. */
export function exactRationalEvaluateSurface(surface, u, v) {
  const pu = surface.degreeU;
  const pv = surface.degreeV;
  const nu = surface.controlPoints.length;
  const nv = surface.controlPoints[0].length;
  const kuQ = surface.knotsU.map(qFromFloat);
  const kvQ = surface.knotsV.map(qFromFloat);
  const uQ = qFromFloat(u);
  const vQ = qFromFloat(v);
  const su = findSpan(surface.knotsU, pu, nu, u);
  const sv = findSpan(surface.knotsV, pv, nv, v);
  const rowCurve = new Array(nu);
  for (let i = su - pu; i <= su; i++) {
    const strip = new Array(nv);
    for (let j = sv - pv; j <= sv; j++) {
      strip[j] = toHomogeneousQ(surface.controlPoints[i][j], surface.weights[i][j]);
    }
    rowCurve[i] = qDeBoorHomogeneous(kvQ, pv, strip, sv, vQ);
  }
  const h = qDeBoorHomogeneous(kuQ, pu, rowCurve, su, uQ);
  return [
    qToFloat(qDiv(h[0], h[3])),
    qToFloat(qDiv(h[1], h[3])),
    qToFloat(qDiv(h[2], h[3])),
  ];
}
