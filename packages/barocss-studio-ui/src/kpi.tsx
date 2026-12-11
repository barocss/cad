import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Button } from './button';
import { StatusBanner } from './panel';
import { cn } from './utils';

export type KpiTone = 'ok' | 'warn' | 'error' | 'neutral';

export interface KpiMetric {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly sub?: string;
  readonly badge?: string;
  readonly tone?: KpiTone;
}

const KPI_TONE_CLASS: Record<KpiTone, string> = {
  ok: 'border-[color-mix(in_srgb,var(--studio-ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--studio-ok)_10%,transparent)]',
  warn: 'border-[color-mix(in_srgb,var(--studio-warn)_40%,transparent)] bg-[color-mix(in_srgb,var(--studio-warn)_10%,transparent)]',
  error: 'border-[color-mix(in_srgb,var(--studio-danger)_45%,transparent)] bg-[color-mix(in_srgb,var(--studio-danger)_10%,transparent)]',
  neutral: 'border-border/70 bg-[var(--studio-field)]',
};

const KPI_BADGE_CLASS: Record<KpiTone, string> = {
  ok: 'bg-[color-mix(in_srgb,var(--studio-ok)_20%,transparent)] text-[var(--studio-ok)]',
  warn: 'bg-[color-mix(in_srgb,var(--studio-warn)_20%,transparent)] text-[var(--studio-warn)]',
  error: 'bg-[color-mix(in_srgb,var(--studio-danger)_20%,transparent)] text-[var(--studio-danger)]',
  neutral: 'bg-muted text-muted-foreground',
};

export interface KpiGridProps extends ComponentProps<'div'> {
  metrics: readonly KpiMetric[];
  columns?: 2 | 3;
}

/**
 * Compact engineering KPI summary grid (`Von Mises`, `Safety`, `Disp.`, `Cost`, `Cycle Time`)
 * shared across Simulate, Manufacture, Verification Labs, and CAD Viewer.
 */
function KpiGrid({ metrics, columns = 3, className, ...props }: KpiGridProps) {
  return (
    <div
      role="group"
      data-slot="kpi-grid"
      className={cn('grid gap-1.5', columns === 2 ? 'grid-cols-2' : 'grid-cols-3', className)}
      {...props}
    >
      {metrics.map(item => {
        const tone = item.tone ?? 'neutral';
        return (
          <div
            key={item.id}
            data-slot="kpi-card"
            data-kpi-card={item.id}
            data-kpi-tone={tone}
            className={cn(
              'flex min-w-0 flex-col gap-0.5 rounded-md border px-2 py-1.5',
              KPI_TONE_CLASS[tone],
            )}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="truncate text-[10px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
                {item.label}
              </span>
              {item.badge && (
                <span className={cn('shrink-0 rounded px-1 py-px text-[9.5px] font-semibold', KPI_BADGE_CLASS[tone])}>
                  {item.badge}
                </span>
              )}
            </div>
            <div className="truncate font-mono text-[12px] font-bold text-foreground tabular-nums">
              {item.value}
            </div>
            {item.sub && (
              <div className="truncate text-[10.5px] text-muted-foreground">{item.sub}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Escape a cell per RFC 4180 CSV and serialize an array of flat records. */
function formatReportCsv(rows: readonly Record<string, string | number | boolean | null | undefined>[]): string {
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

function downloadTextReport(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface ReportExportBarProps extends ComponentProps<'div'> {
  scopeLabel: string;
  scopeId?: string;
  jsonFilename: string;
  csvFilename: string;
  buildJson(): unknown;
  buildCsv(): string;
  icon?: ReactNode;
}

/**
 * Shared 1-click JSON & CSV report export bar with transient confirmation banner.
 */
function ReportExportBar({
  scopeLabel,
  scopeId,
  jsonFilename,
  csvFilename,
  buildJson,
  buildCsv,
  icon,
  className,
  ...props
}: ReportExportBarProps) {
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
    <div
      data-slot="report-export-bar"
      data-workspace-report-export={scopeId}
      className={cn('mt-2 flex flex-col gap-1.5', className)}
      {...props}
    >
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-export-report="json"
          aria-label={`Export ${scopeLabel} report JSON`}
          onClick={() => {
            downloadTextReport(jsonFilename, JSON.stringify(buildJson(), null, 2), 'application/json;charset=utf-8');
            flash(`Saved ${jsonFilename}`);
          }}
        >
          {icon} Export JSON
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-export-report="csv"
          aria-label={`Export ${scopeLabel} report CSV`}
          onClick={() => {
            downloadTextReport(csvFilename, buildCsv(), 'text/csv;charset=utf-8');
            flash(`Saved ${csvFilename}`);
          }}
        >
          {icon} Export CSV
        </Button>
      </div>
      {notice && (
        <StatusBanner
          tone="ok"
          data-report-export-status={scopeId}
          className="px-2 py-1 text-[11px]"
        >
          {notice}
        </StatusBanner>
      )}
    </div>
  );
}

export { KpiGrid, ReportExportBar, formatReportCsv, downloadTextReport };
