import { Profiler, Suspense, lazy, useMemo, type CSSProperties } from 'react';
import { setBlobStore } from '@barocss/cad-model/engine/blobs';
import { boundsOf } from '@barocss/cad-model/engine/bounds';
import { fmt, prefixDoc } from '@barocss/cad-model/engine/doc';
import { isPersonRowFiles, revokePersonRowFiles } from '@barocss/cad-model/engine/rowFiles';
import { planeLabel } from '@barocss/cad-model/sketch/plane';
import { filletType } from './app/filletFamily';
import { StudioInspectorColumn } from './app/controllers/StudioInspectorColumn';
import { StudioStageOverlays } from './app/controllers/StudioStageOverlays';
import { useStudioSessionController } from './app/controllers/useStudioSessionController';
import { countRender, onBlockRender } from './devRenders';
import { StepExportPanel } from './files/StepExportPanel';
import { ChatColumn } from './layout/ChatColumn';
import { Dock } from './layout/Dock';
import { PreviewSection } from './layout/PreviewSection';
import { CHAT_STRIP } from './layout/useLayout';
import { createStudioStore, StudioStoreProvider } from './state/store';
import { useVariantExplorer } from './state/useVariantExplorer';
import { indexedDbBlobStore } from './ui/blobStore';
import { Hud } from './ui/Hud';
import { ModelBrowser } from './ui/ModelBrowser';
import { ModelTools } from './ui/ModelTools';
import { ProposalBrowser } from './ui/ProposalBrowser';
import { RouteBundlePanel } from './ui/RouteBundlePanel';
import { StudioBrowserPanels } from './ui/StudioBrowserPanels';
import { StudioTopBar } from './ui/StudioTopBar';
import { TooltipLayer } from './ui/Tooltip';
import { VariantExplorerOverlay } from './ui/VariantExplorerOverlay';
import { VariantParameterScrubber } from './ui/VariantParameterScrubber';
import { SceneViewport } from './viewport/SceneViewport';
import { viewportRecoveryToast } from './viewport/viewportRecovery';

// (The recovery copy's blobs kept in this browser's IndexedDB: the store set before the studio reads or writes one — PKG-g2.)
setBlobStore(indexedDbBlobStore());

const ChatPanel = lazy(() => import('./ui/ChatPanel').then(m => ({ default: m.ChatPanel })));

