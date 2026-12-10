import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Plastic -> Enclosure -> Rest mounting pad', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [70, 50] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
      {
        id: 'rest',
        kind: 'plastic-rest',
        target: 'box',
        face: 'box.top',
        center: [35, 25],
        shape: 'rectangle',
        mode: 'stepped',
        width: 26,
        length: 18,
        height: 4,
        cornerRadius: 2,
        draft: 1.5,
        rimWidth: 2,
        recessDepth: 1.5,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with plastic rest');
});
