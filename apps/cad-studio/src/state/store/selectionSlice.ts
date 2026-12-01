import type { Selection } from '@barocss/cad-model/app/commands';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import { emptySel } from '../../app/studioConstants';
import { createSliceStore, type SliceStore } from './createSlice';

export interface SelectionSliceState {
  selection: Selection;
  pick: Vec3 | null;
  instanceSel: string[];
  directSel: string[];
  skeletonSel: number[];
  rowHover: number | null;
  renaming: string | null;
  expanded: string[];
}

export interface SelectionSlice {
  readonly store: SliceStore<SelectionSliceState>;
  clearAll(): void;
}

export function createSelectionSlice(): SelectionSlice {
  const store = createSliceStore<SelectionSliceState>({
    selection: emptySel,
    pick: null,
    instanceSel: [],
    directSel: [],
    skeletonSel: [],
    rowHover: null,
    renaming: null,
    expanded: [],
  });

  return {
    store,
    clearAll() {
      store.patch({ selection: emptySel, instanceSel: [], directSel: [], skeletonSel: [] });
    },
  };
}
