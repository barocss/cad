import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Sheet -> Form -> Half-Shear (round chamfered dowel and obround locator)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-35, -25], max: [35, 25] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      {
        id: 'hs1',
        kind: 'sheet-half-shear',
        target: 'plate',
        face: 'plate.top',
        center: [-14, 0],
        shape: 'round',
        diameter: 6,
        depth: 1.0,
        chamfer: 0.25,
        recess: true,
        direction: 'up',
      },
      {
        id: 'hs2',
        kind: 'sheet-half-shear',
        target: 'hs1',
        face: 'plate.top',
        center: [14, 0],
        shape: 'obround',
        diameter: 5,
        slotLength: 14,
        depth: 1.0,
        recess: true,
        direction: 'down',
        angle: 30,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with sheet half-shears');
});
