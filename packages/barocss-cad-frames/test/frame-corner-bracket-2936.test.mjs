import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, tessellateBrep } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/registry.ts';

registerCadFramesOperations();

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

test('frame-corner-bracket builds twin-side gusseted 4040 corner bracket with slotted bores (#2936)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'cb1',
    kind: 'frame-corner-bracket',
    gussetStyle: 'twin-side',
    legLength: 40,
    legHeight: 40,
    width: 36,
    wallThickness: 6,
    gussetThickness: 5,
    boltDiameter: 8.5,
    slotLength: 6,
    holesPerLeg: 1,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for twin-side corner bracket');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.xMin) < 0.08 && Math.abs(b.xMax - 40) < 0.08, `expected X=[0,40], got [${b.xMin},${b.xMax}]`);
  assert.ok(Math.abs(b.yMin - (-18)) < 0.08 && Math.abs(b.yMax - 18) < 0.08, `expected Y=[-18,18], got [${b.yMin},${b.yMax}]`);
  assert.ok(Math.abs(b.zMin) < 0.08 && Math.abs(b.zMax - 40) < 0.08, `expected Z=[0,40], got [${b.zMin},${b.zMax}]`);
});

test('frame-corner-bracket supports center-rib 4-bolt and ungusseted 2-holes-per-leg variants (#2936)', () => {
  const centerRes = evaluateCadPart(partDoc([{
    id: 'cb_center',
    kind: 'frame-corner-bracket',
    gussetStyle: 'center',
    legLength: 48,
    legHeight: 48,
    width: 44,
    wallThickness: 6,
    gussetThickness: 6,
    boltDiameter: 6.6,
    slotLength: 0,
    holesPerLeg: 1,
    rotation: 90,
  }]));
  const centerBrep = centerRes.outputs[0]?.brep;
  assert.ok(centerBrep);
  assert.equal(checkBrep(centerBrep, { strict: true }).valid, true);

  const plainRes = evaluateCadPart(partDoc([{
    id: 'cb_plain',
    kind: 'frame-corner-bracket',
    gussetStyle: 'none',
    legLength: 64,
    legHeight: 64,
    width: 30,
    wallThickness: 6,
    boltDiameter: 8.5,
    slotLength: 0,
    holesPerLeg: 2,
  }]));
  const plainBrep = plainRes.outputs[0]?.brep;
  assert.ok(plainBrep);
  assert.equal(checkBrep(plainBrep, { strict: true }).valid, true);
});

test('frame-corner-bracket refuses oversized gussetThickness or boltDiameter cleanly (#2936)', () => {
  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'cb_bad1',
    kind: 'frame-corner-bracket',
    gussetStyle: 'twin-side',
    legLength: 40,
    legHeight: 40,
    width: 20,
    wallThickness: 6,
    gussetThickness: 9,
  }])), /gussetThickness/);

  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'cb_bad2',
    kind: 'frame-corner-bracket',
    gussetStyle: 'twin-side',
    legLength: 40,
    legHeight: 40,
    width: 24,
    wallThickness: 6,
    gussetThickness: 5,
    boltDiameter: 14,
  }])), /boltDiameter/);
});
