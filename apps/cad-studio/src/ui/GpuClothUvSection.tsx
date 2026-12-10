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
  CLOTH_UV_PRESETS,
  evaluateGpuClothUv,
  GPU_CLOTH_UV_DEFAULTS,
  type ClothUvPresetId,
} from './gpuClothUvPanelModel';

export function GpuClothUvSection() {
  const [presetId, setPresetId] = useState<ClothUvPresetId>(
    GPU_CLOTH_UV_DEFAULTS.presetId,
  );
  const [stepIndex, setStepIndex] = useState(GPU_CLOTH_UV_DEFAULTS.stepIndex);
  const [waveAmp, setWaveAmp] = useState(GPU_CLOTH_UV_DEFAULTS.waveAmplitude);
  const [sagDepth, setSagDepth] = useState(GPU_CLOTH_UV_DEFAULTS.sagDepth);

  const res = useMemo(
    () =>
      evaluateGpuClothUv({
        presetId,
        stepIndex,
        waveAmplitude: waveAmp,
        sagDepth,
      }),
    [presetId, stepIndex, waveAmp, sagDepth],
  );

  const svgUri = useMemo(
    () =>
      res.clothSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.clothSvg)}`
        : '',
    [res.clothSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-gpu-cloth-uv-section="true">
      <InspectorSection
        title="GPU Cloth Layer &amp; Engine UV Compiler"
        meta={
          <Badge
            variant={res.valid ? 'secondary' : 'destructive'}
            className="font-mono text-[10px]"
          >
            {res.valid ? 'ADMITTED · UV OK' : 'REJECTED'}
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Engine UV Material Preset</span>
            <NativeSelect
              aria-label="Engine UV Material Preset"
              value={presetId}
              onChange={(e) => setPresetId(e.target.value as ClothUvPresetId)}
              className="h-7 text-[11px]"
            >
              {CLOTH_UV_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Step (0–240)</span>
              <Input
                type="number"
                min="0"
                max="240"
                step="4"
                value={stepIndex}
                onChange={(e) =>
                  setStepIndex(
                    Math.max(0, Math.min(240, Number(e.target.value) || 0)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Wave Amp</span>
              <Input
                type="number"
                min="0"
                max="0.5"
                step="0.04"
                value={waveAmp}
                onChange={(e) =>
                  setWaveAmp(
                    Math.max(0, Math.min(0.5, Number(e.target.value) || 0)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Sag Depth</span>
              <Input
                type="number"
                min="0"
                max="0.6"
                step="0.05"
                value={sagDepth}
                onChange={(e) =>
                  setSagDepth(
                    Math.max(0, Math.min(0.6, Number(e.target.value) || 0)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Cloth Mesh"
                  value={`${res.vertexCount}v · ${res.triangleCount}t`}
                />
                <MetricCard
                  label="Mean Normal Ny"
                  value={res.normalMeanY.toFixed(3)}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="GPU 17x17 draped cloth simulation mesh wireframe"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}

              {res.uvExpr && (
                <pre className="m-0 max-h-16 overflow-y-auto whitespace-pre-wrap break-all rounded border border-border/60 bg-[#0f172a] p-1.5 font-mono text-[9px] text-slate-300">
                  {res.uvExpr}
                </pre>
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'GPU cloth/UV admission failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
