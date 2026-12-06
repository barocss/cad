// Private D419 admission: direct analytic offsets only. No general offset construction or repair.
import { BrepError } from '../brep/brep-core.js';
import { SectionRationalContext, type SectionRational } from '../section-rational-internal.js';
import type { Curve, Point, Surface } from '../types.js';
import type { StepFrameLike } from './step-assembly-graph-internal.js';

export type OffsetFrame = StepFrameLike;
interface OffsetInput { origin: Point; axis: Point; distance: number; radius?: number }
type ReducedOffsetSupport = ({ kind: 'plane'; f: OffsetFrame } | { kind: 'cylinder'; f: OffsetFrame; r: number }) & { input?: OffsetInput };
type SphereOffsetSupport = { kind: 'sphere'; f: OffsetFrame; r: number; input: OffsetInput & { radius: number } };
export type ConeOffsetSupport = { kind: 'cone'; f: OffsetFrame; r: number; tan: number; input: OffsetInput & { radius: number; angle: number } };
export type TorusOffsetSupport = { kind: 'torus'; f: OffsetFrame; R: number; r: number; input: OffsetInput & { majorRadius: number; minorRadius: number } };
export type OffsetSupport = ReducedOffsetSupport | SphereOffsetSupport | ConeOffsetSupport | TorusOffsetSupport;
type Q = SectionRational;
type QV = [Q, Q, Q];
function unavailable(_kind: 'BUDGET' | 'REPRESENTABILITY', detail: string): never { throw new BrepError('INPUT', `STEP: OFFSET_SURFACE boundary proof is not supported yet (${detail})`); }
function minus(q: SectionRationalContext, a: readonly number[], b: readonly number[]): QV { return [q.sub(q.from(a[0]), q.from(b[0])), q.sub(q.from(a[1]), q.from(b[1])), q.sub(q.from(a[2]), q.from(b[2]))]; }
function vector(q: SectionRationalContext, a: readonly number[]): QV { return [q.from(a[0]), q.from(a[1]), q.from(a[2])]; }
function dot(q: SectionRationalContext, a: QV, b: QV): Q { return q.add(q.add(q.mul(a[0], b[0]), q.mul(a[1], b[1])), q.mul(a[2], b[2])); }
function radial(q: SectionRationalContext, p: QV, n: QV, nn: Q): QV {
  const k = q.div(dot(q, p, n), nn);
  return [q.sub(p[0], q.mul(k, n[0])), q.sub(p[1], q.mul(k, n[1])), q.sub(p[2], q.mul(k, n[2]))];
}
const CHOOSE = [
  [1],
  [1, 1],
  [1, 2, 1],
  [1, 3, 3, 1],
  [1, 4, 6, 4, 1],
  [1, 5, 10, 10, 5, 1],
  [1, 6, 15, 20, 15, 6, 1],
  [1, 7, 21, 35, 35, 21, 7, 1],
  [1, 8, 28, 56, 70, 56, 28, 8, 1],
];
function mismatch(face: string, edge: string): never { throw new BrepError('GEOMETRY', `STEP: OFFSET_SURFACE edge ${edge} is separated from its surface (${face})`); }
function uncertain(face: string, edge: string): never { throw new BrepError('INPUT', `STEP: OFFSET_SURFACE boundary ${edge} is not supported yet (analytic containment not certified for ${face})`); }
/** Bounds normalized axis reduction residue against literal STEP DIRECTION ratios. */
function rawAxisError(q: SectionRationalContext, rawAxis: readonly number[], n: QV, nn: Q): { axisError: Q; normalError: Q } {
  const a = vector(q, rawAxis), aa = dot(q, a, a), one = q.rat(1n);
  if (aa.n === 0n) unavailable('REPRESENTABILITY', 'zero raw offset axis');
  const k = q.div(dot(q, n, a), aa);
  if (k.n <= 0n) unavailable('REPRESENTABILITY', 'offset axis orientation is not represented');
  let normalError = q.rat(0n);
  for (let i = 0; i < 3; i++) normalError = q.add(normalError, q.abs(q.sub(n[i], q.mul(k, a[i]))));
  normalError = q.add(normalError, q.abs(q.sub(q.mul(q.mul(k, k), aa), one)));
  return { axisError: q.add(normalError, q.abs(q.sub(nn, one))), normalError };
}

function maxControlExtent(q: SectionRationalContext, origin: readonly number[], points: readonly Point[]): Q {
  let size = q.rat(0n);
  for (const point of points) {
    const v = minus(q, point, origin);
    let bound = q.rat(0n);
    for (const value of v) bound = q.add(bound, q.abs(value));
    size = q.max(size, bound);
  }
  return size;
}

