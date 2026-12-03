import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, isValidElement, type ReactElement } from 'react';
import { directOps, emptyDirect, geometryOf, importSource, type DirectGeometry } from '@barocss/cad-model/engine';
import { renderToReadableStream } from 'react-dom/server.edge';
import { DirectPanel } from '../src/ui/DirectPanel';
import { DirectPoleEditor, type PoleControls, type PoleRow } from '../src/ui/DirectPoleEditor';

async function renderMarkup(node: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(node);
  return await new Response(stream).text();
}

function elements(node: unknown): ReactElement<Record<string, unknown>>[] {
  const out: ReactElement<Record<string, unknown>>[] = [];
  const walk = (x: unknown): void => {
    if (!x || typeof x === 'boolean' || typeof x === 'string' || typeof x === 'number') return;
    if (Array.isArray(x)) {
      for (const item of x) walk(item);
      return;
    }
    if (isValidElement(x)) {
      const el = x as ReactElement<Record<string, unknown>>;
      out.push(el);
      walk(el.props.children);
    }
  };
  walk(node);
  return out;
}

function makeDirect(): DirectGeometry {
  return importSource(
    emptyDirect(),
    `@model studio_ui_837 {
      version: 0;
      length-unit: mm;
      @curve #c { type: nurbs; degree: 2; knots: [0, 0, 0, 1, 1, 1]; control-points: [[0,0,0],[5,5,0],[10,0,0]]; weights: [1,1,1]; }
      @surface #s {
        type: nurbs;
        degree-u: 1;
        degree-v: 1;
        knots-u: [0, 0, 1, 1];
        knots-v: [0, 0, 1, 1];
        control-points: [[[0,0,0],[0,10,0]],[[10,0,0],[10,10,0]]];
        weights: [[1,1],[1,1]];
      }
    }`,
    'studio_ui_837',
  );
}

test('qualify-837 DirectPanel renders Lower degree & Remove knot controls for both Curve and Surface', async () => {
  const d = makeDirect();
  const [curveObj, surfObj] = d.objects;

  const curveMarkup = await renderMarkup(
    createElement(DirectPanel, {
      direct: d,
      selected: [curveObj.id],
      onChange: () => {},
      onSelect: () => {},
      onError: () => {},
      onHide: () => {},
    }),
  );
  assert.match(curveMarkup, /Raise degree/);
  assert.match(curveMarkup, /Lower degree/);
  assert.match(curveMarkup, /Remove knot near t/);
  assert.match(curveMarkup, /Within mm/);

  const surfMarkup = await renderMarkup(
    createElement(DirectPanel, {
      direct: d,
      selected: [surfObj.id],
      onChange: () => {},
      onSelect: () => {},
      onError: () => {},
      onHide: () => {},
    }),
  );
  assert.match(surfMarkup, /Raise degree/);
  assert.match(surfMarkup, /Lower surface degree/);
  assert.match(surfMarkup, /Remove knot near u/);
  assert.match(surfMarkup, /Within mm/);
});

test('qualify-837 DirectPoleEditor surfaces Net scope selector only when surface & editNet exist and triggers atomic row edits', async () => {
  const d = makeDirect();
  const [, surfObj] = d.objects;
  const g = geometryOf(d, surfObj);
  assert.equal(g.kind, 'surface');
  const rows: PoleRow[] = g.controlPoints.flatMap((row, i) =>
    row.map((point, j) => ({ key: `${i},${j}`, label: `P${i},${j}`, point, weight: g.weights[i][j] })),
  );
  const netCalls: unknown[] = [];
  let editedDirect = d;
  const controls: PoleControls = {
    selected: '0,0',
    select: () => {},
    edit: (_key, patch) => {
      try {
        editedDirect = directOps.editSurfacePole(editedDirect, surfObj.id, 0, 0, patch);
        return true;
      } catch {
        return false;
      }
    },
    editNet: edits => {
      netCalls.push(edits);
      try {
        editedDirect = directOps.editSurfacePoles(editedDirect, surfObj.id, edits);
        return true;
      } catch {
        return false;
      }
    },
  };
  const tree = createElement(DirectPoleEditor, { direct: d, id: surfObj.id, rows, controls });
  const markup = await renderMarkup(tree);
  assert.match(markup, /Control net scope/);
  assert.match(markup, /Single pole/);
  assert.match(markup, /U row \(all V\)/);
  assert.match(markup, /V column \(all U\)/);

  // Also test without editNet (preserves minimal single-pole contract cleanly).
  const minimalTree = createElement(DirectPoleEditor, {
    direct: d,
    id: surfObj.id,
    rows,
    controls: { selected: '0,0', select: () => {}, edit: () => {} },
  });
  const minimalMarkup = await renderMarkup(minimalTree);
  assert.doesNotMatch(minimalMarkup, /Control net scope/);

  // Verify editNet callback runs cleanly end-to-end, and out-of-range edit returns false without mutating.
  assert.equal(controls.editNet!([{ uIndex: 1, vIndex: 0, zMM: 4, weight: 2 }, { uIndex: 1, vIndex: 1, zMM: 4, weight: 2 }]), true);
  assert.equal(controls.editNet!([{ uIndex: 1, vIndex: 0, weight: 1e-7 }]), false);
  assert.equal(netCalls.length, 2);
  assert.equal((geometryOf(editedDirect, editedDirect.objects[1]) as typeof g).controlPoints[1][1][2], 4);
  assert.equal(elements(tree).length > 0, true);
});
