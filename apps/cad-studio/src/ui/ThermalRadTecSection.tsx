import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import {
  evaluateRadTecCurve,
  RAD_TEC_CURVE_DEFAULTS,
} from './thermalRadTecPanelModel';

export function ThermalRadTecSection() {
  const [commonW, setCommonW] = useState(RAD_TEC_CURVE_DEFAULTS.commonEdgeMM);
  const [plateY, setPlateY] = useState(RAD_TEC_CURVE_DEFAULTS.plate1LenMM);
  const [plateZ, setPlateZ] = useState(RAD_TEC_CURVE_DEFAULTS.plate2LenMM);
  const [tecCurrent, setTecCurrent] = useState(
    RAD_TEC_CURVE_DEFAULTS.tecCurrentA,
  );
  const [coldC, setColdC] = useState(RAD_TEC_CURVE_DEFAULTS.coldTempC);
  const [hotC, setHotC] = useState(RAD_TEC_CURVE_DEFAULTS.hotTempC);

  const res = useMemo(
    () =>
      evaluateRadTecCurve({
        commonEdgeMM: commonW,
        plate1LenMM: plateY,
        plate2LenMM: plateZ,
        tecCurrentA: tecCurrent,
        coldTempC: coldC,
        hotTempC: hotC,
      }),
    [commonW, plateY, plateZ, tecCurrent, coldC, hotC],
  );

  const svgUri = useMemo(
    () =>
      res.curveSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.curveSvg)}`
        : '',
    [res.curveSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-thermal-rad-tec-section="true">
      <InspectorSection
        title="TEC Operating Curve &amp; Perp. View Factor"
        meta={
          res.tecOp && (
            <Badge
              variant={res.tecOp.coolingPowerW > 0 ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              F12 {res.viewFactorF12.toFixed(3)} · Qc {res.tecOp.coolingPowerW.toFixed(1)}W
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Edge W (mm)</span>
              <Input
                type="number"
                min="5"
                step="10"
                value={commonW}
                onChange={(e) =>
                  setCommonW(Math.max(5, Number(e.target.value) || 80))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Plate1 Y</span>
              <Input
                type="number"
                min="5"
                step="10"
                value={plateY}
                onChange={(e) =>
                  setPlateY(Math.max(5, Number(e.target.value) || 60))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Plate2 Z</span>
              <Input
                type="number"
                min="5"
                step="10"
                value={plateZ}
                onChange={(e) =>
                  setPlateZ(Math.max(5, Number(e.target.value) || 50))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>TEC I (A)</span>
              <Input
                type="number"
                min="0.2"
                max="6.0"
                step="0.5"
                value={tecCurrent}
                onChange={(e) =>
                  setTecCurrent(
                    Math.max(0.2, Math.min(6, Number(e.target.value) || 3.5)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Tc (°C)</span>
              <Input
                type="number"
                step="5"
                value={coldC}
                onChange={(e) => setColdC(Number(e.target.value) || 10)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Th (°C)</span>
              <Input
                type="number"
                step="5"
                value={hotC}
                onChange={(e) => setHotC(Number(e.target.value) || 45)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.tecOp ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Perp. F_12"
                  value={res.viewFactorF12.toFixed(4)}
                />
                <MetricCard
                  label="Cooling Qc"
                  value={`${res.tecOp.coolingPowerW.toFixed(1)} W`}
                />
                <MetricCard
                  label="TEC COP"
                  value={res.tecOp.cop.toFixed(2)}
                />
                <MetricCard
                  label="Hot Reject Qh"
                  value={`${res.tecOp.hotSideRejectionW.toFixed(1)} W`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Peltier TEC cooling power and COP current sweep curve"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'TEC / radiation calculation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
