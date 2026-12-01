// Cooperative cancellation & progress reporting across heavy kernel operations (Fillet, SubD, Boolean, Shell, STEP import).
export interface CadOperationProgress {
  readonly stage: string;
  readonly completed: number;
  readonly total: number;
  readonly fraction: number;
  readonly featureId?: string;
  readonly detail?: string;
}

export class CadOperationAbortError extends Error {
  readonly code = 'ABORT_ERR';
  constructor(message = 'Operation aborted') {
    super(message);
    this.name = 'AbortError';
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || (error as { code?: unknown }).code === 'ABORT_ERR');
}

interface CancelScope {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: CadOperationProgress) => void;
}

let activeScope: CancelScope | null = null;

function reasonText(reason: unknown): string {
  if (typeof reason === 'string' && reason.trim()) return reason;
  if (reason instanceof Error && reason.message) return reason.message;
  return 'Operation aborted';
}

export function throwIfCancelled(signal: AbortSignal | undefined = activeScope?.signal): void {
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
