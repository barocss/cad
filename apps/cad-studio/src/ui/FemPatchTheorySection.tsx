import { useMemo, useState } from 'react';
import type { FemGridKey } from '@barocss/cad-cae';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  evaluateFemPatchTheoryPanel,
  FEM_PATCH_GRID_OPTIONS,
  FEM_PATCH_THEORY_DEFAULTS,
} from './femPatchTheoryPanelModel';

export function FemPatchTheorySection() {
  const [gridKey, setGridKey] = useState<FemGridKey>(
    FEM_PATCH_THEORY_DEFAULTS.gridKey,
  );
  const [youngsModulusMPa, setYoungsModulusMPa] = useState<number>(
    FEM_PATCH_THEORY_DEFAULTS.youngsModulusMPa,
  );
  const [poissonsRatio, setPoissonsRatio] = useState<number>(
    FEM_PATCH_THEORY_DEFAULTS.poissonsRatio,
  );

  const res = useMemo(
    () =>
      evaluateFemPatchTheoryPanel({
        gridKey,
        youngsModulusMPa,
        poissonsRatio,
      }),
    [gridKey, youngsModulusMPa, poissonsRatio],
  );

  const svgUri = useMemo(
    () =>
      res.chartSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.chartSvg)}`
        : '',
    [res.chartSvg],
  );

  return (
    <div className="flex flex-col gap-2" data-fem-patch-theory-section="true">
      <InspectorSection
        title="3D FEM Patch Test &amp; Locking Study"
        meta={
          res.patchTests ? (
            <Badge
              variant={res.patchTests.allPassed ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {res.patchTests.allPassed ? '3/3 PATCH OK' : 'PATCH FAIL'}
            </Badge>
          ) : null
        }
      >
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Mesh Grid
              <NativeSelect
                aria-label="FEM Patch Mesh Grid"
                value={gridKey}
                onChange={(e) => setGridKey(e.target.value as FemGridKey)}
                className="h-6 w-full text-[11px]"
              >
                {FEM_PATCH_GRID_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              E (MPa)
              <Input
                type="number"
                min="0.1"
                step="0.5"
                value={youngsModulusMPa}
                onChange={(e) => setYoungsModulusMPa(Number(e.target.value) || 1)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Poisson ν
              <Input
                type="number"
                min="0.05"
                max="0.45"
                step="0.05"
                value={poissonsRatio}
                onChange={(e) => setPoissonsRatio(Number(e.target.value) || 0.3)}
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid && res.hex8Qm6 && res.hex8Q1 && res.tet4 && res.analytic && svgUri ? (
            <>
              <div className="overflow-hidden rounded border border-border/60 bg-slate-950">
                <img
                  src={svgUri}
                  alt="3D FEM locking comparison and patch test chart"
                  className="block h-auto w-full"
                />
              </div>
              <MetricGrid>
                <MetricCard
                  label="H8-QM6 Err"
                  value={`${(res.hex8Qm6.tipErrorVsEBRatio * 100).toFixed(2)}%`}
                />
                <MetricCard
                  label="H8-Q1 Err"
                  value={`${(res.hex8Q1.tipErrorVsEBRatio * 100).toFixed(1)}%`}
                />
                <MetricCard
                  label="Tet4 Err"
                  value={`${(res.tet4.tipErrorVsEBRatio * 100).toFixed(1)}%`}
                />
                <MetricCard
                  label="EB Exact"
                  value={`${(Math.abs(res.analytic.tipDisplacementEB_M) * 1000).toFixed(2)} mm`}
                />
                <MetricCard
                  label="QM6 DOFs"
                  value={`${res.hex8Qm6.dofCount}`}
                />
                <MetricCard
                  label="Solve Time"
                  value={`${res.hex8Qm6.solveTimeMs.toFixed(1)} ms`}
                />
              </MetricGrid>
            </>
          ) : (
            <p className="text-[11px] text-destructive">{res.error}</p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
