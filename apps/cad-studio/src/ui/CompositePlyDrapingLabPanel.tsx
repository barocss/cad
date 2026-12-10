import { useMemo, useState } from 'react';
import type { SandwichCoreMaterialId, SandwichLoadingKind } from '@barocss/cad-cae/structural';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  COMPOSITE_DRAPING_PRESETS,
  runCompositePlyDrapingSuite,
  type CompositeDrapingPreset,
  type CompositePlyDrapingSuiteResult,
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
  COMPOSITE_LAMINA_OPTIONS,
  COMPOSITE_LAYUP_OPTIONS,
  formatReserveFactor,
  runCompositeCltCalculation,
  type CompositeLaminaMaterialId,
  type CompositeLayupPresetId,
} from './compositeCltPanelModel';
import {
  COPV_PRESETS,
  SANDWICH_CORE_OPTIONS,
  SANDWICH_FAILURE_LABELS,
  SANDWICH_LOADING_OPTIONS,
  SANDWICH_PRESETS,
  runCopvWindingCalc,
  runSandwichPanelCalc,
} from './compositeSandwichCopvModel';
import { CfrpKinematicDxfSection } from './CfrpKinematicDxfSection';

export interface CompositePlyDrapingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type CompositeLabTab = 'draping' | 'clt' | 'sandwich-copv';

const PRESET_LIST: readonly CompositeDrapingPreset[] = [
  'fairing-dart-relieved',
  'fairing-raw-wrinkled',
  'bias-45-ply',
];