/**
 * A=literal raw axis, N=stored normalized axis, k=(N.A)/(A.A)>0, e=N-kA.
 * ||N-unit(A)|| <= L1(e)+|k²(A.A)-1| (the omitted denominator k||A||+1>=1).
 * Unit(N) adds at most |N.N-1|. Triangle bounds cover reduction and local axis error.
 * All budgets remain exact rationals and are subtracted ONCE from the declared edge tolerance.
 */
function reductionError(q: SectionRationalContext, s: ReducedOffsetSupport, c: Curve, n: QV, nn: Q): Q {
  const input = s.input; if (!input) return q.rat(0n);
  const { axisError, normalError } = rawAxisError(q, input.axis, n, nn);
  const size = maxControlExtent(q, s.f.o, c.controlPoints);
  const distance = q.from(input.distance); let error = q.mul(size, axisError);
  if (s.kind === 'plane') {
    error = q.add(error, q.mul(q.abs(distance), normalError));
    for (let i = 0; i < 3; i++) {
      const ideal = q.add(q.from(input.origin[i]), q.mul(distance, n[i]));
      error = q.add(error, q.abs(q.sub(q.from(s.f.o[i]), ideal)));
    }
  } else error = q.add(error, q.abs(q.sub(q.from(s.r), q.add(q.from(input.radius!), distance))));
  return error;
}
/** Raw LINE support/direction or generated conic endpoints, checked before endpoint pinning is accepted. */
export function checkOffsetSourceEndpoints(source: { kind: 'line'; o: Point; z: Point; same: boolean } | { kind: 'conic'; start: Point; end: Point }, a: readonly number[], b: readonly number[], tolerance: number, face: string, edge: string): void {
  const q = new SectionRationalContext(unavailable), t = q.from(tolerance), tt = q.mul(t, t);
  if (source.kind === 'line') {
    const n = vector(q, source.z), nn = dot(q, n, n);
    if (nn.n === 0n) uncertain(face, edge);
    for (const p of [a, b]) {
      const r = radial(q, minus(q, p, source.o), n, nn);
      if (q.compare(dot(q, r, r), tt) > 0) mismatch(face, edge);
    }
    const along = dot(q, minus(q, b, a), n).n;
    if (source.same ? along <= 0n : along >= 0n) mismatch(face, edge);
  } else {
    for (const [p, generated] of [[a, source.start], [b, source.end]]) {
      const d = minus(q, p, generated);
      if (q.compare(dot(q, d, d), tt) > 0) mismatch(face, edge);
    }
  }
}

