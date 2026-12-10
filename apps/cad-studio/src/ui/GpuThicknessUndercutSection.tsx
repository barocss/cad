import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateGpuRayDfmPanel,
  GPU_RAY_DFM_DEFAULTS,
  PARTING_MODE_OPTIONS,
  PULL_AXIS_OPTIONS,
  RAY_DFM_SOURCE_OPTIONS,
  type PartingMode,
  type PullAxisKey,
  type RayDfmSourceId,
} from './gpuThicknessUndercutPanelModel';

export interface GpuThicknessUndercutSectionProps {
  readonly doc: StudioDoc;
}

export function GpuThicknessUndercutSection({
  doc,
}: GpuThicknessUndercutSectionProps) {
  const [sourceId, setSourceId] = useState<RayDfmSourceId>(
    GPU_RAY_DFM_DEFAULTS.sourceId,
  );
  const [pullAxis, setPullAxis] = useState<PullAxisKey>(
    GPU_RAY_DFM_DEFAULTS.pullAxis,
  );
  const [minDraftDeg, setMinDraftDeg] = useState<number>(
    GPU_RAY_DFM_DEFAULTS.minDraftDeg,
  );
  const [minWallMM, setMinWallMM] = useState<number>(
    GPU_RAY_DFM_DEFAULTS.minWallMM,
  );
  const [partingMode, setPartingMode] = useState<PartingMode>(
    GPU_RAY_DFM_DEFAULTS.partingMode,
  );

  const res = useMemo(
    () =>
      evaluateGpuRayDfmPanel(doc, {
        sourceId,
        pullAxis,
        minDraftDeg,
        minWallMM,
        partingMode,
      }),
    [doc, sourceId, pullAxis, minDraftDeg, minWallMM, partingMode],
  );

  const svgUri = useMemo(
    () =>
      res.chartSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.chartSvg)}`
        : '',
    [res.chartSvg],
  );

  return (
    <div className="flex flex-col gap-2" data-gpu-ray-dfm-section="true">
      <InspectorSection
        title="GPU BVH Wall Thickness &amp; Undercut"
        meta={
          <Badge
            variant={res.undercutCount === 0 ? 'secondary' : 'destructive'}
            className="font-mono text-[10px]"
          >
            {res.undercutCount === 0 ? 'CLEAR' : `${res.undercutCount} UC`}
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Target Mesh
            <NativeSelect
              aria-label="GPU Ray DFM Mesh Source"
              value={sourceId}
              onChange={(e) => setSourceId(e.target.value as RayDfmSourceId)}
              className="h-6 w-full text-[11px]"
            >
              {RAY_DFM_SOURCE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Pull Axis
              <NativeSelect
                aria-label="Mold Pull Axis"
                value={pullAxis}
                onChange={(e) => setPullAxis(e.target.value as PullAxisKey)}
                className="h-6 w-full text-[11px]"
              >
                {PULL_AXIS_OPTIONS.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Parting Rule
              <NativeSelect
                aria-label="Parting Line Mode"
                value={partingMode}
                onChange={(e) => setPartingMode(e.target.value as PartingMode)}
                className="h-6 w-full text-[11px]"
              >
                {PARTING_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Min Draft (°)
              <Input
                type="number"
                min="0"
                max="30"
                step="0.5"
                value={minDraftDeg}
                onChange={(e) => setMinDraftDeg(Number(e.target.value) || 0)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Min Wall (mm)
              <Input
                type="number"
                min="0.5"
                max="20"
                step="0.5"
                value={minWallMM}
                onChange={(e) => setMinWallMM(Number(e.target.value) || 1)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && svgUri ? (
            <>
              <div className="overflow-hidden rounded border border-border/60 bg-slate-950">
                <img
                  src={svgUri}
                  alt="GPU BVH wall thickness and mold undercut chart"
                  className="block h-auto w-full"
                />
              </div>
              <MetricGrid>
                <MetricCard
                  label="Min Wall"
                  value={`${res.minThicknessMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Med Wall"
                  value={`${res.medianThicknessMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Undercut"
                  value={`${res.undercutCount} tris`}
                />
                <MetricCard
                  label="Low Draft"
                  value={`${res.lowDraftCount} tris`}
                />
                <MetricCard
                  label="Parting Segs"
                  value={`${res.partingSegments}`}
                />
                <MetricCard
                  label="BVH Depth"
                  value={`${res.bvhDepth} (${res.triangleCount})`}
                />
              </MetricGrid>
            </>
          ) : (
            <p className="text-[11px] text-destructive">{res.error}</p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
