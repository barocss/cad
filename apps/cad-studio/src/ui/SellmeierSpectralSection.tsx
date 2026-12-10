import { useMemo, useState } from 'react';
import type { OpticalMaterialName } from '@barocss/gpu';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateSellmeierSpectralPanel,
  SELLMEIER_MATERIALS,
  SELLMEIER_SPECTRAL_DEFAULTS,
} from './sellmeierSpectralPanelModel';

export function SellmeierSpectralSection() {
  const [material, setMaterial] = useState<Exclude<OpticalMaterialName, 'Air'>>(
    SELLMEIER_SPECTRAL_DEFAULTS.material,
  );
  const [wavelengthNm, setWavelengthNm] = useState<number>(
    SELLMEIER_SPECTRAL_DEFAULTS.wavelengthNm,
  );
  const [aoiDeg, setAoiDeg] = useState<number>(
    SELLMEIER_SPECTRAL_DEFAULTS.incidentAngleDeg,
  );

  const res = useMemo(
    () =>
      evaluateSellmeierSpectralPanel({
        material,
        wavelengthNm,
        incidentAngleDeg: aoiDeg,
      }),
    [material, wavelengthNm, aoiDeg],
  );

  const svgUri = useMemo(
    () =>
      res.spectrumSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.spectrumSvg)}`
        : '',
    [res.spectrumSvg],
  );

  return (
    <div
      className="flex flex-col gap-2.5"
      data-sellmeier-spectral-section="true"
    >
      <InspectorSection
        title="Sellmeier Dispersion &amp; Snell 3D Ray"
        meta={
          res.valid ? (
            <Badge variant="secondary" className="font-mono text-[10px]">
              n={res.nAtWavelength.toFixed(4)} · Vd {res.abbeVd.toFixed(1)}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Schott / Polymer Glass</span>
            <NativeSelect
              aria-label="Sellmeier Glass Material"
              value={material}
              onChange={(e) =>
                setMaterial(
                  e.target.value as Exclude<OpticalMaterialName, 'Air'>,
                )
              }
              className="h-7 text-[11px]"
            >
              {SELLMEIER_MATERIALS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>λ (400–700 nm)</span>
              <Input
                type="number"
                min="400"
                max="700"
                step="10"
                value={wavelengthNm}
                onChange={(e) =>
                  setWavelengthNm(
                    Math.max(400, Math.min(700, Number(e.target.value) || 588)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Incident θ_i (°)</span>
              <Input
                type="number"
                min="1"
                max="85"
                step="5"
                value={aoiDeg}
                onChange={(e) =>
                  setAoiDeg(
                    Math.max(1, Math.min(85, Number(e.target.value) || 45)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.refraction ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Index n(λ)"
                  value={res.nAtWavelength.toFixed(4)}
                />
                <MetricCard
                  label="Abbe V_d"
                  value={res.abbeVd.toFixed(1)}
                />
                <MetricCard
                  label="Refracted θ_t"
                  value={`${res.refractedAngleDeg.toFixed(2)}°`}
                />
                <MetricCard
                  label="Fresnel R"
                  value={`${(res.refraction.fresnelReflectance * 100).toFixed(2)}%`}
                />
                <MetricCard
                  label="n_F (486 nm)"
                  value={res.nF_486.toFixed(4)}
                />
                <MetricCard
                  label="n_C (656 nm)"
                  value={res.nC_656.toFixed(4)}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Sellmeier refractive index dispersion curve and Snell refraction ray"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Sellmeier spectral optics evaluation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
