import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Plastic -> Openings -> Keyhole Slot (through and stepped undercut)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-35, -20], max: [35, 20] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
      {
        id: 'kh_through',
        kind: 'keyhole-slot',
        target: 'plate',
        face: 'plate.top',
        center: [-20, 0],
        style: 'through',
        headDiameter: 10,
        neckWidth: 5,
        slotLength: 14,
        angle: 0,
      },
      {
        id: 'kh_stepped',
        kind: 'keyhole-slot',
        target: 'kh_through',
        face: 'plate.top',
        center: [12, -6],
        style: 'stepped',
        headDiameter: 12,
        neckWidth: 6,
        slotLength: 14,
        ledgeThickness: 2.5,
        angle: 90,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with keyhole slots');
});
