import { useMemo, useState } from 'react';
import type {
  BusbarConductorId,
  EmiFieldMode,
  ShieldMetalPresetId,
} from '@barocss/cad-cae/multiphysics';
import {
  ECAD_MCAD_SCENARIOS,
  buildEcadMcadStudioDoc,
  evaluateEcadMcadLive,
  runEcadMcadHarnessStressSuite,
  type EcadMcadHarnessStressReport,
  type EcadScenarioSpec,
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
  BUSBAR_CONDUCTOR_OPTIONS,
  BUSBAR_FREQ_OPTIONS,
  PCB_COPPER_OZ_PRESETS,
  PCB_LAYER_OPTIONS,
  formatSkinDepth,
  runBusbarAmpacityCalc,
  runPcbTraceAmpacityCalc,
} from './ecadAmpacityPanelModel';
import {
  EMI_ENCLOSURE_PRESETS,
  EMI_FIELD_OPTIONS,
  EMI_MECHANISM_LABELS,
  EMI_METAL_OPTIONS,
  RF_LINE_PRESETS,
  RF_TOPOLOGY_OPTIONS,
  runEmiEnclosureShieldingCalc,
  runRfTransmissionLineCalc,
} from './ecadRfEmiPanelModel';
import { FdtdAntennaSection } from './FdtdAntennaSection';
import { KicadPcbSection } from './KicadPcbSection';
import { ConnectorCutoutSection } from './ConnectorCutoutSection';
import { EcadClearanceNailboardSection } from './EcadClearanceNailboardSection';

export interface EcadMcadHarnessLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type EcadLabTab = 'harness' | 'pcb-trace' | 'busbar' | 'rf-emi';
type HarnessSubMode = 'loom' | 'kicad' | 'panel-io' | 'nailboard';

