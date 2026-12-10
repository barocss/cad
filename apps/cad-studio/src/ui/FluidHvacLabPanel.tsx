import { useMemo, useState } from 'react';
import type { OrificeTappingType } from '@barocss/cad-cae/multiphysics';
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
  ACCUMULATOR_SURGE_PRESETS,
  ORIFICE_PRESETS,
  ORIFICE_TAPPING_OPTIONS,
  PSYCHRO_COIL_PRESETS,
  PSYCHRO_SATURATION_CURVE,
  evaluateAccumulatorSurgePanel,
  evaluateOrificePanel,
  evaluatePsychroPanel,
  getOrificePreset,
  getPsychroPreset,
  getSurgePreset,
  type OrificePresetId,
  type PsychroPresetId,
  type SurgePresetId,
} from './fluidHvacPanelModel';
import { HvacFanMixSection } from './HvacFanMixSection';
import { OrificeRhgSection } from './OrificeRhgSection';

export interface FluidHvacLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type FluidHvacTab = 'orifice' | 'psychro' | 'surge' | 'fan-mix';

export function FluidHvacLabPanel(_props: FluidHvacLabPanelProps) {
  const [tab, setTab] = useState<FluidHvacTab>('orifice');
  const [orifSubMode, setOrifSubMode] = useState<'flowmeter' | 'rhg-curve'>('flowmeter');

  // ISO 5167-2 Orifice Plate state
  const initOrif = ORIFICE_PRESETS[0];
  const [orifPresetId, setOrifPresetId] = useState<OrificePresetId>(initOrif.id);
  const [orifTap, setOrifTap] = useState<OrificeTappingType>(initOrif.input.tappingType);
  const [orifPipeMm, setOrifPipeMm] = useState<number>(initOrif.input.pipeInnerDiameterMm);
  const [orifBoreMm, setOrifBoreMm] = useState<number>(initOrif.input.orificeBoreDiameterMm);
  const [orifDpKpa, setOrifDpKpa] = useState<number>(initOrif.input.differentialPressureKpa);

  // ASHRAE Psychrometrics state
  const initPsy = PSYCHRO_COIL_PRESETS[0];
  const [psyPresetId, setPsyPresetId] = useState<PsychroPresetId>(initPsy.id);
  const [psyFlowKgS, setPsyFlowKgS] = useState<number>(initPsy.input.dryAirMassFlowKgS);
  const [psyInDbC, setPsyInDbC] = useState<number>(initPsy.input.inlet.dryBulbC);
  const [psyInRhPct, setPsyInRhPct] = useState<number>(
    Math.round((initPsy.input.inlet.relativeHumidity ?? 0.6) * 100),
  );
  const [psyOutDbC, setPsyOutDbC] = useState<number>(initPsy.input.outlet.dryBulbC);

  // Hydraulic Accumulator & Water-Hammer Surge state
  const initSrg = ACCUMULATOR_SURGE_PRESETS[0];
  const [srgPresetId, setSrgPresetId] = useState<SurgePresetId>(initSrg.id);
  const [accP2Bar, setAccP2Bar] = useState<number>(initSrg.accumulator.maxPressureBarAbs);
  const [accOilL, setAccOilL] = useState<number>(initSrg.accumulator.requiredOilVolumeL ?? 6);
  const [srgVelMs, setSrgVelMs] = useState<number>(initSrg.surge.initialVelocityMs);
  const [srgCloseS, setSrgCloseS] = useState<number>(initSrg.surge.valveClosureTimeS);

  const selectOrifPreset = (id: OrificePresetId) => {
    const p = getOrificePreset(id);
    setOrifPresetId(p.id);
    setOrifTap(p.input.tappingType);
    setOrifPipeMm(p.input.pipeInnerDiameterMm);
    setOrifBoreMm(p.input.orificeBoreDiameterMm);
    setOrifDpKpa(p.input.differentialPressureKpa);
  };

  const selectPsyPreset = (id: PsychroPresetId) => {
    const p = getPsychroPreset(id);
    setPsyPresetId(p.id);
    setPsyFlowKgS(p.input.dryAirMassFlowKgS);
    setPsyInDbC(p.input.inlet.dryBulbC);
    setPsyInRhPct(Math.round((p.input.inlet.relativeHumidity ?? 0.6) * 100));
    setPsyOutDbC(p.input.outlet.dryBulbC);
  };

  const selectSrgPreset = (id: SurgePresetId) => {
    const p = getSurgePreset(id);
    setSrgPresetId(p.id);
    setAccP2Bar(p.accumulator.maxPressureBarAbs);
    setAccOilL(p.accumulator.requiredOilVolumeL ?? 6);
    setSrgVelMs(p.surge.initialVelocityMs);
    setSrgCloseS(p.surge.valveClosureTimeS);
  };

  const orifRes = useMemo(() => {
    try {
      const base = getOrificePreset(orifPresetId).input;
      const dPipe = Math.max(25, orifPipeMm);
      const dBore = Math.min(dPipe * 0.78, Math.max(dPipe * 0.18, orifBoreMm));
      return evaluateOrificePanel({
        ...base,
        tappingType: orifTap,
        pipeInnerDiameterMm: dPipe,
        orificeBoreDiameterMm: dBore,
        differentialPressureKpa: Math.min(base.upstreamPressureKpa * 0.5, Math.max(0.5, orifDpKpa)),
      });
    } catch {
      return null;
    }
  }, [orifPresetId, orifTap, orifPipeMm, orifBoreMm, orifDpKpa]);

  const psyRes = useMemo(() => {
    try {
      const base = getPsychroPreset(psyPresetId).input;
      return evaluatePsychroPanel({
        dryAirMassFlowKgS: Math.max(0.1, psyFlowKgS),
        inlet: {
          dryBulbC: Math.min(50, Math.max(5, psyInDbC)),
          relativeHumidity: Math.min(1, Math.max(0.05, psyInRhPct / 100)),
        },
        outlet: {
          dryBulbC: Math.min(45, Math.max(2, psyOutDbC)),
          relativeHumidity: base.outlet.relativeHumidity ?? 0.95,
        },
      });
    } catch {
      return null;
    }
  }, [psyPresetId, psyFlowKgS, psyInDbC, psyInRhPct, psyOutDbC]);

  const srgRes = useMemo(() => {
    try {
      const base = getSurgePreset(srgPresetId);
      const p1 = base.accumulator.minPressureBarAbs;
      const p2 = Math.max(p1 + 2, accP2Bar);
      return evaluateAccumulatorSurgePanel(
        {
          ...base.accumulator,
          maxPressureBarAbs: p2,
          requiredOilVolumeL: Math.max(0.2, accOilL),
        },
        {
          ...base.surge,
          initialVelocityMs: Math.max(0.2, srgVelMs),
          valveClosureTimeS: Math.max(0.005, srgCloseS),
        },
      );
    } catch {
      return null;
    }
  }, [srgPresetId, accP2Bar, accOilL, srgVelMs, srgCloseS]);

  // Psychrometric chart coordinates (T: 0..45°C -> x: 18..244, W: 0..36 g/kg -> y: 80..10)
  const psySvg = useMemo(() => {
    if (!psyRes) return null;
    const toX = (t: number) => 18 + (Math.min(45, Math.max(0, t)) / 45) * 226;
    const toY = (wG: number) => 80 - (Math.min(36, Math.max(0, wG)) / 36) * 70;

    const satPolyline = PSYCHRO_SATURATION_CURVE.map(
      pt => `${toX(pt.tempC).toFixed(1)},${toY(pt.wGPerKg).toFixed(1)}`,
    ).join(' ');

    const inX = toX(psyRes.inletState.dryBulbC);
    const inY = toY(psyRes.inletState.humidityRatioKgPerKg * 1000);
    const outX = toX(psyRes.outletState.dryBulbC);
    const outY = toY(psyRes.outletState.humidityRatioKgPerKg * 1000);
    return { satPolyline, inX, inY, outX, outY };
  }, [psyRes]);

  return (
    <div className="flex flex-col gap-2.5" data-fluid-hvac-lab-panel="true">
      <DockTabs>
        <DockTab active={tab === 'orifice'} onClick={() => setTab('orifice')} cadTabId="fh-orifice">
          Orifice
        </DockTab>
        <DockTab active={tab === 'psychro'} onClick={() => setTab('psychro')} cadTabId="fh-psychro">
          Psychro
        </DockTab>
        <DockTab active={tab === 'surge'} onClick={() => setTab('surge')} cadTabId="fh-surge">
          Surge
        </DockTab>
        <DockTab active={tab === 'fan-mix'} onClick={() => setTab('fan-mix')} cadTabId="fh-fan-mix">
          Fan/Mix
        </DockTab>
      </DockTabs>

      {tab === 'orifice' ? (
        <div className="flex flex-col gap-2.5" data-orifice-iso5167-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={orifSubMode === 'flowmeter' ? 'secondary' : 'outline'}
              onClick={() => setOrifSubMode('flowmeter')}
              data-cad-tab="orif-sub-flowmeter"
            >
              Flowmeter
            </Button>
            <Button
              type="button"
              size="xs"
              variant={orifSubMode === 'rhg-curve' ? 'secondary' : 'outline'}
              onClick={() => setOrifSubMode('rhg-curve')}
              data-cad-tab="orif-sub-rhg"
            >
              C(β, Re)
            </Button>
          </div>
          {orifSubMode === 'rhg-curve' ? (
            <OrificeRhgSection />
          ) : (
          <>
          <InspectorSection
            title="ISO 5167-2 Orifice Flowmeter"
            meta={
              orifRes && (
                <Badge
                  variant={orifRes.withinIso5167Bounds ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {orifRes.withinIso5167Bounds ? 'ISO OK' : 'OUT OF BOUNDS'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Flowmeter Line Preset</span>
              <NativeSelect
                aria-label="Orifice Line Preset"
                value={orifPresetId}
                onChange={e => selectOrifPreset(e.target.value as OrificePresetId)}
                className="h-7 text-[11px]"
              >
                {ORIFICE_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Pressure Tapping Arrangement</span>
              <NativeSelect
                aria-label="Pressure Tapping"
                value={orifTap}
                onChange={e => setOrifTap(e.target.value as OrificeTappingType)}
                className="h-7 text-[11px]"
              >
                {ORIFICE_TAPPING_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Pipe D (mm)</span>
                <Input
                  type="number"
                  min="25"
                  max="1000"
                  step="5"
                  value={orifPipeMm}
                  onChange={e => setOrifPipeMm(Number(e.target.value) || 100)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bore d (mm)</span>
                <Input
                  type="number"
                  min="10"
                  max="750"
                  step="2"
                  value={orifBoreMm}
                  onChange={e => setOrifBoreMm(Number(e.target.value) || 60)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Δp (kPa)</span>
                <Input
                  type="number"
                  min="0.5"
                  max="400"
                  step="2"
                  value={orifDpKpa}
                  onChange={e => setOrifDpKpa(Number(e.target.value) || 25)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            {orifRes && (
              <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
                <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>Orifice Plate &amp; Vena Contracta</span>
                  <span className="font-mono text-[9.5px] text-[var(--accent)]">
                    β = {orifRes.betaRatio.toFixed(3)} · C = {orifRes.dischargeCoeffC.toFixed(4)}
                  </span>
                </div>
                <svg
                  viewBox="0 0 260 76"
                  className="h-[72px] w-full"
                  role="img"
                  aria-label="ISO 5167 orifice plate cross-section"
                >
                  {/* Pipe walls */}
                  <line x1="12" y1="14" x2="248" y2="14" stroke="currentColor" strokeWidth="2" />
                  <line x1="12" y1="62" x2="248" y2="62" stroke="currentColor" strokeWidth="2" />
                  {/* Orifice plate teeth scaled by beta */}
                  {(() => {
                    const halfGap = Math.max(5, Math.min(20, orifRes.betaRatio * 24));
                    return (
                      <>
                        <rect
                          x="116"
                          y="14"
                          width="6"
                          height={24 - halfGap}
                          fill="var(--accent)"
                        />
                        <rect
                          x="116"
                          y={38 + halfGap}
                          width="6"
                          height={24 - halfGap}
                          fill="var(--accent)"
                        />
                        {/* Flow streamline narrowing at vena contracta */}
                        <path
                          d={`M 20 22 C 80 22, 100 ${38 - halfGap + 2}, 142 ${38 - halfGap * 0.85} C 180 ${38 - halfGap * 0.85}, 200 22, 240 22`}
                          fill="none"
                          stroke="#38bdf8"
                          strokeWidth="1.2"
                          strokeDasharray="3 2"
                        />
                        <path
                          d={`M 20 54 C 80 54, 100 ${38 + halfGap - 2}, 142 ${38 + halfGap * 0.85} C 180 ${38 + halfGap * 0.85}, 200 54, 240 54`}
                          fill="none"
                          stroke="#38bdf8"
                          strokeWidth="1.2"
                          strokeDasharray="3 2"
                        />
                      </>
                    );
                  })()}
                  <text x="16" y="73" fill="currentColor" fillOpacity="0.65" fontSize="8">
                    v₁ = {orifRes.pipeVelocityMPerS.toFixed(2)} m/s
                  </text>
                  <text
                    x="244"
                    y="73"
                    textAnchor="end"
                    fill="var(--accent)"
                    fontSize="8"
                  >
                    Perm Loss {orifRes.permanentPressureLossKpa.toFixed(1)} kPa (
                    {(orifRes.permanentLossFraction * 100).toFixed(0)}%)
                  </text>
                </svg>
              </div>
            )}
          </InspectorSection>

          {orifRes && (
            <MetricGrid>
              <MetricCard
                label="Mass Flow"
                value={`${orifRes.massFlowRateKgPerS.toFixed(2)} kg/s`}
              />
              <MetricCard
                label="Vol Flow"
                value={`${orifRes.volumetricFlowRateM3PerHr.toFixed(1)} m³/h`}
              />
              <MetricCard label="Discharge C" value={orifRes.dischargeCoeffC.toFixed(4)} />
              <MetricCard label="Expansibility ε" value={orifRes.expansibilityFactorEpsilon.toFixed(4)} />
              <MetricCard
                label="Reynolds Re_D"
                value={
                  orifRes.pipeReynoldsNumber >= 1e5
                    ? `${(orifRes.pipeReynoldsNumber / 1e5).toFixed(2)}×10⁵`
                    : `${Math.round(orifRes.pipeReynoldsNumber)}`
                }
              />
              <MetricCard
                label="Throat Vel"
                value={`${orifRes.orificeVelocityMPerS.toFixed(1)} m/s`}
              />
            </MetricGrid>
          )}
          </>
          )}
        </div>
      ) : tab === 'psychro' ? (
        <div className="flex flex-col gap-2.5" data-psychrometrics-panel="true">
          <InspectorSection
            title="ASHRAE Moist-Air &amp; Cooling Coil"
            meta={
              psyRes && (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  SHR {(psyRes.sensibleHeatRatio * 100).toFixed(0)}%
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>HVAC Coil Operating Preset</span>
              <NativeSelect
                aria-label="Psychro Coil Preset"
                value={psyPresetId}
                onChange={e => selectPsyPreset(e.target.value as PsychroPresetId)}
                className="h-7 text-[11px]"
              >
                {PSYCHRO_COIL_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Dry Air Flow (kg/s)</span>
                <Input
                  type="number"
                  min="0.1"
                  max="50"
                  step="0.2"
                  value={psyFlowKgS}
                  onChange={e => setPsyFlowKgS(Number(e.target.value) || 2.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Inlet Dry-Bulb (°C)</span>
                <Input
                  type="number"
                  min="5"
                  max="50"
                  step="1"
                  value={psyInDbC}
                  onChange={e => setPsyInDbC(Number(e.target.value) || 32)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Inlet RH (%)</span>
                <Input
                  type="number"
                  min="5"
                  max="100"
                  step="5"
                  value={psyInRhPct}
                  onChange={e => setPsyInRhPct(Number(e.target.value) || 60)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Outlet Dry-Bulb (°C)</span>
                <Input
                  type="number"
                  min="2"
                  max="45"
                  step="1"
                  value={psyOutDbC}
                  onChange={e => setPsyOutDbC(Number(e.target.value) || 13)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>

            {psySvg && psyRes && (
              <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
                <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>Psychrometric Process (T_db vs W g/kg)</span>
                  <span className="font-mono text-[9.5px] text-[var(--accent)]">
                    Dew Pt {psyRes.inletState.dewPointC.toFixed(1)} °C
                  </span>
                </div>
                <svg
                  viewBox="0 0 260 92"
                  className="h-[84px] w-full"
                  role="img"
                  aria-label="Psychrometric cooling process chart"
                >
                  <line x1="18" y1="80" x2="244" y2="80" stroke="currentColor" strokeOpacity="0.25" />
                  <line x1="244" y1="10" x2="244" y2="80" stroke="currentColor" strokeOpacity="0.25" />
                  <polyline
                    points={psySvg.satPolyline}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="1.5"
                    strokeOpacity="0.8"
                  />
                  <line
                    x1={psySvg.inX}
                    y1={psySvg.inY}
                    x2={psySvg.outX}
                    y2={psySvg.outY}
                    stroke="var(--accent)"
                    strokeWidth="2"
                  />
                  <circle cx={psySvg.inX} cy={psySvg.inY} r="3.5" fill="#f97316" />
                  <circle cx={psySvg.outX} cy={psySvg.outY} r="3.5" fill="var(--accent)" />
                  <text x="20" y="90" fill="currentColor" fillOpacity="0.6" fontSize="8">
                    0 °C
                  </text>
                  <text
                    x="244"
                    y="90"
                    textAnchor="end"
                    fill="currentColor"
                    fillOpacity="0.6"
                    fontSize="8"
                  >
                    45 °C · 100% RH Curve
                  </text>
                </svg>
              </div>
            )}
          </InspectorSection>

          {psyRes && (
            <MetricGrid>
              <MetricCard
                label="Total Load"
                value={`${psyRes.totalCoolingKw.toFixed(1)} kW`}
              />
              <MetricCard
                label="Sensible / Latent"
                value={`${psyRes.sensibleCoolingKw.toFixed(1)} / ${psyRes.latentCoolingKw.toFixed(1)} kW`}
                wide
              />
              <MetricCard
                label="Inlet Wet-Bulb"
                value={`${psyRes.inletState.wetBulbC.toFixed(1)} °C`}
              />
              <MetricCard
                label="Inlet Enthalpy"
                value={`${psyRes.inletState.enthalpyKjPerKgDa.toFixed(1)} kJ/kg`}
              />
              <MetricCard
                label="Condensate"
                value={`${psyRes.condensateLitersPerHour.toFixed(1)} L/h`}
              />
              <MetricCard
                label="Inlet Density"
                value={`${psyRes.inletState.moistAirDensityKgM3.toFixed(3)} kg/m³`}
              />
            </MetricGrid>
          )}
        </div>
      ) : tab === 'surge' ? (
        <div className="flex flex-col gap-2.5" data-accumulator-surge-panel="true">
          <InspectorSection
            title="N₂ Accumulator &amp; Water-Hammer Surge"
            meta={
              srgRes && (
                <Badge
                  variant={
                    srgRes.accumulator.bladderCompressionSafe &&
                    srgRes.surge.regime === 'gradual-attenuated'
                      ? 'secondary'
                      : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  {srgRes.surge.regime === 'rapid-joukowsky' ? 'RAPID SURGE' : 'GRADUAL'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Hydraulic Circuit Preset</span>
              <NativeSelect
                aria-label="Accumulator Surge Preset"
                value={srgPresetId}
                onChange={e => selectSrgPreset(e.target.value as SurgePresetId)}
                className="h-7 text-[11px]"
              >
                {ACCUMULATOR_SURGE_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Max P₂ (bar abs)</span>
                <Input
                  type="number"
                  min="10"
                  max="400"
                  step="5"
                  value={accP2Bar}
                  onChange={e => setAccP2Bar(Number(e.target.value) || 210)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Usable Oil ΔV (L)</span>
                <Input
                  type="number"
                  min="0.5"
                  max="100"
                  step="0.5"
                  value={accOilL}
                  onChange={e => setAccOilL(Number(e.target.value) || 6)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Line Vel v₀ (m/s)</span>
                <Input
                  type="number"
                  min="0.2"
                  max="15"
                  step="0.2"
                  value={srgVelMs}
                  onChange={e => setSrgVelMs(Number(e.target.value) || 3.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Valve Close t_c (s)</span>
                <Input
                  type="number"
                  min="0.005"
                  max="5"
                  step="0.01"
                  value={srgCloseS}
                  onChange={e => setSrgCloseS(Number(e.target.value) || 0.08)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {srgRes && (
            <MetricGrid>
              <MetricCard
                label="Req Shell V₀"
                value={`${srgRes.accumulator.accumulatorVolumeL.toFixed(1)} L`}
              />
              <MetricCard
                label="Stored Energy"
                value={`${srgRes.accumulator.storedHydraulicEnergyKj.toFixed(1)} kJ`}
              />
              <MetricCard
                label="Comp P₂/P₀"
                value={`${srgRes.accumulator.compressionRatioP2OverP0.toFixed(2)}×`}
              />
              <MetricCard
                label="Wave Speed a"
                value={`${srgRes.surge.waveSpeedMs.toFixed(0)} m/s`}
              />
              <MetricCard
                label="Surge Spike ΔP"
                value={`+${srgRes.surge.surgePressureRiseBar.toFixed(1)} bar`}
              />
              <MetricCard
                label="Peak Pressure"
                value={`${srgRes.surge.peakPressureBar.toFixed(1)} bar`}
              />
              <MetricCard
                label="Crit Time 2L/a"
                value={`${(srgRes.surge.criticalClosureTimeS * 1000).toFixed(1)} ms`}
              />
              <MetricCard
                label="Hoop SF"
                value={
                  srgRes.surge.hoopSafetyFactor != null
                    ? `${srgRes.surge.hoopSafetyFactor.toFixed(2)}`
                    : '—'
                }
              />
            </MetricGrid>
          )}
        </div>
      ) : (
        <HvacFanMixSection />
      )}
    </div>
  );
}
