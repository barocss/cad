import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Parts -> Mechanisms -> Jaw Coupling (3-jaw Lovejoy/Rotex hub)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'jc1',
        kind: 'jaw-coupling',
        outerDiameter: 40,
        hubLength: 18,
        jawHeight: 14,
        jawCount: 3,
        jawInnerDiameter: 22,
        jawFillRatio: 0.44,
        boreDiameter: 12,
        keywayWidth: 4,
        keywayDepth: 1.8,
        setScrewDiameter: 5,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for jaw-coupling');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with jaw-coupling');
});
