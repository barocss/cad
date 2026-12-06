import { useMemo, useState } from 'react';
import type { DfmMaterialId, ManufacturingProcessKind, VolumePriceCurvePoint } from '@barocss/cad';
import type { BodyResult } from '@barocss/cad-model/engine';
import {
  evaluateStudioDfmCost,
  type StudioToleranceTier,
} from '../viewport/manufactureLiveEngine';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { CONTROL, FIELD } from './panelStyles';

export interface ManufactureCostDfmPanelProps {
  bodies: readonly BodyResult[];
}

const MATERIALS: readonly { id: DfmMaterialId; label: string }[] = [
  { id: 'aluminum-6061', label: 'Aluminum 6061-T6' },
  { id: 'steel-1018', label: 'Mild Steel 1018' },
  { id: 'stainless-304', label: 'Stainless Steel 304' },
  { id: 'titanium-ti6al4v', label: 'Titanium Ti-6Al-4V' },
  { id: 'abs', label: 'ABS Thermoplastic' },
  { id: 'nylon-pa12', label: 'Nylon PA12' },
];

const QUANTITIES = [1, 10, 50, 250, 1000, 5000] as const;

const PROCESS_LABELS: Record<ManufacturingProcessKind, string> = {
  'cnc-milling': 'CNC Milling',
  'sheet-metal': 'Sheet Metal',
  'injection-molding': 'Injection Mold',
  'additive-fdm': '3D Print FDM',
  'additive-sla': '3D Print SLA',
  'additive-sls': '3D Print SLS',
  'additive-dmls': 'Metal DMLS',
};

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ManufactureCostDfmPanel({ bodies }: ManufactureCostDfmPanelProps) {
  const [material, setMaterial] = useState<DfmMaterialId>('aluminum-6061');
  const [quantity, setQuantity] = useState<number>(50);
  const [toleranceTier, setToleranceTier] = useState<StudioToleranceTier>('precision');

  const report = useMemo(
    () => evaluateStudioDfmCost(bodies, { material, quantity, toleranceTier }),
    [bodies, material, quantity, toleranceTier],
  );

  if (!report) {
    return (
      <div className="mfg-section" role="tabpanel" aria-label="Cost & DFM" data-mfg-cost-panel="true">
        <div className="empty">Model at least one solid body to run real-time DFM-to-Cost estimation.</div>
      </div>
    );
  }

  const best = report.comparison.estimates[0];
  const allCurveVals = report.volumeCurve.flatMap(pt => [pt.cncUnitUSD, pt.injectionUnitUSD, pt.additiveUnitUSD]).filter(v => v > 0);
  const logYMin = Math.log10(Math.max(1, Math.min(...allCurveVals) * 0.8));
  const logYMax = Math.log10(Math.max(10, Math.max(...allCurveVals) * 1.15));
  const logYSpan = Math.max(0.5, logYMax - logYMin);
  const logMin = Math.log10(1);
  const logMax = Math.log10(5000);
  const curvePolyline = (pick: (pt: VolumePriceCurvePoint) => number) =>
    report.volumeCurve
      .map(pt => {
        const tx = (Math.log10(Math.max(1, pt.quantity)) - logMin) / (logMax - logMin);
        const ty = (Math.log10(Math.max(1, pick(pt))) - logYMin) / logYSpan;
        const x = 16 + tx * 268;
        const y = 74 - Math.max(0, Math.min(1, ty)) * 54;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  const exportQuote = () => {
    const payload = {
      material,
      quantity,
      toleranceTier,
      boundingBoxMM: report.boundingBoxMM,
      volumeCM3: report.volumeCM3,
      recommendedProcess: report.comparison.recommendedProcess,
      estimates: report.comparison.estimates,
      whatIfSavings: report.whatIfSavings,
    };
    downloadTextFile('barocss-dfm-quote.json', JSON.stringify(payload, null, 2), 'application/json');
  };

  return (
    <div className="mfg-section" role="tabpanel" aria-label="Cost & DFM" data-mfg-cost-panel="true">
      <div className="block">
        <div className="block-title">LIVE PART GEOMETRY &amp; QUOTE INPUTS</div>
        <div className="kv">
          <span>Envelope</span>
          <span className="mono">
            {report.boundingBoxMM[0]} × {report.boundingBoxMM[1]} × {report.boundingBoxMM[2]} mm
          </span>
        </div>
        <div className="kv">
          <span>Solid Metrics</span>
          <span className="mono">
            {report.volumeCM3} cm³ · {report.faceCount} faces · {report.boreCount} bores
          </span>
        </div>
        <label className={FIELD} style={{ marginTop: 4 }}>
          <span>Material</span>
          <NativeSelect
            className={CONTROL}
            aria-label="DFM cost material"
            value={material}
            onChange={e => setMaterial(e.target.value as DfmMaterialId)}
          >
            {MATERIALS.map(m => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </NativeSelect>
        </label>
        <label className={FIELD}>
          <span>Tolerance</span>
          <NativeSelect
            className={CONTROL}
            aria-label="DFM tolerance tier"
            value={toleranceTier}
            onChange={e => setToleranceTier(e.target.value as StudioToleranceTier)}
          >
            <option value="standard">Standard (±0.10 mm)</option>
            <option value="precision">Precision (±0.025 mm)</option>
            <option value="tight">Tight (±0.010 mm)</option>
          </NativeSelect>
        </label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
          {QUANTITIES.map(q => (
            <Button
              key={q}
              type="button"
              size="xs"
              variant={quantity === q ? 'secondary' : 'outline'}
              data-mfg-cost-qty={q}
              onClick={() => setQuantity(q)}
            >
              {q >= 1000 ? `${q / 1000}k` : String(q)} u
            </Button>
          ))}
        </div>
      </div>

      {best && (
        <div
          className="block"
          style={{
            marginTop: 8,
            padding: 8,
            borderRadius: 6,
            background: 'rgba(34,197,94,0.08)',
            border: '1px solid rgba(34,197,94,0.28)',
          }}
          data-mfg-cost-best="true"
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <span style={{ fontWeight: 600, fontSize: 12 }}>
              Best: {PROCESS_LABELS[best.process]}
            </span>
            <span className="mono" style={{ fontWeight: 700, fontSize: 14, color: '#4ade80' }}>
              ${best.unitCostUSD.toFixed(2)} / unit
            </span>
          </div>
          <div className="muted small" style={{ marginTop: 2 }}>
            Batch ({quantity.toLocaleString()}): ${(best.unitCostUSD * quantity).toFixed(2)} · Stock ${best.materialCostPerUnitUSD.toFixed(2)} · Setup ${best.setupCostPerUnitUSD.toFixed(2)} · Cycle ${best.machiningOrCycleCostPerUnitUSD.toFixed(2)}
          </div>
        </div>
      )}

      <div className="block" style={{ marginTop: 8 }}>
        <div className="block-title">PROCESS COMPARISON ({quantity.toLocaleString()} UNITS)</div>
        {report.comparison.estimates.map(est => (
          <div className="kv" key={est.process}>
            <span>{PROCESS_LABELS[est.process]}</span>
            <span className="mono">
              ${est.unitCostUSD.toFixed(2)}/u
              {est.toolingCostTotalUSD > 0 ? ` (+$${Math.round(est.toolingCostTotalUSD).toLocaleString()} tool)` : ''}
            </span>
          </div>
        ))}
        <div style={{ marginTop: 6, background: '#0f172a', borderRadius: 4, padding: 6, border: '1px solid rgba(255,255,255,0.14)' }}>
          <svg viewBox="0 0 300 90" width="100%" height="90" aria-label="Unit cost versus batch volume curve">
            <text x="10" y="12" fill="#cbd5e1" fontFamily="ui-monospace, monospace" fontSize="8.5">
              Log-Log Unit Cost vs Volume (1 → 5,000 units)
            </text>
            <line x1="16" y1="74" x2="284" y2="74" stroke="rgba(148,163,184,0.35)" strokeWidth="1" />
            <polyline fill="none" stroke="#38bdf8" strokeWidth="1.8" points={curvePolyline(p => p.cncUnitUSD)} />
            <polyline fill="none" stroke="#f97316" strokeWidth="1.8" points={curvePolyline(p => p.additiveUnitUSD)} />
            <polyline fill="none" stroke="#22c55e" strokeWidth="1.8" points={curvePolyline(p => p.injectionUnitUSD)} />
            <text x="16" y="86" fill="#94a3b8" fontFamily="ui-monospace, monospace" fontSize="7.8">
              Cyan: CNC · Orange: Additive · Green: Molding
            </text>
          </svg>
        </div>
      </div>

      {report.whatIfSavings.length > 0 && (
        <div className="block" style={{ marginTop: 8 }} data-mfg-cost-whatif="true">
          <div className="block-title">DFM WHAT-IF SAVINGS</div>
          {report.whatIfSavings.slice(0, 3).map(rec => (
            <div key={rec.id} className="kv" style={{ alignItems: 'baseline', gap: 6, marginTop: 3 }}>
              <span style={{ fontSize: 11 }}>{rec.title}</span>
              <span className="mono" style={{ fontSize: 11, color: '#4ade80', whiteSpace: 'nowrap' }}>
                -${rec.unitSavingsUSD.toFixed(2)}/u (-{rec.savingsPct.toFixed(0)}%)
              </span>
            </div>
          ))}
        </div>
      )}

      <div style={{ marginTop: 8 }}>
        <Button type="button" size="xs" variant="outline" onClick={exportQuote}>
          Export Quote JSON
        </Button>
      </div>
    </div>
  );
}
