import { useCallback } from 'react';
import type { PartInstance } from '@barocss/cad-model/doc';
import { linkSource } from '../../storage/linked';
import { VersionsPanel } from '../../storage/VersionsPanel';
import { LeftNavigationPanel } from '../../ui/LeftNavigationPanel';
import { ModelBrowser } from '../../ui/ModelBrowser';
import { ParametersPanel } from '../../ui/ParametersPanel';
import { countRenderedInstanceBodies, resolveBrowserBodyReadout } from '../../ui/studioBodyReadout';
import { StudioBrowserPanels } from '../../ui/StudioBrowserPanels';
import type { StudioSessionController } from './useStudioSessionController';

/**
 * Controller-bound Left Navigation Panel (#934):
 * Composes Tree (ModelBrowser), Specs (Parameters + Brief/Requirements/References),
 * and Versions (Project/Branches/History) in a collapsible 260px left column.
 */
export function StudioLeftPanel({ c }: { c: StudioSessionController }) {
  const {
    doc, evaluated, namesDoc, bodies, fresh, busy, docGeneration, viewportInstances, placedBusy, sectionViews, referenceCanvases,
    selection, setSelection, instanceSel, setInstanceSel, directSel, setDirectSel, setMenu,
    expanded, setExpanded, renaming, setRenaming, editNode, setRowHover,
    active, sketch, rendering, drawing,
    leftPanelTab, setLeftPanelTab, leftPanelHidden,
    referenceBrowser, browserActions, browserOpen, toggleBrowser, clearReferencePreview,
    commit, editRepair, freeSketches, pickProfile, skeletonItems, skeletonSel, pickSkeleton, toggleSkeletonHidden, openSkeletonEditor, sketchSession, workspaceModeExit,
    instanceEdit, pickInstanceRow, editInstanceRow, commitInstances, cutDraft, cutEditor, deleteCut, startInPlace, inPlace,
    retargetActiveSweep, commitDirect,
    answerQuestions, acceptAll, confirmBrief, addDrawingFile, setToast,
    refLocal, refErrors, refPending, keepoutVerdicts, addReferenceFile, placeRef, removeRef, refTool,
    spec, specRunning, specStale, failingOnly, setFailingOnly, setRequirement,
    historyOpen, setHistoryOpen, saveShared, referenceLabels, refMarks, refProblems, refChoices,
    previewReference, settleRef, showRefChoices,
    parameterActions, drivenState, highlightedUsage, highlightedReaders, selectParameterUsage, selectAllParameterUsages, submitDriven,
    versionsVisible, project, makeVersion, compareBase, setCompareBase,
    evaluateVersion, checkpointReview, versionActions, cancelLocalCandidateReview, hideCandidatePreview,
    candidateReview, candidateAvailable, toggleCandidatePreview, decideTaskRunCandidate, insertPart, modelExports,
  } = c;

  const instances = doc.instances;
  const toggleHidden = useCallback((inst: PartInstance) => {
    commitInstances((instances ?? []).map(i => i.id === inst.id ? { ...i, hidden: !i.hidden } : i));
  }, [instances, commitInstances]);
  const toggleGhost = useCallback((inst: PartInstance) => {
    commitInstances((instances ?? []).map(i => i.id === inst.id ? { ...i, ghost: i.ghost ? undefined : true } : i));
  }, [instances, commitInstances]);

  const browserPanelsProps = {
    doc,
    bodies,
    specification: { onAnswer: answerQuestions, onAcceptAll: acceptAll, confirmBrief },
    drafts: { addDrawing: addDrawingFile, commit, notice: setToast },
    references: {
      local: refLocal,
      errors: refErrors,
      pending: refPending,
      verdicts: keepoutVerdicts,
      onAddFile: addReferenceFile,
      onPlace: placeRef,
      onRemove: removeRef,
      onDatum: (reference: string, face: string, kind: 'plane' | 'axis') => void refTool('add_datum', { reference, face, kind }),
      onEnvelope: (reference: string, offset: number, clearance: number) => void refTool('add_keepout', { around: reference, offset, shape: 'box', clearance }),
    },
    requirements: { spec, specRunning, specStale, failingOnly, setFailingOnly, setSelection, setRequirement },
    history: { historyOpen, setHistoryOpen, saveShared },
    decisions: !sketch && !active && !rendering && (refMarks.length > 0 || refProblems.length > 0)
      ? { referenceLabels, refMarks, refProblems, refChoices, previewReference, settleRef, showRefChoices }
      : null,
  };

  const paramCount = Object.keys(doc.parameters).length + drivenState.entries.length;
  const renderedInstanceBodyCount = countRenderedInstanceBodies(viewportInstances) + c.meshAssembly.bodyCount;
  const browserReadout = resolveBrowserBodyReadout({
    rootBodyCount: bodies.length,
    instanceCount: doc.instances?.length ?? 0,
    renderedInstanceBodyCount,
    fresh,
    busy,
    instancesBusy: placedBusy,
  });

  return (
    <LeftNavigationPanel
      open={browserOpen}
      tab={leftPanelTab}
      hidden={leftPanelHidden}
      badges={{ tree: browserReadout.count, specs: paramCount || null }}
      onToggle={toggleBrowser}
      onSelectTab={setLeftPanelTab}
      onCollapse={clearReferencePreview}
      treeContent={
        <ModelBrowser
          ref={referenceBrowser}
          embedded
          model={{
            doc,
            evaluated,
            namesDoc,
            bodies,
            generation: docGeneration,
            fresh,
            busy,
            renderedInstanceBodyCount,
            instancesBusy: placedBusy,
          }}
          actions={browserActions}
          sectionViews={sectionViews}
          referenceCanvases={referenceCanvases}
          state={{ open: browserOpen, toggle: toggleBrowser, blocked: browserActions.revealBlocked, onCollapse: clearReferencePreview }}
          geometry={{
            bodies: {
              selection,
              rows: { expanded, setExpanded, renaming, setRenaming, editNode, setRowHover, highlightedNodes: highlightedReaders?.nodeIndices },
              changes: {
                commit,
                commitVisibility: sketchSession.commitBodyVisibility,
                setSelection,
                setDirectSel,
                setInstanceSel,
                rememberFocus: workspaceModeExit.rememberFocus,
                editRepair,
                editFeature: browserActions.editFeature,
                openBodyMenu: (event, bodyIndex, title) => setMenu({ at: { x: event.clientX, y: event.clientY }, selection: { faces: [], edges: [], bodies: [bodyIndex] }, title }),
              },
            },
            sketches: { indices: freeSketches, selected: selection.sketches, highlightedIndices: highlightedReaders?.nodeIndices, onPick: pickProfile },
            skeletons: {
              items: skeletonItems,
              selected: skeletonSel,
              onPick: pickSkeleton,
              onToggleHidden: toggleSkeletonHidden,
              onEdit: openSkeletonEditor,
            },
            instances: {
              selection: instanceSel,
              edit: instanceEdit,
              onPick: pickInstanceRow,
              onEdit: editInstanceRow,
              onEditInPlace: !inPlace ? startInPlace : undefined,
              onToggleHidden: toggleHidden,
              onToggleGhost: toggleGhost,
            },
            cuts: { editing: cutDraft?.editing ?? null, onEdit: cutEditor.open, onDelete: deleteCut },
            direct: { selected: directSel, actions: { retarget: retargetActiveSweep, commit: commitDirect, selectGeometry: setDirectSel, selectModel: setSelection } },
            locked: !!active || !!sketch || rendering || drawing,
          }}
        />
      }
      specsContent={
        <>
          <ParametersPanel
            doc={doc}
            bodies={bodies}
            drivenValues={drivenState.values}
            highlightedUsage={highlightedUsage}
            highlightedReaders={highlightedReaders}
            onSelectUsage={selectParameterUsage}
            onSelectAllUsages={selectAllParameterUsages}
            onDrivenChange={submitDriven}
            onChange={parameterActions.submit}
            onError={parameterActions.invalidInput}
            onClose={() => setLeftPanelTab('tree')}
          />
          <StudioBrowserPanels section="specs" {...browserPanelsProps} />
        </>
      }
      versionsContent={
        <>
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
              onExportReleaseBundle={modelExports.exportReleaseBundle}
            />
          )}
          <StudioBrowserPanels section="history" {...browserPanelsProps} />
        </>
      }
    />
  );
}
