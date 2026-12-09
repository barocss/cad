// CG6 S2/S3 (DA-5): the Project & versions card — the project open (a folder on disk, or one kept in this browser), its
// documents, the open document's versions (make, restore, compare with the working document) and branches (make,
// switch, merge with the conflicts answered one by one). Compare lists what changed (versions/compare.ts) and asks the
// App to show the geometry's difference in the viewport (the proposal overlay, G12).
import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { Evaluate } from '@barocss/cad-model/chat/tools';
import { changesOf, type DocChanges } from '@barocss/cad-model/versions/compare';
import { headOf, isLinearSavedSequence, readVersion, snapshotKeyOf, versionsOf } from '@barocss/cad-model/versions/log';
import type { Conflict, Resolutions, Side } from '@barocss/cad-model/versions/merge';
import { canKeepInBrowser, canPickFolder } from './access';
import type { ProjectActions } from './useProject';
import { currentComparisonVersion, type VersionComparison } from './useWorkingVersionComparison';
import { linkedPath } from './linked';
import { DockSection } from '../layout/DockSection';
import { ROW } from '../ui/panelStyles';
import { Button } from '@/components/ui/button';
import { Input as TextInput } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { ApprovedRequirementChecks, CheckpointApprovalChecks, type AttachApprovalEvidence } from './ApprovedRequirementChecks';
import type { CheckpointReview } from '../files/taskCheckpoint';
import type { CandidateReview } from '../files/taskCandidateReview';
import type { TaskRunDecision } from '../chat/taskRunOffer';
import { CandidateReviewSection } from './CandidateReviewSection';
import { approvedRequirementComparison } from '@barocss/cad-model/versions/approvedRequirements';
import type { PrepareFaceRepair } from './SavedFaceReferenceRepair';
import { MergeConflictChoices } from './MergeConflictChoices';
import { DrawingDimensionComparison } from './DrawingDimensionComparison';
import { InfoTip } from '../ui/InfoTip';
import { cadContractAttrs } from '../ui/cadContract';
import {
  applyManualParameterOverrides,
  buildConflictPreviewDocs,
  resolveMergeBranchDocs,
  type ConflictOverlayMode,
  type ConflictPreviewDocs,
} from './mergeConflictPreview';
import {
  createLocalCloudDemoStore,
  type CloudProjectStore,
  type CloudSharePayload,
  type TeamLibrary,
} from './cloudStore';
import { LiveCollabRoomSection } from '../ui/LiveCollabRoomSection';
import { PlmVaultPanel } from '../ui/PlmVaultPanel';

const isCloudStore = (store: ProjectActions['view']['store']): store is CloudProjectStore =>
  Boolean(store && store.kind === 'cloud' && 'createShareUrl' in store && 'teamLibraries' in store);

const KIND = { folder: 'folder', browser: 'in this browser', memory: 'in memory', cloud: 'cloud' } as const;
const when = (at: string) => new Date(at).toLocaleString();
const stop = (e: { stopPropagation(): void }) => e.stopPropagation();
/** One line per change, as a person reads it. */
export function changeLines(c: DocChanges): string[] {
  const out: string[] = [];
  for (const f of c.features) out.push(`${f.kind} ${f.feature} ${f.id}${f.fields?.length ? `: ${f.fields.map(x => x.path).join(', ')}` : ''}`);
  for (const p of c.parameters) out.push(`parameter ${p.name} ${p.kind}${p.kind === 'edited' ? ` ${String(p.from)} → ${String(p.to)}` : ''}`);
  for (const p of c.configurations) out.push(`configuration ${p.name} ${p.kind}`);
  for (const m of c.mates) out.push(`mate ${m.id} ${m.kind}`);
  for (const i of c.instances) out.push(`placed part ${i.id} ${i.kind}${i.fields?.length ? `: ${i.fields.map(x => x.path).join(', ')}` : ''}`);
  for (const f of c.fields) out.push(`${f} changed`);
  return out;
}

