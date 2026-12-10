import { useMemo, useState } from 'react';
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
  VOXEL_MODE_OPTIONS,
  VOXEL_PRESETS,
  VOXEL_SDF_DEFAULTS,
  buildVoxelSdfStudioDoc,
  evaluateVoxelSdf,
  getVoxelPreset,
  type VoxelFieldMode,
  type VoxelPresetId,
} from './voxelSdfPanelModel';

export interface VoxelSdfSectionProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function VoxelSdfSection({ doc, onCommit }: VoxelSdfSectionProps) {
  const [presetId, setPresetId] = useState<VoxelPresetId>(
    VOXEL_SDF_DEFAULTS.presetId,
  );
  const [mode, setMode] = useState<VoxelFieldMode>(VOXEL_SDF_DEFAULTS.mode);
  const [pitchMM, setPitchMM] = useState<number>(VOXEL_SDF_DEFAULTS.pitchMM);
  const [wallThickMM, setWallThickMM] = useState<number>(
    VOXEL_SDF_DEFAULTS.wallThickMM,
  );
  const [sliceRatio, setSliceRatio] = useState<number>(
    VOXEL_SDF_DEFAULTS.sliceRatio,
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const selectPreset = (nextId: VoxelPresetId) => {
    const meta = getVoxelPreset(nextId);
    setPresetId(nextId);
    setMode(meta.defaultMode);
    setPitchMM(meta.defaultPitchMM);
    setWallThickMM(meta.defaultWallMM);
    setStatusMsg(null);
  };

  const res = useMemo(
    () =>
      evaluateVoxelSdf(doc, {
        presetId,
        mode,
        pitchMM,
        wallThickMM,
        sliceRatio,
      }),
    [doc, presetId, mode, pitchMM, wallThickMM, sliceRatio],
  );

  const [nx, ny, nz] = res.gridDims;
  const cellW = nx > 0 ? 120 / nx : 6;
  const cellH = ny > 0 ? 96 / ny : 6;
  const ox = 50;
  const oy = 4;

  const handleBuild3d = () => {
    try {
      const nextDoc = buildVoxelSdfStudioDoc(res);
      onCommit(nextDoc, true);
      setStatusMsg(
        `Built Marching-Tetrahedra mesh (${res.outputTris.toLocaleString()} tris · ${nx}×${ny}×${nz} grid).`,
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-2.5" data-voxel-sdf-section="true">
      <InspectorSection
        title="3D Voxel SDF &amp; Marching Tetrahedra"
        meta={
          <Badge variant="secondary" className="font-mono text-[10px]">
            {nx}×{ny}×{nz}
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Volume Source Preset</span>
            <NativeSelect
              aria-label="Voxel SDF Source Preset"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as VoxelPresetId)}
              className="h-7 text-[11px]"
              data-cad-field="voxel-preset"
            >
              {VOXEL_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Implicit Field Mode</span>
            <NativeSelect
              aria-label="Voxel SDF Field Mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as VoxelFieldMode)}
              className="h-7 text-[11px]"
              data-cad-field="voxel-mode"
            >
              {VOXEL_MODE_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Pitch h (mm)</span>
              <Input
                type="number"
                min="1.5"
                max="8"
                step="0.5"
                value={pitchMM}
                onChange={(e) =>
                  setPitchMM(
                    Math.max(1.5, Math.min(8, Number(e.target.value) || 3)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Wall (mm)</span>
              <Input
                type="number"
                min="1.5"
                max="14"
                step="0.5"
                value={wallThickMM}
                onChange={(e) =>
                  setWallThickMM(
                    Math.max(1.5, Math.min(14, Number(e.target.value) || 5)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Z Slice (%)</span>
              <Input
                type="number"
                min="15"
                max="85"
                step="10"
                value={Math.round(sliceRatio * 100)}
                onChange={(e) =>
                  setSliceRatio(
                    Math.max(
                      0.15,
                      Math.min(0.85, (Number(e.target.value) || 50) / 100),
                    ),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
              <span>SDF Z-Slice (k={res.sliceIndexK})</span>
              <span className="font-mono text-foreground">
                Z={res.sliceZMM.toFixed(1)} mm
              </span>
            </div>
            <svg
              viewBox="0 0 220 104"
              className="h-[100px] w-full rounded bg-[#0f172a]"
              role="img"
              aria-label="2D Z-slice voxel signed-distance field map"
            >
              {res.sliceCells.map((cell) => {
                if (cell.state === 'outside') return null;
                const fill =
                  cell.state === 'wall' ? 'var(--accent)' : '#1e293b';
                const opacity =
                  cell.state === 'wall'
                    ? 0.55 + cell.depthNorm * 0.45
                    : 0.9;
                return (
                  <rect
                    key={`${cell.i}-${cell.j}`}
                    x={ox + cell.i * cellW}
                    y={oy + (ny - 1 - cell.j) * cellH}
                    width={Math.max(1, cellW - 0.5)}
                    height={Math.max(1, cellH - 0.5)}
                    fill={fill}
                    fillOpacity={opacity}
                    stroke={cell.state === 'cavity' ? '#38bdf8' : 'none'}
                    strokeWidth={cell.state === 'cavity' ? 0.35 : 0}
                  />
                );
              })}
              <text x={6} y={14} fill="#94a3b8" fontSize={7.5} fontFamily="ui-monospace, monospace">
                WALL
              </text>
              <rect x={30} y={8} width={7} height={7} rx={1} fill="var(--accent)" />
              <text x={6} y={26} fill="#94a3b8" fontSize={7.5} fontFamily="ui-monospace, monospace">
                VOID
              </text>
              <rect x={30} y={20} width={7} height={7} rx={1} fill="#1e293b" stroke="#38bdf8" strokeWidth={0.6} />
            </svg>
          </div>

          <MetricGrid>
            <MetricCard
              label="Solid / Void"
              value={`${res.solidVoxels} / ${res.cavityVoxels}`}
            />
            <MetricCard
              label="Max Depth"
              value={`${res.maxDepthMM.toFixed(1)} mm`}
            />
            <MetricCard
              label="Isosurface"
              value={`${res.outputTris.toLocaleString()} tris`}
            />
            <MetricCard
              label="Pitch (eff.)"
              value={`${res.effectivePitchMM.toFixed(2)} mm`}
            />
          </MetricGrid>

          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!res.valid || res.outputTris < 4}
            onClick={handleBuild3d}
            className="w-full"
            data-cad-action="build-voxel-sdf-3d"
          >
            Load Marching-Tetrahedra Mesh in 3D
          </Button>

          {statusMsg && (
            <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] px-2 py-1 text-[10.5px] text-foreground">
              {statusMsg}
            </div>
          )}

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
