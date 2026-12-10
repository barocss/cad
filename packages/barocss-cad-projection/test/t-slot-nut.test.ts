import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Hardware -> T-Slot Nut (DIN 508 machined T-slot nut with coaxial bore)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'tn1',
        kind: 't-slot-nut',
        style: 'din-508',
        flangeWidth: 28,
        flangeThickness: 8,
        neckWidth: 14,
        neckHeight: 6,
        length: 28,
        boreDiameter: 8.5,
        boreDepth: 0,
        neckBevel: 1.2,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for t-slot-nut');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with t-slot-nut');
});
