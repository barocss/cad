import { useEffect, useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { GoalSeekResult, SensitivityStudyReport } from '@barocss/cad-model/engine';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DockTab,
  DockTabs,
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  BMX_METRIC_OPTIONS,
  BMX_SWEEP_STEP_OPTIONS,
  bmxMetricUnit,
  buildBmxDemoDoc,
  buildSensitivityChartSvg,
  defaultParameterBounds,
  executeBmxGoalSeek,
  executeBmxSensitivitySweep,
  readCurrentBehavioralMetric,
  type BmxStandardMetricKind,
} from './behavioralModelingPanelModel';

export interface BehavioralModelingLabPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type BmxTab = 'goal-seek' | 'sensitivity';

export function BehavioralModelingLabPanel({ doc, onCommit }: BehavioralModelingLabPanelProps) {
  const paramEntries = useMemo(
    () => Object.entries(doc.parameters).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)),
    [doc.parameters],
  );
  const paramSig = useMemo(() => paramEntries.map(([k, v]) => `${k}=${v}`).join('|'), [paramEntries]);

  const [tab, setTab] = useState<BmxTab>('goal-seek');
  const [parameter, setParameter] = useState<string>(() => paramEntries[0]?.[0] ?? '');
  const [metricKind, setMetricKind] = useState<BmxStandardMetricKind>('mass');
  const [minText, setMinText] = useState<string>(() => {
    const first = paramEntries[0]?.[1];
    return first !== undefined ? String(defaultParameterBounds(first).min) : '2';
  });
  const [maxText, setMaxText] = useState<string>(() => {
    const first = paramEntries[0]?.[1];
    return first !== undefined ? String(defaultParameterBounds(first).max) : '30';
  });
  const [targetText, setTargetText] = useState<string>('');
  const [steps, setSteps] = useState<number>(9);
  const [goalResult, setGoalResult] = useState<GoalSeekResult | null>(null);
  const [sweepReport, setSweepReport] = useState<SensitivityStudyReport | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (paramEntries.length === 0) {
      setParameter('');
      setGoalResult(null);
      setSweepReport(null);
      return;
    }
    const stillExists = paramEntries.find(([k]) => k === parameter);
    const chosen = stillExists ?? paramEntries[0];
    setParameter(chosen[0]);
    const bounds = defaultParameterBounds(chosen[1]);
    setMinText(String(bounds.min));
    setMaxText(String(bounds.max));
    setGoalResult(null);
    setSweepReport(null);
    setErrorText(null);
  }, [paramSig]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentMetric = useMemo(() => {
    if (paramEntries.length === 0) return null;
    return readCurrentBehavioralMetric(doc, metricKind);
  }, [doc, metricKind, paramEntries.length]);

  useEffect(() => {
    if (currentMetric !== null && !targetText.trim()) {
      setTargetText((currentMetric * 1.15).toFixed(2));
    }
  }, [currentMetric]); // eslint-disable-line react-hooks/exhaustive-deps

  const unit = bmxMetricUnit(metricKind);

  const handleSelectParameter = (nextParam: string) => {
    setParameter(nextParam);
    const found = paramEntries.find(([k]) => k === nextParam);
    if (found) {
      const bounds = defaultParameterBounds(found[1]);
      setMinText(String(bounds.min));
      setMaxText(String(bounds.max));
    }
    setGoalResult(null);
    setSweepReport(null);
    setErrorText(null);
  };

  const handleSelectMetric = (nextMetric: BmxStandardMetricKind) => {
    setMetricKind(nextMetric);
    const measured = readCurrentBehavioralMetric(doc, nextMetric);
    setTargetText(measured !== null ? (measured * 1.15).toFixed(2) : '');
    setGoalResult(null);
    setSweepReport(null);
    setErrorText(null);
  };

  const handleLoadDemo = () => {
    const demo = buildBmxDemoDoc();
    onCommit(demo, true);
    const bounds = defaultParameterBounds(demo.parameters.T);
    setParameter('T');
    setMetricKind('mass');
    setMinText(String(bounds.min));
    setMaxText(String(bounds.max));
    setTargetText('120');
    setErrorText(null);
    try {
      const solved = executeBmxGoalSeek(demo, {
        parameter: 'T',
        min: bounds.min,
        max: bounds.max,
        metricKind: 'mass',
        target: 120,
      });
      setGoalResult(solved);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSolveGoalSeek = () => {
    setErrorText(null);
    try {
      const solved = executeBmxGoalSeek(doc, {
        parameter,
        min: Number(minText),
        max: Number(maxText),
        metricKind,
        target: Number(targetText),
      });
      setGoalResult(solved);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApplySolved = () => {
    if (!goalResult) return;
    onCommit(goalResult.doc);
  };

  const handleRunSweep = () => {
    setErrorText(null);
    try {
      const report = executeBmxSensitivitySweep(doc, {
        parameter,
        min: Number(minText),
        max: Number(maxText),
        steps,
        metricKind,
      });
      setSweepReport(report);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const sweepChartUri = useMemo(() => {
    if (!sweepReport) return null;
    const targetNum = Number(targetText);
    const svg = buildSensitivityChartSvg(
      sweepReport,
      unit,
      targetText.trim() && Number.isFinite(targetNum) ? targetNum : undefined,
    );
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [sweepReport, targetText, unit]);

  if (paramEntries.length === 0) {
    return (
      <div className="flex flex-col gap-2.5" data-cad-panel="behavioral-bmx">
        <InspectorSection title="Behavioral Modeling (BMX) · Goal-Seek &amp; Sensitivity">
          <p className="m-0 text-[11.5px] leading-relaxed text-muted-foreground">
            Solve for the exact parameter value that hits a target Mass, Volume, Center of Mass, or Inertia
            using live B-rep Brent optimization, or plot sensitivity curves across a parameter range.
          </p>
          <Button
            type="button"
            size="xs"
            variant="default"
            onClick={handleLoadDemo}
            data-cad-action="bmx-load-demo"
          >
            Load Parametric Bracket &amp; Solve 120 g Target
          </Button>
        </InspectorSection>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5" data-cad-panel="behavioral-bmx">
      <DockTabs>
        <DockTab
          active={tab === 'goal-seek'}
          onClick={() => setTab('goal-seek')}
          cadTabId="bmx-goal-seek"
        >
          Goal-Seek
        </DockTab>
        <DockTab
          active={tab === 'sensitivity'}
          onClick={() => setTab('sensitivity')}
          cadTabId="bmx-sensitivity"
        >
          Sensitivity Sweep
        </DockTab>
      </DockTabs>

      <InspectorSection
        title="Variable &amp; Objective"
        meta={
          currentMetric !== null && (
            <Badge variant="outline" className="font-mono text-[10px]">
              Now: {currentMetric.toFixed(2)} {unit}
            </Badge>
          )
        }
      >
        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Parameter</span>
            <NativeSelect
              value={parameter}
              onChange={(e) => handleSelectParameter(e.target.value)}
              className="h-7 text-[11px]"
              data-cad-field="bmx-parameter"
            >
              {paramEntries.map(([name, val]) => (
                <option key={name} value={name}>
                  {name} ({Number(val.toFixed(3))} mm)
                </option>
              ))}
            </NativeSelect>
          </label>

          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>3D Metric</span>
            <NativeSelect
              value={metricKind}
              onChange={(e) => handleSelectMetric(e.target.value as BmxStandardMetricKind)}
              className="h-7 text-[11px]"
              data-cad-field="bmx-metric"
            >
              {BMX_METRIC_OPTIONS.map((opt) => (
                <option key={opt.kind} value={opt.kind}>
                  {opt.label} ({opt.unit})
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Min (mm)</span>
            <Input
              type="number"
              step="0.5"
              value={minText}
              onChange={(e) => setMinText(e.target.value)}
              className="h-6 px-2 font-mono text-[11px]"
              data-cad-field="bmx-min"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Max (mm)</span>
            <Input
              type="number"
              step="0.5"
              value={maxText}
              onChange={(e) => setMaxText(e.target.value)}
              className="h-6 px-2 font-mono text-[11px]"
              data-cad-field="bmx-max"
            />
          </label>
        </div>

        {tab === 'goal-seek' ? (
          <div className="flex items-end gap-1.5">
            <label className="flex flex-1 flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Target ({unit})</span>
              <Input
                type="number"
                step="0.5"
                value={targetText}
                onChange={(e) => setTargetText(e.target.value)}
                className="h-7 px-2 font-mono text-[11px]"
                data-cad-field="bmx-target"
              />
            </label>
            <Button
              type="button"
              size="xs"
              variant="default"
              className="h-7 px-3"
              onClick={handleSolveGoalSeek}
              data-cad-action="bmx-solve"
            >
              Solve
            </Button>
          </div>
        ) : (
          <div className="flex items-end gap-1.5">
            <label className="flex flex-1 flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Samples</span>
              <NativeSelect
                value={String(steps)}
                onChange={(e) => setSteps(Number(e.target.value))}
                className="h-7 text-[11px]"
                data-cad-field="bmx-steps"
              >
                {BMX_SWEEP_STEP_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n} live B-rep points
                  </option>
                ))}
              </NativeSelect>
            </label>
            <Button
              type="button"
              size="xs"
              variant="default"
              className="h-7 px-3"
              onClick={handleRunSweep}
              data-cad-action="bmx-sweep"
            >
              Run Sweep
            </Button>
          </div>
        )}
      </InspectorSection>

      {errorText && (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
        >
          {errorText}
        </div>
      )}

      {tab === 'goal-seek' && goalResult && (
        <InspectorSection
          title="Goal-Seek Solution"
          meta={
            <Badge
              variant={goalResult.converged ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {goalResult.converged ? `Converged (${goalResult.iterations} iters)` : 'Not bracketed'}
            </Badge>
          }
        >
          <MetricGrid>
            <MetricCard
              label={`Solved ${goalResult.parameter}`}
              value={`${goalResult.value.toFixed(3)} mm`}
            />
            <MetricCard
              label="Measured"
              value={`${goalResult.measured.toFixed(3)} ${unit}`}
            />
            <MetricCard
              label="Residual / Evals"
              value={`Δ=${goalResult.residual.toExponential(1)} · ${goalResult.evaluations} B-reps`}
              wide
            />
          </MetricGrid>
          {goalResult.reason && (
            <div className="text-[11px] text-muted-foreground">{goalResult.reason}</div>
          )}
          <Button
            type="button"
            size="xs"
            variant="default"
            onClick={handleApplySolved}
            data-cad-action="bmx-apply-solution"
          >
            Apply {goalResult.parameter} = {goalResult.value.toFixed(3)} mm to Viewport
          </Button>
        </InspectorSection>
      )}

      {tab === 'sensitivity' && sweepReport && (
        <InspectorSection
          title="Sensitivity Curve"
          meta={
            <Badge variant="secondary" className="font-mono text-[10px]">
              {sweepReport.trend}
            </Badge>
          }
        >
          <MetricGrid>
            <MetricCard
              label="Min Response"
              value={
                sweepReport.minSample?.metricValue != null
                  ? `${sweepReport.minSample.metricValue.toFixed(2)} ${unit}`
                  : '—'
              }
            />
            <MetricCard
              label="Max Response"
              value={
                sweepReport.maxSample?.metricValue != null
                  ? `${sweepReport.maxSample.metricValue.toFixed(2)} ${unit}`
                  : '—'
              }
            />
            <MetricCard
              label={`Mean dM/d${sweepReport.parameter}`}
              value={
                sweepReport.meanDerivative !== null
                  ? `${sweepReport.meanDerivative.toFixed(3)} ${unit}/mm`
                  : '—'
              }
              wide
            />
          </MetricGrid>
          {sweepChartUri && (
            <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)]">
              <img
                src={sweepChartUri}
                alt={`Sensitivity curve of ${metricKind} vs ${sweepReport.parameter}`}
                className="block w-full"
              />
            </div>
          )}
        </InspectorSection>
      )}
    </div>
  );
}
