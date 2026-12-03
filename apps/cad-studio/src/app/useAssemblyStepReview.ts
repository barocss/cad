import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  addAssemblyStep, assemblyStepProblems, deleteAssemblyStep, editAssemblyStep,
  moveAssemblyStep, moveAssemblyStepParts, resolveOccurrence, stepsOf, type EditAssemblyStepOptions, type FaceTable, type Problem,
} from '@barocss/cad-model/assembly';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import type { OpenScope } from '../state/openOwnership';
import type { ValueStore } from '../state/valueStore';
import type { ViewportHandle } from '../viewport/Viewport';
import {
  cameraOfView, canSelectStepPart, clampStep, playbackIntervalMs, prefersReducedMotion,
  stepAfter, stepBatchTakeOutOffer, stepBatchTransferOffer, stepConnections, stepOffer,
  stepPlaybackNext, stepPlaybackStart, stepsDisplay, viewOfCamera, type StepPlaybackSpeed,
} from './assemblySteps';

interface AssemblyStepReviewOptions {
  doc: StudioDoc;
  docGeneration: number;
  available: boolean;
  assembly?: {
    problems: readonly Problem[];
    tables?: ReadonlyMap<string, FaceTable>;
    tableFor(part: string): FaceTable | undefined;
  };
  selection: {
    selectedParts: readonly string[];
    editor: object | null;
    editorPending: boolean;
    pickPart(id: string): void;
    revealPart?(id: string): void;
  };
  source: {
    docNow: RefObject<StudioDoc>;
    openIntent: RefObject<OpenScope>;
    workerSessionNow: RefObject<number>;
    workerSession: number;
    opening(): boolean;
  };
  viewport: RefObject<Pick<ViewportHandle, 'getCamera' | 'setCamera'> | null>;
  explodeStore: ValueStore<number>;
  commit(next: StudioDoc): boolean;
  onNotice(notice: FriendlyError): void;
}

