import { Profiler, Suspense, lazy } from 'react';
import { featureLabel, fmt } from '@barocss/cad-model/engine/doc';
import { pointsBounds } from '../../skeleton/skeletonBounds';
import { defaultPbrForMaterial } from '../../viewport/renderAppearanceResolve';
import { lookKey, lookKeyChain, lookOf, ownLookKey } from '@barocss/cad-model/app';
import type { Appearance } from '@barocss/cad-model/doc';
import { commands, selectedBodies } from '@barocss/cad-model/app/commands';
import { renderKeysOf, singleTop } from '../../assembly/nestedSelection';
import { selectedInstanceActions } from '../../assembly/selectedInstanceActions';
import { onBlockRender } from '../../devRenders';
import { ToolIconButton } from '@/components/ui/tool-button';
import { Icon } from '../../ui/atoms';
import { BomPanel } from '../../ui/BomPanel';
import { HistoryFeatureEditor } from '../../ui/HistoryFeatureEditor';
import { InstanceInspector } from '../../ui/InstanceInspector';
import { InterferenceInspector } from '../../ui/MeasurementInspector';
import { NamedSectionViews } from '../../ui/NamedSectionViews';
import { RebuildPanel } from '../../ui/RebuildPanel';
import { SelectedInstancesPanel } from '../../ui/SelectedInstancesPanel';
import { SelectionInspector } from '../../ui/SelectionInspector';
import { ClearancePanel } from '../../viewport/ClearancePanel';
import { supportsPlacedBoxSnapRotation } from '../../viewport/placedBoxSnap';
import { NO_INSTANCES } from '../studioConstants';
import { resolveInspectorSurface } from '../workspaceIa';
import type { StudioSessionController } from './useStudioSessionController';

import { Button } from '@/components/ui/button';
const RobotInspector = lazy(() => import('../../robot/RobotInspector').then(m => ({ default: m.RobotInspector })));
const AssemblyCutHud = lazy(() => import('../../ui/AssemblyCutHud').then(m => ({ default: m.AssemblyCutHud })));
const AssemblyStepsPanel = lazy(() => import('../../ui/AssemblyStepsPanel').then(m => ({ default: m.AssemblyStepsPanel })));
const BridgeCurvePanel = lazy(() => import('../../ui/BridgeCurvePanel').then(m => ({ default: m.BridgeCurvePanel })));
const CagePanel = lazy(() => import('../../ui/CagePanel').then(m => ({ default: m.CagePanel })));
const DirectFillPanel = lazy(() => import('../../ui/DirectFillPanel').then(m => ({ default: m.DirectFillPanel })));
const DirectInspector = lazy(() => import('../../ui/DirectInspector').then(m => ({ default: m.DirectInspector })));
const GravityExperimentPanel = lazy(() => import('../../ui/GravityExperimentPanel').then(m => ({ default: m.GravityExperimentPanel })));
const InsetSourceReview = lazy(() => import('../../ui/InsetSourceReview').then(m => ({ default: m.InsetSourceReview })));
const KicadPcbPanel = lazy(() => import('../../ui/KicadPcbPanel').then(m => ({ default: m.KicadPcbPanel })));
const LibraryPanel = lazy(() => import('../../ui/LibraryPanel').then(m => ({ default: m.LibraryPanel })));
const ManufactureWorkspacePanel = lazy(() => import('../../ui/ManufactureWorkspacePanel').then(m => ({ default: m.ManufactureWorkspacePanel })));
const SimulateWorkspacePanel = lazy(() => import('../../ui/SimulateWorkspacePanel').then(m => ({ default: m.SimulateWorkspacePanel })));
const MatePanel = lazy(() => import('../../ui/MatePanel').then(m => ({ default: m.MatePanel })));
const MidpointSketchReview = lazy(() => import('../../ui/MidpointSketchReview').then(m => ({ default: m.MidpointSketchReview })));
const ReferenceCanvasPanel = lazy(() => import('../../ui/ReferenceCanvasPanel').then(m => ({ default: m.ReferenceCanvasPanel })));
const StepAssemblyCheckPanel = lazy(() => import('../../ui/StepAssemblyCheckPanel').then(m => ({ default: m.StepAssemblyCheckPanel })));
const SkeletonPanel = lazy(() => import('../../ui/SkeletonPanel').then(m => ({ default: m.SkeletonPanel })));
const StudioSketchInspector = lazy(() => import('../../ui/StudioSketchInspector').then(m => ({ default: m.StudioSketchInspector })));
const VariantsPanel = lazy(() => import('../../ui/VariantsPanel').then(m => ({ default: m.VariantsPanel })));
const RenderPanel = lazy(() => import('../../ui/RenderPanel').then(m => ({ default: m.RenderPanel })));

