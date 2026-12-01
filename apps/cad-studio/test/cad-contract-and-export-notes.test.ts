import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { readDrawing } from '@barocss/cad-model/drawing/types';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import {
  BANNED_PRIMARY_UI_JARGON,
  UI_COPY_LIMITS,
  cadContractAttrs,
  isAuditMode,
  parseCadCompat,
} from '../src/ui/cadContract';
import { AuditDisclosure } from '../src/ui/AuditDisclosure';
import { InfoTip } from '../src/ui/InfoTip';
import { collectDrawingExportNotes } from '../src/ui/drawing/exportNotes';
import { ExportActions } from '../src/ui/drawing/ExportActions';
import { IssuesList } from '../src/ui/drawing/IssuesList';
import { DrawingBodyScopeControls } from '../src/ui/drawing/DrawingBodyScopeControls';
import { FitListControls } from '../src/ui/drawing/FitListControls';

test('cadContractAttrs builds sorted unique data-cad-* attributes', () => {
  const attrs = cadContractAttrs({
    status: 'ready',
    errorCode: 'E_TEST',
    severity: 'warning',
    scope: 'whole-part',
    auditId: 'drawing-export-notes',
    auditKind: 'compat',
    compatIds: ['ordinate-group', 'arc-length', 'ordinate-group', ''],
    count: 2,
  });
  assert.deepEqual(attrs, {
    'data-cad-status': 'ready',
    'data-cad-error-code': 'E_TEST',
    'data-cad-severity': 'warning',
    'data-cad-scope': 'whole-part',
    'data-cad-audit-id': 'drawing-export-notes',
    'data-cad-audit-kind': 'compat',
    'data-cad-compat': 'arc-length,ordinate-group',
    'data-cad-count': '2',
  });
  assert.deepEqual(parseCadCompat(attrs['data-cad-compat']), ['arc-length', 'ordinate-group']);
  assert.deepEqual(parseCadCompat(''), []);
  assert.equal(isAuditMode('?audit=1'), true);
  assert.equal(isAuditMode('?audit=0'), false);
  assert.equal(isAuditMode(''), false);
  assert.ok(UI_COPY_LIMITS.tooltipDescMaxChars === 60);
  assert.ok(BANNED_PRIMARY_UI_JARGON.includes('provenance'));
});

test('InfoTip renders compact hover/focus trigger with data-tip attributes', () => {
  const html = renderToStaticMarkup(
    createElement(InfoTip, {
      title: 'Drawing checks',
      desc: 'No overlaps or lost references.',
      auditId: 'checks-tip',
    }),
  );
  assert.match(html, /class="cad-info-tip"/);
  assert.match(html, /data-tip="Drawing checks"/);
  assert.match(html, /data-tip-desc="No overlaps or lost references\."/);
  assert.match(html, /data-cad-audit-id="checks-tip"/);
  assert.match(html, /aria-label="Drawing checks"/);
});

test('AuditDisclosure is collapsed by default and supports defaultOpen and count pill', () => {
  const closedHtml = renderToStaticMarkup(
    createElement(
      AuditDisclosure,
      {
        auditId: 'demo-audit',
        kind: 'compat',
        summary: 'DXF / CSV compatibility',
        compatIds: ['shortened-radius'],
        count: 1,
      },
      createElement('div', { role: 'note' }, 'Note text'),
    ),
  );
  assert.match(closedHtml, /<details class="cad-audit-disclosure" data-cad-audit-id="demo-audit"/);
  assert.doesNotMatch(closedHtml, /<details[^>]*\sopen(?:=|\s|>)/);
  assert.match(closedHtml, /data-cad-compat="shortened-radius"/);
  assert.match(closedHtml, /class="cad-audit-count"/);

  const openHtml = renderToStaticMarkup(
    createElement(
      AuditDisclosure,
      {
        auditId: 'demo-audit',
        kind: 'disclaimer',
        summary: 'Audit details',
        defaultOpen: true,
      },
      createElement('div', null, 'Open body'),
    ),
  );
  assert.match(openHtml, /<details[^>]*\sopen(?:=|\s|>)/);
});

