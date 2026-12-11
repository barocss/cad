import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { CadOperationProgress } from '@barocss/cad';
import { resolveOccurrence } from '@barocss/cad-model/assembly';
import {
  type PcbEnclosureFitSpec,
  pcbPopulationManifestProblem,
  type PcbStepManifest,
} from '@barocss/cad-model/assembly';
import { usePcbRevisionController } from './usePcbRevisionController';
import { commands, patchValues, selectedBodies, subdNodeOf, type Command, type Ctx, type Selection, type Values } from '@barocss/cad-model/app';
import { explodeTextNodeInDoc } from '@barocss/cad-model/app';
import { isRefusal } from '@barocss/cad-model/engine';
import { bodyName, lookOf } from '@barocss/cad-model/app';
import {
  allPrinterProfiles,
  assessDocumentPrintBedPlacement,
  assessDocumentPrintFacePlacement,
  bodyPrintFace,
  formatPrintMm,
  isPlanarPrintFaceCandidate,
  printerProfile,
  resetPrintFace,
  setBodyPrintFace,
  type CustomPrinterInput,
  type PrinterProfile,
} from '@barocss/cad-model/mfg';
import type { PrintPrinterControls } from '../../viewport/PrintPanel';
import { planHiddenTargetRestore } from '../hiddenTargetRestore';
import type { HiddenCursorCandidateInstance, HiddenCursorHit } from '../../viewport/hiddenUnderCursor';
import type { SelectOtherCandidate } from '../../viewport/selectOther';
import type { SelectOtherMenuState } from '../../ui/SelectOtherMenu';
import { resolveFaceSourceFeature } from '@barocss/cad-model/app';
import type { StagedDimensionPromotion } from '../expressionReferenceBridge';
import { applyModelSketchDimensionEdit, extractModelSketchDimensions, type ModelSketchDimCallout } from '../../viewport/modelSketchDimensions';
import { placeReference, readReferences } from '@barocss/cad-model/chat/references';
import type { DrawingSettings } from '@barocss/cad-model/drawing/types';
import { blobStats, evictBlobs, saveRecoveryBlobs } from '@barocss/cad-model/engine/blobs';
import { directNow, loadDirect } from '@barocss/cad-model/engine/directModule';
import { emptyDoc, prefixDoc, type DrivenDimensionSpec, type InspectionView, type PartInstance, type StudioDoc } from '@barocss/cad-model/doc';
import { withSectionViews, type SectionView } from '@barocss/cad-model/doc';
import { withInspectionViews } from '@barocss/cad-model/engine';
import { withParameters, type ParameterReader, type ParameterUsageReport } from '@barocss/cad-model/engine';
import { evaluateDrivenDimensionsFromBodies, type ParameterUsage } from '@barocss/cad-model/engine';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import { contentKey } from '@barocss/cad-model/engine/evalMemo';
import type { BodyResult, ProjectedCurveResult } from '@barocss/cad-model/engine';
import { nextSerial } from '@barocss/cad-model/doc';
import { defaultRender, type RenderSettings } from '@barocss/cad-model/engine/render';
import { resolveShopRows } from '@barocss/cad-model/engine/shopRows';
import { loadUserLibraries, setLibraryStore } from '@barocss/cad-model/library/libraries';
import { processProfile } from '@barocss/cad-model/library/materials';
import { resolveSketchDims } from '@barocss/cad-model/sketch';
import { sketchDxf } from '@barocss/cad-model/sketch/dxf';
import { isCadOpenableFile } from '../../files/importedFilePredicates';
import type { SketchTool } from '@barocss/cad-model/sketch';
import type { Vec3 } from '@barocss/cad-model/engine';
import { pickPlacedPart } from '../../assembly/groundSelection';
import { hostsOf, singleTop, viewportInstanceSelection } from '../../assembly/nestedSelection';
import { useAssembly } from '../../assembly/useAssembly';
import { useInstanceGizmo } from '../../assembly/useInstanceGizmo';
import { buildDistanceMateHandle, distanceMatePreviewTransforms } from '../../assembly/distanceMateHandle';
import { useContactStopController } from '../../viewport/useContactStopController';
import { patternAutoFrameBounds } from '../../viewport/patternAutoFrame';
import { isLocalTaskRunHost, retiresTaskRunReview } from '../../chat/taskRunOffer';
import { useAiRuntime } from '../../chat/useAiRuntime';
import { useApprovalEvidenceAttachment } from '../../chat/useApprovalEvidenceAttachment';
import { EngineClient } from '../../engine/client';
import { Lanes } from '../../engine/lanes';
import { useModelExports } from '../../files/useModelExports';
import { useStudioDocumentFiles } from '../../files/useStudioDocumentFiles';
import { columnShown } from '../../layout/ChatColumn';
import { type PreviewMode } from '../../layout/PreviewSection';
import { CHAT_DEFAULT, LEFT_PANEL_WIDTH, LEFT_STRIP, useLayout } from '../../layout/useLayout';
import { useSkeletonEditor } from '../../skeleton/useSkeletonEditor';
import { listSkeletonItems, skeletonBoundsOf } from '../../skeleton/skeletonBounds';
import { clearConstraintInspection, createConstraintInspection } from '../../sketch/constraintInspection';
import { createInsetSourceReview } from '../../sketch/insetSourceReview';
import { useInsetRelink } from '../../sketch/useInsetRelink';
import { useMidpointSketch } from '../../sketch/useMidpointSketch';
import { heldDraftFacePreviewClear, heldDraftFaceWorkCurrent } from '../../state/heldDraftFaceSession';
import type { OpenScope } from '../../state/openOwnership';
import { adoptStudioDocument, canChangeStudioDocument } from '../../state/studioDocumentAdoption';
import { createStudioHistoryControls } from '../../state/studioHistoryControls';
import { commitStudioModel } from '../../state/studioModelCommit';
import { useBoxDimensionEntry } from '../../state/useBoxDimensionEntry';
import { useCommandPreview } from '../../state/useCommandPreview';
import { useDirectPoleEditor } from '../../state/useDirectPoleEditor';
import { useDocumentHistoryActions } from '../../state/useDocumentHistoryActions';
import { useFeatureHistory } from '../../state/useFeatureHistory';
import { useFilletEndpointDisplay } from '../../state/useFilletEndpointDisplay';
import { useFitTableCommit } from '../../state/useFitTableCommit';
import { useHeldDraftFace } from '../../state/useHeldDraftFace';
import { createHistoryFeatureNavigation, useHistoryEditorSession } from '../../state/useHistoryEditorSession';
import { useInstanceLooks } from '../../state/useInstanceLooks';
import { useInterferenceCheck } from '../../state/useInterferenceCheck';
import { useLiveMeasurement } from '../../state/useLiveMeasurement';
import { useModelChecks } from '../../state/useModelChecks';
import { useProposalPreview } from '../../state/useProposalPreview';
import { useRenderShots } from '../../state/useRenderShots';
import { useReferenceCanvases } from '../../state/useReferenceCanvases';
import { useRouteBundleEditor } from '../../state/useRouteBundleEditor';
import { useScenePoses } from '../../state/useScenePoses';
import { useSpecificationActions } from '../../state/useSpecificationActions';
import { useStudioCommandApply } from '../../state/useStudioCommandApply';
import { useStudioCommandSession } from '../../state/useStudioCommandSession';
import { useStudioDirectCommit } from '../../state/useStudioDirectCommit';
import { useStudioEvaluatedSource, useStudioModelEvaluation } from '../../state/useStudioModelEvaluation';
import { useStudioWorkerRecovery } from '../../state/useStudioWorkerRecovery';
import { useVariants } from '../../state/useVariants';
import { useVertexExtrudeEntry } from '../../state/useVertexExtrudeEntry';
import { useViewportBodyDetails } from '../../state/useViewportBodyDetails';
import { finishWork, workEditRefusal, type WorkHistory } from '../../state/workOwnership';
import { createValueStore } from '../../state/valueStore';
import { useStudioDomainSlices } from '../../state/store/useStudioSliceAdapters';
import { useProject } from '../../storage/useProject';
import { useWorkingVersionComparison } from '../../storage/useWorkingVersionComparison';
import { useEditChangeDiff, type EditChangeDiffSource } from '../useEditChangeDiff';
import { useCageEditor } from '../../subd/useCageEditor';
import { bomHasLinkedHousing } from '../../ui/BomPanel';
import { browserStore } from '../../ui/browserStore';
import { downloadBytes } from '../../ui/files';
import { rebuildStoreOf } from '../../ui/RebuildPanel';
import { HISTORY_LEFT_RAIL } from '../../ui/useBottomRow';
import { useFeatureHistoryLayout } from '../../ui/useFeatureHistoryLayout';
import { createWorkspaceNavigation, useWorkspaceModeExit } from '../../ui/useWorkspaceModeExit';
import type { Analysis } from '../../viewport/analysis';
import { mapSourceScope } from '../../viewport/mapSourceScope';
import { acceptedPlacedSketchSnaps } from '../../viewport/placedSketchSnaps';
import { withPrintPreviewSettings, type PrintPreviewPatch } from '../../viewport/printSettings';
import { sceneSelection } from '../../viewport/sceneSelection';
import { sewPreviewDirect } from '../../viewport/sewPreviewDirect';
import { useAnalysisMaps } from '../../viewport/useAnalysisMaps';
import { solveStudioSimulation, type StudioSimulationOutcome } from '../../viewport/simulationFea';
import {
  buildDigitalTwinReplaySession,
  buildDigitalTwinThermalScalarMap,
} from '../../viewport/simulationDigitalTwin';
import type { SimulationStudyDoc } from '@barocss/cad-model/doc';
import { useModelAppearance } from '../../viewport/useModelAppearance';
import { useOwnedScalarHoverStore } from '../../viewport/useOwnedScalarHoverStore';
import { usePlacedCandidatePreview } from '../../viewport/usePlacedCandidatePreview';
import { useRenderPlayback } from '../../viewport/useRenderPlayback';
import { useSceneDisplayMode } from '../../viewport/useSceneDisplayMode';
import { useSectionEvaluation } from '../../viewport/useSectionEvaluation';
import { useSectionExclusion } from '../../viewport/useSectionExclusion';
import type { SectionPick } from '../../viewport/useSectionSelection';
import { useSectionState } from '../../viewport/useSectionState';
import { useStudioHistoryHandles } from '../../viewport/useStudioHistoryHandles';
import { useStudioSectionDisplay, useStudioSectionVertex } from '../../viewport/useStudioSectionViewport';
import { useStudioSectionOverlayDevHooks, useStudioViewportDevHooks } from '../../viewport/useStudioViewportDevHooks';
import { useViewportHoleRegions } from '../../viewport/useViewportHoleRegions';
import { useViewportPicking } from '../../viewport/useViewportPicking';
import { useViewportSelectionPresentation } from '../../viewport/useViewportSelectionPresentation';
import { useClearancePreview, useManufacturingPreviews, usePmiPreview } from '../../viewport/useWorkspacePreviews';
import { currentSolidMoveVertices, currentSolidVertexPick } from '../../viewport/vertexPick';
import { snapshotInstanceIsolation, type ViewportHandle } from '../../viewport/Viewport';
import { modelWheelZoomAvailable, useWheelZoomPreference } from '../../viewport/wheelZoomPreference';
import { useNavigationPreferences } from '../../viewport/navigationPreferences';
import {
  useMouseGesturePreferences,
  type GestureActionId,
} from '../../viewport/mouseGestureRing';
import { commandIconName } from '../../ui/commandIcons';
import type { PreferencesDialogTab } from '../../ui/NavigationPreferencesDialog';
import { shownSelection as litSelection } from '../assemblySteps';
import { stepConnectionVisuals } from '../stepConnectionHighlight';
import { bearingFaceInput } from '../bearingEdit';
import { sameMeshes, samePlacement, withMasses } from '../bodyResults';
import { createCommandHudActions } from '../commandHudActions';
import { createCommandReferencePicking } from '../commandReferencePicking';
import type { Active } from '../commandState';
import { curvePatternInputKey, directCommandDocument } from '../directCurveCandidate';
import { createDocumentReplacement } from '../documentReplacement';
import { openAccepted } from '../editInPlace';
import { editInPlaceActions } from '../editInPlaceActions';
import { parseEmbedUrl } from '../embedMode';
import { filletLaunchAvailability, filletType } from '../filletFamily';
import { readFilletPickedEdgeHighlight } from '../filletPickedEdgeHighlight';
import type { PlacedMeasureSource } from '../measureTargets';
import { moveRenderAppearance } from '../moveRenderAppearance';
import { keepRecovery } from '../recovery';
import {
  REPEAT_LAST_COMMAND_ID,
  isTrackableModelCommandId,
  isTrackableSketchTool,
  useRepeatShortcutPreference,
  type RepeatFeedback,
  type RepeatableModelCommand,
  type RepeatableSketchAction,
  type RepeatableTarget,
} from '../repeatCommand';
import { createRoundedInsetHistoryEdit } from '../roundedInsetCommand';
import { sectionSketchAction } from '../sectionSketch';
import { TOOLS, sketchRegion, switchTool } from '../sketchControls';
import { createStudioAssemblyCommits, createStudioAssemblyFeatureActions } from '../studioAssemblyChanges';
import { launchStudioCommand } from '../studioCommandLaunch';
import { loadStarterCatalogKind, STARTER_CATALOG_LABELS, studioCommandAvailability } from '../starterCatalogs';
import { BROWSER_PLACEMENT, PALETTE_EXTRA, emptySel } from '../studioConstants';
import { createStudioDocumentEntryActions } from '../studioDocumentEntryActions';
import { createStudioFilletPicking } from '../studioFilletPicking';
import { retireDocumentOpenNotice, retireStudioNotice, type StudioNotice } from '../studioNotice';
import { createStudioParameterActions } from '../studioParameterActions';
import { useStudioPartInsertion } from '../studioPartInsertion';
import { createStudioProjectCallbacks } from '../studioProjectCallbacks';
import { createStudioRecoveryActions, useStudioRecoveryOffer } from '../studioRecoveryActions';
import { createStudioVersionActions } from '../studioVersionActions';
import { useAssemblyCutEditor } from '../useAssemblyCutEditor';
import { useAssemblyStepReview } from '../useAssemblyStepReview';
import { useBridgeCurve } from '../useBridgeCurve';
import { useNamedSectionViews } from '../../state/useNamedSectionViews';
import { useBrowserActions } from '../useBrowserActions';
import { useDirectCurveCurvature } from '../useDirectCurveCurvature';
import { useDirectFill } from '../useDirectFill';
import { useHistoryReferenceActions } from '../useHistoryReferenceActions';
import { useNativeEdgeInspection } from '../useNativeEdgeInspection';
import { usePlacedBearingEditor } from '../usePlacedBearingEditor';
import { usePlacedBodyEvaluation } from '../usePlacedBodyEvaluation';
import { useStudioCommandEntry } from '../useStudioCommandEntry';
import { useStudioHeldReferences } from '../useStudioHeldReferences';
import { useStudioHistoryPreviews } from '../useStudioHistoryPreviews';
import { useStudioInspectionViews } from '../useStudioInspectionViews';
import { useStudioKeyboard } from '../useStudioKeyboard';
import { useStudioMeasurementReadouts, useStudioMeasurementSession } from '../useStudioMeasurementReadouts';
import { useStudioNestedPartInspector } from '../useStudioNestedPartInspector';
import { useStudioPreferences } from '../useStudioPreferences';
import { useQuickMeasurementPreference } from '../quickMeasurementPreference';
import { useStudioProfilePresentation } from '../useStudioProfilePresentation';
import { useStudioReferenceReview } from '../useStudioReferenceReview';
import { useStudioShapePlacement } from '../useStudioShapePlacement';
import { usePlaceOnFaceController } from '../usePlaceOnFaceController';
import { useStudioSheetPatterns } from '../useStudioSheetPatterns';
import {
  isInitialStarterWorkspace,
  nema17BracketDoc,
  sensorEnclosureDoc,
  type QuickstartCardId,
} from '../quickstartTemplates';
import {
  applyQuickFitOverrides,
  buildQuickFitShareUrl,
  parseQuickFitUrl,
  quickFitPresetById,
  type QuickFitPresetId,
} from '../quickFitMode';
import {
  domainPackForCommand,
  resolveActiveDomainPacks,
  resolvePreviewModeForWorkspace,
  shouldAutoExpandDockForInspect,
  shouldAutoExpandDockForWorkspace,
  type DomainPackId,
  type LeftPanelTab,
  type ManufactureTab,
  type StudioWorkspace,
} from '../workspaceIa';
import { useFeatureDiagnostic } from '../useFeatureDiagnostic';
import { useSpatialPinPrompt } from '../useSpatialPinPrompt';
import { useStudioChatAndHealth } from './useStudioChatAndHealth';
import { useStudioRobotMotion } from './useStudioRobotMotion';
import { useStudioSketchSession } from './useStudioSketchSession';

/**
 * Primary CAD Studio orchestration hook backed by the unified 5-slice `StudioStore` (#915).
 * Replaces the 2,200-line `App.tsx` hook/ref monolith while keeping every invariant intact.
 */
