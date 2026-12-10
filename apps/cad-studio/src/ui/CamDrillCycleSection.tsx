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
  CAM_DRILL_DEFAULTS,
  DRILL_PATTERN_PRESETS,
  evaluateCamDrillCycle,
  type DrillPatternPresetId,
} from './camDrillCyclePanelModel';

function downloadText(filename: string, content: string): void {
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

export function CamDrillCycleSection() {
  const [presetId, setPresetId] = useState<DrillPatternPresetId>(
    CAM_DRILL_DEFAULTS.presetId,
  );
  const [drillDiaMM, setDrillDiaMM] = useState(CAM_DRILL_DEFAULTS.drillDiaMM);
  const [holeDepthMM, setHoleDepthMM] = useState(
    CAM_DRILL_DEFAULTS.holeDepthMM,
  );
  const [peckDepthMM, setPeckDepthMM] = useState(
    CAM_DRILL_DEFAULTS.peckDepthMM,
  );
  const [optimizeOrder, setOptimizeOrder] = useState(
    CAM_DRILL_DEFAULTS.optimizeOrder,
  );
  const [showGCode, setShowGCode] = useState(false);

  const selectPreset = (id: DrillPatternPresetId) => {
    setPresetId(id);
    const p = DRILL_PATTERN_PRESETS.find((x) => x.id === id);
    if (p) {
      setDrillDiaMM(p.defaultDiaMM);
      setHoleDepthMM(p.defaultDepthMM);
    }
  };

  const res = useMemo(
    () =>
      evaluateCamDrillCycle({
        presetId,
        drillDiaMM,
        holeDepthMM,
        peckDepthMM,
        optimizeOrder,
        spindleRpm: CAM_DRILL_DEFAULTS.spindleRpm,
        plungeFeedMMPerMin: CAM_DRILL_DEFAULTS.plungeFeedMMPerMin,
      }),
    [presetId, drillDiaMM, holeDepthMM, peckDepthMM, optimizeOrder],
  );

  const svgUri = useMemo(
    () =>
      res.pathSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.pathSvg)}`
        : '',
    [res.pathSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-cam-drill-cycle-section="true">
      <InspectorSection
        title="CNC Peck / Deep-Hole Drilling"
        meta={
          res.valid && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.cycleLabel}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Hole Pattern Preset</span>
            <NativeSelect
              aria-label="Drill Pattern Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as DrillPatternPresetId)
              }
              className="h-7 text-[11px]"
            >
              {DRILL_PATTERN_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Drill Ø</span>
              <Input
                type="number"
                min="1.5"
                max="25"
                step="0.5"
                value={drillDiaMM}
                onChange={(e) =>
                  setDrillDiaMM(
                    Math.max(1.5, Math.min(25, Number(e.target.value) || 6.5)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Depth Z</span>
              <Input
                type="number"
                min="2"
                max="80"
                step="2"
                value={holeDepthMM}
                onChange={(e) =>
                  setHoleDepthMM(
                    Math.max(2, Math.min(80, Number(e.target.value) || 18)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Peck Q</span>
              <Input
                type="number"
                min="0"
                max="40"
                step="1.5"
                value={peckDepthMM}
                onChange={(e) =>
                  setPeckDepthMM(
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
            variant={optimizeOrder ? 'secondary' : 'outline'}
            onClick={() => setOptimizeOrder((v) => !v)}
            className="w-full"
          >
            {optimizeOrder
              ? 'Nearest-Neighbor Path OPT: ON'
              : 'Nearest-Neighbor Path OPT: OFF'}
          </Button>

          {res.valid && res.toolpath ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Holes / Pecks"
                  value={`${res.holeCount} × ${res.pecksPerHole}`}
                />
                <MetricCard
                  label="Rapid Saved"
                  value={`−${res.rapidSavedPct.toFixed(1)}%`}
                />
                <MetricCard
                  label="Cycle Time"
                  value={`${res.toolpath.stats.estimatedTimeSec.toFixed(0)} s`}
                />
                <MetricCard
                  label="Rapid Travel"
                  value={`${res.toolpath.stats.rapidLengthMM.toFixed(0)} mm`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="CNC peck drilling hole sequence and rapid path diagram"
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
                    downloadText(`drill-${presetId}.nc`, res.gcodeFull)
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
              {res.error ?? 'Drill toolpath failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
