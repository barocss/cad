import { Profiler, Suspense, lazy } from 'react';
import { featureLabel } from '@barocss/cad-model/engine/doc';
import { commands, selectedBodies } from '@barocss/cad-model/app/commands';
import { renderKeysOf, singleTop } from '../../assembly/nestedSelection';
import { onBlockRender } from '../../devRenders';
import { RobotInspector } from '../../robot/RobotInspector';
import { linkSource } from '../../storage/linked';
import { VersionsPanel } from '../../storage/VersionsPanel';
import { AssemblyCutHud } from '../../ui/AssemblyCutHud';
import { AssemblyStepsPanel } from '../../ui/AssemblyStepsPanel';
import { BridgeCurvePanel } from '../../ui/BridgeCurvePanel';
import { CagePanel } from '../../ui/CagePanel';
import { DirectFillPanel } from '../../ui/DirectFillPanel';
import { DirectInspector } from '../../ui/DirectInspector';
import { GravityExperimentPanel } from '../../ui/GravityExperimentPanel';
import { HistoryFeatureEditor } from '../../ui/HistoryFeatureEditor';
import { InsetSourceReview } from '../../ui/InsetSourceReview';
import { InstanceInspector } from '../../ui/InstanceInspector';
import { MatePanel } from '../../ui/MatePanel';
import { InterferenceInspector } from '../../ui/MeasurementInspector';
import { MidpointSketchReview } from '../../ui/MidpointSketchReview';
import { SelectedInstancesPanel } from '../../ui/SelectedInstancesPanel';
import { SelectionInspector } from '../../ui/SelectionInspector';
import { SkeletonPanel } from '../../ui/SkeletonPanel';
import { StudioDocumentInspectorPanels } from '../../ui/StudioDocumentInspectorPanels';
import { StudioSketchInspector } from '../../ui/StudioSketchInspector';
import { selectedInstanceActions } from '../../assembly/selectedInstanceActions';
import { supportsPlacedBoxSnapRotation } from '../../viewport/placedBoxSnap';
import { NO_INSTANCES } from '../studioConstants';
import type { StudioSessionController } from './useStudioSessionController';

const RenderPanel = lazy(() => import('../../ui/RenderPanel').then(m => ({ default: m.RenderPanel })));

