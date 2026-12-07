import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { solveShape } from '@barocss/cad-model/sketch/rules';
import { ellipseShape } from '@barocss/cad-model/sketch/ellipse';
import { sketchProfileSummary } from '../src/ui/sketchSettledStatus';
import { InlineSketchDimension } from '../src/ui/InlineSketchDimension';

test('sketchProfileSummary reports empty, open contour, under-constrained, and fully constrained states', () => {
  const empty = sketchProfileSummary({ shape: null, done: [] }, null);
  assert.equal(empty.readyToExtrude, false);
  assert.equal(empty.profileLabel, 'Draw a profile');
  assert.equal(empty.constraintLabel, null);

  const openPoly = {
    kind: 'polygon' as const,
    closed: false,
    points: [[0, 0], [20, 0], [20, 10]] as [number, number][],
  };
  const open = sketchProfileSummary({ shape: openPoly, done: [] }, null);
  assert.equal(open.readyToExtrude, false);
  assert.equal(open.openEnds, 2);
  assert.equal(open.profileLabel, 'Open contour (2 open ends)');

  const rectUnder = {
    kind: 'polygon' as const,
    closed: true,
    points: [[0, 0], [40, 0], [40, 20], [0, 20]] as [number, number][],
    hv: { h: [0, 2], v: [1, 3] },
  };
  const underSolved = solveShape(rectUnder);
  const under = sketchProfileSummary({ shape: rectUnder, done: [] }, underSolved);
  assert.equal(under.readyToExtrude, true);
  assert.equal(under.closedProfiles, 1);
  assert.equal(under.profileLabel, 'Closed profile ready (1)');
  assert.match(under.constraintLabel ?? '', /^Under-constrained \(\d+ DOF\)$/);

  const rectFull = {
    ...rectUnder,
    lengths: { 0: 40, 1: 20 },
  };
  const fullSolved = solveShape(rectFull);
  const full = sketchProfileSummary({ shape: rectFull, done: [] }, fullSolved);
  assert.equal(full.readyToExtrude, true);
  assert.equal(full.profileLabel, 'Closed profile ready (1)');
  assert.equal(full.constraintLabel, 'Fully constrained');

  const rectDraft = sketchProfileSummary(
    { shape: { kind: 'rectangle', a: [0, 0], b: [60, 40] }, done: [] },
    null,
  );
  assert.equal(rectDraft.readyToExtrude, true);
  assert.equal(rectDraft.closedProfiles, 1);
  assert.equal(rectDraft.profileLabel, 'Closed profile ready (1)');
  assert.equal(rectDraft.constraintLabel, 'Fully constrained');

  const multi = sketchProfileSummary(
    { shape: { kind: 'circle', c: [10, 10], r: 4 }, done: [rectFull] },
    null,
  );
  assert.equal(multi.closedProfiles, 2);
  assert.equal(multi.profileLabel, 'Closed profile ready (2)');
  assert.equal(multi.readyToExtrude, true);

  const bandSummary = sketchProfileSummary(
    {
      shape: null,
      done: [
        { kind: 'circle', c: [0, 0], r: 16, construction: true, ids: ['e1'] },
        { kind: 'circle', c: [50, 0], r: 10, construction: true, ids: ['e2'] },
      ],
      band: { id: 'b1', sources: ['e1', 'e2'], offset: 2, width: 4 },
    },
    null,
  );
  assert.equal(bandSummary.readyToExtrude, true);
  assert.equal(bandSummary.profileLabel, 'Closed profile ready (1)');
  assert.equal(bandSummary.constraintLabel, 'Band profile');

  const ellipse = ellipseShape({ center: [0, 0], rx: 30, ry: 16, angle: 15 });
  const ellipseSummary = sketchProfileSummary({ shape: ellipse, done: [] }, solveShape(ellipse));
  assert.equal(ellipseSummary.readyToExtrude, true);
  assert.equal(ellipseSummary.profileLabel, 'Closed profile ready (1)');
  assert.equal(ellipseSummary.constraintLabel, 'Ellipse');
  assert.equal(ellipseSummary.constraintTone, 'ok');

  const complexSummary = sketchProfileSummary(
    { shape: rectFull, done: [] },
    { ok: false, reason: 'Too many points, arcs and point dimensions for the sketch solver (64 points / 64 segments)' } as any,
  );
  assert.equal(complexSummary.readyToExtrude, true);
  assert.equal(complexSummary.constraintLabel, 'Complex outline (64+ seg)');
  assert.equal(complexSummary.constraintTone, 'muted');
});

test('InlineSketchDimension advertises Tab next dim when onTabNext is supplied', () => {
  const html = renderToStaticMarkup(
    createElement(InlineSketchDimension, {
      at: [200, 200],
      area: { x: 0, y: 0, width: 800, height: 600 },
      value: 40,
      label: 'Length of edge 1',
      driving: true,
      arc: false,
      onConfirm: () => {},
      onClose: () => {},
      onTabNext: () => {},
    }),
  );
  assert.match(html, /Tab next dim/);
  assert.match(html, /value="40"/);
});
