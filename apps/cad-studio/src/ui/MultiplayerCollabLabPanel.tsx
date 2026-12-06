import { useMemo, useState } from 'react';
import {
  COLLAB_REVISION_VIEWS,
  buildCollabStudioDoc,
  getCollabRevisionSummary,
  runMultiplayerCollabStressSuite,
  type CollabRevisionViewId,
  type MultiplayerCollabStressReport,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface MultiplayerCollabLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function MultiplayerCollabLabPanel({ onCommit }: MultiplayerCollabLabPanelProps) {
  const [viewId, setViewId] = useState<CollabRevisionViewId>('rev-c-merged-3peer');
  const [report, setReport] = useState<MultiplayerCollabStressReport | null>(null);

  const live = useMemo(() => getCollabRevisionSummary(viewId), [viewId]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.diffSvg)}`,
    [live.diffSvg],
  );

  const loadView = (nextId: CollabRevisionViewId) => {
    setViewId(nextId);
    onCommit(buildCollabStudioDoc(nextId), true);
  };

  const runSuite = () => {
    onCommit(buildCollabStudioDoc(viewId), true);
    setReport(runMultiplayerCollabStressSuite());
  };

  return (
    <div className="block" data-collab-diff-lab-panel="true">
      <div className="block-title">MULTIPLAYER CRDT &amp; 3D DIFF</div>
      <div className="kv">
        <span>CRDT Sync</span>
        <span className="mono">
          {live.peerCount} peers · {live.peerHashesMatch ? '100% CONVERGED' : 'DIVERGED'} · {live.brepHash.slice(0, 8)}
        </span>
      </div>
      <div className="kv">
        <span>3D Face Diff</span>
        <span className="mono">
          +{live.diffFromBase.addedFaceIds.length} add · ~{live.diffFromBase.modifiedFaceIds.length} mod · -{live.diffFromBase.removedFaceIds.length} rem
        </span>
      </div>
      <div className="kv">
        <span>Volume Delta</span>
        <span className="mono">
          Δ{live.diffFromBase.volumeDeltaMM3 >= 0 ? '+' : ''}{live.diffFromBase.volumeDeltaMM3} mm³ (+{live.diffFromBase.addedVolumeMM3} / -{live.diffFromBase.removedVolumeMM3})
        </span>
      </div>
      <div className="kv">
        <span>TNP v3 Pins</span>
        <span className="mono">
          {live.reboundPins.filter(p => p.attached).length}/{live.reboundPins.length} attached ({live.pinRetentionPct}%)
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {COLLAB_REVISION_VIEWS.map(v => (
          <Button
            key={v.id}
            type="button"
            size="xs"
            variant={viewId === v.id ? 'secondary' : 'outline'}
            onClick={() => loadView(v.id)}
          >
            {v.label}
          </Button>
        ))}
        <Button type="button" size="xs" variant="default" onClick={runSuite}>
          Run CRDT Collab &amp; Diff Suite
        </Button>
      </div>

      <div
        style={{
          marginTop: 8,
          background: '#0f172a',
          borderRadius: 4,
          padding: 4,
          border: '1px solid rgba(255,255,255,0.16)',
        }}
      >
        <img
          src={svgDataUri}
          alt={`3D B-Rep revision diff and TNP v3 review pins for ${live.view.label}`}
          style={{ width: '100%', height: 'auto', display: 'block' }}
        />
      </div>

      {report && (
        <div className="kv" style={{ marginTop: 8 }} data-collab-diff-lab-report="true">
          <span>Collab Audit</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
    </div>
  );
}
