/**
 * #4868 — Solver Benchmark & Pre-Execution Cost Transparency Harness:
 * - Versioned fixed benchmark case set across core CAE solvers (3D structural FEA,
 *   3D steady thermal conduction, 3D modal natural frequency) with analytical oracles.
 * - Reproducible measurement harness separating `meshGenerationMs` vs `solveOnlyMs` vs `totalMs`,
 *   repeated-trial medians, hardware/runtime metadata, explicit excluded-case disclosure,
 *   and deterministic SHA-256 spec & report digests (pure TS, zero `node:*` imports).
 * - Pre-execution runtime & compute cost interval estimator (`estimateSolverExecutionCost`)
 *   plus live harness calibration (`calibrateSolverCostModel`) and public Markdown publisher
 *   (`formatSolverBenchmarkReport`).
 */

import {
  FEA_MATERIALS,
  generateHexBoxFeaMesh,
  solveStructuralFea3D,
} from './structural-fea.js';
import {
  THERMAL_MATERIALS,
  solveThermalConduction3D,
} from './thermal-cfd.js';
import { solveStructuralModal } from './modal-buckling-fea.js';

export const SOLVER_BENCHMARK_SCHEMA = 'barocss-solver-benchmark-v1' as const;
export const SOLVER_BENCHMARK_SUITE_VERSION = '1.0.0' as const;

export type BenchmarkSolverKind =
  | 'structural-fea-hex8'
  | 'structural-fea-tet4'
  | 'thermal-conduction-3d'
  | 'modal-subspace-fea'
  | 'lbm-cfd-2d';

export type SolverBenchmarkErrorCode =
  | 'SOLVER_BENCHMARK_INVALID_INPUT'
  | 'SOLVER_BENCHMARK_INVALID_CASE'
  | 'SOLVER_BENCHMARK_PROTOTYPE_POLLUTION';

/** Typed fail-closed error thrown on invalid benchmark or cost estimation inputs. */
export class SolverBenchmarkError extends Error {
  readonly code: SolverBenchmarkErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: SolverBenchmarkErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(`[${code}] ${message}`);
    this.name = 'SolverBenchmarkError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function isSolverBenchmarkError(
  err: unknown,
  ...codes: SolverBenchmarkErrorCode[]
): err is SolverBenchmarkError {
  if (!(err instanceof SolverBenchmarkError)) return false;
  return codes.length === 0 || codes.includes(err.code);
}

export interface SolverComputePricingSpec {
  /** Compute rate in USD per CPU-second (`>= 0`). */
  readonly usdPerCpuSecond: number;
  /** Optional fixed per-invocation API fee in USD (`>= 0`, default `0`). */
  readonly fixedRequestFeeUsd?: number;
  /** Currency code (currently `'USD'`). */
  readonly currency?: 'USD';
  /** Provenance label of the pricing schedule. */
  readonly source?: string;
  /** ISO date (`YYYY-MM-DD`) of the pricing schedule. */
  readonly asOfDate?: string;
}

export interface ResolvedSolverComputePricing {
  readonly usdPerCpuSecond: number;
  readonly fixedRequestFeeUsd: number;
  readonly currency: 'USD';
  readonly source: string;
  readonly asOfDate: string;
}

export const DEFAULT_SOLVER_COMPUTE_PRICING: ResolvedSolverComputePricing = Object.freeze({
  usdPerCpuSecond: 0.00005, // $0.18 / CPU-hour reference rate
  fixedRequestFeeUsd: 0,
  currency: 'USD' as const,
  source: 'barocss-reference-compute-rate-v1',
  asOfDate: '2026-12-29',
});

export interface SolverCostCalibrationProfile {
  /** Fixed setup/dispatch overhead in ms (`>= 0`). */
  readonly baseOverheadMs: number;
  /** Microseconds per mesh cell/element during mesh generation (`>= 0`). */
  readonly usPerMeshCell: number;
  /** Microseconds per (cell * iteration) during solve (`> 0`). */
  readonly usPerCellIter: number;
  /** Microseconds per (dof^1.5) for banded factorization / subspace overhead (`>= 0`). */
  readonly usPerDofPow15: number;
  /** Additive micro-jitter safety slack in ms (`>= 0`) for upper runtime bound. */
  readonly baseSlackMs: number;
  /** Provenance label (`'default-reference'` or `'harness-calibrated'`). */
  readonly provenance?: string;
}

export const DEFAULT_SOLVER_COST_CALIBRATION: Readonly<Record<BenchmarkSolverKind, SolverCostCalibrationProfile>> = Object.freeze({
  'structural-fea-hex8': Object.freeze({
    baseOverheadMs: 0.25,
    usPerMeshCell: 1.0,
    usPerCellIter: 2.2,
    usPerDofPow15: 0.08,
    baseSlackMs: 6.0,
    provenance: 'default-reference-v1',
  }),
  'structural-fea-tet4': Object.freeze({
    baseOverheadMs: 0.25,
    usPerMeshCell: 1.0,
    usPerCellIter: 1.4,
    usPerDofPow15: 0.06,
    baseSlackMs: 6.0,
    provenance: 'default-reference-v1',
  }),
  'thermal-conduction-3d': Object.freeze({
    baseOverheadMs: 0.2,
    usPerMeshCell: 0.1,
    usPerCellIter: 0.45,
    usPerDofPow15: 0.02,
    baseSlackMs: 5.0,
    provenance: 'default-reference-v1',
  }),
  'modal-subspace-fea': Object.freeze({
    baseOverheadMs: 0.5,
    usPerMeshCell: 1.0,
    usPerCellIter: 28.0,
    usPerDofPow15: 2.2,
    baseSlackMs: 12.0,
    provenance: 'default-reference-v1',
  }),
  'lbm-cfd-2d': Object.freeze({
    baseOverheadMs: 0.3,
    usPerMeshCell: 0.2,
    usPerCellIter: 0.65,
    usPerDofPow15: 0,
    baseSlackMs: 6.0,
    provenance: 'default-reference-v1',
  }),
});

export interface SolverCostEstimateInput {
  readonly solverKind: BenchmarkSolverKind;
  /** Number of finite elements / finite-volume cells (`integer >= 1`). */
  readonly cellCount: number;
  /** Optional total DOF count (`integer >= 1`; derived from solverKind + cellCount if omitted). */
  readonly dofCount?: number;
  /** Expected solver iterations or time steps (`integer >= 1`). */
  readonly iterations: number;
  /** Number of sequential load steps (`integer >= 1`, default `1`). */
  readonly loadSteps?: number;
  /** Whether mesh generation overhead is included in the estimate (default `true`). */
  readonly includeMeshGeneration?: boolean;
  /** Multiplicative uncertainty factor (`>= 1`, default `3.0`) defining `[minMs, medianMs, maxMs]`. */
  readonly uncertaintyFactor?: number;
  readonly pricing?: SolverComputePricingSpec;
  readonly calibration?: Readonly<Partial<Record<BenchmarkSolverKind, SolverCostCalibrationProfile>>>;
}

export interface SolverPreExecutionEstimate {
  readonly solverKind: BenchmarkSolverKind;
  readonly cellCount: number;
  readonly dofCount: number;
  readonly iterations: number;
  readonly loadSteps: number;
  readonly includeMeshGeneration: boolean;
  readonly estimatedMeshMs: number;
  readonly estimatedSolveMs: number;
  readonly runtimeMs: {
    readonly min: number;
    readonly median: number;
    readonly max: number;
  };
  readonly costUsd: {
    readonly min: number;
    readonly expected: number;
    readonly max: number;
    readonly currency: 'USD';
  };
  readonly uncertaintyFactor: number;
  readonly pricing: ResolvedSolverComputePricing;
  readonly calibrationProvenance: string;
}

export type ExcludedCaseCategory =
  | 'unfavorable_accuracy_regime'
  | 'out_of_scope_physics'
  | 'performance_budget_exceeded'
  | 'caller_excluded';

