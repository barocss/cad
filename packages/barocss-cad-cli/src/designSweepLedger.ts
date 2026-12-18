// Pure-TypeScript outcome ledger entry builder and validator for design-sweep
// and optimization runs (#4787). Zero runtime imports.

export interface DesignSweepMetricSnapshot {
  readonly name: string;
  readonly value: number;
  readonly unit: string;
}

export interface DesignSweepLedgerInput {
  readonly runId: string;
  readonly toolName: 'optimize_goal_seek' | 'optimize_multivariate' | 'optimize_pareto_sweep';
  readonly baseRevision: number;
  readonly resultRevision: number;
  readonly beforeMetrics: readonly DesignSweepMetricSnapshot[];
  readonly afterMetrics: readonly DesignSweepMetricSnapshot[];
  readonly candidateCount: number;
  readonly paretoCount: number;
  readonly selectedCandidateId?: string;
}

export interface DesignSweepLedgerEntry extends DesignSweepLedgerInput {
  readonly evidenceHash: string;
  readonly improvedMetrics: readonly string[];
  readonly regressedMetrics: readonly string[];
}

function assertNonNegInt(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
}

function assertMetrics(metrics: readonly DesignSweepMetricSnapshot[], name: string): void {
  if (!Array.isArray(metrics)) {
    throw new RangeError(`${name} must be an array`);
  }
  for (let i = 0; i < metrics.length; i += 1) {
    const m = metrics[i];
    if (!m || typeof m !== 'object' || !m.name || typeof m.name !== 'string') {
      throw new RangeError(`${name}[${i}].name must be a non-empty string`);
    }
    if (typeof m.value !== 'number' || !Number.isFinite(m.value)) {
      throw new RangeError(`${name}[${i}].value must be finite`);
    }
    if (typeof m.unit !== 'string') {
      throw new RangeError(`${name}[${i}].unit must be a string`);
    }
  }
}

/**
 * Computes a deterministic 32-bit FNV-1a hex digest over the canonical ledger payload
 * so repeated runs with identical inputs produce the exact same evidence hash.
 */
export function computeSweepEvidenceHash(input: DesignSweepLedgerInput): string {
  const canonical = JSON.stringify({
    runId: input.runId,
    toolName: input.toolName,
    baseRevision: input.baseRevision,
    resultRevision: input.resultRevision,
    beforeMetrics: [...input.beforeMetrics].sort((a, b) => a.name.localeCompare(b.name)),
    afterMetrics: [...input.afterMetrics].sort((a, b) => a.name.localeCompare(b.name)),
    candidateCount: input.candidateCount,
    paretoCount: input.paretoCount,
    selectedCandidateId: input.selectedCandidateId ?? null,
  });

  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Validates and builds a deterministic outcome ledger entry for an optimization
 * or Pareto design-sweep run.
 */
export function createDesignSweepLedgerEntry(input: DesignSweepLedgerInput): DesignSweepLedgerEntry {
  if (!input.runId || typeof input.runId !== 'string') {
    throw new RangeError('runId must be a non-empty string');
  }
  assertNonNegInt(input.baseRevision, 'baseRevision');
  assertNonNegInt(input.resultRevision, 'resultRevision');
  assertNonNegInt(input.candidateCount, 'candidateCount');
  assertNonNegInt(input.paretoCount, 'paretoCount');
  if (input.paretoCount > input.candidateCount) {
    throw new RangeError('paretoCount cannot exceed candidateCount');
  }
  assertMetrics(input.beforeMetrics, 'beforeMetrics');
  assertMetrics(input.afterMetrics, 'afterMetrics');

  const beforeMap = new Map<string, number>();
  for (const m of input.beforeMetrics) {
    beforeMap.set(m.name, m.value);
  }

  const improvedMetrics: string[] = [];
  const regressedMetrics: string[] = [];
  for (const m of input.afterMetrics) {
    const prev = beforeMap.get(m.name);
    if (prev === undefined) continue;
    if (m.value < prev) {
      improvedMetrics.push(m.name);
    } else if (m.value > prev) {
      regressedMetrics.push(m.name);
    }
  }

  improvedMetrics.sort((a, b) => a.localeCompare(b));
  regressedMetrics.sort((a, b) => a.localeCompare(b));

  return {
    ...input,
    beforeMetrics: [...input.beforeMetrics],
    afterMetrics: [...input.afterMetrics],
    evidenceHash: computeSweepEvidenceHash(input),
    improvedMetrics,
    regressedMetrics,
  };
}