/** Existing conic construction: clamped quadratic Bezier spans joined at double knots. */
function quadraticBezierLayout(degree: number, knots: readonly number[], count: number): boolean {
  if (degree !== 2 || count < 3 || count % 2 !== 1 || knots.length !== count + 3) return false;
  for (const k of knots) if (!Number.isFinite(k)) return false;
  const end = knots.length - 3;
  if (knots[0] !== knots[1] || knots[1] !== knots[2] || knots[end] !== knots[end + 1] || knots[end + 1] !== knots[end + 2]) return false;
  let previous = knots[2];
  for (let i = 3; i < end; i += 2) {
    if (knots[i] !== knots[i + 1] || !(knots[i] > previous)) return false;
    previous = knots[i];
  }
  return knots[end] > previous;
}
function cross(q: SectionRationalContext, a: QV, b: QV): QV {
  return [q.sub(q.mul(a[1], b[2]), q.mul(a[2], b[1])), q.sub(q.mul(a[2], b[0]), q.mul(a[0], b[2])), q.sub(q.mul(a[0], b[1]), q.mul(a[1], b[0]))];
}
function difference(q: SectionRationalContext, a: QV, b: QV): QV { return [q.sub(a[0], b[0]), q.sub(a[1], b[1]), q.sub(a[2], b[2])]; }
function zeroVector(a: QV): boolean { return a[0].n === 0n && a[1].n === 0n && a[2].n === 0n; }
/** Final stored circle spans against exact represented-input R+d; no axis reduction. */
function checkSphereBoundary(s: SphereOffsetSupport, c: Curve, tolerance: number, face: string, edge: string): void {
  if (!quadraticBezierLayout(c.degree, c.knots, c.controlPoints.length) || c.weights.length !== c.controlPoints.length) uncertain(face, edge);
  const q = new SectionRationalContext(unavailable), t = q.from(tolerance), r = q.add(q.from(s.input.radius), q.from(s.input.distance));
  if (r.n <= 0n) uncertain(face, edge);
  const low = q.compare(r, t) > 0 ? q.sub(r, t) : q.rat(0n), high = q.add(r, t), lo2 = q.mul(low, low), hi2 = q.mul(high, high);
  for (const i of [0, c.controlPoints.length - 1]) {
    const p = minus(q, c.controlPoints[i], s.input.origin), d2 = dot(q, p, p);
    if (q.compare(d2, lo2) < 0 || q.compare(d2, hi2) > 0) mismatch(face, edge);
  }
  for (let start = 0; start + 2 < c.controlPoints.length; start += 2) {
    const p: QV[] = [], v: QV[] = [], w: Q[] = [];
    for (let i = 0; i <= 2; i++) {
      const point = minus(q, c.controlPoints[start + i], s.input.origin), weight = q.from(c.weights[start + i]);
      v.push(point); p.push([q.mul(point[0], weight), q.mul(point[1], weight), q.mul(point[2], weight)]); w.push(weight);
    }
    if (zeroVector(cross(q, difference(q, v[1], v[0]), difference(q, v[2], v[1])))) uncertain(face, edge);
    for (let k = 0; k <= 4; k++) {
      let rr = q.rat(0n), ww = q.rat(0n);
      for (let i = Math.max(0, k - 2); i <= Math.min(2, k); i++) {
        const j = k - i, factor = q.rat(BigInt(CHOOSE[2][i] * CHOOSE[2][j]), BigInt(CHOOSE[4][k]));
        rr = q.add(rr, q.mul(factor, dot(q, p[i], p[j]))); ww = q.add(ww, q.mul(factor, q.mul(w[i], w[j])));
      }
      if (q.compare(rr, q.mul(lo2, ww)) < 0 || q.compare(rr, q.mul(hi2, ww)) > 0) uncertain(face, edge);
    }
  }
}
/** One exact interior rank witness in the first generated Bezier cell, not global regularity. */
export function checkSphereOffsetPatch(s: SphereOffsetSupport, surface: Surface, face: string): void {
  const rows = surface.controlPoints.length, columns = surface.controlPoints[0]?.length ?? 0;
  if (!quadraticBezierLayout(surface.degreeU, surface.knotsU, rows) || !quadraticBezierLayout(surface.degreeV, surface.knotsV, columns) || surface.weights.length !== rows) uncertain(face, 'surface');
  for (let i = 0; i < rows; i++) {
    if (surface.controlPoints[i].length !== columns || surface.weights[i].length !== columns) uncertain(face, 'surface');
    for (const w of surface.weights[i]) if (!(w > 0) || !Number.isFinite(w)) uncertain(face, 'surface');
  }
  const q = new SectionRationalContext(unavailable), b = [q.rat(1n, 4n), q.rat(1n, 2n), q.rat(1n, 4n)], d = [q.rat(-1n), q.rat(0n), q.rat(1n)];
  const h: QV[] = [[q.rat(0n), q.rat(0n), q.rat(0n)], [q.rat(0n), q.rat(0n), q.rat(0n)], [q.rat(0n), q.rat(0n), q.rat(0n)]], w = [q.rat(0n), q.rat(0n), q.rat(0n)];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const p = minus(q, surface.controlPoints[i][j], s.input.origin), weight = q.from(surface.weights[i][j]);
    const factors = [q.mul(b[i], b[j]), q.mul(d[i], b[j]), q.mul(b[i], d[j])];
    for (let k = 0; k < 3; k++) {
      const f = q.mul(weight, factors[k]); w[k] = q.add(w[k], f);
      for (let a = 0; a < 3; a++) h[k][a] = q.add(h[k][a], q.mul(f, p[a]));
    }
  }
  const u: QV = [q.sub(q.mul(h[1][0], w[0]), q.mul(h[0][0], w[1])), q.sub(q.mul(h[1][1], w[0]), q.mul(h[0][1], w[1])), q.sub(q.mul(h[1][2], w[0]), q.mul(h[0][2], w[1]))];
  const v: QV = [q.sub(q.mul(h[2][0], w[0]), q.mul(h[0][0], w[2])), q.sub(q.mul(h[2][1], w[0]), q.mul(h[0][1], w[2])), q.sub(q.mul(h[2][2], w[0]), q.mul(h[0][2], w[2]))];
  if (w[0].n <= 0n || zeroVector(cross(q, u, v))) uncertain(face, 'surface');
}

/** Exact rational outer dyadic enclosure [lo, hi] at denominator 2^bits to bound BigInt bit growth. */
function outerDyadic(q: SectionRationalContext, r: Q, bits = 80): readonly [Q, Q] {
  const factor = 1n << BigInt(bits), scaled = r.n * factor;
  const quot = scaled / r.d, rem = scaled % r.d;
  if (rem === 0n) { const exact = q.rat(quot, factor); return [exact, exact]; }
  return scaled >= 0n
    ? [q.rat(quot, factor), q.rat(quot + 1n, factor)]
    : [q.rat(quot - 1n, factor), q.rat(quot, factor)];
}

