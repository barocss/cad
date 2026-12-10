import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Hardware -> Clevis Fork (DIN 71752 U-yoke rod end)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'cf1',
        kind: 'clevis-fork',
        forkLength: 36,
        forkWidth: 20,
        forkHeight: 20,
        slotWidth: 10,
        slotDepth: 22,
        pinBoreDiameter: 10,
        shankDiameter: 18,
        shankLength: 16,
        rodBoreDiameter: 10,
        rodBoreDepth: 14,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for clevis-fork');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with clevis-fork');
});
