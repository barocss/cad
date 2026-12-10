import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Mechanisms -> Bellcrank (90° L-bellcrank with raised keyed hub & slot)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'bc1',
        kind: 'bellcrank',
        armAngle: 90,
        arm1Length: 55,
        arm2Length: 45,
        thickness: 8,
        pivotOuterDiameter: 24,
        pivotBoreDiameter: 10,
        endOuterDiameter: 16,
        endBoreDiameter: 6,
        hubHeight: 6,
        slotLength: 18,
        slotWidth: 5,
        keywayWidth: 3,
        keywayDepth: 1.4,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with bellcrank');
});
