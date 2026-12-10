import { useMemo, useState } from 'react';
import type { FractureCrackGeometryKind, MeanStressCorrectionKind } from '@barocss/cad-cae/structural';
import {
  STRUCTURAL_FEA_SCENARIOS,
  buildStructuralFeaStudioDoc,
  evaluateStructuralFeaLive,
  runStructuralFeaStressSuite,
  type StructuralFeaScenarioSpec,
  type StructuralFeaStressReport,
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
  CRACK_GEOMETRY_OPTIONS,
  FATIGUE_ALLOY_PRESETS,
  LOAD_SPECTRUM_PRESETS,
  MEAN_STRESS_OPTIONS,
  buildParisCrackGrowthSvg,
  formatCycleCount,
  runFatigueAndFractureAnalysis,
} from './structuralFatiguePanelModel';

export interface StructuralFeaLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type StructuralLabTab = 'fea' | 'fatigue-fracture';

export function StructuralFeaLabPanel({ onCommit }: StructuralFeaLabPanelProps) {
  const [tab, setTab] = useState<StructuralLabTab>('fea');
  const [scenario, setScenario] = useState<StructuralFeaScenarioSpec>(STRUCTURAL_FEA_SCENARIOS[0]);
  const [report, setReport] = useState<StructuralFeaStressReport | null>(null);

  // Fatigue & Fracture inputs
  const [alloyId, setAlloyId] = useState<string>('al-6061-t6');
  const [spectrumId, setSpectrumId] = useState<string>('gust-overload');
  const [scaleFactor, setScaleFactor] = useState<number>(1.0);
  const [meanStressCorrection, setMeanStressCorrection] = useState<MeanStressCorrectionKind>('goodman');
  const [crackGeometry, setCrackGeometry] = useState<FractureCrackGeometryKind>('single-edge-crack');
  const [initialCrackMM, setInitialCrackMM] = useState<number>(1.0);
  const [plateWidthMM, setPlateWidthMM] = useState<number>(40);
  const [cyclicMaxStressMPa, setCyclicMaxStressMPa] = useState<number>(120);

  const live = useMemo(() => evaluateStructuralFeaLive(scenario), [scenario]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.heatmapSvg)}`,
    [live.heatmapSvg],
  );

  const ffReport = useMemo(() => {
    try {
      return runFatigueAndFractureAnalysis({
        alloyId,
        spectrumId,
        scaleFactor,
        meanStressCorrection,
        crackGeometry,
        initialCrackMM,
        plateWidthMM,
        cyclicMaxStressMPa,
      });
    } catch {
      return null;
    }
  }, [
    alloyId,
    spectrumId,
    scaleFactor,
    meanStressCorrection,
    crackGeometry,
    initialCrackMM,
    plateWidthMM,
    cyclicMaxStressMPa,
  ]);

  const parisSvgUri = useMemo(() => {
    if (!ffReport) return null;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildParisCrackGrowthSvg(ffReport.fracture))}`;
  }, [ffReport]);

  const loadScenario = (next: StructuralFeaScenarioSpec) => {
    setScenario(next);
    onCommit(buildStructuralFeaStudioDoc(next), true);
  };

  const runSuite = () => {
    onCommit(buildStructuralFeaStudioDoc(scenario), true);
    setReport(runStructuralFeaStressSuite());
  };

  return (
    <div className="flex flex-col gap-2.5" data-structural-fea-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'fea'}
          onClick={() => setTab('fea')}
          cadTabId="structural-fea"
        >
          Matrix-Free FEA
        </DockTab>
        <DockTab
          active={tab === 'fatigue-fracture'}
          onClick={() => setTab('fatigue-fracture')}
          cadTabId="structural-fatigue-fracture"
        >
          Fatigue &amp; Fracture
        </DockTab>
      </DockTabs>

      {tab === 'fea' ? (
        <InspectorSection title="Matrix-Free Structural FEA">
          <MetricGrid>
            <MetricCard
              label="Mesh &amp; Solver"
              value={`${live.elementCount} H8 · ${live.dofCount.toLocaleString()} DOF (${live.solveTimeMs} ms)`}
              wide
            />
            <MetricCard label="Max Von Mises" value={`${live.maxVonMisesMPa} MPa`} />
            <MetricCard label="Min Safety / δ" value={`SF ${live.minSafetyFactor} · ${live.maxDisplacementMM} mm`} />
            <MetricCard
              label="Equilibrium"
              value={`${live.converged ? 'CONVERGED' : 'DIVERGED'} · |ΣF| ${live.reactionBalanceErrN} N`}
              wide
            />
          </MetricGrid>

          <div className="flex flex-wrap gap-1">
            {STRUCTURAL_FEA_SCENARIOS.map((sc) => (
              <Button
                key={sc.id}
                type="button"
                size="xs"
                variant={scenario.id === sc.id ? 'secondary' : 'outline'}
                onClick={() => loadScenario(sc)}
              >
                {sc.label}
              </Button>
            ))}
            <Button type="button" size="xs" variant="default" onClick={runSuite}>
              Run FEA Suite
            </Button>
          </div>

          <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)] p-1">
            <img
              src={svgDataUri}
              alt={`Von Mises stress and safety factor heatmap for ${scenario.label}`}
              className="block w-full"
            />
          </div>

          {report && (
            <div data-structural-fea-lab-report="true">
              <MetricCard
                label="FEA Audit"
                value={`${report.qualified ? 'QUALIFIED' : 'FAILED'} · ${report.summary}`}
                wide
              />
            </div>
          )}
        </InspectorSection>
      ) : (
        <div className="flex flex-col gap-2.5" data-cad-panel="fatigue-fracture">
          <InspectorSection title="ASTM E1049 Rainflow &amp; Paris Law Inputs">
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Alloy</span>
                <NativeSelect
                  value={alloyId}
                  onChange={(e) => setAlloyId(e.target.value)}
                  className="h-7 text-[11px]"
                >
                  {FATIGUE_ALLOY_PRESETS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Load Spectrum</span>
                <NativeSelect
                  value={spectrumId}
                  onChange={(e) => setSpectrumId(e.target.value)}
                  className="h-7 text-[11px]"
                >
                  {LOAD_SPECTRUM_PRESETS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Mean Stress</span>
                <NativeSelect
                  value={meanStressCorrection}
                  onChange={(e) => setMeanStressCorrection(e.target.value as MeanStressCorrectionKind)}
                  className="h-7 text-[11px]"
                >
                  {MEAN_STRESS_OPTIONS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Crack Mode</span>
                <NativeSelect
                  value={crackGeometry}
                  onChange={(e) => setCrackGeometry(e.target.value as FractureCrackGeometryKind)}
                  className="h-7 text-[11px]"
                >
                  {CRACK_GEOMETRY_OPTIONS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Load Scale</span>
                <Input
                  type="number"
                  min="0.2"
                  step="0.1"
                  value={scaleFactor}
                  onChange={(e) => setScaleFactor(Math.max(0.2, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>σ_max (MPa)</span>
                <Input
                  type="number"
                  min="10"
                  step="10"
                  value={cyclicMaxStressMPa}
                  onChange={(e) => setCyclicMaxStressMPa(Math.max(10, Number(e.target.value) || 100))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Initial Crack a₀ (mm)</span>
                <Input
                  type="number"
                  min="0.1"
                  step="0.25"
                  value={initialCrackMM}
                  onChange={(e) => setInitialCrackMM(Math.max(0.1, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Plate Width W (mm)</span>
                <Input
                  type="number"
                  min="5"
                  step="5"
                  value={plateWidthMM}
                  onChange={(e) => setPlateWidthMM(Math.max(5, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {ffReport && (
            <>
              <InspectorSection
                title="Rainflow &amp; Miner Fatigue Life"
                meta={
                  <Badge
                    variant={ffReport.fatigue.blocksToFailure >= 1e4 ? 'secondary' : 'destructive'}
                    className="font-mono text-[10px]"
                  >
                    {formatCycleCount(ffReport.fatigue.blocksToFailure)} blocks
                  </Badge>
                }
              >
                <MetricGrid>
                  <MetricCard
                    label="Miner Damage / Block"
                    value={ffReport.fatigue.damagePerBlock.toExponential(2)}
                  />
                  <MetricCard
                    label="Peak Eq. Stress"
                    value={`${ffReport.fatigue.maxEquivalentAmplitudeMPa.toFixed(1)} MPa`}
                  />
                </MetricGrid>
              </InspectorSection>

              <InspectorSection
                title="Paris Law Crack Growth"
                meta={
                  <Badge
                    variant={ffReport.fracture.fractureSafetyFactor >= 1.5 ? 'secondary' : 'destructive'}
                    className="font-mono text-[10px]"
                  >
                    KI SF {ffReport.fracture.fractureSafetyFactor.toFixed(2)}×
                  </Badge>
                }
              >
                <MetricGrid>
                  <MetricCard
                    label="Cycles a₀ → ac"
                    value={formatCycleCount(ffReport.fracture.cyclesToFailure)}
                  />
                  <MetricCard
                    label="Critical Crack ac"
                    value={`${ffReport.fracture.criticalCrackLengthMM.toFixed(2)} mm`}
                  />
                  <MetricCard
                    label="Initial KI / KIc"
                    value={`${ffReport.fracture.initialKI_MPaSqrtM.toFixed(1)} / ${ffReport.alloy.fractureToughnessMPaSqrtM} MPa√m`}
                    wide
                  />
                </MetricGrid>

                {parisSvgUri && (
                  <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)]">
                    <img
                      src={parisSvgUri}
                      alt="Paris law crack length versus fatigue cycles curve"
                      className="block w-full"
                    />
                  </div>
                )}
              </InspectorSection>
            </>
          )}
        </div>
      )}
    </div>
  );
}
