import { useMemo, useState } from 'react';
import type { UltrasonicHornAlloy, UltrasonicHornProfile } from '@barocss/cad-cae/manufacturing';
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
  INDUCTION_HEATING_PRESETS,
  JOMINY_STEEL_PRESETS,
  ULTRASONIC_ALLOY_OPTIONS,
  ULTRASONIC_HORN_PRESETS,
  ULTRASONIC_PROFILE_OPTIONS,
  buildUltrasonicHornStudioDoc,
  evaluateInductionPanel,
  evaluateJominyPanel,
  evaluateUltrasonicHornPanel,
  getInductionPreset,
  getJominyPreset,
  getUltrasonicHornPreset,
  type InductionPresetId,
  type JominyPresetId,
  type UltrasonicHornPresetId,
} from './thermalUltrasonicPanelModel';
import { WireDrawingWlfSection } from './WireDrawingWlfSection';

export interface ThermalUltrasonicLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type ThermalUltrasonicTab = 'sonotrode' | 'induction' | 'jominy' | 'wire-wlf';

const REGIME_LABELS = {
  'inefficient-cancellation': 'CANCEL LOSS',
  'through-heating': 'THROUGH-HEAT',
  'surface-hardening': 'CASE-HARDEN',
} as const;

const WELDABILITY_LABELS = {
  good: 'GOOD WELD',
  preheat_recommended: 'PREHEAT',
  high_preheat_and_pwht: 'PREHEAT+PWHT',
} as const;

