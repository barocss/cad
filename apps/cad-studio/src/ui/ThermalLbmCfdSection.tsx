import { useMemo, useState } from 'react';
import type { ThermalMaterialId } from '@barocss/cad-cae/thermal';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateLbmCfd2D,
  evaluateThermal3D,
  LBM_CFD_DEFAULTS,
  LBM_OBSTACLE_PRESETS,
  THERMAL_3D_DEFAULTS,
  THERMAL_3D_PRESETS,
  THERMAL_MATERIAL_OPTIONS,
  type LbmFieldView,
  type LbmPresetId,
  type ThermalCfdMode,
  type ThermalPresetId,
} from './thermalLbmCfdPanelModel';

export function ThermalLbmCfdSection() {
  const [mode, setMode] = useState<ThermalCfdMode>('thermal-3d');

  // 3D Conduction state
  const [thermalPresetId, setThermalPresetId] = useState<ThermalPresetId>(
    THERMAL_3D_DEFAULTS.presetId,
  );
  const [material, setMaterial] = useState<ThermalMaterialId>(
    THERMAL_3D_DEFAULTS.material,
  );
  const [powerW, setPowerW] = useState(THERMAL_3D_DEFAULTS.powerW);
  const [convH, setConvH] = useState(THERMAL_3D_DEFAULTS.convH);
  const [ambientC, setAmbientC] = useState(THERMAL_3D_DEFAULTS.ambientC);

  // 2D LBM CFD state
  const [lbmPresetId, setLbmPresetId] = useState<LbmPresetId>(
    LBM_CFD_DEFAULTS.presetId,
  );
  const [inletU, setInletU] = useState(LBM_CFD_DEFAULTS.inletVelocityLU);
  const [viscosity, setViscosity] = useState(LBM_CFD_DEFAULTS.viscosityLU);
  const [steps, setSteps] = useState(LBM_CFD_DEFAULTS.steps);
  const [field, setField] = useState<LbmFieldView>(LBM_CFD_DEFAULTS.field);
  const [showWgsl, setShowWgsl] = useState(false);

  const selectThermalPreset = (id: ThermalPresetId) => {
    setThermalPresetId(id);
    const p = THERMAL_3D_PRESETS.find((x) => x.id === id);
    if (p) {
      setMaterial(p.material);
      setPowerW(p.defaultPowerW);
      setConvH(p.defaultConvH);
      setAmbientC(p.ambientC);
    }
  };

  const selectLbmPreset = (id: LbmPresetId) => {
    setLbmPresetId(id);
    const p = LBM_OBSTACLE_PRESETS.find((x) => x.id === id);
    if (p) {
      setInletU(p.defaultInletU);
      setViscosity(p.defaultViscosity);
    }
  };

  const thermalRes = useMemo(
    () =>
      mode === 'thermal-3d'
        ? evaluateThermal3D({
            presetId: thermalPresetId,
            material,
            powerW,
            convH,
            ambientC,
          })
        : null,
    [mode, thermalPresetId, material, powerW, convH, ambientC],
  );

  const lbmRes = useMemo(
    () =>
      mode === 'lbm-cfd'
        ? evaluateLbmCfd2D({
            presetId: lbmPresetId,
            inletVelocityLU: inletU,
            viscosityLU: viscosity,
            steps,
            field,
          })
        : null,
    [mode, lbmPresetId, inletU, viscosity, steps, field],
  );

  const thermalSvgUri = useMemo(
    () =>
      thermalRes?.sliceSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(thermalRes.sliceSvg)}`
        : '',
    [thermalRes?.sliceSvg],
  );

  const lbmSvgUri = useMemo(
    () =>
      lbmRes?.fieldSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(lbmRes.fieldSvg)}`
        : '',
    [lbmRes?.fieldSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-thermal-lbm-cfd-section="true">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={mode === 'thermal-3d' ? 'secondary' : 'outline'}
          onClick={() => setMode('thermal-3d')}
          data-cad-tab="solver-thermal-3d"
        >
          3D Thermal FEA
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'lbm-cfd' ? 'secondary' : 'outline'}
          onClick={() => setMode('lbm-cfd')}
          data-cad-tab="solver-lbm-cfd"
        >
          2D LBM CFD
        </Button>
      </div>

      {mode === 'thermal-3d' ? (
        <InspectorSection
          title="3D Finite-Volume Thermal Conduction"
          meta={
            thermalRes?.result && (
              <Badge
                variant={
                  thermalRes.result.maxTempC <= 105 ? 'secondary' : 'destructive'
                }
                className="font-mono text-[10px]"
              >
                {thermalRes.result.maxTempC <= 105 ? 'THERMAL OK' : 'HOTSPOT'}
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Thermal Domain Preset</span>
              <NativeSelect
                aria-label="Thermal 3D Preset"
                value={thermalPresetId}
                onChange={(e) =>
                  selectThermalPreset(e.target.value as ThermalPresetId)
                }
                className="h-7 text-[11px]"
              >
                {THERMAL_3D_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Conductive Material</span>
              <NativeSelect
                aria-label="Thermal Material"
                value={material}
                onChange={(e) => setMaterial(e.target.value as ThermalMaterialId)}
                className="h-7 text-[11px]"
              >
                {THERMAL_MATERIAL_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Heat (W)</span>
                <Input
                  type="number"
                  min="0.2"
                  max="500"
                  step="2"
                  value={powerW}
                  onChange={(e) =>
                    setPowerW(
                      Math.max(0.2, Math.min(500, Number(e.target.value) || 24)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>h (W/m²K)</span>
                <Input
                  type="number"
                  min="2"
                  max="2000"
                  step="5"
                  value={convH}
                  onChange={(e) =>
                    setConvH(
                      Math.max(2, Math.min(2000, Number(e.target.value) || 45)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Tamb (°C)</span>
                <Input
                  type="number"
                  min="-20"
                  max="120"
                  step="5"
                  value={ambientC}
                  onChange={(e) =>
                    setAmbientC(
                      Math.max(-20, Math.min(120, Number(e.target.value) || 25)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {thermalRes?.valid && thermalRes.result ? (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Peak Temp"
                    value={`${thermalRes.result.maxTempC.toFixed(1)} °C`}
                  />
                  <MetricCard
                    label="ΔT Rise"
                    value={`+${thermalRes.deltaTC.toFixed(1)} K`}
                  />
                  <MetricCard
                    label="Rth (θJA)"
                    value={`${thermalRes.thermalResistanceKPerW.toFixed(2)} K/W`}
                  />
                  <MetricCard
                    label="Peak Flux"
                    value={`${(thermalRes.result.maxHeatFluxWPerM2 / 1000).toFixed(1)} kW/m²`}
                  />
                </MetricGrid>

                {thermalSvgUri && (
                  <img
                    src={thermalSvgUri}
                    alt="3D thermal conduction Z-mid slice heatmap"
                    className="w-full rounded border border-border/60 bg-[#0f172a]"
                  />
                )}
              </>
            ) : (
              <p className="m-0 text-[11px] text-destructive">
                {thermalRes?.error ?? 'Thermal conduction solve failed.'}
              </p>
            )}
          </div>
        </InspectorSection>
      ) : (
        <InspectorSection
          title="2D D2Q9 Lattice Boltzmann Fluid CFD"
          meta={
            lbmRes?.result && (
              <Badge variant="secondary" className="font-mono text-[10px]">
                Re {lbmRes.result.reynoldsNumber.toFixed(0)}
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Flow Channel Geometry</span>
              <NativeSelect
                aria-label="LBM Obstacle Preset"
                value={lbmPresetId}
                onChange={(e) => selectLbmPreset(e.target.value as LbmPresetId)}
                className="h-7 text-[11px]"
              >
                {LBM_OBSTACLE_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Inlet u</span>
                <Input
                  type="number"
                  min="0.01"
                  max="0.15"
                  step="0.01"
                  value={inletU}
                  onChange={(e) =>
                    setInletU(
                      Math.max(0.01, Math.min(0.15, Number(e.target.value) || 0.08)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>ν (LU)</span>
                <Input
                  type="number"
                  min="0.008"
                  max="0.12"
                  step="0.005"
                  value={viscosity}
                  onChange={(e) =>
                    setViscosity(
                      Math.max(0.008, Math.min(0.12, Number(e.target.value) || 0.02)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Steps</span>
                <Input
                  type="number"
                  min="40"
                  max="400"
                  step="20"
                  value={steps}
                  onChange={(e) =>
                    setSteps(
                      Math.max(40, Math.min(400, Number(e.target.value) || 180)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1">
              <Button
                type="button"
                size="xs"
                variant={field === 'speed' ? 'secondary' : 'outline'}
                onClick={() => setField('speed')}
              >
                Velocity |u|
              </Button>
              <Button
                type="button"
                size="xs"
                variant={field === 'vorticity' ? 'secondary' : 'outline'}
                onClick={() => setField('vorticity')}
              >
                Vorticity ω
              </Button>
            </div>

            {lbmRes?.valid && lbmRes.result ? (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Max Speed"
                    value={`${lbmRes.result.maxSpeedLU.toFixed(3)} LU`}
                  />
                  <MetricCard
                    label="Drag Force"
                    value={lbmRes.result.obstacleDragLU.toFixed(4)}
                  />
                  <MetricCard
                    label="ΔP Drop"
                    value={lbmRes.result.pressureDropLU.toFixed(4)}
                  />
                  <MetricCard
                    label="BGK τ"
                    value={lbmRes.result.relaxationTau.toFixed(3)}
                  />
                </MetricGrid>

                {lbmSvgUri && (
                  <img
                    src={lbmSvgUri}
                    alt="2D D2Q9 LBM CFD velocity and vorticity field"
                    className="w-full rounded border border-border/60 bg-[#0f172a]"
                  />
                )}

                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setShowWgsl((v) => !v)}
                  className="w-full"
                >
                  {showWgsl
                    ? 'Hide WebGPU WGSL Kernel'
                    : `Inspect WebGPU WGSL (${lbmRes.wgslChars} chars)`}
                </Button>

                {showWgsl && (
                  <pre className="m-0 max-h-28 overflow-auto rounded border border-border/60 bg-[#0f172a] p-1.5 font-mono text-[9.5px] leading-snug text-[#cbd5e1]">
                    {lbmRes.wgslSnippet}
                  </pre>
                )}
              </>
            ) : (
              <p className="m-0 text-[11px] text-destructive">
                {lbmRes?.error ?? 'LBM CFD simulation failed.'}
              </p>
            )}
          </div>
        </InspectorSection>
      )}
    </div>
  );
}
