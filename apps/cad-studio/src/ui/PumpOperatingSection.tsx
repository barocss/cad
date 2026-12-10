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
  evaluatePumpOperating,
  PUMP_ARRANGEMENT_OPTIONS,
  PUMP_CURVE_PRESETS,
  PUMP_OPERATING_DEFAULTS,
  type PumpArrangementId,
  type PumpCurvePreset,
} from './pumpOperatingPanelModel';

export function PumpOperatingSection() {
  const [presetId, setPresetId] = useState<PumpCurvePreset['id']>(
    PUMP_OPERATING_DEFAULTS.presetId,
  );
  const [arrangement, setArrangement] = useState<PumpArrangementId>(
    PUMP_OPERATING_DEFAULTS.arrangement,
  );
  const [speedPct, setSpeedPct] = useState(
    PUMP_OPERATING_DEFAULTS.speedScalePct,
  );
  const [trimPct, setTrimPct] = useState(
    PUMP_OPERATING_DEFAULTS.impellerTrimPct,
  );

  const res = useMemo(
    () =>
      evaluatePumpOperating({
        presetId,
        arrangement,
        speedScalePct: speedPct,
        impellerTrimPct: trimPct,
      }),
    [presetId, arrangement, speedPct, trimPct],
  );

  const svgUri = useMemo(
    () =>
      res.curveSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.curveSvg)}`
        : '',
    [res.curveSvg],
  );

  return (
    <InspectorSection
      title="Centrifugal Pump Operating Point &amp; Affinity"
      meta={
        res.operating && (
          <Badge
            variant={
              res.operating.feasible && !res.affinity?.trimWarning
                ? 'secondary'
                : 'destructive'
            }
            className="font-mono text-[10px]"
          >
            {res.operating.feasible
              ? `${res.totalFlowM3PerH.toFixed(1)} m³/h`
              : 'NO FLOW'}
          </Badge>
        )
      }
    >
      <div className="flex flex-col gap-1.5" data-pump-operating-section="true">
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Pump Curve Preset</span>
          <NativeSelect
            aria-label="Pump Curve Preset"
            value={presetId}
            onChange={(e) =>
              setPresetId(e.target.value as PumpCurvePreset['id'])
            }
            className="h-7 text-[11px]"
          >
            {PUMP_CURVE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-3 gap-1">
          {PUMP_ARRANGEMENT_OPTIONS.map((opt) => (
            <Button
              key={opt.id}
              type="button"
              size="xs"
              variant={arrangement === opt.id ? 'secondary' : 'outline'}
              onClick={() => setArrangement(opt.id)}
            >
              {opt.label}
            </Button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>VFD Speed (%)</span>
            <Input
              type="number"
              min="50"
              max="130"
              step="5"
              value={speedPct}
              onChange={(e) =>
                setSpeedPct(
                  Math.max(50, Math.min(130, Number(e.target.value) || 100)),
                )
              }
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Impeller Trim (%)</span>
            <Input
              type="number"
              min="75"
              max="105"
              step="2"
              value={trimPct}
              onChange={(e) =>
                setTrimPct(
                  Math.max(75, Math.min(105, Number(e.target.value) || 100)),
                )
              }
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        {res.valid && res.operating && res.affinity ? (
          <>
            <MetricGrid>
              <MetricCard
                label="Total Flow Q*"
                value={`${res.totalFlowM3PerH.toFixed(1)} m³/h`}
              />
              <MetricCard
                label="Operating H*"
                value={`${res.operating.operatingHeadM.toFixed(1)} m`}
              />
              <MetricCard
                label="Shaft Power"
                value={`${res.affinity.scaledShaftPowerKw.toFixed(2)} kW`}
              />
              <MetricCard
                label="Scaled NPSHr"
                value={`${res.affinity.scaledNpshRequiredM.toFixed(2)} m`}
              />
            </MetricGrid>

            {svgUri && (
              <img
                src={svgUri}
                alt="Centrifugal pump H-Q operating point vs system resistance curve"
                className="w-full rounded border border-border/60 bg-[#0f172a]"
              />
            )}
          </>
        ) : (
          <p className="m-0 text-[11px] text-destructive">
            {res.error ?? 'Pump operating point solve failed.'}
          </p>
        )}
      </div>
    </InspectorSection>
  );
}
