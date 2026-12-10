import { useMemo, useState } from 'react';
import type { BusbarMaterial } from '@barocss/cad-cae/multiphysics';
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
  BUSBAR_MATERIAL_OPTIONS,
  BUSBAR_SC_PRESETS,
  MOSFET_PRESETS,
  VACUUM_PRESETS,
  evaluateBusbarScPanel,
  evaluateMosfetPanel,
  evaluateVacuumPanel,
  getBusbarScPreset,
  getMosfetPreset,
  getVacuumPreset,
  type BusbarScPresetId,
  type MosfetPresetId,
  type VacuumPresetId,
} from './powerVacuumPanelModel';
import { PneumaticBlowdownSection } from './PneumaticBlowdownSection';

export interface PowerVacuumLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type PowerVacTab = 'mosfet' | 'busbar-sc' | 'vacuum' | 'pneumatic';

export function PowerVacuumLabPanel(_props: PowerVacuumLabPanelProps) {
  const [tab, setTab] = useState<PowerVacTab>('mosfet');

  // SiC MOSFET Switching & Thermal state
  const initMos = MOSFET_PRESETS[0];
  const [mosPresetId, setMosPresetId] = useState<MosfetPresetId>(initMos.id);
  const [mosVdc, setMosVdc] = useState<number>(initMos.input.dcBusVoltageV);
  const [mosIrms, setMosIrms] = useState<number>(initMos.input.rmsSwitchCurrentA);
  const [mosFkhz, setMosFkhz] = useState<number>(initMos.input.switchingFrequencyKhz);
  const [mosRsa, setMosRsa] = useState<number>(initMos.input.rThetaSaCPerW);

  // IEC 60865 Busbar Short-Circuit state
  const initBus = BUSBAR_SC_PRESETS[0];
  const [busPresetId, setBusPresetId] = useState<BusbarScPresetId>(initBus.id);
  const [busMat, setBusMat] = useState<BusbarMaterial>(initBus.input.material);
  const [busIk3Ka, setBusIk3Ka] = useState<number>(initBus.input.initialSymmetricalFaultKa);
  const [busSpacingM, setBusSpacingM] = useState<number>(initBus.input.phaseSpacingM);
  const [busSpanM, setBusSpanM] = useState<number>(initBus.input.supportSpanM);

  // Vacuum Chamber Conductance & Pump-Down state
  const initVac = VACUUM_PRESETS[0];
  const [vacPresetId, setVacPresetId] = useState<VacuumPresetId>(initVac.id);
  const [vacTubeDiaMm, setVacTubeDiaMm] = useState<number>(Math.round(initVac.tube.diameterM * 1000));
  const [vacTubeLenMm, setVacTubeLenMm] = useState<number>(Math.round(initVac.tube.lengthM * 1000));
  const [vacVolL, setVacVolL] = useState<number>(initVac.chamber.chamberVolumeL);
  const [vacPumpLs, setVacPumpLs] = useState<number>(initVac.chamber.pumpSpeedLs);

  const selectMosPreset = (id: MosfetPresetId) => {
    const p = getMosfetPreset(id);
    setMosPresetId(p.id);
    setMosVdc(p.input.dcBusVoltageV);
    setMosIrms(p.input.rmsSwitchCurrentA);
    setMosFkhz(p.input.switchingFrequencyKhz);
    setMosRsa(p.input.rThetaSaCPerW);
  };

  const selectBusPreset = (id: BusbarScPresetId) => {
    const p = getBusbarScPreset(id);
    setBusPresetId(p.id);
    setBusMat(p.input.material);
    setBusIk3Ka(p.input.initialSymmetricalFaultKa);
    setBusSpacingM(p.input.phaseSpacingM);
    setBusSpanM(p.input.supportSpanM);
  };

  const selectVacPreset = (id: VacuumPresetId) => {
    const p = getVacuumPreset(id);
    setVacPresetId(p.id);
    setVacTubeDiaMm(Math.round(p.tube.diameterM * 1000));
    setVacTubeLenMm(Math.round(p.tube.lengthM * 1000));
    setVacVolL(p.chamber.chamberVolumeL);
    setVacPumpLs(p.chamber.pumpSpeedLs);
  };

  const mosRes = useMemo(() => {
    try {
      const base = getMosfetPreset(mosPresetId).input;
      return evaluateMosfetPanel({
        ...base,
        dcBusVoltageV: Math.max(12, mosVdc),
        rmsSwitchCurrentA: Math.max(1, mosIrms),
        switchingCurrentA: Math.max(1, mosIrms * 1.15),
        switchingFrequencyKhz: Math.max(1, mosFkhz),
        rThetaSaCPerW: Math.max(0.05, mosRsa),
      });
    } catch {
      return null;
    }
  }, [mosPresetId, mosVdc, mosIrms, mosFkhz, mosRsa]);

  const busRes = useMemo(() => {
    try {
      const base = getBusbarScPreset(busPresetId).input;
      return evaluateBusbarScPanel({
        ...base,
        material: busMat,
        initialSymmetricalFaultKa: Math.max(1, busIk3Ka),
        phaseSpacingM: Math.max(0.05, busSpacingM),
        supportSpanM: Math.max(0.2, busSpanM),
      });
    } catch {
      return null;
    }
  }, [busPresetId, busMat, busIk3Ka, busSpacingM, busSpanM]);

  const vacRes = useMemo(() => {
    try {
      const base = getVacuumPreset(vacPresetId);
      return evaluateVacuumPanel(
        {
          ...base.tube,
          diameterM: Math.max(0.005, vacTubeDiaMm / 1000),
          lengthM: Math.max(0.01, vacTubeLenMm / 1000),
        },
        {
          ...base.chamber,
          chamberVolumeL: Math.max(1, vacVolL),
          pumpSpeedLs: Math.max(1, vacPumpLs),
        },
      );
    } catch {
      return null;
    }
  }, [vacPresetId, vacTubeDiaMm, vacTubeLenMm, vacVolL, vacPumpLs]);

  return (
    <div className="flex flex-col gap-2.5" data-power-vacuum-lab-panel="true">
      <DockTabs>
        <DockTab active={tab === 'mosfet'} onClick={() => setTab('mosfet')} cadTabId="pv-mosfet">
          SiC MOSFET
        </DockTab>
        <DockTab
          active={tab === 'busbar-sc'}
          onClick={() => setTab('busbar-sc')}
          cadTabId="pv-busbar-sc"
        >
          HV Busbar
        </DockTab>
        <DockTab active={tab === 'vacuum'} onClick={() => setTab('vacuum')} cadTabId="pv-vacuum">
          Vacuum
        </DockTab>
        <DockTab
          active={tab === 'pneumatic'}
          onClick={() => setTab('pneumatic')}
          cadTabId="pv-pneumatic"
        >
          Pneum.
        </DockTab>
      </DockTabs>

      {tab === 'mosfet' ? (
        <div className="flex flex-col gap-2.5" data-mosfet-thermal-panel="true">
          <InspectorSection
            title="SiC MOSFET Switching &amp; Thermal"
            meta={
              mosRes && (
                <Badge
                  variant={mosRes.withinThermalLimit ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {mosRes.thermalRunaway
                    ? 'RUNAWAY'
                    : mosRes.withinThermalLimit
                      ? `Tj ${mosRes.junctionTempC.toFixed(0)} °C`
                      : `OVER Tj ${mosRes.junctionTempC.toFixed(0)} °C`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Inverter Stage Preset</span>
              <NativeSelect
                aria-label="MOSFET Stage Preset"
                value={mosPresetId}
                onChange={e => selectMosPreset(e.target.value as MosfetPresetId)}
                className="h-7 text-[11px]"
              >
                {MOSFET_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>DC Bus V_dc (V)</span>
                <Input
                  type="number"
                  min="12"
                  step="50"
                  value={mosVdc}
                  onChange={e => setMosVdc(Math.max(12, Number(e.target.value) || 400))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>RMS I_sw (A)</span>
                <Input
                  type="number"
                  min="1"
                  step="5"
                  value={mosIrms}
                  onChange={e => setMosIrms(Math.max(1, Number(e.target.value) || 30))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>PWM f_sw (kHz)</span>
                <Input
                  type="number"
                  min="1"
                  step="5"
                  value={mosFkhz}
                  onChange={e => setMosFkhz(Math.max(1, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Sink R_SA (K/W)</span>
                <Input
                  type="number"
                  min="0.05"
                  step="0.1"
                  value={mosRsa}
                  onChange={e => setMosRsa(Math.max(0.05, Number(e.target.value) || 0.5))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {mosRes && (
              <MetricGrid>
                <MetricCard
                  label="Total Die Loss"
                  value={
                    Number.isFinite(mosRes.totalDieThermalLossW)
                      ? `${mosRes.totalDieThermalLossW.toFixed(1)} W`
                      : 'Runaway'
                  }
                />
                <MetricCard
                  label="Tj Margin"
                  value={
                    Number.isFinite(mosRes.junctionTempMarginC)
                      ? `${mosRes.junctionTempMarginC.toFixed(1)} °C`
                      : '—'
                  }
                />
                <MetricCard
                  label="Cond / Sw / Qrr"
                  value={
                    Number.isFinite(mosRes.conductionLossW)
                      ? `${mosRes.conductionLossW.toFixed(1)} / ${mosRes.switchingLossW.toFixed(1)} / ${mosRes.reverseRecoveryLossW.toFixed(1)} W`
                      : 'Runaway'
                  }
                  wide
                />
                <MetricCard
                  label="Hot R_DS(on)"
                  value={
                    Number.isFinite(mosRes.effectiveRdsOnMOhm)
                      ? `${mosRes.effectiveRdsOnMOhm.toFixed(1)} mΩ`
                      : '—'
                  }
                />
                <MetricCard
                  label="Max Sink R_SA"
                  value={`${mosRes.maxAllowableHeatsinkRThetaSaCPerW.toFixed(2)} K/W`}
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      ) : tab === 'busbar-sc' ? (
        <div className="flex flex-col gap-2.5" data-busbar-sc-panel="true">
          <InspectorSection
            title="IEC 60865-1 HV Busbar Short-Circuit"
            meta={
              busRes && (
                <Badge
                  variant={busRes.allIec60865ChecksPass ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {busRes.allIec60865ChecksPass ? 'IEC PASS' : 'CHECK FAIL'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Switchgear Bus Preset</span>
              <NativeSelect
                aria-label="Busbar Short-Circuit Preset"
                value={busPresetId}
                onChange={e => selectBusPreset(e.target.value as BusbarScPresetId)}
                className="h-7 text-[11px]"
              >
                {BUSBAR_SC_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Conductor Material</span>
              <NativeSelect
                aria-label="Busbar Conductor Material"
                value={busMat}
                onChange={e => setBusMat(e.target.value as BusbarMaterial)}
                className="h-7 text-[11px]"
              >
                {BUSBAR_MATERIAL_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>I&quot;_k3 (kA)</span>
                <Input
                  type="number"
                  min="1"
                  step="2"
                  value={busIk3Ka}
                  onChange={e => setBusIk3Ka(Math.max(1, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Phase a (m)</span>
                <Input
                  type="number"
                  min="0.05"
                  step="0.05"
                  value={busSpacingM}
                  onChange={e => setBusSpacingM(Math.max(0.05, Number(e.target.value) || 0.25))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Span l (m)</span>
                <Input
                  type="number"
                  min="0.2"
                  step="0.2"
                  value={busSpanM}
                  onChange={e => setBusSpanM(Math.max(0.2, Number(e.target.value) || 1.2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {busRes && (
              <MetricGrid>
                <MetricCard
                  label="Peak EM Force F_m"
                  value={`${busRes.peakElectromagneticForceKn.toFixed(2)} kN`}
                />
                <MetricCard
                  label="Insulator F_d"
                  value={`${busRes.insulatorCantileverForceKn.toFixed(2)} kN (${(busRes.insulatorUtilization * 100).toFixed(0)}%)`}
                />
                <MetricCard
                  label="Bend σ_m / Allow"
                  value={`${busRes.conductorBendingStressMpa.toFixed(0)} / ${busRes.allowableConductorStressMpa.toFixed(0)} MPa`}
                  wide
                />
                <MetricCard
                  label="Natural Freq f_c"
                  value={`${busRes.mechanicalNaturalFreqHz.toFixed(1)} Hz`}
                />
                <MetricCard
                  label="Fault Final T"
                  value={`${busRes.finalShortCircuitTempC.toFixed(0)} / ${busRes.maxAllowableTempC} °C`}
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      ) : tab === 'pneumatic' ? (
        <PneumaticBlowdownSection />
      ) : (
        <div className="flex flex-col gap-2.5" data-vacuum-pumpdown-panel="true">
          <InspectorSection
            title="Vacuum Conductance &amp; Pump-Down"
            meta={
              vacRes && (
                <Badge
                  variant={vacRes.chamber.targetReachable ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {vacRes.tube.flowRegime.toUpperCase()} · Kn {vacRes.tube.knudsenNumber.toExponential(1)}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Vacuum System Preset</span>
              <NativeSelect
                aria-label="Vacuum System Preset"
                value={vacPresetId}
                onChange={e => selectVacPreset(e.target.value as VacuumPresetId)}
                className="h-7 text-[11px]"
              >
                {VACUUM_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Manifold Ø (mm)</span>
                <Input
                  type="number"
                  min="5"
                  step="10"
                  value={vacTubeDiaMm}
                  onChange={e => setVacTubeDiaMm(Math.max(5, Number(e.target.value) || 50))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Line Len (mm)</span>
                <Input
                  type="number"
                  min="10"
                  step="50"
                  value={vacTubeLenMm}
                  onChange={e => setVacTubeLenMm(Math.max(10, Number(e.target.value) || 250))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Chamber V (L)</span>
                <Input
                  type="number"
                  min="1"
                  step="10"
                  value={vacVolL}
                  onChange={e => setVacVolL(Math.max(1, Number(e.target.value) || 80))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Pump S (L/s)</span>
                <Input
                  type="number"
                  min="1"
                  step="20"
                  value={vacPumpLs}
                  onChange={e => setVacPumpLs(Math.max(1, Number(e.target.value) || 200))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {vacRes && (
              <MetricGrid>
                <MetricCard
                  label="Line Cond. C"
                  value={`${vacRes.tube.totalConductanceLs.toFixed(1)} L/s`}
                />
                <MetricCard
                  label="Eff. Pump S_eff"
                  value={`${vacRes.chamber.effectivePumpSpeedLs.toFixed(1)} L/s`}
                />
                <MetricCard
                  label="Ultimate Base P"
                  value={`${vacRes.chamber.ultimatePressurePa.toExponential(2)} Pa`}
                />
                <MetricCard
                  label="Pump-Down Time"
                  value={
                    vacRes.chamber.pumpdownTimeS !== null
                      ? vacRes.chamber.pumpdownTimeS < 120
                        ? `${vacRes.chamber.pumpdownTimeS.toFixed(1)} s`
                        : `${(vacRes.chamber.pumpdownTimeMin ?? 0).toFixed(1)} min`
                      : 'Unreachable'
                  }
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}
