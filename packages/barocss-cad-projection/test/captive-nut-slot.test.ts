import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Plastic -> Openings -> Captive Nut Trap (drop-in hex pocket and side-entry slide trap)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-35, -20], max: [35, 20] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
      {
        id: 'cn_top',
        kind: 'captive-nut-slot',
        target: 'plate',
        face: 'plate.top',
        center: [-16, 0],
        entry: 'top',
        acrossFlats: 8.2,
        nutDepth: 4.2,
        boltDiameter: 5.4,
      },
      {
        id: 'cn_side',
        kind: 'captive-nut-slot',
        target: 'cn_top',
        face: 'plate.top',
        center: [16, 0],
        entry: 'side',
        acrossFlats: 8.2,
        nutDepth: 4.2,
        seatDepth: 2.5,
        slotLength: 20,
        boltDiameter: 5.4,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with captive nut traps');
});
