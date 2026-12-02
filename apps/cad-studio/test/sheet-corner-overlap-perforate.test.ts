import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { evaluateCadPart, flatPatternOf, outputOf } from '@barocss/cad';
import { commands, editFields } from '@barocss/cad-model/app';
import type { ModelNode } from '@barocss/cad-model/doc';
import { Icon } from '../src/ui/atoms';
import { CAD_ICONS } from '../src/ui/cadIcons';
import { commandIconName } from '../src/ui/commandIcons';
import { iconFor } from '../src/ui/featureIcon';
import { FlatPatternDialog } from '../src/ui/FlatPatternDialog';

test('sheet-perforate icon, command registration, and sheet-flange cornerOverlap editFields render cleanly', () => {
  assert.equal(commandIconName('sheet-perforate', 'fallback'), 'cad-sheet-perforate');
  assert.equal(iconFor({ kind: 'sheet-perforate' } as ModelNode), 'cad-sheet-perforate');
  assert.ok(Object.hasOwn(CAD_ICONS, 'cad-sheet-perforate'));
  const svg = renderToStaticMarkup(createElement(Icon, { name: 'cad-sheet-perforate' }));
  assert.match(svg, /^<svg\b/);
  assert.doesNotMatch(svg, /data-ui-icon-missing/);

  assert.ok(commands.find(c => c.id === 'sheet-perforate'), 'sheet-perforate command must be registered');
  const flangeCmd = commands.find(c => c.id === 'sheet-flange')!;
  const emptyCtx = { doc: { nodes: [] }, bodies: [], selection: { faces: [], edges: [], bodies: [] } } as never;
  assert.ok(flangeCmd.fields!(emptyCtx).some(f => f.key === 'cornerOverlap'));

  const nodes: ModelNode[] = [
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.42 },
    { kind: 'sheet-flange', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], length: 20, cornerOverlap: 'partial', cornerGap: 0.25, overlapRatio: 0.6 },
  ];
  const fields = editFields(nodes, 2);
  assert.ok(fields.some(f => f.key === 'cornerOverlap'));
  assert.ok(fields.some(f => f.key === 'cornerGap'));
  assert.ok(fields.some(f => f.key === 'overlapRatio'));
});

test('FlatPatternDialog renders closed-corner bends and sketch-bounded perforation holes cleanly', () => {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [90, 60] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.42 },
      { id: 'f0', kind: 'sheet-flange', target: 'plate', edge: 'plate.side0|plate.top', length: 20, cornerOverlap: 'full', cornerGap: 0.25 },
      { id: 'f1', kind: 'sheet-flange', target: 'f0', edge: 'plate.side1|plate.top', length: 20, cornerOverlap: 'full', cornerGap: 0.25 },
      { id: 'win', kind: 'sketch', profile: 'circle', center: [45, 30], radius: 20 },
      { id: 'perf', kind: 'sheet-perforate', target: 'f1', face: 'plate.top', boundarySketch: 'win', pattern: 'round', holeSize: 5, pitch: 8, margin: 2, bendMargin: 4 },
    ],
  });
  const out = outputOf(snap, 'perf');
  const flat = flatPatternOf(out);
  const perfCount = out.sheet!.perforations![0].holeCount;
  assert.ok(perfCount >= 5);
  assert.equal(flat.bends.length, 2);
  assert.equal(flat.loops.filter(l => !l.outer).length, perfCount);

  const html = renderToStaticMarkup(createElement(FlatPatternDialog, {
    flat,
    name: 'PerforatedEnclosure',
    onClose: () => {},
  }));
  assert.match(html, /Flat pattern · PerforatedEnclosure/);
  assert.match(html, /Export flat DXF/);
  assert.match(html, /2 bends/);
  assert.match(html, /data-bend-row="f0\.bend"/);
  assert.match(html, /data-bend-row="f1\.bend"/);
});
