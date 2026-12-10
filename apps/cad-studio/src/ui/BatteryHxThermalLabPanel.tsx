import { useMemo, useState } from 'react';
import type { BatteryCellChemistry, HeatExchangerLmtdSpec } from '@barocss/cad-cae/multiphysics';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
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

export interface BatteryHxThermalLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type ThermalTab = 'battery-pack' | 'heat-exchanger';

export function BatteryHxThermalLabPanel(_props: BatteryHxThermalLabPanelProps) {
  const [tab, setTab] = useState<ThermalTab>('battery-pack');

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

  return (
    <div className="flex flex-col gap-2.5" data-cad-panel="battery-hx-thermal">
      <DockTabs>
        <DockTab
          active={tab === 'battery-pack'}
          onClick={() => setTab('battery-pack')}
          cadTabId="thermal-battery-pack"
        >
          EV Battery Pack
        </DockTab>
        <DockTab
          active={tab === 'heat-exchanger'}
          onClick={() => setTab('heat-exchanger')}
          cadTabId="thermal-heat-exchanger"
        >
          Heat Exchanger LMTD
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
      ) : (
        <div className="flex flex-col gap-2.5" data-hx-lmtd-panel="true">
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
        </div>
      )}
    </div>
  );
}
