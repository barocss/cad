import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders solid converted to Sheet Metal with edge flange', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 2 },
      { id: 'cv', kind: 'sheet-convert', target: 'ex', face: 'ex.top', bendRadius: 2, kFactor: 0.44 },
      { id: 'fl', kind: 'sheet-flange', target: 'cv', edge: 'ex.side1|ex.top', length: 20, angle: 90 },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG after sheet-convert');
});
