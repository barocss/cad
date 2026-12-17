import test from 'node:test';
import assert from 'node:assert/strict';
import { part } from '../dist/api/index.js';
import { evaluateCadPart, checkBrep, brepMassProperties } from '../dist/index.js';

test('#4222: tangent cylinder subtract pinching box wall refuses with structured GEOMETRY error instead of returning strict-invalid solid', () => {
  assert.throws(
    () => {
      const p = part('tangent-subtract-4222')
        .box({ w: 40, d: 40, h: 10 })
        .subtract(q => q.cylinder({ r: 10, h: 12, x: 10, y: 20, z: -1 }));
      evaluateCadPart(p.doc);
    },
    (err) => {
      assert.equal(err.code, 'GEOMETRY');
      assert.match(err.message, /not a manifold solid|touches itself/i);
      return true;
    },
  );
});

test('#4222: tangent through-hole pinching box wall refuses consistently with GEOMETRY error', () => {
  assert.throws(
    () => {
      const p = part('tangent-hole-4222')
        .box({ w: 40, d: 40, h: 10 })
        .hole(b => b.faces().facing('+z'), { d: 10, x: 5, y: 20 });
      evaluateCadPart(p.doc);
    },
    (err) => {
      assert.equal(err.code, 'GEOMETRY');
      assert.match(err.message, /not a manifold solid|touches itself|invalid solid/i);
      return true;
    },
  );
});

test('#4222 control: micro-clearance (0.001 mm) cylinder subtract succeeds with strict-valid B-rep and exact volume', () => {
  const p = part('clearance-subtract-4222')
    .box({ w: 40, d: 40, h: 10 })
    .subtract(q => q.cylinder({ r: 10, h: 12, x: 10.001, y: 20, z: -1 }));

  const [out] = evaluateCadPart(p.doc).outputs;
  const chk = checkBrep(out.brep, { strict: true });
  assert.equal(chk.valid, true, `expected strict valid, got: ${chk.issues.join('; ')}`);

  const vol = brepMassProperties(out.brep, 1).volume;
  const expected = 40 * 40 * 10 - Math.PI * 10 * 10 * 10;
  assert.ok(Math.abs(vol - expected) < 1e-4, `volume ${vol} != expected ${expected}`);
});
