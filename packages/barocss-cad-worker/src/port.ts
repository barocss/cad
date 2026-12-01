import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type EvalOperationOptions, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { CadOperationAbortError, isAbortError } from '@barocss/cad';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import type { MassFields, NativeMassEnvelope } from '@barocss/cad-model/engine/nativeMassWire';
import { EngineClient, type EngineClientOptions, type WorkerOperationOptions } from './client';

export interface EngineMassPatch {
  ref: number;
  fields: MassFields;
  nativeMass: NativeMassEnvelope;
}

/** Minimal engine port contract compatible with `@barocss/cad-react`'s `EnginePort`. */
export interface CadEnginePort {
  evaluate(doc: StudioDoc, revision: number, screwWinding?: number, options?: WorkerOperationOptions): Promise<EvalResult | null>;
  restart(): boolean;
  dispose(): void;
  onFailure(listener: (error: FriendlyError) => void): () => void;
  onMasses(listener: (patches: EngineMassPatch[]) => void): () => void;
}

/** Create a worker-backed `CadEnginePort` powered by `EngineClient`. */
export function createWorkerEnginePort(options?: EngineClientOptions): CadEnginePort {
  return new EngineClient(options);
}

/**
 * Create an in-process async `CadEnginePort` backed by `evaluateDoc`.
 * Useful as a fallback in environments without Web Workers (SSR, Node tests, restricted iframes).
 */
export function createSyncEnginePort(): CadEnginePort {
  let disposed = false;
  let latest = 0;
  const failureListeners = new Set<(error: FriendlyError) => void>();
  const massListeners = new Set<(patches: EngineMassPatch[]) => void>();

  return {
    async evaluate(doc: StudioDoc, revision: number, screwWinding?: number, options?: EvalOperationOptions): Promise<EvalResult | null> {
      if (disposed) return null;
      if (options?.signal?.aborted) throw new CadOperationAbortError('Operation aborted');
      const ticket = ++latest;
      await Promise.resolve();
      if (options?.signal?.aborted) throw new CadOperationAbortError('Operation aborted');
      if (disposed || ticket !== latest) return null;
      try {
        const result = evaluateDoc(doc, revision, 8, false, screwWinding, options);
        if (options?.signal?.aborted) throw new CadOperationAbortError('Operation aborted');
        if (disposed || ticket !== latest) return null;
        return result;
      } catch (cause) {
        if (isAbortError(cause)) throw cause;
        const error: FriendlyError = {
          title: 'Evaluation failed',
          hint: 'Check the model inputs and try again.',
          detail: cause instanceof Error ? cause.message : String(cause),
        };
        for (const listen of failureListeners) listen(error);
        return { ok: false, revision, error, wallTime: 0 };
      }
    },
    restart(): boolean {
      if (disposed) return false;
      latest++;
      return true;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      latest++;
      failureListeners.clear();
      massListeners.clear();
    },
    onFailure(listener: (error: FriendlyError) => void): () => void {
      if (disposed) return () => {};
      failureListeners.add(listener);
      return () => { failureListeners.delete(listener); };
    },
    onMasses(listener: (patches: EngineMassPatch[]) => void): () => void {
      if (disposed) return () => {};
      massListeners.add(listener);
      return () => { massListeners.delete(listener); };
    },
  };
}

/**
 * Default engine port factory: prefers the shared Web Worker `EngineClient` when `Worker` is available,
 * and falls back cleanly to `createSyncEnginePort()` in headless/Node environments.
 */
export function createDefaultEnginePort(options?: EngineClientOptions): CadEnginePort {
  if (options?.createWorker || typeof Worker === 'function') {
    return createWorkerEnginePort(options);
  }
  return createSyncEnginePort();
}
