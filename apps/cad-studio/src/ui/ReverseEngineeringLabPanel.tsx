import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  REVERSE_SCAN_PRESETS,
  buildReverseEngineeringStudioDoc,
  evaluateReverseScanPresetLive,
  runReverseEngineeringStressSuite,
  type ReverseEngineeringStressReport,
  type ReverseScanPreset,
} from '@barocss/cad-model/app';
import { Button } from '@/components/ui/button';

export interface ReverseEngineeringLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function ReverseEngineeringLabPanel({ onCommit }: ReverseEngineeringLabPanelProps) {
  const [preset, setPreset] = useState<ReverseScanPreset>(REVERSE_SCAN_PRESETS[0]);
  const [audit, setAudit] = useState<ReverseEngineeringStressReport | null>(null);

  const live = useMemo(() => evaluateReverseScanPresetLive(preset), [preset]);
  const svgUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.heatmapSvg)}`,
    [live.heatmapSvg],
  );
  const r = live.reconstruction;

  const selectPreset = (next: ReverseScanPreset) => {
    setPreset(next);
    onCommit(buildReverseEngineeringStudioDoc(next), true);
  };

  const runSuite = () => {
    const res = runReverseEngineeringStressSuite();
    setAudit(res);
    onCommit(buildReverseEngineeringStudioDoc(preset), true);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="block-title" style={{ marginBottom: 0 }}>
        REVERSE ENGINEERING · SCAN TO B-REP
      </div>

      <div className="kv">
        <span className="k">Scan Cloud</span>
        <span className="v">
          {(r.pointCount / 1e6).toFixed(2)}M pts · {r.elapsedMs} ms · {r.outlierCount.toLocaleString()} outliers filtered
        </span>
      </div>
      <div className="kv">
        <span className="k">Fitted B-Rep</span>
        <span className="v">
          {r.brepCheck.valid ? 'VALID' : 'INVALID'} · R{r.outerCylinder.radiusMM.toFixed(2)} / Bore R{r.innerBoreCylinder.radiusMM.toFixed(2)} · {r.boltHoles.length} bolts
        </span>
      </div>
      <div className="kv">
        <span className="k">Deviation</span>
        <span className="v">
          RMS {r.rmsDeviationMM.toFixed(4)} mm · {(r.inToleranceRatio * 100).toFixed(1)}% in ±{r.toleranceMM} mm
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {REVERSE_SCAN_PRESETS.map(p => (
          <Button
            key={p.id}
            type="button"
            size="xs"
            variant={preset.id === p.id ? 'secondary' : 'outline'}
            onClick={() => selectPreset(p)}
          >
            {p.label}
          </Button>
        ))}
        <Button type="button" size="xs" variant="default" onClick={runSuite}>
          Run 1M-Point Scan-to-B-Rep Suite
        </Button>
      </div>

      <div
        style={{
          border: '1px solid var(--border-subtle, rgba(255,255,255,0.12))',
          borderRadius: 6,
          overflow: 'hidden',
          background: '#0f172a',
        }}
      >
        <img
          src={svgUri}
          alt={`Scan-to-CAD deviation heatmap for ${preset.label}`}
          style={{ width: '100%', display: 'block' }}
        />
      </div>

      {audit && (
        <div className="kv">
          <span className="k">Scan Audit</span>
          <span className="v">
            {audit.qualified ? 'QUALIFIED' : 'FAILED'} · {audit.summary}
          </span>
        </div>
      )}
    </div>
  );
}
