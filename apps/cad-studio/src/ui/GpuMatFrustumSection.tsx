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
  evaluateFrustumCulling,
  evaluateMaterialDsl,
  FRUSTUM_CULL_DEFAULTS,
  MATERIAL_DSL_PRESETS,
  type GpuMatFrustumMode,
  type MaterialDslPresetId,
} from './gpuMatFrustumPanelModel';
import { GpuCurveUv01Section } from './GpuCurveUv01Section';
import { GpuStageColormapSection } from './GpuStageColormapSection';

export function GpuMatFrustumSection() {
  const [mode, setMode] = useState<GpuMatFrustumMode>('material-dsl');

  // Material DSL state
  const [presetId, setPresetId] =
    useState<MaterialDslPresetId>('cobalt-anodized');
  const [source, setSource] = useState(MATERIAL_DSL_PRESETS[0].source);

  // Frustum cull state
  const [gridSpan, setGridSpan] = useState(FRUSTUM_CULL_DEFAULTS.gridSpan);
  const [fovDeg, setFovDeg] = useState(FRUSTUM_CULL_DEFAULTS.fovDeg);
  const [cameraDist, setCameraDist] = useState(
    FRUSTUM_CULL_DEFAULTS.cameraDist,
  );
  const [yawDeg, setYawDeg] = useState(FRUSTUM_CULL_DEFAULTS.yawDeg);

  const selectPreset = (id: MaterialDslPresetId) => {
    setPresetId(id);
    const p = MATERIAL_DSL_PRESETS.find((x) => x.id === id);
    if (p) setSource(p.source);
  };

  const matRes = useMemo(
    () => (mode === 'material-dsl' ? evaluateMaterialDsl(source) : null),
    [mode, source],
  );

  const frustumRes = useMemo(
    () =>
      mode === 'frustum-cull'
        ? evaluateFrustumCulling({
            gridSpan,
            fovDeg,
            cameraDist,
            yawDeg,
          })
        : null,
    [mode, gridSpan, fovDeg, cameraDist, yawDeg],
  );

  const frustumUri = useMemo(
    () =>
      frustumRes?.frustumSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(frustumRes.frustumSvg)}`
        : '',
    [frustumRes?.frustumSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-gpu-mat-frustum-section="true">
      <div className="grid grid-cols-4 gap-1">
        <Button
          type="button"
          size="xs"
          variant={mode === 'material-dsl' ? 'secondary' : 'outline'}
          onClick={() => setMode('material-dsl')}
          data-cad-tab="gpu-sub-mat-dsl"
        >
          DSL
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'frustum-cull' ? 'secondary' : 'outline'}
          onClick={() => setMode('frustum-cull')}
          data-cad-tab="gpu-sub-frustum"
        >
          Frust
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'curve-uv01' ? 'secondary' : 'outline'}
          onClick={() => setMode('curve-uv01')}
          data-cad-tab="gpu-sub-curve-uv01"
        >
          Curve
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'stage-map' ? 'secondary' : 'outline'}
          onClick={() => setMode('stage-map')}
          data-cad-tab="gpu-sub-stage-map"
        >
          Stage
        </Button>
      </div>

      {mode === 'curve-uv01' ? (
        <GpuCurveUv01Section />
      ) : mode === 'stage-map' ? (
        <GpuStageColormapSection />
      ) : mode === 'material-dsl' ? (
        <InspectorSection
          title="GPU Material DSL → WGSL Compiler"
          meta={
            matRes && (
              <Badge
                variant={matRes.ok ? 'secondary' : 'destructive'}
                className="font-mono text-[10px]"
              >
                {matRes.ok ? 'COMPILED' : 'ERROR'}
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Shader DSL Preset</span>
              <NativeSelect
                aria-label="Material DSL Preset"
                value={presetId}
                onChange={(e) =>
                  selectPreset(e.target.value as MaterialDslPresetId)
                }
                className="h-7 text-[11px]"
              >
                {MATERIAL_DSL_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <pre className="m-0 max-h-28 overflow-auto rounded border border-border/60 bg-[#0f172a] p-1.5 font-mono text-[9.5px] leading-snug text-[#e2e8f0]">
              {source}
            </pre>

            {matRes?.ok ? (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Shader ID"
                    value={`#${matRes.shaderId}`}
                  />
                  <MetricCard
                    label="Uniforms"
                    value={`${matRes.uniformCount} float`}
                  />
                </MetricGrid>
                <div className="flex flex-col gap-0.5">
                  <span className="text-[10px] font-semibold text-muted-foreground">
                    LOWERED WGSL FRAGMENT EXPRESSION
                  </span>
                  <pre className="m-0 max-h-24 overflow-auto rounded border border-border/60 bg-[#0f172a] p-1.5 font-mono text-[9.5px] leading-snug text-[#38bdf8]">
                    {matRes.wgslExpression}
                  </pre>
                </div>
              </>
            ) : (
              <div className="rounded border border-destructive/40 bg-destructive/10 p-1.5 font-mono text-[10px] text-destructive">
                {matRes?.diagnostics[0]
                  ? `[${matRes.diagnostics[0].code}] ${matRes.diagnostics[0].message}`
                  : 'Material compilation failed.'}
              </div>
            )}
          </div>
        </InspectorSection>
      ) : (
        <InspectorSection
          title="Engine Scene 6-Plane Frustum Culling"
          meta={
            frustumRes?.valid && (
              <Badge variant="secondary" className="font-mono text-[10px]">
                −{frustumRes.cullSavingsPct.toFixed(0)}% CULL
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Grid N×N</span>
                <Input
                  type="number"
                  min="3"
                  max="7"
                  step="1"
                  value={gridSpan}
                  onChange={(e) =>
                    setGridSpan(
                      Math.max(3, Math.min(7, Number(e.target.value) || 5)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>FOV (°)</span>
                <Input
                  type="number"
                  min="20"
                  max="95"
                  step="5"
                  value={fovDeg}
                  onChange={(e) =>
                    setFovDeg(
                      Math.max(20, Math.min(95, Number(e.target.value) || 45)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Cam Dist</span>
                <Input
                  type="number"
                  min="4"
                  max="28"
                  step="2"
                  value={cameraDist}
                  onChange={(e) =>
                    setCameraDist(
                      Math.max(4, Math.min(28, Number(e.target.value) || 10)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Orbit Yaw°</span>
                <Input
                  type="number"
                  min="-180"
                  max="180"
                  step="15"
                  value={yawDeg}
                  onChange={(e) => setYawDeg(Number(e.target.value) || 0)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {frustumRes?.valid ? (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Inside"
                    value={`${frustumRes.insideCount}`}
                  />
                  <MetricCard
                    label="Intersecting"
                    value={`${frustumRes.intersectingCount}`}
                  />
                  <MetricCard
                    label="Culled Out"
                    value={`${frustumRes.outsideCount}`}
                  />
                  <MetricCard
                    label="Cull Ratio"
                    value={`${frustumRes.cullSavingsPct.toFixed(1)}%`}
                  />
                </MetricGrid>

                {frustumUri && (
                  <img
                    src={frustumUri}
                    alt="6-plane camera frustum culling XZ classification map"
                    className="w-full rounded border border-border/60 bg-[#0f172a]"
                  />
                )}
              </>
            ) : (
              <p className="m-0 text-[11px] text-destructive">
                {frustumRes?.error ?? 'Frustum culling failed.'}
              </p>
            )}
          </div>
        </InspectorSection>
      )}
    </div>
  );
}
