import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Mechanisms -> Ratchet Wheel (16-tooth with hub & keyed bore)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'rw',
        kind: 'ratchet-wheel',
        outerDiameter: 64,
        toothCount: 16,
        toothDepth: 5.5,
        thickness: 10,
        tipLand: 0.8,
        rakeAngle: 10,
        hand: 'ccw',
        hubDiameter: 26,
        hubHeight: 8,
        boreDiameter: 12,
        keywayWidth: 4,
        keywayDepth: 1.8,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with ratchet wheel');
});