export function EcadMcadHarnessLabPanel({ onCommit }: EcadMcadHarnessLabPanelProps) {
  const [tab, setTab] = useState<EcadLabTab>('harness');
  const [harnessSubMode, setHarnessSubMode] = useState<HarnessSubMode>('loom');
  const [scenario, setScenario] = useState<EcadScenarioSpec>(ECAD_MCAD_SCENARIOS[0]);
  const [report, setReport] = useState<EcadMcadHarnessStressReport | null>(null);

  // IPC-2221 PCB Copper Trace inputs
  const [pcbLayer, setPcbLayer] = useState<'external' | 'internal'>('external');
  const [copperOz, setCopperOz] = useState<number>(2);
  const [traceWidthMM, setTraceWidthMM] = useState<number>(2.0);
  const [traceCurrentA, setTraceCurrentA] = useState<number>(5.0);
  const [traceLengthMM, setTraceLengthMM] = useState<number>(80);
  const [maxTempRiseC, setMaxTempRiseC] = useState<number>(15);

  // Solid AC/DC Busbar Thermal + Short-Circuit inputs
  const [busConductor, setBusConductor] = useState<BusbarConductorId>('copper-c110');
  const [busWidthMM, setBusWidthMM] = useState<number>(40);
  const [busThicknessMM, setBusThicknessMM] = useState<number>(5);
  const [busLengthM, setBusLengthM] = useState<number>(1.0);
  const [busCurrentA, setBusCurrentA] = useState<number>(450);
  const [busFreqHz, setBusFreqHz] = useState<number>(60);
  const [busAmbientC, setBusAmbientC] = useState<number>(35);

  // RF Microstrip & Schelkunoff EMI Enclosure inputs
  const initRf = RF_LINE_PRESETS[0];
  const [rfPresetId, setRfPresetId] = useState<string>(initRf.id);
  const [rfTopology, setRfTopology] = useState<'microstrip' | 'stripline'>(initRf.topology);
  const [rfWidthMM, setRfWidthMM] = useState<number>(initRf.traceWidthMM);
  const [rfDielectricMM, setRfDielectricMM] = useState<number>(initRf.dielectricMM);
  const [rfEr, setRfEr] = useState<number>(initRf.relativePermittivity);
  const [rfTanD, setRfTanD] = useState<number>(initRf.lossTangent);
  const [rfFreqGHz, setRfFreqGHz] = useState<number>(initRf.frequencyGHz);

  const initEmi = EMI_ENCLOSURE_PRESETS[0];
  const [emiPresetId, setEmiPresetId] = useState<string>(initEmi.id);
  const [emiMetal, setEmiMetal] = useState<ShieldMetalPresetId>(initEmi.metal);
  const [emiField, setEmiField] = useState<EmiFieldMode>(initEmi.fieldMode);
  const [emiFreqMHz, setEmiFreqMHz] = useState<number>(initEmi.frequencyMHz);
  const [emiWallMM, setEmiWallMM] = useState<number>(initEmi.wallThicknessMM);
  const [emiSlotMM, setEmiSlotMM] = useState<number>(initEmi.slotLengthMM);
  const [emiSlotCount, setEmiSlotCount] = useState<number>(initEmi.slotCount);
  const [emiVentDiaMM, setEmiVentDiaMM] = useState<number>(initEmi.ventApertureMM);
  const [emiVentDepthMM, setEmiVentDepthMM] = useState<number>(initEmi.ventDepthMM);
  const [emiTargetDb, setEmiTargetDb] = useState<number>(initEmi.targetSeDb);

  const applyRfPreset = (id: string) => {
    setRfPresetId(id);
    const p = RF_LINE_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setRfTopology(p.topology);
    setRfWidthMM(p.traceWidthMM);
    setRfDielectricMM(p.dielectricMM);
    setRfEr(p.relativePermittivity);
    setRfTanD(p.lossTangent);
    setRfFreqGHz(p.frequencyGHz);
  };

  const applyEmiPreset = (id: string) => {
    setEmiPresetId(id);
    const p = EMI_ENCLOSURE_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setEmiMetal(p.metal);
    setEmiField(p.fieldMode);
    setEmiFreqMHz(p.frequencyMHz);
    setEmiWallMM(p.wallThicknessMM);
    setEmiSlotMM(p.slotLengthMM);
    setEmiSlotCount(p.slotCount);
    setEmiVentDiaMM(p.ventApertureMM);
    setEmiVentDepthMM(p.ventDepthMM);
    setEmiTargetDb(p.targetSeDb);
  };
  const [busSpacingMM, setBusSpacingMM] = useState<number>(50);
  const [busFaultKA, setBusFaultKA] = useState<number>(25);

  const live = useMemo(() => evaluateEcadMcadLive(scenario), [scenario]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.nailboardSvg)}`,
    [live.nailboardSvg],
  );

  const traceResult = useMemo(() => {
    try {
      return runPcbTraceAmpacityCalc({
        layer: pcbLayer,
        copperWeightOz: copperOz,
        traceWidthMM,
        currentA: traceCurrentA,
        traceLengthMM,
        maxTempRiseC,
      });
    } catch {
      return null;
    }
  }, [pcbLayer, copperOz, traceWidthMM, traceCurrentA, traceLengthMM, maxTempRiseC]);

  const busbarResult = useMemo(() => {
    try {
      return runBusbarAmpacityCalc({
        conductor: busConductor,
        widthMM: busWidthMM,
        thicknessMM: busThicknessMM,
        lengthM: busLengthM,
        currentA: busCurrentA,
        frequencyHz: busFreqHz,
        ambientTempC: busAmbientC,
        parallelSpacingMM: busSpacingMM,
        peakFaultCurrentKA: busFaultKA,
      });
    } catch {
      return null;
    }
  }, [
    busConductor,
    busWidthMM,
    busThicknessMM,
    busLengthM,
    busCurrentA,
    busFreqHz,
    busAmbientC,
    busSpacingMM,
    busFaultKA,
  ]);

  const rfResult = useMemo(() => {
    try {
      return runRfTransmissionLineCalc({
        topology: rfTopology,
        traceWidthMM: rfWidthMM,
        dielectricMM: rfDielectricMM,
        relativePermittivity: rfEr,
        lossTangent: rfTanD,
        frequencyGHz: rfFreqGHz,
      });
    } catch {
      return null;
    }
  }, [rfTopology, rfWidthMM, rfDielectricMM, rfEr, rfTanD, rfFreqGHz]);

  const emiResult = useMemo(() => {
    try {
      return runEmiEnclosureShieldingCalc({
        metal: emiMetal,
        fieldMode: emiField,
        frequencyMHz: emiFreqMHz,
        wallThicknessMM: emiWallMM,
        slotLengthMM: emiSlotMM,
        slotCount: emiSlotCount,
        ventApertureMM: emiVentDiaMM,
        ventDepthMM: emiVentDepthMM,
        targetSeDb: emiTargetDb,
      });
    } catch {
      return null;
    }
  }, [emiMetal, emiField, emiFreqMHz, emiWallMM, emiSlotMM, emiSlotCount, emiVentDiaMM, emiVentDepthMM, emiTargetDb]);

  const loadScenario = (next: EcadScenarioSpec) => {
    setScenario(next);
    onCommit(buildEcadMcadStudioDoc(next), true);
  };

  const runSuite = () => {
    onCommit(buildEcadMcadStudioDoc(scenario), true);
    setReport(runEcadMcadHarnessStressSuite());
  };

  return (
    <div className="flex flex-col gap-2.5" data-ecad-harness-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'harness'}
          onClick={() => setTab('harness')}
          cadTabId="ecad-harness"
        >
          Harness
        </DockTab>
        <DockTab
          active={tab === 'pcb-trace'}
          onClick={() => setTab('pcb-trace')}
          cadTabId="ecad-pcb-trace"
        >
          Trace
        </DockTab>
        <DockTab
          active={tab === 'busbar'}
          onClick={() => setTab('busbar')}
          cadTabId="ecad-busbar"
        >
          Bus
        </DockTab>
        <DockTab
          active={tab === 'rf-emi'}
          onClick={() => setTab('rf-emi')}
          cadTabId="ecad-rf-emi"
        >
          RF/EMI
        </DockTab>
      </DockTabs>

      {tab === 'harness' ? (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-4 gap-1">
            <Button
              type="button"
              size="xs"
              variant={harnessSubMode === 'loom' ? 'secondary' : 'outline'}
              onClick={() => setHarnessSubMode('loom')}
              data-cad-tab="ecad-sub-loom"
            >
              Loom
            </Button>
            <Button
              type="button"
              size="xs"
              variant={harnessSubMode === 'kicad' ? 'secondary' : 'outline'}
              onClick={() => setHarnessSubMode('kicad')}
              data-cad-tab="ecad-sub-kicad"
            >
              KiCad
            </Button>
            <Button
              type="button"
              size="xs"
              variant={harnessSubMode === 'panel-io' ? 'secondary' : 'outline'}
              onClick={() => setHarnessSubMode('panel-io')}
              data-cad-tab="ecad-sub-panel-io"
            >
              Panel
            </Button>
            <Button
              type="button"
              size="xs"
              variant={harnessSubMode === 'nailboard' ? 'secondary' : 'outline'}
              onClick={() => setHarnessSubMode('nailboard')}
              data-cad-tab="ecad-sub-nailboard"
            >
              Board
            </Button>
          </div>
          {harnessSubMode === 'kicad' ? (
            <KicadPcbSection onCommit={onCommit} />
          ) : harnessSubMode === 'panel-io' ? (
            <ConnectorCutoutSection onCommit={onCommit} />
          ) : harnessSubMode === 'nailboard' ? (
            <EcadClearanceNailboardSection />
          ) : (
            <>
              <div className="block-title">ECAD–MCAD &amp; WIRE HARNESS</div>
          <div className="kv">
            <span>Clearance</span>
            <span className="mono">
              {live.violatingRefDes.length === 0 ? 'PASS (0 clashes)' : `CLASH: ${live.violatingRefDes.join(', ')}`} · IDX {live.idxSync.changes.length} diffs
            </span>
          </div>
          <div className="kv">
            <span>Thermal Path</span>
            <span className="mono">
              Q1_FET {live.thermalMosfet.estimatedTempC}°C (Rth {live.thermalMosfet.rThermalCPerW} C/W · +{live.thermalMosfet.marginC}°C)
            </span>
          </div>
          <div className="kv">
            <span>3-Branch Loom</span>
            <span className="mono">
              {live.harness.totalExactLengthMM} mm (cut {live.harness.totalCutLengthMM} mm) · err {live.harness.maxLengthErrorMM} mm · {live.harness.bendRadiusViolations} viol
            </span>
          </div>

          <div className="mt-1 flex flex-wrap gap-1">
            {ECAD_MCAD_SCENARIOS.map(sc => (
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
              Run ECAD &amp; Harness Suite
            </Button>
          </div>

          <div className="mt-1 rounded border border-[var(--line-soft)] bg-[#0f172a] p-1">
            <img
              src={svgDataUri}
              alt={`2D harness nailboard drawing for ${scenario.label}`}
              className="block h-auto w-full"
            />
          </div>

          {report && (
            <div className="kv mt-1" data-ecad-harness-lab-report="true">
              <span>ECAD Audit</span>
              <span className="mono">
                {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
              </span>
            </div>
          )}
            </>
          )}
        </div>
      ) : tab === 'pcb-trace' ? (
        <div className="flex flex-col gap-2.5" data-ecad-pcb-trace-panel="true">
          <InspectorSection title="IPC-2221A Copper Trace Sizing">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>PCB Layer Location</span>
              <NativeSelect
                value={pcbLayer}
                onChange={e => setPcbLayer(e.target.value as 'external' | 'internal')}
                className="h-7 text-[11px]"
              >
                {PCB_LAYER_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] text-muted-foreground">Copper:</span>
              {PCB_COPPER_OZ_PRESETS.map(oz => (
                <Button
                  key={oz}
                  type="button"
                  size="xs"
                  variant={copperOz === oz ? 'secondary' : 'outline'}
                  onClick={() => setCopperOz(oz)}
                >
                  {oz} oz
                </Button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Current I (A)</span>
                <Input
                  type="number"
                  min="0.1"
                  step="0.5"
                  value={traceCurrentA}
                  onChange={e => setTraceCurrentA(Math.max(0.1, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Trace Width (mm)</span>
                <Input
                  type="number"
                  min="0.1"
                  step="0.25"
                  value={traceWidthMM}
                  onChange={e => setTraceWidthMM(Math.max(0.1, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Trace Length (mm)</span>
                <Input
                  type="number"
                  min="1"
                  step="10"
                  value={traceLengthMM}
                  onChange={e => setTraceLengthMM(Math.max(1, Number(e.target.value) || 50))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Max ΔT Limit (°C)</span>
                <Input
                  type="number"
                  min="2"
                  step="5"
                  value={maxTempRiseC}
                  onChange={e => setMaxTempRiseC(Math.max(2, Number(e.target.value) || 10))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {traceResult && (
            <InspectorSection
              title="IPC-2221 Thermal &amp; Voltage Drop"
              meta={
                <Badge
                  variant={traceResult.passesTempRiseLimit ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {traceResult.passesTempRiseLimit ? 'IPC PASS' : 'OVER ΔT'}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Predicted ΔT"
                  value={`+${traceResult.predictedTempRiseC.toFixed(1)} °C`}
                />
                <MetricCard
                  label="Min Req. Width"
                  value={`${traceResult.minRequiredWidthMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Allowable Current"
                  value={`${traceResult.allowableCurrentA.toFixed(2)} A`}
                />
                <MetricCard
                  label="Voltage Drop"
                  value={`${(traceResult.voltageDropV * 1000).toFixed(1)} mV`}
                />
                <MetricCard
                  label="Resistance / Joule Loss"
                  value={`${(traceResult.resistanceOhm * 1000).toFixed(1)} mΩ · ${traceResult.powerDissipationW.toFixed(2)} W`}
                  wide
                />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      ) : tab === 'busbar' ? (
        <div className="flex flex-col gap-2.5" data-ecad-busbar-panel="true">
          <InspectorSection title="Power Busbar Thermal &amp; Fault Force">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Busbar Conductor</span>
              <NativeSelect
                value={busConductor}
                onChange={e => setBusConductor(e.target.value as BusbarConductorId)}
                className="h-7 text-[11px]"
              >
                {BUSBAR_CONDUCTOR_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>AC / DC Frequency</span>
              <NativeSelect
                value={String(busFreqHz)}
                onChange={e => setBusFreqHz(Number(e.target.value) || 0)}
                className="h-7 text-[11px]"
              >
                {BUSBAR_FREQ_OPTIONS.map(opt => (
                  <option key={opt.value} value={String(opt.value)}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Width w (mm)</span>
                <Input
                  type="number"
                  min="10"
                  step="5"
                  value={busWidthMM}
                  onChange={e => setBusWidthMM(Math.max(10, Number(e.target.value) || 40))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Thick t (mm)</span>
                <Input
                  type="number"
                  min="1"
                  step="1"
                  value={busThicknessMM}
                  onChange={e => setBusThicknessMM(Math.max(1, Number(e.target.value) || 5))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Current (A)</span>
                <Input
                  type="number"
                  min="10"
                  step="50"
                  value={busCurrentA}
                  onChange={e => setBusCurrentA(Math.max(10, Number(e.target.value) || 200))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Run L (m)</span>
                <Input
                  type="number"
                  min="0.1"
                  step="0.25"
                  value={busLengthM}
                  onChange={e => setBusLengthM(Math.max(0.1, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Ambient (°C)</span>
                <Input
                  type="number"
                  min="0"
                  step="5"
                  value={busAmbientC}
                  onChange={e => setBusAmbientC(Number(e.target.value) || 35)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Fault (kA)</span>
                <Input
                  type="number"
                  min="1"
                  step="5"
                  value={busFaultKA}
                  onChange={e => setBusFaultKA(Math.max(1, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Parallel Phase Spacing d (mm)</span>
              <Input
                type="number"
                min="10"
                step="10"
                value={busSpacingMM}
                onChange={e => setBusSpacingMM(Math.max(10, Number(e.target.value) || 50))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </InspectorSection>

          {busbarResult && (
            <InspectorSection
              title="Steady-State Thermal &amp; Lorentz Force"
              meta={
                <Badge
                  variant={busbarResult.steadyStateTempC <= 95 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {busbarResult.steadyStateTempC.toFixed(1)} °C
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Temp Rise ΔT"
                  value={`+${busbarResult.temperatureRiseC.toFixed(1)} °C`}
                />
                <MetricCard
                  label="Current Density"
                  value={`${busbarResult.currentDensityAPerMM2.toFixed(2)} A/mm²`}
                />
                <MetricCard
                  label="Skin Depth / K_ac"
                  value={`${formatSkinDepth(busbarResult.skinDepthMM)} · ${busbarResult.acResistanceFactor.toFixed(2)}×`}
                  wide
                />
                <MetricCard
                  label="Joule Power Loss"
                  value={`${busbarResult.powerLossW.toFixed(1)} W`}
                />
                <MetricCard
                  label="Fault Force"
                  value={
                    busbarResult.shortCircuitForceNPerM != null
                      ? `${(busbarResult.shortCircuitForceNPerM / 1000).toFixed(2)} kN/m`
                      : '—'
                  }
                />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-ecad-rf-emi-panel="true">
          <InspectorSection
            title="RF Controlled-Impedance Line"
            meta={
              rfResult ? (
                <Badge
                  variant={
                    Math.abs(rfResult.characteristicImpedanceOhm - 50) <= 5
                      ? 'secondary'
                      : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  Z0 {rfResult.characteristicImpedanceOhm.toFixed(1)} Ω
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                RF Stackup Preset
                <NativeSelect
                  aria-label="RF Transmission Line Preset"
                  value={rfPresetId}
                  onChange={(e) => applyRfPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {RF_LINE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Topology
                <NativeSelect
                  aria-label="RF Line Topology"
                  value={rfTopology}
                  onChange={(e) => setRfTopology(e.target.value as 'microstrip' | 'stripline')}
                  className="h-6 w-full text-[11px]"
                >
                  {RF_TOPOLOGY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  W (mm)
                  <Input
                    type="number"
                    min="0.05"
                    step="0.02"
                    value={rfWidthMM}
                    onChange={(e) => setRfWidthMM(Math.max(0.05, Number(e.target.value) || 0.25))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  {rfTopology === 'stripline' ? 'b (mm)' : 'h (mm)'}
                  <Input
                    type="number"
                    min="0.05"
                    step="0.05"
                    value={rfDielectricMM}
                    onChange={(e) => setRfDielectricMM(Math.max(0.05, Number(e.target.value) || 0.2))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  f (GHz)
                  <Input
                    type="number"
                    min="0.1"
                    step="1"
                    value={rfFreqGHz}
                    onChange={(e) => setRfFreqGHz(Math.max(0.1, Number(e.target.value) || 1))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {rfResult && (
              <MetricGrid>
                <MetricCard
                  label="Effective ε_eff"
                  value={rfResult.effectivePermittivity.toFixed(2)}
                />
                <MetricCard
                  label="Prop. Delay"
                  value={`${rfResult.propagationDelayPsPerMM.toFixed(2)} ps/mm`}
                />
                <MetricCard
                  label="Total Loss (αc + αd)"
                  value={`${rfResult.totalLossDbPerM.toFixed(2)} dB/m (${rfResult.conductorLossDbPerM.toFixed(1)}+${rfResult.dielectricLossDbPerM.toFixed(1)})`}
                  wide
                />
                <MetricCard
                  label="Guided λg"
                  value={`${rfResult.guidedWavelengthMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Skin Depth δ"
                  value={`${rfResult.skinDepthUm.toFixed(2)} μm`}
                />
              </MetricGrid>
            )}
          </InspectorSection>

          <InspectorSection
            title="Schelkunoff EMI Enclosure SE"
            meta={
              emiResult ? (
                <Badge
                  variant={emiResult.meetsTarget ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {emiResult.overallShieldingDB.toFixed(1)} dB · {EMI_MECHANISM_LABELS[emiResult.governingMechanism]}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Enclosure Preset
                <NativeSelect
                  aria-label="EMI Enclosure Preset"
                  value={emiPresetId}
                  onChange={(e) => applyEmiPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {EMI_ENCLOSURE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Chassis Metal
                <NativeSelect
                  aria-label="EMI Chassis Metal"
                  value={emiMetal}
                  onChange={(e) => setEmiMetal(e.target.value as ShieldMetalPresetId)}
                  className="h-6 w-full text-[11px]"
                >
                  {EMI_METAL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Field Regime
                <NativeSelect
                  aria-label="EMI Field Regime"
                  value={emiField}
                  onChange={(e) => setEmiField(e.target.value as EmiFieldMode)}
                  className="h-6 w-full text-[11px]"
                >
                  {EMI_FIELD_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  f (MHz)
                  <Input
                    type="number"
                    min="1"
                    step="100"
                    value={emiFreqMHz}
                    onChange={(e) => setEmiFreqMHz(Math.max(1, Number(e.target.value) || 100))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Seam (mm)
                  <Input
                    type="number"
                    min="0"
                    step="2"
                    value={emiSlotMM}
                    onChange={(e) => setEmiSlotMM(Math.max(0, Number(e.target.value) || 0))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Wall (mm)
                  <Input
                    type="number"
                    min="0.1"
                    step="0.5"
                    value={emiWallMM}
                    onChange={(e) => setEmiWallMM(Math.max(0.1, Number(e.target.value) || 1))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {emiResult && (
              <MetricGrid>
                <MetricCard
                  label="Solid Wall SE"
                  value={`${emiResult.solidWall.totalSolidShieldingDB.toFixed(1)} dB`}
                />
                <MetricCard
                  label="Slot Leakage SE"
                  value={emiResult.worstSlotSeDB !== null ? `${emiResult.worstSlotSeDB.toFixed(1)} dB` : 'None'}
                />
                <MetricCard
                  label="Vent SE / Cutoff"
                  value={
                    emiResult.worstVentSeDB !== null && emiResult.worstVentCutoffFreqHz !== null
                      ? `${emiResult.worstVentSeDB.toFixed(1)} dB · ${(emiResult.worstVentCutoffFreqHz / 1e9).toFixed(1)} GHz`
                      : 'None'
                  }
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>

          <FdtdAntennaSection />
        </div>
      )}
    </div>
  );
}
