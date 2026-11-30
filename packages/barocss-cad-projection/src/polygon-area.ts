import { binary64Dyadic } from '@barocss/cad';

/** Sign of the represented binary64 polygon area, including subpixel nonzero slivers.
 * Fast ordinary polygons keep floating arithmetic. Ambiguous cancellation uses the
 * kernel's exact dyadic decoder; callers already charge and bound their vertex work.
 */
export function polygonAreaSign(polygon: readonly (readonly [number, number])[]): -1 | 0 | 1 {
  if (polygon.length < 3) return 0;
  const origin = polygon[0]; let sum = 0, magnitude = 0;
  for (let i = 1; i + 1 < polygon.length; i++) {
    const a = polygon[i], b = polygon[i + 1], left = (a[0] - origin[0]) * (b[1] - origin[1]), right = (a[1] - origin[1]) * (b[0] - origin[0]);
    sum += left - right; magnitude += Math.abs(left) + Math.abs(right);
  }
  // Includes subtraction/product/determinant and summation roundoff, plus the
  // absolute underflow allowance. An uncertain result never counts as zero.
  const error = (16 + 8 * polygon.length) * Number.EPSILON * magnitude + 8 * polygon.length * Number.MIN_VALUE;
  if (Number.isFinite(sum) && Number.isFinite(error) && Math.abs(sum) > error) return sum < 0 ? -1 : 1;
  const parts = polygon.map(point => point.map(binary64Dyadic));
  let exponent = 0;
  for (const point of parts) for (const part of point) exponent = Math.max(exponent, part.k);
  const integers = parts.map(point => point.map(part => part.m << BigInt(exponent - part.k))), first = integers[0];
  let exact = 0n;
  for (let i = 1; i + 1 < integers.length; i++) {
    const a = integers[i], b = integers[i + 1];
    exact += (a[0] - first[0]) * (b[1] - first[1]) - (a[1] - first[1]) * (b[0] - first[0]);
  }
  return exact < 0n ? -1 : exact > 0n ? 1 : 0;
}

/** Repair only a zero-signed-area world ring mapped from a certified convex piece.
 * The caller supplies vertices from its affine multiply/add, not arbitrary input.
 * Convex hulls of matched vertex sets differ by at most their largest vertex
 * rounding displacement (Hausdorff distance). No point or padding is invented.
 */
export function roundedZeroAreaHull<T extends readonly [number, number]>(source: readonly (readonly [number, number])[], represented: readonly T[], charge: (work: number) => void): T[] {
  const turn = (a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]) => { charge(3); return polygonAreaSign([a, b, c]); };
  const a = represented[0], b = represented.find(point => point[0] !== a[0] || point[1] !== a[1]);
  if (!b || represented.every(point => turn(a, b, point) === 0)) return [];
  charge(source.length);
  const sourceSign = polygonAreaSign(source);
  if (sourceSign === 0) throw new RangeError('A noncollinear rounded zero-area ring has no nondegenerate convex source.');
  // All-edge/all-vertex, rather than adjacent turns alone: a star can have
  // consistent local turns while its source is still self-intersecting.
  for (let i = 0; i < source.length; i++) for (const point of source) {
    if (turn(source[i], source[(i + 1) % source.length], point) * sourceSign < 0) throw new RangeError('A noncollinear rounded zero-area ring has a nonconvex source.');
  }
  charge(represented.length);
  const sorted = [...represented].sort((p, q) => { charge(1); return p[0] - q[0] || p[1] - q[1]; });
  const distinct = sorted.filter((point, i) => !i || point[0] !== sorted[i - 1][0] || point[1] !== sorted[i - 1][1]);
  const lower: T[] = [], upper: T[] = [];
  for (const point of distinct) {
    while (lower.length > 1 && turn(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }
  for (let i = distinct.length - 1; i >= 0; i--) {
    const point = distinct[i];
    while (upper.length > 1 && turn(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop(); upper.pop(); return lower.concat(upper);
}

/** Remove exact zero-winding backtracks from generated fill output only.
 * A path B->A->B contributes an edge and its inverse; removing that spur changes
 * no nonzero fill region. Coordinates, nonzero loops and manual input validation
 * stay unchanged. Every pass is charged, and each repair strictly removes vertices.
 */
export function removeExactPolygonSpurs<T extends readonly [number, number]>(polygon: readonly T[], charge: (work: number) => void): T[] {
  const same = (a: T, b: T) => a[0] === b[0] && a[1] === b[1];
  const distinct = (points: readonly T[]): T[] => {
    charge(points.length);
    const result: T[] = [];
    for (const point of points) if (!result.length || !same(result[result.length - 1], point)) result.push(point);
    if (result.length > 1 && same(result[0], result[result.length - 1])) result.pop();
    return result;
  };
  let result = distinct(polygon);
  for (;;) {
    const n = result.length; if (n < 3) return result;
    charge(3 * n);
    let spur = -1;
    for (let i = 0; i < n; i++) if (same(result[(i + n - 1) % n], result[(i + 1) % n])) { spur = i; break; }
    if (spur === -1) return result;
    charge(n); // Array compaction and the following exact duplicate pass.
    result.splice(spur, 1); result = distinct(result);
  }
}
