import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  ROBOT_POSE_PRESETS,
  buildRoboticsArmStudioDoc,
  evaluateRoboticsPresetLive,
  runRoboticsUrdfIkStressSuite,
  type RobotPosePreset,
  type RoboticsUrdfIkStressReport,
} from '@barocss/cad-model/app';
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
  ROBOT_DH_PRESETS,
  evaluateRobotDhKinematics,
  getRobotDhPreset,
  type RobotDhPresetId,
} from './roboticsDhPanelModel';
import {
  INDUCTION_MOTOR_PRESETS,
  SOLENOID_PRESETS,
  VOICE_COIL_PRESETS,
  evaluateMotorPanel,
  evaluateSolenoidPanel,
  evaluateVoiceCoilPanel,
  getInductionMotorPreset,
  getSolenoidPreset,
  getVoiceCoilPreset,
  type InductionMotorPresetId,
  type SolenoidPresetId,
  type VoiceCoilPresetId,
} from './roboticsMotorActuatorModel';
import { RobotUrdfMjcfSection } from './RobotUrdfMjcfSection';
import { BrepUrdfInertiaSection } from './BrepUrdfInertiaSection';

export interface RoboticsUrdfIkLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type RoboticsLabTab = 'urdf-ik' | 'dh-jacobian' | 'actuators' | 'mjcf-export';
type ActuatorMode = 'solenoid' | 'vca';

