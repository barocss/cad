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
  evaluateSliderPlanetaryPanel,
  getSliderPlanetaryPreset,
  SLIDER_PLANETARY_DEFAULTS,
  SLIDER_PLANETARY_PRESETS,
  type SliderPlanetaryPresetId,
} from './sliderPlanetaryPanelModel';

export function SliderCrankPlanetarySection() {
  const [presetId, setPresetId] = useState<SliderPlanetaryPresetId>(
    SLIDER_PLANETARY_DEFAULTS.presetId,
  );
  const [crankR, setCrankR] = useState<number>(
    SLIDER_PLANETARY_DEFAULTS.crankRadiusMM,
  );
  const [conRodL, setConRodL] = useState<number>(
    SLIDER_PLANETARY_DEFAULTS.conRodLengthMM,
  );
  const [crankRpm, setCrankRpm] = useState<number>(
    SLIDER_PLANETARY_DEFAULTS.crankRpm,
  );
  const [targetRatio, setTargetRatio] = useState<number>(
    SLIDER_PLANETARY_DEFAULTS.targetRatio,
  );
  const [planetCount, setPlanetCount] = useState<number>(
    SLIDER_PLANETARY_DEFAULTS.planetCount,
  );

  const selectPreset = (id: SliderPlanetaryPresetId) => {
    const p = getSliderPlanetaryPreset(id);
    setPresetId(p.id);
    setCrankR(p.crankRadiusMM);
    setConRodL(p.conRodLengthMM);
    setCrankRpm(p.crankRpm);
    setTargetRatio(p.targetRatio);
    setPlanetCount(p.planetCount);
  };

  const res = useMemo(
    () =>
      evaluateSliderPlanetaryPanel({
        presetId,
        crankRadiusMM: crankR,
        conRodLengthMM: conRodL,
        crankRpm,
        targetRatio,
        planetCount,
      }),
    [presetId, crankR, conRodL, crankRpm, targetRatio, planetCount],
  );

  const svgUri = useMemo(
    () =>
      res.kinematicSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.kinematicSvg)}`
        : '',
    [res.kinematicSvg],
  );

  const topPlan = res.planetaryCandidates[0];

  return (
    <div
      className="flex flex-col gap-2.5"
      data-slider-planetary-section="true"
    >
      <InspectorSection
        title="Slider-Crank &amp; Planetary Tooth Synth"
        meta={
          res.valid && res.grashof ? (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.grashof.isGrashof ? 'GRASHOF' : 'NON-GRASHOF'} ·{' '}
              {res.planetaryCandidates.length} SOLS
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Crank &amp; Planetary Preset</span>
            <NativeSelect
              aria-label="Slider Crank and Planetary Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as SliderPlanetaryPresetId)
              }
              className="h-7 text-[11px]"
            >
              {SLIDER_PLANETARY_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Crank r (mm)</span>
              <Input
                type="number"
                min="10"
                step="4"
                value={crankR}
                onChange={(e) =>
                  setCrankR(Math.max(10, Number(e.target.value) || 35))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Rod L (mm)</span>
              <Input
                type="number"
                min="40"
                step="10"
                value={conRodL}
                onChange={(e) =>
                  setConRodL(Math.max(40, Number(e.target.value) || 130))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Speed RPM</span>
              <Input
                type="number"
                min="60"
                step="200"
                value={crankRpm}
                onChange={(e) =>
                  setCrankRpm(Math.max(60, Number(e.target.value) || 1800))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Target Ratio i</span>
              <Input
                type="number"
                min="2.5"
                max="10"
                step="0.5"
                value={targetRatio}
                onChange={(e) =>
                  setTargetRatio(Math.max(2.5, Number(e.target.value) || 4))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Planets N_p</span>
              <Input
                type="number"
                min="3"
                max="6"
                step="1"
                value={planetCount}
                onChange={(e) =>
                  setPlanetCount(
                    Math.max(3, Math.min(6, Number(e.target.value) || 3)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.sliderCrank && res.grashof ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Stroke"
                  value={`${res.sliderCrank.strokeMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Peak Speed"
                  value={`${res.sliderCrank.maxSliderSpeedMPerS.toFixed(2)} m/s`}
                />
                <MetricCard
                  label="Peak Torque"
                  value={`${res.sliderCrank.peakCrankTorqueNm.toFixed(1)} N·m`}
                />
                <MetricCard
                  label="Max Obliquity"
                  value={`${res.sliderCrank.maxConRodAngleDeg.toFixed(1)}°`}
                />
                <MetricCard
                  label="Best Zs/Zp/Zr"
                  value={
                    topPlan
                      ? `${topPlan.sunTeeth}/${topPlan.planetTeeth}/${topPlan.ringTeeth}`
                      : '—'
                  }
                />
                <MetricCard
                  label="Ratio Err"
                  value={
                    topPlan
                      ? `${topPlan.actualRatio.toFixed(2)}:1 (${topPlan.relativeErrorPercent.toFixed(1)}%)`
                      : '—'
                  }
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Slider-crank velocity and torque kinematics diagram"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Slider-crank / planetary analysis failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
