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
  evaluateQuarterWaveStub,
  getQuarterWavePreset,
  QUARTER_WAVE_DEFAULTS,
  QUARTER_WAVE_PRESETS,
  type QuarterWavePresetId,
} from './quarterWaveStubPanelModel';

export function QuarterWaveStubSection() {
  const [presetId, setPresetId] = useState<QuarterWavePresetId>(
    QUARTER_WAVE_DEFAULTS.presetId,
  );
  const [stubLenMM, setStubLenMM] = useState(
    QUARTER_WAVE_DEFAULTS.stubLengthMM,
  );
  const [stubDiaMM, setStubDiaMM] = useState(QUARTER_WAVE_DEFAULTS.stubDiaMM);
  const [ductDiaMM, setDuctDiaMM] = useState(
    QUARTER_WAVE_DEFAULTS.mainDuctDiaMM,
  );
  const [gasTempC, setGasTempC] = useState(QUARTER_WAVE_DEFAULTS.gasTempC);

  const selectPreset = (id: QuarterWavePresetId) => {
    const p = getQuarterWavePreset(id);
    setPresetId(p.id);
    setStubLenMM(p.stubLengthMM);
    setStubDiaMM(p.stubDiaMM);
    setDuctDiaMM(p.mainDuctDiaMM);
    setGasTempC(p.gasTempC);
  };

  const res = useMemo(
    () =>
      evaluateQuarterWaveStub({
        presetId,
        stubLengthMM: stubLenMM,
        stubDiaMM,
        mainDuctDiaMM: ductDiaMM,
        gasTempC,
      }),
    [presetId, stubLenMM, stubDiaMM, ductDiaMM, gasTempC],
  );

  const svgUri = useMemo(
    () =>
      res.spectrumSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.spectrumSvg)}`
        : '',
    [res.spectrumSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-quarter-wave-stub-section="true">
      <InspectorSection
        title="Quarter-Wave Side-Branch Resonator"
        meta={
          res.valid && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              f₁ {res.f1Hz.toFixed(0)} Hz · 3f₁ {res.f2Hz.toFixed(0)} Hz
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Acoustic Stub Preset</span>
            <NativeSelect
              aria-label="Quarter-Wave Stub Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as QuarterWavePresetId)
              }
              className="h-7 text-[11px]"
            >
              {QUARTER_WAVE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Stub Len L (mm)</span>
              <Input
                type="number"
                min="30"
                max="3000"
                step="20"
                value={stubLenMM}
                onChange={(e) =>
                  setStubLenMM(Math.max(30, Number(e.target.value) || 400))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Stub Ø (mm)</span>
              <Input
                type="number"
                min="10"
                max="400"
                step="5"
                value={stubDiaMM}
                onChange={(e) =>
                  setStubDiaMM(Math.max(10, Number(e.target.value) || 50))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Main Duct Ø (mm)</span>
              <Input
                type="number"
                min="15"
                max="600"
                step="10"
                value={ductDiaMM}
                onChange={(e) =>
                  setDuctDiaMM(Math.max(15, Number(e.target.value) || 60))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Gas Temp (°C)</span>
              <Input
                type="number"
                min="-40"
                max="700"
                step="20"
                value={gasTempC}
                onChange={(e) => setGasTempC(Number(e.target.value) || 20)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.result ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="1st Notch f₁"
                  value={`${res.f1Hz.toFixed(1)} Hz`}
                />
                <MetricCard
                  label="3rd / 5th Harm."
                  value={`${res.f2Hz.toFixed(0)} / ${res.f3Hz.toFixed(0)} Hz`}
                />
                <MetricCard
                  label="Effective L_eff"
                  value={`${(res.result.effectiveLengthM * 1000).toFixed(1)} mm`}
                />
                <MetricCard
                  label="Speed of Sound"
                  value={`${res.result.speedOfSoundMs.toFixed(1)} m/s`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Quarter-wave side-branch acoustic stub transmission loss spectrum"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Quarter-wave stub analysis failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