export function useStudioSessionController() {
  const { store, docState, selState, viewState, cmdState, aiState, actions, setSketch } = useStudioDomainSlices();
  const tokens = store.document.tokens;
  const cmdRefs = store.command.refs;
  const viewRefs = store.viewport.refs;
  const aiRefs = store.ai.refs;

  const {
    doc, fileName, dirty, docGeneration, marker, undo, redo, bodies, bodiesFor, busy,
    lastMs, workerSession, importWorkerRecovery, workerFailure, inPlace, askDiscard,
    parameterEdit, candidateReview, checkpointReview, instanceBodies,
  } = docState;
  const { selection, pick, instanceSel, directSel, skeletonSel, renaming, expanded } = selState;
  const {
    workspace, leftPanelTab, manufactureTab, domainPackOverrides, invokedDomainPacks, quickFitMode, quickFitPreset,
    rendering, drawing, time, playing, ortho, fov, ao, viewBackend, previewMode,
    clearanceNear, camOptions, pmiEnabled, isolatedInstances, isolatedBodyKeys, hiddenSkeletonKeys, isolationContextMode, peekHiddenActive, analysis, surfaceAnalysisSettings, mapKind,
    mouldResult, mouldSpread, inertiaAt, showBox, menu, benchCloud,
    paramsOpen, libraryOpen, bomOpen, rebuildOpen, variantsOpen, versionsOpen,
    cutListView, help, palette, historyOpen, failingOnly, decidedShown,
  } = viewState;
  const { sketch, previewBodies, bodyDrag, cutDraft, restart, historyMenu, objectSnapKinds, notice } = cmdState;
  const [projectedCurves, setProjectedCurves] = useState<ProjectedCurveResult[]>([]);
  const [previewProjectedCurves, setPreviewProjectedCurves] = useState<ProjectedCurveResult[] | null>(null);
  const { chatRunning, chatOutbox, reopenedTaskRun, decidedTaskRun } = aiState;

  const {
    setDocStateRaw, setFileName, setDirty, setDocGeneration, setMarker, setUndo, setRedo,
    setBodies, setBodiesFor, setBusy, setLastMs, setWorkerSession, setImportWorkerRecovery,
    setWorkerFailure, setInPlace, setAskDiscard, setParameterEdit, setCandidateReview,
    setCheckpointReview, setInstanceBodies, bumpWorkCompletionVersion,
    refs: { docNow, fileNameNow, dirtyNow, markerNow, bodiesRef, inPlaceNow, workerSessionNow, parameterEditNow },
    setSelection, setPick, setInstanceSel, setDirectSel, setSkeletonSel, setRenaming, setExpanded,
    setWorkspace, setLeftPanelTab, setManufactureTab, setDomainPackOverrides, setInvokedDomainPacks,
    setQuickFitMode, setQuickFitPreset,
    setRendering, setDrawing, setTime, setPlaying, setOrtho, setFov, setAo, setViewBackend,
    setPreviewMode, setClearanceNear, setCamOptions, setPmiEnabled, setIsolatedInstances, setIsolatedBodyKeys, setHiddenSkeletonKeys, setIsolationContextMode, setPeekHiddenActive,
    setAnalysis, setSurfaceAnalysisSettings, setMapKind, setMouldResult, setMouldSpread, setInertiaAt, setShowBox,
    setMenu, setBenchCloud, setParamsOpen, setLibraryOpen, setBomOpen, setRebuildOpen,
    setVariantsOpen, setVersionsOpen, setCutListView, setHelp, setPalette, setHistoryOpen,
    setFailingOnly, setDecidedShown,
    setPreviewBodies, setBodyDrag, setCutDraft, setRestart, setHistoryMenu, setObjectSnapKinds, setToast,
    setChatRunning, setChatOutbox, setReopenedTaskRun, setDecidedTaskRun,
  } = actions;

  const {
    saveDocumentToken, openIntent, workOwnership, replacement, workCompletion, shownVariant,
    undoFor, clipboard, referenceProblems, claimBodies, routeAcceptedHandoff, parameterRequest,
    revision, lastEvalMs, recoveryOff, evaluationEvidence,
  } = tokens;
  const { sketchGeneration, projectionRequest, previewFor, cutSourceIntent, footprintState, commandPickScope } = cmdRefs;
  const { turnFrom, halvesShownRef } = viewRefs;
  const { chatRowFiles, chatSelection } = aiRefs;

  const engine = useMemo(() => new EngineClient(), []);
  const [pendingSketchLaunch, setPendingSketchLaunch] = useState<{
    cmd: Command;
    initial?: Values;
    empty: boolean;
    expectedDoc: StudioDoc;
    sketchIndex?: number;
  } | null>(null);
  const workerFailureHandler = useRef<((error: FriendlyError) => void) | null>(null);
  useEffect(() => {
    const unsubscribe = engine.onFailure(error => workerFailureHandler.current?.(error));
    return () => { unsubscribe(); engine.dispose(); };
  }, [engine]);

  const viewport = useRef<ViewportHandle>(null);
  const localCandidateView = useRef<(occurrence?: string) => boolean>(() => false);
  const midpointSketch = useMidpointSketch();
  const insetRelink = useInsetRelink();
  const cancelNativeReview = useCallback((restoreInsetFocus = false) => {
    const midpoint = midpointSketch.cancel();
    return insetRelink.cancel(restoreInsetFocus) || midpoint;
  }, [midpointSketch.cancel, insetRelink.cancel]);
  const discardDirectCandidateRef = useRef<() => void>(() => {});
  const cancelStepExportRef = useRef<() => void>(() => {});
  const cancelStlExportRef = useRef<() => void>(() => {});
  const beginOpenIntent = useCallback((): OpenScope => {
    cancelNativeReview();
    discardDirectCandidateRef.current();
    cancelStepExportRef.current();
    const scope = {};
    openIntent.current = scope;
    return scope;
  }, [cancelNativeReview, openIntent]);
  const currentOpenScope = useCallback(() => openIntent.current, [openIntent]);
  const isOpenCurrent = useCallback((scope: OpenScope) => openIntent.current === scope, [openIntent]);
  useEffect(() => () => { openIntent.current = {}; }, [openIntent]);

  const saveAcceptanceScope = saveDocumentToken.current;
  const setDocState = useCallback((update: StudioDoc | ((previous: StudioDoc) => StudioDoc)) => {
    cancelNativeReview();
    saveDocumentToken.current = {};
    openIntent.current = {};
    cancelStepExportRef.current();
    setCandidateReview(null);
    setDocStateRaw(update);
  }, [cancelNativeReview, openIntent, saveDocumentToken, setCandidateReview, setDocStateRaw]);

  const discardRouteRef = useRef<() => void>(() => {});
  const acceptanceScope = workOwnership.current.scope;
  const clearBodyClipboard = useCallback(() => {
    clipboard.current = null;
    setToast(current => (current?.bodyCopy ? null : current));
  }, [clipboard, setToast]);
  const clearDocumentOpenNotice = useCallback(() => {
    setToast(retireDocumentOpenNotice);
  }, [setToast]);
  const clearOwnedNotice = useCallback((owned: FriendlyError) => setToast(current => retireStudioNotice(current, owned)), [setToast]);

  const documentOwner = {
    doc, docNow, acceptanceScope, replacement, workOwnership, workCompletion, undoFor,
    setToast: (next: StudioNotice) => setToast(next),
  };
  const canChangeDocument = () => canChangeStudioDocument(documentOwner);
  const setDoc = (next: StudioDoc, whole = false) => adoptStudioDocument(documentOwner, {
    edit: { shownVariant, discardRoute: discardRouteRef, routeAcceptedHandoff },
    history: { clipboard, clearBodyClipboard, setUndo, setRedo },
    install: { referenceProblems, setDocState },
  }, next, whole);

  const { active, activeStore, setActive, commandApply, fontUpload, hudValues,
    filletPickedEdgeRequest, setFilletPickedEdgeRequest } = useStudioCommandSession();
  const [constraintInspection] = useState(createConstraintInspection);
  const { editNode, editNodeNow, setEditNode, nodeEditorDraft, reportNodeEditorDraft, openFromHistory,
    closeHistoryEditor, restoreEditorFocusAfterClose } = useHistoryEditorSession(doc, openIntent, activeStore.get);
  const commandDraft = () => activeStore.get()?.ctx ?? null;
  const workspaceModeExit = useWorkspaceModeExit(sketch, sketchGeneration, docNow, () => commandDraft() ?? nodeEditorDraft.current);
  const sketchModeButton = useRef<HTMLButtonElement>(null);

  const routeContext = useRef({ blocked: true });
  const commitRef = useRef<(next: StudioDoc) => void>(() => {});
  const routeEditor = useRouteBundleEditor({
    owner: { docNow, blocked: routeContext, commandActive: () => !!activeStore.get() },
    worker: { engine, nextRevision: () => revision.current++ },
    onNotice: n => setToast(n),
    acceptValidated: ready => {
      const candidate = ready.candidate;
      if (!canChangeDocument()) return false;
      discardRouteRef.current();
      routeAcceptedHandoff.current = { doc: candidate, identity: ready.identity, evaluatedIdentity: ready.evaluatedIdentity, revision: ready.result.revision, result: ready.result };
      return commit(candidate, false, true);
    },
  });
  const { routePanelOpen, setRoutePanelOpen, routeCreate, setRouteCreate, routeMove, routeSelected, routePhase, setRoutePhase, routeError, routeViewDoc, routeVisualDoc, routePreviewBodies,
    discardRoute, selectRouteBundle, createRoute, previewRoute, changeRouteMove, applyRoute, detachRoute } = routeEditor;
  discardRouteRef.current = discardRoute;

  useEffect(() => engine.onMasses(masses => {
    const got = new Map(masses.map(m => [m.ref, m.fields]));
    evaluationEvidence.patchMasses(got);
    routeEditor.patchMasses(got);
    if (routeAcceptedHandoff.current) routeAcceptedHandoff.current.result.bodies = withMasses(routeAcceptedHandoff.current.result.bodies, got);
    setBodies(bs => withMasses(bs, got));
    setInstanceBodies(map => {
      let next: typeof map | null = null;
      for (const [id, e] of map) {
        const bs = withMasses(e.bodies, got);
        if (bs !== e.bodies) (next ??= new Map(map)).set(id, { ...e, bodies: bs });
      }
      return next ?? map;
    });
  }), [engine]);
  const massReady = useMemo(() => !bodies.some(b => b.massRef !== undefined) && ![...instanceBodies.values()].some(e => e.bodies.some(b => b.massRef !== undefined)), [bodies, instanceBodies]);

  const layout = useLayout(), chat = layout.chatOpen, setChat = layout.setChatOpen;
  const cursorSink = useRef<((p: Vec3 | null) => void) | null>(null);
  const onCursor = useCallback((p: Vec3 | null) => cursorSink.current?.(p), []);
  const refProblems = referenceProblems.current.get(doc) ?? [];
  const currentDocumentIdentity = useCallback(() => ({ fileName: fileNameNow.current, dirty: dirtyNow.current }), [fileNameNow, dirtyNow]);
  const { offer: recovery, pending: recoveryRequest, dismiss: dismissRecovery } = useStudioRecoveryOffer();

  const project = useProject(createStudioProjectCallbacks({
    owner: { onOpenIntent: beginOpenIntent, currentOpenScope, isOpenCurrent },
    evaluation: { part: (next, mode) => engine.part(next, revision.current++, mode), insets: next => engine.verifyStoredInsets(next) },
    document: {
      canReplace: () => openAccepted(inPlaceNow.current), replace: next => replaceDoc(next, 'project-open'),
      recordProblems: (next, problems) => referenceProblems.current.set(next, problems),
      clearReferenceChoices: () => clearReferenceChoices(), clearComparison: () => setCompareBase(null),
      setFileName, setDirty, commitLinkedParts: next => commitParts(next),
    },
    switchWhenReady: workspaceModeExit.switchWhenReady, fit: () => viewport.current?.fit(), notice: setToast,
  }));
  const approvalAttachmentsEnabled = !inPlace && isLocalTaskRunHost(window.location.hostname);
  const approvalAttachments = useApprovalEvidenceAttachment(approvalAttachmentsEnabled,
    () => (project.opening() ? undefined : project.taskSourceKey()));
  const embedConfig = useMemo(() => parseEmbedUrl(typeof window !== 'undefined' ? window.location.search : ''), []);
  useEffect(() => { if (!embedConfig.embed) void project.loadRecent(); }, [embedConfig.embed]);
  const persistLocalRecovery = useCallback((targetFileName: string, targetDoc: StudioDoc, wanted: () => boolean) => {
    void keepRecovery(targetFileName, targetDoc, saveRecoveryBlobs, wanted).then(kept => {
      if (kept === 'overtaken') return;
      if (kept === 'ok') { recoveryOff.current = null; return; }
      if (recoveryOff.current === targetFileName) return;
      recoveryOff.current = targetFileName;
      setToast(kept === 'too-large'
        ? { title: 'Crash recovery is off for this document', hint: 'It is too large for this browser\'s storage, so no recovery copy is kept. Save to keep your work.', detail: '' }
        : { title: 'No recovery copy', hint: 'This browser does not keep one (private browsing, or its storage is full). Save to keep your work.', detail: '' });
    });
  }, [recoveryOff, setToast]);
  useEffect(() => {
    if (!dirty || inPlace || embedConfig.embed) return;
    if (project.view.part) {
      const current = () => docNow.current === doc && dirtyNow.current && !inPlaceNow.current;
      const t = setTimeout(() => { if (current()) void project.autosave(doc, current); }, 800);
      return () => clearTimeout(t);
    }
    let live = true;
    const t = setTimeout(() => persistLocalRecovery(fileName, doc, () => live), 800);
    return () => { live = false; clearTimeout(t); };
  }, [doc, fileName, dirty, project.view.part, inPlace, embedConfig.embed, persistLocalRecovery]);
  useEffect(() => {
    if (embedConfig.embed) return;
    const warn = (e: BeforeUnloadEvent) => { if (dirty || inPlaceNow.current) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, embedConfig.embed]);

  const clearanceEnabled = previewMode === 'clearance';
  const printEnabled = previewMode === 'print';
  const camEnabled = previewMode === 'cnc';
  const {
    theme, setTheme,
    pickFilter, setPickFilter, pickFilterRef, cyclePickFilter,
    dragSelectMode, setDragSelectMode,
    sharpEdgeAngle, setSharpEdgeAngle,
    snapStep, cycleSnapStep, browserOpen,
    setBrowserOpen, toggleBrowser, material, setMaterial,
    customPrinters, addCustomPrinter,
  } = useStudioPreferences(viewport);
  useEffect(() => { if (analysis || mapKind) setPreviewMode('analysis'); else setPreviewMode(m => (m === 'analysis' ? 'none' : m)); }, [analysis, mapKind, setPreviewMode]);
  useEffect(() => { if (previewMode !== 'analysis') { setAnalysis(null); setMapKind(null); } }, [previewMode, setAnalysis, setMapKind]);
  const choosePreview = useCallback((m: PreviewMode) => { setPreviewMode(m); if (m === 'analysis' && !mapKind) setAnalysis(a => a ?? 'zebra'); }, [setPreviewMode, setAnalysis, mapKind]);
  const lanes = useMemo(() => new Lanes(), []);
  const rebuildStore = useMemo(rebuildStoreOf, []);
  const printing = processProfile(doc.process)?.additive ? processProfile(doc.process)! : null;
  const viewAnalysis: Analysis | null = analysis === 'overhang'
    ? (printing ? { kind: 'overhang', sinLimit: Math.sin(printing.thresholds.maxOverhangDeg.value * Math.PI / 180), bedZ: bodies.reduce((m, b) => Math.min(m, b.mesh.bounds.min[2]), Infinity) } : null)
    : analysis === 'zebra'
    ? { kind: 'zebra', axis: surfaceAnalysisSettings.zebraAxis, stripeCount: surfaceAnalysisSettings.zebraStripes }
    : analysis === 'draft'
    ? { kind: 'draft', pullAxis: surfaceAnalysisSettings.draftPullAxis, draftAngle: surfaceAnalysisSettings.draftAngle }
    : analysis === 'curvature'
    ? { kind: 'curvature', curvatureScale: surfaceAnalysisSettings.curvatureScale, curvatureMetric: surfaceAnalysisSettings.curvatureMetric }
    : null;
  useEffect(() => { setLibraryStore(browserStore()); loadUserLibraries(); }, []);
  const sectionState = useSectionState(viewBackend);
  const { sectionDragFrom, sectionDebug, sectionLive, section, setSection, dragSection, sectionFacePick, setSectionFacePick,
    sectionFacePickRef, cancelSectionFacePick, sectionExact, setSectionExact, sectionRef } = sectionState;
  const resetDocumentSection = useCallback(() => {
    lanes.cancel('section');
    setSection(null);
    setSectionFacePick(null);
  }, [lanes, setSection, setSectionFacePick]);
  const activeRef = useRef<Active | null>(null);
  const measurementSession = useStudioMeasurementSession(docGeneration, workerSession, project.view.store);
  const { measure, setMeasure, meshCirclePick, measurementFocus, setMeasurementFocus,
    measureNativeReady, pinnedFaces, clearPinnedFaces } = measurementSession;
  const cageEdRef = useRef<ReturnType<typeof useCageEditor>>(null!);
  const cageEd = useCageEditor(doc, useCallback((d: StudioDoc) => engine.preview(d, revision.current++), [engine]), useCallback((next: StudioDoc) => commitRef.current(next), []), useCallback((title: string, hint: string) => setToast({ title, hint, detail: '' }), [setToast]));
  const modelEditorInput = !rendering && !drawing && !sketch && !active;
  const cageInputActive = modelEditorInput && !!cageEd.session;
  const sketch3dInputActive = modelEditorInput && !cageInputActive;
  const hiddenSkeletonKeySet = useMemo(() => new Set(hiddenSkeletonKeys), [hiddenSkeletonKeys]);
  const validSkeletonSel = useMemo(
    () => skeletonSel.filter(i => { const n = doc.nodes[i]; return n?.kind === 'skeleton' && !n.suppressed; }),
    [skeletonSel, doc.nodes],
  );
  const skel = useSkeletonEditor(doc, useCallback((next: StudioDoc) => commitRef.current(next), []), useCallback((title: string, hint: string) => setToast({ title, hint, detail: '' }), [setToast]), snapStep, sketch3dInputActive, { hiddenKeys: hiddenSkeletonKeySet, selectedIndices: validSkeletonSel });

  const { compareBase, setCompareBase, workingComparison, compareOverlay } = useWorkingVersionComparison(doc, project.view, engine, lanes, revision);
  const editChangeDiff = useEditChangeDiff({
    doc,
    docGeneration,
    engine,
    lanes,
    revision,
    suppressed: Boolean(sketch || drawing || rendering || active || workingComparison),
  });
  const recordEditDiffRef = useRef<(beforeDoc: StudioDoc, afterDoc: StudioDoc, source: EditChangeDiffSource) => void>(() => {});
  recordEditDiffRef.current = editChangeDiff.record;
  const bearingEditor = usePlacedBearingEditor({ doc, instanceSel, editNode, engine, lanes, revision, onNotice: setToast });
  const { instanceEdit, setInstanceEdit, scope: bearingEditScope } = bearingEditor;
  const evaluateVersion = useCallback((input: StudioDoc) => engine.part(input, revision.current++, 'read'), [engine]);
  const requestNativeOpen = useRef<(accept: () => void, focus: HTMLElement | null) => void>(() => {});
  requestNativeOpen.current = (accept, focus) => workspaceModeExit.switchWhenReady(accept, { originFocus: focus });
  useEffect(() => { viewport.current?.setAo(ao); }, [ao]);

  const evalDoc = useMemo(() => (inPlace ? resolveShopRows(doc, inPlace.assembly).doc : doc), [doc, inPlace?.assembly]);
  const variants = useVariants(evalDoc), shownDoc = variants.shown; shownVariant.current = variants.showing;
  const { resetDocumentDraft } = variants;
  const shownDocNow = useRef(shownDoc); shownDocNow.current = shownDoc;
  const followsParts = shownDoc.nodes.some(n => n.kind === 'frame' && !!n.follows && 'part' in n.follows);
  const rootContextKey = useMemo(() => { try { return contentKey(shownDoc); } catch { return shownDoc; } }, [shownDoc]);
  const curvePathKey = useMemo(() => { try { return curvePatternInputKey(shownDoc, marker ?? shownDoc.nodes.length); } catch { return shownDoc; } }, [shownDoc.nodes, shownDoc.direct, marker]);
  const evaluated = useMemo(() => prefixDoc(shownDoc, marker ?? shownDoc.nodes.length), [shownDoc.nodes, shownDoc.parameters, shownDoc.drivenDimensions, shownDoc.frames?.sections, rootContextKey, curvePathKey, followsParts ? shownDoc.instances : null, marker]);

  const noticeSource = notice?.documentSource, placedNotice = noticeSource?.placed;
  const sketchNoticeExpired = notice?.sketchGeneration !== undefined && (!sketch || sketchGeneration.current !== notice.sketchGeneration);
  const noticeExpired = sketchNoticeExpired || (!!noticeSource && (noticeSource.doc !== doc
    || (noticeSource.name !== undefined && noticeSource.name !== fileName)
    || (noticeSource.evaluated !== undefined && noticeSource.evaluated !== evaluated)
    || (!!placedNotice && (placedNotice.view !== shownDoc || placedNotice.workerSession !== workerSession))));
  useEffect(() => { if (noticeExpired) setToast(current => (current === notice ? null : current)); }, [noticeExpired, notice, setToast]);

  const commandDoc = useMemo(() => directCommandDocument(evaluated, shownDoc), [evaluated, shownDoc.direct]);
  const { gpuSection, sectionExactShown, sectionBodies } = useSectionEvaluation({ section, sectionDragFrom, sectionDebug, sectionExact,
    setSectionExact, doc, evaluated, bodies, viewport, engine, revision, lanes });
  const render = useMemo(() => doc.render ?? defaultRender(), [doc.render]);

  const [evalProgress, setEvalProgressState] = useState<CadOperationProgress | null>(null);
  const evalAbortRef = useRef<AbortController | null>(null);
  const setEvalProgress = useCallback((next: CadOperationProgress | null) => {
    setEvalProgressState(prev => {
      if (next === null) return prev === null ? prev : null;
      if (prev && prev.stage === next.stage && prev.completed === next.completed && prev.total === next.total && prev.detail === next.detail) return prev;
      return next;
    });
  }, []);
  const clearEvalProgress = useCallback(() => setEvalProgressState(null), []);

  useStudioModelEvaluation({
    model: { doc, evaluated, marker, variantShown: !!variants.showing },
    owner: { docNow, readEvaluated: () => evaluatedRef.current, readBodies: () => bodiesRef.current, shownVariant },
    work: { workOwnership, workCompletion, acceptanceScope, workFinished: bumpWorkCompletionVersion },
    params: { parameterEdit, parameterEditNow, parameterRequest, setParameterEdit },
    worker: { engine, revision, importWorkerRecovery, abortRef: evalAbortRef },
    evidence: { evaluationEvidence, routeAcceptedHandoff, claimBodies },
    install: {
      setBusy, onProgress: setEvalProgress, reportDuration: ms => setLastMs(lastEvalMs.current = ms), rebuildStore, setBodies, setProjectedCurves, setBodiesFor, chatSelection, setSelection,
      repeatCommand: () => { const repeat = commandApply.takeRepeat(); if (repeat) setRestart(repeat); },
      clearFailedInspection: () => { setSelection(emptySel); setPick(null); setMeasure(null); setMenu(null); },
      setToast,
    },
  });
  const fresh = bodiesFor === evaluated;
  const modelUnavailable = !fresh && !busy;
  const sectionExclusionControls = useSectionExclusion(doc, section, {
    selected: instanceSel, ready: fresh && !busy, onNotice: setToast,
    isCurrent: () => docNow.current === doc && sectionRef.current === section,
  });
  const excludedSectionInstances = sectionExclusionControls.ids;
  useEffect(() => { evaluationEvidence.settle(doc, evaluated, bodiesFor, bodies); }, [doc, evaluated, bodiesFor, bodies]);
  useEffect(() => { if (import.meta.env.DEV) (window as unknown as { __studioFresh: boolean }).__studioFresh = fresh && !busy; }, [fresh, busy]);
  const namesDoc = fresh || !bodiesFor ? doc : bodiesFor;

  const nativeVertexReady = fresh && !busy && marker === null && !inPlace && !doc.instances?.length &&
    !active && !rendering && !drawing && !section && previewMode === 'none';
  const nativePicks = nativeVertexReady && shownDoc === doc ? selection.vertices : undefined;
  const solidVertex = currentSolidVertexPick(doc, bodies, nativePicks);
  const solidVertexPair = currentSolidMoveVertices(doc, bodies, nativePicks);
  const ctxInstanceBodies = useMemo(
    () => new Map(Array.from(instanceBodies, ([id, entry]) => [id, entry.bodies] as const)),
    [instanceBodies],
  );
  const selectedPlaceInstanceId = singleTop(instanceSel);
  const selectedPlaceInstance = selectedPlaceInstanceId
    ? (() => {
      const inst = doc.instances?.find(item => item.id === selectedPlaceInstanceId && !item.hidden);
      const entry = instanceBodies.get(selectedPlaceInstanceId);
      return inst && entry?.bodies.length ? { id: inst.id, name: inst.name, bodies: entry.bodies } : undefined;
    })()
    : undefined;
  const placedInstanceTargets = (doc.instances ?? [])
    .filter(item => !item.hidden)
    .flatMap(item => {
      const entry = instanceBodies.get(item.id);
      return entry?.bodies.length ? [{ id: item.id, bodies: entry.bodies }] : [];
    });
  const ctx: Ctx = { doc: commandDoc, placedPartCount: doc.instances?.length ?? 0, bodies, projectedCurves, selection, instanceSelection: instanceSel, instanceBodies: ctxInstanceBodies, pick: pick ?? undefined, direct: directSel, printers: customPrinters,
    rotateVertex: solidVertex, moveVertices: solidVertexPair, bearingAssembly: { root: doc, owner: 'base' },
    ...(selectedPlaceInstance ? { selectedInstance: selectedPlaceInstance } : {}),
    ...(placedInstanceTargets.length ? { placedInstances: placedInstanceTargets } : {}) };
  const { evaluatedRef, source: evaluatedSource, ownsEvaluatedSource } = useStudioEvaluatedSource(
    { doc, evaluated, workerSession, marker }, { docNow, workOwnership, workerSessionNow, markerNow });
  const interference = useInterferenceCheck(evaluatedSource, ownsEvaluatedSource, engine,
    { ready: fresh && !busy, selection, bodies, setEditNode, setToast });
  const checkInterference = interference.checkSelection;
  discardDirectCandidateRef.current = () => {
    const pending = parameterEditNow.current;
    if (pending?.kind !== 'direct') return;
    parameterRequest.current++; parameterEditNow.current = null;
    evaluationEvidence.restoreAccepted(docNow.current, bodiesRef.current);
    evaluationEvidence.discardUninstalled();
    const run = workOwnership.current.run;
    if (run?.candidate) workOwnership.current = finishWork(workOwnership.current, run.token);
    setParameterEdit(null); setBusy(false);
  };

  const [keepLaterOnRollback, setKeepLaterOnRollback] = useState(false);
  const pushUndo = () => { undoFor.current = { entry: { doc: docNow.current, marker: markerNow.current }, scope: replacement.current?.scope ?? acceptanceScope, base: doc, beforeInput: evaluatedRef.current }; };
  const commit = useCallback((next: StudioDoc, capture = true, whole = false, authored = false) => commitStudioModel({
    next, mode: { capture, whole, authored, keepLater: keepLaterOnRollback },
    source: { doc, marker, bodies, evaluated: () => evaluatedRef.current },
    changes: { canChangeDocument, pushUndo, setDoc, setMarker, setDirty, setEditNode, setSelection, setToast,
      retireBodies: () => { setBodies([]); claimBodies.current = true; } },
  }), [doc, marker, bodies, acceptanceScope, keepLaterOnRollback]);
  commitRef.current = commit; cageEdRef.current = cageEd;
  const commitFitTables = useFitTableCommit({
    model: { doc, evaluated, workerSession, assembly: inPlace?.assembly },
    current: { doc: docNow, evaluated: evaluatedRef, workerSession: workerSessionNow, workOwnership, openIntent, variant: shownVariant },
    worker: { engine, revision }, opening: project.opening, canChangeDocument, commit, setToast,
  });
  const commitRender = useCallback((next: RenderSettings) => {
    if (!canChangeDocument()) return;
    pushUndo();
    if (!setDoc({ ...doc, render: next })) return; setDirty(true);
  }, [doc, marker, acceptanceScope]);
  const commitPrintPreview = useCallback((patch: PrintPreviewPatch) => {
    if (!canChangeDocument()) return;
    try { const next = withPrintPreviewSettings(doc, patch); pushUndo(); if (!setDoc(next)) return; setDirty(true); }
    catch (error) { setToast({ title: 'Print settings not changed', hint: error instanceof Error ? error.message : String(error), detail: '' }); }
  }, [doc, marker, acceptanceScope]);
  const commitInspectionViews = useCallback((nextViews: readonly InspectionView[]): boolean => {
    if (!canChangeDocument()) return false;
    try {
      const next = withInspectionViews(doc, nextViews);
      pushUndo();
      if (!setDoc(next)) return false;
      setDirty(true);
      return true;
    } catch (error) {
      setToast({ title: 'Inspection views not changed', hint: error instanceof Error ? error.message : String(error), detail: '' });
      return false;
    }
  }, [doc, marker, acceptanceScope]);
  const commitSectionViews = useCallback((nextViews: readonly SectionView[]): boolean => {
    if (!canChangeDocument()) return false;
    try {
      const next = withSectionViews(doc, nextViews);
      pushUndo();
      if (!setDoc(next)) return false;
      setDirty(true);
      return true;
    } catch (error) {
      setToast({ title: 'Section views not changed', hint: error instanceof Error ? error.message : String(error), detail: '' });
      return false;
    }
  }, [doc, marker, acceptanceScope]);
  const inspectionCameraClaimedGen = useRef(-1);
  const docGenerationNow = useRef(docGeneration);
  docGenerationNow.current = docGeneration;
  const commitPrintDirection = useCallback((direction: Vec3 | undefined) => {
    if (!canChangeDocument()) return;
    const next = { ...doc }; if (direction) next.print = { direction }; else delete next.print;
    pushUndo(); if (!setDoc(next)) return; setDirty(true);
  }, [doc, marker, acceptanceScope]);
  const commitDrawing = useCallback((next: DrawingSettings): boolean => {
    if (!canChangeDocument()) return false;
    pushUndo();
    if (!setDoc({ ...doc, drawing: next })) return false;
    setDirty(true);
    return true;
  }, [doc, marker, acceptanceScope]);

  const { stageFeatureCandidate, commitDirect: commitDirectRaw } = useStudioDirectCommit({
    model: { doc, marker, acceptanceScope, bodiesFor, fresh, busy, massReady, workerFailure },
    current: { doc: docNow, evaluated: evaluatedRef, shown: shownDocNow, marker: markerNow, variant: shownVariant,
      inPlace: inPlaceNow, active: activeStore.get, opening: project.opening, ownsEvaluatedSource, referenceProblems: referenceProblems.current },
    work: { ownership: workOwnership, request: parameterRequest, edit: parameterEditNow, setEdit: setParameterEdit, setBusy },
    changes: { canChangeDocument, commit, pushUndo, setDoc, setDirty, setDirectSel, setToast },
  });
  const commitDirect = useCallback((next: Parameters<typeof commitDirectRaw>[0], opts?: Parameters<typeof commitDirectRaw>[1]) => {
    const prevDoc = docNow.current;
    const ok = commitDirectRaw(next, opts);
    if (ok && next) {
      recordEditDiffRef.current(prevDoc, { ...prevDoc, direct: next }, 'gizmo');
    }
    return ok;
  }, [commitDirectRaw]);
  const applyRoundedInsetEdit = createRoundedInsetHistoryEdit({
    doc, index: editNode, canChangeDocument, ready: () => markerNow.current === null && !shownVariant.current && fresh && !busy,
    stage: stageFeatureCandidate, notice: setToast,
  });
  const [directReady, setDirectReady] = useState(() => !!directNow());
  useEffect(() => { if (doc.direct?.objects.length && !directReady) void loadDirect().then(() => setDirectReady(true)); }, [doc.direct, directReady]);
  const D = directReady ? directNow() : null;
  const { commitInstances, commitParts, commitAssembly } = useMemo(() => createStudioAssemblyCommits(doc, {
    canChangeDocument, pushUndo, setDoc, markDirty: () => setDirty(true), selectInstances: setInstanceSel,
  }), [doc, marker, acceptanceScope]);
  const { patternEdit, deleteCut } = createStudioAssemblyFeatureActions(doc, commit, setToast);
  const { meshAssembly, instanceSources, sceneInstanceBodies, renderGeometryReady, placedBusy, beginPlacedOpen, cancelOpenFit } = usePlacedBodyEvaluation({
    model: { doc, shown: shownDoc, current: docNow, currentShown: shownDocNow },
    worker: { client: engine, lanes, revision, session: workerSession, currentSession: workerSessionNow },
    accepted: { bodies: instanceBodies, update: setInstanceBodies },
    draft: cutDraft, rendering, meshDisplay: viewBackend === 'webgpu' && !section && !rendering && !drawing && !cutDraft && !isolatedInstances && !sketch, onNotice: setToast,
  });
  const cutEditor = useAssemblyCutEditor({
    doc, draft: cutDraft, setDraft: setCutDraft, instanceSelection: instanceSel, instanceBodies,
    setInstanceEdit, commit, onNotice: setToast,
  });
  const { open: openCut } = cutEditor;
  const readLinkedFaces = useCallback(async (owner: string, input: StudioDoc) => {
    const result = await engine.part(bearingFaceInput(doc, owner, input), revision.current++, 'read');
    return result.ok ? result.faceTable ?? null : null;
  }, [doc, engine]);
  const assembly = useAssembly({ doc, evaluated, bodies, instanceBodies, setDoc: setDocState, commit: commitAssembly, variantPreview: variants.showing !== null, readFaces: bomHasLinkedHousing(doc) ? readLinkedFaces : undefined });
  const poleEditor = useDirectPoleEditor({
    doc, generation: docGeneration, selectedObjects: directSel, tools: D, routePreview: routeVisualDoc,
    enabled: !routePanelOpen && !active && !sketch && !rendering && !drawing && !measure && !assembly.draft,
    currentDocument: () => docNow.current, currentWorker: () => workerSessionNow.current === workerSession,
    commit: commitDirect, onNotice: setToast,
  });
  const directShown = poleEditor.shown;

  const posesInApp = clearanceEnabled || (!!section && !sketch && !gpuSection);
  const robotMotion = useStudioRobotMotion({
    doc, docGeneration, bodies, instanceBodies, instanceSources, fresh, busy, massReady, assembly,
    fileName, posesInApp, engine, lanes, onNotice: setToast,
  });
  const { jointTree, joints, poseStore, jointFk, motion, underlaysShown, workspaceCloud, explodeStore, explode, exploded } = robotMotion;

  const pickInstanceRow = useCallback((id: string, additive = false) => {
    setSelection(emptySel); setDirectSel([]);
    setInstanceSel(previous => pickPlacedPart(
      previous.filter(value => value.includes('/') ? !!resolveOccurrence(doc, value) : doc.instances?.some(i => i.id === value)),
      id, additive,
    ));
    setInstanceEdit(null);
  }, [doc, setDirectSel, setInstanceEdit, setInstanceSel, setSelection]);

  const expandBrowserAncestorsRef = useRef<(path: string) => void>(() => {});
  const { shown: stepsShown, openPanel: openSteps, display: stepsDisp, connections: stepConnections, onUserCameraInteract: onStepCameraInteract, keyboardActions: stepKeyboardActions, panelProps: stepsPanel } = useAssemblyStepReview({
    doc, docGeneration, viewport, explodeStore, commit, onNotice: setToast,
    assembly: { problems: assembly.problems, tables: assembly.tables, tableFor: assembly.tableFor },
    selection: {
      selectedParts: instanceSel, editor: instanceEdit, editorPending: bearingEditor.pending,
      pickPart: pickInstanceRow, revealPart: path => expandBrowserAncestorsRef.current(path),
    },
    source: { docNow, openIntent, workerSessionNow, workerSession, opening: () => project.opening() },
    available: !bomOpen && !libraryOpen && !paramsOpen && !variantsOpen && !rebuildOpen && !rendering && !drawing && !sketch && !active,
  });
  const contactStop = useContactStopController();
  const selectedTopId = singleTop(instanceSel);
  const instanceGizmoSession = useMemo(() => ({}), [docGeneration, workerSession]);
  const instanceGizmoOpen = openIntent.current;
  const { instDrag, instancePreview: dragPreview, coupledTransforms: coupledInstanceTransforms, gizmo: instGizmo } = useInstanceGizmo({
    doc, selectedId: selectedTopId, bodies, instanceBodies, freedom: assembly.freedom, freedomAxes: assembly.freedomAxes, tableFor: assembly.tableFor,
    enabled: !active && !sketch && !rendering && !drawing && !measure && !assembly.draft && !exploded
      && (!selectedTopId || !stepsDisp?.hidden.has(selectedTopId)),
    documentSession: instanceGizmoSession, open: instanceGizmoOpen,
    sourceCurrent: () => docNow.current === doc && openIntent.current === instanceGizmoOpen
      && workerSessionNow.current === workerSession && !project.opening(),
    commit: commitInstances,
    commitAssembly,
    contactStop,
  });
  const [previewInstances, setPreviewInstances] = useState<readonly PartInstance[] | null>(null);
  const { instancesPlaced, instancePoseMap, cpuInstanceSection, instancesShown } = useScenePoses(doc, sceneInstanceBodies, bodies, jointFk, explode, section, sketch, gpuSection, instDrag, excludedSectionInstances, previewInstances);
  const instancePreview = cpuInstanceSection ? null : dragPreview;
  const stepConnVisuals = useMemo(() => {
    if (!stepsDisp || !stepConnections.length || sketch || section || rendering || drawing) return null;
    return stepConnectionVisuals(stepConnections, doc, bodies, instanceBodies, assembly.tableFor, instancePoseMap);
  }, [stepsDisp, stepConnections, sketch, section, rendering, drawing, doc, bodies, instanceBodies, assembly.tableFor, instancePoseMap]);
  const insertPart = useStudioPartInsertion({
    doc, owner: { docNow, openIntent, workerSessionNow, inPlaceNow }, bodies, instanceBodies, commitInstances, setNotice: setToast,
    clearSelection: () => { setSelection(emptySel); setDirectSel([]); }, fit: () => viewport.current?.fit(),
  });
  const { play, animatedAt, videoBusy, recordVideo, exportRenderVideo, exportImage } = useRenderPlayback({ render, rendering, state: { time, setTime, playing, setPlaying, turnFrom }, viewport, fileName, onNotice: setToast });
  const renderShots = useRenderShots({ docGeneration, rendering, render, viewport, fileName, setFov, onNotice: setToast });
  const { rememberOpener, restoreOpener, holeCloseFocus } = useStudioCommandEntry(openIntent, activeStore.get, restoreEditorFocusAfterClose);

  const cancel = useCallback(() => {
    const running = activeStore.get();
    const command = running?.cmd;
    if (running?.independentExtrude) commandApply.clear();
    restoreOpener(running);
    if (command) setToast(current => (current?.inputPick === command ? null : current));
    discardDirectCandidateRef.current(); discardRouteRef.current(); setActive(null); setPreviewBodies(null); setPreviewInstances(null); setSketch(null);
  }, [activeStore, commandApply, restoreOpener, setActive, setPreviewBodies, setSketch, setToast]);
  const openRoute = () => { cancel(); poleEditor.clear(); routeEditor.open(directSel); };
  useEffect(() => routeEditor.cancelIfChanged(doc), [doc]);
  useEffect(() => () => routeEditor.dispose(), []);

  const bearingRootCurrent = active?.cmd.id !== 'bearing' || active.ctx.bearingAssembly?.root === doc;
  const joinViewAvailable = fresh && !busy && !workerFailure && !project.opening() && marker === null
    && shownDoc === doc && !inPlace && !isolatedInstances && !section && !rendering && !drawing
    && !exploded && !stepsDisp && previewMode === 'none';
  const joinView = useMemo(() => (joinViewAvailable ? {} : null), [joinViewAvailable, doc, evaluated, bodies, workerSession]);
  const joinViewNow = useRef(joinView); joinViewNow.current = joinView;
  const commandPreview = useCommandPreview({
    command: { activeStore, bearingRootCurrent },
    worker: { engine, nextRevision: () => revision.current++, currentBearingDoc: () => bearingEditScope.current.doc, wholeMs: () => lastEvalMs.current },
    result: { setPreviewBodies, setPreviewInstances, setPreviewProjectedCurves, previewFor },
  });
  const { handleDrag, lastTyped } = commandPreview;
  const activeJoinView = active?.independentExtrude ? joinView : undefined;
  const activeJoinSource = active?.independentExtrude ? doc : undefined;
  useEffect(() => commandPreview.watch(), [active?.cmd, engine, bearingRootCurrent, activeStore, activeJoinView, activeJoinSource]);

  const commitApply = useCallback((id: string, next: StudioDoc) => {
    const prevDoc = docNow.current;
    const finalDoc = id === 'move' || id === 'align' || id === 'distribute' || id === 'center-between-faces' || id === 'snap-move'
      ? moveRenderAppearance(doc, next)
      : next;
    const ok = commit(finalDoc);
    if (ok) recordEditDiffRef.current(prevDoc, finalDoc, 'gizmo');
    return ok;
  }, [commit, doc]);
  const { discardFeatureDraft, apply, uploadFont } = useStudioCommandApply({
    command: { activeStore, activeCommand: active?.cmd, commandApply, bearingRootCurrent, commandDoc },
    model: { doc, evaluated, docNow, evaluatedRef, markerNow, acceptanceScope, fresh, busy, massReady, canChangeDocument, commitApply, stageFeatureCandidate },
    view: { commandPreview, bodies, previewBodies, claimBodies, setBodies, setPreviewBodies, setPreviewInstances, setSelection, setDirectSel, setSketch, setToast, holeCloseFocus },
    draft: { fontUpload, hudValues, setRestart },
  });

  const activateDomainPack = useCallback((id: DomainPackId) => {
    setInvokedDomainPacks(prev => (prev.includes(id) ? prev : [...prev, id]));
    setDomainPackOverrides(prev => (prev[id] === false ? { ...prev, [id]: true } : prev));
  }, [setDomainPackOverrides, setInvokedDomainPacks]);

  const toggleDomainPack = useCallback((id: DomainPackId) => {
    const currentlyActive = resolveActiveDomainPacks(docNow.current, {
      hasJointTree: !!jointTree,
      manualOverrides: domainPackOverrides,
      invokedPacks: invokedDomainPacks,
    }).has(id);
    setDomainPackOverrides(prev => ({ ...prev, [id]: !currentlyActive }));
  }, [docNow, domainPackOverrides, invokedDomainPacks, jointTree, setDomainPackOverrides]);

  const activeDomainPacks = useMemo(
    () => resolveActiveDomainPacks(doc, { hasJointTree: !!jointTree, manualOverrides: domainPackOverrides, invokedPacks: invokedDomainPacks }),
    [doc, jointTree, domainPackOverrides, invokedDomainPacks],
  );

  const autoFinishSketchForLaunchRef = useRef<((cmd: Command, initial?: Values) => boolean) | null>(null);
  const [lastModelCommand, setLastModelCommand] = useState<RepeatableModelCommand | null>(null);
  const [lastSketchAction, setLastSketchAction] = useState<RepeatableSketchAction | null>(null);
  const [repeatFeedback, setRepeatFeedback] = useState<RepeatFeedback | null>(null);
  const repeatFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (repeatFeedbackTimerRef.current) clearTimeout(repeatFeedbackTimerRef.current);
  }, []);
  const repeatLastCommandRef = useRef<() => boolean>(() => false);

  const start = useCallback((cmd: Command, initial?: Values): boolean => {
    if (cmd.id === REPEAT_LAST_COMMAND_ID) {
      return repeatLastCommandRef.current();
    }
    const ownerPack = domainPackForCommand(cmd.id);
    if (ownerPack) activateDomainPack(ownerPack);
    if (sketch && cmd.id === 'explode-text') {
      setPalette(false);
      return sketchSession.sketchActions.explodeSketchText();
    }
    if (autoFinishSketchForLaunchRef.current?.(cmd, initial)) return true;
    const launched = launchStudioCommand(cmd, initial, {
      model: {
        doc, evaluated, ctx, selection, bodies, unavailable: modelUnavailable, fresh, busy, nativeVertexReady,
        hasPlacedSelection: instanceSel.length > 0, activeConstructionPlane: editNode, variant: variants.showing,
      },
      owner: {
        begin: () => { const request = ++projectionRequest.current; cancelNativeReview(); return request; },
        canChangeDocument, cutIntent: () => cutSourceIntent.current,
        canUseEarlierCut: () => marker === null && !inPlaceNow.current && fresh && !busy,
        canStartLinkedInset: () => markerNow.current === null && !inPlaceNow.current && fresh && !busy,
      },
      view: {
        closePalette: () => setPalette(false), notice: setToast,
        sharpEdgeAngle,
        closeWorkspaceDrafts: c => {
          discardRouteRef.current(); setRoutePanelOpen(false);
          if (c.action !== 'assembly-cut') setCutDraft(null);
          setPalette(false); setRendering(false); setPlaying(false); setDrawing(false);
        },
        clearInputNotice: c => setToast(current => (current?.inputPick === c ? null : current)),
        onStartSketch: () => {
          setToast(null);
          const sketchCmd = commands.find(command => command.id === 'sketch');
          if (sketchCmd) startRef.current(sketchCmd);
        },
        onOpenLibrary: () => {
          setToast(null);
          setLibraryOpen(true);
        },
        onLoadStarterCatalog: (kind, retryCommand) => {
          const res = loadStarterCatalogKind(docNow.current, kind);
          if ('error' in res) {
            setToast({ title: 'Could not load starter rows', hint: res.error, detail: '' });
            return;
          }
          commit(res.doc);
          setToast({
            title: `Loaded ${STARTER_CATALOG_LABELS[kind]}`,
            hint: `Starter estimates added to Library — click ${retryCommand.label} again (or select its target) to continue.`,
            detail: '',
            inputPick: retryCommand,
          });
        },
        onStartCommandId: commandId => {
          setToast(null);
          const nextCmd = commands.find(command => command.id === commandId);
          if (nextCmd) startRef.current(nextCmd);
        },
      },
      entry: {
        derived: request => ({
          readOwner: () => ({
            doc: docNow.current, evaluated: evaluatedRef.current, selection: footprintState.current.selection,
            open: openIntent.current, worker: workerSessionNow.current, scope: workOwnership.current.scope,
            generation: workOwnership.current.generation, sketchRevision: sketchGeneration.current, commandActive: !!activeStore.get(),
          }),
          projection: { request, currentRequest: () => projectionRequest.current, ready: () => footprintState.current.ready },
          midpoint: { ready: () => footprintState.current.midpointReady, review: midpointSketch.start },
          engine, canChangeDocument, notice: setToast,
          editor: {
            discardFeatureDraft, setSketch, clearPreview: () => setPreviewBodies(null),
            clearHistoryEditor: () => setEditNode(null), frame: (min, max, plane) => viewport.current?.frameSketch(min, max, plane),
          },
        }),
        switchHeldCage: () => {
          const editor = cageEdRef.current;
          if (!editor.session) return false;
          const owner = docNow.current, n = subdNodeOf(ctx);
          if (n === null) return true;
          const target = owner.nodes[n];
          setPalette(false);
          if (editor.session.node === n) editor.begin(n);
          else workspaceModeExit.switchWhenReady(() => {
            if (docNow.current !== owner || docNow.current.nodes[n] !== target) return;
            if (!cageEdRef.current.begin(n, true)) return;
            discardRouteRef.current(); setRoutePanelOpen(false); setCutDraft(null);
            setRendering(false); setPlaying(false); setDrawing(false);
            setSelection(emptySel); setEditNode(null);
          }, { readFeature: () => cageEdRef.current.session, title: 'Discard cage draft and edit another cage?' });
          return true;
        },
        sketch: next => { discardFeatureDraft(); setSketch(next.sketch); setPreviewBodies(null); viewport.current?.frameSketch(...next.bounds, next.sketch.plane); },
        sketch3D: () => { cancel(); skel.begin(null); setSelection(emptySel); setEditNode(null); },
        steps: () => { cancel(); interference.close(); setBomOpen(false); setRebuildOpen(false); setVariantsOpen(false); setLibraryOpen(false); setParamsOpen(false); openSteps(); },
        showHiddenUnderCursor: () => viewActionsRef.current.restoreHiddenUnderCursor(),
        peekHiddenUnderCursor: () => viewActionsRef.current.togglePeekHidden(),
        isolateSelection: () => viewActionsRef.current.toggleIsolateSelection(),
        cut: () => { cancel(); openCut(null); },
        interference: () => {
          const pickedBaseBodies = selectedBodies(selection);
          const hasPlacedInstances = (doc.instances?.length ?? 0) > 0;
          if (hasPlacedInstances && pickedBaseBodies.length < 2 && (bodies.length < 2 || workspace === 'Assemble')) {
            interference.close();
            setBomOpen(false);
            setRebuildOpen(false);
            setVariantsOpen(false);
            setLibraryOpen(false);
            if (stepsShown) stepsPanel.onClose();
            if (instanceSel.length > 0) setInstanceSel([]);
            setEditNode(null);
            choosePreview('clearance');
            return;
          }
          checkInterference();
        },
        cage: n => { if (cageEdRef.current.begin(n)) { setSelection(emptySel); setEditNode(null); } },
        measureReady: () => measureNativeReady.current,
        measure: targets => { setMeasure(targets); setSelection(emptySel); setEditNode(null); },
        immediate: candidate => {
          const open = openIntent.current, ownerDoc = docNow.current;
          const prevNodes = new Set(ownerDoc.nodes);
          const newBaseIdx = candidate.nodes.findIndex(n => n.kind === 'base-feature' && !prevNodes.has(n));
          engine.evaluate(candidate, revision.current++).then(result => {
            if (!result || openIntent.current !== open || docNow.current !== ownerDoc) return;
            if (result.ok) {
              if (!commit(candidate)) return;
              if (newBaseIdx >= 0) {
                const bodyIdx = result.bodies.findIndex(b => b.ref?.node === newBaseIdx);
                setSelection(bodyIdx >= 0 ? { faces: [], edges: [], bodies: [bodyIdx] } : emptySel);
                setEditNode(null);
              }
            } else setToast(result.error);
          });
        },
        feature: ({ command, cutSource }) => ({
          launch: { command, ctx, doc, shownDoc, selection, cutSource, hasDirectSelection: directSel.length > 0, nativePlaneReady: footprintState.current.midpointReady || footprintState.current.insetReady, snapStep },
          evaluated, viewport, rememberOpener,
          prepareFillet: () => { commandPreview.retire(); commandApply.clearApply(); },
          join: {
            available: marker === null && shownDoc === doc, readScope: () => joinViewNow.current,
            captureOwner: () => {
              const open = openIntent.current;
              return () => openIntent.current === open && !project.opening() && ownsEvaluatedSource()
                && shownDocNow.current === doc && bodiesRef.current === bodies;
            },
          },
        }),
        select: (nextSelection, nextInstances) => { setSelection(nextSelection); if (nextInstances !== undefined) setInstanceSel(nextInstances); },
        activate: setActive,
      },
    });
    if (launched && isTrackableModelCommandId(cmd.id)) {
      setLastModelCommand({
        kind: 'command',
        commandId: cmd.id,
        label: cmd.label,
        icon: commandIconName(cmd.id, cmd.icon),
      });
    }
    return launched;
  }, [activateDomainPack, ctx, doc, selection, instanceSel, bodies, engine, commit, evaluated, shownDoc, variants.showing, setSketch, acceptanceScope, openCut, commandApply, commandPreview.retire, discardFeatureDraft, fresh, busy, modelUnavailable, nativeVertexReady, checkInterference, midpointSketch.start, cancelNativeReview, snapStep, sharpEdgeAngle, directSel, marker, ownsEvaluatedSource, project.opening, openSteps, rememberOpener]);

  const sheetRuleSource = {
    doc, evaluated, bodies, open: openIntent.current, worker: workerSession,
    generation: workOwnership.current.generation,
    available: fresh && !busy && marker === null && !variants.showing && !inPlace && !project.opening()
      && !rendering && !drawing && !sketch && !previewBodies && !active && !assembly.draft,
  };
  const readFeatureTransitionDraft = () => assembly.currentDraft() ?? commandDraft() ?? nodeEditorDraft.current;
  const { openHistoryFeature, openHistoryFeatureAt } = createHistoryFeatureNavigation({
    doc, editNode, hasEditorDraft: () => !!nodeEditorDraft.current, readFeatureTransitionDraft,
    switchWhenReady: workspaceModeExit.switchWhenReady,
    changes: {
      prepare: (index, node) => {
        projectionRequest.current++; cancelNativeReview();
        setInstanceSel([]); setDirectSel([]); assembly.cancel();
        if (workspace !== 'Design') {
          setWorkspace('Design');
          setPreviewMode(current => resolvePreviewModeForWorkspace(current, 'Design', manufactureTab));
        }
        cutSourceIntent.current = node.kind === 'difference' ? { doc, selection, index } : null;
      },
      openCommand: command => { setMarker(null); setEditNode(null); setActive(null); setPreviewBodies(null); setRestart(command); },
      openFromHistory, setEditNode,
    },
  });
  const vertexExtrude = useVertexExtrudeEntry({ doc, bodies, vertex: solidVertex, editNode, open: openHistoryFeatureAt,
    canOpen: () => ownsEvaluatedSource() && !project.opening() && editNodeNow.current === null });
  const matchBoxDimensions = useBoxDimensionEntry({ doc, bodies, start,
    picks: editNode === null && !sketch && !measure && !variants.showing && !assembly.draft ? solidVertexPair : undefined,
    canOpen: () => ownsEvaluatedSource() && !project.opening() && editNodeNow.current === null && !activeStore.get() });
  useEffect(() => { if (restart && !active) { setRestart(null); start(commands.find(c => c.id === restart.id) ?? restart); } }, [restart, active, start, setRestart]);

  const { dragCmd, toolDragStart, toolDragEnd, onSpot } = useStudioShapePlacement(ctx, setActive, setPreviewBodies);
  const editInstanceRow = useCallback((id: string, index: number) => {
    setBomOpen(false); setLibraryOpen(false); setParamsOpen(false); setSelection(emptySel); setDirectSel([]); setEditNode(null); setInstanceSel([id]); setInstanceEdit({ owner: id, index });
  }, [setBomOpen, setDirectSel, setEditNode, setInstanceEdit, setInstanceSel, setLibraryOpen, setParamsOpen, setSelection]);

  const wheelZoom = useWheelZoomPreference();
  const modelWheelZoom = modelWheelZoomAvailable(rendering, !!printing, printEnabled, camEnabled) ? wheelZoom : undefined;
  const navigationPreferences = useNavigationPreferences();
  const mouseGesturePreferences = useMouseGesturePreferences();
  const repeatShortcutPref = useRepeatShortcutPreference();
  const [navPrefsOpen, setNavPrefsOpen] = useState(false);
  const [navPrefsTab, setNavPrefsTab] = useState<PreferencesDialogTab>('navigation');
  const openPreferencesDialog = useCallback((tab: PreferencesDialogTab = 'navigation') => {
    setNavPrefsTab(tab);
    setNavPrefsOpen(true);
  }, []);
  const [spacePanActive, setSpacePanActive] = useState(false);
  const spaceHeldRef = useRef(false);
  const spaceUsedRef = useRef(false);
  const spaceDownAtRef = useRef(0);
  useEffect(() => {
    if (!navigationPreferences.preferences.spaceToPan || navPrefsOpen) {
      spaceHeldRef.current = false;
      spaceUsedRef.current = false;
      setSpacePanActive(false);
    }
  }, [navigationPreferences.preferences.spaceToPan, navPrefsOpen]);
  const quickMeasurement = useQuickMeasurementPreference();
  const sketchSession = useStudioSketchSession({
    doc, docNow, evaluated, fresh, busy, bodies, selection, marker,
    sketch, setSketch, sketchGeneration, acceptanceScope, constraintInspection, referenceProblems,
    engine, nextRevision: () => revision.current++, viewport,
    canChangeDocument, commit, commitDirect, setSelection, setEditNode, setActive, setPreviewBodies, setToast,
  });

  const selectSketchTool = useCallback((tool: SketchTool) => {
    setSketch(s => (s ? switchTool(s, tool) : s));
    if (isTrackableSketchTool(tool)) {
      const meta = TOOLS.find(item => item.tool === tool);
      if (meta) {
        setLastSketchAction({
          kind: 'sketch-tool',
          tool,
          label: meta.label,
          icon: meta.icon,
        });
      }
    }
  }, [setSketch]);

  const toggleSketchConstruction = useCallback(() => {
    setSketch(s => (s ? { ...s, construct: !s.construct } : s));
    setLastSketchAction({
      kind: 'sketch-construct',
      label: 'Construction',
      icon: 'cad-sk-construction',
    });
  }, [setSketch]);

  const findStudioCommandById = useCallback((id: string): Command | undefined => (
    commands.find(candidate => candidate.id === id)
    ?? PALETTE_EXTRA.find(candidate => candidate.id === id)
  ), []);

  const showRepeatFeedback = useCallback((label: string, empty = false) => {
    if (repeatFeedbackTimerRef.current) clearTimeout(repeatFeedbackTimerRef.current);
    setRepeatFeedback({ id: Date.now(), label, shortcut: repeatShortcutPref.shortcut, empty });
    repeatFeedbackTimerRef.current = setTimeout(() => {
      setRepeatFeedback(null);
      repeatFeedbackTimerRef.current = null;
    }, 1800);
  }, [repeatShortcutPref.shortcut]);

  const repeatLastCommand = useCallback((): boolean => {
    if (sketch) {
      if (!lastSketchAction) {
        showRepeatFeedback('No previous sketch command', true);
        return false;
      }
      if (lastSketchAction.kind === 'sketch-tool') {
        selectSketchTool(lastSketchAction.tool);
        showRepeatFeedback(lastSketchAction.label);
        return true;
      }
      toggleSketchConstruction();
      showRepeatFeedback(lastSketchAction.label);
      return true;
    }
    if (!lastModelCommand) {
      showRepeatFeedback('No previous command', true);
      return false;
    }
    const cmd = findStudioCommandById(lastModelCommand.commandId);
    if (!cmd) {
      showRepeatFeedback('Command unavailable', true);
      return false;
    }
    const launched = start(cmd);
    if (launched) showRepeatFeedback(cmd.label);
    return launched;
  }, [sketch, lastSketchAction, lastModelCommand, selectSketchTool, toggleSketchConstruction, findStudioCommandById, start, showRepeatFeedback]);
  repeatLastCommandRef.current = repeatLastCommand;

  const lastRepeatableTarget: RepeatableTarget | null = sketch ? lastSketchAction : lastModelCommand;

  const invokeGestureCommand = useCallback((actionId: GestureActionId) => {
    switch (actionId) {
      case 'repeat-last-command':
        repeatLastCommand();
        return;
      case 'view-fit':
        viewport.current?.fit();
        return;
      case 'view-iso':
        viewport.current?.setView('iso');
        return;
      case 'view-top':
        viewport.current?.setView('top');
        return;
      case 'view-front':
        viewport.current?.setView('front');
        return;
      case 'view-right':
        viewport.current?.setView('right');
        return;
      case 'sketch-fit':
        sketchSession.sketchActions.fitActiveSketch();
        return;
      case 'sketch-finish':
        sketchSession.finishSketch();
        return;
      case 'sketch-construction':
        toggleSketchConstruction();
        return;
      case 'sketch-line':
        selectSketchTool('polygon');
        return;
      case 'sketch-rectangle':
        selectSketchTool('rectangle');
        return;
      case 'sketch-circle':
        selectSketchTool('circle');
        return;
      case 'sketch-arc':
        selectSketchTool('arc');
        return;
      case 'sketch-carc':
        selectSketchTool('carc');
        return;
      case 'sketch-slot':
        selectSketchTool('slot');
        return;
      case 'sketch-ellipse':
        selectSketchTool('ellipse');
        return;
      case 'sketch-spline':
        selectSketchTool('spline');
        return;
      case 'sketch-bezier':
        selectSketchTool('bezier');
        return;
      case 'sketch-dimension':
        selectSketchTool('dimension');
        return;
      case 'sketch-trim':
        selectSketchTool('trim');
        return;
      case 'sketch-extend':
        selectSketchTool('extend');
        return;
      case 'sketch-split':
        selectSketchTool('split');
        return;
      case 'sketch-select':
        selectSketchTool('select');
        return;
      default: {
        const cmd = findStudioCommandById(actionId);
        if (cmd) start(cmd);
      }
    }
  }, [repeatLastCommand, viewport, sketchSession, toggleSketchConstruction, selectSketchTool, findStudioCommandById, start]);

  const gestureSlotAvailability = useCallback((actionId: GestureActionId): { ok: boolean; reason?: string } => {
    if (actionId === 'repeat-last-command') {
      return lastRepeatableTarget ? { ok: true } : { ok: false, reason: 'No previous command' };
    }
    if (
      actionId.startsWith('view-')
      || actionId.startsWith('sketch-')
    ) {
      return { ok: true };
    }
    if (sketch && actionId === 'extrude') return { ok: true };
    const cmd = findStudioCommandById(actionId);
    if (!cmd) return { ok: true };
    if (modelUnavailable) return { ok: false, reason: 'Model unavailable' };
    const family = filletType(cmd.id);
    return family ? filletLaunchAvailability(ctx, family) : studioCommandAvailability(cmd, ctx);
  }, [lastRepeatableTarget, findStudioCommandById, modelUnavailable, ctx, sketch]);

  const referenceCanvases = useReferenceCanvases({
    doc,
    docNow,
    bodies,
    selection,
    sketch,
    setSketch,
    recordSketchDraft: sketchSession.recordSketchDraft,
    openExistingSketch: sketchSession.sketchActions.editSketch,
    canChangeDocument,
    commit,
    setSelection,
    setEditNode,
    setToast,
    dismissQuickstart: () => setQuickstartDismissed(true),
  });

  const viewBodiesRef = useRef<BodyResult[]>(null!);
  const sectionPickRef = useRef<SectionPick>(() => ({ face: null, edge: null, cap: false }));
  const sectionVertexActions = useRef<Pick<ReturnType<typeof useStudioSectionVertex>, 'pick' | 'escape'>>({ pick: () => false, escape: () => false });
  const { pickCommandReferenceFace, pickTransformFace, pickRevolveAxis, retargetActiveSweep } = createCommandReferencePicking({
    model: { doc, commandDoc, isCurrent: () => docNow.current === doc && evaluatedRef.current === evaluated, ownsEvaluatedSource },
    command: { activeStore, scope: commandPickScope, previewFor, retire: commandPreview.retire, clearQueuedApply: commandApply.clear },
    selection: { setSelection, setDirectSel }, onNotice: setToast,
  });
  const { readAlignHistoryTargets, replaceRevolveAxis, startRevolveAxisReplacement, editPivotFace } = useHistoryReferenceActions({
    model: { doc, commandDoc, editNode, marker, fresh, busy, bodies, ctx },
    owner: { scope: bearingEditScope, openIntent, markerNow, shownVariant, ownsEvaluatedSource, canChangeDocument, hasDraft: () => !!activeStore.get() || !!nodeEditorDraft.current },
    worker: { engine, revision },
    command: { discardDraft: discardFeatureDraft, closeEditor: () => setEditNode(null), activate: setActive },
    notice: setToast,
  });
  const { historyEndpointLocations, filletEndpointLocations, publishFilletStations } = useFilletEndpointDisplay({
    model: { doc, evaluated, commandDoc, editNode, workerSession, marker, variantShown: variants.showing, fresh, busy, instanceSel, inPlace, active },
    owner: { docNow, evaluatedRef, workerSessionNow, markerNow, shownVariant, ownsEvaluatedSource },
    worker: { engine, nextRevision: () => revision.current++ },
  });
  const sectionBoxRef = useRef<{ min: Vec3; max: Vec3 }>(null!);
  const { changeFillet, pickFillet, removeFilletEdge, locateFilletEdge } = createStudioFilletPicking({
    doc, evaluated, context: ctx, sourceIsCurrent: () => docNow.current === doc && evaluatedRef.current === evaluated,
    ownsEvaluatedSource, shownBodies: () => viewBodiesRef.current, current: activeStore.get,
    retire: commandPreview.retire, clearApply: commandApply.clearApply, set: setActive,
    select: setSelection, notice: setToast, setRequest: setFilletPickedEdgeRequest,
  });
  const { finishEdgeEditor, shellFaceEditor, edgeReplacement, shellFaceReplacement } = useStudioHeldReferences({
    model: { doc, index: editNode, problems: refProblems, bodies },
    owner: {
      open: openIntent, problemsByDoc: referenceProblems,
      enabled: fresh && !busy && marker === null && !shownVariant.current && !inPlace && !active && !section &&
        !sketch && !rendering && !drawing && !measure && !directSel.length && !instanceSel.length &&
        !previewBodies && !assembly.draft && !cageEd.session && !skel.session,
      shellEnabled: !workerFailure && !bodyDrag && !instDrag && !exploded && !routePanelOpen &&
        !routePreviewBodies && !parameterEdit && previewMode === 'none',
      current: () => ownsEvaluatedSource() && shownDocNow.current === doc && editNodeNow.current === editNode && bodiesRef.current === bodies,
      shellCurrent: () => !shownVariant.current && !inPlaceNow.current && !activeStore.get() && !sectionRef.current
        && !nodeEditorDraft.current && !parameterEditNow.current && !project.opening(),
    },
    worker: { engine, nextRevision: () => revision.current++ },
    changes: { commit: next => commit(next, false, false, true), notice: setToast, retireNotice: clearOwnedNotice },
  });
  const replacementEndpointLocations = finishEdgeEditor.current?.endpoints;
  const displayedFilletEndpoints = replacementEndpointLocations ?? filletEndpointLocations;
  const measureInstances = useRef<ReadonlyMap<string, PlacedMeasureSource>>(new Map());
  const placedMeasureContext = !rendering && !drawing && !sketch && !assembly.draft && !active && !routePanelOpen
    && marker === null && !inPlace && !cageEd.session && !skel.session && previewMode === 'none';
  const placedMeasureContextReady = () => placedMeasureContext && docNow.current === doc
    && workerSessionNow.current === workerSession && explodeStore.get() === 0 && !sectionRef.current
    && !activeStore.get() && !halvesShownRef.current;
  const [selectOther, setSelectOther] = useState<SelectOtherMenuState | null>(null);
  const [selectOtherHover, setSelectOtherHover] = useState<SelectOtherCandidate | null>(null);
  useEffect(() => { setSelectOther(null); setSelectOtherHover(null); }, [doc, marker]);
  const openSelectOther = useCallback((at: { x: number; y: number }, candidates: SelectOtherCandidate[], additive = false) => {
    setMenu(null);
    setSelectOtherHover(null);
    setSelectOther({ at, candidates, additive });
  }, [setMenu]);

  const startInPlaceRef = useRef<(owner: string) => void>(() => undefined);
  const startInPlace = useCallback((owner: string) => startInPlaceRef.current(owner), []);
  const dockDockedRef = useRef(true);
  const doubleClickFaceEdit = (face: { body: number; face: number }) => {
    if (variants.showing || inPlace) return;
    const resolved = resolveFaceSourceFeature(face, bodies, doc, marker ?? undefined);
    if (!resolved) return;
    openHistoryFeatureAt(resolved.nodeIndex);
    if (!dockDockedRef.current) layout.setDockSheet(true);
  };
  const { onPick, picking } = useViewportPicking({
    meshCirclePick, doc, modelUnavailable, nativeVertexReady, nativePlanePickState: footprintState, sectionPickRef, sectionVertexPick: sectionVertexActions, activeStore, setActive, onFilletPick: pickFillet, onReferenceFacePick: pickCommandReferenceFace, onRevolveAxisPick: pickRevolveAxis, onTransformFacePick: pickTransformFace,
    onDoubleClickInstance: (id, bodyIndex) => {
      if (rendering && bodyIndex !== undefined) {
        setInstanceSel([`${id}#${bodyIndex}`]);
        setSelection(emptySel);
        setDirectSel([]);
        return;
      }
      startInPlace(id);
    },
    onDoubleClickFaceEdit: doubleClickFaceEdit, retargetSweep: retargetActiveSweep, measure, assembly, sectionRef, sectionFacePickRef, viewBodiesRef,
    sectionBoxRef, setSection, setSectionFacePick, setToast, activeRef, halvesShownRef, setPick, setInstanceSel, setSelection, directSel, setDirectSel, setMeasure, measureNativeReady, measureInstances, placedMeasureContextReady, pickFilterRef,
    scene: { active, section, sketch: !!sketch, rendering, bodies, commandDoc, selection, instanceSelection: instanceSel, setMenu, openSelectOther },
  });
  const finishEdgePick = finishEdgeEditor.current ? finishEdgeEditor.pick : undefined;
  const pickProfile = picking.onPickProfile;
  const { freeSketches, innerSteps, profiles } = useStudioProfilePresentation(doc.nodes, evaluated, shownDoc.parameters, selection, sketch);
  const skeletonItems = useMemo(() => listSkeletonItems(evaluated, hiddenSkeletonKeySet), [evaluated, hiddenSkeletonKeySet]);
  const skeletonBounds = useMemo(() => skeletonBoundsOf(evaluated, { hiddenKeys: hiddenSkeletonKeySet }), [evaluated, hiddenSkeletonKeySet]);
  const evaluatedSkeletonSel = useMemo(
    () => skeletonSel.filter(i => { const n = evaluated.nodes[i]; return n?.kind === 'skeleton' && !n.suppressed; }),
    [skeletonSel, evaluated.nodes],
  );
  const pickSkeleton = useCallback((index: number, additive: boolean) => {
    setDirectSel([]);
    setInstanceSel([]);
    setSelection(emptySel);
    setSkeletonSel(prev => additive
      ? (prev.includes(index) ? prev.filter(i => i !== index) : [...prev, index])
      : [index]);
  }, [setDirectSel, setInstanceSel, setSelection, setSkeletonSel]);
  const toggleSkeletonHidden = useCallback((key: string) => {
    setHiddenSkeletonKeys(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);
  }, [setHiddenSkeletonKeys]);
  const hasOtherSelection = selection.bodies.length > 0
    || selection.faces.length > 0
    || selection.edges.length > 0
    || (selection.sketches?.length ?? 0) > 0
    || (selection.vertices?.length ?? 0) > 0
    || instanceSel.length > 0
    || directSel.length > 0;
  useEffect(() => {
    if (hasOtherSelection && skeletonSel.length > 0) setSkeletonSel([]);
  }, [hasOtherSelection, skeletonSel.length, setSkeletonSel]);

  const { slow, invalidateDocumentWork, retryWorker, stopImport, stopDocumentWork } = useStudioWorkerRecovery({
    busy, setBusy, work: { ownership: workOwnership, undoFor, completion: workCompletion, evidence: evaluationEvidence },
    parameters: { request: parameterRequest, edit: parameterEditNow, setEdit: setParameterEdit },
    worker: { engine, session: workerSessionNow, setSession: setWorkerSession, failureHandler: workerFailureHandler, setFailure: setWorkerFailure, setImportRecovery: setImportWorkerRecovery },
    view: { setCandidateReview, routeHandoff: routeAcceptedHandoff, claimBodies, setBodiesFor, discardRoute: discardRouteRef, clearInstances: () => setInstanceBodies(new Map()), setPreviewBodies },
    beginOpenIntent, cancelStepExport: cancelStepExportRef, setNotice: setToast,
    evalAbort: evalAbortRef, clearProgress: clearEvalProgress,
  });
  const activeNotice = noticeExpired ? null : notice;
  const toast = workerFailure ? { ...workerFailure, action: { label: 'Retry engine', run: retryWorker } } : activeNotice;

  const clearHistoryBoundaryDraft = useCallback(() => {
    setCheckpointReview(null); clearBodyClipboard(); clearDocumentOpenNotice(); resetDocumentDraft();
  }, [clearBodyClipboard, clearDocumentOpenNotice, resetDocumentDraft, setCheckpointReview]);
  const resetHistoryBoundaryView = useCallback(() => {
    cancelStlExportRef.current(); resetDocumentSection(); clearPinnedFaces();
  }, [clearPinnedFaces, resetDocumentSection]);
  const restoreHistoryIdentity = useCallback((identity: NonNullable<WorkHistory<StudioDoc>['documentIdentity']>) => {
    setCompareBase(null); setDocGeneration(generation => generation + 1); setFileName(identity.fileName); setDirty(identity.dirty);
  }, [setCompareBase, setDirty, setDocGeneration, setFileName]);
  const { doUndo, doRedo, cancelWork } = useDocumentHistoryActions({
    history: { undo, redo, setUndo, setRedo },
    document: { doc, current: docNow, marker, currentMarker: markerNow, setDoc: setDocState, setMarker, setSelection },
    boundary: { clearDraft: clearHistoryBoundaryDraft, resetView: resetHistoryBoundaryView, identity: currentDocumentIdentity,
      captureBinding: project.documentBinding, restoreBinding: project.restoreDocument, restoreIdentity: restoreHistoryIdentity },
    stop: { evaluated: evaluatedRef, take: stopDocumentWork, markDirty: () => setDirty(true), notice: setToast },
    invalidateWork: invalidateDocumentWork, cancelReview: cancelNativeReview, cancel,
    onReplayNotice: notice => setToast(prev => (prev?.documentOpen ? prev : notice)),
  });
  const undoNow = useRef(doUndo); undoNow.current = doUndo;

  const featureHistory = useFeatureHistory({
    model: { doc, marker, bodies, selection }, worker: { engine, nextRevision: () => revision.current++ },
    suppression: {
      commit: next => commit(next, false),
      evaluate: next => {
        const candidate = inPlace ? resolveShopRows(next, inPlace.assembly).doc : next;
        return engine.part(prefixDoc(candidate, candidate.nodes.length), revision.current++, 'read');
      },
    },
    changes: {
      canChangeDocument, commit, setSelection, setEditNode, captureOwner: () => {
        const open = openIntent.current;
        return () => openIntent.current === open && ownsEvaluatedSource() && shownDocNow.current === shownDoc;
      },
    },
    onNotice: (message, options) => setToast(options?.acceptedDocument ? { ...message, documentSource: { doc: docNow.current } } : message),
  });
  const { deleteNode, separate, reorder, toggleSuppress, removeHistory, cascade, setCascade, deleteCascade, deleteSelection } = featureHistory;
  const sketchSection = sectionSketchAction({
    section: { current: sectionRef, live: sectionLive, value: section, exact: sectionExact, exactShown: sectionExactShown, hasExclusions: !!excludedSectionInstances.length },
    model: { doc, evaluated, bodies, ready: fresh && !busy, ownsEvaluation: ownsEvaluatedSource, canChangeDocument },
    opening: { intent: openIntent, pending: () => project.opening() },
    view: { viewport, setNotice: setToast, setSection, clearSelection: () => setSelection(emptySel), setSketch },
  });
  const replaceDoc = createDocumentReplacement({
    intent: replacement, currentScope: () => workOwnership.current.scope, documentIdentity: currentDocumentIdentity, project,
    invalidateDocumentWork, commit: next => commit(next, false, true),
    cancelStepExport: () => cancelStepExportRef.current(),
    clearAcceptedDrafts: () => { cancelStlExportRef.current(); resetDocumentSection(); clearBodyClipboard(); clearDocumentOpenNotice(); resetDocumentDraft(); },
    clearCheckpointReview: () => setCheckpointReview(null), clearCompareBase: () => setCompareBase(null), setFileName,
    resetAcceptedView: () => {
      setInstanceBodies(new Map());
      cancel(); setCutDraft(null); setToast(null); setDocGeneration(g => g + 1); setSelection(emptySel); setPick(null); setInstanceSel([]);
      setIsolatedInstances(undefined); setIsolatedBodyKeys(undefined); setHiddenSkeletonKeys([]); setPeekHiddenActive(false); setDirectSel([]); setSkeletonSel([]); setMeasure(null); clearPinnedFaces(); setEditNode(null);
    },
    onNotice: setToast,
  });
  const { sessionBlocked, startInPlace: startInPlaceNow, finishInPlaceSession, cancelInPlaceSession } = editInPlaceActions({
    model: { doc, bodies, instanceBodies, instanceSources: shownDoc === doc ? instanceSources : undefined, fresh },
    document: { read: () => docNow.current, beginOpen: beginOpenIntent, replace: next => replaceDoc(next, 'in-place') },
    session: { current: inPlace, read: () => inPlaceNow.current, set: setInPlace, askDiscard, setAskDiscard },
    history: { current: { undo, redo, marker, dirty }, setStacks: stacks => { setUndo(stacks.undo); setRedo(stacks.redo); }, setStatus: (m, d) => { setMarker(m); setDirty(d); } },
    work: {
      busy,
      toolOpen: () => !!active || !!sketch || rendering || drawing || !!measure || !!assembly.draft || !!cageEd.session || !!skel.session || !!parameterEdit || !!shownVariant.current || !!ghost,
      elsewhere: () => ({ chat: chatRunning, importing: stage !== null || !!meshAsk || !!repairAsk, projectOpening: project.opening() }),
    },
    ui: {
      notice: setToast, entered: () => { setCompareBase(null); setVersionsOpen(false); setTimeout(() => viewport.current?.fit(), 300); },
      returned: owner => setInstanceSel([owner]), workspaceExit: workspaceModeExit,
    },
  });
  startInPlaceRef.current = startInPlaceNow;
  const { flatPatternOpen, setFlatView, loadBendTable, dialog: flatPattern } = useStudioSheetPatterns({
    source: sheetRuleSource,
    readCurrent: source => ({
      ...source, doc: docNow.current, evaluated: evaluatedRef.current, bodies: bodiesRef.current,
      open: openIntent.current, worker: workerSessionNow.current, generation: workOwnership.current.generation,
      available: source.available && !project.opening() && markerNow.current === null && !shownVariant.current && !inPlaceNow.current && !activeStore.get(),
    }),
    fileName, engine, nextRevision: () => revision.current++, canChangeDocument, ownsEvaluatedSource, isOpenCurrent,
    openHistory: (index, owns, onOpen) => openHistoryFeatureAt(index, undefined, owns, onOpen),
    commit, onNotice: setToast,
  });

  const { open, save, makeVersion, saveShared, exportTaskRun, startTaskRun, stopTaskRun, refreshTaskRun, rebuildTaskRun, observeTaskRunStatus, openTaskRunCheckpoint, openTaskRunBaseline, readTaskRunApproval, checkWorkingApproval, prepareWorkingRepair, prepareTaskReplacement, reviewTaskRun, decideTaskRunCandidate, cancelLocalCandidateReview, meshImport, editRepair, dxfAsk, setDxfAsk, confirmDxfImport } = useStudioDocumentFiles({
    document: { doc, docNow, fileName, fileNameNow, recoveryDoc: recovery?.doc ?? null, project },
    ownership: {
      saveAcceptanceScope, saveDocumentToken, beginOpenIntent, currentOpenScope, isOpenCurrent, sessionBlocked,
      canOpenImport: () => openAccepted(inPlaceNow.current),
      requestNativeOpen: (accept, focus) => requestNativeOpen.current(accept, focus),
      canReviewLocalCandidate: occurrence => localCandidateView.current(occurrence),
    },
    worker: { engine, workerSessionNow, nextRevision: () => revision.current++, stopImport },
    changes: {
      replaceDoc, setDocState, setFileName, setDirty,
      onTaskRunReopened: run => { setReopenedTaskRun(run); setChat(true); },
      onTaskRunDecided: setDecidedTaskRun,
      onCheckpointOpened: review => { setCheckpointReview(review); setVersionsOpen(true); setLeftPanelTab('versions'); setBrowserOpen(true); if (review.localRun) layout.setDockSheet(true); },
      onCandidateOpened: review => { setCandidateReview({ review, shown: !!review.localRun }); setVersionsOpen(true); setLeftPanelTab('versions'); setBrowserOpen(true); if (review.localRun) layout.setDockSheet(true); },
      onLocalCandidateReviewIntent: () => setCandidateReview(value => (value?.review.localRun ? null : value)),
      onTaskRunStatus: status => setCandidateReview(value => {
        return [value?.review.localRun, value?.review.companion?.localRun].some(local =>
          local && retiresTaskRunReview(status, local.request, local.revision)) ? null : value;
      }),
      rememberRefProblems: (source, problems) => { referenceProblems.current.set(source, problems); clearReferenceChoices(); },
      commit, commitDirect,
    },
    validateSave: () => {
      if (fresh && !busy && markerNow.current === null && shownDocNow.current === doc) return;
      return engine.part(prefixDoc(doc, doc.nodes.length), revision.current++, 'read');
    },
    getCachedBodies: () => (fresh && !busy && markerNow.current === null && shownDocNow.current === doc ? bodiesRef.current : undefined),
    beginPlacedOpen,
    fit: () => { if (inspectionCameraClaimedGen.current !== docGenerationNow.current) viewport.current?.fit(); },
    getUnappliedSaveHint: () => (cageEdRef.current?.session ? 'The cage draft is not included. Use Done, then save to include it.' : null),
    onUnconfirmedSave: () => {
      if (!dirtyNow.current || inPlaceNow.current || embedConfig.embed || project.view.part) return;
      const targetDoc = docNow.current;
      persistLocalRecovery(fileNameNow.current, targetDoc, () => docNow.current === targetDoc && dirtyNow.current && !inPlaceNow.current);
    },
    onNotice: setToast,
  });
  const { meshAsk, setMeshAsk, stage, stageProgress, repairAsk, setRepairAsk, stopStage } = meshImport;

  useEffect(() => {
    if (repairAsk) return;
    const t = setTimeout(() => {
      const s = evictBlobs([doc, ...undo.map(u => u.doc), ...redo.map(r => r.doc), ...(evaluatedRef.current ? [evaluatedRef.current] : []), ...(inPlace ? [inPlace.assembly, ...inPlace.saved.undo.map(u => u.doc), ...inPlace.saved.redo.map(r => r.doc)] : [])]);
      if (s && import.meta.env.DEV) (window as unknown as { __studioBlobs: unknown }).__studioBlobs = { ...blobStats, kept: s.kept, graced: s.graced.length };
    }, 2000);
    return () => clearTimeout(t);
  }, [doc, undo, redo, repairAsk, inPlace]);

  const { refLocal, refErrors, refPending, keepoutBodies, keepoutVerdicts, spec, specRunning, specStale } = useModelChecks({
    model: { doc, evaluated, bodies, fresh, busy, active, sketch, previewBodies },
    worker: { engine, nextRevision: () => revision.current++ }, onNotice: setToast,
  });
  const proposals = useProposalPreview({
    model: { doc, bodies, instances: instanceBodies, marker, active: !!active, sketch: !!sketch },
    worker: { engine, lanes, session: workerSession, currentSession: () => workerSessionNow.current, nextRevision: () => revision.current++ },
    changes: { commit: next => commit(next, false, false, true), currentDoc: () => docNow.current, undo, setPreviewBodies },
    chatRowFiles, displayDirect: D?.directDisplay, onNotice: setToast,
  });
  const { ghost, proposalOverlay, proposalBusy, isStale, partEval, acceptIt, rejectIt } = proposals;
  const heldDraftPreviewClear = heldDraftFacePreviewClear({ proposal: ghost, proposalBusy, comparison: workingComparison, comparisonOverlay: compareOverlay, candidateShown: candidateReview?.shown });
  const heldDraftOpen = openIntent.current;
  const heldDraftWork = { scope: workOwnership.current.scope, generation: workOwnership.current.generation };
  const heldDraftFace = useHeldDraftFace({
    doc, evaluated, index: editNode, problems: refProblems, bodies, worker: workerSession, open: heldDraftOpen, work: heldDraftWork,
    enabled: doc.nodes[editNode ?? -1]?.kind === 'draft' && fresh && !busy && !workerFailure && marker === null
      && !shownVariant.current && !inPlace && !active && !section && !sketch && !rendering && !drawing && !measure
      && !directSel.length && !instanceSel.length && !previewBodies && !assembly.draft && !cageEd.session && !skel.session
      && heldDraftPreviewClear && !routePanelOpen && !routePreviewBodies && !bodyDrag && !instDrag && !exploded
      && !parameterEdit && previewMode === 'none',
    ownsSource: () => heldDraftPreviewClear && heldDraftFaceWorkCurrent(heldDraftWork, workOwnership.current) && heldDraftOpen === openIntent.current && ownsEvaluatedSource() && shownDocNow.current === doc
      && editNodeNow.current === editNode && bodiesRef.current === bodies && referenceProblems.current.get(doc) === refProblems
      && !shownVariant.current && !inPlaceNow.current && !activeStore.get() && !sectionRef.current
      && !nodeEditorDraft.current && !parameterEditNow.current && !project.opening()
      && !workEditRefusal(workOwnership.current, heldDraftWork.scope),
    revision: () => revision.current++,
    evaluate: (next, rev) => engine.part(next, rev, 'refs'),
    accept: (next, problem) => {
      if (!commit(next, false, false, true)) return false;
      referenceProblems.current.set(next, refProblems.filter(value => value !== problem));
      return true;
    },
  });
  const proposalReviewRecovery = proposals.reviewBlocked
    ? active ? `Apply or cancel ${active.cmd.label} to review the proposal.`
      : sketch ? 'Finish or cancel the sketch to review the proposal.'
        : 'Move the rollback bar to the end to review the proposal.'
    : undefined;
  routeContext.current = { blocked: busy || !fresh || !!parameterEdit || marker !== null || !!shownVariant.current || !!active || !!sketch || rendering || drawing || !!measure || !!assembly.draft || !!cageEd.session || !!skel.session || !!ghost };
  const footprintReady = nativeVertexReady && !routeContext.current.blocked && !routePanelOpen && !bodyDrag;
  useEffect(() => routeEditor.discardBlocked(), [busy, fresh, parameterEdit, marker, active, sketch, rendering, drawing, measure, assembly.draft, cageEd.session, skel.session, ghost, doc]);

  const { setRequirement, answerQuestions, acceptAll, refTool, addDrawingFile, addReferenceFile, placeRef, removeRef, confirmBrief } =
    useSpecificationActions({ doc, bodies, commit, engine, revision, setToast, setChat, setChatOutbox });
  const startRef = useRef(start); startRef.current = start;
  const startTool = useCallback((c: Command) => startRef.current(c), []);
  activeRef.current = active;

  // Pick-to-Start: when an unavailable tool armed an input-pick notice, auto-launch it as soon as
  // the user selects a matching target in the viewport.
  const armedPickNoticeRef = useRef<{ notice: StudioNotice; selection: Selection } | null>(null);
  useEffect(() => {
    const pending = notice?.inputPick;
    if (!pending) {
      armedPickNoticeRef.current = null;
      return;
    }
    if (armedPickNoticeRef.current?.notice !== notice) {
      armedPickNoticeRef.current = { notice, selection };
      return;
    }
    if (selection === armedPickNoticeRef.current.selection) return;
    if (active || sketch || busy || !fresh || modelUnavailable || variants.showing) return;
    const family = filletType(pending.id);
    const avail = family ? filletLaunchAvailability(ctx, family) : studioCommandAvailability(pending, ctx);
    if (!avail.ok) return;
    armedPickNoticeRef.current = null;
    startRef.current(pending);
  }, [notice, selection, ctx, active, sketch, busy, fresh, modelUnavailable, variants.showing]);
  const selectManufactureTab = useCallback((nextTab: ManufactureTab) => {
    setManufactureTab(nextTab);
    if (nextTab === 'print') setPreviewMode('print');
    else if (nextTab === 'cam') setPreviewMode('cnc');
    else if (nextTab === 'mould') {
      if (docNow.current.mould?.pull) {
        setMapKind('draft');
        setPreviewMode('analysis');
      } else {
        setPreviewMode('none');
      }
    } else {
      setPreviewMode('none');
    }
  }, [docNow, setManufactureTab, setMapKind, setPreviewMode]);

  const handleWorkspaceChanged = useCallback((nextWorkspace: StudioWorkspace) => {
    setPreviewMode(current => resolvePreviewModeForWorkspace(current, nextWorkspace, manufactureTab));
    if (nextWorkspace === 'Simulate') setPickFilter('face');
  }, [manufactureTab, setPickFilter, setPreviewMode]);

  const { showWorkspace, requestWorkspace, requestSketchWorkspace } = createWorkspaceNavigation({
    switchWhenReady: workspaceModeExit.switchWhenReady, readCommandDraft: commandDraft,
    hasEditorDraft: () => !!nodeEditorDraft.current, hasSketch: !!sketch, sketchButton: sketchModeButton,
    showSketch: () => startRef.current(commands.find(command => command.id === 'sketch')!),
    changes: { clearSketch: () => setSketch(null), discardFeatureDraft, clearMeasurement: () => setMeasure(null),
      closeFeatureEditor: () => setEditNode(null), stopPlayback: () => setPlaying(false), setWorkspace, setRendering, setDrawing, onWorkspaceChanged: handleWorkspaceChanged },
  });

  const historyPreviewEnabled = fresh && !busy && marker === null
    && !variants.showing && !active && !sketch && !section && !ghost && !compareOverlay && !rendering && !drawing
    && !measure && !routePanelOpen && !inPlace && !cageEd.session && !skel.session && !assembly.draft && !exploded && !bodyDrag
    && previewMode === 'none';
  const { historyAlign, oppositeRadiusPreview, historyPreviewBodies, alignPreviewBodies } = useStudioHistoryPreviews({
    model: { doc, evaluated, index: editNode, workerSession }, worker: { engine, revision },
    live: { doc: docNow, evaluated: evaluatedRef, workerSession: workerSessionNow, open: openIntent, marker: markerNow, variant: shownVariant },
    enabled: historyPreviewEnabled, heldBodies: heldDraftFace.view?.kind === 'ready' ? heldDraftFace.view.bodies : null,
  });
  const shownPreviewBodies = previewBodies ?? historyPreviewBodies;
  const inspection = useStudioInspectionViews({
    model: { doc, evaluated, bodies, selected: selection.bodies },
    session: { generation: docGeneration, worker: workerSession, project: project.view.store },
    availability: {
      pending: !!(!viewBackend || !fresh || busy || workerFailure || shownDoc !== doc),
      blocked: !!(rendering || drawing || sketch || active || measure || section || marker !== null || variants.showing
        || previewMode !== 'none' || shownPreviewBodies || routePreviewBodies || ghost || compareOverlay
        || workingComparison || candidateReview?.shown || parameterEdit || stepsDisp
        || inPlace || cageEd.session || skel.session || assembly.draft || exploded || bodyDrag || instDrag
        || isolatedInstances || directShown.length || viewAnalysis || mapKind || editNode !== null || routePanelOpen || routeVisualDoc || animatedAt),
    },
    live: { doc: docNow, worker: workerSessionNow, open: openIntent, opening: () => project.opening() },
    getCamera: () => viewport.current?.getCamera() ?? null,
    commitViews: commitInspectionViews,
    onClaimCamera: () => { inspectionCameraClaimedGen.current = docGenerationNow.current; },
  });
  const mateFaces = !!assembly.draft || (!!assembly.selected && !!singleTop(instanceSel));
  const { referenceBrowser, refMarks, refChoices, referenceLabels, previewReference, settleRef, showRefChoices,
    referencePreview, clearReferencePreview, clearReferenceChoices, receiveReferenceLabels } = useStudioReferenceReview({
    source: {
      doc, evaluated, bodies, problems: refProblems, ready: fresh && !busy, drawing,
      edgeBlocked: () => !!(section || previewBodies || sketch || mateFaces),
      faceReady: () => ownsEvaluatedSource() && shownDocNow.current === doc && bodiesRef.current === bodies && marker === null
        && !active && !sketch && !section && !previewBodies && !mateFaces && !ghost && !workingComparison && !bodyDrag && !instDrag
        && !assembly.draft && !cageEd.session && !skel.session && !inPlace && !measure && !workerFailure
        && !routePanelOpen && !routePreviewBodies && !candidateReview?.shown && !inspection.visibleKeys && !pmiEnabled
        && previewMode === 'none',
    },
    owner: { document: docNow, open: openIntent, dispatch: saveDocumentToken, canSettle: () => ownsEvaluatedSource() && canChangeDocument() },
    confirmation: { pushUndo, setDoc, remember: (next, problems) => referenceProblems.current.set(next, problems), setDirty },
    navigation: {
      switchDrawing: ready => workspaceModeExit.switchWhenReady(ready, { readFeature: commandDraft }),
      showDrawing: () => { showWorkspace('Drawing'); setBrowserOpen(true); },
      showModel: (edges, faces = []) => { setDrawing(false); setRendering(false); setMeasure(null); setInstanceSel([]); setDirectSel([]); setSelection({ faces, edges, bodies: [] }); },
    },
    readPart: source => engine.part(source, revision.current++, 'refs'), onNotice: setToast,
  });

  const exportSketchDxf = (index: number) => {
    const n = doc.nodes[index];
    if (n?.kind === 'driven-sketch') { setToast({ title: 'Could not write the DXF', hint: 'Unbind the line length before exporting this sketch.', detail: '' }); return; }
    if (n?.kind !== 'sketch') return;
    try { downloadBytes(sketchDxf(n, doc.parameters).bytes, `${fileName}-sketch-${index + 1}.dxf`, 'image/vnd.dxf'); }
    catch (e) { setToast({ title: 'Could not write the DXF', hint: e instanceof Error ? e.message : String(e), detail: '' }); }
  };
  const explodeTextNode = (index: number) => {
    if (!canChangeDocument()) return;
    try {
      const result = explodeTextNodeInDoc(doc, index);
      if (!commit(result.doc)) return;
      setSelection({ ...emptySel, sketches: [result.sketchIndex] });
      setToast({
        title: 'Exploded text to curves',
        hint: `${result.explodedShapesCount} editable contour${result.explodedShapesCount === 1 ? '' : 's'} created.`,
        detail: '',
      });
    } catch (e) {
      setToast({
        title: 'Cannot explode text',
        hint: isRefusal(e) ? e.message : e instanceof Error ? e.message : String(e),
        detail: '',
      });
    }
  };
  const modelExports = useModelExports({
    model: { doc, evaluated, shown: shownDoc, bodies, fresh, busy, massReady, instanceBodies, instancesFresh: (shownDoc.instances ?? []).filter(i => !i.hidden).every(i => { const source = instanceSources.get(i.id), have = instanceBodies.get(i.id); return source?.ok && have?.sourceKey === source.key && samePlacement(have.inst, i); }) },
    engine, fileName: inPlace ? inPlace.name : fileName, current: { doc: docNow, evaluated: evaluatedRef, shown: shownDocNow, name: inPlace ? undefined : fileNameNow }, onNotice: setToast, customPrinters,
    captureThumbnail: async () => {
      try {
        const blob = await viewport.current?.capture?.();
        if (!blob) return null;
        return new Uint8Array(await blob.arrayBuffer());
      } catch {
        return null;
      }
    },
  });
  cancelStepExportRef.current = modelExports.clearStepAsk;
  cancelStlExportRef.current = modelExports.cancelStlExport;
  const { stepAsk, stlAsk, askStlExport, exportStepFile, exportQuote, exportThreeMf, clearStepAsk } = modelExports;
  const nativePlaneReady = footprintReady && !workingComparison && !instanceSel.length && !previewBodies && !routePreviewBodies
    && !stepAsk && !stlAsk && !meshAsk && !repairAsk && !cascade && !workerFailure && stage === null;
  footprintState.current = {
    ready: footprintReady && editNode === null, selection, editor: editNode,
    midpointReady: nativePlaneReady && editNode === null, insetReady: nativePlaneReady && editNode !== null,
  };

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __studioLayoutReset: () => void }).__studioLayoutReset = () => {
      layout.setChatOpen(false); layout.setChatWidth(CHAT_DEFAULT); layout.setDockSheet(false);
      setToast(null); dismissRecovery(); setCascade(null); setMeshAsk(null); setRepairAsk(null); clearStepAsk();
    };
  }, [layout.setChatOpen, layout.setChatWidth, layout.setDockSheet, dismissRecovery, clearStepAsk, setCascade, setMeshAsk, setRepairAsk, setToast]);

  const historyControls = createStudioHistoryControls({
    document: { current: doc, undo, redo, replay: (forward, event) => workspaceModeExit.switchWhenReady(() => { setEditNode(null); if (forward) doRedo(); else doUndo(); }, { event }) },
    sketch: {
      editing: !!sketch, availability: sketchSession.sketchHistoryAvailable, replay: forward => sketchSession.replaySketchHistory(forward, () => {
        clearConstraintInspection(constraintInspection, sketch);
        sketchSession.twoPointSnap.cancel();
        sketchSession.arcExtensionSnap.cancel();
        sketchSession.pathGap.cancel();
        sketchSession.circleChord.cancel();
      }, plane => {
        const [min, max] = sketchRegion(bodies, plane);
        viewport.current?.frameSketch(min, max, plane);
      }),
    },
    cage: cageInputActive && cageEd.session ? { availability: { undo: cageEd.loopDraft?.kind !== 'slide' && cageEd.session.undo.length > 0, redo: cageEd.loopDraft?.kind !== 'slide' && cageEd.session.redo.length > 0 }, undo: cageEd.undo, redo: cageEd.redo } : null,
    skeleton: sketch3dInputActive && skel.session ? { availability: skel.historyAvailable, undo: skel.undo, redo: skel.redo } : null,
  });

  const spatialPinPrompt = useSpatialPinPrompt({
    bodies,
    fresh,
    selection,
    pick,
    docGeneration,
    disabled: drawing || rendering,
    projectPoint: point => {
      const canvas = document.querySelector<HTMLCanvasElement>('.vp-canvas');
      const stage = document.querySelector<HTMLElement>('.stage');
      const camera = viewport.current?.camera;
      if (!canvas || !stage || !camera) return null;
      const cRect = canvas.getBoundingClientRect();
      const sRect = stage.getBoundingClientRect();
      const [x, y] = camera.project(point, cRect.width, cRect.height);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return { x: cRect.left - sRect.left + x, y: cRect.top - sRect.top + y };
    },
    onOpenChat: () => setChat(true),
    onSendOutbox: setChatOutbox,
  });

  const placeOnFaceKeyRef = useRef<((event: KeyboardEvent) => boolean) | null>(null);
  const viewActionsRef = useRef<{
    restoreHiddenUnderCursor(): void;
    peekFromKeyboard(on: boolean): void;
    togglePeekHidden(): void;
    toggleIsolateSelection(): void;
  }>({
    restoreHiddenUnderCursor: () => {},
    peekFromKeyboard: () => {},
    togglePeekHidden: () => {},
    toggleIsolateSelection: () => {},
  });
  const applyPrintFace = useCallback((body: BodyResult, faceIndex: number): boolean => {
    if (!canChangeDocument()) return false;
    const face = body.mesh.faces[faceIndex];
    if (!face) {
      setToast({ title: 'Print Face', hint: 'Select a planar face first (Ctrl+B).', detail: '' });
      return false;
    }
    const result = setBodyPrintFace(doc, body, face);
    if ('error' in result) {
      setToast({ title: 'Print Face requires a planar face', hint: result.error, detail: '' });
      return false;
    }
    pushUndo();
    if (!setDoc(result.doc)) return false;
    setDirty(true);
    if (!active && !sketch && !drawing && !rendering && !inPlace) {
      setWorkspace('Manufacture');
      setManufactureTab('print');
      setPreviewMode('print');
    }
    const placement = assessDocumentPrintFacePlacement(result.doc, bodies, { objects: modelExports.threeMfObjectsMode });
    if (placement.status === 'obstructed') {
      const gap = formatPrintMm(placement.clearanceGapMm);
      const blockerText = placement.obstructions
        .map(o => `${o.selfObstruction ? `${o.bodyName} (self)` : o.bodyName} (+${formatPrintMm(o.protrusionMm)} mm)`)
        .join(', ');
      setToast({
        title: `Print Face obstructed · ${bodyName(result.doc, body)}`,
        hint: `Group oriented, but ${face.name} floats ${gap} mm above Z=0 bed (obstructed by ${blockerText}).`,
        detail: placement.message ?? '',
      });
    } else if (placement.status === 'conflict') {
      setToast({
        title: `Print Face conflict · ${bodyName(result.doc, body)}`,
        hint: 'Grouped bodies have conflicting Print Face directions and cannot seat together on Z=0.',
        detail: placement.message ?? '',
      });
    } else if (placement.status === 'invalid') {
      setToast({
        title: `Print Face warning · ${bodyName(result.doc, body)}`,
        hint: placement.message ?? 'Selected Print Face could not be resolved cleanly.',
        detail: '',
      });
    } else {
      setToast({
        title: `Print Face set · ${bodyName(result.doc, body)}`,
        hint: `${face.name} placed flat onto Z=0 print bed (Ctrl+Z to undo).`,
        detail: '',
      });
    }
    return true;
  }, [active, bodies, canChangeDocument, doc, drawing, inPlace, modelExports.threeMfObjectsMode, pushUndo, rendering, setDirty, setDoc, setManufactureTab, setPreviewMode, setToast, setWorkspace, sketch]);

  const applyPrintFaceSelection = useCallback((): boolean => {
    const picked = selection.faces[0];
    const body = picked ? bodies[picked.body] : undefined;
    if (!picked || !body) {
      setToast({ title: 'Print Face (Ctrl+B)', hint: 'Pick a planar face on a solid or body to orient it flat on the Z=0 print bed.', detail: '' });
      return false;
    }
    return applyPrintFace(body, picked.face);
  }, [applyPrintFace, bodies, selection.faces, setToast]);

  const resetBodyPrintFace = useCallback((body?: BodyResult): boolean => {
    if (!canChangeDocument()) return false;
    const next = resetPrintFace(doc, body);
    pushUndo();
    if (!setDoc(next)) return false;
    setDirty(true);
    setToast({ title: 'Print Face reset', hint: body ? `Cleared Print Face on ${bodyName(doc, body)}.` : 'Restored default build orientation.', detail: '' });
    return true;
  }, [canChangeDocument, doc, pushUndo, setDirty, setDoc, setToast]);

  const selectPrinter = useCallback((printerId: string | null): boolean => {
    if (!canChangeDocument()) return false;
    const next: StudioDoc = { ...doc };
    if (printerId) {
      const profile = printerProfile(printerId, customPrinters);
      next.printer = printerId;
      if (profile?.process) next.process = profile.process;
    } else {
      delete next.printer;
    }
    pushUndo();
    if (!setDoc(next)) return false;
    setDirty(true);
    return true;
  }, [canChangeDocument, customPrinters, doc, pushUndo, setDirty, setDoc]);

  const addAndSelectPrinter = useCallback((input: CustomPrinterInput): PrinterProfile => {
    const created = addCustomPrinter(input);
    if (canChangeDocument()) {
      const next: StudioDoc = { ...doc, printer: created.id, process: created.process };
      pushUndo();
      if (setDoc(next)) setDirty(true);
    }
    return created;
  }, [addCustomPrinter, canChangeDocument, doc, pushUndo, setDirty, setDoc]);

  const printPlacement = useMemo(
    () => assessDocumentPrintBedPlacement(doc, bodies, {
      objects: modelExports.threeMfObjectsMode,
      printers: customPrinters,
      fresh,
      busy,
    }),
    [bodies, busy, customPrinters, doc, fresh, modelExports.threeMfObjectsMode],
  );
  const allPrinters = useMemo(() => allPrinterProfiles(customPrinters), [customPrinters]);
  const printPrinterControls = useMemo<PrintPrinterControls>(() => ({
    process: doc.process,
    printerId: doc.printer,
    printers: allPrinters,
    objectsMode: modelExports.threeMfObjectsMode,
    onSelectPrinter: id => { void selectPrinter(id); },
    onAddPrinter: addAndSelectPrinter,
    onObjectsMode: modelExports.setThreeMfObjectsMode,
  }), [addAndSelectPrinter, allPrinters, doc.printer, doc.process, modelExports.setThreeMfObjectsMode, modelExports.threeMfObjectsMode, selectPrinter]);

  const printFaceControls = useMemo(() => {
    const facePlacement = printPlacement.facePlacement;
    const activeFaces = bodies.flatMap(b => {
      const pf = bodyPrintFace(doc, b);
      if (!pf) return [];
      const entry = facePlacement?.faces.find(f => f.bodyKey === b.key);
      return [{
        bodyKey: b.key,
        bodyName: bodyName(doc, b),
        face: pf.face,
        normal: pf.normal,
        ...(entry ? {
          seated: entry.seated,
          faceBedZ: entry.faceBedZ,
          obstructedBy: entry.obstructions.map(o => `${o.selfObstruction ? `${o.bodyName} (self)` : o.bodyName} (+${formatPrintMm(o.protrusionMm)} mm)`),
        } : {}),
      }];
    });
    const picked = selection.faces[0];
    const pickedBody = picked ? bodies[picked.body] : undefined;
    const pickedFace = pickedBody && picked ? pickedBody.mesh.faces[picked.face] : undefined;
    return {
      activeFaces,
      placementStatus: printPlacement.validity === 'pending' ? ('pending' as const) : (facePlacement?.status ?? 'none'),
      placementMessage: facePlacement?.message,
      canApplySelection: Boolean(fresh && !busy && pickedBody && pickedFace && isPlanarPrintFaceCandidate(pickedFace)),
      selectedFaceLabel: pickedFace?.name,
      onApplySelection: () => { void applyPrintFaceSelection(); },
      onReset: (bodyKey?: string) => {
        const target = bodyKey ? bodies.find(b => b.key === bodyKey) : undefined;
        void resetBodyPrintFace(target);
      },
    };
  }, [applyPrintFaceSelection, bodies, busy, doc, fresh, printPlacement, resetBodyPrintFace, selection.faces]);

  useStudioKeyboard({
    dialog: {
      blocked: help || navPrefsOpen || workspaceModeExit.pending || !!cascade, paletteOpen: palette,
      openPalette: () => setPalette(true), closePalette: () => setPalette(false), openHelp: () => setHelp(true),
      dismissInspection: () => !help && !navPrefsOpen && !palette && !stepAsk && !workspaceModeExit.pending && (cancelNativeReview(true) || clearConstraintInspection(constraintInspection, sketch)),
      heldDraftFace: heldDraftFace.view ? heldDraftFace.cancel : undefined,
      heldShellFace: shellFaceEditor.current ? shellFaceEditor.cancel : undefined,
      finishEdge: finishEdgeEditor.current ? finishEdgeEditor.cancel : undefined,
      stepExport: stepAsk ? clearStepAsk : undefined,
    },
    spatialPin: !drawing && !rendering ? {
      open: spatialPinPrompt.open,
      openPrompt: spatialPinPrompt.openFromKeyboard,
      closePrompt: spatialPinPrompt.close,
    } : undefined,
    spacePan: {
      enabled: navigationPreferences.preferences.spaceToPan,
      heldRef: spaceHeldRef,
      usedRef: spaceUsedRef,
      downAtRef: spaceDownAtRef,
      onHoldChange: setSpacePanActive,
    },
    toggleAiCopilot: () => setChat(v => !v),
    model: {
      doc, evaluated, bodiesFor, bodies, marker, clipboard, chatSelection, selection, directSelection: directSel, skeletonSelection: evaluatedSkeletonSel,
      canChange: canChangeDocument, commit, commitDirect, deleteSelection,
      clearSelection: () => { setSelection(emptySel); setInstanceSel([]); setDirectSel([]); setSkeletonSel([]); },
      fit: bounds => viewport.current?.fit(bounds), notice: setToast,
    },
    drawing, save, replayHistory: historyControls.replay,
    command: { active, start, apply, cancel, repeat: commandApply.requestRepeat },
    repeatCommand: { shortcut: repeatShortcutPref.shortcut, run: repeatLastCommand },
    sketch: {
      current: sketch, update: setSketch, switchTool: selectSketchTool, toggleConstruct: toggleSketchConstruction, finish: sketchSession.finishSketch,
      cancelAction: repeat => !!(sketchSession.circleChord.escape(repeat) || sketchSession.overlaidLines.close() || sketchSession.openEnds.hide() || sketchSession.twoPointSnap.cancel() || sketchSession.arcExtensionSnap.cancel() || sketchSession.pathGap.cancel()),
      applyAction: () => !!(sketchSession.circleChord.input.read(sketch) || sketchSession.twoPointSnap.input.read() || sketchSession.arcExtensionSnap.input.read(sketch) || sketchSession.pathGap.input.read(sketch)),
    },
    cageKey: cageInputActive ? cageEd.onKey : undefined,
    skeletonKey: sketch3dInputActive ? event => skel.onKey(event, (readFeature, close) => workspaceModeExit.switchWhenReady(close, { readFeature })) : undefined,
    placeOnFaceKey: event => placeOnFaceKeyRef.current?.(event) ?? false,
    hiddenUnderCursor: {
      peek: on => viewActionsRef.current.peekFromKeyboard(on),
      restore: () => viewActionsRef.current.restoreHiddenUnderCursor(),
    },
    assemblySteps: {
      ...stepKeyboardActions,
      active: stepKeyboardActions.active && !cageEd.session && !skel.session && !skel.tool,
    },
    printFace: () => { void applyPrintFaceSelection(); },
    measurement: {
      active: !!measure, canFocus: !rendering && !drawing && !sketch && !active && !!(measure || pinnedFaces.pair),
      focus: () => { layout.setDockSheet(true); setMeasurementFocus(true); }, clear: () => setMeasure(null),
    },
    escape: {
      hasDirectCandidate: () => parameterEditNow.current?.kind === 'direct',
      discardDirectCandidate: () => discardDirectCandidateRef.current(),
      discardRoute: routePanelOpen && !active && !sketch && !assembly.draft && !measure && !cageEd.session && !skel.session ? () => discardRouteRef.current() : undefined,
      invalidateProjection: () => { projectionRequest.current++; },
      cancelAssembly: assembly.draft ? assembly.cancel : undefined,
      cancelSectionFacePick: repeat => sectionVertexActions.current.escape(repeat) || cancelSectionFacePick(repeat),
    },
  });

  const effectiveCompareOverlay = compareOverlay ?? (ghost ? null : editChangeDiff.overlay);
  const appearance = useModelAppearance({
    model: { doc, evaluated, bodies }, preview: { active, previewBodies: shownPreviewBodies, routePreviewBodies, ghost, proposalOverlay, compareOverlay: effectiveCompareOverlay },
    display: { inspectionVisibleKeys: inspection.visibleKeys, bodyDrag: !!bodyDrag, section: !!section, sketch: !!sketch, sectionBodies, sectionExactShown, sectionExact, animatedAt },
  });
  const { drawnBodies, shownBodies, animatedOffsets, bodyColors, bodyMaterials, bodyLookKeys, hiddenBodies, docGhostBodies, bodyOpacities, faceColors, proposalTint, placeSkip } = appearance;
  const isolatedBodies = useMemo(() => {
    if (!isolatedBodyKeys?.length) return undefined;
    const keys = new Set(isolatedBodyKeys);
    const out = new Set<number>();
    shownBodies.forEach((b, i) => { if (keys.has(b.key)) out.add(i); });
    return out.size ? out : undefined;
  }, [isolatedBodyKeys, shownBodies]);
  const placeOnFace = usePlaceOnFaceController({ activeStore, bodies, hiddenBodies, docGhostBodies, isolatedBodies, isolatedInstances, shownBodies });
  placeOnFaceKeyRef.current = placeOnFace.handleKey;
  useStudioViewportDevHooks({
    model: { doc, bodies, fresh: bodiesFor === evaluated, massReady },
    view: { bodies: shownBodies, colors: bodyColors, viewport },
    input: { selection, active: active?.cmd.id ?? null, sketch: !!sketch, measure: !!measure, setSelection, setInstanceSel, setDirectSel, onPick },
    cage: cageEdRef,
  });

  const { scalarMaps: analysisScalarMaps, isoclines, mouldShown, mapLegend: analysisMapLegend, mapUnavailableReason, mapNote, dfmSummary } = useAnalysisMaps({ doc, evaluated, shownBodies, mapKind, rendering, sketch,
    previewBodies, viewport, engine, revision, lanes, mouldResult, setMouldResult, mouldSpread, halvesShownRef, viewBackend });

  const [simulationMode, setSimulationMode] = useState<'fea' | 'twin'>('fea');
  const [simulationOutcome, setSimulationOutcome] = useState<StudioSimulationOutcome | null>(null);
  const [simulationOverlayEnabled, setSimulationOverlayEnabled] = useState(true);
  const [twinReplayIndex, setTwinReplayIndex] = useState(12);
  useEffect(() => {
    setSimulationOutcome(null);
  }, [docGeneration, evaluated]);
  const commitSimulationStudy = useCallback((nextStudy: SimulationStudyDoc) => {
    const current = docNow.current;
    commit({ ...current, simulation: nextStudy });
  }, [commit, docNow]);
  const runSimulationSolve = useCallback((studyOverride?: SimulationStudyDoc) => {
    const study = studyOverride ?? docNow.current.simulation;
    if (!study) {
      setSimulationOutcome({ ok: false, message: 'Configure at least one Fixed Support and Force Load first.' });
      return;
    }
    const result = solveStudioSimulation(shownBodies, study);
    setSimulationOutcome(result);
    if (result.ok) setSimulationOverlayEnabled(true);
  }, [docNow, shownBodies]);
  const clearSimulationResults = useCallback(() => {
    setSimulationOutcome(null);
  }, []);

  const digitalTwinSession = useMemo(
    () => (workspace === 'Simulate' && simulationMode === 'twin'
      ? buildDigitalTwinReplaySession(shownBodies, doc.simulation?.telemetryBindings ?? [])
      : null),
    [workspace, simulationMode, shownBodies, doc.simulation?.telemetryBindings],
  );
  const digitalTwinScalarMaps = useMemo(
    () => (digitalTwinSession && simulationOverlayEnabled
      ? [buildDigitalTwinThermalScalarMap(digitalTwinSession, twinReplayIndex)]
      : null),
    [digitalTwinSession, simulationOverlayEnabled, twinReplayIndex],
  );

  const feaMapActive = workspace === 'Simulate' && simulationMode === 'fea' && simulationOverlayEnabled && !!simulationOutcome?.ok && !rendering && !drawing && !sketch;
  const twinMapActive = workspace === 'Simulate' && simulationMode === 'twin' && simulationOverlayEnabled && !!digitalTwinScalarMaps?.length && !rendering && !drawing && !sketch;
  const simulationMapActive = feaMapActive || twinMapActive;
  const scalarMaps = twinMapActive && digitalTwinScalarMaps
    ? digitalTwinScalarMaps
    : feaMapActive && simulationOutcome?.ok
      ? simulationOutcome.scalarMaps
      : analysisScalarMaps;
  const mapLegend = twinMapActive && digitalTwinScalarMaps && viewBackend === 'webgpu'
    ? digitalTwinScalarMaps[0] ?? null
    : feaMapActive && simulationOutcome?.ok && viewBackend === 'webgpu'
      ? simulationOutcome.scalarMaps[0] ?? null
      : analysisMapLegend;
  const mapScope = mapSourceScope({ shownBodies, sectionBodies, sectionExactShown, gpuSection });
  const instanceLooks = useInstanceLooks(doc, instanceBodies);
  const sectionDisplay = useStudioSectionDisplay({
    bodies, instancesPlaced, section, sketch, gpuSection, shownBodies, sectionBodies, sectionExactShown, sectionLive, active, dragSection,
    excludedInstances: excludedSectionInstances,
    placed: {
      isolated: isolatedInstances, looks: instanceLooks, open: openIntent, currentModel: fresh && !busy && !workerFailure,
      ready: () => renderGeometryReady && !rendering && !drawing && !cutDraft && !instDrag && !stepsDisp && !assembly.draft,
      ownsModel: () => ownsEvaluatedSource() && shownDocNow.current === doc && markerNow.current === null
        && !shownVariant.current && !inPlaceNow.current && !project.opening() && !explodeStore.get(),
    },
  });
  const { sectionBox, sectionHatchOn, setSectionHatchOn, hatchStep, sectionClip, sectionLiveView, sectionHatchLines, sectionDrag } = sectionDisplay;
  const sectionViews = useNamedSectionViews({
    doc,
    docGeneration,
    section,
    sectionHatchOn,
    sectionBox,
    setSection,
    setSectionHatchOn,
    setSectionFacePick,
    commitViews: commitSectionViews,
    disabledReason: (!fresh || busy || marker !== null || variants.showing || rendering || drawing || sketch || inPlace)
      ? 'Wait until active edits or preview finish before editing section views.'
      : undefined,
  });
  useStudioSectionOverlayDevHooks({
    section: { state: sectionState, display: sectionDisplay, gpu: gpuSection, exactShown: sectionExactShown, bodies: sectionBodies, excludedInstances: excludedSectionInstances },
    view: { viewport, shownBodies, alignPreviewBodies, editNode, offsets: animatedOffsets },
    overlays: { proposal: proposalOverlay, comparison: compareOverlay, tint: !!proposalTint }, setBenchCloud,
  });

  const filletPickedEdgeHighlight = readFilletPickedEdgeHighlight(filletPickedEdgeRequest, {
    active, doc, evaluated, commandDoc, bodies,
    available: fresh && !busy && ownsEvaluatedSource() && marker === null && !shownVariant.current && !inPlace
      && !section && !sketch && !ghost && !rendering && !drawing && !bodyDrag && !exploded && !jointTree && !instDrag
      && !cageEd.session && !routePreviewBodies && previewMode === 'none' && !workingComparison && !candidateReview?.shown
      && (shownBodies === drawnBodies || shownBodies === previewBodies)
      && !!filletPickedEdgeRequest && !!bodies[filletPickedEdgeRequest.edge.body] && !lookOf(doc, bodies[filletPickedEdgeRequest.edge.body]).hidden,
  });
  const liveMeasurement = useLiveMeasurement({
    doc, bodies, targets: measure, current: fresh && !busy,
    placed: {
      available: (measure !== null || placedMeasureContext) && fresh && !busy && shownDoc === doc
        && !section && !exploded && !jointTree && !instDrag && !cutDraft && !stepsDisp && !isolatedInstances
        && !ghost && !candidateReview?.shown && !workingComparison && !previewBodies && !routePreviewBodies,
      evaluated: instanceBodies, sources: instanceSources, looks: instanceLooks,
    },
  });
  measureInstances.current = liveMeasurement.placedSources;
  const viewportSelection = useViewportSelectionPresentation({
    scene: { current: fresh && !busy, unavailable: modelUnavailable, shown: shownBodies, drawn: drawnBodies, preview: previewBodies, hidden: hiddenBodies },
    command: { active, doc: commandDoc, canPick: !section && !sketch && !inPlace && !cageEd.session && !routePreviewBodies && !ghost && !rendering && !drawing && !bodyDrag && previewMode === 'none' },
    section: { doc, section, cutFrom: nextSerial(evaluated), sourceBodies: bodies, sourceKeys: sectionExact?.from, exactView: sectionExactShown && shownBodies === sectionBodies, showSelection: !!(section && sectionBodies && !sketch && !previewBodies), sourceEdges: liveMeasurement.picks ?? selection.edges },
    highlights: {
      replacement: finishEdgeEditor.previewEdges,
      hideSource: !!(routePreviewBodies || routePanelOpen || shownPreviewBodies || sketch),
      mateFaces: mateFaces ? assembly.highlight.faces : !active && !measure && !sketch && !section && stepConnVisuals?.baseFaces.length ? stepConnVisuals.baseFaces : null,
      source: shellFaceEditor.previewSelection ?? liveMeasurement.selection ?? selection,
    },
  });
  commandPickScope.current = viewportSelection.commandScope;

  const refShown = useMemo(() => { const set = readReferences(doc.references); return [...set.references.flatMap(r => placeReference(refLocal.get(r.id) ?? [], r.at)), ...keepoutBodies]; }, [doc.references, refLocal, keepoutBodies]);
  const ghostExtra = useMemo(() => (inPlace ? [...refShown, ...inPlace.context] : refShown), [refShown, inPlace?.context]);
  const viewBodies = useMemo(() => (ghostExtra.length ? [...shownBodies, ...ghostExtra] : shownBodies), [shownBodies, ghostExtra]);
  const sewCandidateShown = !!previewBodies?.length && shownBodies === previewBodies && !cageEd.session;
  const directDraftReady = placedMeasureContext && !section && !measure && !bodyDrag && !exploded && !jointTree && editNode === null
    && !instanceSel.length && !workingComparison && !candidateReview?.shown
    && !ghost && !previewBodies && !variants.showing && shownDoc === doc && fresh && !busy && !workerFailure
    && viewBodies === drawnBodies && sameMeshes(drawnBodies, bodies);
  const ownsDirectDraft = () => placedMeasureContextReady() && ownsEvaluatedSource() && !parameterEditNow.current && !project.opening();
  const bridge = useBridgeCurve({ model: { doc, evaluated, bodies, selection, directSelection: directSel, ready: directDraftReady }, engine, current: ownsDirectDraft, commit: (next, id) => { if (!commitDirect(next, [id])) return false; setSelection(emptySel); return true; } });
  const directFill = useDirectFill({ doc, selected: directSel, ready: directDraftReady && directReady, current: ownsDirectDraft, commit: (next, id) => commitDirect(next, [id]) });
  const viewportDirect = useMemo(() => {
    const items = sewPreviewDirect(directShown, active?.cmd.id, active?.ctx, sewCandidateShown);
    const projected = (previewProjectedCurves ?? projectedCurves).flatMap(c => c.display);
    return projected.length || bridge.preview.length || directFill.preview.length
      ? [...items, ...projected, ...bridge.preview, ...directFill.preview]
      : items;
  }, [directShown, projectedCurves, previewProjectedCurves, active?.cmd.id, active?.ctx, sewCandidateShown, bridge.preview, directFill.preview]);
  viewBodiesRef.current = viewBodies;
  sectionPickRef.current = viewportSelection.sectionPick;

  const sectionVertex = useStudioSectionVertex({
    model: { doc, evaluated, worker: workerSession }, state: sectionState, selection: viewportSelection, open: openIntent,
    view: { exactShown: sectionExactShown, shownBodies, sectionBodies, backend: viewBackend },
    available: () => fresh && !busy && !modelUnavailable && !workerFailure && !active && !measure && sectionFacePick === null && !sketch && !rendering && !drawing
      && marker === null && shownDoc === doc && !variants.showing && !inPlace && !doc.instances?.length && !doc.direct
      && !ghost && !workingComparison && !bodyDrag && !exploded && !cageEd.session && !routePreviewBodies,
    box: sectionBox, engine, nextRevision: () => revision.current++, projectOpening: () => project.opening(),
    live: owner => docNow.current === owner.doc && evaluatedRef.current === owner.evaluated && ownsEvaluatedSource()
      && sectionRef.current === owner.section && !sectionLive.get() && !activeStore.get() && !project.opening()
      && openIntent.current === owner.open && workerSessionNow.current === owner.worker,
  });
  sectionVertexActions.current = sectionVertex;

  const pinView = !rendering && !drawing && !sketch;
  const massPinView = pinView && previewMode === 'none';
  const pinReady = pinView && nativeVertexReady && shownDoc === doc && !workerFailure
    && !bodyDrag && !ghost && !workingComparison && !cageEd.session && !skel.session
    && !routePanelOpen && !previewBodies && !routePreviewBodies && !halvesShownRef.current
    && viewBodies === drawnBodies && sameMeshes(drawnBodies, bodies);
  const massPinIdle = !active && !measure && !directSel.length && !instanceSel.length;
  const measurementReadouts = useStudioMeasurementReadouts({
    session: measurementSession, model: { doc, bodies, isCurrent: () => docNow.current === doc && workerSessionNow.current === workerSession },
    live: liveMeasurement,
    view: { showActive: fresh && !rendering && !sketch, showPin: pinView, nativeReady: pinReady, meshCircleReady: pinReady && !exploded && !assembly.draft && !stepsDisp && !isolatedInstances, pickFilter },
    mass: { show: massPinView, idle: massPinIdle, material, selected: selection.bodies, current: fresh && shownDoc === doc && marker === null && !inPlace && !doc.instances?.length && !workerFailure, canPin: massPinView && massPinIdle && !busy && !selection.faces.length && !selection.edges.length && !selection.vertices?.length },
    onSaveDrivenDimension: (name, spec: DrivenDimensionSpec) => {
      if (!canChangeDocument()) return;
      const nextDoc: StudioDoc = { ...doc, drivenDimensions: { ...(doc.drivenDimensions ?? {}), [name]: spec } };
      if (commit(nextDoc, false)) {
        setToast({ title: `Driven dimension ${name} saved`, hint: 'Use =name or the ƒ selector in feature expressions.', detail: '' });
      }
    },
  });
  const sketchTool = sketch?.tool;
  const usesNativeCrossings = sketchTool === 'rectangle' || sketchTool === 'polygon' || sketchTool === 'arc' || sketchTool === 'circle' || sketchTool === 'carc';
  const crossingEligible = usesNativeCrossings && fresh && !busy && shownDoc === doc && marker === null && !doc.instances?.length
    && !active && !rendering && !drawing && !section && previewMode === 'none' && !cageEd.session && !skel.session
    && !bodyDrag && !ghost && !workingComparison && shownBodies === drawnBodies;
  const crossingBodies = useMemo(() => {
    if (!crossingEligible) return undefined;
    if (!inPlace) return drawnBodies;
    // Include ghosted parent assembly bodies at their viewBodies offsets as sketch crossing/snap references during Edit in Place.
    return [...drawnBodies, ...refShown.map(() => undefined), ...inPlace.context];
  }, [crossingEligible, inPlace, drawnBodies, refShown]);
  const sketchGhost = useMemo(() => new Set([...(sketch ? shownBodies.map((_, i) => i) : []), ...ghostExtra.map((_, i) => shownBodies.length + i)]), [sketch, shownBodies, ghostExtra]);
  const viewportGhost = useMemo(() => {
    if (!docGhostBodies.size) return sketchGhost;
    const next = new Set(sketchGhost);
    for (const i of docGhostBodies) next.add(i);
    return next;
  }, [sketchGhost, docGhostBodies]);

  const historyHandleOpen = openIntent.current, historyScope = workOwnership.current.scope;
  const currentHistorySource = () => docNow.current === doc && evaluatedRef.current === evaluated && ownsEvaluatedSource()
    && workerSessionNow.current === workerSession && openIntent.current === historyHandleOpen
    && markerNow.current === null && !shownVariant.current && !inPlaceNow.current;
  const { gizmo, handles: baseHandles, dragTransforms } = useStudioHistoryHandles({
    model: { doc, evaluated, bodies, selection, marker, editNode },
    source: { commandDoc, engine, worker: workerSession, open: historyHandleOpen, scope: historyScope, variant: variants.showing, fresh, busy, instances: !!doc.instances?.length || !!instanceSel.length, inPlace: !!inPlace, nextRevision: () => revision.current++ },
    context: {
      sketch,
      rendering,
      drawing,
      measure,
      assemblyDraft: assembly.draft,
      instanceCount: instanceSel.length,
      snapStep,
      idleEditDisabled: workspace === 'Simulate' || workspace === 'Manufacture',
    },
    enabled: {
      viewport: !cageEd.session && !skel.session && !section && previewMode === 'none',
      fillet: fresh && !busy && !workerFailure && marker === null && !variants.showing && !inPlace && !doc.instances?.length
        && !instanceSel.length && !directSel.length && !bodyDrag && !exploded && !ghost && !workingComparison
        && !candidateReview?.shown && !parameterEdit && !routePanelOpen && !routePreviewBodies,
    },
    ownership: {
      split: currentHistorySource, editor: () => editNodeNow.current === editNode && !nodeEditorDraft.current,
      idle: () => !activeStore.get() && !nodeEditorDraft.current, canChangeDocument,
      fillet: () => currentHistorySource() && shownDocNow.current === doc && bodiesRef.current === bodies
        && workOwnership.current.scope === historyScope && !workEditRefusal(workOwnership.current, historyScope)
        && editNodeNow.current === editNode && !sectionRef.current && !nodeEditorDraft.current
        && !parameterEditNow.current && !project.opening() && !referenceProblems.current.get(doc)?.length,
    },
    command: { active, ctx, setActive, handleDrag, previewFor, readActive: activeStore.get },
    drag: { bodyDrag, setBodyDrag },
    contactStop,
    lifecycle: { previewBodies, retirePreview: commandPreview.retire, clearApply: commandApply.clearApply },
  });
  const [mateDistancePreview, setMateDistancePreview] = useState<{ id: string; distance: number; transforms: ReadonlyMap<string, Float64Array> | null } | null>(null);
  useEffect(() => { setMateDistancePreview(null); }, [doc, assembly.selected]);
  const distanceMateHandle = useMemo(() => {
    if (
      active || sketch || section || rendering || drawing || assembly.draft || instDrag
      || baseHandles.length || !assembly.selected || previewMode !== 'none'
      || cageEd.session || skel.session || inPlace
    ) return null;
    return buildDistanceMateHandle({
      doc,
      mateId: assembly.selected,
      tableFor: assembly.tableFor,
      previewDistance: mateDistancePreview?.id === assembly.selected ? mateDistancePreview.distance : null,
      onDrag: (id, value, done) => {
        if (!done) {
          const transforms = distanceMatePreviewTransforms(doc, id, value, assembly.tableFor);
          setMateDistancePreview({ id, distance: value, transforms });
          return;
        }
        setMateDistancePreview(null);
        const why = assembly.edit(id, { distance: value });
        if (why) setToast({ title: 'The mate was refused', hint: why, detail: '' });
      },
      onType: (id, value) => {
        setMateDistancePreview(null);
        const why = assembly.edit(id, { distance: value });
        if (why) setToast({ title: 'The mate was refused', hint: why, detail: '' });
      },
    });
  }, [
    active, sketch, section, rendering, drawing, assembly, instDrag,
    baseHandles.length, previewMode, cageEd.session, skel.session, inPlace,
    doc, mateDistancePreview, setToast,
  ]);
  const handles = useMemo(
    () => (baseHandles.length ? baseHandles : distanceMateHandle ? [distanceMateHandle] : baseHandles),
    [baseHandles, distanceMateHandle],
  );
  const effectiveCoupledTransforms = useMemo(() => {
    const mateTransforms = mateDistancePreview?.transforms ?? null;
    if (coupledInstanceTransforms?.size && mateTransforms?.size) {
      return new Map([...coupledInstanceTransforms, ...mateTransforms]);
    }
    return mateTransforms ?? coupledInstanceTransforms;
  }, [coupledInstanceTransforms, mateDistancePreview]);
  sectionBoxRef.current = sectionBox;
  const framedPatternSession = useRef<object | null>(null);
  useEffect(() => {
    if (!active) { framedPatternSession.current = null; return; }
    if (framedPatternSession.current === active.ctx || !previewBodies?.length) return;
    const box = patternAutoFrameBounds(
      active.cmd.id,
      bodies.map(b => b.mesh.bounds),
      previewBodies.map(b => b.mesh.bounds),
      handles.map(h => h.at),
    );
    if (!box) return;
    framedPatternSession.current = active.ctx;
    viewport.current?.fit(box);
  }, [active, bodies, previewBodies, handles]);
  const cameraEye = (): Vec3 | null => {
    const c = viewport.current?.getCamera(); if (!c) return null;
    const cp = Math.cos(c.pitch);
    return [c.target[0] + c.distance * cp * Math.cos(c.yaw), c.target[1] + c.distance * cp * Math.sin(c.yaw), c.target[2] + c.distance * Math.sin(c.pitch)];
  };
  const mapHoverOwner = useMemo(() => (fresh && (previewMode === 'analysis' || simulationMapActive) && mapLegend && scalarMaps?.length ? {} : null),
    [doc, evaluated, fresh, previewMode, simulationMapActive, mapKind, scalarMaps, mapLegend, shownBodies, hiddenBodies, viewBackend, animatedOffsets, dragTransforms, sectionClip, mapScope]);
  const { store: mapHoverStore, setHover: setMapHover } = useOwnedScalarHoverStore(mapHoverOwner);
  const rowHoverStore = useMemo(() => createValueStore<number | null>(null), []);
  const setRowHover = rowHoverStore.set;

  const groupMoveBlocked = !fresh || busy || !renderGeometryReady || project.opening()
    || (doc.instances ?? []).some(i => !assembly.tableFor(i.id)) || assembly.problems.length
    ? 'Wait for the current assembly evaluation and resolve its mate errors.'
    : shownDoc !== doc || marker !== null || inPlace || jointTree || exploded || stepsDisp || cutDraft || workingComparison
      || section || previewMode !== 'none' || routePanelOpen || isolatedInstances
      ? 'Return to the current master Model without a pose, section, isolation or step preview to move parts.' : null;
  const { panel: nestedPartPanel, diagnosis: faceDiagnosis } = useStudioNestedPartInspector({
    model: { doc, shown: shownDoc, evaluate: evaluateVersion, workerSession },
    instances: { selection: instanceSel, bodies: instanceBodies, sources: instanceSources },
    view: { rendering, drawing, sketching: !!sketch, measuring: !!measure, cutting: !!cutDraft },
    approval: { enabled: approvalAttachmentsEnabled, working: marker === null, chatRunning, project: project.view.store, owner: () => (project.opening() ? undefined : openIntent.current), openChat: () => setChat(true) },
    placementEdit: meshAssembly.plan && shownDoc === doc && marker === null && !inPlace && !workingComparison
      ? { hosts: meshAssembly.plan.hosts, commit: commitInstances } : undefined,
    onEditHostInPlace: !inPlace ? startInPlace : undefined,
  });
  const viewportInstanceSel = useMemo(() => meshAssembly.plan
    ? [...viewportInstanceSelection(instanceSel.filter(id => !meshAssembly.plan?.hosts.has(id.split('/')[0])), host => instanceBodies.get(host)),
      ...instanceSel.filter(id => meshAssembly.plan?.hosts.has(id.split('/')[0]))]
    : viewportInstanceSelection(instanceSel, host => instanceBodies.get(host)), [instanceSel, instanceBodies, meshAssembly.plan]) as string[];
  const { threads, instancesStepped, hasInstances } = useViewportBodyDetails({
    doc, nodes: evaluated.nodes, bodies, instances: instancesShown, instanceBodies, looks: instanceLooks,
    display: { rendering, previewBodies, steps: stepsDisp },
    section: { view: section, cpu: cpuInstanceSection, showHatch: sectionHatchOn, spacing: hatchStep, excludedInstances: excludedSectionInstances },
  });

  const distanceMatePreview = ghost?.placed?.kind === 'ready' && !!ghost.placed.distanceMate;
  const jointPosePreview = useSyncExternalStore(poseStore.subscribe, () => distanceMatePreview && Object.values(poseStore.get()).some(value => value !== 0));
  const placedPreviewEnabled = !section && !rendering && !drawing && !cutDraft && !instDrag && !assembly.draft && !stepsDisp && !cageEd.session && !sketch && !active
    && (!distanceMatePreview || (!exploded && !jointPosePreview && !joints.jointPlaying && !motion));
  const versionsVisible = !inPlace && !rendering && !drawing && !sketch && !active;
  const openProposals = doc.proposals?.filter(p => p.status === 'open').length ?? 0, decidedProposals = (doc.proposals?.length ?? 0) - openProposals;
  const chatColumnShown = columnShown(chat, openProposals, decidedProposals, decidedShown);
  const leftPanelHidden = drawing;
  const leftPanelWidth = leftPanelHidden ? 0 : (browserOpen ? LEFT_PANEL_WIDTH : LEFT_STRIP);
  const dockHidden = drawing && !stepAsk && !routePanelOpen;
  const dockDocked = !dockHidden && layout.dockDocked(chatColumnShown ? layout.chatShown : 0, leftPanelWidth);
  dockDockedRef.current = dockDocked;
  useEffect(() => {
    if (!measurementFocus) return;
    const panel = document.querySelector<HTMLElement>('aside[aria-label="Measurement"], aside[aria-label="Pinned measurement"]');
    const target = panel?.querySelector<HTMLElement>('[data-measure-focus]') ?? panel;
    target?.focus(); target?.scrollIntoView({ block: 'nearest' });
    setMeasurementFocus(false);
  }, [measurementFocus, layout.dockSheet, setMeasurementFocus]);

  const candidateView = placedPreviewEnabled && fresh && marker === null && !ghost && !workingComparison;
  const reviewView = candidateView && !inPlace && !variantsOpen && !bomOpen && !libraryOpen && !paramsOpen && !stepAsk && !routePanelOpen;
  const { candidateAvailable, hideCandidatePreview, toggleCandidatePreview, placedProposal, viewportInstances, viewportPlacements } = usePlacedCandidatePreview({
    candidate: candidateReview, setCandidate: setCandidateReview, reviewView, showInVersions: versionsVisible && candidateView,
    dockVisible: (dockDocked && !layout.dockCollapsed) || layout.dockSheet, localCandidateView,
    instances: instancesStepped, placements: instancesPlaced, isolatedInstances,
    proposal: placedPreviewEnabled && ghost?.after && ghost.placed?.kind === 'ready' ? ghost.placed : undefined,
    reviewTaskRun, setToast,
  });
  const placedSnapsEligible = sketch?.tool === 'rectangle' && sketch.editNode === undefined && !sketch.base
    && fresh && !busy && shownDoc === doc && marker === null && !inPlace && !active && !rendering && !drawing
    && !section && previewMode === 'none' && !cageEd.session && !skel.session && !bodyDrag && !ghost && !workingComparison
    && !cutDraft && !doc.assemblyCuts?.length && !assembly.draft && !instDrag && !stepsDisp && !isolatedInstances && !placedProposal;
  const placedSketchSnaps = useMemo(() => (placedSnapsEligible && viewportInstances.length ? {
    sources: acceptedPlacedSketchSnaps(doc, instanceBodies, instanceSources, viewportInstances),
    current: () => docNow.current === doc && workerSessionNow.current === workerSession,
  } : undefined), [placedSnapsEligible, viewportInstances, doc, instanceBodies, instanceSources, workerSession]);

  const meshBoxCrossing = !modelUnavailable && viewBodies === drawnBodies && viewportInstances.length === 0 && previewMode === 'none'
    && !active && !sketch && !drawing && !section && !measure && !inPlace && !assembly.draft
    && !cageEd.session && !skel.session && !ghost && !compareOverlay && !bodyDrag && !animatedOffsets?.size;
  const steppedSelection = useMemo<string[]>(() => {
    if (!stepsDisp) return viewportInstanceSel;
    const filtered = litSelection(instanceSel, stepsDisp.hidden, stepsDisp.hiddenNested);
    const own = viewportInstanceSelection(filtered, host => instanceBodies.get(host));
    const lit = stepsDisp.highlight.length
      ? viewportInstanceSelection(stepsDisp.highlight, host => instanceBodies.get(host))
      : [];
    return lit.length ? [...new Set([...own, ...lit])] : [...own];
  }, [stepsDisp, instanceSel, viewportInstanceSel, instanceBodies]);
  const routeModelPick = useCallback<typeof onPick>((hit, additive) => {
    if (hit === null && !additive) setSkeletonSel([]);
    bridge.rememberPick(hit, additive);
    onPick(hit, additive);
  }, [setSkeletonSel, bridge, onPick]);
  const modelSelection = useMemo(() => sceneSelection({
    display: {
      selection: cageInputActive ? emptySel : viewportSelection.selection,
      pickedVertices: modelUnavailable || historyPreviewBodies ? undefined : selection.vertices,
      hoverBody: null,
      instanceSelection: assembly.draft ? assembly.highlight.instances : steppedSelection,
      instanceFaces: mateFaces ? assembly.highlight.instanceFaces : stepConnVisuals?.instanceFaces.length ? stepConnVisuals.instanceFaces : liveMeasurement.instanceFaces,
      selectOtherPreview: shownPreviewBodies || modelUnavailable ? null : selectOtherHover,
    },
    actions: { ...picking, onPick: routeModelPick },
    historyPreview: !!historyPreviewBodies,
    draftFace: !heldDraftFace.view ? null : heldDraftFace.view.kind === 'ready' ? { kind: 'ready' } : { kind: 'picking', pick: heldDraftFace.pick },
    shellFace: shellFaceEditor.current ? shellFaceEditor.pick : undefined,
    finishEdge: finishEdgePick, proposedInstances: placedProposal,
    filter: pickFilter, command: { active: !!active, edgeFillet: active?.fillet?.type === 'edge', chamfer: active?.cmd.id === 'chamfer' },
    bandRailsAvailable: !section && !measure && !assembly.draft, meshBoxCrossing,
  }), [
    cageInputActive, viewportSelection.selection, modelUnavailable, historyPreviewBodies, selection.vertices,
    assembly.draft, assembly.highlight.instances, assembly.highlight.instanceFaces, steppedSelection,
    mateFaces, stepConnVisuals, liveMeasurement.instanceFaces, shownPreviewBodies, selectOtherHover,
    picking, routeModelPick, heldDraftFace.view, heldDraftFace.pick, shellFaceEditor.current, shellFaceEditor.pick,
    finishEdgePick, placedProposal, pickFilter, active, section, measure, meshBoxCrossing,
  ]);
  const hoverBodyStore = shownPreviewBodies ? null : rowHoverStore;

  const regions = useViewportHoleRegions({ active, editNode, nodes: doc.nodes, bodies, selectedBodies: selection.bodies, rendering, drawing, sketch });
  const routeGizmo = routeEditor.makeGizmo();
  const routeGuideUnderlays = useMemo(() => routeEditor.makeGuides(D, underlaysShown), [routePanelOpen, routeVisualDoc, routeViewDoc, routePhase, routeMove, doc, D, underlaysShown, busy, fresh, marker, active, sketch, rendering, drawing, measure, assembly.draft, cageEd.session, skel.session, ghost]);
  const viewportUnderlays = useMemo(() => (routeGuideUnderlays.length ? [...underlaysShown, ...routeGuideUnderlays] : underlaysShown), [underlaysShown, routeGuideUnderlays]);
  const selBodies = useMemo(() => selectedBodies(selection).map(i => bodies[i]).filter(Boolean), [selection, bodies]);

  const edgeInspection = useNativeEdgeInspection({
    source: { doc, evaluated, docGeneration, workerSession, bodies, selection },
    enabled: fresh && !busy && shownDoc === doc && marker === null && !workerFailure
      && !drawing && !rendering && !section && !inPlace && !active && !bodyDrag && !ghost && !workingComparison
      && !routePanelOpen && !halvesShownRef.current && viewBodies === drawnBodies && sameMeshes(drawnBodies, bodies),
    overlaysEnabled: !printEnabled && !camEnabled && !measure && !directSel.length && !instanceSel.length && !isolatedInstances && !stepsDisp?.opaque
      && !assembly.draft && !sketch && !cageEd.session && !skel.session && !inPlace && editNode === null,
    engine, openIntent, shownDocNow, ownsEvaluatedSource,
  });
  const directCurveId = poleEditor.objectId;
  const directCurveVisible = !!directCurveId && !workerFailure && !printEnabled && !camEnabled &&
    !drawing && !rendering && !section && !inPlace && !active && !ghost && !workingComparison &&
    !routePanelOpen && !routeVisualDoc && !measure && !instanceSel.length && !isolatedInstances && !stepsDisp?.opaque &&
    !assembly.draft && !sketch && !cageEd.session && !skel.session && marker === null && shownDoc === doc && !poleEditor.dragging &&
    viewportDirect.some(item => item.id === directCurveId && item.kind === 'curve');
  const directCurvature = useDirectCurveCurvature(docGeneration, directCurveId, directCurveVisible, doc.direct, D?.measureDirectCurveCurvature);

  const { clearanceReason, clearanceDisplay, clearanceLabels } = useClearancePreview({
    model: { doc, bodies, marker, fresh, instanceBodies, instanceSources }, editing: { rendering, drawing, sketch, active, previewBodies, ghost, assembly, cageEd, skel },
    display: { viewAnalysis, scalarMaps, mouldShown, directShown, section, instancePreview },
    pose: { instancePoseMap, instDrag, dragTransforms, animatedOffsets, shownBodies, instancesPlaced }, settings: { clearanceEnabled, clearanceNear, isolatedInstances },
  });
  const { printOptions, printReason, printWarnings, printScopeHint, printState, printDisplay, camReason, camState, camDisplay, patchCam } = useManufacturingPreviews({
    model: { doc, bodies, fresh, refShown }, editing: { rendering, drawing, sketch, active, previewBodies, ghost, assembly, cageEd, skel, bodyDrag },
    display: { viewAnalysis, scalarMaps, mouldShown, directShown, section }, print: { printEnabled, printing }, cam: { camEnabled, camOptions, setCamOptions },
  });
  const { pmiReason, pmiSheet, pmiItems, pmiSelected, pickAnnotation } = usePmiPreview({
    model: { doc, evaluated, bodies, engine, fileName, generation: docGeneration },
    editing: { rendering, drawing, sketch, active, cageEd, skel }, settings: { printEnabled, camEnabled, pmiEnabled },
    selection: { setInstanceSel, setDirectSel, setSelection },
  });
  useEffect(() => { if (import.meta.env.DEV) (window as unknown as { __studioCam: () => unknown }).__studioCam = () => ({ reason: camReason, stage: camState.stage, error: camState.error, display: camDisplay }); }, [camReason, camState.stage, camState.error, camDisplay]);

  const viewDisplay = useSceneDisplayMode({
    draggingInstance: !!instancePreview, assemblyEdit: !!assembly.draft, outsideModel: rendering || drawing,
    analysisOverlay: !!(viewAnalysis || scalarMaps?.length || mouldShown),
    directOverlay: !!(viewportDirect.length || (ghost && proposalOverlay)),
    editorActive: !!(sketch || cageInputActive || skel.tool || active || regions.length),
    sectionClipped: !!sectionClip, hasInstances,
  });
  const { displayScopeReason, effectiveDisplayMode } = viewDisplay.controls;
  const isolationSelection = snapshotInstanceIsolation(hostsOf(instanceSel), instancesPlaced);
  const isolationBodySelection = useMemo(() => {
    if (displayScopeReason) return undefined;
    const keys = [...new Set(
      selectedBodies(selection)
        .filter(i => shownBodies[i] && !hiddenBodies.has(i) && !docGhostBodies.has(i))
        .map(i => shownBodies[i].key),
    )];
    return keys.length ? keys : undefined;
  }, [displayScopeReason, selection, shownBodies, hiddenBodies, docGhostBodies]);
  const isolationReason = displayScopeReason ? 'Isolate selection is available with ordinary solids in Model view.'
    : !isolationSelection && !isolationBodySelection ? 'Select a visible body or placed instance to isolate.' : undefined;

  const toggleIsolateSelection = useCallback(() => {
    if (isolatedInstances?.length || isolatedBodyKeys?.length) {
      setIsolatedInstances(undefined);
      setIsolatedBodyKeys(undefined);
      return;
    }
    if (displayScopeReason || (!isolationSelection?.length && !isolationBodySelection?.length)) return;
    setIsolatedInstances(isolationSelection);
    setIsolatedBodyKeys(isolationBodySelection);
  }, [isolatedInstances, isolatedBodyKeys, displayScopeReason, isolationSelection, isolationBodySelection, setIsolatedInstances, setIsolatedBodyKeys]);

  const lastHiddenInstBodiesRef = useRef(new Map<string, BodyResult[]>());
  useEffect(() => {
    for (const [id, entry] of instanceBodies) {
      if (entry.bodies.length) lastHiddenInstBodiesRef.current.set(id, entry.bodies);
    }
  }, [instanceBodies]);

  const hiddenCursorInstances = useMemo<HiddenCursorCandidateInstance[]>(() => {
    const out: HiddenCursorCandidateInstance[] = [];
    for (const inst of doc.instances ?? []) {
      const effectiveLooks = instanceLooks.get(inst.id);
      const anyRawLookHiddenOrGhost = Object.values(inst.looks ?? {}).some(l => l.hidden || l.ghost);
      const anyEffectiveLookHiddenOrGhost = effectiveLooks
        ? Array.from(effectiveLooks.values()).some(l => l.hidden || l.ghost)
        : false;
      if (!inst.hidden && !inst.ghost && !anyRawLookHiddenOrGhost && !anyEffectiveLookHiddenOrGhost) continue;
      const candidateBodies = instanceBodies.get(inst.id)?.bodies ?? lastHiddenInstBodiesRef.current.get(inst.id);
      if (!candidateBodies?.length) continue;
      out.push({
        id: inst.id,
        name: inst.name,
        bodies: candidateBodies,
        looks: effectiveLooks,
        hidden: inst.hidden,
        ghost: inst.ghost,
      });
    }
    return out;
  }, [doc.instances, instanceBodies, instanceLooks]);

  const peekHitStore = useMemo(() => createValueStore<HiddenCursorHit | null>(null), []);
  const setPeekHit = peekHitStore.set;
  useEffect(() => { setPeekHit(null); }, [doc, marker, setPeekHit]);
  useEffect(() => { if (!peekHiddenActive) setPeekHit(null); }, [peekHiddenActive, setPeekHit]);

  const restoreHiddenTarget = useCallback((hit: HiddenCursorHit) => {
    const current = docNow.current;
    const candidateInstanceBodies = hit.kind === 'instance-body'
      ? (instanceBodies.get(hit.instanceId)?.bodies ?? lastHiddenInstBodiesRef.current.get(hit.instanceId))
      : undefined;
    const plan = planHiddenTargetRestore({
      doc: current,
      hit,
      shownBodies,
      candidateInstanceBodies,
    });
    if (plan.kind === 'unavailable') {
      setToast({ title: plan.title, hint: plan.hint, detail: '' });
      setPeekHit(null);
      return;
    }
    if (plan.kind === 'body') {
      if (sketchSession.commitBodyVisibility(plan.doc)) {
        setToast({ title: plan.title, hint: plan.hint, detail: '' });
      }
      setPeekHit(null);
      return;
    }
    if (commitInstances(plan.doc.instances ?? [])) {
      setToast({ title: plan.title, hint: plan.hint, detail: '' });
    }
    setPeekHit(null);
  }, [docNow, shownBodies, instanceBodies, sketchSession, commitInstances, setToast, setPeekHit]);

  const restoreHiddenUnderCursor = useCallback(() => {
    const hit = viewport.current?.findHiddenUnderCursor() ?? null;
    if (!hit) {
      setToast({ title: 'No hidden or ghost body under cursor', hint: 'Hover over a hidden or ghost part and press Alt+H.', detail: '' });
      return;
    }
    restoreHiddenTarget(hit);
  }, [restoreHiddenTarget, setToast]);

  const togglePeekHidden = useCallback(() => {
    setPeekHiddenActive(prev => {
      const next = !prev;
      setPeekHit(next ? (viewport.current?.findHiddenUnderCursor() ?? null) : null);
      return next;
    });
  }, [setPeekHiddenActive]);

  const keyboardPeekHeldRef = useRef(false);
  const peekFromKeyboard = useCallback((on: boolean) => {
    if (on) {
      keyboardPeekHeldRef.current = true;
      setPeekHiddenActive(true);
      setPeekHit(viewport.current?.findHiddenUnderCursor() ?? null);
    } else if (keyboardPeekHeldRef.current) {
      keyboardPeekHeldRef.current = false;
      setPeekHiddenActive(false);
      setPeekHit(null);
    }
  }, [setPeekHiddenActive]);

  viewActionsRef.current = { restoreHiddenUnderCursor, peekFromKeyboard, togglePeekHidden, toggleIsolateSelection };

  const bodyNames = useMemo(
    () => (cageInputActive ? cageEd.shown(shownBodies) : viewBodies).map(b => bodyName(namesDoc, b)),
    [cageInputActive, cageEd, shownBodies, viewBodies, namesDoc],
  );

  const pickSelectOtherCandidate = useCallback((candidate: SelectOtherCandidate, additive: boolean) => {
    setSelectOther(null);
    setSelectOtherHover(null);
    if (candidate.hidden && candidate.bodyIndex !== undefined && candidate.bodyKey) {
      restoreHiddenTarget(
        candidate.kind === 'instance-face' && candidate.instanceId
          ? {
              kind: 'instance-body',
              instanceId: candidate.instanceId,
              bodyIndex: candidate.bodyIndex,
              bodyKey: candidate.bodyKey,
              state: 'hidden',
              distance: candidate.depth,
              point: candidate.worldPoint,
              name: candidate.instanceName,
            }
          : {
              kind: 'body',
              bodyIndex: candidate.bodyIndex,
              bodyKey: candidate.bodyKey,
              state: 'hidden',
              distance: candidate.depth,
              point: candidate.worldPoint,
            },
      );
    }
    if (candidate.kind === 'body' && candidate.bodyIndex !== undefined) {
      setDirectSel([]);
      setInstanceSel([]);
      setPick(candidate.worldPoint);
      setSelection(prev => {
        const bi = candidate.bodyIndex!;
        if (!additive) return { faces: [], edges: [], bodies: [bi] };
        const list = selectedBodies(prev);
        return { faces: [], edges: [], bodies: list.includes(bi) ? list.filter(x => x !== bi) : [...list, bi] };
      });
      return;
    }
    if (candidate.kind === 'face' && candidate.bodyIndex !== undefined && candidate.faceIndex !== undefined) {
      const body = viewBodiesRef.current[candidate.bodyIndex] ?? bodiesRef.current[candidate.bodyIndex];
      if (candidate.hidden) {
        setDirectSel([]);
        setInstanceSel([]);
        setPick(candidate.worldPoint);
        setSelection(prev => {
          const hit = { body: candidate.bodyIndex!, face: candidate.faceIndex! };
          if (!additive) return { faces: [hit], edges: [], bodies: [] };
          const has = prev.faces.some(f => f.body === hit.body && f.face === hit.face);
          return { ...emptySel, faces: has ? prev.faces.filter(f => f.body !== hit.body || f.face !== hit.face) : [...prev.faces, hit], edges: prev.edges };
        });
      } else {
        onPick({ face: { body: candidate.bodyIndex, face: candidate.faceIndex }, edge: null, faceMesh: body?.mesh, point: candidate.worldPoint }, additive);
      }
      return;
    }
    if (candidate.kind === 'edge' && candidate.bodyIndex !== undefined && candidate.edgeIndex !== undefined) {
      const body = viewBodiesRef.current[candidate.bodyIndex] ?? bodiesRef.current[candidate.bodyIndex];
      if (candidate.hidden) {
        setDirectSel([]);
        setInstanceSel([]);
        setPick(candidate.worldPoint);
        setSelection(prev => {
          const hit = { body: candidate.bodyIndex!, edge: candidate.edgeIndex! };
          if (!additive) return { faces: [], edges: [hit], bodies: [] };
          const has = prev.edges.some(e => e.body === hit.body && e.edge === hit.edge);
          return { ...emptySel, faces: prev.faces, edges: has ? prev.edges.filter(e => e.body !== hit.body || e.edge !== hit.edge) : [...prev.edges, hit] };
        });
      } else {
        onPick({ face: null, edge: { body: candidate.bodyIndex, edge: candidate.edgeIndex }, edgeMesh: body?.mesh, point: candidate.worldPoint }, additive);
      }
      return;
    }
    if (candidate.kind === 'vertex' && candidate.bodyIndex !== undefined && candidate.vertexAt) {
      onPick({ face: null, edge: null, vertex: { body: candidate.bodyIndex, at: candidate.vertexAt }, point: candidate.worldPoint }, additive);
      return;
    }
    if (candidate.kind === 'instance-face' && candidate.instanceId && candidate.bodyIndex !== undefined && candidate.faceIndex !== undefined) {
      const inst = viewportInstances.find(it => it.id === candidate.instanceId) ?? hiddenCursorInstances.find(it => it.id === candidate.instanceId);
      onPick({
        face: null,
        edge: null,
        point: candidate.worldPoint,
        instance: candidate.instanceId,
        instanceFace: { body: candidate.bodyIndex, face: candidate.faceIndex },
        instanceMesh: inst?.bodies[candidate.bodyIndex]?.mesh,
      }, additive);
    }
  }, [bodiesRef, hiddenCursorInstances, onPick, restoreHiddenTarget, setDirectSel, setInstanceSel, setPick, setSelection, viewBodiesRef, viewportInstances]);

  const browserPlacement = BROWSER_PLACEMENT;
  const dockEdge = dockHidden || dockDocked ? 0 : (layout.dockSheet ? layout.dockWidth : 0);
  const historyLeft = HISTORY_LEFT_RAIL;
  const historyLayout = useFeatureHistoryLayout({
    nodes: doc.nodes, marker, sketching: !!sketch, commandActive: !!active, rendering: rendering || drawing,
    left: historyLeft, strip: dockEdge,
  });
  const midpointReview = midpointSketch.currentReview();
  const insetReview = insetRelink.currentReview();
  useEffect(() => {
    if (!(bomOpen || libraryOpen || paramsOpen || routePanelOpen || stepAsk || midpointReview || insetReview)) return;
    if (!dockDocked) layout.setDockSheet(true);
    else if (layout.dockCollapsed) layout.setDockCollapsed(false);
  }, [dockDocked, bomOpen, libraryOpen, paramsOpen, routePanelOpen, stepAsk, midpointReview, insetReview, layout.setDockSheet, layout.dockCollapsed, layout.setDockCollapsed]);

  const prevWorkspaceForDockRef = useRef<StudioWorkspace>(workspace);
  useEffect(() => {
    const prev = prevWorkspaceForDockRef.current;
    prevWorkspaceForDockRef.current = workspace;
    if (!shouldAutoExpandDockForWorkspace(prev, workspace)) return;
    if (!dockDocked) layout.setDockSheet(true);
    else if (layout.dockCollapsed) layout.setDockCollapsed(false);
  }, [workspace, dockDocked, layout.setDockSheet, layout.dockCollapsed, layout.setDockCollapsed]);

  const inspectActive = measure !== null || interference.result !== null;
  const prevInspectForDockRef = useRef<boolean>(inspectActive);
  useEffect(() => {
    const prev = prevInspectForDockRef.current;
    prevInspectForDockRef.current = inspectActive;
    if (!shouldAutoExpandDockForInspect(prev, inspectActive)) return;
    if (!dockDocked) layout.setDockSheet(true);
    else if (layout.dockCollapsed) layout.setDockCollapsed(false);
  }, [inspectActive, dockDocked, layout.setDockSheet, layout.dockCollapsed, layout.setDockCollapsed]);

  const cageActive = cageEd.session !== null;
  const prevCageForDockRef = useRef<boolean>(cageActive);
  useEffect(() => {
    const prev = prevCageForDockRef.current;
    prevCageForDockRef.current = cageActive;
    if (!shouldAutoExpandDockForInspect(prev, cageActive)) return;
    if (!dockDocked) layout.setDockSheet(true);
    else if (layout.dockCollapsed) layout.setDockCollapsed(false);
  }, [cageActive, dockDocked, layout.setDockSheet, layout.dockCollapsed, layout.setDockCollapsed]);

  const bodyRevealOpenIntent = openIntent.current;
  const browserActions = useBrowserActions({
    model: { doc, evaluated, bodies, generation: docGeneration, workerSession, openIntent: bodyRevealOpenIntent },
    instances: { entries: instanceBodies, sources: instanceSources },
    selection: { model: selection, instances: instanceSel, direct: directSel, selectBodies: indices => { setDirectSel([]); setInstanceSel([]); setSelection({ faces: [], edges: [], bodies: indices }); } },
    browser: { open: browserOpen, setOpen: setBrowserOpen },
    history: { switchWhenReady: workspaceModeExit.switchWhenReady, readFeatureDraft: readFeatureTransitionDraft, cutIntent: cutSourceIntent, select: setSelection, openEditor: setEditNode },
    conditions: {
      currentModel: fresh && !busy && !workerFailure && shownDoc === doc && marker === null,
      editing: !!(active || sketch || editNode !== null || instanceEdit || renaming || parameterEdit || assembly.draft || cutDraft),
      editingRevealOnly: !!(cageEd.session || skel.session),
      limitedModelView: !!(inPlace || section || measure || previewMode !== 'none' || pmiEnabled || routePanelOpen || stepsDisp || ghost || workingComparison),
      limitedRevealView: !!(rendering || drawing || printEnabled || camEnabled || isolatedInstances),
      limitedIsolationView: !!displayScopeReason, showingVariant: !!variants.showing,
      dragging: !!(bodyDrag || instDrag || poleEditor.dragging || sectionDragFrom || dragCmd.current),
      dialogPending: () => !!(project.opening() || workspaceModeExit.pending || askDiscard || palette || cascade || flatPatternOpen || cutListView || stepAsk || stlAsk),
    },
    isolation: {
      ids: isolatedInstances, setIds: setIsolatedInstances, hasActiveMode: () => !!(activeStore.get() || shownVariant.current),
      onInputBlocked: () => setToast({ title: 'Isolation unchanged', hint: 'Press Tab or click outside the current field before adding a part. Its draft has been kept.', detail: '' }),
    },
    isCurrent: () => docNow.current === doc && evaluatedRef.current === evaluated && openIntent.current === bodyRevealOpenIntent &&
      workerSessionNow.current === workerSession && !project.opening() && !dragCmd.current,
  });
  expandBrowserAncestorsRef.current = browserActions.reveal.openAncestors;

  const insetSource = createInsetSourceReview({
    model: { doc, evaluated, ctx, editNode },
    owner: { doc: docNow, evaluated: evaluatedRef, open: openIntent, worker: workerSessionNow, work: workOwnership, footprint: footprintState, commandRunning: () => !!activeStore.get() },
    preview: { engine, nextRevision: () => revision.current++, start: insetRelink.start, cancelNativeReview },
    changes: { canChangeDocument, commit: next => commit(next, false, false, true), onNotice: setToast, focusHistory: historyLayout.focusStep },
  });
  const parameterActions = createStudioParameterActions({
    model: { doc, evaluated, bodies, fresh, massReady, hasReferenceProblems: refProblems.length > 0 },
    owner: { scope: acceptanceScope, document: () => docNow.current, work: () => workOwnership.current, showingVariant: () => !!shownVariant.current },
    edit: { current: parameterEdit, nextRequest: () => ++parameterRequest.current, stage: setParameterEdit },
    evidence: evaluationEvidence, canChangeDocument, commit: next => { const prevDoc = docNow.current; const ok = commit(next, false); if (ok) recordEditDiffRef.current(prevDoc, next, 'parameter'); }, notice: setToast,
  });
  const drivenState = useMemo(() => evaluateDrivenDimensionsFromBodies(doc, bodies, resolveSketchDims), [doc, bodies]);
  const effectiveParameters = useMemo(() => Object.keys(drivenState.values).length ? { ...doc.parameters, ...drivenState.values } : doc.parameters, [doc.parameters, drivenState.values]);
  const [highlightedUsage, setHighlightedUsage] = useState<{ parameter: string; nodeIndex: number } | null>(null);
  const [highlightedReaders, setHighlightedReaders] = useState<{
    parameter: string;
    nodeIndices: readonly number[];
    instanceIds: readonly string[];
    bodyKeys: readonly string[];
  } | null>(null);
  const submitDriven = useCallback((next: Pick<StudioDoc, 'drivenDimensions' | 'nodes'>) => {
    if (!canChangeDocument()) return;
    const nextDoc: StudioDoc = { ...doc, nodes: next.nodes };
    if (next.drivenDimensions && Object.keys(next.drivenDimensions).length) nextDoc.drivenDimensions = next.drivenDimensions;
    else delete nextDoc.drivenDimensions;
    commit(nextDoc, false);
  }, [doc, canChangeDocument, commit]);
  const selectParameterUsage = useCallback((usage: ParameterUsage | ParameterReader, parameterName: string) => {
    const readerNodeIndex = usage.nodeIndex;
    const bodyKeys = 'affectedBodyKeys' in usage && usage.affectedBodyKeys?.length
      ? usage.affectedBodyKeys
      : (usage.bodyKey ? [usage.bodyKey] : []);
    const bodyIndices = bodyKeys
      .map(key => bodies.findIndex(b => b.key === key))
      .filter(i => i >= 0);
    const instIds = 'affectedInstanceIds' in usage && usage.affectedInstanceIds?.length
      ? usage.affectedInstanceIds
      : ('instanceId' in usage && usage.instanceId ? [usage.instanceId] : []);

    setHighlightedUsage(readerNodeIndex !== undefined ? { parameter: parameterName, nodeIndex: readerNodeIndex } : null);
    setHighlightedReaders({
      parameter: parameterName,
      nodeIndices: readerNodeIndex !== undefined ? [readerNodeIndex] : [],
      instanceIds: instIds,
      bodyKeys,
    });
    if (bodyKeys.length) {
      setExpanded(prev => [...new Set([...prev, ...bodyKeys])]);
    }
    const isFreeSketch = readerNodeIndex !== undefined
      && (doc.nodes[readerNodeIndex]?.kind === 'sketch' || doc.nodes[readerNodeIndex]?.kind === 'driven-sketch')
      && !bodyIndices.length;

    if (bodyIndices.length || isFreeSketch) {
      setDirectSel([]);
      setInstanceSel([...instIds]);
      setSelection({
        ...emptySel,
        bodies: bodyIndices,
        ...(isFreeSketch && readerNodeIndex !== undefined ? { sketches: [readerNodeIndex] } : {}),
      });
      setToast({
        title: `${parameterName} used by ${usage.label}`,
        hint: `Field${usage.fields.length > 1 ? 's' : ''}: ${usage.fields.join(', ')}`,
        detail: '',
      });
      return;
    }
    if (instIds.length) {
      setDirectSel([]);
      setSelection(emptySel);
      setInstanceSel([...instIds]);
      setToast({
        title: `${parameterName} used by ${usage.label}`,
        hint: `Field${usage.fields.length > 1 ? 's' : ''}: ${usage.fields.join(', ')}`,
        detail: '',
      });
      return;
    }
    if (readerNodeIndex !== undefined) {
      setEditNode(readerNodeIndex);
    } else {
      setToast({
        title: `${parameterName} used by ${usage.label}`,
        hint: `Field${usage.fields.length > 1 ? 's' : ''}: ${usage.fields.join(', ')}`,
        detail: '',
      });
    }
  }, [bodies, doc.nodes, setDirectSel, setEditNode, setExpanded, setInstanceSel, setSelection, setToast]);
  const selectAllParameterUsages = useCallback((report: ParameterUsageReport) => {
    const bodyIndices = report.affectedBodyKeys
      .map(key => bodies.findIndex(b => b.key === key))
      .filter(i => i >= 0);
    const freeSketchIndices = report.affectedSketchIndices.filter(idx => freeSketches.includes(idx));
    setHighlightedUsage(report.affectedNodeIndices.length ? { parameter: report.parameter, nodeIndex: report.affectedNodeIndices[0] } : null);
    setHighlightedReaders({
      parameter: report.parameter,
      nodeIndices: report.affectedNodeIndices,
      instanceIds: report.affectedInstanceIds,
      bodyKeys: report.affectedBodyKeys,
    });
    if (report.affectedBodyKeys.length) {
      setExpanded(prev => [...new Set([...prev, ...report.affectedBodyKeys])]);
    }
    setDirectSel([]);
    setInstanceSel([...report.affectedInstanceIds]);
    setSelection({
      ...emptySel,
      bodies: bodyIndices,
      sketches: freeSketchIndices,
    });
    const summaryParts = [
      bodyIndices.length ? `${bodyIndices.length} bod${bodyIndices.length === 1 ? 'y' : 'ies'}` : '',
      freeSketchIndices.length ? `${freeSketchIndices.length} sketch${freeSketchIndices.length === 1 ? '' : 'es'}` : '',
      report.affectedInstanceIds.length ? `${report.affectedInstanceIds.length} instance${report.affectedInstanceIds.length === 1 ? '' : 's'}` : '',
    ].filter(Boolean);
    setToast({
      title: `${report.parameter}: ${report.all.length} reader${report.all.length === 1 ? '' : 's'} selected`,
      hint: summaryParts.join(', ') || `${report.affectedNodeIndices.length} feature${report.affectedNodeIndices.length === 1 ? '' : 's'} highlighted`,
      detail: '',
    });
  }, [bodies, freeSketches, setDirectSel, setExpanded, setInstanceSel, setSelection, setToast]);

  autoFinishSketchForLaunchRef.current = (cmd, initial) => {
    if (!sketch) return false;
    if (cmd.id === 'sketch' || cmd.action === 'sketch' || cmd.id === 'sketch3d' || cmd.id === 'sketch-at-midpoint' || cmd.id === 'project-to-sketch') {
      return false;
    }
    setPalette(false);
    sketchSession.finishSketch({
      ...(cmd.id === 'thin-extrude' ? { allowOpen: true } : {}),
      onFinished: outcome => {
        setPendingSketchLaunch({
          cmd,
          initial,
          empty: outcome.empty,
          expectedDoc: outcome.nextDoc,
          sketchIndex: outcome.sketchIndex,
        });
      },
    });
    return true;
  };

  useEffect(() => {
    if (!pendingSketchLaunch || sketch || doc !== pendingSketchLaunch.expectedDoc || doc !== docNow.current) return;
    if (!pendingSketchLaunch.empty && (!fresh || busy)) return;
    if (workEditRefusal(workOwnership.current, acceptanceScope, workCompletion.current)) return;
    const pending = pendingSketchLaunch;
    setPendingSketchLaunch(null);
    const launched = startRef.current(pending.cmd, pending.initial);
    if (pending.empty) {
      setToast({
        title: 'Empty sketch discarded',
        hint: launched ? `${pending.cmd.label} started.` : `${pending.cmd.label} was not started without a profile or face.`,
        detail: '',
      });
      return;
    }
    if (pending.sketchIndex !== undefined) {
      const idx = pending.sketchIndex;
      setToast({
        title: launched ? `Sketch ${idx + 1} auto-finished · ${pending.cmd.label}` : `Sketch ${idx + 1} auto-finished`,
        hint: launched ? 'Jump straight back to edit the sketch anytime.' : `${pending.cmd.label} needs an additional section or selection.`,
        detail: '',
        action: {
          label: 'Edit Sketch',
          run: () => {
            setToast(null);
            cancel();
            sketchSession.sketchActions.editSketch(idx, docNow.current);
          },
        },
      });
    }
  }, [pendingSketchLaunch, sketch, doc, fresh, busy, acceptanceScope, docState.workCompletionVersion, workOwnership, workCompletion, cancel, docNow, sketchSession.sketchActions, setToast]);
  const versionActions = createStudioVersionActions({
    bodies, owner: { doc: docNow, open: openIntent, projectOpening: project.opening },
    review: { canPrepareFace: marker === null && shownDoc === doc && !cutDraft, attach: approvalAttachmentsEnabled ? approvalAttachments.attach : undefined, openChat: () => setChat(true), evaluate: evaluateVersion },
    restore: { replace: replaceDoc, clearComparison: () => setCompareBase(null), setDirty, fit: () => viewport.current?.fit() },
    commit,
  });
  const { applyHoleOptions, applyBoxPreset, changeHudValue, setHudExpressionDraft, applyHud } = createCommandHudActions({
    commandDoc, activeStore, canChangeDocument, apply,
    preview: { retire: commandPreview.retire, typed: () => { lastTyped.current = Date.now(); handleDrag.current = null; }, publishValues: values => { hudValues.current = values; } },
    pending: commandApply, onNotice: setToast,
  });

  const loadHoleFastenerSizes = (owner: Active) => {
    const current = activeStore.get();
    if (!current || current.cmd !== owner.cmd || current.ctx !== owner.ctx || current.cmd.id !== 'hole' || !canChangeDocument()) return;
    const res = loadStarterCatalogKind(docNow.current, 'fastener-sizes');
    if ('error' in res) {
      setToast({ title: 'Could not load starter rows', hint: res.error, detail: '' });
      return;
    }
    commandApply.clearApply();
    commandPreview.retire();
    commit(res.doc);
    const nextCtx = { ...current.ctx, doc: res.doc };
    const nextValues = patchValues(current.cmd, nextCtx, current.values, { type: 'tapped' });
    hudValues.current = nextValues;
    setActive({ ...current, ctx: nextCtx, values: nextValues, preview: 'busy', error: undefined });
  };

  const featureDiagnostic = useFeatureDiagnostic({
    activeStore,
    doc,
    bodies,
    disabled: drawing || rendering,
    onChangeHudValue: changeHudValue,
    onSelect: setSelection,
    onOpenChat: () => setChat(true),
    onSendOutbox: setChatOutbox,
    onNotice: message => setToast({ title: message, hint: '', detail: '' }),
  });

  const aiRuntime = useAiRuntime();
  const [quickstartDismissed, setQuickstartDismissed] = useState(false);
  const [surfacedParams, setSurfacedParams] = useState<string[]>([]);
  const [chatPreviewDoc, setChatPreviewDoc] = useState<StudioDoc | null>(null);

  const chatAndHealth = useStudioChatAndHealth({
    doc, evaluated, bodies, instanceBodies, fresh, busy, modelUnavailable,
    sketch, drawing, rendering, active, readActive: activeStore.get, editNode,
    sketchIssue: sketchSession.sketchIssue, inPlace: !!inPlace, marker,
    viewport, viewBackend, effectiveDisplayMode, section, sectionLive, sectionExactShown,
    excludedSectionInstances, selection, instanceSel, directSel, workerFailure,
    rebuildStore, assemblyProblems: assembly.problems, refProblems,
    spec, specRunning, specStale, interferenceResult: interference.result, printWarnings,
    chatSelectionRef: chatSelection, undoNowRef: undoNow,
    commit, setSelection, setInstanceSel, setDirectSel, setChat, setChatOutbox, setToast,
    fileName, setFileName,
    onParametersSurfaced: (added, nextParameters) => {
      setSurfacedParams(prev => [...new Set([...added, ...prev])].filter(name => name in nextParameters));
    },
  });

  const documentEntry = createStudioDocumentEntryActions({
    sessionBlocked, switchWhenReady: workspaceModeExit.switchWhenReady, replace: replaceDoc,
    drafts: { cage: () => cageEdRef.current?.session ?? null, feature: () => commandDraft() ?? nodeEditorDraft.current },
    template: { setFileName, fit: () => viewport.current?.fit() },
    versions: { open: versionsOpen, toggle: () => setVersionsOpen(v => !v), cancelCandidateReview: cancelLocalCandidateReview },
  });

  const openLeftTab = useCallback((nextTab: LeftPanelTab) => {
    if (browserOpen && leftPanelTab === nextTab) {
      toggleBrowser();
      return;
    }
    setLeftPanelTab(nextTab);
    if (!browserOpen) setBrowserOpen(true);
  }, [browserOpen, leftPanelTab, setBrowserOpen, setLeftPanelTab, toggleBrowser]);

  const showLeftTab = useCallback((nextTab: LeftPanelTab) => {
    setLeftPanelTab(nextTab);
    if (!browserOpen) setBrowserOpen(true);
  }, [browserOpen, setBrowserOpen, setLeftPanelTab]);

  const selectQuickFitPreset = useCallback((presetId: Exclude<QuickFitPresetId, 'current'>, overrides?: Readonly<Record<string, number>>) => {
    const preset = quickFitPresetById(presetId);
    const built = overrides ? applyQuickFitOverrides(preset.build(), overrides) : preset.build();
    setQuickstartDismissed(true);
    setQuickFitPreset(presetId);
    documentEntry.chooseTemplate(built, null);
    setFileName(preset.fileName);
    setSurfacedParams(Object.keys(built.parameters));
  }, [documentEntry, setFileName, setQuickFitPreset]);

  const enterQuickFit = useCallback((presetId?: Exclude<QuickFitPresetId, 'current'>) => {
    setQuickstartDismissed(true);
    setWorkspace('Design');
    setQuickFitMode(true);
    if (presetId) {
      selectQuickFitPreset(presetId);
      return;
    }
    if (isInitialStarterWorkspace(docNow.current) || !Object.keys(docNow.current.parameters).length) {
      selectQuickFitPreset('enclosure');
    } else {
      setQuickFitPreset('current');
    }
  }, [docNow, selectQuickFitPreset, setQuickFitMode, setQuickFitPreset, setWorkspace]);

  const exitQuickFit = useCallback(() => {
    setQuickFitMode(false);
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('mode')) {
        url.searchParams.delete('mode');
        url.searchParams.delete('preset');
        for (const key of [...url.searchParams.keys()]) {
          if (key.startsWith('p.')) url.searchParams.delete(key);
        }
        window.history.replaceState({}, '', url.toString());
      }
    } catch { /* ignore history restrictions */ }
  }, [setQuickFitMode]);

  const resetQuickFit = useCallback(() => {
    if (quickFitPreset && quickFitPreset !== 'current') {
      selectQuickFitPreset(quickFitPreset);
    }
  }, [quickFitPreset, selectQuickFitPreset]);

  const copyQuickFitShareLink = useCallback((): boolean => {
    const shareUrl = buildQuickFitShareUrl(window.location.href, quickFitPreset, docNow.current.parameters);
    if (!shareUrl) {
      setToast({
        title: 'Share link unavailable',
        hint: 'Preset links only. Export .bcad or STEP to share this part.',
        detail: '',
      });
      return false;
    }
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(shareUrl).then(() => {
        setToast({ title: 'Share link copied', hint: 'Quick-Fit URL copied to clipboard.', detail: '' });
      }).catch(() => {
        setToast({ title: 'Quick-Fit URL', hint: shareUrl, detail: '' });
      });
    } else {
      setToast({ title: 'Quick-Fit URL', hint: shareUrl, detail: '' });
    }
    return true;
  }, [docNow, quickFitPreset, setToast]);

  const quickFitBooted = useRef(false);
  useEffect(() => {
    if (quickFitBooted.current) return;
    quickFitBooted.current = true;
    const parsed = parseQuickFitUrl(window.location.search);
    if (!parsed.active && !embedConfig.embed) return;
    setQuickstartDismissed(true);
    setQuickFitMode(true);
    const chosen = parsed.preset ?? (embedConfig.embed ? 'nema17' : 'enclosure');
    selectQuickFitPreset(chosen, parsed.paramOverrides);
  }, [embedConfig.embed, selectQuickFitPreset, setQuickFitMode]);

  const showQuickstart = !quickFitMode && !quickstartDismissed && workspace === 'Design' && isInitialStarterWorkspace(doc)
    && !sketch && !skel.session && !cageEd.session && !drawing && !rendering && !active && !palette && !help && !chat && !project.opening();
  const handleQuickstartPrompt = (prompt: string) => {
    setQuickstartDismissed(true);
    setChat(true);
    setChatOutbox({ id: Date.now(), text: prompt });
  };
  const handleQuickstartCard = (cardId: QuickstartCardId) => {
    setQuickstartDismissed(true);
    if (cardId === 'nema17') {
      const next = nema17BracketDoc();
      documentEntry.chooseTemplate(next, null);
      setFileName('NEMA-17 Bracket');
      setSurfacedParams(Object.keys(next.parameters));
      showLeftTab('specs');
      return;
    }
    if (cardId === 'enclosure') {
      const next = sensorEnclosureDoc();
      documentEntry.chooseTemplate(next, null);
      setFileName('Sensor Enclosure');
      setSurfacedParams(Object.keys(next.parameters));
      showLeftTab('specs');
      return;
    }
    if (cardId === 'blank-sketch') {
      if (replaceDoc(emptyDoc(), 'new-part')) {
        setSurfacedParams([]);
        setToast(null);
        requestAnimationFrame(() => {
          const sketchCmd = commands.find(command => command.id === 'sketch');
          if (sketchCmd) startRef.current(sketchCmd);
        });
      }
    }
  };
  const handleQuickstartDrop = (files: FileList) => {
    const file = files[0];
    if (!file) return;
    setQuickstartDismissed(true);
    if (file.type.startsWith('image/') || /\.(png|jpe?g|svg)$/i.test(file.name)) {
      referenceCanvases.dropFilesOnViewport([file]);
      return;
    }
    void open(file);
  };
  const handleViewportDropFiles = (files: readonly File[]) => {
    const cadFile = files.find(file => isCadOpenableFile(file.name));
    if (cadFile) {
      setQuickstartDismissed(true);
      void open(cadFile);
      return;
    }
    referenceCanvases.dropFilesOnViewport(files);
  };
  const activeSurfacedParams = surfacedParams.filter(name => name in doc.parameters);
  const handleQuickParameterChange = (name: string, value: number) => {
    if (doc.parameters[name] === value) return;
    parameterActions.submit({
      parameters: withParameters(doc, { [name]: value }).parameters,
      nodes: doc.nodes,
      configurations: doc.configurations,
    });
  };
  const recoveryActions = createStudioRecoveryActions({
    offer: recovery, pending: recoveryRequest, owner: { onOpenIntent: beginOpenIntent, currentOpenScope, isOpenCurrent },
    blocked: sessionBlocked, replace: next => replaceDoc(next, 'project') && docNow.current === next,
    dirtyDocument: () => (dirtyNow.current ? docNow.current : null), dismiss: dismissRecovery,
    setFileName, fit: () => viewport.current?.fit(), notice: setToast,
  });
  const canExportIges = !!doc.direct?.objects.some(object => !object.hidden);
  const exportIges = async () => {
    try {
      const { iges, report } = (await loadDirect()).directIGESReport(doc.direct!, fileName);
      downloadBytes(new TextEncoder().encode(iges), `${fileName}.igs`, 'model/iges');
      const curves = report.objects.filter(object => object.entity === 126).length;
      const surfaces = report.objects.filter(object => object.entity === 128).length;
      const truncated = report.objects.filter(object => object.directoryLabel !== object.id).length;
      const hints = [
        `${curves} curve${curves === 1 ? '' : 's'} (126) and ${surfaces} surface${surfaces === 1 ? '' : 's'} (128) in ${report.lengthUnit} (embedded in IGES 5.3).`,
        `Scope: ${report.geometryLossScope}.`,
        truncated ? `${truncated} object ID${truncated === 1 ? '' : 's'} truncated to 8-character IGES directory labels.` : null,
        `Unsupported / omitted: ${report.unsupported.join(', ')}, feature history and B-rep solids.`,
      ];
      setToast({ title: `IGES written: ${report.objects.length} entit${report.objects.length === 1 ? 'y' : 'ies'}`, hint: hints.filter(Boolean).join(' '), detail: '' });
    }
    catch (e) { setToast({ title: 'Could not write IGES', hint: e instanceof Error ? e.message : String(e), detail: '' }); }
  };
  const routeAvailable = !!doc.routeBundles?.length || (doc.direct?.objects.filter(object => {
    try { return !!D && D.geometryOf(doc.direct!, object).kind === 'curve'; } catch { return false; }
  }).length ?? 0) >= 2;
  const browserSummaryOpen = openIntent.current;
  const browserSummaryReady = fresh && !busy && !workerFailure && marker === null && shownDoc === doc
    && !inPlace && !doc.instances?.length && !doc.direct && !sketch && !active && !section && !chatRunning
    && !previewBodies && !workingComparison && !ghost && !project.opening();
  const browserProposalIdle = () => openIntent.current === browserSummaryOpen && ownsEvaluatedSource() &&
    !project.opening() && !inPlaceNow.current && !shownVariant.current && !nodeEditorDraft.current &&
    !activeStore.get() && !sectionRef.current && !parameterEditNow.current && !cageEdRef.current?.session &&
    !workEditRefusal(workOwnership.current, acceptanceScope, workCompletion.current);

  const openSkeletonEditor = useCallback((index: number) => {
    workspaceModeExit.switchWhenReady(() => {
      cancel();
      skel.begin(index);
      setSelection(emptySel);
      setInstanceSel([]);
      setDirectSel([]);
      setSkeletonSel([]);
      setEditNode(null);
    });
  }, [workspaceModeExit, cancel, skel, setSelection, setInstanceSel, setDirectSel, setSkeletonSel, setEditNode]);

  const [editingModelDim, setEditingModelDim] = useState<{ sketchIndex: number; key: string; error?: string | null } | null>(null);
  const modelDims = useMemo(() => {
    if (sketch || active || pendingSketchLaunch || drawing || rendering || (printEnabled && !printReason) || (camEnabled && !camReason)
      || cageInputActive || section || measure || skel.tool || modelUnavailable || variants.showing || inPlace) {
      return [] as ModelSketchDimCallout[];
    }
    return extractModelSketchDimensions(shownDoc, bodies, selection, editNode, marker, evaluated.nodes);
  }, [sketch, active, pendingSketchLaunch, drawing, rendering, printEnabled, printReason, camEnabled, camReason, cageInputActive, section, measure, skel.tool, modelUnavailable, variants.showing, inPlace, shownDoc, bodies, selection, editNode, marker, evaluated.nodes]);
  useEffect(() => {
    if (!editingModelDim) return;
    if (!modelDims.some(d => d.sketchIndex === editingModelDim.sketchIndex && d.key === editingModelDim.key)) {
      setEditingModelDim(null);
    }
  }, [editingModelDim, modelDims]);
  const openModelDim = useCallback((callout: ModelSketchDimCallout) => {
    setEditingModelDim({ sketchIndex: callout.sketchIndex, key: callout.key, error: null });
  }, []);
  const cancelModelDim = useCallback(() => {
    setEditingModelDim(null);
  }, []);
  const commitModelDim = useCallback((
    callout: ModelSketchDimCallout,
    raw: string,
    promotions?: readonly StagedDimensionPromotion[],
  ) => {
    const res = applyModelSketchDimensionEdit({
      doc,
      bodies,
      sketchIndex: callout.sketchIndex,
      dimKey: callout.key,
      rawInput: raw,
      extraParameters: effectiveParameters,
      promotions,
    });
    if (!res.ok) {
      setEditingModelDim({ sketchIndex: callout.sketchIndex, key: callout.key, error: res.error });
      return false;
    }
    commit(res.doc);
    setEditingModelDim(null);
    return true;
  }, [doc, bodies, effectiveParameters, commit]);

  const [pcbStepManifestState, setPcbStepManifestState] = useState<{ gen: number; manifest: PcbStepManifest | null }>({
    gen: docGeneration,
    manifest: null,
  });
  const [pcbFitSpecState, setPcbFitSpecState] = useState<{ gen: number; spec: PcbEnclosureFitSpec | null }>({
    gen: docGeneration,
    spec: null,
  });
  const [pcbFitOverlayEnabled, setPcbFitOverlayEnabled] = useState(true);
  const pcbStepManifest = doc.pcbFitBinding ? doc.pcbFitBinding.manifest : pcbStepManifestState.gen === docGeneration ? pcbStepManifestState.manifest : null;
  const pcbFitSpec = pcbFitSpecState.gen === docGeneration ? pcbFitSpecState.spec : null;
  const setPcbStepManifest = useCallback(
    (manifest: PcbStepManifest | null) => {
      if (docNow.current !== doc) throw new Error('The board changed while reading its manifest. Select the file again.');
      const binding = doc.pcbFitBinding;
      if (!binding) {
        setPcbStepManifestState({ gen: docGeneration, manifest });
        return;
      }
      const error = manifest && pcbPopulationManifestProblem(manifest, binding.revision, binding.boardProduct, binding.previousManifestId);
      if (error) throw new Error(error);
      if (!commit({ ...doc, pcbFitBinding: { ...binding, manifest } }, false, true, true)) {
        throw new Error('The current board cannot be edited.');
      }
    },
    [doc, docNow, docGeneration, commit],
  );
  const setPcbFitSpec = useCallback(
    (spec: PcbEnclosureFitSpec | null) => setPcbFitSpecState({ gen: docGeneration, spec }),
    [docGeneration],
  );
  const pcbRevision = usePcbRevisionController({
    doc,
    docGeneration,
    bodies,
    instanceBodies,
    placedBusy,
    manifest: pcbStepManifest,
    fitSpec: pcbFitSpec,
    engine,
    commit,
    onNotice: setToast,
  });

  const hud = null as ReactNode; // Constructed in App.tsx shell and passed into overlays/dock.

  const handleStepCameraInteract = useCallback(() => {
    cancelOpenFit();
    onStepCameraInteract();
  }, [cancelOpenFit, onStepCameraInteract]);
  const spacePanProps = useMemo(() => ({ heldRef: spaceHeldRef, usedRef: spaceUsedRef }), []);

  return {
    // Store & engine
    engine, viewport, revision, openIntent, layout, chat, setChat,
    // Document state
    doc, docNow, evaluated, evaluatedRef, shownDoc, namesDoc, bodies, bodiesRef, drawnBodies, shownBodies, viewBodies,
    fresh, busy, slow, lastMs, massReady, modelUnavailable, workerFailure, workerSession, workerSessionNow,
    fileName, setFileName, dirty, setDirty, docGeneration, marker, setMarker, markerNow, keepLaterOnRollback, setKeepLaterOnRollback, inPlace, inPlaceNow,
    askDiscard, setAskDiscard, parameterEdit, shownVariant, refProblems,
    // Selection & UI state
    selection, setSelection, instanceSel, setInstanceSel, directSel, setDirectSel,
    skeletonSel: evaluatedSkeletonSel, setSkeletonSel, skeletonItems, skeletonBounds, pickSkeleton, toggleSkeletonHidden, openSkeletonEditor,
    rowHoverStore, hoverBodyStore, setRowHover,
    renaming, setRenaming, expanded, setExpanded, selBodies,
    rendering, drawing, workspace, setWorkspace, leftPanelTab, setLeftPanelTab, openLeftTab, showLeftTab,
    leftPanelWidth, leftPanelHidden, manufactureTab, selectManufactureTab,
    activeDomainPacks, toggleDomainPack, activateDomainPack,
    quickFitMode, quickFitPreset, enterQuickFit, exitQuickFit, selectQuickFitPreset, resetQuickFit, copyQuickFitShareLink,
    time, setTime, playing, setPlaying, turnFrom, ortho, setOrtho, fov, setFov, ao, setAo,
    viewBackend, setViewBackend, previewMode, choosePreview, clearanceNear, setClearanceNear,
    camOptions, pmiEnabled, setPmiEnabled, isolatedInstances, setIsolatedInstances,
    isolatedBodies, isolatedBodyKeys, setIsolatedBodyKeys, isolationBodySelection, isolationContextMode, setIsolationContextMode,
    peekHiddenActive, setPeekHiddenActive, peekHitStore, setPeekHit, hiddenCursorInstances, restoreHiddenTarget,
    restoreHiddenUnderCursor, togglePeekHidden, toggleIsolateSelection,
    docGhostBodies, bodyOpacities, viewportGhost,
    analysis, setAnalysis, surfaceAnalysisSettings, setSurfaceAnalysisSettings, viewAnalysis, mapKind, setMapKind, mouldResult, mouldSpread, setMouldSpread,
    inertiaAt, setInertiaAt, showBox, setShowBox, menu, setMenu, benchCloud,
    selectOther, setSelectOther, selectOtherHover, setSelectOtherHover, openSelectOther, pickSelectOtherCandidate, bodyNames,
    paramsOpen, setParamsOpen, libraryOpen, setLibraryOpen, bomOpen, setBomOpen,
    rebuildOpen, setRebuildOpen, variantsOpen, setVariantsOpen, versionsOpen, cutListView, setCutListView,
    help, setHelp, palette, setPalette, historyOpen, setHistoryOpen, failingOnly, setFailingOnly,
    decidedShown, setDecidedShown, browserOpen, toggleBrowser, theme, setTheme,
    pickFilter, setPickFilter, cyclePickFilter, dragSelectMode, setDragSelectMode, sharpEdgeAngle, setSharpEdgeAngle,
    snapStep, cycleSnapStep, contactStop, material, setMaterial,
    // Command, sketch, notices
    active, activeStore, setActive, sketch, setSketch, sketchGeneration, sketchModeButton,
    previewBodies, setPreviewBodies, chatPreviewDoc, setChatPreviewDoc, cutDraft, historyMenu, setHistoryMenu,
    objectSnapKinds, setObjectSnapKinds, toast, setToast, clearOwnedNotice,
    // Actions & controllers
    canChangeDocument, pushUndo, setDoc, commit, commitRender, commitPrintPreview, commitPrintDirection,
    commitDrawing, commitDirect, commitFitTables, commitInstances, commitParts, commitAssembly,
    stageFeatureCandidate, applyRoundedInsetEdit,
    start, startTool, cancel, apply, uploadFont, applyHoleOptions, loadHoleFastenerSizes, applyBoxPreset, changeHudValue, setHudExpressionDraft, applyHud,
    changeFillet, removeFilletEdge, locateFilletEdge, filletEndpointLocations, displayedFilletEndpoints,
    filletPickedEdgeHighlight, replacementEndpointLocations, historyEndpointLocations, publishFilletStations,
    toolDragStart, toolDragEnd, onSpot, placeOnFace,
    sketchSession, referenceCanvases, constraintInspection, usesNativeCrossings, crossingBodies, placedSketchSnaps, sketchGhost,
    editNode, setEditNode, nodeEditorDraft, reportNodeEditorDraft, openFromHistory, closeHistoryEditor,
    openHistoryFeature, readFeatureTransitionDraft, historyControls, historyLayout,
    deleteNode, separate, reorder, toggleSuppress, removeHistory, cascade, setCascade, deleteCascade, deleteSelection,
    workspaceModeExit, requestWorkspace, requestSketchWorkspace,
    project, versionsVisible, compareBase, setCompareBase, compareOverlay, editChangeDiff, evaluateVersion, checkpointReview,
    versionActions, candidateReview, candidateAvailable, hideCandidatePreview, toggleCandidatePreview,
    cancelLocalCandidateReview, decideTaskRunCandidate,
    open, save, makeVersion, saveShared, exportTaskRun, startTaskRun, stopTaskRun, refreshTaskRun,
    rebuildTaskRun, observeTaskRunStatus, openTaskRunCheckpoint, openTaskRunBaseline, readTaskRunApproval,
    checkWorkingApproval, prepareWorkingRepair, prepareTaskReplacement, reviewTaskRun,
    meshImport, editRepair, meshAsk, repairAsk, dxfAsk, setDxfAsk, confirmDxfImport, stage, stageProgress, evalProgress, stopStage, cancelWork,
    modelExports, stepAsk, stlAsk, askStlExport, exportStepFile, exportQuote, exportThreeMf,
    canExportIges, exportIges, exportSketchDxf, explodeTextNode,
    documentEntry, recovery, recoveryActions,
    startInPlace, finishInPlaceSession, cancelInPlaceSession,
    flatPattern, loadBendTable, setFlatView,
    variants, rebuildStore, parameterActions, drivenState, effectiveParameters, highlightedUsage, highlightedReaders, selectParameterUsage, selectAllParameterUsages, submitDriven,
    assembly, instanceBodies, sceneInstanceBodies, placedBusy, bearingEditor, instanceEdit, setInstanceEdit, cutEditor, deleteCut, patternEdit,
    insertPart, pickInstanceRow, editInstanceRow, stepsShown, openSteps, stepsPanel, stepsDisp, stepConnVisuals, onStepCameraInteract: handleStepCameraInteract,
    nestedPartPanel, faceDiagnosis, groupMoveBlocked, instDrag, instancePreview, coupledInstanceTransforms: effectiveCoupledTransforms, cpuInstanceSection, instGizmo,
    robotMotion, workspaceCloud,
    render, renderGeometryReady, renderShots, play, videoBusy, recordVideo, exportRenderVideo, exportImage,
    routePanelOpen, setRoutePanelOpen, routeAvailable, routeContext, routeViewDoc, routePhase,
    routeCreate, setRouteCreate, routeMove, routeSelected, routeError, routeGizmo,
    openRoute, discardRoute, discardRouteRef, setRoutePhase, changeRouteMove, selectRouteBundle,
    createRoute, previewRoute, applyRoute, detachRoute,
    poleEditor, directCurveVisible, directCurvature, bridge, directFill, viewportDirect, viewportUnderlays,
    cageInputActive, cageEd, sketch3dInputActive, skel,
    interference, measure, setMeasure, liveMeasurement, measurementReadouts, placedMeasureContext, placedMeasureContextReady,
    edgeInspection, vertexExtrude, matchBoxDimensions,
    commandDoc, ctx, discardFeatureDraft, retargetActiveSweep, replaceRevolveAxis, startRevolveAxisReplacement, editPivotFace,
    insetSource, insetRelink, insetReview, midpointSketch, midpointReview, cancelNativeReview,
    historyAlign, oppositeRadiusPreview, readAlignHistoryTargets,
    heldDraftFace, shellFaceEditor, shellFaceReplacement, finishEdgeEditor, edgeReplacement,
    discardDirectCandidateRef, bearingEditScope, ownsEvaluatedSource, nativeVertexReady,
    inspection, viewDisplay, effectiveDisplayMode, displayScopeReason, isolationSelection, isolationReason,
    animatedOffsets, bodyColors, bodyMaterials, bodyLookKeys, hiddenBodies, faceColors, placeSkip,
    scalarMaps, isoclines, mouldShown, mapLegend, mapUnavailableReason, mapNote, dfmSummary, mapScope, mapHoverOwner, mapHoverStore, setMapHover,
    simulationMode, setSimulationMode, simulationOutcome, simulationOverlayEnabled, setSimulationOverlayEnabled,
    digitalTwinSession, twinReplayIndex, setTwinReplayIndex,
    commitSimulationStudy, runSimulationSolve, clearSimulationResults,
    section, sectionViews, setSection, sectionHatchOn, setSectionHatchOn, sectionBox, sectionFacePick, setSectionFacePick,
    sectionClip, sectionLiveView, sectionHatchLines, sectionDrag, sketchSection, cameraEye,
    sectionExclusionControls, sectionVertex,
    viewportSelection, modelSelection, regions, threads, profiles,
    modelDims, editingModelDim, openModelDim, commitModelDim, cancelModelDim,
    gizmo, handles, dragTransforms,
    meshAssembly, viewportInstances, viewportPlacements, distanceMatePreview, placedPreviewEnabled,
    clearanceReason, clearanceDisplay, clearanceLabels,
    printEnabled, printing, printOptions, printReason, printWarnings, printScopeHint, printState, printDisplay,
    applyPrintFace, applyPrintFaceSelection, resetBodyPrintFace, printFaceControls, printPlacement, printPrinterControls, customPrinters,
    camEnabled, camReason, camState, camDisplay, patchCam,
    pmiReason, pmiSheet, pmiItems, pmiSelected, pickAnnotation,
    modelWheelZoom, quickMeasurement, navigationPreferences, mouseGesturePreferences, repeatShortcutPref,
    navPrefsOpen, setNavPrefsOpen, navPrefsTab, setNavPrefsTab, openPreferencesDialog, spacePanActive,
    spacePanProps,
    selectSketchTool, toggleSketchConstruction, repeatLastCommand, lastRepeatableTarget, repeatFeedback,
    invokeGestureCommand, gestureSlotAvailability,
    cursorSink, onCursor, freeSketches, innerSteps, pickProfile,
    browserPlacement, browserActions, referenceBrowser,
    refLocal, refErrors, refPending, keepoutVerdicts, spec, specRunning, specStale,
    setRequirement, answerQuestions, acceptAll, refTool, addDrawingFile, addReferenceFile,
    placeRef, removeRef, confirmBrief, refMarks, refChoices, referenceLabels,
    previewReference, settleRef, showRefChoices, referencePreview, clearReferencePreview, receiveReferenceLabels,
    proposals, ghost, proposalOverlay, proposalBusy, isStale, partEval, acceptIt, rejectIt,
    openProposals, decidedProposals, proposalReviewRecovery,
    chatColumnShown, dockHidden, dockDocked, dockEdge, historyLeft,
    chatRunning, setChatRunning, chatOutbox, setChatOutbox, chatRowFiles,
    reopenedTaskRun, decidedTaskRun, approvalAttachments, saveAcceptanceScope, reviewView,
    browserSummaryOpen, browserSummaryReady, browserProposalIdle,
    chatAndHealth,
    spatialPinPrompt,
    featureDiagnostic,
    aiRuntime,
    showQuickstart,
    setQuickstartDismissed,
    handleQuickstartPrompt,
    handleQuickstartCard,
    handleQuickstartDrop, handleViewportDropFiles,
    activeSurfacedParams,
    setSurfacedParams,
    handleQuickParameterChange,
    pcbStepManifest,
    setPcbStepManifest,
    pcbFitSpec,
    setPcbFitSpec,
    pcbFitOverlayEnabled,
    setPcbFitOverlayEnabled,
    pcbEnclosureFitReport: pcbRevision.pcbEnclosureFitReport,
    pcbFitValidity: pcbRevision.pcbFitValidity,
    pcbRevisionCandidate: pcbRevision.pcbRevisionCandidate,
    pcbRevisionBusy: pcbRevision.pcbRevisionBusy,
    pcbRevisionError: pcbRevision.pcbRevisionError,
    pcbRevisionResolution: pcbRevision.pcbRevisionResolution,
    pcbRevisionDiff: pcbRevision.pcbRevisionDiff,
    loadPcbRevisionFile: pcbRevision.loadPcbRevisionFile,
    loadPcbRevisionManifest: pcbRevision.loadPcbRevisionManifest,
    clearPcbRevisionCandidate: pcbRevision.clearPcbRevisionCandidate,
    setPcbRevisionTarget: pcbRevision.setPcbRevisionTarget,
    confirmPcbRevisionOriginOffset: pcbRevision.confirmPcbRevisionOriginOffset,
    setPcbRevisionComponentIdentity: pcbRevision.setPcbRevisionComponentIdentity,
    clearPcbRevisionResolution: pcbRevision.clearPcbRevisionResolution,
    applyPcbRevision: pcbRevision.applyPcbRevision,
    rerunPcbFitInspection: pcbRevision.rerunPcbFitInspection,
    embedConfig,
    hud,
  };
}

export type StudioSessionController = ReturnType<typeof useStudioSessionController>;
