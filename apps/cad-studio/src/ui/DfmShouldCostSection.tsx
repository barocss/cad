import { useMemo, useState } from 'react';
import type { DfmMaterialId } from '@barocss/cad-cae/dfm';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  DFM_COST_DEFAULTS,
  DFM_COST_SOURCES,
  DFM_MATERIAL_OPTIONS,
  PROCESS_SHORT_LABELS,
  evaluateDfmCostPanel,
  getDfmCostSource,
  type DfmCostSourceId,
} from './dfmCostPanelModel';

export interface DfmShouldCostSectionProps {
  readonly doc: StudioDoc;
}

export function DfmShouldCostSection({ doc }: DfmShouldCostSectionProps) {
  const [sourceId, setSourceId] = useState<DfmCostSourceId>(
    DFM_COST_DEFAULTS.sourceId,
  );
  const [material, setMaterial] = useState<DfmMaterialId>(
    DFM_COST_DEFAULTS.material,
  );
  const [quantity, setQuantity] = useState<number>(DFM_COST_DEFAULTS.quantity);
  const [setupCount, setSetupCount] = useState<number>(
    DFM_COST_DEFAULTS.setupCount,
  );

  const selectSource = (nextId: DfmCostSourceId) => {
    const meta = getDfmCostSource(nextId);
    setSourceId(nextId);
    setMaterial(meta.defaultMaterial);
    setQuantity(meta.defaultQty);
  };

  const res = useMemo(
    () =>
      evaluateDfmCostPanel(doc, {
        sourceId,
        material,
        quantity,
        setupCount,
      }),
    [doc, sourceId, material, quantity, setupCount],
  );

  const best = res.comparison?.estimates[0] ?? null;
  const firstCrossover = res.comparison?.crossovers[0] ?? null;

  // Log-scale X axis [1..10,000], log-scale Y axis for unit cost clarity
  const logMinX = Math.log10(1);
  const logMaxX = Math.log10(10000);
  const mapX = (q: number) =>
    22 + ((Math.log10(Math.max(1, q)) - logMinX) / (logMaxX - logMinX)) * 188;
  const maxLogY = Math.log10(Math.max(10, res.maxCurveUnitUSD));
  const minLogY = Math.log10(0.5);
  const mapY = (usd: number) => {
    const clamped = Math.max(0.5, usd);
    const norm = (Math.log10(clamped) - minLogY) / Math.max(0.5, maxLogY - minLogY);
    return 80 - Math.max(0, Math.min(1, norm)) * 66;
  };
  const qtyX = mapX(Math.max(1, Math.min(10000, quantity)));

  return (
    <div
      className="flex flex-col gap-2.5"
      data-dfm-should-cost-section="true"
    >
      <InspectorSection
        title="Multi-Process DFM Should-Cost"
        meta={
          best && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {PROCESS_SHORT_LABELS[best.process]} · ${best.unitCostUSD.toFixed(2)}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Part Geometry Source</span>
            <NativeSelect
              aria-label="DFM Cost Part Source"
              value={sourceId}
              onChange={(e) => selectSource(e.target.value as DfmCostSourceId)}
              className="h-7 text-[11px]"
              data-cad-field="dfm-cost-source"
            >
              {DFM_COST_SOURCES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Material</span>
              <NativeSelect
                aria-label="DFM Cost Material"
                value={material}
                onChange={(e) => setMaterial(e.target.value as DfmMaterialId)}
                className="h-6 text-[10.5px]"
                data-cad-field="dfm-cost-material"
              >
                {DFM_MATERIAL_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Batch Qty</span>
              <Input
                type="number"
                min="1"
                max="100000"
                step="50"
                value={quantity}
                onChange={(e) =>
                  setQuantity(
                    Math.max(1, Math.min(100_000, Number(e.target.value) || 1)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
                data-cad-field="dfm-cost-qty"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>CNC Setups</span>
              <Input
                type="number"
                min="1"
                max="6"
                step="1"
                value={setupCount}
                onChange={(e) =>
                  setSetupCount(
                    Math.max(1, Math.min(6, Number(e.target.value) || 1)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
              <span>Unit Cost vs Qty (Log)</span>
              <span className="font-mono text-foreground">
                {res.volumeCM3.toFixed(1)} cm³
              </span>
            </div>
            <svg
              viewBox="0 0 220 92"
              className="h-[92px] w-full rounded bg-[#0f172a]"
              role="img"
              aria-label="Log-scale batch quantity versus unit cost process crossover chart"
            >
              <line
                x1={qtyX}
                y1={8}
                x2={qtyX}
                y2={82}
                stroke="#475569"
                strokeWidth={1}
                strokeDasharray="3 2"
              />
              {res.curveSeries.map((s) => {
                const pts = res.curveQuantities
                  .map((q, idx) => `${mapX(q).toFixed(1)},${mapY(s.unitCosts[idx]).toFixed(1)}`)
                  .join(' ');
                return (
                  <polyline
                    key={s.process}
                    points={pts}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={1.6}
                  />
                );
              })}
              <text x={22} y={89} fill="#94a3b8" fontSize={7} fontFamily="ui-monospace, monospace">
                1
              </text>
              <text x={mapX(100)} y={89} textAnchor="middle" fill="#94a3b8" fontSize={7} fontFamily="ui-monospace, monospace">
                100
              </text>
              <text x={210} y={89} textAnchor="end" fill="#94a3b8" fontSize={7} fontFamily="ui-monospace, monospace">
                10k
              </text>
            </svg>
          </div>

          {res.comparison && (
            <div className="flex flex-col gap-1 rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-1.5">
              {res.comparison.estimates.slice(0, 4).map((est, idx) => (
                <div
                  key={est.process}
                  className="flex items-center justify-between rounded bg-[#0f172a] px-2 py-1 text-[10px]"
                >
                  <span className="font-mono text-foreground">
                    {idx + 1}. {PROCESS_SHORT_LABELS[est.process]}
                  </span>
                  <span className="font-mono text-[var(--muted)]">
                    {est.estimatedLeadTimeDays}d
                  </span>
                  <span className="font-mono font-semibold text-foreground">
                    ${est.unitCostUSD.toFixed(2)}/ea
                  </span>
                </div>
              ))}
            </div>
          )}

          <MetricGrid>
            <MetricCard
              label="Best Unit Cost"
              value={best ? `$${best.unitCostUSD.toFixed(2)}` : '—'}
            />
            <MetricCard
              label="Batch Total"
              value={best ? `$${Math.round(best.totalCostUSD).toLocaleString()}` : '—'}
            />
            <MetricCard
              label="Part Mass"
              value={best ? `${(best.partMassKg * 1000).toFixed(1)} g` : '—'}
            />
            <MetricCard
              label="Breakeven Qty"
              value={
                firstCrossover
                  ? `${firstCrossover.breakevenQuantity.toLocaleString()} ea`
                  : 'Single'
              }
            />
          </MetricGrid>

          {res.error && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-[10.5px] text-destructive"
            >
              {res.error}
            </div>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
