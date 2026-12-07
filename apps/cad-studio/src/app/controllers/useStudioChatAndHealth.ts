import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import type { Selection } from '@barocss/cad-model/app/commands';
import { revisionOf } from '@barocss/cad-model/engine';
import type { DfmSpatialPin } from '@barocss/cad-model/mfg';
import { resolveNames, type NameSelection } from '@barocss/cad-model/chat/names';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Problem as RefProblem } from '@barocss/cad-model/engine/references';
import type { DisplayMode } from '../../viewport/renderer';
import type { SketchState, ViewportHandle } from '../../viewport/Viewport';
import type { Active } from '../commandState';
import { computeDesignHealth, type DesignHealthInput, type HealthCheckItem, type StabilityHealthInput } from '../designHealth';
import { createStudioChatTurnActions } from '../studioChatTurnActions';
import type { StudioNotice } from '../studioNotice';
import { buildCameraContext, buildStudioTurnContext, studioChatModeGuidance, studioWorkspaceMode, type StudioTurnContextInput } from '../../chat/studioTurnContext';
import { captureViewportSnapshot } from '../../chat/viewportSnapshot';
import type { ChatOutboxMessage } from '../../ui/ChatPanel';
import type { rebuildStoreOf } from '../../ui/RebuildPanel';
import { diffCreatedParameters } from '../quickstartTemplates';

export interface UseStudioChatAndHealthParams {
  doc: StudioDoc;
  evaluated: StudioDoc;
  bodies: BodyResult[];
  instanceBodies?: ReadonlyMap<string, { bodies: BodyResult[] }>;
  fresh: boolean;
  busy: boolean;
  modelUnavailable: boolean;
  sketch: SketchState | null;
  drawing: boolean;
  rendering: boolean;
  active: Active | null;
  readActive: () => Active | null;
  editNode: number | null;
  sketchIssue: { reason: string } | null;
  inPlace: boolean;
  marker: number | null;
  viewport: RefObject<ViewportHandle | null>;
  viewBackend: 'webgpu' | 'webgl2' | null;
  effectiveDisplayMode: DisplayMode;
  section: StudioTurnContextInput['section'];
  sectionLive: { get(): StudioTurnContextInput['section'] };
  sectionExactShown: boolean;
  excludedSectionInstances: readonly string[];
  selection: Selection;
  instanceSel: string[];
  directSel: string[];
  workerFailure: FriendlyError | null;
  rebuildStore: ReturnType<typeof rebuildStoreOf>;
  assemblyProblems: NonNullable<DesignHealthInput['assemblyProblems']>;
  refProblems: readonly RefProblem[];
  spec: DesignHealthInput['spec'];
  specRunning: boolean;
  specStale: boolean;
  interferenceResult: DesignHealthInput['interference'];
  printWarnings: readonly string[];
  chatSelectionRef: { current: NameSelection | null };
  undoNowRef: { current: () => void };
  commit: (next: StudioDoc, capture?: boolean, whole?: boolean, authored?: boolean) => boolean;
  setSelection: (next: Selection) => void;
  setInstanceSel: (next: string[]) => void;
  setDirectSel: (next: string[]) => void;
  setChat: (open: boolean) => void;
  setChatOutbox: (next: ChatOutboxMessage | null) => void;
  setToast: (notice: StudioNotice | null) => void;
  fileName?: string;
  setFileName?: (name: string) => void;
  onParametersSurfaced?: (added: string[], nextParameters: StudioDoc['parameters']) => void;
}

/**
 * Preserves #908 (`StudioTurnContext`, live viewport capture, mode-aware chat) and
 * #950 (`computeDesignHealth`, entity jump, AI fix routing) in one focused controller.
 */
