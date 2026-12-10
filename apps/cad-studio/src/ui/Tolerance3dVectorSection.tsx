import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateVector3dStack,
  getVector3dPreset,
  VECTOR_3D_DEFAULTS,
  VECTOR_3D_STACK_PRESETS,
  type Vector3dPresetId,
} from './tolerance3dVectorPanelModel';

export function Tolerance3dVectorSection() {
  const [presetId, setPresetId] = useState<Vector3dPresetId>(
    VECTOR_3D_DEFAULTS.presetId,
  );
  const [linearTol, setLinearTol] = useState(VECTOR_3D_DEFAULTS.linearTolMM);
  const [angularTol, setAngularTol] = useState(VECTOR_3D_DEFAULTS.angularTolDeg);
  const [specHalf, setSpecHalf] = useState(VECTOR_3D_DEFAULTS.specHalfBandMM);
  const [processCp, setProcessCp] = useState(VECTOR_3D_DEFAULTS.processCp);

  const selectPreset = (id: Vector3dPresetId) => {
    const p = getVector3dPreset(id);
    setPresetId(p.id);
    setLinearTol(p.linearTolMM);
    setAngularTol(p.angularTolDeg);
    setSpecHalf(p.specHalfBandMM);
    setProcessCp(p.processCp);
  };

  const res = useMemo(
    () =>
      evaluateVector3dStack({
        presetId,
        linearTolMM: linearTol,
        angularTolDeg: angularTol,
        specHalfBandMM: specHalf,
        processCp,
        samples: VECTOR_3D_DEFAULTS.samples,
      }),
    [presetId, linearTol, angularTol, specHalf, processCp],
  );

  const svgUri = useMemo(
    () =>
      res.chartSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.chartSvg)}`
        : '',
    [res.chartSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-tolerance-3d-vector-section="true">
      <InspectorSection
        title="3D Vector-Loop &amp; Kinematic Chain Stack"
        meta={
          res.valid && (
            <Badge
              variant={res.cpk >= 1.33 ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              Cpk {res.cpk.toFixed(2)} · {res.yieldPct.toFixed(1)}%
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>3D Kinematic / Vector Preset</span>
            <NativeSelect
              aria-label="3D Vector Stack Preset"
              value={presetId}
              onChange={(e) => selectPreset(e.target.value as Vector3dPresetId)}
              className="h-7 text-[11px]"
            >
              {VECTOR_3D_STACK_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Linear Tol (±mm)</span>
              <Input
                type="number"
                min="0.005"
                max="1.0"
                step="0.01"
                value={linearTol}
                onChange={(e) =>
                  setLinearTol(Math.max(0.005, Number(e.target.value) || 0.05))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Angular Tol (±°)</span>
              <Input
                type="number"
                min="0.005"
                max="1.5"
                step="0.01"
                value={angularTol}
                onChange={(e) =>
                  setAngularTol(Math.max(0.005, Number(e.target.value) || 0.05))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Spec Band (±mm)</span>
              <Input
                type="number"
                min="0.02"
                max="5.0"
                step="0.05"
                value={specHalf}
                onChange={(e) =>
                  setSpecHalf(Math.max(0.02, Number(e.target.value) || 0.3))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Process Cp</span>
              <Input
                type="number"
                min="0.5"
                max="3.0"
                step="0.1"
                value={processCp}
                onChange={(e) =>
                  setProcessCp(Math.max(0.5, Number(e.target.value) || 1.33))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.result ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="3D Nominal"
                  value={`${res.result.nominal.toFixed(3)} mm`}
                />
                <MetricCard
                  label="RSS ±3σ"
                  value={`±${res.result.rss.threeSigmaHalfBand.toFixed(3)} mm`}
                />
                <MetricCard
                  label="Worst Case"
                  value={`±${res.result.worstCase.halfBand.toFixed(3)} mm`}
                />
                <MetricCard
                  label="Top Driver"
                  value={
                    res.result.contributors[0]
                      ? `${res.result.contributors[0].id} (${res.result.contributors[0].percentContribution.toFixed(0)}%)`
                      : '—'
                  }
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="3D tolerance stack-up Monte Carlo distribution and Pareto contributors"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? '3D vector tolerance stack-up failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