export interface ExcludedSolverBenchmarkCase {
  readonly caseId: string;
  readonly title: string;
  readonly solverKind: BenchmarkSolverKind;
  readonly category: ExcludedCaseCategory;
  readonly reason: string;
}

export interface SolverBenchmarkCaseMetadata {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly solverKind: BenchmarkSolverKind;
  readonly geometrySummary: string;
  readonly boundaryConditionsSummary: string;
  readonly metricName: string;
  readonly metricUnit: string;
  readonly referenceFormula: string;
  readonly referenceValue: number;
  readonly relativeTolerancePct: number;
  readonly cellCount: number;
  readonly dofCount: number;
  readonly expectedIterations: number;
}

export interface SolverBenchmarkCustomCase extends SolverBenchmarkCaseMetadata {
  /** Generates mesh/grid data (timed separately as `meshGenerationMs`). */
  readonly buildMesh: () => unknown;
  /** Executes the solver on the mesh produced by `buildMesh` (timed separately as `solveOnlyMs`). */
  readonly solve: (mesh: unknown) => {
    readonly measuredValue: number;
    readonly converged: boolean;
    readonly iterations: number;
  };
}

export interface SolverBenchmarkTrialSample {
  readonly trialIndex: number;
  readonly meshGenerationMs: number;
  readonly solveOnlyMs: number;
  readonly totalMs: number;
}

export interface SolverBenchmarkCaseResult {
  readonly caseId: string;
  readonly version: string;
  readonly title: string;
  readonly solverKind: BenchmarkSolverKind;
  readonly geometrySummary: string;
  readonly boundaryConditionsSummary: string;
  readonly metricName: string;
  readonly metricUnit: string;
  readonly referenceFormula: string;
  readonly referenceValue: number;
  readonly measuredValue: number;
  readonly absoluteError: number;
  readonly relativeErrorPct: number;
  readonly relativeTolerancePct: number;
  readonly converged: boolean;
  readonly actualIterations: number;
  readonly passed: boolean;
  readonly cellCount: number;
  readonly dofCount: number;
  readonly timing: {
    readonly medianMeshGenerationMs: number;
    readonly medianSolveOnlyMs: number;
    readonly medianTotalMs: number;
    readonly minTotalMs: number;
    readonly maxTotalMs: number;
    readonly trials: readonly SolverBenchmarkTrialSample[];
  };
  readonly preExecutionEstimate: SolverPreExecutionEstimate;
  readonly actualCostUsd: number;
  readonly withinEstimatedRuntimeInterval: boolean;
  readonly withinEstimatedCostInterval: boolean;
  readonly runtimeRatioActualToExpected: number;
}

export interface SolverBenchmarkHardwareInfo {
  readonly runtime: string;
  readonly platform: string;
  readonly arch: string;
  readonly cpuCount: number | null;
}

export interface SolverBenchmarkSuiteOptions {
  /** Number of measured trials per case (`integer in [1, 25]`, default `3`). */
  readonly trials?: number;
  /** Number of unmeasured JIT warmup trials per case (`integer in [0, 5]`, default `1`). */
  readonly warmupTrials?: number;
  /** Optional explicit release tag included in published report metadata. */
  readonly releaseTag?: string;
  /** Optional subset of case IDs to execute (any skipped fixed case requires an entry in `excludeCaseReasons`). */
  readonly caseIds?: readonly string[];
  /** Explicit exclusion rationales keyed by case ID (empty reasons are refused fail-closed). */
  readonly excludeCaseReasons?: Readonly<Record<string, string>>;
  /** Additional custom benchmark cases executed alongside the fixed suite. */
  readonly customCases?: readonly SolverBenchmarkCustomCase[];
  /** Additional explicitly disclosed excluded/unfavorable cases. */
  readonly extraExcludedCases?: readonly ExcludedSolverBenchmarkCase[];
  readonly pricing?: SolverComputePricingSpec;
  readonly calibration?: Readonly<Partial<Record<BenchmarkSolverKind, SolverCostCalibrationProfile>>>;
  readonly uncertaintyFactor?: number;
  /** Optional deterministic hardware override for reproducible snapshots. */
  readonly hardware?: SolverBenchmarkHardwareInfo;
  /** Optional injectable millisecond clock (defaults to `performance.now()`). */
  readonly clock?: () => number;
}

export interface SolverBenchmarkReport {
  readonly schema: typeof SOLVER_BENCHMARK_SCHEMA;
  readonly suiteVersion: string;
  readonly releaseTag: string;
  readonly trialsPerCase: number;
  readonly warmupTrialsPerCase: number;
  readonly hardware: SolverBenchmarkHardwareInfo;
  readonly pricing: ResolvedSolverComputePricing;
  readonly results: readonly SolverBenchmarkCaseResult[];
  readonly excludedCases: readonly ExcludedSolverBenchmarkCase[];
  readonly summary: {
    readonly executedCount: number;
    readonly passedCount: number;
    readonly failedCount: number;
    readonly excludedCount: number;
    readonly allPassed: boolean;
    readonly maxRelativeErrorPct: number;
    readonly totalMedianMeshMs: number;
    readonly totalMedianSolveMs: number;
    readonly totalMedianTotalMs: number;
    readonly inRuntimeIntervalCount: number;
    readonly inCostIntervalCount: number;
    readonly intervalHitRatePct: number;
    readonly totalEstimatedExpectedUsd: number;
    readonly totalActualUsd: number;
  };
  /** SHA-256 digest of the frozen case specifications + excluded-case disclosures (machine-independent). */
  readonly suiteSpecDigestSha256: string;
  /** SHA-256 digest of the full measured benchmark report (accuracy, timings, estimates, exclusions). */
  readonly reportDigestSha256: string;
}

// --- Pure-TS FIPS 180-4 SHA-256 (zero node:* imports) ---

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

/** Pure TypeScript SHA-256 hex digest (UTF-8 encoded string input). */
export function computeSha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hi, false);
  view.setUint32(paddedLen - 4, lo, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map(v => v.toString(16).padStart(8, '0')).join('');
}

// --- Validation & utility helpers ---

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_SOLVER_KINDS = new Set<BenchmarkSolverKind>([
  'structural-fea-hex8',
  'structural-fea-tet4',
  'thermal-conduction-3d',
  'modal-subspace-fea',
  'lbm-cfd-2d',
]);

function r4(v: number): number {
  const x = Math.round(v * 1e4) / 1e4;
  return Object.is(x, -0) ? 0 : x;
}

function r6(v: number): number {
  const x = Math.round(v * 1e6) / 1e6;
  return Object.is(x, -0) ? 0 : x;
}

function r8(v: number): number {
  const x = Math.round(v * 1e8) / 1e8;
  return Object.is(x, -0) ? 0 : x;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function assertPlainObject(v: unknown, code: SolverBenchmarkErrorCode, message: string): void {
  if (!isPlainObject(v)) {
    throw new SolverBenchmarkError(code, message);
  }
}

function assertSafeKeys(obj: object, context: string): void {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new SolverBenchmarkError(
        'SOLVER_BENCHMARK_PROTOTYPE_POLLUTION',
        `${context} contains forbidden key "${key}".`,
        { context, key },
      );
    }
  }
}

function assertSafeId(id: unknown, field: string): string {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', `${field} must be a non-empty string.`);
  }
  const trimmed = id.trim();
  if (FORBIDDEN_KEYS.has(trimmed)) {
    throw new SolverBenchmarkError(
      'SOLVER_BENCHMARK_PROTOTYPE_POLLUTION',
      `${field} cannot use forbidden prototype key "${trimmed}".`,
      { field, id: trimmed },
    );
  }
  return trimmed;
}

function requirePositiveInt(v: unknown, field: string, max = 10_000_000): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) {
    throw new SolverBenchmarkError(
      'SOLVER_BENCHMARK_INVALID_INPUT',
      `${field} must be an integer in [1, ${max}] (got ${String(v)}).`,
      { field, value: v },
    );
  }
  return v;
}

