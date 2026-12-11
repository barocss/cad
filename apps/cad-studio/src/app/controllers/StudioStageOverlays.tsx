import { memo, Profiler, Suspense, lazy, useCallback, useMemo, useState } from 'react';
import { bodyName, lookOf, withLook } from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { useStoreValue, type ValueStore } from '../../state/valueStore';
import type { HiddenCursorHit } from '../../viewport/hiddenUnderCursor';
import { refOf, selectedBodies } from '@barocss/cad-model/app/commands';
import { defaultDrawing } from '@barocss/cad-model/drawing/types';
import { featureLabel } from '@barocss/cad-model/engine/doc';
import { onBlockRender } from '../../devRenders';
import { ContextualActionChips } from '../../ui/ContextualActionChips';
import { ViewportStatusBar } from '../../ui/ViewportStatusBar';
import { ContextMenu } from '../../ui/ContextMenu';
import { switchTool } from '../sketchControls';
import { FeatureHistoryBar } from '../../ui/FeatureHistoryBar';
import { FloatingProposalBar } from '../../ui/FloatingProposalBar';
import { InPlaceEditStatus } from '../../ui/InPlaceEditStatus';
import { summarizeEditDiffOverlay } from '../editChangeDiffHelpers';
import { ShortcutHelp } from '../../ui/ShortcutHelp';
import { Icon, Kbd } from '../../ui/atoms';
import { describeActiveGestureTrigger } from '../../viewport/mouseGestureRing';
import { presetDefinitionOf } from '../../viewport/navigationPreferences';
import { createRepeatLastCommandEntry, formatShortcutKbd } from '../repeatCommand';
import { StudioNoticeStack } from '../../ui/StudioNoticeStack';
import { Timeline } from '../../ui/Timeline';
import { ViewDisplayControls } from '../../ui/ViewDisplayControls';
import { emptySel, PALETTE_EXTRA } from '../studioConstants';
import { shouldShow3dStageChrome, shouldShowContextualActionChips } from '../workspaceIa';
import type { StudioSessionController } from './useStudioSessionController';

import { Button } from '@/components/ui/button';
const DrawingWorkspace = lazy(() => import('../../ui/DrawingWorkspace').then(m => ({ default: m.DrawingWorkspace })));
const CutListModal = lazy(() => import('../../ui/CutListDialog').then(m => ({ default: m.CutListModal })));
const DeleteDependentsDialog = lazy(() => import('../../ui/DeleteDependentsDialog').then(m => ({ default: m.DeleteDependentsDialog })));
const FeatureHistoryMenu = lazy(() => import('../../ui/FeatureHistoryMenu').then(m => ({ default: m.FeatureHistoryMenu })));
const FlatPatternDialog = lazy(() => import('../../ui/FlatPatternDialog').then(m => ({ default: m.FlatPatternDialog })));
const MeshFileDialogs = lazy(() => import('../../files/MeshFileDialogs').then(m => ({ default: m.MeshFileDialogs })));
const DxfImportDialog = lazy(() => import('../../files/DxfImportDialog').then(m => ({ default: m.DxfImportDialog })));
const ModelExportDialogs = lazy(() => import('../../files/ModelExportDialogs').then(m => ({ default: m.ModelExportDialogs })));
const NavigationPreferencesDialog = lazy(() => import('../../ui/NavigationPreferencesDialog').then(m => ({ default: m.NavigationPreferencesDialog })));
const Palette = lazy(() => import('../../ui/Palette').then(m => ({ default: m.Palette })));
const QuickstartOverlay = lazy(() => import('../../ui/QuickstartOverlay').then(m => ({ default: m.QuickstartOverlay })));
const RenderCompareOverlay = lazy(() => import('../../ui/RenderCompareOverlay').then(m => ({ default: m.RenderCompareOverlay })));
const RenderShotsStrip = lazy(() => import('../../ui/RenderShotsStrip').then(m => ({ default: m.RenderShotsStrip })));
const SelectOtherMenu = lazy(() => import('../../ui/SelectOtherMenu').then(m => ({ default: m.SelectOtherMenu })));
const SpatialPinPrompt = lazy(() => import('../../ui/SpatialPinPrompt').then(m => ({ default: m.SpatialPinPrompt })));
const ViewContextMenu = lazy(() => import('../../ui/ViewContextMenu').then(m => ({ default: m.ViewContextMenu })));

