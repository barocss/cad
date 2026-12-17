/**
 * Agent-surface Custom Kernel Op Lifecycle & Refusal-Case Bundle (`#4601`).
 *
 * Provides the local CLI/MCP workflow for autonomous kernel-op rescue loops:
 *   1. Capture reproducible `RefusalCaseBundle`s when a kernel op throws a typed refusal.
 *   2. Register candidate solver code (`op`, `targetRefusalCodes`, source code).
 *   3. Execute candidates inside an isolated Worker thread with `timeoutMs`, memory limits,
 *      and `createWorkerRealmHardeningPrelude()` (blocking filesystem/network/process globals).
 *   4. Route execution through `KernelOpShadowHarness` (`shadow-compare` / `rescue` / `override`).
 *   5. Query accumulated `ShadowDiffReport`s, summaries, and automated promotion gates.
 */
import { Worker } from 'node:worker_threads';
import {
  KernelOpShadowHarness,
  createWorkerRealmHardeningPrelude,
  kernelDiagnosticOf,
  type KernelOpExecutionMode,
  type KernelOpKind,
  type RescueValidationResult,
  type ShadowCandidateSummary,
  type ShadowDiffReport,
  type ShadowPromotionDecision,
  type ShadowPromotionPolicy,
} from '@barocss/cad/plugin';

export const REFUSAL_CASE_BUNDLE_SCHEMA = 'barocss-refusal-case-bundle' as const;
export const REFUSAL_CASE_BUNDLE_VERSION = 1 as const;

export const DEFAULT_KERNEL_OP_TIMEOUT_MS = 1500;
export const DEFAULT_KERNEL_OP_MAX_MEMORY_MB = 64;

export interface RefusalCaseBundle<TInput = unknown> {
  readonly schema: typeof REFUSAL_CASE_BUNDLE_SCHEMA;
  readonly version: typeof REFUSAL_CASE_BUNDLE_VERSION;
  readonly id: string;
  readonly op: KernelOpKind;
  readonly refusalCode: string;
  readonly refusalMessage: string;
  readonly input: TInput;
  readonly capturedAt: string;
}

export interface KernelOpSandboxOptions {
  readonly timeoutMs?: number;
  readonly maxMemoryMb?: number;
}

export type SandboxFailureCode =
  | 'SANDBOX_TIMEOUT'
  | 'SANDBOX_MEMORY_LIMIT'
  | 'SANDBOX_POLICY_VIOLATION'
  | 'SANDBOX_RUNTIME_ERROR';

export interface SandboxExecutionResult<TOutput = unknown> {
  readonly ok: boolean;
  readonly value?: TOutput;
  readonly errorCode?: SandboxFailureCode;
  readonly errorMessage?: string;
  readonly durationMs: number;
}

export interface RegisteredCandidateRecord {
  readonly id: string;
  readonly op: KernelOpKind;
  readonly code: string;
  readonly targetRefusalCodes: readonly string[];
  readonly description?: string;
  readonly registeredAt: string;
}

export interface RegisterKernelOpCandidateInput {
  readonly id: string;
  readonly op: KernelOpKind;
  readonly code: string;
  readonly targetRefusalCodes?: readonly string[];
  readonly description?: string;
}

export interface KernelOpMcpLifecycleToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export const KERNEL_OP_LIFECYCLE_TOOL_NAMES = Object.freeze([
  'kernel_op_register_candidate',
  'kernel_op_run',
  'kernel_op_get_reports',
  'kernel_op_evaluate_promotion',
  'kernel_op_capture_refusal',
  'kernel_op_replay_refusal',
] as const);

export type KernelOpLifecycleToolName = (typeof KERNEL_OP_LIFECYCLE_TOOL_NAMES)[number];

