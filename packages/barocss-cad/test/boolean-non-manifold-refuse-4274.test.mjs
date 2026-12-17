import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  diagnoseMesh,
  tessellateBrep,
} from '../dist/index.js';
import { createBoxBrep } from '../dist/api/index.js';

test('#4274: edge-touching union refuses by default and under nonManifold:refuse, while split and keep still work', () => {
  const a = createBoxBrep(10, 10, 10, { origin: [0, 0, 0] });
  const b = createBoxBrep(10, 10, 10, { origin: [10, 10, 0] });

  assert.throws(
    () => booleanAnalytic(a, b, 'union'),
    (err) => err?.code === 'TOPOLOGY' && /has 4 uses/.test(err.message),
    'default nonManifold mode must refuse 4-use edge-touching union',
  );

  assert.throws(
    () => booleanAnalytic(a, b, 'union', { nonManifold: 'refuse' }),
    (err) => err?.code === 'TOPOLOGY' && /has 4 uses/.test(err.message),
    'explicit nonManifold:refuse must refuse 4-use edge-touching union',
  );

  const split = booleanAnalytic(a, b, 'union', { nonManifold: 'split' });
  const splitChk = checkBrep(split, { strict: true });
  assert.equal(splitChk.valid, true, `split strict check failed: ${splitChk.issues.join('; ')}`);
  assert.equal(split.bodies.length, 2, 'split mode must separate into 2 solid bodies');
  assert.ok(Math.abs(brepMassProperties(split, 1).volume - 2000) < 1e-6);

  const kept = booleanAnalytic(a, b, 'union', { nonManifold: 'keep' });
  const keptChk = checkBrep(kept, { allowNonManifold: true });
  assert.equal(keptChk.valid, true, `keep check failed: ${keptChk.issues.join('; ')}`);
  assert.equal(kept.bodies[0].kind, 'general');
});

test('#4274: checkerboard difference refuses by default and under nonManifold:refuse, while split produces 2 watertight bodies', () => {
  const base = createBoxBrep(20, 20, 10);
  const q1 = createBoxBrep(10, 10, 10, { origin: [0, 0, 0] });
  const q3 = createBoxBrep(10, 10, 10, { origin: [10, 10, 0] });

  const afterQ1 = booleanAnalytic(base, q1, 'difference');
  assert.equal(checkBrep(afterQ1, { strict: true }).valid, true);

  assert.throws(
    () => booleanAnalytic(afterQ1, q3, 'difference'),
    (err) => err?.code === 'TOPOLOGY' && /has 4 uses/.test(err.message),
    'default checkerboard difference must refuse non-manifold shared edge',
  );

  assert.throws(
    () => booleanAnalytic(afterQ1, q3, 'difference', { nonManifold: 'refuse' }),
    (err) => err?.code === 'TOPOLOGY' && /has 4 uses/.test(err.message),
    'explicit nonManifold:refuse checkerboard difference must refuse non-manifold shared edge',
  );

  const split = booleanAnalytic(afterQ1, q3, 'difference', { nonManifold: 'split' });
  assert.equal(checkBrep(split, { strict: true }).valid, true);
  assert.equal(split.bodies.length, 2);
  assert.ok(Math.abs(brepMassProperties(split, 1).volume - 2000) < 1e-6);
  assert.ok(split.bodies.every(b => b.kind === 'solid'));
});
