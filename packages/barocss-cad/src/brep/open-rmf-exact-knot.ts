type Vector = bigint[];
type ProofArithmetic = {
  check(value: bigint): bigint;
  add(a: bigint, b: bigint): bigint;
  multiply(a: bigint, b: bigint): bigint;
};

export function sweepGcd(a: bigint, b: bigint, budget: ProofArithmetic): bigint {
  while (b) { const next = budget.check(a % b); a = b; b = next; }
  return a;
}

/** Exact insertion below degree multiplicity. All output vectors share one positive integer scale. */
export function insertExactSweepKnot(points: Vector[][], knots: bigint[], knot: bigint, degree: number, budget: ProofArithmetic) {
  const span = knots.findIndex((value, i) => value <= knot && knots[i + 1] > knot);
  const multiplicity = knots.filter(value => value === knot).length;
  const ratios = Array.from({ length: degree - multiplicity }, (_, j) => {
    const i = span - degree + 1 + j, numerator = knot - knots[i], denominator = knots[i + degree] - knots[i];
    const divisor = sweepGcd(numerator, denominator, budget);
    return { i, numerator: numerator / divisor, denominator: denominator / divisor };
  });
  const scale = ratios.reduce((value, ratio) =>
    budget.multiply(value / sweepGcd(value, ratio.denominator, budget), ratio.denominator), 1n);
  const result = points.map(track => Array.from({ length: track.length + 1 }, (_, i) => {
    const ratio = ratios.find(value => value.i === i);
    if (ratio) {
      const a = budget.multiply(ratio.numerator, scale / ratio.denominator), b = scale - a;
      return track[i].map((value, axis) => budget.add(budget.multiply(a, value), budget.multiply(b, track[i - 1][axis])));
    }
    return track[i <= span - degree ? i : i - 1].map(value => budget.multiply(value, scale));
  }));
  return { points: result, knots: [...knots.slice(0, span + 1), knot, ...knots.slice(span + 1)] };
}
