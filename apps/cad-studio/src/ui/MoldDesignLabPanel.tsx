import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  MOLD_DESIGN_PRESETS,
  buildMoldToolingStudioDoc,
  evaluateMoldDesignLive,
  runMoldDesignStressSuite,
  type MoldDesignPreset,
  type MoldDesignStressReport,
} from '@barocss/cad-model/app';
import { Button } from '@/components/ui/button';

export interface MoldDesignLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function MoldDesignLabPanel({ onCommit }: MoldDesignLabPanelProps) {
  const [preset, setPreset] = useState<MoldDesignPreset>(MOLD_DESIGN_PRESETS[0]);
  const [audit, setAudit] = useState<MoldDesignStressReport | null>(null);

  const live = useMemo(() => evaluateMoldDesignLive(preset), [preset]);
  const svgUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.crossSectionSvg)}`,
    [live.crossSectionSvg],
  );
  const a = live.assembly;

  const selectPreset = (next: MoldDesignPreset) => {
    setPreset(next);
    onCommit(buildMoldToolingStudioDoc(next), true);
  };

  const runSuite = () => {
    const res = runMoldDesignStressSuite();
    setAudit(res);
    onCommit(buildMoldToolingStudioDoc(preset), true);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="block-title" style={{ marginBottom: 0 }}>
        MOLD &amp; DIE · CORE / CAVITY / SLIDER
      </div>

      <div className="kv">
        <span className="k">Tooling Split</span>
        <span className="v">
          {a.allWatertight ? '4/4 Watertight' : 'CHECK'} · Gap {a.partingGapMM.toFixed(4)} mm · Slider +{a.sliderStrokeMM} mm
        </span>
      </div>
      <div className="kv">
        <span className="k">Shrink / Gate</span>
        <span className="v">
          {a.resin.id.toUpperCase()} +{(a.shrinkageApplied * 100).toFixed(1)}% · Shut-off Ø{a.shutOffHoleDiameterMM} · Gate {a.gateWidthMM} mm
        </span>
      </div>
      <div className="kv">
        <span className="k">Cooling</span>
        <span className="v">
          Re {Math.round(a.cooling.reynoldsNumber)} ({a.cooling.isTurbulentFlow ? 'Turbulent' : 'Laminar'}) · {a.cooling.estimatedCoolingTimeSec.toFixed(1)}s · {a.conformalLoops.length} conformal loops
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {MOLD_DESIGN_PRESETS.map(p => (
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
          Run Mold Split &amp; Cooling Suite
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
          alt={`Mold core/cavity/slider X-Z cross section for ${preset.label}`}
          style={{ width: '100%', display: 'block' }}
        />
      </div>

      {audit && (
        <div className="kv">
          <span className="k">Mold Audit</span>
          <span className="v">
            {audit.qualified ? 'QUALIFIED' : 'FAILED'} · {audit.summary}
          </span>
        </div>
      )}
    </div>
  );
}
