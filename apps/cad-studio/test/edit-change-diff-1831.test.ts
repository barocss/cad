import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { prefixDoc, rectanglePart, type StudioDoc } from '@barocss/cad-model/doc';
import {
  formatParameterDelta,
  formatVolumeDelta,
  hasVisibleEditDiffGeometry,
  summarizeEditDiffOverlay,
} from '../src/app/editChangeDiffHelpers.ts';
import { ParametersPanel } from '../src/ui/ParametersPanel.tsx';

test('#1831 formatParameterDelta produces green add and red remove delta badges cleanly', () => {
  assert.equal(formatParameterDelta(42, 42, 'mm'), null);
  assert.equal(formatParameterDelta(42, undefined, 'mm'), null);

  const added = formatParameterDelta(59, 42, 'mm');
  assert.deepEqual(added, { sign: 'add', delta: 17, text: '+17 mm' });

  const removed = formatParameterDelta(8.5, 10, 'mm');
  assert.deepEqual(removed, { sign: 'remove', delta: -1.5, text: '−1.5 mm' });

  const angleAdd = formatParameterDelta(12.5, 5, '°');
  assert.deepEqual(angleAdd, { sign: 'add', delta: 7.5, text: '+7.5 °' });

  const countRemove = formatParameterDelta(6, 8, '');
  assert.deepEqual(countRemove, { sign: 'remove', delta: -2, text: '−2' });
});

test('#1831 formatVolumeDelta and summarizeEditDiffOverlay summarize green added / red removed volume overlays', () => {
  assert.equal(formatVolumeDelta(0, 'add'), null);
  assert.equal(formatVolumeDelta(450, 'add'), '+450 mm³');
  assert.equal(formatVolumeDelta(14250, 'add'), '+14.3 cm³');
  assert.equal(formatVolumeDelta(1820, 'remove'), '−1.82 cm³');

  const emptyOverlay = { method: 'boolean' as const, added: null, removed: null };
  assert.equal(hasVisibleEditDiffGeometry(emptyOverlay), false);
  assert.equal(summarizeEditDiffOverlay(emptyOverlay), null);

  const populatedOverlay = {
    method: 'boolean' as const,
    added: { mesh: { positions: new Float32Array([0, 0, 0]), normals: new Float32Array([0, 0, 1]), indices: new Uint32Array([0, 1, 2]) }, volume: 22400, center: [0, 0, 0] as [number, number, number] },
    removed: { mesh: { positions: new Float32Array([0, 0, 0]), normals: new Float32Array([0, 0, 1]), indices: new Uint32Array([0, 1, 2]) }, volume: 1500, center: [0, 0, 0] as [number, number, number] },
  };
  assert.equal(hasVisibleEditDiffGeometry(populatedOverlay as never), true);
  assert.deepEqual(summarizeEditDiffOverlay(populatedOverlay as never), {
    addedText: '+22.4 cm³',
    removedText: '−1.5 cm³',
    addedMM3: 22400,
    removedMM3: 1500,
  });
});

test('#1831 ParametersPanel exposes 3D Diff toggle when wired', () => {
  const doc: StudioDoc = prefixDoc({
    ...rectanglePart(64, 32, 10),
    parameters: { flange_radius: 42, flange_thick: 10 },
  }, 2);
  const html = renderToStaticMarkup(createElement(ParametersPanel, {
    doc,
    showEditDiff: true,
    onToggleEditDiff() {},
    onChange() {},
    onError() {},
    onClose() {},
  }));
  assert.match(html, /aria-label="Show 3D change diff"/);
  assert.match(html, /3D Diff/);
});