export function CompositePlyDrapingLabPanel({ onCommit }: CompositePlyDrapingLabPanelProps) {
  const [tab, setTab] = useState<CompositeLabTab>('draping');
  const [drapeSubMode, setDrapeSubMode] = useState<'suite' | 'kinematic-dxf'>('suite');
  const [preset, setPreset] = useState<CompositeDrapingPreset>('fairing-dart-relieved');
  const [result, setResult] = useState<CompositePlyDrapingSuiteResult | null>(null);

  // Classical Laminate Theory (CLT) inputs
  const [materialId, setMaterialId] = useState<CompositeLaminaMaterialId>('t300-5208');
  const [layupId, setLayupId] = useState<CompositeLayupPresetId>('quasi-iso');
  const [plyThicknessMM, setPlyThicknessMM] = useState<number>(0.15);
  const [nxNPerMM, setNxNPerMM] = useState<number>(180);
  const [nyNPerMM, setNyNPerMM] = useState<number>(0);
  const [nxyNPerMM, setNxyNPerMM] = useState<number>(35);
  const [mxNMMPerMM, setMxNMMPerMM] = useState<number>(25);

  // Composite Sandwich Panel & COPV Filament Winding inputs
  const initSw = SANDWICH_PRESETS[0];
  const [swPresetId, setSwPresetId] = useState<string>(initSw.id);
  const [swCore, setSwCore] = useState<SandwichCoreMaterialId>(initSw.core);
  const [swLoading, setSwLoading] = useState<SandwichLoadingKind>(initSw.loading);
  const [swSpanMM, setSwSpanMM] = useState<number>(initSw.spanMM);
  const [swWidthMM, setSwWidthMM] = useState<number>(initSw.widthMM);
  const [swFaceMM, setSwFaceMM] = useState<number>(initSw.faceThicknessMM);
  const [swCoreMM, setSwCoreMM] = useState<number>(initSw.coreThicknessMM);
  const [swEfMPa, setSwEfMPa] = useState<number>(initSw.faceElasticModulusMPa);
  const [swSfMPa, setSwSfMPa] = useState<number>(initSw.faceStrengthMPa);
  const [swLoadN, setSwLoadN] = useState<number>(initSw.totalLoadN);

  const initCopv = COPV_PRESETS[0];
  const [copvPresetId, setCopvPresetId] = useState<string>(initCopv.id);
  const [copvRmm, setCopvRmm] = useState<number>(initCopv.innerRadiusMm);
  const [copvLmm, setCopvLmm] = useState<number>(initCopv.cylinderLengthMm);
  const [copvBossMm, setCopvBossMm] = useState<number>(initCopv.polarBossRadiusMm);
  const [copvPopMpa, setCopvPopMpa] = useState<number>(initCopv.operatingPressureMpa);
  const [copvSf, setCopvSf] = useState<number>(initCopv.burstSafetyFactor);
  const [copvSigmaU, setCopvSigmaU] = useState<number>(initCopv.compositeFiberStrengthMpa);
  const [copvLinerKg, setCopvLinerKg] = useState<number>(initCopv.linerAndBossMassKg);

  const applySwPreset = (id: string) => {
    setSwPresetId(id);
    const p = SANDWICH_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setSwCore(p.core);
    setSwLoading(p.loading);
    setSwSpanMM(p.spanMM);
    setSwWidthMM(p.widthMM);
    setSwFaceMM(p.faceThicknessMM);
    setSwCoreMM(p.coreThicknessMM);
    setSwEfMPa(p.faceElasticModulusMPa);
    setSwSfMPa(p.faceStrengthMPa);
    setSwLoadN(p.totalLoadN);
  };

  const applyCopvPreset = (id: string) => {
    setCopvPresetId(id);
    const p = COPV_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setCopvRmm(p.innerRadiusMm);
    setCopvLmm(p.cylinderLengthMm);
    setCopvBossMm(p.polarBossRadiusMm);
    setCopvPopMpa(p.operatingPressureMpa);
    setCopvSf(p.burstSafetyFactor);
    setCopvSigmaU(p.compositeFiberStrengthMpa);
    setCopvLinerKg(p.linerAndBossMassKg);
  };

  const cltResult = useMemo(() => {
    try {
      return runCompositeCltCalculation({
        materialId,
        layupId,
        plyThicknessMM,
        nxNPerMM,
        nyNPerMM,
        nxyNPerMM,
        mxNMMPerMM,
      });
    } catch {
      return null;
    }
  }, [materialId, layupId, plyThicknessMM, nxNPerMM, nyNPerMM, nxyNPerMM, mxNMMPerMM]);

  const swRes = useMemo(() => {
    try {
      return runSandwichPanelCalc({
        core: swCore,
        loading: swLoading,
        spanMM: swSpanMM,
        widthMM: swWidthMM,
        faceThicknessMM: swFaceMM,
        coreThicknessMM: swCoreMM,
        faceElasticModulusMPa: swEfMPa,
        faceStrengthMPa: swSfMPa,
        totalLoadN: swLoadN,
      });
    } catch {
      return null;
    }
  }, [swCore, swLoading, swSpanMM, swWidthMM, swFaceMM, swCoreMM, swEfMPa, swSfMPa, swLoadN]);

  const copvRes = useMemo(() => {
    try {
      return runCopvWindingCalc({
        innerRadiusMm: copvRmm,
        cylinderLengthMm: copvLmm,
        polarBossRadiusMm: copvBossMm,
        operatingPressureMpa: copvPopMpa,
        burstSafetyFactor: copvSf,
        compositeFiberStrengthMpa: copvSigmaU,
        linerAndBossMassKg: copvLinerKg,
      });
    } catch {
      return null;
    }
  }, [copvRmm, copvLmm, copvBossMm, copvPopMpa, copvSf, copvSigmaU, copvLinerKg]);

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
    <div className="flex flex-col gap-2.5" data-composite-ply-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'draping'}
          onClick={() => setTab('draping')}
          cadTabId="composite-draping"
        >
          Draping
        </DockTab>
        <DockTab
          active={tab === 'clt'}
          onClick={() => setTab('clt')}
          cadTabId="composite-clt"
        >
          CLT
        </DockTab>
        <DockTab
          active={tab === 'sandwich-copv'}
          onClick={() => setTab('sandwich-copv')}
          cadTabId="composite-sandwich-copv"
        >
          Sandwich
        </DockTab>
      </DockTabs>

      {tab === 'draping' ? (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={drapeSubMode === 'suite' ? 'secondary' : 'outline'}
              onClick={() => setDrapeSubMode('suite')}
              data-cad-tab="cfrp-sub-suite"
            >
              Fairing Suite
            </Button>
            <Button
              type="button"
              size="xs"
              variant={drapeSubMode === 'kinematic-dxf' ? 'secondary' : 'outline'}
              onClick={() => setDrapeSubMode('kinematic-dxf')}
              data-cad-tab="cfrp-sub-kinematic-dxf"
            >
              Kinematic DXF
            </Button>
          </div>
          {drapeSubMode === 'kinematic-dxf' ? (
            <CfrpKinematicDxfSection />
          ) : (
          <>
          <div className="block-title">COMPOSITE CFRP · PLY LAYUP &amp; KINEMATIC DRAPING</div>

          <div className="flex flex-wrap gap-1">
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
              <div className="inspector-grid gap-y-1 text-[11px]">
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
                <div className="overflow-hidden rounded-md border border-[var(--line-soft)]">
                  <img
                    src={svgDataUri}
                    alt="Composite CFRP Draping Shear Heatmap and 2D CNC Flat Pattern"
                    className="block h-auto w-full"
                  />
                </div>
              )}

              <div className={`text-[11px] ${result.qualified ? 'text-emerald-400' : 'text-red-400'}`}>
                {result.qualified ? 'QUALIFIED' : 'CHECK FAILED'} · {result.activeDrape.elapsedMs.toFixed(1)} ms (&lt;500 ms) ·
                Area Err {result.activeDrape.areaConservationErrorPct.toFixed(2)}% (&lt;1%) · {result.validWatertightSolids}/
                {result.solidCount} NURBS Solids · {result.negativeControlsPassed}/2 Controls
              </div>
            </>
          )}
          </>
          )}
        </div>
      ) : tab === 'clt' ? (
        <div className="flex flex-col gap-2.5" data-composite-clt-panel="true">
          <InspectorSection title="Orthotropic Lamina &amp; Stacking Schedule">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Prepreg Composite System</span>
              <NativeSelect
                value={materialId}
                onChange={e => setMaterialId(e.target.value as CompositeLaminaMaterialId)}
                className="h-7 text-[11px]"
              >
                {COMPOSITE_LAMINA_OPTIONS.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Ply Stacking Sequence</span>
              <NativeSelect
                value={layupId}
                onChange={e => setLayupId(e.target.value as CompositeLayupPresetId)}
                className="h-7 text-[11px]"
              >
                {COMPOSITE_LAYUP_OPTIONS.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Ply t (mm)</span>
                <Input
                  type="number"
                  min="0.05"
                  max="1.0"
                  step="0.025"
                  value={plyThicknessMM}
                  onChange={e => setPlyThicknessMM(Math.max(0.05, Number(e.target.value) || 0.125))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Nx (N/mm)</span>
                <Input
                  type="number"
                  step="25"
                  value={nxNPerMM}
                  onChange={e => setNxNPerMM(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Ny (N/mm)</span>
                <Input
                  type="number"
                  step="25"
                  value={nyNPerMM}
                  onChange={e => setNyNPerMM(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>In-Plane Shear Nxy (N/mm)</span>
                <Input
                  type="number"
                  step="10"
                  value={nxyNPerMM}
                  onChange={e => setNxyNPerMM(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bending Mx (N·mm/mm)</span>
                <Input
                  type="number"
                  step="10"
                  value={mxNMMPerMM}
                  onChange={e => setMxNMMPerMM(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {cltResult && (
            <>
              <InspectorSection
                title="ABD Stiffness &amp; First-Ply Failure"
                meta={
                  <Badge
                    variant={cltResult.firstPlyFailureSafe ? 'secondary' : 'destructive'}
                    className="font-mono text-[10px]"
                  >
                    {cltResult.firstPlyFailureSafe
                      ? `FPF SAFE (${formatReserveFactor(cltResult.minTsaiWuReserveFactor)})`
                      : `FPF FAIL · Ply ${cltResult.criticalPlyIndex + 1}`}
                  </Badge>
                }
              >
                <MetricGrid>
                  <MetricCard
                    label="Effective Ex / Ey"
                    value={`${(cltResult.effectiveExMPa / 1000).toFixed(1)} / ${(cltResult.effectiveEyMPa / 1000).toFixed(1)} GPa`}
                    wide
                  />
                  <MetricCard
                    label="Shear Gxy / νxy"
                    value={`${(cltResult.effectiveGxyMPa / 1000).toFixed(1)} GPa · ${cltResult.effectiveNuXy.toFixed(2)}`}
                    wide
                  />
                  <MetricCard
                    label="Tsai-Wu Min RF"
                    value={formatReserveFactor(cltResult.minTsaiWuReserveFactor)}
                  />
                  <MetricCard
                    label="Tsai-Hill Min RF"
                    value={formatReserveFactor(cltResult.minTsaiHillReserveFactor)}
                  />
                  <MetricCard
                    label="Max-Stress RF"
                    value={formatReserveFactor(cltResult.minMaxStressReserveFactor)}
                  />
                  <MetricCard
                    label="Laminate Status"
                    value={`${cltResult.isSymmetric ? 'Sym' : 'Asym'} · ${cltResult.isBalanced ? 'Bal' : 'Unbal'} · ${cltResult.totalThicknessMM.toFixed(2)}mm`}
                    wide
                  />
                </MetricGrid>
              </InspectorSection>

              <InspectorSection title={`Ply-by-Ply Tsai-Wu Reserve (${cltResult.plyCount} plies)`}>
                <div className="flex flex-col gap-1">
                  {cltResult.plies.slice(0, 6).map(ply => (
                    <div
                      key={ply.plyIndex}
                      className="flex items-center justify-between rounded border border-[var(--line-soft)] bg-[var(--panel-2)] px-2 py-1 text-[10px]"
                    >
                      <span className="font-mono font-semibold text-[var(--ink)]">
                        Ply {ply.plyIndex + 1} ({ply.angleDeg}°)
                      </span>
                      <span className="font-mono text-[var(--muted)]">
                        σ1={ply.materialStressMPa[0].toFixed(0)} · σ2={ply.materialStressMPa[1].toFixed(0)} MPa · RF{' '}
                        {formatReserveFactor(ply.tsaiWuReserveFactor)}
                      </span>
                    </div>
                  ))}
                </div>
              </InspectorSection>
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-composite-sandwich-copv-panel="true">
          <InspectorSection
            title="Honeycomb / Foam Sandwich Panel"
            meta={
              swRes ? (
                <Badge
                  variant={swRes.governingSafetyFactor >= 1.5 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  SF {swRes.governingSafetyFactor.toFixed(2)}× · {SANDWICH_FAILURE_LABELS[swRes.governingFailureMode]}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Panel Preset
                <NativeSelect
                  aria-label="Sandwich Panel Preset"
                  value={swPresetId}
                  onChange={(e) => applySwPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {SANDWICH_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Core Material
                <NativeSelect
                  aria-label="Sandwich Core Material"
                  value={swCore}
                  onChange={(e) => setSwCore(e.target.value as SandwichCoreMaterialId)}
                  className="h-6 w-full text-[11px]"
                >
                  {SANDWICH_CORE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Loading Mode
                <NativeSelect
                  aria-label="Sandwich Loading Mode"
                  value={swLoading}
                  onChange={(e) => setSwLoading(e.target.value as SandwichLoadingKind)}
                  className="h-6 w-full text-[11px]"
                >
                  {SANDWICH_LOADING_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Span L (mm)
                  <Input
                    type="number"
                    min="80"
                    step="50"
                    value={swSpanMM}
                    onChange={(e) => setSwSpanMM(Math.max(80, Number(e.target.value) || 400))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Core c (mm)
                  <Input
                    type="number"
                    min="2"
                    step="2"
                    value={swCoreMM}
                    onChange={(e) => setSwCoreMM(Math.max(2, Number(e.target.value) || 12))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Skin tf (mm)
                  <Input
                    type="number"
                    min="0.2"
                    step="0.2"
                    value={swFaceMM}
                    onChange={(e) => setSwFaceMM(Math.max(0.2, Number(e.target.value) || 1))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Load P (N)
                  <Input
                    type="number"
                    min="20"
                    step="200"
                    value={swLoadN}
                    onChange={(e) => setSwLoadN(Math.max(20, Number(e.target.value) || 1000))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Width b (mm)
                  <Input
                    type="number"
                    min="20"
                    step="20"
                    value={swWidthMM}
                    onChange={(e) => setSwWidthMM(Math.max(20, Number(e.target.value) || 100))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {swRes && (
              <MetricGrid>
                <MetricCard
                  label="Deflection (Shear %)"
                  value={`${swRes.totalDeflectionMM.toFixed(2)} mm (${swRes.shearDeflectionPercent.toFixed(0)}%)`}
                  wide
                />
                <MetricCard
                  label="Stiffness Gain"
                  value={`${swRes.stiffnessGainVsMonolithicFaces.toFixed(0)}×`}
                />
                <MetricCard
                  label="Areal Weight"
                  value={`${swRes.arealWeightKgPerM2.toFixed(2)} kg/m²`}
                />
                <MetricCard
                  label="Skin σ / Core τ"
                  value={`${swRes.faceSheetStressMPa.toFixed(1)} / ${swRes.coreShearStressMPa.toFixed(2)} MPa`}
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>

          <InspectorSection
            title="COPV Filament Winding (Netting)"
            meta={
              copvRes ? (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  PV/W {copvRes.compositePerformanceFactorKm.toFixed(1)} km
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                COPV Vessel Preset
                <NativeSelect
                  aria-label="COPV Vessel Preset"
                  value={copvPresetId}
                  onChange={(e) => applyCopvPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {COPV_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Radius R (mm)
                  <Input
                    type="number"
                    min="30"
                    step="15"
                    value={copvRmm}
                    onChange={(e) => setCopvRmm(Math.max(30, Number(e.target.value) || 150))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Length (mm)
                  <Input
                    type="number"
                    min="100"
                    step="50"
                    value={copvLmm}
                    onChange={(e) => setCopvLmm(Math.max(100, Number(e.target.value) || 800))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  P_op (MPa)
                  <Input
                    type="number"
                    min="5"
                    step="5"
                    value={copvPopMpa}
                    onChange={(e) => setCopvPopMpa(Math.max(5, Number(e.target.value) || 35))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {copvRes && (
              <MetricGrid>
                <MetricCard
                  label="Wall (Helical + Hoop)"
                  value={`${copvRes.totalWallThicknessMm.toFixed(1)} mm (${copvRes.helicalLayerThicknessMm.toFixed(1)}+${copvRes.hoopLayerThicknessMm.toFixed(1)})`}
                  wide
                />
                <MetricCard
                  label="Geodesic Angle α"
                  value={`${copvRes.geodesicDomeAngleDeg.toFixed(1)}°`}
                />
                <MetricCard
                  label="Burst Pressure"
                  value={`${copvRes.designBurstPressureMpa.toFixed(0)} MPa`}
                />
                <MetricCard
                  label="Volume / Total Mass"
                  value={`${copvRes.internalVolumeLiters.toFixed(1)} L · ${copvRes.totalVesselMassKg.toFixed(1)} kg`}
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
