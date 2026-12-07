import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  formatWorkspaceReportCsv,
  WorkspaceKpiGrid,
  WorkspaceReportExportBar,
} from '../src/ui/WorkspaceKpiCard';
import { MapLegend } from '../src/ui/MapLegend';

test('WorkspaceKpiGrid renders unified KPI cards with badges and tones across Simulate and Manufacture', () => {
  const simHtml = renderToStaticMarkup(
    createElement(WorkspaceKpiGrid, {
      workspace: 'simulate',
      metrics: [
        { id: 'von-mises', label: 'Von Mises', value: '42.5 MPa', sub: 'Yield 276 MPa', tone: 'neutral' },
        { id: 'safety-factor', label: 'Safety', value: '6.49×', badge: 'PASS', tone: 'ok' },
        { id: 'displacement', label: 'Disp.', value: '0.012 mm', tone: 'neutral' },
      ],
    }),
  );
  assert.match(simHtml, /data-workspace-kpi-grid="simulate"/);
  assert.match(simHtml, /data-kpi-card="safety-factor"[^>]*data-kpi-tone="ok"/);
  assert.match(simHtml, /PASS/);

  const mfgHtml = renderToStaticMarkup(
    createElement(WorkspaceKpiGrid, {
      workspace: 'manufacture',
      metrics: [
        { id: 'unit-cost', label: 'Unit Cost', value: '$14.20', badge: 'BEST', tone: 'ok' },
        { id: 'dfm-status', label: 'DFM Check', value: 'Pass', badge: 'OK', tone: 'ok' },
        { id: 'cycle-cost', label: 'Batch', value: '$710', tone: 'neutral' },
      ],
    }),
  );
  assert.match(mfgHtml, /data-workspace-kpi-grid="manufacture"/);
  assert.match(mfgHtml, /\$14\.20/);
});

test('formatWorkspaceReportCsv escapes commas/quotes per RFC 4180 and WorkspaceReportExportBar exposes JSON & CSV buttons', () => {
  const csv = formatWorkspaceReportCsv([
    { metric: 'Max Stress, Von Mises', value: 42.5, unit: 'MPa', note: 'OK "pass"' },
  ]);
  assert.match(csv, /^metric,value,unit,note\n"Max Stress, Von Mises",42\.5,MPa,"OK ""pass"""\n$/);

  const barHtml = renderToStaticMarkup(
    createElement(WorkspaceReportExportBar, {
      workspace: 'simulate',
      jsonFilename: 'sim.json',
      csvFilename: 'sim.csv',
      buildJson: () => ({ ok: true }),
      buildCsv: () => csv,
    }),
  );
  assert.match(barHtml, /data-export-report="json"/);
  assert.match(barHtml, /data-export-report="csv"/);
});

test('MapLegend applies safe viewport clearance bounds and data-map-legend marker', () => {
  const html = renderToStaticMarkup(
    createElement(MapLegend, {
      map: {
        range: [0, 100],
        unit: 'MPa',
        legend: { title: 'Von Mises Stress', stops: [[0, '#2563eb'], [100, '#ef4444']] },
        thresholds: [{ label: 'Yield', value: 50 }],
      } as any,
      hover: 42.5,
    }),
  );
  assert.match(html, /data-map-legend="true"/);
  assert.match(html, /calc\(100vw - 380px\)/);
  assert.match(html, /42\.5 MPa/);
});
