import { useMemo, useState } from 'react';
import {
  ADDITIVE_LATTICE_PRESETS,
  buildAdditiveBracketStudioDoc,
  evaluateAdditiveTpmsLive,
  runAdditiveTpmsStressSuite,
  type AdditiveLatticePreset,
  type AdditiveTpmsStressReport,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface AdditiveTpmsSimpLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function AdditiveTpmsSimpLabPanel({ onCommit }: AdditiveTpmsSimpLabPanelProps) {
  const [preset, setPreset] = useState<AdditiveLatticePreset>(ADDITIVE_LATTICE_PRESETS[0]);
  const [report, setReport] = useState<AdditiveTpmsStressReport | null>(null);

  const live = useMemo(() => evaluateAdditiveTpmsLive(preset), [preset]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.simp.svg)}`,
    [live.simp.svg],
  );

  const loadPreset = (next: AdditiveLatticePreset) => {
    setPreset(next);
    onCommit(buildAdditiveBracketStudioDoc(next), true);
  };

  const runSuite = () => {
    onCommit(buildAdditiveBracketStudioDoc(preset), true);
    setReport(runAdditiveTpmsStressSuite());
  };

  return (
    <div className="block" data-additive-tpms-lab-panel="true">
      <div className="block-title">ADDITIVE TPMS, SIMP &amp; 3MF</div>
      <div className="kv">
        <span>SIMP Topo Opt</span>
        <span className="mono">
          Mass −{live.simp.massReductionPct}% · C {live.simp.initialCompliance.toFixed(1)}→{live.simp.finalCompliance.toFixed(1)} (−{live.simp.stiffnessPerMassGainPct}%)
        </span>
      </div>
      <div className="kv">
        <span>TPMS Lattice</span>
        <span className="mono">
          {live.preset.tpmsKind} · {live.latticeTriangleCount.toLocaleString()} tris · ρ={live.latticeVolumeFraction}
        </span>
      </div>
      <div className="kv">
        <span>AM DFM &amp; 3MF</span>
        <span className="mono">
          {live.dfm.watertight ? 'WATERTIGHT (0 non-man)' : 'OPEN'} · {live.dfm.treeSupports.length} supports · {(live.threeMfBytes / 1024).toFixed(0)} KB 3MF
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {ADDITIVE_LATTICE_PRESETS.map(p => (
          <Button
            key={p.id}
            type="button"
            size="xs"
            variant={preset.id === p.id ? 'secondary' : 'outline'}
            onClick={() => loadPreset(p)}
          >
            {p.label}
          </Button>
        ))}
        <Button type="button" size="xs" variant="default" onClick={runSuite}>
          Run Additive TPMS &amp; SIMP Suite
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
          alt={`SIMP topology optimization density map for ${preset.label}`}
          style={{ width: '100%', height: 'auto', display: 'block' }}
        />
      </div>

      {report && (
        <div className="kv" style={{ marginTop: 8 }} data-additive-tpms-lab-report="true">
          <span>Additive Audit</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
    </div>
  );
}
