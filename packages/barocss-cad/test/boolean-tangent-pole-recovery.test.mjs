import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  outputOf,
  prismaticFromProfile,
} from '../dist/index.js';
import { documentOf } from '../scripts/rb/fuzz-gen.mjs';

const BOX_OUTER = [
  { kind: 'line', start: [-5, -5] },
  { kind: 'line', start: [5, -5] },
  { kind: 'line', start: [5, 5] },
  { kind: 'line', start: [-5, 5] },
];

function makeUnitBox() {
  return brepFromPrismatic(
    prismaticFromProfile({ outer: BOX_OUTER, height: 10, from: 0, tag: 'box' }),
    { id: 'box' },
  );
}

function makeRevolvedSphere(r, move) {
  const { document, root } = documentOf({
    leaf: { kind: 'sphere', r, rot: [], move },
  });
  return outputOf(evaluateCadPart(document), root).brep;
}

const SPHERE_VOL = (r) => (4 / 3) * Math.PI * r * r * r;

test('external sphere-box pole tangent resolves union/difference cleanly and refuses intersection as self-touch', () => {
  const box = makeUnitBox();
  const sphere = makeRevolvedSphere(5, [0, 0, 15]);

  const union = booleanAnalytic(box, sphere, 'union');
  const unionCheck = checkBrep(union, { strict: true });
  assert.ok(unionCheck.valid, unionCheck.issues.join('\n'));
  assert.equal(union.bodies.length, 2);
  assert.ok(Math.abs(brepMassProperties(union, 1).volume - (1000 + SPHERE_VOL(5))) < 1e-2);

  const diff = booleanAnalytic(box, sphere, 'difference');
  assert.ok(checkBrep(diff, { strict: true }).valid);
  assert.equal(diff.bodies.length, 1);
  assert.ok(Math.abs(brepMassProperties(diff, 1).volume - 1000) < 1e-3);

  assert.throws(
    () => booleanAnalytic(box, sphere, 'intersection'),
    (err) => err?.code === 'GEOMETRY'
      && /boundary touches itself/.test(err.message)
      && !/every test ray was degenerate/.test(err.message),
  );
});

test('internal sphere-box single-pole tangent avoids DegenerateRays across all ops and nonManifold keep', () => {
  const box = makeUnitBox();
  const sphere = makeRevolvedSphere(3, [0, 0, 7]);

  assert.throws(
    () => booleanAnalytic(box, sphere, 'difference'),
    (err) => err?.code === 'GEOMETRY'
      && /boundary touches itself/.test(err.message)
      && !/every test ray was degenerate/.test(err.message),
  );

  const diffKeep = booleanAnalytic(box, sphere, 'difference', { nonManifold: 'keep' });
  assert.ok(checkBrep(diffKeep, { allowNonManifold: true }).valid);
  assert.equal(diffKeep.shells.length, 2);
  assert.ok(Math.abs(brepMassProperties(diffKeep, 1).volume - (1000 - SPHERE_VOL(3))) < 1e-2);

  const union = booleanAnalytic(box, sphere, 'union');
  assert.ok(checkBrep(union, { strict: true }).valid);
  assert.ok(Math.abs(brepMassProperties(union, 1).volume - 1000) < 1e-3);

  const inter = booleanAnalytic(box, sphere, 'intersection');
  assert.ok(checkBrep(inter, { strict: true }).valid);
  assert.ok(Math.abs(brepMassProperties(inter, 1).volume - SPHERE_VOL(3)) < 1e-2);
});

test('inscribed sphere touching all six box faces nests cavity cleanly under nonManifold keep', () => {
  const box = makeUnitBox();
  const sphere = makeRevolvedSphere(5, [0, 0, 5]);

  assert.throws(
    () => booleanAnalytic(box, sphere, 'difference'),
    (err) => err?.code === 'GEOMETRY'
      && /boundary touches itself/.test(err.message)
      && !/every test ray was degenerate/.test(err.message),
  );

  const diffKeep = booleanAnalytic(box, sphere, 'difference', { nonManifold: 'keep' });
  assert.ok(checkBrep(diffKeep, { allowNonManifold: true }).valid);
  assert.equal(diffKeep.bodies.length, 1);
  assert.equal(diffKeep.shells.length, 2);
  assert.ok(Math.abs(brepMassProperties(diffKeep, 1).volume - (1000 - SPHERE_VOL(5))) < 1e-2);
});
