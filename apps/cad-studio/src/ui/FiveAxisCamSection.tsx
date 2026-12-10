import { useMemo, useState } from 'react';
import type { FiveAxisRtcpDialect } from '@barocss/cad-cae/five-axis-cam';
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
  FIVE_AXIS_CAM_DEFAULTS,
  FIVE_AXIS_DIALECT_OPTIONS,
  FIVE_AXIS_PRESETS,
  evaluateFiveAxisCam,
  getFiveAxisPreset,
  type FiveAxisPresetId,
} from './fiveAxisCamPanelModel';

function downloadRtcpGCode(filename: string, text: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([text], { type: 'text/plain;charset=ascii' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function FiveAxisCamSection() {
  const [presetId, setPresetId] = useState<FiveAxisPresetId>(
    FIVE_AXIS_CAM_DEFAULTS.presetId,
  );
  const [dialect, setDialect] = useState<FiveAxisRtcpDialect>(
    FIVE_AXIS_CAM_DEFAULTS.dialect,
  );
  const [feedMMPerMin, setFeedMMPerMin] = useState<number>(
    FIVE_AXIS_CAM_DEFAULTS.feedMMPerMin,
  );
  const [c2Smoothing, setC2Smoothing] = useState<boolean>(
    FIVE_AXIS_CAM_DEFAULTS.c2Smoothing,
  );

  const selectPreset = (nextId: FiveAxisPresetId) => {
    const p = getFiveAxisPreset(nextId);
    setPresetId(nextId);
    setFeedMMPerMin(p.defaultFeedMMPerMin);
  };

  const res = useMemo(
    () =>
      evaluateFiveAxisCam({
        presetId,
        dialect,
        feedMMPerMin,
        c2Smoothing,
        samplesPerBlade: FIVE_AXIS_CAM_DEFAULTS.samplesPerBlade,
      }),
    [presetId, dialect, feedMMPerMin, c2Smoothing],
  );

  const dyn = res.dynamics;
  const n = Math.max(2, res.waypoints.length);
  const maxAbsA = Math.max(
    10,
    ...res.waypoints.map((w) => Math.abs(w.aDeg)),
  );
  const minC = Math.min(0, ...res.waypoints.map((w) => w.cDeg));
  const maxC = Math.max(10, ...res.waypoints.map((w) => w.cDeg));
  const spanC = Math.max(1, maxC - minC);

  const aPoints = res.waypoints
    .map((w, i) => {
      const x = 14 + (i / (n - 1)) * 194;
      const y = 76 - (Math.abs(w.aDeg) / maxAbsA) * 58;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const cPoints = res.waypoints
    .map((w, i) => {
      const x = 14 + (i / (n - 1)) * 194;
      const y = 76 - ((w.cDeg - minC) / spanC) * 58;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <div className="flex flex-col gap-2.5" data-five-axis-cam-section="true">
      <InspectorSection
        title="5-Axis Swarf &amp; RTCP Post"
        meta={
          <Badge
            variant={res.collisionCount === 0 ? 'secondary' : 'destructive'}
            className="font-mono text-[10px]"
          >
            {res.collisionCount === 0
              ? 'HOLDER CLEAR'
              : `${res.collisionCount} CLASH`}
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Impeller / Blisk Geometry</span>
            <NativeSelect
              aria-label="5-Axis Impeller Preset"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as FiveAxisPresetId)}
              className="h-7 text-[11px]"
              data-cad-field="five-axis-preset"
            >
              {FIVE_AXIS_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>RTCP Controller</span>
              <NativeSelect
                aria-label="5-Axis RTCP Dialect"
                value={dialect}
                onChange={(e) =>
                  setDialect(e.target.value as FiveAxisRtcpDialect)
                }
                className="h-7 text-[11px]"
                data-cad-field="five-axis-dialect"
              >
                {FIVE_AXIS_DIALECT_OPTIONS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Feed (mm/min)</span>
              <Input
                type="number"
                min="200"
                max="4000"
                step="50"
                value={feedMMPerMin}
                onChange={(e) =>
                  setFeedMMPerMin(
                    Math.max(200, Math.min(4000, Number(e.target.value) || 950)),
                  )
                }
                className="h-7 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <Button
            type="button"
            size="xs"
            variant={c2Smoothing ? 'secondary' : 'outline'}
            onClick={() => setC2Smoothing((v) => !v)}
            className="w-full"
          >
            C2 Tool-Axis Smoothing {c2Smoothing ? 'ON' : 'OFF'}
          </Button>

          <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
              <span>A / C Trunnion Trajectory</span>
              <span className="font-mono text-foreground">
                {res.waypoints.length} pts
              </span>
            </div>
            <svg
              viewBox="0 0 220 88"
              className="h-[88px] w-full rounded bg-[#0f172a]"
              role="img"
              aria-label="5-axis rotary A and C trunnion angle trajectory along impeller blade"
            >
              <polyline
                points={aPoints}
                fill="none"
                stroke="var(--accent)"
                strokeWidth={1.6}
              />
              <polyline
                points={cPoints}
                fill="none"
                stroke="#38bdf8"
                strokeWidth={1.4}
                strokeDasharray="3 2"
              />
              <text x={8} y={13} fill="#60a5fa" fontSize={7.5} fontFamily="ui-monospace, monospace">
                A-TILT
              </text>
              <text x={54} y={13} fill="#38bdf8" fontSize={7.5} fontFamily="ui-monospace, monospace">
                C-ROT
              </text>
              <text x={212} y={13} textAnchor="end" fill="#94a3b8" fontSize={7.5} fontFamily="ui-monospace, monospace">
                {res.materialLabel}
              </text>
            </svg>
          </div>

          <MetricGrid>
            <MetricCard
              label="Holder Clear"
              value={`${res.minHolderClearanceMM.toFixed(2)} mm`}
            />
            <MetricCard
              label="Max A / C Step"
              value={
                dyn
                  ? `${dyn.maxStepADeg.toFixed(1)}° / ${dyn.maxStepCDeg.toFixed(1)}°`
                  : '—'
              }
            />
            <MetricCard
              label="Rotary Vel."
              value={dyn ? `${dyn.maxAngularVelDegPerSec.toFixed(0)} °/s` : '—'}
            />
            <MetricCard
              label="RTCP Lines"
              value={`${res.rtcpLines.length} lines`}
            />
          </MetricGrid>

          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!res.valid}
            onClick={() =>
              downloadRtcpGCode(
                `impeller-5axis-${dialect}.nc`,
                res.gcodeText,
              )
            }
            className="w-full"
            data-cad-action="download-five-axis-rtcp"
          >
            Export 5-Axis RTCP G-Code (.nc)
          </Button>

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
