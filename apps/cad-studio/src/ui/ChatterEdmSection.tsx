import { useMemo, useState } from 'react';
import type { EdmWorkpieceMaterial } from '@barocss/cad-cae/manufacturing';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  CHATTER_EDM_DEFAULTS,
  CHATTER_EDM_PRESETS,
  EDM_MATERIAL_OPTIONS,
  evaluateChatterEdmPanel,
  getChatterEdmPreset,
  type ChatterEdmPresetId,
} from './chatterEdmPanelModel';

export function ChatterEdmSection() {
  const [presetId, setPresetId] = useState<ChatterEdmPresetId>(
    CHATTER_EDM_DEFAULTS.presetId,
  );
  const [fnHz, setFnHz] = useState<number>(
    CHATTER_EDM_DEFAULTS.naturalFrequencyHz,
  );
  const [zeta, setZeta] = useState<number>(CHATTER_EDM_DEFAULTS.dampingRatio);
  const [kMN, setKMN] = useState<number>(
    CHATTER_EDM_DEFAULTS.modalStiffnessMNPerM,
  );
  const [flutes, setFlutes] = useState<number>(CHATTER_EDM_DEFAULTS.fluteCount);
  const [edmMat, setEdmMat] = useState<EdmWorkpieceMaterial>(
    CHATTER_EDM_DEFAULTS.edmMaterial,
  );
  const [edmCurrentA, setEdmCurrentA] = useState<number>(
    CHATTER_EDM_DEFAULTS.peakCurrentA,
  );
  const [edmVolMM3, setEdmVolMM3] = useState<number>(
    CHATTER_EDM_DEFAULTS.cavityVolumeMM3,
  );

  const selectPreset = (id: ChatterEdmPresetId) => {
    const p = getChatterEdmPreset(id);
    setPresetId(p.id);
    setFnHz(p.naturalFrequencyHz);
    setZeta(p.dampingRatio);
    setKMN(p.modalStiffnessMNPerM);
    setFlutes(p.fluteCount);
    setEdmMat(p.edmMaterial);
    setEdmCurrentA(p.peakCurrentA);
    setEdmVolMM3(p.cavityVolumeMM3);
  };

  const res = useMemo(
    () =>
      evaluateChatterEdmPanel({
        presetId,
        naturalFrequencyHz: fnHz,
        dampingRatio: zeta,
        modalStiffnessMNPerM: kMN,
        fluteCount: flutes,
        edmMaterial: edmMat,
        peakCurrentA: edmCurrentA,
        cavityVolumeMM3: edmVolMM3,
      }),
    [presetId, fnHz, zeta, kMN, flutes, edmMat, edmCurrentA, edmVolMM3],
  );

  const svgUri = useMemo(
    () =>
      res.sldSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.sldSvg)}`
        : '',
    [res.sldSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-chatter-edm-section="true">
      <InspectorSection
        title="Milling Chatter SLD &amp; Die-Sinker EDM"
        meta={
          res.valid && res.sld ? (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {Math.round(res.sld.sweetSpotRpm)} RPM ·{' '}
              {res.sld.sweetSpotCriticalDepthMM.toFixed(1)} mm
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Machining &amp; EDM Preset</span>
            <NativeSelect
              aria-label="Chatter and EDM Preset"
              value={presetId}
              onChange={(e) =>
                selectPreset(e.target.value as ChatterEdmPresetId)
              }
              className="h-7 text-[11px]"
            >
              {CHATTER_EDM_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Tool fn (Hz)</span>
              <Input
                type="number"
                min="200"
                step="50"
                value={fnHz}
                onChange={(e) => setFnHz(Math.max(200, Number(e.target.value) || 800))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Stiff k (MN/m)</span>
              <Input
                type="number"
                min="1"
                step="1"
                value={kMN}
                onChange={(e) => setKMN(Math.max(1, Number(e.target.value) || 8))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Damping ζ</span>
              <Input
                type="number"
                min="0.01"
                max="0.2"
                step="0.005"
                value={zeta}
                onChange={(e) => setZeta(Math.max(0.01, Number(e.target.value) || 0.03))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Flutes z</span>
              <Input
                type="number"
                min="1"
                max="8"
                step="1"
                value={flutes}
                onChange={(e) => setFlutes(Math.max(1, Number(e.target.value) || 3))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>EDM Workpiece Alloy</span>
            <NativeSelect
              aria-label="EDM Workpiece Alloy"
              value={edmMat}
              onChange={(e) => setEdmMat(e.target.value as EdmWorkpieceMaterial)}
              className="h-7 text-[11px]"
            >
              {EDM_MATERIAL_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>EDM Peak I_p (A)</span>
              <Input
                type="number"
                min="2"
                step="4"
                value={edmCurrentA}
                onChange={(e) => setEdmCurrentA(Math.max(2, Number(e.target.value) || 16))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Cavity Vol (mm³)</span>
              <Input
                type="number"
                min="100"
                step="500"
                value={edmVolMM3}
                onChange={(e) => setEdmVolMM3(Math.max(100, Number(e.target.value) || 2000))}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.sld && res.edm ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Sweet-Spot RPM"
                  value={`${Math.round(res.sld.sweetSpotRpm)} RPM`}
                />
                <MetricCard
                  label="Max Stable ap"
                  value={`${res.sld.sweetSpotCriticalDepthMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="Uncond. b_min"
                  value={`${res.sld.unconditionalStableDepthMM.toFixed(2)} mm`}
                />
                <MetricCard
                  label="EDM Burn Time"
                  value={`${res.edm.estimatedBurnTimeMin.toFixed(1)} min`}
                />
                <MetricCard
                  label="EDM MRR / Ra"
                  value={`${res.edm.volumetricMrrMM3PerMin.toFixed(1)} · ${res.edm.estimatedRaUm.toFixed(1)} µm`}
                />
                <MetricCard
                  label="Overcut / Wear"
                  value={`${(res.edm.sparkGapOvercutMM * 1000).toFixed(0)} µm · ${res.edm.electrodeWearVolumeMM3.toFixed(0)} mm³`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="CNC milling chatter stability lobe diagram"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Chatter/EDM evaluation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
