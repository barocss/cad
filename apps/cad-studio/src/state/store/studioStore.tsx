import { createContext, useContext, type ReactNode } from 'react';
import { starterDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { createAiSlice, type AiSlice, type AiSliceState } from './aiSlice';
import { createCommandSlice, type CommandSlice, type CommandSliceState } from './commandSlice';
import { useSliceSelector } from './createSlice';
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
