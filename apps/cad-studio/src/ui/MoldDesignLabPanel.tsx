import { useMemo, useState } from 'react';
import type {
  CastingAlloyPreset,
  GatingMode,
  RiserConfiguration,
} from '@barocss/cad-cae/manufacturing';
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
import {
  CASTING_ALLOY_OPTIONS,
  CASTING_SCENARIO_PRESETS,
  GATING_MODE_OPTIONS,
  RISER_CONFIG_OPTIONS,
  formatDurationSeconds,
  runCastingSolidificationAndGating,
} from './moldCastingRiserModel';
import {
  EXTRUSION_DIE_PRESETS,
  evaluateExtrusionDiePanel,
  getExtrusionDiePreset,
  type ExtrusionDiePresetId,
} from './moldPolymerRheologyModel';
import { CamToolpath25dSection } from './CamToolpath25dSection';
import { FiveAxisCamSection } from './FiveAxisCamSection';
import { MoldPullCoolingSection } from './MoldPullCoolingSection';
import { MoldCoreCavitySection } from './MoldCoreCavitySection';
import { ChatterEdmSection } from './ChatterEdmSection';
import { GpuThicknessUndercutSection } from './GpuThicknessUndercutSection';

export interface MoldDesignLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type MoldLabTab = 'mold-cooling' | 'snap-fit' | 'casting-riser' | 'rheology';
type MoldSplitSubMode = 'cooling' | 'cam-25d' | 'cam-5axis' | 'chatter-edm';

