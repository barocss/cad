// Rescue case collection, privacy-safe sanitization, clustering/ranking,
// promotion workflow tracking, and custom-solver migration planning (#4606).
// Complements #3596 shadow-harness promotion gate (front-end collection/discovery
// and back-end replacement after promotion).

export const RESCUE_REPORT_SCHEMA = 'barocss-rescue-report' as const;
export const RESCUE_REPORT_VERSION = 1 as const;

export const PROMOTION_STAGES = [
  'pattern-identified',
  'corpus-case-added',
  'candidate-implemented',
  'shadow-compared',
  'corpus-certified',
  'promoted-to-kernel',
] as const;

export type PromotionStage = (typeof PROMOTION_STAGES)[number];

/** Privacy-safe geometric feature summary (no raw user document contents). */
export interface RescueConfigAxes {
  readonly opKind: string;
  readonly convexity?: 'convex' | 'concave' | 'mixed';
  readonly cornerValence?: number;
  readonly adjacentFaceKinds?: readonly string[];
  readonly radiusToWidthRatio?: string;
}

export interface RescueReportInput {
  readonly id: string;
  readonly refusalCode: string;
  readonly configAxes: RescueConfigAxes;
  readonly solverHash: string;
  readonly succeeded: boolean;
  readonly corpusCaseId?: string;
  readonly recordedAt?: string;
}

export interface SanitizedRescueReport {
  readonly schema: typeof RESCUE_REPORT_SCHEMA;
  readonly version: typeof RESCUE_REPORT_VERSION;
  readonly id: string;
  readonly refusalCode: string;
  readonly configAxes: RescueConfigAxes;
  readonly solverHash: string;
  readonly succeeded: boolean;
  readonly corpusCaseId?: string;
  readonly recordedAt: string;
}

export interface RescuePatternCluster {
  readonly patternKey: string;
  readonly refusalCode: string;
  readonly configAxes: RescueConfigAxes;
  readonly occurrences: number;
  readonly successes: number;
  readonly successRate: number;
  readonly uniqueSolverHashes: readonly string[];
  readonly payoffScore: number;
  readonly reportIds: readonly string[];
}

export interface PromotionStageRecord {
  readonly stage: PromotionStage;
  readonly status: 'pending' | 'done';
  readonly artifactRef?: string;
  readonly completedAt?: string;
}

export interface PromotionWorkflow {
  readonly patternKey: string;
  readonly refusalCode: string;
  readonly currentStage: PromotionStage;
  readonly completed: boolean;
  readonly stages: readonly PromotionStageRecord[];
}

