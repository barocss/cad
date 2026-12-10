import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  ROBOT_EXPORT_PRESETS,
  ROBOT_URDF_MJCF_DEFAULTS,
  evaluateRobotUrdfMjcf,
  getRobotExportPreset,
  type RobotExportPresetId,
} from './robotUrdfMjcfPanelModel';

function downloadXml(filename: string, xml: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function RobotUrdfMjcfSection() {
  const [presetId, setPresetId] = useState<RobotExportPresetId>(
    ROBOT_URDF_MJCF_DEFAULTS.presetId,
  );
  const [shoulderDeg, setShoulderDeg] = useState<number>(
    ROBOT_URDF_MJCF_DEFAULTS.shoulderDeg,
  );
  const [elbowDeg, setElbowDeg] = useState<number>(
    ROBOT_URDF_MJCF_DEFAULTS.elbowDeg,
  );
  const [payloadKg, setPayloadKg] = useState<number>(
    ROBOT_URDF_MJCF_DEFAULTS.payloadKg,
  );
  const [includeActuators, setIncludeActuators] = useState<boolean>(
    ROBOT_URDF_MJCF_DEFAULTS.includeActuators,
  );

  const selectPreset = (nextId: RobotExportPresetId) => {
    const p = getRobotExportPreset(nextId);
    setPresetId(nextId);
    setPayloadKg(p.defaultPayloadKg);
  };

  const res = useMemo(
    () =>
      evaluateRobotUrdfMjcf({
        presetId,
        shoulderDeg,
        elbowDeg,
        payloadKg,
        includeActuators,
      }),
    [presetId, shoulderDeg, elbowDeg, payloadKg, includeActuators],
  );

  const svgUri = useMemo(
    () =>
      res.workspaceSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.workspaceSvg)}`
        : '',
    [res.workspaceSvg],
  );

  const dyn = res.dynamics;
  const ws = res.workspace;

  return (
    <div className="flex flex-col gap-2.5" data-robot-urdf-mjcf-section="true">
      <InspectorSection
        title="Manipulability, Torque &amp; URDF/MJCF"
        meta={
          dyn && (
            <Badge
              variant={dyn.selfCollisionClear ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {dyn.selfCollisionClear ? 'CLEAR' : 'SELF-CLASH'}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>6-DOF Robot Kinematic Model</span>
            <NativeSelect
              aria-label="Robot Export Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as RobotExportPresetId)
              }
              className="h-7 text-[11px]"
              data-cad-field="robot-export-preset"
            >
              {ROBOT_EXPORT_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>J2 (°)</span>
              <Input
                type="number"
                min="-130"
                max="20"
                step="5"
                value={shoulderDeg}
                onChange={(e) =>
                  setShoulderDeg(
                    Math.max(-130, Math.min(20, Number(e.target.value) || -55)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>J3 (°)</span>
              <Input
                type="number"
                min="-140"
                max="140"
                step="5"
                value={elbowDeg}
                onChange={(e) =>
                  setElbowDeg(
                    Math.max(-140, Math.min(140, Number(e.target.value) || 85)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Load (kg)</span>
              <Input
                type="number"
                min="0"
                max="40"
                step="1"
                value={payloadKg}
                onChange={(e) =>
                  setPayloadKg(
                    Math.max(0, Math.min(40, Number(e.target.value) || 0)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <Button
            type="button"
            size="xs"
            variant={includeActuators ? 'secondary' : 'outline'}
            onClick={() => setIncludeActuators((v) => !v)}
            className="w-full"
          >
            MuJoCo Actuators {includeActuators ? 'ON' : 'OFF'}
          </Button>

          {svgUri && (
            <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#0f172a]">
              <img
                src={svgUri}
                alt="6-DOF robot workspace manipulability heatmap"
                className="block h-auto w-full"
              />
            </div>
          )}

          <MetricGrid>
            <MetricCard
              label="Peak Torque"
              value={`${res.peakTorqueNm.toFixed(1)} Nm`}
            />
            <MetricCard
              label="Max Reach"
              value={ws ? `${(ws.maxReachRadius * 1000).toFixed(0)} mm` : '—'}
            />
            <MetricCard
              label="Mean / Max w"
              value={
                ws
                  ? `${ws.meanManipulability.toFixed(3)} / ${ws.maxManipulability.toFixed(3)}`
                  : '—'
              }
            />
            <MetricCard
              label="Min Clear."
              value={dyn ? `${(dyn.minClearanceM * 1000).toFixed(0)} mm` : '—'}
            />
          </MetricGrid>

          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={!res.valid || !res.urdfXml}
              onClick={() =>
                downloadXml(`${res.robotName}.urdf`, res.urdfXml)
              }
              data-cad-action="download-robot-urdf"
            >
              Export .urdf
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!res.valid || !res.mjcfXml}
              onClick={() =>
                downloadXml(`${res.robotName}_mjcf.xml`, res.mjcfXml)
              }
              data-cad-action="download-robot-mjcf"
            >
              Export MuJoCo
            </Button>
          </div>

          {res.error && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-[10.5px] text-destructive"
            >
              {res.error}
            </div>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