function requireNonNegativeFinite(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw new SolverBenchmarkError(
      'SOLVER_BENCHMARK_INVALID_INPUT',
      `${field} must be a finite number >= 0 (got ${String(v)}).`,
      { field, value: v },
    );
  }
  return v;
}

function requirePositiveFinite(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new SolverBenchmarkError(
      'SOLVER_BENCHMARK_INVALID_INPUT',
      `${field} must be a finite number > 0 (got ${String(v)}).`,
      { field, value: v },
    );
  }
  return v;
}

function assertValidSolverKind(v: unknown, field: string): BenchmarkSolverKind {
  if (typeof v !== 'string' || !VALID_SOLVER_KINDS.has(v as BenchmarkSolverKind)) {
    throw new SolverBenchmarkError(
      'SOLVER_BENCHMARK_INVALID_INPUT',
      `${field} must be one of [${[...VALID_SOLVER_KINDS].join(', ')}] (got ${String(v)}).`,
      { field, value: v },
    );
  }
  return v as BenchmarkSolverKind;
}

function resolvePricing(pricing: SolverComputePricingSpec | undefined): ResolvedSolverComputePricing {
  if (pricing === undefined) return DEFAULT_SOLVER_COMPUTE_PRICING;
  if (!isPlainObject(pricing)) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'pricing must be an object.');
  }
  assertSafeKeys(pricing, 'pricing');
  const usdPerCpuSecond = requireNonNegativeFinite(pricing.usdPerCpuSecond, 'pricing.usdPerCpuSecond');
  const fixedRequestFeeUsd = pricing.fixedRequestFeeUsd !== undefined
    ? requireNonNegativeFinite(pricing.fixedRequestFeeUsd, 'pricing.fixedRequestFeeUsd')
    : 0;
  const currency = pricing.currency ?? 'USD';
  if (currency !== 'USD') {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', `pricing.currency must be "USD" (got ${String(currency)}).`);
  }
  const source = pricing.source !== undefined
    ? (typeof pricing.source === 'string' && pricing.source.trim().length > 0
      ? pricing.source.trim()
      : (() => { throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'pricing.source must be a non-empty string.'); })())
    : DEFAULT_SOLVER_COMPUTE_PRICING.source;
  const asOfDate = pricing.asOfDate !== undefined
    ? (typeof pricing.asOfDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(pricing.asOfDate.trim())
      ? pricing.asOfDate.trim()
      : (() => { throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'pricing.asOfDate must be an ISO date (YYYY-MM-DD).'); })())
    : DEFAULT_SOLVER_COMPUTE_PRICING.asOfDate;

  return { usdPerCpuSecond, fixedRequestFeeUsd, currency, source, asOfDate };
}

function resolveCalibrationProfile(
  solverKind: BenchmarkSolverKind,
  overrides: Readonly<Partial<Record<BenchmarkSolverKind, SolverCostCalibrationProfile>>> | undefined,
): SolverCostCalibrationProfile {
  if (overrides === undefined) return DEFAULT_SOLVER_COST_CALIBRATION[solverKind];
  if (!isPlainObject(overrides)) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'calibration must be an object.');
  }
  assertSafeKeys(overrides, 'calibration');
  if (!Object.prototype.hasOwnProperty.call(overrides, solverKind)) {
    return DEFAULT_SOLVER_COST_CALIBRATION[solverKind];
  }
  const raw = overrides[solverKind];
  if (raw === undefined) return DEFAULT_SOLVER_COST_CALIBRATION[solverKind];
  if (!isPlainObject(raw)) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', `calibration["${solverKind}"] must be an object.`);
  }
  assertSafeKeys(raw, `calibration["${solverKind}"]`);
  return {
    baseOverheadMs: requireNonNegativeFinite(raw.baseOverheadMs, `calibration["${solverKind}"].baseOverheadMs`),
    usPerMeshCell: requireNonNegativeFinite(raw.usPerMeshCell, `calibration["${solverKind}"].usPerMeshCell`),
    usPerCellIter: requirePositiveFinite(raw.usPerCellIter, `calibration["${solverKind}"].usPerCellIter`),
    usPerDofPow15: requireNonNegativeFinite(raw.usPerDofPow15, `calibration["${solverKind}"].usPerDofPow15`),
    baseSlackMs: requireNonNegativeFinite(raw.baseSlackMs, `calibration["${solverKind}"].baseSlackMs`),
    provenance: typeof raw.provenance === 'string' && raw.provenance.trim() ? raw.provenance.trim() : 'custom-calibration',
  };
}

function defaultDofCount(solverKind: BenchmarkSolverKind, cellCount: number): number {
  switch (solverKind) {
    case 'structural-fea-hex8':
    case 'modal-subspace-fea':
      return Math.max(24, Math.round(cellCount * 6.5));
    case 'structural-fea-tet4':
      return Math.max(12, Math.round(cellCount * 1.8));
    case 'thermal-conduction-3d':
      return cellCount;
    case 'lbm-cfd-2d':
      return cellCount * 9;
  }
}

function geometricMean(values: readonly number[]): number {
  let sumLog = 0;
  for (const v of values) sumLog += Math.log(Math.max(1e-9, v));
  return Math.exp(sumLog / Math.max(1, values.length));
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function detectHardwareInfo(): SolverBenchmarkHardwareInfo {
  const g = globalThis as unknown as {
    process?: { versions?: { node?: string }; platform?: string; arch?: string };
    navigator?: { hardwareConcurrency?: number; userAgent?: string };
  };
  const nodeVer = g.process?.versions?.node;
  const runtime = nodeVer ? `node-${nodeVer}` : (g.navigator?.userAgent ? 'browser-js' : 'js-runtime');
  const platform = g.process?.platform ?? 'unknown';
  const arch = g.process?.arch ?? 'unknown';
  const cpuCount = typeof g.navigator?.hardwareConcurrency === 'number' && Number.isInteger(g.navigator.hardwareConcurrency)
    ? g.navigator.hardwareConcurrency
    : null;
  return { runtime, platform, arch, cpuCount };
}

// --- Pre-Execution Cost & Runtime Estimator ---

/**
 * Estimates solver runtime interval `[min, median, max]` (ms) and compute cost interval
 * `[min, expected, max]` (USD) BEFORE execution from cell/DOF count, iteration/load-step count,
 * and pricing/calibration schedules. Ready for direct inclusion in API responses (#4868).
 */
export function estimateSolverExecutionCost(
  input: SolverCostEstimateInput,
): SolverPreExecutionEstimate {
  if (!input || !isPlainObject(input)) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'estimateSolverExecutionCost input must be an object.');
  }
  assertSafeKeys(input, 'estimateSolverExecutionCost');
  const solverKind = assertValidSolverKind(input.solverKind, 'solverKind');
  const cellCount = requirePositiveInt(input.cellCount, 'cellCount');
  const dofCount = input.dofCount !== undefined
    ? requirePositiveInt(input.dofCount, 'dofCount')
    : defaultDofCount(solverKind, cellCount);
  const iterations = requirePositiveInt(input.iterations, 'iterations');
  const loadSteps = input.loadSteps !== undefined ? requirePositiveInt(input.loadSteps, 'loadSteps', 10_000) : 1;
  const includeMeshGeneration = input.includeMeshGeneration !== undefined ? input.includeMeshGeneration : true;
  if (typeof includeMeshGeneration !== 'boolean') {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'includeMeshGeneration must be boolean.');
  }
  const uncertaintyFactor = input.uncertaintyFactor !== undefined
    ? requirePositiveFinite(input.uncertaintyFactor, 'uncertaintyFactor')
    : 3.0;
  if (uncertaintyFactor < 1) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', `uncertaintyFactor must be >= 1 (got ${uncertaintyFactor}).`);
  }

  const pricing = resolvePricing(input.pricing);
  const profile = resolveCalibrationProfile(solverKind, input.calibration);

  const estimatedMeshMs = includeMeshGeneration ? (cellCount * profile.usPerMeshCell) / 1000 : 0;
  const iterSolveMs = (cellCount * iterations * profile.usPerCellIter) / 1000;
  const dofSolveMs = (Math.pow(dofCount, 1.5) * profile.usPerDofPow15) / 1000;
  const estimatedSolveMs = loadSteps * (iterSolveMs + dofSolveMs);
  const medianMs = profile.baseOverheadMs + estimatedMeshMs + estimatedSolveMs;

  const minMs = Math.min(medianMs, Math.max(0.005, medianMs / uncertaintyFactor));
  const maxMs = medianMs * uncertaintyFactor + profile.baseSlackMs;

  const toCost = (ms: number) => pricing.fixedRequestFeeUsd + (ms / 1000) * pricing.usdPerCpuSecond;

  return {
    solverKind,
    cellCount,
    dofCount,
    iterations,
    loadSteps,
    includeMeshGeneration,
    estimatedMeshMs: r4(estimatedMeshMs),
    estimatedSolveMs: r4(estimatedSolveMs),
    runtimeMs: {
      min: r4(minMs),
      median: r4(medianMs),
      max: r4(maxMs),
    },
    costUsd: {
      min: r8(toCost(minMs)),
      expected: r8(toCost(medianMs)),
      max: r8(toCost(maxMs)),
      currency: 'USD',
    },
    uncertaintyFactor: r4(uncertaintyFactor),
    pricing,
    calibrationProvenance: profile.provenance ?? 'default-reference-v1',
  };
}