export function VersionsPanel({ project, doc, onMakeVersion, onOpen, onCompare, comparing, onInsert, projectOpenFocus, evaluate, checkpointReview, candidate, onCollapse, onAttachApprovalEvidence, onPrepareFaceRepair, onExportReleaseBundle }: {
  project: ProjectActions; doc: StudioDoc;
  onMakeVersion(name?: string): Promise<boolean>;
  /** A document to work on: restored, switched to or merged. */
  onOpen(next: StudioDoc): void;
  /** Compare a saved version with the working document or another version, or stop (null). */
  onCompare(base: VersionComparison | null): void;
  comparing: VersionComparison | null;
  /** A document of the project placed in this one, linked by its path. */
  onInsert(path: string): void;
  projectOpenFocus?: {
    remember(event: React.PointerEvent<HTMLButtonElement>): void;
    take(event: React.MouseEvent<HTMLButtonElement>): HTMLElement | null;
  };
  evaluate: Evaluate;
  checkpointReview?: CheckpointReview | null;
  candidate?: { review: CandidateReview; shown: boolean; available: boolean; toggle(): void; decide?(decision: TaskRunDecision): Promise<void> };
  onCollapse?(): void;
  onAttachApprovalEvidence?: AttachApprovalEvidence;
  onPrepareFaceRepair?: PrepareFaceRepair;
  /** One-click Release Evidence Pack export (.zip with BCAD, STEP, 2D SVG/PDF, BOM CSV & SHA-256 certificate). */
  onExportReleaseBundle?: (context?: { branch?: string; versionId?: string; versionName?: string; baselineDoc?: StudioDoc }) => Promise<void> | void;
}) {
  const { view } = project, log = view.log;
  const [browserName, setBrowserName] = useState('My project');
  const [cloudFormOpen, setCloudFormOpen] = useState(false);
  const [cloudBaseUrl, setCloudBaseUrl] = useState('http://127.0.0.1:52022/api/v1');
  const [cloudProjectId, setCloudProjectId] = useState('hardware-team-demo');
  const [cloudToken, setCloudToken] = useState('');
  const [cloudShare, setCloudShare] = useState<CloudSharePayload | null>(null);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<string | null>(null);
  const [teamLibs, setTeamLibs] = useState<TeamLibrary[] | null>(null);
  const [versionName, setVersionName] = useState('');
  const [branchName, setBranchName] = useState('');
  const [mergeFrom, setMergeFrom] = useState('');
  const list = useMemo(() => log ? versionsOf(log) : [], [log]);
  const head = log ? headOf(log).id : null;
  const version = currentComparisonVersion(view, comparing, list);
  const selected = version ? comparing : null;
  const target = selected?.target;
  const targetVersion = target ? list.find(item => item.id === target.id && item.snapshot === target.snapshot) : undefined;
  const comparedFrom = selected?.doc;
  const comparedTo = target ? (targetVersion ? target.doc : null) : doc;
  const compared = useMemo(() => comparedFrom && comparedTo ? changesOf(comparedFrom, comparedTo) : null, [comparedFrom, comparedTo]);
  const approval = useMemo(() => comparedFrom && comparedTo ? approvedRequirementComparison(comparedFrom, comparedTo) : null, [comparedFrom, comparedTo]);
  const { store, part: projectDocument } = view;
  const savedPair = useMemo(() => {
    if (!store || !projectDocument || !log || !version || !targetVersion || !approval?.nested) return;
    if ([version, targetVersion].some(pin => log.versions.some(item => item.name === pin.id && item.id !== pin.id))) return;
    if (snapshotKeyOf(approval.before) !== version.snapshot || snapshotKeyOf(approval.after) !== targetVersion.snapshot) return;
    return { store, document: projectDocument, from: version, to: targetVersion };
  }, [store, projectDocument, log, version, targetVersion, approval]);
  const followUp = useMemo(() => {
    if (!log || !savedPair) return;
    const { from, to } = savedPair;
    // The current branch is listed newest first. Only the next saved child can qualify.
    const successor = list[list.indexOf(to) - 1];
    if (!successor || !isLinearSavedSequence(log, from, to, successor)) return;
    if (log.versions.some(item => item.name === successor.id && item.id !== successor.id)) return;
    return { log, version: successor, newer: list.slice(0, list.indexOf(successor)) };
  }, [log, list, savedPair]);
  const others = log ? log.branches.filter(b => b.name !== log.current) : [];
  const linkedCount = useMemo(() => new Set((doc.instances ?? []).flatMap(i => linkedPath(i.part?.source) !== null ? [i.part!.id] : [])).size, [doc.instances]);
  const mergeSource = others.find(branch => branch.name === mergeFrom)?.name ?? others[0]?.name ?? '';
  const sourceHead = others.find(branch => branch.name === mergeSource)?.head;
  // Answers belong to these exact working/source revisions, not a reusable
  // conflict key such as bodies:b1 on a different branch or document.
  const mergeOwner = useMemo(() => ({}), [store, projectDocument, doc, log?.current, head, mergeSource, sourceHead]);
  const mergeBranchDocs = useMemo(() => resolveMergeBranchDocs(log, mergeSource), [log, mergeSource]);
  const [mergeState, setMergeState] = useState<{
    owner: object;
    conflicts: Conflict[] | null;
    answers: Record<string, Side>;
    preview: ConflictPreviewDocs | null;
    showDims: boolean;
    manualValues: Record<string, string>;
    manualError: string | null;
  }>({ owner: mergeOwner, conflicts: null, answers: {}, preview: null, showDims: false, manualValues: {}, manualError: null });
  const owned = mergeState.owner === mergeOwner;
  if (!owned) {
    setMergeState({ owner: mergeOwner, conflicts: null, answers: {}, preview: null, showDims: false, manualValues: {}, manualError: null });
  }
  const conflicts = owned ? mergeState.conflicts : null;
  const answers = owned ? mergeState.answers : {};
  const conflictPreview = owned ? mergeState.preview : null;
  const showMergeDims = owned ? mergeState.showDims : false;
  const manualValues = owned ? mergeState.manualValues : {};
  const manualError = owned ? mergeState.manualError : null;

  const setConflictOverlay = (conflict: Conflict, mode: ConflictOverlayMode) => {
    if (!owned || !conflicts || !mergeBranchDocs || !view.store || !view.part) return;
    if (mode === 'none') {
      setMergeState({ owner: mergeOwner, conflicts, answers, preview: null, showDims: showMergeDims, manualValues, manualError });
      if (comparing?.conflictPreview) onCompare(null);
      return;
    }
    const nextPreview = buildConflictPreviewDocs(
      mergeBranchDocs,
      conflicts,
      conflict,
      mode,
      answers,
      { ours: log?.current, theirs: mergeSource },
    );
    setMergeState({ owner: mergeOwner, conflicts, answers, preview: nextPreview, showDims: showMergeDims, manualValues, manualError });
    onCompare({
      id: mergeBranchDocs.oursHead,
      doc: nextPreview.beforeDoc,
      store: view.store,
      path: view.part,
      snapshot: log?.versions.find(v => v.id === mergeBranchDocs.oursHead)?.snapshot ?? '',
      conflictPreview: nextPreview,
    });
  };

  const merge = async (resolve?: Resolutions) => {
    if (resolve && !owned) return;
    const r = await project.merge(mergeSource, doc, resolve);
    if (!r) return;
    if ('conflicts' in r) {
      setMergeState(previous => previous.owner === mergeOwner
        ? { owner: mergeOwner, conflicts: r.conflicts, answers: {}, preview: null, showDims: false, manualValues: {}, manualError: null }
        : previous);
      return;
    }
    let nextDoc = r.doc;
    if (resolve && conflicts && Object.values(manualValues).some(v => v.trim() !== '')) {
      const manual = applyManualParameterOverrides(r.doc, manualValues, conflicts);
      if ('error' in manual) {
        setMergeState({ owner: mergeOwner, conflicts, answers, preview: conflictPreview, showDims: showMergeDims, manualValues, manualError: manual.error });
        return;
      }
      nextDoc = manual.doc;
    }
    if (comparing?.conflictPreview) onCompare(null);
    setMergeState({ owner: mergeOwner, conflicts: null, answers: {}, preview: null, showDims: false, manualValues: {}, manualError: null });
    onOpen(nextDoc);
  };

  const cloudStore = isCloudStore(view.store) ? view.store : null;

  const checkpoint = checkpointReview ? <CheckpointApprovalChecks review={checkpointReview} /> : null;
  const candidateSection = candidate ? <CandidateReviewSection key={candidate.review.attemptId + ':' + candidate.review.candidateDigest} {...candidate} /> : null;
  if (!view.store) return <aside className="card props" aria-label="Versions panel"><DockSection id="versions" title="Project & versions" summary="no project" onCollapse={onCollapse} expandOn={candidate?.review.localRun ?? checkpointReview?.localRun}>
    {candidateSection}
    {checkpoint}
    <div className="empty cad-scope-row" role="status" {...cadContractAttrs({ status: 'empty' })}>
      <span>Open a project folder to track versions.</span>
      <InfoTip title="Project folder" desc="Versions are kept in .barocss beside your .bcad files." auditId="versions-project-help" />
    </div>
    <div className="flex flex-wrap gap-1 py-1">
      {canPickFolder() && <Button variant="default" aria-label="Open folder" onClick={() => void project.openFolder()}>Open folder…</Button>}
      {canPickFolder() && project.recent && <Button variant="ghost" aria-label={`Reopen ${project.recent}`} onClick={() => void project.reopen()}>Reopen {project.recent}</Button>}
      {typeof project.openCloud === 'function' && <Button variant="ghost" aria-label="Connect cloud project" onClick={() => setCloudFormOpen(open => !open)}>Connect cloud…</Button>}
    </div>
    {cloudFormOpen && typeof project.openCloud === 'function' && <form className="mt-1 space-y-1 rounded-md border border-[var(--line)] p-2 text-[11px]" aria-label="Cloud project connection" onSubmit={e => {
      e.preventDefault();
      if (cloudBaseUrl.trim() && cloudProjectId.trim()) {
        void project.openCloud({
          baseUrl: cloudBaseUrl.trim(),
          projectId: cloudProjectId.trim(),
          name: cloudProjectId.trim(),
          ...(cloudToken.trim() ? { token: cloudToken.trim() } : {}),
        });
        setCloudFormOpen(false);
      }
    }}>
      <div className="font-medium">Cloud ProjectStore</div>
      <TextInput aria-label="Cloud server URL" placeholder="http://127.0.0.1:52022/api/v1" value={cloudBaseUrl} onChange={e => setCloudBaseUrl(e.target.value)} onKeyDown={stop} />
      <TextInput aria-label="Cloud project ID" placeholder="Project ID" value={cloudProjectId} onChange={e => setCloudProjectId(e.target.value)} onKeyDown={stop} />
      <TextInput aria-label="Cloud bearer token (optional)" type="password" placeholder="Bearer token (optional)" value={cloudToken} onChange={e => setCloudToken(e.target.value)} onKeyDown={stop} />
      <div className="flex flex-wrap gap-1">
        <Button type="submit" variant="default" size="xs" aria-label="Open cloud project">Connect</Button>
        <Button type="button" variant="ghost" size="xs" aria-label="Open local cloud sandbox" onClick={() => {
          void project.openCloud(createLocalCloudDemoStore(cloudProjectId.trim() || 'hardware-team-demo'));
          setCloudFormOpen(false);
        }}>Local sandbox</Button>
        <Button type="button" variant="ghost" size="xs" onClick={() => setCloudFormOpen(false)}>Cancel</Button>
      </div>
    </form>}
    {canKeepInBrowser() && <form className={ROW} onSubmit={e => { e.preventDefault(); if (browserName.trim()) void project.openInBrowser(browserName.trim()); }}>
      <TextInput aria-label="Browser project name" value={browserName} onChange={e => setBrowserName(e.target.value)} onKeyDown={stop} />
      <Button type="submit" variant="ghost" aria-label="Project in this browser">Keep in this browser</Button>
    </form>}
  </DockSection></aside>;

  const activeVersionMeta = head ? list.find(v => v.id === head) : undefined;

  return <aside className="card props" aria-label="Versions panel"><DockSection id="versions" title="Project & versions" summary={log ? log.current : view.store.name} onCollapse={onCollapse} expandOn={candidate?.review.localRun ?? checkpointReview?.localRun}>
    {candidateSection}
    {checkpoint}
    <div className={ROW} aria-label="Project">
      <span title={view.store.name}><b>{view.store.name}</b> <span className="text-muted-foreground">· {KIND[view.store.kind]}</span></span>
      <Button variant="ghost" size="xs" aria-label="Close project" onClick={() => { onCompare(null); setCloudShare(null); setCloudSyncStatus(null); setTeamLibs(null); project.close(); }}>Close</Button>
    </div>
    {cloudStore && <div className="mt-1 space-y-1 rounded-md border border-[var(--line)] bg-[var(--panel-2)]/40 p-1.5 text-[11px]" aria-label="Cloud collaboration">
      <div className="flex flex-wrap items-center gap-1">
        <Button variant="ghost" size="xs" aria-label="Create cloud share URL" onClick={async () => {
          try {
            const shared = await cloudStore.createShareUrl({ part: view.part ?? undefined, branch: log?.current, versionId: head ?? undefined, access: 'comment' });
            setCloudShare(shared);
          } catch { setCloudSyncStatus('Could not create share link.'); }
        }}>Share URL</Button>
        {log && view.part && <Button variant="ghost" size="xs" aria-label="Sync cloud branch" onClick={async () => {
          try {
            const res = await cloudStore.syncBranch(view.part!, log);
            setCloudSyncStatus(`Branch ${res.branch}: ${res.status}`);
          } catch (e) { setCloudSyncStatus(e instanceof Error ? e.message : String(e)); }
        }}>Sync branch</Button>}
        <Button variant="ghost" size="xs" aria-label="Browse team standard parts" onClick={async () => {
          try { setTeamLibs(await cloudStore.teamLibraries.list()); }
          catch { setTeamLibs([]); }
        }}>Team libraries</Button>
        <Button variant="ghost" size="xs" aria-label="Publish current part to team library" onClick={async () => {
          try {
            const rawName = (view.part ?? 'studio-part').replace(/\.bcad$/i, '');
            const partId = rawName.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'studio-part';
            const pub = await cloudStore.teamLibraries.publishPart('hardware-standard', {
              id: partId,
              name: rawName,
              category: 'Team Published',
              version: head ? `rev-${head.slice(0, 6)}` : '1.0.0',
            }, doc);
            setCloudSyncStatus(`Published ${pub.part.name} (${pub.sha256.slice(0, 8)})`);
            setTeamLibs(await cloudStore.teamLibraries.list());
          } catch (e) { setCloudSyncStatus(e instanceof Error ? e.message : String(e)); }
        }}>Publish part</Button>
      </div>
      {cloudShare && <div className="rounded border border-[var(--line)] bg-[var(--panel)] px-1.5 py-1 text-[10px]" aria-label="Cloud share link">
        <div className="text-muted-foreground">Shareable URL ({cloudShare.access})</div>
        <div className="truncate font-mono" title={cloudShare.url}>{cloudShare.url}</div>
      </div>}
      {cloudSyncStatus && <div className="text-[10px] text-muted-foreground" role="status" aria-label="Cloud sync status">{cloudSyncStatus}</div>}
      {teamLibs && <div className="space-y-1 pt-0.5" aria-label="Team standard-parts libraries">
        <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Team libraries · {teamLibs.length}</div>
        {teamLibs.length === 0 && <div className="text-[10px] text-muted-foreground">No team standard parts published yet.</div>}
        {teamLibs.map(lib => <div key={lib.id} className="space-y-0.5">
          <div className="font-medium">{lib.name}</div>
          {lib.parts.map(part => <div key={part.id} className={ROW}>
            <span className="truncate" title={`${part.category} · v${part.version} · ${part.sha256.slice(0, 10)}`}>{part.name} <span className="text-muted-foreground">v{part.version}</span></span>
            <span className="font-mono text-[9px] text-muted-foreground">{part.sha256.slice(0, 8)}</span>
          </div>)}
        </div>)}
      </div>}
      {/^https?:\/\//i.test(cloudStore.baseUrl) && (
        <>
          <LiveCollabRoomSection
            baseUrl={cloudStore.baseUrl}
            roomId={cloudStore.projectId}
            doc={doc}
            onApplyDoc={onOpen}
          />
          <PlmVaultPanel
            baseUrl={cloudStore.baseUrl}
            activePartName={view.part ?? undefined}
          />
        </>
      )}
    </div>}
    <div className="card-title" style={{ marginTop: 6 }}>DOCUMENTS · {view.parts.length}</div>
    <ul className="m-0 list-none p-0" aria-label="Project documents">{view.parts.map(p => <li key={p.path} className={ROW} data-active={p.path === view.part || undefined}>
      <span className={p.path === view.part ? 'font-semibold' : ''}>{p.path}</span>
      {p.path !== view.part && <Button variant="ghost" size="xs" aria-label={`Insert ${p.path}`} title="Place it in this document, linked to its file" onClick={() => onInsert(p.path)}>Insert</Button>}
      {p.path !== view.part && <Button variant="ghost" size="xs" aria-label={`Open ${p.path}`} onPointerDown={projectOpenFocus?.remember}
        onClick={event => void project.openPart(p.path, projectOpenFocus?.take(event))}>Open</Button>}
    </li>)}</ul>
    {linkedCount > 0 && <div className={ROW}><span className="text-muted-foreground">{linkedCount} placed part{linkedCount === 1 ? '' : 's'} linked to project files</span>
      <Button variant="ghost" size="xs" aria-label="Check placed parts" onClick={() => void project.checkLinked(doc)}>Check</Button></div>}
    {view.offered && <div className="mt-1 rounded-md border px-2 py-1.5 text-[11px]" role="status" aria-label="Autosaved work">
      A recovery copy of {view.part} differs from the saved file. It may be older or from another window. Restore replaces the current document; the saved file stays unchanged until you Save.{' '}
      <Button variant="ghost" size="xs" aria-label="Restore autosaved work" onClick={async () => { const d = await project.settleOffered(true); if (d) onOpen(d); }}>Restore</Button>
      <Button variant="ghost" size="xs" aria-label="Discard autosaved work" onClick={() => void project.settleOffered(false)}>Discard</Button>
    </div>}

    <div className="card-title" style={{ marginTop: 8 }}>VERSIONS{log ? ` · ${log.current}` : ''}</div>
    <form className={ROW} onSubmit={async e => { e.preventDefault(); if (await onMakeVersion(versionName.trim() || undefined)) setVersionName(''); }}>
      <TextInput aria-label="Version name" placeholder="Name (optional)" value={versionName} onChange={e => setVersionName(e.target.value)} onKeyDown={stop} />
      <Button type="submit" variant="default" aria-label="Make version">Make version</Button>
    </form>
    {!log && <div className="cad-scope-row py-0.5 text-[11px] text-muted-foreground" role="status" {...cadContractAttrs({ status: 'empty' })}><span>No versions yet.</span><InfoTip title="Make version" desc="Saves the current document as a version snapshot." auditId="versions-empty-help" /></div>}
    <ul className="m-0 list-none p-0" aria-label="Versions">{list.map(v => <li key={v.id} className="flex flex-col gap-1 border-b border-[var(--line)]/50 py-1.5 last:border-b-0" aria-label={`Version ${v.name ?? v.id}`}>
      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <span className="min-w-0 break-words font-medium" title={`${v.id} · ${when(v.at)}${v.note ? ` · ${v.note}` : ''}`}>{v.name ?? <span className="text-muted-foreground">{v.parents.length > 1 ? v.note ?? 'merge' : when(v.at)}</span>}{v.name && v.parents.length > 1 && <span className="text-muted-foreground"> · merge</span>}</span>
        {v.id === head && <span className="shrink-0 rounded-full border border-[var(--accent)] px-1.5 text-[10px] leading-4 text-[var(--accent)]">latest</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button variant="ghost" size="xs" aria-label={`Compare ${v.name ?? v.id}`} onClick={() => {
          if (selected?.id === v.id) { onCompare(null); return; }
          if (!log || !view.store || !view.part) return;
          try { onCompare({ id: v.id, doc: readVersion(log, v.id), store: view.store, path: view.part, snapshot: v.snapshot }); }
          catch { onCompare(null); }
        }}>{selected?.id === v.id ? 'Hide' : 'Compare'}</Button>
        <Button variant="ghost" size="xs" aria-label={`Restore ${v.name ?? v.id}`} onClick={async () => { const d = await project.restore(v.id); if (d) onOpen(d); }}>Restore</Button>
      </div>
    </li>)}</ul>
    {selected && (list.length > 1 || target) && <label className={ROW}>Compare to
      <NativeSelect aria-label="Compare to" value={target?.id ?? ''} onChange={event => {
        const id = event.currentTarget.value;
        if (!id) { onCompare({ ...selected, target: undefined }); return; }
        const next = list.find(item => item.id === id && item.id !== selected.id);
        if (!log || !next) return;
        try { onCompare({ ...selected, target: { id, snapshot: next.snapshot, doc: readVersion(log, id) } }); }
        catch { onCompare(null); }
      }}>
        <option value="">Working document</option>
        {list.filter(item => item.id !== selected.id).map(item => <option key={item.id} value={item.id}>{item.name ?? item.id}</option>)}
        {target && !targetVersion && <option value={target.id} disabled>Saved version unavailable</option>}
      </NativeSelect>
    </label>}
    {compared && <div className="mt-1 text-[11px]" role="status" aria-label="Compared changes">
      <div className="text-muted-foreground">{targetVersion ? `${version?.name ?? version?.id} → ${targetVersion.name ?? targetVersion.id} · saved versions`
        : 'From the version to the working document'}{compared.same ? ': the same' : ''}</div>
      <ul className="m-0 list-disc pl-4">{changeLines(compared).map((l, k) => <li key={k}>{l}</li>)}</ul>
      {!target && comparedFrom && comparedTo && <DrawingDimensionComparison before={comparedFrom} after={comparedTo} />}
    </div>}
    {approval && <ApprovedRequirementChecks key={`${version?.id}:${targetVersion?.id ?? 'working'}:${approval.proposal}:${approval.revisions.before}:${approval.revisions.after}`}
      comparison={approval} evaluate={evaluate} historical={!!targetVersion} followUp={followUp} savedPair={savedPair} onAttach={onAttachApprovalEvidence}
      faceRepair={onPrepareFaceRepair ? { doc, prepare: onPrepareFaceRepair } : undefined} />}

    {log && <>
      <div className="card-title" style={{ marginTop: 8 }}>BRANCHES · {log.branches.length}</div>
      <label className={ROW}><span>Working on</span>
        <NativeSelect aria-label="Branch" value={log.current} onChange={async e => { const d = await project.switchBranch(e.target.value, doc); if (d) onOpen(d); }}>
          {log.branches.map(b => <option key={b.name} value={b.name}>{b.name}</option>)}</NativeSelect></label>
      <form className={ROW} onSubmit={async e => { e.preventDefault(); if (branchName.trim() && await project.makeBranch(branchName.trim())) setBranchName(''); }}>
        <TextInput aria-label="Branch name" placeholder="New branch from the latest" value={branchName} onChange={e => setBranchName(e.target.value)} onKeyDown={stop} />
        <Button type="submit" variant="ghost" aria-label="Make branch" disabled={!branchName.trim()}>Branch</Button>
      </form>
      {!!others.length && <div className={ROW}>
        <NativeSelect aria-label="Merge from" value={mergeSource} onChange={e => setMergeFrom(e.target.value)}>
          {others.map(b => <option key={b.name} value={b.name}>{b.name}</option>)}</NativeSelect>
        <Button variant="ghost" aria-label="Merge" onClick={() => void merge()}>Merge into {log.current}</Button>
      </div>}
      {conflicts && <div className="mt-1 space-y-1.5 rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-[11px]" role="alert" aria-label="Merge conflicts">
        <div className="flex items-center justify-between gap-1">
          <div className="warn font-medium">{conflicts.length} conflict{conflicts.length === 1 ? '' : 's'}: inspect in 3D and choose a side for each.</div>
          {mergeBranchDocs && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Toggle merge drawing dimension diff"
              aria-pressed={showMergeDims}
              onClick={() => setMergeState({ owner: mergeOwner, conflicts, answers, preview: conflictPreview, showDims: !showMergeDims, manualValues, manualError })}
            >{showMergeDims ? 'Hide 2D diffs' : '2D diffs'}</Button>
          )}
        </div>
        {conflictPreview && <div className="flex items-center justify-between gap-1 rounded border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-1.5 py-1 text-[10px]" role="status" aria-label="Active 3D merge conflict overlay">
          <span className="truncate font-medium">{conflictPreview.label}</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Hide 3D conflict overlay"
            onClick={() => {
              setMergeState({ owner: mergeOwner, conflicts, answers, preview: null, showDims: showMergeDims, manualValues, manualError });
              if (comparing?.conflictPreview) onCompare(null);
            }}
          >Hide 3D</Button>
        </div>}
        {conflicts.map(c => <MergeConflictChoices
          key={c.where}
          conflict={c}
          ours={log.current}
          theirs={mergeSource}
          answer={answers[c.where]}
          previewMode={conflictPreview?.where === c.where ? conflictPreview.mode : 'none'}
          onPreviewMode={mergeBranchDocs ? mode => setConflictOverlay(c, mode) : undefined}
          manualValue={manualValues[c.where]}
          onManualValue={c.where.startsWith('parameter:') ? value => setMergeState(prev => prev.owner === mergeOwner ? {
            ...prev,
            answers: value.trim() && !prev.answers[c.where] ? { ...prev.answers, [c.where]: 'ours' } : prev.answers,
            manualValues: { ...prev.manualValues, [c.where]: value },
            manualError: null,
          } : prev) : undefined}
          onAnswer={side => setMergeState(prev => prev.owner === mergeOwner ? {
            ...prev,
            answers: { ...prev.answers, [c.where]: side },
            manualError: null,
          } : prev)}
        />)}
        {manualError && <div className="text-[10px] text-red-500" role="alert">{manualError}</div>}
        {showMergeDims && mergeBranchDocs && (
          <div className="rounded border border-[var(--line)] bg-[var(--panel)] p-1.5" aria-label="Merge drawing dimension comparison">
            <DrawingDimensionComparison before={mergeBranchDocs.oursDoc} after={mergeBranchDocs.theirsDoc} />
          </div>
        )}
        <Button variant="default" aria-label="Merge with these answers" disabled={conflicts.some(c => !answers[c.where])} onClick={() => void merge({ ...answers })}>Merge with these answers</Button>
      </div>}
    </>}
    {onExportReleaseBundle && <div className="mt-2 border-t border-[var(--line)] pt-2" aria-label="Release Evidence Bundle">
      <div className="card-title cad-scope-row"><span>RELEASE HANDOFF</span><InfoTip title="Release bundle" desc="Packages .bcad, STEP, SVG/PDF, BOM CSV, and SHA-256 certificate." auditId="release-bundle-help" /></div>
      <Button
        type="button"
        variant="default"
        size="sm"
        className="mt-1 w-full"
        aria-label="Export Release Evidence Pack"
        onClick={() => void onExportReleaseBundle({
          branch: log?.current,
          versionId: activeVersionMeta?.id,
          versionName: activeVersionMeta?.name,
          baselineDoc: comparedFrom,
        })}
      >Export Release Evidence Pack (.zip)</Button>
    </div>}
  </DockSection></aside>;
}
