import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Sheet -> Form -> Louver ventilation hoods', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
      { id: 'pl', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
      {
        id: 'lv',
        kind: 'sheet-louver',
        target: 'pl',
        face: 'pl.top',
        center: [60, 40],
        length: 30,
        width: 8,
        height: 4.5,
        count: 3,
        spacing: 12,
        angle: 0,
        direction: 'up',
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with sheet louvers');
});
