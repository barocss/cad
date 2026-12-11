import { useMemo, useState } from 'react';
import type {
  BallScrewEndSupport,
  PlanetaryInversionMode,
  ShaftMaterialId,
  ShaftSurfaceFinish,
} from '@barocss/cad-cae/mechanical';
import {
  buildSliderCrankStudioDoc,
  runAssemblyKinematicsStressSuite,
  solveSliderCrankAtAngle,
  type AssemblyKinematicsStressReport,
} from '@barocss/cad-model/app';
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
  SHAFT_FINISH_OPTIONS,
  SHAFT_MATERIAL_OPTIONS,
  STEPPED_SHAFT_PRESETS,
  formatShaftSf,
  getSteppedShaftPreset,
  runSteppedShaftCalculation,
  type SteppedShaftPresetId,
} from './steppedShaftPanelModel';
import {
  BALL_SCREW_PRESETS,
  BALL_SCREW_SUPPORT_OPTIONS,
  PLANETARY_MODE_OPTIONS,
  PLANETARY_PRESETS,
  formatLifeHours,
  runBallScrewCalc,
  runPlanetaryGearCalc,
} from './ballScrewPlanetaryModel';
import { SteppedShaft3dSection } from './SteppedShaft3dSection';

export interface AssemblyKinematicsLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type KinematicsLabTab = 'slider-crank' | 'stepped-shaft' | 'ballscrew-planetary';
type ShaftSubMode = 'whirling-cae' | 'shaft-3d';

const ANGLE_PRESETS = [0, 45, 90, 135, 180] as const;