export interface CustomSolverFeatureRef {
  readonly featureId: string;
  readonly solverHash: string;
  readonly opKind: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface SolverMigrationEntry {
  readonly featureId: string;
  readonly fromSolverHash: string;
  readonly toOpKind: string;
  readonly preservedParams: Readonly<Record<string, unknown>>;
}

export interface SolverMigrationPlan {
  readonly solverHash: string;
  readonly targetOpKind: string;
  readonly totalCandidates: number;
  readonly entries: readonly SolverMigrationEntry[];
}

/**
 * Strip any extra fields (such as raw document content or geometry payloads) so
 * only structured refusal metadata, configuration axes, and solver hashes are stored.
 */
export function sanitizeRescueReport(input: RescueReportInput): SanitizedRescueReport {
  if (!input.id.trim()) throw new Error('Rescue report id must be non-empty.');
  if (!input.refusalCode.trim()) throw new Error('Rescue report refusalCode must be non-empty.');
  if (!input.solverHash.trim()) throw new Error('Rescue report solverHash must be non-empty.');
  if (!input.configAxes?.opKind?.trim()) throw new Error('Rescue report configAxes.opKind must be non-empty.');

  const sortedFaces = input.configAxes.adjacentFaceKinds
    ? [...new Set(input.configAxes.adjacentFaceKinds)].sort()
    : undefined;

  return {
    schema: RESCUE_REPORT_SCHEMA,
    version: RESCUE_REPORT_VERSION,
    id: input.id.trim(),
    refusalCode: input.refusalCode.trim(),
    configAxes: {
      opKind: input.configAxes.opKind.trim(),
      ...(input.configAxes.convexity ? { convexity: input.configAxes.convexity } : {}),
      ...(input.configAxes.cornerValence !== undefined ? { cornerValence: input.configAxes.cornerValence } : {}),
      ...(sortedFaces ? { adjacentFaceKinds: sortedFaces } : {}),
      ...(input.configAxes.radiusToWidthRatio ? { radiusToWidthRatio: input.configAxes.radiusToWidthRatio } : {}),
    },
    solverHash: input.solverHash.trim(),
    succeeded: Boolean(input.succeeded),
    ...(input.corpusCaseId ? { corpusCaseId: input.corpusCaseId } : {}),
    recordedAt: input.recordedAt ?? new Date().toISOString(),
  };
}

/** Append a sanitized rescue report to an immutable ledger array (deduplicating by id). */
export function collectRescueReport(
  ledger: readonly SanitizedRescueReport[],
  input: RescueReportInput,
): SanitizedRescueReport[] {
  const sanitized = sanitizeRescueReport(input);
  if (ledger.some(r => r.id === sanitized.id)) {
    return [...ledger];
  }
  return [...ledger, sanitized];
}

function buildPatternKey(refusalCode: string, axes: RescueConfigAxes): string {
  const faces = (axes.adjacentFaceKinds ?? []).join('+');
  return [
    refusalCode,
    axes.opKind,
    axes.convexity ?? '*',
    axes.cornerValence !== undefined ? `v${axes.cornerValence}` : 'v*',
    faces || '*',
    axes.radiusToWidthRatio ?? '*',
  ].join('|');
}

/** Cluster rescue reports by refusal code + configuration axes and rank by generalization payoff. */
export function clusterRescueReports(
  reports: readonly SanitizedRescueReport[],
): RescuePatternCluster[] {
  const groups = new Map<string, {
    refusalCode: string;
    configAxes: RescueConfigAxes;
    occurrences: number;
    successes: number;
    solverHashes: Set<string>;
    reportIds: string[];
  }>();

  for (const report of reports) {
    const key = buildPatternKey(report.refusalCode, report.configAxes);
    let group = groups.get(key);
    if (!group) {
      group = {
        refusalCode: report.refusalCode,
        configAxes: report.configAxes,
        occurrences: 0,
        successes: 0,
        solverHashes: new Set<string>(),
        reportIds: [],
      };
      groups.set(key, group);
    }
    group.occurrences += 1;
    if (report.succeeded) group.successes += 1;
    group.solverHashes.add(report.solverHash);
    group.reportIds.push(report.id);
  }

  return [...groups.entries()]
    .map(([patternKey, g]) => {
      const successRate = g.occurrences > 0 ? g.successes / g.occurrences : 0;
      const payoffScore = g.occurrences * (0.5 + 0.5 * successRate);
      return {
        patternKey,
        refusalCode: g.refusalCode,
        configAxes: g.configAxes,
        occurrences: g.occurrences,
        successes: g.successes,
        successRate,
        uniqueSolverHashes: [...g.solverHashes].sort(),
        payoffScore,
        reportIds: g.reportIds,
      };
    })
    .sort((a, b) => {
      if (b.payoffScore !== a.payoffScore) return b.payoffScore - a.payoffScore;
      if (b.occurrences !== a.occurrences) return b.occurrences - a.occurrences;
      return a.patternKey.localeCompare(b.patternKey);
    });
}

/** Build a promotion workflow linking artifacts from pattern discovery through kernel promotion. */
export function buildPromotionWorkflow(
  pattern: Pick<RescuePatternCluster, 'patternKey' | 'refusalCode'>,
  artifacts: Partial<Record<PromotionStage, { readonly artifactRef: string; readonly completedAt?: string }>>,
): PromotionWorkflow {
  const stages: PromotionStageRecord[] = PROMOTION_STAGES.map(stage => {
    const entry = artifacts[stage];
    if (entry?.artifactRef) {
      return {
        stage,
        status: 'done',
        artifactRef: entry.artifactRef,
        ...(entry.completedAt ? { completedAt: entry.completedAt } : {}),
      };
    }
    return { stage, status: 'pending' };
  });

  const lastDoneIdx = stages.reduce((acc, s, idx) => (s.status === 'done' ? idx : acc), -1);
  const completed = stages.every(s => s.status === 'done');
  const currentStage = completed
    ? 'promoted-to-kernel'
    : (stages[Math.max(0, lastDoneIdx + 1)]?.stage ?? 'pattern-identified');

  return {
    patternKey: pattern.patternKey,
    refusalCode: pattern.refusalCode,
    currentStage,
    completed,
    stages,
  };
}

/**
 * Plan replacing part-specific custom solver features matching `solverHash`
 * with the promoted general-purpose kernel operation.
 */
export function planSolverFeatureMigration(
  features: readonly CustomSolverFeatureRef[],
  solverHash: string,
  targetOpKind: string,
): SolverMigrationPlan {
  const matching = features.filter(f => f.solverHash === solverHash);
  return {
    solverHash,
    targetOpKind,
    totalCandidates: matching.length,
    entries: matching.map(f => ({
      featureId: f.featureId,
      fromSolverHash: f.solverHash,
      toOpKind: targetOpKind,
      preservedParams: { ...(f.params ?? {}) },
    })),
  };
}