test('collectDrawingExportNotes collects all 20 active compatibility caveats and skips hidden/inactive items', () => {
  const empty = collectDrawingExportNotes(null);
  assert.equal(empty.compatNotes.length, 0);
  assert.deepEqual(empty.compatIds, []);
  assert.equal(empty.allNotes.length, 1);
  assert.equal(empty.allNotes[0].id, 'dimension-csv');

  // Inactive/hidden items must not trigger compatibility notes.
  const inactiveSheet = {
    groups: [{ id: 'g1', marks: [{ kind: 'hatch', svgTextExclusions: [] }] }],
    dimensions: [
      { ok: true, dim: { id: 'r1', kind: 'radius', foreshorten: undefined } },
      { ok: true, dim: { id: 'l1', kind: 'linear', extensionJog: { side: 'a' }, hideExtension: 'a' } },
    ],
    crossingBreaks: [{ status: 'skipped' }],
    arcCenterlines: [{ ok: false }],
    centerMarkGroups: [{ ok: true, item: { connectingLines: false } }],
    bisectorCenterlines: [{ ok: false }],
    virtualSharps: [{ ok: false }],
    centerOfMass: [{ ok: true, item: { hidden: true } }],
    ordinateGroups: [{ ok: false }],
    holeTables: [{ ok: false }],
    revisionMarkers: [{ ok: true, marker: { hidden: true } }],
    inspectionItems: [{ status: 'lost' }],
    edgeConditions: [{ ok: false }],
  } as unknown as Parameters<typeof collectDrawingExportNotes>[0];
  assert.deepEqual(collectDrawingExportNotes(inactiveSheet).compatIds, []);

  // All 20 active caveats.
  const activeSheet = {
    groups: [
      { id: 'h1', marks: [{ kind: 'hatch', svgTextExclusions: [{ x: 0 }] }] },
      { id: 'rad1', marks: [{ kind: 'polyline' }] },
    ],
    dimensions: [
      { ok: true, dim: { id: 'rad1', kind: 'radius', foreshorten: { origin: [0, 0] } } },
      { ok: true, dim: { id: 'lin1', kind: 'linear', arrowPlacement: 'inside' } },
      { ok: true, dim: { id: 'lin2', kind: 'linear', extensionJog: { side: 'a' }, hideExtension: 'b' } },
      { ok: true, dim: { id: 'al1', kind: 'arc-length' } },
      { ok: true, dim: { id: 'ch1', kind: 'chamfer' } },
      { ok: true, dim: { id: 'rt1', kind: 'radial-thickness' } },
      { ok: true, dim: { id: 'cd1', kind: 'cylinder-diameter' } },
      { ok: true, dim: { id: 'cs1', kind: 'circle-separation' } },
    ],
    crossingBreaks: [{ status: 'applied' }],
    arcCenterlines: [{ ok: true }],
    centerMarkGroups: [{ ok: true, item: { connectingLines: true } }],
    bisectorCenterlines: [{ ok: true }],
    virtualSharps: [{ ok: true }],
    centerOfMass: [{ ok: true, item: { hidden: false } }],
    ordinateGroups: [{ ok: true }],
    holeTables: [{ ok: true }],
    revisionMarkers: [{ ok: true, marker: { hidden: false } }],
    inspectionItems: [{ status: 'ok' }],
    edgeConditions: [{ ok: true }],
  } as unknown as Parameters<typeof collectDrawingExportNotes>[0];

  const active = collectDrawingExportNotes(activeSheet);
  assert.equal(active.compatNotes.length, 20);
  assert.equal(active.allNotes.length, 21);
  assert.ok(active.compatIds.includes('shortened-radius'));
  assert.ok(active.compatIds.includes('edge-condition'));
  const radiusNote = active.compatNotes.find(n => n.id === 'shortened-radius');
  assert.equal(radiusNote?.ariaLabel, 'DXF radius display compatibility');
  assert.match(radiusNote?.detail ?? '', /display block.*redraws.*ordinary radius.*Use SVG/);
});

