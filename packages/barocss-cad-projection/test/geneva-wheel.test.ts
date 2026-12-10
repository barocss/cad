import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Mechanisms -> Geneva Wheel (6-slot Maltese cross with hub & keyed bore)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'geneva1',
        kind: 'geneva-wheel',
        slotCount: 6,
        centerDistance: 60,
        pinDiameter: 6,
        slotClearance: 0.2,
        thickness: 8,
        hubDiameter: 24,
        hubHeight: 8,
        boreDiameter: 10,
        keywayWidth: 3,
        keywayDepth: 1.4,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for geneva-wheel');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with Geneva wheel');
});
