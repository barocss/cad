import { useMemo, useState } from 'react';
import type {
  FractureCrackGeometryKind,
  MeanStressCorrectionKind,
  PlateSupportKind,
  StrainRosetteKind,
} from '@barocss/cad-cae/structural';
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
import {
  ROSETTE_PRESETS,
  ROSETTE_TYPE_OPTIONS,
  STRESS_MATERIAL_PRESETS,
  STRESS_TENSOR_PRESETS,
  buildMohrCircle3DSvg,
  formatStressSafetyFactor,
  runStrainRosetteDecode,
  runStressTensorAnalysis,
} from './stressRosettePanelModel';
import {
  BREDT_TORSION_PRESETS,
  CURVED_BEAM_PRESETS,
  FLAT_PLATE_PRESETS,
  evaluateBredtTorsionPanel,
  evaluateCurvedBeamPanel,
  evaluateFlatPlatePanel,
  getBredtTorsionPreset,
  getCurvedBeamPreset,
  getFlatPlatePreset,
  type BredtTorsionPresetId,
  type CurvedBeamPresetId,
  type FlatPlatePresetId,
} from './platesCurvedBeamsPanelModel';
import { LiveHexFeaSection } from './LiveHexFeaSection';
import { Tet4WgslFeaSection } from './Tet4WgslFeaSection';
import { RainflowFatigueSection } from './RainflowFatigueSection';

export interface StructuralFeaLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type StructuralLabTab = 'fea' | 'fatigue-fracture' | 'stress-rosette' | 'plates-beams';
type FeaSubMode = 'scenarios' | 'live-hex' | 'tet4-wgsl';

