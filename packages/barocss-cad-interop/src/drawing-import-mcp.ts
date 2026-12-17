// Drawing import MCP contract: digest cache, reviewRequired surfacing,
// offline external-egress guard, and STEP candidate table selection (#3713).
import { createHash } from 'node:crypto';

export const DRAWING_IMPORT_SCHEMA = 'barocss-drawing-import-mcp-v1' as const;
export const DRAWING_DEFAULT_CONFIDENCE_THRESHOLD = 0.9 as const;
export const DRAWING_DEFAULT_MAX_REPAIRS = 1 as const;
export const STEP_DEFAULT_AMBIGUITY_GAP = 0.15 as const;

export const DRAWING_IMPORT_REFUSAL_CODES = {
  INVALID_INPUT: 'DRAWING_INVALID_INPUT',
  OFFLINE_EXTERNAL_FORBIDDEN: 'DRAWING_OFFLINE_EXTERNAL_FORBIDDEN',
  REPAIR_BUDGET_EXHAUSTED: 'DRAWING_REPAIR_BUDGET_EXHAUSTED',
  UNKNOWN_CANDIDATE: 'STEP_UNKNOWN_CANDIDATE',
} as const;

export type DrawingImportRefusalCode =
  (typeof DRAWING_IMPORT_REFUSAL_CODES)[keyof typeof DRAWING_IMPORT_REFUSAL_CODES];

export interface DrawingImportRefusal {
  readonly code: DrawingImportRefusalCode;
  readonly message: string;
}

export type DrawingDataExportScope = 'offline' | 'external';

export interface DrawingImportToolDescriptor {
  readonly name: 'interpret_drawing' | 'select_step_candidate' | 'verify_readback_parity';
  readonly dataExport: DrawingDataExportScope;
  readonly profile: 'core' | 'local_isolated';
  readonly description: string;
}

export const DRAWING_IMPORT_MCP_TOOLS: readonly DrawingImportToolDescriptor[] = Object.freeze([
  {
    name: 'interpret_drawing',
    dataExport: 'external',
    profile: 'local_isolated',
    description:
      'Interpret a 2D drawing into typed measurements keyed by SHA-256 source digest; surfaces uncertain or conflicting dimensions under reviewRequired.',
  },
  {
    name: 'select_step_candidate',
    dataExport: 'offline',
    profile: 'core',
    description:
      'Deterministically select or reject a measured STEP edit candidate by ID; routes ambiguous matches to the review bucket.',
  },
  {
    name: 'verify_readback_parity',
    dataExport: 'offline',
    profile: 'core',
    description:
      'Verify dimension tolerance and analytic vs. boolean volume residual bounds after a drawing or STEP edit.',
  },
]);

export interface DrawingMeasurement {
  readonly id: string;
  readonly label: string;
  readonly valueMM: number;
  readonly confidence: number;
  readonly sourceRef?: string;
}

export interface DrawingReviewItem {
  readonly id: string;
  readonly label: string;
  readonly reason: 'low_confidence' | 'conflicting_values' | 'ambiguous_candidate';
  readonly valuesMM?: readonly number[];
  readonly confidence?: number;
}

export interface DrawingInterpretationPayload {
  readonly measurements: readonly DrawingMeasurement[];
  readonly repairsUsed?: number;
}

export interface DrawingInterpretationResult {
  readonly schema: typeof DRAWING_IMPORT_SCHEMA;
  readonly digest: string;
  readonly cacheHit: boolean;
  readonly provider: DrawingDataExportScope;
  readonly measurements: readonly DrawingMeasurement[];
  readonly reviewRequired: boolean;
  readonly reviewItems: readonly DrawingReviewItem[];
  readonly repairsUsed: number;
  readonly maxRepairs: number;
}

export type DrawingImportOutcome<T> =
  | { readonly ok: true; readonly result: T }
  | { readonly ok: false; readonly refusal: DrawingImportRefusal };

export interface DrawingImportCache {
  get(digest: string): DrawingInterpretationResult | undefined;
  set(digest: string, result: DrawingInterpretationResult): void;
  has(digest: string): boolean;
  size(): number;
}

