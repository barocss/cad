import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateRansacPrimitiveFit,
  RANSAC_FIT_DEFAULTS,
  RANSAC_PRIMITIVE_OPTIONS,
  type RansacPrimitiveKind,
} from './ransacScanFitPanelModel';

export function RansacScanFitSection() {
  const [primitiveKind, setPrimitiveKind] = useState<RansacPrimitiveKind>(
    RANSAC_FIT_DEFAULTS.primitiveKind,
  );
  const [noiseMM, setNoiseMM] = useState(RANSAC_FIT_DEFAULTS.noiseMM);
  const [outlierPct, setOutlierPct] = useState(RANSAC_FIT_DEFAULTS.outlierPct);
  const [toleranceMM, setToleranceMM] = useState(
    RANSAC_FIT_DEFAULTS.toleranceMM,
  );

  const res = useMemo(
    () =>
      evaluateRansacPrimitiveFit({
        primitiveKind,
        noiseMM,
        outlierPct,
        toleranceMM,
        sampleCount: RANSAC_FIT_DEFAULTS.sampleCount,
      }),
    [primitiveKind, noiseMM, outlierPct, toleranceMM],
  );

  const svgUri = useMemo(
    () =>
      res.heatmapSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.heatmapSvg)}`
        : '',
    [res.heatmapSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-ransac-scan-fit-section="true">
      <InspectorSection
        title="Analytic Primitive RANSAC &amp; Deviation"
        meta={
          res.valid && (
            <Badge
              variant={res.inTolerancePct >= 75 ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {res.inTolerancePct.toFixed(1)}% IN-TOL
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Target Analytic Primitive</span>
            <NativeSelect
              aria-label="Target Analytic Primitive"
              value={primitiveKind}
              onChange={(e) =>
                setPrimitiveKind(e.target.value as RansacPrimitiveKind)
              }
              className="h-7 text-[11px]"
            >
              {RANSAC_PRIMITIVE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Noise (mm)</span>
              <Input
                type="number"
                min="0.005"
                max="0.5"
                step="0.01"
                value={noiseMM}
                onChange={(e) =>
                  setNoiseMM(Math.max(0.005, Number(e.target.value) || 0.04))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Outliers (%)</span>
              <Input
                type="number"
                min="0"
                max="40"
                step="4"
                value={outlierPct}
                onChange={(e) =>
                  setOutlierPct(
                    Math.max(0, Math.min(40, Number(e.target.value) || 0)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Band (±mm)</span>
              <Input
                type="number"
                min="0.02"
                max="1.0"
                step="0.02"
                value={toleranceMM}
                onChange={(e) =>
                  setToleranceMM(Math.max(0.02, Number(e.target.value) || 0.12))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid ? (
            <>
              <MetricGrid>
                <MetricCard label="Fitted Geom" value={res.summaryMetric} />
                <MetricCard
                  label="Inlier RMS"
                  value={`${res.rmsErrorMM.toFixed(4)} mm`}
                />
                <MetricCard
                  label="In-Tolerance"
                  value={`${res.inTolerancePct.toFixed(1)}%`}
                />
                <MetricCard
                  label="RANSAC Inliers"
                  value={
                    res.cylinder
                      ? `${(res.cylinder.inlierRatio * 100).toFixed(0)}%`
                      : `${RANSAC_FIT_DEFAULTS.sampleCount} pts`
                  }
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Signed point-cloud primitive deviation heatmap"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Point-cloud primitive fit failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
