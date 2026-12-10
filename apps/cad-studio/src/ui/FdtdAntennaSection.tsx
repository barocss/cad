import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  DIPOLE_ANTENNA_PATTERN,
  FDTD_PRESETS,
  evaluateFdtdPanel,
  getFdtdPreset,
  type FdtdPresetId,
} from './spectralFdtdMbdPanelModel';
import { Fdtd2dAntennaSection } from './Fdtd2dAntennaSection';

export function FdtdAntennaSection() {
  const [fdtdMode, setFdtdMode] = useState<'1d-yee' | '2d-fdtd'>('1d-yee');
  const initFdtd = FDTD_PRESETS[0];
  const [presetId, setPresetId] = useState<FdtdPresetId>(initFdtd.id);
  const [sigma, setSigma] = useState<number>(initFdtd.spec.shieldConductivitySPerM);
  const [freqGhz, setFreqGhz] = useState<number>(initFdtd.spec.sourceFrequencyGHz);

  const selectPreset = (id: FdtdPresetId) => {
    const p = getFdtdPreset(id);
    setPresetId(p.id);
    setSigma(p.spec.shieldConductivitySPerM);
    setFreqGhz(p.spec.sourceFrequencyGHz);
  };

  const fdtdRes = useMemo(() => {
    try {
      const base = getFdtdPreset(presetId).spec;
      return evaluateFdtdPanel({
        ...base,
        shieldConductivitySPerM: Math.max(1, sigma),
        sourceFrequencyGHz: Math.max(0.1, Math.min(20, freqGhz)),
      });
    } catch {
      return null;
    }
  }, [presetId, sigma, freqGhz]);

  // Dipole polar lobe polygon in 260x84 viewBox (centered at cx=60, cy=42)
  const dipolePoints = useMemo(() => {
    const cx = 60;
    const cy = 42;
    const R = 32;
    const right = DIPOLE_ANTENNA_PATTERN.map(s => {
      const th = (s.thetaDeg * Math.PI) / 180;
      const r = s.normalizedGain * R;
      return `${(cx + r * Math.sin(th)).toFixed(1)},${(cy - r * Math.cos(th)).toFixed(1)}`;
    });
    const left = [...DIPOLE_ANTENNA_PATTERN].reverse().map(s => {
      const th = (s.thetaDeg * Math.PI) / 180;
      const r = s.normalizedGain * R;
      return `${(cx - r * Math.sin(th)).toFixed(1)},${(cy - r * Math.cos(th)).toFixed(1)}`;
    });
    return [...right, ...left].join(' ');
  }, []);

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={fdtdMode === '1d-yee' ? 'secondary' : 'outline'}
          onClick={() => setFdtdMode('1d-yee')}
          data-cad-tab="fdtd-sub-1d"
        >
          1D Yee
        </Button>
        <Button
          type="button"
          size="xs"
          variant={fdtdMode === '2d-fdtd' ? 'secondary' : 'outline'}
          onClick={() => setFdtdMode('2d-fdtd')}
          data-cad-tab="fdtd-sub-2d-patch"
        >
          2D FDTD &amp; Patch
        </Button>
      </div>
      {fdtdMode === '2d-fdtd' ? (
        <Fdtd2dAntennaSection />
      ) : (
    <InspectorSection
      title="1D Yee-FDTD Maxwell &amp; Dipole Pattern"
      meta={
        fdtdRes && (
          <Badge variant="secondary" className="font-mono text-[10px]">
            FDTD SE {fdtdRes.shieldingEffectivenessDb.toFixed(1)} dB
          </Badge>
        )
      }
    >
      <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
        <span>FDTD Enclosure Wall Preset</span>
        <NativeSelect
          aria-label="FDTD Wall Preset"
          value={presetId}
          onChange={e => selectPreset(e.target.value as FdtdPresetId)}
          className="h-7 text-[11px]"
        >
          {FDTD_PRESETS.map(p => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </NativeSelect>
      </label>

      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Wall σ (S/m)</span>
          <Input
            type="number"
            min="1"
            max="1000000"
            step="50"
            value={sigma}
            onChange={e => setSigma(Number(e.target.value) || 120)}
            className="h-7 font-mono text-[11px]"
          />
        </label>
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Source f (GHz)</span>
          <Input
            type="number"
            min="0.2"
            max="20"
            step="0.2"
            value={freqGhz}
            onChange={e => setFreqGhz(Number(e.target.value) || 2.4)}
            className="h-7 font-mono text-[11px]"
          />
        </label>
      </div>

      <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
        <svg
          viewBox="0 0 260 84"
          className="h-[78px] w-full"
          role="img"
          aria-label="Half-wave dipole radiation polar lobe"
        >
          <circle cx="60" cy="42" r="32" fill="none" stroke="currentColor" strokeOpacity="0.16" />
          <line x1="60" y1="8" x2="60" y2="76" stroke="currentColor" strokeOpacity="0.2" />
          <polygon
            points={dipolePoints}
            fill="var(--accent)"
            fillOpacity="0.28"
            stroke="var(--accent)"
            strokeWidth="1.4"
          />
          <text x="98" y="28" fill="currentColor" fillOpacity="0.85" fontSize="8.5">
            Half-Wave Dipole: 2.15 dBi
          </text>
          {fdtdRes && (
            <>
              <text x="98" y="46" fill="var(--accent)" fontSize="8">
                Yee FDTD SE: {fdtdRes.shieldingEffectivenessDb.toFixed(1)} dB
              </text>
              <text x="98" y="64" fill="currentColor" fillOpacity="0.7" fontSize="7.8">
                Courant Δt = {fdtdRes.timeStepPs.toFixed(2)} ps
              </text>
            </>
          )}
        </svg>
      </div>

      {fdtdRes && (
        <MetricGrid>
          <MetricCard
            label="FDTD SE"
            value={`${fdtdRes.shieldingEffectivenessDb.toFixed(1)} dB`}
          />
          <MetricCard
            label="Courant Δt"
            value={`${fdtdRes.timeStepPs.toFixed(2)} ps`}
          />
        </MetricGrid>
      )}
    </InspectorSection>
      )}
    </div>
  );
}
