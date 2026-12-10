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
  evaluateFdtd2dAntennaPanel,
  FDTD_2D_DEFAULTS,
  FDTD_2D_PRESETS,
  getFdtd2dPreset,
  type Fdtd2dPresetId,
} from './fdtd2dAntennaPanelModel';

export function Fdtd2dAntennaSection() {
  const [presetId, setPresetId] = useState<Fdtd2dPresetId>(
    FDTD_2D_DEFAULTS.presetId,
  );
  const [freqGHz, setFreqGHz] = useState<number>(FDTD_2D_DEFAULTS.frequencyGHz);
  const [slotLenMM, setSlotLenMM] = useState<number>(
    FDTD_2D_DEFAULTS.slotLengthMM,
  );
  const [splits, setSplits] = useState<number>(FDTD_2D_DEFAULTS.gasketSplits);
  const [er, setEr] = useState<number>(FDTD_2D_DEFAULTS.permittivityEr);

  const selectPreset = (id: Fdtd2dPresetId) => {
    const p = getFdtd2dPreset(id);
    setPresetId(p.id);
    setFreqGHz(p.frequencyGHz);
    setSlotLenMM(p.slotLengthMM);
    setSplits(p.gasketSplits);
    setEr(p.permittivityEr);
  };

  const res = useMemo(
    () =>
      evaluateFdtd2dAntennaPanel({
        presetId,
        frequencyGHz: freqGHz,
        slotLengthMM: slotLenMM,
        gasketSplits: splits,
        permittivityEr: er,
      }),
    [presetId, freqGHz, slotLenMM, splits, er],
  );

  const svgUri = useMemo(
    () =>
      res.polarSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.polarSvg)}`
        : '',
    [res.polarSvg],
  );

  const worst = res.fdtd?.leakageHotspots[0];

  return (
    <div className="flex flex-col gap-2.5" data-fdtd-2d-antenna-section="true">
      <InspectorSection
        title="2D Yee-FDTD Enclosure &amp; Patch Gain"
        meta={
          res.valid && res.fdtd ? (
            <Badge
              variant={worst?.severity === 'critical' ? 'destructive' : 'secondary'}
              className="font-mono text-[10px]"
            >
              SE {res.fdtd.shieldingEffectivenessDb.toFixed(1)} dB
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>FDTD Enclosure &amp; Patch Preset</span>
            <NativeSelect
              aria-label="FDTD 2D Enclosure Preset"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as Fdtd2dPresetId)}
              className="h-7 text-[11px]"
            >
              {FDTD_2D_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Freq (GHz)</span>
              <Input
                type="number"
                min="0.5"
                max="12"
                step="0.25"
                value={freqGHz}
                onChange={(e) =>
                  setFreqGHz(Math.max(0.5, Number(e.target.value) || 2.45))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Slot L (mm)</span>
              <Input
                type="number"
                min="4"
                max="70"
                step="4"
                value={slotLenMM}
                onChange={(e) =>
                  setSlotLenMM(Math.max(4, Number(e.target.value) || 36))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Gasket Posts</span>
              <Input
                type="number"
                min="0"
                max="8"
                step="1"
                value={splits}
                onChange={(e) =>
                  setSplits(Math.max(0, Math.min(8, Number(e.target.value) || 0)))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Sub. ε_r</span>
              <Input
                type="number"
                min="1.5"
                max="12"
                step="0.2"
                value={er}
                onChange={(e) =>
                  setEr(Math.max(1.5, Number(e.target.value) || 4.4))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.fdtd && res.antenna ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Shielding SE"
                  value={`${res.fdtd.shieldingEffectivenessDb.toFixed(1)} dB`}
                />
                <MetricCard
                  label="Patch Gain"
                  value={`${res.antenna.peakGainDbi.toFixed(2)} dBi`}
                />
                <MetricCard
                  label="E-Plane HPBW"
                  value={`${res.antenna.hpbwEPlaneDeg.toFixed(0)}°`}
                />
                <MetricCard
                  label="H-Plane HPBW"
                  value={`${res.antenna.hpbwHPlaneDeg.toFixed(0)}°`}
                />
                <MetricCard
                  label="Sub-Slot"
                  value={`${(worst?.effectiveSubSlotMM ?? 0).toFixed(1)} mm`}
                />
                <MetricCard
                  label="Leakage Risk"
                  value={(worst?.severity ?? 'low').toUpperCase()}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="2D Yee-FDTD azimuth radiation pattern and enclosure shielding summary"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? '2D FDTD / patch evaluation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
