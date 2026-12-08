import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { commands, patchValues, type Ctx } from '@barocss/cad-model/app';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { rectanglePart } from '@barocss/cad-model/doc';
import { createValueStore } from '../src/state/valueStore';
import { loadStarterCatalogKind } from '../src/app/starterCatalogs';
import { Hud } from '../src/ui/Hud';
import type { Active } from '../src/app/commandState';

const holeCmd = commands.find(c => c.id === 'hole')!;

function makeHoleActive(withSizes: boolean): Active {
  const baseDoc = rectanglePart(40, 20, 10);
  const doc = withSizes ? (() => {
    const res = loadStarterCatalogKind(baseDoc, 'fastener-sizes');
    if ('error' in res) throw new Error(res.error);
    return res.doc;
  })() : baseDoc;
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const top = ev.bodies[0].mesh.faces.findIndex(f => f.name.split('+').includes('n1.top'));
  assert.ok(top >= 0);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [{ body: 0, face: top }], edges: [], bodies: [] } };
  const values = patchValues(holeCmd, ctx, holeCmd.defaults!(ctx), { type: 'tapped' });
  return { cmd: holeCmd, ctx, values, preview: withSizes ? 'ok' : 'error' };
}

test('#1999 Hole Tapped HUD shows 1-click Load sample fastener sizes CTA when catalog is empty and hides it once loaded', () => {
  const emptyStore = createValueStore<Active | null>(makeHoleActive(false));
  const emptyHtml = renderToStaticMarkup(createElement(Hud, {
    store: emptyStore,
    onChange() {},
    onApply() {},
    onCancel() {},
    onBoxPreset: () => false,
    onHoleOptions: () => false,
    onLoadFastenerSizes() {},
  }));
  assert.match(emptyHtml, /Load sample fastener sizes/);

  const loadedStore = createValueStore<Active | null>(makeHoleActive(true));
  const loadedHtml = renderToStaticMarkup(createElement(Hud, {
    store: loadedStore,
    onChange() {},
    onApply() {},
    onCancel() {},
    onBoxPreset: () => false,
    onHoleOptions: () => false,
    onLoadFastenerSizes() {},
  }));
  assert.doesNotMatch(loadedHtml, /Load sample fastener sizes/);
  assert.match(loadedHtml, /M6 × 1/);
});
