import { useMemo, useState } from 'react';
import type { IndustrialGasId } from '@barocss/cad-cae/multiphysics';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateGasValveAndPrv,
  GAS_MEDIA_OPTIONS,
  GAS_VALVE_BODY_OPTIONS,
  GAS_VALVE_PRV_DEFAULTS,
} from './pipingGasPrvPanelModel';

export function PipingGasPrvSection() {
  const [gasId, setGasId] = useState<IndustrialGasId>(
    GAS_VALVE_PRV_DEFAULTS.gasId,
  );
  const [valveBodyId, setValveBodyId] = useState<'globe' | 'ball' | 'butterfly'>(
    GAS_VALVE_PRV_DEFAULTS.valveBodyId,
  );
  const [flowNm3H, setFlowNm3H] = useState(GAS_VALVE_PRV_DEFAULTS.flowNm3PerH);
  const [p1Bar, setP1Bar] = useState(GAS_VALVE_PRV_DEFAULTS.p1BarAbs);
  const [p2Bar, setP2Bar] = useState(GAS_VALVE_PRV_DEFAULTS.p2BarAbs);
  const [prvSetBarG, setPrvSetBarG] = useState(
    GAS_VALVE_PRV_DEFAULTS.prvSetPressureBarG,
  );
  const [prvMassKgH, setPrvMassKgH] = useState(
    GAS_VALVE_PRV_DEFAULTS.prvMassFlowKgPerH,
  );

  const res = useMemo(
    () =>
      evaluateGasValveAndPrv({
        gasId,
        valveBodyId,
        flowNm3PerH: flowNm3H,
        p1BarAbs: p1Bar,
        p2BarAbs: p2Bar,
        tempC: GAS_VALVE_PRV_DEFAULTS.tempC,
        prvSetPressureBarG: prvSetBarG,
        prvMassFlowKgPerH: prvMassKgH,
      }),
    [gasId, valveBodyId, flowNm3H, p1Bar, p2Bar, prvSetBarG, prvMassKgH],
  );

  const svgUri = useMemo(
    () =>
      res.chartSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.chartSvg)}`
        : '',
    [res.chartSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-piping-gas-prv-section="true">
      <InspectorSection
        title="ISA-75.01 Gas Valve &amp; API 526 PRV"
        meta={
          res.gasValve &&
          res.prv && (
            <Badge
              variant={res.gasValve.isChokedSonic ? 'destructive' : 'secondary'}
              className="font-mono text-[10px]"
            >
              {res.gasValve.isChokedSonic ? 'SONIC' : 'SUBSONIC'} · ORIFICE {res.prv.selectedOrifice}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Process Gas</span>
              <NativeSelect
                aria-label="Process Gas Media"
                value={gasId}
                onChange={(e) => setGasId(e.target.value as IndustrialGasId)}
                className="h-7 text-[11px]"
              >
                {GAS_MEDIA_OPTIONS.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Valve Trim</span>
              <NativeSelect
                aria-label="Gas Valve Trim"
                value={valveBodyId}
                onChange={(e) =>
                  setValveBodyId(
                    e.target.value as 'globe' | 'ball' | 'butterfly',
                  )
                }
                className="h-7 text-[11px]"
              >
                {GAS_VALVE_BODY_OPTIONS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Q (Nm³/h)</span>
              <Input
                type="number"
                min="10"
                step="50"
                value={flowNm3H}
                onChange={(e) =>
                  setFlowNm3H(Math.max(10, Number(e.target.value) || 450))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>P₁ (bar a)</span>
              <Input
                type="number"
                min="1.5"
                step="0.5"
                value={p1Bar}
                onChange={(e) =>
                  setP1Bar(Math.max(1.5, Number(e.target.value) || 10))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>P₂ (bar a)</span>
              <Input
                type="number"
                min="0.5"
                step="0.5"
                value={p2Bar}
                onChange={(e) =>
                  setP2Bar(Math.max(0.5, Number(e.target.value) || 4.5))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>PRV Set (bar g)</span>
              <Input
                type="number"
                min="1"
                step="1"
                value={prvSetBarG}
                onChange={(e) =>
                  setPrvSetBarG(Math.max(1, Number(e.target.value) || 12))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Relief W (kg/h)</span>
              <Input
                type="number"
                min="50"
                step="200"
                value={prvMassKgH}
                onChange={(e) =>
                  setPrvMassKgH(Math.max(50, Number(e.target.value) || 2800))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.gasValve && res.prv ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Gas Cv / Kv"
                  value={`${res.gasValve.valveCv.toFixed(1)} · ${res.gasValve.valveKv.toFixed(1)}`}
                />
                <MetricCard
                  label="Exp. Factor Y"
                  value={res.gasValve.expansionFactorY.toFixed(3)}
                />
                <MetricCard
                  label="API 526 Orifice"
                  value={`${res.prv.selectedOrifice} (${res.prv.selectedOrificeAreaMM2 ?? '—'} mm²)`}
                />
                <MetricCard
                  label="Req. Relief A"
                  value={`${res.prv.requiredAreaMM2.toFixed(0)} mm²`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Compressible gas valve choked ratio and API 526 orifice ladder"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Gas valve / PRV sizing failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
