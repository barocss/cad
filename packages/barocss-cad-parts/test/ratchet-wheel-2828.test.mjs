import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

function evalRatchet(feature) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 'rw', kind: 'ratchet-wheel', ...feature }],
  });
}

test('ratchet-wheel builds 16-tooth CCW wheel with hub and keyed bore & strict B-Rep (#2828)', () => {
  const res = evalRatchet({
    outerDiameter: 64,
    toothCount: 16,
    toothDepth: 5.5,
    thickness: 10,
    tipLand: 0.8,
    rakeAngle: 10,
    hand: 'ccw',
    hubDiameter: 26,
    hubHeight: 8,
    boreDiameter: 12,
    keywayWidth: 4,
    keywayDepth: 1.8,
  });
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 20000 && vol < 38000, `expected plausible ratchet volume, got ${vol.toFixed(1)}`);
});

test('ratchet-wheel builds 24-tooth CW flat wheel with plain bore and sharp tips (#2828)', () => {
  const res = evalRatchet({
    outerDiameter: 56,
    toothCount: 24,
    toothDepth: 3.5,
    thickness: 8,
    tipLand: 0,
    rakeAngle: 15,
    hand: 'cw',
    hubHeight: 0,
    boreDiameter: 10,
    keywayWidth: 0,
    keywayDepth: 0,
  });
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);
});

test('ratchet-wheel rejects oversized hub or out-of-range rakeAngle cleanly (#2828)', () => {
  assert.throws(() => evalRatchet({
    outerDiameter: 50,
    toothCount: 16,
    toothDepth: 5,
    thickness: 8,
    hubDiameter: 42,
    hubHeight: 6,
  }), /hubDiameter/);

  assert.throws(() => evalRatchet({
    outerDiameter: 50,
    toothCount: 16,
    toothDepth: 5,
    thickness: 8,
    rakeAngle: 50,
  }), /rakeAngle/);
});
