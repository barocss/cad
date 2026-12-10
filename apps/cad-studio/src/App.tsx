import { Profiler, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { commands } from '@barocss/cad-model/app';
import { setBlobStore } from '@barocss/cad-model/engine/blobs';
import { boundsOf } from '@barocss/cad-model/engine/bounds';
import { fmt, prefixDoc } from '@barocss/cad-model/engine/doc';
import { isPersonRowFiles, revokePersonRowFiles } from '@barocss/cad-model/engine/rowFiles';
import { planeLabel } from '@barocss/cad-model/sketch/plane';
import { EMBED_CHANNEL, isAllowedEmbedOrigin, parseHostMessage, type EmbedChildToHost } from './app/embedMode';
import { filletType } from './app/filletFamily';
import { StudioInspectorColumn } from './app/controllers/StudioInspectorColumn';
import { StudioLeftPanel } from './app/controllers/StudioLeftPanel';
import { StudioStageOverlays } from './app/controllers/StudioStageOverlays';
import { useStudioSessionController } from './app/controllers/useStudioSessionController';
import { countRender, onBlockRender } from './devRenders';
import { ChatColumn } from './layout/ChatColumn';
import { Dock } from './layout/Dock';
import { PreviewSection } from './layout/PreviewSection';
import { DockTab, DockTabs } from '@/components/ui/inspector';
import { createStudioStore, StudioStoreProvider } from './state/store';
import { useVariantExplorer } from './state/useVariantExplorer';
import { indexedDbBlobStore } from './ui/blobStore';
import { Hud } from './ui/Hud';
import { ModelTools } from './ui/ModelTools';
import { NamedSectionViews } from './ui/NamedSectionViews';
import { StudioNoticeStack } from './ui/StudioNoticeStack';
import { StudioTopBar } from './ui/StudioTopBar';
import { sketchProfileSummary } from './ui/sketchSettledStatus';
import { TooltipLayer } from './ui/Tooltip';
import './ui/workspace-ia.css';
import { SceneViewport } from './viewport/SceneViewport';
import {
  buildPcbEnclosureFitOverlayDrawings,
  buildPcbEnclosureFitOverlayLabels,
  buildPcbRevisionDiffOverlayDrawings,
  buildPcbRevisionDiffOverlayLabels,
} from './viewport/pcbFitOverlay';
import { buildKicadPcbOverlayDrawings } from './viewport/pcbOverlay';
import { ViewportErrorBoundary } from './viewport/ViewportErrorBoundary';
import { buildConstructionPlaneVisuals } from './viewport/constructionPlanes';
import { useMcpLiveBridge } from './app/useMcpLiveBridge';
import { shouldShowCompactPreview } from './app/workspaceIa';
import { viewportRecoveryToast, type ViewportRecoveryNotice } from './viewport/viewportRecovery';

const EMPTY_PROFILES: never[] = [];
const EMPTY_MODEL_DIMS: never[] = [];

// (The recovery copy's blobs kept in this browser's IndexedDB: the store set before the studio reads or writes one — PKG-g2.)
setBlobStore(indexedDbBlobStore());

const ChatPanel = lazy(() => import('./ui/ChatPanel').then(m => ({ default: m.ChatPanel })));
const ModelExportDialogs = lazy(() => import('./files/ModelExportDialogs').then(m => ({ default: m.ModelExportDialogs })));
const StepExportPanel = lazy(() => import('./files/StepExportPanel').then(m => ({ default: m.StepExportPanel })));
const ProposalBrowser = lazy(() => import('./ui/ProposalBrowser').then(m => ({ default: m.ProposalBrowser })));
const QuickFitModeView = lazy(() => import('./ui/QuickFitModeView').then(m => ({ default: m.QuickFitModeView })));
const RouteBundlePanel = lazy(() => import('./ui/RouteBundlePanel').then(m => ({ default: m.RouteBundlePanel })));
const VariantExplorerOverlay = lazy(() => import('./ui/VariantExplorerOverlay').then(m => ({ default: m.VariantExplorerOverlay })));
const VariantParameterScrubber = lazy(() => import('./ui/VariantParameterScrubber').then(m => ({ default: m.VariantParameterScrubber })));
const VerificationLabsDrawer = lazy(() => import('./ui/VerificationLabsDrawer').then(m => ({ default: m.VerificationLabsDrawer })));

function StudioShell() {
  countRender('App');
  const c = useStudioSessionController();
  const {
    doc, evaluated, bodies, shownBodies, drawnBodies, viewBodies,
    fresh, busy, massReady, modelUnavailable, fileName, setFileName, dirty,
    marker, inPlace, engine, revision, viewport, editNode,
    instanceSel, directSel, selBodies, workspace, rendering, drawing, sketch, setSketch, sketchModeButton,
    leftPanelTab, openLeftTab, showLeftTab, activeDomainPacks, toggleDomainPack,
    quickFitMode, quickFitPreset, enterQuickFit, exitQuickFit, selectQuickFitPreset, resetQuickFit, copyQuickFitShareLink, embedConfig,
    active, activeStore, layout, chat, setChat, chatColumnShown, dockHidden, dockDocked, dockEdge, historyLeft, historyLayout, drivenState,
    open, save, saveShared, insertPart, documentEntry, historyControls, requestWorkspace, requestSketchWorkspace,
    sketchSession, referenceCanvases, workspaceModeExit, libraryOpen, setLibraryOpen,
    routeAvailable, routePanelOpen, setRoutePanelOpen, routeContext, openRoute,
    bomOpen, setBomOpen, rebuildOpen, setRebuildOpen, variantsOpen, setVariantsOpen,
    askStlExport, exportThreeMf, exportStepFile, modelExports, canExportIges, exportIges,
    robotMotion, chatAndHealth, featureDiagnostic, aiRuntime, inspection, modelWheelZoom, navigationPreferences, mouseGesturePreferences, spacePanActive, spacePanProps, setOrtho, setToast,
    selectSketchTool, toggleSketchConstruction, lastRepeatableTarget, invokeGestureCommand, gestureSlotAvailability,
    sectionLiveView, viewDisplay, setViewBackend, modelSelection,
    directCurvature, edgeInspection, displayedFilletEndpoints, filletPickedEdgeHighlight,
    constraintInspection, regions, threads, profiles,
    modelDims, editingModelDim, openModelDim, commitModelDim, cancelModelDim, effectiveParameters, shownDoc,
    cageInputActive, cageEd,
    routeGizmo, gizmo, distanceMatePreview, ghost, placedPreviewEnabled, instGizmo,
    poleEditor, skel, skeletonBounds, sectionDrag, handles, instancePreview, render, viewAnalysis,
    printDisplay, printEnabled, printReason, camDisplay, camEnabled, camReason,
    pmiItems, pmiSelected, pickAnnotation, viewportDirect, benchCloud, workspaceCloud,
    viewportUnderlays, animatedOffsets, dragTransforms, meshAssembly, viewportInstances, viewportPlacements,
    clearanceDisplay, displayScopeReason, stepsDisp, stepConnVisuals, onStepCameraInteract, openSteps, isolatedInstances, isolatedBodies, isolationContextMode,
    peekHiddenActive, peekHitStore, setPeekHit, hiddenCursorInstances, restoreHiddenTarget, docGhostBodies, bodyOpacities, viewportGhost,
    sectionClip, sectionVertex, viewportSelection, sectionHatchLines, scalarMaps, mapHoverOwner, setMapHover, hoverBodyStore,
    mouldShown, isoclines, proposalOverlay, compareOverlay, editChangeDiff, placeSkip, onSpot, placeOnFace,
    bodyColors, bodyMaterials, bodyLookKeys, faceColors, hiddenBodies, snapStep, contactStop, crossingBodies, placedSketchSnaps,
    objectSnapKinds, onCursor, showBox, measurementReadouts,
    ctx, variants, startTool, toolDragStart, toolDragEnd, browserOpen, commit,
    filletEndpointLocations, changeHudValue, setHudExpressionDraft, changeFillet, removeFilletEdge, locateFilletEdge,
    uploadFont, applyHoleOptions, loadHoleFastenerSizes, applyBoxPreset, applyHud, cancel,
    cancelLocalCandidateReview, cancelNativeReview, stepAsk, routeViewDoc, routePhase,
    routeCreate, setRouteCreate, routeMove, routeSelected, routeError, discardRouteRef,
    setRoutePhase, changeRouteMove, selectRouteBundle, createRoute, previewRoute, applyRoute,
    discardRoute, detachRoute, previewMode, choosePreview,
    printOptions, commitPrintPreview, commitPrintDirection, printState, printWarnings, printScopeHint, printFaceControls, printPlacement, printPrinterControls,
    camOptions, patchCam, camState, clearanceNear, setClearanceNear, clearanceReason, clearanceLabels,
    analysis, setAnalysis, surfaceAnalysisSettings, setSurfaceAnalysisSettings, mapKind, setMapKind, dfmSummary, printing, viewBackend, pmiEnabled, setPmiEnabled,
    pmiReason, pmiSheet, setMouldSpread,
    openProposals, decidedProposals, decidedShown, setDecidedShown, proposals, proposalReviewRecovery,
    project, parameterActions, handleQuickParameterChange, setPalette,
    browserSummaryOpen, browserSummaryReady, ownsEvaluatedSource, proposalBusy,
    browserProposalIdle, partEval, approvalAttachments, faceDiagnosis, reopenedTaskRun,
    decidedTaskRun, exportTaskRun, startTaskRun, stopTaskRun, refreshTaskRun, rebuildTaskRun,
    observeTaskRunStatus, openTaskRunCheckpoint, openTaskRunBaseline, readTaskRunApproval,
    checkWorkingApproval, prepareWorkingRepair, prepareTaskReplacement, saveAcceptanceScope,
    reviewTaskRun, reviewView, setChatRunning, chatRowFiles, setPreviewBodies, setChatPreviewDoc,
    chatOutbox, setChatOutbox, isStale, acceptIt, rejectIt, toast, recoveryActions, workerFailure,
  } = c;
  const mcpSelection = useMemo(() => ({
    fileName,
    bodies: c.selection.bodies,
    faces: c.selection.faces,
    edges: c.selection.edges,
    instances: instanceSel,
    direct: directSel,
  }), [fileName, c.selection.bodies, c.selection.faces, c.selection.edges, instanceSel, directSel]);
  const mcpLive = useMcpLiveBridge(open, setToast, { selection: mcpSelection });

  const variantExplorer = useVariantExplorer({
    doc,
    bodies,
    disabled: Boolean(quickFitMode || sketch || drawing || rendering || active || marker !== null || variants.showing),
    evaluatePart: partEval,
    commit,
    setPreviewBodies,
    showProposal: proposals.showProposal,
    onNotice: setToast,
  });

  const constructionPlanes = useMemo(
    () => buildConstructionPlaneVisuals(evaluated, active, editNode),
    [evaluated, active, editNode],
  );

  const activeFitReport = c.pcbFitOverlayEnabled && !c.pcbFitValidity?.stale ? c.pcbEnclosureFitReport : null;
  const activeRevisionDiff = c.pcbFitOverlayEnabled ? c.pcbRevisionDiff : null;
  const pcbDrawings = useMemo(
    () => [
      ...buildKicadPcbOverlayDrawings(doc),
      ...buildPcbEnclosureFitOverlayDrawings(activeFitReport),
      ...buildPcbRevisionDiffOverlayDrawings(activeRevisionDiff),
    ],
    [doc, activeFitReport, activeRevisionDiff],
  );
  const pcbFitLabels = useMemo(
    () => [
      ...buildPcbEnclosureFitOverlayLabels(activeFitReport),
      ...buildPcbRevisionDiffOverlayLabels(activeRevisionDiff),
    ],
    [activeFitReport, activeRevisionDiff],
  );
  const handleRecoveryNotice = useCallback(
    (next: ViewportRecoveryNotice) => setToast(current => viewportRecoveryToast(current, next)),
    [setToast],
  );
  const extraInstanceTransforms = useMemo(() => (
    c.coupledInstanceTransforms?.size && placeOnFace.instanceTransforms?.size
      ? new Map([...c.coupledInstanceTransforms, ...placeOnFace.instanceTransforms])
      : (c.coupledInstanceTransforms ?? placeOnFace.instanceTransforms ?? null)
  ), [c.coupledInstanceTransforms, placeOnFace.instanceTransforms]);
  const scenePoses = useMemo(() => ({
    poseStore: robotMotion.poseStore,
    explodeStore: robotMotion.explodeStore,
    jointTree: robotMotion.jointTree,
    bodies: drawnBodies,
    instancesPlaced: viewportPlacements,
    cpuInstanceSection: c.cpuInstanceSection,
    extraInstanceTransforms,
  }), [robotMotion.poseStore, robotMotion.explodeStore, robotMotion.jointTree, drawnBodies, viewportPlacements, c.cpuInstanceSection, extraInstanceTransforms]);
  const viewportBodies = useMemo(
    () => (cageInputActive ? cageEd.shown(shownBodies) : viewBodies),
    [cageInputActive, cageEd, shownBodies, viewBodies],
  );
  const connectionHighlights = useMemo(
    () => (stepConnVisuals && !displayScopeReason ? { instances: stepConnVisuals.partnerInstances, base: stepConnVisuals.partnerBase } : null),
    [stepConnVisuals, displayScopeReason],
  );
  const stepConnectionOverlay = useMemo(
    () => (stepConnVisuals && !displayScopeReason ? { segments: stepConnVisuals.segments, points: stepConnVisuals.points } : null),
    [stepConnVisuals, displayScopeReason],
  );
  const sketchSnaps = useMemo(() => ({
    twoPoint: sketchSession.twoPointSnap.input,
    extension: sketchSession.arcExtensionSnap.input,
    crossingBodies,
    placed: placedSketchSnaps,
    objectKinds: objectSnapKinds,
  }), [sketchSession.twoPointSnap.input, sketchSession.arcExtensionSnap.input, crossingBodies, placedSketchSnaps, objectSnapKinds]);
  const boundsBox = useMemo(() => {
    if (!fresh || !showBox) return null;
    const shown = selBodies.length ? selBodies : bodies;
    const box = shown.length ? boundsOf(shown) : null;
    return box ? { ...box, label: [0, 1, 2].map(k => fmt(Math.round((box.max[k] - box.min[k]) * 100) / 100)).join(' × ') } : null;
  }, [fresh, showBox, selBodies, bodies]);
  const viewportElement = (
    <ViewportErrorBoundary>
      <SceneViewport
      inspectionTransaction={inspection.transaction}
      onInspectionCamera={inspection.observeCamera}
      onUserCameraInteract={onStepCameraInteract}
      reverseWheelZoom={modelWheelZoom?.enabled}
      navigationPreferences={navigationPreferences.preferences}
      mouseGesturePreferences={mouseGesturePreferences.preferences}
      onInvokeGestureCommand={invokeGestureCommand}
      gestureSlotAvailability={gestureSlotAvailability}
      gestureLastCommandLabel={lastRepeatableTarget?.label ?? null}
      spacePan={spacePanProps}
      spacePanActive={spacePanActive}
      ref={viewport}
      onProjectionChange={setOrtho}
      onRecoveryNotice={handleRecoveryNotice}
      poses={scenePoses}
      liveSection={sectionLiveView}
      display={viewDisplay.viewport}
      onBackend={setViewBackend}
      modelUnavailable={modelUnavailable}
      bodies={viewportBodies}
      bodyNames={c.bodyNames}
      dragSelectMode={c.dragSelectMode}
      modelSelection={modelSelection}
      hoverBodyStore={hoverBodyStore}
      ghost={viewportGhost}
      docGhostBodies={docGhostBodies}
      bodyOpacities={bodyOpacities}
      sketch={sketch}
      sketchParameters={doc.parameters}
      curvatureComb={directCurvature.overlay ?? edgeInspection.comb}
      constructionPlanes={constructionPlanes}
      continuityLocation={edgeInspection.location}
      errorDiagnostic={featureDiagnostic.viewportDiagnostic}
      errorDiagnosticActions={featureDiagnostic.viewportActions}
      filletEndpoints={displayedFilletEndpoints}
      filletPickedEdgeHighlight={filletPickedEdgeHighlight}
      constraintInspection={constraintInspection}
      regions={regions}
      threads={threads}
      profiles={active ? EMPTY_PROFILES : profiles}
      modelDims={active ? EMPTY_MODEL_DIMS : modelDims}
      modelDimEdit={editingModelDim}
      modelDimParams={effectiveParameters}
      modelDimDoc={shownDoc}
      onOpenModelDim={openModelDim}
      onCommitModelDim={commitModelDim}
      onCancelModelDim={cancelModelDim}
      gizmo={cageInputActive ? cageEd.gizmo : routeGizmo ?? gizmo ?? (distanceMatePreview && ghost?.after && placedPreviewEnabled ? null : instGizmo) ?? poleEditor.gizmo}
      cage={cageInputActive ? cageEd.overlay : null}
      onPickCage={cageInputActive ? cageEd.onPick : undefined}
      tool={referenceCanvases.tool ?? skel.tool}
      canvases={referenceCanvases.viewportCanvases}
      tracePreview={referenceCanvases.tracePreview}
      onDropFiles={referenceCanvases.dropFilesOnViewport}
      skeletonBounds={skeletonBounds}
      handles={sectionDrag.length ? sectionDrag : handles}
      instancePreview={instancePreview}
      contactStopFeedback={contactStop.feedback}
      contactLinks={robotMotion.contactShown && robotMotion.motionContact ? robotMotion.motionContact.links : undefined}
      connectionHighlights={connectionHighlights}
      stepConnectionOverlay={stepConnectionOverlay}
      render={rendering ? render : null}
      analysis={rendering ? null : viewAnalysis}
      printDisplay={printDisplay}
      printActive={printEnabled && !printReason}
      camDisplay={camDisplay}
      camActive={camEnabled && !camReason}
      pcbDrawings={pcbDrawings}
      pcbFitLabels={pcbFitLabels}
      annotations={pmiItems}
      annotationSelected={pmiSelected}
      onPickAnnotation={pickAnnotation}
      direct={viewportDirect}
      directSelection={directSel}
      poles={poleEditor.poles}
      cloud={benchCloud ?? workspaceCloud}
      underlays={viewportUnderlays}
      pickedPole={poleEditor.controls.selected}
      onPickPole={poleEditor.pick}
      offsets={animatedOffsets}
      transforms={dragTransforms}
      instances={viewportInstances}
      meshAssembly={meshAssembly.batches}
      clearance={clearanceDisplay}
      isolatedInstances={displayScopeReason ? undefined : stepsDisp?.opaque ?? isolatedInstances}
      isolatedBodies={displayScopeReason || stepsDisp?.opaque ? undefined : isolatedBodies}
      isolationContextMode={stepsDisp?.opaque ? 'ghost' : isolationContextMode}
      peekTargetStore={peekHitStore}
      peekHiddenActive={peekHiddenActive}
      hiddenCursorInstances={hiddenCursorInstances}
      onPeekHiddenHover={setPeekHit}
      onRestorePeekedHidden={restoreHiddenTarget}
      clip={sectionClip}
      sectionVertexPicking={sectionVertex.controls.active ? viewportSelection.sectionCornerMeshes : undefined}
      sectionHatch={sectionHatchLines}
      scalarMaps={scalarMaps}
      onHoverScalar={mapHoverOwner ? setMapHover : undefined}
      mould={mouldShown}
      isoclines={isoclines}
      proposal={ghost ? proposalOverlay : (compareOverlay ?? editChangeDiff.overlay)}
      placing={!!active?.placing && active.cmd.id !== 'place-on-face'}
      placeSkip={placeSkip}
      onSpot={onSpot}
      placeOnFace={placeOnFace.viewport}
      placeOnFaceIndicator={placeOnFace.indicator}
      bodyColors={bodyColors}
      bodyMaterials={bodyMaterials}
      bodyLookKeys={bodyLookKeys}
      faceColors={faceColors}
      hiddenBodies={hiddenBodies}
      snapStep={snapStep}
      sketchAlignmentGuides={sketchSession.sketchAlignmentGuides.enabled}
      sketchActions={sketchSession.sketchViewportActions}
      sketchSnaps={sketchSnaps}
      onCursor={onCursor}
      boundsBox={boundsBox}
      centreOfMass={measurementReadouts.centreOfMass}
      measureLine={measurementReadouts.measurementLine}
      />
    </ViewportErrorBoundary>
  );

  useEffect(() => {
    if (!embedConfig.embed || typeof window === 'undefined' || window.parent === window) return;
    const post = (msg: EmbedChildToHost) => {
      try { window.parent.postMessage(msg, '*'); } catch { /* detached */ }
    };
    post({
      channel: EMBED_CHANNEL,
      type: 'ready',
      renderer: embedConfig.renderer === 'webgl2' || !('gpu' in navigator) ? 'webgl2' : 'webgpu',
      preset: quickFitPreset ?? 'nema17',
    });
    const onMessage = (event: MessageEvent) => {
      if (!isAllowedEmbedOrigin(event.origin, window.location.origin)) return;
      const msg = parseHostMessage(event.data);
      if (!msg) return;
      if (msg.type === 'setParam') handleQuickParameterChange(msg.name, msg.value);
      else if (msg.type === 'setPreset') selectQuickFitPreset(msg.preset);
      else if (msg.type === 'fitCamera') viewport.current?.fit();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [embedConfig.embed, embedConfig.renderer, handleQuickParameterChange, quickFitPreset, selectQuickFitPreset, viewport]);

  useEffect(() => {
    if (!embedConfig.embed || !fresh || typeof window === 'undefined' || window.parent === window) return;
    let vol = 0, mass = 0, hasVol = false, hasMass = false;
    for (const b of bodies) {
      if (typeof b.volume === 'number' && Number.isFinite(b.volume)) { vol += b.volume; hasVol = true; }
      if (typeof b.mass === 'number' && Number.isFinite(b.mass)) { mass += b.mass; hasMass = true; }
    }
    const box = bodies.length ? boundsOf([...bodies]) : null;
    const boundsMm: [number, number, number] | null = box
      ? [
          Number((box.max[0] - box.min[0]).toFixed(2)),
          Number((box.max[1] - box.min[1]).toFixed(2)),
          Number((box.max[2] - box.min[2]).toFixed(2)),
        ]
      : null;
    const numericParams: Record<string, number> = {};
    for (const [k, v] of Object.entries(doc.parameters)) {
      if (typeof v === 'number' && Number.isFinite(v)) numericParams[k] = v;
    }
    const payload: EmbedChildToHost = {
      channel: EMBED_CHANNEL,
      type: 'metrics',
      volumeMm3: hasVol ? Number(vol.toFixed(2)) : null,
      massG: hasMass ? Number(mass.toFixed(2)) : null,
      boundsMm,
      health: modelUnavailable ? 'error' : 'healthy',
      parameters: numericParams,
    };
    try { window.parent.postMessage(payload, '*'); } catch { /* detached */ }
  }, [bodies, doc.parameters, embedConfig.embed, fresh, modelUnavailable]);

  if (quickFitMode) {
    return (
      <>
        <Suspense fallback={null}>
          <QuickFitModeView
            fileName={fileName}
            doc={doc}
            bodies={bodies}
            fresh={fresh}
            busy={busy}
            preset={quickFitPreset}
            viewport={viewportElement}
            embed={embedConfig.embed}
            embedChrome={embedConfig.chrome}
            onSelectPreset={id => selectQuickFitPreset(id)}
            onChangeParameter={handleQuickParameterChange}
            onApplyConfiguration={name => {
              const values = doc.configurations?.[name];
              if (values) parameterActions.submit({ parameters: { ...doc.parameters, ...values }, nodes: doc.nodes, configurations: doc.configurations });
            }}
            onReset={resetQuickFit}
            onCopyShareLink={copyQuickFitShareLink}
            onExportStep={() => void exportStepFile()}
            onExportStl={askStlExport}
            onExportThreeMf={() => void exportThreeMf()}
            onExportBcad={saveShared}
            onAskAi={prompt => { exitQuickFit(); setChat(true); setChatOutbox({ id: Date.now(), text: prompt }); }}
            onExitQuickFit={exitQuickFit}
          />
          {modelExports.stlAsk && <ModelExportDialogs controller={modelExports} />}
        </Suspense>
        <StudioNoticeStack
          recovery={null}
          notice={toast}
          restoreRecovery={recoveryActions.restore}
          discardRecovery={recoveryActions.discard}
          dismissNotice={workerFailure ? undefined : () => setToast(null)}
        >{null}</StudioNoticeStack>
      </>
    );
  }

  const hud = active && (
    <Hud
      filletEndpoints={filletEndpointLocations}
      extraParameters={drivenState.values}
      store={activeStore}
      onChange={changeHudValue}
      onExpressionDraft={setHudExpressionDraft}
      onFilletType={changeFillet}
      onRemoveFilletEdge={removeFilletEdge}
      onLocateFilletEdge={locateFilletEdge}
      onRadiusMode={mode => { const a = activeStore.get(); if (a?.fillet) changeFillet(a.fillet.type, mode); }}
      onFramePreview={owner => { if (activeStore.get() === owner && owner.preview === 'ok') viewport.current?.fit(); }}
      onFile={uploadFont}
      onHoleOptions={applyHoleOptions} onLoadFastenerSizes={loadHoleFastenerSizes} onBoxPreset={applyBoxPreset}
      placeOnFaceActions={placeOnFace.hudActions}
      onApply={applyHud}
      onCancel={cancel}
      errorDiagnostic={featureDiagnostic.inlineDiagnostic}
      onApplySafeRepair={featureDiagnostic.applySafeRepair}
      onAskAiRepair={featureDiagnostic.askAi}
      onFocusDiagnosticEntity={featureDiagnostic.focusEntity}
      contactStop={contactStop}
    />
  );

  const stageController = { ...c, hud };
  const showCompactPreview = shouldShowCompactPreview(workspace, {
    hasActiveCommand: !!active,
    stepAsk: !!stepAsk,
    routePanelOpen,
    sketching: !!sketch,
  });

  const [dockTab, setDockTab] = useState<'inspect' | 'display' | 'labs'>('inspect');
  const prevPreviewMode = useRef(previewMode);
  useEffect(() => {
    if (prevPreviewMode.current === 'none' && previewMode !== 'none') {
      setDockTab('display');
    }
    prevPreviewMode.current = previewMode;
  }, [previewMode]);

  const hasDedicatedInspectorSurface =
    (dockDocked && !layout.dockCollapsed && !!hud) ||
    !!stepAsk ||
    routePanelOpen ||
    !!sketch ||
    bomOpen ||
    rebuildOpen ||
    variantsOpen ||
    libraryOpen ||
    c.stepsShown ||
    !!c.cutDraft ||
    !!c.nestedPartPanel ||
    !!c.insetReview ||
    !!c.midpointReview ||
    c.measurementReadouts.hasActiveMeasurement ||
    !!c.bridge.shown ||
    !!c.directFill.shown ||
    (c.directSel.length > 0 && !!doc.direct) ||
    !!(c.interference.result && fresh);
  const showDockTabs = showCompactPreview && !hasDedicatedInspectorSurface;
  const activeDockTab = !showDockTabs
    ? 'inspect'
    : dockTab === 'labs' && workspace !== 'Design'
      ? 'inspect'
      : dockTab;
  const displayActiveCount =
    (previewMode !== 'none' ? 1 : 0) +
    (pmiEnabled ? 1 : 0) +
    c.sectionViews.activeIds.length;

  return (
    <div
      className={'studio ia-3panel has-command-ribbon' + (historyLayout.visible ? ' has-history' : '') + (historyLayout.row.stacked ? ' history-stacked' : '') + (historyLayout.row.cramped ? ' stage-cramped' : '')}
      data-cad-workspace={workspace}
      data-cad-dock-tab={activeDockTab}
      style={{
        '--history-left': historyLeft + 'px',
        '--strip-w': '0px',
        '--dock-strip-w': dockEdge + 'px',
        '--chat-col-w': '0px',
        '--topbar-h': '38px',
        '--ribbon-h': rendering || drawing ? '0px' : sketch ? '94px' : workspace === 'Design' ? '128px' : '48px',
        '--chrome-top': rendering || drawing ? '38px' : sketch ? '132px' : workspace === 'Design' ? '166px' : '86px',
        '--rail-w': '0px',
      } as CSSProperties}
    >
      <Profiler id="topbar" onRender={onBlockRender}>
        <StudioTopBar
          file={{
            name: fileName,
            dirty,
            rename: setFileName,
            open,
            save,
            insertPart,
            newPart: documentEntry.newPart,
            saveHint: cageEd.session ? 'Saves the applied part only. Cage draft is excluded until Done.' : project.view.store ? `Into ${project.view.store.name}` : undefined,
          }}
          workspace={{
            active: workspace,
            sketchPlane: sketch ? planeLabel(sketch.plane) : undefined,
            rendering,
            drawing,
            sketchButton: sketchModeButton,
            requestMode: requestWorkspace,
            requestSketch: requestSketchWorkspace,
            finishSketch: sketchSession.finishSketch,
            closedProfileReady: sketch ? sketchProfileSummary(sketch, null, doc.parameters).readyToExtrude : false,
            finishAndExtrude: () => {
              const extrude = commands.find(item => item.id === 'extrude');
              if (extrude) startTool(extrude);
            },
            cancelSketch: cancel,
            finishBlocked: !!sketchSession.circleChord.visible,
            focus: { remember: workspaceModeExit.rememberFocus, take: workspaceModeExit.takeFocus, dialog: workspaceModeExit.dialog },
          }}
          history={historyControls}
          panels={{
            chat: { open: chat, toggle: () => setChat(v => !v) },
            inspector: !dockHidden
              ? {
                  open: dockDocked ? !layout.dockCollapsed : layout.dockSheet,
                  toggle: () => {
                    if (dockDocked) {
                      if (!layout.dockCollapsed) {
                        cancelLocalCandidateReview();
                        cancelNativeReview();
                      }
                      layout.setDockCollapsed(v => !v);
                    } else {
                      if (layout.dockSheet) {
                        cancelLocalCandidateReview();
                        cancelNativeReview();
                      }
                      layout.setDockSheet(v => !v);
                    }
                  },
                }
              : undefined,
            library: { open: libraryOpen, toggle: () => setLibraryOpen(v => !v) },
            parameters: { open: browserOpen && leftPanelTab === 'specs', toggle: () => openLeftTab('specs') },
            versions: { open: browserOpen && leftPanelTab === 'versions', toggle: () => openLeftTab('versions') },
            quickFit: { active: quickFitMode, enter: () => enterQuickFit() },
            route: routeAvailable ? { open: routePanelOpen, disabled: routeContext.current.blocked, show: openRoute } : undefined,
          }}
          template={{
            doc,
            onTemplate: (next, focus, title) => {
              documentEntry.chooseTemplate(next, focus, title);
              if (Object.keys(next.parameters).length > 0) showLeftTab('specs');
            },
            onNotice: setToast,
          }}
          exchange={{
            stl: askStlExport,
            threeMf: exportThreeMf,
            sendToSlicer: {
              run: async () => { await modelExports.sendToSlicer(); },
              disabled: modelExports.slicerBusy,
            },
            step: exportStepFile,
            releaseBundle: { run: () => modelExports.exportReleaseBundle(), disabled: modelExports.releaseBundleBusy },
            editableCopy: modelExports.editableCopy,
            iges: canExportIges ? exportIges : undefined,
            urdf: robotMotion.jointTree && activeDomainPacks.has('robotics') ? { run: robotMotion.robotExports.exportUrdfFile, disabled: !robotMotion.robotReady } : undefined,
            mjcf: robotMotion.jointTree && activeDomainPacks.has('robotics') ? { run: robotMotion.robotExports.exportMjcfFile, disabled: !robotMotion.robotReady } : undefined,
          }}
          health={{
            report: chatAndHealth.designHealth,
            onSelectEntities: chatAndHealth.selectHealthEntities,
            onApplyQuickFix: chatAndHealth.applyHealthQuickFix,
            onFixWithAi: chatAndHealth.fixHealthWithAi,
          }}
          mcpLive={mcpLive}
        />
      </Profiler>

      <StudioLeftPanel c={c} />

      <div className="stage">
        {viewportElement}
        <TooltipLayer />
        <Profiler id="toolbar" onRender={onBlockRender}>
          <nav className={'card toolbar command-ribbon' + (sketch ? ' sketch-toolbar' : ' model-toolbar')} aria-label="Tools" hidden={rendering || drawing}>
            <ModelTools
              workspace={workspace}
              sketch={sketch}
              setSketch={setSketch}
              onSelectSketchTool={selectSketchTool}
              onToggleConstruction={toggleSketchConstruction}
              clearSketchProfile={sketchSession.sketchActions.clearSketchProfile}
              sketchWorkspace={{ request: requestSketchWorkspace, rememberFocus: workspaceModeExit.rememberFocus }}
              command={{
                ctx,
                current: fresh && !busy && !variants.showing && !instanceSel.length,
                activeId: active && filletType(active.cmd.id) ? 'fillet' : active?.cmd.id ?? null,
                startTool,
                toolDragStart,
                toolDragEnd,
                onClearPickNotice: () => setToast(current => (current?.inputPick ? null : current)),
              }}
              panels={{
                bomOpen,
                setBomOpen: next => {
                  const willOpen = typeof next === 'function' ? next(bomOpen) : next;
                  if (willOpen) {
                    c.interference.close();
                    setLibraryOpen(false);
                    setRebuildOpen(false);
                    setVariantsOpen(false);
                    if (c.stepsShown) c.stepsPanel.onClose();
                  }
                  setBomOpen(next);
                },
                rebuildOpen,
                setRebuildOpen,
                variantsOpen,
                setVariantsOpen,
              }}
              domainPacks={{
                active: activeDomainPacks,
                toggle: id => {
                  if (id === 'robotics') {
                    const occluded = libraryOpen || bomOpen || rebuildOpen || variantsOpen
                      || c.stepsShown || previewMode === 'clearance' || instanceSel.length > 0
                      || Boolean(c.interference.result && fresh);
                    const willShow = !activeDomainPacks.has('robotics') || occluded;
                    if (willShow) {
                      c.interference.close();
                      setLibraryOpen(false);
                      setBomOpen(false);
                      setRebuildOpen(false);
                      setVariantsOpen(false);
                      if (c.stepsShown) c.stepsPanel.onClose();
                      if (previewMode === 'clearance') choosePreview('none');
                      if (instanceSel.length > 0) c.setInstanceSel([]);
                      if (activeDomainPacks.has('robotics')) return;
                    }
                  }
                  toggleDomainPack(id);
                },
              }}
              openPalette={() => setPalette(true)}
              referenceCanvases={{
                count: referenceCanvases.canvases.length,
                hasSelection: !!referenceCanvases.selected,
                addFromFile: file => void referenceCanvases.addFromFile(file),
              }}
              assembleActions={{
                stepsActive: c.stepsShown,
                openSteps: () => {
                  c.interference.close();
                  setBomOpen(false);
                  setRebuildOpen(false);
                  setVariantsOpen(false);
                  c.setLibraryOpen(false);
                  if (instanceSel.length > 0) c.setInstanceSel([]);
                  openSteps();
                },
                clearanceActive: previewMode === 'clearance',
                toggleClearance: () => {
                  const nextClearance = previewMode !== 'clearance';
                  if (nextClearance) {
                    c.interference.close();
                    setLibraryOpen(false);
                    setBomOpen(false);
                    setRebuildOpen(false);
                    setVariantsOpen(false);
                    if (c.stepsShown) c.stepsPanel.onClose();
                    if (instanceSel.length > 0) c.setInstanceSel([]);
                  }
                  choosePreview(nextClearance ? 'clearance' : 'none');
                },
              }}
              variantsLauncher={{
                open: variantExplorer.open,
                visible: !sketch && !drawing && !rendering && !active && !c.showQuickstart && !ghost && doc.nodes.length > 0,
                onOpen: () => variantExplorer.openExplorer(),
              }}
            />
          </nav>
        </Profiler>
        <StudioStageOverlays c={stageController} variantExplorerOpen={variantExplorer.open} />
        {(variantExplorer.open || variantExplorer.scrubberOpen) && (
          <Suspense fallback={null}>
            <VariantExplorerOverlay
              controller={variantExplorer}
              showLauncher={false}
            />
            {variantExplorer.scrubberOpen && <VariantParameterScrubber controller={variantExplorer} />}
          </Suspense>
        )}
      </div>

      {!dockHidden && (
      <Dock
        width={layout.dockWidth}
        docked={dockDocked}
        collapsed={layout.dockCollapsed}
        sheet={layout.dockSheet}
        sheetRightOffset={chatColumnShown ? layout.chatShown : 0}
        hideStrip
        onSheet={isOpen => { if (!isOpen) { cancelLocalCandidateReview(); cancelNativeReview(); } layout.setDockSheet(isOpen); }}
        header={showDockTabs ? (
          <div className="dock-head">
            <DockTabs aria-label="Inspector sections">
              <DockTab active={activeDockTab === 'inspect'} cadTabId="inspect" onClick={() => setDockTab('inspect')}>
                Properties
              </DockTab>
              <DockTab
                active={activeDockTab === 'display'}
                cadTabId="display"
                badge={displayActiveCount > 0 ? displayActiveCount : undefined}
                onClick={() => setDockTab('display')}
              >
                Display
              </DockTab>
              {workspace === 'Design' && (
                <DockTab active={activeDockTab === 'labs'} cadTabId="labs" onClick={() => setDockTab('labs')}>
                  Labs
                </DockTab>
              )}
            </DockTabs>
          </div>
        ) : undefined}
      >
        {dockDocked && !layout.dockCollapsed && hud ? hud : stepAsk ? (
          <Suspense fallback={null}><StepExportPanel controller={modelExports} /></Suspense>
        ) : routePanelOpen ? (
          <Suspense fallback={null}>
            <RouteBundlePanel
              doc={routeViewDoc ?? doc}
              directSelection={directSel}
              busy={routeContext.current.blocked || routePhase === 'preview' || routePhase === 'validating'}
              phase={routePhase}
              createDraft={routeCreate}
              moveDraft={routeMove}
              selectedBundleId={routeSelected}
              error={routeError}
              onCreateDraftChange={next => { discardRouteRef.current(); setRouteCreate(next); setRoutePhase('draft'); }}
              onMoveDraftChange={changeRouteMove}
              onBundleChange={selectRouteBundle}
              onCreate={createRoute}
              onPreview={previewRoute}
              onApply={applyRoute}
              onCancel={discardRoute}
              onDetach={detachRoute}
              onClose={() => { discardRouteRef.current(); setRoutePanelOpen(false); }}
            />
          </Suspense>
        ) : activeDockTab === 'inspect' ? (
          <StudioInspectorColumn c={stageController} showSecondaryTools={!showDockTabs} />
        ) : activeDockTab === 'display' ? (
          <>
            {showCompactPreview && (
              <PreviewSection
                mode={previewMode}
                onMode={choosePreview}
                print={{ resetKey: doc, options: printOptions, onOptions: commitPrintPreview, onDirection: commitPrintDirection, state: printState, reason: printReason, warnings: printWarnings, scopeHint: printScopeHint, printFace: printFaceControls, placement: printPlacement, printerControls: printPrinterControls }}
                cam={{ options: camOptions, onOptions: patchCam, state: camState, reason: camReason }}
                clearance={{ resetKey: doc, near: clearanceNear, onNear: setClearanceNear, display: clearanceDisplay, reason: clearanceReason, labels: clearanceLabels }}
                analysis={{
                  analysis,
                  onAnalysis: a => { if (a) { setMapHover(null); setMouldSpread(0); } setAnalysis(a); },
                  settings: surfaceAnalysisSettings,
                  onSettings: patch => setSurfaceAnalysisSettings(prev => ({ ...prev, ...patch })),
                  map: mapKind,
                  onMap: k => { setMapHover(null); setMouldSpread(0); setMapKind(k); },
                  printing: !!printing,
                  pull: !!doc.mould?.pull,
                  dfmSummary,
                  mapsReason: viewBackend === 'webgl2' ? 'The analysis maps are drawn with WebGPU; this browser draws with WebGL2.' : undefined,
                }}
                annotations={{ enabled: pmiEnabled, onEnabledChange: setPmiEnabled, reason: pmiReason, error: pmiSheet.error, busy: pmiSheet.busy, items: pmiItems, sheetOnly: pmiSheet.annotations?.left.length, selected: pmiSelected }}
              />
            )}
            <NamedSectionViews sectionViews={c.sectionViews} />
            {c.measurementReadouts.pinnedPanel}
          </>
        ) : (
          <Suspense fallback={<div className="muted small" style={{ padding: 12 }}>Loading labs…</div>}>
            <VerificationLabsDrawer doc={doc} onCommit={commit} defaultOpen />
          </Suspense>
        )}
      </Dock>
      )}

      <ChatColumn
        side="right"
        hideCollapsedStrip
        open={chat}
        width={layout.chatShown}
        onOpen={setChat}
        onWidth={layout.setChatWidth}
        openProposals={openProposals}
        decided={decidedProposals}
        decidedShown={decidedShown}
        onShowDecided={() => setDecidedShown(true)}
        proposals={(openProposals > 0 || (decidedProposals > 0 && decidedShown)) ? (
          <Suspense fallback={null}>
            <ProposalBrowser controller={proposals} reviewRecovery={proposalReviewRecovery} doc={doc} bodies={bodies} fresh={fresh} massReady={massReady} placedPreviewEnabled={placedPreviewEnabled} decidedShown={decidedShown} setDecidedShown={setDecidedShown} />
          </Suspense>
        ) : null}
        content={
          <Suspense fallback={null}>
            <ChatPanel
              versions={inPlace ? undefined : project.chat}
              scope={inPlace}
              browserSummary={{ doc, bodies, scope: browserSummaryOpen, ready: browserSummaryReady, isCurrent: () => ownsEvaluatedSource() && c.openIntent.current === browserSummaryOpen && !project.opening() }}
              browserProposal={proposalBusy ? undefined : { isIdle: browserProposalIdle, evaluate: partEval, stage: next => browserProposalIdle() && commit(next, false, false, true) }}
              approvalAttachment={approvalAttachments.selected}
              onClearApprovalAttachment={approvalAttachments.clear}
              faceDiagnosis={faceDiagnosis.selected}
              onClearFaceDiagnosis={faceDiagnosis.clear}
              taskRun={inPlace ? undefined : { reopened: reopenedTaskRun, decided: decidedTaskRun, sourceKey: project.taskSourceKey, export: exportTaskRun, start: startTaskRun, stop: stopTaskRun, refresh: refreshTaskRun, rebuild: rebuildTaskRun, observe: observeTaskRunStatus, openCheckpoint: openTaskRunCheckpoint, openBaseline: openTaskRunBaseline, readApproval: readTaskRunApproval, checkWorkingApproval, prepareWorkingRepair, prepareTaskReplacement, workingVersion: saveAcceptanceScope, review: reviewTaskRun, modelViewBlocked: !reviewView }}
              onRunning={setChatRunning}
              onRowFiles={files => { if (files === chatRowFiles.current || (files && !isPersonRowFiles(files))) return; revokePersonRowFiles(chatRowFiles.current); chatRowFiles.current = files; }}
              base={() => prefixDoc(doc, marker ?? doc.nodes.length)}
              evaluate={d => engine.part(d, revision.current++, 'agent').then(r => (r.ok ? r.bodies : null))}
              check={partEval}
              blocked={null}
              modeGuidance={chatAndHealth.chatModeGuidance}
              studioContext={chatAndHealth.readStudioTurnContext}
              captureViewport={chatAndHealth.captureLiveViewport}
              onPreview={sketch || active ? () => {} : (nextBodies, nextDoc) => {
                setPreviewBodies(nextBodies);
                setChatPreviewDoc(nextBodies ? (nextDoc ?? null) : null);
              }}
              {...chatAndHealth.chatTurnActions}
              runtime={aiRuntime}
              onClose={() => setChat(false)}
              context={chatAndHealth.chatContext}
              outbox={chatOutbox}
              onOutboxSent={id => setChatOutbox(o => (o?.id === id ? null : o))}
              proposals={doc.proposals}
              proposalStale={isStale}
              proposalBusy={proposalBusy}
              onAcceptProposal={p => void acceptIt(p)}
              onRejectProposal={rejectIt}
              canUndo={!historyControls.undo.disabled}
              onUndo={() => historyControls.replay(false)}
              onExploreVariants={prompt => variantExplorer.openExplorer(prompt)}
            />
          </Suspense>
        }
      />
    </div>
  );
}

export function App() {
  const store = useMemo(() => createStudioStore(), []);
  return (
    <StudioStoreProvider store={store}>
      <StudioShell />
    </StudioStoreProvider>
  );
}
