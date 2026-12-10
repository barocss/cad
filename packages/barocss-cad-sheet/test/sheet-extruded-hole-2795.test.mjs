import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function basePlateFeatures() {
  return [
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [80, 60],
    },
    {
      id: 'plate',
      kind: 'sheet-base',
      sketch: 'sk',
      thickness: 2,
      bendRadius: 2,
      kFactor: 0.44,
    },
  ];
}

test('Sheet -> Form -> Extruded Hole builds strict watertight flanged burring collar (up, down, sharp & array, #2795)', () => {
  // 1. Single flared burring collar protruding +Z (M6 tapping collar)
  const flared = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...basePlateFeatures(),
      {
        id: 'eh1',
        kind: 'sheet-extruded-hole',
        target: 'plate',
        face: 'plate.top',
        center: [40, 30],
        innerDiameter: 5.0,
        height: 3.5,
        wallThickness: 1.5,
        flare: 0.9,
        direction: 'up',
      },
    ],
  });
  const out1 = flared.outputs.find(o => o.id === 'eh1');
  assert.ok(out1, 'expected eh1 output');
  const chk1 = checkBrep(out1.brep, { strict: true });
  assert.equal(chk1.valid, true, `strict B-rep failed: ${chk1.issues.join('; ')}`);
  assert.ok(out1.sheet && out1.sheet.thickness === 2);
  const mass1 = brepMassProperties(out1.brep, 7.85e-3);
  assert.ok(mass1.volume > 0, 'extruded hole body must have positive closed volume');
  const maxZ1 = Math.max(...out1.brep.vertices.map(v => v.point[2]));
  assert.ok(Math.abs(maxZ1 - 5.5) < 1e-3, `expected top rim at Z=2+3.5=5.5, got ${maxZ1}`);

  // 2. Linear 3-collar array protruding downward (-Z) with zero flare (sharp 90° collar)
  const arrayDown = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...basePlateFeatures(),
      {
        id: 'eh2',
        kind: 'sheet-extruded-hole',
        target: 'plate',
        face: 'plate.top',
        center: [40, 30],
        innerDiameter: 6.0,
        height: 4.0,
        wallThickness: 1.4,
        flare: 0,
        count: 3,
        spacing: 22,
        angle: 0,
        direction: 'down',
      },
    ],
  });
  const out2 = arrayDown.outputs.find(o => o.id === 'eh2');
  assert.ok(out2, 'expected eh2 output');
  const chk2 = checkBrep(out2.brep, { strict: true });
  assert.equal(chk2.valid, true, `array down strict B-rep failed: ${chk2.issues.join('; ')}`);
  const minZ2 = Math.min(...out2.brep.vertices.map(v => v.point[2]));
  assert.ok(Math.abs(minZ2 - (-4.0)) < 1e-3, `expected downward collar tip at Z=-4.0, got ${minZ2}`);
});

test('Sheet -> Form -> Extruded Hole refuses out-of-bounds footprints & overlapping arrays (#2795)', () => {
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...basePlateFeatures(),
      {
        id: 'eh_oob',
        kind: 'sheet-extruded-hole',
        target: 'plate',
        face: 'plate.top',
        center: [78, 30], // extends past x=80 edge!
        innerDiameter: 6,
        height: 3,
      },
    ],
  }), /outside the selected sheet face/i);

  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...basePlateFeatures(),
      {
        id: 'eh_overlap',
        kind: 'sheet-extruded-hole',
        target: 'plate',
        face: 'plate.top',
        center: [40, 30],
        innerDiameter: 8,
        height: 3,
        count: 2,
        spacing: 6, // strictly smaller than outer diameter!
      },
    ],
  }), /spacing/i);
});
