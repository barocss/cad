import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, tessellateBrep } from '../dist/index.js';

function plateDoc(extra) {
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [-35, -25], max: [35, 25] },
      { id: 'plate', kind: 'extrude', sketch: 's1', height: 6 },
      extra,
    ],
  };
}

function brepBounds(brep) {
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0);
  let zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const z = mesh.positions[i + 2];
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }
  return { zMin, zMax };
}

test('cable-grommet builds round anti-chafe collar + recessed grommet flange + auto-through bore (#2947)', () => {
  const res = evaluateCadPart(plateDoc({
    id: 'cg1',
    kind: 'cable-grommet',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    style: 'round',
    boreDiameter: 10,
    flangeDiameter: 20,
    flangeDepth: 1.5,
    collarHeight: 6,
    collarWall: 2.2,
  }));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for round cable grommet');
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, check.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.zMin) < 1e-4, 'expected base on Z = 0');
  assert.ok(Math.abs(b.zMax - 12) < 0.1, `expected raised collar top at Z = 12 mm (got ${b.zMax.toFixed(2)})`);
});

test('cable-grommet supports stadium slot and twin-cable variants (#2947)', () => {
  const slotRes = evaluateCadPart(plateDoc({
    id: 'cg_slot',
    kind: 'cable-grommet',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    style: 'slot',
    boreDiameter: 8,
    span: 22,
    flangeDiameter: 0,
    flangeDepth: 0,
    collarHeight: 5,
    collarWall: 2,
    angle: 15,
  }));
  assert.equal(checkBrep(slotRes.outputs[0].brep, { strict: true }).valid, true);

  const twinRes = evaluateCadPart(plateDoc({
    id: 'cg_twin',
    kind: 'cable-grommet',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    style: 'twin',
    boreDiameter: 7,
    span: 12,
    flangeDiameter: 16,
    flangeDepth: 1.2,
    collarHeight: 4,
    collarWall: 1.8,
  }));
  assert.equal(checkBrep(twinRes.outputs[0].brep, { strict: true }).valid, true);
});

test('cable-grommet refuses undersized flangeDiameter or excessive flangeDepth cleanly (#2947)', () => {
  assert.throws(() => evaluateCadPart(plateDoc({
    id: 'cg_bad1',
    kind: 'cable-grommet',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    style: 'round',
    boreDiameter: 10,
    flangeDiameter: 12,
    flangeDepth: 1.5,
    collarHeight: 6,
    collarWall: 2.2,
  })), /flangeDiameter/);

  assert.throws(() => evaluateCadPart(plateDoc({
    id: 'cg_bad2',
    kind: 'cable-grommet',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    style: 'round',
    boreDiameter: 10,
    flangeDiameter: 20,
    flangeDepth: 6,
    collarHeight: 0,
    collarWall: 2,
  })), /flangeDepth/);
});
