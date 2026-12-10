import { useMemo, useState } from 'react';
import type {
  BatteryCellChemistry,
  HeatExchangerLmtdSpec,
  HeatPipeFluid,
  HeatPipeWickType,
} from '@barocss/cad-cae/multiphysics';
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
  BATTERY_CHEMISTRY_OPTIONS,
  BATTERY_PACK_PRESETS,
  HX_ARRANGEMENT_OPTIONS,
  HX_PRESETS,
  runBatteryPackThermalCalc,
  runHeatExchangerLmtdCalc,
} from './batteryHxThermalPanelModel';
import {
  HEAT_PIPE_FLUID_OPTIONS,
  HEAT_PIPE_PRESETS,
  HEAT_PIPE_WICK_OPTIONS,
  TEC_PRESETS,
  evaluateHeatPipePanel,
  evaluateTecPanel,
  getHeatPipePreset,
  getTecPreset,
  type HeatPipePresetId,
  type TecPresetId,
} from './tecHeatPipePanelModel';
import { PheRadiationThermalSection } from './PheRadiationThermalSection';
import { ThermalLbmCfdSection } from './ThermalLbmCfdSection';
import { ThermalNtuNetSection } from './ThermalNtuNetSection';
import { ThermalRadTecSection } from './ThermalRadTecSection';

export interface BatteryHxThermalLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type ThermalTab = 'battery-pack' | 'heat-exchanger' | 'tec-pipe' | 'phe-rad';

