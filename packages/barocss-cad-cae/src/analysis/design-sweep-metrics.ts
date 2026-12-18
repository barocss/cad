// Pluggable metric provider interface and deterministic outcome ledger records
// for parametric design sweeps (#4787). Pure TS, zero node:* imports.

export type SweepMetricDomain = 'geometry' | 'fea' | 'aero' | 'thermal' | 'custom';

export interface SweepMetricDescriptor {
  readonly key: string;
  readonly domain: SweepMetricDomain;
  readonly unit: string;
  readonly description?: string;
}

export interface SweepMetricValueMap {
  readonly [key: string]: number;
}

export interface SweepMetricProvider<TInput = unknown> {
  readonly id: string;
  readonly domain: SweepMetricDomain;
  readonly descriptors: readonly SweepMetricDescriptor[];
  evaluate(input: TInput): SweepMetricValueMap;
}

export interface StaticFeaMetricSnapshot {
  readonly maxVonMisesStressMPa: number;
  readonly yieldStrengthMPa?: number;
  readonly safetyFactor?: number;
  readonly maxDisplacementMm: number;
}

export interface SweepMetricDelta {
  readonly key: string;
  readonly baseline: number;
  readonly candidate: number;
  readonly delta: number;
  readonly deltaPercent: number | null;
}

export interface SweepOutcomeLedgerEntry {
  readonly schemaVersion: 1;
  readonly baselineRevision: string;
  readonly candidateRevision: string;
  readonly parameters: Readonly<Record<string, number | string>>;
  readonly baselineMetrics: SweepMetricValueMap;
  readonly candidateMetrics: SweepMetricValueMap;
  readonly deltas: readonly SweepMetricDelta[];
  readonly feasible: boolean;
  readonly evidenceHash: string;
  readonly recordedAt: string;
}

function assertFiniteMetric(key: string, value: number, providerId: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Metric "${key}" from provider "${providerId}" must be a finite number`);
  }
}

export const STATIC_FEA_METRIC_DESCRIPTORS: readonly SweepMetricDescriptor[] = [
  {
    key: 'fea.maxVonMisesStressMPa',
    domain: 'fea',
    unit: 'MPa',
    description: 'Maximum von Mises equivalent stress across the evaluated mesh',
  },
  {
    key: 'fea.minSafetyFactor',
    domain: 'fea',
    unit: 'ratio',
    description: 'Minimum yield safety factor (yieldStrength / maxVonMisesStress)',
  },
  {
    key: 'fea.maxDisplacementMm',
    domain: 'fea',
    unit: 'mm',
    description: 'Maximum nodal displacement magnitude',
  },
];

export function createStaticFeaMetricProvider(): SweepMetricProvider<StaticFeaMetricSnapshot> {
  return {
    id: 'static-fea',
    domain: 'fea',
    descriptors: STATIC_FEA_METRIC_DESCRIPTORS,
    evaluate(snapshot: StaticFeaMetricSnapshot): SweepMetricValueMap {
      assertFiniteMetric('fea.maxVonMisesStressMPa', snapshot.maxVonMisesStressMPa, 'static-fea');
      assertFiniteMetric('fea.maxDisplacementMm', snapshot.maxDisplacementMm, 'static-fea');

      let safetyFactor: number;
      if (snapshot.safetyFactor !== undefined) {
        safetyFactor = snapshot.safetyFactor;
      } else if (snapshot.yieldStrengthMPa !== undefined) {
        assertFiniteMetric('yieldStrengthMPa', snapshot.yieldStrengthMPa, 'static-fea');
        safetyFactor =
          snapshot.maxVonMisesStressMPa > 0
            ? snapshot.yieldStrengthMPa / snapshot.maxVonMisesStressMPa
            : Number.POSITIVE_INFINITY;
      } else {
        throw new Error('Static FEA snapshot requires either safetyFactor or yieldStrengthMPa');
      }

      if (!Number.isFinite(safetyFactor) || safetyFactor < 0) {
        throw new Error('Derived fea.minSafetyFactor must be a finite non-negative number');
      }

      return {
        'fea.maxVonMisesStressMPa': snapshot.maxVonMisesStressMPa,
        'fea.minSafetyFactor': safetyFactor,
        'fea.maxDisplacementMm': snapshot.maxDisplacementMm,
      };
    },
  };
}

export function composeSweepMetricProviders<TContext extends Readonly<Record<string, unknown>>>(
  providers: readonly SweepMetricProvider<unknown>[],
): SweepMetricProvider<TContext> {
  const seenKeys = new Set<string>();
  const descriptors: SweepMetricDescriptor[] = [];

  for (const provider of providers) {
    for (const desc of provider.descriptors) {
      if (seenKeys.has(desc.key)) {
        throw new Error(`Duplicate metric key "${desc.key}" across sweep metric providers`);
      }
      seenKeys.add(desc.key);
      descriptors.push(desc);
    }
  }

  return {
    id: providers.map((p) => p.id).join('+'),
    domain: 'custom',
    descriptors,
    evaluate(context: TContext): SweepMetricValueMap {
      const merged: Record<string, number> = {};
      for (const provider of providers) {
        const input = context[provider.id];
        if (input === undefined) {
          throw new Error(`Missing metric input for provider "${provider.id}"`);
        }
        const values = provider.evaluate(input);
        for (const [k, v] of Object.entries(values)) {
          assertFiniteMetric(k, v, provider.id);
          if (Object.prototype.hasOwnProperty.call(merged, k)) {
            throw new Error(`Duplicate evaluated metric key "${k}"`);
          }
          merged[k] = v;
        }
      }
      return merged;
    },
  };
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalStringify).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`;
}

