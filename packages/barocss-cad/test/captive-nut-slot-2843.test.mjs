import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties, tessellateBrep } from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: features.map((f, i) => ({ id: `f${i + 1}`, ...f })),
  });
}

test('captive-nut-slot cuts drop-in hex pocket + coaxial through bolt bore cleanly (#2843)', () => {
  const base = evalPart([
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { kind: 'extrude', sketch: 'f1', height: 10 },
  ]);
  const res = evalPart([
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { kind: 'extrude', sketch: 'f1', height: 10 },
    {
      kind: 'captive-nut-slot',
      target: 'f2',
      face: 'f2.top',
      center: [30, 20],
      entry: 'top',
      acrossFlats: 8.2,
      nutDepth: 4.2,
      boltDiameter: 5.4,
    },
  ]);
  const brep = res.outputs[0].brep;
  assert.ok(brep);
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `top-entry captive-nut-slot checkBrep failed: ${check.issues.join('; ')}`);
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.indices.length > 0, 'expected non-empty tessellated mesh');
  const vBase = brepMassProperties(base.outputs[0].brep, 1).volume;
  const vCut = brepMassProperties(brep, 1).volume;
  const hexArea = (Math.sqrt(3) / 2) * 8.2 * 8.2;
  const boreArea = Math.PI * 2.7 * 2.7;
  const expectedRemoved = hexArea * 4.2 + boreArea * (10 - 4.2);
  assert.ok(Math.abs((vBase - vCut) - expectedRemoved) < 1.5, `removed volume ${vBase - vCut} vs expected ${expectedRemoved}`);
});

test('captive-nut-slot cuts side-entry captive hex slide trap + retaining roof + coaxial bore cleanly (#2843)', () => {
  const res = evalPart([
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { kind: 'extrude', sketch: 'f1', height: 12 },
    {
      kind: 'captive-nut-slot',
      target: 'f2',
      face: 'f2.top',
      center: [24, 15],
      entry: 'side',
      acrossFlats: 8.2,
      nutDepth: 4.2,
      seatDepth: 2.5,
      slotLength: 18,
      boltDiameter: 5.4,
    },
  ]);
  const brep = res.outputs[0].brep;
  assert.ok(brep);
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `side-entry captive-nut-slot checkBrep failed: ${check.issues.join('; ')}`);
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.indices.length > 0, 'expected non-empty tessellated mesh');
});

test('captive-nut-slot refuses oversized boltDiameter or out-of-wall side seatDepth cleanly (#2843)', () => {
  assert.throws(
    () => evalPart([
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { kind: 'extrude', sketch: 'f1', height: 10 },
      { kind: 'captive-nut-slot', target: 'f2', face: 'f2.top', center: [20, 15], entry: 'top', acrossFlats: 8, nutDepth: 4, boltDiameter: 8 },
    ]),
    /boltDiameter/,
  );
  assert.throws(
    () => evalPart([
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { kind: 'extrude', sketch: 'f1', height: 6 },
      { kind: 'captive-nut-slot', target: 'f2', face: 'f2.top', center: [20, 15], entry: 'side', acrossFlats: 8, nutDepth: 4, seatDepth: 2.5, slotLength: 22, boltDiameter: 5 },
    ]),
    /wall thickness/,
  );
});
