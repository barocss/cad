import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Plastic -> Openings -> Living Hinge kerf-bend slits', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-40, -25], max: [40, 25] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 3 },
      {
        id: 'hinge',
        kind: 'living-hinge',
        target: 'plate',
        face: 'plate.top',
        center: [0, 0],
        pattern: 'staggered',
        hingeLength: 40,
        hingeWidth: 18,
        slitWidth: 1.2,
        slitPitch: 3.0,
        bridgeWidth: 3.0,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with living hinge');
});