/** Exact rational bounds for sin, cos, tan, and sec on (0, pi/2) via alternating Taylor sums. */
function rationalTrigBounds(q: SectionRationalContext, angle: number): {
  sinLo: Q; sinHi: Q; cosLo: Q; cosHi: Q; tanLo: Q; tanHi: Q; secLo: Q; secHi: Q;
} {
  if (!(angle > 0 && angle < Math.PI / 2)) unavailable('REPRESENTABILITY', 'cone semi-angle out of (0, pi/2)');
  const x = q.from(angle), x2 = q.mul(x, x), compact = angle < 2 ** -10;
  let sinLo = q.rat(0n), sinHi = q.rat(0n), cosLo = q.rat(0n), cosHi = q.rat(0n);
  let termSinLo = x, termSinHi = x, termCosLo = q.rat(1n), termCosHi = q.rat(1n);
  let sinOddLo = q.rat(0n), cosOddLo = q.rat(0n);
  for (let k = 0; k < 13; k++) {
    if (k % 2 === 0) {
      cosLo = q.add(cosLo, termCosLo);
      cosHi = q.add(cosHi, termCosHi);
      sinLo = q.add(sinLo, termSinLo);
      sinHi = q.add(sinHi, termSinHi);
    } else {
      cosLo = q.sub(cosLo, termCosHi);
      cosHi = q.sub(cosHi, termCosLo);
      sinLo = q.sub(sinLo, termSinHi);
      sinHi = q.sub(sinHi, termSinLo);
      if (k === 11) {
        cosOddLo = cosLo;
        sinOddLo = sinLo;
      }
    }
    if (k === 12) break;
    const f1 = BigInt(2 * k + 1), f2 = BigInt(2 * k + 2), f3 = BigInt(2 * k + 3);
    const cosDen = q.rat(f1 * f2), sinDen = q.rat(f2 * f3);
    const nextCosLo = q.div(q.mul(termCosLo, x2), cosDen);
    const nextCosHi = q.div(q.mul(termCosHi, x2), cosDen);
    const nextSinLo = q.div(q.mul(termSinLo, x2), sinDen);
    const nextSinHi = q.div(q.mul(termSinHi, x2), sinDen);
    termCosLo = compact ? nextCosLo : outerDyadic(q, nextCosLo, 80)[0];
    termCosHi = compact ? nextCosHi : outerDyadic(q, nextCosHi, 80)[1];
    termSinLo = compact ? nextSinLo : outerDyadic(q, nextSinLo, 80)[0];
    termSinHi = compact ? nextSinHi : outerDyadic(q, nextSinHi, 80)[1];
  }
  const one = q.rat(1n);
  if (cosOddLo.n <= 0n || cosHi.n <= 0n || sinOddLo.n <= 0n || sinHi.n <= 0n) {
    unavailable('REPRESENTABILITY', 'cone trig bounds lost strict positivity');
  }
  return {
    sinLo: sinOddLo,
    sinHi,
    cosLo: cosOddLo,
    cosHi,
    tanLo: q.div(sinOddLo, cosHi),
    tanHi: q.div(sinHi, cosOddLo),
    secLo: q.div(one, cosHi),
    secHi: q.div(one, cosOddLo),
  };
}

/** Multiply two Bernstein polynomials of degrees da, db into degree da + db. */
function bernsteinMul(q: SectionRationalContext, a: readonly Q[], b: readonly Q[]): Q[] {
  const da = a.length - 1, db = b.length - 1, out: Q[] = Array.from({ length: da + db + 1 }, () => q.rat(0n));
  for (let k = 0; k <= da + db; k++) {
    let acc = q.rat(0n);
    for (let i = Math.max(0, k - db); i <= Math.min(da, k); i++) {
      const j = k - i;
      const factor = q.rat(BigInt(CHOOSE[da][i] * CHOOSE[db][j]), BigInt(CHOOSE[da + db][k]));
      acc = q.add(acc, q.mul(factor, q.mul(a[i], b[j])));
    }
    out[k] = acc;
  }
  return out;
}

/** Bernstein coefficients of dot(A(u), B(u)) for vector polynomials of degree d. */
function bernsteinVecDot(q: SectionRationalContext, a: readonly QV[], b: readonly QV[]): Q[] {
  const d = a.length - 1, out: Q[] = [];
  for (let k = 0; k <= 2 * d; k++) {
    let acc = q.rat(0n);
    for (let i = Math.max(0, k - d); i <= Math.min(d, k); i++) {
      const j = k - i;
      const factor = q.rat(BigInt(CHOOSE[d][i] * CHOOSE[d][j]), BigInt(CHOOSE[2 * d][k]));
      acc = q.add(acc, q.mul(factor, dot(q, a[i], b[j])));
    }
    out.push(acc);
  }
  return out;
}

