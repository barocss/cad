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
  CMM_INSPECTION_DEFAULTS,
  CMM_PRESETS,
  evaluateCmmInspectionPanel,
  type CmmPresetId,
} from './cmmInspectionPanelModel';

export function CmmInspectionSection() {
  const [presetId, setPresetId] = useState<CmmPresetId>(
    CMM_INSPECTION_DEFAULTS.presetId,
  );
  const [clearanceZMM, setClearanceZMM] = useState<number>(
    CMM_INSPECTION_DEFAULTS.clearanceZMM,
  );
  const [rubyRadiusMM, setRubyRadiusMM] = useState<number>(
    CMM_INSPECTION_DEFAULTS.rubyTipRadiusMM,
  );
  const [approachMM, setApproachMM] = useState<number>(
    CMM_INSPECTION_DEFAULTS.approachDistMM,
  );

  const res = useMemo(
    () =>
      evaluateCmmInspectionPanel({
        presetId,
        clearanceZMM,
        rubyTipRadiusMM: rubyRadiusMM,
        approachDistMM: approachMM,
      }),
    [presetId, clearanceZMM, rubyRadiusMM, approachMM],
  );

  const svgUri = useMemo(
    () =>
      res.pathSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.pathSvg)}`
        : '',
    [res.pathSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-cmm-inspection-section="true">
      <InspectorSection
        title="5-Axis CMM Path &amp; Datum ABC"
        meta={
          res.valid && res.pathPlan ? (
            <Badge
              variant={
                res.pathPlan.collisionCount === 0 ? 'secondary' : 'destructive'
              }
              className="font-mono text-[10px]"
            >
              {res.pathPlan.collisionCount === 0
                ? '0 COLLISIONS'
                : `${res.pathPlan.collisionCount} COLL`}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>CMM Inspection Fixture Preset</span>
            <NativeSelect
              aria-label="CMM Inspection Preset"
              value={presetId}
              onChange={(e) => setPresetId(e.target.value as CmmPresetId)}
              className="h-7 text-[11px]"
            >
              {CMM_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Clear Z</span>
              <Input
                type="number"
                min="60"
                step="10"
                value={clearanceZMM}
                onChange={(e) =>
                  setClearanceZMM(Math.max(60, Number(e.target.value) || 95))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Ruby R</span>
              <Input
                type="number"
                min="0.5"
                max="8"
                step="0.5"
                value={rubyRadiusMM}
                onChange={(e) =>
                  setRubyRadiusMM(Math.max(0.5, Number(e.target.value) || 2))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Appr (mm)</span>
              <Input
                type="number"
                min="2"
                max="25"
                step="2"
                value={approachMM}
                onChange={(e) =>
                  setApproachMM(Math.max(2, Number(e.target.value) || 8))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.pathPlan && res.alignment && res.angledIndex ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Touch Points"
                  value={`${res.pathPlan.totalTouchPoints} pts`}
                />
                <MetricCard
                  label="Head Index"
                  value={res.angledIndex.label}
                />
                <MetricCard
                  label="Total Travel"
                  value={`${res.pathPlan.totalTravelMM.toFixed(0)} mm`}
                />
                <MetricCard
                  label="Cycle Time"
                  value={`${res.pathPlan.estimatedCycleTimeSec.toFixed(1)} s`}
                />
                <MetricCard
                  label="Datum A Flat"
                  value={`${(res.alignment.residualPlanarityMM * 1000).toFixed(1)} µm`}
                />
                <MetricCard
                  label="Head Moves"
                  value={`${res.pathPlan.headIndexChanges} idx`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="5-axis CMM collision-free probe path and Datum ABC residual"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'CMM path planning failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
