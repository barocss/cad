import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { modelHash } from '@barocss/cad-model/chat/spec';
import { versionsOf } from '@barocss/cad-model/versions/log';
import type { EngineClient, ProposalOverlay } from '../engine/client';
import type { Lanes } from '../engine/lanes';
import type { ConflictPreviewDocs } from './mergeConflictPreview';
import type { ProjectView } from './useProject';

type ComparedVersion = { id: string; doc: StudioDoc; snapshot: string };
export type VersionComparison = ComparedVersion & {
  store: NonNullable<ProjectView['store']>; path: string;
  target?: ComparedVersion;
  /** Optional 3D merge-conflict preview overlay (Ours / Theirs / Ours vs Theirs). */
  conflictPreview?: ConflictPreviewDocs;
};

/** A version belongs to the comparison only while its project source and snapshot match. */
export function currentComparisonVersion(view: ProjectView, comparing: VersionComparison | null, list?: ReturnType<typeof versionsOf>) {
  if (!comparing || !view.log || comparing.store !== view.store || comparing.path !== view.part) return undefined;
  return (list ?? versionsOf(view.log)).find(item => item.id === comparing.id && item.snapshot === comparing.snapshot);
}

export function useWorkingVersionComparison(doc: StudioDoc, view: ProjectView, engine: EngineClient, lanes: Lanes, revision: RefObject<number>) {
  const [compareBase, setCompareBase] = useState<VersionComparison | null>(null);
  const [versionDiff, setVersionDiff] = useState<{ source: VersionComparison; doc: StudioDoc; overlay: ProposalOverlay } | null>(null);
  const conflictComparison = useMemo(
    () => compareBase?.conflictPreview && compareBase.store === view.store && compareBase.path === view.part ? compareBase : null,
    [compareBase, view.store, view.part],
  );
  const workingComparison = useMemo(
    () => conflictComparison ?? (compareBase && !compareBase.target && currentComparisonVersion(view, compareBase) ? compareBase : null),
    [conflictComparison, compareBase, view],
  );

  useEffect(() => {
    if (!workingComparison) { setVersionDiff(null); return; }
    const preview = workingComparison.conflictPreview;
    const beforeDoc = preview ? preview.beforeDoc : workingComparison.doc;
    const afterDoc = preview ? preview.afterDoc : doc;
    const at = revision.current++;
    const key = preview ? `merge-conflict:${preview.where}:${preview.mode}` : `version:${workingComparison.id}`;
    void lanes.run('version-diff', { revision: at, source: key },
      () => engine.proposalDiff(beforeDoc, afterDoc, at, { revision: modelHash(afterDoc), proposal: key }))
      .then(reply => { if (!reply.stale) setVersionDiff('error' in reply.result ? null : { source: workingComparison, doc, overlay: reply.result }); });
    return () => lanes.cancel('version-diff');
  }, [workingComparison, doc, engine, lanes, revision]);

  const compareOverlay = versionDiff?.source === workingComparison && versionDiff.doc === doc ? versionDiff.overlay : null;
  return { compareBase, setCompareBase, workingComparison, compareOverlay };
}
