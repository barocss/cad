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

test('turnbuckle builds forged open-body sleeve with central window, end bosses & coaxial bores (#2922)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'tb1',
    kind: 'turnbuckle',
    style: 'open-body',
    bodyLength: 84,
    bodyWidth: 26,
    bodyHeight: 14,
    windowLength: 44,
    windowWidth: 14,
    bossDiameter: 18,
    bossLength: 16,
    boreDiameter: 10,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for open-body turnbuckle');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.xMax - b.xMin - 84) < 0.08, `expected X=84, got ${b.xMax - b.xMin}`);
  assert.ok(Math.abs(b.yMax - b.yMin - 26) < 0.08, `expected Y=26, got ${b.yMax - b.yMin}`);
  assert.ok(Math.abs(b.zMin) < 0.08 && Math.abs(b.zMax - 18) < 0.08, `expected Z=[0,18], got [${b.zMin},${b.zMax}]`);
});

test('turnbuckle builds machined hex-body sleeve with tommy-bar cross-hole & rotation (#2922)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'tb2',
    kind: 'turnbuckle',
    style: 'hex-body',
    bodyLength: 72,
    bodyWidth: 20,
    windowWidth: 6,
    boreDiameter: 10,
    rotation: 90,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for hex-body turnbuckle');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.yMax - b.yMin - 72) < 0.08, `expected Y=72 after 90deg rot, got ${b.yMax - b.yMin}`);
  assert.ok(Math.abs(b.zMin) < 0.08 && Math.abs(b.zMax - 20) < 0.08, `expected Z=[0,20], got [${b.zMin},${b.zMax}]`);
});

test('turnbuckle refuses oversized window or oversized axial bore cleanly (#2922)', () => {
  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'tb_bad1',
    kind: 'turnbuckle',
    style: 'open-body',
    bodyLength: 84,
    bodyWidth: 26,
    bodyHeight: 14,
    windowLength: 44,
    windowWidth: 24,
  }])), /windowWidth/);

  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'tb_bad2',
    kind: 'turnbuckle',
    style: 'hex-body',
    bodyLength: 72,
    bodyWidth: 16,
    boreDiameter: 14,
  }])), /boreDiameter/);
});
