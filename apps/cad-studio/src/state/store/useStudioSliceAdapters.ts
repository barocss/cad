import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { StudioWorkspace } from '../../app/workspaceIa';
import { fieldRef, type SliceStore } from './createSlice';
import { useStudioStore, type StudioStore } from './studioStore';

function makeSetter<S extends object, K extends keyof S>(
  store: SliceStore<S>,
  key: K,
): Dispatch<SetStateAction<S[K]>> {
  return (update: SetStateAction<S[K]>) => {
    const prev = store.get()[key];
    const next = typeof update === 'function'
      ? (update as (p: S[K]) => S[K])(prev)
      : update;
    if (!Object.is(prev, next)) {
      store.patch({ [key]: next } as unknown as Partial<S>);
    }
  };
}

/**
 * Subscribe to the 5 domain slices of `StudioStore` and expose stable React-compatible setters
 * plus synchronous live field refs (eliminating scattered manual shadow `useRef`s).
 */
export function useStudioDomainSlices(overrideStore?: StudioStore) {
  const ctxStore = useStudioStore();
  const store = overrideStore ?? ctxStore;

  const docState = useSyncExternalStore(store.document.store.subscribe, store.document.store.get, store.document.store.get);
  const selState = useSyncExternalStore(store.selection.store.subscribe, store.selection.store.get, store.selection.store.get);
  const viewState = useSyncExternalStore(store.viewport.store.subscribe, store.viewport.store.get, store.viewport.store.get);
  const cmdState = useSyncExternalStore(store.command.store.subscribe, store.command.store.get, store.command.store.get);
  const aiState = useSyncExternalStore(store.ai.store.subscribe, store.ai.store.get, store.ai.store.get);

  const actions = useMemo(() => {
    const d = store.document.store;
    const s = store.selection.store;
    const v = store.viewport.store;
    const c = store.command.store;
    const a = store.ai.store;

    return {
      // Document setters & live refs
      setDocStateRaw: makeSetter(d, 'doc'),
      setFileName: makeSetter(d, 'fileName'),
      setDirty: makeSetter(d, 'dirty'),
      setDocGeneration: makeSetter(d, 'docGeneration'),
      setMarker: makeSetter(d, 'marker'),
      setUndo: makeSetter(d, 'undo'),
      setRedo: makeSetter(d, 'redo'),
      setBodies: makeSetter(d, 'bodies'),
      setBodiesFor: makeSetter(d, 'bodiesFor'),
      setBusy: makeSetter(d, 'busy'),
      setLastMs: makeSetter(d, 'lastMs'),
      setWorkerSession: makeSetter(d, 'workerSession'),
      setImportWorkerRecovery: makeSetter(d, 'importWorkerRecovery'),
      setWorkerFailure: makeSetter(d, 'workerFailure'),
      setInPlace: makeSetter(d, 'inPlace'),
      setAskDiscard: makeSetter(d, 'askDiscard'),
      setParameterEdit: makeSetter(d, 'parameterEdit'),
      setCandidateReview: makeSetter(d, 'candidateReview'),
      setCheckpointReview: makeSetter(d, 'checkpointReview'),
      setInstanceBodies: makeSetter(d, 'instanceBodies'),
      bumpWorkCompletionVersion: () => d.patch({ workCompletionVersion: d.get().workCompletionVersion + 1 }),
      refs: {
        docNow: fieldRef(d, 'doc'),
        fileNameNow: fieldRef(d, 'fileName'),
        dirtyNow: fieldRef(d, 'dirty'),
        markerNow: fieldRef(d, 'marker'),
        bodiesRef: fieldRef(d, 'bodies'),
        inPlaceNow: fieldRef(d, 'inPlace'),
        workerSessionNow: fieldRef(d, 'workerSession'),
        parameterEditNow: fieldRef(d, 'parameterEdit'),
      },

      // Selection setters
      setSelection: makeSetter(s, 'selection'),
      setPick: makeSetter(s, 'pick'),
      setInstanceSel: makeSetter(s, 'instanceSel'),
      setDirectSel: makeSetter(s, 'directSel'),
      setRowHover: makeSetter(s, 'rowHover'),
      setRenaming: makeSetter(s, 'renaming'),
      setExpanded: makeSetter(s, 'expanded'),
      clearAllSelection: store.selection.clearAll,

      // Viewport & panel setters
      setWorkspace: (update: SetStateAction<StudioWorkspace>) => {
        const prev = v.get().workspace;
        const next = typeof update === 'function' ? update(prev) : update;
        if (!Object.is(prev, next) || v.get().rendering !== (next === 'Render') || v.get().drawing !== (next === 'Draw')) {
          v.patch({ workspace: next, rendering: next === 'Render', drawing: next === 'Draw' });
        }
      },
      setLeftPanelTab: makeSetter(v, 'leftPanelTab'),
      setManufactureTab: makeSetter(v, 'manufactureTab'),
      setDomainPackOverrides: makeSetter(v, 'domainPackOverrides'),
      setInvokedDomainPacks: makeSetter(v, 'invokedDomainPacks'),
      setQuickFitMode: makeSetter(v, 'quickFitMode'),
      setQuickFitPreset: makeSetter(v, 'quickFitPreset'),
      setRendering: (update: SetStateAction<boolean>) => {
        const state = v.get();
        const next = typeof update === 'function' ? update(state.rendering) : update;
        if (next === state.rendering) return;
        const workspace = next ? 'Render' : state.workspace === 'Render' ? 'Design' : state.workspace;
        v.patch({ rendering: next, drawing: next ? false : state.drawing, workspace });
      },
      setDrawing: (update: SetStateAction<boolean>) => {
        const state = v.get();
        const next = typeof update === 'function' ? update(state.drawing) : update;
        if (next === state.drawing) return;
        const workspace = next ? 'Draw' : state.workspace === 'Draw' ? 'Design' : state.workspace;
        v.patch({ drawing: next, rendering: next ? false : state.rendering, workspace });
      },
      setTime: makeSetter(v, 'time'),
      setPlaying: makeSetter(v, 'playing'),
      setOrtho: makeSetter(v, 'ortho'),
      setFov: makeSetter(v, 'fov'),
      setAo: makeSetter(v, 'ao'),
      setViewBackend: makeSetter(v, 'viewBackend'),
      setPreviewMode: makeSetter(v, 'previewMode'),
      setClearanceNear: makeSetter(v, 'clearanceNear'),
      setCamOptions: makeSetter(v, 'camOptions'),
      setPmiEnabled: makeSetter(v, 'pmiEnabled'),
      setIsolatedInstances: makeSetter(v, 'isolatedInstances'),
      setIsolatedBodyKeys: makeSetter(v, 'isolatedBodyKeys'),
      setIsolationContextMode: makeSetter(v, 'isolationContextMode'),
      setPeekHiddenActive: makeSetter(v, 'peekHiddenActive'),
      setAnalysis: makeSetter(v, 'analysis'),
      setSurfaceAnalysisSettings: makeSetter(v, 'surfaceAnalysisSettings'),
      setMapKind: makeSetter(v, 'mapKind'),
      setMouldResult: makeSetter(v, 'mouldResult'),
      setMouldSpread: makeSetter(v, 'mouldSpread'),
      setInertiaAt: makeSetter(v, 'inertiaAt'),
      setShowBox: makeSetter(v, 'showBox'),
      setMenu: makeSetter(v, 'menu'),
      setBenchCloud: makeSetter(v, 'benchCloud'),
      setParamsOpen: makeSetter(v, 'paramsOpen'),
      setLibraryOpen: makeSetter(v, 'libraryOpen'),
      setBomOpen: makeSetter(v, 'bomOpen'),
      setRebuildOpen: makeSetter(v, 'rebuildOpen'),
      setVariantsOpen: makeSetter(v, 'variantsOpen'),
      setVersionsOpen: makeSetter(v, 'versionsOpen'),
      setCutListView: makeSetter(v, 'cutListView'),
      setHelp: makeSetter(v, 'help'),
      setPalette: makeSetter(v, 'palette'),
      setHistoryOpen: makeSetter(v, 'historyOpen'),
      setFailingOnly: makeSetter(v, 'failingOnly'),
      setDecidedShown: makeSetter(v, 'decidedShown'),

      // Command / sketch / notice setters
      setSketchState: makeSetter(c, 'sketch'),
      setPreviewBodies: makeSetter(c, 'previewBodies'),
      setBodyDrag: makeSetter(c, 'bodyDrag'),
      setCutDraft: makeSetter(c, 'cutDraft'),
      setRestart: makeSetter(c, 'restart'),
      setHistoryMenu: makeSetter(c, 'historyMenu'),
      setObjectSnapKinds: makeSetter(c, 'objectSnapKinds'),
      setToast: makeSetter(c, 'notice'),

      // AI setters
      setChatRunning: makeSetter(a, 'chatRunning'),
      setChatOutbox: makeSetter(a, 'chatOutbox'),
      setReopenedTaskRun: makeSetter(a, 'reopenedTaskRun'),
      setDecidedTaskRun: makeSetter(a, 'decidedTaskRun'),
    };
  }, [store]);

  const setSketch = useCallback((next: SetStateAction<typeof cmdState.sketch>) => {
    store.command.refs.sketchGeneration.current++;
    actions.setSketchState(next);
  }, [store, actions]);

  return {
    store,
    docState,
    selState,
    viewState,
    cmdState,
    aiState,
    actions,
    setSketch,
  };
}
