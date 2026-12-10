import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Sheet -> Form -> Lance Tab (punched 3-sided bent tab)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { id: 'b1', kind: 'sheet-base', sketch: 's1', thickness: 1.5, bendRadius: 1.5, kFactor: 0.44 },
      {
        id: 'lt1',
        kind: 'sheet-lance-tab',
        target: 'b1',
        face: 'b1.top',
        center: [40, 25],
        length: 14,
        width: 8,
        bendAngle: 90,
        holeDiameter: 3.2,
        direction: 'up',
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for sheet-lance-tab');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with sheet-lance-tab');
});
