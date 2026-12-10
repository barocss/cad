import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Hardware -> Handwheel (3-spoke DIN 950 with crank handle & keyed bore)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'hw1',
        kind: 'handwheel',
        outerDiameter: 100,
        rimDiameter: 14,
        spokeCount: 3,
        spokeWidth: 10,
        spokeThickness: 8,
        hubDiameter: 28,
        hubHeight: 24,
        boreDiameter: 12,
        keywayWidth: 4,
        keywayDepth: 1.8,
        handleHeight: 36,
        handleDiameter: 14,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for handwheel');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with handwheel');
});