export function BatteryHxThermalLabPanel(_props: BatteryHxThermalLabPanelProps) {
  const [tab, setTab] = useState<ThermalTab>('battery-pack');
  const [hxSubMode, setHxSubMode] = useState<'lmtd' | 'ntu-net' | 'thermal-cfd'>('lmtd');
  const [tecSubMode, setTecSubMode] = useState<'coupled' | 'rad-curve'>('coupled');

  // EV Battery Pack inputs
  const initBat = BATTERY_PACK_PRESETS[0];
  const [batPresetId, setBatPresetId] = useState<string>(initBat.id);
  const [chemistry, setChemistry] = useState<BatteryCellChemistry>(initBat.chemistry);
  const [seriesCount, setSeriesCount] = useState<number>(initBat.seriesCount);
  const [parallelCount, setParallelCount] = useState<number>(initBat.parallelCount);
  const [cellCapacityAh, setCellCapacityAh] = useState<number>(initBat.cellCapacityAh);
  const [cellMassKg, setCellMassKg] = useState<number>(initBat.cellMassKg);
  const [cellResistanceMohm, setCellResistanceMohm] = useState<number>(
    initBat.cellInternalResistanceOhm * 1000,
  );
  const [cRate, setCRate] = useState<number>(initBat.cRate);
  const [coolantInletC, setCoolantInletC] = useState<number>(initBat.coolantInletTempC);
  const [coolantFlowKgS, setCoolantFlowKgS] = useState<number>(initBat.coolantMassFlowKgS);
  const [packRthKW, setPackRthKW] = useState<number>(initBat.packThermalResistanceKW);
  const [durationS, setDurationS] = useState<number>(initBat.durationS);

  // Heat Exchanger LMTD inputs
  const initHx = HX_PRESETS[0];
  const [hxPresetId, setHxPresetId] = useState<string>(initHx.id);
  const [arrangement, setArrangement] = useState<HeatExchangerLmtdSpec['arrangement']>(
    initHx.arrangement,
  );
  const [hotInC, setHotInC] = useState<number>(initHx.hotInletTempC);
  const [hotOutC, setHotOutC] = useState<number>(initHx.hotOutletTempC);
  const [coldInC, setColdInC] = useState<number>(initHx.coldInletTempC);
  const [coldOutC, setColdOutC] = useState<number>(initHx.coldOutletTempC);
  const [heatDutyKw, setHeatDutyKw] = useState<number>(initHx.heatDutyKw);
  const [uClean, setUClean] = useState<number>(initHx.overallUValueWPerM2K);
  const [foulingM2KPerW, setFoulingM2KPerW] = useState<number>(initHx.foulingFactorM2KPerW);

  // Thermoelectric Peltier Cooler (TEC) & Heat Pipe inputs (#3088)
  const initTec = TEC_PRESETS[0];
  const [tecPresetId, setTecPresetId] = useState<TecPresetId>(initTec.id);
  const [tecCurrentA, setTecCurrentA] = useState<number>(initTec.currentA);
  const [tecLoadW, setTecLoadW] = useState<number>(initTec.coldSideLoadW);
  const [tecAmbientC, setTecAmbientC] = useState<number>(initTec.ambientTempC);
  const [tecHeatsinkKW, setTecHeatsinkKW] = useState<number>(initTec.heatsinkResistanceKPerW);

  const initPipe = HEAT_PIPE_PRESETS[0];
  const [pipePresetId, setPipePresetId] = useState<HeatPipePresetId>(initPipe.id);
  const [pipeFluid, setPipeFluid] = useState<HeatPipeFluid>(initPipe.input.fluid);
  const [pipeWick, setPipeWick] = useState<HeatPipeWickType>(initPipe.input.wickType);
  const [pipeLoadW, setPipeLoadW] = useState<number>(initPipe.input.appliedHeatLoadW);
  const [pipeTempC, setPipeTempC] = useState<number>(initPipe.input.operatingTempC);
  const [pipeOdMm, setPipeOdMm] = useState<number>(initPipe.input.outerDiameterMM);
  const [pipeTiltDeg, setPipeTiltDeg] = useState<number>(initPipe.input.tiltAngleDeg ?? 0);

  const applyTecPreset = (id: TecPresetId) => {
    const p = getTecPreset(id);
    setTecPresetId(p.id);
    setTecCurrentA(p.currentA);
    setTecLoadW(p.coldSideLoadW);
    setTecAmbientC(p.ambientTempC);
    setTecHeatsinkKW(p.heatsinkResistanceKPerW);
  };

  const applyPipePreset = (id: HeatPipePresetId) => {
    const p = getHeatPipePreset(id);
    setPipePresetId(p.id);
    setPipeFluid(p.input.fluid);
    setPipeWick(p.input.wickType);
    setPipeLoadW(p.input.appliedHeatLoadW);
    setPipeTempC(p.input.operatingTempC);
    setPipeOdMm(p.input.outerDiameterMM);
    setPipeTiltDeg(p.input.tiltAngleDeg ?? 0);
  };

  const applyBatPreset = (id: string) => {
    setBatPresetId(id);
    const p = BATTERY_PACK_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setChemistry(p.chemistry);
    setSeriesCount(p.seriesCount);
    setParallelCount(p.parallelCount);
    setCellCapacityAh(p.cellCapacityAh);
    setCellMassKg(p.cellMassKg);
    setCellResistanceMohm(p.cellInternalResistanceOhm * 1000);
    setCRate(p.cRate);
    setCoolantInletC(p.coolantInletTempC);
    setCoolantFlowKgS(p.coolantMassFlowKgS);
    setPackRthKW(p.packThermalResistanceKW);
    setDurationS(p.durationS);
  };

  const applyHxPreset = (id: string) => {
    setHxPresetId(id);
    const p = HX_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setArrangement(p.arrangement);
    setHotInC(p.hotInletTempC);
    setHotOutC(p.hotOutletTempC);
    setColdInC(p.coldInletTempC);
    setColdOutC(p.coldOutletTempC);
    setHeatDutyKw(p.heatDutyKw);
    setUClean(p.overallUValueWPerM2K);
    setFoulingM2KPerW(p.foulingFactorM2KPerW);
  };

  const batRes = useMemo(() => {
    try {
      return runBatteryPackThermalCalc({
        chemistry,
        seriesCount,
        parallelCount,
        cellCapacityAh,
        cellMassKg,
        cellInternalResistanceOhm: cellResistanceMohm / 1000,
        cRate,
        coolantInletTempC: coolantInletC,
        coolantMassFlowKgS: coolantFlowKgS,
        packThermalResistanceKW: packRthKW,
        durationS,
      });
    } catch {
      return null;
    }
  }, [
    chemistry,
    seriesCount,
    parallelCount,
    cellCapacityAh,
    cellMassKg,
    cellResistanceMohm,
    cRate,
    coolantInletC,
    coolantFlowKgS,
    packRthKW,
    durationS,
  ]);

  const hxRes = useMemo(() => {
    try {
      return runHeatExchangerLmtdCalc({
        arrangement,
        hotInletTempC: hotInC,
        hotOutletTempC: hotOutC,
        coldInletTempC: coldInC,
        coldOutletTempC: coldOutC,
        heatDutyKw,
        overallUValueWPerM2K: uClean,
        foulingFactorM2KPerW: foulingM2KPerW,
      });
    } catch {
      return null;
    }
  }, [arrangement, hotInC, hotOutC, coldInC, coldOutC, heatDutyKw, uClean, foulingM2KPerW]);

  const tecRes = useMemo(() => {
    try {
      const p = getTecPreset(tecPresetId);
      return evaluateTecPanel(
        p.datasheet,
        Math.max(0.1, tecCurrentA),
        Math.max(0, tecLoadW),
        tecAmbientC,
        Math.max(0.05, tecHeatsinkKW),
        p.maxHotSideTempC,
      );
    } catch {
      return null;
    }
  }, [tecPresetId, tecCurrentA, tecLoadW, tecAmbientC, tecHeatsinkKW]);

  const pipeRes = useMemo(() => {
    try {
      const base = getHeatPipePreset(pipePresetId).input;
      return evaluateHeatPipePanel({
        ...base,
        fluid: pipeFluid,
        wickType: pipeWick,
        appliedHeatLoadW: Math.max(1, pipeLoadW),
        operatingTempC: pipeTempC,
        outerDiameterMM: Math.max(4, pipeOdMm),
        tiltAngleDeg: pipeTiltDeg,
      });
    } catch {
      return null;
    }
  }, [pipePresetId, pipeFluid, pipeWick, pipeLoadW, pipeTempC, pipeOdMm, pipeTiltDeg]);

  return (
    <div className="flex flex-col gap-2.5" data-cad-panel="battery-hx-thermal">
      <DockTabs>
        <DockTab
          active={tab === 'battery-pack'}
          onClick={() => setTab('battery-pack')}
          cadTabId="thermal-battery-pack"
        >
          Battery
        </DockTab>
        <DockTab
          active={tab === 'heat-exchanger'}
          onClick={() => setTab('heat-exchanger')}
          cadTabId="thermal-heat-exchanger"
        >
          HX LMTD
        </DockTab>
        <DockTab
          active={tab === 'tec-pipe'}
          onClick={() => setTab('tec-pipe')}
          cadTabId="thermal-tec-pipe"
        >
          TEC/Pipe
        </DockTab>
        <DockTab
          active={tab === 'phe-rad'}
          onClick={() => setTab('phe-rad')}
          cadTabId="thermal-phe-rad"
        >
          PHE/Rad
        </DockTab>
      </DockTabs>

      {tab === 'battery-pack' ? (
        <div className="flex flex-col gap-2.5" data-battery-thermal-panel="true">
          <InspectorSection
            title="EV Pack Electro-Thermal &amp; Cold Plate"
            meta={
              batRes ? (
                <Badge
                  variant={batRes.withinOperatingWindow ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {batRes.withinOperatingWindow ? 'Window Safe' : 'Over-Temp'}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Pack Preset
                <NativeSelect
                  aria-label="Battery Pack Preset"
                  value={batPresetId}
                  onChange={(e) => applyBatPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {BATTERY_PACK_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Cell Chemistry
                <NativeSelect
                  aria-label="Battery Cell Chemistry"
                  value={chemistry}
                  onChange={(e) => setChemistry(e.target.value as BatteryCellChemistry)}
                  className="h-6 w-full text-[11px]"
                >
                  {BATTERY_CHEMISTRY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Series (Ns)
                  <Input
                    type="number"
                    min="1"
                    step="4"
                    value={seriesCount}
                    onChange={(e) => setSeriesCount(Math.max(1, Number(e.target.value) || 1))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Parallel (Np)
                  <Input
                    type="number"
                    min="1"
                    step="1"
                    value={parallelCount}
                    onChange={(e) => setParallelCount(Math.max(1, Number(e.target.value) || 1))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  C-Rate (C)
                  <Input
                    type="number"
                    min="0.2"
                    step="0.5"
                    value={cRate}
                    onChange={(e) => setCRate(Math.max(0.2, Number(e.target.value) || 1))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Cell Rdc (mΩ)
                  <Input
                    type="number"
                    min="0.1"
                    step="0.2"
                    value={cellResistanceMohm}
                    onChange={(e) => setCellResistanceMohm(Math.max(0.1, Number(e.target.value) || 1))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Flow (kg/s)
                  <Input
                    type="number"
                    min="0.02"
                    step="0.05"
                    value={coolantFlowKgS}
                    onChange={(e) => setCoolantFlowKgS(Math.max(0.02, Number(e.target.value) || 0.2))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Inlet (°C)
                  <Input
                    type="number"
                    step="2"
                    value={coolantInletC}
                    onChange={(e) => setCoolantInletC(Number(e.target.value) || 25)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {batRes && (
              <MetricGrid>
                <MetricCard
                  label="Pack Voltage / Energy"
                  value={`${batRes.packNominalVoltageV.toFixed(0)} V · ${batRes.packEnergyKwh.toFixed(1)} kWh`}
                  wide
                />
                <MetricCard
                  label="Pack Heat Q"
                  value={`${(batRes.totalPackHeatW / 1000).toFixed(2)} kW`}
                />
                <MetricCard
                  label="Coolant ΔT"
                  value={`${batRes.coolantDeltaTC.toFixed(1)} °C`}
                />
                <MetricCard
                  label="Max Cell Temp"
                  value={`${batRes.steadyStateMaxCellTempC.toFixed(1)} °C`}
                />
                <MetricCard
                  label="Runaway Margin"
                  value={`${batRes.thermalRunawayMarginC.toFixed(0)} °C`}
                />
                <MetricCard
                  label="Elec. Efficiency / Current"
                  value={`${(batRes.electricalEfficiency * 100).toFixed(1)}% · ${batRes.packCurrentA.toFixed(0)} A`}
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      ) : tab === 'heat-exchanger' ? (
        <div className="flex flex-col gap-2.5" data-hx-lmtd-panel="true">
          <div className="grid grid-cols-3 gap-1">
            <Button
              type="button"
              size="xs"
              variant={hxSubMode === 'lmtd' ? 'secondary' : 'outline'}
              onClick={() => setHxSubMode('lmtd')}
              data-cad-tab="hx-sub-lmtd"
            >
              LMTD
            </Button>
            <Button
              type="button"
              size="xs"
              variant={hxSubMode === 'ntu-net' ? 'secondary' : 'outline'}
              onClick={() => setHxSubMode('ntu-net')}
              data-cad-tab="hx-sub-ntu-net"
            >
              ε-NTU/Rth
            </Button>
            <Button
              type="button"
              size="xs"
              variant={hxSubMode === 'thermal-cfd' ? 'secondary' : 'outline'}
              onClick={() => setHxSubMode('thermal-cfd')}
              data-cad-tab="hx-sub-thermal-cfd"
            >
              3D/CFD
            </Button>
          </div>
          {hxSubMode === 'thermal-cfd' ? (
            <ThermalLbmCfdSection />
          ) : hxSubMode === 'ntu-net' ? (
            <ThermalNtuNetSection />
          ) : (
            <InspectorSection
            title="ASME TEMA Heat Exchanger LMTD"
            meta={
              hxRes ? (
                <Badge
                  variant={hxRes.meetsTemaFactorRule ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  F = {hxRes.correctionFactorF.toFixed(2)} {hxRes.meetsTemaFactorRule ? 'TEMA OK' : 'Cross Risk'}
                </Badge>
              ) : (
                <Badge variant="destructive" className="font-mono text-[10px]">
                  Temp Cross
                </Badge>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Exchanger Preset
                <NativeSelect
                  aria-label="Heat Exchanger Preset"
                  value={hxPresetId}
                  onChange={(e) => applyHxPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {HX_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Flow Arrangement
                <NativeSelect
                  aria-label="Heat Exchanger Flow Arrangement"
                  value={arrangement}
                  onChange={(e) =>
                    setArrangement(e.target.value as HeatExchangerLmtdSpec['arrangement'])
                  }
                  className="h-6 w-full text-[11px]"
                >
                  {HX_ARRANGEMENT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Hot In (°C)
                  <Input
                    type="number"
                    step="2"
                    value={hotInC}
                    onChange={(e) => setHotInC(Number(e.target.value) || 80)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Hot Out (°C)
                  <Input
                    type="number"
                    step="2"
                    value={hotOutC}
                    onChange={(e) => setHotOutC(Number(e.target.value) || 50)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Cold In (°C)
                  <Input
                    type="number"
                    step="2"
                    value={coldInC}
                    onChange={(e) => setColdInC(Number(e.target.value) || 20)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Cold Out (°C)
                  <Input
                    type="number"
                    step="2"
                    value={coldOutC}
                    onChange={(e) => setColdOutC(Number(e.target.value) || 40)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Duty Q (kW)
                  <Input
                    type="number"
                    min="1"
                    step="5"
                    value={heatDutyKw}
                    onChange={(e) => setHeatDutyKw(Math.max(1, Number(e.target.value) || 50))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  U Clean (W/m²K)
                  <Input
                    type="number"
                    min="20"
                    step="50"
                    value={uClean}
                    onChange={(e) => setUClean(Math.max(20, Number(e.target.value) || 500))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {hxRes && (
              <MetricGrid>
                <MetricCard label="Required Area" value={`${hxRes.requiredAreaM2.toFixed(2)} m²`} />
                <MetricCard label="LMTD ΔTlm" value={`${hxRes.lmtdK.toFixed(1)} K`} />
                <MetricCard
                  label="U Dirty / Fouling"
                  value={`${hxRes.effectiveUValueWPerM2K.toFixed(0)} W/m²K (+${hxRes.foulingOverSurfacePercent.toFixed(1)}%)`}
                  wide
                />
                <MetricCard label="Clean Area" value={`${hxRes.cleanAreaM2.toFixed(2)} m²`} />
                <MetricCard label="TEMA F-Factor" value={hxRes.correctionFactorF.toFixed(3)} />
              </MetricGrid>
            )}
          </InspectorSection>
          )}
        </div>
      ) : tab === 'tec-pipe' ? (
        <div className="flex flex-col gap-2.5" data-tec-heatpipe-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={tecSubMode === 'coupled' ? 'secondary' : 'outline'}
              onClick={() => setTecSubMode('coupled')}
              data-cad-tab="tec-sub-coupled"
            >
              TEC + Pipe
            </Button>
            <Button
              type="button"
              size="xs"
              variant={tecSubMode === 'rad-curve' ? 'secondary' : 'outline'}
              onClick={() => setTecSubMode('rad-curve')}
              data-cad-tab="tec-sub-rad-curve"
            >
              TEC / Rad
            </Button>
          </div>
          {tecSubMode === 'rad-curve' ? (
            <ThermalRadTecSection />
          ) : (
          <>
          <InspectorSection
            title="Peltier TEC + Coupled Heatsink"
            meta={
              tecRes && (
                <Badge
                  variant={tecRes.coupled.withinHotSideLimit ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {tecRes.coupled.withinHotSideLimit
                    ? `COP ${tecRes.coupled.cop.toFixed(2)}`
                    : 'OVER-TEMP'}
                </Badge>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                TEC Module Preset
                <NativeSelect
                  aria-label="TEC Module Preset"
                  value={tecPresetId}
                  onChange={(e) => applyTecPreset(e.target.value as TecPresetId)}
                  className="h-6 w-full text-[11px]"
                >
                  {TEC_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Drive I (A)
                  <Input
                    type="number"
                    min="0.1"
                    step="0.4"
                    value={tecCurrentA}
                    onChange={(e) => setTecCurrentA(Math.max(0.1, Number(e.target.value) || 2))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Cold Load (W)
                  <Input
                    type="number"
                    min="0"
                    step="2"
                    value={tecLoadW}
                    onChange={(e) => setTecLoadW(Math.max(0, Number(e.target.value) || 0))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Ambient (°C)
                  <Input
                    type="number"
                    step="2"
                    value={tecAmbientC}
                    onChange={(e) => setTecAmbientC(Number(e.target.value) || 25)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Sink R_hs (K/W)
                  <Input
                    type="number"
                    min="0.05"
                    step="0.05"
                    value={tecHeatsinkKW}
                    onChange={(e) => setTecHeatsinkKW(Math.max(0.05, Number(e.target.value) || 0.5))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {tecRes && (
              <MetricGrid>
                <MetricCard
                  label="Cold / Hot Side"
                  value={`${tecRes.coupled.coldSideTempC.toFixed(1)} / ${tecRes.coupled.hotSideTempC.toFixed(1)} °C`}
                  wide
                />
                <MetricCard label="Delta-T" value={`${tecRes.coupled.deltaTK.toFixed(1)} K`} />
                <MetricCard
                  label="Elec V / P"
                  value={`${tecRes.coupled.voltageV.toFixed(1)} V · ${tecRes.coupled.electricalPowerW.toFixed(1)} W`}
                  wide
                />
                <MetricCard
                  label="Hot Reject Q_h"
                  value={`${tecRes.coupled.hotSideRejectionW.toFixed(1)} W`}
                />
                <MetricCard label="Module ZT_ref" value={tecRes.params.ztAtRef.toFixed(2)} />
              </MetricGrid>
            )}
          </InspectorSection>

          <InspectorSection
            title="Heat Pipe 5-Limit Transport Solver"
            meta={
              pipeRes && (
                <Badge
                  variant={pipeRes.withinTransportLimits ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {pipeRes.withinTransportLimits
                    ? `SF ${pipeRes.safetyFactor.toFixed(2)}× · ${pipeRes.governingLimit}`
                    : `DRYOUT (${pipeRes.governingLimit})`}
                </Badge>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Heat Pipe Preset
                <NativeSelect
                  aria-label="Heat Pipe Preset"
                  value={pipePresetId}
                  onChange={(e) => applyPipePreset(e.target.value as HeatPipePresetId)}
                  className="h-6 w-full text-[11px]"
                >
                  {HEAT_PIPE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Working Fluid
                <NativeSelect
                  aria-label="Heat Pipe Working Fluid"
                  value={pipeFluid}
                  onChange={(e) => setPipeFluid(e.target.value as HeatPipeFluid)}
                  className="h-6 w-full text-[11px]"
                >
                  {HEAT_PIPE_FLUID_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Wick Structure
                <NativeSelect
                  aria-label="Heat Pipe Wick Structure"
                  value={pipeWick}
                  onChange={(e) => setPipeWick(e.target.value as HeatPipeWickType)}
                  className="h-6 w-full text-[11px]"
                >
                  {HEAT_PIPE_WICK_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Heat Load (W)
                  <Input
                    type="number"
                    min="1"
                    step="5"
                    value={pipeLoadW}
                    onChange={(e) => setPipeLoadW(Math.max(1, Number(e.target.value) || 30))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Op. Temp (°C)
                  <Input
                    type="number"
                    step="5"
                    value={pipeTempC}
                    onChange={(e) => setPipeTempC(Number(e.target.value) || 60)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Outer Ø (mm)
                  <Input
                    type="number"
                    min="4"
                    step="1"
                    value={pipeOdMm}
                    onChange={(e) => setPipeOdMm(Math.max(4, Number(e.target.value) || 8))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Tilt (° +up)
                  <Input
                    type="number"
                    min="-90"
                    max="90"
                    step="5"
                    value={pipeTiltDeg}
                    onChange={(e) => setPipeTiltDeg(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {pipeRes && (
              <MetricGrid>
                <MetricCard
                  label="Max Transport Q"
                  value={`${pipeRes.maxHeatTransportW.toFixed(1)} W`}
                />
                <MetricCard
                  label="Capillary Limit"
                  value={`${pipeRes.capillaryLimitW.toFixed(1)} W`}
                />
                <MetricCard
                  label="Thermal Drop / R"
                  value={`${pipeRes.temperatureDropC.toFixed(1)} °C · ${pipeRes.thermalResistanceKPerW.toFixed(3)} K/W`}
                  wide
                />
                <MetricCard
                  label="Eff. Axial k_eff"
                  value={`${(pipeRes.effectiveAxialConductivityWPerMK / 1000).toFixed(1)}k W/mK`}
                />
                <MetricCard
                  label="Boiling Limit"
                  value={`${pipeRes.boilingLimitW.toFixed(0)} W`}
                />
              </MetricGrid>
            )}
          </InspectorSection>
          </>
          )}
        </div>
      ) : (
        <PheRadiationThermalSection />
      )}
    </div>
  );
}
