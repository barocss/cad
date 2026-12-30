// Optional per-request preparation accounting and whole-candidate native query leases.
export const NATIVE_PROBE_OPTIONAL_LIMITS = Object.freeze({ work: 2000000, queries: 1048576, queryWork: 64 });
export class NativeProbeInvariantError extends Error { constructor(message: string) { super(message); this.name = 'NativeProbeInvariantError'; } }
/** This type may be caught ONLY before a candidate native probe is activated. */
export class NativeProbePreparationCapacity extends Error { constructor(message: string) { super(message); this.name = 'NativeProbePreparationCapacity'; } }
export interface NativeProbeQueryLease {
  consume(): void;
  finish(): void;
  readonly maximumQueries: number;
}
export interface NativeProbeBudgetSnapshot {
  readonly usedWork: number; readonly reservedWork: number; readonly usedQueries: number; readonly reservedQueries: number; readonly activeLeases: number;
}
/** Exact current generic silhouette path: N initial tests plus at most30 per adjacent interval. */
export function maximumNativeProbeQueries(sampleCount: number): number | undefined {
  if (!Number.isSafeInteger(sampleCount) || sampleCount < 2 || sampleCount > Math.floor(Number.MAX_SAFE_INTEGER / 31)) return;
  const maximum = 31 * sampleCount - 30;
  return Number.isSafeInteger(maximum) ? maximum : undefined;
}
export function assertProbeInvariant(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new NativeProbeInvariantError(detail);
}

export function createNativeProbeBudget() {
  let usedWork = 0, reservedWork = 0, usedQueries = 0, reservedQueries = 0, activeLeases = 0;
  return {
    snapshot(): NativeProbeBudgetSnapshot { return Object.freeze({ usedWork, reservedWork, usedQueries, reservedQueries, activeLeases }); },
    canPrepare(work: number): boolean {
      assertProbeInvariant(activeLeases === 0, 'Optional metadata preflight during active visibility.');
      return Number.isSafeInteger(work) && work >= 0 && work <= NATIVE_PROBE_OPTIONAL_LIMITS.work - usedWork - reservedWork;
    },
    chargePreparation(work: number): void {
      assertProbeInvariant(Number.isSafeInteger(work) && work >= 0, 'Invalid optional preparation accounting.');
      assertProbeInvariant(activeLeases === 0, 'Native geometry preparation during an active visibility lease.');
      if (work > NATIVE_PROBE_OPTIONAL_LIMITS.work - usedWork - reservedWork) throw new NativeProbePreparationCapacity('Optional native preparation allowance unavailable.');
      usedWork += work;
    },
    reserveVisibility(sampleCount: number): NativeProbeQueryLease | undefined {
      assertProbeInvariant(activeLeases === 0, 'Nested native visibility leases.');
      const maximum = maximumNativeProbeQueries(sampleCount); if (maximum === undefined) return;
      const work = maximum * NATIVE_PROBE_OPTIONAL_LIMITS.queryWork;
      if (!Number.isSafeInteger(work) || work > NATIVE_PROBE_OPTIONAL_LIMITS.work - usedWork - reservedWork
        || maximum > NATIVE_PROBE_OPTIONAL_LIMITS.queries - usedQueries - reservedQueries) return;
      reservedWork += work; reservedQueries += maximum; activeLeases++;
      let remaining = maximum, complete = false;
      return {
        maximumQueries: maximum,
        consume(): void {
          assertProbeInvariant(!complete && remaining > 0 && activeLeases === 1, 'Native probe exceeded/used an inactive whole-candidate reservation.');
          remaining--; reservedQueries--; usedQueries++;
          reservedWork -= NATIVE_PROBE_OPTIONAL_LIMITS.queryWork; usedWork += NATIVE_PROBE_OPTIONAL_LIMITS.queryWork;
        },
        finish(): void {
          assertProbeInvariant(!complete && activeLeases === 1, 'Native visibility lease finished twice or lost its owner.');
          reservedWork -= remaining * NATIVE_PROBE_OPTIONAL_LIMITS.queryWork; reservedQueries -= remaining;
          remaining = 0; complete = true; activeLeases--;
        },
      };
    },
  };
}

/** Synchronous owner cleanup. A thrown undefined is distinct from successful undefined. */
export function runNativeProbeCleanup<Result>(run: () => Result, cleanup: (() => void) | undefined, doubleFailureMessage: string): Result {
  let failed = false, failure: unknown, result: Result | undefined;
  try { result = run(); }
  catch (error) { failed = true; failure = error; }
  if (cleanup) {
    try { cleanup(); }
    catch (error) {
      if (failed) throw new AggregateError([failure, error], doubleFailureMessage, { cause: failure });
      throw error;
    }
  }
  if (failed) throw failure;
  return result as Result;
}
