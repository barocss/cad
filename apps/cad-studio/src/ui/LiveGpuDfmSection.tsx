import { useEffect, useMemo, useState } from 'react';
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
  LIVE_GPU_DFM_DEFAULTS,
  PULL_AXIS_OPTIONS,
  analyzeLiveDocGpuDfm,
  type LiveGpuDfmAnalysisResult,
  type PullAxisId,
} from './liveGpuDfmPanelModel';

export interface LiveGpuDfmSectionProps {
  readonly doc: StudioDoc;
}

export function LiveGpuDfmSection({ doc }: LiveGpuDfmSectionProps) {
  const [pullAxisId, setPullAxisId] = useState<PullAxisId>(LIVE_GPU_DFM_DEFAULTS.pullAxisId);
  const [minWallMM, setMinWallMM] = useState<number>(LIVE_GPU_DFM_DEFAULTS.minWallMM);
  const [maxWallMM, setMaxWallMM] = useState<number>(LIVE_GPU_DFM_DEFAULTS.maxWallMM);
  const [minDraftDeg, setMinDraftDeg] = useState<number>(LIVE_GPU_DFM_DEFAULTS.minDraftDeg);
  const [clearanceThresholdMM, setClearanceThresholdMM] = useState<number>(
    LIVE_GPU_DFM_DEFAULTS.clearanceThresholdMM,
  );
  const [runNonce, setRunNonce] = useState<number>(0);
  const [result, setResult] = useState<LiveGpuDfmAnalysisResult | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    setBusy(true);
    analyzeLiveDocGpuDfm(doc, {
      pullAxisId,
      minWallMM,
      maxWallMM,
      minDraftDeg,
      clearanceThresholdMM,
    })
      .then(res => {
        if (active) setResult(res);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [doc, pullAxisId, minWallMM, maxWallMM, minDraftDeg, clearanceThresholdMM, runNonce]);

  const wallHistUri = useMemo(
    () =>
      result
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.wallHistogramSvg)}`
        : '',
    [result],
  );

  const accessChartUri = useMemo(
    () =>
      result
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.accessChartSvg)}`
        : '',
    [result],
  );

  return (
    <div className="flex flex-col gap-2.5" data-live-gpu-dfm-section="true">
      <InspectorSection
        title="Live Active-Model GPU Compute DFM"
        meta={
          result && (
            <Badge
              variant={result.dfm.status === 'fail' ? 'destructive' : 'secondary'}
              className="font-mono text-[10px]"
            >
              {result.dfm.backend.toUpperCase()} · {result.dfm.status.toUpperCase()}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Mold Pull Direction
            <NativeSelect
              aria-label="Mold Pull Direction"
              value={pullAxisId}
              onChange={e => setPullAxisId(e.target.value as PullAxisId)}
              className="h-6 w-full text-[11px]"
            >
              {PULL_AXIS_OPTIONS.map(o => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Min Wall (mm)
              <Input
                type="number"
                min="0.2"
                step="0.2"
                value={minWallMM}
                onChange={e => setMinWallMM(Math.max(0.2, Number(e.target.value) || 1.5))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Max Wall (mm)
              <Input
                type="number"
                min="1"
                step="0.5"
                value={maxWallMM}
                onChange={e => setMaxWallMM(Math.max(1, Number(e.target.value) || 8))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Min Draft (°)
              <Input
                type="number"
                min="0"
                max="20"
                step="0.5"
                value={minDraftDeg}
                onChange={e => setMinDraftDeg(Math.max(0, Number(e.target.value) || 2))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Clearance Tol (mm)
              <Input
                type="number"
                min="0.1"
                step="0.5"
                value={clearanceThresholdMM}
                onChange={e =>
                  setClearanceThresholdMM(Math.max(0.1, Number(e.target.value) || 2))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={() => setRunNonce(n => n + 1)}
          >
            {busy ? 'Evaluating Active B-Rep…' : 'Re-Run Shared-BVH Compute DFM'}
          </Button>
        </div>

        {result && (
          <>
            <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
              <img
                src={wallHistUri}
                alt="Live active model wall thickness distribution histogram"
                className="block w-full"
              />
            </div>
            <MetricGrid>
              <MetricCard
                label="Target Body"
                value={`${result.bodyName} (${result.triangleCount} tris)`}
                wide
              />
              <MetricCard
                label="Wall Min / P5 (mm)"
                value={`${result.dfm.wallSummary.minMM.toFixed(2)} / ${result.dfm.wallSummary.p5MM.toFixed(2)}`}
              />
              <MetricCard
                label="Wall Mean / Max (mm)"
                value={`${result.dfm.wallSummary.meanMM.toFixed(2)} / ${result.dfm.wallSummary.maxMM.toFixed(2)}`}
              />
              <MetricCard
                label="Thin / Thick Tris"
                value={`${result.dfm.wallSummary.thinTriangleCount} / ${result.dfm.wallSummary.thickTriangleCount}`}
              />
              <MetricCard
                label="Undercuts / Low Draft"
                value={`${result.dfm.moldSummary.undercutCount} / ${result.dfm.moldSummary.lowDraftCount}`}
              />
              <MetricCard
                label="Parting Line"
                value={`${result.dfm.moldSummary.partingLineSegments} seg · ${result.dfm.moldSummary.partingLineLengthMM.toFixed(1)} mm`}
                wide
              />
              <MetricCard
                label="BVH + DFM Time"
                value={`${result.dfm.timingsMs.totalMs.toFixed(2)} ms`}
              />
              <MetricCard
                label="Cavity / Core"
                value={`${result.dfm.moldSummary.cavityCount} / ${result.dfm.moldSummary.coreCount}`}
              />
            </MetricGrid>
          </>
        )}
      </InspectorSection>

      {result && (
        <InspectorSection
          title="6-Axis CNC Access &amp; Pairwise Clearance"
          meta={
            <Badge
              variant={result.clearance.violationCount > 0 ? 'destructive' : 'secondary'}
              className="font-mono text-[10px]"
            >
              Min {result.clearance.minDistanceMM.toFixed(2)} mm
            </Badge>
          }
        >
          <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
            <img
              src={accessChartUri}
              alt="6-axis CNC tool accessibility bar chart"
              className="block w-full"
            />
          </div>
          <MetricGrid>
            <MetricCard
              label="Clearance Pair"
              value={result.clearance.pairLabel}
              wide
            />
            <MetricCard
              label="Min Clearance"
              value={`${result.clearance.minDistanceMM.toFixed(2)} mm`}
            />
            <MetricCard
              label="Violations (<Tol)"
              value={`${result.clearance.violationCount} / ${result.clearance.queryCount}`}
            />
            <MetricCard
              label="Unreached Pocket"
              value={`${result.unreachedAreaPct.toFixed(1)}%`}
            />
            <MetricCard
              label="Access / Clr Time"
              value={`${result.accessMs.toFixed(1)} / ${result.clearanceMs.toFixed(1)} ms`}
            />
          </MetricGrid>
        </InspectorSection>
      )}
    </div>
  );
}
