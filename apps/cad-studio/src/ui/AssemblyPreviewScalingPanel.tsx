import { useMemo, useState } from 'react';
import {
  buildAssemblyPreviewScalingDoc,
  inspectAssemblyPreviewState,
  runAssemblyPreviewScalingAudit,
  type AssemblyPreviewScalingAuditReport,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';
import { buildLargeMeshAssemblyDoc } from '../viewport/meshAssembly';

export interface AssemblyPreviewScalingPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function AssemblyPreviewScalingPanel({ doc, onCommit }: AssemblyPreviewScalingPanelProps) {
  const [busy, setBusy] = useState(false);
  const [audit, setAudit] = useState<AssemblyPreviewScalingAuditReport | null>(null);

  const live = useMemo(() => inspectAssemblyPreviewState(doc), [doc]);

  const loadAssembly = (count: number, includeRear: boolean) => {
    onCommit(buildAssemblyPreviewScalingDoc(count, includeRear), true);
  };

  const runAudit = async () => {
    setBusy(true);
    try {
      const report = await runAssemblyPreviewScalingAudit();
      setAudit(report);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="block" data-preview-scaling-panel="true">
      <div className="block-title">PREVIEW &amp; LOD SCALING</div>
      <div className="kv"><span>Occurrences</span><span className="mono">{live.instanceCount} placed ({live.bracketCount} brackets{live.hasRearPlate ? ' + rear plate' : ''})</span></div>
      <div className="kv"><span>LOD vs Native</span><span className="mono">max drift {live.maxDriftMm.toFixed(4)} mm · {live.totalFaces} faces</span></div>
      <div className="kv"><span>Preview Eval</span><span className="mono">{live.elapsedMs} ms</span></div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        <Button type="button" size="xs" variant="default" disabled={busy} onClick={() => loadAssembly(120, true)}>
          120 Brackets + Rear Plate
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => loadAssembly(48, true)}>
          48 Brackets
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => loadAssembly(12, true)}>
          12 Brackets
        </Button>
        <Button
          type="button"
          size="xs"
          variant="secondary"
          disabled={busy}
          data-load-gpu-assembly="1200"
          onClick={() => onCommit(buildLargeMeshAssemblyDoc(1200), true)}
        >
          1,200-Part Cell (GPU)
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busy}
          data-load-gpu-assembly="5000"
          onClick={() => onCommit(buildLargeMeshAssemblyDoc(5000), true)}
        >
          5,000-Part Rack (GPU)
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void runAudit()}>
          Run Scaling &amp; Pick Audit
        </Button>
      </div>

      {audit && (
        <div className="kv" style={{ marginTop: 6 }} data-preview-scaling-audit="true">
          <span>Audit</span>
          <span className="mono">
            {audit.qualified ? 'QUALIFIED' : 'FAILED'} · {audit.summary}
          </span>
        </div>
      )}
    </div>
  );
}
