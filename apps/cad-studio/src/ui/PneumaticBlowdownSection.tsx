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
  evaluatePneumaticBlowdown,
  getPneumaticBlowdownPreset,
  PNEUMATIC_BLOWDOWN_DEFAULTS,
  PNEUMATIC_BLOWDOWN_PRESETS,
  type PneumaticPresetId,
} from './pneumaticBlowdownPanelModel';

export function PneumaticBlowdownSection() {
  const [presetId, setPresetId] = useState<PneumaticPresetId>(
    PNEUMATIC_BLOWDOWN_DEFAULTS.presetId,
  );
  const [tankVolumeL, setTankVolumeL] = useState(
    PNEUMATIC_BLOWDOWN_DEFAULTS.tankVolumeL,
  );
  const [p1Bar, setP1Bar] = useState(
    PNEUMATIC_BLOWDOWN_DEFAULTS.initialPressureBarAbs,
  );
  const [p2Bar, setP2Bar] = useState(
    PNEUMATIC_BLOWDOWN_DEFAULTS.finalPressureBarAbs,
  );
  const [conductance, setConductance] = useState(
    PNEUMATIC_BLOWDOWN_DEFAULTS.conductanceLsBar,
  );
  const [critB, setCritB] = useState(
    PNEUMATIC_BLOWDOWN_DEFAULTS.criticalRatioB,
  );
  const [polyN, setPolyN] = useState(
    PNEUMATIC_BLOWDOWN_DEFAULTS.polytropicIndex,
  );

  const selectPreset = (id: PneumaticPresetId) => {
    const p = getPneumaticBlowdownPreset(id);
    setPresetId(p.id);
    setTankVolumeL(p.tankVolumeL);
    setP1Bar(p.initialPressureBarAbs);
    setP2Bar(p.finalPressureBarAbs);
    setConductance(p.conductanceLsBar);
    setCritB(p.criticalRatioB);
    setPolyN(p.polytropicIndex);
  };

  const evalRes = useMemo(
    () =>
      evaluatePneumaticBlowdown({
        presetId,
        tankVolumeL,
        initialPressureBarAbs: p1Bar,
        finalPressureBarAbs: p2Bar,
        conductanceLsBar: conductance,
        criticalRatioB: critB,
        polytropicIndex: polyN,
        initialTempC: getPneumaticBlowdownPreset(presetId).initialTempC,
      }),
    [presetId, tankVolumeL, p1Bar, p2Bar, conductance, critB, polyN],
  );

  const svgUri = useMemo(
    () =>
      evalRes.curveSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(evalRes.curveSvg)}`
        : '',
    [evalRes.curveSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-pneumatic-blowdown-section="true">
      <InspectorSection
        title="ISO 6358 Pneumatic Tank Blowdown"
        meta={
          evalRes.peakFlow && (
            <Badge
              variant={evalRes.peakFlow.regime === 'choked' ? 'secondary' : 'outline'}
              className="font-mono text-[10px]"
            >
              {evalRes.peakFlow.regime === 'choked' ? 'CHOKED' : 'SUBSONIC'} ·{' '}
              {evalRes.blowdown ? `${evalRes.blowdown.blowdownTimeS.toFixed(2)} s` : '—'}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Receiver Blowdown Preset</span>
            <NativeSelect
              aria-label="Pneumatic Blowdown Preset"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as PneumaticPresetId)}
              className="h-7 text-[11px]"
            >
              {PNEUMATIC_BLOWDOWN_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Vol V (L)</span>
              <Input
                type="number"
                min="1"
                max="2000"
                step="5"
                value={tankVolumeL}
                onChange={(e) =>
                  setTankVolumeL(Math.max(1, Number(e.target.value) || 50))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>P₁ (bar a)</span>
              <Input
                type="number"
                min="1.6"
                max="40"
                step="0.5"
                value={p1Bar}
                onChange={(e) =>
                  setP1Bar(Math.max(1.6, Number(e.target.value) || 8))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>P₂ (bar a)</span>
              <Input
                type="number"
                min="1.1"
                max="35"
                step="0.2"
                value={p2Bar}
                onChange={(e) =>
                  setP2Bar(Math.max(1.1, Number(e.target.value) || 2))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>C (L/s·bar)</span>
              <Input
                type="number"
                min="0.1"
                max="80"
                step="0.5"
                value={conductance}
                onChange={(e) =>
                  setConductance(Math.max(0.1, Number(e.target.value) || 4.5))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Crit b</span>
              <Input
                type="number"
                min="0.1"
                max="0.85"
                step="0.02"
                value={critB}
                onChange={(e) =>
                  setCritB(
                    Math.min(0.85, Math.max(0.1, Number(e.target.value) || 0.38)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Poly n</span>
              <Input
                type="number"
                min="1.0"
                max="1.66"
                step="0.05"
                value={polyN}
                onChange={(e) =>
                  setPolyN(
                    Math.min(1.66, Math.max(1.0, Number(e.target.value) || 1.25)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {evalRes.valid && evalRes.blowdown && evalRes.peakFlow ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Blowdown Time"
                  value={`${evalRes.blowdown.blowdownTimeS.toFixed(2)} s`}
                />
                <MetricCard
                  label="Peak Flow"
                  value={`${evalRes.peakFlow.standardFlowSlpm.toFixed(0)} SLPM`}
                />
                <MetricCard
                  label="Vented Mass"
                  value={`${(evalRes.blowdown.totalVentedMassKg * 1000).toFixed(0)} g`}
                />
                <MetricCard
                  label="Final Gas T"
                  value={`${evalRes.blowdown.finalTempC.toFixed(1)} °C`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="ISO 6358 pneumatic tank blowdown pressure and temperature curve"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {evalRes.error ?? 'Pneumatic blowdown integration failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