const PeekHiddenBanner = memo(function PeekHiddenBanner({
  store,
  active,
  doc,
  bodies,
}: {
  store: ValueStore<HiddenCursorHit | null>;
  active: boolean;
  doc: StudioDoc;
  bodies: StudioSessionController['bodies'];
}) {
  const peekHit = useStoreValue(store);
  if (!peekHit && !active) return null;
  const targetName = peekHit
    ? (peekHit.kind === 'body'
        ? (bodies[peekHit.bodyIndex] ? bodyName(doc, bodies[peekHit.bodyIndex]) : peekHit.bodyKey)
        : (peekHit.name ?? doc.instances?.find(it => it.id === peekHit.instanceId)?.name ?? peekHit.bodyKey))
    : null;
  return (
    <div
      className="peek-banner"
      role="status"
      data-peek-hidden={peekHit ? peekHit.state : 'idle'}
      aria-label={peekHit ? 'Peek hidden target' : 'Peek hidden mode'}
    >
      {peekHit ? `Peek (${peekHit.state}): ${targetName} — Click or Alt+H to restore` : 'Peek hidden active — hover a hidden or ghost body'}
    </div>
  );
});

export function StudioStageOverlays({
  c,
  variantExplorerOpen = false,
}: {
  c: StudioSessionController;
  variantExplorerOpen?: boolean;
}) {
  const {
    doc, evaluated, bodies, shownBodies, fresh, busy, slow, modelUnavailable, workerFailure,
    meshAssembly, viewportInstances, sceneInstanceBodies, placedBusy,
    workerSession, marker, setMarker, keepLaterOnRollback, setKeepLaterOnRollback, docGeneration, fileName, variants, engine,
    drawing, rendering, sketch, setSketch, activeStore, selection, setSelection,
    instanceSel, setInstanceSel, setDirectSel, setEditNode, setMeasure, setToast, clearOwnedNotice,
    commit, commitDrawing, commitRender,
    referencePreview, clearReferencePreview, receiveReferenceLabels,
    dockDocked, layout, hud, render, renderGeometryReady, renderShots, time, setTime, playing, setPlaying, play, videoBusy,
    exportRenderVideo, viewport, historyLayout, editNode, highlightedReaders, innerSteps, freeSketches, setRowHover,
    pickProfile, openFromHistory, setHistoryMenu, openHistoryFeature, workspaceModeExit,
    inPlace, askDiscard, setAskDiscard, startInPlace, finishInPlaceSession, cancelInPlaceSession,
    stage, stageProgress, evalProgress, stopStage, cancelWork, ortho, lastMs, cursorSink,
    inspection, viewDisplay, isolatedInstances, setIsolatedInstances, isolationReason,
    isolationSelection, isolatedBodyKeys, setIsolatedBodyKeys, isolationBodySelection,
    isolationContextMode, setIsolationContextMode, peekHiddenActive, peekHitStore,
    togglePeekHidden, toggleIsolateSelection, restoreHiddenUnderCursor,
    modelWheelZoom, quickMeasurement, sketchSession, ao, setAo, theme, setTheme,
    printing, viewBackend, section, setSection, sectionHatchOn, setSectionHatchOn,
    sectionBox, sectionFacePick, setSectionFacePick, sketchSection, cameraEye,
    sectionExclusionControls, sectionVertex, analysis, setAnalysis, mapKind, setMapKind,
    mapLegend, mapUnavailableReason, mapNote, mapScope, mapHoverStore, setMapHover, mouldResult, mouldSpread, setMouldSpread,
    pickFilter, setPickFilter, cyclePickFilter, dragSelectMode, setDragSelectMode, sharpEdgeAngle, setSharpEdgeAngle,
    snapStep, cycleSnapStep, contactStop, robotMotion,
    palette, setPalette, ctx, start, help, setHelp,
    navigationPreferences, mouseGesturePreferences, repeatShortcutPref,
    navPrefsOpen, setNavPrefsOpen, navPrefsTab, openPreferencesDialog, spacePanActive,
    lastRepeatableTarget, repeatLastCommand, repeatFeedback,
    historyMenu, readFeatureTransitionDraft, exportSketchDxf, explodeTextNode, cancel, skel,
    toggleSuppress, reorder, deleteNode, removeHistory,
    placedMeasureContext, liveMeasurement, placedMeasureContextReady, nativeVertexReady,
    shownDoc, previewMode, measure, ownsEvaluatedSource, menu, setMenu, deleteSelection, applyPrintFaceSelection,
    selectOther, setSelectOther, setSelectOtherHover, openSelectOther, pickSelectOtherCandidate,
    cutListView, setCutListView, material, flatPattern, meshImport, modelExports,
    recovery, recoveryActions, toast, cascade, setCascade, deleteCascade, meshAsk, repairAsk, dxfAsk, setDxfAsk, confirmDxfImport,
    stepAsk, stlAsk,
    active, chatRunning, previewBodies, chatAndHealth, aiRuntime,
    showQuickstart, setQuickstartDismissed, handleQuickstartPrompt, handleQuickstartCard,
    handleQuickstartDrop,
    proposals, massReady, placedPreviewEnabled, proposalReviewRecovery, editChangeDiff, compareOverlay,
    spatialPinPrompt, workspace, activeDomainPacks, activateDomainPack,
    requestSketchWorkspace,
  } = c;
  const readGpuDrivenStats = useCallback(
    () => viewport.current?.meshAssemblyGpuDrivenStats?.() ?? null,
    [viewport],
  );

  const [shotsStripCollapsed, setShotsStripCollapsed] = useState(false);
  const [shotsStripBottom, setShotsStripBottom] = useState(156);
  const paletteExtra = useMemo(
    () => [...PALETTE_EXTRA, createRepeatLastCommandEntry(lastRepeatableTarget, repeatShortcutPref.shortcut)],
    [lastRepeatableTarget, repeatShortcutPref.shortcut],
  );
  const gestureTriggerSummary = useMemo(
    () => describeActiveGestureTrigger(mouseGesturePreferences.preferences, navigationPreferences.preferences),
    [mouseGesturePreferences.preferences, navigationPreferences.preferences],
  );

  return (
    <>
      {rendering && !sketch && renderShots.compare.active && (
        <Suspense fallback={null}>
          <RenderCompareOverlay
            compare={renderShots.compare}
            shots={renderShots.shots}
            stripCollapsed={shotsStripCollapsed}
            labelsTop={shotsStripBottom + 10}
            onSplitChange={renderShots.setCompareSplit}
            onExit={() => renderShots.toggleCompare(false)}
          />
        </Suspense>
      )}

      {drawing && (
        <Suspense fallback={null}>
          <DrawingWorkspace
            key={docGeneration}
            engine={engine}
            doc={{ ...evaluated, instances: doc.instances, assemblyCuts: doc.assemblyCuts }}
            bodies={bodies}
            settings={doc.drawing ?? defaultDrawing()}
            modelInput={evaluated}
            workerSession={workerSession}
            sourceCurrent={fresh && !busy && marker === null && !variants.showing}
            fileName={fileName}
            onChange={commitDrawing}
            onToast={setToast}
            onClearToast={clearOwnedNotice}
            referencePreview={referencePreview?.owner === doc && fresh && !busy ? referencePreview : null}
            onClearReferencePreview={clearReferencePreview}
            onReferenceLabels={receiveReferenceLabels}
            onAskDrawingAi={chatAndHealth.askDrawingAi}
          />
        </Suspense>
      )}

      {(!dockDocked || layout.dockCollapsed) && hud}

      {rendering && !sketch && (
        <Suspense fallback={null}>
          <RenderShotsStrip
            controller={renderShots}
            available={viewBackend === 'webgpu'}
            geometryReady={renderGeometryReady}
            collapsed={shotsStripCollapsed}
            onCollapsedChange={setShotsStripCollapsed}
            onBottomChange={setShotsStripBottom}
          />
        </Suspense>
      )}

      {rendering && !sketch && (() => {
        const i = selectedBodies(selection)[0], b = i !== undefined ? bodies[i] : undefined;
        const ref = b ? refOf(b) : null, node = ref ? evaluated.nodes[ref.node] : null;
        return (
          <Timeline
            animation={render.animation}
            time={time}
            playing={playing}
            bodyKey={b?.key ?? null}
            bodyLabel={node && ref ? featureLabel(node, ref.node, evaluated.nodes) : b?.key ?? ''}
            onTime={t => { setPlaying(false); setTime(t); }}
            onPlay={play}
            onChange={a => commitRender({ ...render, animation: a })}
            exporting={videoBusy}
            onExportVideo={exportRenderVideo}
          />
        );
      })()}

      <Profiler id="history" onRender={onBlockRender}>
        {historyLayout.visible && (
          <FeatureHistoryBar
            busy={historyLayout.busy}
            doc={doc}
            selection={selection}
            editNode={editNode}
            highlightedNodeIndices={highlightedReaders?.nodeIndices}
            marker={marker}
            keepLater={keepLaterOnRollback}
            source={{ innerSteps, freeSketches }}
            layout={historyLayout.bar}
            actions={{
              pickProfile,
              openHistorySketch: openFromHistory,
              setMarker,
              setKeepLater: setKeepLaterOnRollback,
              setHistoryMenu,
              openHistoryFeature,
              rememberFocus: workspaceModeExit.rememberFocus,
              takeFocus: workspaceModeExit.takeFocus,
              onHoverNode: nodeIndex => {
                if (nodeIndex === null) { setRowHover(null); return; }
                const directIdx = bodies.findIndex(b => refOf(b)?.node === nodeIndex);
                if (directIdx >= 0) { setRowHover(directIdx); return; }
                // For modifier features (hole, fillet, chamfer, shell, etc.), highlight the body they belong to.
                const fallbackIdx = bodies.length === 1 && nodeIndex < (marker ?? doc.nodes.length) ? 0 : -1;
                setRowHover(fallbackIdx >= 0 ? fallbackIdx : null);
              },
            }}
          />
        )}
      </Profiler>

      {inPlace && (
        <InPlaceEditStatus
          session={inPlace}
          askDiscard={askDiscard}
          onFinish={finishInPlaceSession}
          onCancel={cancelInPlaceSession}
          onKeepEditing={() => setAskDiscard(false)}
          rememberFocus={workspaceModeExit.rememberFocus}
        />
      )}

      {stage !== null ? (() => {
        const pct = stageProgress && stageProgress.total > 0 ? Math.min(100, Math.max(0, Math.round(stageProgress.fraction * 100))) : null;
        return (
          <div className="card work-bar" role="status" aria-label="Working">
            <span className="mono">Working… {stage}{pct !== null ? ` (${pct}%)` : ''}</span>
            <progress className="work-progress" max={100} value={pct ?? undefined} aria-label="Operation progress" />
            <Button variant="outline" size="xs" aria-label="Cancel the computation" title="Stop it: nothing changes" onClick={stopStage}>Cancel</Button>
          </div>
        );
      })() : busy && slow && (() => {
        const pct = evalProgress && evalProgress.total > 0 ? Math.min(100, Math.max(0, Math.round(evalProgress.fraction * 100))) : null;
        return (
          <div className="card work-bar" role="status" aria-label="Working">
            <span className="mono">Working…{evalProgress?.stage ? ` ${evalProgress.stage}` : ''}{pct !== null ? ` (${pct}%)` : ''}</span>
            <progress className="work-progress" max={100} value={pct ?? undefined} aria-label="Operation progress" />
            <Button variant="outline" size="xs" aria-label="Cancel the computation" title="Stop this computation and take the change back" onClick={cancelWork}>Cancel</Button>
          </div>
        );
      })()}

      {chatRunning && previewBodies && (
        <div className="ai-preview-pill" role="status" aria-live="polite">
          <span className="ai-runtime-dot tone-accent" aria-hidden="true" />
          <span>Streaming live 3D preview…</span>
        </div>
      )}
      {showQuickstart && (
        <Suspense fallback={null}>
          <QuickstartOverlay
            runtimeSettings={aiRuntime.settings}
            resolvedRuntime={aiRuntime.resolved}
            probingLocal={aiRuntime.probingLocal}
            onUpdateRuntime={aiRuntime.updateSettings}
            onRefreshLocal={() => { void aiRuntime.refreshLocalStatus(); }}
            onSubmitPrompt={handleQuickstartPrompt}
            onSelectCard={handleQuickstartCard}
            onDropFiles={handleQuickstartDrop}
            onDismiss={() => setQuickstartDismissed(true)}
          />
        </Suspense>
      )}
      {!showQuickstart && !proposals.ghost && !compareOverlay && editChangeDiff.overlay && (() => {
        const summary = summarizeEditDiffOverlay(editChangeDiff.overlay);
        if (!summary) return null;
        return (
          <div className="edit-diff-pill" role="status" aria-label="Geometry change diff">
            <span className="edit-diff-title">{editChangeDiff.source === 'gizmo' ? 'Gizmo diff' : 'Param diff'}</span>
            {summary.addedText && (
              <span className="edit-diff-chip is-add mono">
                <span className="edit-diff-dot" />
                {summary.addedText} added
              </span>
            )}
            {summary.removedText && (
              <span className="edit-diff-chip is-remove mono">
                <span className="edit-diff-dot" />
                {summary.removedText} removed
              </span>
            )}
            <button
              type="button"
              className={'edit-diff-btn' + (editChangeDiff.pinned ? ' is-pinned' : '')}
              aria-label="Pin change diff"
              aria-pressed={editChangeDiff.pinned}
              title={editChangeDiff.pinned ? 'Unpin diff overlay' : 'Keep diff overlay visible'}
              onClick={editChangeDiff.togglePin}
            >
              {editChangeDiff.pinned ? 'Pinned' : 'Pin'}
            </button>
            <button
              type="button"
              className="edit-diff-btn"
              aria-label="Dismiss change diff"
              title="Clear diff overlay"
              onClick={editChangeDiff.clear}
            >
              <Icon name="close" small />
            </button>
          </div>
        );
      })()}

      {shouldShowContextualActionChips({
        workspace,
        rendering,
        drawing,
        sketching: !!sketch,
        hasActiveCommand: !!active,
        proposalsGhost: !!proposals.ghost,
        variantExplorerOpen,
        sectionActive: !!section,
      }) && (
        <ContextualActionChips
          ctx={ctx}
          current={fresh && !busy && !variants.showing && !instanceSel.length}
          onStart={cmd => start(cmd)}
          onStartSketch={requestSketchWorkspace}
          isolation={{
            canIsolate: !!(isolationSelection?.length || isolationBodySelection?.length),
            active: !!(isolatedInstances?.length || isolatedBodyKeys?.length),
            toggle: toggleIsolateSelection,
          }}
          onHideBodies={() => {
            const picked = selectedBodies(ctx.selection).filter(i => bodies[i]);
            if (!picked.length) return;
            const keep = (i: number) => !picked.includes(i) && !lookOf(doc, bodies[i]).hidden;
            commit(bodies.reduce((d, b, i) => withLook(d, b, { hidden: !keep(i) }), doc));
            setSelection(emptySel);
          }}
        />
      )}

      <PeekHiddenBanner store={peekHitStore} active={peekHiddenActive} doc={doc} bodies={bodies} />

      {repeatFeedback && (
        <div
          className="repeat-command-pill"
          role="status"
          aria-live="polite"
          data-repeat-feedback={repeatFeedback.empty ? 'empty' : 'invoked'}
        >
          <Icon name="restart_alt" small />
          <span>
            {repeatFeedback.empty ? repeatFeedback.label : `Repeated: ${repeatFeedback.label}`}
          </span>
          <Kbd>{formatShortcutKbd(repeatFeedback.shortcut)}</Kbd>
        </div>
      )}

      {shouldShow3dStageChrome(drawing) && (
      <ViewportStatusBar
        compactNav
        ortho={ortho}
        busy={busy}
        slow={slow}
        modelUnavailable={modelUnavailable}
        fresh={fresh}
        doc={doc}
        bodies={bodies}
        shownBodies={shownBodies}
        selection={selection}
        lastMs={lastMs}
        hasInstances={(doc.instances?.length ?? 0) > 0}
        viewportInstances={viewportInstances}
        instanceEntries={sceneInstanceBodies}
        placedBusy={placedBusy}
        meshOccurrences={meshAssembly.count}
        getGpuDrivenStats={readGpuDrivenStats}
        quickMeasurementEnabled={quickMeasurement.enabled}
        hideQuickMeasurement={Boolean(sketch || rendering || drawing)}
        cursorSink={cursorSink}
        navigationControls={{
          navigation: navigationPreferences,
          spacePanActive,
          onOpenPreferences: () => openPreferencesDialog('navigation'),
          onOpenGesturePreferences: () => openPreferencesDialog('gestures'),
          mouseGesturesEnabled: mouseGesturePreferences.preferences.enabled,
        }}
        repeatCommand={{
          target: workspace === 'Design' ? lastRepeatableTarget : null,
          shortcut: repeatShortcutPref.shortcut,
          onRepeat: () => { repeatLastCommand(); },
        }}
      />
      )}

      {shouldShow3dStageChrome(drawing) && (
      <ViewDisplayControls
        inspection={inspection}
        doc={doc}
        viewport={viewport}
        cornerRight={historyLayout.cornerRight}
        display={{
          ...viewDisplay.controls,
          isolatedInstances,
          setIsolatedInstances,
          isolationReason,
          isolationSelection,
          isolatedBodyKeys,
          setIsolatedBodyKeys,
          isolationBodySelection,
          isolationContextMode,
          setIsolationContextMode,
          peekHiddenActive,
          onTogglePeekHidden: togglePeekHidden,
        }}
        view={{
          ortho,
          sketching: !!sketch,
          wheelZoom: modelWheelZoom,
          sketchReopenCamera: sketchSession.sketchReopenCamera,
          autoScaleSketchOnFirstDimension: sketchSession.autoScaleSketchOnFirstDimension,
          sketchAlignmentGuides: sketchSession.sketchAlignmentGuides,
          quickMeasurement,
          navigationPreferences: {
            presetLabel: presetDefinitionOf(navigationPreferences.preferences.preset).label,
            open: () => openPreferencesDialog('navigation'),
          },
          mouseGesturePreferences: {
            label: mouseGesturePreferences.preferences.enabled ? `${mouseGesturePreferences.preferences.sectorCount}-slot` : 'Off',
            open: () => openPreferencesDialog('gestures'),
          },
          fitActiveSketch: sketchSession.sketchActions.fitActiveSketch,
          ao,
          setAo,
          theme,
          setTheme,
          rendering,
          printing: !!printing,
          viewBackend,
        }}
        section={{
          section,
          documentSession: docGeneration,
          setSection,
          sectionHatchOn,
          setSectionHatchOn,
          sectionBox,
          sectionFacePick,
          setSectionFacePick,
          sketchSection,
          cameraEye,
          sectionExclusion: sectionExclusionControls,
          vertexMove: sectionVertex.controls,
        }}
        analysis={{ analysis, setAnalysis, mapKind, setMapKind, mapLegend, mapUnavailableReason, mapNote, mapScope, mapHoverStore, setMapHover, mouldResult, mouldSpread, setMouldSpread }}
        picking={{
          pickFilter,
          setPickFilter,
          cyclePickFilter,
          dragSelectMode,
          setDragSelectMode,
          sharpEdgeAngle,
          setSharpEdgeAngle,
          selectionCtx: ctx,
          hasSelection: selection.faces.length > 0 || selection.edges.length > 0 || selection.bodies.length > 0 || instanceSel.length > 0,
          onRunCommand: start,
          snapStep,
          cycleSnapStep,
          contactStop,
          setSelection,
        }}
        explodeStore={robotMotion.explodeStore}
      />
      )}

      {!rendering && !drawing && !sketch && (
        <FloatingProposalBar
          controller={proposals}
          doc={doc}
          bodies={bodies}
          fresh={fresh}
          massReady={massReady}
          placedPreviewEnabled={placedPreviewEnabled}
          reviewRecovery={proposalReviewRecovery}
          shortcutsDisabled={help || palette || spatialPinPrompt.open || !!active || !!sketch || rendering || drawing}
        />
      )}
      {!rendering && !drawing && (spatialPinPrompt.open || spatialPinPrompt.pins.length > 0) && (
        <Suspense fallback={null}>
          <SpatialPinPrompt
            open={spatialPinPrompt.open}
            pins={spatialPinPrompt.pins}
            activePin={spatialPinPrompt.activePin}
            canPinSelection={spatialPinPrompt.canPinSelection}
            captureViewportAvailable={!!viewport.current || viewBackend !== null}
            onPinSelection={spatialPinPrompt.pinCurrentSelection}
            onSelectPin={spatialPinPrompt.selectPin}
            onRemovePin={spatialPinPrompt.removePin}
            onClearPins={spatialPinPrompt.clearPins}
            onSubmit={spatialPinPrompt.submit}
            onClose={spatialPinPrompt.close}
          />
        </Suspense>
      )}

      {palette && (
        <Suspense fallback={null}>
          <Palette
            ctx={ctx}
            execution={{ showingVariant: variants.showing, fresh, busy }}
            onRun={start}
            onClose={() => setPalette(false)}
            extra={paletteExtra}
            activeDomainPacks={activeDomainPacks}
            onActivateDomainPack={activateDomainPack}
            autoFinishSketch={sketch ? {
              hasGeometry: Boolean(sketch.shape || sketch.done?.length),
              hasText: sketch.shape?.kind === 'text' || Boolean(sketch.done?.some(item => item.kind === 'text')),
            } : undefined}
          />
        </Suspense>
      )}
      {help && (
        <ShortcutHelp
          onClose={() => setHelp(false)}
          repeatShortcut={repeatShortcutPref.shortcut}
          gestureTriggerLabel={gestureTriggerSummary.activeLabel}
        />
      )}
      {navPrefsOpen && (
        <Suspense fallback={null}>
          <NavigationPreferencesDialog
            open={navPrefsOpen}
            onClose={() => setNavPrefsOpen(false)}
            navigation={navigationPreferences}
            reverseWheelZoom={modelWheelZoom?.enabled}
            onReverseWheelZoomChange={modelWheelZoom ? (next => modelWheelZoom.set(next)) : undefined}
            mouseGestures={mouseGesturePreferences}
            repeatShortcut={repeatShortcutPref}
            initialTab={navPrefsTab}
          />
        </Suspense>
      )}
      {historyMenu && (
        <Suspense fallback={null}>
          <FeatureHistoryMenu
            doc={doc}
            ctx={ctx}
            marker={marker}
            historyMenu={historyMenu}
            close={() => setHistoryMenu(null)}
            beforeEdit={action => workspaceModeExit.switchWhenReady(action, { originFocus: historyMenu?.focus, readFeature: readFeatureTransitionDraft })}
            editors={{
              setEditNode,
              setInstanceSel,
              setDirectSel,
              editSketch: sketchSession.sketchActions.editSketch,
              exportSketchDxf,
              explodeText: explodeTextNode,
              cancel,
              beginSkeleton: skel.begin,
              setSelection,
            }}
            history={{ toggleSuppress, reorder, setMarker, deleteNode, removeHistory }}
          />
        </Suspense>
      )}
      {sketch && sketchSession.sketchMenu && (
        <ContextMenu
          at={sketchSession.sketchMenu.at}
          title="SKETCH"
          ctx={ctx}
          commands={false}
          onClose={() => sketchSession.setSketchMenu(null)}
          onRun={() => {}}
          actions={[
            ...((sketch.shape?.kind === 'text' || (sketch.done ?? []).some(item => item.kind === 'text')) ? [{
              label: 'Explode text',
              icon: 'cad-explode-text',
              run: () => {
                sketchSession.setSketchMenu(null);
                sketchSession.sketchActions.explodeSketchText();
              },
            }] : []),
            ...(sketchSession.sketchMenu.point ? [{
              label: 'Place text here',
              icon: 'cad-sk-text',
              run: () => {
                const pt = sketchSession.sketchMenu!.point!;
                sketchSession.setSketchMenu(null);
                sketchSession.placeTextAt(pt);
              },
            }] : []),
            {
              label: 'Select',
              icon: 'cad-sk-select',
              shortcut: 'S',
              run: () => {
                sketchSession.setSketchMenu(null);
                setSketch(current => (current ? switchTool(current, 'select') : current));
              },
            },
            {
              label: 'Finish sketch',
              icon: 'check',
              shortcut: 'Enter',
              run: () => {
                sketchSession.setSketchMenu(null);
                sketchSession.finishSketch();
              },
            },
          ]}
        />
      )}
      {!modelUnavailable && menu && (
        <Suspense fallback={null}>
          <ViewContextMenu
            model={{
              doc,
              bodies,
              ctx,
              placed: placedMeasureContext ? liveMeasurement.placedSources : undefined,
              placedMeasureContextReady,
              canRotateAtEdge: () => nativeVertexReady && shownDoc === doc && previewMode === 'none' && !section && !measure &&
                !rendering && !drawing && !sketch && !activeStore.get() && ownsEvaluatedSource(),
            }}
            menu={menu}
            setMenu={setMenu}
            viewport={viewport}
            onAskAi={spatialPinPrompt.openFromContextMenu}
            onShowHiddenUnderCursor={restoreHiddenUnderCursor}
            onOpenSelectOther={(at, candidates) => openSelectOther(at, candidates, false)}
            onEditInPlace={!inPlace ? startInPlace : undefined}
            onPrintFace={() => { void applyPrintFaceSelection(); }}
            isolation={{
              canIsolate: !!(isolationSelection?.length || isolationBodySelection?.length),
              active: !!(isolatedInstances?.length || isolatedBodyKeys?.length),
              toggle: toggleIsolateSelection,
            }}
            changes={{ commit, start, deleteSelection, setSelection, setMeasure, setEditNode }}
          />
        </Suspense>
      )}
      {!modelUnavailable && selectOther && (
        <Suspense fallback={null}>
          <SelectOtherMenu
            menu={selectOther}
            onPick={pickSelectOtherCandidate}
            onHover={setSelectOtherHover}
            onClose={() => { setSelectOther(null); setSelectOtherHover(null); }}
          />
        </Suspense>
      )}

      {cutListView && (
        <Suspense fallback={null}>
          <CutListModal doc={doc} bodies={bodies} material={material} name={fileName.replace(/[^\w.-]+/g, '_')} onClose={() => setCutListView(false)} />
        </Suspense>
      )}
      {flatPattern && <Suspense fallback={<div className="toast card recovery flat-pattern muted small" role="status">Loading flat pattern…</div>}><FlatPatternDialog {...flatPattern} /></Suspense>}
      {!workerFailure && dxfAsk && (
        <Suspense fallback={null}>
          <DxfImportDialog
            ask={dxfAsk}
            onConfirm={confirmDxfImport}
            onCancel={() => setDxfAsk(null)}
          />
        </Suspense>
      )}
      {!workerFailure && (meshAsk || repairAsk || stlAsk) && (
        <Suspense fallback={null}>
          <MeshFileDialogs controller={meshImport}>
            {stlAsk ? <ModelExportDialogs controller={modelExports} /> : null}
          </MeshFileDialogs>
        </Suspense>
      )}
      <StudioNoticeStack
        recovery={recovery}
        notice={workerFailure || (!cascade && !meshAsk && !repairAsk && !dxfAsk && !stepAsk && !stlAsk) ? toast : null}
        restoreRecovery={recoveryActions.restore}
        discardRecovery={recoveryActions.discard}
        dismissNotice={workerFailure ? undefined : () => setToast(null)}
      >
        {cascade ? <Suspense fallback={null}><DeleteDependentsDialog request={cascade} onCancel={() => setCascade(null)} onDelete={deleteCascade} /></Suspense> : null}
      </StudioNoticeStack>
    </>
  );
}
