import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, tessellateBrep } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

function partDoc(features) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

function brepBounds(brep) {
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0, 'expected non-empty tessellation');
  let xMin = Infinity, xMax = -Infinity;
  let yMin = Infinity, yMax = -Infinity;
  let zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
    if (x < xMin) xMin = x; if (x > xMax) xMax = x;
    if (y < yMin) yMin = y; if (y > yMax) yMax = y;
    if (z < zMin) zMin = z; if (z > zMax) zMax = z;
  }
  return { xMin, xMax, yMin, yMax, zMin, zMax };
}

test('jaw-coupling builds 3-jaw Lovejoy/Rotex hub with keyed bore & radial set-screw (#2925)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'jc1',
    kind: 'jaw-coupling',
    outerDiameter: 40,
    hubLength: 18,
    jawHeight: 14,
    jawCount: 3,
    jawInnerDiameter: 22,
    jawFillRatio: 0.44,
    boreDiameter: 12,
    keywayWidth: 4,
    keywayDepth: 1.8,
    setScrewDiameter: 5,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for 3-jaw coupling hub');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.xMax - b.xMin - 40) < 0.08, `expected X=40, got ${b.xMax - b.xMin}`);
  assert.ok(Math.abs(b.yMax - b.yMin - 40) < 0.08, `expected Y=40, got ${b.yMax - b.yMin}`);
  assert.ok(Math.abs(b.zMin) < 0.08 && Math.abs(b.zMax - 32) < 0.08, `expected Z=[0,32], got [${b.zMin},${b.zMax}]`);
});

test('jaw-coupling supports 4-jaw plain-bore variant without keyway or set-screw (#2925)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'jc2',
    kind: 'jaw-coupling',
    outerDiameter: 48,
    hubLength: 20,
    jawHeight: 16,
    jawCount: 4,
    jawInnerDiameter: 26,
    jawFillRatio: 0.45,
    boreDiameter: 14,
    keywayWidth: 0,
    keywayDepth: 0,
    setScrewDiameter: 0,
    rotation: 45,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for 4-jaw coupling hub');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.zMax - 36) < 0.08);
});

test('jaw-coupling refuses oversized jawInnerDiameter or oversized bore cleanly (#2925)', () => {
  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'jc_bad1',
    kind: 'jaw-coupling',
    outerDiameter: 30,
    hubLength: 16,
    jawHeight: 12,
    jawInnerDiameter: 28,
  }])), /jawInnerDiameter/);

  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'jc_bad2',
    kind: 'jaw-coupling',
    outerDiameter: 36,
    hubLength: 16,
    jawHeight: 12,
    jawInnerDiameter: 20,
    boreDiameter: 20,
  }])), /boreDiameter/);
});