test('ExportActions collapses all notes inside AuditDisclosure and keeps button titles <= 60 chars', () => {
  const settings = readDrawing({});
  const sheet = {
    groups: [{ id: 'rad1', marks: [{ kind: 'polyline' }] }],
    dimensions: [{ ok: true, dim: { id: 'rad1', kind: 'radius', foreshorten: { origin: [0, 0] } } }],
    arcCenterlines: [{ ok: true }],
  } as unknown as Parameters<typeof ExportActions>[0]['sheet'];
  const views = {
    front: { edges: [1, 2] },
    top: { edges: [1] },
    right: { edges: [] },
    iso: { edges: [] },
  } as unknown as Parameters<typeof ExportActions>[0]['views'];

  const html = renderToStaticMarkup(
    createElement(ExportActions, {
      canExportDimensionCsv: true,
      exportDimensionCsv: () => {},
      canExportInspectionCsv: false,
      exportInspectionCsv: () => {},
      sheets: 2,
      sheet,
      canExportPdf: true,
      layout: { scale: 1 } as Parameters<typeof ExportActions>[0]['layout'],
      views,
      cuts: [],
      settings,
      dxfVersion: 'AC1015',
      setDxfVersion: () => {},
      dxfCut: undefined,
      setDxfSection: () => {},
      confirmation: null,
      exportSvg: () => {},
      exportPdf: () => {},
      exportDxf: () => {},
      exportSectionDxf: () => {},
    }),
  );

  // Collapsed disclosure with machine-readable data-cad-compat and count=2.
  assert.match(html, /data-cad-audit-id="drawing-export-notes"/);
  assert.match(html, /data-cad-compat="arc-centerline,shortened-radius"/);
  assert.match(html, /data-cad-count="2"/);
  assert.doesNotMatch(html, /<details[^>]*\sopen(?:=|\s|>)/);

  // Every role="note" sits inside the single AuditDisclosure (none leaked outside it).
  const beforeDisclosure = html.slice(0, html.indexOf('<details'));
  assert.doesNotMatch(beforeDisclosure, /role="note"/);

  // All title tooltips stay concise (<= 60 chars).
  for (const match of html.matchAll(/title="([^"]*)"/g)) {
    assert.ok(
      match[1].length <= UI_COPY_LIMITS.tooltipDescMaxChars,
      `Tooltip too long (${match[1].length} chars): ${match[1]}`,
    );
  }
});

test('IssuesList, DrawingBodyScopeControls, and FitListControls replace inline prose walls with InfoTip & contracts', () => {
  const views = { front: { edges: [] }, top: { edges: [] }, right: { edges: [] }, iso: { edges: [] } } as unknown as Parameters<typeof IssuesList>[0]['views'];
  const cleanIssuesHtml = renderToStaticMarkup(
    createElement(IssuesList, {
      issues: [],
      scope: { kind: 'part' },
      views,
      fixIssue: () => {},
      fixEvery: () => {},
      onSelectDimension: () => {},
      onSelectTarget: () => {},
    }),
  );
  assert.match(cleanIssuesHtml, /All checks passed/);
  assert.match(cleanIssuesHtml, /data-cad-status="ready"/);
  assert.doesNotMatch(cleanIssuesHtml, /every hole, step and overall size/);

  const datumOutsideHtml = renderToStaticMarkup(
    createElement(IssuesList, {
      issues: [{ code: 'DATUM_TARGET_OUTSIDE', severity: 'warning', message: 'Target A1 is outside view; move it.' }],
      scope: { kind: 'part' },
      views,
      fixIssue: () => {},
      fixEvery: () => {},
      onSelectDimension: () => {},
      onSelectTarget: () => {},
    }),
  );
  assert.match(datumOutsideHtml, /data-cad-error-code="DATUM_TARGET_OUTSIDE"/);
  assert.match(datumOutsideHtml, /data-cad-audit-id="datum-target-outside-help"/);
  assert.doesNotMatch(datumOutsideHtml, /note its label and size, Remove it/);

  const doc = emptyDoc();
  const settings = readDrawing({});
  const scopeHtml = renderToStaticMarkup(
    createElement(DrawingBodyScopeControls, {
      state: { owner: {}, doc, ready: true, choices: [] },
      sourceDoc: doc,
      settings,
      onChange: () => true,
      onRefused: () => {},
      onChanged: () => {},
    }),
  );
  assert.match(scopeHtml, /aria-label="Drawing body scope"/);
  assert.match(scopeHtml, /data-cad-scope="whole-part"/);
  assert.doesNotMatch(scopeHtml, /One current base-part native solid from an Extrude/);

  const fitHtml = renderToStaticMarkup(
    createElement(FitListControls, {
      settings,
      sourceDoc: doc,
      onChange: () => true,
    }),
  );
  assert.match(fitHtml, /aria-label="Fit dimension lists"/);
  assert.match(fitHtml, /data-cad-audit-id="drawing-fit-lists-help"/);
  assert.doesNotMatch(fitHtml, /User tables are not manufacturing approval/);
});
