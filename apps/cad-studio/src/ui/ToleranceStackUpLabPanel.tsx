import { useEffect, useMemo, useRef, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { ParametricToleranceReport, ToleranceDistributionKind } from '@barocss/cad-model/engine';
import {
  TOLERANCE_SCENARIOS,
  buildShaftBearingStackStudioDoc,
  evaluateToleranceScenarioLive,
  runToleranceStackUpStressSuite,
  type ToleranceScenarioSpec,
  type ToleranceStackUpStressReport,
} from '@barocss/cad-model/app';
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
  VSA_DISTRIBUTION_OPTIONS,
  VSA_METRIC_OPTIONS,
  VSA_QMC_SAMPLE_OPTIONS,
  buildParametricVsaDemoDoc,
  executeParametricVsa,
  seedVsaToleranceRows,
  suggestSpecLimits,
  vsaMetricUnit,
  type VsaParameterTolRow,
  type VsaStandardMetricKind,
} from './toleranceVsaPanelModel';

export interface ToleranceStackUpLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type ToleranceLabTab = 'parametric-vsa' | 'assembly-stack';

export function ToleranceStackUpLabPanel({ doc, onCommit }: ToleranceStackUpLabPanelProps) {
  const paramKeysSig = useMemo(
    () => Object.entries(doc.parameters).map(([k, v]) => `${k}=${v}`).join('|'),
    [doc.parameters],
  );
  const hasParams = Object.keys(doc.parameters).length > 0;

  const [tab, setTab] = useState<ToleranceLabTab>('parametric-vsa');
  const [rows, setRows] = useState<VsaParameterTolRow[]>(() => seedVsaToleranceRows(doc));
  const [metricKind, setMetricKind] = useState<VsaStandardMetricKind>('mass');
  const [qmcSamples, setQmcSamples] = useState<number>(32);
  const [lslText, setLslText] = useState('');
  const [uslText, setUslText] = useState('');
  const [vsaReport, setVsaReport] = useState<ParametricToleranceReport | null>(null);
  const [vsaError, setVsaError] = useState<string | null>(null);
  const skipNextResetRef = useRef(false);

  // Existing synthetic Assembly Stack benchmark state
  const [scenario, setScenario] = useState<ToleranceScenarioSpec>(TOLERANCE_SCENARIOS[1]);
  const [audit, setAudit] = useState<ToleranceStackUpStressReport | null>(null);

  useEffect(() => {
    if (skipNextResetRef.current) {
      skipNextResetRef.current = false;
      return;
    }
    setRows(seedVsaToleranceRows(doc));
    setVsaReport(null);
    setVsaError(null);
    setLslText('');
    setUslText('');
  }, [paramKeysSig]); // eslint-disable-line react-hooks/exhaustive-deps

  const live = useMemo(() => evaluateToleranceScenarioLive(scenario), [scenario]);
  const svgUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.histogramSvg)}`,
    [live.histogramSvg],
  );
  const mc = live.stackResult.monteCarlo;
  const cpk = live.stackResult.rss.capability.cpk ?? 0;

  const unit = vsaMetricUnit(metricKind);

  const parseOptNum = (raw: string): number | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  };

  const handleRunVsa = (targetDoc: StudioDoc = doc, targetRows: readonly VsaParameterTolRow[] = rows) => {
    setVsaError(null);
    try {
      const lsl = parseOptNum(lslText);
      const usl = parseOptNum(uslText);
      const report = executeParametricVsa(targetDoc, targetRows, metricKind, {
        lsl,
        usl,
        monteCarloSamples: qmcSamples,
      });
      if (lsl === undefined && usl === undefined) {
        const suggested = suggestSpecLimits(report.nominalResponse, report.rss3SigmaHalfBand);
        setLslText(String(suggested.lsl));
        setUslText(String(suggested.usl));
        const withLimits = executeParametricVsa(targetDoc, targetRows, metricKind, {
          lsl: suggested.lsl,
          usl: suggested.usl,
          monteCarloSamples: qmcSamples,
        });
        setVsaReport(withLimits);
      } else {
        setVsaReport(report);
      }
    } catch (err) {
      setVsaError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLoadDemoPart = () => {
    const demo = buildParametricVsaDemoDoc();
    skipNextResetRef.current = true;
    onCommit(demo, true);
    const seeded = seedVsaToleranceRows(demo);
    setRows(seeded);
    setVsaError(null);
    try {
      const initial = executeParametricVsa(demo, seeded, 'mass', { monteCarloSamples: qmcSamples });
      const suggested = suggestSpecLimits(initial.nominalResponse, initial.rss3SigmaHalfBand);
      setLslText(String(suggested.lsl));
      setUslText(String(suggested.usl));
      const withLimits = executeParametricVsa(demo, seeded, 'mass', {
        lsl: suggested.lsl,
        usl: suggested.usl,
        monteCarloSamples: qmcSamples,
      });
      setVsaReport(withLimits);
    } catch (err) {
      setVsaError(err instanceof Error ? err.message : String(err));
    }
  };

  const updateRow = (index: number, patch: Partial<VsaParameterTolRow>) => {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const selectScenario = (next: ToleranceScenarioSpec) => {
    setScenario(next);
    onCommit(buildShaftBearingStackStudioDoc(next), true);
  };

  const runSuite = () => {
    const res = runToleranceStackUpStressSuite();
    setAudit(res);
    onCommit(buildShaftBearingStackStudioDoc(scenario), true);
  };

  return (
    <div className="flex flex-col gap-2.5" data-cad-panel="tolerance-vsa">
      <DockTabs>
        <DockTab
          active={tab === 'parametric-vsa'}
          onClick={() => setTab('parametric-vsa')}
          cadTabId="vsa-parametric"
        >
          Live B-rep VSA
        </DockTab>
        <DockTab
          active={tab === 'assembly-stack'}
          onClick={() => setTab('assembly-stack')}
          cadTabId="vsa-assembly"
        >
          Assembly 100k MC
        </DockTab>
      </DockTabs>

      {tab === 'parametric-vsa' ? (
        <div className="flex flex-col gap-2.5">
          {!hasParams ? (
            <InspectorSection title="3D Parametric Tolerance VSA (Cetol 6σ / NX VSA)">
              <p className="m-0 text-[11.5px] leading-relaxed text-muted-foreground">
                This part currently has no named parameters. Add parameters in the <b>Specs</b> tab or load a
                parametric mounting flange to run exact B-rep Jacobian sensitivities, Worst-Case, RSS, Halton
                Quasi-Monte Carlo, and Cp/Cpk process capability analysis.
              </p>
              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={handleLoadDemoPart}
                data-cad-action="vsa-load-demo"
              >
                Load Parametric Flange &amp; Run VSA
              </Button>
            </InspectorSection>
          ) : (
            <>
              <InspectorSection title="Response &amp; Sampling">
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                    <span>Response Metric</span>
                    <NativeSelect
                      value={metricKind}
                      onChange={(e) => setMetricKind(e.target.value as VsaStandardMetricKind)}
                      className="h-7 text-[11px]"
                      data-cad-field="vsa-metric"
                    >
                      {VSA_METRIC_OPTIONS.map((opt) => (
                        <option key={opt.kind} value={opt.kind}>
                          {opt.label} ({opt.unit})
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                    <span>Halton QMC Samples</span>
                    <NativeSelect
                      value={String(qmcSamples)}
                      onChange={(e) => setQmcSamples(Number(e.target.value))}
                      className="h-7 text-[11px]"
                      data-cad-field="vsa-qmc-samples"
                    >
                      {VSA_QMC_SAMPLE_OPTIONS.map((n) => (
                        <option key={n} value={n}>
                          {n === 0 ? 'Off (Analytic only)' : `${n} B-rep evals`}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                    <span>LSL ({unit})</span>
                    <Input
                      type="number"
                      step="0.1"
                      placeholder="Auto"
                      value={lslText}
                      onChange={(e) => setLslText(e.target.value)}
                      className="h-6 px-2 font-mono text-[11px]"
                      data-cad-field="vsa-lsl"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                    <span>USL ({unit})</span>
                    <Input
                      type="number"
                      step="0.1"
                      placeholder="Auto"
                      value={uslText}
                      onChange={(e) => setUslText(e.target.value)}
                      className="h-6 px-2 font-mono text-[11px]"
                      data-cad-field="vsa-usl"
                    />
                  </label>
                </div>
              </InspectorSection>

              <InspectorSection
                title="Parameter Tolerances"
                meta={
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {rows.filter((r) => r.enabled).length}/{rows.length} active
                  </Badge>
                }
              >
                <div className="flex flex-col gap-1">
                  {rows.map((row, idx) => (
                    <div
                      key={row.parameter}
                      className="grid grid-cols-[auto_1fr_62px_84px] items-center gap-1.5 rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1"
                    >
                      <input
                        type="checkbox"
                        checked={row.enabled}
                        onChange={(e) => updateRow(idx, { enabled: e.target.checked })}
                        aria-label={`Include ${row.parameter}`}
                        className="size-3.5 cursor-pointer accent-[var(--studio-accent)]"
                      />
                      <div className="min-w-0">
                        <span className="block truncate font-mono text-[11px] font-semibold text-foreground">
                          {row.parameter}
                        </span>
                        <span className="block font-mono text-[10px] text-muted-foreground">
                          {row.nominal} mm
                        </span>
                      </div>
                      <Input
                        type="number"
                        step="0.05"
                        min="0"
                        value={row.plusTol}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          updateRow(idx, { plusTol: v, minusTol: v });
                        }}
                        className="h-6 px-1.5 font-mono text-[10.5px]"
                        aria-label={`Tolerance for ${row.parameter}`}
                        title="Symmetric ± tolerance (mm)"
                      />
                      <NativeSelect
                        value={row.distribution}
                        onChange={(e) =>
                          updateRow(idx, { distribution: e.target.value as ToleranceDistributionKind })
                        }
                        className="h-6 text-[10.5px]"
                        aria-label={`Distribution for ${row.parameter}`}
                      >
                        {VSA_DISTRIBUTION_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                  ))}
                </div>

                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  onClick={() => handleRunVsa()}
                  data-cad-action="vsa-run"
                >
                  Run 3D Parametric VSA
                </Button>
              </InspectorSection>

              {vsaError && (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
                >
                  {vsaError}
                </div>
              )}

              {vsaReport && (
                <>
                  <InspectorSection
                    title="Stack-Up Results"
                    meta={
                      vsaReport.capability && (
                        <Badge
                          variant={
                            (vsaReport.capability.cpk ?? 0) >= 1.33
                              ? 'secondary'
                              : (vsaReport.capability.cpk ?? 0) >= 1.0
                                ? 'outline'
                                : 'destructive'
                          }
                          className="font-mono text-[10px]"
                        >
                          Cpk {vsaReport.capability.cpk?.toFixed(2) ?? '—'}
                        </Badge>
                      )
                    }
                  >
                    <MetricGrid>
                      <MetricCard
                        label="Nominal"
                        value={`${vsaReport.nominalResponse.toFixed(3)} ${unit}`}
                      />
                      <MetricCard
                        label="RSS ±3σ"
                        value={`±${vsaReport.rss3SigmaHalfBand.toFixed(3)} ${unit}`}
                      />
                      <MetricCard
                        label="Worst-Case Band"
                        value={`[${vsaReport.worstCaseMin.toFixed(2)}, ${vsaReport.worstCaseMax.toFixed(2)}] ${unit}`}
                        wide
                      />
                      {vsaReport.capability && (
                        <>
                          <MetricCard
                            label="Yield / Sigma"
                            value={`${vsaReport.capability.yieldPct.toFixed(2)}% (${vsaReport.capability.sigmaLevel.toFixed(1)}σ)`}
                          />
                          <MetricCard
                            label="Defects"
                            value={`${Math.round(vsaReport.capability.defectPpm).toLocaleString()} PPM`}
                          />
                        </>
                      )}
                      {vsaReport.monteCarlo && (
                        <MetricCard
                          label={`Halton QMC (${vsaReport.monteCarlo.validCount}/${vsaReport.monteCarlo.sampleCount})`}
                          value={`μ=${vsaReport.monteCarlo.mean.toFixed(2)} · σ=${vsaReport.monteCarlo.stdDev.toFixed(3)} ${unit}`}
                          wide
                        />
                      )}
                    </MetricGrid>
                  </InspectorSection>

                  <InspectorSection title="Variance Contribution Pareto">
                    <div className="flex flex-col gap-1.5">
                      {vsaReport.contributors.map((c) => {
                        const pct = Math.max(0, Math.min(100, c.varianceContributionPct));
                        return (
                          <div key={c.parameter} className="flex flex-col gap-0.5">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-mono font-semibold text-foreground">{c.parameter}</span>
                              <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                                {pct.toFixed(1)}% · ∂Y/∂p={c.sensitivity.toFixed(3)}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                              <div
                                className="h-full rounded-full bg-[var(--studio-accent)]"
                                style={{ width: `${pct.toFixed(1)}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </InspectorSection>
                </>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <InspectorSection title="Assembly Shaft-Bearing Stack (100k MC)">
            <MetricGrid>
              <MetricCard
                label="Critical Gap"
                value={`${live.stackResult.nominal.toFixed(3)} mm`}
              />
              <MetricCard
                label="Cpk / Yield"
                value={`${cpk.toFixed(2)} · ${((mc?.empiricalYieldRate ?? 0) * 100).toFixed(2)}%`}
              />
              <MetricCard
                label="Top Driver"
                value={`${live.stackResult.contributors[0]?.name} (${live.stackResult.contributors[0]?.percentContribution.toFixed(1)}%)`}
                wide
              />
            </MetricGrid>

            <div className="flex flex-wrap gap-1">
              {TOLERANCE_SCENARIOS.map((s) => (
                <Button
                  key={s.id}
                  type="button"
                  size="xs"
                  variant={scenario.id === s.id ? 'secondary' : 'outline'}
                  onClick={() => selectScenario(s)}
                >
                  {s.label}
                </Button>
              ))}
              <Button type="button" size="xs" variant="default" onClick={runSuite}>
                Run 100k Suite
              </Button>
            </div>

            <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)]">
              <img
                src={svgUri}
                alt={`Monte Carlo tolerance histogram and Pareto chart for ${scenario.label}`}
                className="block w-full"
              />
            </div>

            {audit && (
              <MetricCard
                label="Tolerance Audit"
                value={`${audit.qualified ? 'QUALIFIED' : 'FAILED'} · ${audit.summary}`}
                wide
              />
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}
