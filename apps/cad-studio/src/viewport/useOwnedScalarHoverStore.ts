import { useCallback, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import { createValueStore, type ValueStore } from '../state/valueStore';

/**
 * ValueStore-backed variant of `useOwnedScalarHover`: preserves the exact per-owner epoch
 * retirement semantics while updating subscribers (e.g. `MapLegend`) directly without
 * re-rendering the root `StudioShell` on pointer movement.
 */
export function useOwnedScalarHoverStore(owner: object | null): {
  store: ValueStore<number | null>;
  setHover: Dispatch<SetStateAction<number | null>>;
} {
  const epoch = useMemo(() => (owner ? {} : null), [owner]);
  const current = useRef(epoch);
  current.current = epoch;
  const sampleStore = useMemo(() => createValueStore<{ owner: object; value: number } | null>(null), []);

  const setHover = useCallback((next: SetStateAction<number | null>) => {
    if (current.current !== epoch) return;
    sampleStore.set(previous => {
      if (current.current !== epoch) return previous;
      const value = typeof next === 'function'
        ? next(previous?.owner === epoch ? previous.value : null)
        : next;
      if (!epoch || value === null || !Number.isFinite(value)) {
        return previous === null ? previous : null;
      }
      return previous?.owner === epoch && previous.value === value ? previous : { owner: epoch, value };
    });
  }, [epoch, sampleStore]);

  const setHoverRef = useRef(setHover);
  setHoverRef.current = setHover;

  const store = useMemo<ValueStore<number | null>>(() => ({
    get: () => {
      const sample = sampleStore.get();
      return epoch && sample?.owner === epoch ? sample.value : null;
    },
    set: next => setHoverRef.current(next),
    subscribe: sampleStore.subscribe,
  }), [epoch, sampleStore]);

  return { store, setHover };
}
