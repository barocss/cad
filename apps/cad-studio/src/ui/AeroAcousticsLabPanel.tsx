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
import {
  EXPANSION_PRESETS,
  OBLIQUE_SHOCK_PRESETS,
  evaluateObliqueShockPanel,
  evaluatePrandtlMeyerPanel,
  getExpansionPreset,
  getObliqueShockPreset,
  type ExpansionPresetId,
  type ObliqueShockPresetId,
} from './supersonicShockPanelModel';
import { QuarterWaveStubSection } from './QuarterWaveStubSection';
import { LbmStreamlinesShellSection } from './LbmStreamlinesShellSection';

export interface AeroAcousticsLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type AeroAcousticsTab = 'airfoil-wing' | 'acoustic-muffler' | 'supersonic';

export function AeroAcousticsLabPanel({ onCommit }: AeroAcousticsLabPanelProps) {
  const [tab, setTab] = useState<AeroAcousticsTab>('airfoil-wing');
  const [mufSubMode, setMufSubMode] = useState<'chamber' | 'quarter-wave' | 'lbm-shell'>('chamber');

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

  // Supersonic Oblique Shock & Prandtl-Meyer Expansion state (#3099)
  const initShock = OBLIQUE_SHOCK_PRESETS[0];
  const [shockPresetId, setShockPresetId] = useState<ObliqueShockPresetId>(initShock.id);
  const [shockMach, setShockMach] = useState<number>(initShock.input.upstreamMach);
  const [shockWedgeDeg, setShockWedgeDeg] = useState<number>(initShock.input.deflectionAngleDeg);
  const [shockGamma, setShockGamma] = useState<number>(initShock.input.gamma ?? 1.4);

  const initExp = EXPANSION_PRESETS[0];
  const [expPresetId, setExpPresetId] = useState<ExpansionPresetId>(initExp.id);
  const [expMach, setExpMach] = useState<number>(initExp.upstreamMach);
  const [expTurnDeg, setExpTurnDeg] = useState<number>(initExp.turnAngleDeg);

  const applyShockPreset = (id: ObliqueShockPresetId) => {
    const p = getObliqueShockPreset(id);
    setShockPresetId(p.id);
    setShockMach(p.input.upstreamMach);
    setShockWedgeDeg(p.input.deflectionAngleDeg);
    setShockGamma(p.input.gamma ?? 1.4);
  };

  const applyExpPreset = (id: ExpansionPresetId) => {
    const p = getExpansionPreset(id);
    setExpPresetId(p.id);
    setExpMach(p.upstreamMach);
    setExpTurnDeg(p.turnAngleDeg);
  };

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

  const shockEval = useMemo(() => {
    try {
      return evaluateObliqueShockPanel({
        upstreamMach: Math.max(1.05, shockMach),
        deflectionAngleDeg: Math.max(0.5, shockWedgeDeg),
        gamma: Math.max(1.1, Math.min(1.67, shockGamma)),
      });
    } catch {
      return null;
    }
  }, [shockMach, shockWedgeDeg, shockGamma]);

  const shockSvgUri = useMemo(
    () =>
      shockEval
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(shockEval.thetaBetaSvg)}`
        : null,
    [shockEval],
  );

  const expRes = useMemo(() => {
    try {
      return evaluatePrandtlMeyerPanel(Math.max(1.0, expMach), Math.max(0.5, expTurnDeg), shockGamma);
    } catch {
      return null;
    }
  }, [expMach, expTurnDeg, shockGamma]);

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
          Airfoil
        </DockTab>
        <DockTab
          active={tab === 'acoustic-muffler'}
          onClick={() => setTab('acoustic-muffler')}
          cadTabId="aero-acoustic-muffler"
        >
          Acoustics
        </DockTab>
        <DockTab
          active={tab === 'supersonic'}
          onClick={() => setTab('supersonic')}
          cadTabId="aero-supersonic"
        >
          Supersonic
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
      ) : tab === 'acoustic-muffler' ? (
        <div className="flex flex-col gap-2.5" data-acoustic-muffler-panel="true">
          <div className="grid grid-cols-3 gap-1">
            <Button
              type="button"
              size="xs"
              variant={mufSubMode === 'chamber' ? 'secondary' : 'outline'}
              onClick={() => setMufSubMode('chamber')}
              data-cad-tab="muf-sub-chamber"
            >
              Chamber
            </Button>
            <Button
              type="button"
              size="xs"
              variant={mufSubMode === 'quarter-wave' ? 'secondary' : 'outline'}
              onClick={() => setMufSubMode('quarter-wave')}
              data-cad-tab="muf-sub-qwave"
            >
              1/4-Wave
            </Button>
            <Button
              type="button"
              size="xs"
              variant={mufSubMode === 'lbm-shell' ? 'secondary' : 'outline'}
              onClick={() => setMufSubMode('lbm-shell')}
              data-cad-tab="muf-sub-lbm-shell"
            >
              LBM/Shell
            </Button>
          </div>
          {mufSubMode === 'quarter-wave' ? (
            <QuarterWaveStubSection />
          ) : mufSubMode === 'lbm-shell' ? (
            <LbmStreamlinesShellSection />
          ) : (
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
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-aero-supersonic-panel="true">
          <InspectorSection
            title="Oblique Shock (θ-β-M, NACA 1135)"
            meta={
              shockEval && (
                <Badge
                  variant={shockEval.result.isShockDetached ? 'destructive' : 'secondary'}
                  className="font-mono text-[10px]"
                >
                  {shockEval.result.isShockDetached
                    ? 'BOW DETACHED'
                    : `β ${(shockEval.result.weakShockAngleDeg ?? 0).toFixed(1)}°`}
                </Badge>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Shock Ramp Preset
                <NativeSelect
                  aria-label="Oblique Shock Preset"
                  value={shockPresetId}
                  onChange={(e) => applyShockPreset(e.target.value as ObliqueShockPresetId)}
                  className="h-6 w-full text-[11px]"
                >
                  {OBLIQUE_SHOCK_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Mach M₁
                  <Input
                    type="number"
                    min="1.1"
                    step="0.2"
                    value={shockMach}
                    onChange={(e) => setShockMach(Math.max(1.1, Number(e.target.value) || 2))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Wedge θ (°)
                  <Input
                    type="number"
                    min="1"
                    step="2"
                    value={shockWedgeDeg}
                    onChange={(e) => setShockWedgeDeg(Math.max(1, Number(e.target.value) || 10))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Gamma γ
                  <Input
                    type="number"
                    min="1.1"
                    max="1.67"
                    step="0.05"
                    value={shockGamma}
                    onChange={(e) => setShockGamma(Math.max(1.1, Number(e.target.value) || 1.4))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {shockEval && (
              <>
                {shockSvgUri && (
                  <div className="overflow-hidden rounded-md border border-border/60 bg-[#14171c]">
                    <img
                      src={shockSvgUri}
                      alt="Supersonic oblique shock theta-beta-M curve"
                      className="block w-full"
                    />
                  </div>
                )}
                <MetricGrid>
                  <MetricCard
                    label="Downstream M₂"
                    value={
                      shockEval.result.downstreamMach !== null
                        ? shockEval.result.downstreamMach.toFixed(2)
                        : 'Detached'
                    }
                  />
                  <MetricCard
                    label="Max Attached θ"
                    value={`${shockEval.result.maxDeflectionAngleDeg.toFixed(1)}°`}
                  />
                  <MetricCard
                    label="p₂/p₁ · T₂/T₁"
                    value={
                      shockEval.result.staticPressureRatioP2OverP1 !== null &&
                      shockEval.result.staticTemperatureRatioT2OverT1 !== null
                        ? `${shockEval.result.staticPressureRatioP2OverP1.toFixed(2)}× · ${shockEval.result.staticTemperatureRatioT2OverT1.toFixed(2)}×`
                        : 'Bow Shock'
                    }
                    wide
                  />
                  <MetricCard
                    label="Total P Recovery"
                    value={
                      shockEval.result.totalPressureRecoveryP02OverP01 !== null
                        ? `${(shockEval.result.totalPressureRecoveryP02OverP01 * 100).toFixed(1)}%`
                        : '—'
                    }
                  />
                  <MetricCard
                    label="Mach Angle μ₁"
                    value={`${shockEval.result.machWaveAngleDeg.toFixed(1)}°`}
                  />
                </MetricGrid>
              </>
            )}
          </InspectorSection>

          <InspectorSection
            title="Prandtl-Meyer Expansion Fan"
            meta={
              expRes && (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  M₂ {expRes.downstreamMach.toFixed(2)}
                </Badge>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Expansion Corner Preset
                <NativeSelect
                  aria-label="Prandtl-Meyer Expansion Preset"
                  value={expPresetId}
                  onChange={(e) => applyExpPreset(e.target.value as ExpansionPresetId)}
                  className="h-6 w-full text-[11px]"
                >
                  {EXPANSION_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Upstream M₁
                  <Input
                    type="number"
                    min="1.0"
                    step="0.2"
                    value={expMach}
                    onChange={(e) => setExpMach(Math.max(1.0, Number(e.target.value) || 2))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Turn Angle (°)
                  <Input
                    type="number"
                    min="1"
                    step="2"
                    value={expTurnDeg}
                    onChange={(e) => setExpTurnDeg(Math.max(1, Number(e.target.value) || 10))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>
            {expRes && (
              <MetricGrid>
                <MetricCard
                  label="ν(M₁) → ν(M₂)"
                  value={`${expRes.upstreamPrandtlMeyerDeg.toFixed(1)}° → ${expRes.downstreamPrandtlMeyerDeg.toFixed(1)}°`}
                  wide
                />
                <MetricCard
                  label="Pressure p₂/p₁"
                  value={`${expRes.staticPressureRatioP2OverP1.toFixed(3)}×`}
                />
                <MetricCard
                  label="Temp T₂/T₁"
                  value={`${expRes.staticTemperatureRatioT2OverT1.toFixed(3)}×`}
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}
