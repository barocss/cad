import { useMemo, useState } from 'react';
import {
  SHEET_ENCLOSURE_PRESETS,
  buildSheetEnclosureStudioDoc,
  evaluateSheetEnclosureLive,
  runSheetMetalNestingStressSuite,
  type SheetEnclosurePreset,
  type SheetMetalNestingStressReport,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface SheetMetalNestingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function SheetMetalNestingLabPanel({ onCommit }: SheetMetalNestingLabPanelProps) {
  const [preset, setPreset] = useState<SheetEnclosurePreset>(SHEET_ENCLOSURE_PRESETS[0]);
  const [report, setReport] = useState<SheetMetalNestingStressReport | null>(null);

  const live = useMemo(() => evaluateSheetEnclosureLive(preset), [preset]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.nestSvg)}`,
    [live.nestSvg],
  );

  const loadPreset = (next: SheetEnclosurePreset) => {
    setPreset(next);
    onCommit(buildSheetEnclosureStudioDoc(next), true);
  };

  const runSuite = () => {
    onCommit(buildSheetEnclosureStudioDoc(preset), true);
    setReport(runSheetMetalNestingStressSuite());
  };

  return (
    <div className="block" data-sheet-nesting-lab-panel="true">
      <div className="block-title">SHEET METAL RELIEF &amp; 2D NESTING</div>
      <div className="kv">
        <span>Alloy &amp; K-Factor</span>
        <span className="mono">
          {live.preset.material} · t={live.preset.thicknessMM} R={live.preset.bendRadiusMM} · K={live.kLookup.kFactor.toFixed(3)}
        </span>
      </div>
      <div className="kv">
        <span>Flat Pattern</span>
        <span className="mono">
          {live.flatWidthMM.toFixed(1)}×{live.flatHeightMM.toFixed(1)} mm · {live.bendCount} bends · err {live.maxBendDimErrorMM.toFixed(4)} mm
        </span>
      </div>
      <div className="kv">
        <span>Vent &amp; Reliefs</span>
        <span className="mono">
          {live.perforationHoleCount} hex vents · {live.preset.reliefStyle} ({live.reliefCutLengthMM} mm)
        </span>
      </div>
      <div className="kv">
        <span>Press Brake</span>
        <span className="mono">
          {live.recommendedSequence.recommendedOrder.join('→')} · clear +{live.recommendedSequence.minClearanceMM} mm
        </span>
      </div>
      <div className="kv">
        <span>Laser Sheet</span>
        <span className="mono">
          2440×1220 · {live.nestUtilizationPct}% util · {live.nestResult.totalPlaced} parts · {(live.nestDxfBytes / 1024).toFixed(1)} KB DXF
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {SHEET_ENCLOSURE_PRESETS.map(p => (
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
          Run Sheet &amp; Nesting Suite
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
          alt={`2440x1220 mm laser nesting sheet ${live.nestUtilizationPct}% utilization`}
          style={{ width: '100%', height: 'auto', display: 'block' }}
        />
      </div>

      {report && (
        <div className="kv" style={{ marginTop: 8 }} data-sheet-nesting-lab-report="true">
          <span>Sheet Audit</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
    </div>
  );
}
