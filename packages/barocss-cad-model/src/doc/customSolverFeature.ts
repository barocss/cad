/**
 * Per-part Custom Solver Feature (`#4599`).
 *
 * Embeds a part-scoped custom solver's source (or bundle ref), SHA-256 content hash,
 * entity selections, parameters, provenance, and export/execution policy directly
 * in the document model. Re-evaluation verifies content integrity before executing,
 * checks strict B-Rep validity without requiring a baseline, and preserves the last
 * valid geometry on failure (never silently dropping shape data).
 *
 * Strictly browser & Web Worker safe (zero `node:*` imports).
 */
import { checkBrep, brepMassProperties, type Brep } from '@barocss/cad';
import { sha256Hex } from '../util/sha256';

const ENCODER = new TextEncoder();

export const CUSTOM_SOLVER_FEATURE_SCHEMA = 'barocss-custom-solver-feature' as const;
export const CUSTOM_SOLVER_FEATURE_VERSION = 1 as const;

export type CustomSolverEntityKind = 'edge' | 'face' | 'body' | 'vertex';

export interface CustomSolverEntityRef {
  readonly kind: CustomSolverEntityKind;
  readonly ref: string;
}

export type CustomSolverAuthor = 'agent' | 'user';

export interface CustomSolverProvenance {
  readonly author: CustomSolverAuthor;
  readonly authorId?: string;
  /** Which refusal code or geometric case this solver addresses. */
  readonly rationale: string;
  readonly targetRefusalCodes?: readonly string[];
  readonly createdAt?: string;
}

export type CustomSolverTrustMode = 'prompt' | 'allow-verified-hash' | 'deny';

export interface CustomSolverExecutionPolicy {
  /** Whether inline `solverSource` is included when exporting or sharing the document. */
  readonly embedOnExport: boolean;
  /** Whether opening the document requires explicit user/host approval before running solver code. */
  readonly requireApprovalOnOpen: boolean;
  /** Trust policy governing automatic execution on open. */
  readonly trustMode: CustomSolverTrustMode;
}

export type CustomSolverFeatureStatus =
  | 'uninitialized'
  | 'valid'
  | 'error'
  | 'pending-approval'
  | 'hash-mismatch';

export interface CustomSolverFeatureState {
  readonly status: CustomSolverFeatureStatus;
  readonly lastValidInputHash?: string;
  readonly lastValidResultHash?: string;
  readonly lastError?: string;
  readonly lastIssues?: readonly string[];
  readonly lastEvaluatedAt?: string;
}

export interface CustomSolverFeature {
  readonly schema: typeof CUSTOM_SOLVER_FEATURE_SCHEMA;
  readonly version: typeof CUSTOM_SOLVER_FEATURE_VERSION;
  readonly id: string;
  readonly partId: string;
  readonly op: string;
  /** Inline solver source code (may be stripped on export when `embedOnExport` is `false`). */
  readonly solverSource?: string;
  /** Optional bundle reference when solver source is stored externally. */
  readonly bundleRef?: string;
  /** SHA-256 hex digest of `solverSource` (or canonical bundle identifier). */
  readonly contentHash: string;
  readonly inputs: readonly CustomSolverEntityRef[];
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly provenance: CustomSolverProvenance;
  readonly executionPolicy: CustomSolverExecutionPolicy;
  readonly state: CustomSolverFeatureState;
}

export interface CreateCustomSolverFeatureInput {
  readonly id: string;
  readonly partId: string;
  readonly op: string;
  readonly solverSource?: string;
  readonly bundleRef?: string;
  readonly contentHash?: string;
  readonly inputs: readonly CustomSolverEntityRef[];
  readonly parameters?: Readonly<Record<string, unknown>>;
  readonly provenance: CustomSolverProvenance;
  readonly executionPolicy?: Partial<CustomSolverExecutionPolicy>;
}

