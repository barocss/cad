import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, tessellateBrep } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function evalSheetHalfShear(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-30, -25], max: [30, 25] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      ...features,
    ],
  });
}

test('sheet-half-shear builds volume-conserving round registration dowel with opposite recess and strict B-Rep (#2853)', () => {
  const base = evalSheetHalfShear([]);
  const baseVol = brepMassProperties(base.outputs[0].brep, 1).volume;

  const res = evalSheetHalfShear([
    {
      id: 'hs1',
      kind: 'sheet-half-shear',
      target: 'plate',
      face: 'plate.top',
      center: [0, 0],
      shape: 'round',
      diameter: 6,
      depth: 1.0,
      chamfer: 0,
      recess: true,
      direction: 'up',
    },
  ]);

  assert.equal(res.outputs.length, 1);
  const { brep } = res.outputs[0];
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, chk.issues.join('; '));
  assert.equal(brep.bodies.length, 1);

  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(vol - baseVol) < 1e-3, `expected conserved volume ${baseVol}, got ${vol}`);

  const mesh = tessellateBrep(brep);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0);
  let maxZ = -Infinity;
  for (let i = 2; i < mesh.positions.length; i += 3) if (mesh.positions[i] > maxZ) maxZ = mesh.positions[i];
  assert.ok(Math.abs(maxZ - 3.0) < 1e-4, `expected dowel top at z=3.0, got ${maxZ}`);
});

test('sheet-half-shear builds chamfered round dowel, obround anti-rotation dowel, and downward projection (#2853)', () => {
  const res = evalSheetHalfShear([
    {
      id: 'hs_chamfer',
      kind: 'sheet-half-shear',
      target: 'plate',
      face: 'plate.top',
      center: [-10, 0],
      shape: 'round',
      diameter: 6,
      depth: 1.1,
      chamfer: 0.3,
      recess: true,
      direction: 'up',
    },
    {
      id: 'hs_obround',
      kind: 'sheet-half-shear',
      target: 'hs_chamfer',
      face: 'plate.top',
      center: [12, 0],
      shape: 'obround',
      diameter: 5,
      slotLength: 14,
      depth: 1.0,
      recess: true,
      direction: 'down',
      angle: 30,
    },
  ]);

  const { brep } = res.outputs[0];
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, chk.issues.join('; '));
  assert.equal(brep.bodies.length, 1);

  const mesh = tessellateBrep(brep);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0);
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 2; i < mesh.positions.length; i += 3) {
    if (mesh.positions[i] < minZ) minZ = mesh.positions[i];
    if (mesh.positions[i] > maxZ) maxZ = mesh.positions[i];
  }
  assert.ok(Math.abs(maxZ - 3.1) < 1e-4, `expected upward dowel at z=3.1, got ${maxZ}`);
  assert.ok(Math.abs(minZ - (-1.0)) < 1e-4, `expected downward dowel at z=-1.0, got ${minZ}`);
});

test('sheet-half-shear refuses shear depth exceeding 85% of thickness or invalid obround slotLength (#2853)', () => {
  assert.throws(() => evalSheetHalfShear([
    {
      id: 'hs_bad_depth',
      kind: 'sheet-half-shear',
      target: 'plate',
      face: 'plate.top',
      center: [0, 0],
      shape: 'round',
      diameter: 6,
      depth: 1.9,
      recess: true,
    },
  ]), /85% of sheet thickness/);

  assert.throws(() => evalSheetHalfShear([
    {
      id: 'hs_bad_slot',
      kind: 'sheet-half-shear',
      target: 'plate',
      face: 'plate.top',
      center: [0, 0],
      shape: 'obround',
      diameter: 6,
      slotLength: 6.5,
      depth: 1.0,
    },
  ]), /slotLength/);
});
