import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Hardware -> Wing Nut (flanged butterfly thumb nut)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'wn1',
        kind: 'wing-nut',
        boreDiameter: 8,
        boreDepth: 0,
        hubDiameter: 18,
        hubHeight: 14,
        flangeDiameter: 22,
        flangeHeight: 2.5,
        wingSpan: 42,
        wingHeight: 22,
        wingThickness: 5,
        wingTipRadius: 6.5,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for wing-nut');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with wing-nut');
});
