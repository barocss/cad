import { useEffect, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { Selection } from '@barocss/cad-model/app/commands';
import type { DirectGeometry } from '@barocss/cad-model/engine/direct';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Problem as RefProblem } from '@barocss/cad-model/engine/references';
import type { SketchTextShape } from '@barocss/cad-model/sketch';
import type { EngineClient } from '../../engine/client';
import { clearConstraintInspection, type ConstraintInspectionStore } from '../../sketch/constraintInspection';
import { useArcExtensionSnap } from '../../sketch/useArcExtensionSnap';
import { useCircleFromChord } from '../../sketch/useCircleFromChord';
import { useOverlaidLines } from '../../sketch/useOverlaidLines';
import { usePathGap } from '../../sketch/usePathGap';
import { useSketchActions } from '../../sketch/useSketchActions';
import { useSketchDraftHistory } from '../../sketch/useSketchDraftHistory';
import { useSketchOpenEnds } from '../../sketch/useSketchOpenEnds';
import { useSketchAlignmentGuides } from '../../sketch/useSketchAlignmentGuides';
import { useSketchFirstDimAutoScale } from '../../sketch/useSketchFirstDimAutoScale';
import { useSketchReopenCamera } from '../../sketch/useSketchReopenCamera';
import { useTwoPointSnap } from '../../sketch/useTwoPointSnap';
import { isBodyEyeVisibilityOnly } from '../../state/bodyVisibilityReferenceProblems';
import { isOutlinePickIssue, studioSketchViewportActions } from '../../viewport/studioSketchViewportActions';
import type { SketchState, ViewportHandle } from '../../viewport/Viewport';
import type { Active } from '../commandState';
import { switchTool } from '../sketchControls';
import { sketchOffsetTarget } from '../sketchOffsetTarget';
import type { StudioNotice } from '../studioNotice';

export interface UseStudioSketchSessionParams {
  doc: StudioDoc;
  docNow: { current: StudioDoc };
  evaluated: StudioDoc;
  fresh: boolean;
  busy: boolean;
  bodies: BodyResult[];
  selection: Selection;
  marker: number | null;
  sketch: SketchState | null;
  setSketch: Dispatch<SetStateAction<SketchState | null>>;
  sketchGeneration: { current: number };
  acceptanceScope: object;
  constraintInspection: ConstraintInspectionStore;
  referenceProblems: { current: WeakMap<StudioDoc, RefProblem[]> };
  engine: EngineClient;
  nextRevision: () => number;
  viewport: RefObject<ViewportHandle | null>;
  canChangeDocument: () => boolean;
  commit: (next: StudioDoc, capture?: boolean, whole?: boolean, authored?: boolean) => boolean;
  commitDirect: (next: DirectGeometry, selected?: string[]) => boolean;
  setSelection: Dispatch<SetStateAction<Selection>>;
  setEditNode: (value: number | null) => void;
  setActive: (next: Active | null) => void;
  setPreviewBodies: Dispatch<SetStateAction<BodyResult[] | null>>;
  setToast: Dispatch<SetStateAction<StudioNotice | null>>;
}

/**
 * Consolidates all sketch draft history, snap tools, constraint inspection, and viewport actions
 * out of `App.tsx` (#915).
 */
