import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import {
  canUseSmartLivePreview,
  collectModifiedParameters,
  isParameterModified,
  parseDirectParameterValue,
} from '../src/ui/quickParamHelpers.ts';
import { QuickParameterSliders } from '../src/ui/QuickParameterSliders.tsx';

test('#1803 parseDirectParameterValue parses decimals and rejects blank/non-numeric strings', () => {
  assert.equal(parseDirectParameterValue('72.5'), 72.5);
  assert.equal(parseDirectParameterValue('  12  '), 12);
  assert.equal(parseDirectParameterValue('-4.25'), -4.25);
  assert.equal(parseDirectParameterValue(''), null);
  assert.equal(parseDirectParameterValue('abc'), null);
  assert.equal(parseDirectParameterValue('NaN'), null);
});

test('#1803 initial-snapshot modification detection and smart <40ms Live preview gating', () => {
  const initial = { plate_width: 48, thickness: 5, bolt_radius: 1.75 };
  const current = { plate_width: 72.5, thickness: 5, bolt_radius: 2.2 };

  assert.equal(isParameterModified(72.5, 48), true);
  assert.equal(isParameterModified(5, 5), false);
  assert.deepEqual(
    collectModifiedParameters(['plate_width', 'thickness', 'bolt_radius'], current, initial),
    ['plate_width', 'bolt_radius'],
  );

  // Smart Live preview activates ONLY when enabled, worker is idle, and last rebuild < 40 ms
  assert.equal(canUseSmartLivePreview(true, 18, false), true);
  assert.equal(canUseSmartLivePreview(true, 39.9, false), true);
  assert.equal(canUseSmartLivePreview(true, 40, false), false);
  assert.equal(canUseSmartLivePreview(true, 120, false), false);
  assert.equal(canUseSmartLivePreview(true, 18, true), false);
  assert.equal(canUseSmartLivePreview(false, 18, false), false);
  assert.equal(canUseSmartLivePreview(true, null, false), false);
});

test('#1803 QuickParameterSliders SSR exposes clickable direct-edit values and Live toggle', () => {
  const html = renderToStaticMarkup(createElement(QuickParameterSliders, {
    parameters: { plate_width: 48, thickness: 5 },
    surfacedNames: ['plate_width', 'thickness'],
    lastMs: 14,
    onChangeParameter() {},
    onOpenAllParameters() {},
    onDismiss() {},
  }));

  assert.match(html, /aria-label="Edit value of plate_width"/);
  assert.match(html, /aria-label="Edit value of thickness"/);
  assert.match(html, /aria-label="Toggle live preview while dragging"/);
  assert.match(html, /48 mm/);
  assert.match(html, /5 mm/);
});
