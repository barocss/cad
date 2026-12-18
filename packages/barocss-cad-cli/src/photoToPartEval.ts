export type PhotoPartDifficulty = 'simple' | 'bracket' | 'housing';

export type PhotoPartBlocker =
  | 'dimension_estimation'
  | 'curved_surface_sketch'
  | 'reference_selection'
  | 'history_propagation'
  | 'visual_mismatch';

export interface PhotoToPartCaseResult {
  readonly caseId: string;
  readonly difficulty: PhotoPartDifficulty;
  readonly featureCount: number;
  readonly compareError: number;
  readonly maxAllowedError: number;
  readonly historyPropagated: boolean;
  readonly blocker?: PhotoPartBlocker;
}

export interface PhotoToPartTierSummary {
  readonly total: number;
  readonly completed: number;
  readonly completionRate: number;
  readonly avgFeatureCount: number;
  readonly avgCompareError: number;
}

export interface PhotoToPartEvaluationReport {
  readonly total: number;
  readonly completed: number;
  readonly completionRate: number;
  readonly avgFeatureCount: number;
  readonly avgCompareError: number;
  readonly byDifficulty: Readonly<Record<PhotoPartDifficulty, PhotoToPartTierSummary>>;
  readonly blockerCounts: readonly { readonly blocker: PhotoPartBlocker; readonly count: number }[];
}

function getTierAcc(
  tierAcc: Record<PhotoPartDifficulty, { total: number; completed: number; featSum: number; errSum: number }>,
  difficulty: unknown,
): { total: number; completed: number; featSum: number; errSum: number } | null {
  switch (difficulty) {
    case 'simple':
      return tierAcc.simple;
    case 'bracket':
      return tierAcc.bracket;
    case 'housing':
      return tierAcc.housing;
    default:
      return null;
  }
}

function isBlocker(value: unknown): value is PhotoPartBlocker {
  return (
    value === 'dimension_estimation' ||
    value === 'curved_surface_sketch' ||
    value === 'reference_selection' ||
    value === 'history_propagation' ||
    value === 'visual_mismatch'
  );
}

/**
 * Evaluates a corpus of photo-to-parametric-part runs, tracking completion rate,
 * feature count, visual compare error, difficulty tiers, and blocker counts.
 */
export function evaluatePhotoToPartCorpus(
  cases: readonly PhotoToPartCaseResult[],
): PhotoToPartEvaluationReport {
  if (!Array.isArray(cases)) {
    throw new RangeError('photo-to-part corpus cases must be an array');
  }

  const tierAcc: Record<PhotoPartDifficulty, { total: number; completed: number; featSum: number; errSum: number }> = {
    simple: { total: 0, completed: 0, featSum: 0, errSum: 0 },
    bracket: { total: 0, completed: 0, featSum: 0, errSum: 0 },
    housing: { total: 0, completed: 0, featSum: 0, errSum: 0 },
  };
  const blockerMap = new Map<PhotoPartBlocker, number>();

  let completed = 0;
  let totalFeatures = 0;
  let totalError = 0;

  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i];
    if (!c || typeof c !== 'object') {
      throw new RangeError(`cases[${i}] must be an object`);
    }
    if (typeof c.caseId !== 'string' || c.caseId.length === 0) {
      throw new RangeError(`cases[${i}].caseId must be a non-empty string`);
    }
    const tier = getTierAcc(tierAcc, c.difficulty);
    if (!tier) {
      throw new RangeError(`cases[${i}].difficulty is unsupported: ${String(c.difficulty)}`);
    }
    if (!Number.isInteger(c.featureCount) || c.featureCount < 0) {
      throw new RangeError(`cases[${i}].featureCount must be a non-negative integer`);
    }
    if (typeof c.compareError !== 'number' || !Number.isFinite(c.compareError) || c.compareError < 0) {
      throw new RangeError(`cases[${i}].compareError must be a finite non-negative number`);
    }
    if (typeof c.maxAllowedError !== 'number' || !Number.isFinite(c.maxAllowedError) || c.maxAllowedError <= 0) {
      throw new RangeError(`cases[${i}].maxAllowedError must be a finite positive number`);
    }

    const ok = c.historyPropagated && c.compareError <= c.maxAllowedError && c.featureCount > 0;
    tier.total += 1;
    tier.featSum += c.featureCount;
    tier.errSum += c.compareError;

    totalFeatures += c.featureCount;
    totalError += c.compareError;

    if (ok) {
      completed += 1;
      tier.completed += 1;
    } else if (c.blocker !== undefined) {
      if (!isBlocker(c.blocker)) {
        throw new RangeError(`cases[${i}].blocker is unsupported: ${String(c.blocker)}`);
      }
      blockerMap.set(c.blocker, (blockerMap.get(c.blocker) ?? 0) + 1);
    }
  }

  const toSummary = (acc: { total: number; completed: number; featSum: number; errSum: number }): PhotoToPartTierSummary => ({
    total: acc.total,
    completed: acc.completed,
    completionRate: acc.total === 0 ? 0 : acc.completed / acc.total,
    avgFeatureCount: acc.total === 0 ? 0 : acc.featSum / acc.total,
    avgCompareError: acc.total === 0 ? 0 : acc.errSum / acc.total,
  });

  const total = cases.length;
  const blockerCounts = [...blockerMap.entries()]
    .map(([blocker, count]) => ({ blocker, count }))
    .sort((a, b) => b.count - a.count || a.blocker.localeCompare(b.blocker));

  return {
    total,
    completed,
    completionRate: total === 0 ? 0 : completed / total,
    avgFeatureCount: total === 0 ? 0 : totalFeatures / total,
    avgCompareError: total === 0 ? 0 : totalError / total,
    byDifficulty: {
      simple: toSummary(tierAcc.simple),
      bracket: toSummary(tierAcc.bracket),
      housing: toSummary(tierAcc.housing),
    },
    blockerCounts,
  };
}
