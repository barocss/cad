import { useEffect, useMemo, useRef, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type {
  DesignConfigurationRow,
  DesignTableEnvelopeAudit,
  DesignTableEvaluationReport,
} from '@barocss/cad-model/engine';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  InspectorAccordion,
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import type { StudioNotice } from '../app/studioNotice';
import {
  createBlankConfigurationRow,
  exportRowsToCsv,
  extractSuppressibleFeatures,
  formatBboxMM,
  formatSignedDelta,
  generateQuickFamilyRows,
  importRowsFromCsv,
  materializeDesignRow,
  runDesignTableEvaluation,
  safeDiffConfigurations,
  seedDesignTableRows,
  setRowParameterValue,
  toggleRowFeatureSuppression,
} from './designTablePanelModel';

export interface DesignTablePanelProps {
  readonly doc: StudioDoc;
  readonly busy?: boolean;
  readonly resetScopeKey?: number | string;
  readonly onApplyDoc: (next: StudioDoc) => void;
  readonly onNotice?: (notice: StudioNotice) => void;
}

export function DesignTablePanel({
  doc,
  busy = false,
  resetScopeKey = 0,
  onApplyDoc,
  onNotice,
}: DesignTablePanelProps) {
  const [rows, setRows] = useState<DesignConfigurationRow[]>(() => seedDesignTableRows(doc));
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [report, setReport] = useState<DesignTableEvaluationReport | null>(null);
  const [audit, setAudit] = useState<DesignTableEnvelopeAudit | null>(null);
  const [maxMassText, setMaxMassText] = useState('');
  const [activeAppliedName, setActiveAppliedName] = useState<string | null>(null);
  const [compareBase, setCompareBase] = useState<string>('');
  const [compareTarget, setCompareTarget] = useState<string>('');
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const lastScopeRef = useRef(resetScopeKey);

  useEffect(() => {
    if (lastScopeRef.current !== resetScopeKey) {
      lastScopeRef.current = resetScopeKey;
      setRows(seedDesignTableRows(doc));
      setReport(null);
      setAudit(null);
      setActiveAppliedName(null);
      setExpandedRow(null);
      setErrorText(null);
    }
  }, [doc, resetScopeKey]);

  const paramKeys = useMemo(() => Object.keys(doc.parameters), [doc.parameters]);
  const features = useMemo(() => extractSuppressibleFeatures(doc), [doc]);

  const variantByName = useMemo(() => {
    const map = new Map<string, DesignTableEvaluationReport['variants'][number]>();
    if (report) {
      for (const v of report.variants) map.set(v.name, v);
    }
    return map;
  }, [report]);

  const diffReport = useMemo(
    () => safeDiffConfigurations(report, compareBase, compareTarget),
    [report, compareBase, compareTarget],
  );

  const parsedMaxMass = useMemo(() => {
    const trimmed = maxMassText.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }, [maxMassText]);

  const handleAddRow = () => {
    const nextRow = createBlankConfigurationRow(doc, rows);
    setRows((prev) => [...prev, nextRow]);
    setExpandedRow(nextRow.name);
    setErrorText(null);
  };

  const handleGenerateFamily = () => {
    const extra = generateQuickFamilyRows(doc, rows);
    if (extra.length === 0) {
      setErrorText('Add a parameter or a secondary feature (e.g., hole or fillet) to generate variants.');
      return;
    }
    const nextRows = [...rows, ...extra];
    setRows(nextRows);
    setErrorText(null);
    try {
      const evaluated = runDesignTableEvaluation(doc, nextRows, parsedMaxMass);
      setReport(evaluated.report);
      setAudit(evaluated.audit);
      if (nextRows.length >= 2) {
        setCompareBase(nextRows[0].name);
        setCompareTarget(nextRows[1].name);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const handleEvaluateAll = () => {
    setErrorText(null);
    try {
      const evaluated = runDesignTableEvaluation(doc, rows, parsedMaxMass);
      setReport(evaluated.report);
      setAudit(evaluated.audit);
      if (rows.length >= 2 && (!compareBase || !compareTarget || compareBase === compareTarget)) {
        setCompareBase(rows[0].name);
        setCompareTarget(rows[1].name);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApplyRow = (row: DesignConfigurationRow) => {
    setErrorText(null);
    try {
      const nextDoc = materializeDesignRow(doc, row);
      onApplyDoc(nextDoc);
      setActiveAppliedName(row.name);
      onNotice?.({
        title: `Configuration applied: ${row.name}`,
        hint: 'Viewport regenerated from Design Table row.',
        detail: '',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorText(msg);
    }
  };

  const handleRenameRow = (index: number, nextName: string) => {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, name: nextName } : r)));
  };

  const handleRemoveRow = (index: number) => {
    setRows((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((_, i) => i !== index);
    });
  };

  const handleParamChange = (index: number, param: string, raw: string) => {
    const val = Number(raw);
    if (!Number.isFinite(val)) return;
    setRows((prev) => prev.map((r, i) => (i === index ? setRowParameterValue(r, param, val) : r)));
  };

  const handleToggleFeature = (index: number, featureKey: string, defaultSuppressed: boolean) => {
    setRows((prev) =>
      prev.map((r, i) => (i === index ? toggleRowFeatureSuppression(r, featureKey, defaultSuppressed) : r)),
    );
  };

  const handleOpenCsv = () => {
    if (!csvOpen) {
      setCsvText(exportRowsToCsv(rows, report));
      setCsvOpen(true);
    } else {
      setCsvOpen(false);
    }
  };

  const handleImportCsv = () => {
    setErrorText(null);
    try {
      const imported = [...importRowsFromCsv(csvText)];
      if (imported.length === 0) {
        setErrorText('CSV contained no configuration rows.');
        return;
      }
      setRows(imported);
      const evaluated = runDesignTableEvaluation(doc, imported, parsedMaxMass);
      setReport(evaluated.report);
      setAudit(evaluated.audit);
      if (imported.length >= 2) {
        setCompareBase(imported[0].name);
        setCompareTarget(imported[1].name);
      }
      setCsvOpen(false);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const summaryBadge = report ? (
    <Badge
      variant={audit && !audit.passed ? 'destructive' : 'secondary'}
      className="ml-auto font-mono text-[10px]"
    >
      {report.passedCount}/{report.totalCount} OK
    </Badge>
  ) : (
    <Badge variant="outline" className="ml-auto font-mono text-[10px]">
      {rows.length} {rows.length === 1 ? 'row' : 'rows'}
    </Badge>
  );

  return (
    <div
      data-cad-panel="design-table"
      className="border-t border-border/60 px-2.5 py-2"
    >
      <InspectorAccordion
        open
        summary={
          <span className="flex w-full items-center gap-1.5">
            <span>Design Table</span>
            {summaryBadge}
          </span>
        }
      >
        <div className="flex flex-col gap-2.5 p-2.5">
          {/* Action bar */}
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={busy || rows.length === 0}
              onClick={handleEvaluateAll}
              data-cad-action="design-table-evaluate"
            >
              Evaluate
            </Button>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={handleGenerateFamily}
              data-cad-action="design-table-family"
              title="Auto-generate parametric or feature-suppression family variants"
            >
              + Family
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={handleAddRow}
              data-cad-action="design-table-add"
            >
              + Row
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={handleOpenCsv}
              data-cad-action="design-table-csv"
            >
              CSV
            </Button>
          </div>

          {errorText && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
            >
              {errorText}
            </div>
          )}

          {/* Envelope summary & optional Max Mass cap */}
          {report && (
            <InspectorSection
              title="Envelope"
              meta={
                audit && (
                  <Badge
                    variant={audit.passed ? 'secondary' : 'destructive'}
                    className="font-mono text-[10px]"
                  >
                    {audit.passed ? 'Envelope PASS' : `${audit.violations.length} violation${audit.violations.length === 1 ? '' : 's'}`}
                  </Badge>
                )
              }
            >
              <MetricGrid>
                <MetricCard
                  label="Valid"
                  value={`${report.passedCount} / ${report.totalCount}`}
                />
                <MetricCard
                  label="Mass range"
                  value={
                    report.minMassG !== null && report.maxMassG !== null
                      ? `${report.minMassG.toFixed(1)}–${report.maxMassG.toFixed(1)} g`
                      : '—'
                  }
                  wide
                />
              </MetricGrid>
              <label className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>Max mass cap (g)</span>
                <Input
                  type="number"
                  step="0.5"
                  min="0"
                  placeholder="Optional"
                  value={maxMassText}
                  onChange={(e) => setMaxMassText(e.target.value)}
                  className="h-6 w-28 px-2 font-mono text-[11px]"
                  data-cad-field="design-table-max-mass"
                />
              </label>
              {audit && audit.violations.length > 0 && (
                <ul className="m-0 flex flex-col gap-1 pl-3.5 text-[10.5px] text-destructive">
                  {audit.violations.slice(0, 4).map((v) => (
                    <li key={`${v.configuration}-${v.ruleId}`}>
                      <b>{v.configuration}:</b> {v.message}
                    </li>
                  ))}
                </ul>
              )}
            </InspectorSection>
          )}

          {/* Configuration rows */}
          <InspectorSection title="Configurations">
            <div className="flex flex-col gap-1.5">
              {rows.map((row, idx) => {
                const evaluated = variantByName.get(row.name);
                const isExpanded = expandedRow === row.name;
                const isApplied = activeAppliedName === row.name;
                const suppressedCount = Object.values(row.suppressed ?? {}).filter(Boolean).length;

                return (
                  <div
                    key={`${idx}-${row.name}`}
                    data-cad-design-row={row.name}
                    className="rounded-md border border-border/60 bg-background/60 p-1.5"
                  >
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setExpandedRow(isExpanded ? null : row.name)}
                        className="flex min-w-[84px] flex-1 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left text-[11.5px] font-medium text-foreground"
                        title="Expand configuration overrides"
                      >
                        <span className="text-[10px] text-muted-foreground">
                          {isExpanded ? '▾' : '▸'}
                        </span>
                        <span className="truncate">{row.name}</span>
                      </button>
                      {isApplied && (
                        <Badge variant="default" className="shrink-0 px-1 py-0 text-[9px]">
                          Active
                        </Badge>
                      )}

                      {evaluated && (
                        <span
                          className={`font-mono text-[10.5px] tabular-nums ${
                            evaluated.ok ? 'text-muted-foreground' : 'text-destructive'
                          }`}
                        >
                          {evaluated.ok && evaluated.massG !== null
                            ? `${evaluated.massG.toFixed(1)} g`
                            : 'FAIL'}
                        </span>
                      )}

                      <Button
                        type="button"
                        size="xs"
                        variant={isApplied ? 'secondary' : 'outline'}
                        disabled={busy}
                        onClick={() => handleApplyRow(row)}
                        className="h-5 px-1.5 text-[10.5px]"
                        data-cad-apply-row={row.name}
                      >
                        Apply
                      </Button>

                      {rows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveRow(idx)}
                          aria-label={`Remove ${row.name}`}
                          className="inline-flex size-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          ×
                        </button>
                      )}
                    </div>

                    {!isExpanded && suppressedCount > 0 && (
                      <div className="mt-1 pl-3 text-[10px] text-muted-foreground">
                        {suppressedCount} feature{suppressedCount === 1 ? '' : 's'} suppressed
                      </div>
                    )}

                    {isExpanded && (
                      <div className="mt-2 flex flex-col gap-2 border-t border-border/50 pt-2">
                        <label className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                          <span>Name</span>
                          <Input
                            value={row.name}
                            onChange={(e) => handleRenameRow(idx, e.target.value)}
                            className="h-6 w-32 px-1.5 text-[11px]"
                          />
                        </label>

                        {paramKeys.length > 0 && (
                          <div className="flex flex-col gap-1">
                            <span className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                              Parameters
                            </span>
                            {paramKeys.map((p) => (
                              <label
                                key={p}
                                className="flex items-center justify-between gap-2 text-[11px] text-foreground/85"
                              >
                                <span className="truncate font-mono">{p}</span>
                                <Input
                                  type="number"
                                  step="0.5"
                                  value={row.parameters[p] ?? doc.parameters[p] ?? 0}
                                  onChange={(e) => handleParamChange(idx, p, e.target.value)}
                                  className="h-6 w-20 px-1.5 font-mono text-[11px]"
                                />
                              </label>
                            ))}
                          </div>
                        )}

                        {features.length > 0 && (
                          <div className="flex flex-col gap-1">
                            <span className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                              Feature $STATE
                            </span>
                            <div className="flex flex-wrap gap-1">
                              {features.map((f) => {
                                const isSup = row.suppressed?.[f.key] ?? f.defaultSuppressed;
                                return (
                                  <button
                                    key={f.key}
                                    type="button"
                                    onClick={() => handleToggleFeature(idx, f.key, f.defaultSuppressed)}
                                    className={`cursor-pointer rounded border px-1.5 py-0.5 text-[10.5px] transition-colors ${
                                      isSup
                                        ? 'border-destructive/50 bg-destructive/10 text-destructive line-through'
                                        : 'border-border bg-secondary text-foreground/85 hover:border-[var(--studio-border-strong)]'
                                    }`}
                                    title={isSup ? 'Click to unsuppress feature' : 'Click to suppress feature ($STATE=S)'}
                                  >
                                    {f.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {evaluated?.ok && evaluated.bboxMM && (
                          <div className="font-mono text-[10px] text-muted-foreground">
                            Bounds: {formatBboxMM(evaluated.bboxMM)}
                          </div>
                        )}
                        {evaluated && !evaluated.ok && evaluated.error && (
                          <div className="text-[10.5px] text-destructive">{evaluated.error}</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </InspectorSection>

          {/* 2-Variant Comparison */}
          {report && report.variants.length >= 2 && (
            <InspectorSection title="Compare Variants">
              <div className="grid grid-cols-2 gap-1.5">
                <NativeSelect
                  value={compareBase}
                  onChange={(e) => setCompareBase(e.target.value)}
                  className="h-6 text-[11px]"
                  aria-label="Compare base configuration"
                >
                  {report.variants.map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.name}
                    </option>
                  ))}
                </NativeSelect>
                <NativeSelect
                  value={compareTarget}
                  onChange={(e) => setCompareTarget(e.target.value)}
                  className="h-6 text-[11px]"
                  aria-label="Compare target configuration"
                >
                  {report.variants.map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              {diffReport && (
                <MetricGrid>
                  <MetricCard
                    label="Δ Mass"
                    value={formatSignedDelta(diffReport.deltaMassG, 'g', diffReport.deltaMassPct)}
                    wide
                  />
                  <MetricCard
                    label="Δ Volume"
                    value={formatSignedDelta(diffReport.deltaVolumeMM3, 'mm³', diffReport.deltaVolumePct)}
                    wide
                  />
                </MetricGrid>
              )}
            </InspectorSection>
          )}

          {/* SolidWorks CSV Import / Export */}
          {csvOpen && (
            <InspectorSection title="SolidWorks CSV ($STATE@Feature)">
              <textarea
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                rows={5}
                spellCheck={false}
                className="w-full resize-y rounded-md border border-border bg-background p-1.5 font-mono text-[10.5px] text-foreground"
                data-cad-field="design-table-csv-text"
              />
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  onClick={handleImportCsv}
                  data-cad-action="design-table-csv-import"
                >
                  Import CSV
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setCsvText(exportRowsToCsv(rows, report))}
                >
                  Refresh CSV
                </Button>
              </div>
            </InspectorSection>
          )}
        </div>
      </InspectorAccordion>
    </div>
  );
}
