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
  AIR_MIX_DEFAULTS,
  evaluateAirMixing,
  evaluateFanOperatingPoint,
  FAN_OP_DEFAULTS,
  FAN_UNIT_PRESETS,
  type HvacFanMixMode,
} from './hvacFanMixPanelModel';
import { PumpOperatingSection } from './PumpOperatingSection';

export function HvacFanMixSection() {
  const [mode, setMode] = useState<HvacFanMixMode>('fan-curve');

  // Fan state
  const [presetId, setPresetId] = useState(FAN_OP_DEFAULTS.presetId);
  const [speedPct, setSpeedPct] = useState(FAN_OP_DEFAULTS.speedScalePct);
  const [kPct, setKPct] = useState(FAN_OP_DEFAULTS.systemKScalePct);

  // Air mixing state
  const [oaFlow, setOaFlow] = useState(AIR_MIX_DEFAULTS.outdoorFlowKgS);
  const [oaTemp, setOaTemp] = useState(AIR_MIX_DEFAULTS.outdoorTempC);
  const [oaRh, setOaRh] = useState(AIR_MIX_DEFAULTS.outdoorRhPct);
  const [raFlow, setRaFlow] = useState(AIR_MIX_DEFAULTS.returnFlowKgS);
  const [raTemp, setRaTemp] = useState(AIR_MIX_DEFAULTS.returnTempC);
  const [raRh, setRaRh] = useState(AIR_MIX_DEFAULTS.returnRhPct);

  const fanRes = useMemo(
    () =>
      mode === 'fan-curve'
        ? evaluateFanOperatingPoint({
            presetId,
            speedScalePct: speedPct,
            systemKScalePct: kPct,
          })
        : null,
    [mode, presetId, speedPct, kPct],
  );

  const mixRes = useMemo(
    () =>
      mode === 'air-mix'
        ? evaluateAirMixing({
            outdoorFlowKgS: oaFlow,
            outdoorTempC: oaTemp,
            outdoorRhPct: oaRh,
            returnFlowKgS: raFlow,
            returnTempC: raTemp,
            returnRhPct: raRh,
          })
        : null,
    [mode, oaFlow, oaTemp, oaRh, raFlow, raTemp, raRh],
  );

  const fanUri = useMemo(
    () =>
      fanRes?.curveSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(fanRes.curveSvg)}`
        : '',
    [fanRes?.curveSvg],
  );

  const mixUri = useMemo(
    () =>
      mixRes?.mixSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(mixRes.mixSvg)}`
        : '',
    [mixRes?.mixSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-hvac-fan-mix-section="true">
      <div className="grid grid-cols-3 gap-1">
        <Button
          type="button"
          size="xs"
          variant={mode === 'fan-curve' ? 'secondary' : 'outline'}
          onClick={() => setMode('fan-curve')}
          data-cad-tab="hvac-sub-fan"
        >
          Fan Curve
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'pump-curve' ? 'secondary' : 'outline'}
          onClick={() => setMode('pump-curve')}
          data-cad-tab="hvac-sub-pump"
        >
          Pump H-Q
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'air-mix' ? 'secondary' : 'outline'}
          onClick={() => setMode('air-mix')}
          data-cad-tab="hvac-sub-mix"
        >
          Air Mix
        </Button>
      </div>

      {mode === 'pump-curve' ? (
        <PumpOperatingSection />
      ) : mode === 'fan-curve' ? (
        <InspectorSection
          title="AMCA 210 Fan-System Operating Point"
          meta={
            fanRes?.operating && (
              <Badge variant="secondary" className="font-mono text-[10px]">
                {Math.round(fanRes.operating.operatingFlowCfm)} CFM
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Fan Unit Preset</span>
              <NativeSelect
                aria-label="Fan Unit Preset"
                value={presetId}
                onChange={(e) =>
                  setPresetId(e.target.value as typeof FAN_OP_DEFAULTS.presetId)
                }
                className="h-7 text-[11px]"
              >
                {FAN_UNIT_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>VFD Speed (%)</span>
                <Input
                  type="number"
                  min="50"
                  max="150"
                  step="5"
                  value={speedPct}
                  onChange={(e) =>
                    setSpeedPct(
                      Math.max(50, Math.min(150, Number(e.target.value) || 100)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Duct K (%)</span>
                <Input
                  type="number"
                  min="40"
                  max="250"
                  step="10"
                  value={kPct}
                  onChange={(e) =>
                    setKPct(
                      Math.max(40, Math.min(250, Number(e.target.value) || 100)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {fanRes?.valid && fanRes.operating ? (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Flow Q*"
                    value={`${fanRes.operating.operatingFlowM3PerSec.toFixed(3)} m³/s`}
                  />
                  <MetricCard
                    label="Static ΔP"
                    value={`${fanRes.operating.operatingStaticPressurePa.toFixed(0)} Pa`}
                  />
                  <MetricCard
                    label="Shaft Power"
                    value={`${fanRes.operating.shaftPowerW.toFixed(0)} W`}
                  />
                  <MetricCard
                    label="Elec. Input"
                    value={`${fanRes.operating.electricalInputPowerW.toFixed(0)} W`}
                  />
                </MetricGrid>

                {fanUri && (
                  <img
                    src={fanUri}
                    alt="Fan static pressure vs duct resistance operating curve"
                    className="w-full rounded border border-border/60 bg-[#0f172a]"
                  />
                )}
              </>
            ) : (
              <p className="m-0 text-[11px] text-destructive">
                {fanRes?.error ?? 'Fan operating point solve failed.'}
              </p>
            )}
          </div>
        </InspectorSection>
      ) : (
        <InspectorSection
          title="ASHRAE Adiabatic Moist-Air Mixing"
          meta={
            mixRes?.mix && (
              <Badge variant="secondary" className="font-mono text-[10px]">
                {mixRes.outdoorFractionPct.toFixed(0)}% OA
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>OA kg/s</span>
                <Input
                  type="number"
                  min="0.05"
                  max="20"
                  step="0.1"
                  value={oaFlow}
                  onChange={(e) =>
                    setOaFlow(
                      Math.max(0.05, Math.min(20, Number(e.target.value) || 0.45)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>OA °C</span>
                <Input
                  type="number"
                  min="-20"
                  max="50"
                  step="1"
                  value={oaTemp}
                  onChange={(e) => setOaTemp(Number(e.target.value) || 34)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>OA RH%</span>
                <Input
                  type="number"
                  min="5"
                  max="100"
                  step="5"
                  value={oaRh}
                  onChange={(e) =>
                    setOaRh(
                      Math.max(5, Math.min(100, Number(e.target.value) || 68)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>RA kg/s</span>
                <Input
                  type="number"
                  min="0.05"
                  max="20"
                  step="0.1"
                  value={raFlow}
                  onChange={(e) =>
                    setRaFlow(
                      Math.max(0.05, Math.min(20, Number(e.target.value) || 1.35)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>RA °C</span>
                <Input
                  type="number"
                  min="5"
                  max="40"
                  step="1"
                  value={raTemp}
                  onChange={(e) => setRaTemp(Number(e.target.value) || 23)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>RA RH%</span>
                <Input
                  type="number"
                  min="5"
                  max="100"
                  step="5"
                  value={raRh}
                  onChange={(e) =>
                    setRaRh(
                      Math.max(5, Math.min(100, Number(e.target.value) || 48)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {mixRes?.valid && mixRes.mix ? (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Mixed Tdb"
                    value={`${mixRes.mix.mixedState.dryBulbC.toFixed(1)} °C`}
                  />
                  <MetricCard
                    label="Mixed RH"
                    value={`${(mixRes.mix.mixedState.relativeHumidity * 100).toFixed(1)}%`}
                  />
                  <MetricCard
                    label="Dew Point"
                    value={`${mixRes.mix.mixedState.dewPointC.toFixed(1)} °C`}
                  />
                  <MetricCard
                    label="Enthalpy"
                    value={`${mixRes.mix.mixedState.enthalpyKjPerKgDa.toFixed(1)} kJ/kg`}
                  />
                </MetricGrid>

                {mixUri && (
                  <img
                    src={mixUri}
                    alt="Adiabatic moist-air mixing box state diagram"
                    className="w-full rounded border border-border/60 bg-[#0f172a]"
                  />
                )}
              </>
            ) : (
              <p className="m-0 text-[11px] text-destructive">
                {mixRes?.error ?? 'Air mixing solve failed.'}
              </p>
            )}
          </div>
        </InspectorSection>
      )}
    </div>
  );
}
