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

test('t-slot-nut builds DIN 508 machined T-slot nut with coaxial through bore & strict B-Rep (#2868)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'tn1',
    kind: 't-slot-nut',
    style: 'din-508',
    flangeWidth: 28,
    flangeThickness: 8,
    neckWidth: 14,
    neckHeight: 6,
    length: 28,
    boreDiameter: 8.5,
    boreDepth: 0,
    neckBevel: 1.2,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for DIN 508 T-slot nut');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.xMax - b.xMin - 28) < 0.05, `expected X=28, got ${b.xMax - b.xMin}`);
  assert.ok(Math.abs(b.yMax - b.yMin - 28) < 0.05, `expected Y=28, got ${b.yMax - b.yMin}`);
  assert.ok(Math.abs(b.zMin) < 0.05 && Math.abs(b.zMax - 14) < 0.05, `expected Z=[0,14], got [${b.zMin},${b.zMax}]`);
});

test('t-slot-nut builds aluminum extrusion drop-in T-nut with blind DIN stud-stop bore (#2868)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'tn2',
    kind: 't-slot-nut',
    style: 'extrusion',
    flangeWidth: 20,
    flangeThickness: 5,
    neckWidth: 10,
    neckHeight: 4,
    length: 22,
    boreDiameter: 5.5,
    boreDepth: 6.5,
    neckBevel: 0.8,
    rotation: 90,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for extrusion T-slot nut');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.xMax - b.xMin - 22) < 0.05, `expected X=22 after 90deg rot, got ${b.xMax - b.xMin}`);
  assert.ok(Math.abs(b.yMax - b.yMin - 20) < 0.05, `expected Y=20 after 90deg rot, got ${b.yMax - b.yMin}`);
  assert.ok(Math.abs(b.zMax - 9) < 0.05, `expected Z=9, got ${b.zMax}`);
});

test('t-slot-nut refuses oversized neck or oversized center bore cleanly (#2868)', () => {
  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'tn3',
    kind: 't-slot-nut',
    flangeWidth: 16,
    flangeThickness: 6,
    neckWidth: 15,
    neckHeight: 5,
    length: 20,
  }])), /neckWidth/);

  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'tn4',
    kind: 't-slot-nut',
    flangeWidth: 24,
    flangeThickness: 6,
    neckWidth: 10,
    neckHeight: 5,
    length: 20,
    boreDiameter: 9.5,
  }])), /boreDiameter/);
});