/**
 * Calibrates per-solver runtime coefficients directly from a live `SolverBenchmarkReport`
 * so pre-execution cost & runtime brackets track the target hardware accurately.
 */
export function calibrateSolverCostModel(
  report: SolverBenchmarkReport,
  options?: { readonly baseSlackMs?: number },
): Readonly<Partial<Record<BenchmarkSolverKind, SolverCostCalibrationProfile>>> {
  assertPlainObject(report, 'SOLVER_BENCHMARK_INVALID_INPUT', 'calibrateSolverCostModel requires a valid SolverBenchmarkReport.');
  if (!Array.isArray(report.results)) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'calibrateSolverCostModel requires report.results array.');
  }
  if (!isPlainObject(report.hardware) || typeof report.hardware.runtime !== 'string' || !report.hardware.runtime.trim()) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'calibrateSolverCostModel requires report.hardware with a non-empty runtime.');
  }
  if (typeof report.suiteVersion !== 'string' || !report.suiteVersion.trim()) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'calibrateSolverCostModel requires report.suiteVersion.');
  }
  if (options !== undefined) {
    assertPlainObject(options, 'SOLVER_BENCHMARK_INVALID_INPUT', 'calibrateSolverCostModel options must be an object.');
    assertSafeKeys(options, 'calibrateSolverCostModel.options');
  }
  const slackOverride = options?.baseSlackMs !== undefined
    ? requireNonNegativeFinite(options.baseSlackMs, 'options.baseSlackMs')
    : undefined;

  const byKind = new Map<BenchmarkSolverKind, SolverBenchmarkCaseResult[]>();
  for (let i = 0; i < report.results.length; i++) {
    const res = report.results[i];
    assertPlainObject(res, 'SOLVER_BENCHMARK_INVALID_INPUT', `report.results[${i}] must be an object.`);
    const kind = assertValidSolverKind(res.solverKind, `report.results[${i}].solverKind`);
    if (!isPlainObject(res.timing)) {
      throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', `report.results[${i}].timing must be an object.`);
    }
    requireNonNegativeFinite(res.timing.medianMeshGenerationMs, `report.results[${i}].timing.medianMeshGenerationMs`);
    requireNonNegativeFinite(res.timing.medianSolveOnlyMs, `report.results[${i}].timing.medianSolveOnlyMs`);
    requirePositiveInt(res.cellCount, `report.results[${i}].cellCount`);
    requireNonNegativeFinite(res.actualIterations, `report.results[${i}].actualIterations`);
    const list = byKind.get(kind) ?? [];
    list.push(res);
    byKind.set(kind, list);
  }

  const out: Partial<Record<BenchmarkSolverKind, SolverCostCalibrationProfile>> = {};
  for (const [kind, cases] of byKind.entries()) {
    const base = DEFAULT_SOLVER_COST_CALIBRATION[kind];
    const meshRates = cases.map(c => (c.timing.medianMeshGenerationMs * 1000) / Math.max(1, c.cellCount));
    const solveRates = cases.map(c => {
      const denom = Math.max(1, c.cellCount * Math.max(1, c.actualIterations));
      return Math.max(0.01, (c.timing.medianSolveOnlyMs * 1000) / denom);
    });
    const medMeshUs = median(meshRates);
    const geoSolveUs = geometricMean(solveRates);
    out[kind] = {
      baseOverheadMs: 0.05,
      usPerMeshCell: r4(medMeshUs),
      usPerCellIter: r4(geoSolveUs),
      usPerDofPow15: 0,
      baseSlackMs: slackOverride ?? base.baseSlackMs,
      provenance: `harness-calibrated:${report.suiteVersion}:${report.hardware.runtime}`,
    };
  }
  return out;
}

// --- Versioned Fixed Benchmark Case Set ---

// Analytical references computed in closed form (zero magic numbers):
const AL6061 = FEA_MATERIALS['aluminum-6061'];
const STEEL_A36 = FEA_MATERIALS['steel-a36'];
const STEEL_THERM = THERMAL_MATERIALS['steel-a36'];

// Case 1: Aluminum 6061 cantilever beam L=100, W=10, H=10 mm, Fz=-100 N (Timoshenko deflection)
const CANT_I = (10 * Math.pow(10, 3)) / 12;
const CANT_G = AL6061.youngsModulusMPa / (2 * (1 + AL6061.poissonsRatio));
const CANT_REF_DEFLECTION_MM =
  (100 * Math.pow(100, 3)) / (3 * AL6061.youngsModulusMPa * CANT_I)
  + (100 * 100) / ((5 / 6) * CANT_G * 100);

// Case 2: Steel A36 axial bar L=80, W=10, H=10 mm, Fx=+10000 N -> dL = F*L / (E*A) = 0.04 mm
const AXIAL_REF_ELONGATION_MM = (10_000 * 80) / (STEEL_A36.youngsModulusMPa * 100);

// Case 3: 1D steady conduction slab Lx=100 mm, T(0)=100°C, T(L)=20°C -> T_mean = 60°C
const THERM_1D_REF_MEAN_C = 60.0;

// Case 4: 1D steady convective wall Lx=50 mm, k=50 W/(m*K), T(0)=100°C, h=500 W/(m^2*K), T_inf=20°C
const CONV_R_COND = 0.05 / STEEL_THERM.conductivityWPerMK;
const CONV_R_CONV = 1 / 500;
const CONV_Q = (100 - 20) / (CONV_R_COND + CONV_R_CONV);
const CONV_T_WALL = 20 + CONV_Q * CONV_R_CONV;
const THERM_CONV_REF_MEAN_C = 0.5 * (100 + CONV_T_WALL);

// Case 5: Steel A36 cantilever beam L=100, W=10, H=10 mm -> Euler-Bernoulli 1st bending frequency f1 (Hz)
const MODAL_BETA1 = 1.875104068711961;
const MODAL_L_M = 0.1;
const MODAL_E_PA = STEEL_A36.youngsModulusMPa * 1e6;
const MODAL_I_M4 = (0.01 * Math.pow(0.01, 3)) / 12;
const MODAL_A_M2 = 0.01 * 0.01;
const MODAL_REF_F1_HZ =
  ((MODAL_BETA1 * MODAL_BETA1) / (2 * Math.PI * MODAL_L_M * MODAL_L_M))
  * Math.sqrt((MODAL_E_PA * MODAL_I_M4) / (STEEL_A36.densityKgPerM3 * MODAL_A_M2));

