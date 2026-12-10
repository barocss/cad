import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Hardware -> Pillow Block (UCP pedestal bearing housing)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'pb1',
        kind: 'pillow-block',
        boreDiameter: 20,
        housingOuterDiameter: 48,
        centerHeight: 33,
        housingWidth: 30,
        baseLength: 116,
        baseWidth: 38,
        baseThickness: 14,
        boltSpacing: 90,
        boltHoleDiameter: 10,
        boltSlotLength: 6,
        greaseBossHeight: 5,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for pillow-block');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with pillow-block');
});
