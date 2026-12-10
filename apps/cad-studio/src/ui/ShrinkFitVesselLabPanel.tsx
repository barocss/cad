import { useMemo, useState } from 'react';
import type { PressureVesselGeometryKind } from '@barocss/cad-cae/mechanical';
import type { PipeAlloyId } from '@barocss/cad-cae/multiphysics';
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
  PRESS_FIT_MATERIALS,
  VESSEL_GEOMETRY_OPTIONS,
  VESSEL_MATERIALS,
  WELD_EFFICIENCY_OPTIONS,
  runAsmeVesselCalculation,
  runShrinkFitCalculation,
  type PressFitMaterialPresetId,
  type VesselMaterialPresetId,
} from './shrinkFitVesselPanelModel';
import {
  GAS_PRV_PRESETS,
  LIQUID_PRV_PRESETS,
  PIPE_ALLOY_OPTIONS,
  PIPE_EXPANSION_PRESETS,
  evaluateGasPrvPanel,
  evaluateLiquidPrvPanel,
  evaluatePipeExpansionPanel,
  getGasPrvPreset,
  getLiquidPrvPreset,
  getPipeExpansionPreset,
  type GasPrvPresetId,
  type LiquidPrvPresetId,
  type PipeExpansionPresetId,
} from './pipeExpansionPrvPanelModel';

export interface ShrinkFitVesselLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type VesselLabTab = 'shrink-fit' | 'asme-vessel' | 'pipe-prv';
type PrvFluidMode = 'gas' | 'liquid';

