import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { commands, type Ctx } from '@barocss/cad-model/app/commands';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { setDrivenDimension } from '@barocss/cad-model/engine/parameters';
import { contextualActionChips } from '../src/app/modelRail';
import { xyPlane } from '@barocss/cad-model/sketch/plane';
import type { SketchState } from '@barocss/cad-model/sketch/types';
import { MeasurementInspector } from '../src/ui/MeasurementInspector';
import { ModelTools } from '../src/ui/ModelTools';
import { paletteList } from '../src/ui/paletteList';
import { ParametersPanel } from '../src/ui/ParametersPanel';
import { StudioNoticeStack } from '../src/ui/StudioNoticeStack';

const studioRoot = resolve(import.meta.dirname, '..');

test('#1213 Studio contextualActionChips surfaces Loft when two solid flat faces are picked', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5], plane: { origin: [0, 0, 25], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 });

  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 2);
  const top0 = ev.bodies[0].mesh.faces.findIndex(f => Math.abs(f.normal[2] - 1) < 1e-6);
  const bot1 = ev.bodies[1].mesh.faces.findIndex(f => Math.abs(f.normal[2] + 1) < 1e-6);
  assert.ok(top0 >= 0 && bot1 >= 0);

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: top0 }, { body: 1, face: bot1 }] } };
  const chips = contextualActionChips(ctx, true);
  assert.ok(chips.some(c => c.command.id === 'loft' && c.label === 'Loft'));
});

test('#1213 Studio ParametersPanel renders driven dimensions, Used by list, and selection highlight', () => {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { W: 40 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10], plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 });
  doc = setDrivenDimension(doc, 'gap', {
    kind: 'face-distance',
    a: { body: { node: 1, side: 'solid' }, face: 'n1.top' },
    b: { body: { node: 3, side: 'solid' }, face: 'n3.bottom' },
  });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [35, 0], radius: { expr: 'gap / 4' } });
  doc = withNode(doc, { kind: 'extrude', sketch: 4, height: { expr: 'gap / 2' } });

  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const html = renderToStaticMarkup(createElement(ParametersPanel, {
    doc,
    bodies: ev.bodies,
    drivenValues: { gap: 20 },
    selectedParameter: 'W',
    highlightedUsage: { parameter: 'gap', nodeIndex: 5 },
    onSelectUsage() {},
    onDrivenChange() {},
    onChange() {},
    onError() {},
    onClose() {},
  }));

  assert.match(html, /DRIVEN DIMENSIONS/);
  assert.match(html, /aria-label="Name of gap"/);
  assert.match(html, /param-driven-badge[^>]*>Driven</);
  assert.match(html, /Used by references for gap/);
  assert.match(html, /Used by references for W/);
  assert.match(html, /class="param-used-chip is-highlighted"/);
  assert.match(html, /aria-pressed="true"/);
});

test('#1213 Studio MeasurementInspector surfaces Save driven input when measurable ref exists', () => {
  const html = renderToStaticMarkup(createElement(MeasurementInspector, {
    pickFilter: 'all',
    targets: [],
    items: [],
    measured: null,
    canSaveDriven: true,
    onSaveDriven: () => ({ ok: true as const }),
    onClose() {},
  }));
  assert.match(html, /aria-label="Driven dimension name"/);
  assert.match(html, />Save driven</);
});

test('#1213 Auto-finish sketch on tool launch: Palette, ModelTools sketch rail, Toast Edit Sketch, and controller wiring', () => {
  const baseCtx: Ctx = { doc: emptyDoc(), bodies: [], selection: { bodies: [], edges: [], faces: [] } };
  const rowsClosed = paletteList('Extrude', baseCtx, commands);
  assert.equal(rowsClosed[0].c.id, 'extrude');
  assert.equal(rowsClosed[0].a.ok, false);

  const rowsAutoFinish = paletteList('Extrude', baseCtx, commands, { hasGeometry: true });
  assert.equal(rowsAutoFinish[0].c.id, 'extrude');
  assert.equal(rowsAutoFinish[0].a.ok, true);

  const activeSketch: SketchState = { plane: xyPlane(), tool: 'rectangle', shape: null, base: null };
  const toolsHtml = renderToStaticMarkup(createElement(ModelTools, {
    workspace: 'Design',
    sketch: activeSketch,
    setSketch() {},
    clearSketchProfile() {},
    sketchWorkspace: { request() {}, rememberFocus() {} },
    command: { ctx: baseCtx, current: true, activeId: null, startTool() {}, toolDragStart() {}, toolDragEnd() {} },
    panels: { bomOpen: false, setBomOpen() {}, rebuildOpen: false, setRebuildOpen() {}, variantsOpen: false, setVariantsOpen() {} },
  }));
  for (const label of ['Extrude', 'Revolve', 'Loft', 'Sweep']) {
    assert.match(toolsHtml, new RegExp(`aria-label="${label}"`), `Sketch toolbar should expose ${label}`);
  }

  const toastHtml = renderToStaticMarkup(createElement(StudioNoticeStack, {
    recovery: null,
    notice: {
      title: 'Sketch 1 auto-finished · Extrude',
      hint: 'Jump straight back to edit the sketch anytime.',
      detail: '',
      action: { label: 'Edit Sketch', run() {} },
    },
    restoreRecovery() {},
    discardRecovery() {},
    children: null,
  }));
  assert.match(toastHtml, />Edit Sketch</);

  const sessionSrc = readFileSync(resolve(studioRoot, 'src/app/controllers/useStudioSessionController.ts'), 'utf8');
  assert.match(sessionSrc, /autoFinishSketchForLaunchRef/);
  assert.match(sessionSrc, /label:\s*'Edit Sketch'/);
});
