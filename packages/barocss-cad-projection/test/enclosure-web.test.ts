import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Plastic -> Enclosure -> Web stiffening ribs', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
      { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 2 },
      {
        id: 'w',
        kind: 'web',
        target: 'sh',
        face: 'sh.floor',
        pattern: 'grid',
        rows: 2,
        columns: 2,
        ribThickness: 1.6,
        height: 10,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with web ribs');
});