/** Exact rational cone offset boundary check with reduction and trig bounds. */
function checkConeBoundary(
  q: SectionRationalContext,
  s: ConeOffsetSupport,
  c: Curve,
  n: QV,
  nn: Q,
  raw: Q,
  face: string,
  edge: string,
): void {
  const degree = c.degree;
  if (degree !== 1 && degree !== 2 || degree === 1 && c.controlPoints.length !== 2 || degree === 2 && (c.controlPoints.length % 2 !== 1 || !quadraticBezierLayout(degree, c.knots, c.controlPoints.length))) {
    uncertain(face, edge);
  }
  const trig = rationalTrigBounds(q, s.input.angle);
  const { axisError } = rawAxisError(q, s.input.axis, n, nn);
  const size = maxControlExtent(q, s.f.o, c.controlPoints);
  const storedR = q.from(s.r), storedTan = q.from(s.tan);
  const rIn = q.from(s.input.radius), dIn = q.from(s.input.distance);
  const idealLo = dIn.n >= 0n ? q.add(rIn, q.mul(dIn, trig.secLo)) : q.add(rIn, q.mul(dIn, trig.secHi));
  const idealHi = dIn.n >= 0n ? q.add(rIn, q.mul(dIn, trig.secHi)) : q.add(rIn, q.mul(dIn, trig.secLo));
  const rErr = q.max(q.abs(q.sub(storedR, idealLo)), q.abs(q.sub(storedR, idealHi)));
  const tanErr = q.max(q.abs(q.sub(storedTan, trig.tanLo)), q.abs(q.sub(storedTan, trig.tanHi)));
  let hMax = q.rat(0n);
  for (const pt of c.controlPoints) hMax = q.max(hMax, q.abs(dot(q, minus(q, pt, s.f.o), n)));
  const error = q.mul(
    q.add(q.add(q.mul(q.mul(size, axisError), q.add(q.rat(1n), trig.tanHi)), rErr), q.mul(hMax, tanErr)),
    trig.cosHi,
  );
  const t = q.sub(raw, error), far = q.add(raw, error);
  if (t.n < 0n) unavailable('REPRESENTABILITY', `OFFSET_SURFACE reduction precision exceeds declared tolerance (${face})`);
  const delta = q.div(t, trig.cosHi), farDelta = q.div(far, trig.cosLo);
  for (const idx of [0, c.controlPoints.length - 1]) {
    const v = minus(q, c.controlPoints[idx], s.f.o);
    const h = dot(q, v, n), p = radial(q, v, n, nn), d2 = dot(q, p, p);
    const rt = q.add(storedR, q.mul(h, storedTan));
    if (q.compare(rt, q.neg(farDelta)) < 0) mismatch(face, edge);
    if (q.compare(rt, q.neg(delta)) < 0) uncertain(face, edge);
    const fLo = q.compare(rt, farDelta) > 0 ? q.sub(rt, farDelta) : q.rat(0n), fHi = q.add(rt, farDelta);
    if (q.compare(d2, q.mul(fLo, fLo)) < 0 || q.compare(d2, q.mul(fHi, fHi)) > 0) mismatch(face, edge);
    const lo = q.compare(rt, delta) > 0 ? q.sub(rt, delta) : q.rat(0n), hi = q.add(rt, delta);
    if (q.compare(d2, q.mul(lo, lo)) < 0 || q.compare(d2, q.mul(hi, hi)) > 0) uncertain(face, edge);
  }
  if (degree === 1) {
    const v0 = minus(q, c.controlPoints[0], s.f.o), v1 = minus(q, c.controlPoints[1], s.f.o);
    const w0 = q.from(c.weights[0]), w1 = q.from(c.weights[1]);
    if (w0.n !== w1.n || w0.d !== w1.d) uncertain(face, edge); // require uniform weight on degree-1 generator
    const p0 = radial(q, v0, n, nn), p1 = radial(q, v1, n, nn);
    const rt0 = q.add(storedR, q.mul(dot(q, v0, n), storedTan));
    const rt1 = q.add(storedR, q.mul(dot(q, v1, n), storedTan));
    if (q.compare(rt0, q.neg(delta)) < 0 || q.compare(rt1, q.neg(delta)) < 0) uncertain(face, edge);
    const rr = bernsteinVecDot(q, [p0, p1], [p0, p1]);
    const hLine: [Q, Q] = [q.add(rt0, delta), q.add(rt1, delta)], hh = bernsteinMul(q, hLine, hLine);
    for (let k = 0; k <= 2; k++) if (q.compare(rr[k], hh[k]) > 0) uncertain(face, edge);
    const checkLower = (rA: Q, rB: Q, dA: QV, dB: QV) => {
      const lA = q.sub(rA, delta), lB = q.sub(rB, delta);
      if (lA.n <= 0n && lB.n <= 0n) return;
      if (lA.n >= 0n && lB.n >= 0n) {
        const ll = bernsteinMul(q, [lA, lB], [lA, lB]), dd = bernsteinVecDot(q, [dA, dB], [dA, dB]);
        for (let k = 0; k <= 2; k++) if (q.compare(dd[k], ll[k]) < 0) uncertain(face, edge);
        return;
      }
      // Split linearly where R_target(u) = delta so lower bound is tested only where R_target(u) >= delta.
      const uc = q.div(lA, q.sub(lA, lB)), oneMinus = q.sub(q.rat(1n), uc);
      const midP: QV = [
        q.add(q.mul(oneMinus, dA[0]), q.mul(uc, dB[0])),
        q.add(q.mul(oneMinus, dA[1]), q.mul(uc, dB[1])),
        q.add(q.mul(oneMinus, dA[2]), q.mul(uc, dB[2])),
      ];
      if (lA.n > 0n) checkLower(rA, delta, dA, midP);
      else checkLower(delta, rB, midP, dB);
    };
    checkLower(rt0, rt1, p0, p1);
    return;
  }
  // Degree-2 conic rim: bound height range on span, then radial Bernstein annulus.
  for (let start = 0; start + 2 < c.controlPoints.length; start += 2) {
    const p: QV[] = [], w: Q[] = [];
    let hMin: Q | null = null, hMaxSpan: Q | null = null;
    for (let i = 0; i <= 2; i++) {
      const weight = q.from(c.weights[start + i]), v = minus(q, c.controlPoints[start + i], s.f.o);
      const h = dot(q, v, n), rVec = radial(q, v, n, nn);
      hMin = hMin ? (q.compare(h, hMin) < 0 ? h : hMin) : h;
      hMaxSpan = hMaxSpan ? (q.compare(h, hMaxSpan) > 0 ? h : hMaxSpan) : h;
      p.push([q.mul(rVec[0], weight), q.mul(rVec[1], weight), q.mul(rVec[2], weight)]);
      w.push(weight);
    }
    const rA = q.add(storedR, q.mul(hMin!, storedTan)), rB = q.add(storedR, q.mul(hMaxSpan!, storedTan));
    const rLow = q.compare(rA, rB) < 0 ? rA : rB, rHigh = q.compare(rA, rB) > 0 ? rA : rB;
    if (rLow.n < 0n) uncertain(face, edge);
    const lo = q.compare(rLow, delta) > 0 ? q.sub(rLow, delta) : q.rat(0n), hi = q.add(rHigh, delta);
    const lo2 = q.mul(lo, lo), hi2 = q.mul(hi, hi);
    const rr = bernsteinVecDot(q, p, p), ww = bernsteinMul(q, w, w);
    for (let k = 0; k <= 4; k++) {
      if (q.compare(rr[k], q.mul(lo2, ww[k])) < 0 || q.compare(rr[k], q.mul(hi2, ww[k])) > 0) uncertain(face, edge);
    }
  }
}