export function useStudioSketchSession(params: UseStudioSketchSessionParams) {
  const {
    doc, docNow, evaluated, fresh, busy, bodies, selection, marker,
    sketch, setSketch, sketchGeneration, acceptanceScope, constraintInspection, referenceProblems,
    engine, nextRevision, viewport, canChangeDocument, commit, commitDirect,
    setSelection, setEditNode, setActive, setPreviewBodies, setToast,
  } = params;

  const autoScaleSketchOnFirstDimension = useSketchFirstDimAutoScale();
  const sketchAlignmentGuides = useSketchAlignmentGuides();

  const draftHistory = useSketchDraftHistory({
    doc,
    docNow,
    sketch,
    setSketch,
    sketchGeneration,
    autoScaleOnFirstDimension: autoScaleSketchOnFirstDimension.enabled,
  });
  const {
    coordinateFeedback, sketchIssue, setSketchIssue, setSketchError, liveShape, renderedSketch,
    updateShape, recordSketchDraft, setActiveOutline, sketchHistoryAvailable, replaySketchHistory,
  } = draftHistory;

  useEffect(() => {
    if (sketch && sketchOffsetTarget(sketch)) {
      setToast(current => (current?.title === 'Nothing to offset' ? null : current));
    }
  }, [sketch, setToast]);

  const [textAnchor, setTextAnchor] = useState<[number, number]>([0, 0]);
  const [sketchMenu, setSketchMenu] = useState<{ at: { x: number; y: number }; point: [number, number] | null } | null>(null);

  useEffect(() => {
    if (!sketch) setSketchMenu(null);
  }, [sketch]);

  const sketchReopenCamera = useSketchReopenCamera();

  const sketchActions = useSketchActions({
    model: { doc, evaluated, fresh, busy, bodies, selection, marker },
    editor: { sketch, setSketch, sketchGeneration, recordDraft: recordSketchDraft },
    owner: { docNow, acceptanceScope },
    worker: { engine, nextRevision },
    viewport,
    autoFrameReopened: sketchReopenCamera.enabled,
    changes: { canChangeDocument, commit, commitDirect, setSelection, setEditNode, setActive, setPreviewBodies },
    onNotice: setToast,
  });

  const circleChord = useCircleFromChord(doc, sketch, docNow, sketchGeneration, (shape, isFresh) =>
    updateShape(shape, isFresh, 'chord-circle'),
  );

  const commitBodyVisibility = (next: StudioDoc) => {
    const problems = docNow.current === doc ? referenceProblems.current.get(doc) : undefined;
    if (!commit(next)) return false;
    const accepted = docNow.current;
    if (problems?.length && isBodyEyeVisibilityOnly(doc, accepted)) referenceProblems.current.set(accepted, problems);
    circleChord.carryVisibilityChange(doc);
    return true;
  };

  const finishSketch = (options?: Parameters<typeof sketchActions.finishSketch>[0]) => {
    if (circleChord.input.read(sketch)) return;
    clearConstraintInspection(constraintInspection, sketch);
    sketchActions.finishSketch(options);
  };

  const twoPointSnap = useTwoPointSnap(doc, sketch, docNow, sketchGeneration, viewport);
  const arcExtensionSnap = useArcExtensionSnap(doc, sketch, docNow, sketchGeneration);
  const pathGap = usePathGap(doc, sketch, docNow, sketchGeneration, (before, after) => {
    setSketch(after);
    recordSketchDraft(before, after);
  });
  const bezierPickerOwner = renderedSketch.current;
  const overlaidLines = useOverlaidLines(doc, sketch, docNow, sketchGeneration, setActiveOutline, sketchActions.trimSelectedEdge);
  const openEnds = useSketchOpenEnds(doc, sketch, sketchActions.finishOpenChainToken);

  const addAnotherText = (current: SketchTextShape) => {
    if (!sketch || docNow.current !== doc) return;
    const before = sketch;
    const next: SketchState = {
      ...before,
      tool: 'text',
      shape: null,
      done: [...(before.done ?? []), current],
    };
    setTextAnchor([current.at[0], current.at[1] - current.size * 1.4]);
    setSketch(next);
    recordSketchDraft(before, next);
  };

  const placeTextAt = (point: [number, number]) => {
    setTextAnchor(point);
    if (!sketch || docNow.current !== doc) return;
    if (sketch.shape?.kind === 'text') {
      updateShape({ ...sketch.shape, at: point }, false, 'text-anchor');
      return;
    }
    if (sketch.tool !== 'text') {
      setSketch(current => (current ? switchTool(current, 'text') : current));
    }
  };

  const sketchViewportActions = {
    ...studioSketchViewportActions({
      liveShape,
      sketch,
      currentSketchSource: sketchActions.currentSketchSource,
      setSketch,
      setSketchError,
      offerEllipseAxes: draft => setSketchIssue({ reason: 'Edit Rx or Ry in the Ellipse section.', ellipse: { doc, draft } }),
      clearOutlinePickIssue: () => setSketchIssue(issue => (isOutlinePickIssue(issue?.reason) ? null : issue)),
      updateCircleDiameter: (shape, diameter) => {
        const owner = renderedSketch.current;
        if (owner.draft !== sketch || owner.generation !== sketchGeneration.current) return;
        updateShape({ ...shape, r: diameter / 2 }, false, 'panel');
      },
      setConstraintConflict: (reason, source, ids) => setSketchIssue({ reason, classification: 'inconsistent', conflict: { doc, source, ids } }),
      updateShape,
      trimSketch: sketchActions.trimSketch,
      autoScaleOnFirstDimension: autoScaleSketchOnFirstDimension.enabled,
    }),
    onSketchContextMenu: (at: { x: number; y: number }, point: [number, number] | null) => {
      if (sketch) setSketchMenu({ at, point });
    },
    onSketchTextPlace: (point: [number, number]) => placeTextAt(point),
    dragTrim: { doc, scope: acceptanceScope, apply: sketchActions.dragTrim },
    pathGap: pathGap.input,
    circleChord: circleChord.input,
    overlaidLine: overlaidLines.highlight,
    openEnds: openEnds.ends,
    onSketchDragChange: overlaidLines.onSketchDragChange,
  };

  return {
    draftHistory,
    coordinateFeedback,
    sketchIssue,
    renderedSketch,
    liveShape,
    updateShape,
    setActiveOutline,
    sketchHistoryAvailable,
    replaySketchHistory,
    autoScaleSketchOnFirstDimension,
    sketchAlignmentGuides,
    sketchReopenCamera,
    sketchActions,
    recordSketchDraft,
    circleChord,
    commitBodyVisibility,
    finishSketch,
    twoPointSnap,
    arcExtensionSnap,
    pathGap,
    bezierPickerOwner,
    overlaidLines,
    openEnds,
    textAnchor,
    addAnotherText,
    placeTextAt,
    sketchMenu,
    setSketchMenu,
    sketchViewportActions,
  };
}
