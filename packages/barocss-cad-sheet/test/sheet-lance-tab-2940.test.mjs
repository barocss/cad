import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, tessellateBrep } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/registry.ts';

registerCadSheetOperations();

function sheetDoc(extraFeatures) {
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { id: 'b1', kind: 'sheet-base', sketch: 's1', thickness: 1.5, bendRadius: 1.5, kFactor: 0.44 },
      ...extraFeatures,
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

test('sheet-lance-tab punches 3-sided opening and raises 90° holed grounding tab (#2940)', () => {
  const res = evaluateCadPart(sheetDoc([{
    id: 'lt1',
    kind: 'sheet-lance-tab',
    target: 'b1',
    face: 'b1.top',
    center: [40, 25],
    length: 14,
    width: 8,
    bendAngle: 90,
    holeDiameter: 3.2,
    direction: 'up',
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for 90° lance tab');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  // Sheet top at Z=1.5 + tab length 14 = 15.5
  assert.ok(Math.abs(b.zMin) < 0.08 && Math.abs(b.zMax - 15.5) < 0.12, `expected Z=[0,15.5], got [${b.zMin},${b.zMax}]`);
});

test('sheet-lance-tab supports 45° angled spring lance, downward direction & solid blade (#2940)', () => {
  const res45 = evaluateCadPart(sheetDoc([{
    id: 'lt45',
    kind: 'sheet-lance-tab',
    target: 'b1',
    face: 'b1.top',
    center: [40, 25],
    length: 12,
    width: 6,
    bendAngle: 45,
    holeDiameter: 0,
    direction: 'up',
    angle: 90,
  }]));
  const b45 = res45.outputs[0]?.brep;
  assert.ok(b45);
  assert.equal(checkBrep(b45, { strict: true }).valid, true);

  const resDown = evaluateCadPart(sheetDoc([{
    id: 'lt_down',
    kind: 'sheet-lance-tab',
    target: 'b1',
    face: 'b1.top',
    center: [40, 25],
    length: 10,
    width: 7,
    bendAngle: 60,
    holeDiameter: 2.5,
    direction: 'down',
  }]));
  const bDown = resDown.outputs[0]?.brep;
  assert.ok(bDown);
  assert.equal(checkBrep(bDown, { strict: true }).valid, true);
  assert.ok(brepBounds(bDown).zMin < -6, 'expected downward lance tab to extend below Z = 0');
});

test('sheet-lance-tab refuses out-of-range bendAngle or oversized holeDiameter cleanly (#2940)', () => {
  assert.throws(() => evaluateCadPart(sheetDoc([{
    id: 'lt_bad1',
    kind: 'sheet-lance-tab',
    target: 'b1',
    face: 'b1.top',
    center: [40, 25],
    length: 14,
    width: 8,
    bendAngle: 120,
  }])), /bendAngle/);

  assert.throws(() => evaluateCadPart(sheetDoc([{
    id: 'lt_bad2',
    kind: 'sheet-lance-tab',
    target: 'b1',
    face: 'b1.top',
    center: [40, 25],
    length: 14,
    width: 6,
    bendAngle: 90,
    holeDiameter: 5,
  }])), /holeDiameter/);
});
