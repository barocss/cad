import { useMemo, useState } from 'react';
import type { BusbarConductorId } from '@barocss/cad-cae/multiphysics';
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

export interface EcadMcadHarnessLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type EcadLabTab = 'harness' | 'pcb-trace' | 'busbar';

export function EcadMcadHarnessLabPanel({ onCommit }: EcadMcadHarnessLabPanelProps) {
  const [tab, setTab] = useState<EcadLabTab>('harness');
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
          IPC-2221 Trace
        </DockTab>
        <DockTab
          active={tab === 'busbar'}
          onClick={() => setTab('busbar')}
          cadTabId="ecad-busbar"
        >
          Busbar
        </DockTab>
      </DockTabs>

      {tab === 'harness' ? (
        <div className="flex flex-col gap-2">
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
      ) : (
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
      )}
    </div>
  );
}