function StudioShell() {
  countRender('App');
  const c = useStudioSessionController();
  const {
    doc, evaluated, namesDoc, bodies, shownBodies, drawnBodies, viewBodies,
    fresh, busy, massReady, modelUnavailable, fileName, setFileName, dirty,
    docGeneration, marker, inPlace, engine, revision, viewport,
    selection, setSelection, instanceSel, setInstanceSel, directSel, setDirectSel,
    selBodies, rendering, drawing, sketch, setSketch, sketchModeButton,
    active, activeStore, editNode, expanded, setExpanded, renaming, setRenaming, setRowHover,
    layout, chat, setChat, chatColumnShown, dockDocked, dockEdge, historyLeft, historyLayout,
    open, save, insertPart, documentEntry, historyControls, requestWorkspace, requestSketchWorkspace,
    sketchSession, workspaceModeExit, libraryOpen, setLibraryOpen, paramsOpen, setParamsOpen,
    versionsOpen, routeAvailable, routePanelOpen, setRoutePanelOpen, routeContext, openRoute,
    bomOpen, setBomOpen, rebuildOpen, setRebuildOpen, variantsOpen, setVariantsOpen,
    askStlExport, exportThreeMf, exportStepFile, modelExports, canExportIges, exportIges,
    robotMotion, chatAndHealth, featureDiagnostic, aiRuntime, inspection, modelWheelZoom, setOrtho, setToast,
    sectionLiveView, viewDisplay, setViewBackend, modelSelection, sketchGhost,
    directCurvature, edgeInspection, displayedFilletEndpoints, filletPickedEdgeHighlight,
    constraintInspection, regions, threads, profiles, cageInputActive, cageEd,
    routeGizmo, gizmo, distanceMatePreview, ghost, placedPreviewEnabled, instGizmo,
    poleEditor, skel, sectionDrag, handles, instancePreview, render, viewAnalysis,
    printDisplay, printEnabled, printReason, camDisplay, camEnabled, camReason,
    pmiItems, pmiSelected, pickAnnotation, viewportDirect, benchCloud, workspaceCloud,
    viewportUnderlays, animatedOffsets, dragTransforms, viewportInstances, viewportPlacements,
    clearanceDisplay, displayScopeReason, stepsDisp, isolatedInstances, sectionClip,
    sectionVertex, viewportSelection, sectionHatchLines, scalarMaps, mapHoverOwner, setMapHover,
    mouldShown, isoclines, proposalOverlay, compareOverlay, placeSkip, onSpot,
    bodyColors, faceColors, hiddenBodies, snapStep, crossingBodies, placedSketchSnaps,
    objectSnapKinds, onCursor, showBox, measurementReadouts,
    ctx, variants, startTool, toolDragStart, toolDragEnd,
    browserPlacement, referenceBrowser, browserActions, browserOpen, toggleBrowser,
    clearReferencePreview, commit, editRepair, freeSketches, pickProfile,
    instanceEdit, pickInstanceRow, editInstanceRow, cutDraft, cutEditor, deleteCut,
    retargetActiveSweep, commitDirect, answerQuestions, acceptAll, confirmBrief,
    addDrawingFile, refLocal, refErrors, refPending, keepoutVerdicts, addReferenceFile,
    placeRef, removeRef, refTool, spec, specRunning, specStale, failingOnly, setFailingOnly,
    setRequirement, historyOpen, setHistoryOpen, saveShared, referenceLabels, refMarks,
    refProblems, refChoices, previewReference, settleRef, showRefChoices,
    filletEndpointLocations, changeHudValue, changeFillet, removeFilletEdge, locateFilletEdge,
    uploadFont, applyHoleOptions, applyHud, cancel,
    cancelLocalCandidateReview, cancelNativeReview, stepAsk, routeViewDoc, routePhase,
    routeCreate, setRouteCreate, routeMove, routeSelected, routeError, discardRouteRef,
    setRoutePhase, changeRouteMove, selectRouteBundle, createRoute, previewRoute, applyRoute,
    discardRoute, detachRoute, previewMode, choosePreview,
    printOptions, commitPrintPreview, commitPrintDirection, printState, printWarnings, printScopeHint,
    camOptions, patchCam, camState, clearanceNear, setClearanceNear, clearanceReason, clearanceLabels,
    analysis, setAnalysis, mapKind, setMapKind, printing, viewBackend, pmiEnabled, setPmiEnabled,
    pmiReason, pmiSheet, setMouldSpread,
    openProposals, decidedProposals, decidedShown, setDecidedShown, proposals, proposalReviewRecovery,
    project, browserSummaryOpen, browserSummaryReady, ownsEvaluatedSource, proposalBusy,
    browserProposalIdle, partEval, approvalAttachments, faceDiagnosis, reopenedTaskRun,
    decidedTaskRun, exportTaskRun, startTaskRun, stopTaskRun, refreshTaskRun, rebuildTaskRun,
    observeTaskRunStatus, openTaskRunCheckpoint, openTaskRunBaseline, readTaskRunApproval,
    checkWorkingApproval, prepareWorkingRepair, prepareTaskReplacement, saveAcceptanceScope,
    reviewTaskRun, reviewView, setChatRunning, chatRowFiles, setPreviewBodies,
    chatOutbox, setChatOutbox, isStale, acceptIt, rejectIt,
  } = c;

  const variantExplorer = useVariantExplorer({
    doc,
    bodies,
    disabled: Boolean(sketch || drawing || rendering || active || marker !== null || variants.showing),
    evaluatePart: partEval,
    commit,
    setPreviewBodies,
    showProposal: proposals.showProposal,
    onNotice: setToast,
  });

  const hud = active && (
    <Hud
      filletEndpoints={filletEndpointLocations}
      store={activeStore}
      onChange={changeHudValue}
      onFilletType={changeFillet}
      onRemoveFilletEdge={removeFilletEdge}
      onLocateFilletEdge={locateFilletEdge}
      onRadiusMode={mode => { const a = activeStore.get(); if (a?.fillet) changeFillet(a.fillet.type, mode); }}
      onFramePreview={owner => { if (activeStore.get() === owner && owner.preview === 'ok') viewport.current?.fit(); }}
      onFile={uploadFont}
      onHoleOptions={applyHoleOptions}
      onApply={applyHud}
      onCancel={cancel}
      errorDiagnostic={featureDiagnostic.inlineDiagnostic}
      onApplySafeRepair={featureDiagnostic.applySafeRepair}
      onAskAiRepair={featureDiagnostic.askAi}
      onFocusDiagnosticEntity={featureDiagnostic.focusEntity}
    />
  );

  const browserPanel = (
    <ModelBrowser
      ref={referenceBrowser}
      model={{ doc, evaluated, namesDoc, bodies, generation: docGeneration, fresh, busy }}
      actions={browserActions}
      state={{ open: browserOpen, toggle: toggleBrowser, blocked: browserActions.revealBlocked, onCollapse: clearReferencePreview }}
      geometry={{
        bodies: {
          selection,
          rows: { expanded, setExpanded, renaming, setRenaming, editNode, setRowHover },
          changes: {
            commit,
            commitVisibility: sketchSession.commitBodyVisibility,
            setSelection,
            setDirectSel,
            setInstanceSel,
            rememberFocus: workspaceModeExit.rememberFocus,
            editRepair,
            editFeature: browserActions.editFeature,
          },
        },
        sketches: { indices: freeSketches, selected: selection.sketches, onPick: pickProfile },
        instances: { selection: instanceSel, edit: instanceEdit, onPick: pickInstanceRow, onEdit: editInstanceRow },
        cuts: { editing: cutDraft?.editing ?? null, onEdit: cutEditor.open, onDelete: deleteCut },
        direct: { selected: directSel, actions: { retarget: retargetActiveSweep, commit: commitDirect, selectGeometry: setDirectSel, selectModel: setSelection } },
        locked: !!active || !!sketch || rendering || drawing,
      }}
    >
      <StudioBrowserPanels
        doc={doc}
        bodies={bodies}
        specification={{ onAnswer: answerQuestions, onAcceptAll: acceptAll, confirmBrief }}
        drafts={{ addDrawing: addDrawingFile, commit, notice: setToast }}
        references={{
          local: refLocal,
          errors: refErrors,
          pending: refPending,
          verdicts: keepoutVerdicts,
          onAddFile: addReferenceFile,
          onPlace: placeRef,
          onRemove: removeRef,
          onDatum: (reference, face, kind) => void refTool('add_datum', { reference, face, kind }),
          onEnvelope: (reference, offset, clearance) => void refTool('add_keepout', { around: reference, offset, shape: 'box', clearance }),
        }}
        requirements={{ spec, specRunning, specStale, failingOnly, setFailingOnly, setSelection, setRequirement }}
        history={{ historyOpen, setHistoryOpen, saveShared }}
        decisions={!sketch && !active && !rendering && (refMarks.length > 0 || refProblems.length > 0)
          ? { referenceLabels, refMarks, refProblems, refChoices, previewReference, settleRef, showRefChoices }
          : null}
      />
    </ModelBrowser>
  );

  const stageController = { ...c, hud };

  return (
    <div
      className={'studio' + (historyLayout.visible ? ' has-history' : '') + (historyLayout.row.stacked ? ' history-stacked' : '') + (historyLayout.row.cramped ? ' stage-cramped' : '')}
      style={{
        '--history-left': historyLeft + 'px',
        '--strip-w': chatColumnShown ? '0px' : CHAT_STRIP + 'px',
        '--dock-strip-w': dockEdge + 'px',
        '--chat-col-w': (chatColumnShown ? layout.chatShown : CHAT_STRIP) + 'px',
        '--rail-w': sketch || rendering || drawing ? '44px' : '116px',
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
            sketchPlane: sketch ? planeLabel(sketch.plane) : undefined,
            rendering,
            drawing,
            sketchButton: sketchModeButton,
            requestMode: requestWorkspace,
            requestSketch: requestSketchWorkspace,
            finishSketch: sketchSession.finishSketch,
            finishBlocked: !!sketchSession.circleChord.visible,
            focus: { remember: workspaceModeExit.rememberFocus, take: workspaceModeExit.takeFocus, dialog: workspaceModeExit.dialog },
          }}
          history={historyControls}
          panels={{
            chat: { open: chat, toggle: () => setChat(v => !v) },
            library: { open: libraryOpen, toggle: () => setLibraryOpen(v => !v) },
            parameters: { open: paramsOpen, toggle: () => setParamsOpen(v => !v) },
            versions: { open: versionsOpen, toggle: documentEntry.toggleVersions },
            route: routeAvailable ? { open: routePanelOpen, disabled: routeContext.current.blocked, show: openRoute } : undefined,
          }}
          template={{ doc, onTemplate: documentEntry.chooseTemplate, onNotice: setToast }}
          exchange={{
            stl: askStlExport,
            threeMf: exportThreeMf,
            step: exportStepFile,
            editableCopy: modelExports.editableCopy,
            iges: canExportIges ? exportIges : undefined,
            urdf: robotMotion.jointTree ? { run: robotMotion.robotExports.exportUrdfFile, disabled: !robotMotion.robotReady } : undefined,
            mjcf: robotMotion.jointTree ? { run: robotMotion.robotExports.exportMjcfFile, disabled: !robotMotion.robotReady } : undefined,
          }}
          health={{ report: chatAndHealth.designHealth, onSelectEntities: chatAndHealth.selectHealthEntities, onFixWithAi: chatAndHealth.fixHealthWithAi }}
        />
      </Profiler>

      <div className="stage">
        <SceneViewport
          inspectionTransaction={inspection.transaction}
          onInspectionCamera={inspection.observeCamera}
          reverseWheelZoom={modelWheelZoom?.enabled}
          ref={viewport}
          onProjectionChange={setOrtho}
          onRecoveryNotice={next => setToast(current => viewportRecoveryToast(current, next))}
          poses={{ poseStore: robotMotion.poseStore, explodeStore: robotMotion.explodeStore, jointTree: robotMotion.jointTree, bodies: drawnBodies, instancesPlaced: viewportPlacements, cpuInstanceSection: c.cpuInstanceSection }}
          liveSection={sectionLiveView}
          display={viewDisplay.viewport}
          onBackend={setViewBackend}
          modelUnavailable={modelUnavailable}
          bodies={cageInputActive ? cageEd.shown(shownBodies) : viewBodies}
          modelSelection={modelSelection}
          ghost={sketchGhost}
          sketch={sketch}
          curvatureComb={directCurvature.overlay ?? edgeInspection.comb}
          continuityLocation={edgeInspection.location}
          errorDiagnostic={featureDiagnostic.viewportDiagnostic}
          errorDiagnosticActions={featureDiagnostic.viewportActions}
          filletEndpoints={displayedFilletEndpoints}
          filletPickedEdgeHighlight={filletPickedEdgeHighlight}
          constraintInspection={constraintInspection}
          regions={regions}
          threads={threads}
          profiles={active ? [] : profiles}
          gizmo={cageInputActive ? cageEd.gizmo : routeGizmo ?? gizmo ?? (distanceMatePreview && ghost?.after && placedPreviewEnabled ? null : instGizmo) ?? poleEditor.gizmo}
          cage={cageInputActive ? cageEd.overlay : null}
          onPickCage={cageInputActive ? cageEd.onPick : undefined}
          tool={skel.tool}
          handles={sectionDrag.length ? sectionDrag : handles}
          instancePreview={instancePreview}
          contactLinks={robotMotion.contactShown && robotMotion.motionContact ? robotMotion.motionContact.links : undefined}
          render={rendering ? render : null}
          analysis={rendering ? null : viewAnalysis}
          printDisplay={printDisplay}
          printActive={printEnabled && !printReason}
          camDisplay={camDisplay}
          camActive={camEnabled && !camReason}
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
          clearance={clearanceDisplay}
          isolatedInstances={displayScopeReason ? undefined : stepsDisp?.opaque ?? isolatedInstances}
          clip={sectionClip}
          sectionVertexPicking={sectionVertex.controls.active ? viewportSelection.sectionCornerMeshes : undefined}
          sectionHatch={sectionHatchLines}
          scalarMaps={scalarMaps}
          onHoverScalar={mapHoverOwner ? setMapHover : undefined}
          mould={mouldShown}
          isoclines={isoclines}
          proposal={ghost ? proposalOverlay : compareOverlay}
          placing={!!active?.placing}
          placeSkip={placeSkip}
          onSpot={onSpot}
          bodyColors={bodyColors}
          faceColors={faceColors}
          hiddenBodies={hiddenBodies}
          snapStep={snapStep}
          sketchActions={sketchSession.sketchViewportActions}
          sketchSnaps={{ twoPoint: sketchSession.twoPointSnap.input, extension: sketchSession.arcExtensionSnap.input, crossingBodies, placed: placedSketchSnaps, objectKinds: objectSnapKinds }}
          onCursor={onCursor}
          boundsBox={fresh && showBox ? (() => {
            const shown = selBodies.length ? selBodies : bodies, box = shown.length ? boundsOf(shown) : null;
            return box ? { ...box, label: [0, 1, 2].map(k => fmt(Math.round((box.max[k] - box.min[k]) * 100) / 100)).join(' × ') } : null;
          })() : null}
          centreOfMass={measurementReadouts.centreOfMass}
          measureLine={measurementReadouts.measurementLine}
        />

        <TooltipLayer />
        <Profiler id="toolbar" onRender={onBlockRender}>
          <nav className={'card toolbar' + (sketch ? '' : ' model-toolbar')} aria-label="Tools" hidden={rendering || drawing}>
            <ModelTools
              sketch={sketch}
              setSketch={setSketch}
              clearSketchProfile={sketchSession.sketchActions.clearSketchProfile}
              sketchWorkspace={{ request: requestSketchWorkspace, rememberFocus: workspaceModeExit.rememberFocus }}
              command={{ ctx, current: fresh && !busy && !variants.showing && !instanceSel.length, activeId: active && filletType(active.cmd.id) ? 'fillet' : active?.cmd.id ?? null, startTool, toolDragStart, toolDragEnd }}
              panels={{ bomOpen, setBomOpen, rebuildOpen, setRebuildOpen, variantsOpen, setVariantsOpen }}
            />
          </nav>
        </Profiler>

        {browserPlacement === 'left' && browserPanel}
        <StudioStageOverlays c={stageController} />
        <VariantExplorerOverlay
          controller={variantExplorer}
          showLauncher={!sketch && !drawing && !rendering && !active && !c.showQuickstart && !ghost}
        />
        <VariantParameterScrubber controller={variantExplorer} />
      </div>

      <Dock width={layout.dockWidth} docked={dockDocked} sheet={layout.dockSheet} onSheet={isOpen => { if (!isOpen) { cancelLocalCandidateReview(); cancelNativeReview(); } layout.setDockSheet(isOpen); }}>
        {browserPlacement === 'dock' && browserPanel}
        {dockDocked && hud}
        {stepAsk ? (
          <StepExportPanel controller={modelExports} />
        ) : routePanelOpen ? (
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
        ) : (
          <StudioInspectorColumn c={stageController} />
        )}
        <PreviewSection
          mode={previewMode}
          onMode={choosePreview}
          print={{ resetKey: doc, options: printOptions, onOptions: commitPrintPreview, onDirection: commitPrintDirection, state: printState, reason: printReason, warnings: printWarnings, scopeHint: printScopeHint }}
          cam={{ options: camOptions, onOptions: patchCam, state: camState, reason: camReason }}
          clearance={{ resetKey: doc, near: clearanceNear, onNear: setClearanceNear, display: clearanceDisplay, reason: clearanceReason, labels: clearanceLabels }}
          analysis={{
            analysis,
            onAnalysis: setAnalysis,
            map: mapKind,
            onMap: k => { setMapHover(null); setMouldSpread(0); setMapKind(k); },
            printing: !!printing,
            pull: !!doc.mould?.pull,
            mapsReason: viewBackend === 'webgl2' ? 'The analysis maps are drawn with WebGPU; this browser draws with WebGL2.' : undefined,
          }}
          annotations={{ enabled: pmiEnabled, onEnabledChange: setPmiEnabled, reason: pmiReason, error: pmiSheet.error, busy: pmiSheet.busy, items: pmiItems, sheetOnly: pmiSheet.annotations?.left.length, selected: pmiSelected }}
        />
      </Dock>

      <ChatColumn
        open={chat}
        width={layout.chatShown}
        onOpen={setChat}
        onWidth={layout.setChatWidth}
        openProposals={openProposals}
        decided={decidedProposals}
        decidedShown={decidedShown}
        onShowDecided={() => setDecidedShown(true)}
        proposals={<ProposalBrowser controller={proposals} reviewRecovery={proposalReviewRecovery} doc={doc} bodies={bodies} fresh={fresh} massReady={massReady} placedPreviewEnabled={placedPreviewEnabled} decidedShown={decidedShown} setDecidedShown={setDecidedShown} />}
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
              onPreview={sketch || active ? () => {} : setPreviewBodies}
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
