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

test('clevis-fork builds DIN 71752 female U-yoke rod end with pin bore & axial rod bore (#2911)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'cf1',
    kind: 'clevis-fork',
    forkLength: 36,
    forkWidth: 20,
    forkHeight: 20,
    slotWidth: 10,
    slotDepth: 22,
    pinBoreDiameter: 10,
    shankDiameter: 18,
    shankLength: 16,
    rodBoreDiameter: 10,
    rodBoreDepth: 14,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for DIN 71752 clevis fork');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.xMin - (-16)) < 0.08, `expected xMin=-16, got ${b.xMin}`);
  assert.ok(Math.abs(b.xMax - 36) < 0.08, `expected xMax=36, got ${b.xMax}`);
  assert.ok(Math.abs(b.yMin - (-10)) < 0.08, `expected yMin=-10, got ${b.yMin}`);
  assert.ok(Math.abs(b.yMax - 10) < 0.08, `expected yMax=10, got ${b.yMax}`);
  assert.ok(Math.abs(b.zMin) < 0.08 && Math.abs(b.zMax - 20) < 0.08, `expected Z=[0,20], got [${b.zMin},${b.zMax}]`);
});

test('clevis-fork supports solid male stud shank, flush-diameter shank & weld-on (zero shank) variants (#2911)', () => {
  const maleRes = evaluateCadPart(partDoc([{
    id: 'cf_male',
    kind: 'clevis-fork',
    forkLength: 34,
    forkWidth: 20,
    forkHeight: 20,
    slotWidth: 10,
    slotDepth: 20,
    pinBoreDiameter: 8,
    shankDiameter: 20,
    shankLength: 22,
    rodBoreDiameter: 0,
    rodBoreDepth: 0,
  }]));
  const maleBrep = maleRes.outputs[0]?.brep;
  assert.ok(maleBrep);
  assert.equal(checkBrep(maleBrep, { strict: true }).valid, true);
  const mb = brepBounds(maleBrep);
  assert.ok(Math.abs(mb.xMin - (-22)) < 0.08 && Math.abs(mb.xMax - 34) < 0.08);

  const weldRes = evaluateCadPart(partDoc([{
    id: 'cf_weld',
    kind: 'clevis-fork',
    forkLength: 32,
    forkWidth: 18,
    forkHeight: 18,
    slotWidth: 9,
    slotDepth: 19,
    pinBoreDiameter: 8,
    shankDiameter: 16,
    shankLength: 0,
    rodBoreDiameter: 0,
    rodBoreDepth: 0,
    rotation: 90,
  }]));
  const weldBrep = weldRes.outputs[0]?.brep;
  assert.ok(weldBrep);
  assert.equal(checkBrep(weldBrep, { strict: true }).valid, true);
  const wb = brepBounds(weldBrep);
  assert.ok(Math.abs(wb.yMax - wb.yMin - 32) < 0.08, `expected Y span 32 after 90deg rot, got ${wb.yMax - wb.yMin}`);
});

test('clevis-fork refuses oversized slot width or oversized rod bore cleanly (#2911)', () => {
  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'cf_bad1',
    kind: 'clevis-fork',
    forkLength: 36,
    forkWidth: 20,
    forkHeight: 20,
    slotWidth: 19,
    slotDepth: 22,
    pinBoreDiameter: 10,
    shankDiameter: 18,
    shankLength: 16,
  }])), /slotWidth/);

  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'cf_bad2',
    kind: 'clevis-fork',
    forkLength: 36,
    forkWidth: 20,
    forkHeight: 20,
    slotWidth: 10,
    slotDepth: 22,
    pinBoreDiameter: 10,
    shankDiameter: 18,
    shankLength: 16,
    rodBoreDiameter: 17,
    rodBoreDepth: 12,
  }])), /rodBoreDiameter/);
});