export function StudioInspectorColumn({ c }: { c: StudioSessionController }) {
  const {
    doc, docNow, evaluated, evaluatedRef, bodies, bodiesRef, fresh, busy, massReady,
    fileName, docGeneration, workerSession, workerSessionNow, markerNow, inPlaceNow, shownVariant,
    openIntent, engine, revision, viewport, selection, instanceSel, directSel,
    rendering, drawing, sketch, active, measure, editNode,
    bomOpen, setBomOpen, rebuildOpen, setRebuildOpen, variantsOpen, setVariantsOpen,
    libraryOpen, setLibraryOpen, paramsOpen, setParamsOpen,
    versionsVisible, project, workspaceModeExit, makeVersion, compareBase, setCompareBase,
    evaluateVersion, checkpointReview, versionActions, cancelLocalCandidateReview,
    hideCandidatePreview, candidateReview, candidateAvailable, toggleCandidatePreview,
    decideTaskRunCandidate, insertPart, stepsShown, stepsPanel,
    render, renderGeometryReady, commitRender, exportImage, fov, setFov,
    measurementReadouts, cutDraft, cutEditor, nestedPartPanel, groupMoveBlocked,
    canChangeDocument, commit, commitInstances, commitParts, commitAssembly, commitDirect,
    commitFitTables, pushUndo, setDoc, setDirty, setSelection, setInstanceSel, setDirectSel,
    setEditNode, setActive, setToast, variants, rebuildStore, effectiveDisplayMode,
    parameterActions, modelExports, assembly, bearingEditor, setInstanceEdit,
    instanceBodies, patternEdit, startInPlace, robotMotion, videoBusy, recordVideo,
    bridge, directFill, poleEditor, directCurveVisible, directCurvature, start,
    interference, cageInputActive, cageEd, sketch3dInputActive, skel,
    material, setMaterial, showBox, setShowBox, inertiaAt, setInertiaAt,
    sketchSession, loadBendTable, setFlatView, setCutListView, separate,
    vertexExtrude, matchBoxDimensions, edgeInspection,
    commandDoc, ctx, discardFeatureDraft, replaceRevolveAxis, startRevolveAxisReplacement,
    editPivotFace, parameterEdit, applyRoundedInsetEdit, insetSource, insetRelink,
    insetReview, midpointReview, midpointSketch, cancelNativeReview,
    stageFeatureCandidate, publishFilletStations, replacementEndpointLocations,
    historyEndpointLocations, historyAlign, oppositeRadiusPreview, readAlignHistoryTargets,
    heldDraftFace, shellFaceEditor, shellFaceReplacement, finishEdgeEditor, edgeReplacement,
    reportNodeEditorDraft, deleteNode, closeHistoryEditor, discardDirectCandidateRef,
    nodeEditorDraft, bearingEditScope, ownsEvaluatedSource,
    constraintInspection, sketchGeneration, objectSnapKinds, setObjectSnapKinds,
    usesNativeCrossings, placedSketchSnaps, setSketch, featureDiagnostic,
  } = c;

  return (
    <Profiler id="right-col" onRender={onBlockRender}>
      <div className="right-col">
        {insetReview && <InsetSourceReview review={insetReview} cancel={() => insetRelink.cancel(true)} apply={insetRelink.apply} />}
        {midpointReview && <MidpointSketchReview review={midpointReview} cancel={cancelNativeReview} adopt={midpointSketch.adopt} />}
        {sketch && (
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
              crossingToolSupported: usesNativeCrossings,
              placedRotationLimited: placedSketchSnaps?.sources.some(({ instance }) => !supportsPlacedBoxSnapRotation(instance.rotation)),
              closeDimension: () => sketchSession.sketchViewportActions.onDimEdit?.(null),
              gap: sketchSession.pathGap,
              scan: sketchSession.overlaidLines,
              openEnds: sketchSession.openEnds,
            }}
            edit={{
              place: sketchSession.sketchActions.placeSketch,
              recoverDimension: sketchSession.sketchViewportActions.recoverPanelDimension,
              recoverCoordinate: sketchSession.sketchViewportActions.recoverPanelCoordinate,
              onOffset: sketchSession.sketchActions.offsetSketch,
              onLinkedInset: sketchSession.sketchActions.linkSketchInset,
              onToCurves: sketchSession.sketchActions.sketchToCurves,
              onUseOutline: sketchSession.sketchActions.useFaceOutline,
              band: {
                make: sketchSession.sketchActions.makeSketchBand,
                edit: sketchSession.sketchActions.editSketchBand,
                remove: sketchSession.sketchActions.removeSketchBand,
              },
            }}
          />
        )}
        <StudioDocumentInspectorPanels
          model={{ doc, name: fileName, session: docGeneration, showPanels: !rendering && !drawing && !sketch && !active }}
          open={{ bom: bomOpen, rebuild: rebuildOpen, variants: variantsOpen, library: libraryOpen, parameters: paramsOpen }}
          setOpen={{ bom: setBomOpen, rebuild: setRebuildOpen, variants: setVariantsOpen, library: setLibraryOpen, parameters: setParamsOpen }}
          evaluate={d => engine.part(d, revision.current++, 'read')}
          commit={commit}
          notice={setToast}
          variants={variants}
          rebuild={{ store: rebuildStore, evaluated, busy, problems: assembly.problems, mode: effectiveDisplayMode, viewport }}
          parameters={{ onChange: parameterActions.submit, onError: parameterActions.invalidInput }}
          library={{ applyFitTables: commitFitTables, exportQuote: modelExports.exportQuote }}
        >
          {versionsVisible && (
            <VersionsPanel
              project={project}
              projectOpenFocus={{ remember: workspaceModeExit.rememberFocus, take: workspaceModeExit.takeFocus }}
              doc={doc}
              onMakeVersion={makeVersion}
              comparing={compareBase}
              onCompare={setCompareBase}
              evaluate={evaluateVersion}
              checkpointReview={checkpointReview}
              onPrepareFaceRepair={versionActions.prepareFaceRepair}
              onAttachApprovalEvidence={versionActions.attachApprovalEvidence}
              onCollapse={() => { cancelLocalCandidateReview(); hideCandidatePreview(); }}
              candidate={candidateReview ? {
                ...candidateReview,
                available: candidateAvailable,
                toggle: toggleCandidatePreview,
                decide: candidateReview.review.localRun ? decision => decideTaskRunCandidate(candidateReview.review, decision) : undefined,
              } : undefined}
              onInsert={path => void project.fileOf(path).then(f => { if (f) void insertPart(f, linkSource(path)); })}
              onOpen={versionActions.openVersion}
            />
          )}
          {stepsShown && <AssemblyStepsPanel {...stepsPanel} />}
        </StudioDocumentInspectorPanels>
        {rendering && !sketch && (
          <Suspense fallback={null}>
            <RenderPanel
              render={render}
              lookDisabled={renderKeysOf(instanceSel).mode === 'disabled' && !selectedBodies(selection).length}
              note={renderKeysOf(instanceSel).nested ? 'A part inside a sub-assembly is styled through its sub-assembly: select the sub-assembly.' : undefined}
              onError={m => {
                if (docNow.current === doc) setToast({ title: 'Could not use that image', hint: m, detail: '', documentSource: { doc } });
              }}
              available={viewport.current?.backend === 'webgpu'}
              geometryReady={renderGeometryReady}
              selectedKeys={[...selectedBodies(selection).map(i => bodies[i]?.key).filter((k): k is string => !!k), ...renderKeysOf(instanceSel).keys]}
              onChange={commitRender}
              onExport={exportImage}
              fov={fov}
              onPickFocus={done => viewport.current?.pickRenderFocus(done)}
              onCreatePathTrace={() => viewport.current?.createRenderPathTrace() ?? Promise.reject(new Error('The viewport is not ready.'))}
              imageName={`${fileName}.png`}
              onFov={deg => { const cam = viewport.current?.getCamera(); if (cam) { viewport.current?.setCamera({ ...cam, fovY: deg * Math.PI / 180 }); setFov(deg); } }}
              onSaveCamera={() => { const cam = viewport.current?.getCamera(); if (cam) commitRender({ ...render, camera: cam }); }}
              onUseCamera={() => { if (render.camera) { viewport.current?.setCamera(render.camera); setFov(Math.round(render.camera.fovY * 180 / Math.PI)); } }}
            />
          </Suspense>
        )}
        {measurementReadouts.panel}
        {cutDraft && !rendering && !sketch && !measure && (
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
        {nestedPartPanel}
        {!rendering && !drawing && !sketch && !measure && !active && !assembly.draft && !bomOpen && !libraryOpen && !paramsOpen && instanceSel.length > 1
          && instanceSel.every(id => !id.includes('/') && doc.instances?.some(i => i.id === id)) && (
            <SelectedInstancesPanel
              doc={doc}
              moveBlocked={groupMoveBlocked}
              instances={doc.instances!.filter(i => instanceSel.includes(i.id))}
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
          )}
        {!rendering && !sketch && !measure && instanceSel.length === 1 && (
          <InstanceInspector
            model={{ doc, selectedId: instanceSel[0], entry: instanceBodies.get(instanceSel[0]) }}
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
        )}
        {!rendering && !sketch && !measure && robotMotion.jointTree && !assembly.draft && !instanceSel.length && (
          <RobotInspector
            controller={robotMotion.robotExports}
            motion={robotMotion.joints}
            loopMotionContext={robotMotion.loopMotionContext}
            chosenMotion={robotMotion.chosenMotion}
            video={{ busy: videoBusy, record: recordVideo }}
            changes={{ canChangeDocument, pushUndo, setDoc, setDirty }}
            engine={engine}
          />
        )}
        {!rendering && !drawing && !sketch && !measure && !instanceSel.length && (
          <GravityExperimentPanel doc={doc} joints={robotMotion.jointTree?.joints ?? []} />
        )}
        {!rendering && !sketch && !measure && !!doc.instances?.length && (assembly.draft || !!singleTop(instanceSel)) && (
          <MatePanel
            assembly={assembly}
            instances={doc.instances}
            instance={singleTop(instanceSel)}
            onRefused={why => setToast({ title: 'The mate was refused', hint: why, detail: '' })}
          />
        )}
        <BridgeCurvePanel bridge={bridge} />
        <DirectFillPanel tool={directFill} />
        {!rendering && !active && !sketch && !measure && !instanceSel.length && directSel.length > 0 && doc.direct && (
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
        )}
        {interference.result && fresh && !rendering && !sketch && (
          <InterferenceInspector
            doc={doc}
            bodies={bodies}
            clashes={interference.result}
            setClashes={interference.close}
            setSelection={next => { if (interference.ownsResult()) setSelection(next); }}
          />
        )}
        {cageInputActive && cageEd.session && doc.nodes[cageEd.session.node] && (
          <CagePanel editor={cageEd} name={featureLabel(doc.nodes[cageEd.session.node], cageEd.session.node, doc.nodes)} />
        )}
        {sketch3dInputActive && skel.session && (
          <SkeletonPanel editor={skel} name={skel.session.node === null ? 'new skeleton' : featureLabel(doc.nodes[skel.session.node], skel.session.node, doc.nodes)} />
        )}
        {!cageEd.session && !skel.session && !rendering && !sketch && !measure && !active && !directSel.length && !instanceSel.length && !assembly.draft && (
          <SelectionInspector
            model={{ doc, evaluated, bodies, fresh, busy, massReady }}
            selection={selection}
            materialSettings={{ material, setMaterial }}
            display={{ showBox, setShowBox, inertiaAt, setInertiaAt }}
            changes={{
              commit,
              setSelection,
              edgesToCurves: sketchSession.sketchActions.edgesToCurves,
              loadBendTable,
              setFlatView,
              setCutListView,
              separate,
              vertexExtrude,
              matchBoxDimensions,
            }}
          >
            {edgeInspection.panel}
            {edgeInspection.combControls}
            {editNode !== null && (
              <HistoryFeatureEditor
                model={{ doc, evaluated, commandDoc, editNode, fresh, busy, workerSession }}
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
        )}
      </div>
    </Profiler>
  );
}
