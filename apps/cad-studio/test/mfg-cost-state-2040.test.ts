import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { rectanglePart } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  DEFAULT_MANUFACTURE_COST_QUOTE,
  ManufactureCostDfmPanel,
  type ManufactureCostQuoteState,
} from '../src/ui/ManufactureCostDfmPanel.tsx';

test('#2040 ManufactureCostDfmPanel honors controlled quote state so ManufactureWorkspacePanel preserves inputs across tab switches', () => {
  const doc = rectanglePart(64, 32, 12);
  const res = evaluateDoc(doc, 1, 8, false);
  assert.ok(res.ok);

  const customQuote: ManufactureCostQuoteState = {
    material: 'titanium-ti6al4v',
    quantity: 250,
    toleranceTier: 'tight',
  };

  const controlledHtml = renderToStaticMarkup(createElement(ManufactureCostDfmPanel, {
    bodies: res.bodies,
    quote: customQuote,
    onQuoteChange: () => {},
  }));
  assert.match(controlledHtml, /value="titanium-ti6al4v"[^>]*selected|selected[^>]*value="titanium-ti6al4v"/);
  assert.match(controlledHtml, /value="tight"[^>]*selected|selected[^>]*value="tight"/);

  // Uncontrolled default fallback continues working for standalone consumers.
  const defaultHtml = renderToStaticMarkup(createElement(ManufactureCostDfmPanel, {
    bodies: res.bodies,
  }));
  assert.equal(DEFAULT_MANUFACTURE_COST_QUOTE.material, 'aluminum-6061');
  assert.equal(DEFAULT_MANUFACTURE_COST_QUOTE.quantity, 50);
  assert.equal(DEFAULT_MANUFACTURE_COST_QUOTE.toleranceTier, 'precision');
  assert.match(defaultHtml, /Aluminum 6061-T6/);
});