export function computeDrawingSourceDigest(source: string | Uint8Array): string {
  return createHash('sha256').update(source).digest('hex');
}

export function createDrawingImportCache(): DrawingImportCache {
  const map = new Map<string, DrawingInterpretationResult>();
  return {
    get: (digest) => map.get(digest),
    set: (digest, result) => {
      map.set(digest, result);
    },
    has: (digest) => map.has(digest),
    size: () => map.size,
  };
}

export function collectDrawingReviewItems(
  measurements: readonly DrawingMeasurement[],
  confidenceThreshold: number = DRAWING_DEFAULT_CONFIDENCE_THRESHOLD,
): readonly DrawingReviewItem[] {
  const items: DrawingReviewItem[] = [];
  const byLabel = new Map<string, DrawingMeasurement[]>();

  for (const m of measurements) {
    if (!Number.isFinite(m.valueMM) || !Number.isFinite(m.confidence)) {
      items.push({
        id: m.id,
        label: m.label,
        reason: 'low_confidence',
        confidence: m.confidence,
      });
      continue;
    }
    if (m.confidence < confidenceThreshold) {
      items.push({
        id: m.id,
        label: m.label,
        reason: 'low_confidence',
        valuesMM: [m.valueMM],
        confidence: m.confidence,
      });
    }
    const existing = byLabel.get(m.label) ?? [];
    existing.push(m);
    byLabel.set(m.label, existing);
  }

  for (const [label, group] of byLabel.entries()) {
    if (group.length < 2) continue;
    const distinctValues = Array.from(new Set(group.map((g) => g.valueMM)));
    if (distinctValues.length > 1) {
      items.push({
        id: group.map((g) => g.id).join('+'),
        label,
        reason: 'conflicting_values',
        valuesMM: distinctValues,
      });
    }
  }

  return items;
}

export interface InterpretDrawingOptions {
  readonly source: string | Uint8Array;
  readonly cache: DrawingImportCache;
  readonly provider?: DrawingDataExportScope;
  readonly offlineMode?: boolean;
  readonly confidenceThreshold?: number;
  readonly maxRepairs?: number;
  readonly interpret: () => DrawingInterpretationPayload;
}

export function interpretDrawingWithCache(
  options: InterpretDrawingOptions,
): DrawingImportOutcome<DrawingInterpretationResult> {
  const provider: DrawingDataExportScope = options.provider ?? 'offline';
  const offlineMode = options.offlineMode ?? false;
  const maxRepairs = options.maxRepairs ?? DRAWING_DEFAULT_MAX_REPAIRS;
  const threshold = options.confidenceThreshold ?? DRAWING_DEFAULT_CONFIDENCE_THRESHOLD;

  const digest = computeDrawingSourceDigest(options.source);
  const cached = options.cache.get(digest);
  if (cached) {
    return { ok: true, result: { ...cached, cacheHit: true } };
  }

  if (offlineMode && provider === 'external') {
    return {
      ok: false,
      refusal: {
        code: DRAWING_IMPORT_REFUSAL_CODES.OFFLINE_EXTERNAL_FORBIDDEN,
        message: 'External drawing interpretation is blocked while offlineMode is enabled.',
      },
    };
  }

  const payload = options.interpret();
  const repairsUsed = payload.repairsUsed ?? 0;
  if (repairsUsed > maxRepairs) {
    return {
      ok: false,
      refusal: {
        code: DRAWING_IMPORT_REFUSAL_CODES.REPAIR_BUDGET_EXHAUSTED,
        message: `Drawing repair budget exceeded (${repairsUsed} > ${maxRepairs}).`,
      },
    };
  }

  const reviewItems = collectDrawingReviewItems(payload.measurements, threshold);
  const result: DrawingInterpretationResult = {
    schema: DRAWING_IMPORT_SCHEMA,
    digest,
    cacheHit: false,
    provider,
    measurements: payload.measurements.map((m) => ({ ...m })),
    reviewRequired: reviewItems.length > 0,
    reviewItems,
    repairsUsed,
    maxRepairs,
  };
  options.cache.set(digest, result);
  return { ok: true, result };
}

