import { useMemo, useState } from 'react';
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
  evaluateToleranceAllocationPanel,
  TOLERANCE_ALLOC_DEFAULTS,
  TOLERANCE_ALLOC_PRESETS,
  type ToleranceAllocPresetId,
} from './toleranceAllocationPanelModel';

export function ToleranceAllocationSection() {
  const [presetId, setPresetId] = useState<ToleranceAllocPresetId>(
    TOLERANCE_ALLOC_DEFAULTS.presetId,
  );
  const [targetCpk, setTargetCpk] = useState(TOLERANCE_ALLOC_DEFAULTS.targetCpk);
  const [samples, setSamples] = useState(TOLERANCE_ALLOC_DEFAULTS.samples);
  const [view, setView] = useState<'optimized' | 'baseline'>(
    TOLERANCE_ALLOC_DEFAULTS.view,
  );

  const res = useMemo(
    () =>
      evaluateToleranceAllocationPanel({
        presetId,
        targetCpk,
        samples,
        view,
      }),
    [presetId, targetCpk, samples, view],
  );

  const svgUri = useMemo(
    () =>
      res.histogramSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.histogramSvg)}`
        : '',
    [res.histogramSvg],
  );

  const alloc = res.allocation;
  const baseCpk = res.baseline?.rss.capability.cpk ?? 0;

  return (
    <div className="flex flex-col gap-2.5" data-tolerance-alloc-section="true">
      <InspectorSection
        title="Cost-Optimal Tolerance Allocation (Lagrange)"
        meta={
          alloc && (
            <Badge
              variant={
                alloc.achievedCpk >= targetCpk - 0.05 ? 'secondary' : 'destructive'
              }
              className="font-mono text-[10px]"
            >
              Cpk {alloc.achievedCpk.toFixed(2)}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Assembly Stack-Up Preset</span>
            <NativeSelect
              aria-label="Tolerance Allocation Preset"
              value={presetId}
              onChange={(e) =>
                setPresetId(e.target.value as ToleranceAllocPresetId)
              }
              className="h-7 text-[11px]"
            >
              {TOLERANCE_ALLOC_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Target Cpk</span>
              <Input
                type="number"
                min="0.8"
                max="3.0"
                step="0.1"
                value={targetCpk}
                onChange={(e) =>
                  setTargetCpk(
                    Math.max(0.8, Math.min(3.0, Number(e.target.value) || 1.67)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>MC Samples</span>
              <Input
                type="number"
                min="500"
                max="10000"
                step="500"
                value={samples}
                onChange={(e) =>
                  setSamples(
                    Math.max(500, Math.min(10000, Number(e.target.value) || 3000)),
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
              variant={view === 'optimized' ? 'secondary' : 'outline'}
              onClick={() => setView('optimized')}
              data-cad-action="tol-alloc-view-optimized"
            >
              Optimized Cpk
            </Button>
            <Button
              type="button"
              size="xs"
              variant={view === 'baseline' ? 'secondary' : 'outline'}
              onClick={() => setView('baseline')}
              data-cad-action="tol-alloc-view-baseline"
            >
              Baseline Stack
            </Button>
          </div>

          {res.valid && alloc ? (
            <>
              <MetricGrid>
                <MetricCard label="Base Cpk" value={baseCpk.toFixed(2)} />
                <MetricCard
                  label="Opt. Cpk"
                  value={alloc.achievedCpk.toFixed(2)}
                />
                <MetricCard
                  label="Cost Δ"
                  value={`${alloc.costChangePct > 0 ? '+' : ''}${alloc.costChangePct.toFixed(1)}%`}
                />
                <MetricCard
                  label="Opt. Cost"
                  value={alloc.totalCostAfter.toFixed(0)}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Monte-Carlo tolerance stack-up histogram and Pareto chart"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}

              <div className="flex flex-col gap-1 rounded border border-border/60 bg-background/40 p-1.5">
                <div className="flex items-center justify-between text-[10px] font-semibold text-muted-foreground">
                  <span>FEATURE</span>
                  <span>BEFORE → OPT</span>
                </div>
                {alloc.items.map((it) => (
                  <div
                    key={it.id}
                    className="flex items-center justify-between gap-1 text-[10.5px]"
                  >
                    <span className="truncate text-foreground">{it.name}</span>
                    <div className="flex shrink-0 items-center gap-1 font-mono text-[10px]">
                      <span className="text-muted-foreground">
                        ±{it.originalHalfTolMM.toFixed(3)}→±
                        {it.allocatedHalfTolMM.toFixed(3)}
                      </span>
                      <Badge
                        variant={
                          it.action === 'relax'
                            ? 'secondary'
                            : it.action === 'tighten'
                              ? 'destructive'
                              : 'outline'
                        }
                        className="px-1 py-0 text-[9px] uppercase"
                      >
                        {it.action}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Tolerance allocation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
