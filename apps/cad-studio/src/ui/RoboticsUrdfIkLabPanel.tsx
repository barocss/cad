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

export interface RoboticsUrdfIkLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type RoboticsLabTab = 'urdf-ik' | 'dh-jacobian';

export function RoboticsUrdfIkLabPanel({ onCommit }: RoboticsUrdfIkLabPanelProps) {
  const [tab, setTab] = useState<RoboticsLabTab>('urdf-ik');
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
          URDF &amp; IK
        </DockTab>
        <DockTab
          active={tab === 'dh-jacobian'}
          onClick={() => setTab('dh-jacobian')}
          cadTabId="robotics-dh-jacobian"
        >
          DH Jacobian
        </DockTab>
      </DockTabs>

      {tab === 'urdf-ik' ? (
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
      ) : (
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
      )}
    </div>
  );
}
