import { useEffect, useMemo, useState } from 'react';
import type { GpuCapabilities } from '@barocss/gpu/viewer';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  LBM_HEATSINK_PRESETS,
  evaluateInteractiveLbmPanel,
  getLbmHeatsinkPreset,
  probeRuntimeGpuHardware,
  type LbmHeatsinkPresetId,
} from './gpuProbeLbmPanelModel';

export function GpuProbeLbmSection() {
  const [gpuCaps, setGpuCaps] = useState<GpuCapabilities | null>(null);

  const init = LBM_HEATSINK_PRESETS[0];
  const [presetId, setPresetId] = useState<LbmHeatsinkPresetId>(init.id);
  const [finCount, setFinCount] = useState<number>(init.input.finCount);
  const [inletVelocity, setInletVelocity] = useState<number>(init.input.inletVelocityMPerS);
  const [heatLoadW, setHeatLoadW] = useState<number>(init.input.heatLoadW);
  const [ambientTempC, setAmbientTempC] = useState<number>(init.input.ambientTempC);

  useEffect(() => {
    let live = true;
    probeRuntimeGpuHardware()
      .then(caps => {
        if (live) setGpuCaps(caps);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const selectPreset = (id: LbmHeatsinkPresetId) => {
    const p = getLbmHeatsinkPreset(id);
    setPresetId(p.id);
    setFinCount(p.input.finCount);
    setInletVelocity(p.input.inletVelocityMPerS);
    setHeatLoadW(p.input.heatLoadW);
    setAmbientTempC(p.input.ambientTempC);
  };

  const lbmEval = useMemo(() => {
    try {
      const base = getLbmHeatsinkPreset(presetId).input;
      return evaluateInteractiveLbmPanel({
        ...base,
        finCount: Math.max(2, Math.min(12, Math.round(finCount))),
        inletVelocityMPerS: Math.max(0.4, Math.min(12, inletVelocity)),
        heatLoadW: Math.max(5, Math.min(250, heatLoadW)),
        ambientTempC: Math.max(0, Math.min(85, ambientTempC)),
      });
    } catch {
      return null;
    }
  }, [presetId, finCount, inletVelocity, heatLoadW, ambientTempC]);

  const svgUri = useMemo(
    () =>
      lbmEval
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(lbmEval.thermalStreamlineSvg)}`
        : '',
    [lbmEval],
  );

  const maxBufMb = gpuCaps?.limits?.maxBufferSize
    ? `${Math.round(gpuCaps.limits.maxBufferSize / (1024 * 1024))} MB`
    : 'N/A';
  const maxTexPx = gpuCaps?.limits?.maxTextureDimension2D
    ? `${gpuCaps.limits.maxTextureDimension2D} px`
    : 'N/A';

  return (
    <div className="flex flex-col gap-2.5" data-gpu-probe-lbm-section="true">
      <InspectorSection
        title="Runtime WebGPU Hardware Probe"
        meta={
          gpuCaps && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {gpuCaps.recommendedBackend.toUpperCase()}
            </Badge>
          )
        }
      >
        {gpuCaps && (
          <MetricGrid>
            <MetricCard
              label="WebGPU API / Adapter"
              value={`${gpuCaps.webgpuApi ? 'YES' : 'NO'} · ${gpuCaps.webgpuAdapter ? 'READY' : 'FALLBACK'}`}
              wide
            />
            <MetricCard
              label="WebGL2 Support"
              value={gpuCaps.webgl2 ? 'AVAILABLE' : 'NONE'}
            />
            <MetricCard label="Max Buffer" value={maxBufMb} />
            <MetricCard label="Max 2D Texture" value={maxTexPx} />
            <MetricCard
              label="Backend Route"
              value={gpuCaps.recommendedBackend.toUpperCase()}
            />
          </MetricGrid>
        )}
      </InspectorSection>

      <InspectorSection
        title="Interactive LBM Heatsink Thermal-CFD"
        meta={
          lbmEval && (
            <Badge
              variant={lbmEval.result.meetsAccuracy10Pct ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              R_th {lbmEval.result.thermalResistanceCPerW.toFixed(2)} °C/W
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Heatsink Duct Preset
            <NativeSelect
              aria-label="LBM Heatsink Duct Preset"
              value={presetId}
              onChange={e => selectPreset(e.target.value as LbmHeatsinkPresetId)}
              className="h-6 w-full text-[11px]"
            >
              {LBM_HEATSINK_PRESETS.map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Fin Count
              <Input
                type="number"
                min="2"
                max="12"
                step="1"
                value={finCount}
                onChange={e => setFinCount(Math.max(2, Number(e.target.value) || 6))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Inlet v (m/s)
              <Input
                type="number"
                min="0.4"
                max="12"
                step="0.5"
                value={inletVelocity}
                onChange={e => setInletVelocity(Math.max(0.4, Number(e.target.value) || 2.5))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Heat Load (W)
              <Input
                type="number"
                min="5"
                max="250"
                step="5"
                value={heatLoadW}
                onChange={e => setHeatLoadW(Math.max(5, Number(e.target.value) || 35))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Ambient (°C)
              <Input
                type="number"
                min="0"
                max="85"
                step="5"
                value={ambientTempC}
                onChange={e => setAmbientTempC(Math.max(0, Number(e.target.value) || 25))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>
        </div>

        {lbmEval && (
          <>
            <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
              <img
                src={svgUri}
                alt="LBM Thermal-CFD heatsink temperature field and RK4 streamlines"
                className="block w-full"
              />
            </div>
            <MetricGrid>
              <MetricCard
                label="Junction T_j"
                value={`${lbmEval.result.junctionTempC.toFixed(1)} °C`}
              />
              <MetricCard
                label="Pressure Drop ΔP"
                value={`${lbmEval.result.pressureDropPa.toFixed(1)} Pa`}
              />
              <MetricCard
                label="Peak Velocity"
                value={`${lbmEval.result.maxSpeedMPerS.toFixed(2)} m/s`}
              />
              <MetricCard
                label="RK4 Streamlines"
                value={`${lbmEval.result.streamlines.length} paths`}
              />
              <MetricCard
                label="Analytical Parity Err"
                value={`T ${lbmEval.result.junctionTempErrorPct.toFixed(1)}% · ΔP ${lbmEval.result.pressureDropErrorPct.toFixed(1)}%`}
                wide
              />
            </MetricGrid>
          </>
        )}
      </InspectorSection>
    </div>
  );
}
