import { useMemo, useState } from 'react';
import {
  DIRECT_MODELING_STAGES,
  buildDirectModelingStudioDoc,
  getDirectModelingStageSummary,
  runDirectModelingStressSuite,
  type DirectModelingStageId,
  type DirectModelingStressReport,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface DirectModelingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function DirectModelingLabPanel({ onCommit }: DirectModelingLabPanelProps) {
  const [stageId, setStageId] = useState<DirectModelingStageId>('top-g1-g2-reblend');
  const [report, setReport] = useState<DirectModelingStressReport | null>(null);

  const stage = useMemo(() => getDirectModelingStageSummary(stageId), [stageId]);

  const loadStage = (nextId: DirectModelingStageId) => {
    setStageId(nextId);
    onCommit(buildDirectModelingStudioDoc(nextId), true);
  };

  const runSuite = () => {
    onCommit(buildDirectModelingStudioDoc(stageId), true);
    setReport(runDirectModelingStressSuite());
  };

  return (
    <div className="block" data-direct-modeling-lab-panel="true">
      <div className="block-title">DIRECT MODELING &amp; AUTO-REBLEND</div>
      <div className="kv">
        <span>Active Stage</span>
        <span className="mono">
          {stage.label} · {stage.valid ? 'VALID B-Rep' : 'INVALID'}
        </span>
      </div>
      <div className="kv">
        <span>Solid Topology</span>
        <span className="mono">
          {stage.faceCount} faces · {stage.volumeMM3.toLocaleString()} mm³ (Δ{stage.volumeDeltaFromImportedMM3 >= 0 ? '+' : ''}{stage.volumeDeltaFromImportedMM3} mm³)
        </span>
      </div>
      <div className="kv">
        <span>AAG Features</span>
        <span className="mono">
          {stage.g1FilletCount} G1 + {stage.g2FilletCount} G2 fillets · {stage.recognition.counts.pockets} pocket · {stage.recognition.counts.throughHoles} bores
        </span>
      </div>
      {stage.restoredContinuities.length > 0 && (
        <div className="kv">
          <span>Auto-Reblend</span>
          <span className="mono">{stage.restoredContinuities.join(' + ')} restored</span>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {DIRECT_MODELING_STAGES.map(s => (
          <Button
            key={s.id}
            type="button"
            size="xs"
            variant={stageId === s.id ? 'secondary' : 'outline'}
            onClick={() => loadStage(s.id)}
          >
            {s.label}
          </Button>
        ))}
        <Button type="button" size="xs" variant="default" onClick={runSuite}>
          Run Direct Modeling Suite
        </Button>
      </div>

      {report && (
        <div className="kv" style={{ marginTop: 8 }} data-direct-modeling-lab-report="true">
          <span>Healing Audit</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
    </div>
  );
}
