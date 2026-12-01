import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import type { DisplayMesh } from '@barocss/cad-model/engine/mesh';
import { dispatchTool, type ChatState } from '@barocss/cad-model/chat';
import { camPackage, type StockSolid } from '@barocss/cad-model/mfg';
import { printLayers } from '@barocss/cad-model/print/layers';
import { CamPanel } from '../src/viewport/CamPanel';
import { CamHeightfield } from '../src/viewport/camHeightfield';
import type { CamDisplay } from '../src/viewport/camDisplay';
import type { CamState } from '../src/viewport/camPreview';
import { PrintPanel } from '../src/viewport/PrintPanel';
import { extrudePrintSupport } from '../src/viewport/printSupport';
import type { PrintOptions, PrintState } from '../src/viewport/usePrintLayers';
import type { PrintPreviewPatch } from '../src/viewport/printSettings';

type ElementProps = { children?: unknown; [key: string]: unknown };
type View = ReactElement<ElementProps>;

function elements(node: unknown): View[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<ElementProps>(node)) return [];
  return [node, ...elements(node.props.children)];
}

function text(node: unknown): string {
  if (Array.isArray(node)) return node.map(text).join('');
  if (isValidElement<ElementProps>(node)) return text(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
}

function countOccurrences(haystack: string, needle: RegExp): number {
  return [...haystack.matchAll(new RegExp(needle.source, needle.flags.includes('g') ? needle.flags : needle.flags + 'g'))].length;
}

const cncFixture = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/cnc8-pocket.bcad'), 'utf8')) as StudioDoc;

function buildPrintDisplay(meshes: DisplayMesh[], layerHeight?: number, layerIndex = 0) {
  const model = printLayers(meshes, layerHeight !== undefined ? { layerHeight } : {});
  const { layer: makeLayer, ...summary } = model;
  const layer = makeLayer(layerIndex);
  return {
    count: model.count,
    display: {
      request: 1,
      summaryKey: 1,
      summary,
      layer,
      supportMesh: extrudePrintSupport(model.supportColumns),
      top: Math.min(model.height, (layer.k + 1) * model.layerHeight.value),
      supports: true,
      printed: true,
    },
  };
}

test('issue #63 CNC: production restriction and material legend appear once while Details retains metrics, tolerances, limits, and #49 omissions', async () => {
  const ev = evaluateDoc(cncFixture, 1);
  assert.ok(ev.ok);
  const pkg = camPackage(cncFixture, ev.bodies);
  const setup = pkg.setups[0];
  assert.ok(setup && 'kind' in pkg.stock);
  const removal = new CamHeightfield(pkg.stock as StockSolid, setup, pkg.tool, 1, ev.bodies.map(b => b.mesh)).evaluate(setup.moves.length);
  const lastMove = setup.moves[setup.moves.length - 1];
  const display: CamDisplay = {
    request: 1,
    packageKey: 1,
    package: pkg,
    setupIndex: 0,
    setup,
    progress: setup.moves.length,
    position: lastMove.b,
    removal,
  };
  const state: CamState = { stage: 'ready', display, package: pkg, count: setup.moves.length };
  const view = CamPanel({ options: { setup: 0, progress: setup.moves.length, cellPitch: 1 }, onOptions() {}, state }) as View;
  const allText = text(view);
  const detailsEl = elements(view).find(el => el.type === 'details');
  assert.ok(detailsEl, 'expected Details disclosure in CamPanel');
  const detailsText = text(detailsEl);
  const noteEl = elements(view).find(el => el.props.role === 'note');
  assert.ok(noteEl, 'expected top role="note" banner in CamPanel');
  const chipEl = elements(view).find(el => el.props.className === 'nfp-chip');
  assert.ok(chipEl);

  // Restriction stated once in top banner, never duplicated in Details or long hover tooltip.
  assert.equal(countOccurrences(allText, /NOT FOR PRODUCTION/i), 1);
  assert.equal(countOccurrences(allText, /G-code/i), 1);
  assert.equal(countOccurrences(allText, /display estimate/i), 1);
  assert.match(text(noteEl), /NOT FOR PRODUCTION/);
  assert.match(text(noteEl), /display estimate, no G-code/);
  assert.equal(chipEl.props.title, undefined, 'nfp-chip must not repeat pkg.banner in a hover tooltip');
  assert.doesNotMatch(detailsText, /NOT FOR PRODUCTION/i);
  assert.doesNotMatch(detailsText, /G-code/i);
  assert.doesNotMatch(detailsText, /2\.5D preview of outlines/i);

  // Material color legend appears once as chips and is not repeated in Details.
  const legendEl = elements(view).find(el => el.props.className === 'legend-chips');
  assert.ok(legendEl);
  const legendText = text(legendEl);
  assert.match(legendText, /stock left/);
  assert.match(legendText, /cut below the part/);
  assert.match(legendText, /the part/);
  assert.doesNotMatch(detailsText, /Amber:\s*stock left/i);
  assert.doesNotMatch(detailsText, /red:\s*cut below/i);
  assert.doesNotMatch(detailsText, /grey:\s*the part/i);

  // Additional technical details remain in Details.
  assert.match(detailsText, /Tool flat Ø6/);
  assert.match(detailsText, /no holder/);
  assert.match(detailsText, /Removed .* mm³/);
  assert.match(detailsText, /±.* mm across/);
  assert.match(detailsText, />0\.01 mm/);
  assert.match(detailsText, /Paths: rapid blue, feed green, plunge red, ramp yellow, retract violet/);
  assert.match(detailsText, /One setup at a time from the whole stock; no undercuts, holder collision, speeds, or feeds\./);

  // With #49 skipped operation (Ø4 hole with default Ø6 tool), omissions stay intact without duplicating warnings.
  const chat: ChatState = { doc: cncFixture, bodies: ev.bodies, turnBase: cncFixture } as never as ChatState;
  const added = await dispatchTool(
    chat,
    'run_command',
    { command: 'hole', values: { d: 4, x: 22, y: 20 }, faces: ['n1.top'] },
    async doc => evaluateDoc(doc, 1),
  );
  assert.ok(!added.isError);
  const pkgWithRefusal = camPackage(added.state.doc, added.state.bodies);
  const setupRefusal = pkgWithRefusal.setups[0];
  const removalRefusal = new CamHeightfield(
    pkgWithRefusal.stock as StockSolid,
    setupRefusal,
    pkgWithRefusal.tool,
    1,
    added.state.bodies.map(b => b.mesh),
  ).evaluate(setupRefusal.moves.length);
  const refusalView = CamPanel({
    options: { setup: 0, progress: setupRefusal.moves.length, cellPitch: 1 },
    onOptions() {},
    state: {
      stage: 'ready',
      package: pkgWithRefusal,
      count: setupRefusal.moves.length,
      display: {
        request: 2,
        packageKey: 2,
        package: pkgWithRefusal,
        setupIndex: 0,
        setup: setupRefusal,
        progress: setupRefusal.moves.length,
        position: setupRefusal.moves[setupRefusal.moves.length - 1].b,
        removal: removalRefusal,
      },
    },
  }) as View;
  assert.equal(countOccurrences(text(refusalView), /NOT FOR PRODUCTION/i), 1);
  assert.equal(countOccurrences(text(refusalView), /G-code/i), 1);
  assert.ok(elements(refusalView).some(el => 'data-cam-omissions' in el.props));
  assert.ok(elements(refusalView).some(el => 'data-cam-refusals-detail' in el.props));
});

test('issue #63 Print: layer position shown once beside slider, auto height readable without inactive input or Details repeat, production limit once, and all states readable', () => {
  const ev = evaluateDoc(cncFixture, 1);
  assert.ok(ev.ok);
  const meshes = ev.bodies.map(b => b.mesh);

  // 1. Auto mode (0.2 mm -> 100 layers): single layer readout beside slider, auto 0.2 mm without disabled input, single NOT FOR PRODUCTION.
  const autoRes = buildPrintDisplay(meshes, undefined, 0);
  assert.equal(autoRes.count, 100);
  const patches: PrintPreviewPatch[] = [];
  const autoOptions: PrintOptions = { layer: 0, supports: true, printed: true };
  const autoState: PrintState = { stage: 'ready', display: autoRes.display, count: autoRes.count };
  const autoView = PrintPanel({ options: autoOptions, onOptions: p => patches.push(p), onDirection() {}, state: autoState }) as View;
  const autoHtml = renderToStaticMarkup(createElement(PrintPanel, { options: autoOptions, onOptions() {}, onDirection() {}, state: autoState }));
  const autoText = text(autoView);
  const statusEl = elements(autoView).find(el => el.props.role === 'status');
  const selectedLayerEl = elements(autoView).find(el => el.props['aria-label'] === 'Selected print layer');
  const autoHeightEl = elements(autoView).find(el => el.props['aria-label'] === 'Auto print layer height');
  const detailsEl = elements(autoView).find(el => el.props.className === 'panel-details');
  assert.ok(statusEl && selectedLayerEl && autoHeightEl && detailsEl);

  // Layer position appears once beside the slider, not repeated in role="status".
  assert.equal(text(selectedLayerEl), '1 of 100');
  assert.doesNotMatch(text(statusEl), /\bLayer\b/i);
  assert.doesNotMatch(text(statusEl), /1 of 100/);
  assert.match(text(statusEl), /bed Z 0\.100 mm · 1 closed contours/);
  assert.equal(countOccurrences(autoText, /\b1 of 100\b/), 1);

  // Auto mode displays current estimated height once, omits inactive number input, and allows returning to manual input.
  assert.equal(text(autoHeightEl), 'auto 0.2 mm');
  assert.doesNotMatch(autoHtml, /aria-label="Print layer height \(mm\)"/);
  assert.doesNotMatch(text(detailsEl), /0\.2 mm|estimated|layer height set/i);
  const toggleEl = elements(autoView).find(el => el.props['aria-label'] === 'Set layer height');
  assert.ok(toggleEl);
  (toggleEl.props.onChange as (event: unknown) => void)({ target: { checked: true } });
  assert.deepEqual(patches.pop(), { layerHeight: 0.2 });

  // Production limit appears once; Details does not repeat Not production-ready or Display mesh estimate.
  assert.equal(countOccurrences(autoText, /NOT FOR PRODUCTION/i), 1);
  assert.equal(countOccurrences(autoText, /Display mesh estimate/i), 1);
  assert.doesNotMatch(text(detailsEl), /not production|NOT FOR PRODUCTION|Display mesh estimate/i);
  assert.match(text(detailsEl), /Preview caps select bodies, not original faces/);
  assert.match(autoText, /Top 0\.200 mm/);

  // 2. Manual mode (0.5 mm -> 40 layers): editable input shown, auto readout hidden, single layer readout "40 of 40".
  const manualRes = buildPrintDisplay(meshes, 0.5, 39);
  assert.equal(manualRes.count, 40);
  const manualOptions: PrintOptions = { layer: 39, layerHeight: 0.5, supports: true, printed: true };
  const manualState: PrintState = { stage: 'ready', display: manualRes.display, count: manualRes.count };
  const manualHtml = renderToStaticMarkup(createElement(PrintPanel, { options: manualOptions, onOptions() {}, onDirection() {}, state: manualState }));
  assert.match(manualHtml, /aria-label="Print layer height \(mm\)"[^>]*value="0\.5"/);
  assert.doesNotMatch(manualHtml, /aria-label="Auto print layer height"/);
  assert.ok(manualHtml.includes('aria-label="Selected print layer">40 of 40</span>'));
  assert.ok(manualHtml.includes('bed Z 19.750 mm · 2 closed contours'));
  assert.ok(manualHtml.includes('Top 20.000 mm'));
  assert.equal(countOccurrences(manualHtml, /40 of 40/), 1);
  assert.equal(countOccurrences(manualHtml, /NOT FOR PRODUCTION/), 1);

  // 3. Pending (generating) and empty (no result) states stay readable with production limit visible and no stale layer readout.
  const pendingHtml = renderToStaticMarkup(createElement(PrintPanel, {
    options: autoOptions,
    onOptions() {},
    onDirection() {},
    state: { stage: 'pending', display: null },
  }));
  assert.match(pendingHtml, /Pending · current source layers are not ready/);
  assert.doesNotMatch(pendingHtml, /aria-label="Selected print layer"/);
  assert.equal(countOccurrences(pendingHtml, /NOT FOR PRODUCTION/), 1);

  const emptyHtml = renderToStaticMarkup(createElement(PrintPanel, {
    options: autoOptions,
    onOptions() {},
    onDirection() {},
    state: { stage: 'pending', display: null },
    reason: 'No visible solid mesh to preview.',
  }));
  assert.match(emptyHtml, /No visible solid mesh to preview\./);
  assert.doesNotMatch(emptyHtml, /aria-label="Selected print layer"/);
  assert.equal(countOccurrences(emptyHtml, /NOT FOR PRODUCTION/), 1);
});
