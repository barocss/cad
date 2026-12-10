import { useMemo, useState } from 'react';
import type { HeatExchangerArrangement } from '@barocss/cad-cae/multiphysics';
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
  evaluateHxNtu,
  evaluateThermalNet,
  HX_NTU_ARRANGEMENTS,
  HX_NTU_DEFAULTS,
  THERMAL_NET_DEFAULTS,
  THERMAL_NET_PRESETS,
  type ThermalNtuMode,
} from './thermalNtuNetPanelModel';

export function ThermalNtuNetSection() {
  const [mode, setMode] = useState<ThermalNtuMode>('rth-network');

  // Thermal resistance network state
  const [presetId, setPresetId] = useState(THERMAL_NET_DEFAULTS.presetId);
  const [loadAW, setLoadAW] = useState(THERMAL_NET_DEFAULTS.loadAW);
  const [loadBW, setLoadBW] = useState(THERMAL_NET_DEFAULTS.loadBW);
  const [timR, setTimR] = useState(THERMAL_NET_DEFAULTS.timR);
  const [sinkR, setSinkR] = useState(THERMAL_NET_DEFAULTS.sinkR);
  const [ambientC, setAmbientC] = useState(THERMAL_NET_DEFAULTS.ambientC);

  // HX e-NTU state
  const [arrangement, setArrangement] = useState<HeatExchangerArrangement>(
    HX_NTU_DEFAULTS.arrangement,
  );
  const [hotInC, setHotInC] = useState(HX_NTU_DEFAULTS.hotInC);
  const [coldInC, setColdInC] = useState(HX_NTU_DEFAULTS.coldInC);
  const [uVal, setUVal] = useState(HX_NTU_DEFAULTS.uValueWPerM2K);
  const [areaM2, setAreaM2] = useState(HX_NTU_DEFAULTS.areaM2);

  const selectNetPreset = (id: typeof THERMAL_NET_DEFAULTS.presetId) => {
    setPresetId(id);
    const p = THERMAL_NET_PRESETS.find((x) => x.id === id);
    if (p) {
      setLoadAW(p.loadAW);
      setLoadBW(p.loadBW);
      setTimR(p.timR);
      setSinkR(p.sinkR);
      setAmbientC(p.ambientC);
    }
  };

  const netRes = useMemo(
    () =>
      mode === 'rth-network'
        ? evaluateThermalNet({ presetId, loadAW, loadBW, timR, sinkR, ambientC })
        : null,
    [mode, presetId, loadAW, loadBW, timR, sinkR, ambientC],
  );

  const ntuRes = useMemo(
    () =>
      mode === 'hx-ntu'
        ? evaluateHxNtu({
            arrangement,
            hotInC,
            coldInC,
            hotCapWPerK: HX_NTU_DEFAULTS.hotCapWPerK,
            coldCapWPerK: HX_NTU_DEFAULTS.coldCapWPerK,
            uValueWPerM2K: uVal,
            areaM2,
          })
        : null,
    [mode, arrangement, hotInC, coldInC, uVal, areaM2],
  );

  const netUri = useMemo(
    () =>
      netRes?.networkSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(netRes.networkSvg)}`
        : '',
    [netRes?.networkSvg],
  );

  const ntuUri = useMemo(
    () =>
      ntuRes?.curveSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(ntuRes.curveSvg)}`
        : '',
    [ntuRes?.curveSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-thermal-ntu-net-section="true">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={mode === 'rth-network' ? 'secondary' : 'outline'}
          onClick={() => setMode('rth-network')}
          data-cad-tab="hx-ntu-rth-net"
        >
          Rth Network
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'hx-ntu' ? 'secondary' : 'outline'}
          onClick={() => setMode('hx-ntu')}
          data-cad-tab="hx-ntu-curve"
        >
          ε-NTU Rating
        </Button>
      </div>

      {mode === 'rth-network' ? (
        <InspectorSection
          title="Multi-Node Thermal Resistance Network"
          meta={
            netRes?.result && (
              <Badge
                variant={
                  netRes.result.passesAllThermalLimits
                    ? 'secondary'
                    : 'destructive'
                }
                className="font-mono text-[10px]"
              >
                {netRes.result.passesAllThermalLimits ? 'LIMITS OK' : 'OVER Tj'}
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Module Topology Preset</span>
              <NativeSelect
                aria-label="Thermal Network Preset"
                value={presetId}
                onChange={(e) =>
                  selectNetPreset(
                    e.target.value as typeof THERMAL_NET_DEFAULTS.presetId,
                  )
                }
                className="h-7 text-[11px]"
              >
                {THERMAL_NET_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Die A (W)</span>
                <Input
                  type="number"
                  min="1"
                  max="500"
                  step="5"
                  value={loadAW}
                  onChange={(e) =>
                    setLoadAW(
                      Math.max(1, Math.min(500, Number(e.target.value) || 65)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Die B (W)</span>
                <Input
                  type="number"
                  min="1"
                  max="500"
                  step="5"
                  value={loadBW}
                  onChange={(e) =>
                    setLoadBW(
                      Math.max(1, Math.min(500, Number(e.target.value) || 45)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Rsink K/W</span>
                <Input
                  type="number"
                  min="0.05"
                  max="5"
                  step="0.05"
                  value={sinkR}
                  onChange={(e) =>
                    setSinkR(
                      Math.max(0.05, Math.min(5, Number(e.target.value) || 0.35)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {netRes?.valid && netRes.result ? (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Max Junction"
                    value={`${netRes.result.maxTemperatureC.toFixed(1)} °C`}
                  />
                  <MetricCard
                    label="Total Load"
                    value={`${netRes.result.totalAppliedHeatW.toFixed(0)} W`}
                  />
                </MetricGrid>

                {netUri && (
                  <img
                    src={netUri}
                    alt="Multi-node thermal resistance network nodal temperatures"
                    className="w-full rounded border border-border/60 bg-[#0f172a]"
                  />
                )}
              </>
            ) : (
              <p className="m-0 text-[11px] text-destructive">
                {netRes?.error ?? 'Thermal network solve failed.'}
              </p>
            )}
          </div>
        </InspectorSection>
      ) : (
        <InspectorSection
          title="Heat Exchanger ε-NTU Forward Rating"
          meta={
            ntuRes?.result && (
              <Badge variant="secondary" className="font-mono text-[10px]">
                ε {(ntuRes.result.effectiveness * 100).toFixed(1)}%
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Flow Arrangement</span>
              <NativeSelect
                aria-label="HX NTU Arrangement"
                value={arrangement}
                onChange={(e) =>
                  setArrangement(e.target.value as HeatExchangerArrangement)
                }
                className="h-7 text-[11px]"
              >
                {HX_NTU_ARRANGEMENTS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Th,in (°C)</span>
                <Input
                  type="number"
                  min="20"
                  max="350"
                  step="5"
                  value={hotInC}
                  onChange={(e) => setHotInC(Number(e.target.value) || 92)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Tc,in (°C)</span>
                <Input
                  type="number"
                  min="-20"
                  max="150"
                  step="2"
                  value={coldInC}
                  onChange={(e) => setColdInC(Number(e.target.value) || 24)}
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>U (W/m²K)</span>
                <Input
                  type="number"
                  min="10"
                  max="10000"
                  step="50"
                  value={uVal}
                  onChange={(e) =>
                    setUVal(
                      Math.max(10, Math.min(10000, Number(e.target.value) || 850)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Area (m²)</span>
                <Input
                  type="number"
                  min="0.1"
                  max="100"
                  step="0.5"
                  value={areaM2}
                  onChange={(e) =>
                    setAreaM2(
                      Math.max(0.1, Math.min(100, Number(e.target.value) || 4.5)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {ntuRes?.valid && ntuRes.result ? (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Actual Duty"
                    value={`${(ntuRes.result.actualHeatDutyW / 1000).toFixed(1)} kW`}
                  />
                  <MetricCard
                    label="NTU / Cr"
                    value={`${ntuRes.result.ntu.toFixed(2)} · ${ntuRes.result.capacityRatioCr.toFixed(2)}`}
                  />
                  <MetricCard
                    label="Hot Outlet"
                    value={`${ntuRes.result.hotOutletTempC.toFixed(1)} °C`}
                  />
                  <MetricCard
                    label="Cold Outlet"
                    value={`${ntuRes.result.coldOutletTempC.toFixed(1)} °C`}
                  />
                </MetricGrid>

                {ntuUri && (
                  <img
                    src={ntuUri}
                    alt="Heat exchanger effectiveness-NTU operating curve"
                    className="w-full rounded border border-border/60 bg-[#0f172a]"
                  />
                )}
              </>
            ) : (
              <p className="m-0 text-[11px] text-destructive">
                {ntuRes?.error ?? 'HX NTU analysis failed.'}
              </p>
            )}
          </div>
        </InspectorSection>
      )}
    </div>
  );
}