function fnv1a64Hex(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

export function computeSweepEvidenceHash(payload: {
  readonly baselineRevision: string;
  readonly candidateRevision: string;
  readonly parameters: Readonly<Record<string, number | string>>;
  readonly baselineMetrics: SweepMetricValueMap;
  readonly candidateMetrics: SweepMetricValueMap;
  readonly feasible: boolean;
}): string {
  return fnv1a64Hex(canonicalStringify(payload));
}

export function buildSweepOutcomeLedgerEntry(options: {
  readonly baselineRevision: string;
  readonly candidateRevision: string;
  readonly parameters: Readonly<Record<string, number | string>>;
  readonly baselineMetrics: SweepMetricValueMap;
  readonly candidateMetrics: SweepMetricValueMap;
  readonly feasible: boolean;
  readonly recordedAt?: string;
}): SweepOutcomeLedgerEntry {
  const {
    baselineRevision,
    candidateRevision,
    parameters,
    baselineMetrics,
    candidateMetrics,
    feasible,
  } = options;

  if (!baselineRevision.trim() || !candidateRevision.trim()) {
    throw new Error('baselineRevision and candidateRevision must be non-empty strings');
  }

  const keys = Array.from(
    new Set([...Object.keys(baselineMetrics), ...Object.keys(candidateMetrics)]),
  ).sort();

  const deltas: SweepMetricDelta[] = [];
  for (const key of keys) {
    const base = baselineMetrics[key];
    const cand = candidateMetrics[key];
    if (base === undefined || cand === undefined) {
      throw new Error(`Metric "${key}" must exist in both baselineMetrics and candidateMetrics`);
    }
    assertFiniteMetric(key, base, 'baseline');
    assertFiniteMetric(key, cand, 'candidate');
    const delta = cand - base;
    const deltaPercent = base !== 0 ? (delta / Math.abs(base)) * 100 : null;
    deltas.push({ key, baseline: base, candidate: cand, delta, deltaPercent });
  }

  const evidenceHash = computeSweepEvidenceHash({
    baselineRevision,
    candidateRevision,
    parameters,
    baselineMetrics,
    candidateMetrics,
    feasible,
  });

  return {
    schemaVersion: 1,
    baselineRevision,
    candidateRevision,
    parameters,
    baselineMetrics,
    candidateMetrics,
    deltas,
    feasible,
    evidenceHash,
    recordedAt: options.recordedAt ?? new Date().toISOString(),
  };
}