const INTERNAL_FIXED_CASES: readonly SolverBenchmarkCustomCase[] = Object.freeze([
  {
    id: 'structural-cantilever-bending-v1',
    version: SOLVER_BENCHMARK_SUITE_VERSION,
    title: '3D Cantilever Beam Tip Bending (Al-6061, Hex8 C3D8I)',
    solverKind: 'structural-fea-hex8',
    geometrySummary: 'Box 100×10×10 mm, structured 10×2×2 Hex8 mesh (40 elements, 99 nodes)',
    boundaryConditionsSummary: 'Fixed X=0 face; uniform tip shear load Fz=-100 N on X=100 face',
    metricName: 'Tip Z-Deflection Magnitude',
    metricUnit: 'mm',
    referenceFormula: 'Timoshenko beam: FL^3/(3EI) + FL/(kGA)',
    referenceValue: r6(CANT_REF_DEFLECTION_MM),
    relativeTolerancePct: 5.0,
    cellCount: 40,
    dofCount: 99 * 3,
    expectedIterations: 79,
    buildMesh: () => generateHexBoxFeaMesh([[0, 0, 0], [100, 10, 10]], [10, 2, 2]),
    solve: (rawMesh) => {
      const box = rawMesh as ReturnType<typeof generateHexBoxFeaMesh>;
      const constraints = box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));
      const perNodeF = -100 / box.boundaryNodes.maxX.length;
      const loads = box.boundaryNodes.maxX.map(nodeIndex => ({ nodeIndex, forceN: [0, 0, perNodeF] as const }));
      const res = solveStructuralFea3D({
        mesh: box.mesh,
        material: 'aluminum-6061',
        constraints,
        loads,
        formulation: 'incompatible',
        tolerance: 1e-8,
        maxIterations: 2000,
      });
      let sumUz = 0;
      for (const ni of box.boundaryNodes.maxX) sumUz += Math.abs(res.displacementsMM[ni * 3 + 2]);
      return {
        measuredValue: sumUz / box.boundaryNodes.maxX.length,
        converged: res.converged,
        iterations: res.iterations,
      };
    },
  },
  {
    id: 'structural-axial-bar-v1',
    version: SOLVER_BENCHMARK_SUITE_VERSION,
    title: '3D Uniaxial Tension Bar (Steel A36, Hex8)',
    solverKind: 'structural-fea-hex8',
    geometrySummary: 'Box 80×10×10 mm, structured 8×2×2 Hex8 mesh (32 elements, 81 nodes)',
    boundaryConditionsSummary: 'X-roller constraint on X=0 (plus single corner Y/Z pin); uniform axial load Fx=+10,000 N on X=80',
    metricName: 'Tip Axial Elongation',
    metricUnit: 'mm',
    referenceFormula: 'Hooke uniaxial bar: F*L/(E*A)',
    referenceValue: r6(AXIAL_REF_ELONGATION_MM),
    relativeTolerancePct: 2.0,
    cellCount: 32,
    dofCount: 81 * 3,
    expectedIterations: 170,
    buildMesh: () => generateHexBoxFeaMesh([[0, 0, 0], [80, 10, 10]], [8, 2, 2]),
    solve: (rawMesh) => {
      const box = rawMesh as ReturnType<typeof generateHexBoxFeaMesh>;
      // Exact 3-2-1 kinematic support on X=0 face: fix X on all face nodes, fix Y+Z on corner (0,0,0),
      // fix Z on corner (0,10,0) (locks Rx), leaving lateral Poisson contraction completely free.
      const constraints = box.boundaryNodes.minX.map((nodeIndex, k) => ({
        nodeIndex,
        fixX: true,
        fixY: k === 0,
        fixZ: k === 0 || k === 2,
      }));
      const perNodeF = 10_000 / box.boundaryNodes.maxX.length;
      const loads = box.boundaryNodes.maxX.map(nodeIndex => ({ nodeIndex, forceN: [perNodeF, 0, 0] as const }));
      const res = solveStructuralFea3D({
        mesh: box.mesh,
        material: 'steel-a36',
        constraints,
        loads,
        formulation: 'standard',
        tolerance: 1e-8,
        maxIterations: 1500,
      });
      let sumUx = 0;
      for (const ni of box.boundaryNodes.maxX) sumUx += res.displacementsMM[ni * 3];
      return {
        measuredValue: sumUx / box.boundaryNodes.maxX.length,
        converged: res.converged,
        iterations: res.iterations,
      };
    },
  },
  {
    id: 'thermal-1d-conduction-wall-v1',
    version: SOLVER_BENCHMARK_SUITE_VERSION,
    title: '3D Steady 1D Conduction Slab (Al-6061, FVM Jacobi-PCG)',
    solverKind: 'thermal-conduction-3d',
    geometrySummary: 'Slab 100×20×20 mm, structured 12×4×4 FVM grid (192 cells)',
    boundaryConditionsSummary: 'Dirichlet minX=100°C, maxX=20°C; adiabatic Y/Z faces',
    metricName: 'Volume Mean Temperature',
    metricUnit: '°C',
    referenceFormula: 'Linear 1D conduction: (T_hot + T_cold)/2',
    referenceValue: r6(THERM_1D_REF_MEAN_C),
    relativeTolerancePct: 1.0,
    cellCount: 192,
    dofCount: 192,
    expectedIterations: 36,
    buildMesh: () => ({
      boundsMM: [[0, 0, 0], [100, 20, 20]] as const,
      resolution: [12, 4, 4] as const,
      material: 'aluminum-6061' as const,
      boundaries: {
        minX: { kind: 'fixed-temp' as const, tempC: 100 },
        maxX: { kind: 'fixed-temp' as const, tempC: 20 },
      },
      mode: 'steady' as const,
      toleranceC: 1e-6,
      maxIterations: 2000,
    }),
    solve: (cfg) => {
      const res = solveThermalConduction3D(cfg as Parameters<typeof solveThermalConduction3D>[0]);
      return {
        measuredValue: res.meanTempC,
        converged: res.converged,
        iterations: res.iterations,
      };
    },
  },
  {
    id: 'thermal-convective-wall-v1',
    version: SOLVER_BENCHMARK_SUITE_VERSION,
    title: '3D Steady Convective Wall (Steel A36, Robin BC)',
    solverKind: 'thermal-conduction-3d',
    geometrySummary: 'Wall 50×20×20 mm, structured 10×4×4 FVM grid (160 cells)',
    boundaryConditionsSummary: 'Dirichlet minX=100°C, Robin maxX convection h=500 W/(m²·K), T_inf=20°C',
    metricName: 'Volume Mean Temperature',
    metricUnit: '°C',
    referenceFormula: '1D conduction+convection series resistance: 0.5*(T0 + T_inf + q/h)',
    referenceValue: r6(THERM_CONV_REF_MEAN_C),
    relativeTolerancePct: 2.0,
    cellCount: 160,
    dofCount: 160,
    expectedIterations: 27,
    buildMesh: () => ({
      boundsMM: [[0, 0, 0], [50, 20, 20]] as const,
      resolution: [10, 4, 4] as const,
      material: 'steel-a36' as const,
      boundaries: {
        minX: { kind: 'fixed-temp' as const, tempC: 100 },
        maxX: { kind: 'convection' as const, hWPerM2K: 500, ambientTempC: 20 },
      },
      mode: 'steady' as const,
      toleranceC: 1e-6,
      maxIterations: 2000,
    }),
    solve: (cfg) => {
      const res = solveThermalConduction3D(cfg as Parameters<typeof solveThermalConduction3D>[0]);
      return {
        measuredValue: res.meanTempC,
        converged: res.converged,
        iterations: res.iterations,
      };
    },
  },
  {
    id: 'modal-cantilever-f1-v1',
    version: SOLVER_BENCHMARK_SUITE_VERSION,
    title: '3D Clamped Cantilever 1st Bending Mode (Steel A36, SRI Consistent Mass)',
    solverKind: 'modal-subspace-fea',
    geometrySummary: 'Beam 100×10×10 mm, structured 10×2×2 Hex8 mesh (40 elements, 297 DOFs)',
    boundaryConditionsSummary: 'Clamped X=0 face; free vibration lowest 3 modes',
    metricName: 'First Bending Natural Frequency f1',
    metricUnit: 'Hz',
    referenceFormula: 'Euler-Bernoulli cantilever: (1.8751^2 / (2*pi*L^2)) * sqrt(EI/(rho*A))',
    referenceValue: r6(MODAL_REF_F1_HZ),
    relativeTolerancePct: 8.0,
    cellCount: 40,
    dofCount: 99 * 3,
    expectedIterations: 4,
    buildMesh: () => generateHexBoxFeaMesh([[0, 0, 0], [100, 10, 10]], [10, 2, 2]),
    solve: (rawMesh) => {
      const box = rawMesh as ReturnType<typeof generateHexBoxFeaMesh>;
      const fixedConstraints = box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));
      const res = solveStructuralModal({
        mesh: box.mesh,
        material: 'steel-a36',
        fixedConstraints,
        modeCount: 3,
        massFormulation: 'consistent',
        hexFormulation: 'sri',
        tolerance: 1e-6,
        maxIterations: 40,
      });
      return {
        measuredValue: res.modes[0]?.frequencyHz ?? Number.NaN,
        converged: res.converged,
        iterations: res.iterations,
      };
    },
  },
]);

