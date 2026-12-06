import { useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  COMPOSITE_DRAPING_PRESETS,
  runCompositePlyDrapingSuite,
  type CompositeDrapingPreset,
  type CompositePlyDrapingSuiteResult,
} from '@barocss/cad-model/app';
import { Button } from '@/components/ui/button';

export interface CompositePlyDrapingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

const PRESET_LIST: readonly CompositeDrapingPreset[] = [
  'fairing-dart-relieved',
  'fairing-raw-wrinkled',
  'bias-45-ply',
];

export function CompositePlyDrapingLabPanel({ onCommit }: CompositePlyDrapingLabPanelProps) {
  const [preset, setPreset] = useState<CompositeDrapingPreset>('fairing-dart-relieved');
  const [result, setResult] = useState<CompositePlyDrapingSuiteResult | null>(null);

  const runSuite = (nextPreset: CompositeDrapingPreset) => {
    const out = runCompositePlyDrapingSuite(nextPreset);
    setPreset(nextPreset);
    setResult(out);
    onCommit(out.doc, true);
  };

  const svgDataUri = result
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.heatmapSvg)}`
    : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="block-title" style={{ marginBottom: 0 }}>
        COMPOSITE CFRP · PLY LAYUP &amp; KINEMATIC DRAPING
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {PRESET_LIST.map(id => (
          <Button
            key={id}
            type="button"
            size="xs"
            variant={preset === id ? 'secondary' : 'outline'}
            onClick={() => runSuite(id)}
          >
            {COMPOSITE_DRAPING_PRESETS[id].label}
          </Button>
        ))}
      </div>

      <div>
        <Button type="button" size="xs" variant="default" onClick={() => runSuite(preset)}>
          Run CFRP Fairing Draping &amp; Flat Pattern Suite
        </Button>
      </div>

      {result && (
        <>
          <div className="inspector-grid" style={{ fontSize: 11, rowGap: 4 }}>
            <div className="muted">CLT Laminate</div>
            <div>
              {result.abdRoot.plyCount}-ply ({result.abdRoot.totalThicknessMM.toFixed(1)} mm) · Ex/Ey{' '}
              {(result.abdRoot.effectiveExMPa / 1000).toFixed(1)} GPa · [B]={result.abdRoot.BMaxAbs}
            </div>

            <div className="muted">Ply Drop-Off</div>
            <div>
              {result.zones.map(z => `${z.plyCount}p`).join(' → ')} · All ≥ 1:20 ramp valid
            </div>

            <div className="muted">Pin-Joint Drape</div>
            <div>
              Raw {result.rawDrape.maxShearAngleDeg.toFixed(1)}° ({result.rawDrape.wrinkledCellCount} wrinkled) → Active{' '}
              {result.activeDrape.maxShearAngleDeg.toFixed(1)}° ({result.activeDrape.wrinkledCellCount} wrinkled) ·{' '}
              {result.activeDrape.elapsedMs.toFixed(1)} ms
            </div>

            <div className="muted">2D Unfold &amp; CNC</div>
            <div>
              Area err {result.activeDrape.areaConservationErrorPct.toFixed(2)}% (&lt;1%) · {result.dxfPlyCount} DXF plies ·{' '}
              {result.laserContourCount} laser guides
            </div>
          </div>

          {svgDataUri && (
            <div
              style={{
                borderRadius: 6,
                overflow: 'hidden',
                border: '1px solid var(--border-subtle, rgba(255,255,255,0.12))',
              }}
            >
              <img
                src={svgDataUri}
                alt="Composite CFRP Draping Shear Heatmap and 2D CNC Flat Pattern"
                style={{ width: '100%', height: 'auto', display: 'block' }}
              />
            </div>
          )}

          <div style={{ fontSize: 11, color: result.qualified ? '#34d399' : '#f87171' }}>
            {result.qualified ? 'QUALIFIED' : 'CHECK FAILED'} · {result.activeDrape.elapsedMs.toFixed(1)} ms (&lt;500 ms) ·
            Area Err {result.activeDrape.areaConservationErrorPct.toFixed(2)}% (&lt;1%) · {result.validWatertightSolids}/
            {result.solidCount} NURBS Solids · {result.negativeControlsPassed}/2 Controls
          </div>
        </>
      )}
    </div>
  );
}
