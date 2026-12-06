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
import { Button } from '@/components/ui/button';

export interface RoboticsUrdfIkLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function RoboticsUrdfIkLabPanel({ onCommit }: RoboticsUrdfIkLabPanelProps) {
  const [preset, setPreset] = useState<RobotPosePreset>(ROBOT_POSE_PRESETS[0]);
  const [audit, setAudit] = useState<RoboticsUrdfIkStressReport | null>(null);

  const live = useMemo(() => evaluateRoboticsPresetLive(preset), [preset]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.workspaceSvg)}`,
    [live.workspaceSvg],
  );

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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="block-title" style={{ marginBottom: 0 }}>
        ROBOTICS URDF/MJCF &amp; 6-DOF IK
      </div>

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

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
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

      <div
        style={{
          border: '1px solid var(--border-subtle, rgba(255,255,255,0.12))',
          borderRadius: 6,
          overflow: 'hidden',
          background: '#0f172a',
        }}
      >
        <img
          src={svgDataUri}
          alt={`Reachable workspace and manipulability heatmap for ${preset.label}`}
          style={{ width: '100%', display: 'block' }}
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
  );
}
