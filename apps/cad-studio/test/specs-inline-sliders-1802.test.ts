import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { prefixDoc, rectanglePart, type StudioDoc } from '@barocss/cad-model/doc';
import { parameterUnit } from '../src/app/quickstartTemplates.ts';
import { ParametersPanel } from '../src/ui/ParametersPanel.tsx';

test('#1802 parameterUnit infers mm, °, ×, and unitless counts accurately', () => {
  assert.equal(parameterUnit('flange_od'), 'mm');
  assert.equal(parameterUnit('W'), 'mm');
  assert.equal(parameterUnit('draft_angle'), '°');
  assert.equal(parameterUnit('twist'), '°');
  assert.equal(parameterUnit('scale_factor'), '×');
  assert.equal(parameterUnit('fin_count'), '');
  assert.equal(parameterUnit('bolt_holes'), '');
});

test('#1802 ParametersPanel renders unit badges & inline sliders for numeric params, and formula pills without sliders for derived params', () => {
  const doc: StudioDoc = prefixDoc({
    ...rectanglePart(64, 32, 10),
    parameters: {
      W: 64,
      draft_angle: 5,
      scale_factor: 1.25,
      fin_count: 8,
      H: 32,
    },
    parameterExpressions: {
      H: 'W * 0.5',
    },
  }, 2);

  const html = renderToStaticMarkup(createElement(ParametersPanel, {
    doc,
    onChange() {},
    onError() {},
    onClose() {},
  }));

  // Unit badges rendered for mm, °, × (and omitted for unitless count)
  assert.match(html, /aria-label="Unit for W"[^>]*>mm</);
  assert.match(html, /aria-label="Unit for draft_angle"[^>]*>°</);
  assert.match(html, /aria-label="Unit for scale_factor"[^>]*>×</);
  assert.doesNotMatch(html, /aria-label="Unit for fin_count"/);

  // Plain numeric parameters get tactile inline sliders
  assert.match(html, /aria-label="Slide W"/);
  assert.match(html, /aria-label="Slide draft_angle"/);
  assert.match(html, /aria-label="Slide fin_count"/);
  assert.match(html, /aria-label="Show inline sliders"/);

  // Formula-driven parameter `H` shows computed value + `= W * 0.5` pill and NO slider
  assert.match(html, /= W \* 0\.5/);
  assert.doesNotMatch(html, /aria-label="Slide H"/);
});