/** Public read-only metadata view of the versioned fixed benchmark case set. */
export const FIXED_SOLVER_BENCHMARK_CASES: readonly SolverBenchmarkCaseMetadata[] = Object.freeze(
  INTERNAL_FIXED_CASES.map(({ buildMesh: _bm, solve: _s, ...meta }) => Object.freeze(meta)),
);

/** Built-in unfavorable / out-of-scope cases explicitly disclosed alongside every report (#4868). */
export const DEFAULT_EXCLUDED_SOLVER_BENCHMARK_CASES: readonly ExcludedSolverBenchmarkCase[] = Object.freeze([
  Object.freeze({
    caseId: 'structural-hyperelastic-large-strain-v1',
    title: 'Hyperelastic Elastomer Large-Strain Compression (>30% strain)',
    solverKind: 'structural-fea-hex8' as const,
    category: 'unfavorable_accuracy_regime' as const,
    reason: 'Small-strain linear elastic H8/Tet4 formulation under-predicts Neo-Hookean large-strain elastomer stiffness above 15% strain; excluded from linear accuracy aggregate and disclosed explicitly until nonlinear total-Lagrangian solver lands.',
  }),
  Object.freeze({
    caseId: 'cfd-high-re-turbulent-3d-v1',
    title: '3D High-Reynolds Turbulent Pipe Flow (Re = 50,000)',
    solverKind: 'lbm-cfd-2d' as const,
    category: 'out_of_scope_physics' as const,
    reason: 'Built-in 2D D2Q9 laminar BGK LBM solver targets low-to-moderate Reynolds 2D flows and lacks 3D LES/RANS turbulence closure; excluded with explicit rationale.',
  }),
]);

// --- Reproducible Measurement Harness ---

function validateCustomCase(c: SolverBenchmarkCustomCase, idx: number): void {
  if (!c || !isPlainObject(c)) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', `customCases[${idx}] must be an object.`);
  }
  assertSafeKeys(c, `customCases[${idx}]`);
  assertSafeId(c.id, `customCases[${idx}].id`);
  assertValidSolverKind(c.solverKind, `customCases[${idx}].solverKind`);
  if (typeof c.title !== 'string' || !c.title.trim()) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', `customCases[${idx}].title must be non-empty.`);
  }
  if (typeof c.referenceValue !== 'number' || !Number.isFinite(c.referenceValue)) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', `customCases[${idx}].referenceValue must be finite.`);
  }
  requirePositiveFinite(c.relativeTolerancePct, `customCases[${idx}].relativeTolerancePct`);
  requirePositiveInt(c.cellCount, `customCases[${idx}].cellCount`);
  requirePositiveInt(c.dofCount, `customCases[${idx}].dofCount`);
  requirePositiveInt(c.expectedIterations, `customCases[${idx}].expectedIterations`);
  if (typeof c.buildMesh !== 'function' || typeof c.solve !== 'function') {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', `customCases[${idx}] requires buildMesh() and solve() functions.`);
  }
}

/**
 * Executes the versioned fixed CAE solver benchmark suite (plus any custom cases), measuring
 * mesh-generation vs solve-only wall times, median across repeated trials, pre-execution cost/runtime
 * interval accuracy, explicit excluded-case disclosures, and SHA-256 report digests (#4868).
 */
