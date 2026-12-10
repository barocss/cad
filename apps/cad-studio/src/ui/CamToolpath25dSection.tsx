import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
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
  CAM_DIALECT_OPTIONS,
  CAM_OP_PRESETS,
  CAM_TOOLPATH_DEFAULTS,
  evaluateCamToolpathPanel,
  getCamOpPreset,
  type CamOpPresetId,
} from './camToolpath25dPanelModel';
import { SurfaceLaceZMapSection } from './SurfaceLaceZMapSection';
import { CamDrillCycleSection } from './CamDrillCycleSection';

export interface CamToolpath25dSectionProps {
  readonly doc: StudioDoc;
}

function downloadGCode(filename: string, gcode: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([gcode], { type: 'text/plain;charset=ascii' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function CamToolpath25dSection({ doc }: CamToolpath25dSectionProps) {
  const [camMode, setCamMode] = useState<'cam-25d' | 'lace-3d' | 'drill'>('cam-25d');
  const [presetId, setPresetId] = useState<CamOpPresetId>(
    CAM_TOOLPATH_DEFAULTS.presetId,
  );
  const [toolDiaMM, setToolDiaMM] = useState<number>(
    CAM_TOOLPATH_DEFAULTS.toolDiaMM,
  );
  const [spindleRpm, setSpindleRpm] = useState<number>(
    CAM_TOOLPATH_DEFAULTS.spindleRpm,
  );
  const [feedMMPerMin, setFeedMMPerMin] = useState<number>(
    CAM_TOOLPATH_DEFAULTS.feedMMPerMin,
  );
  const [stepdownMM, setStepdownMM] = useState<number>(
    CAM_TOOLPATH_DEFAULTS.stepdownMM,
  );
  const [stepoverPct, setStepoverPct] = useState<number>(
    CAM_TOOLPATH_DEFAULTS.stepoverPct,
  );
  const [dialect, setDialect] = useState<'grbl' | 'fanuc'>(
    CAM_TOOLPATH_DEFAULTS.dialect,
  );

  const selectPreset = (nextId: CamOpPresetId) => {
    const p = getCamOpPreset(nextId);
    setPresetId(nextId);
    setToolDiaMM(p.defaultToolDiaMM);
  };

  const res = useMemo(
    () =>
      evaluateCamToolpathPanel(doc, {
        presetId,
        toolDiaMM,
        flutes: CAM_TOOLPATH_DEFAULTS.flutes,
        spindleRpm,
        feedMMPerMin,
        stepdownMM,
        stepoverPct,
        dialect,
      }),
    [doc, presetId, toolDiaMM, spindleRpm, feedMMPerMin, stepdownMM, stepoverPct, dialect],
  );

  const [minX, minY, maxX, maxY] = res.boundsMM;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min(196 / spanX, 76 / spanY);
  const padX = (220 - spanX * scale) * 0.5;
  const padY = (92 - spanY * scale) * 0.5;
  const mapX = (x: number) => padX + (x - minX) * scale;
  const mapY = (y: number) => 92 - (padY + (y - minY) * scale);

  const contourPoly = res.contourXY
    .map(([x, y]) => `${mapX(x).toFixed(1)},${mapY(y).toFixed(1)}`)
    .join(' ');
  const stats = res.toolpath?.stats;

  return (
    <div
      className="flex flex-col gap-2.5"
      data-cam-toolpath-25d-section="true"
    >
      <div className="grid grid-cols-3 gap-1">
        <Button
          type="button"
          size="xs"
          variant={camMode === 'cam-25d' ? 'secondary' : 'outline'}
          onClick={() => setCamMode('cam-25d')}
          data-cad-tab="cam-mode-25d"
        >
          2.5D Mill
        </Button>
        <Button
          type="button"
          size="xs"
          variant={camMode === 'lace-3d' ? 'secondary' : 'outline'}
          onClick={() => setCamMode('lace-3d')}
          data-cad-tab="cam-mode-3d-zmap"
        >
          3D Lace
        </Button>
        <Button
          type="button"
          size="xs"
          variant={camMode === 'drill' ? 'secondary' : 'outline'}
          onClick={() => setCamMode('drill')}
          data-cad-tab="cam-mode-drill"
        >
          Peck Drill
        </Button>
      </div>
      {camMode === 'lace-3d' ? (
        <SurfaceLaceZMapSection />
      ) : camMode === 'drill' ? (
        <CamDrillCycleSection />
      ) : (
      <InspectorSection
        title="2.5D CNC Milling &amp; ISO G-Code"
        meta={
          stats && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {stats.estimatedTimeSec.toFixed(0)} s · {res.gcodeLines} L
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Machining Operation</span>
            <NativeSelect
              aria-label="2.5D CAM Machining Operation"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as CamOpPresetId)}
              className="h-7 text-[11px]"
              data-cad-field="cam-25d-preset"
            >
              {CAM_OP_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Tool Ø</span>
              <Input
                type="number"
                min="2"
                max="16"
                step="1"
                value={toolDiaMM}
                onChange={(e) =>
                  setToolDiaMM(Math.max(2, Number(e.target.value) || 6))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>RPM</span>
              <Input
                type="number"
                min="2000"
                max="30000"
                step="1000"
                value={spindleRpm}
                onChange={(e) =>
                  setSpindleRpm(Math.max(2000, Number(e.target.value) || 12000))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Feed</span>
              <Input
                type="number"
                min="200"
                max="6000"
                step="100"
                value={feedMMPerMin}
                onChange={(e) =>
                  setFeedMMPerMin(
                    Math.max(200, Number(e.target.value) || 1800),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Step Z</span>
              <Input
                type="number"
                min="0.5"
                max="10"
                step="0.5"
                value={stepdownMM}
                onChange={(e) =>
                  setStepdownMM(Math.max(0.5, Number(e.target.value) || 2.5))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Stepover %</span>
              <Input
                type="number"
                min="20"
                max="80"
                step="5"
                value={stepoverPct}
                onChange={(e) =>
                  setStepoverPct(Math.max(20, Number(e.target.value) || 45))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Post</span>
              <NativeSelect
                aria-label="G-Code Post Dialect"
                value={dialect}
                onChange={(e) =>
                  setDialect(e.target.value as 'grbl' | 'fanuc')
                }
                className="h-6 text-[10.5px]"
              >
                {CAM_DIALECT_OPTIONS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
              <span>XY Toolpath Preview</span>
              <span className="font-mono text-foreground">
                {stats ? `${stats.cuttingLengthMM.toFixed(0)} mm cut` : '—'}
              </span>
            </div>
            <svg
              viewBox="0 0 220 92"
              className="h-[92px] w-full rounded bg-[#0f172a]"
              role="img"
              aria-label="2.5D CNC pocket and profile XY toolpath preview"
            >
              <polygon
                points={contourPoly}
                fill="#1e293b"
                stroke="#64748b"
                strokeWidth={1}
              />
              {res.svgSegments.map((seg, i) => (
                <line
                  key={i}
                  x1={mapX(seg.x1)}
                  y1={mapY(seg.y1)}
                  x2={mapX(seg.x2)}
                  y2={mapY(seg.y2)}
                  stroke={seg.kind === 'rapid' ? '#f59e0b' : 'var(--accent)'}
                  strokeWidth={seg.kind === 'rapid' ? 0.7 : 1.1}
                  strokeDasharray={seg.kind === 'rapid' ? '2 2' : undefined}
                />
              ))}
            </svg>
          </div>

          <MetricGrid>
            <MetricCard
              label="Chip Load"
              value={`${res.chipLoadMM.toFixed(3)} mm/t`}
            />
            <MetricCard
              label="Surface Spd"
              value={`${res.surfaceSpeedMPerMin.toFixed(0)} m/min`}
            />
            <MetricCard
              label="Cut / Rapid"
              value={
                stats
                  ? `${stats.cuttingLengthMM.toFixed(0)} / ${stats.rapidLengthMM.toFixed(0)} mm`
                  : '—'
              }
            />
            <MetricCard
              label="Cycle Time"
              value={stats ? `${stats.estimatedTimeSec.toFixed(1)} s` : '—'}
            />
          </MetricGrid>

          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!res.valid || !res.gcode}
            onClick={() =>
              downloadGCode(`${res.programName.toLowerCase()}.nc`, res.gcode)
            }
            className="w-full"
            data-cad-action="download-cam-gcode"
          >
            Export ISO G-Code (.nc)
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
      )}
    </div>
  );
}
