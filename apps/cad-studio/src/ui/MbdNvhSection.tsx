import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  MBD_NVH_PRESETS,
  evaluateMbdNvhPanel,
  getMbdNvhPreset,
  type MbdNvhPresetId,
} from './spectralFdtdMbdPanelModel';

export function MbdNvhSection() {
  const initMbd = MBD_NVH_PRESETS[0];
  const [presetId, setPresetId] = useState<MbdNvhPresetId>(initMbd.id);
  const [massKg, setMassKg] = useState<number>(initMbd.body.massKg);
  const [stiffKnM, setStiffKnM] = useState<number>(initMbd.body.stiffnessNPerM / 1000);
  const [dampNsM, setDampNsM] = useState<number>(initMbd.body.dampingNPerMPerS);
  const [frictionMu, setFrictionMu] = useState<number>(initMbd.body.frictionMu);

  const selectPreset = (id: MbdNvhPresetId) => {
    const p = getMbdNvhPreset(id);
    setPresetId(p.id);
    setMassKg(p.body.massKg);
    setStiffKnM(p.body.stiffnessNPerM / 1000);
    setDampNsM(p.body.dampingNPerMPerS);
    setFrictionMu(p.body.frictionMu);
  };

  const res = useMemo(() => {
    try {
      const p = getMbdNvhPreset(presetId);
      return evaluateMbdNvhPanel(
        {
          ...p.body,
          massKg: Math.max(0.5, massKg),
          stiffnessNPerM: Math.max(100, stiffKnM * 1000),
          dampingNPerMPerS: Math.max(0, dampNsM),
          frictionMu: Math.max(0, Math.min(1, frictionMu)),
        },
        p.stiffnessK,
        p.massDiagKg,
        p.radiatingAreaM2,
      );
    } catch {
      return null;
    }
  }, [presetId, massKg, stiffKnM, dampNsM, frictionMu]);

  // RK4 MBD displacement time-history polyline
  const mbdPolyline = useMemo(() => {
    if (!res || res.mbd.samples.length < 2) return null;
    const pts = res.mbd.samples;
    const maxT = Math.max(pts[pts.length - 1].timeS, 0.01);
    const maxAbsX = Math.max(...pts.map(s => Math.abs(s.positionM)), 1e-4);
    return pts
      .map(s => {
        const x = 14 + (s.timeS / maxT) * 232;
        const y = 42 - (s.positionM / maxAbsX) * 30;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [res]);

  return (
    <div className="flex flex-col gap-2.5" data-mbd-nvh-panel="true">
      <InspectorSection
        title="RK4 Multi-Body Dynamics &amp; Modal NVH"
        meta={
          res && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              f₁ {res.nvh.fundamentalHz.toFixed(1)} Hz
            </Badge>
          )
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>MBD / NVH System Preset</span>
          <NativeSelect
            aria-label="MBD NVH Preset"
            value={presetId}
            onChange={e => selectPreset(e.target.value as MbdNvhPresetId)}
            className="h-7 text-[11px]"
          >
            {MBD_NVH_PRESETS.map(p => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Mass m (kg)</span>
            <Input
              type="number"
              min="0.5"
              max="500"
              step="1"
              value={massKg}
              onChange={e => setMassKg(Number(e.target.value) || 12)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Stiffness k (kN/m)</span>
            <Input
              type="number"
              min="1"
              max="500"
              step="2"
              value={stiffKnM}
              onChange={e => setStiffKnM(Number(e.target.value) || 18)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Damping c (N·s/m)</span>
            <Input
              type="number"
              min="0"
              max="5000"
              step="20"
              value={dampNsM}
              onChange={e => setDampNsM(Number(e.target.value) || 140)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Friction μ</span>
            <Input
              type="number"
              min="0"
              max="0.8"
              step="0.02"
              value={frictionMu}
              onChange={e => setFrictionMu(Number(e.target.value) || 0.12)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
        </div>

        {mbdPolyline && res && (
          <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
            <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
              <span>RK4 Nonlinear Friction Decay x(t)</span>
              <span className="font-mono text-[9.5px] text-[var(--accent)]">
                Peak {(res.mbd.peakDisplacementM * 1000).toFixed(1)} mm
              </span>
            </div>
            <svg
              viewBox="0 0 260 84"
              className="h-[78px] w-full"
              role="img"
              aria-label="Multi-body dynamics displacement trace"
            >
              <line
                x1="14"
                y1="42"
                x2="246"
                y2="42"
                stroke="currentColor"
                strokeOpacity="0.2"
                strokeDasharray="3 3"
              />
              <polyline
                points={mbdPolyline}
                fill="none"
                stroke="var(--accent)"
                strokeWidth="1.6"
              />
            </svg>
          </div>
        )}
      </InspectorSection>

      {res && (
        <MetricGrid>
          <MetricCard
            label="FEA Peak Force"
            value={`${res.mbd.peakDynamicForceN.toFixed(0)} N`}
          />
          <MetricCard
            label="Peak Disp"
            value={`${(res.mbd.peakDisplacementM * 1000).toFixed(1)} mm`}
          />
          <MetricCard
            label="Mode 1 / 2 Hz"
            value={`${res.nvh.modes[0]?.frequencyHz.toFixed(1)} / ${res.nvh.modes[1]?.frequencyHz.toFixed(1)} Hz`}
          />
          <MetricCard
            label="Mode 1 SWL"
            value={`${res.nvh.modes[0]?.soundPowerLevelDb.toFixed(1)} dB`}
          />
        </MetricGrid>
      )}
    </div>
  );
}
