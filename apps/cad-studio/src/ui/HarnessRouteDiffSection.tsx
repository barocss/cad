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
  evaluateHarnessRouteDiffPanel,
  getHarnessRoutePreset,
  HARNESS_ROUTE_DIFF_DEFAULTS,
  HARNESS_ROUTE_PRESETS,
  type HarnessRoutePresetId,
} from './harnessRouteDiffPanelModel';

export function HarnessRouteDiffSection() {
  const [presetId, setPresetId] = useState<HarnessRoutePresetId>(
    HARNESS_ROUTE_DIFF_DEFAULTS.presetId,
  );
  const [minBendRadiusMM, setMinBendRadiusMM] = useState<number>(
    HARNESS_ROUTE_DIFF_DEFAULTS.minBendRadiusMM,
  );
  const [mcadWidthDeltaMM, setMcadWidthDeltaMM] = useState<number>(
    HARNESS_ROUTE_DIFF_DEFAULTS.mcadWidthDeltaMM,
  );
  const [syncTolMM, setSyncTolMM] = useState<number>(
    HARNESS_ROUTE_DIFF_DEFAULTS.syncTolMM,
  );

  const selectPreset = (id: HarnessRoutePresetId) => {
    const p = getHarnessRoutePreset(id);
    setPresetId(p.id);
    setMinBendRadiusMM(p.minBendRadiusMM);
    setMcadWidthDeltaMM(0);
  };

  const res = useMemo(
    () =>
      evaluateHarnessRouteDiffPanel({
        presetId,
        minBendRadiusMM,
        mcadWidthDeltaMM,
        syncTolMM,
      }),
    [presetId, minBendRadiusMM, mcadWidthDeltaMM, syncTolMM],
  );

  const svgUri = useMemo(
    () =>
      res.schematicSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.schematicSvg)}`
        : '',
    [res.schematicSvg],
  );

  return (
    <div className="flex flex-col gap-2" data-harness-route-diff-section="true">
      <InspectorSection
        title="3D Harness Route &amp; IDX Sync Diff"
        meta={
          res.routed ? (
            <Badge
              variant={res.routed.bendRadiusOk ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {res.routed.bendRadiusOk ? 'BEND OK' : 'TIGHT BEND'}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Harness &amp; Board Revision Pair
            <NativeSelect
              aria-label="Harness Route Preset"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as HarnessRoutePresetId)}
              className="h-6 w-full text-[11px]"
            >
              {HARNESS_ROUTE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Min R (mm)
              <Input
                type="number"
                min="4"
                max="80"
                step="2"
                value={minBendRadiusMM}
                onChange={(e) => setMinBendRadiusMM(Number(e.target.value) || 12)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              ΔW (mm)
              <Input
                type="number"
                min="-20"
                max="20"
                step="1"
                value={mcadWidthDeltaMM}
                onChange={(e) => setMcadWidthDeltaMM(Number(e.target.value) || 0)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Tol (mm)
              <Input
                type="number"
                min="0.01"
                max="2"
                step="0.05"
                value={syncTolMM}
                onChange={(e) => setSyncTolMM(Number(e.target.value) || 0.05)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.routed && res.syncReport && svgUri ? (
            <>
              <div className="overflow-hidden rounded border border-border/60 bg-slate-950">
                <img
                  src={svgUri}
                  alt="3D wire harness route and ECAD-MCAD sync diff schematic"
                  className="block h-auto w-full"
                />
              </div>
              <MetricGrid>
                <MetricCard
                  label="Wire Length"
                  value={`${res.routed.totalLengthMM.toFixed(0)} mm`}
                />
                <MetricCard
                  label="Min Bend R"
                  value={`${res.routed.minObservedBendRadiusMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Bend Count"
                  value={`${res.routed.bendCount} bends`}
                />
                <MetricCard
                  label="IDX Diff"
                  value={
                    res.syncReport.inSync
                      ? 'IN SYNC'
                      : `${res.syncReport.changes.length} diffs`
                  }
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
