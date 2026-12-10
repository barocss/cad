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
  evaluateLbmShellPanel,
  getLbmShellPreset,
  LBM_SHELL_DEFAULTS,
  LBM_SHELL_PRESETS,
  type LbmShellPresetId,
} from './lbmStreamlinesShellPanelModel';

export function LbmStreamlinesShellSection() {
  const [presetId, setPresetId] = useState<LbmShellPresetId>(
    LBM_SHELL_DEFAULTS.presetId,
  );
  const [inletVelocityMPerS, setInletVelocityMPerS] = useState<number>(
    LBM_SHELL_DEFAULTS.inletVelocityMPerS,
  );
  const [heatLoadW, setHeatLoadW] = useState<number>(
    LBM_SHELL_DEFAULTS.heatLoadW,
  );
  const [seedCount, setSeedCount] = useState<number>(
    LBM_SHELL_DEFAULTS.seedCount,
  );
  const [shellWallMM, setShellWallMM] = useState<number>(
    LBM_SHELL_DEFAULTS.shellWallMM,
  );
  const [ribMultiplier, setRibMultiplier] = useState<number>(
    LBM_SHELL_DEFAULTS.ribMultiplier,
  );

  const selectPreset = (id: LbmShellPresetId) => {
    const p = getLbmShellPreset(id);
    setPresetId(p.id);
    setInletVelocityMPerS(p.inletVelocityMPerS);
    setHeatLoadW(p.heatLoadW);
    setSeedCount(p.seedCount);
    setShellWallMM(p.shellWallMM);
    setRibMultiplier(p.ribMultiplier);
  };

  const res = useMemo(
    () =>
      evaluateLbmShellPanel({
        presetId,
        inletVelocityMPerS,
        heatLoadW,
        seedCount,
        shellWallMM,
        ribMultiplier,
      }),
    [presetId, inletVelocityMPerS, heatLoadW, seedCount, shellWallMM, ribMultiplier],
  );

  const svgUri = useMemo(
    () =>
      res.combinedSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.combinedSvg)}`
        : '',
    [res.combinedSvg],
  );

  const f1 = res.analyticalModes[0]?.freqHz ?? 0;

  return (
    <div className="flex flex-col gap-2" data-lbm-shell-section="true">
      <InspectorSection
        title="LBM RK4 Streamlines &amp; Shell Modes"
        meta={
          res.cfd ? (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.cfd.junctionTempC.toFixed(0)}°C · {Math.round(f1)} Hz
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Thermal / Housing Preset
            <NativeSelect
              aria-label="LBM Shell Preset"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as LbmShellPresetId)}
              className="h-6 w-full text-[11px]"
            >
              {LBM_SHELL_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Air (m/s)
              <Input
                type="number"
                min="0.5"
                max="12"
                step="0.2"
                value={inletVelocityMPerS}
                onChange={(e) => setInletVelocityMPerS(Number(e.target.value) || 1)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Heat (W)
              <Input
                type="number"
                min="5"
                max="200"
                step="5"
                value={heatLoadW}
                onChange={(e) => setHeatLoadW(Number(e.target.value) || 20)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              RK4 Seeds
              <Input
                type="number"
                min="4"
                max="20"
                step="2"
                value={seedCount}
                onChange={(e) => setSeedCount(Number(e.target.value) || 8)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Shell Wall (mm)
              <Input
                type="number"
                min="2"
                max="20"
                step="0.5"
                value={shellWallMM}
                onChange={(e) => setShellWallMM(Number(e.target.value) || 5)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Rib Stiff (×)
              <Input
                type="number"
                min="0.8"
                max="4"
                step="0.15"
                value={ribMultiplier}
                onChange={(e) => setRibMultiplier(Number(e.target.value) || 1)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.cfd && svgUri ? (
            <>
              <div className="overflow-hidden rounded border border-border/60 bg-slate-950">
                <img
                  src={svgUri}
                  alt="LBM RK4 thermal streamlines and Donnell-Mushtari shell eigenfrequencies"
                  className="block h-auto w-full"
                />
              </div>
              <MetricGrid>
                <MetricCard
                  label="Junction Tj"
                  value={`${res.cfd.junctionTempC.toFixed(1)} °C`}
                />
                <MetricCard
                  label="Pressure dP"
                  value={`${res.cfd.pressureDropPa.toFixed(1)} Pa`}
                />
                <MetricCard
                  label="RK4 Traces"
                  value={`${res.rk4Lines.length} lines`}
                />
                <MetricCard
                  label="Mode (1,2)"
                  value={`${Math.round(f1)} Hz`}
                />
                <MetricCard
                  label="Mode (1,3)"
                  value={`${Math.round(res.analyticalModes[1]?.freqHz ?? 0)} Hz`}
                />
                <MetricCard
                  label="Thermal Rth"
                  value={`${res.cfd.thermalResistanceCPerW.toFixed(2)} C/W`}
                />
              </MetricGrid>
            </>
          ) : (
            <p className="text-[11px] text-destructive">{res.error}</p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
