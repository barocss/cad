import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Hardware -> Star Knob (5-lobe DIN 6336 with hex-nut pocket)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'knob',
        kind: 'lobed-knob',
        outerDiameter: 48,
        gripHeight: 16,
        lobeCount: 5,
        scallopRadius: 8,
        scallopDepth: 5.5,
        hubDiameter: 22,
        hubHeight: 10,
        boreDiameter: 6.4,
        pocketSide: 'top',
        hexAcrossFlats: 10.2,
        hexDepth: 5.5,
        topChamfer: 1.5,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with star knob');
});
