import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { createValueStore } from '../src/state/valueStore';
import { ExplodeButton, explodeFactorFromPercent, explodePercentOf } from '../src/ui/ExplodeButton';
import { mateDraftGuide, MatePanel, QUICK_MATE_TYPES } from '../src/ui/MatePanel';

test('mateDraftGuide tracks Step 1 -> Step 2 -> Ready live preview -> Error states', () => {
  const s1 = mateDraftGuide({ kind: 'auto', picks: [], error: undefined });
  assert.equal(s1.step, 1);
  assert.equal(s1.step1Done, false);
  assert.match(s1.headline, /Step 1 of 2/);

  const s2 = mateDraftGuide({
    kind: 'concentric',
    picks: [{ ref: { part: 'base', face: 'hole1' } } as any],
    error: undefined,
  });
  assert.equal(s2.step, 2);
  assert.equal(s2.step1Done, true);
  assert.equal(s2.step2Done, false);
  assert.match(s2.headline, /Step 2 of 2/);

  const s3 = mateDraftGuide({
    kind: 'coincident',
    picks: [{ ref: { part: 'base', face: 'top' } } as any, { ref: { part: 'p1', face: 'bottom' } } as any],
    error: undefined,
  });
  assert.equal(s3.step, 3);
  assert.equal(s3.tone, 'ready');
  assert.match(s3.headline, /Live coincident preview active/i);

  const err = mateDraftGuide({ kind: 'coincident', picks: [{ ref: { part: 'base', face: 'top' } } as any], error: 'Incompatible faces' });
  assert.equal(err.tone, 'error');
});

test('ExplodeButton renders preset button plus continuous 0-100% explode slider', () => {
  assert.equal(explodePercentOf(0), 0);
  assert.equal(explodePercentOf(0.5), 50);
  assert.equal(explodePercentOf(1), 100);
  assert.equal(explodeFactorFromPercent(65), 0.65);

  const store = createValueStore(0.5);
  const html = renderToStaticMarkup(createElement(ExplodeButton, { store }));
  assert.match(html, /Explode ×0\.5/);
  assert.match(html, /data-explode-slider/);
  assert.match(html, /50%/);
});

test('MatePanel renders 2-step guide and quick mate types when drafting', () => {
  assert.equal(QUICK_MATE_TYPES.length, 4);
  const html = renderToStaticMarkup(
    createElement(MatePanel, {
      assembly: {
        mates: [],
        problems: [],
        freedom: {},
        selected: null,
        draft: { kind: 'coincident', picks: [], flip: false, distance: 0, angle: 90 },
        tableFor: () => undefined,
        start: () => {},
        cancel: () => {},
        setDraft: () => {},
        pickFace: () => {},
        select: () => {},
        edit: () => null,
        remove: () => {},
        lock: () => null,
      } as any,
      instances: [],
      onRefused: () => {},
    }),
  );
  assert.match(html, /data-mate-step-guide/);
  assert.match(html, /data-mate-quick-types/);
  assert.match(html, /1\. Reference/);
  assert.match(html, /2\. Mating/);
});
