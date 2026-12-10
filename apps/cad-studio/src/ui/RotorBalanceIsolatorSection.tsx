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
  evaluateRotorBalanceIsolator,
  getRotorTwoPlanePreset,
  ROTOR_BALANCE_ISOLATOR_DEFAULTS,
  ROTOR_TWO_PLANE_PRESETS,
  type RotorBalancePresetId,
} from './rotorBalanceIsolatorPanelModel';

export function RotorBalanceIsolatorSection() {
  const [presetId, setPresetId] = useState<RotorBalancePresetId>(
    ROTOR_BALANCE_ISOLATOR_DEFAULTS.presetId,
  );
  const [initAmp1, setInitAmp1] = useState<number>(
    ROTOR_BALANCE_ISOLATOR_DEFAULTS.initAmp1,
  );
  const [initAmp2, setInitAmp2] = useState<number>(
    ROTOR_BALANCE_ISOLATOR_DEFAULTS.initAmp2,
  );
  const [massKg, setMassKg] = useState<number>(
    ROTOR_BALANCE_ISOLATOR_DEFAULTS.supportedMassKg,
  );
  const [freqHz, setFreqHz] = useState<number>(
    ROTOR_BALANCE_ISOLATOR_DEFAULTS.disturbanceFrequencyHz,
  );
  const [targetIsoPct, setTargetIsoPct] = useState<number>(
    ROTOR_BALANCE_ISOLATOR_DEFAULTS.targetIsolationPercent,
  );
  const [mountCount, setMountCount] = useState<number>(
    ROTOR_BALANCE_ISOLATOR_DEFAULTS.mountCount,
  );

  const selectPreset = (id: RotorBalancePresetId) => {
    const p = getRotorTwoPlanePreset(id);
    setPresetId(p.id);
    setInitAmp1(p.balancingInput.initialVibration1.amplitude);
    setInitAmp2(p.balancingInput.initialVibration2.amplitude);
    setMassKg(p.supportedMassKg);
    setFreqHz(p.disturbanceFrequencyHz);
    setTargetIsoPct(p.targetIsolationPercent);
    setMountCount(p.mountCount);
  };

  const res = useMemo(
    () =>
      evaluateRotorBalanceIsolator({
        presetId,
        initAmp1,
        initAmp2,
        supportedMassKg: massKg,
        disturbanceFrequencyHz: freqHz,
        targetIsolationPercent: targetIsoPct,
        mountCount,
      }),
    [presetId, initAmp1, initAmp2, massKg, freqHz, targetIsoPct, mountCount],
  );

  const svgUri = useMemo(
    () =>
      res.polarSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.polarSvg)}`
        : '',
    [res.polarSvg],
  );

  return (
    <div
      className="flex flex-col gap-2.5"
      data-rotor-two-plane-section="true"
    >
      <InspectorSection
        title="2-Plane Trim Solver &amp; Mount Sizing"
        meta={
          res.valid && res.isolator ? (
            <Badge variant="secondary" className="font-mono text-[10px]">
              ISO {res.isolator.verification.isolationEfficiencyPercent.toFixed(0)}%
              · {res.isolator.mountCount}×
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Rotor &amp; Skid Preset</span>
            <NativeSelect
              aria-label="Two-Plane Rotor Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as RotorBalancePresetId)
              }
              className="h-7 text-[11px]"
            >
              {ROTOR_TWO_PLANE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Init V₁ (mm/s)</span>
              <Input
                type="number"
                min="0.5"
                step="0.5"
                value={initAmp1}
                onChange={(e) => setInitAmp1(Math.max(0.5, Number(e.target.value) || 4))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Init V₂ (mm/s)</span>
              <Input
                type="number"
                min="0.5"
                step="0.5"
                value={initAmp2}
                onChange={(e) => setInitAmp2(Math.max(0.5, Number(e.target.value) || 4))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Skid Mass (kg)</span>
              <Input
                type="number"
                min="20"
                step="50"
                value={massKg}
                onChange={(e) => setMassKg(Math.max(20, Number(e.target.value) || 400))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Forcing f (Hz)</span>
              <Input
                type="number"
                min="5"
                step="5"
                value={freqHz}
                onChange={(e) => setFreqHz(Math.max(5, Number(e.target.value) || 60))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Target Iso (%)</span>
              <Input
                type="number"
                min="30"
                max="98"
                step="5"
                value={targetIsoPct}
                onChange={(e) =>
                  setTargetIsoPct(
                    Math.max(30, Math.min(98, Number(e.target.value) || 85)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Mounts N</span>
              <Input
                type="number"
                min="1"
                max="12"
                step="1"
                value={mountCount}
                onChange={(e) =>
                  setMountCount(
                    Math.max(1, Math.min(12, Number(e.target.value) || 4)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.balancing && res.isolator ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Trim Plane A"
                  value={`${res.balancing.correctionWeightA.massG.toFixed(1)} g @ ${res.balancing.correctionWeightA.angleDeg.toFixed(0)}°`}
                />
                <MetricCard
                  label="Trim Plane B"
                  value={`${res.balancing.correctionWeightB.massG.toFixed(1)} g @ ${res.balancing.correctionWeightB.angleDeg.toFixed(0)}°`}
                />
                <MetricCard
                  label="Per-Mount k"
                  value={`${res.isolator.requiredPerMountStiffnessNPerMM.toFixed(0)} N/mm`}
                />
                <MetricCard
                  label="Req. fn / Sag"
                  value={`${res.isolator.requiredNaturalFrequencyHz.toFixed(1)} Hz · ${res.isolator.expectedStaticDeflectionMM.toFixed(1)} mm`}
                />
                <MetricCard
                  label="Matrix |det α|"
                  value={res.balancing.determinantMagnitude.toFixed(3)}
                />
                <MetricCard
                  label="Pred. Residual"
                  value={`${Math.max(res.balancing.predictedResidual1.amplitude, res.balancing.predictedResidual2.amplitude).toFixed(3)} mm/s`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Two-plane rotor correction weights polar diagram"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Two-plane balancing solver failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