/** Session display and authoring for the Steps panel. App owns shared selection and history. */
export function useAssemblyStepReview({
  doc, docGeneration, available, assembly, selection, source, viewport, explodeStore, commit, onNotice,
}: AssemblyStepReviewOptions) {
  const { selectedParts, editor, editorPending, pickPart, revealPart } = selection;
  const { docNow, openIntent, workerSessionNow, workerSession, opening } = source;
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(0);
  const [faded, setFaded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [repeat, setRepeat] = useState(false);
  const [speed, setSpeed] = useState<StepPlaybackSpeed>(1);
  const [cameraOverridden, setCameraOverridden] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => prefersReducedMotion());
  const openPanel = useCallback(() => setOpen(true), []);
  const shown = open && available;
  const steps = stepsOf(doc);
  const index = clampStep(position, steps.length);
  const display = useMemo(() => shown ? stepsDisplay(doc, index, faded) : null, [shown, doc.assemblySteps, doc.instances, index, faded]);
  const connections = useMemo(() => {
    if (!display) return [];
    return stepConnections(doc, display.state, assembly);
  }, [display, doc.instances, doc.assemblySteps, doc.mates, assembly?.problems, assembly?.tables, assembly?.tableFor]);

  const shownRef = useRef(shown);
  shownRef.current = shown;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const indexRef = useRef(index);
  indexRef.current = index;
  const stepsCountRef = useRef(steps.length);
  stepsCountRef.current = steps.length;
  const docGenerationRef = useRef(docGeneration);
  docGenerationRef.current = docGeneration;

  const playbackTimerRef = useRef<number | null>(null);
  const playbackEpochRef = useRef(0);
  const playbackCameraOverrideRef = useRef(false);

  const clearPlaybackTimer = useCallback(() => {
    if (playbackTimerRef.current !== null) {
      window.clearTimeout(playbackTimerRef.current);
      playbackTimerRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(() => {
    playbackEpochRef.current++;
    clearPlaybackTimer();
    setPlaying(false);
  }, [clearPlaybackTimer]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(query.matches);
    const onChange = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    }
    query.addListener?.(onChange);
    return () => query.removeListener?.(onChange);
  }, []);

  useEffect(() => clearPlaybackTimer, [clearPlaybackTimer]);

  const prevSessionRef = useRef({ docGeneration, workerSession });
  useEffect(() => {
    const docChanged = prevSessionRef.current.docGeneration !== docGeneration;
    const sessionChanged = docChanged || prevSessionRef.current.workerSession !== workerSession;
    prevSessionRef.current = { docGeneration, workerSession };
    if (sessionChanged) {
      stopPlayback();
      playbackCameraOverrideRef.current = false;
      setCameraOverridden(false);
      if (docChanged) setPosition(0);
    }
  }, [docGeneration, workerSession, stopPlayback]);

  const prevStepsRef = useRef(doc.assemblySteps);
  useEffect(() => {
    const stepsChanged = prevStepsRef.current !== doc.assemblySteps;
    prevStepsRef.current = doc.assemblySteps;
    if (stepsChanged && playingRef.current) stopPlayback();
  }, [doc.assemblySteps, stopPlayback]);

  useEffect(() => {
    if (!shown) {
      stopPlayback();
      playbackCameraOverrideRef.current = false;
      setCameraOverridden(false);
    } else if (steps.length < 2 && playing) {
      stopPlayback();
    }
  }, [shown, steps.length, playing, stopPlayback]);

  useEffect(() => {
    clearPlaybackTimer();
    if (!playing || !shown || steps.length < 2) return;
    const epoch = ++playbackEpochRef.current;
    const expectedDocGen = docGeneration;
    const expectedWorkerSession = workerSession;
    const { nextIndex, keepPlaying } = stepPlaybackNext(index, steps.length, repeat);
    const intervalMs = playbackIntervalMs(speed);
    playbackTimerRef.current = window.setTimeout(() => {
      playbackTimerRef.current = null;
      if (
        playbackEpochRef.current !== epoch
        || !shownRef.current
        || workerSessionNow.current !== expectedWorkerSession
        || opening()
        || docGenerationRef.current !== expectedDocGen
      ) {
        return;
      }
      if (keepPlaying) {
        setPosition(nextIndex);
      } else {
        playbackEpochRef.current++;
        setPlaying(false);
      }
    }, intervalMs);
    return clearPlaybackTimer;
  }, [playing, shown, index, steps.length, repeat, speed, docGeneration, workerSession, clearPlaybackTimer, workerSessionNow, opening]);

  const explodeBefore = useRef<{ store: typeof explodeStore; value: number } | null>(null);
  const stepExplode = display?.explode;
  useEffect(() => {
    if (stepExplode === undefined) {
      if (explodeBefore.current !== null) {
        explodeBefore.current.store.set(explodeBefore.current.value);
        explodeBefore.current = null;
      }
      return;
    }
    if (explodeBefore.current?.store !== explodeStore) explodeBefore.current = { store: explodeStore, value: explodeStore.get() };
    explodeStore.set(stepExplode);
  }, [explodeStore, stepExplode]);

  const view = display?.state.step.view;
  const viewRef = useRef(view);
  viewRef.current = view;
  const resetView = useCallback(() => {
    playbackCameraOverrideRef.current = false;
    setCameraOverridden(false);
    const camera = viewport.current;
    const saved = viewRef.current;
    if (camera && saved) camera.setCamera(cameraOfView(saved, camera.getCamera()));
  }, [viewport]);
  const onUserCameraInteract = useCallback(() => {
    if (!shownRef.current) return;
    if (playingRef.current) playbackCameraOverrideRef.current = true;
    if (viewRef.current || playingRef.current) setCameraOverridden(true);
  }, []);
  // A step ID belongs to one document session. Re-enter when another document reuses it.
  // Editing a step within the same document preserves the current camera.
  // During timed playback, a user camera override preserves the manual camera until Reset view or manual step navigation.
  const prevCamDocGenRef = useRef(docGeneration);
  const displayedStepId = display?.state.step.id;
  useEffect(() => {
    const docBoundaryChanged = prevCamDocGenRef.current !== docGeneration;
    prevCamDocGenRef.current = docGeneration;
    if (!displayedStepId) return;
    if (!docBoundaryChanged && playingRef.current && playbackCameraOverrideRef.current) return;
    playbackCameraOverrideRef.current = false;
    setCameraOverridden(false);
    const camera = viewport.current;
    const saved = viewRef.current;
    if (camera && saved) camera.setCamera(cameraOfView(saved, camera.getCamera()));
  }, [docGeneration, displayedStepId, viewport]);

  const applyEdit = (edit: (current: StudioDoc) => { doc: StudioDoc }, afterCommit?: () => void) => {
    stopPlayback();
    let next: StudioDoc;
    try {
      next = edit(doc).doc;
    } catch (error) {
      onNotice({ title: 'Step not changed', hint: error instanceof Error ? error.message : String(error), detail: '' });
      return;
    }
    if (commit(next)) afterCommit?.();
  };

  // Keep delayed member actions bound to the step and selection the panel showed.
  const openScope = openIntent.current;
  const nextScope = { doc, docGeneration, selectedParts, index, shown, openScope, workerSession };
  const actionScope = useRef(nextScope);
  const previous = actionScope.current;
  if (previous.doc !== doc || previous.docGeneration !== docGeneration || previous.selectedParts !== selectedParts
    || previous.index !== index || previous.shown !== shown || previous.openScope !== openScope
    || previous.workerSession !== workerSession) actionScope.current = nextScope;
  const ownedAction = actionScope.current;
  const currentAction = () => actionScope.current === ownedAction && docNow.current === doc && shown
    && openIntent.current === ownedAction.openScope && workerSessionNow.current === ownedAction.workerSession && !opening();

  const pickScope = useRef({ action: ownedAction, editor, editorPending });
  if (pickScope.current.action !== ownedAction || pickScope.current.editor !== editor
    || pickScope.current.editorPending !== editorPending) pickScope.current = { action: ownedAction, editor, editorPending };
  const ownedPick = pickScope.current;
  const selectionDisabled = !!editor || editorPending;
  const currentPick = () => pickScope.current === ownedPick && !selectionDisabled && currentAction();

  // Text belongs to the document session and step even when the accepted document or selection changes.
  const stepId = steps[index]?.id;
  const nextTextDraft = { docGeneration, index, stepId, shown, workerSession, pending: false };
  const textDraft = useRef(nextTextDraft);
  const previousText = textDraft.current;
  // Accepted edits also rotate the Open scope. Only a new intent on the same document
  // retires a draft before the replacement document arrives.
  const newOpenIntent = previous.openScope !== openScope && previous.doc === doc;
  if (previousText.docGeneration !== docGeneration || previousText.index !== index || previousText.stepId !== stepId
    || previousText.shown !== shown || newOpenIntent || previousText.workerSession !== workerSession) {
    textDraft.current = nextTextDraft;
  }
  const ownedTextDraft = textDraft.current;
  const changeTextDraft = (pending: boolean) => {
    if (textDraft.current === ownedTextDraft) ownedTextDraft.pending = pending;
  };
  const transferSelected = (id: string) => {
    if (!currentAction()) return;
    const offer = stepBatchTransferOffer(doc, selectedParts, index);
    if (!offer || offer.target !== id) return;
    applyEdit(current => moveAssemblyStepParts(current, id, offer.parts));
  };
  const takeOutSelected = (id: string) => {
    if (!currentPick() || textDraft.current !== ownedTextDraft || ownedTextDraft.pending) return;
    const offer = stepBatchTakeOutOffer(doc, selectedParts, index);
    if (!offer || offer.target !== id) return;
    const remove = new Set(offer.parts), step = steps[index];
    applyEdit(current => editAssemblyStep(current, { id, add: step.add.filter(part => !remove.has(part)) }));
  };
  const selectPart = (id: string, part: string) => {
    if (currentPick() && canSelectStepPart(doc, index, id, part)) {
      pickPart(part);
      revealPart?.(part);
    }
  };
  const selectConnectionPartner = (part: string) => {
    if (!currentPick() || !part || part === 'base') return;
    const r = resolveOccurrence(doc, part);
    if (!r || r.nestedHidden) return;
    pickPart(part);
    revealPart?.(part);
  };

  const change = (options: EditAssemblyStepOptions) => applyEdit(current => editAssemblyStep(current, options));
  const changeText = (options: EditAssemblyStepOptions) => {
    // A blur can arrive after Open starts and before the panel renders its new owner.
    if (currentAction() && textDraft.current === ownedTextDraft && options.id === stepId) change(options);
  };
  const selectedOccurrences = () => [...new Set(selectedParts)].filter(id => {
    const r = resolveOccurrence(doc, id);
    return !!r && !r.nestedHidden;
  });
  const createStep = () => {
    const add = selectedOccurrences();
    if (!add.length) {
      onNotice({ title: 'Step not added', hint: 'Select the parts the step adds first, in the Browser or the view.', detail: '' });
      return;
    }
    applyEdit(current => addAssemblyStep(current, { add }), () => setPosition(steps.length));
  };
  const addSelected = (id: string) => {
    const step = steps.find(item => item.id === id);
    if (!step) return;
    const add = selectedOccurrences();
    if (!add.length) {
      onNotice({ title: 'Step not changed', hint: 'Select the parts to add first, in the Browser or the view.', detail: '' });
      return;
    }
    change({ id, add: [...step.add, ...add.filter(part => !step.add.includes(part))] });
  };
  const takeOut = (id: string, part: string) => {
    const step = steps.find(item => item.id === id);
    if (step) change({ id, add: step.add.filter(member => member !== part) });
  };
  const captureView = (id: string) => {
    const camera = viewport.current?.getCamera();
    if (camera) change({ id, view: viewOfCamera(camera) });
  };
  const problems = useMemo(() => assemblyStepProblems(doc).map(problem => problem.message), [doc.assemblySteps, doc.instances]);

  const goTo = useCallback((to: number) => {
    stopPlayback();
    playbackCameraOverrideRef.current = false;
    setCameraOverridden(false);
    setPosition(clampStep(to, stepsCountRef.current));
  }, [stopPlayback]);

  const stepBy = useCallback((delta: number) => {
    stopPlayback();
    playbackCameraOverrideRef.current = false;
    setCameraOverridden(false);
    setPosition(prev => stepAfter(prev, delta, stepsCountRef.current));
  }, [stopPlayback]);

  const setPlayingMode = useCallback((on: boolean) => {
    if (!on) {
      stopPlayback();
      return;
    }
    if (!shownRef.current) return;
    const start = stepPlaybackStart(indexRef.current, stepsCountRef.current);
    if (!start.playing) {
      stopPlayback();
      return;
    }
    if (start.nextIndex !== indexRef.current) {
      playbackCameraOverrideRef.current = false;
      setCameraOverridden(false);
      setPosition(start.nextIndex);
    }
    setPlaying(true);
  }, [stopPlayback]);

  return {
    shown, openPanel, display, connections, onUserCameraInteract,
    keyboardActions: {
      active: shown && steps.length > 0,
      stepBy,
      go: goTo,
      last: () => goTo(stepsCountRef.current - 1),
    },
    panelProps: {
      doc, index, selectedParts, faded, problems, connections,
      playing, repeat, speed, reducedMotion, cameraOverridden,
      offer: shown ? stepOffer(doc, selectedParts, index) : null,
      batchOffer: shown ? stepBatchTransferOffer(doc, selectedParts, index) : null,
      takeOutOffer: shown ? stepBatchTakeOutOffer(doc, selectedParts, index) : null,
      textDraftScope: ownedTextDraft,
      onTextDraftChange: changeTextDraft,
      onTransferSelected: transferSelected,
      onTakeOutSelected: takeOutSelected,
      selectionDisabled,
      onSelectPart: selectPart,
      onSelectConnectionPartner: selectConnectionPartner,
      onGo: goTo,
      onStepBy: stepBy,
      onSeek: goTo,
      onPlay: setPlayingMode,
      onRepeat: setRepeat,
      onSpeed: setSpeed,
      onFaded: setFaded,
      onNew: createStep,
      onRename: (id: string, name: string) => changeText({ id, name }),
      onNote: (id: string, note: string) => changeText({ id, note: note.trim() ? note : null }),
      onExplode: (id: string, explode: number) => change({ id, explode: explode || null }),
      onAddSelected: addSelected,
      onTransfer: (id: string, part: string) => applyEdit(current => moveAssemblyStepParts(current, id, [part])),
      onTakeOut: takeOut,
      onCaptureView: captureView,
      onResetView: resetView,
      onClearView: (id: string) => change({ id, view: null }),
      onMove: (id: string, to: number) => applyEdit(current => moveAssemblyStep(current, id, to), () => setPosition(to)),
      onDelete: (id: string) => applyEdit(current => deleteAssemblyStep(current, id), () => {
        setPosition(previous => clampStep(previous, Math.max(0, stepsCountRef.current - 1)));
      }),
      onClose: () => { stopPlayback(); setOpen(false); },
    },
  };
}
