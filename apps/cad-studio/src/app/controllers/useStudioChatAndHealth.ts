import { useCallback, useMemo, type RefObject } from 'react';
import { evaluateDocStability } from '@barocss/cad-model/app';
import type { Selection } from '@barocss/cad-model/app/commands';
import { resolveNames, type NameSelection } from '@barocss/cad-model/chat/names';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Problem as RefProblem } from '@barocss/cad-model/engine/references';
import type { DisplayMode } from '../../viewport/renderer';
import type { SketchState, ViewportHandle } from '../../viewport/Viewport';
import type { Active } from '../commandState';
import { computeDesignHealth, type DesignHealthInput, type HealthCheckItem } from '../designHealth';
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
    chatSelectionRef, undoNowRef, commit, setSelection, setInstanceSel, setDirectSel, setChat, setChatOutbox, setToast, onParametersSurfaced,
  } = params;

  const chatContext = useMemo(() => [
    ...selection.faces.flatMap(f => { const n = bodies[f.body]?.mesh.faces[f.face]?.name.split('+')[0]; return n ? [{ kind: 'face' as const, name: n }] : []; }),
    ...selection.edges.flatMap(e => { const n = bodies[e.body]?.mesh.edges[e.edge]?.names[0]; return n ? [{ kind: 'edge' as const, name: n }] : []; }),
    ...selection.bodies.flatMap(b => bodies[b] ? [{ kind: 'body' as const, name: bodies[b].key }] : []),
  ].slice(0, 12).filter(() => fresh), [selection, bodies, fresh]);

  const chatTurnActionsRaw = createStudioChatTurnActions({
    doc,
    bodies,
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

  const liveStability = useMemo(() => {
    if (!fresh || busy || !bodies.length || modelUnavailable) return null;
    try {
      const visibleInstances = (doc.instances ?? []).filter(inst => !inst.hidden);
      let res: ReturnType<typeof evaluateDocStability>;
      if (visibleInstances.length > 0) {
        // Multi-part assembly: include already-evaluated placed instances instead of testing the base part in isolation (#1082).
        if (!instanceBodies) return null;
        const placedMap = new Map<string, readonly BodyResult[]>();
        for (const inst of visibleInstances) {
          const entry = instanceBodies.get(inst.id);
          if (!entry?.bodies.length) return null;
          if (entry.bodies.some(b => b.massRef !== undefined)) return null;
          placedMap.set(inst.id, entry.bodies);
        }
        res = evaluateDocStability(doc, bodies, { includeInstances: true, placedInstanceBodies: placedMap });
      } else {
        res = evaluateDocStability(doc, bodies, { includeInstances: false });
      }
      if (!res) return null;
      return {
        status: res.status,
        marginMm: res.marginMm,
        totalMassKg: res.totalMassKg,
        bodyIds: res.bodyIds,
      };
    } catch {
      return null;
    }
  }, [doc, bodies, instanceBodies, fresh, busy, modelUnavailable]);

  const designHealth = useMemo(() => computeDesignHealth({
    doc,
    spec,
    specRunning,
    specStale,
    interference: fresh ? interferenceResult : null,
    bodies,
    printWarnings,
    modelUnavailable,
    refProblems,
    assemblyProblems,
    stability: liveStability,
  }), [doc, spec, specRunning, specStale, fresh, interferenceResult, bodies, printWarnings, modelUnavailable, refProblems, assemblyProblems, liveStability]);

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
    fixHealthWithAi,
    askDrawingAi,
  };
}
