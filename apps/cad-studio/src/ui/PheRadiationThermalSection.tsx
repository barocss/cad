import { useMemo, useState } from 'react';
import type { ChevronAngleDeg } from '@barocss/cad-cae/multiphysics';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  PHE_CHEVRON_OPTIONS,
  PHE_PRESETS,
  RAD_PRESETS,
  evaluatePhePanel,
  evaluateRadiationEnclosurePanel,
  getPhePreset,
  getRadPreset,
  type PhePresetId,
  type RadPresetId,
} from './pheRadiationPanelModel';

export function PheRadiationThermalSection() {
  // Chevron Plate-and-Frame Heat Exchanger state
  const initPhe = PHE_PRESETS[0];
  const [phePresetId, setPhePresetId] = useState<PhePresetId>(initPhe.id);
  const [pheChevron, setPheChevron] = useState<ChevronAngleDeg>(initPhe.input.chevronAngleDeg);
  const [phePlates, setPhePlates] = useState<number>(initPhe.input.activePlateCount);
  const [pheHotFlow, setPheHotFlow] = useState<number>(initPhe.input.hotStream.massFlowKgPerS);
  const [pheHotInC, setPheHotInC] = useState<number>(initPhe.input.hotStream.inletTempC);

  // Radiation View Factors & Gray Enclosure Radiosity state
  const initRad = RAD_PRESETS[0];
  const [radPresetId, setRadPresetId] = useState<RadPresetId>(initRad.id);
  const [radSizeM, setRadSizeM] = useState<number>(initRad.input.sizeM);
  const [radDistM, setRadDistM] = useState<number>(initRad.input.distanceM);
  const [radHotK, setRadHotK] = useState<number>(initRad.input.hotTempK);
  const [radColdK, setRadColdK] = useState<number>(initRad.input.coldTempK);

  const selectPhePreset = (id: PhePresetId) => {
    const p = getPhePreset(id);
    setPhePresetId(p.id);
    setPheChevron(p.input.chevronAngleDeg);
    setPhePlates(p.input.activePlateCount);
    setPheHotFlow(p.input.hotStream.massFlowKgPerS);
    setPheHotInC(p.input.hotStream.inletTempC);
  };

  const selectRadPreset = (id: RadPresetId) => {
    const p = getRadPreset(id);
    setRadPresetId(p.id);
    setRadSizeM(p.input.sizeM);
    setRadDistM(p.input.distanceM);
    setRadHotK(p.input.hotTempK);
    setRadColdK(p.input.coldTempK);
  };

  const pheRes = useMemo(() => {
    try {
      const base = getPhePreset(phePresetId).input;
      const tHotOut = base.hotStream.outletTempC ?? base.hotStream.inletTempC - 20;
      const tHotIn = Math.max(tHotOut + 4, pheHotInC);
      return evaluatePhePanel({
        ...base,
        chevronAngleDeg: pheChevron,
        activePlateCount: Math.max(6, Math.round(phePlates)),
        hotStream: {
          ...base.hotStream,
          massFlowKgPerS: Math.max(0.2, pheHotFlow),
          inletTempC: tHotIn,
        },
      });
    } catch {
      return null;
    }
  }, [phePresetId, pheChevron, phePlates, pheHotFlow, pheHotInC]);

  const radRes = useMemo(() => {
    try {
      const base = getRadPreset(radPresetId).input;
      return evaluateRadiationEnclosurePanel({
        ...base,
        sizeM: Math.max(0.05, radSizeM),
        distanceM: Math.max(0.02, radDistM),
        hotTempK: Math.max(100, radHotK),
        coldTempK: Math.max(4, Math.min(radHotK - 10, radColdK)),
      });
    } catch {
      return null;
    }
  }, [radPresetId, radSizeM, radDistM, radHotK, radColdK]);

  return (
    <div className="flex flex-col gap-2.5" data-phe-radiation-panel="true">
      <InspectorSection
        title="Chevron Plate-and-Frame HX (PHE)"
        meta={
          pheRes && (
            <Badge
              variant={pheRes.overSurfaceRatio >= 1 ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {pheRes.overSurfaceRatio >= 1
                ? `AREA ${(pheRes.overSurfaceRatio * 100).toFixed(0)}%`
                : `UNDER ${(pheRes.overSurfaceRatio * 100).toFixed(0)}%`}
            </Badge>
          )
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Plate HX Duty Preset</span>
          <NativeSelect
            aria-label="PHE Preset"
            value={phePresetId}
            onChange={e => selectPhePreset(e.target.value as PhePresetId)}
            className="h-7 text-[11px]"
          >
            {PHE_PRESETS.map(p => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Chevron Corrugation Angle β</span>
          <NativeSelect
            aria-label="PHE Chevron Angle"
            value={String(pheChevron)}
            onChange={e => setPheChevron(Number(e.target.value) as ChevronAngleDeg)}
            className="h-7 text-[11px]"
          >
            {PHE_CHEVRON_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Plates N_e</span>
            <Input
              type="number"
              min="6"
              max="400"
              step="4"
              value={phePlates}
              onChange={e => setPhePlates(Number(e.target.value) || 60)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Hot ṁ (kg/s)</span>
            <Input
              type="number"
              min="0.5"
              max="50"
              step="0.5"
              value={pheHotFlow}
              onChange={e => setPheHotFlow(Number(e.target.value) || 8)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Hot T_in (°C)</span>
            <Input
              type="number"
              min="20"
              max="180"
              step="5"
              value={pheHotInC}
              onChange={e => setPheHotInC(Number(e.target.value) || 85)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
        </div>

        {pheRes && (
          <MetricGrid>
            <MetricCard label="Heat Duty Q" value={`${pheRes.heatDutyKW.toFixed(0)} kW`} />
            <MetricCard
              label="Fouled U"
              value={`${pheRes.overallFouledUWPerM2K.toFixed(0)} W/m²K`}
            />
            <MetricCard
              label="Hot / Cold ΔP"
              value={`${pheRes.hotSide.totalPressureDropKPa.toFixed(1)} / ${pheRes.coldSide.totalPressureDropKPa.toFixed(1)} kPa`}
              wide
            />
            <MetricCard label="LMTD" value={`${pheRes.lmtdK.toFixed(1)} K`} />
            <MetricCard
              label="Req / Inst A (m²)"
              value={`${pheRes.requiredAreaM2.toFixed(1)} / ${pheRes.totalInstalledAreaM2.toFixed(1)}`}
            />
          </MetricGrid>
        )}
      </InspectorSection>

      <InspectorSection
        title="Radiation View Factors &amp; Enclosure"
        meta={
          radRes && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              F₁₂ {radRes.viewFactorF12.toFixed(3)}
            </Badge>
          )
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Diffuse Gray Enclosure Preset</span>
          <NativeSelect
            aria-label="Radiation Enclosure Preset"
            value={radPresetId}
            onChange={e => selectRadPreset(e.target.value as RadPresetId)}
            className="h-7 text-[11px]"
          >
            {RAD_PRESETS.map(p => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Size D (m)</span>
            <Input
              type="number"
              min="0.05"
              max="5"
              step="0.05"
              value={radSizeM}
              onChange={e => setRadSizeM(Number(e.target.value) || 0.6)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Gap L (m)</span>
            <Input
              type="number"
              min="0.02"
              max="5"
              step="0.05"
              value={radDistM}
              onChange={e => setRadDistM(Number(e.target.value) || 0.35)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Hot T₁ (K)</span>
            <Input
              type="number"
              min="100"
              max="2500"
              step="25"
              value={radHotK}
              onChange={e => setRadHotK(Number(e.target.value) || 1173)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Cold T₂ (K)</span>
            <Input
              type="number"
              min="4"
              max="2000"
              step="25"
              value={radColdK}
              onChange={e => setRadColdK(Number(e.target.value) || 473)}
              className="h-7 font-mono text-[11px]"
            />
          </label>
        </div>

        {radRes && (
          <MetricGrid>
            <MetricCard
              label="Net Rad Q"
              value={
                radRes.hotHeatRateW >= 1000
                  ? `${(radRes.hotHeatRateW / 1000).toFixed(2)} kW`
                  : `${radRes.hotHeatRateW.toFixed(1)} W`
              }
            />
            <MetricCard
              label="Wall Temp T₃"
              value={`${radRes.reradiatingWallTempK.toFixed(0)} K`}
            />
            <MetricCard label="View Factor F₁₂" value={radRes.viewFactorF12.toFixed(4)} />
            <MetricCard
              label="Flux q₁"
              value={`${(radRes.radiosity.surfaces[0].netHeatFluxWm2 / 1000).toFixed(2)} kW/m²`}
            />
          </MetricGrid>
        )}
      </InspectorSection>
    </div>
  );
}
