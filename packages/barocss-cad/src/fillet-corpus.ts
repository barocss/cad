import { isFiniteNum } from './core/kernel-ssot-utils.js';
/**
 * Parameterized fillet configuration corpus, coverage scoreboard, and CI ratchet.
 * Measures success rate and refusal-code distribution across geometric axes and
 * supports promoting rescue case bundles into the regression corpus.
 */

export const FILLET_CORPUS_SCHEMA = 'barocss-fillet-corpus-scoreboard' as const;
export const FILLET_CORPUS_VERSION = 1 as const;

export type FilletConvexity = 'convex' | 'concave' | 'mixed';
export type AdjacentFaceKind = 'plane' | 'cylinder' | 'sphere' | 'torus' | 'freeform';
export type RadiusToWidthBucket = 'small' | 'medium' | 'large' | 'limit';

export interface FilletCorpusAxes {
  readonly convexity: FilletConvexity;
  readonly cornerValence: number;
  readonly adjacentFaceKinds: readonly AdjacentFaceKind[];
  readonly radiusToWidthRatio: RadiusToWidthBucket;
  readonly chainLength: number;
  readonly tangentAdjacent: boolean;
}

export interface FilletCorpusCase {
  readonly id: string;
  readonly label: string;
  readonly axes: FilletCorpusAxes;
  readonly radiusMm?: number;
  readonly widthMm?: number;
  readonly sourceRef?: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface FilletCaseExecution {
  readonly ok: boolean;
  readonly valid?: boolean;
  readonly maxTangentError?: number;
  readonly refusalCode?: string;
  readonly message?: string;
}

export interface FilletCorpusCaseResult {
  readonly id: string;
  readonly ok: boolean;
  readonly valid: boolean;
  readonly maxTangentError: number | null;
  readonly refusalCode: string | null;
  readonly durationMs: number;
  readonly axes: FilletCorpusAxes;
}

export interface AxisBucketStat {
  total: number;
  passed: number;
  failed: number;
  successRate: number;
}

export interface FilletCorpusScoreboard {
  readonly schema: typeof FILLET_CORPUS_SCHEMA;
  readonly version: typeof FILLET_CORPUS_VERSION;
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly successRate: number;
  readonly refusalCounts: Readonly<Record<string, number>>;
  readonly byAxis: {
    readonly convexity: Readonly<Record<string, AxisBucketStat>>;
    readonly cornerValence: Readonly<Record<string, AxisBucketStat>>;
    readonly adjacentFaceKind: Readonly<Record<string, AxisBucketStat>>;
    readonly radiusToWidthRatio: Readonly<Record<string, AxisBucketStat>>;
    readonly tangentAdjacent: Readonly<Record<string, AxisBucketStat>>;
  };
  readonly cases: readonly FilletCorpusCaseResult[];
  readonly durationMs: number;
}

export interface FilletCorpusRatchetOptions {
  readonly maxSuccessRateDrop?: number;
  readonly maxRefusalSpike?: number;
}

export interface FilletCorpusRatchetResult {
  readonly ok: boolean;
  readonly successRateDelta: number;
  readonly regressions: readonly string[];
  readonly regressedCases: readonly string[];
}

export const DEFAULT_FILLET_CORPUS: readonly FilletCorpusCase[] = Object.freeze([
  {
    id: 'box-convex-single-plane',
    label: 'Convex single edge between planes (small ratio)',
    axes: {
      convexity: 'convex',
      cornerValence: 2,
      adjacentFaceKinds: ['plane', 'plane'],
      radiusToWidthRatio: 'small',
      chainLength: 1,
      tangentAdjacent: false,
    },
    radiusMm: 2,
    widthMm: 40,
  },
  {
    id: 'box-convex-corner-v3-plane',
    label: 'Convex 3-edge corner between planes (medium ratio)',
    axes: {
      convexity: 'convex',
      cornerValence: 3,
      adjacentFaceKinds: ['plane', 'plane'],
      radiusToWidthRatio: 'medium',
      chainLength: 3,
      tangentAdjacent: false,
    },
    radiusMm: 6,
    widthMm: 30,
  },
  {
    id: 'l-bracket-concave-plane',
    label: 'Concave inside edge on L-bracket',
    axes: {
      convexity: 'concave',
      cornerValence: 2,
      adjacentFaceKinds: ['plane', 'plane'],
      radiusToWidthRatio: 'small',
      chainLength: 1,
      tangentAdjacent: false,
    },
    radiusMm: 3,
    widthMm: 25,
  },
  {
    id: 'boss-concave-plane-cylinder',
    label: 'Concave fillet at plane-cylinder junction',
    axes: {
      convexity: 'concave',
      cornerValence: 2,
      adjacentFaceKinds: ['plane', 'cylinder'],
      radiusToWidthRatio: 'medium',
      chainLength: 2,
      tangentAdjacent: true,
    },
    radiusMm: 4,
    widthMm: 20,
  },
  {
    id: 'cross-junction-mixed-v4',
    label: 'Mixed 4-edge vertex junction',
    axes: {
      convexity: 'mixed',
      cornerValence: 4,
      adjacentFaceKinds: ['plane', 'cylinder'],
      radiusToWidthRatio: 'small',
      chainLength: 4,
      tangentAdjacent: true,
    },
    radiusMm: 1.5,
    widthMm: 20,
  },
  {
    id: 'dome-convex-plane-sphere',
    label: 'Convex blend between plane and sphere',
    axes: {
      convexity: 'convex',
      cornerValence: 2,
      adjacentFaceKinds: ['plane', 'sphere'],
      radiusToWidthRatio: 'medium',
      chainLength: 2,
      tangentAdjacent: true,
    },
    radiusMm: 3,
    widthMm: 18,
  },
  {
    id: 'collar-concave-cylinder-torus',
    label: 'Concave blend between cylinder and torus',
    axes: {
      convexity: 'concave',
      cornerValence: 2,
      adjacentFaceKinds: ['cylinder', 'torus'],
      radiusToWidthRatio: 'large',
      chainLength: 2,
      tangentAdjacent: true,
    },
    radiusMm: 5,
    widthMm: 14,
  },
  {
    id: 'loft-freeform-limit-ratio',
    label: 'Freeform adjacent face near limit radius ratio',
    axes: {
      convexity: 'convex',
      cornerValence: 3,
      adjacentFaceKinds: ['plane', 'freeform'],
      radiusToWidthRatio: 'limit',
      chainLength: 3,
      tangentAdjacent: false,
    },
    radiusMm: 9,
    widthMm: 12,
  },
]);

function recordBucket(map: Record<string, AxisBucketStat>, key: string, passed: boolean): void {
  let entry = map[key];
  if (!entry) {
    entry = { total: 0, passed: 0, failed: 0, successRate: 0 };
    map[key] = entry;
  }
  entry.total += 1;
  if (passed) entry.passed += 1;
  else entry.failed += 1;
  entry.successRate = entry.total > 0 ? entry.passed / entry.total : 0;
}

/** Execute every corpus case through `runner` and produce a coverage scoreboard. */
export async function evaluateFilletCorpus(
  cases: readonly FilletCorpusCase[],
  runner: (corpusCase: FilletCorpusCase) => FilletCaseExecution | Promise<FilletCaseExecution>,
): Promise<FilletCorpusScoreboard> {
  const suiteStart = Date.now();
  const results: FilletCorpusCaseResult[] = [];
  const refusalCounts: Record<string, number> = {};
  const byAxis = {
    convexity: {} as Record<string, AxisBucketStat>,
    cornerValence: {} as Record<string, AxisBucketStat>,
    adjacentFaceKind: {} as Record<string, AxisBucketStat>,
    radiusToWidthRatio: {} as Record<string, AxisBucketStat>,
    tangentAdjacent: {} as Record<string, AxisBucketStat>,
  };

  let passed = 0;
  let failed = 0;

  for (const corpusCase of cases) {
    const t0 = Date.now();
    let exec: FilletCaseExecution;
    try {
      exec = await runner(corpusCase);
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error && typeof (error as { code: unknown }).code === 'string'
          ? (error as { code: string }).code
          : 'UNHANDLED_ERROR';
      exec = {
        ok: false,
        valid: false,
        refusalCode: code,
        message: error instanceof Error ? error.message : String(error),
      };
    }
    const durationMs = Math.max(0, Date.now() - t0);
    const valid = exec.valid !== undefined ? Boolean(exec.valid) : Boolean(exec.ok);
    const ok = Boolean(exec.ok) && valid;
    let refusalCode: string | null = null;
    if (ok) {
      passed += 1;
    } else {
      failed += 1;
      const code = exec.refusalCode ?? 'UNKNOWN_REFUSAL';
      refusalCode = code;
      refusalCounts[code] = (refusalCounts[code] ?? 0) + 1;
    }

    const { axes } = corpusCase;
    recordBucket(byAxis.convexity, axes.convexity, ok);
    recordBucket(byAxis.cornerValence, String(axes.cornerValence), ok);
    for (const faceKind of new Set(axes.adjacentFaceKinds)) {
      recordBucket(byAxis.adjacentFaceKind, faceKind, ok);
    }
    recordBucket(byAxis.radiusToWidthRatio, axes.radiusToWidthRatio, ok);
    recordBucket(byAxis.tangentAdjacent, String(axes.tangentAdjacent), ok);

    results.push({
      id: corpusCase.id,
      ok,
      valid,
      maxTangentError:
        isFiniteNum(exec.maxTangentError)
          ? exec.maxTangentError
          : null,
      refusalCode,
      durationMs,
      axes,
    });
  }

  const total = results.length;
  return {
    schema: FILLET_CORPUS_SCHEMA,
    version: FILLET_CORPUS_VERSION,
    total,
    passed,
    failed,
    successRate: total > 0 ? passed / total : 0,
    refusalCounts,
    byAxis,
    cases: results,
    durationMs: Math.max(0, Date.now() - suiteStart),
  };
}

/** Compare a current scoreboard against a recorded baseline and fail on regressions. */
export function evaluateFilletCorpusRatchet(
  baseline: Pick<FilletCorpusScoreboard, 'successRate' | 'refusalCounts' | 'cases'>,
  current: Pick<FilletCorpusScoreboard, 'successRate' | 'refusalCounts' | 'cases'>,
  options: FilletCorpusRatchetOptions = {},
): FilletCorpusRatchetResult {
  const maxSuccessRateDrop = options.maxSuccessRateDrop ?? 0;
  const maxRefusalSpike = options.maxRefusalSpike ?? 0;
  const regressions: string[] = [];
  const regressedCases: string[] = [];

  const successRateDelta = current.successRate - baseline.successRate;
  if (successRateDelta < -maxSuccessRateDrop - 1e-12) {
    regressions.push(
      `successRate dropped from ${(baseline.successRate * 100).toFixed(1)}% to ${(current.successRate * 100).toFixed(1)}%`,
    );
  }

  const allCodes = new Set([
    ...Object.keys(baseline.refusalCounts ?? {}),
    ...Object.keys(current.refusalCounts ?? {}),
  ]);
  for (const code of allCodes) {
    const prev = baseline.refusalCounts?.[code] ?? 0;
    const next = current.refusalCounts?.[code] ?? 0;
    if (next > prev + maxRefusalSpike) {
      regressions.push(`refusal code "${code}" increased from ${prev} to ${next}`);
    }
  }

  const baseById = new Map((baseline.cases ?? []).map(c => [c.id, c]));
  for (const curr of current.cases ?? []) {
    const prev = baseById.get(curr.id);
    if (prev && prev.ok && !curr.ok) {
      regressedCases.push(curr.id);
      regressions.push(`case "${curr.id}" regressed (${curr.refusalCode ?? 'UNKNOWN_REFUSAL'})`);
    }
  }

  return {
    ok: regressions.length === 0,
    successRateDelta,
    regressions,
    regressedCases,
  };
}

/** Promote a rescue case bundle into the fillet corpus (deduplicating by case id). */
export function promoteRescueCaseToCorpus(
  cases: readonly FilletCorpusCase[],
  entry: FilletCorpusCase,
): FilletCorpusCase[] {
  if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) {
    throw new Error('Promoted corpus case requires a non-empty id.');
  }
  if (cases.some(c => c.id === entry.id)) {
    return [...cases];
  }
  return [...cases, entry];
}
