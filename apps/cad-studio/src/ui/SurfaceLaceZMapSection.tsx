import { useMemo, useState } from 'react';
import type { CamToolKind } from '@barocss/cad-cae/cam';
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
  evaluateSurfaceLaceZMap,
  SURFACE_LACE_DEFAULTS,
  SURFACE_LACE_PRESETS,
  SURFACE_LACE_TOOL_OPTIONS,
  type SurfaceLacePresetId,
} from './surfaceLaceZMapPanelModel';

function downloadTextFile(filename: string, content: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([content], { type: 'text/plain;charset=ascii' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function SurfaceLaceZMapSection() {
  const [presetId, setPresetId] = useState<SurfaceLacePresetId>(
    SURFACE_LACE_DEFAULTS.presetId,
  );
  const [toolKind, setToolKind] = useState<CamToolKind>(
    SURFACE_LACE_DEFAULTS.toolKind,
  );
  const [toolDiaMM, setToolDiaMM] = useState(SURFACE_LACE_DEFAULTS.toolDiaMM);
  const [stepoverPct, setStepoverPct] = useState(
    SURFACE_LACE_DEFAULTS.stepoverPct,
  );
  const [direction, setDirection] = useState<'x' | 'y'>(
    SURFACE_LACE_DEFAULTS.direction,
  );
  const [feedMMPerMin, setFeedMMPerMin] = useState(
    SURFACE_LACE_DEFAULTS.feedMMPerMin,
  );
  const [showGCode, setShowGCode] = useState(false);

  const res = useMemo(
    () =>
      evaluateSurfaceLaceZMap({
        presetId,
        toolKind,
        toolDiaMM,
        stepoverPct,
        direction,
        feedMMPerMin,
      }),
    [presetId, toolKind, toolDiaMM, stepoverPct, direction, feedMMPerMin],
  );

  const svgUri = useMemo(
    () =>
      res.zMapSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.zMapSvg)}`
        : '',
    [res.zMapSvg],
  );

  const isClean =
    res.sim !== null &&
    res.sim.gougeCount === 0 &&
    res.sim.rapidCollisionCount === 0 &&
    (res.clearance?.ok ?? true);

  return (
    <div className="flex flex-col gap-2.5" data-surface-lace-zmap-section="true">
      <InspectorSection
        title="3-Axis Surface Lace &amp; Z-Map Cut Sim"
        meta={
          res.sim && (
            <Badge
              variant={isClean ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {isClean ? 'GOUGE FREE' : 'CHECK CUT'}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>3D Freeform Surface Target</span>
            <NativeSelect
              aria-label="3D Surface Lace Preset"
              value={presetId}
              onChange={(e) =>
                setPresetId(e.target.value as SurfaceLacePresetId)
              }
              className="h-7 text-[11px]"
            >
              {SURFACE_LACE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Cutter Geometry</span>
            <NativeSelect
              aria-label="Surface Lace Tool Kind"
              value={toolKind}
              onChange={(e) => setToolKind(e.target.value as CamToolKind)}
              className="h-7 text-[11px]"
            >
              {SURFACE_LACE_TOOL_OPTIONS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Ø (mm)</span>
              <Input
                type="number"
                min="2"
                max="20"
                step="1"
                value={toolDiaMM}
                onChange={(e) =>
                  setToolDiaMM(
                    Math.max(2, Math.min(20, Number(e.target.value) || 6)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Stepover %</span>
              <Input
                type="number"
                min="10"
                max="80"
                step="5"
                value={stepoverPct}
                onChange={(e) =>
                  setStepoverPct(
                    Math.max(10, Math.min(80, Number(e.target.value) || 35)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Feed</span>
              <Input
                type="number"
                min="100"
                max="10000"
                step="100"
                value={feedMMPerMin}
                onChange={(e) =>
                  setFeedMMPerMin(
                    Math.max(100, Math.min(10000, Number(e.target.value) || 1200)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={direction === 'x' ? 'secondary' : 'outline'}
              onClick={() => setDirection('x')}
            >
              X-Axis Lace
            </Button>
            <Button
              type="button"
              size="xs"
              variant={direction === 'y' ? 'secondary' : 'outline'}
              onClick={() => setDirection('y')}
            >
              Y-Axis Lace
            </Button>
          </div>

          {res.valid && res.sim && res.toolpath ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Removed Vol"
                  value={`${(res.sim.removedVolumeMM3 / 1000).toFixed(2)} cm³`}
                />
                <MetricCard
                  label="Cycle Time"
                  value={`${res.toolpath.stats.estimatedTimeSec.toFixed(0)} s`}
                />
                <MetricCard
                  label="Max Depth"
                  value={`${res.sim.maxCutDepthMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Gouges / Rapid"
                  value={`${res.sim.gougeCount} / ${res.sim.rapidCollisionCount}`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="3-Axis Z-Map heightfield stock removal heatmap"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}

              <div className="grid grid-cols-2 gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setShowGCode((v) => !v)}
                >
                  {showGCode ? 'Hide G-Code' : `G-Code (${res.gcodeLines} L)`}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  onClick={() =>
                    downloadTextFile(`surface-lace-${presetId}.nc`, res.gcodeFull)
                  }
                >
                  Export .nc
                </Button>
              </div>

              {showGCode && (
                <pre className="m-0 max-h-28 overflow-auto rounded border border-border/60 bg-[#0f172a] p-1.5 font-mono text-[9.5px] leading-snug text-[#cbd5e1]">
                  {res.gcodePreview}
                </pre>
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? '3D surface lace simulation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
