import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Icon } from './atoms';

export type KpiTone = 'ok' | 'warn' | 'error' | 'neutral';

export interface WorkspaceKpiMetric {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly sub?: string;
  readonly badge?: string;
  readonly tone?: KpiTone;
}

const TONE_CLASS: Record<KpiTone, string> = {
  ok: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  warn: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  error: 'border-destructive/45 bg-destructive/10 text-destructive',
  neutral: 'border-border/70 bg-background/50 text-foreground',
};

const BADGE_CLASS: Record<KpiTone, string> = {
  ok: 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300',
  warn: 'bg-amber-500/20 text-amber-700 dark:text-amber-300',
  error: 'bg-destructive/20 text-destructive',
  neutral: 'bg-muted text-muted-foreground',
};

/**
 * Unified KPI result summary grid shared by Simulate (FEA / Digital Twin)
 * and Manufacture (DFM-to-Cost / CAM / Print) workspaces.
 */
export function WorkspaceKpiGrid({
  workspace,
  metrics,
}: {
  workspace: 'simulate' | 'manufacture';
  metrics: readonly WorkspaceKpiMetric[];
}) {
  return (
    <div
      className="grid grid-cols-3 gap-1.5"
      data-workspace-kpi-grid={workspace}
      role="group"
      aria-label={`${workspace === 'simulate' ? 'Simulation' : 'Manufacturing'} key metrics`}
    >
      {metrics.map(item => {
        const tone = item.tone ?? 'neutral';
        return (
          <div
            key={item.id}
            data-kpi-card={item.id}
            data-kpi-tone={tone}
            className={`flex min-w-0 flex-col gap-0.5 rounded-md border px-2 py-1.5 ${TONE_CLASS[tone]}`}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="truncate text-[9px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
                {item.label}
              </span>
              {item.badge && (
                <span className={`shrink-0 rounded px-1 py-px text-[9px] font-semibold ${BADGE_CLASS[tone]}`}>
                  {item.badge}
                </span>
              )}
            </div>
            <div className="truncate font-mono text-[12px] font-bold tabular-nums text-foreground">
              {item.value}
            </div>
            {item.sub && (
              <div className="truncate text-[10px] text-muted-foreground">{item.sub}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Escape a cell per RFC 4180 CSV and serialize an array of flat records. */
export function formatWorkspaceReportCsv(rows: readonly Record<string, string | number | boolean | null | undefined>[]): string {
  if (!rows.length) return '';
  const headers = Array.from(new Set(rows.flatMap(r => Object.keys(r))));
  const esc = (raw: unknown): string => {
    if (raw === null || raw === undefined) return '';
    const s = String(raw);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(',')];
  for (const row of rows) {
    lines.push(headers.map(h => esc(row[h])).join(','));
  }
  return lines.join('\n') + '\n';
}

export function downloadWorkspaceReport(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Unified 1-click JSON & CSV report export bar for Simulate & Manufacture results.
 */
export function WorkspaceReportExportBar({
  workspace,
  jsonFilename,
  csvFilename,
  buildJson,
  buildCsv,
}: {
  workspace: 'simulate' | 'manufacture';
  jsonFilename: string;
  csvFilename: string;
  buildJson(): unknown;
  buildCsv(): string;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const flash = (msg: string) => {
    setNotice(msg);
    if (timerRef.current !== null && typeof window !== 'undefined') window.clearTimeout(timerRef.current);
    if (typeof window !== 'undefined') {
      timerRef.current = window.setTimeout(() => { setNotice(null); timerRef.current = null; }, 4500);
    }
  };
  useEffect(() => () => {
    if (timerRef.current !== null && typeof window !== 'undefined') window.clearTimeout(timerRef.current);
  }, []);

  return (
    <div className="mt-2 flex flex-col gap-1" data-workspace-report-export={workspace}>
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-export-report="json"
          aria-label={`Export ${workspace} report JSON`}
          onClick={() => {
            downloadWorkspaceReport(jsonFilename, JSON.stringify(buildJson(), null, 2), 'application/json;charset=utf-8');
            flash(`Saved ${jsonFilename}`);
          }}
        >
          <Icon name="download" small /> Export JSON
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-export-report="csv"
          aria-label={`Export ${workspace} report CSV`}
          onClick={() => {
            downloadWorkspaceReport(csvFilename, buildCsv(), 'text/csv;charset=utf-8');
            flash(`Saved ${csvFilename}`);
          }}
        >
          <Icon name="download" small /> Export CSV
        </Button>
      </div>
      {notice && (
        <div
          role="status"
          data-report-export-status={workspace}
          className="rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300"
        >
          {notice}
        </div>
      )}
    </div>
  );
}