/** Splits a degree-2 scalar/vector Bernstein triple at u = 0.5 via exact rational de Casteljau. */
function splitDeg2(q: SectionRationalContext, f: readonly [Q, Q, Q]): readonly [[Q, Q, Q], [Q, Q, Q]] {
  const half = q.rat(1n, 2n);
  const f01 = q.mul(half, q.add(f[0], f[1])), f12 = q.mul(half, q.add(f[1], f[2])), f012 = q.mul(half, q.add(f01, f12));
  return [[f[0], f01, f012], [f012, f12, f[2]]];
}
function splitDeg2Vec(q: SectionRationalContext, f: readonly [QV, QV, QV]): readonly [[QV, QV, QV], [QV, QV, QV]] {
  const x = splitDeg2(q, [f[0][0], f[1][0], f[2][0]]);
  const y = splitDeg2(q, [f[0][1], f[1][1], f[2][1]]);
  const z = splitDeg2(q, [f[0][2], f[1][2], f[2][2]]);
  return [
    [[x[0][0], y[0][0], z[0][0]], [x[0][1], y[0][1], z[0][1]], [x[0][2], y[0][2], z[0][2]]],
    [[x[1][0], y[1][0], z[1][0]], [x[1][1], y[1][1], z[1][1]], [x[1][2], y[1][2], z[1][2]]],
  ];
}