/**
 * Single-purpose Right Contextual Inspector (#934):
 * Uses `resolveInspectorSurface` so only the active selection editor, workspace panel,
 * or command HUD renders at a time — eliminating stacked vertical scroll walls.
 */
export function StudioInspectorColumn({ c, showSecondaryTools = true }: { c: StudioSessionController; showSecondaryTools?: boolean }) {
  const {
    doc, docNow, evaluated, evaluatedRef, bodies, bodiesRef, fresh, busy, massReady,
    fileName, docGeneration, workerSession, workerSessionNow, markerNow, inPlaceNow, shownVariant,
    openIntent, engine, revision, viewport, selection, instanceSel, directSel,
    workspace, drawing, sketch, active, editNode,
    bomOpen, setBomOpen, rebuildOpen, setRebuildOpen, variantsOpen, setVariantsOpen,
    libraryOpen, setLibraryOpen, paramsOpen,
    stepsShown, stepsPanel,
    render, renderGeometryReady, renderShots, commitRender, exportImage, fov, setFov,
    measurementReadouts, cutDraft, cutEditor, nestedPartPanel, groupMoveBlocked,
    canChangeDocument, commit, commitInstances, commitParts, commitAssembly, commitDirect,
    commitFitTables, pushUndo, setDoc, setDirty, setSelection, setInstanceSel, setDirectSel,
    setEditNode, setActive, setToast, variants, rebuildStore, effectiveDisplayMode,
    modelExports, assembly, bearingEditor, setInstanceEdit, instDrag,
    instanceBodies, placedBusy, pickInstanceRow, patternEdit, startInPlace, robotMotion, videoBusy, recordVideo,
    bridge, directFill, poleEditor, directCurveVisible, directCurvature, start,
    interference, cageInputActive, cageEd, sketch3dInputActive, skel,
    skeletonItems, skeletonSel, toggleSkeletonHidden, openSkeletonEditor,
    material, setMaterial, showBox, setShowBox, inertiaAt, setInertiaAt,
    sketchSession, loadBendTable, setFlatView, setCutListView, separate,
    vertexExtrude, matchBoxDimensions, edgeInspection,
    commandDoc, ctx, effectiveParameters, discardFeatureDraft, replaceRevolveAxis, startRevolveAxisReplacement,
    editPivotFace, parameterEdit, applyRoundedInsetEdit, insetSource, insetRelink,
    insetReview, midpointReview, midpointSketch, cancelNativeReview,
    stageFeatureCandidate, publishFilletStations, replacementEndpointLocations,
    historyEndpointLocations, historyAlign, oppositeRadiusPreview, readAlignHistoryTargets,
    heldDraftFace, shellFaceEditor, shellFaceReplacement, finishEdgeEditor, edgeReplacement,
    reportNodeEditorDraft, deleteNode, closeHistoryEditor, discardDirectCandidateRef,
    nodeEditorDraft, bearingEditScope, ownsEvaluatedSource,
    constraintInspection, sketchGeneration, objectSnapKinds, setObjectSnapKinds,
    usesNativeCrossings, placedSketchSnaps, setSketch, featureDiagnostic,
    activeDomainPacks, toggleDomainPack, manufactureTab, selectManufactureTab,
    printOptions, commitPrintPreview, commitPrintDirection, printState, printReason, printWarnings, printScopeHint,
    applyPrintFace, resetBodyPrintFace, printFaceControls, printPlacement, printPrinterControls, customPrinters,
    camOptions, patchCam, camState, camReason,
    askStlExport, exportThreeMf, mapKind, setMapKind, setMapHover, setMouldSpread,
    simulationMode, setSimulationMode, simulationOutcome, simulationOverlayEnabled, setSimulationOverlayEnabled,
    digitalTwinSession, twinReplayIndex, setTwinReplayIndex,
    commitSimulationStudy, runSimulationSolve, clearSimulationResults,
    previewMode, clearanceNear, setClearanceNear, clearanceDisplay, clearanceReason, clearanceLabels,
    stepAsk, routePanelOpen, sectionViews, referenceCanvases,
    pcbStepManifest, setPcbStepManifest, pcbFitSpec, setPcbFitSpec,
    pcbFitOverlayEnabled, setPcbFitOverlayEnabled, pcbEnclosureFitReport,
    pcbFitValidity, pcbRevisionCandidate, pcbRevisionBusy, pcbRevisionError,
    pcbRevisionResolution, pcbRevisionDiff, loadPcbRevisionFile, loadPcbRevisionManifest,
    clearPcbRevisionCandidate, setPcbRevisionTarget, confirmPcbRevisionOriginOffset,
    setPcbRevisionComponentIdentity, clearPcbRevisionResolution, applyPcbRevision,
    rerunPcbFitInspection,
  } = c;

  const surface = resolveInspectorSurface({
    workspace,
    hasActiveCommand: !!active,
    stepAsk: !!stepAsk,
    routePanelOpen,
    hasInsetReview: !!insetReview,
    hasMidpointReview: !!midpointReview,
    sketching: !!sketch,
    bomOpen,
    rebuildOpen,
    variantsOpen,
    libraryOpen,
    hasMeasurement: measurementReadouts.hasActiveMeasurement,
    hasCutDraft: !!cutDraft,
    cageActive: !!(cageInputActive && cageEd.session && doc.nodes[cageEd.session.node]),
    skeletonActive: !!(sketch3dInputActive && skel.session),
    hasBridgeActive: !!bridge.shown,
    hasDirectFillActive: !!directFill.shown,
    hasDirectSelection: directSel.length > 0 && !!doc.direct,
    hasInterference: !!(interference.result && fresh),
    stepsShown,
    hasNestedPart: !!nestedPartPanel,
    instanceSelectionCount: instanceSel.length,
    hasAssemblyDraft: !!assembly.draft,
    roboticsPackActive: activeDomainPacks.has('robotics'),
    hasJointTree: !!robotMotion.jointTree,
    clearanceActive: previewMode === 'clearance',
  });

  const selectedFlatBody = surface === 'manufacture'
    ? selectedBodies(selection).map(i => bodies[i]).find(b => b?.flat)
    : undefined;
  const firstSheetBody = surface === 'manufacture'
    ? (selectedFlatBody ?? bodies.find(b => b.flat))
    : undefined;
  const hasFrameBody = surface === 'manufacture' && doc.nodes.some(n => n.kind === 'frame' || n.kind === 'frame-member');

  return (
    <Profiler id="right-col" onRender={onBlockRender}>
      <div className="right-col" data-inspector-surface={surface}>
        <Suspense fallback={<div className="muted small" style={{ padding: 12 }}>Loading workspace…</div>}>
        {surface === 'inset-review' && insetReview && (
          <InsetSourceReview review={insetReview} cancel={() => insetRelink.cancel(true)} apply={insetRelink.apply} />
        )}

        {surface === 'midpoint-review' && midpointReview && (
          <MidpointSketchReview review={midpointReview} cancel={cancelNativeReview} adopt={midpointSketch.adopt} />
        )}

        {surface === 'sketch' && sketch && (
          <>
          <StudioSketchInspector
            sketch={sketch}
            document={{ shown: doc, live: docNow }}
            constraints={constraintInspection}
            draft={{
              coordinateFeedback: sketchSession.coordinateFeedback,
              sketchIssue: sketchSession.sketchIssue,
              renderedSketch: sketchSession.renderedSketch,
              liveShape: sketchSession.liveShape,
              updateShape: sketchSession.updateShape,
              setActiveOutline: sketchSession.setActiveOutline,
              setSketch,
              generation: sketchGeneration,
              pickerGeneration: sketchSession.bezierPickerOwner.generation,
              finishError: sketchSession.sketchActions.finishError,
            }}
            tools={{
              twoPoint: sketchSession.twoPointSnap,
              circle: sketchSession.circleChord,
              extension: sketchSession.arcExtensionSnap,
              objectKinds: objectSnapKinds,
              setObjectKinds: setObjectSnapKinds,
              alignmentGuides: sketchSession.sketchAlignmentGuides,
              crossingToolSupported: usesNativeCrossings,
              placedRotationLimited: placedSketchSnaps?.sources.some(({ instance }) => !supportsPlacedBoxSnapRotation(instance.rotation)),
              closeDimension: () => sketchSession.sketchViewportActions.onDimEdit?.(null),
              gap: sketchSession.pathGap,
              scan: sketchSession.overlaidLines,
              openEnds: sketchSession.openEnds,
              textAnchorHint: sketchSession.textAnchor,
            }}
            edit={{
              place: sketchSession.sketchActions.placeSketch,
              recoverDimension: sketchSession.sketchViewportActions.recoverPanelDimension,
              recoverCoordinate: sketchSession.sketchViewportActions.recoverPanelCoordinate,
              onOffset: sketchSession.sketchActions.offsetSketch,
              onEditOffset: sketchSession.sketchActions.editSketchOffset,
              onRemoveOffset: sketchSession.sketchActions.removeSketchOffsetRelation,
              onLinkedInset: sketchSession.sketchActions.linkSketchInset,
              onToCurves: sketchSession.sketchActions.sketchToCurves,
              onExplodeText: sketchSession.sketchActions.explodeSketchText,
              onAddAnotherText: sketchSession.addAnotherText,
              onUseOutline: sketchSession.sketchActions.useFaceOutline,
              onFinishOpenPath: () => sketchSession.finishSketch({ allowOpen: true }),
              band: {
                make: sketchSession.sketchActions.makeSketchBand,
                edit: sketchSession.sketchActions.editSketchBand,
                remove: sketchSession.sketchActions.removeSketchBand,
              },
            }}
          />
          {referenceCanvases.canvases.length > 0 && (
            <ReferenceCanvasPanel controller={referenceCanvases} inSketch />
          )}
          </>
        )}

        {surface === 'render' && (() => {
          const instanceRender = renderKeysOf(instanceSel, id => instanceBodies.get(id));
          const baseKeys = selectedBodies(selection).map(i => {
            const b = bodies[i];
            if (!b) return undefined;
            return render.appearances[b.key] ? b.key : ownLookKey(doc.nodes, b);
          }).filter((k): k is string => !!k);
          const allSelectedKeys = [...baseKeys, ...instanceRender.keys];
          const firstKey = allSelectedKeys[0];
          let inheritedAppearance: Appearance | undefined;
          if (firstKey && !render.appearances[firstKey]) {
            if (firstKey.startsWith('inst:')) {
              const rest = firstKey.slice(5);
              const sep = rest.indexOf(':');
              if (sep > 0) {
                const instId = rest.slice(0, sep), bodyKey = rest.slice(sep + 1);
                const inst = doc.instances?.find(i => i.id === instId);
                const instBody = instanceBodies.get(instId)?.bodies.find(b => b.key === bodyKey);
                const instLookKey = inst && instBody ? lookKey(inst.doc.nodes, instBody) : undefined;
                const instRender = inst?.doc.render?.appearances?.[bodyKey]
                  ?? (instLookKey ? inst?.doc.render?.appearances?.[instLookKey] : undefined);
                if (instRender) {
                  inheritedAppearance = instRender;
                } else {
                  const baseLook = inst && instBody ? lookOf(inst.doc, instBody) : inst?.doc.bodies?.[bodyKey];
                  const rawColor = inst?.looks?.[bodyKey]?.color ?? baseLook?.color;
                  const matPbr = defaultPbrForMaterial(inst?.looks?.[bodyKey]?.material ?? baseLook?.material);
                  if ((typeof rawColor === 'string' && rawColor.startsWith('#')) || matPbr) {
                    inheritedAppearance = {
                      ...render.defaultAppearance,
                      ...(matPbr ?? {}),
                      ...(typeof rawColor === 'string' && rawColor.startsWith('#') ? { color: rawColor as `#${string}` } : {}),
                    };
                  }
                }
              }
            } else {
              const body = bodies.find(b => b.key === firstKey || ownLookKey(doc.nodes, b) === firstKey || lookKey(doc.nodes, b) === firstKey);
              const ancestorRender = body
                ? lookKeyChain(doc.nodes, body).map(k => render.appearances[k]).find((a): a is Appearance => !!a)
                : undefined;
              if (ancestorRender) {
                inheritedAppearance = ancestorRender;
              } else {
                const look = body ? lookOf(doc, body) : doc.bodies?.[firstKey];
                const rawColor = look?.color;
                const matPbr = defaultPbrForMaterial(look?.material);
                if ((typeof rawColor === 'string' && rawColor.startsWith('#')) || matPbr) {
                  inheritedAppearance = {
                    ...render.defaultAppearance,
                    ...(matPbr ?? {}),
                    ...(typeof rawColor === 'string' && rawColor.startsWith('#') ? { color: rawColor as `#${string}` } : {}),
                  };
                }
              }
            }
          }
          return (
            <RenderPanel
              key={docGeneration}
              render={render}
              lookDisabled={instanceRender.mode === 'disabled' && !selectedBodies(selection).length}
              note={instanceRender.nested ? 'A part inside a sub-assembly is styled through its sub-assembly: select the sub-assembly.' : undefined}
              onError={m => {
                if (docNow.current === doc) setToast({ title: 'Could not use that image', hint: m, detail: '', documentSource: { doc } });
              }}
              available={viewport.current?.backend === 'webgpu'}
              geometryReady={renderGeometryReady}
              selectedKeys={allSelectedKeys}
              inheritedAppearance={inheritedAppearance}
              onChange={commitRender}
              onExport={exportImage}
              shots={{
                count: renderShots.shots.length,
                max: renderShots.maxShots,
                capturing: renderShots.capturing,
                compareActive: renderShots.compare.active,
                onCapture: () => { void renderShots.captureLiveShot(); },
                onRecordShot: (blob, options) => renderShots.recordRenderedShot(blob, options),
                onToggleCompare: () => renderShots.toggleCompare(),
              }}
              fov={fov}
              onPickFocus={done => viewport.current?.pickRenderFocus(done)}
              onCreatePathTrace={options => viewport.current?.createRenderPathTrace(options) ?? Promise.reject(new Error('The viewport is not ready.'))}
              onSyncPathTraceCamera={session => viewport.current?.syncRenderPathTraceCamera?.(session)}
              imageName={`${fileName}.png`}
              onFov={deg => { const cam = viewport.current?.getCamera(); if (cam) { viewport.current?.setCamera({ ...cam, fovY: deg * Math.PI / 180 }); setFov(deg); } }}
              onSaveCamera={() => { const cam = viewport.current?.getCamera(); if (cam) commitRender({ ...render, camera: cam }); }}
              onUseCamera={() => { if (render.camera) { viewport.current?.setCamera(render.camera); setFov(Math.round(render.camera.fovY * 180 / Math.PI)); } }}
            />
          );
        })()}

        {surface === 'manufacture' && (
          <ManufactureWorkspacePanel
            tab={manufactureTab}
            onTab={selectManufactureTab}
            doc={doc}
            bodies={bodies}
            ctx={ctx}
            onStartCommand={start}
            print={{
              resetKey: doc,
              options: printOptions,
              onOptions: commitPrintPreview,
              onDirection: commitPrintDirection,
              state: printState,
              reason: printReason,
              warnings: printWarnings,
              scopeHint: printScopeHint,
              printFace: printFaceControls,
              placement: printPlacement,
              printerControls: printPrinterControls,
            }}
            cam={{
              options: camOptions,
              onOptions: patchCam,
              state: camState,
              reason: camReason,
            }}
            exports={{
              threeMf: () => void exportThreeMf(),
              stl: askStlExport,
              threeMfObjectsMode: modelExports.threeMfObjectsMode,
              onThreeMfObjectsMode: modelExports.setThreeMfObjectsMode,
              threeMfEmbedThumbnail: modelExports.threeMfEmbedThumbnail,
              onThreeMfEmbedThumbnail: modelExports.setThreeMfEmbedThumbnail,
              slicer: {
                config: modelExports.slicerConfig,
                busy: modelExports.slicerBusy,
                lastHandoff: modelExports.lastSlicerHandoff,
                fileName,
                onConfig: modelExports.updateSlicerConfig,
                onSend: () => { void modelExports.sendToSlicer(); },
              },
            }}
            sheet={{
              hasSheetBody: !!firstSheetBody,
              openFlatPattern: () => { if (firstSheetBody) setFlatView(firstSheetBody.key); },
            }}
            frame={{
              hasFrameBody,
              openCutList: () => setCutListView(true),
            }}
            mould={{
              mapKind,
              hasPull: !!doc.mould?.pull,
              onMapKind: kind => { setMapHover(null); setMouldSpread(0); setMapKind(kind); },
            }}
          />
        )}

        {surface === 'simulate' && (
          <SimulateWorkspacePanel
            doc={doc}
            bodies={bodies}
            selectedFaces={selection.faces}
            mode={simulationMode}
            onMode={setSimulationMode}
            outcome={simulationOutcome}
            digitalTwinSession={digitalTwinSession}
            twinReplayIndex={twinReplayIndex}
            onTwinReplayIndex={setTwinReplayIndex}
            overlayEnabled={simulationOverlayEnabled}
            onOverlayEnabled={setSimulationOverlayEnabled}
            onCommitStudy={commitSimulationStudy}
            onSolve={runSimulationSolve}
            onClearResults={clearSimulationResults}
          />
        )}

        {surface === 'library' && (
          <LibraryPanel
            doc={doc}
            documentSession={docGeneration}
            customPrinters={customPrinters}
            onCommit={next => commit(next)}
            onFitTableCommit={next => { void commitFitTables(next); }}
            onClose={() => setLibraryOpen(false)}
            onError={(title, hint) => setToast({ title, hint, detail: '' })}
            onQuote={() => { void modelExports.exportQuote(); }}
          />
        )}

        {surface === 'bom' && (
          <BomPanel
            doc={doc}
            name={fileName}
            evaluate={d => engine.part(d, revision.current++, 'read')}
            onCommit={next => commit(next, false)}
            onClose={() => setBomOpen(false)}
            onError={(title, hint) => setToast({ title, hint, detail: '', documentSource: { doc, name: fileName } })}
          />
        )}

        {surface === 'rebuild' && (
          <RebuildPanel
            store={rebuildStore}
            evaluated={evaluated}
            busy={busy}
            problems={assembly.problems}
            mode={effectiveDisplayMode}
            viewport={viewport}
            onClose={() => setRebuildOpen(false)}
          />
        )}

        {surface === 'variants' && (
          <VariantsPanel
            doc={doc}
            variants={variants}
            onCommit={next => commit(next, false)}
            onError={hint => setToast({ title: 'Variants: refused', hint, detail: '' })}
            onClose={() => setVariantsOpen(false)}
          />
        )}

        {surface === 'measurement' && (
          <>
            {measurementReadouts.panel}
            {measurementReadouts.pinnedPanel}
          </>
        )}

        {surface === 'assembly-cut' && cutDraft && (
          <AssemblyCutHud
            draft={cutDraft}
            instances={doc.instances ?? NO_INSTANCES}
            problem={cutEditor.problem()}
            onChange={cutEditor.change}
            onAddSelected={cutEditor.addSelected}
            onApply={cutEditor.apply}
            onCancel={cutEditor.cancel}
          />
        )}

        {surface === 'cage' && cageEd.session && doc.nodes[cageEd.session.node] && (
          <CagePanel editor={cageEd} name={featureLabel(doc.nodes[cageEd.session.node], cageEd.session.node, doc.nodes)} />
        )}

        {surface === 'skeleton' && skel.session && (
          <SkeletonPanel editor={skel} name={skel.session.node === null ? 'new skeleton' : featureLabel(doc.nodes[skel.session.node], skel.session.node, doc.nodes)} />
        )}

        {surface === 'bridge-curve' && <BridgeCurvePanel bridge={bridge} />}

        {surface === 'direct-fill' && <DirectFillPanel tool={directFill} />}

        {surface === 'direct' && doc.direct && (
          <>
            <BridgeCurvePanel bridge={bridge} />
            <DirectFillPanel tool={directFill} />
            <DirectInspector
              doc={doc}
              directSel={directSel}
              onSelect={setDirectSel}
              poleControls={poleEditor.controls}
              curveCurvature={directCurveVisible ? directCurvature : undefined}
              changes={{ commitDirect }}
              onThicken={(id, t, side) => {
                if (directSel.length === 1 && directSel[0] === id) start(commands.find(cmd => cmd.id === 'thicken')!, { t, side });
              }}
              onSew={(ids, tol) => {
                if (ids.length === directSel.length && ids.every((id, i) => id === directSel[i])) start(commands.find(cmd => cmd.id === 'sew')!, { tol });
              }}
              onNotice={setToast}
            />
          </>
        )}

        {surface === 'interference' && interference.result && (
          <InterferenceInspector
            doc={doc}
            bodies={bodies}
            clashes={interference.result}
            setClashes={interference.close}
            setSelection={next => { if (interference.ownsResult()) setSelection(next); }}
          />
        )}

        {surface === 'assembly-steps' && <AssemblyStepsPanel {...stepsPanel} />}

        {surface === 'nested-part' && nestedPartPanel}

        {surface === 'mate' && !!doc.instances?.length && (
          <MatePanel
            assembly={assembly}
            instances={doc.instances}
            instance={singleTop(instanceSel)}
            onRefused={why => setToast({ title: 'The mate was refused', hint: why, detail: '' })}
          />
        )}

        {surface === 'selected-instances' && instanceSel.every(id => !id.includes('/') && doc.instances?.some(i => i.id === id)) && (
          <>
          <SelectedInstancesPanel
            doc={doc}
            moveBlocked={groupMoveBlocked}
            instances={doc.instances!.filter(i => instanceSel.includes(i.id))}
            onAlign={() => { const cmd = commands.find(item => item.id === 'align'); if (cmd) start(cmd); }}
            onDistribute={() => { const cmd = commands.find(item => item.id === 'distribute'); if (cmd) start(cmd); }}
            {...selectedInstanceActions({
              doc,
              selected: instanceSel,
              moveBlocked: groupMoveBlocked,
              canChangeDocument,
              commitInstances,
              groundMany: assembly.groundMany,
              notice: setToast,
            })}
          />
          <NamedSectionViews sectionViews={sectionViews} />
          </>
        )}

        {surface === 'instance' && instanceSel.length === 1 && (
          <>
            <InstanceInspector
              model={{ doc, selectedId: instanceSel[0], entry: instanceBodies.get(instanceSel[0]), liveDrag: instDrag }}
              bearing={{
                selected: bearingEditor.selected,
                blocked: bomOpen || libraryOpen || paramsOpen || drawing || !!active,
                pending: bearingEditor.pending,
                close: () => setInstanceEdit(null),
                apply: (session, nodes) => bearingEditor.apply(session, nodes, commitInstances),
              }}
              assembly={assembly}
              changes={{ commitInstances, commitParts, commitAssembly, patternEdit, startInPlace, clearSelection: () => setInstanceSel([]) }}
              onNotice={setToast}
            />
            {!!doc.instances?.length && !!singleTop(instanceSel) && (
              <MatePanel
                assembly={assembly}
                instances={doc.instances}
                instance={singleTop(instanceSel)}
                onRefused={why => setToast({ title: 'The mate was refused', hint: why, detail: '' })}
              />
            )}
            <NamedSectionViews sectionViews={sectionViews} />
          </>
        )}

        {surface === 'clearance' && (
          <aside className="card props" aria-label="Clearance">
            <div className="card-title">CLEARANCE</div>
            <ClearancePanel
              resetKey={doc}
              near={clearanceNear}
              onNear={setClearanceNear}
              display={clearanceDisplay}
              reason={clearanceReason}
              labels={clearanceLabels}
            />
          </aside>
        )}

        {surface === 'robot' && (robotMotion.jointTree ? (
          <>
            <RobotInspector
              controller={robotMotion.robotExports}
              motion={robotMotion.joints}
              loopMotionContext={robotMotion.loopMotionContext}
              chosenMotion={robotMotion.chosenMotion}
              video={{ busy: videoBusy, record: recordVideo }}
              changes={{ canChangeDocument, pushUndo, setDoc, setDirty }}
              engine={engine}
            />
            <GravityExperimentPanel doc={doc} joints={robotMotion.jointTree.joints} />
          </>
        ) : (
          <aside className="card props" aria-label="Joints">
            <div className="card-title">
              JOINTS
              <ToolIconButton size="tiny" aria-label="Close joints" onClick={() => toggleDomainPack('robotics')}>
                <Icon name="close" small />
              </ToolIconButton>
            </div>
            <div className="empty">
              No assembly joints yet. Place parts as instances and add mates (Concentric, Coincident, Distance) to build a kinematic joint tree, or open a Robot sample from Templates.
            </div>
          </aside>
        ))}

        {surface === 'selection' && (
          <>
          <ReferenceCanvasPanel controller={referenceCanvases} />
          {(doc.pcb || doc.instances?.some(i => !!i.doc.pcb)) && (
            <KicadPcbPanel
              doc={doc}
              selectedInstanceIds={instanceSel}
              onVisualChange={next => { void setDoc(next); }}
              onModelCommit={next => { commit(next, true, true, true); }}
              onNotice={setToast}
            />
          )}
          {!doc.pcb && !doc.instances?.some(i => !!i.doc.pcb) && (
            <StepAssemblyCheckPanel
              doc={doc}
              rootBodies={bodies}
              instanceBodies={instanceBodies}
              placedBusy={placedBusy}
              manifest={pcbStepManifest}
              onManifestChange={setPcbStepManifest}
              fitSpec={pcbFitSpec}
              onFitSpecChange={setPcbFitSpec}
              fitReport={pcbEnclosureFitReport}
              fitValidity={pcbFitValidity}
              onRerunFitCheck={rerunPcbFitInspection}
              fitOverlayEnabled={pcbFitOverlayEnabled}
              onFitOverlayToggle={setPcbFitOverlayEnabled}
              revisionCandidate={pcbRevisionCandidate}
              revisionBusy={pcbRevisionBusy}
              revisionError={pcbRevisionError}
              revisionResolution={pcbRevisionResolution}
              revisionDiff={pcbRevisionDiff}
              onLoadRevisionFile={loadPcbRevisionFile}
              onLoadRevisionManifest={loadPcbRevisionManifest}
              onClearRevision={clearPcbRevisionCandidate}
              onSelectRevisionTarget={setPcbRevisionTarget}
              onConfirmRevisionOriginOffset={confirmPcbRevisionOriginOffset}
              onSetRevisionComponentIdentity={setPcbRevisionComponentIdentity}
              onClearRevisionResolution={clearPcbRevisionResolution}
              onApplyRevision={applyPcbRevision}
              onSelectInstance={id => pickInstanceRow(id, false)}
              onNotice={setToast}
            />
          )}
          <SelectionInspector
            model={{ doc, evaluated, bodies, fresh, busy, massReady }}
            selection={selection}
            materialSettings={{ material, setMaterial }}
            display={{ showBox, setShowBox, inertiaAt, setInertiaAt }}
            printObjectsMode={modelExports.threeMfObjectsMode}
            changes={{
              commit,
              setSelection,
              edgesToCurves: sketchSession.sketchActions.edgesToCurves,
              loadBendTable,
              setFlatView,
              setCutListView,
              separate,
              printFace: {
                apply: (body, faceIndex) => { void applyPrintFace(body, faceIndex); },
                reset: body => { void resetBodyPrintFace(body); },
              },
              fitBounds: bounds => viewport.current?.fit(bounds),
              vertexExtrude,
              matchBoxDimensions,
            }}
          >
            {skeletonSel.length > 0 && !selection.faces.length && !selection.edges.length && !selection.bodies.length && !selection.vertices?.length && (() => {
              const picked = skeletonItems.filter(item => skeletonSel.includes(item.index));
              if (!picked.length) return null;
              const single = picked.length === 1 ? picked[0] : null;
              const box = pointsBounds(picked.flatMap(item => item.points));
              return (
                <div className="part-summary">
                  <div className="card-title">
                    <span>{single ? `SKELETON · ${single.name}` : `SKELETONS · ${picked.length} selected`}</span>
                  </div>
                  {single && (
                    <>
                      <div className="kv">Points <b>{single.points.length}</b></div>
                      <div className="kv">Segments <b>{single.segments.length}</b></div>
                    </>
                  )}
                  {box && (
                    <div className="kv">Bounds <b>{[0, 1, 2].map(k => fmt(Math.round((box.max[k] - box.min[k]) * 100) / 100)).join(' × ')} mm</b></div>
                  )}
                  <div className="kv">
                    <Button type="button" variant="outline" size="xs" onClick={() => viewport.current?.fit(box ?? undefined)}>Fit</Button>
                    {single && (
                      <span style={{ display: 'inline-flex', gap: 6 }}>
                        <Button type="button" variant="outline" size="xs" onClick={() => toggleSkeletonHidden(single.key)}>{single.hidden ? 'Show' : 'Hide'}</Button>
                        <Button type="button" variant="outline" size="xs" onClick={() => openSkeletonEditor(single.index)}>Edit 3D Sketch</Button>
                      </span>
                    )}
                  </div>
                </div>
              );
            })()}
            {edgeInspection.panel}
            {edgeInspection.combControls}
            {editNode !== null && (
              <HistoryFeatureEditor
                model={{ doc, evaluated, commandDoc, editNode, fresh, busy, workerSession, effectiveParameters }}
                owner={{
                  document: () => docNow.current,
                  evaluated: () => evaluatedRef.current,
                  marker: () => markerNow.current,
                  variant: () => shownVariant.current,
                  worker: () => workerSessionNow.current,
                  hasDraft: () => !!nodeEditorDraft.current,
                  bodies: () => bodiesRef.current,
                  open: () => openIntent.current,
                  scope: () => bearingEditScope.current,
                  ownsEvaluatedSource,
                }}
                commands={{
                  ctx,
                  discardFeatureDraft,
                  closeForCommand: () => setEditNode(null),
                  setActive,
                  editSketch: sketchSession.sketchActions.editSketch,
                  replaceAxis: replaceRevolveAxis ? () => void startRevolveAxisReplacement() : undefined,
                  editPivotFace: editPivotFace ? () => void editPivotFace() : undefined,
                }}
                inset={{
                  roundedPending: !!parameterEdit?.roundedInset,
                  detach: applyRoundedInsetEdit,
                  problem: insetSource.problem,
                  relink: insetSource.start ? { start: insetSource.start, cancel: insetRelink.cancel, reviewing: !!insetReview } : undefined,
                }}
                worker={{ engine, nextRevision: () => revision.current++ }}
                onNotice={setToast}
                changes={{
                  canChangeDocument,
                  commit,
                  stageFeatureCandidate,
                  onNotice: n => { if (!inPlaceNow.current) setToast(n); },
                }}
                editor={{
                  onFilletStations: publishFilletStations,
                  filletEndpoints: replacementEndpointLocations ?? historyEndpointLocations,
                  alignPreview: historyAlign,
                  oppositeRadiusPreview,
                  readAlignTargets: readAlignHistoryTargets,
                  draftFaceReplacement: heldDraftFace.available ? heldDraftFace : undefined,
                  shellFaceReplacement,
                  edgeReplacement,
                  onDraft: reportNodeEditorDraft,
                  onAskAiRepair: resolved => featureDiagnostic.askAi(resolved),
                  pending: parameterEdit?.kind === 'direct',
                  onDelete: opener => deleteNode(editNode, opener),
                  onClose: () => closeHistoryEditor(() => {
                    heldDraftFace.cancel();
                    shellFaceEditor.cancel();
                    finishEdgeEditor.cancel();
                    discardDirectCandidateRef.current();
                  }),
                }}
              />
            )}
          </SelectionInspector>
          {showSecondaryTools && measurementReadouts.pinnedPanel}
          {showSecondaryTools && <NamedSectionViews sectionViews={sectionViews} />}
          </>
        )}
        </Suspense>
      </div>
    </Profiler>
  );
}
