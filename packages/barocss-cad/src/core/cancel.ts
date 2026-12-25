// Cooperative cancellation & progress reporting across heavy kernel operations (Fillet, SubD, Boolean, Shell, STEP import).
import { KernelError } from './barocss-error.js';
import { clamp } from './vec3.js';

/** Keep the host's full AbortSignal type when available. The kernel only reads these two fields. */
export type CadAbortSignal = typeof globalThis extends { AbortSignal: { prototype: infer Signal } }
  ? Signal
  : { readonly aborted: boolean; readonly reason?: unknown };

export interface CadOperationProgress {
  readonly stage: string;
  readonly completed: number;
  readonly total: number;
  readonly fraction: number;
  readonly featureId?: string;
  readonly detail?: string;
}

export class CadOperationAbortError extends KernelError {
  readonly code = 'ABORT_ERR';
  constructor(message = 'Operation aborted') {
    super(message, { code: 'ABORT_ERR' });
    this.name = 'AbortError';
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || (error as { code?: unknown }).code === 'ABORT_ERR');
}

interface CancelScope {
  readonly signal?: CadAbortSignal;
  readonly onProgress?: (progress: CadOperationProgress) => void;
}

let activeScope: CancelScope | null = null;

function reasonText(reason: unknown): string {
  if (typeof reason === 'string' && reason.trim()) return reason;
  if (reason instanceof Error && reason.message) return reason.message;
  return 'Operation aborted';
}

export function throwIfCancelled(signal: CadAbortSignal | undefined = activeScope?.signal): void {
  if (signal?.aborted) throw new CadOperationAbortError(reasonText(signal.reason));
}

export function reportOperationProgress(progress: CadOperationProgress): void {
  activeScope?.onProgress?.(progress);
}

export function reportStageProgress(stage: string, completed: number, total: number, detail?: string, featureId?: string): void {
  throwIfCancelled();
  const safeTotal = Math.max(1, total);
  const clamped = clamp(completed, 0, safeTotal);
  reportOperationProgress({
    stage,
    completed: clamped,
    total: safeTotal,
    fraction: clamped / safeTotal,
    ...(featureId !== undefined ? { featureId } : {}),
    ...(detail !== undefined ? { detail } : {}),
  });
}

export function withOperationCancel<T>(scope: CancelScope, fn: () => T): T {
  const previous = activeScope;
  const signal = scope.signal ?? previous?.signal;
  const onProgress = scope.onProgress ?? previous?.onProgress;
  throwIfCancelled(signal);
  activeScope = signal || onProgress ? { signal, onProgress } : previous;
  try {
    return fn();
  } finally {
    activeScope = previous;
  }
}

/** A wall-clock budget installed by {@link withOperationDeadline}. */
export interface OperationDeadline {
  /** The budget in milliseconds this deadline was created with. */
  readonly budgetMs: number;
  /** Whether the budget has run out. */
  readonly expired: () => boolean;
  /** Milliseconds left before the budget runs out (0 once expired). */
  readonly remainingMs: () => number;
  /** Whether the enclosing (caller's) cancel signal was aborted — a real cancel, not this budget. */
  readonly outerAborted: () => boolean;
}

const monotonicNow = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Run `fn` under a wall-clock budget composed with the active cancel scope: every cooperative
 * `throwIfCancelled()` checkpoint inside `fn` (per Boolean face pair, per shell slab union, per fillet wave …)
 * throws {@link CadOperationAbortError} once the budget runs out, so a pathological retry ladder stops instead of
 * hanging. Nested deadlines compose (the tightest wins) and a caller's real abort still wins over the budget;
 * use `deadline.outerAborted()` to tell the two apart when converting the abort into a typed refusal.
 */
export function withOperationDeadline<T>(budgetMs: number, fn: (deadline: OperationDeadline) => T): T {
  const outer = activeScope?.signal;
  const limit = Number.isFinite(budgetMs) ? Math.max(0, budgetMs) : Number.POSITIVE_INFINITY;
  const end = monotonicNow() + limit;
  const deadline: OperationDeadline = {
    budgetMs: limit,
    expired: () => monotonicNow() >= end,
    remainingMs: () => Math.max(0, end - monotonicNow()),
    outerAborted: () => outer?.aborted === true,
  };
  const signal = {
    get aborted() { return outer?.aborted === true || deadline.expired(); },
    get reason() { return outer?.aborted ? outer.reason : `operation exceeded its ${limit} ms budget`; },
  } as unknown as CadAbortSignal;
  return withOperationCancel({ signal }, () => fn(deadline));
}

/**
 * Drive a cancelable generator step-by-step, restoring cancel scope between `yieldTick()` awaits
 * so worker message loops can receive incoming cancel messages between steps.
 */
export async function runCancelableStepsAsync<T>(
  scope: CancelScope,
  createSteps: () => Generator<void, T, void>,
  yieldTick: () => Promise<void> = () => Promise.resolve(),
  runStep: <R>(fn: () => R) => R = fn => fn(),
): Promise<T> {
  const previous = activeScope;
  const signal = scope.signal ?? previous?.signal;
  const onProgress = scope.onProgress ?? previous?.onProgress;
  throwIfCancelled(signal);
  const stepScope: CancelScope = signal || onProgress ? { signal, onProgress } : {};
  const steps = createSteps();
  const advanceStep = () => runStep(() => withOperationCancel(stepScope, () => steps.next()));
  while (true) {
    const next = advanceStep();
    if (next.done) return next.value;
    await yieldTick();
    throwIfCancelled(signal);
  }
}