export interface StepEditCandidate {
  readonly id: string;
  readonly label: string;
  readonly score: number;
  readonly dimensionsMM: Record<string, number>;
}

export interface StepCandidateSelectionInput {
  readonly candidates: readonly StepEditCandidate[];
  readonly selectedId?: string;
  readonly rejectedIds?: readonly string[];
  readonly ambiguityGap?: number;
}

export interface StepCandidateSelectionResult {
  readonly bucket: 'accepted' | 'review';
  readonly reviewRequired: boolean;
  readonly selected?: StepEditCandidate;
  readonly remainingCandidates: readonly StepEditCandidate[];
  readonly reason?: string;
}

export function resolveStepCandidateSelection(
  input: StepCandidateSelectionInput,
): DrawingImportOutcome<StepCandidateSelectionResult> {
  const rejected = new Set(input.rejectedIds ?? []);
  const remaining = input.candidates
    .filter((c) => !rejected.has(c.id))
    .slice()
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  if (input.selectedId !== undefined) {
    const match = remaining.find((c) => c.id === input.selectedId);
    if (!match) {
      return {
        ok: false,
        refusal: {
          code: DRAWING_IMPORT_REFUSAL_CODES.UNKNOWN_CANDIDATE,
          message: `STEP candidate "${input.selectedId}" is missing or rejected.`,
        },
      };
    }
    return {
      ok: true,
      result: {
        bucket: 'accepted',
        reviewRequired: false,
        selected: match,
        remainingCandidates: remaining,
      },
    };
  }

  if (remaining.length === 0) {
    return {
      ok: true,
      result: {
        bucket: 'review',
        reviewRequired: true,
        remainingCandidates: [],
        reason: 'no_candidates_remaining',
      },
    };
  }

  const gapThreshold = input.ambiguityGap ?? STEP_DEFAULT_AMBIGUITY_GAP;
  if (remaining.length >= 2 && remaining[0].score - remaining[1].score < gapThreshold) {
    return {
      ok: true,
      result: {
        bucket: 'review',
        reviewRequired: true,
        remainingCandidates: remaining,
        reason: 'ambiguous_top_candidates',
      },
    };
  }

  return {
    ok: true,
    result: {
      bucket: 'accepted',
      reviewRequired: false,
      selected: remaining[0],
      remainingCandidates: remaining,
    },
  };
}

export interface ReadbackParityInput {
  readonly expectedDimensionsMM: Record<string, number>;
  readonly actualDimensionsMM: Record<string, number>;
  readonly dimensionToleranceMM: number;
  readonly analyticVolumeMM3: number;
  readonly booleanVolumeMM3: number;
  readonly maxVolumeResidualRatio: number;
}

export interface ReadbackParityResult {
  readonly ok: boolean;
  readonly maxDimensionErrorMM: number;
  readonly volumeResidualRatio: number;
  readonly mismatchedDimensions: readonly string[];
}

export function verifyReadbackParity(input: ReadbackParityInput): ReadbackParityResult {
  const mismatchedDimensions: string[] = [];
  let maxDimensionErrorMM = 0;

  for (const [key, expected] of Object.entries(input.expectedDimensionsMM)) {
    const actual = input.actualDimensionsMM[key];
    if (typeof actual !== 'number' || !Number.isFinite(actual)) {
      mismatchedDimensions.push(key);
      continue;
    }
    const err = Math.abs(actual - expected);
    if (err > maxDimensionErrorMM) maxDimensionErrorMM = err;
    if (err > input.dimensionToleranceMM) mismatchedDimensions.push(key);
  }

  const denom = Math.max(Math.abs(input.analyticVolumeMM3), 1e-9);
  const volumeResidualRatio =
    Math.abs(input.analyticVolumeMM3 - input.booleanVolumeMM3) / denom;

  return {
    ok:
      mismatchedDimensions.length === 0 &&
      volumeResidualRatio <= input.maxVolumeResidualRatio,
    maxDimensionErrorMM,
    volumeResidualRatio,
    mismatchedDimensions,
  };
}
