import { useMemo, useState } from 'react';
import type { SheetFormingMaterialId } from '@barocss/cad-cae/manufacturing';
import {
  SHEET_ENCLOSURE_PRESETS,
  buildSheetEnclosureStudioDoc,
  evaluateSheetEnclosureLive,
  runSheetMetalNestingStressSuite,
  type SheetEnclosurePreset,
  type SheetMetalNestingStressReport,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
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
  SHEET_FORMING_MATERIAL_OPTIONS,
  runSheetDeepDrawCalculation,
  runSheetSpringbackCalculation,
} from './sheetFormingPanelModel';
import { LiveSheetNestSection } from './LiveSheetNestSection';
import { PressBrakeSeqSection } from './PressBrakeSeqSection';
import { SheetBendTreeSection } from './SheetBendTreeSection';
import { SheetCornerReliefSection } from './SheetCornerReliefSection';

export interface SheetMetalNestingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type SheetLabTab = 'nesting' | 'springback' | 'deep-draw' | 'press-brake';
type NestSubMode = 'enclosure' | 'live-nest' | 'corner-relief';

export function SheetMetalNestingLabPanel({ onCommit }: SheetMetalNestingLabPanelProps) {
  const [tab, setTab] = useState<SheetLabTab>('nesting');
  const [nestSubMode, setNestSubMode] = useState<NestSubMode>('enclosure');
  const [brakeSubMode, setBrakeSubMode] = useState<'press-brake' | 'bend-tree'>('press-brake');
  const [preset, setPreset] = useState<SheetEnclosurePreset>(SHEET_ENCLOSURE_PRESETS[0]);
  const [report, setReport] = useState<SheetMetalNestingStressReport | null>(null);

  // Bend Springback & V-Die Press Brake inputs
  const [sbMaterial, setSbMaterial] = useState<SheetFormingMaterialId>('ss304-stainless');
  const [sbThicknessMM, setSbThicknessMM] = useState<number>(2.0);
  const [sbRadiusMM, setSbRadiusMM] = useState<number>(3.0);
  const [sbAngleDeg, setSbAngleDeg] = useState<number>(90);
  const [sbLengthMM, setSbLengthMM] = useState<number>(250);
  const [sbVDieFactor, setSbVDieFactor] = useState<number>(8);

  // Deep-Drawing Cup & LDR Multi-Stage Redraw inputs
  const [ddMaterial, setDdMaterial] = useState<SheetFormingMaterialId>('dc04-mild-steel');
  const [ddCupDiaMM, setDdCupDiaMM] = useState<number>(60);
  const [ddCupHeightMM, setDdCupHeightMM] = useState<number>(55);
  const [ddThicknessMM, setDdThicknessMM] = useState<number>(1.2);
  const [ddCornerRMM, setDdCornerRMM] = useState<number>(5.0);
  const [ddFlangeDiaMM, setDdFlangeDiaMM] = useState<number>(72);

  const live = useMemo(() => evaluateSheetEnclosureLive(preset), [preset]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.nestSvg)}`,
    [live.nestSvg],
  );

  const springbackResult = useMemo(() => {
    try {
      return runSheetSpringbackCalculation({
        material: sbMaterial,
        thicknessMM: sbThicknessMM,
        insideRadiusMM: sbRadiusMM,
        targetBendAngleDeg: sbAngleDeg,
        bendLengthMM: sbLengthMM,
        vDieFactor: sbVDieFactor,
      });
    } catch {
      return null;
    }
  }, [sbMaterial, sbThicknessMM, sbRadiusMM, sbAngleDeg, sbLengthMM, sbVDieFactor]);

  const deepDrawResult = useMemo(() => {
    try {
      return runSheetDeepDrawCalculation({
        material: ddMaterial,
        cupDiameterMM: ddCupDiaMM,
        cupHeightMM: ddCupHeightMM,
        thicknessMM: ddThicknessMM,
        bottomCornerRadiusMM: ddCornerRMM,
        flangeDiameterMM: ddFlangeDiaMM,
      });
    } catch {
      return null;
    }
  }, [ddMaterial, ddCupDiaMM, ddCupHeightMM, ddThicknessMM, ddCornerRMM, ddFlangeDiaMM]);

  const loadPreset = (next: SheetEnclosurePreset) => {
    setPreset(next);
    onCommit(buildSheetEnclosureStudioDoc(next), true);
  };

  const runSuite = () => {
    onCommit(buildSheetEnclosureStudioDoc(preset), true);
    setReport(runSheetMetalNestingStressSuite());
  };

  return (
    <div className="flex flex-col gap-2.5" data-sheet-nesting-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'nesting'}
          onClick={() => setTab('nesting')}
          cadTabId="sheet-nesting"
        >
          Nest
        </DockTab>
        <DockTab
          active={tab === 'springback'}
          onClick={() => setTab('springback')}
          cadTabId="sheet-springback"
        >
          Spring
        </DockTab>
        <DockTab
          active={tab === 'deep-draw'}
          onClick={() => setTab('deep-draw')}
          cadTabId="sheet-deep-draw"
        >
          Draw
        </DockTab>
        <DockTab
          active={tab === 'press-brake'}
          onClick={() => setTab('press-brake')}
          cadTabId="sheet-press-brake"
        >
          Brake
        </DockTab>
      </DockTabs>

      {tab === 'nesting' ? (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-3 gap-1">
            <Button
              type="button"
              size="xs"
              variant={nestSubMode === 'enclosure' ? 'secondary' : 'outline'}
              onClick={() => setNestSubMode('enclosure')}
              data-cad-tab="sheet-nest-enclosure"
            >
              Enclosure
            </Button>
            <Button
              type="button"
              size="xs"
              variant={nestSubMode === 'live-nest' ? 'secondary' : 'outline'}
              onClick={() => setNestSubMode('live-nest')}
              data-cad-tab="sheet-nest-live"
            >
              2D Nest
            </Button>
            <Button
              type="button"
              size="xs"
              variant={nestSubMode === 'corner-relief' ? 'secondary' : 'outline'}
              onClick={() => setNestSubMode('corner-relief')}
              data-cad-tab="sheet-nest-relief"
            >
              Relief
            </Button>
          </div>
          {nestSubMode === 'live-nest' ? (
            <LiveSheetNestSection />
          ) : nestSubMode === 'corner-relief' ? (
            <SheetCornerReliefSection />
          ) : (
        <div className="flex flex-col gap-2">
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

          <div className="mt-1 flex flex-wrap gap-1">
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

          <div className="mt-1 rounded border border-[var(--line-soft)] bg-[#0f172a] p-1">
            <img
              src={svgDataUri}
              alt={`2440x1220 mm laser nesting sheet ${live.nestUtilizationPct}% utilization`}
              className="block h-auto w-full"
            />
          </div>

          {report && (
            <div className="kv mt-1" data-sheet-nesting-lab-report="true">
              <span>Sheet Audit</span>
              <span className="mono">
                {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
              </span>
            </div>
          )}
        </div>
          )}
        </div>
      ) : tab === 'springback' ? (
        <div className="flex flex-col gap-2.5" data-sheet-springback-panel="true">
          <InspectorSection title="Gardiner Springback &amp; V-Die Press Brake">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Sheet Forming Alloy</span>
              <NativeSelect
                value={sbMaterial}
                onChange={e => setSbMaterial(e.target.value as SheetFormingMaterialId)}
                className="h-7 text-[11px]"
              >
                {SHEET_FORMING_MATERIAL_OPTIONS.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Thick t (mm)</span>
                <Input
                  type="number"
                  min="0.3"
                  step="0.5"
                  value={sbThicknessMM}
                  onChange={e => setSbThicknessMM(Math.max(0.3, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Inside Ri (mm)</span>
                <Input
                  type="number"
                  min="0.2"
                  step="0.5"
                  value={sbRadiusMM}
                  onChange={e => setSbRadiusMM(Math.max(0.2, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Target (°)</span>
                <Input
                  type="number"
                  min="10"
                  max="180"
                  step="5"
                  value={sbAngleDeg}
                  onChange={e => setSbAngleDeg(Math.min(180, Math.max(10, Number(e.target.value) || 90)))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bend Length L (mm)</span>
                <Input
                  type="number"
                  min="10"
                  step="25"
                  value={sbLengthMM}
                  onChange={e => setSbLengthMM(Math.max(10, Number(e.target.value) || 100))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>V-Die Opening (×t)</span>
                <Input
                  type="number"
                  min="5"
                  max="16"
                  step="1"
                  value={sbVDieFactor}
                  onChange={e => setSbVDieFactor(Math.max(5, Number(e.target.value) || 8))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {springbackResult && (
            <InspectorSection
              title="Springback Compensation &amp; Tonnage"
              meta={
                <Badge
                  variant={
                    springbackResult.passesMinBendRadius && !springbackResult.purelyElasticWarning
                      ? 'secondary'
                      : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  {springbackResult.purelyElasticWarning
                    ? 'ELASTIC ONLY'
                    : springbackResult.passesMinBendRadius
                      ? 'CRACK-SAFE'
                      : 'R < R_MIN'}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Overbend Angle"
                  value={`${springbackResult.requiredOverbendAngleDeg.toFixed(2)}°`}
                />
                <MetricCard
                  label="Springback Δθ"
                  value={`+${springbackResult.springbackAngleDeg.toFixed(2)}°`}
                />
                <MetricCard
                  label="Press Tonnage"
                  value={`${springbackResult.bendingTonnageMetricTonnes.toFixed(2)} t`}
                />
                <MetricCard
                  label="Springback Ks"
                  value={springbackResult.springbackFactorKs.toFixed(3)}
                />
                <MetricCard
                  label="Comp. Punch R"
                  value={`${springbackResult.compensatedPunchRadiusMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Min Bend R_min"
                  value={`${springbackResult.minBendRadiusMM.toFixed(2)} mm`}
                />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      ) : tab === 'deep-draw' ? (
        <div className="flex flex-col gap-2.5" data-sheet-deep-draw-panel="true">
          <InspectorSection title="Deep-Drawing Cup &amp; Multi-Stage Redraw">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Forming Sheet Alloy</span>
              <NativeSelect
                value={ddMaterial}
                onChange={e => setDdMaterial(e.target.value as SheetFormingMaterialId)}
                className="h-7 text-[11px]"
              >
                {SHEET_FORMING_MATERIAL_OPTIONS.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Cup Ø d (mm)</span>
                <Input
                  type="number"
                  min="10"
                  step="5"
                  value={ddCupDiaMM}
                  onChange={e => setDdCupDiaMM(Math.max(10, Number(e.target.value) || 40))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Height h (mm)</span>
                <Input
                  type="number"
                  min="5"
                  step="5"
                  value={ddCupHeightMM}
                  onChange={e => setDdCupHeightMM(Math.max(5, Number(e.target.value) || 30))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Thick t (mm)</span>
                <Input
                  type="number"
                  min="0.3"
                  step="0.2"
                  value={ddThicknessMM}
                  onChange={e => setDdThicknessMM(Math.max(0.3, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bottom Corner rc</span>
                <Input
                  type="number"
                  min="1"
                  step="1"
                  value={ddCornerRMM}
                  onChange={e => setDdCornerRMM(Math.max(1, Number(e.target.value) || 4))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Flange Ø df (mm)</span>
                <Input
                  type="number"
                  min={ddCupDiaMM}
                  step="4"
                  value={ddFlangeDiaMM}
                  onChange={e => setDdFlangeDiaMM(Math.max(ddCupDiaMM, Number(e.target.value) || ddCupDiaMM))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {deepDrawResult && (
            <InspectorSection
              title="Blank Sizing, LDR &amp; Press Schedule"
              meta={
                <Badge
                  variant={deepDrawResult.wallTearingSafetyFactor >= 1.2 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {deepDrawResult.stages.length} {deepDrawResult.stages.length === 1 ? 'DRAW' : 'STAGES'}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Blank Ø D0"
                  value={`${deepDrawResult.blankDiameterMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Total Draw Ratio"
                  value={`${deepDrawResult.totalDrawRatio.toFixed(2)} (LDR ${deepDrawResult.allowableFirstDrawLdr.toFixed(2)})`}
                  wide
                />
                <MetricCard
                  label="Press Tonnage"
                  value={`${deepDrawResult.totalPressTonnageMetricTonnes.toFixed(1)} t`}
                />
                <MetricCard
                  label="Wall Tear SF"
                  value={`${deepDrawResult.wallTearingSafetyFactor.toFixed(2)}×`}
                />
                <MetricCard
                  label="Blank Holder"
                  value={`${(deepDrawResult.blankHolderForceN / 1000).toFixed(1)} kN`}
                />
                <MetricCard
                  label="Single Draw?"
                  value={deepDrawResult.feasibleInSingleDraw ? 'Yes (1-Hit)' : `No (${deepDrawResult.stages.length} hits)`}
                />
              </MetricGrid>

              <div className="mt-2 flex flex-col gap-1">
                {deepDrawResult.stages.map(st => (
                  <div
                    key={st.stage}
                    className="flex items-center justify-between rounded border border-[var(--line-soft)] bg-[var(--panel-2)] px-2 py-1 text-[10px]"
                  >
                    <span className="font-mono font-semibold text-[var(--ink)]">
                      Stage {st.stage}: Ø{st.inputDiameterMM.toFixed(1)}→Ø{st.outputDiameterMM.toFixed(1)}
                    </span>
                    <span className="font-mono text-[var(--muted)]">
                      DR {st.drawRatio.toFixed(2)} · {(st.stageDrawForceN / 1000).toFixed(1)} kN
                      {st.annealRecommendedBeforeStage ? ' · Anneal' : ''}
                    </span>
                  </div>
                ))}
              </div>
            </InspectorSection>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={brakeSubMode === 'press-brake' ? 'secondary' : 'outline'}
              onClick={() => setBrakeSubMode('press-brake')}
              data-cad-tab="brake-sub-seq"
            >
              Press Brake
            </Button>
            <Button
              type="button"
              size="xs"
              variant={brakeSubMode === 'bend-tree' ? 'secondary' : 'outline'}
              onClick={() => setBrakeSubMode('bend-tree')}
              data-cad-tab="brake-sub-bend-tree"
            >
              Bend Tree
            </Button>
          </div>
          {brakeSubMode === 'bend-tree' ? (
            <SheetBendTreeSection />
          ) : (
            <PressBrakeSeqSection />
          )}
        </div>
      )}
    </div>
  );
}
