import { useMemo, useState } from 'react';
import type {
  AluminumStructuralAlloy,
  AluminumWeldCondition,
} from '@barocss/cad-cae/structural';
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
  AISC_CONN_PRESETS,
  AL_ALLOY_OPTIONS,
  AL_COLUMN_PRESETS,
  AL_WELD_OPTIONS,
  PRYING_PRESETS,
  VIV_PRESETS,
  evaluateAiscConnPanel,
  evaluateAlColumnPanel,
  evaluatePryingPanel,
  evaluateVivPanel,
  getAiscConnPreset,
  getAlColumnPreset,
  getPryingPreset,
  getVivPreset,
  type AiscConnPresetId,
  type AlColumnPresetId,
  type PryingPresetId,
  type VivPresetId,
} from './steelVivPanelModel';
import { AiscLtbBlockShearSection } from './AiscLtbBlockShearSection';

export interface SteelVivLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type SteelVivTab = 'aisc-conn' | 'prying' | 'al-col' | 'viv';

const PRYING_STATE_LABELS = {
  bolt_tension_no_prying: 'BOLT TENSION (NO PRY)',
  combined_bolt_and_flange_prying: 'COMBINED PRYING',
  flange_bending_hinge: 'FLANGE HINGE',
} as const;

const VIV_STATUS_LABELS = {
  safe: 'LOCK-IN SAFE',
  'inline-lockin-risk': 'INLINE LOCK-IN',
  'crossflow-lockin-risk': 'CROSS-FLOW LOCK-IN',
} as const;

