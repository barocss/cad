import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Sheet -> Bend -> Gusset stamped bend reinforcement', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'lb', kind: 'sheet-contour', path: [[0, 0], [40, 0], [40, 35]], side: 'left', width: 50, thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
      {
        id: 'g1',
        kind: 'sheet-gusset',
        target: 'lb',
        face: 'lb.bend1.inner',
        width: 8,
        leg1: 12,
        leg2: 12,
        profile: 'triangular',
        stamped: true,
        count: 2,
        spacing: 20,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with sheet bend gussets');
});
