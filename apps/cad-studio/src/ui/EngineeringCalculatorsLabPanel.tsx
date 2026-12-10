import { useMemo, useState } from 'react';
import type {
  AgmaGearMaterialId,
  Iso281BearingType,
  IsoBoltPropertyClass,
  IsoMetricThreadSize,
  IsoVgOilGrade,
} from '@barocss/cad-cae/mechanical';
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
  ISO281_BEARING_PRESETS,
  ISO281_BEARING_TYPE_OPTIONS,
  ISO281_RELIABILITY_OPTIONS,
  buildHeatSinkSweepSvg,
  formatBearingHours,
  formatSafetyFactor,
  runAgmaGearCalculation,
  runBoltedJointCalculation,
  runHeatSinkCalculation,
  runHeatSinkOptimization,
  runIso281BearingCalculation,
} from './engineeringCalcPanelModel';
import {
  FLYWHEEL_PRESETS,
  ISO_VG_OIL_OPTIONS,
  JOURNAL_BEARING_PRESETS,
  evaluateFlywheelPanel,
  evaluateJournalBearingPanel,
  getFlywheelPreset,
  getJournalBearingPreset,
  type FlywheelPresetId,
  type JournalBearingPresetId,
} from './journalFlywheelPanelModel';
import { TaperedBeltSection } from './TaperedBeltSection';
import { SeatedBearingAsmSection } from './SeatedBearingAsmSection';

export interface EngineeringCalculatorsLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type CalcTab = 'bolted-joint' | 'heatsink' | 'agma-gear' | 'iso-bearing';
type BearingSubMode = 'rolling' | 'journal' | 'flywheel' | 'tapered-belt';
type RollingViewMode = 'life-l10h' | 'seat-3d';

