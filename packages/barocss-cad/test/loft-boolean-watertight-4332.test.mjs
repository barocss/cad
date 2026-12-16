import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  checkBrep,
  brepMassProperties,
  coTessellateBrepWatertight,
  booleanAnalytic,
  booleanTolerant,
} from '../dist/index.js';

const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
const doc = (features) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features,
});

test('#4332: ruled loft boolean with analytic box and cylinder produces watertight manifold mesh with Euler chi=2', () => {
  const loft1 = evaluateCadPart(
    doc([
      { id: 's1', kind: 'sketch', plane: XY, profile: 'rectangle', min: [-12, -12], max: [12, 12] },
      { id: 's2', kind: 'sketch', plane: XY, profile: 'circle', center: [0, 0], radius: 8 },
      { id: 'lf', kind: 'loft', sections: [{ sketch: 's1', z: 0 }, { sketch: 's2', z: 25 }] },
    ]),
  ).outputs[0].brep;

  const box = evaluateCadPart(
    doc([
      {
        id: 'sk',
        kind: 'sketch',
        plane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [0, -15],
        max: [20, 15],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 17 },
    ]),
  ).outputs[0].brep;

  const cyl = evaluateCadPart(
    doc([
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'circle', center: [6, 0], radius: 7 },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 30 },
    ]),
  ).outputs[0].brep;

  const cases = [
    ['loft ∩ box (analytic)', booleanAnalytic(loft1, box, 'intersection')],
    ['loft ∩ box (tolerant)', booleanTolerant(loft1, box, 'intersection').brep],
    ['loft ∪ cyl (analytic)', booleanAnalytic(loft1, cyl, 'union')],
    ['loft \\ cyl (analytic)', booleanAnalytic(loft1, cyl, 'difference')],
  ];

  for (const [label, res] of cases) {
    const strict = checkBrep(res, { strict: true });
    assert.equal(strict.valid, true, `${label} strict check failed: ${strict.issues.join('; ')}`);
    assert.ok(brepMassProperties(res, 1).volume > 1000, `${label} positive volume`);

    const wt = coTessellateBrepWatertight(res).verification;
    assert.equal(wt.isWatertight, true, `${label} must be watertight`);
    assert.equal(wt.isManifold, true, `${label} must be manifold`);
    assert.equal(wt.nonManifoldEdgeCount, 0, `${label} nonManifoldEdgeCount`);
    assert.equal(wt.tJunctionCount, 0, `${label} tJunctionCount`);
    assert.equal(wt.degenerateTriangleCount, 0, `${label} degenerateTriangleCount`);
    assert.equal(wt.eulerCharacteristic, 2, `${label} eulerCharacteristic`);
  }
});
