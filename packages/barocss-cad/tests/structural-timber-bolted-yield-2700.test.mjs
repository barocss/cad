import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeHankinsonBearingStrength,
  analyzeTimberBoltedConnection,
} from '../dist/index.js';

test('Hankinson bearing formula matches exact parallel, perpendicular, and 45-degree harmonic limits', () => {
  assert.equal(computeHankinsonBearingStrength(40, 20, 0), 40);
  assert.equal(computeHankinsonBearingStrength(40, 20, 90), 20);
  // At 45 deg: (40*20) / (40*0.5 + 20*0.5) = 800 / 30 = 26.6667 MPa
  assert.ok(Math.abs(computeHankinsonBearingStrength(40, 20, 45) - 800 / 30) < 1e-9);
});

test('Double-shear steel-side-plate timber connection yields higher capacity than single-shear and applies row group action Cg', () => {
  const single = analyzeTimberBoltedConnection({
    shearPlaneConfig: 'single_shear',
    boltDiameterMm: 19.05,
    boltBendingYieldMpa: 310,
    mainMemberThicknessMm: 140,
    sideMemberThicknessMm: 38,
    mainBearingParallelMpa: 38.6,
    mainBearingPerpMpa: 18.2,
    sideBearingParallelMpa: 38.6,
    sideBearingPerpMpa: 18.2,
    boltsPerRow: 1,
  });

  const doubleSteel = analyzeTimberBoltedConnection({
    shearPlaneConfig: 'double_shear',
    boltDiameterMm: 19.05,
    boltBendingYieldMpa: 310,
    mainMemberThicknessMm: 140,
    sideMemberThicknessMm: 10,
    mainBearingParallelMpa: 38.6,
    mainBearingPerpMpa: 18.2,
    sideBearingParallelMpa: 400,
    boltsPerRow: 4,
    numberOfRows: 2,
  });

  assert.equal(single.modes.length, 6);
  assert.equal(doubleSteel.modes.length, 4);
  assert.ok(doubleSteel.referenceDesignValueZPerBoltKn > single.referenceDesignValueZPerBoltKn);
  assert.ok(doubleSteel.groupActionFactorCg > 0.8 && doubleSteel.groupActionFactorCg < 1.0);
  assert.ok(
    Math.abs(
      doubleSteel.totalConnectionDesignCapacityKn -
        8 * doubleSteel.groupActionFactorCg * doubleSteel.referenceDesignValueZPerBoltKn
    ) < 1e-9
  );
});