export function StructuralFeaLabPanel({ doc, onCommit }: StructuralFeaLabPanelProps) {
  const [tab, setTab] = useState<StructuralLabTab>('fea');
  const [feaSubMode, setFeaSubMode] = useState<FeaSubMode>('scenarios');
  const [fatigueSubMode, setFatigueSubMode] = useState<'paris' | 'rainflow'>('paris');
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

  // 3D Stress Tensor & Strain-Gauge Rosette inputs
  const initStress = STRESS_TENSOR_PRESETS[0];
  const [stressPresetId, setStressPresetId] = useState<string>(initStress.id);
  const [stressMaterialId, setStressMaterialId] = useState<string>(initStress.materialId);
  const [sx, setSx] = useState<number>(initStress.tensor.sx);
  const [sy, setSy] = useState<number>(initStress.tensor.sy);
  const [sz, setSz] = useState<number>(initStress.tensor.sz);
  const [txy, setTxy] = useState<number>(initStress.tensor.txy);
  const [tyz, setTyz] = useState<number>(initStress.tensor.tyz);
  const [tzx, setTzx] = useState<number>(initStress.tensor.tzx);

  const initRosette = ROSETTE_PRESETS[0];
  const [rosettePresetId, setRosettePresetId] = useState<string>(initRosette.id);
  const [rosetteType, setRosetteType] = useState<StrainRosetteKind>(initRosette.rosetteType);
  const [rosetteMaterialId, setRosetteMaterialId] = useState<string>(initRosette.materialId);
  const [epsA, setEpsA] = useState<number>(initRosette.epsA_uE);
  const [epsB, setEpsB] = useState<number>(initRosette.epsB_uE);
  const [epsC, setEpsC] = useState<number>(initRosette.epsC_uE);

  // Roark Plates, Winkler-Bach Curved Beam & Bredt Torsion state (#3098)
  const initPlate = FLAT_PLATE_PRESETS[0];
  const [platePresetId, setPlatePresetId] = useState<FlatPlatePresetId>(initPlate.id);
  const [plateSupport, setPlateSupport] = useState<PlateSupportKind>(initPlate.spec.support);
  const [plateThickMM, setPlateThickMM] = useState<number>(initPlate.spec.thicknessMM);
  const [platePressMPa, setPlatePressMPa] = useState<number>(initPlate.spec.pressureMPa ?? 0.4);

  const initCurve = CURVED_BEAM_PRESETS[0];
  const [curvePresetId, setCurvePresetId] = useState<CurvedBeamPresetId>(initCurve.id);
  const [curveRiMM, setCurveRiMM] = useState<number>(initCurve.spec.innerRadiusMM);
  const [curveMomentNm, setCurveMomentNm] = useState<number>(initCurve.spec.bendingMomentNmm / 1000);
  const [curveAxialKN, setCurveAxialKN] = useState<number>((initCurve.spec.axialForceN ?? 0) / 1000);

  const initBredt = BREDT_TORSION_PRESETS[0];
  const [bredtPresetId, setBredtPresetId] = useState<BredtTorsionPresetId>(initBredt.id);
  const [bredtWallMM, setBredtWallMM] = useState<number>(initBredt.wallThicknessMM);
  const [bredtTorqueNm, setBredtTorqueNm] = useState<number>(initBredt.torqueNm);
  const [bredtLenMM, setBredtLenMM] = useState<number>(initBredt.lengthMM);

  const applyPlatePreset = (id: FlatPlatePresetId) => {
    const p = getFlatPlatePreset(id);
    setPlatePresetId(p.id);
    setPlateSupport(p.spec.support);
    setPlateThickMM(p.spec.thicknessMM);
    setPlatePressMPa(p.spec.pressureMPa ?? 0.35);
  };

  const applyCurvePreset = (id: CurvedBeamPresetId) => {
    const p = getCurvedBeamPreset(id);
    setCurvePresetId(p.id);
    setCurveRiMM(p.spec.innerRadiusMM);
    setCurveMomentNm(p.spec.bendingMomentNmm / 1000);
    setCurveAxialKN((p.spec.axialForceN ?? 0) / 1000);
  };

  const applyBredtPreset = (id: BredtTorsionPresetId) => {
    const p = getBredtTorsionPreset(id);
    setBredtPresetId(p.id);
    setBredtWallMM(p.wallThicknessMM);
    setBredtTorqueNm(p.torqueNm);
    setBredtLenMM(p.lengthMM);
  };

  const applyStressPreset = (id: string) => {
    setStressPresetId(id);
    const p = STRESS_TENSOR_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setStressMaterialId(p.materialId);
    setSx(p.tensor.sx);
    setSy(p.tensor.sy);
    setSz(p.tensor.sz);
    setTxy(p.tensor.txy);
    setTyz(p.tensor.tyz);
    setTzx(p.tensor.tzx);
  };

  const applyRosettePreset = (id: string) => {
    setRosettePresetId(id);
    const p = ROSETTE_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setRosetteType(p.rosetteType);
    setRosetteMaterialId(p.materialId);
    setEpsA(p.epsA_uE);
    setEpsB(p.epsB_uE);
    setEpsC(p.epsC_uE);
  };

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

  const stressReport = useMemo(() => {
    try {
      return runStressTensorAnalysis({ sx, sy, sz, txy, tyz, tzx }, stressMaterialId);
    } catch {
      return null;
    }
  }, [sx, sy, sz, txy, tyz, tzx, stressMaterialId]);

  const mohrSvgUri = useMemo(() => {
    if (!stressReport) return null;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildMohrCircle3DSvg(stressReport.result))}`;
  }, [stressReport]);

  const rosetteReport = useMemo(() => {
    try {
      return runStrainRosetteDecode({
        rosetteType,
        materialId: rosetteMaterialId,
        epsA_uE: epsA,
        epsB_uE: epsB,
        epsC_uE: epsC,
      });
    } catch {
      return null;
    }
  }, [rosetteType, rosetteMaterialId, epsA, epsB, epsC]);

  const plateRes = useMemo(() => {
    try {
      return evaluateFlatPlatePanel(
        platePresetId,
        plateSupport,
        Math.max(0.2, plateThickMM),
        Math.max(0.01, platePressMPa),
      );
    } catch {
      return null;
    }
  }, [platePresetId, plateSupport, plateThickMM, platePressMPa]);

  const curveRes = useMemo(() => {
    try {
      return evaluateCurvedBeamPanel(
        curvePresetId,
        Math.max(5, curveRiMM),
        curveMomentNm,
        curveAxialKN,
      );
    } catch {
      return null;
    }
  }, [curvePresetId, curveRiMM, curveMomentNm, curveAxialKN]);

  const bredtRes = useMemo(() => {
    try {
      const p = getBredtTorsionPreset(bredtPresetId);
      return evaluateBredtTorsionPanel(
        p,
        Math.max(0.3, bredtWallMM),
        Math.max(1, bredtTorqueNm),
        Math.max(50, bredtLenMM),
      );
    } catch {
      return null;
    }
  }, [bredtPresetId, bredtWallMM, bredtTorqueNm, bredtLenMM]);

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
          FEA
        </DockTab>
        <DockTab
          active={tab === 'fatigue-fracture'}
          onClick={() => setTab('fatigue-fracture')}
          cadTabId="structural-fatigue-fracture"
        >
          Fatigue
        </DockTab>
        <DockTab
          active={tab === 'stress-rosette'}
          onClick={() => setTab('stress-rosette')}
          cadTabId="structural-stress-rosette"
        >
          Stress
        </DockTab>
        <DockTab
          active={tab === 'plates-beams'}
          onClick={() => setTab('plates-beams')}
          cadTabId="structural-plates-beams"
        >
          Plates
        </DockTab>
      </DockTabs>

      {tab === 'fea' ? (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-3 gap-1">
            <Button
              type="button"
              size="xs"
              variant={feaSubMode === 'scenarios' ? 'secondary' : 'outline'}
              onClick={() => setFeaSubMode('scenarios')}
              data-cad-tab="fea-sub-scenarios"
            >
              Benchmarks
            </Button>
            <Button
              type="button"
              size="xs"
              variant={feaSubMode === 'live-hex' ? 'secondary' : 'outline'}
              onClick={() => setFeaSubMode('live-hex')}
              data-cad-tab="fea-sub-live-hex"
            >
              Live Hex
            </Button>
            <Button
              type="button"
              size="xs"
              variant={feaSubMode === 'tet4-wgsl' ? 'secondary' : 'outline'}
              onClick={() => setFeaSubMode('tet4-wgsl')}
              data-cad-tab="fea-sub-tet4-wgsl"
            >
              Tet4/WGSL
            </Button>
          </div>
          {feaSubMode === 'live-hex' ? (
            <LiveHexFeaSection doc={doc} />
          ) : feaSubMode === 'tet4-wgsl' ? (
            <Tet4WgslFeaSection />
          ) : (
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
          )}
        </div>
      ) : tab === 'fatigue-fracture' ? (
        <div className="flex flex-col gap-2.5" data-cad-panel="fatigue-fracture">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={fatigueSubMode === 'paris' ? 'secondary' : 'outline'}
              onClick={() => setFatigueSubMode('paris')}
              data-cad-tab="fatigue-sub-paris"
            >
              S-N &amp; Paris
            </Button>
            <Button
              type="button"
              size="xs"
              variant={fatigueSubMode === 'rainflow' ? 'secondary' : 'outline'}
              onClick={() => setFatigueSubMode('rainflow')}
              data-cad-tab="fatigue-sub-rainflow"
            >
              Rainflow
            </Button>
          </div>
          {fatigueSubMode === 'rainflow' ? (
            <RainflowFatigueSection />
          ) : (
          <>
          <InspectorSection title="ASTM E1049 Rainflow &amp; Paris Law Inputs">
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Alloy</span>
                <NativeSelect
                  value={alloyId}
                  onChange={(e) => setAlloyId(e.target.value)}
                  className="h-7 w-full text-[11px]"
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
                  className="h-7 w-full text-[11px]"
                >
                  {LOAD_SPECTRUM_PRESETS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Mean Stress</span>
                <NativeSelect
                  value={meanStressCorrection}
                  onChange={(e) => setMeanStressCorrection(e.target.value as MeanStressCorrectionKind)}
                  className="h-7 w-full text-[11px]"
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
                  className="h-7 w-full text-[11px]"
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
          </>
          )}
        </div>
      ) : tab === 'stress-rosette' ? (
        <div className="flex flex-col gap-2.5" data-stress-rosette-panel="true">
          <InspectorSection
            title="3D Cauchy Stress Tensor"
            meta={
              stressReport ? (
                <Badge
                  variant={stressReport.governingSafetyFactor >= 1.5 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {stressReport.governingLabel} {formatStressSafetyFactor(stressReport.governingSafetyFactor)}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Load Case Preset
                <NativeSelect
                  aria-label="3D Stress Load Case Preset"
                  value={stressPresetId}
                  onChange={(e) => applyStressPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {STRESS_TENSOR_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Material Failure Envelope
                <NativeSelect
                  aria-label="3D Stress Material Envelope"
                  value={stressMaterialId}
                  onChange={(e) => setStressMaterialId(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {STRESS_MATERIAL_PRESETS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  σx (MPa)
                  <Input
                    type="number"
                    aria-label="Normal stress sigma x MPa"
                    value={sx}
                    onChange={(e) => setSx(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  σy (MPa)
                  <Input
                    type="number"
                    aria-label="Normal stress sigma y MPa"
                    value={sy}
                    onChange={(e) => setSy(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  σz (MPa)
                  <Input
                    type="number"
                    aria-label="Normal stress sigma z MPa"
                    value={sz}
                    onChange={(e) => setSz(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  τxy (MPa)
                  <Input
                    type="number"
                    aria-label="Shear stress tau xy MPa"
                    value={txy}
                    onChange={(e) => setTxy(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  τyz (MPa)
                  <Input
                    type="number"
                    aria-label="Shear stress tau yz MPa"
                    value={tyz}
                    onChange={(e) => setTyz(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  τzx (MPa)
                  <Input
                    type="number"
                    aria-label="Shear stress tau zx MPa"
                    value={tzx}
                    onChange={(e) => setTzx(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {stressReport && (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Principals σ1 / σ2 / σ3"
                    value={`${stressReport.result.principalStresses[0].toFixed(1)} / ${stressReport.result.principalStresses[1].toFixed(1)} / ${stressReport.result.principalStresses[2].toFixed(1)} MPa`}
                    wide
                  />
                  <MetricCard
                    label="von Mises σvm"
                    value={`${stressReport.result.vonMisesStressMPa.toFixed(1)} MPa`}
                  />
                  <MetricCard
                    label="Max Shear τmax"
                    value={`${stressReport.result.maxShearStressMPa.toFixed(1)} MPa`}
                  />
                  <MetricCard
                    label="Triaxiality / Lode"
                    value={`${stressReport.result.triaxiality.toFixed(2)} · ${stressReport.result.lodeAngleDeg.toFixed(1)}°`}
                  />
                  <MetricCard
                    label={stressReport.material.kind === 'ductile' ? 'VM / Tresca SF' : 'Mod. Mohr / BCM SF'}
                    value={
                      stressReport.material.kind === 'ductile'
                        ? `${formatStressSafetyFactor(stressReport.result.vonMisesSafetyFactor)} / ${formatStressSafetyFactor(stressReport.result.trescaSafetyFactor)}`
                        : `${formatStressSafetyFactor(stressReport.result.modifiedMohrSafetyFactor)} / ${formatStressSafetyFactor(stressReport.result.brittleMohrCoulombSafetyFactor)}`
                    }
                  />
                </MetricGrid>
                {mohrSvgUri && (
                  <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)]">
                    <img
                      src={mohrSvgUri}
                      alt="3D Mohr circles plot for principal stresses"
                      className="block w-full"
                    />
                  </div>
                )}
              </>
            )}
          </InspectorSection>

          <InspectorSection
            title="Strain-Gauge Rosette Decoder"
            meta={
              rosetteReport?.yieldSafetyFactor ? (
                <Badge
                  variant={rosetteReport.yieldSafetyFactor >= 1.5 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  SF {formatStressSafetyFactor(rosetteReport.yieldSafetyFactor)}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Gauge Preset
                <NativeSelect
                  aria-label="Strain Rosette Preset"
                  value={rosettePresetId}
                  onChange={(e) => applyRosettePreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {ROSETTE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Rosette Geometry
                <NativeSelect
                  aria-label="Strain Rosette Geometry"
                  value={rosetteType}
                  onChange={(e) => setRosetteType(e.target.value as StrainRosetteKind)}
                  className="h-6 w-full text-[11px]"
                >
                  {ROSETTE_TYPE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Substrate Material
                <NativeSelect
                  aria-label="Strain Rosette Material"
                  value={rosetteMaterialId}
                  onChange={(e) => setRosetteMaterialId(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {STRESS_MATERIAL_PRESETS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  εA (με)
                  <Input
                    type="number"
                    aria-label="Gauge A microstrain"
                    value={epsA}
                    onChange={(e) => setEpsA(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  εB (με)
                  <Input
                    type="number"
                    aria-label="Gauge B microstrain"
                    value={epsB}
                    onChange={(e) => setEpsB(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  εC (με)
                  <Input
                    type="number"
                    aria-label="Gauge C microstrain"
                    value={epsC}
                    onChange={(e) => setEpsC(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {rosetteReport && (
              <MetricGrid>
                <MetricCard
                  label="Principal ε1 / ε2"
                  value={`${(rosetteReport.result.principalStrain1 * 1e6).toFixed(0)} / ${(rosetteReport.result.principalStrain2 * 1e6).toFixed(0)} με`}
                />
                <MetricCard
                  label="Principal Angle θp"
                  value={`${rosetteReport.result.principalAngleDeg.toFixed(1)}°`}
                />
                <MetricCard
                  label="Recovered σ1 / σ2"
                  value={`${rosetteReport.result.principalStress1MPa.toFixed(1)} / ${rosetteReport.result.principalStress2MPa.toFixed(1)} MPa`}
                  wide
                />
                <MetricCard
                  label="Plane-Stress σvm"
                  value={`${rosetteReport.result.vonMisesStressMPa.toFixed(1)} MPa`}
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-plates-beams-panel="true">
          <InspectorSection
            title="Roark Flat Plate Bending"
            meta={
              plateRes && (
                <Badge
                  variant={
                    plateRes.yieldSafetyFactor >= 1.5 && plateRes.validSmallDeflectionRegime
                      ? 'secondary'
                      : 'warn'
                  }
                  className="font-mono text-[10px]"
                >
                  SF {plateRes.yieldSafetyFactor.toFixed(2)}×
                </Badge>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Plate Preset
                <NativeSelect
                  aria-label="Flat Plate Preset"
                  value={platePresetId}
                  onChange={(e) => applyPlatePreset(e.target.value as FlatPlatePresetId)}
                  className="h-6 w-full text-[11px]"
                >
                  {FLAT_PLATE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="flex gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant={plateSupport === 'clamped' ? 'secondary' : 'outline'}
                  onClick={() => setPlateSupport('clamped')}
                  className="flex-1"
                >
                  Clamped
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={plateSupport === 'simply-supported' ? 'secondary' : 'outline'}
                  onClick={() => setPlateSupport('simply-supported')}
                  className="flex-1"
                >
                  Simply Supp.
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Thick t (mm)
                  <Input
                    type="number"
                    min="0.2"
                    step="1"
                    value={plateThickMM}
                    onChange={(e) => setPlateThickMM(Math.max(0.2, Number(e.target.value) || 5))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Pressure q (MPa)
                  <Input
                    type="number"
                    min="0.01"
                    step="0.05"
                    value={platePressMPa}
                    onChange={(e) => setPlatePressMPa(Math.max(0.01, Number(e.target.value) || 0.2))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>
            {plateRes && (
              <MetricGrid>
                <MetricCard
                  label="Max Defl w_max"
                  value={`${plateRes.maxDeflectionMM.toFixed(3)} mm`}
                />
                <MetricCard
                  label="Peak Bending σ"
                  value={`${plateRes.maxBendingStressMPa.toFixed(1)} MPa`}
                />
                <MetricCard
                  label="w/t Ratio · Loc"
                  value={`${plateRes.deflectionToThicknessRatio.toFixed(3)} · ${plateRes.peakStressLocation}`}
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>

          <InspectorSection
            title="Winkler-Bach Curved Beam"
            meta={
              curveRes && (
                <Badge
                  variant={curveRes.yieldSafetyFactor >= 1.5 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  K_i {curveRes.innerStressFactorKi.toFixed(2)}× · SF {curveRes.yieldSafetyFactor.toFixed(2)}
                </Badge>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Curved Member Preset
                <NativeSelect
                  aria-label="Curved Beam Preset"
                  value={curvePresetId}
                  onChange={(e) => applyCurvePreset(e.target.value as CurvedBeamPresetId)}
                  className="h-6 w-full text-[11px]"
                >
                  {CURVED_BEAM_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  r_i (mm)
                  <Input
                    type="number"
                    min="5"
                    step="5"
                    value={curveRiMM}
                    onChange={(e) => setCurveRiMM(Math.max(5, Number(e.target.value) || 40))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  M (N·m)
                  <Input
                    type="number"
                    step="250"
                    value={curveMomentNm}
                    onChange={(e) => setCurveMomentNm(Number(e.target.value) || 1000)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  F (kN)
                  <Input
                    type="number"
                    step="5"
                    value={curveAxialKN}
                    onChange={(e) => setCurveAxialKN(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>
            {curveRes && (
              <MetricGrid>
                <MetricCard
                  label="Inner / Outer σ"
                  value={`${curveRes.innerFiberStressMPa.toFixed(0)} / ${curveRes.outerFiberStressMPa.toFixed(0)} MPa`}
                  wide
                />
                <MetricCard
                  label="NA Shift e"
                  value={`${curveRes.eccentricityMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Straight σ_in"
                  value={`${curveRes.straightBeamInnerBendingMPa.toFixed(0)} MPa`}
                />
              </MetricGrid>
            )}
          </InspectorSection>

          <InspectorSection
            title="Bredt-Batho Thin-Walled Torsion"
            meta={
              bredtRes && (
                <Badge
                  variant={bredtRes.shearSafetyFactor >= 1.5 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  SF {bredtRes.shearSafetyFactor.toFixed(2)}× · {(bredtRes.totalTwistDeg ?? 0).toFixed(2)}°
                </Badge>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Closed-Cell Section Preset
                <NativeSelect
                  aria-label="Closed-Cell Torsion Preset"
                  value={bredtPresetId}
                  onChange={(e) => applyBredtPreset(e.target.value as BredtTorsionPresetId)}
                  className="h-6 w-full text-[11px]"
                >
                  {BREDT_TORSION_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Wall (mm)
                  <Input
                    type="number"
                    min="0.5"
                    step="0.5"
                    value={bredtWallMM}
                    onChange={(e) => setBredtWallMM(Math.max(0.5, Number(e.target.value) || 2))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  T (N·m)
                  <Input
                    type="number"
                    min="10"
                    step="100"
                    value={bredtTorqueNm}
                    onChange={(e) => setBredtTorqueNm(Math.max(10, Number(e.target.value) || 500))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Len (mm)
                  <Input
                    type="number"
                    min="50"
                    step="100"
                    value={bredtLenMM}
                    onChange={(e) => setBredtLenMM(Math.max(50, Number(e.target.value) || 1000))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>
            {bredtRes && (
              <MetricGrid>
                <MetricCard
                  label="Shear Stress τ"
                  value={`${bredtRes.maxShearStressMPa.toFixed(1)} MPa`}
                />
                <MetricCard
                  label="Shear Flow q"
                  value={`${bredtRes.shearFlowNPerMM.toFixed(1)} N/mm`}
                />
                <MetricCard
                  label="Torsion J"
                  value={`${(bredtRes.torsionalConstantJMM4 / 1e6).toFixed(2)}×10⁶ mm⁴`}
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