export function runSolverBenchmarkSuite(
  options: SolverBenchmarkSuiteOptions = {},
): SolverBenchmarkReport {
  assertPlainObject(options, 'SOLVER_BENCHMARK_INVALID_INPUT', 'runSolverBenchmarkSuite options must be an object.');
  assertSafeKeys(options, 'options');

  const trials = options.trials !== undefined ? requirePositiveInt(options.trials, 'trials', 25) : 3;
  const warmupTrials = options.warmupTrials !== undefined
    ? (() => {
        if (typeof options.warmupTrials !== 'number' || !Number.isInteger(options.warmupTrials) || options.warmupTrials < 0 || options.warmupTrials > 5) {
          throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', `warmupTrials must be an integer in [0, 5] (got ${String(options.warmupTrials)}).`);
        }
        return options.warmupTrials;
      })()
    : 1;

  const pricing = resolvePricing(options.pricing);
  const uncertaintyFactor = options.uncertaintyFactor !== undefined
    ? requirePositiveFinite(options.uncertaintyFactor, 'uncertaintyFactor')
    : 3.0;
  if (uncertaintyFactor < 1) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', `uncertaintyFactor must be >= 1 (got ${uncertaintyFactor}).`);
  }
  const releaseTag = typeof options.releaseTag === 'string' && options.releaseTag.trim().length > 0
    ? options.releaseTag.trim()
    : `v${SOLVER_BENCHMARK_SUITE_VERSION}`;
  if (options.hardware !== undefined) {
    assertPlainObject(options.hardware, 'SOLVER_BENCHMARK_INVALID_INPUT', 'hardware must be an object.');
    assertSafeKeys(options.hardware, 'hardware');
  }
  const hardware: SolverBenchmarkHardwareInfo = options.hardware ?? detectHardwareInfo();
  if (options.clock !== undefined && typeof options.clock !== 'function') {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'clock must be a function returning milliseconds.');
  }
  const nowMs = options.clock ?? (() => performance.now());

  // Validate excludeCaseReasons upfront (prevent silent dropping without rationale & prototype keys).
  const excludeReasons = new Map<string, string>();
  if (options.excludeCaseReasons !== undefined) {
    if (!isPlainObject(options.excludeCaseReasons)) {
      throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'excludeCaseReasons must be an object mapping caseId -> rationale.');
    }
    assertSafeKeys(options.excludeCaseReasons, 'excludeCaseReasons');
    for (const [k, reason] of Object.entries(options.excludeCaseReasons)) {
      const safeId = assertSafeId(k, 'excludeCaseReasons key');
      if (typeof reason !== 'string' || reason.trim().length === 0) {
        throw new SolverBenchmarkError(
          'SOLVER_BENCHMARK_INVALID_INPUT',
          `excludeCaseReasons["${safeId}"] must provide a non-empty exclusion rationale (silent dropping is forbidden).`,
        );
      }
      excludeReasons.set(safeId, reason.trim());
    }
  }

  // Assemble all candidate cases & reject duplicate IDs.
  const allCases: SolverBenchmarkCustomCase[] = [...INTERNAL_FIXED_CASES];
  const seenIds = new Set<string>(INTERNAL_FIXED_CASES.map(c => c.id));
  if (options.customCases !== undefined) {
    if (!Array.isArray(options.customCases)) {
      throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', 'customCases must be an array.');
    }
    options.customCases.forEach((c, idx) => {
      validateCustomCase(c, idx);
      const safeId = c.id.trim();
      if (seenIds.has(safeId)) {
        throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', `Duplicate benchmark case ID "${safeId}".`, { caseId: safeId });
      }
      seenIds.add(safeId);
      allCases.push({ ...c, id: safeId });
    });
  }

  // Validate optional caseIds filter.
  let requestedIdSet: Set<string> | null = null;
  if (options.caseIds !== undefined) {
    if (!Array.isArray(options.caseIds) || options.caseIds.length === 0) {
      throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'caseIds must be a non-empty array when provided.');
    }
    requestedIdSet = new Set<string>();
    for (const rawId of options.caseIds) {
      const safeId = assertSafeId(rawId, 'caseIds[]');
      if (!seenIds.has(safeId)) {
        throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', `Unknown benchmark case ID "${safeId}" in caseIds.`);
      }
      requestedIdSet.add(safeId);
    }
  }

  // Build excludedCases list: always retain built-in unfavorable/out-of-scope disclosures + caller exclusions.
  const excludedCases: ExcludedSolverBenchmarkCase[] = [...DEFAULT_EXCLUDED_SOLVER_BENCHMARK_CASES];
  if (options.extraExcludedCases !== undefined) {
    if (!Array.isArray(options.extraExcludedCases)) {
      throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', 'extraExcludedCases must be an array.');
    }
    for (let i = 0; i < options.extraExcludedCases.length; i++) {
      const ex = options.extraExcludedCases[i];
      assertPlainObject(ex, 'SOLVER_BENCHMARK_INVALID_CASE', `extraExcludedCases[${i}] must be an object.`);
      assertSafeKeys(ex, `extraExcludedCases[${i}]`);
      const id = assertSafeId(ex.caseId, `extraExcludedCases[${i}].caseId`);
      const solverKind = assertValidSolverKind(ex.solverKind, `extraExcludedCases[${i}].solverKind`);
      if (typeof ex.reason !== 'string' || !ex.reason.trim()) {
        throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', `extraExcludedCases[${i}].reason must be non-empty.`);
      }
      const validCategories = new Set<ExcludedCaseCategory>([
        'unfavorable_accuracy_regime',
        'out_of_scope_physics',
        'performance_budget_exceeded',
        'caller_excluded',
      ]);
      if (!validCategories.has(ex.category)) {
        throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_CASE', `extraExcludedCases[${i}].category is invalid (${String(ex.category)}).`);
      }
      excludedCases.push({
        caseId: id,
        title: typeof ex.title === 'string' && ex.title.trim() ? ex.title.trim() : id,
        solverKind,
        category: ex.category,
        reason: ex.reason.trim(),
      });
    }
  }

  const activeCases: SolverBenchmarkCustomCase[] = [];
  for (const c of allCases) {
    const explicitReason = excludeReasons.get(c.id);
    if (explicitReason !== undefined) {
      excludedCases.push({
        caseId: c.id,
        title: c.title,
        solverKind: c.solverKind,
        category: 'caller_excluded',
        reason: explicitReason,
      });
      continue;
    }
    if (requestedIdSet !== null && !requestedIdSet.has(c.id)) {
      excludedCases.push({
        caseId: c.id,
        title: c.title,
        solverKind: c.solverKind,
        category: 'caller_excluded',
        reason: 'Excluded by caller caseIds subset filter.',
      });
      continue;
    }
    activeCases.push(c);
  }

  if (activeCases.length === 0) {
    throw new SolverBenchmarkError('SOLVER_BENCHMARK_INVALID_INPUT', 'No active benchmark cases remain after exclusions.');
  }

  const results: SolverBenchmarkCaseResult[] = [];
  let totalMedianMeshMs = 0;
  let totalMedianSolveMs = 0;
  let totalMedianTotalMs = 0;
  let inRuntimeIntervalCount = 0;
  let inCostIntervalCount = 0;
  let totalEstimatedExpectedUsd = 0;
  let totalActualUsd = 0;
  let maxRelativeErrorPct = 0;

  for (const c of activeCases) {
    // 1. Compute pre-execution runtime & cost estimate BEFORE running the solver.
    const preExecutionEstimate = estimateSolverExecutionCost({
      solverKind: c.solverKind,
      cellCount: c.cellCount,
      dofCount: c.dofCount,
      iterations: c.expectedIterations,
      loadSteps: 1,
      includeMeshGeneration: true,
      uncertaintyFactor,
      pricing,
      calibration: options.calibration,
    });

    // 2. Warmup trials (not included in reported timing medians).
    for (let w = 0; w < warmupTrials; w++) {
      const mesh = c.buildMesh();
      c.solve(mesh);
    }

    // 3. Measured trials with strict mesh-vs-solve separation.
    const trialSamples: SolverBenchmarkTrialSample[] = [];
    let lastSolveOut: { readonly measuredValue: number; readonly converged: boolean; readonly iterations: number } | null = null;
    for (let t = 0; t < trials; t++) {
      const tMesh0 = nowMs();
      const mesh = c.buildMesh();
      const tMesh1 = nowMs();
      const out = c.solve(mesh);
      const tSolve1 = nowMs();

      const meshGenerationMs = Math.max(0, tMesh1 - tMesh0);
      const solveOnlyMs = Math.max(0, tSolve1 - tMesh1);
      const totalMs = meshGenerationMs + solveOnlyMs;
      trialSamples.push({
        trialIndex: t,
        meshGenerationMs: r4(meshGenerationMs),
        solveOnlyMs: r4(solveOnlyMs),
        totalMs: r4(totalMs),
      });
      lastSolveOut = out;
    }

    const medMesh = r4(median(trialSamples.map(s => s.meshGenerationMs)));
    const medSolve = r4(median(trialSamples.map(s => s.solveOnlyMs)));
    const medTotal = r4(median(trialSamples.map(s => s.totalMs)));
    const minTotal = r4(Math.min(...trialSamples.map(s => s.totalMs)));
    const maxTotal = r4(Math.max(...trialSamples.map(s => s.totalMs)));

    const measuredValue = lastSolveOut!.measuredValue;
    const converged = lastSolveOut!.converged;
    const actualIterations = lastSolveOut!.iterations;
    const absErr = Number.isFinite(measuredValue) ? Math.abs(measuredValue - c.referenceValue) : Number.POSITIVE_INFINITY;
    const denom = Math.max(1e-12, Math.abs(c.referenceValue));
    const relErrPct = Number.isFinite(absErr) ? (absErr / denom) * 100 : Number.POSITIVE_INFINITY;
    const passed = converged && Number.isFinite(measuredValue) && relErrPct <= c.relativeTolerancePct;

    const actualCostUsd = r8(pricing.fixedRequestFeeUsd + (medTotal / 1000) * pricing.usdPerCpuSecond);
    const withinRuntime = medTotal >= preExecutionEstimate.runtimeMs.min - 1e-6 && medTotal <= preExecutionEstimate.runtimeMs.max + 1e-6;
    const withinCost = actualCostUsd >= preExecutionEstimate.costUsd.min - 1e-12 && actualCostUsd <= preExecutionEstimate.costUsd.max + 1e-12;
    const ratio = preExecutionEstimate.runtimeMs.median > 0 ? r4(medTotal / preExecutionEstimate.runtimeMs.median) : 1;

    totalMedianMeshMs += medMesh;
    totalMedianSolveMs += medSolve;
    totalMedianTotalMs += medTotal;
    if (withinRuntime) inRuntimeIntervalCount++;
    if (withinCost) inCostIntervalCount++;
    totalEstimatedExpectedUsd += preExecutionEstimate.costUsd.expected;
    totalActualUsd += actualCostUsd;
    if (Number.isFinite(relErrPct)) maxRelativeErrorPct = Math.max(maxRelativeErrorPct, relErrPct);

    results.push({
      caseId: c.id,
      version: c.version,
      title: c.title,
      solverKind: c.solverKind,
      geometrySummary: c.geometrySummary,
      boundaryConditionsSummary: c.boundaryConditionsSummary,
      metricName: c.metricName,
      metricUnit: c.metricUnit,
      referenceFormula: c.referenceFormula,
      referenceValue: r6(c.referenceValue),
      measuredValue: Number.isFinite(measuredValue) ? r6(measuredValue) : Number.NaN,
      absoluteError: Number.isFinite(absErr) ? r6(absErr) : Number.POSITIVE_INFINITY,
      relativeErrorPct: Number.isFinite(relErrPct) ? r4(relErrPct) : Number.POSITIVE_INFINITY,
      relativeTolerancePct: c.relativeTolerancePct,
      converged,
      actualIterations,
      passed,
      cellCount: c.cellCount,
      dofCount: c.dofCount,
      timing: {
        medianMeshGenerationMs: medMesh,
        medianSolveOnlyMs: medSolve,
        medianTotalMs: medTotal,
        minTotalMs: minTotal,
        maxTotalMs: maxTotal,
        trials: trialSamples,
      },
      preExecutionEstimate,
      actualCostUsd,
      withinEstimatedRuntimeInterval: withinRuntime,
      withinEstimatedCostInterval: withinCost,
      runtimeRatioActualToExpected: ratio,
    });
  }

  const passedCount = results.filter(r => r.passed).length;
  const failedCount = results.length - passedCount;

  const summary = {
    executedCount: results.length,
    passedCount,
    failedCount,
    excludedCount: excludedCases.length,
    allPassed: failedCount === 0,
    maxRelativeErrorPct: r4(maxRelativeErrorPct),
    totalMedianMeshMs: r4(totalMedianMeshMs),
    totalMedianSolveMs: r4(totalMedianSolveMs),
    totalMedianTotalMs: r4(totalMedianTotalMs),
    inRuntimeIntervalCount,
    inCostIntervalCount,
    intervalHitRatePct: results.length > 0 ? r4((inRuntimeIntervalCount / results.length) * 100) : 0,
    totalEstimatedExpectedUsd: r8(totalEstimatedExpectedUsd),
    totalActualUsd: r8(totalActualUsd),
  };

  // Machine-independent spec digest over frozen case specs + excluded disclosures.
  const specPayload = JSON.stringify({
    schema: SOLVER_BENCHMARK_SCHEMA,
    suiteVersion: SOLVER_BENCHMARK_SUITE_VERSION,
    cases: activeCases.map(c => ({
      id: c.id,
      version: c.version,
      solverKind: c.solverKind,
      referenceValue: r6(c.referenceValue),
      relativeTolerancePct: c.relativeTolerancePct,
      cellCount: c.cellCount,
      dofCount: c.dofCount,
    })),
    excludedCases,
  });
  const suiteSpecDigestSha256 = computeSha256Hex(specPayload);

  const reportPayload = JSON.stringify({
    schema: SOLVER_BENCHMARK_SCHEMA,
    suiteVersion: SOLVER_BENCHMARK_SUITE_VERSION,
    releaseTag,
    trialsPerCase: trials,
    warmupTrialsPerCase: warmupTrials,
    hardware,
    pricing,
    results,
    excludedCases,
    summary,
    suiteSpecDigestSha256,
  });
  const reportDigestSha256 = computeSha256Hex(reportPayload);

  return {
    schema: SOLVER_BENCHMARK_SCHEMA,
    suiteVersion: SOLVER_BENCHMARK_SUITE_VERSION,
    releaseTag,
    trialsPerCase: trials,
    warmupTrialsPerCase: warmupTrials,
    hardware,
    pricing,
    results,
    excludedCases,
    summary,
    suiteSpecDigestSha256,
    reportDigestSha256,
  };
}