export function ShrinkFitVesselLabPanel(_props: ShrinkFitVesselLabPanelProps) {
  const [tab, setTab] = useState<VesselLabTab>('shrink-fit');

  // Shrink-Fit inputs
  const [shaftMat, setShaftMat] = useState<PressFitMaterialPresetId>('steel-4140');
  const [hubMat, setHubMat] = useState<PressFitMaterialPresetId>('steel-1045');
  const [nomDiaMM, setNomDiaMM] = useState<number>(40);
  const [hubOuterMM, setHubOuterMM] = useState<number>(76);
  const [shaftBoreMM, setShaftBoreMM] = useState<number>(0);
  const [engageMM, setEngageMM] = useState<number>(45);
  const [interferenceMM, setInterferenceMM] = useState<number>(0.045);
  const [frictionMu, setFrictionMu] = useState<number>(0.15);

  // ASME Section VIII Pressure Vessel inputs
  const [vesselGeom, setVesselGeom] = useState<PressureVesselGeometryKind>('cylindrical-shell');
  const [vesselMat, setVesselMat] = useState<VesselMaterialPresetId>('sa516-70');
  const [vesselIdMM, setVesselIdMM] = useState<number>(600);
  const [vesselWallMM, setVesselWallMM] = useState<number>(12);
  const [vesselPressMPa, setVesselPressMPa] = useState<number>(3.5);
  const [weldEff, setWeldEff] = useState<number>(0.85);
  const [corrAllowMM, setCorrAllowMM] = useState<number>(1.5);

  // ASME B31.3 Pipe Expansion & API 520 PRV state (#3094)
  const initPipe = PIPE_EXPANSION_PRESETS[0];
  const [pipePresetId, setPipePresetId] = useState<PipeExpansionPresetId>(initPipe.id);
  const [pipeAlloy, setPipeAlloy] = useState<PipeAlloyId>(initPipe.spec.material as PipeAlloyId);
  const [pipeLoopGeom, setPipeLoopGeom] = useState<'l-bend' | 'u-loop'>(
    initPipe.spec.loopGeometry ?? 'u-loop',
  );
  const [pipeRunM, setPipeRunM] = useState<number>(initPipe.spec.straightRunLengthM);
  const [pipeOpTempC, setPipeOpTempC] = useState<number>(initPipe.spec.operatingTempC);
  const [pipeLegM, setPipeLegM] = useState<number>(initPipe.spec.providedLegLengthM ?? 4.5);

  const [prvMode, setPrvMode] = useState<PrvFluidMode>('gas');
  const initGas = GAS_PRV_PRESETS[0];
  const [gasPresetId, setGasPresetId] = useState<GasPrvPresetId>(initGas.id);
  const [gasFlowKgH, setGasFlowKgH] = useState<number>(initGas.input.massFlowKgPerH);
  const [gasSetKPa, setGasSetKPa] = useState<number>(initGas.input.setPressureKPaG);
  const [gasTempC, setGasTempC] = useState<number>(initGas.input.relievingTempC);

  const initLiq = LIQUID_PRV_PRESETS[0];
  const [liqPresetId, setLiqPresetId] = useState<LiquidPrvPresetId>(initLiq.id);
  const [liqFlowLpm, setLiqFlowLpm] = useState<number>(initLiq.input.volumetricFlowLPerMin);
  const [liqSetKPa, setLiqSetKPa] = useState<number>(initLiq.input.setPressureKPaG);
  const [liqViscCp, setLiqViscCp] = useState<number>(initLiq.input.viscosityCp ?? 1.0);

  const applyPipePreset = (id: PipeExpansionPresetId) => {
    const p = getPipeExpansionPreset(id);
    setPipePresetId(p.id);
    setPipeAlloy(p.spec.material as PipeAlloyId);
    setPipeLoopGeom(p.spec.loopGeometry ?? 'u-loop');
    setPipeRunM(p.spec.straightRunLengthM);
    setPipeOpTempC(p.spec.operatingTempC);
    setPipeLegM(p.spec.providedLegLengthM ?? 4.0);
  };

  const applyGasPreset = (id: GasPrvPresetId) => {
    const p = getGasPrvPreset(id);
    setGasPresetId(p.id);
    setGasFlowKgH(p.input.massFlowKgPerH);
    setGasSetKPa(p.input.setPressureKPaG);
    setGasTempC(p.input.relievingTempC);
  };

  const applyLiqPreset = (id: LiquidPrvPresetId) => {
    const p = getLiquidPrvPreset(id);
    setLiqPresetId(p.id);
    setLiqFlowLpm(p.input.volumetricFlowLPerMin);
    setLiqSetKPa(p.input.setPressureKPaG);
    setLiqViscCp(p.input.viscosityCp ?? 1.0);
  };

  const shrinkResult = useMemo(() => {
    try {
      return runShrinkFitCalculation({
        shaftMaterialId: shaftMat,
        hubMaterialId: hubMat,
        nominalDiameterMM: nomDiaMM,
        hubOuterDiameterMM: hubOuterMM,
        shaftInnerDiameterMM: shaftBoreMM,
        engagementLengthMM: engageMM,
        diametralInterferenceMM: interferenceMM,
        slipFrictionMu: frictionMu,
      });
    } catch {
      return null;
    }
  }, [shaftMat, hubMat, nomDiaMM, hubOuterMM, shaftBoreMM, engageMM, interferenceMM, frictionMu]);

  const vesselResult = useMemo(() => {
    try {
      return runAsmeVesselCalculation({
        geometry: vesselGeom,
        materialId: vesselMat,
        insideDiameterMM: vesselIdMM,
        wallThicknessMM: vesselWallMM,
        internalPressureMPa: vesselPressMPa,
        weldJointEfficiency: weldEff,
        corrosionAllowanceMM: corrAllowMM,
      });
    } catch {
      return null;
    }
  }, [vesselGeom, vesselMat, vesselIdMM, vesselWallMM, vesselPressMPa, weldEff, corrAllowMM]);

  const pipeResult = useMemo(() => {
    try {
      const base = getPipeExpansionPreset(pipePresetId).spec;
      return evaluatePipeExpansionPanel({
        ...base,
        material: pipeAlloy,
        loopGeometry: pipeLoopGeom,
        straightRunLengthM: Math.max(1, pipeRunM),
        operatingTempC: pipeOpTempC,
        providedLegLengthM: Math.max(0.2, pipeLegM),
      });
    } catch {
      return null;
    }
  }, [pipePresetId, pipeAlloy, pipeLoopGeom, pipeRunM, pipeOpTempC, pipeLegM]);

  const gasPrvResult = useMemo(() => {
    try {
      const base = getGasPrvPreset(gasPresetId).input;
      return evaluateGasPrvPanel({
        ...base,
        massFlowKgPerH: Math.max(10, gasFlowKgH),
        setPressureKPaG: Math.max(50, gasSetKPa),
        relievingTempC: gasTempC,
      });
    } catch {
      return null;
    }
  }, [gasPresetId, gasFlowKgH, gasSetKPa, gasTempC]);

  const liqPrvResult = useMemo(() => {
    try {
      const base = getLiquidPrvPreset(liqPresetId).input;
      return evaluateLiquidPrvPanel({
        ...base,
        volumetricFlowLPerMin: Math.max(5, liqFlowLpm),
        setPressureKPaG: Math.max(50, liqSetKPa),
        viscosityCp: Math.max(0.2, liqViscCp),
      });
    } catch {
      return null;
    }
  }, [liqPresetId, liqFlowLpm, liqSetKPa, liqViscCp]);

  return (
    <div className="flex flex-col gap-2.5" data-shrink-fit-vessel-lab="true">
      <DockTabs>
        <DockTab
          active={tab === 'shrink-fit'}
          onClick={() => setTab('shrink-fit')}
          cadTabId="calc-shrink-fit"
        >
          Shrink-Fit
        </DockTab>
        <DockTab
          active={tab === 'asme-vessel'}
          onClick={() => setTab('asme-vessel')}
          cadTabId="calc-asme-vessel"
        >
          Vessel
        </DockTab>
        <DockTab
          active={tab === 'pipe-prv'}
          onClick={() => setTab('pipe-prv')}
          cadTabId="calc-pipe-prv"
        >
          Pipe/PRV
        </DockTab>
      </DockTabs>

      {tab === 'shrink-fit' ? (
        <div className="flex flex-col gap-2.5" data-shrink-fit-panel="true">
          <InspectorSection title="Lamé Interference Shrink-Fit">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Shaft Material</span>
              <NativeSelect
                value={shaftMat}
                onChange={e => setShaftMat(e.target.value as PressFitMaterialPresetId)}
                className="h-7 text-[11px]"
              >
                {PRESS_FIT_MATERIALS.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Hub Material</span>
              <NativeSelect
                value={hubMat}
                onChange={e => setHubMat(e.target.value as PressFitMaterialPresetId)}
                className="h-7 text-[11px]"
              >
                {PRESS_FIT_MATERIALS.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Nom Ø (mm)</span>
                <Input
                  type="number"
                  min="8"
                  step="2"
                  value={nomDiaMM}
                  onChange={e => setNomDiaMM(Math.max(8, Number(e.target.value) || 40))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Hub OD (mm)</span>
                <Input
                  type="number"
                  min={nomDiaMM + 4}
                  step="4"
                  value={hubOuterMM}
                  onChange={e => setHubOuterMM(Math.max(nomDiaMM + 4, Number(e.target.value) || 70))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bore di (mm)</span>
                <Input
                  type="number"
                  min="0"
                  step="2"
                  value={shaftBoreMM}
                  onChange={e => setShaftBoreMM(Math.max(0, Number(e.target.value) || 0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Fit δ (mm)</span>
                <Input
                  type="number"
                  min="0.005"
                  step="0.005"
                  value={interferenceMM}
                  onChange={e => setInterferenceMM(Math.max(0.005, Number(e.target.value) || 0.03))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Length L</span>
                <Input
                  type="number"
                  min="5"
                  step="5"
                  value={engageMM}
                  onChange={e => setEngageMM(Math.max(5, Number(e.target.value) || 40))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Friction μ</span>
                <Input
                  type="number"
                  min="0.05"
                  max="0.5"
                  step="0.02"
                  value={frictionMu}
                  onChange={e => setFrictionMu(Math.max(0.05, Number(e.target.value) || 0.15))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {shrinkResult && (
            <InspectorSection
              title="Contact Pressure, Torque &amp; Oven Temp"
              meta={
                <Badge
                  variant={shrinkResult.passesYieldChecks ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {shrinkResult.passesYieldChecks
                    ? `FIT PASS (Hub ${shrinkResult.hubYieldSafetyFactor.toFixed(2)}×)`
                    : 'HUB/SHAFT YIELD'}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Interface Pressure"
                  value={`${shrinkResult.interfacePressureMPa.toFixed(1)} MPa`}
                />
                <MetricCard
                  label="Slip Torque Cap."
                  value={`${shrinkResult.slipTorqueCapacityNm.toFixed(0)} N·m`}
                />
                <MetricCard
                  label="Press Assembly Force"
                  value={`${(shrinkResult.assemblyPressForceN / 1000).toFixed(1)} kN`}
                />
                <MetricCard
                  label="Shrink Oven Temp"
                  value={`${Math.round(shrinkResult.shrinkFitTargetTempC)} °C`}
                />
                <MetricCard
                  label="Hub / Shaft Yield SF"
                  value={`${shrinkResult.hubYieldSafetyFactor.toFixed(2)}× / ${shrinkResult.shaftYieldSafetyFactor.toFixed(2)}×`}
                  wide
                />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      ) : tab === 'asme-vessel' ? (
        <div className="flex flex-col gap-2.5" data-asme-vessel-panel="true">
          <InspectorSection title="ASME BPVC Section VIII Div. 1">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Vessel Shell / Head Geometry</span>
              <NativeSelect
                value={vesselGeom}
                onChange={e => setVesselGeom(e.target.value as PressureVesselGeometryKind)}
                className="h-7 text-[11px]"
              >
                {VESSEL_GEOMETRY_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>ASME Code Material</span>
              <NativeSelect
                value={vesselMat}
                onChange={e => setVesselMat(e.target.value as VesselMaterialPresetId)}
                className="h-7 text-[11px]"
              >
                {VESSEL_MATERIALS.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Weld Joint Efficiency E</span>
              <NativeSelect
                value={String(weldEff)}
                onChange={e => setWeldEff(Number(e.target.value) || 0.85)}
                className="h-7 text-[11px]"
              >
                {WELD_EFFICIENCY_OPTIONS.map(opt => (
                  <option key={opt.value} value={String(opt.value)}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Inside Ø Di (mm)</span>
                <Input
                  type="number"
                  min="40"
                  step="50"
                  value={vesselIdMM}
                  onChange={e => setVesselIdMM(Math.max(40, Number(e.target.value) || 500))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Design P (MPa)</span>
                <Input
                  type="number"
                  min="0.1"
                  step="0.5"
                  value={vesselPressMPa}
                  onChange={e => setVesselPressMPa(Math.max(0.1, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Wall t (mm)</span>
                <Input
                  type="number"
                  min="2"
                  step="1"
                  value={vesselWallMM}
                  onChange={e => setVesselWallMM(Math.max(2, Number(e.target.value) || 10))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Corrosion CA (mm)</span>
                <Input
                  type="number"
                  min="0"
                  step="0.5"
                  value={corrAllowMM}
                  onChange={e => setCorrAllowMM(Math.max(0, Number(e.target.value) || 0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {vesselResult && (
            <InspectorSection
              title="ASME MAWP &amp; Lamé Shell Stress"
              meta={
                <Badge
                  variant={vesselResult.passesAsmeCode ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {vesselResult.passesAsmeCode
                    ? `ASME PASS (${vesselResult.asmeMarginFactor.toFixed(2)}×)`
                    : 'WALL TOO THIN'}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="ASME MAWP"
                  value={`${vesselResult.asmeMawpMPa.toFixed(2)} MPa`}
                />
                <MetricCard
                  label="Min Req. Wall t_req"
                  value={`${vesselResult.asmeRequiredThicknessMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Inner Hoop / VM"
                  value={`${vesselResult.innerHoopStressMPa.toFixed(1)} / ${vesselResult.innerVonMisesMPa.toFixed(1)} MPa`}
                  wide
                />
                <MetricCard
                  label="Lamé Yield SF"
                  value={`${vesselResult.lameYieldSafetyFactor.toFixed(2)}×`}
                />
                <MetricCard
                  label="Regime (Ri/t)"
                  value={`${vesselResult.isThinWalled ? 'Thin' : 'Thick'} (${vesselResult.radiusToThicknessRatio.toFixed(1)})`}
                />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-pipe-prv-panel="true">
          <InspectorSection
            title="ASME B31.3 Pipe Thermal Expansion"
            meta={
              pipeResult && (
                <Badge
                  variant={pipeResult.passesAsmeB313Code ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {pipeResult.passesAsmeB313Code
                    ? `B31.3 OK (${pipeResult.stressSafetyFactor.toFixed(2)}×)`
                    : 'OVER-STRESS'}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Pipe Run Preset</span>
              <NativeSelect
                aria-label="Pipe Expansion Preset"
                value={pipePresetId}
                onChange={e => applyPipePreset(e.target.value as PipeExpansionPresetId)}
                className="h-7 text-[11px]"
              >
                {PIPE_EXPANSION_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Pipe Alloy</span>
              <NativeSelect
                aria-label="Pipe Alloy"
                value={pipeAlloy}
                onChange={e => setPipeAlloy(e.target.value as PipeAlloyId)}
                className="h-7 text-[11px]"
              >
                {PIPE_ALLOY_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="flex gap-1">
              <Button
                type="button"
                size="xs"
                variant={pipeLoopGeom === 'u-loop' ? 'secondary' : 'outline'}
                onClick={() => setPipeLoopGeom('u-loop')}
                className="flex-1"
              >
                U-Loop (2 Legs)
              </Button>
              <Button
                type="button"
                size="xs"
                variant={pipeLoopGeom === 'l-bend' ? 'secondary' : 'outline'}
                onClick={() => setPipeLoopGeom('l-bend')}
                className="flex-1"
              >
                L-Bend (1 Leg)
              </Button>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Run (m)</span>
                <Input
                  type="number"
                  min="1"
                  step="5"
                  value={pipeRunM}
                  onChange={e => setPipeRunM(Math.max(1, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Temp (°C)</span>
                <Input
                  type="number"
                  step="10"
                  value={pipeOpTempC}
                  onChange={e => setPipeOpTempC(Number(e.target.value) || 150)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>Leg (m)</span>
                <Input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={pipeLegM}
                  onChange={e => setPipeLegM(Math.max(0.5, Number(e.target.value) || 3))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {pipeResult && (
              <MetricGrid>
                <MetricCard
                  label="Free Growth ΔL"
                  value={`${pipeResult.freeThermalExpansionMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Min Req. Leg"
                  value={`${pipeResult.minRequiredLegLengthM.toFixed(2)} m`}
                />
                <MetricCard
                  label="Bending S_E / S_A"
                  value={`${pipeResult.intensifiedBendingStressMPa.toFixed(0)} / ${pipeResult.allowableStressRangeSaMPa.toFixed(0)} MPa`}
                  wide
                />
                <MetricCard
                  label="Elbow SIF i_i"
                  value={pipeResult.elbowInPlaneSifI.toFixed(2)}
                />
                <MetricCard
                  label="Anchor Force"
                  value={`${(pipeResult.flexibleAnchorForceN / 1000).toFixed(1)} kN`}
                />
              </MetricGrid>
            )}
          </InspectorSection>

          <InspectorSection
            title="API 520 / 526 Relief Valve (PSV)"
            meta={
              prvMode === 'gas' && gasPrvResult ? (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  Orifice {gasPrvResult.selectedOrifice} ({(gasPrvResult.orificeUtilizationPct ?? 0).toFixed(0)}%)
                </Badge>
              ) : liqPrvResult ? (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  Orifice {liqPrvResult.selectedOrifice} ({(liqPrvResult.orificeUtilizationPct ?? 0).toFixed(0)}%)
                </Badge>
              ) : null
            }
          >
            <div className="flex gap-1">
              <Button
                type="button"
                size="xs"
                variant={prvMode === 'gas' ? 'secondary' : 'outline'}
                onClick={() => setPrvMode('gas')}
                className="flex-1"
              >
                Gas / Vapor
              </Button>
              <Button
                type="button"
                size="xs"
                variant={prvMode === 'liquid' ? 'secondary' : 'outline'}
                onClick={() => setPrvMode('liquid')}
                className="flex-1"
              >
                Liquid (Viscous)
              </Button>
            </div>

            {prvMode === 'gas' ? (
              <>
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Gas Relief Preset</span>
                  <NativeSelect
                    aria-label="Gas Relief Preset"
                    value={gasPresetId}
                    onChange={e => applyGasPreset(e.target.value as GasPrvPresetId)}
                    className="h-7 text-[11px]"
                  >
                    {GAS_PRV_PRESETS.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>W (kg/h)</span>
                    <Input
                      type="number"
                      min="10"
                      step="100"
                      value={gasFlowKgH}
                      onChange={e => setGasFlowKgH(Math.max(10, Number(e.target.value) || 500))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>Set (kPa)</span>
                    <Input
                      type="number"
                      min="50"
                      step="100"
                      value={gasSetKPa}
                      onChange={e => setGasSetKPa(Math.max(50, Number(e.target.value) || 1000))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>T₁ (°C)</span>
                    <Input
                      type="number"
                      step="10"
                      value={gasTempC}
                      onChange={e => setGasTempC(Number(e.target.value) || 100)}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                </div>
                {gasPrvResult && (
                  <MetricGrid>
                    <MetricCard
                      label="Req. Orifice Area"
                      value={`${gasPrvResult.requiredAreaMM2.toFixed(1)} mm²`}
                    />
                    <MetricCard
                      label="API 526 Orifice"
                      value={`${gasPrvResult.selectedOrifice} (${gasPrvResult.selectedOrificeAreaMM2 ?? '—'} mm²)`}
                    />
                    <MetricCard label="Flow Regime" value={gasPrvResult.flowRegime.toUpperCase()} />
                    <MetricCard
                      label="Relieving P₁"
                      value={`${gasPrvResult.relievingPressureKPaAbs.toFixed(0)} kPa(a)`}
                    />
                  </MetricGrid>
                )}
              </>
            ) : (
              <>
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Liquid Relief Preset</span>
                  <NativeSelect
                    aria-label="Liquid Relief Preset"
                    value={liqPresetId}
                    onChange={e => applyLiqPreset(e.target.value as LiquidPrvPresetId)}
                    className="h-7 text-[11px]"
                  >
                    {LIQUID_PRV_PRESETS.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>Q (L/min)</span>
                    <Input
                      type="number"
                      min="5"
                      step="20"
                      value={liqFlowLpm}
                      onChange={e => setLiqFlowLpm(Math.max(5, Number(e.target.value) || 100))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>Set (kPa)</span>
                    <Input
                      type="number"
                      min="50"
                      step="100"
                      value={liqSetKPa}
                      onChange={e => setLiqSetKPa(Math.max(50, Number(e.target.value) || 1000))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>Visc (cP)</span>
                    <Input
                      type="number"
                      min="0.2"
                      step="2"
                      value={liqViscCp}
                      onChange={e => setLiqViscCp(Math.max(0.2, Number(e.target.value) || 1))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                </div>
                {liqPrvResult && (
                  <MetricGrid>
                    <MetricCard
                      label="Req. Orifice Area"
                      value={`${liqPrvResult.requiredAreaMM2.toFixed(1)} mm²`}
                    />
                    <MetricCard
                      label="API 526 Orifice"
                      value={`${liqPrvResult.selectedOrifice} (${liqPrvResult.selectedOrificeAreaMM2 ?? '—'} mm²)`}
                    />
                    <MetricCard
                      label="Reynolds Re"
                      value={liqPrvResult.reynoldsNumber.toFixed(0)}
                    />
                    <MetricCard
                      label="Viscosity Kv"
                      value={liqPrvResult.viscosityCorrectionKv.toFixed(3)}
                    />
                  </MetricGrid>
                )}
              </>
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}
