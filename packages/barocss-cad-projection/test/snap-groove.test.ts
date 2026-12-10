import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Plastic -> Enclosure -> Snap Groove pocket and loop', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
      {
        id: 'sg_pocket',
        kind: 'snap-groove',
        target: 'plate',
        face: 'plate.top',
        center: [-10, 0],
        style: 'pocket',
        width: 10,
        height: 6,
        depth: 2.5,
        leadIn: 2,
      },
      {
        id: 'sg_loop',
        kind: 'snap-groove',
        target: 'sg_pocket',
        face: 'plate.top',
        center: [12, 0],
        style: 'loop',
        width: 8,
        height: 5,
        depth: 3,
        wallThickness: 2,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with snap groove');
});
