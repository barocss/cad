import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  PROFILE_SIMILARITY_MANUFACTURING_NOTICE,
  buildActiveBracketSimilarityDoc,
  buildBuiltInProfileSimilarityCorpus,
  insertSimilarPartCopy,
  listStudioDocProfiles,
  searchStudioProfileSimilarity,
  type ProfileSimilarityCandidate,
  type ProfileSimilarityMode,
} from '@barocss/cad-model/app';

import { Button } from '@/components/ui/button';
interface ProfileSimilarityPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

/**
 * Interactive Local Closed 2D Profile Similarity Retrieval & Provenance Reuse Panel (#215).
 *
 * - Read-only search (`original-size` / `shape-only`, threshold, staleness/exclusion diagnostics,
 *   and candidate inspection) never mutates `doc`, `doc.history`, or selection.
 * - Explicit "Insert Copy" inserts a placed 3D `PartInstance` with preserved provenance
 *   (source id, revision, origin, license, confirmation, recipe) in 1 Undoable commit.
 */
export function ProfileSimilarityPanel({ doc, onCommit }: ProfileSimilarityPanelProps) {
  const enabled = doc.parameters.profileSimilarityDemo === 1;
  const profiles = useMemo(() => (enabled ? listStudioDocProfiles(doc) : []), [doc, enabled]);
  const corpus = useMemo(() => (enabled ? buildBuiltInProfileSimilarityCorpus() : []), [enabled]);

  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [mode, setMode] = useState<ProfileSimilarityMode>('original-size');
  const [threshold, setThreshold] = useState<number>(0.85);
  const [inspectedKey, setInspectedKey] = useState<string | null>(null);
  const [simulateStale, setSimulateStale] = useState<boolean>(false);
  const [notice, setNotice] = useState<string | null>(null);

  const search = useMemo(() => {
    if (!enabled) return null;
    const base = searchStudioProfileSimilarity(doc, corpus, {
      profileId: selectedProfileId || undefined,
      mode,
      threshold,
    });
    if (!simulateStale) return base;
    // Simulate a modified corpus revision on the first corpus entry to demonstrate staleness withholding
    const mutatedRevs: Record<string, string | null> = {
      ...base.corpusRevisions,
      'lib-bracket-rigid': 'rev-modified-after-index',
    };
    return searchStudioProfileSimilarity(doc, corpus, {
      profileId: selectedProfileId || undefined,
      mode,
      threshold,
      existingIndex: base.index,
      currentCorpusRevisions: mutatedRevs,
    });
  }, [corpus, doc, enabled, mode, selectedProfileId, simulateStale, threshold]);

  if (!enabled || !search) {
    return (
      <div className="part-summary" data-profile-similarity-panel="true">
        <div className="card-title"><span>PROFILE SIMILARITY</span></div>
        <div className="muted small">Load the active bracket similarity fixture to run closed 2D profile retrieval and provenance-preserving part reuse.</div>
        <div style={{ marginTop: 6 }}>
          <Button type="button" variant="outline" size="xs" onClick={() => onCommit(buildActiveBracketSimilarityDoc())}>
            Load Profile Similarity demo
          </Button>
        </div>
      </div>
    );
  }

  const { result, activeProfileId, activeDocRevision } = search;
  const allCandidates: readonly ProfileSimilarityCandidate[] = [
    ...result.matches,
    ...result.rejectedCandidates,
  ];
  const inspected = allCandidates.find(c => c.key === inspectedKey) ?? result.matches[0] ?? null;

  const handleInsertCopy = (candidate: ProfileSimilarityCandidate) => {
    const item = corpus.find(c => c.docId === candidate.docId);
    if (!item) return;
    const res = insertSimilarPartCopy(doc, item, candidate, {
      expectedDocRevision: activeDocRevision,
    });
    if (!res.ok) {
      setNotice(`Refused (${res.code}): ${res.reason}`);
      return;
    }
    setNotice(`Inserted ${res.instance.id} from ${candidate.docId} (rev ${res.sourceRevision.slice(0, 8)})`);
    onCommit(res.doc);
  };

  return (
    <div className="part-summary" data-profile-similarity-panel="true">
      <div className="card-title">
        <span>PROFILE SIMILARITY</span>
      </div>

      <div className="kv">
        Query Profile <b>{activeProfileId ?? 'none'} ({profiles.length} sketch)</b>
      </div>
      <div className="kv">
        Mode / Status <b>{mode} · {result.status}</b>
      </div>
      {result.queryProvenance.areaMM2 !== undefined && (
        <div className="kv">
          Query Exact <b>{`${result.queryProvenance.areaMM2.toFixed(1)} mm² · ${result.queryProvenance.perimeterMM?.toFixed(1)} mm · ${result.queryProvenance.holeCount} hole`}</b>
        </div>
      )}
      <div className="kv">
        Corpus Result <b>{`${result.matches.length} match · ${result.rejectedCandidates.length} separated · ${result.excludedEntries.length} excluded`}</b>
      </div>
      <div className="kv">
        Placed Copies <b>{(doc.instances ?? []).length}</b>
      </div>
      <div className="kv">
        Timings <b>{`coarse ${result.metrics.coarseMs.toFixed(1)} ms · verify ${result.metrics.verifyMs.toFixed(1)} ms`}</b>
      </div>

      {profiles.length > 1 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
          {profiles.map(p => (
            <button
              key={p.profileId}
              type="button"
              className={'ghost small' + ((activeProfileId === p.profileId) ? ' active' : '')}
              onClick={() => setSelectedProfileId(p.profileId)}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        <button
          type="button"
          className={'ghost small' + (mode === 'original-size' ? ' active' : '')}
          onClick={() => { setMode('original-size'); setNotice(null); }}
        >
          Original Size
        </button>
        <button
          type="button"
          className={'ghost small' + (mode === 'shape-only' ? ' active' : '')}
          onClick={() => { setMode('shape-only'); setNotice(null); }}
        >
          Shape Only
        </button>
        <button
          type="button"
          className={'ghost small' + (simulateStale ? ' active' : '')}
          onClick={() => setSimulateStale(v => !v)}
        >
          {simulateStale ? 'Stale Check: ON' : 'Test Stale Rev'}
        </button>
        <button
          type="button"
          className={'ghost small' + (threshold === 0.95 ? ' active' : '')}
          onClick={() => setThreshold(t => (t === 0.85 ? 0.95 : 0.85))}
        >
          {`Thr ${Math.round(threshold * 100)}%`}
        </button>
      </div>

      {result.staleEntries.length > 0 && (
        <div style={{ marginTop: 6, fontSize: 11, color: '#f59e0b' }} data-similarity-stale="true">
          Stale withheld ({result.staleEntries.length}): {result.staleEntries.map(s => `${s.docId} [${s.reason}]`).join(', ')}
        </div>
      )}

      <div style={{ marginTop: 6, fontSize: 11, fontWeight: 600 }}>Verified Matches ({result.matches.length})</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 3 }}>
        {result.matches.map(m => (
          <div
            key={m.key}
            style={{
              border: inspected?.key === m.key ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.12)',
              borderRadius: 4,
              padding: '4px 6px',
              fontSize: 11,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4 }}>
              <span><b>{m.name}</b></span>
              <span>{(m.score * 100).toFixed(1)}%</span>
            </div>
            <div style={{ opacity: 0.8 }}>
              {`${m.units} · ${m.origin} · ${m.license ?? 'unlicensed'} · scale ${m.diff.scaleFactor.toFixed(2)}x · H ${m.diff.outerHausdorffMM.toFixed(3)} mm`}
            </div>
            <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
              <button
                type="button"
                className={'ghost small' + (inspected?.key === m.key ? ' active' : '')}
                onClick={() => setInspectedKey(m.key)}
              >
                Inspect (Read-only)
              </button>
              <Button
                type="button"
                variant="outline" size="xs"
                onClick={() => handleInsertCopy(m)}
              >
                Insert Copy
              </Button>
            </div>
          </div>
        ))}
      </div>

      {inspected && (
        <div style={{ marginTop: 6, padding: '4px 6px', borderRadius: 4, background: 'rgba(255,255,255,0.04)', fontSize: 11 }}>
          <div><b>Inspect: {inspected.name}</b></div>
          <div>{`Rev ${inspected.sourceRevision.slice(0, 10)} · Area Δ ${inspected.diff.areaDeltaMM2.toFixed(1)} mm² · Rot ${inspected.alignment.rotationDeg.toFixed(1)}°`}</div>
          <div>{`Holes Δ ${inspected.diff.holeCountDelta} · Hole Center Δ ${inspected.diff.maxHoleCentroidDeltaMM.toFixed(2)} mm`}</div>
        </div>
      )}

      <div style={{ marginTop: 6, fontSize: 11, fontWeight: 600 }}>Separated Non-Matches ({result.rejectedCandidates.length})</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 2, fontSize: 10.5, opacity: 0.85 }}>
        {result.rejectedCandidates.map(r => (
          <div key={r.key} style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
            <span>{r.rejectionReasons.join(', ')}</span>
          </div>
        ))}
      </div>

      {result.excludedEntries.length > 0 && (
        <div style={{ marginTop: 6, fontSize: 10.5, opacity: 0.78 }} data-similarity-excluded="true">
          <b>Excluded ({result.excludedEntries.length}):</b>{' '}
          {result.excludedEntries.map(e => `${e.docId} (${e.code})`).join(', ')}
        </div>
      )}

      {notice && (
        <div style={{ marginTop: 6, fontSize: 11, color: '#38bdf8' }} data-similarity-notice="true">
          {notice}
        </div>
      )}

      <div style={{ marginTop: 6, fontSize: 10, opacity: 0.65 }}>
        {PROFILE_SIMILARITY_MANUFACTURING_NOTICE}
      </div>
    </div>
  );
}
