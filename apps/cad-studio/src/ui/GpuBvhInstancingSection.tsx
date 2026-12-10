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
  GPU_BVH_GRID_OPTIONS,
  GPU_BVH_INSTANCING_DEFAULTS,
  runGpuBvhAndInstancingBenchmark,
} from './gpuBvhInstancingPanelModel';

export function GpuBvhInstancingSection() {
  const [gridSize, setGridSize] = useState<number>(
    GPU_BVH_INSTANCING_DEFAULTS.gridSize,
  );
  const [geometryVariants, setGeometryVariants] = useState<number>(
    GPU_BVH_INSTANCING_DEFAULTS.geometryVariants,
  );
  const [materialVariants, setMaterialVariants] = useState<number>(
    GPU_BVH_INSTANCING_DEFAULTS.materialVariants,
  );
  const [rayCount, setRayCount] = useState<number>(
    GPU_BVH_INSTANCING_DEFAULTS.rayCount,
  );

  const res = useMemo(
    () =>
      runGpuBvhAndInstancingBenchmark({
        gridSize,
        geometryVariants,
        materialVariants,
        rayCount,
        maxLeafSize: GPU_BVH_INSTANCING_DEFAULTS.maxLeafSize,
      }),
    [gridSize, geometryVariants, materialVariants, rayCount],
  );

  const maxMs = Math.max(0.05, res.bvhRayMs, res.linearRayMs);
  const bvhBarW = Math.max(6, (res.bvhRayMs / maxMs) * 108);
  const linBarW = Math.max(6, (res.linearRayMs / maxMs) * 108);
  const instBarW = Math.max(
    6,
    (res.batchCount / Math.max(1, res.instanceCount)) * 108,
  );

  return (
    <div
      className="flex flex-col gap-2.5"
      data-gpu-bvh-instancing-section="true"
    >
      <InspectorSection
        title="Scene BVH Raycast &amp; Instancing"
        meta={
          <Badge
            variant={
              res.parityMatches === res.rayCount ? 'secondary' : 'destructive'
            }
            className="font-mono text-[10px]"
          >
            {res.parityMatches}/{res.rayCount} PARITY
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Assembly Grid Size</span>
            <NativeSelect
              aria-label="Scene BVH Assembly Grid Size"
              value={String(gridSize)}
              onChange={(e) => setGridSize(Number(e.target.value) || 10)}
              className="h-7 text-[11px]"
              data-cad-field="gpu-bvh-grid"
            >
              {GPU_BVH_GRID_OPTIONS.map((o) => (
                <option key={o.value} value={String(o.value)}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Geoms</span>
              <Input
                type="number"
                min="1"
                max="12"
                step="1"
                value={geometryVariants}
                onChange={(e) =>
                  setGeometryVariants(
                    Math.max(1, Math.min(12, Number(e.target.value) || 4)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Mats</span>
              <Input
                type="number"
                min="1"
                max="8"
                step="1"
                value={materialVariants}
                onChange={(e) =>
                  setMaterialVariants(
                    Math.max(1, Math.min(8, Number(e.target.value) || 3)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Pick Rays</span>
              <Input
                type="number"
                min="16"
                max="200"
                step="16"
                value={rayCount}
                onChange={(e) =>
                  setRayCount(
                    Math.max(16, Math.min(200, Number(e.target.value) || 48)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
              <span>BVH vs Linear &amp; Batches</span>
              <span className="font-mono text-foreground">
                {res.speedupFactor.toFixed(1)}× faster
              </span>
            </div>
            <svg
              viewBox="0 0 220 62"
              className="h-[62px] w-full rounded bg-[#0f172a]"
              role="img"
              aria-label="BVH raycast versus linear scan timing and instanced draw batch reduction"
            >
              <text x={5} y={14} fill="#94a3b8" fontSize={8} fontFamily="ui-monospace, monospace">
                LINEAR
              </text>
              <rect x={54} y={5} width={linBarW} height={11} rx={2} fill="#64748b" />
              <text x={215} y={14} textAnchor="end" fill="#e2e8f0" fontSize={8} fontFamily="ui-monospace, monospace">
                {res.linearRayMs.toFixed(2)} ms
              </text>

              <text x={5} y={33} fill="#94a3b8" fontSize={8} fontFamily="ui-monospace, monospace">
                BVH
              </text>
              <rect x={54} y={24} width={bvhBarW} height={11} rx={2} fill="var(--accent)" />
              <text x={215} y={33} textAnchor="end" fill="#e2e8f0" fontSize={8} fontFamily="ui-monospace, monospace">
                {res.bvhRayMs.toFixed(2)} ms
              </text>

              <text x={5} y={52} fill="#94a3b8" fontSize={8} fontFamily="ui-monospace, monospace">
                DRAWS
              </text>
              <rect x={54} y={43} width={instBarW} height={11} rx={2} fill="#10b981" />
              <text x={215} y={52} textAnchor="end" fill="#e2e8f0" fontSize={8} fontFamily="ui-monospace, monospace">
                {res.batchCount}/{res.instanceCount}
              </text>
            </svg>
          </div>

          <MetricGrid>
            <MetricCard
              label="Draw Savings"
              value={`−${res.drawCallReductionPct.toFixed(1)}%`}
            />
            <MetricCard
              label="BVH Nodes"
              value={`${res.bvhNodeCount} (d=${res.bvhMaxDepth})`}
            />
            <MetricCard
              label="Avg Visits/Ray"
              value={`${res.avgNodeVisitsPerRay.toFixed(1)} nodes`}
            />
            <MetricCard
              label="Avg Tris/Ray"
              value={`${res.avgTriTestsPerRay.toFixed(1)} tris`}
            />
          </MetricGrid>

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
    </div>
  );
}
