import { useMemo, useState } from 'react';
import type { ShaftMaterialId, ShaftSurfaceFinish } from '@barocss/cad-cae/mechanical';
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

export interface AssemblyKinematicsLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type KinematicsLabTab = 'slider-crank' | 'stepped-shaft';

const ANGLE_PRESETS = [0, 45, 90, 135, 180] as const;

export function AssemblyKinematicsLabPanel({ onCommit }: AssemblyKinematicsLabPanelProps) {
  const [tab, setTab] = useState<KinematicsLabTab>('slider-crank');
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
          3D Kinematics
        </DockTab>
        <DockTab
          active={tab === 'stepped-shaft'}
          onClick={() => setTab('stepped-shaft')}
          cadTabId="kinematics-stepped-shaft"
        >
          Stepped Shaft
        </DockTab>
      </DockTabs>

      {tab === 'slider-crank' ? (
        <div className="flex flex-col gap-1.5">
          <div className="block-title">3D KINEMATICS &amp; SWEPT INTERFERENCE</div>
          <div className="kv">
            <span>Crank / Piston</span>
            <span className="mono">
              {crankAngleDeg}° → X={livePose.pistonXMM.toFixed(2)} mm (res {livePose.maxResidualMM.toExponential(1)})
            </span>
          </div>
          <div className="kv">
            <span>Obstacle Mode</span>
            <span className="mono">{intruding ? 'Intruding Boss (Collision)' : 'Safe Clearance (>4 mm)'}</span>
          </div>

          <div className="mt-1 flex flex-wrap gap-1">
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

          <div className="mt-1 flex flex-wrap gap-1">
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
            <Button type="button" size="xs" variant="default" onClick={runSuite}>
              Run Kinematics &amp; Sweep Suite
            </Button>
          </div>

          {report && (
            <div className="kv mt-1" data-kinematics-lab-report="true">
              <span>Stress Audit</span>
              <span className="mono">
                {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-stepped-shaft-panel="true">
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
        </div>
      )}
    </div>
  );
}