export function MoldDesignLabPanel({ doc, onCommit }: MoldDesignLabPanelProps) {
  const [tab, setTab] = useState<MoldLabTab>('mold-cooling');
  const [splitSubMode, setSplitSubMode] = useState<MoldSplitSubMode>('cooling');
  const [moldView, setMoldView] = useState<'tooling-split' | 'live-pull' | 'core-cavity' | 'ray-dfm'>('tooling-split');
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

  // Chvorinov Casting Solidification, Riser & Gating inputs
  const initCast = CASTING_SCENARIO_PRESETS[0];
  const [castPresetId, setCastPresetId] = useState<string>(initCast.id);
  const [castAlloy, setCastAlloy] = useState<CastingAlloyPreset>(initCast.alloy);
  const [riserConfig, setRiserConfig] = useState<RiserConfiguration>(initCast.riserConfiguration);
  const [gatingMode, setGatingMode] = useState<GatingMode>(initCast.gatingMode);
  const [castVolCm3, setCastVolCm3] = useState<number>(initCast.castingVolumeCm3);
  const [castAreaCm2, setCastAreaCm2] = useState<number>(initCast.castingSurfaceAreaCm2);
  const [sprueHeadMm, setSprueHeadMm] = useState<number>(initCast.sprueHeadHeightMm);
  const [cavityHeightMm, setCavityHeightMm] = useState<number>(initCast.cavityHeightAboveGateMm);
  const [ingateAreaMm2, setIngateAreaMm2] = useState<number>(initCast.ingateAreaMm2);

  // Polymer Melt Extrusion Die Rheology state (#3101)
  const initRheo = EXTRUSION_DIE_PRESETS[0];
  const [rheoPresetId, setRheoPresetId] = useState<ExtrusionDiePresetId>(initRheo.id);
  const [rheoTempC, setRheoTempC] = useState<number>(initRheo.input.meltTempC);
  const [rheoFlowCm3S, setRheoFlowCm3S] = useState<number>(initRheo.input.volumetricFlowCm3PerS);
  const [rheoBagley, setRheoBagley] = useState<number>(initRheo.input.bagleyEntranceCorrection ?? 2.0);

  const applyRheoPreset = (id: ExtrusionDiePresetId) => {
    const p = getExtrusionDiePreset(id);
    setRheoPresetId(p.id);
    setRheoTempC(p.input.meltTempC);
    setRheoFlowCm3S(p.input.volumetricFlowCm3PerS);
    setRheoBagley(p.input.bagleyEntranceCorrection ?? 1.5);
  };

  const applyCastingPreset = (id: string) => {
    setCastPresetId(id);
    const p = CASTING_SCENARIO_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setCastAlloy(p.alloy);
    setRiserConfig(p.riserConfiguration);
    setGatingMode(p.gatingMode);
    setCastVolCm3(p.castingVolumeCm3);
    setCastAreaCm2(p.castingSurfaceAreaCm2);
    setSprueHeadMm(p.sprueHeadHeightMm);
    setCavityHeightMm(p.cavityHeightAboveGateMm);
    setIngateAreaMm2(p.ingateAreaMm2);
  };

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

  const castingReport = useMemo(() => {
    try {
      return runCastingSolidificationAndGating({
        alloy: castAlloy,
        riserConfiguration: riserConfig,
        gatingMode,
        castingVolumeCm3: castVolCm3,
        castingSurfaceAreaCm2: castAreaCm2,
        sprueHeadHeightMm: sprueHeadMm,
        cavityHeightAboveGateMm: cavityHeightMm,
        ingateAreaMm2,
      });
    } catch {
      return null;
    }
  }, [castAlloy, riserConfig, gatingMode, castVolCm3, castAreaCm2, sprueHeadMm, cavityHeightMm, ingateAreaMm2]);

  const rheoRes = useMemo(() => {
    try {
      return evaluateExtrusionDiePanel(
        rheoPresetId,
        Math.max(100, rheoTempC),
        Math.max(0.05, rheoFlowCm3S),
        Math.max(0, rheoBagley),
      );
    } catch {
      return null;
    }
  }, [rheoPresetId, rheoTempC, rheoFlowCm3S, rheoBagley]);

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
          Split
        </DockTab>
        <DockTab
          active={tab === 'snap-fit'}
          onClick={() => setTab('snap-fit')}
          cadTabId="mold-snap-fit"
        >
          Snap
        </DockTab>
        <DockTab
          active={tab === 'casting-riser'}
          onClick={() => setTab('casting-riser')}
          cadTabId="mold-casting-riser"
        >
          Cast
        </DockTab>
        <DockTab
          active={tab === 'rheology'}
          onClick={() => setTab('rheology')}
          cadTabId="mold-rheology"
        >
          Rheo
        </DockTab>
      </DockTabs>

      {tab === 'mold-cooling' ? (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-4 gap-1">
            <Button
              type="button"
              size="xs"
              variant={splitSubMode === 'cooling' ? 'secondary' : 'outline'}
              onClick={() => setSplitSubMode('cooling')}
              data-cad-tab="mold-sub-cooling"
            >
              Split
            </Button>
            <Button
              type="button"
              size="xs"
              variant={splitSubMode === 'cam-25d' ? 'secondary' : 'outline'}
              onClick={() => setSplitSubMode('cam-25d')}
              data-cad-tab="mold-sub-cam25d"
            >
              2.5D
            </Button>
            <Button
              type="button"
              size="xs"
              variant={splitSubMode === 'cam-5axis' ? 'secondary' : 'outline'}
              onClick={() => setSplitSubMode('cam-5axis')}
              data-cad-tab="mold-sub-cam5axis"
            >
              5-Axis
            </Button>
            <Button
              type="button"
              size="xs"
              variant={splitSubMode === 'chatter-edm' ? 'secondary' : 'outline'}
              onClick={() => setSplitSubMode('chatter-edm')}
              data-cad-tab="mold-sub-chatter-edm"
            >
              SLD/EDM
            </Button>
          </div>
          {splitSubMode === 'cam-25d' ? (
            <CamToolpath25dSection doc={doc} />
          ) : splitSubMode === 'cam-5axis' ? (
            <FiveAxisCamSection />
          ) : splitSubMode === 'chatter-edm' ? (
            <ChatterEdmSection />
          ) : (
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-4 gap-1">
            <Button
              type="button"
              size="xs"
              variant={moldView === 'tooling-split' ? 'secondary' : 'outline'}
              onClick={() => setMoldView('tooling-split')}
              data-cad-tab="mold-split-tooling"
            >
              Tooling
            </Button>
            <Button
              type="button"
              size="xs"
              variant={moldView === 'live-pull' ? 'secondary' : 'outline'}
              onClick={() => setMoldView('live-pull')}
              data-cad-tab="mold-split-live-pull"
            >
              Pull
            </Button>
            <Button
              type="button"
              size="xs"
              variant={moldView === 'core-cavity' ? 'secondary' : 'outline'}
              onClick={() => setMoldView('core-cavity')}
              data-cad-tab="mold-split-core-cavity"
            >
              Core
            </Button>
            <Button
              type="button"
              size="xs"
              variant={moldView === 'ray-dfm' ? 'secondary' : 'outline'}
              onClick={() => setMoldView('ray-dfm')}
              data-cad-tab="mold-split-ray-dfm"
            >
              Ray DFM
            </Button>
          </div>
          {moldView === 'live-pull' ? (
            <MoldPullCoolingSection doc={doc} />
          ) : moldView === 'core-cavity' ? (
            <MoldCoreCavitySection doc={doc} />
          ) : moldView === 'ray-dfm' ? (
            <GpuThicknessUndercutSection doc={doc} />
          ) : (
          <>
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
          </>
          )}
        </div>
          )}
        </div>
      ) : tab === 'snap-fit' ? (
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
      ) : tab === 'casting-riser' ? (
        <div className="flex flex-col gap-2.5" data-mold-casting-riser-panel="true">
          <InspectorSection
            title="Chvorinov Solidification &amp; Riser"
            meta={
              castingReport ? (
                <Badge
                  variant={castingReport.riser.feedVolumeSufficient ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  Yield {(castingReport.riser.castingYieldFraction * 100).toFixed(0)}%
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Foundry Preset
                <NativeSelect
                  aria-label="Casting Foundry Preset"
                  value={castPresetId}
                  onChange={(e) => applyCastingPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {CASTING_SCENARIO_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Cast Alloy
                <NativeSelect
                  aria-label="Cast Alloy"
                  value={castAlloy}
                  onChange={(e) => setCastAlloy(e.target.value as CastingAlloyPreset)}
                  className="h-6 w-full text-[11px]"
                >
                  {CASTING_ALLOY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Riser Configuration
                <NativeSelect
                  aria-label="Riser Configuration"
                  value={riserConfig}
                  onChange={(e) => setRiserConfig(e.target.value as RiserConfiguration)}
                  className="h-6 w-full text-[11px]"
                >
                  {RISER_CONFIG_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Volume Vc (cm³)
                  <Input
                    type="number"
                    min="10"
                    step="50"
                    value={castVolCm3}
                    onChange={(e) => setCastVolCm3(Math.max(10, Number(e.target.value) || 200))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Surface Ac (cm²)
                  <Input
                    type="number"
                    min="10"
                    step="50"
                    value={castAreaCm2}
                    onChange={(e) => setCastAreaCm2(Math.max(10, Number(e.target.value) || 200))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {castingReport && (
              <MetricGrid>
                <MetricCard
                  label="Riser Ø × H"
                  value={`Ø${(castingReport.riser.riserDiameterCm * 10).toFixed(0)} × ${(castingReport.riser.riserHeightCm * 10).toFixed(0)} mm`}
                />
                <MetricCard
                  label="Governed By"
                  value={castingReport.riser.governedBy === 'modulus' ? 'Modulus' : 'Feed Vol.'}
                />
                <MetricCard
                  label="Freeze Time (Part / Riser)"
                  value={`${formatDurationSeconds(castingReport.riser.castingSolidificationTimeS)} / ${formatDurationSeconds(castingReport.riser.riserSolidificationTimeS)}`}
                  wide
                />
                <MetricCard
                  label="Casting Modulus Mc"
                  value={`${(castingReport.riser.castingModulusCm * 10).toFixed(1)} mm`}
                />
                <MetricCard
                  label="Shrinkage / Feed"
                  value={`${castingReport.riser.shrinkageVolumeCm3.toFixed(0)} / ${castingReport.riser.availableFeedVolumeCm3.toFixed(0)} cm³`}
                />
              </MetricGrid>
            )}
          </InspectorSection>

          <InspectorSection
            title="Campbell Gating &amp; Pour Fill"
            meta={
              castingReport ? (
                <Badge
                  variant={castingReport.gating.laminarFillSafe ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {castingReport.gating.laminarFillSafe ? 'Laminar Safe' : 'Oxide Turbulence'}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Gating Mode
                <NativeSelect
                  aria-label="Casting Gating Mode"
                  value={gatingMode}
                  onChange={(e) => setGatingMode(e.target.value as GatingMode)}
                  className="h-6 w-full text-[11px]"
                >
                  {GATING_MODE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Sprue (mm)
                  <Input
                    type="number"
                    min="30"
                    step="10"
                    value={sprueHeadMm}
                    onChange={(e) => setSprueHeadMm(Math.max(30, Number(e.target.value) || 150))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Cavity H (mm)
                  <Input
                    type="number"
                    min="10"
                    step="10"
                    value={cavityHeightMm}
                    onChange={(e) => setCavityHeightMm(Math.max(10, Number(e.target.value) || 80))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Ingate (mm²)
                  <Input
                    type="number"
                    min="20"
                    step="20"
                    value={ingateAreaMm2}
                    onChange={(e) => setIngateAreaMm2(Math.max(20, Number(e.target.value) || 200))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {castingReport && (
              <MetricGrid>
                <MetricCard
                  label="Ingate Vel. / Limit"
                  value={`${castingReport.gating.initialIngateVelocityMs.toFixed(2)} / ${castingReport.gating.criticalIngateVelocityMs.toFixed(2)} m/s`}
                  wide
                />
                <MetricCard label="Fill Time" value={`${castingReport.gating.fillTimeS.toFixed(1)} s`} />
                <MetricCard label="Pour Rate" value={`${castingReport.gating.meanPouringRateKgS.toFixed(2)} kg/s`} />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-mold-rheology-panel="true">
          <InspectorSection
            title="Non-Newtonian Extrusion Die Rheology"
            meta={
              rheoRes && (
                <Badge
                  variant={rheoRes.sharkskinRisk ? 'destructive' : 'secondary'}
                  className="font-mono text-[10px]"
                >
                  {rheoRes.sharkskinRisk ? 'SHARKSKIN RISK' : `ΔP ${rheoRes.totalPressureDropMPa.toFixed(1)} MPa`}
                </Badge>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Polymer &amp; Die Preset
                <NativeSelect
                  aria-label="Polymer Extrusion Die Preset"
                  value={rheoPresetId}
                  onChange={(e) => applyRheoPreset(e.target.value as ExtrusionDiePresetId)}
                  className="h-6 w-full text-[11px]"
                >
                  {EXTRUSION_DIE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Melt (°C)
                  <Input
                    type="number"
                    min="120"
                    step="5"
                    value={rheoTempC}
                    onChange={(e) => setRheoTempC(Math.max(120, Number(e.target.value) || 200))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Q (cm³/s)
                  <Input
                    type="number"
                    min="0.1"
                    step="1"
                    value={rheoFlowCm3S}
                    onChange={(e) => setRheoFlowCm3S(Math.max(0.1, Number(e.target.value) || 10))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Bagley e_B
                  <Input
                    type="number"
                    min="0"
                    step="0.5"
                    value={rheoBagley}
                    onChange={(e) => setRheoBagley(Math.max(0, Number(e.target.value) || 0))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {rheoRes && (
              <MetricGrid>
                <MetricCard
                  label="Total / Land ΔP"
                  value={`${rheoRes.totalPressureDropMPa.toFixed(1)} / ${rheoRes.landPressureDropMPa.toFixed(1)} MPa`}
                  wide
                />
                <MetricCard
                  label="Wall Shear τ_w"
                  value={`${(rheoRes.wallShearStressPa / 1000).toFixed(1)} kPa`}
                />
                <MetricCard
                  label="True γ̇_w (Rab.)"
                  value={`${rheoRes.trueWallShearRatePerS.toFixed(0)} s⁻¹`}
                />
                <MetricCard
                  label="Wall Visc η_w"
                  value={`${rheoRes.wallViscosityPaS.toFixed(0)} Pa·s`}
                />
                <MetricCard
                  label="Shear Heat ΔT"
                  value={`+${rheoRes.adiabaticTempRiseC.toFixed(1)} °C`}
                />
                <MetricCard
                  label="Throughput / P_hyd"
                  value={`${rheoRes.massFlowRateKgPerHr.toFixed(1)} kg/h · ${rheoRes.hydraulicPowerW.toFixed(0)} W`}
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}
