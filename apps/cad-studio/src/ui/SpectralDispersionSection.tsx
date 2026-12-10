import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  SPECTRAL_GLASS_OPTIONS,
  evaluateSpectralDispersionPanel,
  type SpectralGlassId,
} from './spectralFdtdMbdPanelModel';
import { SellmeierSpectralSection } from './SellmeierSpectralSection';

const RAY_COLORS = ['#818cf8', '#38bdf8', '#4ade80', '#facc15', '#fb923c', '#f87171'] as const;

export function SpectralDispersionSection() {
  const [dispMode, setDispMode] = useState<'cauchy' | 'sellmeier'>('cauchy');
  const [glassId, setGlassId] = useState<SpectralGlassId>('n-sf11');
  const [angleDeg, setAngleDeg] = useState<number>(42);
  const [thickMm, setThickMm] = useState<number>(25);

  const res = useMemo(() => {
    try {
      return evaluateSpectralDispersionPanel(
        glassId,
        Math.min(82, Math.max(5, angleDeg)),
        Math.max(2, thickMm),
      );
    } catch {
      return null;
    }
  }, [glassId, angleDeg, thickMm]);

  const blue = res?.samples[0];
  const red = res?.samples[res.samples.length - 1];

  return (
    <div className="flex flex-col gap-2.5" data-spectral-dispersion-panel="true">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={dispMode === 'cauchy' ? 'secondary' : 'outline'}
          onClick={() => setDispMode('cauchy')}
          data-cad-tab="optics-sub-cauchy"
        >
          Cauchy Fan
        </Button>
        <Button
          type="button"
          size="xs"
          variant={dispMode === 'sellmeier' ? 'secondary' : 'outline'}
          onClick={() => setDispMode('sellmeier')}
          data-cad-tab="optics-sub-sellmeier"
        >
          Sellmeier GPU
        </Button>
      </div>
      {dispMode === 'sellmeier' ? (
        <SellmeierSpectralSection />
      ) : (
      <>
      <InspectorSection
        title="Cauchy Spectral Dispersion &amp; Fresnel"
        meta={
          res && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              Δx {res.chromaticSpreadMM.toFixed(3)} mm
            </Badge>
          )
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Optical Glass Material</span>
          <NativeSelect
            aria-label="Optical Glass Material"
            value={glassId}
            onChange={e => setGlassId(e.target.value as SpectralGlassId)}
            className="h-7 text-[11px]"
          >
            {SPECTRAL_GLASS_OPTIONS.map(opt => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Incident θ_i (°)</span>
            <Input
              type="number"
              min="5"
              max="82"
              step="2"
              value={angleDeg}
              onChange={e => setAngleDeg(Number(e.target.value) || 42)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Slab Thick (mm)</span>
            <Input
              type="number"
              min="2"
              max="120"
              step="5"
              value={thickMm}
              onChange={e => setThickMm(Number(e.target.value) || 25)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
        </div>

        {res && (
          <div className="rounded-md border border-border/60 bg-background/40 p-1.5">
            <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
              <span>Dispersive Ray Fan (420 → 700 nm)</span>
              <span className="font-mono text-[9.5px] text-[var(--accent)]">
                Peak T = {(res.peakIrradiance * 100).toFixed(1)}%
              </span>
            </div>
            <svg
              viewBox="0 0 260 80"
              className="h-[76px] w-full"
              role="img"
              aria-label="Spectral chromatic dispersion fan"
            >
              {/* Optical glass slab */}
              <rect
                x="78"
                y="10"
                width="108"
                height="60"
                fill="var(--accent)"
                fillOpacity="0.1"
                stroke="var(--accent)"
                strokeOpacity="0.4"
              />
              {/* Incident white beam */}
              <line x1="16" y1="16" x2="78" y2="34" stroke="#f8fafc" strokeWidth="2" />
              {/* Refracted spectral rays */}
              {res.samples.map((s, idx) => {
                const spreadNorm =
                  res.chromaticSpreadMM > 1e-6 && blue
                    ? (s.sensorHitXMM - blue.sensorHitXMM) / res.chromaticSpreadMM
                    : idx / Math.max(1, res.samples.length - 1);
                const exitY = 44 + spreadNorm * 20;
                return (
                  <g key={s.wavelengthNm}>
                    <line
                      x1="78"
                      y1="34"
                      x2="186"
                      y2={exitY}
                      stroke={RAY_COLORS[idx % RAY_COLORS.length]}
                      strokeWidth="1.4"
                    />
                    <line
                      x1="186"
                      y1={exitY}
                      x2="244"
                      y2={exitY + 6}
                      stroke={RAY_COLORS[idx % RAY_COLORS.length]}
                      strokeWidth="1.2"
                      strokeOpacity="0.8"
                    />
                  </g>
                );
              })}
            </svg>
          </div>
        )}
      </InspectorSection>

      {res && blue && red && (
        <MetricGrid>
          <MetricCard label="420 nm IOR" value={blue.ior.toFixed(4)} />
          <MetricCard label="700 nm IOR" value={red.ior.toFixed(4)} />
          <MetricCard label="Spread Δx" value={`${res.chromaticSpreadMM.toFixed(3)} mm`} />
          <MetricCard
            label="Fresnel R (550)"
            value={`${((res.samples[2]?.fresnelReflectance ?? 0) * 100).toFixed(2)}%`}
          />
        </MetricGrid>
      )}
      </>
      )}
    </div>
  );
}
