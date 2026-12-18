export type ReferenceKind = 'mate' | 'dimension' | 'drawing' | 'feature';

export type ReferenceOutcome = 'survived' | 'rematched' | 'broken';

export interface HistoryEditReferenceCase {
  readonly caseId: string;
  readonly editOp: string;
  readonly kind: ReferenceKind;
  readonly beforeSig: string;
  readonly afterSig: string | null;
  readonly rematchedViaFallback?: boolean;
  readonly bypassedSigRefresh?: boolean;
  readonly failureReason?: string;
}

export interface FailureBucketSummary {
  readonly failureReason: string;
  readonly count: number;
  readonly caseIds: readonly string[];
  readonly sigBypassCount: number;
}

export interface ReferenceSurvivalReport {
  readonly total: number;
  readonly survived: number;
  readonly rematched: number;
  readonly broken: number;
  readonly survivalRate: number;
  readonly strictSurvivalRate: number;
  readonly sigBypassCount: number;
  readonly byKind: Readonly<Record<ReferenceKind, { readonly total: number; readonly survived: number; readonly rematched: number; readonly broken: number }>>;
  readonly failureBuckets: readonly FailureBucketSummary[];
}

function getKindBucket(
  byKind: Record<ReferenceKind, { total: number; survived: number; rematched: number; broken: number }>,
  kind: unknown,
): { total: number; survived: number; rematched: number; broken: number } | null {
  switch (kind) {
    case 'mate':
      return byKind.mate;
    case 'dimension':
      return byKind.dimension;
    case 'drawing':
      return byKind.drawing;
    case 'feature':
      return byKind.feature;
    default:
      return null;
  }
}

function classifyOutcome(entry: HistoryEditReferenceCase): ReferenceOutcome {
  if (entry.afterSig === null || entry.afterSig.length === 0) {
    return 'broken';
  }
  if (entry.afterSig === entry.beforeSig && !entry.rematchedViaFallback) {
    return 'survived';
  }
  return 'rematched';
}

/**
 * Evaluates a corpus of history-edit reference checks, classifying each reference
 * as survived, rematched, or broken, and grouping broken cases by failure reason.
 */
export function evaluateReferenceSurvivalCorpus(
  cases: readonly HistoryEditReferenceCase[],
): ReferenceSurvivalReport {
  if (!Array.isArray(cases)) {
    throw new RangeError('reference survival corpus cases must be an array');
  }

  let survived = 0;
  let rematched = 0;
  let broken = 0;
  let sigBypassCount = 0;

  const byKind: Record<ReferenceKind, { total: number; survived: number; rematched: number; broken: number }> = {
    mate: { total: 0, survived: 0, rematched: 0, broken: 0 },
    dimension: { total: 0, survived: 0, rematched: 0, broken: 0 },
    drawing: { total: 0, survived: 0, rematched: 0, broken: 0 },
    feature: { total: 0, survived: 0, rematched: 0, broken: 0 },
  };

  const buckets = new Map<string, { caseIds: string[]; sigBypassCount: number }>();

  for (let i = 0; i < cases.length; i += 1) {
    const entry = cases[i];
    if (!entry || typeof entry !== 'object') {
      throw new RangeError(`cases[${i}] must be an object`);
    }
    if (typeof entry.caseId !== 'string' || entry.caseId.length === 0) {
      throw new RangeError(`cases[${i}].caseId must be a non-empty string`);
    }
    if (typeof entry.beforeSig !== 'string' || entry.beforeSig.length === 0) {
      throw new RangeError(`cases[${i}].beforeSig must be a non-empty string`);
    }
    const kindBucket = getKindBucket(byKind, entry.kind);
    if (!kindBucket) {
      throw new RangeError(`cases[${i}].kind is unsupported: ${String(entry.kind)}`);
    }
    const outcome = classifyOutcome(entry);
    kindBucket.total += 1;
    kindBucket[outcome] += 1;

    if (outcome === 'survived') survived += 1;
    else if (outcome === 'rematched') rematched += 1;
    else broken += 1;

    if (entry.bypassedSigRefresh) {
      sigBypassCount += 1;
    }

    if (outcome === 'broken') {
      const reason = entry.failureReason && entry.failureReason.length > 0 ? entry.failureReason : 'unspecified';
      const existing = buckets.get(reason);
      if (existing) {
        existing.caseIds.push(entry.caseId);
        if (entry.bypassedSigRefresh) existing.sigBypassCount += 1;
      } else {
        buckets.set(reason, {
          caseIds: [entry.caseId],
          sigBypassCount: entry.bypassedSigRefresh ? 1 : 0,
        });
      }
    }
  }

  const total = cases.length;
  const failureBuckets: FailureBucketSummary[] = [...buckets.entries()]
    .map(([failureReason, data]) => ({
      failureReason,
      count: data.caseIds.length,
      caseIds: [...data.caseIds].sort((a, b) => a.localeCompare(b)),
      sigBypassCount: data.sigBypassCount,
    }))
    .sort((a, b) => b.count - a.count || a.failureReason.localeCompare(b.failureReason));

  return {
    total,
    survived,
    rematched,
    broken,
    survivalRate: total === 0 ? 1 : (survived + rematched) / total,
    strictSurvivalRate: total === 0 ? 1 : survived / total,
    sigBypassCount,
    byKind,
    failureBuckets,
  };
}