export function SteelVivLabPanel(_props: SteelVivLabPanelProps) {
  const [tab, setTab] = useState<SteelVivTab>('aisc-conn');
  const [aiscSubMode, setAiscSubMode] = useState<'bearing' | 'ltb-block'>('bearing');

  // AISC 360 Connection state
  const initConn = AISC_CONN_PRESETS[0];
  const [connPresetId, setConnPresetId] = useState<AiscConnPresetId>(initConn.id);
  const [connDemandKn, setConnDemandKn] = useState<number>(
    initConn.bearing.factoredDemandKn ?? 280,
  );
  const [connPlateT, setConnPlateT] = useState<number>(initConn.bearing.plateThicknessMm);
  const [connWeldLeg, setConnWeldLeg] = useState<number>(initConn.weld.weldLegMm);
  const [connWeldAngle, setConnWeldAngle] = useState<number>(initConn.weld.loadAngleDeg ?? 0);

  // AISC Bolted Prying state
  const initPry = PRYING_PRESETS[0];
  const [pryPresetId, setPryPresetId] = useState<PryingPresetId>(initPry.id);
  const [pryTuKn, setPryTuKn] = useState<number>(initPry.input.factoredTensionPerBoltKn);
  const [pryTfMm, setPryTfMm] = useState<number>(initPry.input.flangeThicknessMm);
  const [pryBMm, setPryBMm] = useState<number>(initPry.input.boltToStemDistanceBMm);
  const [pryAMm, setPryAMm] = useState<number>(initPry.input.boltToEdgeDistanceAMm);

  // ADM Aluminum Column state
  const initAl = AL_COLUMN_PRESETS[0];
  const [alPresetId, setAlPresetId] = useState<AlColumnPresetId>(initAl.id);
  const [alAlloy, setAlAlloy] = useState<AluminumStructuralAlloy>(initAl.input.alloy);
  const [alWeld, setAlWeld] = useState<AluminumWeldCondition>(
    initAl.input.weldCondition ?? 'unwelded',
  );
  const [alLenM, setAlLenM] = useState<number>(initAl.input.unbracedLengthM);
  const [alLoadKn, setAlLoadKn] = useState<number>(initAl.input.factoredAxialLoadKn);

  // Vortex-Induced Vibration (VIV) state
  const initViv = VIV_PRESETS[0];
  const [vivPresetId, setVivPresetId] = useState<VivPresetId>(initViv.id);
  const [vivDiaMm, setVivDiaMm] = useState<number>(Math.round(initViv.input.diameterM * 1000));
  const [vivFnHz, setVivFnHz] = useState<number>(initViv.input.naturalFrequencyHz);
  const [vivVelMs, setVivVelMs] = useState<number>(initViv.input.flowVelocityMs);
  const [vivZetaPct, setVivZetaPct] = useState<number>(
    Number(((initViv.input.dampingRatio ?? 0.005) * 100).toFixed(2)),
  );

  const selectConnPreset = (id: AiscConnPresetId) => {
    const p = getAiscConnPreset(id);
    setConnPresetId(p.id);
    setConnDemandKn(p.bearing.factoredDemandKn ?? 280);
    setConnPlateT(p.bearing.plateThicknessMm);
    setConnWeldLeg(p.weld.weldLegMm);
    setConnWeldAngle(p.weld.loadAngleDeg ?? 0);
  };

  const selectPryPreset = (id: PryingPresetId) => {
    const p = getPryingPreset(id);
    setPryPresetId(p.id);
    setPryTuKn(p.input.factoredTensionPerBoltKn);
    setPryTfMm(p.input.flangeThicknessMm);
    setPryBMm(p.input.boltToStemDistanceBMm);
    setPryAMm(p.input.boltToEdgeDistanceAMm);
  };

  const selectAlPreset = (id: AlColumnPresetId) => {
    const p = getAlColumnPreset(id);
    setAlPresetId(p.id);
    setAlAlloy(p.input.alloy);
    setAlWeld(p.input.weldCondition ?? 'unwelded');
    setAlLenM(p.input.unbracedLengthM);
    setAlLoadKn(p.input.factoredAxialLoadKn);
  };

  const selectVivPreset = (id: VivPresetId) => {
    const p = getVivPreset(id);
    setVivPresetId(p.id);
    setVivDiaMm(Math.round(p.input.diameterM * 1000));
    setVivFnHz(p.input.naturalFrequencyHz);
    setVivVelMs(p.input.flowVelocityMs);
    setVivZetaPct(Number(((p.input.dampingRatio ?? 0.005) * 100).toFixed(2)));
  };

  const connRes = useMemo(() => {
    try {
      const base = getAiscConnPreset(connPresetId);
      const dem = Math.max(10, connDemandKn);
      return evaluateAiscConnPanel(
        {
          ...base.bearing,
          plateThicknessMm: Math.max(4, connPlateT),
          factoredDemandKn: dem,
        },
        {
          ...base.weld,
          weldLegMm: Math.max(3, connWeldLeg),
          loadAngleDeg: Math.max(0, Math.min(90, connWeldAngle)),
          factoredDemandKn: dem,
        },
      );
    } catch {
      return null;
    }
  }, [connPresetId, connDemandKn, connPlateT, connWeldLeg, connWeldAngle]);

  const pryRes = useMemo(() => {
    try {
      const base = getPryingPreset(pryPresetId).input;
      return evaluatePryingPanel({
        ...base,
        factoredTensionPerBoltKn: Math.max(5, pryTuKn),
        flangeThicknessMm: Math.max(6, pryTfMm),
        boltToStemDistanceBMm: Math.max(20, pryBMm),
        boltToEdgeDistanceAMm: Math.max(15, pryAMm),
      });
    } catch {
      return null;
    }
  }, [pryPresetId, pryTuKn, pryTfMm, pryBMm, pryAMm]);

  const alRes = useMemo(() => {
    try {
      const base = getAlColumnPreset(alPresetId).input;
      return evaluateAlColumnPanel({
        ...base,
        alloy: alAlloy,
        weldCondition: alWeld,
        unbracedLengthM: Math.max(0.3, alLenM),
        factoredAxialLoadKn: Math.max(5, alLoadKn),
      });
    } catch {
      return null;
    }
  }, [alPresetId, alAlloy, alWeld, alLenM, alLoadKn]);

  const vivRes = useMemo(() => {
    try {
      const base = getVivPreset(vivPresetId).input;
      return evaluateVivPanel({
        ...base,
        diameterM: Math.max(0.006, vivDiaMm / 1000),
        naturalFrequencyHz: Math.max(0.1, vivFnHz),
        flowVelocityMs: Math.max(0.1, vivVelMs),
        dampingRatio: Math.max(0.0005, vivZetaPct / 100),
      });
    } catch {
      return null;
    }
  }, [vivPresetId, vivDiaMm, vivFnHz, vivVelMs, vivZetaPct]);

  return (
    <div className="flex flex-col gap-2.5" data-steel-viv-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'aisc-conn'}
          onClick={() => setTab('aisc-conn')}
          cadTabId="sv-aisc"
        >
          AISC Conn
        </DockTab>
        <DockTab active={tab === 'prying'} onClick={() => setTab('prying')} cadTabId="sv-prying">
          Prying
        </DockTab>
        <DockTab active={tab === 'al-col'} onClick={() => setTab('al-col')} cadTabId="sv-al">
          Al Col
        </DockTab>
        <DockTab active={tab === 'viv'} onClick={() => setTab('viv')} cadTabId="sv-viv">
          VIV
        </DockTab>
      </DockTabs>

      {tab === 'aisc-conn' ? (
        <div className="flex flex-col gap-2.5" data-aisc-conn-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={aiscSubMode === 'bearing' ? 'secondary' : 'outline'}
              onClick={() => setAiscSubMode('bearing')}
              data-cad-tab="sv-sub-bearing"
            >
              Bearing/Weld
            </Button>
            <Button
              type="button"
              size="xs"
              variant={aiscSubMode === 'ltb-block' ? 'secondary' : 'outline'}
              onClick={() => setAiscSubMode('ltb-block')}
              data-cad-tab="sv-sub-ltb-block"
            >
              LTB &amp; Block
            </Button>
          </div>
          {aiscSubMode === 'ltb-block' ? (
            <AiscLtbBlockShearSection />
          ) : (
          <>
          <InspectorSection
            title="AISC 360-22 Bearing &amp; Fillet Weld"
            meta={
              connRes && (
                <Badge
                  variant={connRes.bearing.passes && connRes.weld.passes ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {connRes.bearing.passes && connRes.weld.passes ? 'LRFD PASS' : 'OVER CAP'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Steel Connection Preset</span>
              <NativeSelect
                aria-label="AISC Connection Preset"
                value={connPresetId}
                onChange={e => selectConnPreset(e.target.value as AiscConnPresetId)}
                className="h-7 text-[11px]"
              >
                {AISC_CONN_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Demand V_u (kN)</span>
                <Input
                  type="number"
                  min="10"
                  max="5000"
                  step="20"
                  value={connDemandKn}
                  onChange={e => setConnDemandKn(Number(e.target.value) || 280)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Plate t (mm)</span>
                <Input
                  type="number"
                  min="4"
                  max="60"
                  step="2"
                  value={connPlateT}
                  onChange={e => setConnPlateT(Number(e.target.value) || 10)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Weld Leg w (mm)</span>
                <Input
                  type="number"
                  min="3"
                  max="25"
                  step="1"
                  value={connWeldLeg}
                  onChange={e => setConnWeldLeg(Number(e.target.value) || 8)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Load Angle θ (°)</span>
                <Input
                  type="number"
                  min="0"
                  max="90"
                  step="15"
                  value={connWeldAngle}
                  onChange={e => setConnWeldAngle(Number(e.target.value) || 0)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {connRes && (
            <MetricGrid>
              <MetricCard
                label="Bearing φRn"
                value={`${connRes.bearing.designCapacityLrfdKn.toFixed(0)} kN`}
              />
              <MetricCard
                label="Bearing Util"
                value={`${((connRes.bearing.utilizationRatio ?? 0) * 100).toFixed(1)}%`}
              />
              <MetricCard
                label="Weld φRn"
                value={`${connRes.weld.designCapacityLrfdKn.toFixed(0)} kN`}
              />
              <MetricCard
                label="Weld Util"
                value={`${((connRes.weld.utilizationRatio ?? 0) * 100).toFixed(1)}%`}
              />
              <MetricCard
                label="Dir Factor"
                value={`${connRes.weld.directionalStrengthFactor.toFixed(2)}×`}
              />
              <MetricCard
                label="Eff Throat"
                value={`${connRes.weld.effectiveThroatMm.toFixed(2)} mm`}
              />
            </MetricGrid>
          )}
          </>
          )}
        </div>
      ) : tab === 'prying' ? (
        <div className="flex flex-col gap-2.5" data-bolted-prying-panel="true">
          <InspectorSection
            title="AISC Part 9 T-Stub Prying Action"
            meta={
              pryRes && (
                <Badge
                  variant={pryRes.isAdequate ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {pryRes.isAdequate
                    ? `UTIL ${(pryRes.utilizationRatio * 100).toFixed(0)}%`
                    : `OVER ${(pryRes.utilizationRatio * 100).toFixed(0)}%`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>T-Stub Hanger Preset</span>
              <NativeSelect
                aria-label="Bolted Prying Preset"
                value={pryPresetId}
                onChange={e => selectPryPreset(e.target.value as PryingPresetId)}
                className="h-7 text-[11px]"
              >
                {PRYING_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Tension T_u (kN)</span>
                <Input
                  type="number"
                  min="10"
                  max="500"
                  step="10"
                  value={pryTuKn}
                  onChange={e => setPryTuKn(Number(e.target.value) || 145)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Flange t_f (mm)</span>
                <Input
                  type="number"
                  min="6"
                  max="60"
                  step="2"
                  value={pryTfMm}
                  onChange={e => setPryTfMm(Number(e.target.value) || 18)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Stem Dist b (mm)</span>
                <Input
                  type="number"
                  min="20"
                  max="120"
                  step="2"
                  value={pryBMm}
                  onChange={e => setPryBMm(Number(e.target.value) || 48)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Edge Dist a (mm)</span>
                <Input
                  type="number"
                  min="15"
                  max="120"
                  step="2"
                  value={pryAMm}
                  onChange={e => setPryAMm(Number(e.target.value) || 42)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {pryRes && (
            <MetricGrid>
              <MetricCard
                label="Avail T_avail"
                value={`${pryRes.availableTensionPerBoltKn.toFixed(1)} kN`}
              />
              <MetricCard
                label="Prying Q"
                value={`${pryRes.actualPryingForceQKn.toFixed(1)} kN (+${pryRes.pryingAmplificationPercent.toFixed(0)}%)`}
              />
              <MetricCard
                label="Min t_c (No Pry)"
                value={`${pryRes.minThicknessNoPryingTcMm.toFixed(1)} mm`}
              />
              <MetricCard
                label="Total T_u + Q"
                value={`${pryRes.totalBoltForceWithPryingKn.toFixed(1)} kN`}
              />
              <MetricCard
                label="Governing Mode"
                value={PRYING_STATE_LABELS[pryRes.governingLimitState]}
                wide
              />
            </MetricGrid>
          )}
        </div>
      ) : tab === 'al-col' ? (
        <div className="flex flex-col gap-2.5" data-aluminum-column-panel="true">
          <InspectorSection
            title="ADM Aluminum Column &amp; Weld HAZ"
            meta={
              alRes && (
                <Badge
                  variant={alRes.isAdequate ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {alRes.isAdequate
                    ? `PASS ${(alRes.utilizationRatio * 100).toFixed(0)}%`
                    : `FAIL ${(alRes.utilizationRatio * 100).toFixed(0)}%`}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Aluminum Column Preset</span>
              <NativeSelect
                aria-label="Aluminum Column Preset"
                value={alPresetId}
                onChange={e => selectAlPreset(e.target.value as AlColumnPresetId)}
                className="h-7 text-[11px]"
              >
                {AL_COLUMN_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Alloy &amp; Temper</span>
                <NativeSelect
                  aria-label="Aluminum Alloy"
                  value={alAlloy}
                  onChange={e => setAlAlloy(e.target.value as AluminumStructuralAlloy)}
                  className="h-7 text-[11px]"
                >
                  {AL_ALLOY_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Weld HAZ Condition</span>
                <NativeSelect
                  aria-label="Aluminum Weld Condition"
                  value={alWeld}
                  onChange={e => setAlWeld(e.target.value as AluminumWeldCondition)}
                  className="h-7 text-[11px]"
                >
                  {AL_WELD_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Length L (m)</span>
                <Input
                  type="number"
                  min="0.4"
                  max="12"
                  step="0.2"
                  value={alLenM}
                  onChange={e => setAlLenM(Number(e.target.value) || 2.8)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Demand P_u (kN)</span>
                <Input
                  type="number"
                  min="10"
                  max="2000"
                  step="10"
                  value={alLoadKn}
                  onChange={e => setAlLoadKn(Number(e.target.value) || 210)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {alRes && (
            <MetricGrid>
              <MetricCard
                label="Design φPn"
                value={`${alRes.designAxialCapacityKn.toFixed(1)} kN`}
              />
              <MetricCard
                label="Crit Stress Fc"
                value={`${alRes.nominalCriticalStressMpa.toFixed(1)} MPa`}
              />
              <MetricCard label="Eff F_cy" value={`${alRes.effectiveFcyMpa.toFixed(0)} MPa`} />
              <MetricCard
                label="KL/r vs C_c"
                value={`${alRes.slendernessRatio.toFixed(1)} / ${alRes.slendernessLimitCc.toFixed(1)}`}
              />
              <MetricCard
                label="Buckling Regime"
                value={alRes.governingRegime.replace(/_/g, ' ').toUpperCase()}
                wide
              />
            </MetricGrid>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-vortex-viv-panel="true">
          <InspectorSection
            title="ASME PTC 19.3 Vortex-Induced Vibration"
            meta={
              vivRes && (
                <Badge
                  variant={vivRes.lockInStatus === 'safe' ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {VIV_STATUS_LABELS[vivRes.lockInStatus]}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Cross-Flow Cylinder Preset</span>
              <NativeSelect
                aria-label="VIV Cylinder Preset"
                value={vivPresetId}
                onChange={e => selectVivPreset(e.target.value as VivPresetId)}
                className="h-7 text-[11px]"
              >
                {VIV_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Cylinder Ø (mm)</span>
                <Input
                  type="number"
                  min="8"
                  max="3000"
                  step="5"
                  value={vivDiaMm}
                  onChange={e => setVivDiaMm(Number(e.target.value) || 22)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Nat Freq f_n (Hz)</span>
                <Input
                  type="number"
                  min="0.2"
                  max="2000"
                  step="1"
                  value={vivFnHz}
                  onChange={e => setVivFnHz(Number(e.target.value) || 100)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Flow Speed U (m/s)</span>
                <Input
                  type="number"
                  min="0.2"
                  max="100"
                  step="1"
                  value={vivVelMs}
                  onChange={e => setVivVelMs(Number(e.target.value) || 15)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Damping ζ (%)</span>
                <Input
                  type="number"
                  min="0.05"
                  max="10"
                  step="0.1"
                  value={vivZetaPct}
                  onChange={e => setVivZetaPct(Number(e.target.value) || 0.5)}
                  className="h-7 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {vivRes && (
            <MetricGrid>
              <MetricCard label="Shedding f_s" value={`${vivRes.sheddingFrequencyHz.toFixed(1)} Hz`} />
              <MetricCard label="Ratio f_s/f_n" value={vivRes.frequencyRatioFsOverFn.toFixed(2)} />
              <MetricCard label="Reduced U_r" value={vivRes.reducedVelocityUr.toFixed(2)} />
              <MetricCard label="Scruton Sc" value={vivRes.scrutonNumber.toFixed(1)} />
              <MetricCard
                label="Lock-In Amp"
                value={`${vivRes.resonantCrossFlowAmplitudeMm.toFixed(1)} mm`}
              />
              <MetricCard
                label="Steady Drag"
                value={`${vivRes.totalSteadyDragForceN.toFixed(0)} N`}
              />
            </MetricGrid>
          )}
        </div>
      )}
    </div>
  );
}
