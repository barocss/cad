import { useMemo, useState } from 'react';
import type { FeaMaterialId } from '@barocss/cad-cae/fea';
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
  LIVE_FEA_MATERIALS,
  LIVE_FEA_SOURCES,
  LIVE_HEX_FEA_DEFAULTS,
  evaluateLiveHexFea,
  type LiveFeaSourceId,
} from './liveHexFeaPanelModel';

export interface LiveHexFeaSectionProps {
  readonly doc: StudioDoc;
}

export function LiveHexFeaSection({ doc }: LiveHexFeaSectionProps) {
  const [sourceId, setSourceId] = useState<LiveFeaSourceId>(
    LIVE_HEX_FEA_DEFAULTS.sourceId,
  );
  const [material, setMaterial] = useState<FeaMaterialId>(
    LIVE_HEX_FEA_DEFAULTS.material,
  );
  const [loadZNewtons, setLoadZNewtons] = useState<number>(
    LIVE_HEX_FEA_DEFAULTS.loadZNewtons,
  );
  const [view, setView] = useState<'iso' | 'xz'>(LIVE_HEX_FEA_DEFAULTS.view);

  const selectSource = (nextId: LiveFeaSourceId) => {
    const meta = LIVE_FEA_SOURCES.find((s) => s.id === nextId);
    setSourceId(nextId);
    if (meta) setLoadZNewtons(meta.defaultLoadN);
  };

  const res = useMemo(
    () =>
      evaluateLiveHexFea(doc, {
        sourceId,
        material,
        loadZNewtons,
        voxelResolution: LIVE_HEX_FEA_DEFAULTS.voxelResolution,
        view,
      }),
    [doc, sourceId, material, loadZNewtons, view],
  );

  const svgUri = useMemo(
    () =>
      res.heatmapSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.heatmapSvg)}`
        : '',
    [res.heatmapSvg],
  );

  const sol = res.result;

  return (
    <div className="flex flex-col gap-2.5" data-live-hex-fea-section="true">
      <InspectorSection
        title="Live Hex8 Structural FEA Solver"
        meta={
          sol && (
            <Badge
              variant={sol.minSafetyFactor >= 1.5 ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              SF {sol.minSafetyFactor.toFixed(2)}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Mesh Source (Clamped −X / Tip +X)</span>
            <NativeSelect
              aria-label="Live Hex FEA Source"
              value={sourceId}
              onChange={(e) => selectSource(e.target.value as LiveFeaSourceId)}
              className="h-7 text-[11px]"
              data-cad-field="live-fea-source"
            >
              {LIVE_FEA_SOURCES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Alloy / Polymer</span>
              <NativeSelect
                aria-label="Live Hex FEA Material"
                value={material}
                onChange={(e) => setMaterial(e.target.value as FeaMaterialId)}
                className="h-7 text-[10.5px]"
                data-cad-field="live-fea-material"
              >
                {LIVE_FEA_MATERIALS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Tip Load −Fz (N)</span>
              <Input
                type="number"
                min="10"
                max="50000"
                step="100"
                value={loadZNewtons}
                onChange={(e) =>
                  setLoadZNewtons(
                    Math.max(10, Math.min(50_000, Number(e.target.value) || 500)),
                  )
                }
                className="h-7 px-1.5 font-mono text-[11px]"
                data-cad-field="live-fea-load"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={view === 'iso' ? 'secondary' : 'outline'}
              onClick={() => setView('iso')}
            >
              Isometric View
            </Button>
            <Button
              type="button"
              size="xs"
              variant={view === 'xz' ? 'secondary' : 'outline'}
              onClick={() => setView('xz')}
            >
              Side X-Z View
            </Button>
          </div>

          {svgUri && (
            <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#0f172a]">
              <img
                src={svgUri}
                alt="Live Hex8 Von Mises stress heatmap"
                className="block h-auto w-full"
              />
            </div>
          )}

          <MetricGrid>
            <MetricCard
              label="Max Von Mises"
              value={sol ? `${sol.maxVonMisesMPa.toFixed(1)} MPa` : '—'}
            />
            <MetricCard
              label="Max Deflect"
              value={sol ? `${sol.maxDisplacementMM.toFixed(3)} mm` : '—'}
            />
            <MetricCard
              label="Hex8 Mesh"
              value={`${res.elementCount} el · ${res.nodeCount} nd`}
            />
            <MetricCard
              label="PCG Solver"
              value={
                sol
                  ? `${sol.converged ? 'OK' : 'WARN'} · ${sol.iterations} it`
                  : '—'
              }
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
