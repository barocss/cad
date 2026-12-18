export type Iso2768Class = 'f' | 'm' | 'c' | 'v';

interface Iso2768Row {
  readonly minInclusive: boolean;
  readonly minMm: number;
  readonly maxMm: number;
  readonly deviations: Readonly<Record<Iso2768Class, number | null>>;
}

/**
 * ISO 2768-1 Table 1: permissible symmetric deviations (±mm) for linear dimensions.
 */
const ISO_2768_LINEAR_TABLE: readonly Iso2768Row[] = Object.freeze([
  { minInclusive: true, minMm: 0.5, maxMm: 3, deviations: { f: 0.05, m: 0.1, c: 0.2, v: null } },
  { minInclusive: false, minMm: 3, maxMm: 6, deviations: { f: 0.05, m: 0.1, c: 0.3, v: 0.5 } },
  { minInclusive: false, minMm: 6, maxMm: 30, deviations: { f: 0.1, m: 0.2, c: 0.5, v: 1.0 } },
  { minInclusive: false, minMm: 30, maxMm: 120, deviations: { f: 0.15, m: 0.3, c: 0.8, v: 1.5 } },
  { minInclusive: false, minMm: 120, maxMm: 400, deviations: { f: 0.2, m: 0.5, c: 1.2, v: 2.5 } },
  { minInclusive: false, minMm: 400, maxMm: 1000, deviations: { f: 0.3, m: 0.8, c: 2.0, v: 4.0 } },
  { minInclusive: false, minMm: 1000, maxMm: 2000, deviations: { f: 0.5, m: 1.2, c: 3.0, v: 6.0 } },
  { minInclusive: false, minMm: 2000, maxMm: 4000, deviations: { f: null, m: 2.0, c: 4.0, v: 8.0 } },
]);

/**
 * Looks up the symmetric ISO 2768-1 linear tolerance (±mm) for a nominal dimension.
 */
export function lookupIso2768LinearTolerance(
  nominalMm: number,
  toleranceClass: Iso2768Class,
): number {
  if (!Number.isFinite(nominalMm) || nominalMm < 0.5 || nominalMm > 4000) {
    throw new RangeError(
      `nominalMm must be a finite number in [0.5, 4000] for ISO 2768-1, received ${nominalMm}`,
    );
  }
  const row = ISO_2768_LINEAR_TABLE.find((entry) => {
    const lowerOk = entry.minInclusive ? nominalMm >= entry.minMm : nominalMm > entry.minMm;
    return lowerOk && nominalMm <= entry.maxMm;
  });
  if (!row) {
    throw new RangeError(`No ISO 2768-1 linear tolerance band found for ${nominalMm} mm`);
  }
  const deviation = row.deviations[toleranceClass];
  if (deviation === null || deviation === undefined) {
    throw new RangeError(
      `ISO 2768-${toleranceClass} does not define a linear tolerance for ${nominalMm} mm`,
    );
  }
  return deviation;
}

/**
 * Formats a linear dimension callout with its ISO 2768-1 symmetric tolerance.
 */
export function formatIso2768Callout(
  nominalMm: number,
  toleranceClass: Iso2768Class,
): string {
  const deviation = lookupIso2768LinearTolerance(nominalMm, toleranceClass);
  return `${nominalMm} ±${deviation} (ISO 2768-${toleranceClass})`;
}
