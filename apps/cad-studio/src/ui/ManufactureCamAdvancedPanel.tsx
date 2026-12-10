import { useMemo, useState } from 'react';
import type { FiveAxisRtcpDialect } from '@barocss/cad-cae';
import type { BodyResult } from '@barocss/cad-model/engine';
import { evaluateStudioWorkholdingAndCam } from '../viewport/manufactureLiveEngine';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { CONTROL, FIELD } from './panelStyles';

export interface ManufactureCamAdvancedPanelProps {
  bodies: readonly BodyResult[];
}

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ManufactureCamAdvancedPanel({ bodies }: ManufactureCamAdvancedPanelProps) {
  const [dialect, setDialect] = useState<FiveAxisRtcpDialect>('fanuc-g43.4');

  const report = useMemo(
    () => evaluateStudioWorkholdingAndCam(bodies, dialect),
    [bodies, dialect],
  );

  if (!report) return null;

  return (
    <div className="block" style={{ marginTop: 10 }} data-mfg-cam-advanced="true">
      <div className="block-title">WORKHOLDING · 5-AXIS RTCP · CMM</div>
      <div className="kv">
        <span>3-2-1 Fixture</span>
        <span className="mono" style={{ color: report.formClosure.deterministic6Dof ? '#4ade80' : '#f87171' }}>
          {report.formClosure.deterministic6Dof ? '6-DOF LOCKED' : 'UNDER-CONSTRAINED'} · {report.workholding.locators.length} pins / {report.workholding.clamps.length} clamps
        </span>
      </div>
      <div className="kv">
        <span>Clamp Deflection</span>
        <span className="mono">
          {report.workholding.maxClampingDeflectionMM.toFixed(4)} mm ({report.workholding.withinTolerance ? 'PASS' : 'WARN'})
        </span>
      </div>
      <label className={FIELD} style={{ marginTop: 4 }}>
        <span>5-Axis RTCP</span>
        <NativeSelect
          className={CONTROL}
          aria-label="5-axis RTCP post dialect"
          value={dialect}
          onChange={e => setDialect(e.target.value as FiveAxisRtcpDialect)}
        >
          <option value="fanuc-g43.4">Fanuc G43.4 (TCPM)</option>
          <option value="siemens-traori">Siemens 840D TRAORI</option>
        </NativeSelect>
      </label>
      <div className="kv">
        <span>5-Axis Swarf</span>
        <span className="mono">
          {report.fiveAxis.waypoints.length} pts · Δrot {report.fiveAxis.maxRotaryStepDeg.toFixed(1)}° · {report.fiveAxis.collisionFree ? 'CLEAR' : 'CHECK'}
        </span>
      </div>
      <div className="kv">
        <span>CMM DMIS / FAI</span>
        <span className="mono">
          {report.cmmFeatureCount} features · {report.cmm.totalProbeMoves} moves · {report.cmm.allPassed ? 'AS9102 PASS' : 'CHECK'}
        </span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-mfg-download-5axis="true"
          onClick={() => downloadText(dialect === 'fanuc-g43.4' ? 'part-5axis-fanuc.nc' : 'part-5axis-siemens.mpf', report.rtcpProgram)}
        >
          Export 5-Axis NC
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-mfg-download-dmis="true"
          onClick={() => downloadText('part-inspection.dmi', report.cmm.dmisProgram)}
        >
          Export CMM DMIS
        </Button>
      </div>
    </div>
  );
}