export function useStudioChatAndHealth(params: UseStudioChatAndHealthParams) {
  const {
    doc, evaluated, bodies, instanceBodies, fresh, busy, modelUnavailable,
    sketch, drawing, rendering, active, readActive, editNode, sketchIssue, inPlace, marker,
    viewport, viewBackend, effectiveDisplayMode, section, sectionLive, sectionExactShown, excludedSectionInstances,
    selection, instanceSel, directSel, workerFailure, rebuildStore, assemblyProblems, refProblems,
    spec, specRunning, specStale, interferenceResult, printWarnings,
    chatSelectionRef, undoNowRef, commit, setSelection, setInstanceSel, setDirectSel, setChat, setChatOutbox, setToast, fileName, setFileName, onParametersSurfaced,
  } = params;

  const chatContext = useMemo(() => [
    ...selection.faces.flatMap(f => { const n = bodies[f.body]?.mesh.faces[f.face]?.name.split('+')[0]; return n ? [{ kind: 'face' as const, name: n }] : []; }),
    ...selection.edges.flatMap(e => { const n = bodies[e.body]?.mesh.edges[e.edge]?.names[0]; return n ? [{ kind: 'edge' as const, name: n }] : []; }),
    ...selection.bodies.flatMap(b => bodies[b] ? [{ kind: 'body' as const, name: bodies[b].key }] : []),
  ].slice(0, 12).filter(() => fresh), [selection, bodies, fresh]);

  const chatTurnActionsRaw = createStudioChatTurnActions({
    doc,
    bodies,
    fileName,
    setFileName,
    commit,
    rememberSelection: sel => { chatSelectionRef.current = sel; },
    select: setSelection,
    undo: () => undoNowRef.current(),
    notice: setToast,
  });
  const chatTurnActions: typeof chatTurnActionsRaw = {
    ...chatTurnActionsRaw,
    onCommit(next, selected, merged) {
      const added = diffCreatedParameters(doc.parameters, next.parameters);
      chatTurnActionsRaw.onCommit(next, selected, merged);
      if (added.length) onParametersSurfaced?.(added, next.parameters);
    },
  };

  const chatWorkspaceMode = studioWorkspaceMode({ sketch, drawing, rendering });
  const chatModeGuidance = useMemo(
    () => studioChatModeGuidance(chatWorkspaceMode, active?.cmd.label ?? null),
    [chatWorkspaceMode, active?.cmd.label],
  );

  const readStudioTurnContext = () => {
    const vp = viewport.current;
    const lastEval = rebuildStore.get();
    return buildStudioTurnContext({
      doc,
      evaluated,
      bodies,
      fresh,
      busy,
      sketch,
      drawing,
      rendering,
      camera: vp?.getCamera() ?? null,
      cameraEye: vp?.camera.eye() ?? null,
      backend: vp?.backend ?? viewBackend,
      displayMode: effectiveDisplayMode,
      section: sectionLive.get() ?? section,
      sectionExact: sectionExactShown,
      excludedSectionInstances,
      selection,
      instanceSelection: instanceSel,
      directSelection: directSel,
      workerFailure,
      evaluationResult: lastEval && lastEval.doc === evaluated ? lastEval.result : null,
      assemblyProblems,
      referenceProblems: refProblems,
      activeCommand: readActive(),
      editNode,
      sketchIssue,
      inPlace,
      marker,
    });
  };

  const captureLiveViewport = () => {
    const vp = viewport.current;
    const cam = vp?.getCamera() ?? null;
    return captureViewportSnapshot(vp, {
      mode: chatWorkspaceMode,
      camera: buildCameraContext(cam, {
        eye: vp?.camera.eye() ?? null,
        backend: vp?.backend ?? viewBackend,
        displayMode: effectiveDisplayMode,
      }),
      displayMode: effectiveDisplayMode,
    });
  };

  const docRevision = useMemo(() => revisionOf(doc), [doc]);
  const [liveStabilityState, setLiveStabilityState] = useState<{
    readonly revision: string;
    readonly value: StabilityHealthInput | null;
  }>({ revision: '', value: null });

  useEffect(() => {
    if (!fresh || busy || !bodies.length || modelUnavailable) {
      setLiveStabilityState({ revision: docRevision, value: null });
      return;
    }
    let cancelled = false;
    void import('../liveStability')
      .then(({ computeLiveStability }) => {
        if (cancelled) return;
        setLiveStabilityState({
          revision: docRevision,
          value: computeLiveStability(doc, bodies, instanceBodies),
        });
      })
      .catch(() => {
        if (!cancelled) setLiveStabilityState({ revision: docRevision, value: null });
      });
    return () => { cancelled = true; };
  }, [doc, bodies, instanceBodies, docRevision, fresh, busy, modelUnavailable]);

  const liveStability = liveStabilityState.revision === docRevision ? liveStabilityState.value : null;

  const [dfmPinsState, setDfmPinsState] = useState<{ readonly revision: string; readonly pins: readonly DfmSpatialPin[] }>({
    revision: '',
    pins: [],
  });

  useEffect(() => {
    if (!fresh || busy || !bodies.length || modelUnavailable) {
      setDfmPinsState({ revision: docRevision, pins: [] });
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const { extractDfmSpatialPins, printability } = await import('../dfmRuntime');
        if (cancelled) return;
        const report = await printability(doc, bodies, async () => null);
        if (cancelled) return;
        const pins = extractDfmSpatialPins(doc, bodies, report);
        if (!cancelled) setDfmPinsState({ revision: docRevision, pins });
      } catch {
        if (!cancelled) setDfmPinsState({ revision: docRevision, pins: [] });
      }
    })();
    return () => { cancelled = true; };
  }, [doc, bodies, docRevision, fresh, busy, modelUnavailable]);

  const dfmPins = dfmPinsState.revision === docRevision ? dfmPinsState.pins : [];

  const designHealth = useMemo(() => computeDesignHealth({
    doc,
    spec,
    specRunning,
    specStale,
    interference: fresh ? interferenceResult : null,
    bodies,
    printWarnings,
    dfmPins,
    docRevision,
    modelUnavailable,
    refProblems,
    assemblyProblems,
    stability: liveStability,
  }), [doc, spec, specRunning, specStale, fresh, interferenceResult, bodies, printWarnings, dfmPins, docRevision, modelUnavailable, refProblems, assemblyProblems, liveStability]);

  const selectHealthEntities = useCallback((item: HealthCheckItem) => {
    setInstanceSel([]);
    setDirectSel([]);
    if (item.bodyIndices?.length) {
      setSelection({ faces: [], edges: [], bodies: item.bodyIndices });
      return;
    }
    if (item.entities?.length) {
      const { selection: resolved } = resolveNames(bodies, { faces: item.entities, edges: item.entities, bodies: item.entities });
      if (resolved.faces.length || resolved.edges.length || resolved.bodies.length) setSelection(resolved);
    }
  }, [bodies, setDirectSel, setInstanceSel, setSelection]);

  const applyHealthQuickFix = useCallback((item: HealthCheckItem) => {
    void import('../healthQuickFix').then(({ executeHealthQuickFix }) => executeHealthQuickFix({
      item,
      doc,
      bodies,
      currentRevision: docRevision,
      commit,
      setToast,
    }));
  }, [doc, bodies, docRevision, commit, setToast]);

  const fixHealthWithAi = useCallback((prompt: string) => {
    setChat(true);
    setChatOutbox({ id: Date.now(), text: prompt });
  }, [setChat, setChatOutbox]);

  const askDrawingAi = useCallback((prompt: string) => {
    setChat(true);
    setChatOutbox({ id: Date.now(), text: prompt });
  }, [setChat, setChatOutbox]);

  return {
    chatContext,
    chatTurnActions,
    chatWorkspaceMode,
    chatModeGuidance,
    readStudioTurnContext,
    captureLiveViewport,
    designHealth,
    selectHealthEntities,
    applyHealthQuickFix,
    fixHealthWithAi,
    askDrawingAi,
  };
}
