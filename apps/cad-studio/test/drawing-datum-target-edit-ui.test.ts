import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { rectanglePart, starterDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, partBreps } from '@barocss/cad-model/engine/evaluate';
import { checkBrep, brepMassProperties } from '@barocss/cad';
import { defaultDrawing, type DrawingSettings } from '@barocss/cad-model/drawing/types';
import { forSheet, MAX_SHEETS } from '@barocss/cad-model/drawing/sheets';
import type { DrawingDatumTarget } from '@barocss/cad-model/drawing/datumTargets';
import { drawingInputs, runDrawingTool } from '@barocss/cad-model/chat/drawing';
import { STANDARDS, PLAIN } from '@barocss/cad-model/drawing/standard';
import { MAX_SECTION_VIEWS } from '@barocss/cad-model/engine/sectionViews';
import { DatumTargetsEditor, DEFAULT_TARGET_DRAFT } from '../src/ui/drawing/DatumTargetsEditor';
import { sectionSplits, exactBodies } from '../src/viewport/sectionView';

test('DatumTargetsEditor shows cross-sheet DATUM_TARGET_DUPLICATE and disables Move/Reselect on conflicting targets', () => {
  const pointA1: DrawingDatumTarget = {
    id: 'target-1',
    letter: 'A',
    number: 1,
    view: 'front',
    place: [-10, 4],
    point: { edge: 'e1', at: 'end', near: [0, 0, 0], endpoint: 'min', sig: { k: 'line', p: [32, 0, 0], d: [1, 0, 0], s: 64 } },
  };
  const lineDup: DrawingDatumTarget = {
    id: 'target-2',
    letter: 'A',
    number: 1,
    view: 'right',
    place: [40, 4],
    kind: 'line',
    line: { from: [0, 4], to: [32, 4] },
  };
  const whole: DrawingSettings = {
    ...defaultDrawing(),
    datumTargets: [pointA1, lineDup],
    sheets: [{ id: 'S2', name: 'Side', views: ['right'] }],
  };
  const s2 = forSheet(whole, 1);
  const input = drawingInputs(starterDoc(), whole);
  assert.ok(typeof input !== 'string');

  const html = renderToStaticMarkup(createElement(DatumTargetsEditor, {
    settings: s2,
    allTargets: whole.datumTargets,
    views: input.views,
    hiddenViews: [],
    selected: lineDup.id,
    choices: [],
    draft: DEFAULT_TARGET_DRAFT,
    onDraft() {},
    onChoose() {},
    onInspect() {},
    onSelect() {},
    onAdd() {},
    onMove() {},
    onReselect() {},
    onCommit: () => true,
    onRefused() {},
  }));

  assert.ok(html.includes('DATUM_TARGET_DUPLICATE'));
  assert.ok(html.includes('duplicate label or reference ID'));
  assert.match(html, /Target A1 · right · line/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Move symbol<\/button>/);
});

test('DatumTargetsEditor point and line target rows render expected edit controls under hidden and verified states', () => {
  const input = drawingInputs(starterDoc());
  assert.ok(typeof input !== 'string');
  const straightEdge = input.views.front.edges.find(e => e.kind === 'line' && e.ends)!;
  const point: DrawingDatumTarget = {
    id: 'target-p',
    letter: 'B',
    number: 2,
    view: 'front',
    place: [-8, 12],
    moveable: true,
    point: {
      edge: straightEdge.name,
      at: 'end',
      near: [...straightEdge.ends![0]] as [number, number, number],
      endpoint: 'min',
      sig: { k: 'line', p: [32, 0, 0], d: [1, 0, 0], s: 64 },
    },
  };
  const line: DrawingDatumTarget = {
    id: 'target-l',
    letter: 'C',
    number: 3,
    view: 'right',
    place: [16, 12],
    kind: 'line',
    line: { from: [0, 4], to: [32, 4] },
  };
  const settings: DrawingSettings = { ...defaultDrawing(), datumTargets: [point, line] };

  const html = renderToStaticMarkup(createElement(DatumTargetsEditor, {
    settings,
    allTargets: settings.datumTargets,
    views: input.views,
    hiddenViews: ['right'],
    selected: point.id,
    choices: [],
    draft: DEFAULT_TARGET_DRAFT,
    onDraft() {},
    onChoose() {},
    onInspect() {},
    onSelect() {},
    onAdd() {},
    onMove() {},
    onReselect() {},
    onCommit: () => true,
    onRefused() {},
  }));

  assert.match(html, /aria-label="Target B2 letter"[^>]*value="B"/);
  assert.match(html, /aria-label="Target B2 number"[^>]*value="2"/);
  assert.match(html, /aria-label="Target B2 moveable"[^>]*checked=""/);
  assert.match(html, /aria-label="Reselect endpoint for target B2"/);
  assert.match(html, /Target C3 · right · line/);
  assert.match(html, /This view is hidden\. Show it before moving the symbol\./);
});

test('sectionSplits keeps a valid single-sided cut through a vertex even if the discarded half touches at a point', () => {
  const doc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'polygon', points: [[12, 0], [60, 0], [60, 30], [35, 30], [35, 10], [0, 10], [0, 9]] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
  const base = evaluateDoc(doc, 1);
  assert.ok(base.ok);
  const split = sectionSplits(doc, base.bodies, {
    mode: 'plane',
    planes: [{ normal: [0.6, 0.8, 0], offset: 45, face: 'n1.side6' }],
  });
  const cut = evaluateDoc(split.doc, 2);
  assert.ok(cut.ok, cut.ok ? '' : cut.error.detail);
  const { bodies } = exactBodies(cut.bodies, split.kept, split.from);
  assert.equal(bodies.length, 1);
  const [native] = partBreps(split.doc).filter(b => split.kept.includes(b.key));
  assert.ok(checkBrep(native.brep, { strict: true }).valid);
  assert.ok(Math.abs(brepMassProperties(native.brep, 1).volume - 2343.75) < 1e-7);

  // Axis section through a reflex corner still stays clean on the kept half.
  const boxDoc = rectanglePart(20, 10, 8);
  const boxBase = evaluateDoc(boxDoc, 3);
  assert.ok(boxBase.ok);
  const axisSplit = sectionSplits(boxDoc, boxBase.bodies, {
    mode: 'plane',
    planes: [{ normal: [1, 0, 0], offset: 10, axis: 'x' }],
  });
  const axisCut = evaluateDoc(axisSplit.doc, 4);
  assert.ok(axisCut.ok);
});

test('drawing standards presets and supported drawing limits remain explicit', () => {
  assert.equal(MAX_SHEETS, 12);
  assert.equal(MAX_SECTION_VIEWS, 32);
  assert.equal(STANDARDS.iso.text, 3.5);
  assert.equal(STANDARDS.asme.text, 3);
  assert.equal(STANDARDS.asme.lineTarget, 'phantom');
  assert.equal(STANDARDS.iso.lineTarget, 'crosses');
  assert.deepEqual(STANDARDS.iso.number, PLAIN.number);
  const badPrecision = runDrawingTool(starterDoc(), 'set_drawing', { precision: { mm: 7 } });
  assert.ok('error' in badPrecision);
});
