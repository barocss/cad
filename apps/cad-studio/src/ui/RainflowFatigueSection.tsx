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
  evaluateRainflowFatiguePanel,
  getRainflowSpectrumPreset,
  RAINFLOW_FATIGUE_DEFAULTS,
  RAINFLOW_SPECTRUM_PRESETS,
  type RainflowSpectrumPresetId,
} from './rainflowFatiguePanelModel';

export function RainflowFatigueSection() {
  const [presetId, setPresetId] = useState<RainflowSpectrumPresetId>(
    RAINFLOW_FATIGUE_DEFAULTS.presetId,
  );
  const [loadScale, setLoadScale] = useState<number>(
    RAINFLOW_FATIGUE_DEFAULTS.loadScale,
  );
  const [meanOffsetMPa, setMeanOffsetMPa] = useState<number>(
    RAINFLOW_FATIGUE_DEFAULTS.meanOffsetMPa,
  );
  const [enduranceMPa, setEnduranceMPa] = useState<number>(
    RAINFLOW_FATIGUE_DEFAULTS.enduranceLimitMPa,
  );

  const selectPreset = (id: RainflowSpectrumPresetId) => {
    const p = getRainflowSpectrumPreset(id);
    setPresetId(p.id);
    setLoadScale(1.0);
    setMeanOffsetMPa(0);
    setEnduranceMPa(p.enduranceLimitMPa);
  };

  const res = useMemo(
    () =>
      evaluateRainflowFatiguePanel({
        presetId,
        loadScale,
        meanOffsetMPa,
        enduranceLimitMPa: enduranceMPa,
      }),
    [presetId, loadScale, meanOffsetMPa, enduranceMPa],
  );

  const svgUri = useMemo(
    () =>
      res.spectrumSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.spectrumSvg)}`
        : '',
    [res.spectrumSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-rainflow-fatigue-section="true">
      <InspectorSection
        title="ASTM E1049 Rainflow &amp; Miner Damage"
        meta={
          res.valid && res.rainflow ? (
            <Badge
              variant={res.minerDamagePerBlock < 0.01 ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {res.rainflow.fullCycleCount} FULL · {res.rainflow.halfCycleCount} HALF
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Load History Spectrum</span>
            <NativeSelect
              aria-label="Rainflow Load Spectrum Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as RainflowSpectrumPresetId)
              }
              className="h-7 text-[11px]"
            >
              {RAINFLOW_SPECTRUM_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Scale ×</span>
              <Input
                type="number"
                min="0.2"
                max="3"
                step="0.1"
                value={loadScale}
                onChange={(e) =>
                  setLoadScale(Math.max(0.2, Number(e.target.value) || 1))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Mean +MPa</span>
              <Input
                type="number"
                min="-150"
                max="150"
                step="10"
                value={meanOffsetMPa}
                onChange={(e) => setMeanOffsetMPa(Number(e.target.value) || 0)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Se (MPa)</span>
              <Input
                type="number"
                min="10"
                step="10"
                value={enduranceMPa}
                onChange={(e) =>
                  setEnduranceMPa(Math.max(10, Number(e.target.value) || 65))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.rainflow ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Full Cycles"
                  value={`${res.rainflow.fullCycleCount}`}
                />
                <MetricCard
                  label="Half Cycles"
                  value={`${res.rainflow.halfCycleCount}`}
                />
                <MetricCard
                  label="Max Range Δσ"
                  value={`${res.rainflow.maxRange.toFixed(0)} MPa`}
                />
                <MetricCard
                  label="Turning Pts"
                  value={`${res.rainflow.turningPoints.length} pts`}
                />
                <MetricCard
                  label="Miner D / Blk"
                  value={res.minerDamagePerBlock.toExponential(2)}
                />
                <MetricCard
                  label="Life (Blocks)"
                  value={
                    Number.isFinite(res.blocksToFailure)
                      ? res.blocksToFailure >= 1e5
                        ? res.blocksToFailure.toExponential(1)
                        : Math.round(res.blocksToFailure).toLocaleString()
                      : 'INFINITE'
                  }
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="ASTM E1049 rainflow waveform and cycle range histogram"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Rainflow cycle counting failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
