import { useMemo, useState } from 'react';
import type { PolymerSnapMaterialId } from '@barocss/cad-cae/mechanical';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  MOLD_DESIGN_PRESETS,
  buildMoldToolingStudioDoc,
  evaluateMoldDesignLive,
  runMoldDesignStressSuite,
  type MoldDesignPreset,
  type MoldDesignStressReport,
} from '@barocss/cad-model/app';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DockTab,
  DockTabs,
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  POLYMER_SNAP_MATERIAL_OPTIONS,
  formatRetentionForce,
  runSnapFitCalculation,
} from './moldSnapFitPanelModel';

export interface MoldDesignLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type MoldLabTab = 'mold-cooling' | 'snap-fit';

export function MoldDesignLabPanel({ onCommit }: MoldDesignLabPanelProps) {
  const [tab, setTab] = useState<MoldLabTab>('mold-cooling');
  const [preset, setPreset] = useState<MoldDesignPreset>(MOLD_DESIGN_PRESETS[0]);
  const [audit, setAudit] = useState<MoldDesignStressReport | null>(null);

  // Polymer Cantilever Snap-Fit inputs
  const [material, setMaterial] = useState<PolymerSnapMaterialId>('abs');
  const [lengthMM, setLengthMM] = useState<number>(18);
  const [baseThicknessMM, setBaseThicknessMM] = useState<number>(2.0);
  const [tipThicknessMM, setTipThicknessMM] = useState<number>(1.2);
  const [baseWidthMM, setBaseWidthMM] = useState<number>(8.0);
  const [undercutMM, setUndercutMM] = useState<number>(1.5);
  const [leadInAngleDeg, setLeadInAngleDeg] = useState<number>(30);
  const [returnAngleDeg, setReturnAngleDeg] = useState<number>(60);
  const [rootFilletRadiusMM, setRootFilletRadiusMM] = useState<number>(1.0);

  const live = useMemo(() => evaluateMoldDesignLive(preset), [preset]);
  const svgUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.crossSectionSvg)}`,
    [live.crossSectionSvg],
  );
  const a = live.assembly;

  const snapResult = useMemo(() => {
    try {
      return runSnapFitCalculation({
        material,
        lengthMM,
        baseThicknessMM,
        tipThicknessMM,
        baseWidthMM,
        undercutMM,
        leadInAngleDeg,
        returnAngleDeg,
        rootFilletRadiusMM,
      });
    } catch {
      return null;
    }
  }, [
    material,
    lengthMM,
    baseThicknessMM,
    tipThicknessMM,
    baseWidthMM,
    undercutMM,
    leadInAngleDeg,
    returnAngleDeg,
    rootFilletRadiusMM,
  ]);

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
    <div className="flex flex-col gap-2.5" data-mold-design-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'mold-cooling'}
          onClick={() => setTab('mold-cooling')}
          cadTabId="mold-cooling"
        >
          Mold &amp; Cooling
        </DockTab>
        <DockTab
          active={tab === 'snap-fit'}
          onClick={() => setTab('snap-fit')}
          cadTabId="mold-snap-fit"
        >
          Snap-Fit Calc
        </DockTab>
      </DockTabs>

      {tab === 'mold-cooling' ? (
        <div className="flex flex-col gap-1.5">
          <div className="block-title">MOLD &amp; DIE · CORE / CAVITY / SLIDER</div>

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

          <div className="flex flex-wrap gap-1">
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

          <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#0f172a]">
            <img
              src={svgUri}
              alt={`Mold core/cavity/slider X-Z cross section for ${preset.label}`}
              className="block w-full"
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
      ) : (
        <div className="flex flex-col gap-2.5" data-mold-snap-fit-panel="true">
          <InspectorSection title="BASF / Bonenberger Cantilever Snap-Fit">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Thermoplastic Resin</span>
              <NativeSelect
                value={material}
                onChange={e => setMaterial(e.target.value as PolymerSnapMaterialId)}
                className="h-7 text-[11px]"
              >
                {POLYMER_SNAP_MATERIAL_OPTIONS.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Length L (mm)</span>
                <Input
                  type="number"
                  min="4"
                  step="1"
                  value={lengthMM}
                  onChange={e => setLengthMM(Math.max(4, Number(e.target.value) || 12))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Root h0 (mm)</span>
                <Input
                  type="number"
                  min="0.5"
                  step="0.2"
                  value={baseThicknessMM}
                  onChange={e => setBaseThicknessMM(Math.max(0.5, Number(e.target.value) || 2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Tip h1 (mm)</span>
                <Input
                  type="number"
                  min="0.3"
                  step="0.2"
                  value={tipThicknessMM}
                  onChange={e => setTipThicknessMM(Math.max(0.3, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Width b (mm)</span>
                <Input
                  type="number"
                  min="2"
                  step="1"
                  value={baseWidthMM}
                  onChange={e => setBaseWidthMM(Math.max(2, Number(e.target.value) || 6))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Undercut y</span>
                <Input
                  type="number"
                  min="0.2"
                  step="0.25"
                  value={undercutMM}
                  onChange={e => setUndercutMM(Math.max(0.2, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Fillet r (mm)</span>
                <Input
                  type="number"
                  min="0.1"
                  step="0.2"
                  value={rootFilletRadiusMM}
                  onChange={e => setRootFilletRadiusMM(Math.max(0.1, Number(e.target.value) || 0.5))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Lead-in Angle α (°)</span>
                <Input
                  type="number"
                  min="15"
                  max="60"
                  step="5"
                  value={leadInAngleDeg}
                  onChange={e => setLeadInAngleDeg(Math.max(15, Number(e.target.value) || 30))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Return Angle β (°)</span>
                <Input
                  type="number"
                  min="30"
                  max="90"
                  step="5"
                  value={returnAngleDeg}
                  onChange={e => setReturnAngleDeg(Math.min(90, Math.max(30, Number(e.target.value) || 60)))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {snapResult && (
            <InspectorSection
              title="Strain Safety &amp; Mating Forces"
              meta={
                <Badge
                  variant={snapResult.passesStrainCheck ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {snapResult.passesStrainCheck
                    ? `STRAIN PASS (${snapResult.strainSafetyFactor.toFixed(2)}×)`
                    : 'OVERSTRAIN'}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Insertion Force"
                  value={`${snapResult.matingInsertionForceN.toFixed(1)} N`}
                />
                <MetricCard
                  label="Retention Pull-Out"
                  value={formatRetentionForce(snapResult)}
                />
                <MetricCard
                  label="Peak / Allow Strain"
                  value={`${(snapResult.peakNominalStrain * 100).toFixed(2)}% / ${(snapResult.allowableStrain * 100).toFixed(1)}%`}
                  wide
                />
                <MetricCard
                  label="Max Undercut y_max"
                  value={`${snapResult.maxAllowableUndercutMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Root Kt / Q"
                  value={`${snapResult.rootStressConcentrationKt.toFixed(2)} · Q=${snapResult.wallFlexibilityFactorQ.toFixed(2)}`}
                />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      )}
    </div>
  );
}
