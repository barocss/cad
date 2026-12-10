import { useMemo, useState } from 'react';
import type { OrificeTappingType } from '@barocss/cad-cae/multiphysics';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateOrificeRhgCurve,
  ORIFICE_RHG_DEFAULTS,
  ORIFICE_RHG_TAPPING_LABELS,
} from './orificeRhgPanelModel';

export function OrificeRhgSection() {
  const [tapping, setTapping] = useState<OrificeTappingType>(
    ORIFICE_RHG_DEFAULTS.tappingType,
  );
  const [pipeMM, setPipeMM] = useState(ORIFICE_RHG_DEFAULTS.pipeInnerDiaMM);
  const [reD, setReD] = useState(ORIFICE_RHG_DEFAULTS.reynoldsD);
  const [beta, setBeta] = useState(ORIFICE_RHG_DEFAULTS.highlightBeta);

  const res = useMemo(
    () =>
      evaluateOrificeRhgCurve({
        pipeInnerDiaMM: pipeMM,
        reynoldsD: reD,
        highlightBeta: beta,
        tappingType: tapping,
      }),
    [pipeMM, reD, beta, tapping],
  );

  const svgUri = useMemo(
    () =>
      res.curveSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.curveSvg)}`
        : '',
    [res.curveSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-orifice-rhg-section="true">
      <InspectorSection
        title="Reader-Harris/Gallagher C(β, Re)"
        meta={
          res.valid && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              C = {res.activeC.toFixed(4)}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Highlight Tapping Curve</span>
            <NativeSelect
              aria-label="Highlight Tapping Curve"
              value={tapping}
              onChange={(e) => setTapping(e.target.value as OrificeTappingType)}
              className="h-7 text-[11px]"
            >
              {ORIFICE_RHG_TAPPING_LABELS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Pipe D (mm)</span>
              <Input
                type="number"
                min="25"
                max="1000"
                step="10"
                value={pipeMM}
                onChange={(e) =>
                  setPipeMM(Math.max(25, Number(e.target.value) || 100))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Beta β</span>
              <Input
                type="number"
                min="0.2"
                max="0.75"
                step="0.05"
                value={beta}
                onChange={(e) =>
                  setBeta(
                    Math.max(0.2, Math.min(0.75, Number(e.target.value) || 0.55)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Re_D (k)</span>
              <Input
                type="number"
                min="10"
                max="5000"
                step="20"
                value={Math.round(reD / 1000)}
                onChange={(e) =>
                  setReD(Math.max(10000, (Number(e.target.value) || 120) * 1000))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Flange C"
                  value={res.cFlange.toFixed(4)}
                />
                <MetricCard
                  label="Corner C"
                  value={res.cCorner.toFixed(4)}
                />
                <MetricCard
                  label="D &amp; D/2 C"
                  value={res.cDD2.toFixed(4)}
                />
                <MetricCard
                  label="ΔC Spread"
                  value={`${(
                    (Math.max(res.cFlange, res.cCorner, res.cDD2) -
                      Math.min(res.cFlange, res.cCorner, res.cDD2)) *
                    100
                  ).toFixed(2)}%`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="ISO 5167-2 Reader-Harris Gallagher orifice discharge coefficient curves"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'RHG discharge coefficient sweep failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
