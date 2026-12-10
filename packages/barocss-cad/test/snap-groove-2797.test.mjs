import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
      ...features,
    ],
  });
}

test('snap-groove pocket cuts exact blind catch with lead-in ramp and strict B-Rep (#2797)', () => {
  const res = evalPart([
    {
      id: 'sg',
      kind: 'snap-groove',
      target: 'plate',
      face: 'plate.top',
      center: [0, 0],
      style: 'pocket',
      width: 10,
      height: 6,
      depth: 2.5,
      leadIn: 2,
      angle: 0,
    },
  ]);
  const out = res.outputs[0];
  assert.ok(out?.brep, 'expected output brep');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  // Base volume = 60 * 40 * 6 = 14400.
  // Pocket cutout cross-section in (y, z): rect (6 * 2.5 = 15) + triangle (0.5 * 2 * 2.5 = 2.5) = 17.5 mm^2 * width 10 = 175 mm^3.
  const vol = brepMassProperties(out.brep, 1).volume;
  assert.ok(Math.abs(vol - (14400 - 175)) < 1e-2, `expected exact pocket volume 14225, got ${vol}`);
});

test('snap-groove window punches through-wall opening with entry bevel (#2797)', () => {
  const res = evalPart([
    {
      id: 'sg',
      kind: 'snap-groove',
      target: 'plate',
      face: 'plate.top',
      center: [5, -2],
      style: 'window',
      width: 8,
      height: 5,
      depth: 2.5,
      leadIn: 1.5,
      angle: 30,
    },
  ]);
  const out = res.outputs[0];
  assert.ok(out?.brep, 'expected output brep');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const vol = brepMassProperties(out.brep, 1).volume;
  // Base volume 14400 - through window (8 * 5 * 6 = 240) - entry bevel triangle (0.5 * 1.5 * 1.5 * 8 = 9) = 14151.
  assert.ok(Math.abs(vol - 14151) < 0.5, `expected window volume ~14151, got ${vol}`);
});

test('snap-groove loop adds raised U-bridge catch projecting off the wall face (#2797)', () => {
  const res = evalPart([
    {
      id: 'sg',
      kind: 'snap-groove',
      target: 'plate',
      face: 'plate.top',
      center: [0, 0],
      style: 'loop',
      width: 8,
      height: 5,
      depth: 3,
      wallThickness: 2,
      leadIn: 0,
      angle: 0,
    },
  ]);
  const out = res.outputs[0];
  assert.ok(out?.brep, 'expected output brep');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  // Added volume above z=6: outer (12 * 5) - inner (8 * 3) = 60 - 24 = 36 mm^2 * height 5 = 180 mm^3.
  const vol = brepMassProperties(out.brep, 1).volume;
  assert.ok(Math.abs(vol - (14400 + 180)) < 1e-2, `expected exact loop volume 14580, got ${vol}`);
});

test('snap-groove rejects invalid parameters cleanly (#2797)', () => {
  assert.throws(
    () => evalPart([
      {
        id: 'sg',
        kind: 'snap-groove',
        target: 'plate',
        face: 'plate.top',
        center: [0, 0],
        style: 'loop',
        width: 8,
        height: 5,
        depth: 3,
        wallThickness: 0.1,
      },
    ]),
    /wallThickness must be at least 0\.4 mm/,
  );
});
