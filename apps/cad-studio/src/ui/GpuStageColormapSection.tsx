import { useMemo, useState } from 'react';
import type {
  EngineeringMaterialId,
  ScalarColormapId,
  StudioLightingPresetId,
} from '@barocss/gpu/api';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateGpuStageColormapPanel,
  GPU_STAGE_COLORMAP_DEFAULTS,
  GPU_STAGE_COLORMAP_OPTIONS,
  GPU_STAGE_LIGHTING_OPTIONS,
  GPU_STAGE_MATERIAL_OPTIONS,
} from './gpuStageColormapPanelModel';

export function GpuStageColormapSection() {
  const [materialId, setMaterialId] = useState<EngineeringMaterialId>(
    GPU_STAGE_COLORMAP_DEFAULTS.materialId,
  );
  const [lightingId, setLightingId] = useState<StudioLightingPresetId>(
    GPU_STAGE_COLORMAP_DEFAULTS.lightingId,
  );
  const [colormapId, setColormapId] = useState<ScalarColormapId>(
    GPU_STAGE_COLORMAP_DEFAULTS.colormapId,
  );
  const [instanceCount, setInstanceCount] = useState<number>(
    GPU_STAGE_COLORMAP_DEFAULTS.instanceCount,
  );
  const [sectionOffsetMM, setSectionOffsetMM] = useState<number>(
    GPU_STAGE_COLORMAP_DEFAULTS.sectionOffsetMM,
  );

  const res = useMemo(
    () =>
      evaluateGpuStageColormapPanel({
        materialId,
        lightingId,
        colormapId,
        instanceCount,
        sectionOffsetMM,
      }),
    [materialId, lightingId, colormapId, instanceCount, sectionOffsetMM],
  );

  const svgUri = useMemo(
    () =>
      res.previewSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.previewSvg)}`
        : '',
    [res.previewSvg],
  );

  return (
    <div className="flex flex-col gap-2" data-gpu-stage-colormap-section="true">
      <InspectorSection
        title="GPU Stage PBR &amp; Scalar Colormap"
        meta={
          res.stats ? (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.stats.totalInstances} INST · {res.lightCount} LTS
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              PBR Material
              <NativeSelect
                aria-label="GPU Engineering Material"
                value={materialId}
                onChange={(e) =>
                  setMaterialId(e.target.value as EngineeringMaterialId)
                }
                className="h-6 w-full text-[11px]"
              >
                {GPU_STAGE_MATERIAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Lighting Rig
              <NativeSelect
                aria-label="GPU Studio Lighting Preset"
                value={lightingId}
                onChange={(e) =>
                  setLightingId(e.target.value as StudioLightingPresetId)
                }
                className="h-6 w-full text-[11px]"
              >
                {GPU_STAGE_LIGHTING_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Colormap
              <NativeSelect
                aria-label="GPU Scalar Colormap"
                value={colormapId}
                onChange={(e) =>
                  setColormapId(e.target.value as ScalarColormapId)
                }
                className="h-6 w-full text-[11px]"
              >
                {GPU_STAGE_COLORMAP_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Instances
              <Input
                type="number"
                min="1"
                max="4096"
                step="16"
                value={instanceCount}
                onChange={(e) => setInstanceCount(Number(e.target.value) || 1)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Clip Z (mm)
              <Input
                type="number"
                min="-50"
                max="50"
                step="5"
                value={sectionOffsetMM}
                onChange={(e) => setSectionOffsetMM(Number(e.target.value) || 0)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.stats && svgUri ? (
            <>
              <div className="overflow-hidden rounded border border-border/60 bg-slate-950">
                <img
                  src={svgUri}
                  alt="GPU EngineeringStage PBR material swatch and scalar colormap ramp"
                  className="block h-auto w-full"
                />
              </div>
              <MetricGrid>
                <MetricCard
                  label="Metallic"
                  value={`${res.metallic.toFixed(2)}`}
                />
                <MetricCard
                  label="Roughness"
                  value={`${res.roughness.toFixed(2)}`}
                />
                <MetricCard
                  label="Total Tris"
                  value={`${res.stats.totalTriangles}`}
                />
                <MetricCard
                  label="Section Cap"
                  value={res.stats.sectionActive ? 'ACTIVE' : 'OFF'}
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
