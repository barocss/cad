// One request's existing circular coefficient work, with optional owned query holds.
// A hold is capacity only: actual 64/128 charges remain monotone and are never refunded.
import { maximumNativeProbeQueries } from './brep-hidden-native-probe-budget.js';

const LIMIT = 2000000;
export class CircularQueryInvariantError extends Error {
  constructor(message: string) { super(message); this.name = 'CircularQueryInvariantError'; }
}
export interface CircularQueryOwner { readonly body: object; readonly edge: object }
export interface CircularQueryLease {
  evaluate(test: () => boolean): boolean;
  refine(transitions: number): 'native' | 'optional-refinement-capacity-decline';
  finish(): void;
}
function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CircularQueryInvariantError(message);
}
/** No public HLR option. Unsealed direct support callers keep their original accounting. */
export function createCircularQueryBudget() {
  let work = 0, held = 0;
  let phase: 'setup' | 'visibility' | 'closed' = 'setup';
  let active: { owner: CircularQueryOwner; front: boolean; hidden: boolean; inTest: boolean; frontSeen: boolean; hiddenSeen: boolean } | undefined;
  const actualCharge = (count: number) => {
    work += count;
    if (work > LIMIT) throw new Error('Circular silhouette coefficient work budget exceeded.');
  };
  return {
    charge(count: number): void {
      invariant(phase === 'setup', 'Circular coefficient preparation after visibility was sealed/closed.');
      actualCharge(count);
    },
    query(count: 64 | 128, body: object, edge: object): void {
      invariant(count === 64 || count === 128, 'Unknown circular query charge.');
      if (phase === 'setup') { actualCharge(count); return; }
      invariant(phase === 'visibility' && active?.inTest, 'Circular query outside an active owned test.');
      invariant(active.owner.body === body && active.owner.edge === edge, 'Foreign circular query lease owner.');
      invariant(held >= count, 'Circular query exceeded its held work.');
      if (count === 128) {
        invariant(active.hidden && !active.hiddenSeen && !active.frontSeen, 'Repeated/out-of-order circular hidden query.');
        active.hiddenSeen = true;
      } else {
        invariant(active.front && !active.frontSeen && (!active.hidden || active.hiddenSeen), 'Repeated/out-of-order circular front query.');
        active.frontSeen = true;
      }
      held -= count; actualCharge(count);
    },
    seal(): void {
      invariant(phase === 'setup' && active === undefined && held === 0, 'Circular preparation sealed more than once.');
      phase = 'visibility';
    },
    begin(owner: CircularQueryOwner, sampleCount: number, hooks: { front: boolean; hidden: boolean }): { kind: 'active'; lease: CircularQueryLease } | { kind: 'declined'; reason: 'optional-initial-query-capacity' } {
      invariant(phase === 'visibility' && active === undefined && held === 0, 'Nested/unsealed circular visibility lease.');
      invariant(maximumNativeProbeQueries(sampleCount) !== undefined && sampleCount <= 4001, 'Unknown owning circle sample bound.');
      const unit = (hooks.front ? 64 : 0) + (hooks.hidden ? 128 : 0);
      invariant(unit > 0, 'Empty circular query permission.');
      const initial = unit * sampleCount;
      if (initial > LIMIT - work) return { kind: 'declined', reason: 'optional-initial-query-capacity' };
      held = initial;
      const state = { owner, ...hooks, inTest: false, frontSeen: false, hiddenSeen: false };
      active = state;
      let stage: 'initial' | 'refine' | 'fallback' | 'finished' = 'initial', tests = 0, maximum = sampleCount;
      return { kind: 'active', lease: {
        evaluate(test: () => boolean): boolean {
          invariant(active === state && !state.inTest && (stage === 'initial' || stage === 'refine') && tests < maximum, 'Circular test exceeded/used an inactive stage.');
          tests++; state.inTest = true; state.frontSeen = state.hiddenSeen = false;
          let result: boolean;
          try { result = test(); }
          catch (error) { state.inTest = false; throw error; }
          state.inTest = false;
          return result;
        },
        refine(transitions: number): 'native' | 'optional-refinement-capacity-decline' {
          invariant(active === state && stage === 'initial' && !state.inTest && tests === sampleCount, 'Circular refinement planned before complete initial states.');
          invariant(Number.isSafeInteger(transitions) && transitions >= 0 && transitions < sampleCount, 'Invalid owning initial transition count.');
          maximum = 30 * transitions; tests = 0;
          const required = unit * maximum;
          if (required > LIMIT - work) { held = 0; stage = 'fallback'; return 'optional-refinement-capacity-decline'; }
          held = required; stage = 'refine'; return 'native';
        },
        finish(): void {
          invariant(active === state && stage !== 'finished' && !state.inTest, 'Circular lease finished twice or during a callback.');
          held = 0; active = undefined; stage = 'finished';
        },
      } };
    },
    close(): void {
      invariant(phase !== 'closed' && active === undefined && held === 0, 'Circular request closed with a live lease or more than once.');
      phase = 'closed';
    },
    snapshot() { return Object.freeze({ work, held, phase, active: active !== undefined }); },
  };
}
