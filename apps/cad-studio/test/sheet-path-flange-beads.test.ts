import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { evaluateCadPart, flatPatternOf, outputOf } from '@barocss/cad';
import type { ModelNode } from '@barocss/cad-model/engine/doc';
import { Icon } from '../src/ui/atoms';
import { CAD_ICONS } from '../src/ui/cadIcons';
import { commandIconName } from '../src/ui/commandIcons';
import { iconFor } from '../src/ui/featureIcon';
import { FlatPatternDialog } from '../src/ui/FlatPatternDialog';

test('sheet-path-flange and sheet-bead icons and feature mappings render cleanly', () => {
  for (const [cmdId, iconId] of [
    ['sheet-path-flange', 'cad-sheet-path-flange'],
    ['sheet-bead', 'cad-sheet-bead'],
  ] as const) {
    assert.equal(commandIconName(cmdId, 'fallback'), iconId);
    assert.equal(iconFor({ kind: cmdId } as ModelNode), iconId);
    assert.ok(Object.hasOwn(CAD_ICONS, iconId));
    const svg = renderToStaticMarkup(createElement(Icon, { name: iconId }));
    assert.match(svg, /^<svg\b/);
    assert.doesNotMatch(svg, /data-ui-icon-missing/);
  }
});

test('FlatPatternDialog renders curved bend arcs and formed bead annotations cleanly', () => {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [20, 0] },
          { kind: 'arc', start: [100, 0], center: [100, 35], direction: 'ccw' },
          { kind: 'line', start: [100, 70] },
          { kind: 'arc', start: [20, 70], center: [20, 35], direction: 'ccw' },
        ],
      },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
      {
        id: 'rim',
        kind: 'sheet-path-flange',
        target: 'plate',
        edges: ['plate.side0|plate.top', 'plate.side1|plate.top', 'plate.side2|plate.top'],
        height: 18,
        position: 'bend-outside',
        angle: 90,
      },
      {
        id: 'bead1',
        kind: 'sheet-bead',
        target: 'rim',
        face: 'plate.top',
        segments: [{ kind: 'line', start: [30, 22], end: [95, 22] }],
        width: 10,
        depth: 3,
        draftAngle: 15,
        filletRadius: 0.6,
        endCondition: 'rounded',
        direction: 'up',
      },
    ],
  });
  const flat = flatPatternOf(outputOf(snap, 'bead1'));
  const html = renderToStaticMarkup(createElement(FlatPatternDialog, {
    flat,
    name: 'tray-bead',
    onClose: () => {},
  }));
  assert.match(html, /Flat pattern · tray-bead/);
  assert.match(html, /FORM UP · ROUNDED/);
  assert.match(html, /data-form-row="bead1"/);
  assert.match(html, /rounded bead 10\s*×\s*3/);
  assert.match(html, /A[\d.]+ [\d.]+ 0 /);
});
