import { useMemo, useState } from 'react';
import type { AnalyticBooleanOperation } from '@barocss/cad';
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
  FACET_CSG_DEFAULTS,
  FACET_CSG_OP_OPTIONS,
  FACET_CSG_PRESETS,
  buildFacetCsgStudioDoc,
  evaluateFacetCsg,
  getFacetCsgPreset,
  type FacetCsgPresetId,
} from './facetCsgClearancePanelModel';

export interface FacetCsgClearanceSectionProps {
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function FacetCsgClearanceSection({
  onCommit,
}: FacetCsgClearanceSectionProps) {
  const [presetId, setPresetId] = useState<FacetCsgPresetId>(
    FACET_CSG_DEFAULTS.presetId,
  );
  const [op, setOp] = useState<AnalyticBooleanOperation>(
    FACET_CSG_DEFAULTS.op,
  );
  const [toolOffsetXMM, setToolOffsetXMM] = useState<number>(
    FACET_CSG_DEFAULTS.toolOffsetXMM,
  );
  const [toolRadiusMM, setToolRadiusMM] = useState<number>(
    FACET_CSG_DEFAULTS.toolRadiusMM,
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const selectPreset = (nextId: FacetCsgPresetId) => {
    const meta = getFacetCsgPreset(nextId);
    setPresetId(nextId);
    setOp(meta.defaultOp);
    setToolOffsetXMM(meta.defaultToolOffsetXMM);
    setToolRadiusMM(meta.defaultToolRadiusMM);
    setStatusMsg(null);
  };

  const res = useMemo(
    () =>
      evaluateFacetCsg({
        presetId,
        op,
        toolOffsetXMM,
        toolRadiusMM,
      }),
    [presetId, op, toolOffsetXMM, toolRadiusMM],
  );

  // Map XY world coordinates [-12..78, -6..36] into SVG [0..220, 0..92]
  const mapX = (x: number) => 26 + ((x + 12) / 90) * 180;
  const mapY = (y: number) => 82 - ((y + 6) / 42) * 72;
  const scale = 180 / 90;

  const bx0 = mapX(res.meshBoundsX[0]);
  const bx1 = mapX(res.meshBoundsX[1]);
  const by0 = mapY(res.meshBoundsY[1]);
  const by1 = mapY(res.meshBoundsY[0]);
  const cx = mapX(res.toolCenterXY[0]);
  const cy = mapY(res.toolCenterXY[1]);
  const cr = res.toolRadiusMM * scale;
  const ptA = res.clearance.pointA;
  const ptB = res.clearance.pointB;

  const handleLoad3d = () => {
    try {
      const nextDoc = buildFacetCsgStudioDoc(res);
      onCommit(nextDoc, true);
      setStatusMsg(
        `Built convergent solid (${res.facetFaces} facet + ${res.exactAnalyticFaces} exact analytic faces).`,
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="flex flex-col gap-2.5"
      data-facet-csg-clearance-section="true"
    >
      <InspectorSection
        title="Convergent Facet CSG &amp; Clearance"
        meta={
          <Badge
            variant={res.overlapping ? 'secondary' : 'outline'}
            className="font-mono text-[10px]"
          >
            {res.overlapping
              ? `${res.exactAnalyticFaces} EXACT`
              : `GAP ${res.clearance.distance.toFixed(1)} mm`}
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Mesh × Analytic Scenario</span>
            <NativeSelect
              aria-label="Facet CSG Scenario"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as FacetCsgPresetId)}
              className="h-7 text-[11px]"
              data-cad-field="facet-csg-preset"
            >
              {FACET_CSG_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Boolean Operation</span>
            <NativeSelect
              aria-label="Facet Boolean Operation"
              value={op}
              onChange={(e) => setOp(e.target.value as AnalyticBooleanOperation)}
              className="h-7 text-[11px]"
              data-cad-field="facet-csg-op"
            >
              {FACET_CSG_OP_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Tool X Pos (mm)</span>
              <Input
                type="number"
                min="-10"
                max="72"
                step="2"
                value={toolOffsetXMM}
                onChange={(e) =>
                  setToolOffsetXMM(
                    Math.max(-10, Math.min(72, Number(e.target.value) || 0)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Tool Radius (mm)</span>
              <Input
                type="number"
                min="3"
                max="14"
                step="1"
                value={toolRadiusMM}
                onChange={(e) =>
                  setToolRadiusMM(
                    Math.max(3, Math.min(14, Number(e.target.value) || 8)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
              <span>XY Mesh × Analytic Plan</span>
              <span className="font-mono text-foreground">
                {res.overlapping
                  ? 'CONTACT / CSG'
                  : `d=${res.clearance.distance.toFixed(2)} mm`}
              </span>
            </div>
            <svg
              viewBox="0 0 220 92"
              className="h-[92px] w-full rounded bg-[#0f172a]"
              role="img"
              aria-label="XY schematic of facet mesh body and analytic cylinder tool with BVH clearance line"
            >
              <rect
                x={bx0}
                y={by0}
                width={bx1 - bx0}
                height={by1 - by0}
                fill="#334155"
                fillOpacity={0.55}
                stroke="#94a3b8"
                strokeWidth={1.2}
              />
              <circle
                cx={cx}
                cy={cy}
                r={cr}
                fill="var(--accent)"
                fillOpacity={0.28}
                stroke="var(--accent)"
                strokeWidth={1.4}
              />
              {!res.overlapping && ptA && ptB && (
                <>
                  <line
                    x1={mapX(ptA[0])}
                    y1={mapY(ptA[1])}
                    x2={mapX(ptB[0])}
                    y2={mapY(ptB[1])}
                    stroke="#38bdf8"
                    strokeWidth={1.5}
                    strokeDasharray="3 2"
                  />
                  <circle cx={mapX(ptA[0])} cy={mapY(ptA[1])} r={2.5} fill="#38bdf8" />
                  <circle cx={mapX(ptB[0])} cy={mapY(ptB[1])} r={2.5} fill="#38bdf8" />
                </>
              )}
              <text x={8} y={13} fill="#94a3b8" fontSize={7.5} fontFamily="ui-monospace, monospace">
                MESH A (FACET)
              </text>
              <text x={212} y={13} textAnchor="end" fill="#60a5fa" fontSize={7.5} fontFamily="ui-monospace, monospace">
                TOOL B (EXACT)
              </text>
            </svg>
          </div>

          <MetricGrid>
            <MetricCard
              label="BVH Clearance"
              value={`${res.clearance.distance.toFixed(2)} mm`}
            />
            <MetricCard
              label="Facet / Exact"
              value={`${res.facetFaces}f · ${res.exactAnalyticFaces}ex`}
            />
            <MetricCard
              label="Hausdorff"
              value={`${res.hausdorffMM.toFixed(2)} mm`}
            />
            <MetricCard
              label="RMS Dev."
              value={`${res.rmsMM.toFixed(2)} mm`}
            />
          </MetricGrid>

          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!res.valid || !res.resultBrep}
            onClick={handleLoad3d}
            className="w-full"
            data-cad-action="build-facet-csg-3d"
          >
            {res.overlapping
              ? 'Load Convergent Facet CSG in 3D'
              : 'Move Tool X Into Mesh to Run CSG'}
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
