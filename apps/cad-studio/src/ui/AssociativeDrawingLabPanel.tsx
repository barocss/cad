import { useMemo, useState } from 'react';
import type { GdtFeatureKind, GdtMaterialModifier } from '@barocss/cad-cae/mechanical';
import {
  FLANGE_DRAWING_VARIANTS,
  buildAssociativeFlangeSheet,
  buildFlangeDrawingStudioDoc,
  runAssociativeDrawingStressSuite,
  type AssociativeDrawingStressReport,
  type FlangeDrawingVariant,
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
  GDT_FASTENER_TYPE_OPTIONS,
  GDT_FEATURE_KIND_OPTIONS,
  GDT_MODIFIER_OPTIONS,
  runGdtFastenerAllocationCalc,
  runGdtVirtualConditionCalc,
} from './gdtY145PanelModel';
import { LiveDrawingInterchangeSection } from './LiveDrawingInterchangeSection';
import { BrepRevisionDiffSection } from './BrepRevisionDiffSection';

export interface AssociativeDrawingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type DrawingLabTab = 'live-sheet' | 'drawing' | 'gdt-y145' | 'rev-diff';

export function AssociativeDrawingLabPanel({ doc, onCommit }: AssociativeDrawingLabPanelProps) {
  const [tab, setTab] = useState<DrawingLabTab>('live-sheet');
  const [variant, setVariant] = useState<FlangeDrawingVariant>(FLANGE_DRAWING_VARIANTS[1]);
  const [report, setReport] = useState<AssociativeDrawingStressReport | null>(null);

  // ASME Y14.5 Virtual Condition inputs
  const [featureKind, setFeatureKind] = useState<GdtFeatureKind>('internal');
  const [modifier, setModifier] = useState<GdtMaterialModifier>('MMC');
  const [nominalSizeMM, setNominalSizeMM] = useState<number>(10.0);
  const [upperDevMM, setUpperDevMM] = useState<number>(0.2);
  const [lowerDevMM, setLowerDevMM] = useState<number>(-0.05);
  const [geoTolMM, setGeoTolMM] = useState<number>(0.25);

  // ASME Y14.5 Floating / Fixed Fastener inputs
  const [fastenerType, setFastenerType] = useState<'floating' | 'fixed'>('fixed');
  const [clearanceHoleMM, setClearanceHoleMM] = useState<number>(9.0);
  const [fastenerMmcMM, setFastenerMmcMM] = useState<number>(8.0);
  const [clearanceSharePct, setClearanceSharePct] = useState<number>(40);

  const liveSheet = useMemo(() => buildAssociativeFlangeSheet(variant), [variant]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(liveSheet.svg)}`,
    [liveSheet.svg],
  );

  const vcResult = useMemo(() => {
    try {
      return runGdtVirtualConditionCalc({
        featureKind,
        nominalSizeMM,
        upperDevMM,
        lowerDevMM,
        geometricToleranceMM: geoTolMM,
        modifier,
      });
    } catch {
      return null;
    }
  }, [featureKind, nominalSizeMM, upperDevMM, lowerDevMM, geoTolMM, modifier]);

  const fastenerResult = useMemo(() => {
    try {
      return runGdtFastenerAllocationCalc({
        fastenerType,
        clearanceHoleMmcMM: clearanceHoleMM,
        fastenerMmcMM,
        clearanceSharePct,
      });
    } catch {
      return null;
    }
  }, [fastenerType, clearanceHoleMM, fastenerMmcMM, clearanceSharePct]);

  const loadVariant = (next: FlangeDrawingVariant) => {
    setVariant(next);
    onCommit(buildFlangeDrawingStudioDoc(next), true);
  };

  const runSuite = () => {
    onCommit(buildFlangeDrawingStudioDoc(variant), true);
    setReport(runAssociativeDrawingStressSuite());
  };

  return (
    <div className="flex flex-col gap-2.5" data-assoc-drawing-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'live-sheet'}
          onClick={() => setTab('live-sheet')}
          cadTabId="drawing-live-sheet"
        >
          Live
        </DockTab>
        <DockTab
          active={tab === 'drawing'}
          onClick={() => setTab('drawing')}
          cadTabId="drawing-sheet"
        >
          Flange
        </DockTab>
        <DockTab
          active={tab === 'gdt-y145'}
          onClick={() => setTab('gdt-y145')}
          cadTabId="drawing-gdt-y145"
        >
          GD&amp;T
        </DockTab>
        <DockTab
          active={tab === 'rev-diff'}
          onClick={() => setTab('rev-diff')}
          cadTabId="drawing-rev-diff"
        >
          Diff
        </DockTab>
      </DockTabs>

      {tab === 'live-sheet' ? (
        <LiveDrawingInterchangeSection doc={doc} />
      ) : tab === 'drawing' ? (
        <div className="flex flex-col gap-1.5">
          <div className="block-title">ASSOCIATIVE 2D DRAWING &amp; GD&amp;T</div>
          <div className="kv">
            <span>Active Flange</span>
            <span className="mono">
              Rev {liveSheet.rev} · {liveSheet.measuredWidthMM}×{liveSheet.measuredHeightMM} mm (Ø{liveSheet.pilotDiamMM})
            </span>
          </div>
          <div className="kv">
            <span>Section A-A</span>
            <span className="mono">
              {liveSheet.sectionAreaMM2} mm² · {liveSheet.sectionHatchLineCount} ISO hatches
            </span>
          </div>
          <div className="kv">
            <span>Views / GD&amp;T</span>
            <span className="mono">
              {liveSheet.viewCount} views · {liveSheet.resolvedDimensionCount} dims · {liveSheet.gdtFrameCount} FCF · {liveSheet.datumCount} datums
            </span>
          </div>

          <div className="mt-1 flex flex-wrap gap-1">
            {FLANGE_DRAWING_VARIANTS.slice(0, 3).map(v => (
              <Button
                key={v.rev}
                type="button"
                size="xs"
                variant={variant.rev === v.rev ? 'secondary' : 'outline'}
                onClick={() => loadVariant(v)}
              >
                {v.label}
              </Button>
            ))}
            <Button type="button" size="xs" variant="default" onClick={runSuite}>
              Run Associative Drawing Suite
            </Button>
          </div>

          <div className="mt-1 rounded border border-[var(--line-soft)] bg-white p-1">
            <img
              src={svgDataUri}
              alt={`Associative A3 2D drawing sheet Rev ${liveSheet.rev}`}
              className="block h-auto w-full"
            />
          </div>

          {report && (
            <div className="kv mt-1" data-assoc-drawing-lab-report="true">
              <span>Drawing Audit</span>
              <span className="mono">
                {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
              </span>
            </div>
          )}
        </div>
      ) : tab === 'rev-diff' ? (
        <BrepRevisionDiffSection doc={doc} onCommit={onCommit} />
      ) : (
        <div className="flex flex-col gap-2.5" data-gdt-y145-panel="true">
          <InspectorSection title="Feature of Size Virtual Condition">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Feature Kind</span>
              <NativeSelect
                value={featureKind}
                onChange={e => setFeatureKind(e.target.value as GdtFeatureKind)}
                className="h-7 text-[11px]"
              >
                {GDT_FEATURE_KIND_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Material Condition Modifier</span>
              <NativeSelect
                value={modifier}
                onChange={e => setModifier(e.target.value as GdtMaterialModifier)}
                className="h-7 text-[11px]"
              >
                {GDT_MODIFIER_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Nominal Ø (mm)</span>
                <Input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={nominalSizeMM}
                  onChange={e => setNominalSizeMM(Math.max(0.5, Number(e.target.value) || 10))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Geo Tol ⌖ (mm)</span>
                <Input
                  type="number"
                  min="0"
                  step="0.05"
                  value={geoTolMM}
                  onChange={e => setGeoTolMM(Math.max(0, Number(e.target.value) || 0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Upper Dev + (mm)</span>
                <Input
                  type="number"
                  step="0.05"
                  value={upperDevMM}
                  onChange={e => setUpperDevMM(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Lower Dev − (mm)</span>
                <Input
                  type="number"
                  step="0.05"
                  value={lowerDevMM}
                  onChange={e => setLowerDevMM(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {vcResult && (
              <MetricGrid>
                <MetricCard
                  label="Virtual Cond. VC"
                  value={`Ø ${vcResult.virtualConditionMM.toFixed(3)} mm`}
                />
                <MetricCard
                  label="Resultant Cond. RC"
                  value={`Ø ${vcResult.resultantConditionMM.toFixed(3)} mm`}
                />
                <MetricCard
                  label="MMC / LMC Size"
                  value={`${vcResult.mmcSizeMM.toFixed(2)} / ${vcResult.lmcSizeMM.toFixed(2)} mm`}
                  wide
                />
                <MetricCard
                  label="Max Bonus Tol."
                  value={`+${vcResult.maxBonusToleranceMM.toFixed(3)} mm`}
                />
                <MetricCard
                  label="Inner / Outer Env."
                  value={`${vcResult.innerBoundaryMM.toFixed(2)}–${vcResult.outerBoundaryMM.toFixed(2)}`}
                />
              </MetricGrid>
            )}
          </InspectorSection>

          <InspectorSection
            title="ASME Y14.5 Fastener Position Formula"
            meta={
              fastenerResult && (
                <Badge
                  variant={fastenerResult.guaranteedNoInterference ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {fastenerResult.guaranteedNoInterference ? '100% INTERCH.' : 'INTERFERENCE'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Fastener Assembly Type</span>
              <NativeSelect
                value={fastenerType}
                onChange={e => setFastenerType(e.target.value as 'floating' | 'fixed')}
                className="h-7 text-[11px]"
              >
                {GDT_FASTENER_TYPE_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Hole H_MMC</span>
                <Input
                  type="number"
                  min="1"
                  step="0.2"
                  value={clearanceHoleMM}
                  onChange={e => setClearanceHoleMM(Math.max(1, Number(e.target.value) || 9))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bolt F_MMC</span>
                <Input
                  type="number"
                  min="1"
                  step="0.2"
                  value={fastenerMmcMM}
                  onChange={e => setFastenerMmcMM(Math.max(1, Number(e.target.value) || 8))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              {fastenerType === 'fixed' && (
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Clear %</span>
                  <Input
                    type="number"
                    min="10"
                    max="90"
                    step="5"
                    value={clearanceSharePct}
                    onChange={e => setClearanceSharePct(Math.max(10, Math.min(90, Number(e.target.value) || 40)))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              )}
            </div>

            {fastenerResult && (
              <MetricGrid>
                <MetricCard
                  label="Clearance Hole ⌖Ⓜ"
                  value={`Ø ${fastenerResult.clearanceHolePositionTolAtMmcMM.toFixed(3)} mm`}
                />
                <MetricCard
                  label={fastenerType === 'fixed' ? 'Tapped Hole ⌖Ⓜ' : 'Mating Hole ⌖Ⓜ'}
                  value={`Ø ${fastenerResult.matingHolePositionTolAtMmcMM.toFixed(3)} mm`}
                />
                <MetricCard
                  label="Worst-Case Clearance (H − F)"
                  value={`${fastenerResult.worstCaseClearanceMM.toFixed(3)} mm`}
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
