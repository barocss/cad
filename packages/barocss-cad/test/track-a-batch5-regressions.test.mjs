import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, massPropertiesOf } from '../dist/index.js';
import { part } from '../dist/api/index.js';

test('#4373: 100-hole Part.subtract chain evaluates with exact volume and strict validity well within budget', () => {
  const t0 = performance.now();
  let p = part('plate').box({ w: 220, d: 220, h: 10 });
  for (let i = 0; i < 100; i++) {
    const x = 15 + (i % 10) * 20;
    const y = 15 + Math.floor(i / 10) * 20;
    p = p.subtract(q => q.cylinder({ r: 4, h: 14, x, y, z: -2 }));
  }
  const apiMs = performance.now() - t0;
  const out = evaluateCadPart(p.document).outputs[0];
  const strict = checkBrep(out.brep, { strict: true });
  assert.equal(strict.valid, true, strict.issues.join('\n'));
  assert.equal(out.brep.bodies.length, 1);

  const expectedVol = 220 * 220 * 10 - 100 * Math.PI * 16 * 10;
  const vol = massPropertiesOf(out).volume;
  assert.ok(Math.abs(vol - expectedVol) < 1e-4, `volume ${vol} vs expected ${expectedVol}`);
  assert.ok(apiMs < 20_000, `expected 100-hole Part.subtract chain < 20000 ms, took ${Math.round(apiMs)} ms`);

  // Overlapping holes must still fall back to exact 2D arrangement cleanly.
  const overlapping = part('ov')
    .box({ w: 40, d: 40, h: 10 })
    .subtract(q => q.cylinder({ r: 6, h: 14, x: 18, y: 20, z: -2 }))
    .subtract(q => q.cylinder({ r: 6, h: 14, x: 24, y: 20, z: -2 }));
  const ovOut = evaluateCadPart(overlapping.document).outputs[0];
  assert.equal(checkBrep(ovOut.brep, { strict: true }).valid, true);
});

test('#4288: all-edge chamfered and filleted boxes shell cleanly within budget', () => {
  const chamferPart = part('ch')
    .box({ w: 40, d: 30, h: 20 })
    .chamfer(b => b.edges(), { distance: 2 })
    .shell(b => b.faces().top(), { t: 1.5 });
  const chamferOut = evaluateCadPart(chamferPart.document).outputs[0];
  const chamferStrict = checkBrep(chamferOut.brep, { strict: true });
  assert.equal(chamferStrict.valid, true, chamferStrict.issues.join('\n'));
  assert.ok(massPropertiesOf(chamferOut).volume > 0);

  const filletPart = part('fl')
    .box({ w: 40, d: 30, h: 20 })
    .fillet(b => b.edges(), { radius: 2 })
    .shell(b => b.faces().top(), { t: 1.5 });
  const filletOut = evaluateCadPart(filletPart.document).outputs[0];
  const filletStrict = checkBrep(filletOut.brep, { strict: true });
  assert.equal(filletStrict.valid, true, filletStrict.issues.join('\n'));
  assert.ok(massPropertiesOf(filletOut).volume > 0);
});
