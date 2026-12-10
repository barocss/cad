import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties, tessellateBrep } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

function evalPart(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: features.map((f, i) => ({ id: `f${i + 1}`, ...f })),
  });
}

test('eye-bolt builds DIN 580 forged shoulder lifting eye bolt with stud shank & strict B-Rep (#2846)', () => {
  const res = evalPart([
    {
      kind: 'eye-bolt',
      style: 'bolt',
      eyeInnerDiameter: 28,
      ringDiameter: 10,
      shoulderDiameter: 28,
      shoulderHeight: 12,
      shankDiameter: 12,
      shankLength: 22,
    },
  ]);
  const brep = res.outputs[0].brep;
  assert.ok(brep);
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `eye-bolt (bolt) strict checkBrep failed: ${check.issues.join('; ')}`);
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.indices.length > 0, 'expected non-empty tessellated mesh');
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 10000 && vol < 35000, `unexpected DIN 580 volume: ${vol}`);
});

test('eye-bolt builds DIN 582 forged lifting eye nut with blind tapped base bore cleanly (#2846)', () => {
  const res = evalPart([
    {
      kind: 'eye-bolt',
      style: 'nut',
      eyeInnerDiameter: 30,
      ringDiameter: 11,
      shoulderDiameter: 30,
      shoulderHeight: 14,
      boreDiameter: 12,
      boreDepth: 11,
    },
  ]);
  const brep = res.outputs[0].brep;
  assert.ok(brep);
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `eye-bolt (nut) strict checkBrep failed: ${check.issues.join('; ')}`);
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.indices.length > 0, 'expected non-empty tessellated mesh');
});

test('eye-bolt refuses oversized shank or excessive nut boreDepth cleanly (#2846)', () => {
  assert.throws(
    () => evalPart([{ kind: 'eye-bolt', style: 'bolt', eyeInnerDiameter: 28, ringDiameter: 10, shoulderDiameter: 20, shoulderHeight: 12, shankDiameter: 20, shankLength: 20 }]),
    /shankDiameter/,
  );
  assert.throws(
    () => evalPart([{ kind: 'eye-bolt', style: 'nut', eyeInnerDiameter: 28, ringDiameter: 10, shoulderDiameter: 28, shoulderHeight: 10, boreDiameter: 10, boreDepth: 25 }]),
    /boreDepth/,
  );
});
