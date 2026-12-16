import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  booleanTolerant,
  brepMassProperties,
  checkBrep,
} from '@barocss/cad';
import { spurGear } from '../src/index.ts';

test('#4202: coaxial compound stepped spur gears (Z=0 coplanar, Z=6 crossing) pass strict booleanAnalytic and booleanTolerant across all operations', () => {
  const g1 = spurGear({ module: 1, teeth: 20, faceWidth: 10, bore: 6 }).brep;
  const g2 = spurGear({ module: 1, teeth: 24, faceWidth: 6, bore: 8 }).brep;

  assert.equal(checkBrep(g1, { strict: true }).valid, true);
  assert.equal(checkBrep(g2, { strict: true }).valid, true);

  const v1 = brepMassProperties(g1, 1).volume;
  const v2 = brepMassProperties(g2, 1).volume;

  const vols = {};
  for (const op of ['union', 'difference', 'intersection']) {
    const rAnalytic = booleanAnalytic(g1, g2, op);
    assert.equal(checkBrep(rAnalytic, { strict: true }).valid, true, `booleanAnalytic ${op} invalid`);
    vols[op] = brepMassProperties(rAnalytic, 1).volume;

    const rTolerant = booleanTolerant(g1, g2, op);
    assert.equal(rTolerant.strategy, 'direct', `booleanTolerant ${op} should succeed directly`);
    assert.equal(checkBrep(rTolerant.brep, { strict: true }).valid, true, `booleanTolerant ${op} invalid`);
    assert.ok(
      Math.abs(brepMassProperties(rTolerant.brep, 1).volume - vols[op]) < 1e-2,
      `booleanTolerant ${op} volume mismatch`,
    );
  }

  assert.ok(Math.abs((vols.difference + vols.intersection) - v1) < 1e-1);
  assert.ok(Math.abs(vols.union - (v1 + v2 - vols.intersection)) < 1e-1);
});
