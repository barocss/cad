import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Hardware -> Pipe Flange (weld-neck with raised face & PCD bolts)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'flange',
        kind: 'pipe-flange',
        style: 'weld-neck',
        outerDiameter: 120,
        flangeThickness: 14,
        boreDiameter: 38,
        boltCircleDiameter: 90,
        boltCount: 8,
        boltHoleDiameter: 10,
        raisedFaceDiameter: 64,
        raisedFaceHeight: 2,
        hubDiameter: 60,
        hubHeight: 24,
        neckDiameter: 46,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with pipe flange');
});
