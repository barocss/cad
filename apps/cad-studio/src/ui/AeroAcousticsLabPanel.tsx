import { useMemo, useState } from 'react';
import type { NeckEndCondition } from '@barocss/cad-cae/multiphysics';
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
  MUFFLER_PRESETS,
  NACA_CODE_OPTIONS,
  WING_AERO_PRESETS,
  buildAcousticTlSpectrumSvg,
  buildAirfoilProfileSvg,
  buildNacaWingStudioDoc,
  runAcousticMufflerCalc,
  runWingAeroCalc,
} from './aeroAcousticsPanelModel';

export interface AeroAcousticsLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type AeroAcousticsTab = 'airfoil-wing' | 'acoustic-muffler';

export function AeroAcousticsLabPanel({ onCommit }: AeroAcousticsLabPanelProps) {
  const [tab, setTab] = useState<AeroAcousticsTab>('airfoil-wing');

  // NACA 4-Digit Airfoil & Finite Wing Aero state
  const initWing = WING_AERO_PRESETS[0];
  const [wingPresetId, setWingPresetId] = useState<string>(initWing.id);
  const [nacaCode, setNacaCode] = useState<string>(initWing.nacaCode);
  const [spanM, setSpanM] = useState<number>(initWing.spanM);
  const [chordM, setChordM] = useState<number>(initWing.meanChordM);
  const [aoaDeg, setAoaDeg] = useState<number>(initWing.angleOfAttackDeg);
  const [airspeedMs, setAirspeedMs] = useState<number>(initWing.airspeedMPerSec);
  const [oswaldE, setOswaldE] = useState<number>(initWing.oswaldEfficiencyE);

  // Acoustic Muffler & Helmholtz Resonator state
  const initMuf = MUFFLER_PRESETS[0];
  const [mufPresetId, setMufPresetId] = useState<string>(initMuf.id);
  const [pipeDiaMM, setPipeDiaMM] = useState<number>(initMuf.pipeDiameterMM);
  const [chamberDiaMM, setChamberDiaMM] = useState<number>(initMuf.chamberDiameterMM);
  const [chamberLenMM, setChamberLenMM] = useState<number>(initMuf.chamberLengthMM);
  const [gasTempC, setGasTempC] = useState<number>(initMuf.gasTempC);
  const [hhVolL, setHhVolL] = useState<number>(initMuf.helmholtzVolumeL);
  const [hhNeckDiaMM, setHhNeckDiaMM] = useState<number>(initMuf.helmholtzNeckDiaMM);
  const [hhNeckLenMM, setHhNeckLenMM] = useState<number>(initMuf.helmholtzNeckLenMM);
  const [hhEnd, setHhEnd] = useState<NeckEndCondition>(initMuf.endCondition);

  const applyWingPreset = (id: string) => {
    setWingPresetId(id);
    const p = WING_AERO_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setNacaCode(p.nacaCode);
    setSpanM(p.spanM);
    setChordM(p.meanChordM);
    setAoaDeg(p.angleOfAttackDeg);
    setAirspeedMs(p.airspeedMPerSec);
    setOswaldE(p.oswaldEfficiencyE);
  };

  const applyMufPreset = (id: string) => {
    setMufPresetId(id);
    const p = MUFFLER_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setPipeDiaMM(p.pipeDiameterMM);
    setChamberDiaMM(p.chamberDiameterMM);
    setChamberLenMM(p.chamberLengthMM);
    setGasTempC(p.gasTempC);
    setHhVolL(p.helmholtzVolumeL);
    setHhNeckDiaMM(p.helmholtzNeckDiaMM);
    setHhNeckLenMM(p.helmholtzNeckLenMM);
    setHhEnd(p.endCondition);
  };

  const wingReport = useMemo(() => {
    try {
      return runWingAeroCalc({
        nacaCode,
        spanM,
        meanChordM: chordM,
        angleOfAttackDeg: aoaDeg,
        airspeedMPerSec: airspeedMs,
        oswaldEfficiencyE: oswaldE,
      });
    } catch {
      return null;
    }
  }, [nacaCode, spanM, chordM, aoaDeg, airspeedMs, oswaldE]);

  const airfoilSvgUri = useMemo(() => {
    if (!wingReport) return null;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildAirfoilProfileSvg(wingReport.airfoil))}`;
  }, [wingReport]);

  const mufReport = useMemo(() => {
    try {
      return runAcousticMufflerCalc({
        pipeDiameterMM: pipeDiaMM,
        chamberDiameterMM: chamberDiaMM,
        chamberLengthMM: chamberLenMM,
        gasTempC,
        helmholtzVolumeL: hhVolL,
        helmholtzNeckDiaMM: hhNeckDiaMM,
        helmholtzNeckLenMM: hhNeckLenMM,
        endCondition: hhEnd,
      });
    } catch {
      return null;
    }
  }, [pipeDiaMM, chamberDiaMM, chamberLenMM, gasTempC, hhVolL, hhNeckDiaMM, hhNeckLenMM, hhEnd]);

  const tlSvgUri = useMemo(() => {
    if (!mufReport) return null;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildAcousticTlSpectrumSvg(mufReport))}`;
  }, [mufReport]);

  const load3dWing = () => {
    const doc = buildNacaWingStudioDoc(nacaCode, Math.round(chordM * 1000), Math.min(360, Math.round(spanM * 120)));
    onCommit(doc, true);
  };

  return (
    <div className="flex flex-col gap-2.5" data-cad-panel="aero-acoustics">
      <DockTabs>
        <DockTab
          active={tab === 'airfoil-wing'}
          onClick={() => setTab('airfoil-wing')}
          cadTabId="aero-airfoil-wing"
        >
          NACA Airfoil
        </DockTab>
        <DockTab
          active={tab === 'acoustic-muffler'}
          onClick={() => setTab('acoustic-muffler')}
          cadTabId="aero-acoustic-muffler"
        >
          Acoustics TL
        </DockTab>
      </DockTabs>

      {tab === 'airfoil-wing' ? (
        <div className="flex flex-col gap-2.5" data-aero-airfoil-panel="true">
          <InspectorSection
            title="NACA 4-Digit Wing &amp; Prandtl Polar"
            meta={
              wingReport ? (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  L/D {wingReport.wing.liftToDragRatio.toFixed(1)} (max {wingReport.wing.maxLiftToDragRatio.toFixed(1)})
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Wing Preset
                <NativeSelect
                  aria-label="Finite Wing Aero Preset"
                  value={wingPresetId}
                  onChange={(e) => applyWingPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {WING_AERO_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                NACA 4-Digit Profile
                <NativeSelect
                  aria-label="NACA 4-Digit Code"
                  value={nacaCode}
                  onChange={(e) => setNacaCode(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {NACA_CODE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Span b (m)
                  <Input
                    type="number"
                    min="0.2"
                    step="0.2"
                    value={spanM}
                    onChange={(e) => setSpanM(Math.max(0.2, Number(e.target.value) || 1))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Chord c (m)
                  <Input
                    type="number"
                    min="0.05"
                    step="0.02"
                    value={chordM}
                    onChange={(e) => setChordM(Math.max(0.05, Number(e.target.value) || 0.25))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  AoA α (°)
                  <Input
                    type="number"
                    step="0.5"
                    value={aoaDeg}
                    onChange={(e) => setAoaDeg(Number(e.target.value) || 0)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Airspeed (m/s)
                  <Input
                    type="number"
                    min="3"
                    step="2"
                    value={airspeedMs}
                    onChange={(e) => setAirspeedMs(Math.max(3, Number(e.target.value) || 20))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
              <Button
                type="button"
                size="xs"
                variant="default"
                data-aero-load-3d-wing="true"
                onClick={load3dWing}
              >
                Load 3D NACA {nacaCode} Wing in Viewport
              </Button>
            </div>

            {wingReport && (
              <>
                {airfoilSvgUri && (
                  <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)]">
                    <img
                      src={airfoilSvgUri}
                      alt={`NACA ${wingReport.airfoil.code} airfoil contour and camber line`}
                      className="block w-full"
                    />
                  </div>
                )}
                <MetricGrid>
                  <MetricCard label="Lift Force L" value={`${wingReport.wing.liftForceN.toFixed(1)} N`} />
                  <MetricCard label="Total Drag D" value={`${wingReport.wing.totalDragForceN.toFixed(2)} N`} />
                  <MetricCard
                    label="CL / CD (CD0 + CDi)"
                    value={`${wingReport.wing.liftCoeffCL.toFixed(3)} / ${wingReport.wing.totalDragCoeffCD.toFixed(4)}`}
                    wide
                  />
                  <MetricCard
                    label="Thrust Power"
                    value={`${wingReport.wing.requiredThrustPowerW.toFixed(0)} W`}
                  />
                  <MetricCard
                    label="Reynolds Re"
                    value={`${(wingReport.wing.reynoldsNumber / 1e5).toFixed(2)}×10⁵`}
                  />
                </MetricGrid>
              </>
            )}
          </InspectorSection>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-acoustic-muffler-panel="true">
          <InspectorSection
            title="Reactive Muffler &amp; Helmholtz Resonator"
            meta={
              mufReport ? (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  Peak {mufReport.chamber.maxTransmissionLossDb.toFixed(1)} dB · fH {mufReport.helmholtz.resonanceFrequencyHz.toFixed(0)} Hz
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Silencer Preset
                <NativeSelect
                  aria-label="Acoustic Muffler Preset"
                  value={mufPresetId}
                  onChange={(e) => applyMufPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {MUFFLER_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Pipe Ø (mm)
                  <Input
                    type="number"
                    min="20"
                    step="5"
                    value={pipeDiaMM}
                    onChange={(e) => setPipeDiaMM(Math.max(20, Number(e.target.value) || 50))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Body Ø (mm)
                  <Input
                    type="number"
                    min="40"
                    step="10"
                    value={chamberDiaMM}
                    onChange={(e) => setChamberDiaMM(Math.max(40, Number(e.target.value) || 150))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Len (mm)
                  <Input
                    type="number"
                    min="80"
                    step="25"
                    value={chamberLenMM}
                    onChange={(e) => setChamberLenMM(Math.max(80, Number(e.target.value) || 400))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Temp (°C)
                  <Input
                    type="number"
                    step="20"
                    value={gasTempC}
                    onChange={(e) => setGasTempC(Number(e.target.value) || 20)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  HH Vol (L)
                  <Input
                    type="number"
                    min="0.2"
                    step="0.2"
                    value={hhVolL}
                    onChange={(e) => setHhVolL(Math.max(0.2, Number(e.target.value) || 1))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Neck Ø (mm)
                  <Input
                    type="number"
                    min="10"
                    step="4"
                    value={hhNeckDiaMM}
                    onChange={(e) => setHhNeckDiaMM(Math.max(10, Number(e.target.value) || 30))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {mufReport && (
              <>
                {tlSvgUri && (
                  <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)]">
                    <img
                      src={tlSvgUri}
                      alt="Expansion chamber and Helmholtz resonator transmission loss spectrum"
                      className="block w-full"
                    />
                  </div>
                )}
                <MetricGrid>
                  <MetricCard
                    label="Chamber Peak TL"
                    value={`${mufReport.chamber.maxTransmissionLossDb.toFixed(1)} dB`}
                  />
                  <MetricCard
                    label="1st Peak / Cutoff"
                    value={`${mufReport.chamber.firstPeakFrequencyHz.toFixed(0)} / ${mufReport.chamber.planeWaveCutoffFrequencyHz.toFixed(0)} Hz`}
                  />
                  <MetricCard
                    label="Helmholtz f0 / Peak"
                    value={`${mufReport.helmholtz.resonanceFrequencyHz.toFixed(0)} Hz · ${mufReport.helmholtz.peakTransmissionLossDb.toFixed(1)} dB`}
                    wide
                  />
                </MetricGrid>
              </>
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}
