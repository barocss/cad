// Exact value of a binary64: v = m / 2^k with k ≥ 0 as small as possible (shared by the exact
// arrangement and the exact polyhedral Boolean).
const view = new DataView(new ArrayBuffer(8));
export function binary64Dyadic(v: number): { readonly m: bigint; readonly k: number } {
  if (!Number.isFinite(v)) throw new RangeError('finite coordinates required');
  if (v === 0) return { m: 0n, k: 0 };
  view.setFloat64(0, v); const bits = view.getBigUint64(0), exp = Number((bits >> 52n) & 2047n), frac = bits & 0xfffffffffffffn;
  let m = exp === 0 ? frac : frac | (1n << 52n), e = (exp === 0 ? 1 : exp) - 1075;
  while (m && !(m & 1n) && e < 0) { m >>= 1n; e++; }
  if (bits >> 63n) m = -m;
  return e >= 0 ? { m: m << BigInt(e), k: 0 } : { m, k: -e };
}

/** Positive bigint ratio rounded once to binary64 (ties-to-even); returns null if exponent is out of range. */
export function dyadicRatio(numerator: bigint, denominator: bigint): number | null {
  const n = numerator < 0n ? -numerator : numerator, d = denominator < 0n ? -denominator : denominator;
  let exponent = n.toString(2).length - d.toString(2).length;
  if (exponent >= 0 ? n < (d << BigInt(exponent)) : (n << BigInt(-exponent)) < d) exponent--;
  if (exponent < -1022 || exponent > 1023) return null;
  const shift = 52 - exponent, a = shift >= 0 ? n << BigInt(shift) : n, b = shift >= 0 ? d : d << BigInt(-shift);
  let quotient = a / b;
  const remainder = a % b;
  if (2n * remainder > b || (2n * remainder === b && (quotient & 1n) !== 0n)) quotient++;
  return Number(quotient) * 2 ** (exponent - 52);
}

/** Put 3D binary64 points onto a common exact integer grid. */
export function dyadicIntPoints(points: readonly (readonly number[])[]): (readonly [bigint, bigint, bigint])[] {
  const dyadics = points.map(p => p.map(binary64Dyadic));
  let exponent = -Infinity;
  for (const row of dyadics) for (const v of row) exponent = Math.max(exponent, v.k);
  return dyadics.map(p => [
    p[0].m << BigInt(exponent - p[0].k),
    p[1].m << BigInt(exponent - p[1].k),
    p[2].m << BigInt(exponent - p[2].k),
  ] as const);
}
