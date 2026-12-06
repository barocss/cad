import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  PIPING_SKID_PRESETS,
  buildPipingSkidStudioDoc,
  evaluatePipingSkidLive,
  runPipingHvacStressSuite,
  type PipingSkidPreset,
  type PipingSkidStressReport,
} from '@barocss/cad-model/app';
import { Button } from '@/components/ui/button';

export interface PipingHvacLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function PipingHvacLabPanel({ onCommit }: PipingHvacLabPanelProps) {
  const [preset, setPreset] = useState<PipingSkidPreset>(PIPING_SKID_PRESETS[0]);
  const [audit, setAudit] = useState<PipingSkidStressReport | null>(null);

  const live = useMemo(() => evaluatePipingSkidLive(preset), [preset]);
  const svgUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.isoSvg)}`,
    [live.isoSvg],
  );
  const n = live.network;
  const totalFittings = n.fittingBom.reduce((s, f) => s + f.count, 0);

  const selectPreset = (next: PipingSkidPreset) => {
    setPreset(next);
    onCommit(buildPipingSkidStudioDoc(next), true);
  };

  const runSuite = () => {
    const res = runPipingHvacStressSuite();
    setAudit(res);
    onCommit(buildPipingSkidStudioDoc(preset), true);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="block-title" style={{ marginBottom: 0 }}>
        3D PIPING &amp; HVAC · ISO SPOOL ROUTING
      </div>

      <div className="kv">
        <span className="k">Skid Network</span>
        <span className="v">
          {n.branchCount} branches · {totalFittings} fittings ({n.fittingAlignmentPct}% aligned) · {n.collisionCount} clashes
        </span>
      </div>
      <div className="kv">
        <span className="k">Spool BOM</span>
        <span className="v">
          {(n.totalPipeLengthMM / 1000).toFixed(2)} m · {n.totalMassKg} kg · Cut err {n.maxCutLengthErrorMM} mm
        </span>
      </div>
      <div className="kv">
        <span className="k">Hydraulics / CoG</span>
        <span className="v">
          Max ΔP {n.maxPressureDropPa} Pa · CoG ({n.centerOfGravityMM.join(', ')}) mm
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {PIPING_SKID_PRESETS.map(p => (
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
          Run 22-Branch Skid &amp; ISO Suite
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
          alt={`30-degree Isometric piping drawing for ${preset.label}`}
          style={{ width: '100%', display: 'block' }}
        />
      </div>

      {audit && (
        <div className="kv">
          <span className="k">Piping Audit</span>
          <span className="v">
            {audit.qualified ? 'QUALIFIED' : 'FAILED'} · {audit.summary}
          </span>
        </div>
      )}
    </div>
  );
}
