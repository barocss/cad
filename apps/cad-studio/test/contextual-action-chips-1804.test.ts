import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import type { Ctx, Selection } from '@barocss/cad-model/app';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { contextualActionChips, contextualCommandPriority } from '../src/app/modelRail.ts';
import { ContextualActionChips } from '../src/ui/ContextualActionChips.tsx';

function makeTwoBoxesCtx() {
  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [-30, -10], max: [-10, 10] },
      { kind: 'extrude', sketch: 0, height: 15 },
      { kind: 'sketch', profile: 'rectangle', min: [10, -10], max: [30, 10] },
      { kind: 'extrude', sketch: 2, height: 15 },
    ],
  };
  const evaluated = evaluateDoc(doc, 0);
  assert.ok(evaluated.ok);
  return { doc, bodies: evaluated.bodies };
}

const empty: Selection = { faces: [], edges: [], bodies: [] };

test('#1804 face selection prioritizes Sketch on Face, Extrude, Hole, Shell, Offset Face', () => {
  const { doc, bodies } = makeTwoBoxesCtx();
  const topFace = bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topFace >= 0);
  const ctx: Ctx = { doc, bodies, selection: { ...empty, faces: [{ body: 0, face: topFace }] } };

  const chips = contextualActionChips(ctx, true);
  assert.deepEqual(
    chips.map(c => c.label),
    ['Sketch on Face', 'Extrude', 'Hole', 'Shell', 'Offset Face'],
  );
  assert.deepEqual(
    chips.map(c => c.command.id),
    ['sketch', 'extrude', 'hole', 'shell', 'offset-face'],
  );
  assert.deepEqual(contextualCommandPriority(ctx).slice(0, 5), ['sketch', 'extrude', 'hole', 'shell', 'offset-face']);
});

test('#1804 edge selection prioritizes Fillet, Chamfer, Measure', () => {
  const { doc, bodies } = makeTwoBoxesCtx();
  const ctx: Ctx = { doc, bodies, selection: { ...empty, edges: [{ body: 0, edge: 0 }] } };

  const chips = contextualActionChips(ctx, true);
  assert.deepEqual(chips.slice(0, 3).map(c => c.command.id), ['fillet', 'chamfer', 'measure']);
  assert.deepEqual(chips.slice(0, 3).map(c => c.label), ['Fillet', 'Chamfer', 'Measure']);
});

test('#1804 single body selection surfaces Move, Mirror, Pattern, Isolate, Hide', () => {
  const { doc, bodies } = makeTwoBoxesCtx();
  const ctx: Ctx = { doc, bodies, selection: { ...empty, bodies: [0] } };

  const chips = contextualActionChips(ctx, true);
  assert.deepEqual(chips.map(c => c.command.id), ['move', 'mirror', 'linear-pattern']);
  assert.deepEqual(chips.map(c => c.label), ['Move', 'Mirror', 'Pattern']);

  const html = renderToStaticMarkup(
    createElement(ContextualActionChips, {
      ctx,
      current: true,
      onStart: () => {},
      isolation: { canIsolate: true, active: false, toggle: () => {} },
      onHideBodies: () => {},
    }),
  );
  assert.match(html, /data-chip-id="move"/);
  assert.match(html, /data-chip-id="mirror"/);
  assert.match(html, /data-chip-id="linear-pattern"/);
  assert.match(html, /data-chip-id="isolate"/);
  assert.match(html, /data-chip-id="hide"/);
  assert.match(html, />Isolate</);
  assert.match(html, />Hide</);
});
