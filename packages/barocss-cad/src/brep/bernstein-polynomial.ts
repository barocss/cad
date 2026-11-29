/** Elevate a vector-valued Bézier polynomial without changing its interval. */
export function elevateBernstein<T extends readonly number[]>(poles: readonly T[], degree: number): T[] {
  let result = [...poles];
  while (result.length <= degree) {
    const previous = result, n = previous.length;
    result = Array.from({ length: n + 1 }, (_, i) => i === 0 ? previous[0] : i === n ? previous[n - 1]
      : previous[i - 1].map((x, axis) => x * (i / n) + previous[i][axis] * (1 - i / n)) as unknown as T);
  }
  return result;
}

function binomial(n: number, k: number): number {
  let value = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) value = value * (n + 1 - i) / i;
  return value;
}

/** Multiply a vector-valued Bernstein polynomial by a scalar one on the same interval. */
export function multiplyBernstein<T extends readonly number[]>(vector: readonly T[], scalar: readonly number[]): T[] {
  const m = vector.length - 1, n = scalar.length - 1, dimension = vector[0].length;
  return Array.from({ length: m + n + 1 }, (_, k) => {
    const value = Array<number>(dimension).fill(0);
    for (let i = Math.max(0, k - n); i <= Math.min(m, k); i++) {
      const weight = scalar[k - i] * binomial(m, i) * binomial(n, k - i) / binomial(m + n, k);
      for (let axis = 0; axis < dimension; axis++) value[axis] += vector[i][axis] * weight;
    }
    return value as unknown as T;
  });
}
