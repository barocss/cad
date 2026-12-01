import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { EngineClient, Lanes } from '@barocss/cad-worker';

export type CasualEvalMode = 'worker' | 'sync';

export interface CasualEngineAdapter {
  readonly mode: CasualEvalMode;
  evaluateSync(doc: StudioDoc): EvalResult;
  evaluateAsync(lane: string, doc: StudioDoc): Promise<{ stale: true } | { stale: false; result: EvalResult }>;
  cancel(lane: string): void;
  dispose(): void;
}

/**
 * Worker-capable CAD evaluation adapter for Casual Studio backed by `@barocss/cad-worker`.
 * Uses `EngineClient` + `Lanes` off the main thread in browser runtimes and falls back to
 * synchronous `evaluateDoc` when Web Workers are unavailable or explicitly disabled.
 */
export function createCasualEngineAdapter(options?: { preferWorker?: boolean }): CasualEngineAdapter {
  const canUseWorker = (options?.preferWorker ?? true) && typeof Worker === 'function';
  let client: EngineClient | null = canUseWorker ? new EngineClient() : null;
  let workerBroken = false;
  const lanes = new Lanes();
  let revision = 1;

  if (client) {
    client.onFailure(() => {
      workerBroken = true;
    });
  }

  return {
    get mode(): CasualEvalMode {
      return client && !workerBroken ? 'worker' : 'sync';
    },
    evaluateSync(doc: StudioDoc): EvalResult {
      return evaluateDoc(doc, 0, 8);
    },
    async evaluateAsync(lane: string, doc: StudioDoc): Promise<{ stale: true } | { stale: false; result: EvalResult }> {
      const rev = revision++;
      const reply = await lanes.run(lane, { revision: rev, source: lane }, async () => {
        if (client && !workerBroken) {
          const result = await client.part(doc, rev, 'part');
          if (!workerBroken) return result;
        }
        return evaluateDoc(doc, rev, 8);
      });
      if (reply.stale) return { stale: true };
      return { stale: false, result: reply.result };
    },
    cancel(lane: string): void {
      lanes.cancel(lane);
    },
    dispose(): void {
      client?.dispose();
      client = null;
    },
  };
}

let sharedAdapter: CasualEngineAdapter | null = null;

/** Shared Casual Studio worker adapter (lazily instantiated). */
export function casualEngine(): CasualEngineAdapter {
  sharedAdapter ??= createCasualEngineAdapter();
  return sharedAdapter;
}
