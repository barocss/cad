import { useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { stripHistory } from '@barocss/cad-model/chat/proposals';
import { readDrawing } from '@barocss/cad-model/drawing/types';
import { collectRecoveryBlobs } from '@barocss/cad-model/engine/blobs';
import type { EvalResult } from '@barocss/cad-model/engine/evaluate';
import type { DirectGeometry } from '@barocss/cad-model/engine/direct';
import { directOpenProblems } from '@barocss/cad-model/engine';
import { matchesStudioFileDigest, readStudioWorkingCopy } from '@barocss/cad-model/engine/container';
import { placedDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { placementOf } from '@barocss/cad-model/engine/placement';
import type { Problem as RefProblem } from '@barocss/cad-model/engine/references';
import { digestOf, sha256Hex } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { isObj } from '@barocss/cad-model/util/guards';
import { readRender } from '@barocss/cad-model/engine/render';
import { clearRecovery } from '../app/recovery';
import { retireDocumentOpenNotice, type StudioNotice } from '../app/studioNotice';
import type { EngineClient } from '../engine/client';
import type { OpenScope } from '../state/openOwnership';
import { currentDocumentSave } from '../state/saveOwnership';
import { unappliedSaveNotice } from './unappliedSaveNotice';
import type { useProject } from '../storage/useProject';
import { placedProposalPreview } from '../viewport/instanceEvaluation';
import { prepareSignedFinishOpen, readDocumentFile, saveDocumentFileWithMeta, verifyDocumentFile, verifyStoredNativeOpen, writeDocumentFile } from './documentFile';
import { formatBcadSaveToast } from './exportToastFormat';
import { stageInstantOpenBodies } from './instantOpenCache';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { isImportedFile } from './importedFilePredicates';
import { buildDxfImportDoc, type DxfImportCommitOptions, type DxfImportPreview } from './dxfImportModel';
import type { DxfImportQuestion } from './DxfImportDialog';
import { MAX_TASK_CANDIDATE_BYTES, MAX_TASK_CHECKPOINT_BYTES, TASK_CANDIDATE_EXT, TASK_CHECKPOINT_EXT } from './taskReviewConstants';
import type { CheckpointReview } from './taskCheckpoint';
import type { CandidateReview, CandidateReviewReceipt } from './taskCandidateReview';
import { MAX_TASK_RUN_HANDOFF_BYTES, TASK_RUN_HANDOFF_EXT } from './taskRunHandoffConstants';
import { useMeshImport } from './useMeshImport';
import { downloadBytes, type SaveFileOutcome } from '../ui/files';
import type { RequirementEvidence } from '@barocss/cad-model/chat/requirementEvidence';
import { planWorkingTaskReplacement } from './workingTaskReplacement';
import { planWorkingApprovalRepair, readWorkingApprovalChecks } from './workingApprovalChecks';
import { CandidateReviewRequiredError, localTaskBaselineBytes, localTaskCheckpointBytes, localTaskRunJSON } from '../chat/localTaskRun';
import { isLocalTaskRunHost, isTaskRunDecisionRequest, isTaskRunStatus, matchesTaskRunReplan, sameTaskRunCheckpoint, retiresTaskRunReview, taskRunDecisionId, type TaskRunDecisionRequest, type TaskRunLaunch, type TaskRunOffer,
  type TaskRunBaselineRequest, type TaskRunCheckpointRequest, type TaskRunDecision, type TaskRunLocator, type SavedTaskRunPlan, type TaskRunRebuildRequest, type TaskRunReplanSelection, type TaskRunReviewRequest, type TaskRunStatus } from '../chat/taskRunOffer';

interface StudioDocumentFileOptions {
  document: {
    doc: StudioDoc;
    docNow: RefObject<StudioDoc>;
    fileName: string;
    fileNameNow: RefObject<string>;
    recoveryDoc: StudioDoc | null;
    project: Pick<ReturnType<typeof useProject>, 'save' | 'makeVersion' | 'view' | 'readTaskSource' | 'taskSourceKey'>;
  };
  ownership: {
    saveAcceptanceScope: object;
    saveDocumentToken: RefObject<object>;
    beginOpenIntent(): OpenScope;
    currentOpenScope(): OpenScope;
    isOpenCurrent(scope: OpenScope): boolean;
    sessionBlocked(action: string): boolean;
    canOpenImport(): boolean;
    requestNativeOpen(accept: () => void, focus: HTMLElement | null): void;
    canReviewLocalCandidate(occurrence?: string): boolean;
  };
  worker: {
    engine: EngineClient;
    workerSessionNow: RefObject<number>;
    nextRevision(): number;
    stopImport(): void;
  };
  changes: {
    replaceDoc(doc: StudioDoc): boolean;
    setDocState(doc: StudioDoc): void;
    setFileName(name: string): void;
    setDirty(dirty: boolean): void;
    rememberRefProblems(doc: StudioDoc, problems: RefProblem[]): void;
    onTaskRunReopened(run: TaskRunLaunch): void;
    onTaskRunDecided(status: TaskRunStatus): void;
    onCheckpointOpened(review: CheckpointReview): void;
    onCandidateOpened(review: CandidateReview): void;
    onLocalCandidateReviewIntent(): void;
    onTaskRunStatus(status: TaskRunStatus): void;
    commit(doc: StudioDoc): boolean;
    commitDirect(direct: DirectGeometry, selection?: string[]): boolean;
  };
  validateSave(): Promise<EvalResult> | undefined;
  getCachedBodies?(): readonly BodyResult[] | undefined;
  getUnappliedSaveHint?(): string | null;
  onUnconfirmedSave?(): void;
  beginPlacedOpen?(doc: StudioDoc, fit: () => void): boolean;
  fit(): void;
  onNotice: Dispatch<SetStateAction<StudioNotice | null>>;
}

/** What Open reads, said when it is given another kind of file. */
const OPEN_READS = 'Open reads models (.bcad, .json), worker files (.bcad-task, .bcad-run, .bcad-candidate), DXF (.dxf), STEP (.step, .stp), STL, OBJ, IGES (.igs, .iges), KiCad PCB (.kicad_pcb) and .barocad curve and surface sources. Your part is unchanged.';
const CANDIDATE_REVIEW_REFUSED = 'Could not review the worker candidate';
const CANDIDATE_DECISION_REFUSED = 'Candidate decision refused';

/** File actions use the App's current document, dispatch and Worker ownership. */
export function useStudioDocumentFiles({ document, ownership, worker, changes, validateSave, getCachedBodies, getUnappliedSaveHint, onUnconfirmedSave, beginPlacedOpen, fit, onNotice: setToast }: StudioDocumentFileOptions) {
  const { doc, docNow, fileNameNow, recoveryDoc, project } = document;
  const { saveAcceptanceScope, saveDocumentToken, beginOpenIntent, currentOpenScope, isOpenCurrent, sessionBlocked, canOpenImport } = ownership;
  const { engine, workerSessionNow, nextRevision, stopImport } = worker;
  const { replaceDoc, setDocState, setFileName, setDirty, rememberRefProblems, commit, commitDirect } = changes;
  const saveNoticeOrder = useRef(0);
  const captureSaveNotice = (title: string) => {
    const order = ++saveNoticeOrder.current, hint = getUnappliedSaveHint?.() ?? null;
    const owner = { token: saveAcceptanceScope, doc, name: fileNameNow.current };
    return (): boolean => {
      const notice = unappliedSaveNotice({ hint, currentHint: getUnappliedSaveHint?.() ?? null, order, latest: saveNoticeOrder.current,
        current: currentDocumentSave(owner, saveDocumentToken.current, docNow.current, fileNameNow.current) });
      if (notice) { setToast({ title, hint: notice, detail: '' }); return true; }
      return false;
    };
  };
  const handoffIntent = useRef<object | null>(null);
  const candidateIntent = useRef<{ local?: { request: TaskRunReviewRequest; status?: TaskRunStatus } }>(null);
  const runOpenIntent = useRef<{ request: TaskRunLocator; status?: TaskRunStatus }>(null);
  const cancelLocalCandidateReview = () => {
    if (candidateIntent.current?.local) candidateIntent.current = null;
  };

  // (A document with mesh blobs is saved as the container, else as plain JSON: engine/container.ts. Saved, the
  // recovery copy and its blobs go.)
  const writeFile = (d: StudioDoc, name: string, cached?: readonly BodyResult[]) => {
    try { writeDocumentFile(d, name, cached); return true; }
    catch (e) { setToast({ title: 'Could not save', hint: e instanceof Error ? e.message : String(e), detail: '' }); return false; }
  };
  const saveLocalFile = async (
    d: StudioDoc,
    name: string,
    owner: { token: object; doc: StudioDoc; name: string },
    cached?: readonly BodyResult[],
  ): Promise<{ outcome: SaveFileOutcome; bytes: number } | 'failed'> => {
    try {
      return await saveDocumentFileWithMeta(d, name, cached);
    } catch (e) {
      if (currentDocumentSave(owner, saveDocumentToken.current, docNow.current, fileNameNow.current)) {
        setToast({ title: 'Could not save', hint: e instanceof Error ? e.message : String(e), detail: '' });
      }
      return 'failed';
    }
  };
  const projectSaveReceipt = (name: string, savedNotice: () => void) => {
    const owner = { token: saveAcceptanceScope, doc, name };
    return () => {
      if (!currentDocumentSave(owner, saveDocumentToken.current, docNow.current, fileNameNow.current)) return;
      setDirty(false); clearRecovery(); savedNotice();
    };
  };
  const checkedSave = (title: string, write: (name: string) => boolean | Promise<boolean>): boolean | Promise<boolean> => {
    const owner = captureImportOwner(), name = fileNameNow.current;
    const current = () => owner.isCurrent() && docNow.current === doc && fileNameNow.current === name;
    if (!current()) return false;
    const refuse = (detail: string, hint = 'Fix the model evaluation or undo the last change, then try again.') => {
      if (current()) setToast({ title, hint, detail });
      return false;
    };
    try {
      const check = validateSave();
      if (!check) return write(name);
      return check.then(result => {
        if (!current()) return false;
        if (result.ok) return write(name);
        return refuse(result.error.detail, `${result.error.title}. ${result.error.hint} Fix the model and try again.`);
      }, error => refuse(String(error)));
    } catch (error) { return refuse(String(error)); }
  };
  // (A copy still offered keeps its blobs: Restore can still bring it back.)
  const save = () => {
    if (sessionBlocked('saving')) return false;
    const savedNotice = captureSaveNotice('Applied part saved');
    return checkedSave('Could not save the model', name => {
      const cached = getCachedBodies?.();
      if (project.view.store) return project.save(doc, name, projectSaveReceipt(name, savedNotice), undefined, cached);
      const owner = { token: saveAcceptanceScope, doc, name };
      return saveLocalFile(doc, `${name}.bcad`, owner, cached).then(result => {
        const isCurrent = currentDocumentSave(owner, saveDocumentToken.current, docNow.current, fileNameNow.current);
        if (result === 'failed') return false;
        const { outcome, bytes } = result;
        if (outcome === 'cancelled') {
          if (isCurrent) onUnconfirmedSave?.();
          return false;
        }
        if (outcome === 'unconfirmed') {
          if (isCurrent) {
            onUnconfirmedSave?.();
            if (!savedNotice()) {
              setToast(formatBcadSaveToast({ fileName: `${name}.bcad`, bytes, solidCount: cached?.length ?? Object.keys(doc.outputs ?? {}).length }));
            }
          }
          return false;
        }
        if (!isCurrent) return false;
        setDirty(false); clearRecovery(); void collectRecoveryBlobs(recoveryDoc);
        if (!savedNotice()) {
          setToast(formatBcadSaveToast({ fileName: `${name}.bcad`, bytes, solidCount: cached?.length ?? Object.keys(doc.outputs ?? {}).length }));
        }
        return true;
      });
    });
  };
  const makeVersion = async (versionName?: string) => {
    if (sessionBlocked('saving a version')) return false;
    const savedNotice = captureSaveNotice('Applied part version saved');
    return checkedSave('No version made', name => project.makeVersion(doc, name, { versionName, onSaved: projectSaveReceipt(name, savedNotice) }));
  };
  /** A copy to share: without the design history, nor the proposals' prompts and plans (chat/proposals.ts). */
  const saveShared = () => {
    if (sessionBlocked('saving')) return;
    const savedNotice = captureSaveNotice('Applied part shared copy downloaded');
    void checkedSave('Could not save the model', name => {
      if (!writeFile(stripHistory(doc), `${name}-shared.bcad`)) return false;
      savedNotice(); return true;
    });
  };

  const withTaskRunHandoff = async <T>(offer: TaskRunOffer, sourceKey: string, action: string,
    use: (handoff: Uint8Array, file: string, current: () => boolean) => T, replaces?: TaskRunReplanSelection) => {
    if (sessionBlocked(action)) return;
    const scope = currentOpenScope(), sourceDoc = docNow.current, token = saveDocumentToken.current, name = fileNameNow.current;
    const current = () => isOpenCurrent(scope) && saveDocumentToken.current === token && docNow.current === sourceDoc && fileNameNow.current === name;
    try {
      if (digestOf(sourceDoc) !== offer.revision)
        throw new Error('The working model differs from the reviewed plan. Save and inspect it again.');
      const source = await project.readTaskSource(sourceKey);
      if (!current() || !source.current()) return;
      const { encodeTaskRunHandoff } = await import('./taskRunHandoff');
      const handoff = await encodeTaskRunHandoff(offer, source.bytes, replaces);
      if (!current() || !source.current()) return;
      await source.verify();
      const ownsHandoff = () => current() && source.current();
      if (ownsHandoff()) return use(handoff, name + TASK_RUN_HANDOFF_EXT, ownsHandoff);
    } catch (error) {
      if (current()) throw error;
    }
  };

  const exportTaskRun = async ({ offer, sourceKey, replaces }: SavedTaskRunPlan) => {
    try {
      await withTaskRunHandoff(offer, sourceKey, 'exporting a task run',
        (handoff, file) => downloadBytes(handoff, file, 'application/octet-stream'), replaces);
    } catch (error) {
      setToast({ title: 'Could not export task run', hint: error instanceof Error ? error.message : String(error), detail: '' });
    }
  };

  const startTaskRun = async ({ offer, sourceKey, replaces }: SavedTaskRunPlan,
    onAdmitted?: (run: TaskRunLaunch) => void): Promise<TaskRunLaunch | undefined> => {
    if (!isLocalTaskRunHost(window.location.hostname)) throw new Error('Open Studio on this computer to start a local task run.');
    const checkedLaunch = (value: unknown): TaskRunLaunch => {
      if (!isObj(value)) throw new Error('The local task run service returned an invalid result.');
      const { directory, reused } = value;
      if (typeof directory !== 'string' || typeof reused !== 'boolean' || !isTaskRunStatus(value))
        throw new Error('The local task run service returned an invalid result.');
      if (digestOf(value.replacement?.previous ?? null) !== digestOf(replaces ?? null))
        throw new Error('The local task run returned different replacement provenance.');
      return { ...value, directory, reused };
    };
    return withTaskRunHandoff(offer, sourceKey, 'starting a task run', async (handoff, _file, current) => {
      let admitted: TaskRunLaunch | undefined, visible = false;
      try {
        const value = await localTaskRunJSON('start', new Blob([handoff as BlobPart]), onAdmitted && (value => {
          admitted = checkedLaunch(value);
          if (admitted.baselineDigest !== offer.revision) throw new Error('The admitted run does not match the saved model.');
          if (current()) {
            onAdmitted(admitted);
            visible = true;
          }
        }));
        const launched = checkedLaunch(value);
        if (admitted && (launched.runKey !== admitted.runKey || launched.runId !== admitted.runId || launched.revision < admitted.revision))
          throw new Error('The local task run service returned a different or older run result.');
        if (admitted && digestOf(launched.replacement ?? null) !== digestOf(admitted.replacement ?? null))
          throw new Error('The local task run returned different replacement provenance.');
        if (current() || visible) return launched;
      } catch (error) {
        if (current() || visible) throw error;
      }
    }, replaces);
  };

  const checkedRunStatus = (run: TaskRunLocator & { revision: number }, value: unknown): TaskRunStatus => {
    if (!isTaskRunStatus(value) || value.runKey !== run.runKey || value.runId !== run.runId || value.revision < run.revision)
      throw new Error('The local task run service returned a different or older run status.');
    const { runKey, runId, phase, revision, baselineDigest, checkpoint, approvals, tasks, replacement } = value;
    return { runKey, runId, phase, revision, baselineDigest, checkpoint, approvals, tasks, replacement };
  };

  const refreshTaskRun = async (run: TaskRunLocator & { revision: number }): Promise<TaskRunStatus> =>
    checkedRunStatus(run, await localTaskRunJSON('status', JSON.stringify({ runKey: run.runKey, runId: run.runId })));

  const stopTaskRun = async (run: TaskRunStatus, reopened: boolean): Promise<TaskRunStatus> => {
    const { runKey, runId, revision, baselineDigest } = run;
    const request = reopened ? { runKey, runId, revision, baselineDigest } : { runKey, runId };
    const stopped = checkedRunStatus(run, await localTaskRunJSON('stop', JSON.stringify(request)));
    if (stopped.phase !== 'stopped' || stopped.baselineDigest !== baselineDigest)
      throw new Error('The local task run service did not confirm Stop for this model.');
    return stopped;
  };

  const requireCurrentReplacement = async (selection: TaskRunReplanSelection) => {
    if (!matchesTaskRunReplan(await refreshTaskRun(selection), selection))
      throw new Error('The stale task changed. Refresh the local run before replanning.');
  };

  const rebuildTaskRun = async (run: TaskRunStatus, taskId: string, attemptId: string) => {
    const { runKey, runId, revision, baselineDigest } = run;
    const request: TaskRunRebuildRequest = { runKey, runId, revision, baselineDigest, taskId, attemptId };
    const status = checkedRunStatus(run, await localTaskRunJSON('rebuild', JSON.stringify(request)));
    const pin = status.tasks.find(task => task.id === taskId)?.review;
    if (status.revision <= revision || status.baselineDigest !== baselineDigest || !pin || pin.attemptId === attemptId)
      throw new Error('The local task run did not return a new candidate on this baseline.');
    return status;
  };

  const observeTaskRunStatus = (status: TaskRunStatus) => {
    const { runKey, runId, revision } = status;
    const local = candidateIntent.current?.local;
    if (local && local.request.runKey === runKey && local.request.runId === runId && (!local.status || local.status.revision <= revision))
      local.status = status;
    const opening = runOpenIntent.current;
    if (opening && opening.request.runKey === runKey && opening.request.runId === runId
      && (!opening.status || opening.status.revision <= revision)) opening.status = status;
    changes.onTaskRunStatus(status);
  };

  const captureImportOwner = () => {
    const scope = currentOpenScope(), dispatch = saveDocumentToken.current, session = workerSessionNow.current;
    return { isCurrent: () => isOpenCurrent(scope) && saveDocumentToken.current === dispatch && workerSessionNow.current === session };
  };
  const fitImportedLater = () => {
    const accepted = captureImportOwner();
    setTimeout(() => { if (accepted.isCurrent()) fit(); }, 300);
  };
  const openedImport = (next: StudioDoc, name: string) => {
    if (!canOpenImport()) { sessionBlocked('opening an import'); return false; }
    if (!replaceDoc(next) || docNow.current !== next) return false;
    setToast(retireDocumentOpenNotice);
    setFileName(name); setDirty(true); fitImportedLater(); return true;
  };
  const meshImport = useMeshImport({ doc, engine, captureOwner: captureImportOwner,
    onStop: stopImport,
    nextRevision, onNotice: setToast, onOpened: openedImport, onCommit: commit });
  const { setMeshAsk, setRepairAsk } = meshImport;
  const [dxfAsk, setDxfAsk] = useState<DxfImportQuestion | null>(null);
  const confirmDxfImport = (preview: DxfImportPreview, options: DxfImportCommitOptions) => {
    const activeAsk = dxfAsk;
    if (!activeAsk) return;
    try {
      const built = buildDxfImportDoc(docNow.current, preview, options);
      const notify = () => {
        const holesText = built.holeCount > 0 ? `, ${built.holeCount} hole${built.holeCount === 1 ? '' : 's'}` : '';
        const modeText = built.extrudeNodeIndex !== null
          ? `extruded ${options.extrudeHeightMM} mm`
          : 'added as editable 2D sketch';
        setToast({
          title: 'DXF imported',
          hint: `${built.profileCount} outer profile${built.profileCount === 1 ? '' : 's'}${holesText} (${Math.round(built.widthMM)} × ${Math.round(built.heightMM)} mm, ${options.plane.toUpperCase()} plane, ${built.unitLabel}) — ${modeText}.`,
          detail: '',
          ...(options.targetMode === 'new-part' ? { documentOpen: true as const } : {}),
        });
      };
      setDxfAsk(null);
      if (options.targetMode === 'new-part') {
        if (openedImport(built.doc, activeAsk.name)) notify();
      } else if (commit(built.doc)) {
        fitImportedLater();
        notify();
      }
    } catch (error) {
      setToast({
        title: 'Could not import DXF',
        hint: error instanceof Error ? error.message : String(error),
        detail: '',
      });
    }
  };
  const editRepair = (index: number) => { beginOpenIntent(); setMeshAsk(null); setRepairAsk(null); setDxfAsk(null); return meshImport.editRepair(index); };

  // The opened file's stored references checked against their signatures (no prior document: a newer kernel may
  // number faces otherwise, engine/references.ts); what moved is substituted, marked, and said.
  const verifyOpened = async (opened: StudioDoc, scope: OpenScope, dispatch: object) => {
    const current = () => isOpenCurrent(scope) && saveDocumentToken.current === dispatch && docNow.current === opened;
    // (O19: one that does not build because a stored name moved, REFERENCE_MOVED, is checked too — its moved names matched again, or held.)
    const v = await verifyDocumentFile(opened, d => engine.part(d, nextRevision(), 'refs'), current);
    if (!v || !current()) return;
    if (!v.changes.length && !v.problems.length) return;
    const cur = docNow.current;
    const next = { ...v.doc, render: cur.render, ...(v.doc.drawing ? { drawing: readDrawing(v.doc.drawing) } : {}) };
    // Apply only to this accepted dispatch, before any later edit or replacement.
    if (cur.print === undefined) delete next.print; else next.print = cur.print;
    if (cur.printPreview === undefined) delete next.printPreview; else next.printPreview = cur.printPreview;
    if (cur.inspectionViews === undefined) delete next.inspectionViews; else next.inspectionViews = cur.inspectionViews;
    if (cur.sectionViews === undefined) delete next.sectionViews; else next.sectionViews = cur.sectionViews;
    if (cur.canvases === undefined) delete next.canvases; else next.canvases = cur.canvases;
    rememberRefProblems(next, v.problems);
    setDocState(next); setDirty(true);
  };

  const verifyCheckpoint = async (bytes: Uint8Array, current: () => boolean, request?: TaskRunCheckpointRequest) => {
    const { readTaskCheckpoint, verifyTaskCheckpoint } = await import('./taskCheckpoint');
    const checkpoint = await readTaskCheckpoint(bytes, current);
    if (!checkpoint || !current()) return;
    if (request && !('error' in checkpoint)) {
      const { receipt } = checkpoint;
      if (receipt.runId !== request.runId || !sameTaskRunCheckpoint(request, {
        taskId: receipt.taskId, operationId: receipt.operationId, acceptedSHA256: receipt.accepted.sha256,
      })) throw new Error('The local run returned a different approved checkpoint.');
    }
    const verified = await verifyTaskCheckpoint(checkpoint, d => engine.part(d, nextRevision(), 'read'), current);
    if (!verified || !current()) return;
    if ('error' in verified) throw new Error(verified.error);
    return verified;
  };

  const adoptExactWorkerDocument = (next: StudioDoc, name: string) => {
    // The standard native Open may repair references after adoption. The run needs the exact model.
    if (!replaceDoc(next) || docNow.current !== next) return false;
    setToast(retireDocumentOpenNotice);
    setFileName(name);
    setDirty(false);
    fitImportedLater();
    return true;
  };

  const adoptCheckpoint = (verified: NonNullable<Awaited<ReturnType<typeof verifyCheckpoint>>>, name: string) => {
    if (sessionBlocked('opening a worker checkpoint') || !adoptExactWorkerDocument(verified.doc, name)) return;
    changes.onCheckpointOpened(verified.review);
    const { receipt } = verified;
    setToast({ title: 'Worker checkpoint opened',
      hint: `Task ${receipt.taskId} · Revision ${receipt.revision} · ${verified.checks} required checks passed`,
      detail: `Accepted model SHA-256 ${receipt.accepted.sha256}`, documentOpen: true });
  };

  const openCheckpoint = async (file: File, current: () => boolean) => {
    try {
      if (file.size > MAX_TASK_CHECKPOINT_BYTES) throw new Error('The worker checkpoint exceeds the supported file size.');
      const bytes = await file.arrayBuffer();
      if (!current()) return;
      const verified = await verifyCheckpoint(new Uint8Array(bytes), current);
      if (verified && current()) adoptCheckpoint(verified, file.name.slice(0, -TASK_CHECKPOINT_EXT.length));
    } catch (error) {
      if (current()) setToast({ title: 'Could not open the worker checkpoint', hint: error instanceof Error ? error.message : String(error), detail: '' });
    }
  };

  const readTaskRunApproval = async (request: TaskRunCheckpointRequest, current: () => boolean) => {
    const bytes = await localTaskCheckpointBytes(request, current, 'history');
    if (!bytes || !current()) return;
    return (await verifyCheckpoint(bytes, current, request))?.review;
  };

  const checkWorkingApproval = async (review: CheckpointReview, selected: () => boolean) => {
    const owner = captureImportOwner(), snapshot = docNow.current;
    const current = () => selected() && owner.isCurrent() && snapshot === docNow.current;
    try {
      const result = await readWorkingApprovalChecks(snapshot, review,
        doc => current() ? engine.part(doc, nextRevision(), 'read') : Promise.resolve(null));
      if (current()) return result;
    } catch (error) {
      if (current()) throw error;
    }
  };

  const prepareWorkingRepair = async (review: CheckpointReview, report: RequirementEvidence, version: object, selected: () => boolean) => {
    if (version !== saveDocumentToken.current || !selected()) return;
    const owner = captureImportOwner(), sourceKey = project.taskSourceKey();
    if (!sourceKey) throw new Error('Save the working model in the project before preparing a repair.');
    const offer = planWorkingApprovalRepair(docNow.current, review, report);
    return withTaskRunHandoff(offer, sourceKey, 'preparing a repair',
      () => selected() && owner.isCurrent() ? { offer, sourceKey } : undefined);
  };

  const readExactRunBaseline = async (request: TaskRunBaselineRequest, current: () => boolean) => {
    const bytes = await localTaskBaselineBytes(request, current);
    if (!bytes || !current()) return;
    const decoded = await readStudioWorkingCopy(bytes);
    if (!current()) return;
    if ('error' in decoded || digestOf(decoded.doc) !== request.baselineDigest ||
        !matchesStudioFileDigest(decoded.doc, sha256Hex(bytes)))
      throw new Error('The native model does not match the selected run baseline.');
    return decoded.doc;
  };

  const prepareTaskReplacement = async (selection: TaskRunReplanSelection): Promise<SavedTaskRunPlan | undefined> => {
    const owner = captureImportOwner(), sourceKey = project.taskSourceKey();
    if (!sourceKey) throw new Error('Save the revised working model in the project before replanning.');
    await requireCurrentReplacement(selection);
    if (!owner.isCurrent()) return;
    const { runKey, runId, baselineDigest } = selection;
    const baseline = await readExactRunBaseline({ runKey, runId, baselineDigest }, owner.isCurrent);
    if (!baseline || !owner.isCurrent()) return;
    const offer = planWorkingTaskReplacement(baseline, docNow.current, selection.pin);
    await requireCurrentReplacement(selection);
    if (!owner.isCurrent()) return;
    return withTaskRunHandoff(offer, sourceKey, 'preparing a replacement plan', () => ({ offer, sourceKey, replaces: selection }));
  };

  const withRunDocumentOpen = async (request: TaskRunLocator, kind: 'baseline' | 'checkpoint',
    read: (current: () => boolean, observed: () => TaskRunStatus | undefined, requireView: () => void) => Promise<void>) => {
    const requireView = () => {
      if (!ownership.canReviewLocalCandidate()) throw new Error(`Return to the current model view to open the ${kind}.`);
    };
    if (sessionBlocked('opening a worker ' + kind)) return;
    requireView();
    beginOpenIntent();
    const owner = captureImportOwner(), intent = { request, status: undefined as TaskRunStatus | undefined };
    runOpenIntent.current = intent;
    const current = () => owner.isCurrent() && runOpenIntent.current === intent;
    try { await read(current, () => intent.status, requireView); }
    catch (error) { if (current()) throw error; }
    finally { if (runOpenIntent.current === intent) runOpenIntent.current = null; }
  };

  const openTaskRunCheckpoint = async (run: TaskRunStatus) => {
    if (!run.checkpoint) throw new Error('Refresh the run to select an approved checkpoint.');
    const request: TaskRunCheckpointRequest = { runKey: run.runKey, runId: run.runId, ...run.checkpoint };
    return withRunDocumentOpen(request, 'checkpoint', async (current, observed, requireView) => {
      const bytes = await localTaskCheckpointBytes(request, current);
      if (!bytes || !current()) return;
      const verified = await verifyCheckpoint(bytes, current, request);
      if (!verified || !current()) return;
      const { receipt } = verified;
      const latest = await refreshTaskRun(run);
      if (!current()) return;
      const seen = observed();
      if (latest.revision < receipt.revision || !sameTaskRunCheckpoint(request, latest.checkpoint)
        || latest.baselineDigest !== receipt.accepted.modelDigest
        || (seen && seen.revision >= receipt.revision && !sameTaskRunCheckpoint(request, seen.checkpoint)))
        throw new Error('The approved checkpoint changed during Open. Refresh the local run status.');
      requireView();
      adoptCheckpoint({ ...verified, review: { ...verified.review, localRun: request } }, 'worker-' + request.taskId);
    });
  };

  const openTaskRunBaseline = async (run: TaskRunStatus) => {
    const { runKey, runId, baselineDigest } = run;
    const request: TaskRunBaselineRequest = { runKey, runId, baselineDigest };
    return withRunDocumentOpen(request, 'baseline', async (current, observed, requireView) => {
      const baseline = await readExactRunBaseline(request, current);
      if (!baseline || !current()) return;
      const latest = await refreshTaskRun(run);
      if (!current()) return;
      const seen = observed();
      if (latest.baselineDigest !== baselineDigest || (seen && seen.revision >= latest.revision && seen.baselineDigest !== baselineDigest))
        throw new Error('The run baseline changed during Open. Refresh the local run status.');
      requireView();
      if (adoptExactWorkerDocument(baseline, 'worker-baseline')) {
        const phase = seen && seen.revision >= latest.revision ? seen.phase : latest.phase;
        const hint = phase === 'active' ? 'The exact local run model is ready for candidate review.' : 'The exact local run model is open.';
        setToast({ title: 'Worker baseline opened', hint, detail: '', documentOpen: true });
      }
    });
  };

  const prepareCandidate = async (receipt: CandidateReviewReceipt, baseline: StudioDoc, current: () => boolean): Promise<CandidateReview | undefined> => {
    const { candidateReviewOnBaseline, verifyCandidateReview } = await import('./taskCandidateReview');
    const candidate = candidateReviewOnBaseline(receipt, baseline);
    if ('error' in candidate) throw new Error(candidate.error);
    const verified = await verifyCandidateReview(candidate, d => current() ? engine.part(d, nextRevision(), 'read') : Promise.resolve(null));
    if (!current()) return;
    if ('error' in verified) throw new Error(verified.error);
    const preview = await placedProposalPreview(baseline, candidate.doc, new Map(), (inst, base, parent) => {
      if (!current()) throw new Error('The worker candidate review moved.');
      return engine.placed(placedDoc(inst, parent), base, placementOf(inst), nextRevision());
    });
    if (!current()) return;
    const { occurrence, feature, field } = candidate.receipt.scope;
    if (preview?.kind !== 'ready' || preview.bodies.size !== 1 || !preview.bodies.has(occurrence))
      throw new Error('Could not preview the exact placed occurrence.');
    return { taskId: candidate.task.id, attemptId: candidate.receipt.attemptId, candidateDigest: candidate.receipt.candidateDigest,
      occurrence, feature, field, beforeMm: candidate.beforeMm, candidateMm: candidate.candidateMm, checks: verified.checks,
      geometry: verified.geometry, renderRevision: revisionOf(candidate.local), preview };
  };

  const showCandidateReview = (review: CandidateReview) => {
    if (sessionBlocked('reviewing a worker candidate')) return;
    changes.onCandidateOpened(review);
    setToast(current => current?.title === CANDIDATE_REVIEW_REFUSED || current?.title === CANDIDATE_DECISION_REFUSED ? null : current);
  };

  const openCandidate = async (file: File, owner: () => boolean) => {
    const baseline = docNow.current, intent = {};
    candidateIntent.current = intent;
    const current = () => owner() && candidateIntent.current === intent;
    try {
      if (file.size > MAX_TASK_CANDIDATE_BYTES) throw new Error('The worker candidate exceeds the supported file size.');
      const text = await file.text();
      if (!current()) return;
      const { decodeCandidateReview } = await import('./taskCandidateReview');
      const receipt = decodeCandidateReview(text);
      if ('error' in receipt) throw new Error(receipt.error);
      const review = await prepareCandidate(receipt, baseline, current);
      if (review && current()) showCandidateReview(review);
    } catch (error) {
      if (current()) setToast({ title: CANDIDATE_REVIEW_REFUSED, hint: error instanceof Error ? error.message : String(error), detail: '' });
    }
  };

  const reviewTaskRun = async (selection: Omit<TaskRunReviewRequest, 'baselineDigest'>, companion?: Omit<TaskRunReviewRequest, 'baselineDigest'>) => {
    if (!isLocalTaskRunHost(window.location.hostname)) throw new Error('Open Studio on this computer to review a local task run.');
    if (sessionBlocked('reviewing a worker candidate')) return;
    const requireView = (occurrence?: string) => {
      if (!ownership.canReviewLocalCandidate(occurrence)) throw new Error('Return to the current model view to review the candidate.');
    };
    requireView();
    const baseline = docNow.current, owner = captureImportOwner();
    const request: TaskRunReviewRequest = { ...selection, baselineDigest: digestOf(baseline) };
    const intent = { local: { request, status: undefined as TaskRunStatus | undefined } };
    candidateIntent.current = intent;
    const current = () => owner.isCurrent() && candidateIntent.current === intent && docNow.current === baseline;
    changes.onLocalCandidateReviewIntent();
    const read = async (pin: TaskRunReviewRequest): Promise<{ receipt: CandidateReviewReceipt; decision: TaskRunDecisionRequest }> => {
      const value = await localTaskRunJSON('review', JSON.stringify(pin));
      if (typeof value?.review !== 'string') throw new Error('The local candidate service returned an invalid result.');
      const { decodeCandidateReview } = await import('./taskCandidateReview');
      const receipt = decodeCandidateReview(value.review);
      if ('error' in receipt || receipt.runId !== pin.runId || receipt.submission.taskId !== pin.taskId
        || receipt.attemptId !== pin.attemptId || receipt.candidateDigest !== pin.candidateDigest
        || receipt.baseline.modelDigest !== pin.baselineDigest)
        throw new Error('The local run returned a different worker candidate.');
      const decision = { ...pin, reviewRevision: receipt.revision, controlRevision: value.controlRevision, receiptDigest: digestOf(receipt) };
      if (!isTaskRunDecisionRequest(decision)) throw new Error('The local candidate service returned an invalid review pin.');
      return { receipt, decision };
    };
    try {
      const otherRequest = companion && { ...companion, baselineDigest: request.baselineDigest };
      const other = otherRequest && await read(otherRequest);
      const { receipt, decision } = await read(request);
      const { matchesCurrentCandidateReview, pairedCandidateReview } = await import('./taskCandidateReview');
      if (other && current()) {
        const pair = pairedCandidateReview(receipt, other.receipt, baseline);
        const { checkAssembly } = await import('./assemblyCheckRuntime');
        const assembly = await checkAssembly(pair.doc, d => current() ? engine.part(d, nextRevision(), 'read') : Promise.resolve(null),
          { requireComplete: true });
        if (assembly.verdict !== 'pass') throw new Error('Combined assembly: ' + assembly.findings.map(f => f.message).join(' '));
      }
      if (!current()) return;
      const review = await prepareCandidate(receipt, baseline, current);
      if (!review || !current()) return;
      // A terminal operator can retire the attempt while Studio evaluates the geometry.
      const otherReview = other && await prepareCandidate(other.receipt, baseline, current);
      if (other && (!otherReview || !current())) return;
      const latest = await read(request);
      if (other && otherReview && otherRequest) {
        const latestOther = await read(otherRequest);
        pairedCandidateReview(latest.receipt, latestOther.receipt, baseline);
        if (!matchesCurrentCandidateReview(other.receipt, latestOther.receipt) ||
            other.decision.controlRevision !== latestOther.decision.controlRevision ||
            latestOther.decision.controlRevision !== latest.decision.controlRevision) throw new Error('The candidate pair changed during review.');
        requireView(otherReview.occurrence);
        review.companion = { ...otherReview, localRun: { request: otherRequest, revision: latestOther.receipt.revision,
          receipt: latestOther.receipt, decision: latestOther.decision } };
        const delta = review.preview.volumeChange, otherDelta = otherReview.preview.volumeChange;
        review.preview = { kind: 'ready', bodies: new Map([...review.preview.bodies, ...otherReview.preview.bodies]),
          volumeChange: delta === null || otherDelta === null ? null : delta + otherDelta };
        latest.decision.companion = latestOther.decision;
      }
      if (!current()) return;
      if (latest.decision.controlRevision !== decision.controlRevision || !matchesCurrentCandidateReview(receipt, latest.receipt))
        throw new Error('The worker candidate changed during review.');
      requireView(review.occurrence);
      const status = intent.local.status;
      if (status && (retiresTaskRunReview(status, request, latest.receipt.revision) ||
          (otherRequest && retiresTaskRunReview(status, otherRequest, latest.receipt.revision))))
        throw new Error('The worker candidate changed during review.');
      showCandidateReview({ ...review, localRun: { request, revision: latest.receipt.revision, receipt: latest.receipt, decision: latest.decision } });
    } catch (error) {
      if (current()) throw error;
    }
  };

  const decideTaskRunCandidate = async (review: CandidateReview, action: TaskRunDecision) => {
    const local = review.localRun, intent = candidateIntent.current?.local;
    if ((review.companion && !ownership.canReviewLocalCandidate(review.companion.occurrence)) || !local || !intent || local.request !== intent.request || !ownership.canReviewLocalCandidate(review.occurrence)
      || digestOf(docNow.current) !== local.request.baselineDigest
      || (intent.status && [local, review.companion?.localRun].some(run => run && retiresTaskRunReview(intent.status!, run.request, run.revision))))
      throw new Error('The worker candidate review moved. Review it again before making a decision.');
    const { decision, revision } = local;
    let status: TaskRunStatus;
    try {
      status = checkedRunStatus({ ...local.request, revision }, await localTaskRunJSON(action, JSON.stringify(decision)));
    } catch (error) {
      if (!(error instanceof CandidateReviewRequiredError)) throw error;
      if (candidateIntent.current?.local === intent && digestOf(docNow.current) === local.request.baselineDigest) {
        cancelLocalCandidateReview();
        changes.onLocalCandidateReviewIntent();
        setToast({ title: CANDIDATE_DECISION_REFUSED, hint: error.message + ' Review the candidate again.', detail: '' });
      }
      return;
    }
    const confirmed = action === 'approve'
      ? status.approvals?.some(pin => pin.operationId === taskRunDecisionId(decision, action) && pin.taskId === review.taskId)
      : status.tasks.some(task => task.id === review.taskId && task.phase === 'cancelled' && task.reason === 'RUN_REJECTED');
    if (!confirmed) throw new Error('The local run did not confirm this candidate decision.');
    observeTaskRunStatus(status);
    changes.onTaskRunDecided(status);
  };

  const reopenTaskRun = async (file: File) => {
    const owner = captureImportOwner(), intent = {};
    handoffIntent.current = intent;
    const current = () => handoffIntent.current === intent && owner.isCurrent();
    try {
      if (!file.size || file.size > MAX_TASK_RUN_HANDOFF_BYTES) throw new Error('The task run handoff has an invalid size.');
      const value = await localTaskRunJSON('reopen', file);
      if (!current()) return;
      const { directory, reused } = value;
      if (!isTaskRunStatus(value) || typeof directory !== 'string' || reused !== true)
        throw new Error('The local task run service returned an invalid result.');
      changes.onTaskRunReopened({ ...value, directory, reused });
    } catch (error) {
      if (current()) setToast({ title: 'Could not reopen the local task run',
        hint: error instanceof Error ? error.message : String(error), detail: '' });
    }
  };

  const open = async (file: File, focus: HTMLElement | null = null): Promise<boolean> => {
    if (sessionBlocked('opening a file')) return false;
    if (file.name.toLowerCase().endsWith(TASK_RUN_HANDOFF_EXT)) { await reopenTaskRun(file); return true; }
    const scope = beginOpenIntent(), owner = captureImportOwner();
    setMeshAsk(null); setRepairAsk(null); setDxfAsk(null);
    try {
      if (file.name.toLowerCase().endsWith(TASK_CANDIDATE_EXT)) {
        await openCandidate(file, owner.isCurrent);
        return true;
      }
      if (file.name.toLowerCase().endsWith(TASK_CHECKPOINT_EXT)) {
        await openCheckpoint(file, owner.isCurrent);
        return true;
      }
      if (isImportedFile(file.name)) {
        const { openImportedFile } = await import('./importedFile');
        await openImportedFile(file, { doc, ownership: owner, worker: { engine, nextRevision }, mesh: meshImport, dxf: { setDxfAsk }, onNotice: setToast,
          changes: { commitDoc: next => commit(next), commitDirect, fitLater: fitImportedLater, onOpened: (next, name, onAccepted) => {
            ownership.requestNativeOpen(() => {
              if (owner.isCurrent() && openedImport(next, name)) onAccepted();
            }, focus);
          } } });
        return true;
      }
      // Any other kind of file is named, with what Open reads; the part unchanged. (A file without an extension is still
      // tried as a model below.)
      if (/\.[^./\\]+$/.test(file.name) && !/\.(bcad|json)$/i.test(file.name)) { setToast({ title: `Can’t open ${file.name}`, hint: OPEN_READS, detail: '' }); return false; }
      // Checked and, for an older file, brought up to date (said what was filled in); the file is left as it is.
      const read = await readDocumentFile(file, () => isOpenCurrent(scope));
      if (!read || !isOpenCurrent(scope)) return false;
      if ('error' in read) { setToast({ title: 'Could not open this file', hint: `${read.error} Your part is unchanged.`, detail: '' }); return false; }
      const parsed = read.doc;
      const nativeCheck = verifyStoredNativeOpen(parsed, d => engine.part(d, nextRevision(), 'read'), d => engine.verifyStoredInsets(d), owner.isCurrent);
      if (nativeCheck) {
        await nativeCheck;
        if (!owner.isCurrent()) return false;
      }
      const prepared = await prepareSignedFinishOpen(parsed, d => engine.part(d, nextRevision(), 'refs'), owner.isCurrent);
      if (!owner.isCurrent()) return false;
      const source = prepared?.doc ?? parsed;
      const acceptedDoc = { ...source, ...(source.render ? { render: readRender(source.render) } : {}), ...(source.drawing ? { drawing: readDrawing(source.drawing) } : {}) };
      const directProblems = directOpenProblems(acceptedDoc.direct);
      if (read.cachedBodies?.length) stageInstantOpenBodies(acceptedDoc, read.cachedBodies);
      ownership.requestNativeOpen(() => {
        if (!owner.isCurrent() || !replaceDoc(acceptedDoc)) return;
        setFileName(file.name.replace(/\.(bcad|json)$/i, ''));
        setDirty(read.notes.length > 0 || prepared !== undefined);
        if (prepared) rememberRefProblems(acceptedDoc, prepared.problems);
        const accepted = currentOpenScope(), dispatch = saveDocumentToken.current;
        if (directProblems.length) {
          const summary = directProblems.slice(0, 3).join(' ');
          const more = directProblems.length > 3 ? ' Other Direct objects also could not be shown.' : '';
          const migration = read.notes.length ? ` Older model updates: ${read.notes.join('; ')}.` : '';
          setToast({ title: 'Some Direct geometry could not be shown', hint: `${summary}${more} Original Direct sources were kept.${migration}`, detail: '', documentOpen: true });
        } else if (read.notes.length) {
          setToast({ title: 'Opened an older model', hint: `${read.notes.join('; ')}. Save to keep it in the current form (the file is unchanged until then).`, detail: '', documentOpen: true });
        } else {
          setToast(retireDocumentOpenNotice);
        }
        const fitOpened = () => { if (isOpenCurrent(accepted)) fit(); };
        if (!beginPlacedOpen?.(acceptedDoc, fitOpened)) setTimeout(fitOpened, 300);
        if (!prepared) void verifyOpened(acceptedDoc, accepted, dispatch);
      }, focus);
      return true;
    } catch (e) { if (owner.isCurrent()) { meshImport.setStage(null); setToast({ title: 'Could not open this file', hint: String(e instanceof Error ? e.message : e), detail: '' }); } return false; }
  };

  return { open, save, makeVersion, saveShared, exportTaskRun, startTaskRun, stopTaskRun, refreshTaskRun, rebuildTaskRun, observeTaskRunStatus, openTaskRunCheckpoint, openTaskRunBaseline, readTaskRunApproval, checkWorkingApproval, prepareWorkingRepair, prepareTaskReplacement, reviewTaskRun, decideTaskRunCandidate, cancelLocalCandidateReview, meshImport, editRepair, dxfAsk, setDxfAsk, confirmDxfImport };
}