/** Exact rational torus offset boundary check using degree-8 homogeneous Bernstein annulus bounds. */
function checkTorusBoundary(
  q: SectionRationalContext,
  s: TorusOffsetSupport,
  c: Curve,
  n: QV,
  nn: Q,
  raw: Q,
  face: string,
  edge: string,
): void {
  if (!quadraticBezierLayout(c.degree, c.knots, c.controlPoints.length)) uncertain(face, edge);
  const { axisError } = rawAxisError(q, s.input.axis, n, nn);
  const size = maxControlExtent(q, s.f.o, c.controlPoints);
  const storedR = q.from(s.R), storedr = q.from(s.r);
  const idealR = q.from(s.input.majorRadius), idealr = q.add(q.from(s.input.minorRadius), q.from(s.input.distance));
  const error = q.add(q.mul(size, axisError), q.add(q.abs(q.sub(storedR, idealR)), q.abs(q.sub(storedr, idealr))));
  const t = q.sub(raw, error), far = q.add(raw, error);
  if (t.n < 0n) unavailable('REPRESENTABILITY', `OFFSET_SURFACE reduction precision exceeds declared tolerance (${face})`);
  const R2 = q.mul(storedR, storedR), fourR2 = q.mul(q.rat(4n), R2);
  const lo = q.compare(storedr, t) > 0 ? q.sub(storedr, t) : q.rat(0n), hi = q.add(storedr, t);
  const farLo = q.compare(storedr, far) > 0 ? q.sub(storedr, far) : q.rat(0n), farHi = q.add(storedr, far);
  const cLo = q.sub(R2, q.mul(lo, lo)), cHi = q.sub(R2, q.mul(hi, hi));
  const cFarLo = q.sub(R2, q.mul(farLo, farLo)), cFarHi = q.sub(R2, q.mul(farHi, farHi));
  for (const idx of [0, c.controlPoints.length - 1]) {
    const v = minus(q, c.controlPoints[idx], s.f.o), p = radial(q, v, n, nn);
    const v2 = dot(q, v, v), rhs = q.mul(fourR2, dot(q, p, p));
    const sFarHi = q.add(v2, cFarHi);
    if (sFarHi.n > 0n && q.compare(q.mul(sFarHi, sFarHi), rhs) > 0) mismatch(face, edge);
    if (farLo.n > 0n) {
      const sFarLo = q.add(v2, cFarLo);
      if (sFarLo.n < 0n || q.compare(q.mul(sFarLo, sFarLo), rhs) < 0) mismatch(face, edge);
    }
    const sHi = q.add(v2, cHi);
    if (sHi.n > 0n && q.compare(q.mul(sHi, sHi), rhs) > 0) uncertain(face, edge);
    if (lo.n > 0n) {
      const sLo = q.add(v2, cLo);
      if (sLo.n < 0n || q.compare(q.mul(sLo, sLo), rhs) < 0) uncertain(face, edge);
    }
  }
  const verifySpan = (nv: [QV, QV, QV], pv: [QV, QV, QV], wv: [Q, Q, Q], depth: number): boolean => {
    const q2 = bernsteinVecDot(q, nv, nv), p2 = bernsteinVecDot(q, pv, pv), w2 = bernsteinMul(q, wv, wv);
    const rhs = bernsteinMul(q, p2.map(x => q.mul(fourR2, x)), w2);
    const sHi = q2.map((x, k) => q.add(x, q.mul(cHi, w2[k])));
    let ok = sHi.every(x => x.n <= 0n);
    if (!ok) {
      const sHi2 = bernsteinMul(q, sHi, sHi);
      ok = sHi2.every((x, k) => q.compare(x, rhs[k]) <= 0);
    }
    if (ok && lo.n > 0n) {
      const sLo = q2.map((x, k) => q.add(x, q.mul(cLo, w2[k])));
      ok = sLo.every(x => x.n >= 0n) && bernsteinMul(q, sLo, sLo).every((x, k) => q.compare(x, rhs[k]) >= 0);
    }
    if (ok) return true;
    if (depth >= 2) return false;
    const [nl, nr] = splitDeg2Vec(q, nv), [pl, pr] = splitDeg2Vec(q, pv), [wl, wr] = splitDeg2(q, wv);
    return verifySpan(nl, pl, wl, depth + 1) && verifySpan(nr, pr, wr, depth + 1);
  };
  for (let start = 0; start + 2 < c.controlPoints.length; start += 2) {
    const nv: QV[] = [], pv: QV[] = [], wv: Q[] = [];
    for (let i = 0; i <= 2; i++) {
      const weight = q.from(c.weights[start + i]), v = minus(q, c.controlPoints[start + i], s.f.o), rp = radial(q, v, n, nn);
      nv.push([q.mul(v[0], weight), q.mul(v[1], weight), q.mul(v[2], weight)]);
      pv.push([q.mul(rp[0], weight), q.mul(rp[1], weight), q.mul(rp[2], weight)]);
      wv.push(weight);
    }
    if (!verifySpan(nv as [QV, QV, QV], pv as [QV, QV, QV], wv as [Q, Q, Q], 0)) uncertain(face, edge);
  }
}

