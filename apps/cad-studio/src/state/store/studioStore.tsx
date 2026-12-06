import { createContext, useContext, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { starterDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { createAiSlice, type AiSlice, type AiSliceState } from './aiSlice';
import { createCommandSlice, type CommandSlice, type CommandSliceState } from './commandSlice';
import { useSliceSelector, type SliceStore } from './createSlice';
import { createDocumentSlice, type DocumentSlice, type DocumentSliceState } from './documentSlice';
import { createSelectionSlice, type SelectionSlice, type SelectionSliceState } from './selectionSlice';
import { createViewportSlice, type ViewportSlice, type ViewportSliceState } from './viewportSlice';

/**
 * Unified CAD Studio domain store composed of 5 typed `useSyncExternalStore` slices (#915):
 * Document, Selection, Viewport, Command, and AI.
 */
export interface StudioStore {
  readonly document: DocumentSlice;
  readonly selection: SelectionSlice;
  readonly viewport: ViewportSlice;
  readonly command: CommandSlice;
  readonly ai: AiSlice;
}

export function createStudioStore(initialDoc: StudioDoc = starterDoc()): StudioStore {
  return {
    document: createDocumentSlice(initialDoc),
    selection: createSelectionSlice(),
    viewport: createViewportSlice(),
    command: createCommandSlice(),
    ai: createAiSlice(),
  };
}

const StudioStoreContext = createContext<StudioStore | null>(null);

export function StudioStoreProvider({ store, children }: { store: StudioStore; children: ReactNode }) {
  return <StudioStoreContext.Provider value={store}>{children}</StudioStoreContext.Provider>;
}

export function useStudioStore(): StudioStore {
  const store = useContext(StudioStoreContext);
  if (!store) throw new Error('useStudioStore must be used inside StudioStoreProvider');
  return store;
}

export function useDocumentSelector<T>(selector: (state: DocumentSliceState) => T, isEqual?: (a: T, b: T) => boolean): T {
  return useSliceSelector(useStudioStore().document.store, selector, isEqual);
}

export function useSelectionSelector<T>(selector: (state: SelectionSliceState) => T, isEqual?: (a: T, b: T) => boolean): T {
  return useSliceSelector(useStudioStore().selection.store, selector, isEqual);
}

export function useViewportSelector<T>(selector: (state: ViewportSliceState) => T, isEqual?: (a: T, b: T) => boolean): T {
  return useSliceSelector(useStudioStore().viewport.store, selector, isEqual);
}

export function useCommandSelector<T>(selector: (state: CommandSliceState) => T, isEqual?: (a: T, b: T) => boolean): T {
  return useSliceSelector(useStudioStore().command.store, selector, isEqual);
}

export function useAiSelector<T>(selector: (state: AiSliceState) => T, isEqual?: (a: T, b: T) => boolean): T {
  return useSliceSelector(useStudioStore().ai.store, selector, isEqual);
}

const NOOP_SUBSCRIBE = () => () => undefined;

function useOptionalSliceSelector<S extends object, T>(
  sliceStore: SliceStore<S> | null,
  selector: (state: S) => T,
  fallback: T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const cache = useRef<{ has: boolean; value: T }>({ has: false, value: fallback });
  const getSnapshot = () => {
    const next = sliceStore ? selector(sliceStore.get()) : fallback;
    if (cache.current.has && isEqual(cache.current.value, next)) {
      return cache.current.value;
    }
    cache.current = { has: true, value: next };
    return next;
  };
  return useSyncExternalStore(sliceStore ? sliceStore.subscribe : NOOP_SUBSCRIBE, getSnapshot, getSnapshot);
}

/** Subscribe to `selection` slice when mounted inside `StudioStoreProvider`, else fall back to prop value. */
export function useOptionalSelectionSelector<T>(
  selector: (state: SelectionSliceState) => T,
  fallback: T,
  isEqual?: (a: T, b: T) => boolean,
): T {
  const store = useContext(StudioStoreContext);
  return useOptionalSliceSelector(store ? store.selection.store : null, selector, fallback, isEqual);
}

/** Subscribe to `viewport` slice when mounted inside `StudioStoreProvider`, else fall back to prop value. */
export function useOptionalViewportSelector<T>(
  selector: (state: ViewportSliceState) => T,
  fallback: T,
  isEqual?: (a: T, b: T) => boolean,
): T {
  const store = useContext(StudioStoreContext);
  return useOptionalSliceSelector(store ? store.viewport.store : null, selector, fallback, isEqual);
}
