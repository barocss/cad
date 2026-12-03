// Cooperative cancellation & progress reporting across heavy kernel operations (Fillet, SubD, Boolean, Shell, STEP import).
import { KernelError } from './barocss-error.js';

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
  const clamped = Math.max(0, Math.min(safeTotal, completed));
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