export function AssemblyKinematicsLabPanel({ onCommit }: AssemblyKinematicsLabPanelProps) {
  const [tab, setTab] = useState<KinematicsLabTab>('slider-crank');
  const [shaftSubMode, setShaftSubMode] = useState<ShaftSubMode>('whirling-cae');
  const [crankAngleDeg, setCrankAngleDeg] = useState<number>(90);
  const [intruding, setIntruding] = useState<boolean>(true);
  const [report, setReport] = useState<AssemblyKinematicsStressReport | null>(null);

  // Stepped Shaft & Critical Speed inputs
  const initShaft = STEPPED_SHAFT_PRESETS[0];
  const [shaftPresetId, setShaftPresetId] = useState<SteppedShaftPresetId>(initShaft.id);
  const [shaftMaterial, setShaftMaterial] = useState<ShaftMaterialId>('aisi-4140-qt');
  const [surfaceFinish, setSurfaceFinish] = useState<ShaftSurfaceFinish>('ground');
  const [operatingRpm, setOperatingRpm] = useState<number>(initShaft.defaultRpm);
  const [torqueNm, setTorqueNm] = useState<number>(initShaft.defaultTorqueNm);
  const [radialLoadN, setRadialLoadN] = useState<number>(initShaft.defaultRadialLoadN);
  const [centerDiameterMM, setCenterDiameterMM] = useState<number>(initShaft.defaultCenterDiaMM);
  const [shoulderFilletMM, setShoulderFilletMM] = useState<number>(initShaft.defaultFilletMM);

  // Ball-Screw Linear Axis & Planetary Gear Train inputs
  const initBs = BALL_SCREW_PRESETS[0];
  const [bsPresetId, setBsPresetId] = useState<string>(initBs.id);
  const [bsDiaMM, setBsDiaMM] = useState<number>(initBs.screwNominalDiameterMM);
  const [bsLeadMM, setBsLeadMM] = useState<number>(initBs.leadMM);
  const [bsSpanMM, setBsSpanMM] = useState<number>(initBs.unsupportedLengthMM);
  const [bsSupport, setBsSupport] = useState<BallScrewEndSupport>(initBs.endSupport);
  const [bsCaN, setBsCaN] = useState<number>(initBs.dynamicLoadRatingCaN);
  const [bsMassKg, setBsMassKg] = useState<number>(initBs.movingMassKg);
  const [bsForceN, setBsForceN] = useState<number>(initBs.externalAxialForceN);
  const [bsSpeedMmS, setBsSpeedMmS] = useState<number>(initBs.maxLinearSpeedMMPerSec);
  const [bsOrient, setBsOrient] = useState<'horizontal' | 'vertical'>(initBs.axisOrientation);
  const [bsMotorJ, setBsMotorJ] = useState<number>(initBs.motorRotorInertiaKgM2);

  const initPlan = PLANETARY_PRESETS[0];
  const [planPresetId, setPlanPresetId] = useState<string>(initPlan.id);
  const [planModMM, setPlanModMM] = useState<number>(initPlan.moduleMM);
  const [planZs, setPlanZs] = useState<number>(initPlan.sunTeeth);
  const [planZp, setPlanZp] = useState<number>(initPlan.planetTeeth);
  const [planZr, setPlanZr] = useState<number>(initPlan.ringTeeth);
  const [planNp, setPlanNp] = useState<number>(initPlan.planetCount);
  const [planMode, setPlanMode] = useState<PlanetaryInversionMode>(initPlan.mode);
  const [planRpm, setPlanRpm] = useState<number>(initPlan.inputRpm);
  const [planTorqueNm, setPlanTorqueNm] = useState<number>(initPlan.inputTorqueNm);

  const applyBsPreset = (id: string) => {
    setBsPresetId(id);
    const p = BALL_SCREW_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setBsDiaMM(p.screwNominalDiameterMM);
    setBsLeadMM(p.leadMM);
    setBsSpanMM(p.unsupportedLengthMM);
    setBsSupport(p.endSupport);
    setBsCaN(p.dynamicLoadRatingCaN);
    setBsMassKg(p.movingMassKg);
    setBsForceN(p.externalAxialForceN);
    setBsSpeedMmS(p.maxLinearSpeedMMPerSec);
    setBsOrient(p.axisOrientation);
    setBsMotorJ(p.motorRotorInertiaKgM2);
  };

  const applyPlanPreset = (id: string) => {
    setPlanPresetId(id);
    const p = PLANETARY_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setPlanModMM(p.moduleMM);
    setPlanZs(p.sunTeeth);
    setPlanZp(p.planetTeeth);
    setPlanZr(p.ringTeeth);
    setPlanNp(p.planetCount);
    setPlanMode(p.mode);
    setPlanRpm(p.inputRpm);
    setPlanTorqueNm(p.inputTorqueNm);
  };

  const selectShaftPreset = (id: SteppedShaftPresetId) => {
    const p = getSteppedShaftPreset(id);
    setShaftPresetId(p.id);
    setOperatingRpm(p.defaultRpm);
    setTorqueNm(p.defaultTorqueNm);
    setRadialLoadN(p.defaultRadialLoadN);
    setCenterDiameterMM(p.defaultCenterDiaMM);
    setShoulderFilletMM(p.defaultFilletMM);
  };

  const livePose = solveSliderCrankAtAngle(crankAngleDeg);

  const shaftEval = useMemo(() => {
    try {
      return runSteppedShaftCalculation({
        presetId: shaftPresetId,
        material: shaftMaterial,
        surfaceFinish,
        operatingRpm,
        torqueNm,
        radialLoadN,
        centerDiameterMM,
        shoulderFilletMM,
      });
    } catch {
      return null;
    }
  }, [
    shaftPresetId,
    shaftMaterial,
    surfaceFinish,
    operatingRpm,
    torqueNm,
    radialLoadN,
    centerDiameterMM,
    shoulderFilletMM,
  ]);

  const bsRes = useMemo(() => {
    try {
      return runBallScrewCalc({
        screwNominalDiameterMM: bsDiaMM,
        leadMM: bsLeadMM,
        unsupportedLengthMM: bsSpanMM,
        endSupport: bsSupport,
        dynamicLoadRatingCaN: bsCaN,
        movingMassKg: bsMassKg,
        externalAxialForceN: bsForceN,
        maxLinearSpeedMMPerSec: bsSpeedMmS,
        axisOrientation: bsOrient,
        motorRotorInertiaKgM2: bsMotorJ,
      });
    } catch {
      return null;
    }
  }, [bsDiaMM, bsLeadMM, bsSpanMM, bsSupport, bsCaN, bsMassKg, bsForceN, bsSpeedMmS, bsOrient, bsMotorJ]);

  const planRes = useMemo(() => {
    try {
      return runPlanetaryGearCalc({
        moduleMM: planModMM,
        sunTeeth: planZs,
        planetTeeth: planZp,
        ringTeeth: planZr,
        planetCount: planNp,
        mode: planMode,
        inputRpm: planRpm,
        inputTorqueNm: planTorqueNm,
      });
    } catch {
      return null;
    }
  }, [planModMM, planZs, planZp, planZr, planNp, planMode, planRpm, planTorqueNm]);

  const applyPose = (nextAngle: number, nextIntruding: boolean) => {
    setCrankAngleDeg(nextAngle);
    setIntruding(nextIntruding);
    onCommit(buildSliderCrankStudioDoc(nextAngle, nextIntruding), true);
  };

  const runSuite = () => {
    onCommit(buildSliderCrankStudioDoc(crankAngleDeg, intruding), true);
    setReport(runAssemblyKinematicsStressSuite());
  };

  return (
    <div className="flex flex-col gap-2.5" data-kinematics-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'slider-crank'}
          onClick={() => setTab('slider-crank')}
          cadTabId="kinematics-slider-crank"
        >
          Kinematics
        </DockTab>
        <DockTab
          active={tab === 'stepped-shaft'}
          onClick={() => setTab('stepped-shaft')}
          cadTabId="kinematics-stepped-shaft"
        >
          Shaft
        </DockTab>
        <DockTab
          active={tab === 'ballscrew-planetary'}
          onClick={() => setTab('ballscrew-planetary')}
          cadTabId="kinematics-ballscrew-planetary"
          className="px-1 text-[11px]"
        >
          Screw &amp; Gear
        </DockTab>
      </DockTabs>

      {tab === 'slider-crank' ? (
        <div className="flex flex-col gap-2">
          <div className="block-title">3D KINEMATICS &amp; SWEPT INTERFERENCE</div>
          <div className="kv" style={{ alignItems: 'baseline' }}>
            <span className="whitespace-nowrap shrink-0">Crank / Piston</span>
            <span className="mono text-right">
              {crankAngleDeg}° → X={livePose.pistonXMM.toFixed(2)} mm (res {livePose.maxResidualMM.toExponential(1)})
            </span>
          </div>
          <div className="kv" style={{ alignItems: 'baseline' }}>
            <span className="whitespace-nowrap shrink-0">Obstacle Mode</span>
            <span className="mono text-right">{intruding ? 'Intruding Boss (Collision)' : 'Safe Clearance (>4 mm)'}</span>
          </div>

          <div className="flex flex-wrap gap-1">
            {ANGLE_PRESETS.map(deg => (
              <Button
                key={deg}
                type="button"
                size="xs"
                variant={crankAngleDeg === deg ? 'secondary' : 'outline'}
                onClick={() => applyPose(deg, intruding)}
              >
                {deg}°
              </Button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              variant={!intruding ? 'secondary' : 'outline'}
              onClick={() => applyPose(crankAngleDeg, false)}
            >
              Safe Clearance
            </Button>
            <Button
              type="button"
              size="xs"
              variant={intruding ? 'secondary' : 'outline'}
              onClick={() => applyPose(crankAngleDeg, true)}
            >
              Intruding Boss
            </Button>
          </div>
          <Button type="button" size="sm" variant="default" className="w-full" onClick={runSuite}>
            Run Kinematics &amp; Sweep Suite
          </Button>

          {report && (
            <div className="kv mt-1" data-kinematics-lab-report="true">
              <span>Stress Audit</span>
              <span className="mono">
                {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
              </span>
            </div>
          )}
        </div>
      ) : tab === 'stepped-shaft' ? (
        <div className="flex flex-col gap-2.5" data-stepped-shaft-panel="true">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={shaftSubMode === 'whirling-cae' ? 'secondary' : 'outline'}
              onClick={() => setShaftSubMode('whirling-cae')}
              data-cad-tab="shaft-sub-whirling"
            >
              Whirling CAE
            </Button>
            <Button
              type="button"
              size="xs"
              variant={shaftSubMode === 'shaft-3d' ? 'secondary' : 'outline'}
              onClick={() => setShaftSubMode('shaft-3d')}
              data-cad-tab="shaft-sub-3d"
            >
              3D Shaft (shaft@0)
            </Button>
          </div>
          {shaftSubMode === 'shaft-3d' ? (
            <SteppedShaft3dSection onCommit={onCommit} />
          ) : (
            <>
              <InspectorSection title="Stepped Shaft &amp; Rotor Whirling">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Shaft Architecture Preset</span>
              <NativeSelect
                value={shaftPresetId}
                onChange={e => selectShaftPreset(e.target.value as SteppedShaftPresetId)}
                className="h-7 text-[11px]"
              >
                {STEPPED_SHAFT_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Shaft Alloy Steel</span>
              <NativeSelect
                value={shaftMaterial}
                onChange={e => setShaftMaterial(e.target.value as ShaftMaterialId)}
                className="h-7 text-[11px]"
              >
                {SHAFT_MATERIAL_OPTIONS.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Surface Finish</span>
              <NativeSelect
                value={surfaceFinish}
                onChange={e => setSurfaceFinish(e.target.value as ShaftSurfaceFinish)}
                className="h-7 text-[11px]"
              >
                {SHAFT_FINISH_OPTIONS.map(f => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Mid Ø (mm)</span>
                <Input
                  type="number"
                  min="16"
                  step="2"
                  value={centerDiameterMM}
                  onChange={e => setCenterDiameterMM(Math.max(16, Number(e.target.value) || 35))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Fillet r</span>
                <Input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={shoulderFilletMM}
                  onChange={e => setShoulderFilletMM(Math.max(0.5, Number(e.target.value) || 2))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Speed RPM</span>
                <Input
                  type="number"
                  min="50"
                  step="300"
                  value={operatingRpm}
                  onChange={e => setOperatingRpm(Math.max(50, Number(e.target.value) || 1500))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Torque T (N·m)</span>
                <Input
                  type="number"
                  min="0"
                  step="20"
                  value={torqueNm}
                  onChange={e => setTorqueNm(Math.max(0, Number(e.target.value) || 0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Radial Load Fr (N)</span>
                <Input
                  type="number"
                  min="50"
                  step="200"
                  value={radialLoadN}
                  onChange={e => setRadialLoadN(Math.max(50, Number(e.target.value) || 1000))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
          </InspectorSection>

          {shaftEval && (
            <>
              <InspectorSection title="Shaft Profile &amp; Deflection Curve">
                <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
                  <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
                    <span>Stepped Shaft + Elastic Line (Cobalt)</span>
                    <span className="font-mono text-[var(--ink)]">
                      δ_max {(shaftEval.result.maxDeflectionMM * 1000).toFixed(1)} μm
                    </span>
                  </div>
                  <svg
                    viewBox={`0 0 ${shaftEval.diagram.width} ${shaftEval.diagram.height}`}
                    className="h-[112px] w-full"
                    role="img"
                    aria-label="Stepped shaft profile and elastic deflection curve"
                  >
                    {shaftEval.diagram.segmentRects.map((r, i) => (
                      <rect
                        key={i}
                        x={r.x}
                        y={r.y}
                        width={r.w}
                        height={r.h}
                        fill="var(--muted)"
                        fillOpacity={0.22}
                        stroke="var(--muted)"
                        strokeOpacity={0.65}
                        strokeWidth={1}
                      />
                    ))}
                    <polyline
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth={2}
                      points={shaftEval.diagram.deflectionPoints}
                    />
                    <polygon
                      points={`${shaftEval.diagram.bearingAX},74 ${shaftEval.diagram.bearingAX - 5},83 ${shaftEval.diagram.bearingAX + 5},83`}
                      fill="#34d399"
                    />
                    <polygon
                      points={`${shaftEval.diagram.bearingBX},74 ${shaftEval.diagram.bearingBX - 5},83 ${shaftEval.diagram.bearingBX + 5},83`}
                      fill="#34d399"
                    />
                    <line
                      x1={shaftEval.diagram.criticalX}
                      y1={14}
                      x2={shaftEval.diagram.criticalX}
                      y2={94}
                      stroke="#ef4444"
                      strokeDasharray="3 2"
                      strokeWidth={1.1}
                    />
                  </svg>
                </div>
              </InspectorSection>

              <InspectorSection
                title="DE-Goodman Fatigue &amp; Critical Speed"
                meta={
                  <Badge
                    variant={
                      shaftEval.result.minFatigueSafetyFactor >= 1.5 &&
                      shaftEval.result.criticalSpeedRatio >= 1.5
                        ? 'secondary'
                        : 'destructive'
                    }
                    className="font-mono text-[10px]"
                  >
                    nf {formatShaftSf(shaftEval.result.minFatigueSafetyFactor)}
                  </Badge>
                }
              >
                <MetricGrid>
                  <MetricCard
                    label="DE-Goodman Fatigue"
                    value={formatShaftSf(shaftEval.result.minFatigueSafetyFactor)}
                  />
                  <MetricCard
                    label="Langer Static Yield"
                    value={formatShaftSf(shaftEval.result.minYieldSafetyFactor)}
                  />
                  <MetricCard
                    label="1st Critical Speed"
                    value={`${Math.round(shaftEval.result.firstCriticalSpeedRpm).toLocaleString('en-US')} rpm (${shaftEval.result.criticalSpeedRatio.toFixed(1)}×)`}
                    wide
                  />
                  <MetricCard
                    label="Max Deflection"
                    value={`${(shaftEval.result.maxDeflectionMM * 1000).toFixed(1)} μm`}
                  />
                  <MetricCard
                    label="Max Bearing Slope"
                    value={`${(
                      Math.max(
                        shaftEval.result.bearingReactions.bearingASlopeRad,
                        shaftEval.result.bearingReactions.bearingBSlopeRad,
                      ) * 1000
                    ).toFixed(2)} mrad`}
                  />
                </MetricGrid>
              </InspectorSection>
            </>
          )}
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-ballscrew-planetary-panel="true">
          <InspectorSection
            title="ISO 3408-5 Ball-Screw Linear Axis"
            meta={
              bsRes ? (
                <Badge
                  variant={bsRes.passesSpeedAndBucklingChecks ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {bsRes.passesSpeedAndBucklingChecks ? 'Axis Safe' : 'Speed / Buckle Limit'}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Linear Axis Preset
                <NativeSelect
                  aria-label="Ball-Screw Axis Preset"
                  value={bsPresetId}
                  onChange={(e) => applyBsPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {BALL_SCREW_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                End Bearing Support
                <NativeSelect
                  aria-label="Ball-Screw End Support"
                  value={bsSupport}
                  onChange={(e) => setBsSupport(e.target.value as BallScrewEndSupport)}
                  className="h-6 w-full text-[11px]"
                >
                  {BALL_SCREW_SUPPORT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Screw Ø (mm)
                  <Input
                    type="number"
                    min="8"
                    step="2"
                    value={bsDiaMM}
                    onChange={(e) => setBsDiaMM(Math.max(8, Number(e.target.value) || 20))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Lead Ph (mm)
                  <Input
                    type="number"
                    min="1"
                    step="1"
                    value={bsLeadMM}
                    onChange={(e) => setBsLeadMM(Math.max(1, Number(e.target.value) || 5))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Span L (mm)
                  <Input
                    type="number"
                    min="100"
                    step="50"
                    value={bsSpanMM}
                    onChange={(e) => setBsSpanMM(Math.max(100, Number(e.target.value) || 600))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Mass (kg)
                  <Input
                    type="number"
                    min="1"
                    step="10"
                    value={bsMassKg}
                    onChange={(e) => setBsMassKg(Math.max(1, Number(e.target.value) || 50))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Force (N)
                  <Input
                    type="number"
                    min="0"
                    step="200"
                    value={bsForceN}
                    onChange={(e) => setBsForceN(Math.max(0, Number(e.target.value) || 0))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Speed (mm/s)
                  <Input
                    type="number"
                    min="20"
                    step="50"
                    value={bsSpeedMmS}
                    onChange={(e) => setBsSpeedMmS(Math.max(20, Number(e.target.value) || 300))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {bsRes && (
              <MetricGrid>
                <MetricCard label="L10 Fatigue Life" value={formatLifeHours(bsRes.l10LifeHours)} />
                <MetricCard
                  label="Whip SF / Buckle SF"
                  value={`${bsRes.whippingSpeedSafetyFactor.toFixed(1)}× / ${bsRes.bucklingSafetyFactor.toFixed(1)}×`}
                />
                <MetricCard
                  label="Peak Accel Torque"
                  value={`${bsRes.peakAccelerationTorqueNm.toFixed(2)} N·m`}
                />
                <MetricCard
                  label="Inertia Match J_L/J_m"
                  value={bsRes.inertiaMismatchRatio !== undefined ? `${bsRes.inertiaMismatchRatio.toFixed(1)} : 1` : '—'}
                />
                <MetricCard
                  label="Op / Critical RPM (DN)"
                  value={`${Math.round(bsRes.operatingSpeedRPM)} / ${Math.round(bsRes.criticalWhippingSpeedRPM)} rpm · DN ${(bsRes.dnValue / 1000).toFixed(0)}k`}
                  wide
                />
              </MetricGrid>
            )}
          </InspectorSection>

          <InspectorSection
            title="Epicyclic Planetary Gear Train"
            meta={
              planRes ? (
                <Badge
                  variant={planRes.geometryChecks.allValid ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {planRes.geometryChecks.allValid ? `i = ${planRes.transmissionRatio.toFixed(2)} : 1` : 'Tooth Conflict'}
                </Badge>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Gear Stage Preset
                <NativeSelect
                  aria-label="Planetary Gear Preset"
                  value={planPresetId}
                  onChange={(e) => applyPlanPreset(e.target.value)}
                  className="h-6 w-full text-[11px]"
                >
                  {PLANETARY_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                Kinematic Inversion Mode
                <NativeSelect
                  aria-label="Planetary Inversion Mode"
                  value={planMode}
                  onChange={(e) => setPlanMode(e.target.value as PlanetaryInversionMode)}
                  className="h-6 w-full text-[11px]"
                >
                  {PLANETARY_MODE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <div className="grid grid-cols-4 gap-1.5">
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Sun Zs
                  <Input
                    type="number"
                    min="12"
                    step="1"
                    value={planZs}
                    onChange={(e) => {
                      const zs = Math.max(12, Math.round(Number(e.target.value) || 18));
                      setPlanZs(zs);
                      setPlanZr(zs + 2 * planZp);
                    }}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Planet Zp
                  <Input
                    type="number"
                    min="12"
                    step="1"
                    value={planZp}
                    onChange={(e) => {
                      const zp = Math.max(12, Math.round(Number(e.target.value) || 24));
                      setPlanZp(zp);
                      setPlanZr(planZs + 2 * zp);
                    }}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Ring Zr
                  <Input
                    type="number"
                    min="36"
                    step="1"
                    value={planZr}
                    onChange={(e) => setPlanZr(Math.max(36, Math.round(Number(e.target.value) || 72)))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                  Planets
                  <Input
                    type="number"
                    min="1"
                    max="6"
                    step="1"
                    value={planNp}
                    onChange={(e) => setPlanNp(Math.max(1, Math.min(6, Math.round(Number(e.target.value) || 3))))}
                    className="h-6 px-1.5 font-mono text-[11px]"
                  />
                </label>
              </div>
            </div>

            {planRes && (
              <MetricGrid>
                <MetricCard
                  label="Output RPM / Torque"
                  value={`${planRes.speedsRpm.outputRpm.toFixed(0)} rpm · ${Math.abs(planRes.actualOutputTorqueNm).toFixed(1)} N·m`}
                  wide
                />
                <MetricCard
                  label="Epicyclic Eff. η"
                  value={`${(planRes.epicyclicEfficiency * 100).toFixed(2)}%`}
                />
                <MetricCard
                  label="Tip Clearance"
                  value={`${planRes.geometryChecks.planetTipClearanceMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Mesh Force / Planet"
                  value={`${planRes.tangentialForcePerPlanetN.toFixed(0)} N`}
                />
                <MetricCard
                  label="Ring Pitch Ø"
                  value={`Ø${planRes.ringPitchDiameterMM.toFixed(0)} mm`}
                />
              </MetricGrid>
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}
