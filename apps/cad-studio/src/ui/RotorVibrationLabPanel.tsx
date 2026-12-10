import { useMemo, useState } from 'react';
import type { Iso21940BalanceGrade } from '@barocss/cad-cae/structural';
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
  ISO_21940_GRADE_OPTIONS,
  ROTOR_BALANCE_PRESETS,
  VIBRATION_MOUNT_PRESETS,
  buildTransmissibilityCurveSvg,
  runIso21940RotorBalance,
  runVibrationIsolationCalc,
} from './rotorVibrationPanelModel';

export interface RotorVibrationLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type RotorVibTab = 'iso-rotor' | 'vibration-isolation';

export function RotorVibrationLabPanel(_props: RotorVibrationLabPanelProps) {
  const [tab, setTab] = useState<RotorVibTab>('iso-rotor');

  // ISO 21940-11 Rotor Balancing state
  const initRotor = ROTOR_BALANCE_PRESETS[0];
  const [rotorPresetId, setRotorPresetId] = useState<string>(initRotor.id);
  const [grade, setGrade] = useState<Iso21940BalanceGrade>(initRotor.grade);
  const [rotorMassKg, setRotorMassKg] = useState<number>(initRotor.rotorMassKg);
  const [serviceRpm, setServiceRpm] = useState<number>(initRotor.serviceSpeedRPM);
  const [planes, setPlanes] = useState<1 | 2>(initRotor.planes);
  const [correctionRadiusMM, setCorrectionRadiusMM] = useState<number>(initRotor.correctionRadiusMM);

  // 1-DOF Vibration Isolation state
  const initVib = VIBRATION_MOUNT_PRESETS[0];
  const [vibPresetId, setVibPresetId] = useState<string>(initVib.id);
  const [supportedMassKg, setSupportedMassKg] = useState<number>(initVib.supportedMassKg);
  const [stiffnessNPerMM, setStiffnessNPerMM] = useState<number>(initVib.totalStiffnessNPerMM);
  const [dampingRatio, setDampingRatio] = useState<number>(initVib.dampingRatio);
  const [disturbanceHz, setDisturbanceHz] = useState<number>(initVib.disturbanceFrequencyHz);

  const applyRotorPreset = (id: string) => {
    setRotorPresetId(id);
    const p = ROTOR_BALANCE_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setGrade(p.grade);
    setRotorMassKg(p.rotorMassKg);
    setServiceRpm(p.serviceSpeedRPM);
    setPlanes(p.planes);
    setCorrectionRadiusMM(p.correctionRadiusMM);
  };

  const applyVibPreset = (id: string) => {
    setVibPresetId(id);
    const p = VIBRATION_MOUNT_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setSupportedMassKg(p.supportedMassKg);
    setStiffnessNPerMM(p.totalStiffnessNPerMM);
    setDampingRatio(p.dampingRatio);
    setDisturbanceHz(p.disturbanceFrequencyHz);
  };

  const rotorReport = useMemo(() => {
    try {
      return runIso21940RotorBalance({
        grade,
        rotorMassKg,
        serviceSpeedRPM: serviceRpm,
        planes,
        correctionRadiusMM,
      });
    } catch {
      return null;
    }
  }, [grade, rotorMassKg, serviceRpm, planes, correctionRadiusMM]);

  const vibRes = useMemo(() => {
    try {
      return runVibrationIsolationCalc({
        supportedMassKg,
        totalStiffnessNPerMM: stiffnessNPerMM,
        dampingRatio,
        disturbanceFrequencyHz: disturbanceHz,
      });
    } catch {
      return null;
    }
  }, [supportedMassKg, stiffnessNPerMM, dampingRatio, disturbanceHz]);

  const transSvgUri = useMemo(() => {
    if (!vibRes) return null;
    const svg = buildTransmissibilityCurveSvg(
      dampingRatio,
      vibRes.frequencyRatio,
      vibRes.transmissibility,
    );
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [dampingRatio, vibRes]);

  return (
    <div className="flex flex-col gap-2.5" data-cad-panel="rotor-vibration">
      <DockTabs>
        <DockTab
          active={tab === 'iso-rotor'}
          onClick={() => setTab('iso-rotor')}
          cadTabId="rotor-iso-21940"
        >
          ISO 21940 Rotor
        </DockTab>
        <DockTab
          active={tab === 'vibration-isolation'}
          onClick={() => setTab('vibration-isolation')}
          cadTabId="rotor-vibration-isolation"
        >
          Vibration Mounts
        </DockTab>
      </DockTabs>

      {tab === 'iso-rotor' ? (
        <div className="flex flex-col gap-2.5" data-iso-rotor-panel="true">
          <InspectorSection
            title="ISO 21940-11 Permissible Unbalance"
            meta={
              rotorReport ? (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  {rotorReport.result.grade} · {planes}-Plane
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Rotor Preset
                <NativeSelect
                  aria-label="Rotor Balance Preset"
                  value={rotorPresetId}
                  onChange={(e) => applyRotorPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {ROTOR_BALANCE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                ISO 21940 Balance Grade
                <NativeSelect
                  aria-label="ISO 21940 Balance Grade"
                  value={grade}
                  onChange={(e) => setGrade(e.target.value as Iso21940BalanceGrade)}
                  className="h-6 w-full text-[11px]"
                >
                  {ISO_21940_GRADE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Rotor Mass (kg)
                  <Input
                    type="number"
                    min="0.1"
                    step="1"
                    value={rotorMassKg}
                    onChange={(e) => setRotorMassKg(Math.max(0.1, Number(e.target.value) || 5))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Service RPM
                  <Input
                    type="number"
                    min="100"
                    step="500"
                    value={serviceRpm}
                    onChange={(e) => setServiceRpm(Math.max(100, Number(e.target.value) || 3000))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Corr. Radius (mm)
                  <Input
                    type="number"
                    min="5"
                    step="5"
                    value={correctionRadiusMM}
                    onChange={(e) => setCorrectionRadiusMM(Math.max(5, Number(e.target.value) || 50))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Planes (1 / 2)
                  <Input
                    type="number"
                    min="1"
                    max="2"
                    step="1"
                    value={planes}
                    onChange={(e) => setPlanes(Number(e.target.value) === 1 ? 1 : 2)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {rotorReport && (
              <MetricGrid>
                <MetricCard
                  label="Per-Plane U_per"
                  value={`${rotorReport.result.perPlanePermissibleUnbalanceGmm.toFixed(1)} g·mm`}
                />
                <MetricCard
                  label="Per-Plane Mass"
                  value={
                    rotorReport.result.perPlanePermissibleMassG !== undefined
                      ? `${rotorReport.result.perPlanePermissibleMassG.toFixed(3)} g`
                      : '—'
                  }
                />
                <MetricCard
                  label="Eccentricity e_per"
                  value={`${rotorReport.result.permissibleSpecificUnbalanceUM.toFixed(2)} μm`}
                />
                <MetricCard
                  label="Residual Bearing F"
                  value={`${rotorReport.result.residualCentrifugalForceN.toFixed(1)} N`}
                />
                <MetricCard
                  label="Typical Application"
                  value={rotorReport.typicalApplication}
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-vibration-isolation-panel="true">
          <InspectorSection
            title="1-DOF Vibration Isolation &amp; Mounts"
            meta={
              vibRes ? (
                <Badge
                  variant={vibRes.regime === 'isolation' ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {vibRes.regime === 'isolation'
                    ? `Isolated ${vibRes.isolationEfficiencyPercent.toFixed(0)}%`
                    : 'Amplification'}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Mount Preset
                <NativeSelect
                  aria-label="Vibration Mount Preset"
                  value={vibPresetId}
                  onChange={(e) => applyVibPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {VIBRATION_MOUNT_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Equip. Mass (kg)
                  <Input
                    type="number"
                    min="1"
                    step="20"
                    value={supportedMassKg}
                    onChange={(e) => setSupportedMassKg(Math.max(1, Number(e.target.value) || 100))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Stiffness k (N/mm)
                  <Input
                    type="number"
                    min="1"
                    step="20"
                    value={stiffnessNPerMM}
                    onChange={(e) => setStiffnessNPerMM(Math.max(1, Number(e.target.value) || 200))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Damping ζ
                  <Input
                    type="number"
                    min="0.005"
                    max="1.5"
                    step="0.01"
                    value={dampingRatio}
                    onChange={(e) =>
                      setDampingRatio(Math.max(0.005, Math.min(1.5, Number(e.target.value) || 0.05)))
                    }
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Forcing f (Hz)
                  <Input
                    type="number"
                    min="1"
                    step="2"
                    value={disturbanceHz}
                    onChange={(e) => setDisturbanceHz(Math.max(1, Number(e.target.value) || 25))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {vibRes && (
              <>
                <MetricGrid>
                  <MetricCard label="Natural Freq fn" value={`${vibRes.naturalFrequencyHz.toFixed(2)} Hz`} />
                  <MetricCard
                    label="Freq Ratio r"
                    value={`${vibRes.frequencyRatio.toFixed(2)} (Q=${vibRes.resonantTransmissibilityQ.toFixed(1)})`}
                  />
                  <MetricCard
                    label="Transmissibility"
                    value={`${vibRes.transmissibility.toFixed(3)} (${vibRes.transmissibilityDb.toFixed(1)} dB)`}
                    wide
                  />
                  <MetricCard label="Static Sag" value={`${vibRes.staticDeflectionMM.toFixed(2)} mm`} />
                  <MetricCard label="Phase Lag" value={`${vibRes.phaseLagDeg.toFixed(1)}°`} />
                </MetricGrid>
                {transSvgUri && (
                  <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)]">
                    <img
                      src={transSvgUri}
                      alt="1-DOF transmissibility curve versus frequency ratio"
                      className="block w-full"
                    />
                  </div>
                )}
              </>
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}
