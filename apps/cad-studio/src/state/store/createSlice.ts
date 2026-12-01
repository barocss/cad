import { useRef, useSyncExternalStore } from 'react';

export type SliceUpdater<S> = S | ((prev: S) => S);

export interface SliceStore<S> {
  get(): S;
  set(update: SliceUpdater<S>): void;
  patch(partial: Partial<S>): void;
  subscribe(listener: () => void): () => void;
}

/**
 * Lightweight typed external store slice backed by React 19's `useSyncExternalStore` (arch #915).
 * Synchronous `.get()` eliminates manual shadow `useRef` mirroring while selectors keep re-renders scoped.
 */
export function createSliceStore<S extends object>(initial: S): SliceStore<S> {
  let state = initial;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  return {
    get: () => state,
    set(update: SliceUpdater<S>) {
      const next = typeof update === 'function' ? (update as (prev: S) => S)(state) : update;
      if (Object.is(next, state)) return;
      state = next;
      emit();
    },
    patch(partial: Partial<S>) {
      let changed = false;
      for (const key of Object.keys(partial) as (keyof S)[]) {
        if (!Object.is(state[key], partial[key])) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
      state = { ...state, ...partial };
      emit();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** Subscribe to a derived slice value with optional equality check (default `Object.is`). */
export function useSliceSelector<S, T>(
  store: SliceStore<S>,
  selector: (state: S) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const cache = useRef<{ has: boolean; value: T }>({ has: false, value: undefined as T });
  const getSnapshot = () => {
    const next = selector(store.get());
    if (cache.current.has && isEqual(cache.current.value, next)) {
      return cache.current.value;
    }
    cache.current = { has: true, value: next };
    return next;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/** Live ref-like bridge reading/writing a single property of a slice store without duplicate shadow refs. */
export function fieldRef<S extends object, K extends keyof S>(store: SliceStore<S>, key: K): { current: S[K] } {
  return {
    get current() {
      return store.get()[key];
    },
    set current(value: S[K]) {
      const prev = store.get();
      if (!Object.is(prev[key], value)) {
        store.set({ ...prev, [key]: value });
      }
    },
  };
}
