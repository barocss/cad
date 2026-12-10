import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Surface -> Edit -> Untrim restored sheet face', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
      { id: 'hole', kind: 'hole', target: 'plate', face: 'plate.top', center: [30, 20], radius: 7 },
      { id: 'top_sheet', kind: 'offset-surface', target: 'hole', faces: ['plate.top'], distance: 0 },
      { id: 'untrimmed', kind: 'untrim-surface', target: 'top_sheet', mode: 'internal' },
    ],
  });
  const out = res.outputs.find(o => o.id === 'untrimmed');
  assert.ok(out, 'expected untrimmed output');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  assert.equal(out.brep.loops.filter(l => l.kind === 'inner').length, 0);
  const views = projectFourViews([out.brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 300, 'expected non-trivial 4-view SVG for untrimmed surface');
});
