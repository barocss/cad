import { useMemo, useState } from 'react';
import type { PressureVesselGeometryKind } from '@barocss/cad-cae/mechanical';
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
  PRESS_FIT_MATERIALS,
  VESSEL_GEOMETRY_OPTIONS,
  VESSEL_MATERIALS,
  WELD_EFFICIENCY_OPTIONS,
  runAsmeVesselCalculation,
  runShrinkFitCalculation,
  type PressFitMaterialPresetId,
  type VesselMaterialPresetId,
} from './shrinkFitVesselPanelModel';

export interface ShrinkFitVesselLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type VesselLabTab = 'shrink-fit' | 'asme-vessel';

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
          ASME Vessel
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
      ) : (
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
      )}
    </div>
  );
}
