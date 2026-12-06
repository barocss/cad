import {
  CadOperationAbortError,
  evaluateCadPart,
  reevaluate,
  type CadPartDocument,
  type CadPartEvaluationOptions,
  type CadPartSnapshot,
} from '@barocss/cad';
import { Lanes } from './lanes';

/**
 * Function signature compatible with `@barocss/cad-react/sdk`'s `CadDocumentEvaluator`.
 */
export type CadPartEvaluatorFn = (
  document: CadPartDocument,
  options?: CadPartEvaluationOptions,
) => Promise<CadPartSnapshot>;

export interface CadPartEvaluatorOptions {
  /** Lane identifier used to discard superseded evaluations. Default: `'cad-part'`. */
  readonly lane?: string;
  /**
   * Optional custom async transport (e.g., Web Worker RPC).
   * When omitted, runs asynchronously via microtask scheduling with incremental `reevaluate` caching.
   */
  readonly transport?: (
    document: CadPartDocument,
    previous: CadPartSnapshot | null,
    options?: CadPartEvaluationOptions,
  ) => Promise<CadPartSnapshot>;
}

export interface CadPartEvaluatorStats {
  readonly evaluations: number;
  readonly incrementalHits: number;
  readonly superseded: number;
  readonly errors: number;
  readonly disposed: boolean;
}

export interface CadPartEvaluatorController {
  /** Evaluate a `CadPartDocument` asynchronously; throws `CadOperationAbortError` if superseded or disposed. */
  evaluate: CadPartEvaluatorFn;
  /** Convenience bound function matching `@barocss/cad-react/sdk`'s `useCadDocument({ evaluator })`. */
  asEvaluator(): CadPartEvaluatorFn;
  /** Cancel any in-flight evaluation on this evaluator's lane. */
  cancel(): void;
  /** Clear the cached previous snapshot so the next evaluation runs cleanly from scratch. */
  reset(): void;
  /** Cancel pending work, clear caches, and reject subsequent evaluations. */
  dispose(): void;
  /** Point-in-time counters for observability and testing. */
  stats(): CadPartEvaluatorStats;
}

/**
 * Create a lane-guarded async `CadPartDocument` evaluator controller that plugs directly into
 * `@barocss/cad-react/sdk`'s `useCadDocument(doc, { evaluator: controller.asEvaluator() })`.
 */
export function createCadPartEvaluator(options: CadPartEvaluatorOptions = {}): CadPartEvaluatorController {
  const lane = options.lane ?? 'cad-part';
  const transport = options.transport;
  const lanes = new Lanes();
  let disposed = false;
  let revision = 0;
  let previous: CadPartSnapshot | null = null;
  let evaluations = 0;
  let incrementalHits = 0;
  let superseded = 0;
  let errors = 0;

  const evaluate: CadPartEvaluatorFn = async (document, evalOptions) => {
    if (disposed) {
      throw new CadOperationAbortError('CadPartEvaluator has been disposed');
    }
    const rev = ++revision;
    const reply = await lanes.run(lane, { revision: rev, source: '' }, async () => {
      await Promise.resolve();
      if (disposed) {
        throw new CadOperationAbortError('CadPartEvaluator has been disposed');
      }
      evaluations++;
      try {
        if (transport) {
          return await transport(document, previous, evalOptions);
        }
        if (previous) {
          incrementalHits++;
          return reevaluate(previous, document, evalOptions);
        }
        return evaluateCadPart(document, undefined, evalOptions);
      } catch (cause) {
        errors++;
        throw cause;
      }
    });
    if (reply.stale || disposed) {
      superseded++;
      throw new CadOperationAbortError(`CadPartEvaluator request ${rev} superseded`);
    }
    previous = reply.result;
    return reply.result;
  };

  return {
    evaluate,
    asEvaluator: () => evaluate,
    cancel() {
      lanes.cancel(lane);
    },
    reset() {
      previous = null;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      lanes.cancelAll();
      previous = null;
    },
    stats(): CadPartEvaluatorStats {
      return { evaluations, incrementalHits, superseded, errors, disposed };
    },
  };
}
