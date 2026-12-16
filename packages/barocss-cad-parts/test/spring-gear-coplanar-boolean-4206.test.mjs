import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  booleanTolerant,
  brepMassProperties,
  checkBrep,
} from '@barocss/cad';
import { compressionSpring, spurGear } from '../src/index.ts';

test('#4206: compressionSpring + spurGear Z=0 coplanar union/difference/intersection all produce strict manifold solids with algebraic volume conservation', () => {
  const spr = compressionSpring({
    wireDiameter: 2,
    meanDiameter: 16,
    activeCoils: 6,
    freeLength: 30,
  }).brep;
  const g20 = spurGear({
    module: 1,
    teeth: 20,
    faceWidth: 10,
    bore: 6,
  }).brep;

  assert.equal(checkBrep(spr, { strict: true }).valid, true);
  assert.equal(checkBrep(g20, { strict: true }).valid, true);

  const vSpr = brepMassProperties(spr, 1).volume;
  const vGear = brepMassProperties(g20, 1).volume;

  const resUnion = booleanAnalytic(spr, g20, 'union');
  const resDiff = booleanAnalytic(spr, g20, 'difference');
  const resInter = booleanAnalytic(spr, g20, 'intersection');

  for (const [label, brep] of [
    ['union', resUnion],
    ['difference', resDiff],
    ['intersection', resInter],
  ]) {
    const ck = checkBrep(brep, { strict: true });
    assert.equal(ck.valid, true, `analytic ${label} strict check failed`);
  }

  const vUnion = brepMassProperties(resUnion, 1).volume;
  const vDiff = brepMassProperties(resDiff, 1).volume;
  const vInter = brepMassProperties(resInter, 1).volume;

  assert.ok(Math.abs((vDiff + vInter) - vSpr) < 1e-1, `diff+inter (${vDiff + vInter}) != spr (${vSpr})`);
  assert.ok(
    Math.abs(vUnion - (vSpr + vGear - vInter)) < 1e-1,
    `union (${vUnion}) != spr+gear-inter (${vSpr + vGear - vInter})`,
  );

  const tolUnion = booleanTolerant(spr, g20, 'union');
  assert.equal(tolUnion.strategy, 'direct');
  assert.equal(checkBrep(tolUnion.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(tolUnion.brep, 1).volume - vUnion) < 1e-2);
});