/**
 * Certifies the actual stored binary64 rational curve against the literal analytic offset support,
 * with conservative exact normalization/reduction budgets; not samples of the source conic.
 * Plane: its positive-weight control hull stays in the tolerance slab.
 * Cylinder: homogeneous squared radial distance is bounded using Bernstein coefficients on each
 * line/quadratic Bezier span; positive W makes [max(0,R-tol)^2 W^2,(R+tol)^2 W^2] sufficient.
 * Cone & Torus: exact rational distance bounds using Taylor trig bounds (cone) and degree-8 annulus (torus).
 * Failure to certify is capability, unless an endpoint itself proves separation. No tolerance slack.
 */
export function checkOffsetBoundary(s: OffsetSupport, c: Curve, tolerance: number, face: string, edge: string): void {
  if (!Number.isFinite(tolerance) || tolerance < 0 || !c.controlPoints.length) uncertain(face, edge);
  for (const w of c.weights) if (!(w > 0) || !Number.isFinite(w)) uncertain(face, edge);
  if (s.kind === 'sphere') { checkSphereBoundary(s, c, tolerance, face, edge); return; }
  const q = new SectionRationalContext(unavailable), n = vector(q, s.f.z), nn = dot(q, n, n), raw = q.from(tolerance);
  if (nn.n === 0n) uncertain(face, edge);
  if (s.kind === 'cone') { checkConeBoundary(q, s, c, n, nn, raw, face, edge); return; }
  if (s.kind === 'torus') { checkTorusBoundary(q, s, c, n, nn, raw, face, edge); return; }
  const error = reductionError(q, s, c, n, nn), t = q.sub(raw, error), far = q.add(raw, error);
  if (t.n < 0n) unavailable('REPRESENTABILITY', `OFFSET_SURFACE reduction precision exceeds declared tolerance (${face})`);
  const tt = q.mul(t, t);
  if (s.kind === 'plane') {
    const limit = q.mul(tt, nn);
    for (let i = 0; i < c.controlPoints.length; i++) {
      const d = dot(q, minus(q, c.controlPoints[i], s.f.o), n);
      if (q.compare(q.mul(d, d), limit) > 0) {
        if ((i === 0 || i === c.controlPoints.length - 1) && q.compare(q.mul(d, d), q.mul(q.mul(far, far), nn)) > 0) mismatch(face, edge);
        uncertain(face, edge);
      }
    }
    return;
  }
  const degree = c.degree;
  if (degree !== 1 && degree !== 2 || degree === 1 && c.controlPoints.length !== 2 || degree === 2 && c.controlPoints.length % 2 !== 1) uncertain(face, edge);
  const r = q.from(s.r), low = q.compare(r, t) > 0 ? q.sub(r, t) : q.rat(0n), high = q.add(r, t), lo2 = q.mul(low, low), hi2 = q.mul(high, high);
  const farLow = q.compare(r, far) > 0 ? q.sub(r, far) : q.rat(0n), farHigh = q.add(r, far), farLo2 = q.mul(farLow, farLow), farHi2 = q.mul(farHigh, farHigh);
  for (const i of [0, c.controlPoints.length - 1]) {
    const p = radial(q, minus(q, c.controlPoints[i], s.f.o), n, nn), d2 = dot(q, p, p);
    if (q.compare(d2, farLo2) < 0 || q.compare(d2, farHi2) > 0) mismatch(face, edge);
    if (q.compare(d2, lo2) < 0 || q.compare(d2, hi2) > 0) uncertain(face, edge);
  }
  for (let start = 0; start + degree < c.controlPoints.length; start += degree) {
    const p: QV[] = [], w: Q[] = [];
    for (let i = 0; i <= degree; i++) {
      const weight = q.from(c.weights[start + i]), v = radial(q, minus(q, c.controlPoints[start + i], s.f.o), n, nn);
      p.push([q.mul(v[0], weight), q.mul(v[1], weight), q.mul(v[2], weight)]); w.push(weight);
    }
    for (let k = 0; k <= 2 * degree; k++) {
      let rr = q.rat(0n), ww = q.rat(0n);
      for (let i = Math.max(0, k - degree); i <= Math.min(degree, k); i++) {
        const j = k - i, factor = q.rat(BigInt(CHOOSE[degree][i] * CHOOSE[degree][j]), BigInt(CHOOSE[2 * degree][k]));
        rr = q.add(rr, q.mul(factor, dot(q, p[i], p[j]))); ww = q.add(ww, q.mul(factor, q.mul(w[i], w[j])));
      }
      if (q.compare(rr, q.mul(lo2, ww)) < 0 || q.compare(rr, q.mul(hi2, ww)) > 0) uncertain(face, edge);
    }
  }
}
