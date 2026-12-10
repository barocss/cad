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
  CENTRIFUGAL_THERMAL_DEFAULTS,
  CENTRIFUGAL_THERMAL_PRESETS,
  evaluateCentrifugalThermalPanel,
  getCentrifugalThermalPreset,
  type CentrifugalThermalPresetId,
} from './centrifugalClutchPanelModel';

export function CentrifugalClutchSection() {
  const [presetId, setPresetId] = useState<CentrifugalThermalPresetId>(
    CENTRIFUGAL_THERMAL_DEFAULTS.presetId,
  );
  const [opRpm, setOpRpm] = useState<number>(
    CENTRIFUGAL_THERMAL_DEFAULTS.operatingRpm,
  );
  const [engRpm, setEngRpm] = useState<number>(
    CENTRIFUGAL_THERMAL_DEFAULTS.targetEngagementRpm,
  );
  const [shoeMassKg, setShoeMassKg] = useState<number>(
    CENTRIFUGAL_THERMAL_DEFAULTS.shoeMassKg,
  );
  const [clampForceN, setClampForceN] = useState<number>(
    CENTRIFUGAL_THERMAL_DEFAULTS.clampForceN,
  );

  const selectPreset = (id: CentrifugalThermalPresetId) => {
    const p = getCentrifugalThermalPreset(id);
    setPresetId(p.id);
    setOpRpm(p.operatingRpm);
    setEngRpm(p.targetEngagementRpm);
    setShoeMassKg(p.shoeMassKg);
    setClampForceN(p.clampForceN);
  };

  const res = useMemo(
    () =>
      evaluateCentrifugalThermalPanel({
        presetId,
        operatingRpm: opRpm,
        targetEngagementRpm: engRpm,
        shoeMassKg,
        clampForceN,
      }),
    [presetId, opRpm, engRpm, shoeMassKg, clampForceN],
  );

  const svgUri = useMemo(
    () =>
      res.curveSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.curveSvg)}`
        : '',
    [res.curveSvg],
  );

  return (
    <div
      className="flex flex-col gap-2.5"
      data-centrifugal-clutch-section="true"
    >
      <InspectorSection
        title="Centrifugal Clutch &amp; Brake Thermal"
        meta={
          res.valid && res.clutch ? (
            <Badge
              variant={res.clutch.engaged ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {res.clutch.engaged
                ? `${res.clutch.torqueCapacityNm.toFixed(1)} N·m`
                : 'DISENGAGED'}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Clutch &amp; Brake Preset</span>
            <NativeSelect
              aria-label="Centrifugal Clutch Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as CentrifugalThermalPresetId)
              }
              className="h-7 text-[11px]"
            >
              {CENTRIFUGAL_THERMAL_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Oper. RPM</span>
              <Input
                type="number"
                min="200"
                step="200"
                value={opRpm}
                onChange={(e) =>
                  setOpRpm(Math.max(200, Number(e.target.value) || 2000))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Engage RPM</span>
              <Input
                type="number"
                min="200"
                step="100"
                value={engRpm}
                onChange={(e) =>
                  setEngRpm(Math.max(200, Number(e.target.value) || 1200))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Shoe m (kg)</span>
              <Input
                type="number"
                min="0.02"
                step="0.05"
                value={shoeMassKg}
                onChange={(e) =>
                  setShoeMassKg(Math.max(0.02, Number(e.target.value) || 0.18))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Brake Fa (N)</span>
              <Input
                type="number"
                min="200"
                step="500"
                value={clampForceN}
                onChange={(e) =>
                  setClampForceN(Math.max(200, Number(e.target.value) || 4000))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.clutch && res.thermal ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Engage RPM"
                  value={`${Math.round(res.clutch.engagementRpm)} RPM`}
                />
                <MetricCard
                  label="Clutch Power"
                  value={`${res.clutch.transmittedPowerKw.toFixed(2)} kW`}
                />
                <MetricCard
                  label="Spring Preload"
                  value={`${res.clutch.springPreloadPerShoeN.toFixed(0)} N`}
                />
                <MetricCard
                  label="Stop Energy"
                  value={`${(res.thermal.kineticEnergyDissipatedJ / 1000).toFixed(1)} kJ`}
                />
                <MetricCard
                  label="Stop Time"
                  value={`${res.thermal.stoppingTimeSec.toFixed(2)} s`}
                />
                <MetricCard
                  label="Rotor ΔT"
                  value={`+${res.thermal.adiabaticTempRiseC.toFixed(1)} °C`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Centrifugal clutch torque curve and braking thermal rise"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Centrifugal clutch / thermal evaluation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