export function ThermalUltrasonicLabPanel({ onCommit }: ThermalUltrasonicLabPanelProps) {
  const [tab, setTab] = useState<ThermalUltrasonicTab>('sonotrode');

  // Ultrasonic Welding Horn (Sonotrode) state
  const initHorn = ULTRASONIC_HORN_PRESETS[0];
  const [hornPresetId, setHornPresetId] = useState<UltrasonicHornPresetId>(initHorn.id);
  const [hornProfile, setHornProfile] = useState<UltrasonicHornProfile>(initHorn.input.profile);
  const [hornAlloy, setHornAlloy] = useState<UltrasonicHornAlloy>(
    initHorn.input.alloy ?? 'ti-6al-4v',
  );
  const [hornFreqKhz, setHornFreqKhz] = useState<number>(initHorn.input.frequencyHz / 1000);
  const [hornD1Mm, setHornD1Mm] = useState<number>(initHorn.input.inputDiameterMm);
  const [hornD2Mm, setHornD2Mm] = useState<number>(initHorn.input.outputDiameterMm);
  const [hornAmpUm, setHornAmpUm] = useState<number>(initHorn.input.inputAmplitudeUm ?? 15);
  const [loadedMsg, setLoadedMsg] = useState<string | null>(null);

  // Induction Heating Coil state
  const initInd = INDUCTION_HEATING_PRESETS[0];
  const [indPresetId, setIndPresetId] = useState<InductionPresetId>(initInd.id);
  const [indFreqKhz, setIndFreqKhz] = useState<number>(initInd.input.frequencyHz / 1000);
  const [indDiaMm, setIndDiaMm] = useState<number>(initInd.input.workpieceDiameterMM);
  const [indCoilIdMm, setIndCoilIdMm] = useState<number>(initInd.input.coilInnerDiameterMM);
  const [indTimeS, setIndTimeS] = useState<number>(initInd.input.heatingTimeS);

  // ASTM A255 Grossmann Steel Hardenability state
  const initJom = JOMINY_STEEL_PRESETS[0];
  const [jomPresetId, setJomPresetId] = useState<JominyPresetId>(initJom.id);
  const [jomCarbon, setJomCarbon] = useState<number>(initJom.input.carbonPct);
  const [jomCr, setJomCr] = useState<number>(initJom.input.chromiumPct ?? 0);
  const [jomQuenchH, setJomQuenchH] = useState<number>(initJom.input.quenchSeverityHPerIn ?? 0.5);
  const [jomBarDiaMm, setJomBarDiaMm] = useState<number>(initJom.input.barDiameterMm ?? 50);

  const selectHornPreset = (id: UltrasonicHornPresetId) => {
    const p = getUltrasonicHornPreset(id);
    setHornPresetId(p.id);
    setHornProfile(p.input.profile);
    setHornAlloy(p.input.alloy ?? 'ti-6al-4v');
    setHornFreqKhz(p.input.frequencyHz / 1000);
    setHornD1Mm(p.input.inputDiameterMm);
    setHornD2Mm(p.input.outputDiameterMm);
    setHornAmpUm(p.input.inputAmplitudeUm ?? 15);
    setLoadedMsg(null);
  };

  const selectIndPreset = (id: InductionPresetId) => {
    const p = getInductionPreset(id);
    setIndPresetId(p.id);
    setIndFreqKhz(p.input.frequencyHz / 1000);
    setIndDiaMm(p.input.workpieceDiameterMM);
    setIndCoilIdMm(p.input.coilInnerDiameterMM);
    setIndTimeS(p.input.heatingTimeS);
  };

  const selectJomPreset = (id: JominyPresetId) => {
    const p = getJominyPreset(id);
    setJomPresetId(p.id);
    setJomCarbon(p.input.carbonPct);
    setJomCr(p.input.chromiumPct ?? 0);
    setJomQuenchH(p.input.quenchSeverityHPerIn ?? 0.5);
    setJomBarDiaMm(p.input.barDiameterMm ?? 50);
  };

  const hornInput = useMemo(() => {
    const d2 = Math.max(4, hornD2Mm);
    const d1 = Math.max(d2 + 2, hornD1Mm);
    return {
      profile: hornProfile,
      alloy: hornAlloy,
      frequencyHz: Math.max(10_000, hornFreqKhz * 1000),
      inputDiameterMm: d1,
      outputDiameterMm: d2,
      inputAmplitudeUm: Math.max(1, hornAmpUm),
      stressConcentrationKt: hornProfile === 'stepped' ? 1.5 : 1.0,
    };
  }, [hornProfile, hornAlloy, hornFreqKhz, hornD1Mm, hornD2Mm, hornAmpUm]);

  const hornEval = useMemo(() => {
    try {
      return evaluateUltrasonicHornPanel(hornInput);
    } catch {
      return null;
    }
  }, [hornInput]);

  const indRes = useMemo(() => {
    try {
      const base = getInductionPreset(indPresetId).input;
      const dw = Math.max(8, indDiaMm);
      const dc = Math.max(dw + 4, indCoilIdMm);
      return evaluateInductionPanel({
        ...base,
        frequencyHz: Math.max(200, indFreqKhz * 1000),
        workpieceDiameterMM: dw,
        coilInnerDiameterMM: dc,
        heatingTimeS: Math.max(1, indTimeS),
      });
    } catch {
      return null;
    }
  }, [indPresetId, indFreqKhz, indDiaMm, indCoilIdMm, indTimeS]);

  const jomRes = useMemo(() => {
    try {
      const base = getJominyPreset(jomPresetId).input;
      return evaluateJominyPanel({
        ...base,
        carbonPct: Math.min(1.15, Math.max(0.05, jomCarbon)),
        chromiumPct: Math.max(0, jomCr),
        quenchSeverityHPerIn: Math.max(0.1, jomQuenchH),
        barDiameterMm: Math.max(5, jomBarDiaMm),
      });
    } catch {
      return null;
    }
  }, [jomPresetId, jomCarbon, jomCr, jomQuenchH, jomBarDiaMm]);

  const loadSonotrode3D = () => {
    if (!hornEval) return;
    const nextDoc = buildUltrasonicHornStudioDoc(hornInput, hornEval.result);
    if (onCommit(nextDoc, true)) {
      setLoadedMsg(
        `Loaded 3D ${hornInput.profile} horn (L=${hornEval.result.resonantLengthMm.toFixed(1)} mm)`,
      );
    }
  };

  // Build 2D acoustic waveguide contour path in 260×96 SVG viewBox
  const hornSvg = useMemo(() => {
    if (!hornEval || hornEval.contour.length < 2) return null;
    const L = hornEval.result.resonantLengthMm;
    const maxR = Math.max(...hornEval.contour.map(p => p.rMm), 1);
    const padX = 16;
    const plotW = 228;
    const cy = 48;
    const maxHalfH = 34;

    const toX = (z: number) => padX + (z / L) * plotW;
    const toYTop = (r: number) => cy - (r / maxR) * maxHalfH;
    const toYBot = (r: number) => cy + (r / maxR) * maxHalfH;

    const upper = hornEval.contour.map(p => `${toX(p.zMm).toFixed(1)},${toYTop(p.rMm).toFixed(1)}`);
    const lower = [...hornEval.contour]
      .reverse()
      .map(p => `${toX(p.zMm).toFixed(1)},${toYBot(p.rMm).toFixed(1)}`);
    const polygon = [...upper, ...lower].join(' ');

    return {
      polygon,
      nodeX: toX(hornEval.result.nodalPlaneFromInputMm),
      stressX: toX(hornEval.result.peakStressLocationFromInputMm),
    };
  }, [hornEval]);

  return (
    <div className="flex flex-col gap-2.5" data-thermal-ultrasonic-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'sonotrode'}
          onClick={() => setTab('sonotrode')}
          cadTabId="tu-sonotrode"
        >
          Sonotrode
        </DockTab>
        <DockTab
          active={tab === 'induction'}
          onClick={() => setTab('induction')}
          cadTabId="tu-induction"
        >
          Induction
        </DockTab>
        <DockTab active={tab === 'jominy'} onClick={() => setTab('jominy')} cadTabId="tu-jominy">
          Jominy
        </DockTab>
        <DockTab
          active={tab === 'wire-wlf'}
          onClick={() => setTab('wire-wlf')}
          cadTabId="tu-wire-wlf"
        >
          Wire/WLF
        </DockTab>
      </DockTabs>

      {tab === 'sonotrode' ? (
        <div className="flex flex-col gap-2.5" data-ultrasonic-horn-panel="true">
          <InspectorSection
            title="Ultrasonic Welding Horn (1D Webster)"
            meta={
              hornEval && (
                <Badge
                  variant={hornEval.result.fatigueSafe ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {hornEval.result.fatigueSafe
                    ? `SF ${hornEval.result.fatigueSafetyFactor.toFixed(2)}`
                    : `FATIGUE FAIL`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Sonotrode Preset</span>
              <NativeSelect
                aria-label="Sonotrode Preset"
                value={hornPresetId}
                onChange={e => selectHornPreset(e.target.value as UltrasonicHornPresetId)}
                className="h-7 text-[11px]"
              >
                {ULTRASONIC_HORN_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Waveguide Profile</span>
                <NativeSelect
                  aria-label="Waveguide Profile"
                  value={hornProfile}
                  onChange={e => setHornProfile(e.target.value as UltrasonicHornProfile)}
                  className="h-7 text-[11px]"
                >
                  {ULTRASONIC_PROFILE_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Horn Alloy</span>
                <NativeSelect
                  aria-label="Horn Alloy"
                  value={hornAlloy}
                  onChange={e => setHornAlloy(e.target.value as UltrasonicHornAlloy)}
                  className="h-7 text-[11px]"
                >
                  {ULTRASONIC_ALLOY_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Freq f (kHz)</span>
                <Input
                  type="number"
                  min="10"
                  max="60"
                  step="1"
                  value={hornFreqKhz}
                  onChange={e => setHornFreqKhz(Number(e.target.value) || 20)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Input Amp ξ₁ (µm)</span>
                <Input
                  type="number"
                  min="1"
                  max="50"
                  step="1"
                  value={hornAmpUm}
                  onChange={e => setHornAmpUm(Number(e.target.value) || 12)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Booster Ø D₁ (mm)</span>
                <Input
                  type="number"
                  min="12"
                  max="120"
                  step="2"
                  value={hornD1Mm}
                  onChange={e => setHornD1Mm(Number(e.target.value) || 50)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Tip Ø D₂ (mm)</span>
                <Input
                  type="number"
                  min="4"
                  max="80"
                  step="2"
                  value={hornD2Mm}
                  onChange={e => setHornD2Mm(Number(e.target.value) || 20)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            {hornSvg && (
              <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
                <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>Acoustic Profile (Nodal Flange &amp; Peak Stress)</span>
                  <span className="font-mono text-[9.5px] text-[var(--accent)]">
                    L = {hornEval?.result.resonantLengthMm.toFixed(1)} mm
                  </span>
                </div>
                <svg
                  viewBox="0 0 260 96"
                  className="h-[88px] w-full"
                  role="img"
                  aria-label="Ultrasonic horn acoustic contour"
                >
                  <line
                    x1="12"
                    y1="48"
                    x2="248"
                    y2="48"
                    stroke="currentColor"
                    strokeOpacity="0.18"
                    strokeDasharray="3 3"
                  />
                  <polygon
                    points={hornSvg.polygon}
                    fill="var(--accent)"
                    fillOpacity="0.22"
                    stroke="var(--accent)"
                    strokeWidth="1.5"
                  />
                  <line
                    x1={hornSvg.nodeX}
                    y1="8"
                    x2={hornSvg.nodeX}
                    y2="88"
                    stroke="#38bdf8"
                    strokeWidth="1.2"
                    strokeDasharray="3 2"
                  />
                  <line
                    x1={hornSvg.stressX}
                    y1="14"
                    x2={hornSvg.stressX}
                    y2="82"
                    stroke="#f97316"
                    strokeWidth="1.2"
                    strokeDasharray="2 2"
                  />
                  <text x="16" y="13" fill="currentColor" fillOpacity="0.65" fontSize="8">
                    Booster D₁
                  </text>
                  <text
                    x="244"
                    y="13"
                    textAnchor="end"
                    fill="currentColor"
                    fillOpacity="0.65"
                    fontSize="8"
                  >
                    Tip D₂
                  </text>
                  <text x={hornSvg.nodeX + 3} y="92" fill="#38bdf8" fontSize="8">
                    Node
                  </text>
                </svg>
              </div>
            )}

            <Button
              type="button"
              size="xs"
              variant="secondary"
              data-load-sonotrode-3d="true"
              onClick={loadSonotrode3D}
              className="w-full"
            >
              Load 3D Sonotrode in Viewport
            </Button>

            {loadedMsg && (
              <div className="text-[10.5px] text-[var(--accent)]" data-sonotrode-loaded="true">
                {loadedMsg}
              </div>
            )}
          </InspectorSection>

          {hornEval && (
            <MetricGrid>
              <MetricCard
                label="Resonant L"
                value={`${hornEval.result.resonantLengthMm.toFixed(1)} mm`}
              />
              <MetricCard
                label="Nodal Plane"
                value={`${hornEval.result.nodalPlaneFromInputMm.toFixed(1)} mm`}
              />
              <MetricCard
                label="Amp Gain M"
                value={`${hornEval.result.amplitudeGainM.toFixed(2)}×`}
              />
              <MetricCard
                label="Tip Amp ξ₂"
                value={`${hornEval.result.outputAmplitudeUm.toFixed(1)} µm`}
              />
              <MetricCard
                label="Peak Stress"
                value={`${hornEval.result.peakAxialStressMpa.toFixed(0)} MPa`}
              />
              <MetricCard
                label="Fatigue SF"
                value={`${hornEval.result.fatigueSafetyFactor.toFixed(2)}`}
              />
            </MetricGrid>
          )}
        </div>
      ) : tab === 'induction' ? (
        <div className="flex flex-col gap-2.5" data-induction-heating-panel="true">
          <InspectorSection
            title="Induction Coil &amp; Skin Depth"
            meta={
              indRes && (
                <Badge
                  variant={
                    indRes.heatingRegime === 'inefficient-cancellation'
                      ? 'destructive'
                      : 'secondary'
                  }
                  className="font-mono text-[10px]"
                >
                  {REGIME_LABELS[indRes.heatingRegime]}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Induction Process Preset</span>
              <NativeSelect
                aria-label="Induction Process Preset"
                value={indPresetId}
                onChange={e => selectIndPreset(e.target.value as InductionPresetId)}
                className="h-7 text-[11px]"
              >
                {INDUCTION_HEATING_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Inverter f (kHz)</span>
                <Input
                  type="number"
                  min="0.2"
                  max="300"
                  step="0.5"
                  value={indFreqKhz}
                  onChange={e => setIndFreqKhz(Number(e.target.value) || 3)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Billet Ø D_w (mm)</span>
                <Input
                  type="number"
                  min="8"
                  max="300"
                  step="5"
                  value={indDiaMm}
                  onChange={e => setIndDiaMm(Number(e.target.value) || 60)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Coil ID D_c (mm)</span>
                <Input
                  type="number"
                  min="12"
                  max="360"
                  step="2"
                  value={indCoilIdMm}
                  onChange={e => setIndCoilIdMm(Number(e.target.value) || 76)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Cycle Time (s)</span>
                <Input
                  type="number"
                  min="1"
                  max="600"
                  step="1"
                  value={indTimeS}
                  onChange={e => setIndTimeS(Number(e.target.value) || 30)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            {indRes && (
              <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
                <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>Billet Eddy-Current Skin Layer</span>
                  <span className="font-mono text-[9.5px] text-[var(--accent)]">
                    D/δ = {indRes.diameterToSkinDepthRatio.toFixed(1)}
                  </span>
                </div>
                <svg
                  viewBox="0 0 260 88"
                  className="h-[80px] w-full"
                  role="img"
                  aria-label="Induction skin depth cross-section"
                >
                  {/* Copper work coil */}
                  <circle
                    cx="56"
                    cy="44"
                    r="35"
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth="4"
                    strokeOpacity="0.65"
                  />
                  {/* Billet body */}
                  <circle
                    cx="56"
                    cy="44"
                    r="26"
                    fill="currentColor"
                    fillOpacity="0.12"
                    stroke="var(--accent)"
                    strokeWidth={Math.min(
                      20,
                      Math.max(2, (indRes.skinDepthMM / (indDiaMm * 0.5)) * 26),
                    )}
                    strokeOpacity="0.7"
                  />
                  <text x="108" y="28" fill="currentColor" fillOpacity="0.85" fontSize="9">
                    Skin Depth δ = {indRes.skinDepthMM.toFixed(2)} mm
                  </text>
                  <text x="108" y="46" fill="currentColor" fillOpacity="0.7" fontSize="8.5">
                    Mass {indRes.workpieceMassKg.toFixed(2)} kg · Spec{' '}
                    {indRes.specificEnergyKWhPerKg.toFixed(3)} kWh/kg
                  </text>
                  <text x="108" y="64" fill="var(--accent)" fontSize="8.5">
                    Coil η = {(indRes.coilElectricalEfficiency * 100).toFixed(1)}% · Loss{' '}
                    {indRes.coilCopperLossKW.toFixed(1)} kW
                  </text>
                </svg>
              </div>
            )}
          </InspectorSection>

          {indRes && (
            <MetricGrid>
              <MetricCard label="Skin Depth δ" value={`${indRes.skinDepthMM.toFixed(2)} mm`} />
              <MetricCard label="D / δ Ratio" value={`${indRes.diameterToSkinDepthRatio.toFixed(1)}`} />
              <MetricCard
                label="Opt Through f"
                value={`${(indRes.optimalThroughHeatingFreqHz / 1000).toFixed(2)} kHz`}
              />
              <MetricCard
                label="Workpiece P"
                value={`${indRes.requiredWorkpiecePowerKW.toFixed(1)} kW`}
              />
              <MetricCard
                label="Coil Eff η"
                value={`${(indRes.coilElectricalEfficiency * 100).toFixed(1)}%`}
              />
              <MetricCard
                label="Inverter In"
                value={`${indRes.requiredInverterInputKW.toFixed(1)} kW`}
              />
            </MetricGrid>
          )}
        </div>
      ) : tab === 'jominy' ? (
        <div className="flex flex-col gap-2.5" data-jominy-hardenability-panel="true">
          <InspectorSection
            title="ASTM A255 Grossmann Hardenability"
            meta={
              jomRes && (
                <Badge
                  variant={jomRes.achievesThroughHardening ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {jomRes.achievesThroughHardening ? 'THROUGH-HARD' : 'CORE SOFT'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Steel Grade &amp; Quench Preset</span>
              <NativeSelect
                aria-label="Steel Grade Preset"
                value={jomPresetId}
                onChange={e => selectJomPreset(e.target.value as JominyPresetId)}
                className="h-7 text-[11px]"
              >
                {JOMINY_STEEL_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Carbon C (wt%)</span>
                <Input
                  type="number"
                  min="0.05"
                  max="1.10"
                  step="0.02"
                  value={jomCarbon}
                  onChange={e => setJomCarbon(Number(e.target.value) || 0.4)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Chromium Cr (wt%)</span>
                <Input
                  type="number"
                  min="0"
                  max="5"
                  step="0.1"
                  value={jomCr}
                  onChange={e => setJomCr(Math.max(0, Number(e.target.value) || 0))}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Quench H (in⁻¹)</span>
                <Input
                  type="number"
                  min="0.15"
                  max="3.0"
                  step="0.05"
                  value={jomQuenchH}
                  onChange={e => setJomQuenchH(Number(e.target.value) || 0.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Target Bar Ø (mm)</span>
                <Input
                  type="number"
                  min="5"
                  max="300"
                  step="5"
                  value={jomBarDiaMm}
                  onChange={e => setJomBarDiaMm(Number(e.target.value) || 50)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            {jomRes && (
              <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
                <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>ASTM A255 Alloy Multiplying Factors</span>
                  <span className="font-mono text-[9.5px] text-[var(--accent)]">
                    D_base = {(jomRes.baseCarbonDiameterIn * 25.4).toFixed(1)} mm
                  </span>
                </div>
                <svg
                  viewBox="0 0 260 76"
                  className="h-[72px] w-full"
                  role="img"
                  aria-label="ASTM A255 alloy multiplying factors"
                >
                  {(
                    [
                      ['Mn', jomRes.multiplyingFactors.mn],
                      ['Cr', jomRes.multiplyingFactors.cr],
                      ['Mo', jomRes.multiplyingFactors.mo],
                      ['Ni', jomRes.multiplyingFactors.ni],
                      ['Si', jomRes.multiplyingFactors.si],
                    ] as const
                  ).map(([el, val], idx) => {
                    const y = 12 + idx * 14;
                    const barW = Math.min(170, Math.max(8, (val / 5.5) * 170));
                    return (
                      <g key={el}>
                        <text x="6" y={y + 4} fill="currentColor" fillOpacity="0.7" fontSize="8.5">
                          {el}
                        </text>
                        <rect
                          x="30"
                          y={y - 4}
                          width={barW}
                          height="8"
                          rx="2"
                          fill="var(--accent)"
                          fillOpacity={val > 1.05 ? 0.8 : 0.3}
                        />
                        <text
                          x={36 + barW}
                          y={y + 3.5}
                          fill="currentColor"
                          fillOpacity="0.85"
                          fontSize="8.5"
                        >
                          {val.toFixed(2)}×
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}
          </InspectorSection>

          {jomRes && (
            <MetricGrid>
              <MetricCard
                label="Ideal D_I"
                value={`${jomRes.idealCriticalDiameterMm.toFixed(1)} mm`}
              />
              <MetricCard
                label="Actual D_c"
                value={`${jomRes.actualCriticalDiameterMm.toFixed(1)} mm`}
              />
              <MetricCard
                label="IIW CE"
                value={`${jomRes.carbonEquivalentIiw.toFixed(2)}%`}
              />
              <MetricCard
                label="Ito-Bessyo Pcm"
                value={`${jomRes.itoBessyoPcm.toFixed(2)}%`}
              />
              <MetricCard
                label="Weldability"
                value={WELDABILITY_LABELS[jomRes.weldabilityClass]}
                wide
              />
            </MetricGrid>
          )}
        </div>
      ) : (
        <WireDrawingWlfSection />
      )}
    </div>
  );
}