export const KERNEL_OP_LIFECYCLE_TOOLS: readonly KernelOpMcpLifecycleToolDescriptor[] = Object.freeze([
  {
    name: 'kernel_op_register_candidate',
    description: 'Register a candidate custom kernel op solver with target op and refusal codes.',
    inputSchema: {
      type: 'object',
      required: ['id', 'op', 'code'],
      properties: {
        id: { type: 'string' },
        op: { type: 'string' },
        code: { type: 'string' },
        targetRefusalCodes: { type: 'array', items: { type: 'string' } },
        description: { type: 'string' },
      },
    },
  },
  {
    name: 'kernel_op_run',
    description: 'Run a registered candidate inside an isolated worker sandbox in shadow-compare or rescue mode.',
    inputSchema: {
      type: 'object',
      required: ['op', 'input', 'mode'],
      properties: {
        op: { type: 'string' },
        candidateId: { type: 'string' },
        mode: { type: 'string', enum: ['baseline', 'shadow-compare', 'rescue', 'override'] },
        input: {},
        timeoutMs: { type: 'number' },
        maxMemoryMb: { type: 'number' },
      },
    },
  },
  {
    name: 'kernel_op_get_reports',
    description: 'Retrieve accumulated ShadowDiffReports and aggregated candidate summary metrics.',
    inputSchema: {
      type: 'object',
      properties: {
        candidateId: { type: 'string' },
      },
    },
  },
  {
    name: 'kernel_op_evaluate_promotion',
    description: 'Evaluate the automated promotion gate for a registered candidate.',
    inputSchema: {
      type: 'object',
      required: ['candidateId'],
      properties: {
        candidateId: { type: 'string' },
        policy: { type: 'object' },
      },
    },
  },
  {
    name: 'kernel_op_capture_refusal',
    description: 'Capture a reproducible refusal-case bundle from a typed kernel refusal.',
    inputSchema: {
      type: 'object',
      required: ['op', 'refusalCode', 'refusalMessage', 'input'],
      properties: {
        id: { type: 'string' },
        op: { type: 'string' },
        refusalCode: { type: 'string' },
        refusalMessage: { type: 'string' },
        input: {},
      },
    },
  },
  {
    name: 'kernel_op_replay_refusal',
    description: 'Replay a captured refusal-case bundle against the baseline kernel op.',
    inputSchema: {
      type: 'object',
      required: ['bundle'],
      properties: {
        bundle: { type: 'object' },
      },
    },
  },
]);

const BRACKETED_CODE_RE = /\[([A-Z][A-Z0-9_]+)\]/;

function extractRefusalCode(err: unknown): string {
  const diag = kernelDiagnosticOf(err);
  const message = err instanceof Error ? err.message : String(err);
  const errCode =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : undefined;
  return diag?.diagnosticCode ?? BRACKETED_CODE_RE.exec(message)?.[1] ?? errCode ?? 'UNKNOWN_REFUSAL';
}

export function captureRefusalCaseBundle<TInput>(
  op: KernelOpKind,
  input: TInput,
  err: unknown,
  id?: string,
): RefusalCaseBundle<TInput> {
  const refusalCode = extractRefusalCode(err);
  const refusalMessage = err instanceof Error ? err.message : String(err);
  return Object.freeze({
    schema: REFUSAL_CASE_BUNDLE_SCHEMA,
    version: REFUSAL_CASE_BUNDLE_VERSION,
    id: id?.trim() || `refusal-${op}-${refusalCode.toLowerCase()}`,
    op,
    refusalCode,
    refusalMessage,
    input,
    capturedAt: new Date().toISOString(),
  });
}

export function serializeRefusalCaseBundle(bundle: RefusalCaseBundle): string {
  return JSON.stringify(bundle, null, 2);
}

export function parseRefusalCaseBundle<TInput = unknown>(rawJson: string): RefusalCaseBundle<TInput> {
  const parsed = JSON.parse(rawJson) as Partial<RefusalCaseBundle<TInput>>;
  if (parsed?.schema !== REFUSAL_CASE_BUNDLE_SCHEMA || parsed?.version !== REFUSAL_CASE_BUNDLE_VERSION) {
    throw new Error('Invalid refusal-case bundle schema or version');
  }
  if (!parsed.id || !parsed.op || !parsed.refusalCode || typeof parsed.refusalMessage !== 'string') {
    throw new Error('Refusal-case bundle is missing required fields');
  }
  return Object.freeze({
    schema: REFUSAL_CASE_BUNDLE_SCHEMA,
    version: REFUSAL_CASE_BUNDLE_VERSION,
    id: parsed.id,
    op: parsed.op,
    refusalCode: parsed.refusalCode,
    refusalMessage: parsed.refusalMessage,
    input: parsed.input as TInput,
    capturedAt: parsed.capturedAt ?? new Date().toISOString(),
  });
}

