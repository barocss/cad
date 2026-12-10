import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { ManufacturingProcessKind } from '@barocss/cad-cae';
import type {
  LcaManufacturingRegion,
  LcaMaterialId,
} from '@barocss/cad-cae/manufacturing';
import { Badge } from '@/components/ui/badge';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  LCA_MATERIAL_OPTIONS,
  LCA_PROCESS_OPTIONS,
  LCA_REGION_OPTIONS,
  evaluateStudioSustainabilityLca,
  formatLcaPctDelta,
} from './manufactureLcaPanelModel';

export interface ManufactureSustainabilityLcaSectionProps {
  readonly doc: StudioDoc;
  readonly initialMaterial?: LcaMaterialId;
  readonly quantity: number;
}

export function ManufactureSustainabilityLcaSection({
  doc,
  initialMaterial = 'aluminum-6061',
  quantity,
}: ManufactureSustainabilityLcaSectionProps) {
  const [material, setMaterial] = useState<LcaMaterialId>(initialMaterial);
  const [process, setProcess] = useState<ManufacturingProcessKind>('cnc-milling');
  const [region, setRegion] = useState<LcaManufacturingRegion>('north-america');

  const report = useMemo(
    () => evaluateStudioSustainabilityLca(doc, { material, process, region, quantity }),
    [doc, material, process, region, quantity],
  );

  if (!report) {
    return (
      <div className="p-2 text-[11.5px] text-muted-foreground" data-mfg-lca-panel="true">
        Model at least one solid body to compute ISO 14040 Sustainability LCA &amp; Carbon Footprint.
      </div>
    );
  }

  const { lca, phases, ecoComparison } = report;

  return (
    <div className="flex flex-col gap-2.5" data-mfg-lca-panel="true">
      <InspectorSection
        title="ISO 14040 LCA Inputs"
        meta={
          <Badge variant="outline" className="font-mono text-[10px]">
            Batch {lca.quantity}
          </Badge>
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Material Feedstock</span>
          <NativeSelect
            value={material}
            onChange={(e) => setMaterial(e.target.value as LcaMaterialId)}
            className="h-7 text-[11px]"
            data-cad-field="lca-material"
          >
            {LCA_MATERIAL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Process</span>
            <NativeSelect
              value={process}
              onChange={(e) => setProcess(e.target.value as ManufacturingProcessKind)}
              className="h-7 text-[11px]"
              data-cad-field="lca-process"
            >
              {LCA_PROCESS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Electricity Grid</span>
            <NativeSelect
              value={region}
              onChange={(e) => setRegion(e.target.value as LcaManufacturingRegion)}
              className="h-7 text-[11px]"
              data-cad-field="lca-region"
            >
              {LCA_REGION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>
      </InspectorSection>

      <InspectorSection
        title="Cradle-to-Grave Impact (Per Part)"
        meta={
          <Badge variant="secondary" className="font-mono text-[10px]">
            Batch {lca.batchTotal.carbonFootprintKgCO2e.toFixed(1)} kg CO₂e
          </Badge>
        }
      >
        <MetricGrid>
          <MetricCard
            label="Carbon Footprint"
            value={`${lca.perUnit.carbonFootprintKgCO2e.toFixed(3)} kg CO₂e`}
          />
          <MetricCard
            label="Total Energy"
            value={`${lca.perUnit.totalEnergyMJ.toFixed(2)} MJ`}
          />
          <MetricCard
            label="Part / Stock Mass"
            value={`${(lca.partMassKg * 1000).toFixed(1)} g / ${(lca.feedstockMassKg * 1000).toFixed(1)} g`}
            wide
          />
          <MetricCard
            label="Air Acidification"
            value={`${(lca.perUnit.airAcidificationKgSO2e * 1000).toFixed(2)} g SO₂e`}
          />
          <MetricCard
            label="Water Eutroph."
            value={`${(lca.perUnit.waterEutrophicationKgPO4e * 1000).toFixed(2)} g PO₄e`}
          />
        </MetricGrid>
      </InspectorSection>

      <InspectorSection title="CO₂e Phase Breakdown">
        <div className="flex flex-col gap-1.5">
          {phases.map((p) => {
            const isCredit = p.kgCo2e < 0;
            return (
              <div key={p.id} className="flex flex-col gap-0.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-foreground/90">{p.label}</span>
                  <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                    {p.kgCo2e >= 0 ? '' : ''}
                    {p.kgCo2e.toFixed(3)} kg ({p.sharePct.toFixed(0)}%)
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                  <div
                    className={`h-full rounded-full ${isCredit ? 'bg-emerald-400' : 'bg-[var(--studio-accent)]'}`}
                    style={{ width: `${Math.min(100, Math.max(2, p.sharePct)).toFixed(1)}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </InspectorSection>

      <InspectorSection
        title="Eco-Design Pareto Trade-Offs"
        meta={
          <Badge variant="outline" className="font-mono text-[10px]">
            {ecoComparison.paretoFrontierIds.length} Pareto
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          {ecoComparison.alternatives.map((alt) => {
            const isRec = alt.id === ecoComparison.recommendedId;
            return (
              <div
                key={alt.id}
                data-cad-lca-alt={alt.id}
                className="flex flex-col gap-1 rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1.5"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[11px] font-medium text-foreground">
                    {alt.label}
                  </span>
                  <div className="flex items-center gap-1">
                    {isRec && (
                      <Badge variant="default" className="px-1 py-0 text-[9px]">
                        Best
                      </Badge>
                    )}
                    {alt.isParetoOptimal && (
                      <Badge variant="secondary" className="px-1 py-0 text-[9px]">
                        Pareto
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between font-mono text-[10px] text-muted-foreground tabular-nums">
                  <span>
                    {alt.result.perUnit.carbonFootprintKgCO2e.toFixed(3)} kg CO₂e (
                    {formatLcaPctDelta(alt.deltaVsBaseline.carbonPercent)})
                  </span>
                  <span>
                    ${alt.result.cost.unitCostUSD.toFixed(2)} (
                    {formatLcaPctDelta(alt.deltaVsBaseline.unitCostPercent)})
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </InspectorSection>
    </div>
  );
}
