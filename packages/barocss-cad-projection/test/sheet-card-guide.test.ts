import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Sheet -> Form -> Card Guide (lanced and embossed rails)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-40, -25], max: [40, 25] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 1.5, kFactor: 0.4 },
      {
        id: 'cg1',
        kind: 'sheet-card-guide',
        target: 'plate',
        face: 'plate.top',
        center: [-16, 0],
        style: 'lanced',
        length: 34,
        slotWidth: 2.2,
        railHeight: 5,
        railWidth: 3.5,
        leadIn: 4,
      },
      {
        id: 'cg2',
        kind: 'sheet-card-guide',
        target: 'cg1',
        face: 'plate.top',
        center: [16, 0],
        style: 'embossed',
        length: 28,
        slotWidth: 2.0,
        railHeight: 4.5,
        railWidth: 3.0,
        leadIn: 4,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with sheet card guides');
});
