import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, tessellateBrep } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.js';

registerCadPartsOperations();

function boundsOf(brep) {
  const m = tessellateBrep(brep, { linearDeflection: 0.25 });
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < m.positions.length; i += 3) {
    const x = m.positions[i], y = m.positions[i + 1], z = m.positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { dx: maxX - minX, dy: maxY - minY, dz: maxZ - minZ, minX, maxX, minZ, maxZ };
}

test('rod-end builds M8 ISO 12240-4 male rod end bearing with hex wrench collar (#2975)', () => {
  const ev = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 're1',
        kind: 'rod-end',
        shankStyle: 'male',
        boreDiameter: 8,
        ballWidth: 12,
        headDiameter: 22,
        headThickness: 9,
        centerToEnd: 42,
        shankDiameter: 8,
        wrenchFlat: 12,
      },
    ],
  });
  assert.equal(ev.outputs.length, 1);
  const brep = ev.outputs[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, check.issues.join('; '));
  const b = boundsOf(brep);
  assert.ok(Math.abs(b.minX - (-11)) < 0.3, `expected minX ~ -11, got ${b.minX}`);
  assert.ok(Math.abs(b.maxX - 42) < 0.3, `expected maxX ~ 42, got ${b.maxX}`);
  assert.ok(Math.abs(b.dy - 22) < 0.3, `expected dy ~ 22, got ${b.dy}`);
  assert.ok(Math.abs(b.dz - 12) < 0.3, `expected dz ~ 12, got ${b.dz}`);
});

test('rod-end supports female tapped shank style without hex collar (#2975)', () => {
  const ev = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 're2',
        kind: 'rod-end',
        shankStyle: 'female',
        boreDiameter: 10,
        ballWidth: 14,
        headDiameter: 26,
        headThickness: 10.5,
        centerToEnd: 48,
        shankDiameter: 16,
        shankBoreDiameter: 10,
        shankBoreDepth: 18,
        wrenchFlat: 0,
      },
    ],
  });
  assert.equal(ev.outputs.length, 1);
  const brep = ev.outputs[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, check.issues.join('; '));
  const b = boundsOf(brep);
  assert.ok(Math.abs(b.maxX - 48) < 0.3, `expected maxX ~ 48, got ${b.maxX}`);
  assert.ok(Math.abs(b.dz - 16) < 0.3, `expected dz ~ 16 (female barrel OD), got ${b.dz}`);
});

test('rod-end refuses oversized shankBoreDiameter or undersized ballWidth cleanly (#2975)', () => {
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'bad1',
        kind: 'rod-end',
        shankStyle: 'female',
        boreDiameter: 8,
        ballWidth: 12,
        headDiameter: 22,
        headThickness: 9,
        centerToEnd: 42,
        shankDiameter: 10,
        shankBoreDiameter: 9,
        shankBoreDepth: 12,
      },
    ],
  }), /radial wall/i);

  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'bad2',
        kind: 'rod-end',
        shankStyle: 'male',
        boreDiameter: 8,
        ballWidth: 6,
        headDiameter: 22,
        headThickness: 9,
        centerToEnd: 42,
        shankDiameter: 8,
      },
    ],
  }), /ballWidth/i);
});