/**
 * Formats a `SolverBenchmarkReport` as a public, release-ready Markdown document exposing
 * accuracy vs analytical references, mesh-included vs mesh-excluded timings, pre-execution
 * cost/runtime intervals vs actuals, hardware conditions, SHA-256 digests, and ALL excluded cases.
 */
function mdCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
}

export function formatSolverBenchmarkReport(report: SolverBenchmarkReport): string {
  assertPlainObject(report, 'SOLVER_BENCHMARK_INVALID_INPUT', 'formatSolverBenchmarkReport requires a valid SolverBenchmarkReport object.');
  if (
    !isPlainObject(report.hardware)
    || !isPlainObject(report.pricing)
    || !isPlainObject(report.summary)
    || !Array.isArray(report.results)
    || !Array.isArray(report.excludedCases)
  ) {
    throw new SolverBenchmarkError(
      'SOLVER_BENCHMARK_INVALID_INPUT',
      'formatSolverBenchmarkReport requires hardware, pricing, summary, results[], and excludedCases[].',
    );
  }
  const lines: string[] = [];
  lines.push(`# BaroCSS CAE Solver Benchmark & Cost Transparency Report (${report.releaseTag})`);
  lines.push('');
  lines.push(`- **Schema**: \`${report.schema}\` (Suite \`v${report.suiteVersion}\`)`);
  lines.push(`- **Hardware / Runtime**: \`${report.hardware.runtime}\` (\`${report.hardware.platform}/${report.hardware.arch}\`${report.hardware.cpuCount ? `, ${report.hardware.cpuCount} CPUs` : ''})`);
  lines.push(`- **Trials**: ${report.trialsPerCase} measured (median reported), ${report.warmupTrialsPerCase} warmup`);
  lines.push(`- **Pricing Schedule**: $${report.pricing.usdPerCpuSecond}/CPU-s + $${report.pricing.fixedRequestFeeUsd} base (${report.pricing.source}, as of ${report.pricing.asOfDate})`);
  lines.push(`- **Spec SHA-256**: \`${report.suiteSpecDigestSha256}\``);
  lines.push(`- **Report SHA-256**: \`${report.reportDigestSha256}\``);
  lines.push(`- **Summary**: ${report.summary.passedCount}/${report.summary.executedCount} passed (${report.summary.excludedCount} excluded with rationale), pre-execution interval hit rate ${report.summary.intervalHitRatePct}%`);
  lines.push('');
  lines.push('## Accuracy & Runtime (Mesh-Excluded vs Mesh-Included Medians)');
  lines.push('');
  lines.push('| Case ID | Solver | Cells / DOFs | Reference | Measured | Rel Err (%) | Tol (%) | Mesh (ms) | Solve (ms) | Total (ms) | Status |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const r of report.results) {
    lines.push(
      `| \`${r.caseId}\` | \`${r.solverKind}\` | ${r.cellCount} / ${r.dofCount} | ${r.referenceValue} ${r.metricUnit} | ${r.measuredValue} ${r.metricUnit} | ${r.relativeErrorPct}% | ${r.relativeTolerancePct}% | ${r.timing.medianMeshGenerationMs} | ${r.timing.medianSolveOnlyMs} | ${r.timing.medianTotalMs} | ${r.passed ? 'PASS' : 'FAIL'} |`,
    );
  }
  lines.push('');
  lines.push('## Pre-Execution Cost & Runtime Interval Transparency');
  lines.push('');
  lines.push('| Case ID | Est Runtime [min..med..max] (ms) | Actual Total (ms) | Est Cost [min..exp..max] (USD) | Actual Cost (USD) | In Interval |');
  lines.push('| --- | --- | ---: | --- | ---: | --- |');
  for (const r of report.results) {
    const est = r.preExecutionEstimate;
    lines.push(
      `| \`${r.caseId}\` | [${est.runtimeMs.min} .. ${est.runtimeMs.median} .. ${est.runtimeMs.max}] | ${r.timing.medianTotalMs} | [$${est.costUsd.min} .. $${est.costUsd.expected} .. $${est.costUsd.max}] | $${r.actualCostUsd} | ${r.withinEstimatedRuntimeInterval ? 'YES' : 'NO'} |`,
    );
  }
  lines.push('');
  lines.push('## Explicitly Disclosed Excluded & Unfavorable Cases');
  lines.push('');
  if (report.excludedCases.length === 0) {
    lines.push('_None._');
  } else {
    lines.push('| Case ID | Solver | Category | Exclusion Rationale |');
    lines.push('| --- | --- | --- | --- |');
    for (const ex of report.excludedCases) {
      lines.push(`| \`${mdCell(ex.caseId)}\` | \`${ex.solverKind}\` | \`${ex.category}\` | ${mdCell(ex.reason)} |`);
    }
  }
  lines.push('');
  return lines.join('\n');
}