export function RoboticsUrdfIkLabPanel({ doc, onCommit }: RoboticsUrdfIkLabPanelProps) {
  const [tab, setTab] = useState<RoboticsLabTab>('urdf-ik');
  const [mjcfSubMode, setMjcfSubMode] = useState<'export' | 'brep-si'>('export');
  const [preset, setPreset] = useState<RobotPosePreset>(ROBOT_POSE_PRESETS[0]);
  const [audit, setAudit] = useState<RoboticsUrdfIkStressReport | null>(null);

  // DH Forward Kinematics & Jacobian state
  const initDh = ROBOT_DH_PRESETS[0];
  const [dhPresetId, setDhPresetId] = useState<RobotDhPresetId>(initDh.id);
  const [jointValues, setJointValues] = useState<number[]>(() => initDh.joints.map(j => j.jointValue));
  const [payloadForceZN, setPayloadForceZN] = useState<number>(initDh.defaultPayloadN);
  const [lateralForceXN, setLateralForceXN] = useState<number>(initDh.defaultLateralN);

  const selectDhPreset = (nextId: RobotDhPresetId) => {
    const p = getRobotDhPreset(nextId);
    setDhPresetId(p.id);
    setJointValues(p.joints.map(j => j.jointValue));
    setPayloadForceZN(p.defaultPayloadN);
    setLateralForceXN(p.defaultLateralN);
  };

  const updateJoint = (index: number, value: number) => {
    setJointValues(prev => prev.map((v, i) => (i === index ? value : v)));
  };

  const live = useMemo(() => evaluateRoboticsPresetLive(preset), [preset]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.workspaceSvg)}`,
    [live.workspaceSvg],
  );

  const dhEval = useMemo(() => {
    try {
      return evaluateRobotDhKinematics({
        presetId: dhPresetId,
        jointValues,
        payloadForceZN,
        lateralForceXN,
      });
    } catch {
      return null;
    }
  }, [dhPresetId, jointValues, payloadForceZN, lateralForceXN]);

  // Induction motor & electromagnetic actuators state (#3083)
  const initMotor = INDUCTION_MOTOR_PRESETS[0];
  const [motorPresetId, setMotorPresetId] = useState<InductionMotorPresetId>(initMotor.id);
  const [motorVoltageV, setMotorVoltageV] = useState<number>(initMotor.input.lineVoltageV);
  const [motorFreqHz, setMotorFreqHz] = useState<number>(initMotor.input.frequencyHz);
  const [motorPoles, setMotorPoles] = useState<number>(initMotor.input.poles);
  const [motorSlipPct, setMotorSlipPct] = useState<number>(Number((initMotor.input.slip * 100).toFixed(2)));

  const [actuatorMode, setActuatorMode] = useState<ActuatorMode>('solenoid');
  const initSol = SOLENOID_PRESETS[0];
  const [solPresetId, setSolPresetId] = useState<SolenoidPresetId>(initSol.id);
  const [solVoltageV, setSolVoltageV] = useState<number>(initSol.input.supplyVoltageV ?? 24);
  const [solAirGapMm, setSolAirGapMm] = useState<number>(Number((initSol.input.airGapM * 1000).toFixed(2)));
  const [solDutyPct, setSolDutyPct] = useState<number>(Math.round((initSol.input.dutyCycle ?? 1) * 100));

  const initVca = VOICE_COIL_PRESETS[0];
  const [vcaPresetId, setVcaPresetId] = useState<VoiceCoilPresetId>(initVca.id);
  const [vcaCurrentA, setVcaCurrentA] = useState<number>(initVca.input.currentA);
  const [vcaMassG, setVcaMassG] = useState<number>(Math.round(initVca.input.movingMassKg * 1000));

  const selectMotorPreset = (nextId: InductionMotorPresetId) => {
    const p = getInductionMotorPreset(nextId);
    setMotorPresetId(p.id);
    setMotorVoltageV(p.input.lineVoltageV);
    setMotorFreqHz(p.input.frequencyHz);
    setMotorPoles(p.input.poles);
    setMotorSlipPct(Number((p.input.slip * 100).toFixed(2)));
  };

  const selectSolenoidPreset = (nextId: SolenoidPresetId) => {
    const p = getSolenoidPreset(nextId);
    setSolPresetId(p.id);
    setSolVoltageV(p.input.supplyVoltageV ?? 24);
    setSolAirGapMm(Number((p.input.airGapM * 1000).toFixed(2)));
    setSolDutyPct(Math.round((p.input.dutyCycle ?? 1) * 100));
  };

  const selectVcaPreset = (nextId: VoiceCoilPresetId) => {
    const p = getVoiceCoilPreset(nextId);
    setVcaPresetId(p.id);
    setVcaCurrentA(p.input.currentA);
    setVcaMassG(Math.round(p.input.movingMassKg * 1000));
  };

  const motorEval = useMemo(() => {
    try {
      const base = getInductionMotorPreset(motorPresetId).input;
      return evaluateMotorPanel({
        ...base,
        lineVoltageV: Math.max(50, motorVoltageV),
        frequencyHz: Math.max(10, motorFreqHz),
        poles: Math.max(2, Math.round(motorPoles / 2) * 2),
        slip: Math.min(1, Math.max(0.005, motorSlipPct / 100)),
      });
    } catch {
      return null;
    }
  }, [motorPresetId, motorVoltageV, motorFreqHz, motorPoles, motorSlipPct]);

  const motorCurveUri = useMemo(
    () =>
      motorEval
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(motorEval.torqueSpeedCurveSvg)}`
        : '',
    [motorEval],
  );

  const solenoidEval = useMemo(() => {
    try {
      const base = getSolenoidPreset(solPresetId).input;
      return evaluateSolenoidPanel({
        ...base,
        supplyVoltageV: Math.max(1, solVoltageV),
        airGapM: Math.max(0.0002, solAirGapMm / 1000),
        dutyCycle: Math.min(1, Math.max(0.05, solDutyPct / 100)),
      });
    } catch {
      return null;
    }
  }, [solPresetId, solVoltageV, solAirGapMm, solDutyPct]);

  const vcaEval = useMemo(() => {
    try {
      const base = getVoiceCoilPreset(vcaPresetId).input;
      return evaluateVoiceCoilPanel({
        ...base,
        currentA: Math.max(0.1, vcaCurrentA),
        movingMassKg: Math.max(0.005, vcaMassG / 1000),
      });
    } catch {
      return null;
    }
  }, [vcaPresetId, vcaCurrentA, vcaMassG]);

  const loadPose = (next: RobotPosePreset) => {
    setPreset(next);
    onCommit(buildRoboticsArmStudioDoc(next), true);
  };

  const runSuite = () => {
    const res = runRoboticsUrdfIkStressSuite();
    setAudit(res);
    onCommit(buildRoboticsArmStudioDoc(preset), true);
  };

  const peakJoint = live.dynamics.jointTorques.reduce(
    (best, cur) => (Math.abs(cur.gravityTorqueNm) > Math.abs(best.gravityTorqueNm) ? cur : best),
    live.dynamics.jointTorques[0],
  );

  return (
    <div className="flex flex-col gap-2.5" data-robotics-urdf-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'urdf-ik'}
          onClick={() => setTab('urdf-ik')}
          cadTabId="robotics-urdf-ik"
        >
          IK
        </DockTab>
        <DockTab
          active={tab === 'dh-jacobian'}
          onClick={() => setTab('dh-jacobian')}
          cadTabId="robotics-dh-jacobian"
        >
          DH
        </DockTab>
        <DockTab
          active={tab === 'actuators'}
          onClick={() => setTab('actuators')}
          cadTabId="robotics-actuators"
        >
          Act
        </DockTab>
        <DockTab
          active={tab === 'mjcf-export'}
          onClick={() => setTab('mjcf-export')}
          cadTabId="robotics-mjcf-export"
        >
          MJCF
        </DockTab>
      </DockTabs>

      {tab === 'mjcf-export' ? (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={mjcfSubMode === 'export' ? 'secondary' : 'outline'}
              onClick={() => setMjcfSubMode('export')}
              data-cad-tab="robotics-mjcf-sub-export"
            >
              MJCF Export
            </Button>
            <Button
              type="button"
              size="xs"
              variant={mjcfSubMode === 'brep-si' ? 'secondary' : 'outline'}
              onClick={() => setMjcfSubMode('brep-si')}
              data-cad-tab="robotics-mjcf-sub-brep"
            >
              B-Rep SI
            </Button>
          </div>
          {mjcfSubMode === 'brep-si' ? (
            <BrepUrdfInertiaSection doc={doc} />
          ) : (
            <RobotUrdfMjcfSection />
          )}
        </div>
      ) : tab === 'urdf-ik' ? (
        <div className="flex flex-col gap-1.5">
          <div className="block-title">ROBOTICS URDF/MJCF &amp; 6-DOF IK</div>

          <div className="kv">
            <span className="k">6-DOF IK</span>
            <span className="v">
              {(live.ik.positionError * 1000).toFixed(4)} mm err · {live.ikSolveMs} ms · w={live.ik.manipulability.toFixed(3)}
            </span>
          </div>
          <div className="kv">
            <span className="k">URDF / MJCF</span>
            <span className="v">
              {live.nativeSiLinks}/7 SI B-Rep ({live.totalMassKg} kg) · err {live.maxInertiaRoundTripErr.toExponential(1)}
            </span>
          </div>
          <div className="kv">
            <span className="k">Dynamics</span>
            <span className="v">
              Clear {(live.dynamics.minClearanceM * 1000).toFixed(1)} mm · Peak {peakJoint?.jointName} {Math.abs(peakJoint?.gravityTorqueNm ?? 0).toFixed(1)} Nm ({live.dynamics.maxTorqueUtilizationPct}%)
            </span>
          </div>

          <div className="flex flex-wrap gap-1">
            {ROBOT_POSE_PRESETS.map(p => (
              <Button
                key={p.id}
                type="button"
                size="xs"
                variant={preset.id === p.id ? 'secondary' : 'outline'}
                onClick={() => loadPose(p)}
              >
                {p.label}
              </Button>
            ))}
            <Button type="button" size="xs" variant="default" onClick={runSuite}>
              Run 6-DOF IK &amp; URDF Suite
            </Button>
          </div>

          <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#0f172a]">
            <img
              src={svgDataUri}
              alt={`Reachable workspace and manipulability heatmap for ${preset.label}`}
              className="block w-full"
            />
          </div>

          {audit && (
            <div className="kv">
              <span className="k">Robotics Audit</span>
              <span className="v">
                {audit.qualified ? 'QUALIFIED' : 'FAILED'} · {audit.summary}
              </span>
            </div>
          )}
        </div>
      ) : tab === 'dh-jacobian' ? (
        <div className="flex flex-col gap-2.5" data-robotics-dh-panel="true">
          <InspectorSection title="Denavit-Hartenberg Manipulator &amp; Wrench">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Serial Robot Architecture</span>
              <NativeSelect
                value={dhPresetId}
                onChange={e => selectDhPreset(e.target.value as RobotDhPresetId)}
                className="h-7 text-[11px]"
              >
                {ROBOT_DH_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Payload Fz (N)</span>
                <Input
                  type="number"
                  min="0"
                  step="10"
                  value={payloadForceZN}
                  onChange={e => setPayloadForceZN(Math.max(0, Number(e.target.value) || 0))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Lateral Fx (N)</span>
                <Input
                  type="number"
                  step="5"
                  value={lateralForceXN}
                  onChange={e => setLateralForceXN(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {dhEval && (
              <div className="grid grid-cols-3 gap-1.5">
                {dhEval.jointEntries.map((j, idx) => (
                  <label key={j.index} className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>
                      J{j.index} ({j.type === 'revolute' ? '°' : 'm'})
                    </span>
                    <Input
                      type="number"
                      step={j.type === 'revolute' ? '5' : '0.02'}
                      value={jointValues[idx] ?? j.value}
                      onChange={e => updateJoint(idx, Number(e.target.value) || 0)}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                ))}
              </div>
            )}
          </InspectorSection>

          {dhEval && (
            <>
              <InspectorSection
                title="Forward Kinematics &amp; Manipulability"
                meta={
                  <Badge
                    variant={
                      !dhEval.result.isNearSingular && dhEval.result.passesTorqueLimits
                        ? 'secondary'
                        : 'destructive'
                    }
                    className="font-mono text-[10px]"
                  >
                    {dhEval.result.isNearSingular
                      ? 'SINGULARITY'
                      : dhEval.result.passesTorqueLimits
                        ? `TORQUE OK (${dhEval.maxUtilizationPct.toFixed(0)}%)`
                        : 'OVER-TORQUE'}
                  </Badge>
                }
              >
                <MetricGrid>
                  <MetricCard
                    label="End-Effector [X, Y, Z] (mm)"
                    value={dhEval.result.endEffectorPositionM
                      .map(v => `${Math.round(v * 1000)}`)
                      .join(', ')}
                    wide
                  />
                  <MetricCard
                    label="Radial Reach"
                    value={`${(dhEval.result.radialReachM * 1000).toFixed(0)} mm`}
                  />
                  <MetricCard
                    label="Yoshikawa w_v"
                    value={dhEval.result.translationalManipulability.toFixed(4)}
                  />
                </MetricGrid>
              </InspectorSection>

              <InspectorSection title="Static Joint Torques (τ = Jᵀ · F)">
                <div className="flex flex-col gap-1">
                  {dhEval.jointEntries.map(j => (
                    <div
                      key={j.index}
                      className="flex items-center justify-between rounded border border-[var(--line-soft)] bg-[var(--panel-2)] px-2 py-1 text-[10px]"
                    >
                      <span className="font-mono font-semibold text-[var(--ink)]">
                        J{j.index} ({j.type === 'revolute' ? 'Rev' : 'Pris'})
                      </span>
                      <span className="font-mono text-[var(--muted)]">
                        {j.torque.toFixed(1)} / {j.limit} {j.type === 'revolute' ? 'N·m' : 'N'} ({j.utilizationPct.toFixed(0)}%)
                      </span>
                    </div>
                  ))}
                </div>
              </InspectorSection>
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-robotics-actuators-panel="true">
          <InspectorSection
            title="3-Phase Induction Motor (Steinmetz)"
            meta={
              motorEval && (
                <Badge
                  variant={motorEval.result.efficiencyPct >= 82 ? 'secondary' : 'warn'}
                  className="font-mono text-[10px]"
                >
                  η {motorEval.result.efficiencyPct.toFixed(1)}%
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Motor Preset</span>
              <NativeSelect
                value={motorPresetId}
                onChange={e => selectMotorPreset(e.target.value as InductionMotorPresetId)}
                className="h-7 text-[11px]"
              >
                {INDUCTION_MOTOR_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Line V_LL (V)</span>
                <Input
                  type="number"
                  min="100"
                  step="10"
                  value={motorVoltageV}
                  onChange={e => setMotorVoltageV(Math.max(50, Number(e.target.value) || 50))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Freq (Hz)</span>
                <Input
                  type="number"
                  min="10"
                  step="10"
                  value={motorFreqHz}
                  onChange={e => setMotorFreqHz(Math.max(10, Number(e.target.value) || 50))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Poles</span>
                <Input
                  type="number"
                  min="2"
                  max="12"
                  step="2"
                  value={motorPoles}
                  onChange={e => setMotorPoles(Math.max(2, Number(e.target.value) || 4))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Slip (%)</span>
                <Input
                  type="number"
                  min="0.5"
                  max="50"
                  step="0.5"
                  value={motorSlipPct}
                  onChange={e => setMotorSlipPct(Math.max(0.5, Number(e.target.value) || 3))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {motorEval && (
              <>
                <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
                  <img
                    src={motorCurveUri}
                    alt="Induction motor Steinmetz torque-speed curve"
                    className="block w-full"
                  />
                </div>
                <MetricGrid>
                  <MetricCard
                    label="Shaft Power"
                    value={`${(motorEval.result.shaftPowerW / 1000).toFixed(2)} kW`}
                  />
                  <MetricCard
                    label="Rotor Speed"
                    value={`${motorEval.result.rotorSpeedRpm.toFixed(0)} RPM`}
                  />
                  <MetricCard
                    label="Shaft Torque"
                    value={`${motorEval.result.shaftTorqueNm.toFixed(1)} N·m`}
                  />
                  <MetricCard
                    label="Pull-Out T_max"
                    value={`${motorEval.result.breakdownTorqueNm.toFixed(1)} N·m`}
                  />
                  <MetricCard
                    label="Stator I₁ / PF"
                    value={`${motorEval.result.statorCurrentA.toFixed(1)} A · ${motorEval.result.inputPowerFactor.toFixed(2)}`}
                  />
                  <MetricCard
                    label="Start T / I"
                    value={`${motorEval.result.startingTorqueNm.toFixed(0)} N·m · ${motorEval.result.startingCurrentA.toFixed(0)} A`}
                    wide
                  />
                </MetricGrid>
              </>
            )}
          </InspectorSection>

          <InspectorSection
            title="Electromagnetic Actuators"
            meta={
              actuatorMode === 'solenoid' && solenoidEval ? (
                <Badge
                  variant={
                    solenoidEval.thermallySafe && solenoidEval.fillFactorFeasible
                      ? solenoidEval.magneticallySaturated
                        ? 'warn'
                        : 'secondary'
                      : 'destructive'
                  }
                  className="font-mono text-[10px]"
                >
                  {!solenoidEval.thermallySafe
                    ? 'OVER-TEMP'
                    : !solenoidEval.fillFactorFeasible
                      ? 'FILL >65%'
                      : solenoidEval.magneticallySaturated
                        ? 'SATURATED'
                        : 'SAFE'}
                </Badge>
              ) : vcaEval ? (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  {vcaEval.peakAccelerationG.toFixed(1)} g
                </Badge>
              ) : null
            }
          >
            <div className="flex gap-1">
              <Button
                type="button"
                size="xs"
                variant={actuatorMode === 'solenoid' ? 'secondary' : 'outline'}
                onClick={() => setActuatorMode('solenoid')}
                className="flex-1"
              >
                DC Solenoid
              </Button>
              <Button
                type="button"
                size="xs"
                variant={actuatorMode === 'vca' ? 'secondary' : 'outline'}
                onClick={() => setActuatorMode('vca')}
                className="flex-1"
              >
                Voice-Coil (VCA)
              </Button>
            </div>

            {actuatorMode === 'solenoid' ? (
              <>
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Solenoid Preset</span>
                  <NativeSelect
                    value={solPresetId}
                    onChange={e => selectSolenoidPreset(e.target.value as SolenoidPresetId)}
                    className="h-7 text-[11px]"
                  >
                    {SOLENOID_PRESETS.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>

                <div className="grid grid-cols-3 gap-1.5">
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>Supply (V)</span>
                    <Input
                      type="number"
                      min="1"
                      step="2"
                      value={solVoltageV}
                      onChange={e => setSolVoltageV(Math.max(1, Number(e.target.value) || 12))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>Gap (mm)</span>
                    <Input
                      type="number"
                      min="0.2"
                      step="0.2"
                      value={solAirGapMm}
                      onChange={e => setSolAirGapMm(Math.max(0.2, Number(e.target.value) || 1))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                    <span>Duty (%)</span>
                    <Input
                      type="number"
                      min="5"
                      max="100"
                      step="5"
                      value={solDutyPct}
                      onChange={e => setSolDutyPct(Math.min(100, Math.max(5, Number(e.target.value) || 50)))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                </div>

                {solenoidEval && (
                  <MetricGrid>
                    <MetricCard label="Pull Force" value={`${solenoidEval.pullForceN.toFixed(1)} N`} />
                    <MetricCard label="Air-Gap Flux B" value={`${solenoidEval.fluxDensityT.toFixed(2)} T`} />
                    <MetricCard
                      label="Coil Temp"
                      value={`${solenoidEval.steadyStateCoilTempC.toFixed(1)} °C`}
                    />
                    <MetricCard
                      label="Time Const τ"
                      value={`${solenoidEval.electricalTimeConstantMs.toFixed(1)} ms`}
                    />
                    <MetricCard
                      label="Current / Avg P"
                      value={`${solenoidEval.operatingCurrentA.toFixed(2)} A · ${solenoidEval.averagePowerW.toFixed(1)} W`}
                    />
                    <MetricCard
                      label="Cu Fill Factor"
                      value={`${(solenoidEval.copperFillFactor * 100).toFixed(1)}%`}
                    />
                  </MetricGrid>
                )}
              </>
            ) : (
              <>
                <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                  <span>Voice-Coil Preset</span>
                  <NativeSelect
                    value={vcaPresetId}
                    onChange={e => selectVcaPreset(e.target.value as VoiceCoilPresetId)}
                    className="h-7 text-[11px]"
                  >
                    {VOICE_COIL_PRESETS.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>

                <div className="grid grid-cols-2 gap-1.5">
                  <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                    <span>Drive Current (A)</span>
                    <Input
                      type="number"
                      min="0.1"
                      step="0.5"
                      value={vcaCurrentA}
                      onChange={e => setVcaCurrentA(Math.max(0.1, Number(e.target.value) || 1))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                    <span>Moving Mass (g)</span>
                    <Input
                      type="number"
                      min="5"
                      step="10"
                      value={vcaMassG}
                      onChange={e => setVcaMassG(Math.max(5, Number(e.target.value) || 50))}
                      className="h-6 px-1.5 font-mono text-[11px]"
                    />
                  </label>
                </div>

                {vcaEval && (
                  <MetricGrid>
                    <MetricCard label="Lorentz Force" value={`${vcaEval.lorentzForceN.toFixed(1)} N`} />
                    <MetricCard
                      label="Force Const K_f"
                      value={`${vcaEval.forceConstantNPerA.toFixed(2)} N/A`}
                    />
                    <MetricCard
                      label="Motor Const K_m"
                      value={`${vcaEval.motorConstantNPerSqrtW.toFixed(2)} N/√W`}
                    />
                    <MetricCard
                      label="Elec BW (-3dB)"
                      value={`${vcaEval.electricalBandwidthHz.toFixed(0)} Hz`}
                    />
                    <MetricCard
                      label="Peak Accel"
                      value={`${vcaEval.peakAccelerationMs2.toFixed(1)} m/s²`}
                    />
                    <MetricCard
                      label="Joule Power"
                      value={`${vcaEval.powerDissipationW.toFixed(1)} W`}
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