export interface ReplayRefusalResult {
  readonly reproduced: boolean;
  readonly expectedCode: string;
  readonly actualCode: string | null;
  readonly actualMessage?: string;
}

export function replayRefusalCaseBundle<TInput>(
  bundle: RefusalCaseBundle<TInput>,
  runBaseline: (input: TInput) => unknown,
): ReplayRefusalResult {
  try {
    runBaseline(bundle.input);
    return Object.freeze({
      reproduced: false,
      expectedCode: bundle.refusalCode,
      actualCode: null,
    });
  } catch (err) {
    const actualCode = extractRefusalCode(err);
    const actualMessage = err instanceof Error ? err.message : String(err);
    return Object.freeze({
      reproduced: actualCode === bundle.refusalCode,
      expectedCode: bundle.refusalCode,
      actualCode,
      actualMessage,
    });
  }
}

const STATIC_FORBIDDEN_RE =
  /\b(?:require\s*\(|import\s*\(|child_process\b|node:fs\b|node:net\b|node:http\b|node:https\b|process\.|fetch\s*\()/;

/**
 * Execute untrusted candidate kernel op code inside an isolated Node Worker thread
 * with realm hardening, strict timeout termination, and V8 memory ceiling.
 */
export async function executeCandidateInWorkerSandbox<TInput = unknown, TOutput = unknown>(
  code: string,
  input: TInput,
  options: KernelOpSandboxOptions = {},
): Promise<SandboxExecutionResult<TOutput>> {
  const timeoutMs = Math.max(50, Math.min(30_000, options.timeoutMs ?? DEFAULT_KERNEL_OP_TIMEOUT_MS));
  const maxMemoryMb = Math.max(16, Math.min(512, options.maxMemoryMb ?? DEFAULT_KERNEL_OP_MAX_MEMORY_MB));
  const t0 = Date.now();

  if (STATIC_FORBIDDEN_RE.test(code)) {
    return {
      ok: false,
      errorCode: 'SANDBOX_POLICY_VIOLATION',
      errorMessage: 'Candidate code references forbidden host, filesystem, or network APIs',
      durationMs: Date.now() - t0,
    };
  }

  const prelude = createWorkerRealmHardeningPrelude({ allowedFetchOrigins: [] });
  const workerScript = `
    'use strict';
    const { parentPort, workerData } = require('node:worker_threads');
    try {
      const fn = new Function('input', ${JSON.stringify(prelude)} + '\\nreturn (function(input) {\\n' + workerData.code + '\\n})(input);');
      const result = fn(workerData.input);
      parentPort.postMessage({ ok: true, value: result });
    } catch (err) {
      const message = err && err.message ? String(err.message) : String(err);
      parentPort.postMessage({ ok: false, errorCode: 'SANDBOX_RUNTIME_ERROR', errorMessage: message });
    }
  `;

  return await new Promise<SandboxExecutionResult<TOutput>>((resolve) => {
    let settled = false;
    const finish = (res: SandboxExecutionResult<TOutput>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const worker = new Worker(workerScript, {
      eval: true,
      workerData: { code, input },
      resourceLimits: {
        maxOldGenerationSizeMb: maxMemoryMb,
        maxYoungGenerationSizeMb: Math.max(8, Math.floor(maxMemoryMb / 4)),
      },
    });

    const timer = setTimeout(() => {
      void worker.terminate();
      finish({
        ok: false,
        errorCode: 'SANDBOX_TIMEOUT',
        errorMessage: `Candidate exceeded sandbox timeout (${timeoutMs} ms)`,
        durationMs: Date.now() - t0,
      });
    }, timeoutMs);

    worker.on('message', (msg: { ok: boolean; value?: TOutput; errorCode?: SandboxFailureCode; errorMessage?: string }) => {
      void worker.terminate();
      if (msg.ok) {
        finish({ ok: true, value: msg.value, durationMs: Date.now() - t0 });
      } else {
        finish({
          ok: false,
          errorCode: msg.errorCode ?? 'SANDBOX_RUNTIME_ERROR',
          errorMessage: msg.errorMessage ?? 'Candidate threw inside worker sandbox',
          durationMs: Date.now() - t0,
        });
      }
    });

    worker.on('error', (err: Error & { code?: string }) => {
      void worker.terminate();
      const isOom = err.code === 'ERR_WORKER_OUT_OF_MEMORY' || /out of memory/i.test(err.message);
      finish({
        ok: false,
        errorCode: isOom ? 'SANDBOX_MEMORY_LIMIT' : 'SANDBOX_RUNTIME_ERROR',
        errorMessage: err.message,
        durationMs: Date.now() - t0,
      });
    });

    worker.on('exit', (exitCode) => {
      if (!settled && exitCode !== 0) {
        finish({
          ok: false,
          errorCode: 'SANDBOX_RUNTIME_ERROR',
          errorMessage: `Worker exited abnormally with code ${exitCode}`,
          durationMs: Date.now() - t0,
        });
      }
    });
  });
}

export interface KernelOpRunReport<TResult = unknown> {
  readonly ok: boolean;
  readonly usedCandidate: boolean;
  readonly result?: TResult;
  readonly report: ShadowDiffReport | null;
  readonly baselineErrorCode?: string;
  readonly sandboxErrorCode?: SandboxFailureCode;
  readonly errorMessage?: string;
}

/**
 * Stateful manager backing CLI and MCP custom kernel op lifecycle tools.
 */
export class KernelOpLifecycleManager {
  readonly harness: KernelOpShadowHarness;
  private readonly records = new Map<string, RegisteredCandidateRecord>();

  constructor(harness?: KernelOpShadowHarness) {
    this.harness = harness ?? new KernelOpShadowHarness({ mode: 'shadow-compare', requireCorpusCertificationForOverride: true });
  }

  registerCandidate(spec: RegisterKernelOpCandidateInput): RegisteredCandidateRecord {
    const id = spec.id.trim();
    const op = spec.op.trim();
    if (!id) throw new RangeError('registerCandidate: id must be non-empty');
    if (!op) throw new RangeError('registerCandidate: op must be non-empty');
    if (typeof spec.code !== 'string' || !spec.code.trim()) {
      throw new RangeError('registerCandidate: code must be a non-empty string');
    }
    const record: RegisteredCandidateRecord = Object.freeze({
      id,
      op,
      code: spec.code,
      targetRefusalCodes: Object.freeze([...(spec.targetRefusalCodes ?? [])]),
      ...(spec.description ? { description: spec.description } : {}),
      registeredAt: new Date().toISOString(),
    });
    this.records.set(id, record);
    return record;
  }

  listCandidates(op?: KernelOpKind): readonly RegisteredCandidateRecord[] {
    const all = Array.from(this.records.values());
    return op === undefined ? all : all.filter((c) => c.op === op);
  }

  private selectCandidate(op: KernelOpKind, candidateId?: string, refusalCode?: string): RegisteredCandidateRecord | undefined {
    if (candidateId) {
      const explicit = this.records.get(candidateId);
      if (!explicit) throw new Error(`Unknown candidate "${candidateId}"`);
      return explicit;
    }
    let wildcard: RegisteredCandidateRecord | undefined;
    for (const rec of this.records.values()) {
      if (rec.op !== op) continue;
      if (rec.targetRefusalCodes.length > 0) {
        if (refusalCode && rec.targetRefusalCodes.includes(refusalCode)) return rec;
      } else if (!wildcard) {
        wildcard = rec;
      }
    }
    return wildcard;
  }

  async runWithSandbox<TInput, TResult>(options: {
    readonly op: KernelOpKind;
    readonly mode: KernelOpExecutionMode;
    readonly input: TInput;
    readonly baseline: (input: TInput) => TResult;
    readonly candidateId?: string;
    readonly sandbox?: KernelOpSandboxOptions;
    readonly validateRescue?: (value: TResult, input: TInput) => RescueValidationResult | readonly string[];
  }): Promise<KernelOpRunReport<TResult>> {
    if (options.mode === 'baseline') {
      try {
        return { ok: true, usedCandidate: false, result: options.baseline(options.input), report: null };
      } catch (err) {
        return {
          ok: false,
          usedCandidate: false,
          report: null,
          baselineErrorCode: extractRefusalCode(err),
          errorMessage: err instanceof Error ? err.message : String(err),
        };
      }
    }

    const t0Base = Date.now();
    let baselineErr: unknown;
    let baselineOk = false;
    let baseResult: TResult | undefined;
    try {
      baseResult = options.baseline(options.input);
      baselineOk = true;
    } catch (err) {
      baselineErr = err;
    }
    const baseMs = Date.now() - t0Base;
    const baseCode = baselineOk ? undefined : extractRefusalCode(baselineErr);
    const baseMsg = baselineOk ? undefined : (baselineErr instanceof Error ? baselineErr.message : String(baselineErr));

    const candidate = this.selectCandidate(options.op, options.candidateId, baseCode);
    if (!candidate) {
      if (baselineOk) {
        return { ok: true, usedCandidate: false, result: baseResult, report: null };
      }
      return {
        ok: false,
        usedCandidate: false,
        report: null,
        baselineErrorCode: baseCode,
        errorMessage: baseMsg,
      };
    }

    // In rescue mode when baseline threw, verify targetRefusalCodes match if declared
    if (
      options.mode === 'rescue' &&
      !baselineOk &&
      candidate.targetRefusalCodes.length > 0 &&
      (!baseCode || !candidate.targetRefusalCodes.includes(baseCode))
    ) {
      return {
        ok: false,
        usedCandidate: false,
        report: null,
        baselineErrorCode: baseCode,
        errorMessage: baseMsg,
      };
    }

    const sb = await executeCandidateInWorkerSandbox<TInput, TResult>(candidate.code, options.input, options.sandbox);
    if (!sb.ok) {
      const verdict = options.mode === 'rescue' && !baselineOk ? 'BLOCKED_RESCUE_INVALID' : 'BLOCKED_NON_MANIFOLD_OR_CRASH';
      const report: ShadowDiffReport = Object.freeze({
        op: options.op,
        candidateId: candidate.id,
        mode: options.mode,
        verdict,
        baseValid: baselineOk,
        expValid: false,
        baseVolumeMm3: null,
        expVolumeMm3: null,
        volumeDeltaMm3: null,
        volumeDriftRatio: null,
        faceCountDelta: null,
        edgeCountDelta: null,
        maxVertexHausdorffMm: null,
        topoKeyStabilityRatio: null,
        speedupRatio: baseMs / Math.max(sb.durationMs, 1),
        baseMs,
        expMs: sb.durationMs,
        error: sb.errorMessage,
        ...(baseCode && baseMsg ? { baselineError: Object.freeze({ code: baseCode, message: baseMsg }) } : {}),
        issues: [sb.errorMessage ?? sb.errorCode ?? 'Sandbox execution failed'],
      });
      this.harness.importReportsJson(JSON.stringify({ reports: [report] }));
      return {
        ok: baselineOk,
        usedCandidate: false,
        ...(baselineOk ? { result: baseResult } : {}),
        report,
        ...(baseCode ? { baselineErrorCode: baseCode } : {}),
        sandboxErrorCode: sb.errorCode,
        errorMessage: sb.errorMessage ?? baseMsg,
      };
    }

    // Baseline failed & sandbox returned output -> rescue path
    if (options.mode === 'rescue' && !baselineOk) {
      let extraIssues: readonly string[] = [];
      let passed = true;
      let validation: RescueValidationResult | undefined;
      if (options.validateRescue) {
        const res = options.validateRescue(sb.value as TResult, options.input);
        if (Array.isArray(res)) {
          extraIssues = res;
          passed = res.length === 0;
        } else {
          validation = res as RescueValidationResult;
          passed = validation.passed;
          extraIssues = validation.issues;
        }
      }
      const report: ShadowDiffReport = Object.freeze({
        op: options.op,
        candidateId: candidate.id,
        mode: 'rescue',
        verdict: passed ? 'RESCUED' : 'BLOCKED_RESCUE_INVALID',
        baseValid: false,
        expValid: passed,
        baseVolumeMm3: null,
        expVolumeMm3: null,
        volumeDeltaMm3: validation?.volumeChangeMm3 ?? null,
        volumeDriftRatio: null,
        faceCountDelta: null,
        edgeCountDelta: null,
        maxVertexHausdorffMm: null,
        topoKeyStabilityRatio: null,
        speedupRatio: baseMs / Math.max(sb.durationMs, 1),
        baseMs,
        expMs: sb.durationMs,
        baselineError: Object.freeze({ ...(baseCode ? { code: baseCode } : {}), message: baseMsg ?? '' }),
        ...(validation ? { rescueValidation: validation } : {}),
        ...(extraIssues.length > 0 ? { issues: extraIssues } : {}),
      });
      this.harness.importReportsJson(JSON.stringify({ reports: [report] }));
      return passed
        ? { ok: true, usedCandidate: true, result: sb.value as TResult, report, baselineErrorCode: baseCode }
        : {
            ok: false,
            usedCandidate: false,
            report,
            baselineErrorCode: baseCode,
            errorMessage: extraIssues[0] ?? baseMsg,
          };
    }

    // Baseline succeeded -> shadow-compare / override parity via harness
    const outcome = this.harness.run({
      op: options.op,
      mode: options.mode === 'rescue' ? 'shadow-compare' : options.mode,
      input: options.input,
      baseline: () => baseResult as TResult,
      candidate: {
        id: candidate.id,
        op: options.op,
        targetRefusalCodes: candidate.targetRefusalCodes,
        execute: () => sb.value as TResult,
      },
    });
    return {
      ok: true,
      usedCandidate: outcome.usedCandidate,
      result: outcome.result,
      report: outcome.report,
    };
  }

  getReports(candidateId?: string): {
    readonly reports: readonly ShadowDiffReport[];
    readonly summary?: ShadowCandidateSummary;
  } {
    const reports = this.harness.getReports(candidateId);
    return candidateId
      ? { reports, summary: this.harness.summarizeCandidate(candidateId) }
      : { reports };
  }

  evaluatePromotion(candidateId: string, policy: ShadowPromotionPolicy = {}): ShadowPromotionDecision {
    return this.harness.evaluatePromotionGate(candidateId, policy);
  }
}

/**
 * Dispatch an MCP lifecycle tool call against a `KernelOpLifecycleManager`.
 */
export async function handleKernelOpLifecycleTool(
  manager: KernelOpLifecycleManager,
  name: string,
  args: Readonly<Record<string, unknown>>,
  resolveBaseline: (op: KernelOpKind) => (input: unknown) => unknown,
): Promise<unknown> {
  switch (name) {
    case 'kernel_op_register_candidate':
      return manager.registerCandidate({
        id: String(args.id ?? ''),
        op: String(args.op ?? ''),
        code: String(args.code ?? ''),
        targetRefusalCodes: Array.isArray(args.targetRefusalCodes)
          ? args.targetRefusalCodes.map(String)
          : undefined,
        description: typeof args.description === 'string' ? args.description : undefined,
      });

    case 'kernel_op_run': {
      const op = String(args.op ?? '');
      const mode = String(args.mode ?? 'shadow-compare') as KernelOpExecutionMode;
      return manager.runWithSandbox({
        op,
        mode,
        input: args.input,
        baseline: resolveBaseline(op),
        candidateId: typeof args.candidateId === 'string' ? args.candidateId : undefined,
        sandbox: {
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
          maxMemoryMb: typeof args.maxMemoryMb === 'number' ? args.maxMemoryMb : undefined,
        },
      });
    }

    case 'kernel_op_get_reports':
      return manager.getReports(typeof args.candidateId === 'string' ? args.candidateId : undefined);

    case 'kernel_op_evaluate_promotion':
      return manager.evaluatePromotion(
        String(args.candidateId ?? ''),
        (args.policy && typeof args.policy === 'object' ? args.policy : {}) as ShadowPromotionPolicy,
      );

    case 'kernel_op_capture_refusal':
      return captureRefusalCaseBundle(
        String(args.op ?? ''),
        args.input,
        new Error(`[${String(args.refusalCode ?? 'UNKNOWN_REFUSAL')}] ${String(args.refusalMessage ?? '')}`),
        typeof args.id === 'string' ? args.id : undefined,
      );

    case 'kernel_op_replay_refusal': {
      const bundle = args.bundle as RefusalCaseBundle;
      return replayRefusalCaseBundle(bundle, resolveBaseline(bundle.op));
    }

    default:
      throw new Error(`Unknown kernel op lifecycle tool: "${name}"`);
  }
}
