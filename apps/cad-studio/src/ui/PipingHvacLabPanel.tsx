import { useMemo, useState } from 'react';
import type { CylinderMountingStyle } from '@barocss/cad-cae/multiphysics';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  PIPING_SKID_PRESETS,
  buildPipingSkidStudioDoc,
  evaluatePipingSkidLive,
  runPipingHvacStressSuite,
  type PipingSkidPreset,
  type PipingSkidStressReport,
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
  CYLINDER_BORE_PRESETS,
  CYLINDER_MOUNTING_OPTIONS,
  LIQUID_FLUID_PRESETS,
  VALVE_STYLE_PRESETS,
  runHydraulicCylinderCalc,
  runLiquidValveSizing,
} from './pipingFluidCalcModel';

export interface PipingHvacLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type PipingLabTab = 'spool-skid' | 'valve-cv' | 'cylinder';

export function PipingHvacLabPanel({ onCommit }: PipingHvacLabPanelProps) {
  const [tab, setTab] = useState<PipingLabTab>('spool-skid');
  const [preset, setPreset] = useState<PipingSkidPreset>(PIPING_SKID_PRESETS[0]);
  const [audit, setAudit] = useState<PipingSkidStressReport | null>(null);

  // Control Valve Cv state
  const [fluidId, setFluidId] = useState<string>('water-20c');
  const [valveStyleId, setValveStyleId] = useState<string>('globe');
  const [valveFlowLpm, setValveFlowLpm] = useState<number>(120);
  const [p1Bar, setP1Bar] = useState<number>(8);
  const [p2Bar, setP2Bar] = useState<number>(5.5);

  // Hydraulic Cylinder state
  const [boreMM, setBoreMM] = useState<number>(63);
  const [rodMM, setRodMM] = useState<number>(36);
  const [strokeMM, setStrokeMM] = useState<number>(400);
  const [pressureBar, setPressureBar] = useState<number>(160);
  const [cylFlowLpm, setCylFlowLpm] = useState<number>(24);
  const [mountingStyle, setMountingStyle] = useState<CylinderMountingStyle>('pinned-pinned');

  const live = useMemo(() => evaluatePipingSkidLive(preset), [preset]);
  const svgUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.isoSvg)}`,
    [live.isoSvg],
  );
  const n = live.network;
  const totalFittings = n.fittingBom.reduce((s, f) => s + f.count, 0);

  const valveRes = useMemo(() => {
    try {
      return runLiquidValveSizing({
        fluidId,
        valveStyleId,
        flowRateLpm: valveFlowLpm,
        inletPressureBarAbs: p1Bar,
        outletPressureBarAbs: p2Bar,
      });
    } catch {
      return null;
    }
  }, [fluidId, valveStyleId, valveFlowLpm, p1Bar, p2Bar]);

  const cylRes = useMemo(() => {
    try {
      return runHydraulicCylinderCalc({
        boreDiameterMM: boreMM,
        rodDiameterMM: rodMM,
        strokeMM,
        operatingPressureBar: pressureBar,
        flowRateLpm: cylFlowLpm,
        mountingStyle,
      });
    } catch {
      return null;
    }
  }, [boreMM, rodMM, strokeMM, pressureBar, cylFlowLpm, mountingStyle]);

  const selectPreset = (next: PipingSkidPreset) => {
    setPreset(next);
    onCommit(buildPipingSkidStudioDoc(next), true);
  };

  const runSuite = () => {
    const res = runPipingHvacStressSuite();
    setAudit(res);
    onCommit(buildPipingSkidStudioDoc(preset), true);
  };

  return (
    <div className="flex flex-col gap-2.5" data-cad-panel="piping-hvac-fluid">
      <DockTabs>
        <DockTab
          active={tab === 'spool-skid'}
          onClick={() => setTab('spool-skid')}
          cadTabId="piping-spool-skid"
        >
          ISO Skid
        </DockTab>
        <DockTab
          active={tab === 'valve-cv'}
          onClick={() => setTab('valve-cv')}
          cadTabId="piping-valve-cv"
        >
          Valve Cv
        </DockTab>
        <DockTab
          active={tab === 'cylinder'}
          onClick={() => setTab('cylinder')}
          cadTabId="piping-cylinder"
        >
          Cylinder
        </DockTab>
      </DockTabs>

      {tab === 'spool-skid' ? (
        <InspectorSection title="3D Piping &amp; HVAC · ISO Spool Routing">
          <MetricGrid>
            <MetricCard
              label="Skid Network"
              value={`${n.branchCount} br · ${totalFittings} fit · ${n.collisionCount} clash`}
              wide
            />
            <MetricCard label="Spool Length" value={`${(n.totalPipeLengthMM / 1000).toFixed(2)} m`} />
            <MetricCard label="Mass / ΔP" value={`${n.totalMassKg} kg · ${n.maxPressureDropPa} Pa`} />
          </MetricGrid>

          <div className="flex flex-wrap gap-1">
            {PIPING_SKID_PRESETS.map((p) => (
              <Button
                key={p.id}
                type="button"
                size="xs"
                variant={preset.id === p.id ? 'secondary' : 'outline'}
                onClick={() => selectPreset(p)}
              >
                {p.label}
              </Button>
            ))}
            <Button type="button" size="xs" variant="default" onClick={runSuite}>
              Run ISO Suite
            </Button>
          </div>

          <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)]">
            <img
              src={svgUri}
              alt={`Isometric piping spool drawing and BOM for ${preset.label}`}
              className="block w-full"
            />
          </div>

          {audit && (
            <MetricCard
              label="Piping Audit"
              value={`${audit.qualified ? 'QUALIFIED' : 'FAILED'} · ${audit.summary}`}
              wide
            />
          )}
        </InspectorSection>
      ) : tab === 'valve-cv' ? (
        <div className="flex flex-col gap-2.5">
          <InspectorSection title="ANSI/ISA-75.01 Control Valve Sizing">
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Process Fluid</span>
                <NativeSelect
                  value={fluidId}
                  onChange={(e) => setFluidId(e.target.value)}
                  className="h-7 text-[11px]"
                >
                  {LIQUID_FLUID_PRESETS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Valve Body</span>
                <NativeSelect
                  value={valveStyleId}
                  onChange={(e) => setValveStyleId(e.target.value)}
                  className="h-7 text-[11px]"
                >
                  {VALVE_STYLE_PRESETS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Flow (L/min)</span>
                <Input
                  type="number"
                  min="1"
                  step="10"
                  value={valveFlowLpm}
                  onChange={(e) => setValveFlowLpm(Math.max(1, Number(e.target.value) || 10))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>P₁ (bar a)</span>
                <Input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={p1Bar}
                  onChange={(e) => setP1Bar(Math.max(0.5, Number(e.target.value) || 2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>P₂ (bar a)</span>
                <Input
                  type="number"
                  min="0.1"
                  step="0.5"
                  value={p2Bar}
                  onChange={(e) => setP2Bar(Math.max(0.1, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {valveRes && (
            <InspectorSection
              title="Cv / Kv &amp; Cavitation"
              meta={
                <Badge
                  variant={valveRes.regime === 'non-cavitating' ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {valveRes.regime}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard label="Required Cv (US)" value={valveRes.valveCv.toFixed(2)} />
                <MetricCard label="Required Kv (SI)" value={`${valveRes.valveKv.toFixed(2)} m³/h`} />
                <MetricCard label="ΔP / Choked ΔP" value={`${valveRes.pressureDropBar.toFixed(2)} / ${valveRes.chokedPressureDropBar.toFixed(2)} bar`} wide />
                <MetricCard label="Cavitation σ" value={valveRes.cavitationIndexSigma.toFixed(2)} />
                <MetricCard label="Vol. Flow" value={`${valveRes.flowRateM3PerH.toFixed(2)} m³/h`} />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <InspectorSection title="Hydraulic Cylinder &amp; Rod Buckling">
            <div className="flex flex-wrap gap-1">
              {CYLINDER_BORE_PRESETS.map((b) => (
                <Button
                  key={b}
                  type="button"
                  size="xs"
                  variant={boreMM === b ? 'secondary' : 'outline'}
                  onClick={() => {
                    setBoreMM(b);
                    setRodMM(Math.round(b * 0.56));
                  }}
                >
                  Ø{b}
                </Button>
              ))}
            </div>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Mounting Boundary Condition</span>
              <NativeSelect
                value={mountingStyle}
                onChange={(e) => setMountingStyle(e.target.value as CylinderMountingStyle)}
                className="h-7 text-[11px]"
              >
                {CYLINDER_MOUNTING_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Rod Ø (mm)</span>
                <Input
                  type="number"
                  min="8"
                  step="2"
                  value={rodMM}
                  onChange={(e) => setRodMM(Math.max(8, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Stroke (mm)</span>
                <Input
                  type="number"
                  min="20"
                  step="50"
                  value={strokeMM}
                  onChange={(e) => setStrokeMM(Math.max(20, Number(e.target.value) || 100))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Pressure (bar)</span>
                <Input
                  type="number"
                  min="10"
                  step="10"
                  value={pressureBar}
                  onChange={(e) => setPressureBar(Math.max(10, Number(e.target.value) || 100))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Pump Flow (L/min)</span>
                <Input
                  type="number"
                  min="1"
                  step="4"
                  value={cylFlowLpm}
                  onChange={(e) => setCylFlowLpm(Math.max(1, Number(e.target.value) || 10))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {cylRes && (
            <InspectorSection
              title="Force, Cycle &amp; Buckling"
              meta={
                <Badge
                  variant={cylRes.bucklingSafetyFactor >= 2.5 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  Buckling {cylRes.bucklingSafetyFactor.toFixed(2)}× ({cylRes.bucklingRegime})
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard label="Extend Push" value={`${(cylRes.extendForceN / 1000).toFixed(1)} kN`} />
                <MetricCard label="Retract Pull" value={`${(cylRes.retractForceN / 1000).toFixed(1)} kN`} />
                <MetricCard
                  label="Speeds (Ext / Ret)"
                  value={`${cylRes.extendSpeedMMPerSec?.toFixed(0) ?? '—'} / ${cylRes.retractSpeedMMPerSec?.toFixed(0) ?? '—'} mm/s`}
                  wide
                />
                <MetricCard label="Full Cycle" value={`${cylRes.fullCycleTimeSec?.toFixed(1) ?? '—'} s`} />
                <MetricCard label="Hyd. Power" value={`${cylRes.hydraulicInputPowerKW?.toFixed(1) ?? '—'} kW`} />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      )}
    </div>
  );
}
