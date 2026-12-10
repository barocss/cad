import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Sheet -> Form -> Extruded Hole flanged burring collar', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      {
        id: 'eh1',
        kind: 'sheet-extruded-hole',
        target: 'plate',
        face: 'plate.top',
        center: [40, 30],
        innerDiameter: 6,
        height: 4,
        wallThickness: 1.5,
        flare: 0.8,
        count: 2,
        spacing: 24,
        direction: 'up',
      },
    ],
  });
  const out = res.outputs.find(o => o.id === 'eh1');
  assert.ok(out, 'expected eh1 output');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const views = projectFourViews([out.brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 300, 'expected non-trivial 4-view SVG for extruded hole');
});
