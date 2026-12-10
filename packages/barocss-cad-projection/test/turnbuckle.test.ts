import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Mechanisms -> Turnbuckle (open-body tensioner sleeve)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'tb1',
        kind: 'turnbuckle',
        style: 'open-body',
        bodyLength: 84,
        bodyWidth: 26,
        bodyHeight: 14,
        windowLength: 44,
        windowWidth: 14,
        bossDiameter: 18,
        bossLength: 16,
        boreDiameter: 10,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for turnbuckle');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with turnbuckle');
});
