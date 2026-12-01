import type { Command, Selection } from '@barocss/cad-model/app/commands';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { CutDraft } from '../../app/assemblyCutDraft';
import type { CommandPickScope } from '../../app/commandReferencePicking';
import type { StudioNotice } from '../../app/studioNotice';
import { defaultObjectSnapKinds, type ObjectSnapKinds } from '../../sketch/objectSnapKinds';
import type { HistoryMenuTarget } from '../../ui/FeatureHistoryBar';
import type { SketchState } from '../../viewport/Viewport';
import { createSliceStore, type SliceStore } from './createSlice';

export interface CommandSliceState {
  sketch: SketchState | null;
  previewBodies: BodyResult[] | null;
  bodyDrag: { matrix: Float64Array; settling: boolean } | null;
  cutDraft: CutDraft | null;
  restart: Command | null;
  historyMenu: HistoryMenuTarget | null;
  objectSnapKinds: ObjectSnapKinds;
  notice: StudioNotice | null;
}

export interface CommandSliceRefs {
  sketchGeneration: { current: number };
  projectionRequest: { current: number };
  previewFor: { current: string | null };
  cutSourceIntent: { current: { doc: StudioDoc; selection: Selection; index: number } | null };
  footprintState: { current: { ready: boolean; midpointReady: boolean; insetReady: boolean; editor: number | null; selection: Selection | null } };
  commandPickScope: { current: CommandPickScope | null };
}

export interface CommandSlice {
  readonly store: SliceStore<CommandSliceState>;
  readonly refs: CommandSliceRefs;
}

export function createCommandSlice(): CommandSlice {
  const store = createSliceStore<CommandSliceState>({
    sketch: null,
    previewBodies: null,
    bodyDrag: null,
    cutDraft: null,
    restart: null,
    historyMenu: null,
    objectSnapKinds: defaultObjectSnapKinds(),
    notice: null,
  });

  const refs: CommandSliceRefs = {
    sketchGeneration: { current: 0 },
    projectionRequest: { current: 0 },
    previewFor: { current: null },
    cutSourceIntent: { current: null },
    footprintState: { current: { ready: false, midpointReady: false, insetReady: false, editor: null, selection: null } },
    commandPickScope: { current: null },
  };

  return { store, refs };
}
