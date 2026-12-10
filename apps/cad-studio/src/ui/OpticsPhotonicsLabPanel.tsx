import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  DockTab,
  DockTabs,
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  COATING_PRESETS,
  LENS_SYSTEM_PRESETS,
  evaluateCoatingPanel,
  evaluateLensSystemPanel,
  getCoatingPreset,
  getLensPreset,
  type CoatingPresetId,
  type LensPresetId,
} from './opticsPhotonicsPanelModel';
import { SpectralDispersionSection } from './SpectralDispersionSection';

export interface OpticsPhotonicsLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type OpticsTab = 'abcd-lens' | 'thin-film' | 'dispersion';

export function OpticsPhotonicsLabPanel(_props: OpticsPhotonicsLabPanelProps) {
  const [tab, setTab] = useState<OpticsTab>('abcd-lens');

  // Paraxial ABCD Lens state
  const initLens = LENS_SYSTEM_PRESETS[0];
  const [lensPresetId, setLensPresetId] = useState<LensPresetId>(initLens.id);
  const [firstRadiusMm, setFirstRadiusMm] = useState<number>(initLens.surfaces[0].radiusMm ?? 50);
  const [centerThickMm, setCenterThickMm] = useState<number>(initLens.surfaces[0].thicknessToNextMm);
  const [pupilDiaMm, setPupilDiaMm] = useState<number>(initLens.entrancePupilDiameterMm);
  const [objDistMm, setObjDistMm] = useState<number>(initLens.objectDistanceMm);

  // Thin-Film TMM state
  const initCoat = COATING_PRESETS[0];
  const [coatPresetId, setCoatPresetId] = useState<CoatingPresetId>(initCoat.id);
  const [designWlNm, setDesignWlNm] = useState<number>(initCoat.designWavelengthNm);
  const [aoiDeg, setAoiDeg] = useState<number>(initCoat.incidenceAngleDeg);
  const [dbrPairs, setDbrPairs] = useState<number>(initCoat.dbrPairs);

  const selectLensPreset = (id: LensPresetId) => {
    const p = getLensPreset(id);
    setLensPresetId(p.id);
    setFirstRadiusMm(p.surfaces[0].radiusMm ?? 50);
    setCenterThickMm(p.surfaces[0].thicknessToNextMm);
    setPupilDiaMm(p.entrancePupilDiameterMm);
    setObjDistMm(p.objectDistanceMm);
  };

  const selectCoatPreset = (id: CoatingPresetId) => {
    const p = getCoatingPreset(id);
    setCoatPresetId(p.id);
    setDesignWlNm(p.designWavelengthNm);
    setAoiDeg(p.incidenceAngleDeg);
    setDbrPairs(p.dbrPairs);
  };

  const lensEval = useMemo(() => {
    try {
      return evaluateLensSystemPanel(
        lensPresetId,
        Math.abs(firstRadiusMm) < 5 ? 5 : firstRadiusMm,
        Math.max(0.5, centerThickMm),
        Math.max(2, pupilDiaMm),
        Math.max(10, objDistMm),
      );
    } catch {
      return null;
    }
  }, [lensPresetId, firstRadiusMm, centerThickMm, pupilDiaMm, objDistMm]);

  const lensSvgUri = useMemo(
    () =>
      lensEval
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(lensEval.rayDiagramSvg)}`
        : '',
    [lensEval],
  );

  const coatEval = useMemo(() => {
    try {
      return evaluateCoatingPanel(
        coatPresetId,
        Math.max(250, designWlNm),
        Math.min(85, Math.max(0, aoiDeg)),
        Math.max(1, Math.min(14, Math.round(dbrPairs))),
      );
    } catch {
      return null;
    }
  }, [coatPresetId, designWlNm, aoiDeg, dbrPairs]);

  const coatSvgUri = useMemo(
    () =>
      coatEval
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(coatEval.spectrumSvg)}`
        : '',
    [coatEval],
  );

  const activeCoatPreset = getCoatingPreset(coatPresetId);

  return (
    <div className="flex flex-col gap-2.5" data-optics-photonics-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'abcd-lens'}
          onClick={() => setTab('abcd-lens')}
          cadTabId="optics-abcd-lens"
        >
          ABCD Lens
        </DockTab>
        <DockTab
          active={tab === 'thin-film'}
          onClick={() => setTab('thin-film')}
          cadTabId="optics-thin-film"
        >
          Thin-Film TMM
        </DockTab>
        <DockTab
          active={tab === 'dispersion'}
          onClick={() => setTab('dispersion')}
          cadTabId="optics-dispersion"
        >
          Dispersion
        </DockTab>
      </DockTabs>

      {tab === 'abcd-lens' ? (
        <div className="flex flex-col gap-2.5" data-optics-abcd-panel="true">
          <InspectorSection
            title="Paraxial ABCD Lens System"
            meta={
              lensEval && (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  f/{lensEval.result.fNumber.toFixed(2)} · NA {lensEval.result.numericalAperture.toFixed(2)}
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Lens System Preset</span>
              <NativeSelect
                aria-label="Lens System Preset"
                value={lensPresetId}
                onChange={e => selectLensPreset(e.target.value as LensPresetId)}
                className="h-7 text-[11px]"
              >
                {LENS_SYSTEM_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Front R₁ (mm)</span>
                <Input
                  type="number"
                  min="10"
                  step="2"
                  value={firstRadiusMm}
                  onChange={e => setFirstRadiusMm(Number(e.target.value) || 50)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Center t (mm)</span>
                <Input
                  type="number"
                  min="1"
                  step="0.5"
                  value={centerThickMm}
                  onChange={e => setCenterThickMm(Math.max(1, Number(e.target.value) || 5))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Pupil Ø (mm)</span>
                <Input
                  type="number"
                  min="2"
                  step="2"
                  value={pupilDiaMm}
                  onChange={e => setPupilDiaMm(Math.max(2, Number(e.target.value) || 20))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Object s₀ (mm)</span>
                <Input
                  type="number"
                  min="20"
                  step="10"
                  value={objDistMm}
                  onChange={e => setObjDistMm(Math.max(20, Number(e.target.value) || 150))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {lensEval && (
              <>
                <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
                  <img
                    src={lensSvgUri}
                    alt="Paraxial ABCD optical lens system ray trace"
                    className="block w-full"
                  />
                </div>
                <MetricGrid>
                  <MetricCard
                    label="EFL / BFL"
                    value={`${lensEval.result.effectiveFocalLengthMm.toFixed(1)} / ${lensEval.result.backFocalLengthMm.toFixed(1)} mm`}
                    wide
                  />
                  <MetricCard
                    label="Optical Power"
                    value={`${lensEval.result.opticalPowerDiopters.toFixed(2)} D`}
                  />
                  <MetricCard
                    label="Petzval R_P"
                    value={
                      Number.isFinite(lensEval.result.petzvalRadiusMm)
                        ? `${lensEval.result.petzvalRadiusMm.toFixed(0)} mm`
                        : 'Flat'
                    }
                  />
                  <MetricCard
                    label="Image s'_i"
                    value={
                      lensEval.result.imageDistanceFromLastVertexMm !== null
                        ? `${lensEval.result.imageDistanceFromLastVertexMm.toFixed(1)} mm`
                        : '—'
                    }
                  />
                  <MetricCard
                    label="Magnification m"
                    value={
                      lensEval.result.lateralMagnification !== null
                        ? `${lensEval.result.lateralMagnification.toFixed(2)}×`
                        : '—'
                    }
                  />
                </MetricGrid>
              </>
            )}
          </InspectorSection>
        </div>
      ) : tab === 'thin-film' ? (
        <div className="flex flex-col gap-2.5" data-optics-thin-film-panel="true">
          <InspectorSection
            title="Multilayer Thin-Film Coating (TMM)"
            meta={
              coatEval && (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  R {(coatEval.atDesign.reflectanceUnpolarized * 100).toFixed(2)}% · {coatEval.layers.length}L
                </Badge>
              )
            }
          >
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Coating Stack Preset</span>
              <NativeSelect
                aria-label="Coating Stack Preset"
                value={coatPresetId}
                onChange={e => selectCoatPreset(e.target.value as CoatingPresetId)}
                className="h-7 text-[11px]"
              >
                {COATING_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>λ₀ (nm)</span>
                <Input
                  type="number"
                  min="250"
                  max="2000"
                  step="10"
                  value={designWlNm}
                  onChange={e => setDesignWlNm(Math.max(250, Number(e.target.value) || 550))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>AOI (°)</span>
                <Input
                  type="number"
                  min="0"
                  max="80"
                  step="5"
                  value={aoiDeg}
                  onChange={e => setAoiDeg(Math.min(80, Math.max(0, Number(e.target.value) || 0)))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                <span>{activeCoatPreset.kind === 'dbr' ? 'DBR Pairs' : 'Layers'}</span>
                <Input
                  type="number"
                  min="1"
                  max="14"
                  step="1"
                  disabled={activeCoatPreset.kind !== 'dbr'}
                  value={activeCoatPreset.kind === 'dbr' ? dbrPairs : coatEval?.layers.length ?? 1}
                  onChange={e => setDbrPairs(Math.max(1, Math.min(14, Number(e.target.value) || 6)))}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {coatEval && (
              <>
                <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
                  <img
                    src={coatSvgUri}
                    alt="Multilayer dielectric thin-film reflectance spectrum"
                    className="block w-full"
                  />
                </div>
                <MetricGrid>
                  <MetricCard
                    label="R / T at λ₀"
                    value={`${(coatEval.atDesign.reflectanceUnpolarized * 100).toFixed(2)}% / ${(coatEval.atDesign.transmittanceUnpolarized * 100).toFixed(2)}%`}
                    wide
                  />
                  <MetricCard
                    label="R_TE / R_TM"
                    value={`${(coatEval.atDesign.reflectanceTE * 100).toFixed(1)}% / ${(coatEval.atDesign.reflectanceTM * 100).toFixed(1)}%`}
                  />
                  <MetricCard
                    label="Band Mean R"
                    value={`${(coatEval.spectrum.meanReflectanceUnpolarized * 100).toFixed(1)}%`}
                  />
                  <MetricCard
                    label="Min R @ λ"
                    value={`${(coatEval.spectrum.minReflectanceUnpolarized * 100).toFixed(2)}% (${coatEval.spectrum.wavelengthAtMinReflectanceNm.toFixed(0)} nm)`}
                    wide
                  />
                </MetricGrid>
              </>
            )}
          </InspectorSection>
        </div>
      ) : (
        <SpectralDispersionSection />
      )}
    </div>
  );
}
