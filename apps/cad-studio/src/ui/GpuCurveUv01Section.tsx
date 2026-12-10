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
  CURVE_ARC_PRESETS,
  evaluateGpuCurveUv01,
  GPU_CURVE_UV01_DEFAULTS,
  NATIVE_UV01_PRESETS,
  type CurveArcPresetId,
} from './gpuCurveUv01PanelModel';

export function GpuCurveUv01Section() {
  const [arcPresetId, setArcPresetId] = useState<CurveArcPresetId>(
    GPU_CURVE_UV01_DEFAULTS.arcPresetId,
  );
  const [sampleCount, setSampleCount] = useState(
    GPU_CURVE_UV01_DEFAULTS.sampleCount,
  );
  const [uv01PresetId, setUv01PresetId] = useState(
    GPU_CURVE_UV01_DEFAULTS.uv01PresetId,
  );

  const res = useMemo(
    () =>
      evaluateGpuCurveUv01({
        arcPresetId,
        sampleCount,
        uv01PresetId,
      }),
    [arcPresetId, sampleCount, uv01PresetId],
  );

  const svgUri = useMemo(
    () =>
      res.curveSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.curveSvg)}`
        : '',
    [res.curveSvg],
  );

  return (
    <InspectorSection
      title="Uniform Curve Preview &amp; Native UV01"
      meta={
        <Badge
          variant={res.valid ? 'secondary' : 'destructive'}
          className="font-mono text-[10px]"
        >
          {res.valid ? `${res.sampleCount} PTS · UV01 OK` : 'ERROR'}
        </Badge>
      }
    >
      <div className="flex flex-col gap-1.5" data-gpu-curve-uv01-section="true">
        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>NURBS Curve</span>
            <NativeSelect
              aria-label="NURBS Curve Preset"
              value={arcPresetId}
              onChange={(e) =>
                setArcPresetId(e.target.value as CurveArcPresetId)
              }
              className="h-7 text-[11px]"
            >
              {CURVE_ARC_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>UV01 Shader</span>
            <NativeSelect
              aria-label="Native UV01 Shader"
              value={uv01PresetId}
              onChange={(e) =>
                setUv01PresetId(
                  e.target.value as typeof GPU_CURVE_UV01_DEFAULTS.uv01PresetId,
                )
              }
              className="h-7 text-[11px]"
            >
              {NATIVE_UV01_PRESETS.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.label}
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>

        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Uniform Sample Count (4–129)</span>
          <Input
            type="number"
            min="4"
            max="129"
            step="4"
            value={sampleCount}
            onChange={(e) =>
              setSampleCount(
                Math.max(4, Math.min(129, Number(e.target.value) || 33)),
              )
            }
            className="h-6 px-1.5 font-mono text-[11px]"
          />
        </label>

        {res.valid ? (
          <>
            <MetricGrid>
              <MetricCard
                label="Chord Length"
                value={`${res.curveLengthMM.toFixed(1)} mm`}
              />
              <MetricCard
                label="Samples"
                value={`${res.sampleCount} uniform`}
              />
            </MetricGrid>

            {svgUri && (
              <img
                src={svgUri}
                alt="GPU uniform NURBS curve preview and native UV01 material profile"
                className="w-full rounded border border-border/60 bg-[#0f172a]"
              />
            )}
          </>
        ) : (
          <p className="m-0 text-[11px] text-destructive">
            {res.error ?? 'Uniform curve preview failed.'}
          </p>
        )}
      </div>
    </InspectorSection>
  );
}
