import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, tessellateBrep } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

function evalBellcrank(spec) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 'bc', kind: 'bellcrank', ...spec }],
  });
}

test('bellcrank builds 90-degree L-bellcrank with raised keyed pivot hub, end bores, and strict B-Rep (#2858)', () => {
  const res = evalBellcrank({
    armAngle: 90,
    arm1Length: 55,
    arm2Length: 45,
    thickness: 8,
    pivotOuterDiameter: 24,
    pivotBoreDiameter: 10,
    endOuterDiameter: 16,
    endBoreDiameter: 6,
    hubHeight: 6,
    keywayWidth: 3,
    keywayDepth: 1.4,
  });
  const { brep } = res.outputs[0];
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, chk.issues.join('; '));
  assert.equal(brep.bodies.length, 1);

  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 5000 && vol < 30000, `expected realistic bellcrank volume, got ${vol}`);

  const mesh = tessellateBrep(brep);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0);
  let maxZ = -Infinity;
  for (let i = 2; i < mesh.positions.length; i += 3) if (mesh.positions[i] > maxZ) maxZ = mesh.positions[i];
  assert.ok(Math.abs(maxZ - 14) < 1e-4, `expected hub top at z=14, got ${maxZ}`);
});

test('bellcrank builds 180-degree slotted rocker lever (flush plate) and 120-degree rocker cleanly (#2858)', () => {
  const res180 = evalBellcrank({
    armAngle: 180,
    arm1Length: 60,
    arm2Length: 50,
    thickness: 6,
    pivotOuterDiameter: 22,
    pivotBoreDiameter: 8,
    endOuterDiameter: 14,
    endBoreDiameter: 5,
    hubHeight: 0,
    slotLength: 24,
    slotWidth: 6,
  });
  const b180 = res180.outputs[0].brep;
  assert.equal(checkBrep(b180, { strict: true }).valid, true);
  assert.ok(tessellateBrep(b180).indices.length > 0);

  const res120 = evalBellcrank({
    armAngle: 120,
    arm1Length: 50,
    arm2Length: 50,
    thickness: 8,
    pivotOuterDiameter: 24,
    pivotBoreDiameter: 10,
    endOuterDiameter: 16,
    endBoreDiameter: 6,
    hubHeight: 4,
    slotLength: 16,
    slotWidth: 5,
  });
  const b120 = res120.outputs[0].brep;
  assert.equal(checkBrep(b120, { strict: true }).valid, true);
  assert.ok(tessellateBrep(b120).indices.length > 0);
});

test('bellcrank refuses out-of-range armAngle or oversized slotLength cleanly (#2858)', () => {
  assert.throws(() => evalBellcrank({
    armAngle: 30,
    arm1Length: 50,
    arm2Length: 50,
    thickness: 8,
  }), /armAngle/);

  assert.throws(() => evalBellcrank({
    armAngle: 90,
    arm1Length: 40,
    arm2Length: 40,
    thickness: 8,
    slotLength: 35,
    slotWidth: 6,
  }), /slotLength/);
});
