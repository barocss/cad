import {
  KpiGrid,
  ReportExportBar,
  downloadTextReport,
  formatReportCsv,
  type KpiMetric,
  type KpiTone,
} from '@/components/ui/kpi';
import { Icon } from './atoms';

export type { KpiTone };
export type WorkspaceKpiMetric = KpiMetric;

/**
 * Unified KPI result summary grid shared by Simulate (FEA / Digital Twin)
 * and Manufacture (DFM-to-Cost / CAM / Print) workspaces.
 * Delegates to `@barocss/studio-ui/kpi` (`KpiGrid`).
 */
export function WorkspaceKpiGrid({
  workspace,
  metrics,
}: {
  workspace: 'simulate' | 'manufacture';
  metrics: readonly WorkspaceKpiMetric[];
}) {
  return (
    <KpiGrid
      metrics={metrics}
      data-workspace-kpi-grid={workspace}
      aria-label={`${workspace === 'simulate' ? 'Simulation' : 'Manufacturing'} key metrics`}
    />
  );
}

/** Escape a cell per RFC 4180 CSV and serialize an array of flat records. */
export const formatWorkspaceReportCsv = formatReportCsv;

export const downloadWorkspaceReport = downloadTextReport;

/**
 * Unified 1-click JSON & CSV report export bar for Simulate & Manufacture results.
 * Delegates to `@barocss/studio-ui/kpi` (`ReportExportBar`).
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
  return (
    <ReportExportBar
      scopeLabel={workspace}
      scopeId={workspace}
      jsonFilename={jsonFilename}
      csvFilename={csvFilename}
      buildJson={buildJson}
      buildCsv={buildCsv}
      icon={<Icon name="download" small />}
    />
  );
}
