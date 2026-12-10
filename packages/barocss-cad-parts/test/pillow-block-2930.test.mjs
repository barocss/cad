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
  return { xMin, xMax, yMin, yMax, zMin, zMax, triangles: mesh.indices.length / 3 };
}

test('pillow-block builds UCP-style flanged pedestal with slotted bolt mounts & grease boss (#2930)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'pb1',
    kind: 'pillow-block',
    boreDiameter: 20,
    housingOuterDiameter: 48,
    centerHeight: 33,
    housingWidth: 30,
    baseLength: 116,
    baseWidth: 38,
    baseThickness: 14,
    boltSpacing: 90,
    boltHoleDiameter: 10,
    boltSlotLength: 6,
    greaseBossHeight: 5,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for UCP pillow block');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.xMin - (-58)) < 0.08 && Math.abs(b.xMax - 58) < 0.08, `expected X=[-58,58], got [${b.xMin},${b.xMax}]`);
  assert.ok(Math.abs(b.yMin - (-19)) < 0.08 && Math.abs(b.yMax - 19) < 0.08, `expected Y=[-19,19], got [${b.yMin},${b.yMax}]`);
  // zMax = centerHeight (33) + housingOuterDiameter/2 (24) + greaseBossHeight (5) = 62
  assert.ok(Math.abs(b.zMin) < 0.08 && Math.abs(b.zMax - 62) < 0.08, `expected Z=[0,62], got [${b.zMin},${b.zMax}]`);
});

test('pillow-block supports monolithic flush-width pedestal, round bolt holes & omitted grease boss (#2930)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'pb_mono',
    kind: 'pillow-block',
    boreDiameter: 16,
    housingOuterDiameter: 40,
    centerHeight: 28,
    housingWidth: 28,
    baseLength: 96,
    baseWidth: 28,
    baseThickness: 12,
    boltSpacing: 72,
    boltHoleDiameter: 8,
    boltSlotLength: 0,
    greaseBossHeight: 0,
    rotation: 90,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep);
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs((b.yMax - b.yMin) - 96) < 0.08, `expected Y span 96 after 90deg rot, got ${b.yMax - b.yMin}`);
  assert.ok(Math.abs(b.zMin) < 0.08 && Math.abs(b.zMax - 48) < 0.08, `expected Z=[0,48], got [${b.zMin},${b.zMax}]`);
});

test('pillow-block refuses invalid centerHeight, narrow baseWidth, or colliding boltSpacing cleanly (#2930)', () => {
  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'pb_bad1',
    kind: 'pillow-block',
    boreDiameter: 20,
    housingOuterDiameter: 48,
    centerHeight: 16,
    housingWidth: 30,
    baseLength: 116,
    baseWidth: 38,
    baseThickness: 14,
  }])), /centerHeight/);

  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'pb_bad2',
    kind: 'pillow-block',
    boreDiameter: 20,
    housingOuterDiameter: 48,
    centerHeight: 33,
    housingWidth: 34,
    baseLength: 116,
    baseWidth: 28,
    baseThickness: 14,
  }])), /baseWidth/);

  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'pb_bad3',
    kind: 'pillow-block',
    boreDiameter: 20,
    housingOuterDiameter: 48,
    centerHeight: 33,
    housingWidth: 30,
    baseLength: 116,
    baseWidth: 38,
    baseThickness: 14,
    boltSpacing: 52,
    boltHoleDiameter: 10,
    boltSlotLength: 6,
  }])), /boltSpacing/);
});
