// Drawing import MCP contract: digest cache, reviewRequired surfacing,
// offline external-egress guard, and STEP candidate table selection (#3713).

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

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const SHA256_W = new Uint32Array(64);
const TEXT_ENCODER = new TextEncoder();

function sha256Hex(bytes: Uint8Array): string {
  const n = bytes.length;
  const total = Math.ceil((n + 9) / 64) * 64;
  const m = new Uint8Array(total);
  m.set(bytes);
  m[n] = 0x80;
  const bits = n * 8;
  const view = new DataView(m.buffer);
  view.setUint32(total - 8, Math.floor(bits / 0x100000000));
  view.setUint32(total - 4, bits >>> 0);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  for (let off = 0; off < total; off += 64) {
    for (let t = 0; t < 16; t++) SHA256_W[t] = view.getUint32(off + t * 4);
    for (let t = 16; t < 64; t++) {
      const x = SHA256_W[t - 15], y = SHA256_W[t - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      SHA256_W[t] = (SHA256_W[t - 16] + s0 + SHA256_W[t - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[t] + SHA256_W[t]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  let out = '';
  for (const v of [h0, h1, h2, h3, h4, h5, h6, h7]) out += v.toString(16).padStart(8, '0');
  return out;
}

export function computeDrawingSourceDigest(source: string | Uint8Array): string {
  const bytes = typeof source === 'string' ? TEXT_ENCODER.encode(source) : source;
  return sha256Hex(bytes);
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
