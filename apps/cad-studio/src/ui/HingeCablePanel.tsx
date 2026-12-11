import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  evaluateDocHingeCableRoute,
  hasDocHingeCableRoute,
  setDocHingePoseAngle,
} from '@barocss/cad-model/assembly';
import { buildHingeCableDemoDoc } from '../app/kernelLabDemos';

import { Button } from '@/components/ui/button';
export interface HingeCablePanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

export function HingeCablePanel({ doc, onCommit }: HingeCablePanelProps) {
  const hasRoute = useMemo(() => hasDocHingeCableRoute(doc), [doc]);
  const [guideRadiusMM, setGuideRadiusMM] = useState<number>(() => doc.parameters.hingeCableGuideRadiusMM ?? 12);
  const report = useMemo(
    () => (hasRoute ? evaluateDocHingeCableRoute(doc, { guideRadiusOverrideMM: guideRadiusMM }) : null),
    [doc, hasRoute, guideRadiusMM],
  );

  if (!hasRoute || !report) {
    return (
      <div className="part-summary" data-testid="hinge-cable-panel">
        <div className="card-title"><span>HINGE CABLE QUALIFICATION</span></div>
        <div className="muted small">Load the hinged enclosure cable-routing fixture to sweep lid poses and check pinch clearance and bend radius.</div>
        <div style={{ marginTop: 6 }}>
          <Button type="button" variant="outline" size="xs" onClick={() => onCommit(buildHingeCableDemoDoc())}>
            Load Hinge Cable demo
          </Button>
        </div>
      </div>
    );
  }

  const activeAngle = doc.parameters.hingeActivePoseDeg ?? 0;
  const activePose = report.poses.find(p => Math.abs(p.angleDeg - activeAngle) < 0.5) ?? report.poses[0];
  const startPose = report.poses[0];
  const endPose = report.poses[report.poses.length - 1];

  return (
    <div className="part-summary" data-testid="hinge-cable-panel">
      <div className="card-title">
        <span>HINGE CABLE QUALIFICATION</span>
      </div>
      <div className="kv">
        <span>Route status</span>
        <b style={{ color: report.qualified ? '#22c55e' : '#ef4444' }}>
          {report.qualified ? 'QUALIFIED' : 'FAIL (PINCH / LIMIT)'}
        </b>
      </div>
      <div className="kv">
        <span>Sampled poses</span>
        <b>{report.sampledPoseIds.length} ({report.poses[0]?.angleDeg}° to {report.poses[report.poses.length - 1]?.angleDeg}°)</b>
      </div>
      <div className="kv">
        <span>Unused length (min / max)</span>
        <b>{report.minUnusedLengthMM.toFixed(3)} / {report.maxUnusedLengthMM.toFixed(3)} mm</b>
      </div>
      {report.bendReport && (
        <div className="kv">
          <span>Guide bend R (min {report.bendReport.minBendRadiusMM} mm)</span>
          <b style={{ color: report.bendReport.pass ? '#22c55e' : '#ef4444' }}>
            R = {report.bendReport.reportedBendRadiusMM} mm ({report.bendReport.pass ? 'PASS' : 'FAIL'})
          </b>
        </div>
      )}
      <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
        <Button type="button" variant="outline" size="xs" onClick={() => setGuideRadiusMM(8)}>Guide R=8mm</Button>
        <Button type="button" variant="outline" size="xs" onClick={() => setGuideRadiusMM(12)}>Guide R=12mm</Button>
      </div>

      {report.limitingWitness && (
        <div
          role="alert"
          style={{
            fontSize: 11,
            padding: '6px 8px',
            marginTop: 6,
            borderRadius: 6,
            background: report.qualified ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.14)',
            border: report.qualified ? '1px solid rgba(34,197,94,0.35)' : '1px solid rgba(239,68,68,0.4)',
            display: 'grid',
            gap: 2,
          }}
        >
          <div><b>Limiting pose</b>: {report.limitingPoseId} ({report.limitingAngleDeg}°)</div>
          <div><b>Part</b>: {report.limitingWitness.occurrenceId} ({report.limitingWitness.partId})</div>
          <div><b>Tube clearance</b>: {report.limitingWitness.clearanceMM.toFixed(3)} mm ({report.limitingWitness.status.toUpperCase()})</div>
          <div><b>Witness</b>: cable ({report.limitingWitness.cablePointMM.join(', ')}) ↔ obstacle ({report.limitingWitness.obstaclePointMM.join(', ')})</div>
        </div>
      )}

      <div style={{ fontSize: 11, marginTop: 6, display: 'grid', gap: 2 }}>
        <div className="kv">
          <span>End stops (−90° / +90°)</span>
          <b>{startPose?.pass ? 'PASS' : 'FAIL'} / {endPose?.pass ? 'PASS' : 'FAIL'}</b>
        </div>
        {activePose && (
          <div className="kv">
            <span>Active pose ({activePose.angleDeg}°)</span>
            <b>span {activePose.straightSpanMM.toFixed(3)} · unused {activePose.unusedLengthMM.toFixed(3)} mm</b>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
        {[-90, 0, 90].map(angle => (
          <Button
            key={angle}
            type="button"
            variant="outline" size="xs"
            onClick={() => onCommit(setDocHingePoseAngle(doc, angle))}
          >
            Pose {angle > 0 ? `+${angle}°` : `${angle}°`}
          </Button>
        ))}
      </div>
    </div>
  );
}
