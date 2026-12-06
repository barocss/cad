import { useState } from 'react';
import {
  buildSliderCrankStudioDoc,
  runAssemblyKinematicsStressSuite,
  solveSliderCrankAtAngle,
  type AssemblyKinematicsStressReport,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface AssemblyKinematicsLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

const ANGLE_PRESETS = [0, 45, 90, 135, 180] as const;

export function AssemblyKinematicsLabPanel({ onCommit }: AssemblyKinematicsLabPanelProps) {
  const [crankAngleDeg, setCrankAngleDeg] = useState<number>(90);
  const [intruding, setIntruding] = useState<boolean>(true);
  const [report, setReport] = useState<AssemblyKinematicsStressReport | null>(null);

  const livePose = solveSliderCrankAtAngle(crankAngleDeg);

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
    <div className="block" data-kinematics-lab-panel="true">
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

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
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

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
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
        <div className="kv" style={{ marginTop: 8 }} data-kinematics-lab-report="true">
          <span>Stress Audit</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
    </div>
  );
}
