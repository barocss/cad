import { useMemo, useState } from 'react';
import {
  buildVisualReviewFixtureDoc,
  inspectNativeVisualReviewOracle,
  type VisualReviewCorpusCaseId,
} from '@barocss/cad-model/app';
import {
  MLX_VLM_PINNED_PROFILE,
  runLocalVlmVisualReviewSuite,
  type LocalVlmBackendReport,
} from '@barocss/cad-model/chat';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface LocalVisualReviewPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

const CORPUS_BUTTONS: readonly { id: VisualReviewCorpusCaseId; label: string }[] = [
  { id: 'nominal-bracket', label: 'Nominal 5-Hole' },
  { id: 'missing-hole-defect', label: 'Missing Hole' },
  { id: 'shifted-placement-defect', label: 'Shifted Bore' },
  { id: 'occluded-blind-depth', label: 'Occluded Blind Depth' },
];

export function LocalVisualReviewPanel({ doc, onCommit }: LocalVisualReviewPanelProps) {
  const [activeCase, setActiveCase] = useState<VisualReviewCorpusCaseId>('nominal-bracket');
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<LocalVlmBackendReport | null>(null);

  const liveOracle = useMemo(() => inspectNativeVisualReviewOracle(doc, activeCase), [doc, activeCase]);

  const loadCase = (caseId: VisualReviewCorpusCaseId) => {
    setActiveCase(caseId);
    onCommit(buildVisualReviewFixtureDoc(caseId), true);
  };

  const runSuite = async () => {
    setBusy(true);
    try {
      const res = await runLocalVlmVisualReviewSuite();
      setReport(res);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="block" data-local-vlm-panel="true">
      <div className="block-title">LOCAL VISUAL REVIEW BACKEND</div>
      <div className="kv">
        <span>Backend Policy</span>
        <span className="mono">Qwen2.5-VL-7B-4bit · 127.0.0.1 · read-only</span>
      </div>
      <div className="kv">
        <span>Isolation</span>
        <span className="mono">
          trust_remote_code={String(MLX_VLM_PINNED_PROFILE.trustRemoteCode)} · fallback=off · 0 tools
        </span>
      </div>
      <div className="kv">
        <span>Native Oracle</span>
        <span className="mono">
          {liveOracle.nativeStatus.toUpperCase()} · {liveOracle.cylindricalHoleCount} bores · {liveOracle.volumeMM3.toFixed(0)} mm³
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        {CORPUS_BUTTONS.map(btn => (
          <Button
            key={btn.id}
            type="button"
            size="xs"
            variant={activeCase === btn.id ? 'secondary' : 'outline'}
            disabled={busy}
            onClick={() => loadCase(btn.id)}
          >
            {btn.label}
          </Button>
        ))}
        <Button type="button" size="xs" variant="default" disabled={busy} onClick={() => void runSuite()}>
          Run Local Visual Review Suite
        </Button>
      </div>

      {report && (
        <div style={{ marginTop: 8 }} data-local-vlm-report="true">
          <div className="kv">
            <span>Evaluation</span>
            <span className="mono">
              {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
            </span>
          </div>
          <div className="kv">
            <span>Decision</span>
            <span className="mono">{report.decision} (MLX runtime: {report.runtimeProbeStatus})</span>
          </div>
        </div>
      )}
    </div>
  );
}