export interface CustomSolverExecutionContext {
  readonly feature: CustomSolverFeature;
  readonly inputBrep: Brep;
  readonly inputs: readonly CustomSolverEntityRef[];
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface CustomSolverReevaluateOptions {
  readonly inputBrep: Brep;
  readonly previousValidBrep?: Brep | null;
  readonly upstreamSignature?: string;
  /** Explicit host approval to execute embedded solver code when `requireApprovalOnOpen` is true. */
  readonly executionApproved?: boolean;
  /** Expected sign of `outputVolume - inputVolume` (defaults to `'decrease'` for `op === 'fillet'`). */
  readonly expectedVolumeChange?: 'decrease' | 'increase' | 'any';
  /** Optional geometric upper bound on `|outputVolume - inputVolume|` in mm³. */
  readonly maxVolumeChangeMm3?: number;
  /** Optional additional domain validation returning extra issue strings. */
  readonly validateResult?: (outputBrep: Brep, inputBrep: Brep) => readonly string[];
  readonly execute: (ctx: CustomSolverExecutionContext) => Brep;
}

export interface CustomSolverReevaluateResult {
  readonly feature: CustomSolverFeature;
  readonly brep: Brep | null;
  readonly usedNewResult: boolean;
  readonly status: CustomSolverFeatureStatus;
  readonly error?: string;
  readonly issues: readonly string[];
}

export function computeSolverContentHash(source: string): string {
  return sha256Hex(ENCODER.encode(source));
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function computeSolverInputHash(
  inputs: readonly CustomSolverEntityRef[],
  parameters: Readonly<Record<string, unknown>>,
  upstreamSignature?: string,
): string {
  const payload = canonicalJson({ inputs, parameters, upstreamSignature: upstreamSignature ?? null });
  return sha256Hex(ENCODER.encode(payload));
}

export function verifySolverContentHash(feature: CustomSolverFeature): {
  readonly ok: boolean;
  readonly expected: string;
  readonly actual: string | null;
} {
  if (feature.solverSource === undefined) {
    return { ok: true, expected: feature.contentHash, actual: null };
  }
  const actual = computeSolverContentHash(feature.solverSource);
  return {
    ok: actual === feature.contentHash,
    expected: feature.contentHash,
    actual,
  };
}

function freezeFeature(feature: CustomSolverFeature): CustomSolverFeature {
  return Object.freeze({
    ...feature,
    inputs: Object.freeze(feature.inputs.map((i) => Object.freeze({ ...i }))),
    parameters: Object.freeze({ ...feature.parameters }),
    provenance: Object.freeze({
      ...feature.provenance,
      ...(feature.provenance.targetRefusalCodes
        ? { targetRefusalCodes: Object.freeze([...feature.provenance.targetRefusalCodes]) }
        : {}),
    }),
    executionPolicy: Object.freeze({ ...feature.executionPolicy }),
    state: Object.freeze({
      ...feature.state,
      ...(feature.state.lastIssues ? { lastIssues: Object.freeze([...feature.state.lastIssues]) } : {}),
    }),
  });
}

export function createCustomSolverFeature(input: CreateCustomSolverFeatureInput): CustomSolverFeature {
  const id = input.id.trim();
  const partId = input.partId.trim();
  const op = input.op.trim();
  const rationale = input.provenance?.rationale?.trim();
  if (!id) throw new RangeError('createCustomSolverFeature: id must be non-empty');
  if (!partId) throw new RangeError('createCustomSolverFeature: partId must be non-empty');
  if (!op) throw new RangeError('createCustomSolverFeature: op must be non-empty');
  if (!rationale) throw new RangeError('createCustomSolverFeature: provenance.rationale must be non-empty');
  if (input.solverSource === undefined && !input.bundleRef?.trim()) {
    throw new RangeError('createCustomSolverFeature: either solverSource or bundleRef must be provided');
  }

  const contentHash =
    input.contentHash?.trim() ||
    (input.solverSource !== undefined
      ? computeSolverContentHash(input.solverSource)
      : computeSolverContentHash(`bundle:${input.bundleRef!.trim()}`));

  const executionPolicy: CustomSolverExecutionPolicy = {
    embedOnExport: input.executionPolicy?.embedOnExport ?? true,
    requireApprovalOnOpen: input.executionPolicy?.requireApprovalOnOpen ?? true,
    trustMode: input.executionPolicy?.trustMode ?? 'prompt',
  };

  return freezeFeature({
    schema: CUSTOM_SOLVER_FEATURE_SCHEMA,
    version: CUSTOM_SOLVER_FEATURE_VERSION,
    id,
    partId,
    op,
    ...(input.solverSource !== undefined ? { solverSource: input.solverSource } : {}),
    ...(input.bundleRef !== undefined ? { bundleRef: input.bundleRef } : {}),
    contentHash,
    inputs: input.inputs,
    parameters: input.parameters ?? {},
    provenance: { ...input.provenance, rationale },
    executionPolicy,
    state: { status: 'uninitialized' },
  });
}

function summarizeBrepFingerprint(brep: Brep): string {
  const mass = brepMassProperties(brep, 1);
  const volume = Number.isFinite(mass.volume) ? mass.volume.toFixed(6) : 'nan';
  return sha256Hex(
    ENCODER.encode(`f=${brep.faces.length};e=${brep.edges.length};v=${brep.vertices.length};V=${volume}`),
  );
}

/**
 * Re-evaluate a part-scoped custom solver feature.
 *
 * Guarantees:
 * - Refuses execution on trust denial, missing approval, or SHA-256 content-hash mismatch.
 * - Replaces geometry ONLY when strict B-Rep & volume checks pass.
 * - Retains `previousValidBrep` on any failure (never silently drops valid geometry).
 */
export function reevaluateCustomSolverFeature(
  feature: CustomSolverFeature,
  options: CustomSolverReevaluateOptions,
): CustomSolverReevaluateResult {
  const prev = options.previousValidBrep ?? null;
  const nowIso = new Date().toISOString();

  // 1. Trust & approval policy gate
  if (feature.executionPolicy.trustMode === 'deny') {
    const error = `Custom solver feature "${feature.id}" execution denied by executionPolicy.trustMode='deny'`;
    const updated = freezeFeature({
      ...feature,
      state: { ...feature.state, status: 'pending-approval', lastError: error, lastIssues: [error], lastEvaluatedAt: nowIso },
    });
    return { feature: updated, brep: prev, usedNewResult: false, status: 'pending-approval', error, issues: [error] };
  }
  if (
    feature.executionPolicy.requireApprovalOnOpen &&
    feature.executionPolicy.trustMode !== 'allow-verified-hash' &&
    options.executionApproved !== true
  ) {
    const error = `Custom solver feature "${feature.id}" requires explicit approval before execution`;
    const updated = freezeFeature({
      ...feature,
      state: { ...feature.state, status: 'pending-approval', lastError: error, lastIssues: [error], lastEvaluatedAt: nowIso },
    });
    return { feature: updated, brep: prev, usedNewResult: false, status: 'pending-approval', error, issues: [error] };
  }

  // 2. Content-hash integrity gate (tamper check)
  const hashCheck = verifySolverContentHash(feature);
  if (!hashCheck.ok) {
    const error = `Custom solver feature "${feature.id}" hash mismatch: expected ${hashCheck.expected}, got ${hashCheck.actual}`;
    const updated = freezeFeature({
      ...feature,
      state: { ...feature.state, status: 'hash-mismatch', lastError: error, lastIssues: [error], lastEvaluatedAt: nowIso },
    });
    return { feature: updated, brep: prev, usedNewResult: false, status: 'hash-mismatch', error, issues: [error] };
  }

  // 3. Execute solver inside crash guard
  let outputBrep: Brep;
  try {
    outputBrep = options.execute({
      feature,
      inputBrep: options.inputBrep,
      inputs: feature.inputs,
      parameters: feature.parameters,
    });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const updated = freezeFeature({
      ...feature,
      state: { ...feature.state, status: 'error', lastError: error, lastIssues: [error], lastEvaluatedAt: nowIso },
    });
    return { feature: updated, brep: prev, usedNewResult: false, status: 'error', error, issues: [error] };
  }

  // 4. Baseline-free rescue validation
  const issues: string[] = [];
  const chk = checkBrep(outputBrep, { strict: true });
  const hasBodies = outputBrep.bodies.length > 0 && outputBrep.faces.length > 0;
  if (!chk.valid) issues.push(...chk.issues);
  if (!hasBodies) issues.push('Custom solver produced empty B-Rep body/face list');

  let outVol: number | null = null;
  let inVol: number | null = null;
  if (chk.valid && hasBodies) {
    try {
      const mOut = brepMassProperties(outputBrep, 1);
      outVol = Number.isFinite(mOut.volume) ? mOut.volume : null;
      const mIn = brepMassProperties(options.inputBrep, 1);
      inVol = Number.isFinite(mIn.volume) ? mIn.volume : null;
    } catch {
      outVol = null;
    }
    if (outVol === null) {
      issues.push('Custom solver produced B-Rep without finite volume');
    } else if (inVol !== null) {
      const delta = outVol - inVol;
      const expectedDir = options.expectedVolumeChange ?? (feature.op === 'fillet' ? 'decrease' : 'any');
      if (expectedDir === 'decrease' && !(delta < -1e-9)) {
        issues.push(`Expected volume decrease for ${feature.op}, got delta=${delta.toFixed(6)} mm³`);
      } else if (expectedDir === 'increase' && !(delta > 1e-9)) {
        issues.push(`Expected volume increase for ${feature.op}, got delta=${delta.toFixed(6)} mm³`);
      }
      if (options.maxVolumeChangeMm3 !== undefined && Math.abs(delta) > options.maxVolumeChangeMm3) {
        issues.push(`Volume change ${Math.abs(delta).toFixed(4)} mm³ exceeded maxVolumeChangeMm3=${options.maxVolumeChangeMm3}`);
      }
    }
  }

  if (options.validateResult && chk.valid && hasBodies) {
    issues.push(...options.validateResult(outputBrep, options.inputBrep));
  }

  if (issues.length > 0) {
    const error = issues[0];
    const updated = freezeFeature({
      ...feature,
      state: {
        ...feature.state,
        status: 'error',
        lastError: error,
        lastIssues: issues,
        lastEvaluatedAt: nowIso,
      },
    });
    return { feature: updated, brep: prev, usedNewResult: false, status: 'error', error, issues };
  }

  const inputHash = computeSolverInputHash(feature.inputs, feature.parameters, options.upstreamSignature);
  const resultHash = summarizeBrepFingerprint(outputBrep);
  const updated = freezeFeature({
    ...feature,
    state: {
      status: 'valid',
      lastValidInputHash: inputHash,
      lastValidResultHash: resultHash,
      lastEvaluatedAt: nowIso,
    },
  });
  return { feature: updated, brep: outputBrep, usedNewResult: true, status: 'valid', issues: [] };
}

export function serializeCustomSolverFeature(
  feature: CustomSolverFeature,
  options: { readonly forExport?: boolean } = {},
): string {
  const stripSource = options.forExport === true && !feature.executionPolicy.embedOnExport;
  const payload = stripSource
    ? (() => {
        const { solverSource: _omitted, ...rest } = feature;
        return rest;
      })()
    : feature;
  return JSON.stringify(payload, null, 2);
}

export function deserializeCustomSolverFeature(rawJson: string): CustomSolverFeature {
  const parsed = JSON.parse(rawJson) as Partial<CustomSolverFeature>;
  if (parsed?.schema !== CUSTOM_SOLVER_FEATURE_SCHEMA || parsed?.version !== CUSTOM_SOLVER_FEATURE_VERSION) {
    throw new Error('Invalid custom solver feature schema or version');
  }
  if (!parsed.id || !parsed.partId || !parsed.op || !parsed.contentHash || !parsed.provenance?.rationale) {
    throw new Error('Custom solver feature is missing required fields');
  }
  if (!parsed.executionPolicy) {
    throw new Error('Custom solver feature is missing executionPolicy');
  }
  return freezeFeature({
    schema: CUSTOM_SOLVER_FEATURE_SCHEMA,
    version: CUSTOM_SOLVER_FEATURE_VERSION,
    id: parsed.id,
    partId: parsed.partId,
    op: parsed.op,
    ...(parsed.solverSource !== undefined ? { solverSource: parsed.solverSource } : {}),
    ...(parsed.bundleRef !== undefined ? { bundleRef: parsed.bundleRef } : {}),
    contentHash: parsed.contentHash,
    inputs: Array.isArray(parsed.inputs) ? parsed.inputs : [],
    parameters: parsed.parameters && typeof parsed.parameters === 'object' ? parsed.parameters : {},
    provenance: parsed.provenance,
    executionPolicy: parsed.executionPolicy,
    state: parsed.state ?? { status: 'uninitialized' },
  });
}