export function EngineeringCalculatorsLabPanel({ onCommit }: EngineeringCalculatorsLabPanelProps) {
  const [tab, setTab] = useState<CalcTab>('bolted-joint');
  const [rollingView, setRollingView] = useState<RollingViewMode>('life-l10h');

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

  // ISO 281 Rolling-Element Bearing inputs
  const initialBearing = ISO281_BEARING_PRESETS[0];
  const [bearingPresetId, setBearingPresetId] = useState<string>(initialBearing.id);
  const [bearingType, setBearingType] = useState<Iso281BearingType>(initialBearing.bearingType);
  const [bearingC_kN, setBearingC_kN] = useState<number>(initialBearing.dynamicC_kN);
  const [bearingC0_kN, setBearingC0_kN] = useState<number>(initialBearing.staticC0_kN);
  const [bearingFrN, setBearingFrN] = useState<number>(initialBearing.defaultFrN);
  const [bearingFaN, setBearingFaN] = useState<number>(initialBearing.defaultFaN);
  const [bearingRpm, setBearingRpm] = useState<number>(initialBearing.defaultRpm);
  const [bearingReliability, setBearingReliability] = useState<number>(0.9);
  const [bearingAiso, setBearingAiso] = useState<number>(1.2);
  const [bearingSubMode, setBearingSubMode] = useState<BearingSubMode>('rolling');

  // Hydrodynamic Journal Bearing state (#3107)
  const initJournal = JOURNAL_BEARING_PRESETS[0];
  const [journalPresetId, setJournalPresetId] = useState<JournalBearingPresetId>(initJournal.id);
  const [journalOil, setJournalOil] = useState<IsoVgOilGrade>(initJournal.spec.oil as IsoVgOilGrade);
  const [journalLoadN, setJournalLoadN] = useState<number>(initJournal.spec.radialLoadN);
  const [journalRpm, setJournalRpm] = useState<number>(initJournal.spec.shaftSpeedRPM);
  const [journalTempC, setJournalTempC] = useState<number>(initJournal.spec.meanFilmTempC ?? 60);

  // Rotating Annular Flywheel Disk state (#3107)
  const initFw = FLYWHEEL_PRESETS[0];
  const [fwPresetId, setFwPresetId] = useState<FlywheelPresetId>(initFw.id);
  const [fwRiMM, setFwRiMM] = useState<number>(initFw.spec.innerRadiusMM);
  const [fwRoMM, setFwRoMM] = useState<number>(initFw.spec.outerRadiusMM);
  const [fwThickMM, setFwThickMM] = useState<number>(initFw.spec.thicknessMM);
  const [fwRpm, setFwRpm] = useState<number>(initFw.spec.speedRPM);

  const applyJournalPreset = (id: JournalBearingPresetId) => {
    const p = getJournalBearingPreset(id);
    setJournalPresetId(p.id);
    setJournalOil(p.spec.oil as IsoVgOilGrade);
    setJournalLoadN(p.spec.radialLoadN);
    setJournalRpm(p.spec.shaftSpeedRPM);
    setJournalTempC(p.spec.meanFilmTempC ?? 60);
  };

  const applyFwPreset = (id: FlywheelPresetId) => {
    const p = getFlywheelPreset(id);
    setFwPresetId(p.id);
    setFwRiMM(p.spec.innerRadiusMM);
    setFwRoMM(p.spec.outerRadiusMM);
    setFwThickMM(p.spec.thicknessMM);
    setFwRpm(p.spec.speedRPM);
  };

  const applyBearingPreset = (id: string) => {
    setBearingPresetId(id);
    const preset = ISO281_BEARING_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setBearingType(preset.bearingType);
    setBearingC_kN(preset.dynamicC_kN);
    setBearingC0_kN(preset.staticC0_kN);
    setBearingFrN(preset.defaultFrN);
    setBearingFaN(preset.defaultFaN);
    setBearingRpm(preset.defaultRpm);
  };

  const journalResult = useMemo(() => {
    try {
      const base = getJournalBearingPreset(journalPresetId).spec;
      return evaluateJournalBearingPanel({
        ...base,
        oil: journalOil,
        radialLoadN: Math.max(50, journalLoadN),
        shaftSpeedRPM: Math.max(100, journalRpm),
        meanFilmTempC: Math.min(180, Math.max(15, journalTempC)),
      });
    } catch {
      return null;
    }
  }, [journalPresetId, journalOil, journalLoadN, journalRpm, journalTempC]);

  const fwEval = useMemo(() => {
    try {
      const base = getFlywheelPreset(fwPresetId).spec;
      return evaluateFlywheelPanel({
        ...base,
        innerRadiusMM: Math.max(0, Math.min(fwRoMM - 5, fwRiMM)),
        outerRadiusMM: Math.max(20, fwRoMM),
        thicknessMM: Math.max(2, fwThickMM),
        speedRPM: Math.max(100, fwRpm),
      });
    } catch {
      return null;
    }
  }, [fwPresetId, fwRiMM, fwRoMM, fwThickMM, fwRpm]);

  const fwSvgUri = useMemo(
    () =>
      fwEval
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(fwEval.stressProfileSvg)}`
        : '',
    [fwEval],
  );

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

  const bearingResult = useMemo(() => {
    try {
      return runIso281BearingCalculation({
        bearingType,
        dynamicC_kN: bearingC_kN,
        staticC0_kN: bearingC0_kN,
        radialLoadN: bearingFrN,
        axialLoadN: bearingFaN,
        rpm: bearingRpm,
        reliability: bearingReliability,
        aIso: bearingAiso,
      });
    } catch {
      return null;
    }
  }, [bearingType, bearingC_kN, bearingC0_kN, bearingFrN, bearingFaN, bearingRpm, bearingReliability, bearingAiso]);

  return (
    <div className="flex flex-col gap-2.5" data-cad-panel="engineering-calculators">
      <DockTabs>
        <DockTab
          active={tab === 'bolted-joint'}
          onClick={() => setTab('bolted-joint')}
          cadTabId="calc-bolted-joint"
        >
          Bolt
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
          Gear
        </DockTab>
        <DockTab
          active={tab === 'iso-bearing'}
          onClick={() => setTab('iso-bearing')}
          cadTabId="calc-iso-bearing"
        >
          Bearing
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
      ) : tab === 'agma-gear' ? (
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
                  wide
                />
                <MetricCard
                  label="Governing Mode"
                  value={gearResult.governingMode
                    .split('-')
                    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
                    .join(' ')}
                  wide
                />
              </MetricGrid>
            </InspectorSection>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-cad-bearing-calc="true">
          <div className="flex gap-1">
            <Button
              type="button"
              size="xs"
              variant={bearingSubMode === 'rolling' ? 'secondary' : 'outline'}
              onClick={() => setBearingSubMode('rolling')}
              className="flex-1"
            >
              ISO 281
            </Button>
            <Button
              type="button"
              size="xs"
              variant={bearingSubMode === 'journal' ? 'secondary' : 'outline'}
              onClick={() => setBearingSubMode('journal')}
              className="flex-1"
            >
              Journal
            </Button>
            <Button
              type="button"
              size="xs"
              variant={bearingSubMode === 'flywheel' ? 'secondary' : 'outline'}
              onClick={() => setBearingSubMode('flywheel')}
              className="flex-1"
            >
              Flywheel
            </Button>
            <Button
              type="button"
              size="xs"
              variant={bearingSubMode === 'tapered-belt' ? 'secondary' : 'outline'}
              onClick={() => setBearingSubMode('tapered-belt')}
              className="flex-1"
            >
              Taper
            </Button>
          </div>

          {bearingSubMode === 'rolling' ? (
            <>
              <div className="grid grid-cols-2 gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant={rollingView === 'life-l10h' ? 'secondary' : 'outline'}
                  onClick={() => setRollingView('life-l10h')}
                  data-cad-tab="bearing-sub-life"
                >
                  ISO 281 Life
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={rollingView === 'seat-3d' ? 'secondary' : 'outline'}
                  onClick={() => setRollingView('seat-3d')}
                  data-cad-tab="bearing-sub-3d"
                >
                  3D Seat Asm
                </Button>
              </div>
              {rollingView === 'seat-3d' ? (
                <SeatedBearingAsmSection onCommit={onCommit} />
              ) : (
                <>
          <InspectorSection title="ISO 281 Rolling-Element Bearing">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Catalog Preset</span>
              <NativeSelect
                value={bearingPresetId}
                onChange={(e) => applyBearingPreset(e.target.value)}
                className="h-7 text-[11px]"
                data-cad-field="bearing-preset"
              >
                {ISO281_BEARING_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Bearing Type</span>
              <NativeSelect
                value={bearingType}
                onChange={(e) => setBearingType(e.target.value as Iso281BearingType)}
                className="h-7 text-[11px]"
              >
                {ISO281_BEARING_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Dynamic C (kN)</span>
                <Input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={bearingC_kN}
                  onChange={(e) => setBearingC_kN(Math.max(0.5, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Static C0 (kN)</span>
                <Input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={bearingC0_kN}
                  onChange={(e) => setBearingC0_kN(Math.max(0.5, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Radial Fr (N)</span>
                <Input
                  type="number"
                  min="10"
                  step="200"
                  value={bearingFrN}
                  onChange={(e) => setBearingFrN(Math.max(10, Number(e.target.value) || 100))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Axial Fa (N)</span>
                <Input
                  type="number"
                  min="0"
                  step="100"
                  value={bearingFaN}
                  onChange={(e) => setBearingFaN(Math.max(0, Number(e.target.value) || 0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Speed (RPM)</span>
                <Input
                  type="number"
                  min="10"
                  step="100"
                  value={bearingRpm}
                  onChange={(e) => setBearingRpm(Math.max(10, Number(e.target.value) || 100))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Survival Reliability</span>
                <NativeSelect
                  value={String(bearingReliability)}
                  onChange={(e) => setBearingReliability(Number(e.target.value) || 0.9)}
                  className="h-7 text-[11px]"
                >
                  {ISO281_RELIABILITY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={String(opt.value)}>
                      {opt.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Lube Factor a_ISO</span>
                <Input
                  type="number"
                  min="0.1"
                  max="50"
                  step="0.1"
                  value={bearingAiso}
                  onChange={(e) => setBearingAiso(Math.max(0.1, Number(e.target.value) || 1))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {bearingResult && (
            <InspectorSection
              title="ISO 281 Life &amp; Static Rating"
              meta={
                <Badge
                  variant={
                    bearingResult.L10hHours >= 10_000 && bearingResult.staticSafetyFactorS0 >= 1.5
                      ? 'secondary'
                      : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  S0 {bearingResult.staticSafetyFactorS0.toFixed(2)}×
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Basic Life L10h"
                  value={formatBearingHours(bearingResult.L10hHours)}
                />
                <MetricCard
                  label="Modified Lnah"
                  value={formatBearingHours(bearingResult.LnahHours)}
                />
                <MetricCard
                  label="Equiv. Load P"
                  value={`${(bearingResult.equivalentDynamicLoadP_N / 1000).toFixed(2)} kN`}
                />
                <MetricCard
                  label="Static SF S0"
                  value={formatSafetyFactor(bearingResult.staticSafetyFactorS0)}
                />
                <MetricCard
                  label="L10 / Lna (M rev)"
                  value={`${bearingResult.L10MillionRevs.toFixed(1)} / ${bearingResult.LnaMillionRevs.toFixed(1)}`}
                  wide
                />
                <MetricCard
                  label="Exponent p / a1"
                  value={`${bearingResult.lifeExponentP.toFixed(2)} · a1=${bearingResult.reliabilityFactorA1.toFixed(2)}`}
                  wide
                />
              </MetricGrid>
            </InspectorSection>
          )}
                </>
              )}
            </>
          ) : bearingSubMode === 'journal' ? (
            <div className="flex flex-col gap-2.5" data-journal-bearing-panel="true">
              <InspectorSection
                title="Hydrodynamic Journal Bearing"
                meta={
                  journalResult && (
                    <Badge
                      variant={
                        journalResult.lubricationRegime === 'full-hydrodynamic'
                          ? 'secondary'
                          : 'destructive'
                      }
                      className="font-mono text-[10px]"
                    >
                      Λ {journalResult.tallianFilmParameterLambda.toFixed(1)} ·{' '}
                      {journalResult.lubricationRegime === 'full-hydrodynamic'
                        ? 'HYDRO'
                        : journalResult.lubricationRegime === 'mixed-lubrication'
                          ? 'MIXED'
                          : 'BOUNDARY'}
                    </Badge>
                  )
                }
              >
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Bearing Preset</span>
                  <NativeSelect
                    aria-label="Journal Bearing Preset"
                    value={journalPresetId}
                    onChange={e => applyJournalPreset(e.target.value as JournalBearingPresetId)}
                    className="h-7 text-[11px]"
                  >
                    {JOURNAL_BEARING_PRESETS.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>

                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Lubricant ISO VG Grade</span>
                  <NativeSelect
                    aria-label="Lubricant ISO VG Grade"
                    value={journalOil}
                    onChange={e => setJournalOil(e.target.value as IsoVgOilGrade)}
                    className="h-7 text-[11px]"
                  >
                    {ISO_VG_OIL_OPTIONS.map(o => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>

                <div className="grid grid-cols-3 gap-1.5">
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>Load W (N)</span>
                    <Input
                      type="number"
                      min="50"
                      step="500"
                      value={journalLoadN}
                      onChange={e => setJournalLoadN(Math.max(50, Number(e.target.value) || 2000))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>RPM</span>
                    <Input
                      type="number"
                      min="100"
                      step="300"
                      value={journalRpm}
                      onChange={e => setJournalRpm(Math.max(100, Number(e.target.value) || 1800))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>Film °C</span>
                    <Input
                      type="number"
                      min="20"
                      max="150"
                      step="5"
                      value={journalTempC}
                      onChange={e => setJournalTempC(Math.max(20, Number(e.target.value) || 60))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                </div>

                {journalResult && (
                  <MetricGrid>
                    <MetricCard
                      label="Min Film h₀"
                      value={`${journalResult.minFilmThicknessUM.toFixed(1)} µm`}
                    />
                    <MetricCard
                      label="Sommerfeld S"
                      value={journalResult.sommerfeldNumber.toFixed(3)}
                    />
                    <MetricCard
                      label="Friction Loss / ΔT"
                      value={`${journalResult.frictionPowerLossW.toFixed(0)} W · +${journalResult.oilTemperatureRiseC.toFixed(1)} °C`}
                      wide
                    />
                    <MetricCard
                      label="Peak Film p_max"
                      value={`${journalResult.peakFilmPressureMPa.toFixed(1)} MPa`}
                    />
                    <MetricCard
                      label="Oil Flow Q"
                      value={`${journalResult.totalOilFlowLpm.toFixed(2)} L/m`}
                    />
                  </MetricGrid>
                )}
              </InspectorSection>
            </div>
          ) : bearingSubMode === 'flywheel' ? (
            <div className="flex flex-col gap-2.5" data-flywheel-disk-panel="true">
              <InspectorSection
                title="Rotating Flywheel / Turbine Disk"
                meta={
                  fwEval && (
                    <Badge
                      variant={fwEval.result.yieldSafetyFactor >= 1.5 ? 'secondary' : 'destructive'}
                      className="font-mono text-[10px]"
                    >
                      SF {fwEval.result.yieldSafetyFactor.toFixed(2)}× · {fwEval.result.rimTipSpeedMPerSec.toFixed(0)} m/s
                    </Badge>
                  )
                }
              >
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Rotor Disk Preset</span>
                  <NativeSelect
                    aria-label="Flywheel Disk Preset"
                    value={fwPresetId}
                    onChange={e => applyFwPreset(e.target.value as FlywheelPresetId)}
                    className="h-7 text-[11px]"
                  >
                    {FLYWHEEL_PRESETS.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>

                <div className="grid grid-cols-2 gap-1.5">
                  <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                    <span>Bore r_i (mm)</span>
                    <Input
                      type="number"
                      min="0"
                      step="5"
                      value={fwRiMM}
                      onChange={e => setFwRiMM(Math.max(0, Number(e.target.value) || 0))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                    <span>Outer r_o (mm)</span>
                    <Input
                      type="number"
                      min="20"
                      step="10"
                      value={fwRoMM}
                      onChange={e => setFwRoMM(Math.max(20, Number(e.target.value) || 150))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                    <span>Thick t (mm)</span>
                    <Input
                      type="number"
                      min="2"
                      step="5"
                      value={fwThickMM}
                      onChange={e => setFwThickMM(Math.max(2, Number(e.target.value) || 30))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                    <span>Speed (RPM)</span>
                    <Input
                      type="number"
                      min="100"
                      step="1000"
                      value={fwRpm}
                      onChange={e => setFwRpm(Math.max(100, Number(e.target.value) || 10_000))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                </div>

                {fwEval && (
                  <>
                    <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
                      <img
                        src={fwSvgUri}
                        alt="Rotating annular disk Lamé-Kirsch hoop and radial stress profile"
                        className="block w-full"
                      />
                    </div>
                    <MetricGrid>
                      <MetricCard
                        label="Peak Hoop / VM"
                        value={`${fwEval.result.maxHoopStressMPa.toFixed(0)} / ${fwEval.result.maxVonMisesStressMPa.toFixed(0)} MPa`}
                        wide
                      />
                      <MetricCard
                        label="Yield Speed"
                        value={`${Math.round(fwEval.result.elasticYieldSpeedRPM).toLocaleString()} RPM`}
                      />
                      <MetricCard
                        label="Stored Energy"
                        value={`${fwEval.result.kineticEnergyKJ.toFixed(1)} kJ`}
                      />
                      <MetricCard
                        label="Bore / Rim Growth"
                        value={`${(fwEval.result.innerBoreGrowthMM * 1000).toFixed(1)} / ${(fwEval.result.outerRimGrowthMM * 1000).toFixed(1)} µm`}
                        wide
                      />
                    </MetricGrid>
                  </>
                )}
              </InspectorSection>
            </div>
          ) : (
            <TaperedBeltSection onCommit={onCommit} />
          )}
        </div>
      )}
    </div>
  );
}
