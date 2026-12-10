import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateMoldCoreCavitySplit,
  MOLD_CORE_CAVITY_DEFAULTS,
  MOLD_SPLIT_AXIS_OPTIONS,
  type MoldPullAxisId,
} from './moldCoreCavityPanelModel';

export interface MoldCoreCavitySectionProps {
  readonly doc: StudioDoc;
}

export function MoldCoreCavitySection({ doc }: MoldCoreCavitySectionProps) {
  const [pullAxisId, setPullAxisId] = useState<MoldPullAxisId>(
    MOLD_CORE_CAVITY_DEFAULTS.pullAxisId,
  );
  const [shrinkPct, setShrinkPct] = useState(
    MOLD_CORE_CAVITY_DEFAULTS.shrinkagePct,
  );
  const [marginMM, setMarginMM] = useState(
    MOLD_CORE_CAVITY_DEFAULTS.steelMarginMM,
  );

  const res = useMemo(
    () =>
      evaluateMoldCoreCavitySplit(doc, {
        pullAxisId,
        shrinkagePct: shrinkPct,
        steelMarginMM: marginMM,
        minDraftDeg: MOLD_CORE_CAVITY_DEFAULTS.minDraftDeg,
      }),
    [doc, pullAxisId, shrinkPct, marginMM],
  );

  const svgUri = useMemo(
    () =>
      res.splitSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.splitSvg)}`
        : '',
    [res.splitSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-mold-core-cavity-section="true">
      <InspectorSection
        title="Live Core / Cavity Mesh Splitter"
        meta={
          res.valid &&
          res.split && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.sourceUsed === 'active-doc' ? 'LIVE B-REP' : 'DEMO'} ·{' '}
              {res.split.analysis.partingSegments.length} SEGS
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Mold Pull Direction</span>
            <NativeSelect
              aria-label="Mold Pull Axis"
              value={pullAxisId}
              onChange={(e) => setPullAxisId(e.target.value as MoldPullAxisId)}
              className="h-7 text-[11px]"
            >
              {MOLD_SPLIT_AXIS_OPTIONS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Shrinkage (%)</span>
              <Input
                type="number"
                min="0"
                max="4"
                step="0.1"
                value={shrinkPct}
                onChange={(e) =>
                  setShrinkPct(
                    Math.max(0, Math.min(4, Number(e.target.value) || 0.6)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Steel Margin (mm)</span>
              <Input
                type="number"
                min="10"
                max="80"
                step="5"
                value={marginMM}
                onChange={(e) =>
                  setMarginMM(
                    Math.max(10, Math.min(80, Number(e.target.value) || 25)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.split ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Cavity / Core"
                  value={`${res.split.cavityMesh.triangleCount} / ${res.split.coreMesh.triangleCount} t`}
                />
                <MetricCard
                  label="Parting Plane"
                  value={`${res.split.partingPlanePullCoordMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Steel Block"
                  value={`${res.blockSizeMM[0].toFixed(0)}×${res.blockSizeMM[1].toFixed(0)}×${res.blockSizeMM[2].toFixed(0)} mm`}
                  wide
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Mold core and cavity split telemetry and steel block bounds"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Core/cavity mesh split failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
