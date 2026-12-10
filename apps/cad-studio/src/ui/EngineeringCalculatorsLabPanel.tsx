import { useMemo, useState } from 'react';
import type { AgmaGearMaterialId, IsoBoltPropertyClass, IsoMetricThreadSize } from '@barocss/cad-cae/mechanical';
import type { HeatSinkMaterialId } from '@barocss/cad-cae/multiphysics';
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
  AGMA_GEAR_MATERIAL_OPTIONS,
  BOLT_CLASS_OPTIONS,
  BOLT_THREAD_OPTIONS,
  CLAMPED_MATERIAL_PRESETS,
  CONVECTION_MODE_OPTIONS,
  HEATSINK_MATERIAL_OPTIONS,
  buildHeatSinkSweepSvg,
  formatSafetyFactor,
  runAgmaGearCalculation,
  runBoltedJointCalculation,
  runHeatSinkCalculation,
  runHeatSinkOptimization,
} from './engineeringCalcPanelModel';

export interface EngineeringCalculatorsLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type CalcTab = 'bolted-joint' | 'heatsink' | 'agma-gear';

export function EngineeringCalculatorsLabPanel(_props: EngineeringCalculatorsLabPanelProps) {
  const [tab, setTab] = useState<CalcTab>('bolted-joint');

  // VDI 2230 Bolted Joint inputs
  const [thread, setThread] = useState<IsoMetricThreadSize>('M8');
  const [propertyClass, setPropertyClass] = useState<IsoBoltPropertyClass>('10.9');
  const [materialPresetId, setMaterialPresetId] = useState<string>('steel');
  const [plateThicknessMM, setPlateThicknessMM] = useState<number>(16);
  const [axialLoadN, setAxialLoadN] = useState<number>(4000);
  const [shearLoadN, setShearLoadN] = useState<number>(1500);
  const [jointType, setJointType] = useState<'reusable' | 'permanent'>('reusable');

  // Thermal Heatsink inputs
  const [hsMaterial, setHsMaterial] = useState<HeatSinkMaterialId>('aluminum-6063');
  const [baseWidthMM, setBaseWidthMM] = useState<number>(80);
  const [baseLengthMM, setBaseLengthMM] = useState<number>(80);
  const [baseThicknessMM, setBaseThicknessMM] = useState<number>(5);
  const [finHeightMM, setFinHeightMM] = useState<number>(25);
  const [finThicknessMM, setFinThicknessMM] = useState<number>(1.5);
  const [finCount, setFinCount] = useState<number>(12);
  const [convectionMode, setConvectionMode] = useState<'natural' | 'forced'>('forced');
  const [airVelocityMPerS, setAirVelocityMPerS] = useState<number>(2.5);
  const [heatLoadW, setHeatLoadW] = useState<number>(45);
  const [ambientTempC, setAmbientTempC] = useState<number>(25);

  // AGMA 2001-D04 Gear Pair inputs
  const [gearModuleMM, setGearModuleMM] = useState<number>(2.5);
  const [pinionTeeth, setPinionTeeth] = useState<number>(20);
  const [gearTeeth, setGearTeeth] = useState<number>(48);
  const [faceWidthMM, setFaceWidthMM] = useState<number>(24);
  const [helixAngleDeg, setHelixAngleDeg] = useState<number>(15);
  const [pinionRpm, setPinionRpm] = useState<number>(1500);
  const [gearPowerW, setGearPowerW] = useState<number>(4000);
  const [gearMaterial, setGearMaterial] = useState<AgmaGearMaterialId>('carburized-steel-grade1');

  const boltResult = useMemo(() => {
    try {
      return runBoltedJointCalculation({
        thread,
        propertyClass,
        materialPresetId,
        plateThicknessMM,
        axialLoadN,
        shearLoadN,
        jointType,
      });
    } catch {
      return null;
    }
  }, [thread, propertyClass, materialPresetId, plateThicknessMM, axialLoadN, shearLoadN, jointType]);

  const hsInput = useMemo(
    () => ({
      material: hsMaterial,
      baseWidthMM,
      baseLengthMM,
      baseThicknessMM,
      finHeightMM,
      finThicknessMM,
      finCount,
      convectionMode,
      airVelocityMPerS,
      heatLoadW,
      ambientTempC,
    }),
    [
      hsMaterial,
      baseWidthMM,
      baseLengthMM,
      baseThicknessMM,
      finHeightMM,
      finThicknessMM,
      finCount,
      convectionMode,
      airVelocityMPerS,
      heatLoadW,
      ambientTempC,
    ],
  );

  const hsResult = useMemo(() => {
    try {
      return runHeatSinkCalculation(hsInput);
    } catch {
      return null;
    }
  }, [hsInput]);

  const hsOpt = useMemo(() => {
    try {
      return runHeatSinkOptimization(hsInput);
    } catch {
      return null;
    }
  }, [hsInput]);

  const hsSvgUri = useMemo(() => {
    if (!hsOpt) return null;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildHeatSinkSweepSvg(hsOpt))}`;
  }, [hsOpt]);

  const gearResult = useMemo(() => {
    try {
      return runAgmaGearCalculation({
        normalModuleMM: gearModuleMM,
        pinionTeeth,
        gearTeeth,
        faceWidthMM,
        helixAngleDeg,
        pinionRpm,
        transmittedPowerW: gearPowerW,
        material: gearMaterial,
      });
    } catch {
      return null;
    }
  }, [gearModuleMM, pinionTeeth, gearTeeth, faceWidthMM, helixAngleDeg, pinionRpm, gearPowerW, gearMaterial]);

  return (
    <div className="flex flex-col gap-2.5" data-cad-panel="engineering-calculators">
      <DockTabs>
        <DockTab
          active={tab === 'bolted-joint'}
          onClick={() => setTab('bolted-joint')}
          cadTabId="calc-bolted-joint"
        >
          VDI Bolt
        </DockTab>
        <DockTab
          active={tab === 'heatsink'}
          onClick={() => setTab('heatsink')}
          cadTabId="calc-heatsink"
        >
          Heatsink
        </DockTab>
        <DockTab
          active={tab === 'agma-gear'}
          onClick={() => setTab('agma-gear')}
          cadTabId="calc-agma-gear"
        >
          AGMA Gear
        </DockTab>
      </DockTabs>

      {tab === 'bolted-joint' ? (
        <div className="flex flex-col gap-2.5">
          <InspectorSection title="ISO Metric Joint Specification">
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Thread Size</span>
                <NativeSelect
                  value={thread}
                  onChange={(e) => setThread(e.target.value as IsoMetricThreadSize)}
                  className="h-7 text-[11px]"
                  data-cad-field="bolt-thread"
                >
                  {BOLT_THREAD_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {t} Coarse
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Property Class</span>
                <NativeSelect
                  value={propertyClass}
                  onChange={(e) => setPropertyClass(e.target.value as IsoBoltPropertyClass)}
                  className="h-7 text-[11px]"
                  data-cad-field="bolt-class"
                >
                  {BOLT_CLASS_OPTIONS.map((c) => (
                    <option key={c} value={c}>
                      Class {c}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </div>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Clamped Plates Material</span>
              <NativeSelect
                value={materialPresetId}
                onChange={(e) => setMaterialPresetId(e.target.value)}
                className="h-7 text-[11px]"
              >
                {CLAMPED_MATERIAL_PRESETS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Grip (mm)</span>
                <Input
                  type="number"
                  min="2"
                  step="2"
                  value={plateThicknessMM}
                  onChange={(e) => setPlateThicknessMM(Math.max(2, Number(e.target.value) || 2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Axial (N)</span>
                <Input
                  type="number"
                  min="0"
                  step="500"
                  value={axialLoadN}
                  onChange={(e) => setAxialLoadN(Math.max(0, Number(e.target.value) || 0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                  data-cad-field="bolt-axial"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Shear (N)</span>
                <Input
                  type="number"
                  min="0"
                  step="250"
                  value={shearLoadN}
                  onChange={(e) => setShearLoadN(Math.max(0, Number(e.target.value) || 0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="flex gap-1">
              <Button
                type="button"
                size="xs"
                variant={jointType === 'reusable' ? 'secondary' : 'outline'}
                onClick={() => setJointType('reusable')}
              >
                Reusable (75% Fp)
              </Button>
              <Button
                type="button"
                size="xs"
                variant={jointType === 'permanent' ? 'secondary' : 'outline'}
                onClick={() => setJointType('permanent')}
              >
                Permanent (90% Fp)
              </Button>
            </div>
          </InspectorSection>

          {boltResult && (
            <InspectorSection
              title="VDI 2230 / Shigley Results"
              meta={
                <Badge
                  variant={boltResult.passesAllChecks ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {boltResult.passesAllChecks ? 'JOINT PASS' : 'CHECK FAIL'}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Tightening Torque"
                  value={`${boltResult.tighteningTorqueNm.toFixed(1)} N·m`}
                />
                <MetricCard
                  label="Preload Fi"
                  value={`${(boltResult.preloadN / 1000).toFixed(2)} kN`}
                />
                <MetricCard
                  label="Proof SF"
                  value={formatSafetyFactor(boltResult.proofSafetyFactor)}
                />
                <MetricCard
                  label="Separation SF"
                  value={formatSafetyFactor(boltResult.separationSafetyFactor)}
                />
                <MetricCard
                  label="Goodman Fatigue"
                  value={formatSafetyFactor(boltResult.fatigueSafetyFactorGoodman)}
                />
                <MetricCard
                  label="Friction Slip SF"
                  value={formatSafetyFactor(boltResult.slipSafetyFactor)}
                />
                <MetricCard
                  label="Joint Stiffness Constant C"
                  value={`${boltResult.jointStiffnessConstantC.toFixed(3)} · σ_brg ${boltResult.underHeadBearingStressMPa.toFixed(0)} MPa`}
                  wide
                />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      ) : tab === 'heatsink' ? (
        <div className="flex flex-col gap-2.5">
          <InspectorSection title="Plate-Fin Heatsink Geometry &amp; Load">
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Material</span>
                <NativeSelect
                  value={hsMaterial}
                  onChange={(e) => setHsMaterial(e.target.value as HeatSinkMaterialId)}
                  className="h-7 text-[11px]"
                >
                  {HEATSINK_MATERIAL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Convection</span>
                <NativeSelect
                  value={convectionMode}
                  onChange={(e) => setConvectionMode(e.target.value as 'natural' | 'forced')}
                  className="h-7 text-[11px]"
                >
                  {CONVECTION_MODE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Width (mm)</span>
                <Input
                  type="number"
                  min="20"
                  step="5"
                  value={baseWidthMM}
                  onChange={(e) => setBaseWidthMM(Math.max(20, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Length (mm)</span>
                <Input
                  type="number"
                  min="20"
                  step="5"
                  value={baseLengthMM}
                  onChange={(e) => setBaseLengthMM(Math.max(20, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Fin H (mm)</span>
                <Input
                  type="number"
                  min="5"
                  step="5"
                  value={finHeightMM}
                  onChange={(e) => setFinHeightMM(Math.max(5, Number(e.target.value) || 5))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Fins (N)</span>
                <Input
                  type="number"
                  min="2"
                  step="1"
                  value={finCount}
                  onChange={(e) => setFinCount(Math.max(2, Number(e.target.value) || 2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                  data-cad-field="heatsink-fins"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Heat Q (W)</span>
                <Input
                  type="number"
                  min="1"
                  step="5"
                  value={heatLoadW}
                  onChange={(e) => setHeatLoadW(Math.max(1, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>{convectionMode === 'forced' ? 'Air (m/s)' : 'T_amb (°C)'}</span>
                {convectionMode === 'forced' ? (
                  <Input
                    type="number"
                    min="0.2"
                    step="0.5"
                    value={airVelocityMPerS}
                    onChange={(e) => setAirVelocityMPerS(Math.max(0.2, Number(e.target.value) || 0.5))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                ) : (
                  <Input
                    type="number"
                    step="5"
                    value={ambientTempC}
                    onChange={(e) => setAmbientTempC(Number(e.target.value) || 25)}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                )}
              </label>
            </div>

            {hsOpt && (
              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={() => setFinCount(hsOpt.optimalFinCount)}
                data-cad-action="heatsink-apply-optimal"
              >
                Optimize Fin Count → {hsOpt.optimalFinCount} fins ({hsOpt.optimalResult.baseTempC.toFixed(1)} °C)
              </Button>
            )}
          </InspectorSection>

          {hsResult && (
            <InspectorSection
              title="Thermal Performance"
              meta={
                <Badge
                  variant={hsResult.baseTempC <= 85 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {hsResult.baseTempC.toFixed(1)} °C
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Thermal Res. R_th"
                  value={`${hsResult.thermalResistanceSA_CPerW.toFixed(2)} K/W`}
                />
                <MetricCard
                  label="Fin Efficiency"
                  value={`${(hsResult.finEfficiency * 100).toFixed(1)}%`}
                />
                <MetricCard
                  label="Fin Gap / Mass"
                  value={`${hsResult.finSpacingMM.toFixed(1)} mm · ${(hsResult.massKg * 1000).toFixed(0)} g`}
                  wide
                />
              </MetricGrid>
              {hsSvgUri && (
                <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)]">
                  <img
                    src={hsSvgUri}
                    alt="Heatsink thermal resistance vs fin count optimization curve"
                    className="block w-full"
                  />
                </div>
              )}
            </InspectorSection>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <InspectorSection title="AGMA 2001-D04 Gear Pair">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Gear Steel / Material</span>
              <NativeSelect
                value={gearMaterial}
                onChange={(e) => setGearMaterial(e.target.value as AgmaGearMaterialId)}
                className="h-7 text-[11px]"
              >
                {AGMA_GEAR_MATERIAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Module mn</span>
                <Input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={gearModuleMM}
                  onChange={(e) => setGearModuleMM(Math.max(0.5, Number(e.target.value) || 2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Pinion z1</span>
                <Input
                  type="number"
                  min="10"
                  step="1"
                  value={pinionTeeth}
                  onChange={(e) => setPinionTeeth(Math.max(10, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Gear z2</span>
                <Input
                  type="number"
                  min="12"
                  step="2"
                  value={gearTeeth}
                  onChange={(e) => setGearTeeth(Math.max(12, Number(e.target.value) || 40))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Face b (mm)</span>
                <Input
                  type="number"
                  min="4"
                  step="2"
                  value={faceWidthMM}
                  onChange={(e) => setFaceWidthMM(Math.max(4, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Helix β (°)</span>
                <Input
                  type="number"
                  min="0"
                  max="35"
                  step="5"
                  value={helixAngleDeg}
                  onChange={(e) => setHelixAngleDeg(Math.max(0, Math.min(35, Number(e.target.value) || 0)))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Power (W)</span>
                <Input
                  type="number"
                  min="50"
                  step="500"
                  value={gearPowerW}
                  onChange={(e) => setGearPowerW(Math.max(50, Number(e.target.value) || 1000))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Pinion Speed (RPM)</span>
              <Input
                type="number"
                min="10"
                step="100"
                value={pinionRpm}
                onChange={(e) => setPinionRpm(Math.max(10, Number(e.target.value) || 1000))}
                className="h-6 px-2 font-mono text-[11px]"
              />
            </label>
          </InspectorSection>

          {gearResult && (
            <InspectorSection
              title="AGMA Bending &amp; Pitting Rating"
              meta={
                <Badge
                  variant={gearResult.passesTargetSafetyFactor ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  Min SF {gearResult.minSafetyFactor.toFixed(2)}×
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Bending SF (Pinion)"
                  value={formatSafetyFactor(gearResult.pinionBendingSafetyFactor)}
                />
                <MetricCard
                  label="Pitting SH (Pinion)"
                  value={formatSafetyFactor(gearResult.pinionContactSafetyFactor)}
                />
                <MetricCard
                  label="Center Dist / Ratio"
                  value={`${gearResult.centerDistanceMM.toFixed(2)} mm · ${gearResult.gearRatio.toFixed(2)}:1`}
                  wide
                />
                <MetricCard
                  label="Rated Power"
                  value={`${(gearResult.ratedPowerW / 1000).toFixed(2)} kW`}
                />
                <MetricCard
                  label="Governing Mode"
                  value={gearResult.governingMode}
                />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      )}
    </div>
  );
}
