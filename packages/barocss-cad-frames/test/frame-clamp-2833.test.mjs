import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/index.ts';
registerCadFramesOperations();

function evalPart(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
}

test('frame-clamp builds separate DIN 3567 U-strap with two bolt holes and strict B-Rep (#2833)', () => {
  const res = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-50, -30], max: [50, 30] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
    {
      id: 'clamp',
      kind: 'frame-clamp',
      target: 'plate',
      face: 'plate.top',
      center: [0, 0],
      style: 'u-strap',
      tubeDiameter: 20,
      bandWidth: 16,
      thickness: 3,
      earLength: 14,
      boltHoleDiameter: 5.5,
      standoff: 0,
      angle: 0,
      join: false,
    },
  ]);
  assert.equal(res.outputs.length, 2, 'separate weldment clamp should preserve base plate + clamp body');
  const clampBrep = res.outputs[1].brep;
  assert.ok(clampBrep);
  const check = checkBrep(clampBrep, { strict: true });
  assert.equal(check.valid, true, `strict checkBrep failed: ${check.issues.join('; ')}`);
  const vol = brepMassProperties(clampBrep, 1).volume;
  assert.ok(vol > 2500 && vol < 6500, `unexpected clamp volume: ${vol}`);
});

test('frame-clamp builds single-ear P-clip joined onto plate with standoff and 30° rotation (#2833)', () => {
  const res = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-50, -30], max: [50, 30] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
    {
      id: 'clamp',
      kind: 'frame-clamp',
      target: 'plate',
      face: 'plate.top',
      center: [5, 0],
      style: 'p-clip',
      tubeDiameter: 18,
      bandWidth: 14,
      thickness: 3,
      earLength: 14,
      boltHoleDiameter: 5,
      standoff: 4,
      angle: 30,
      join: true,
    },
  ]);
  assert.equal(res.outputs.length, 1, 'joined clamp should union into one solid');
  const brep = res.outputs[0].brep;
  assert.ok(brep);
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `strict checkBrep failed: ${check.issues.join('; ')}`);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 100 * 60 * 6 + 1500, `expected united volume > plate volume, got ${vol}`);
});

test('frame-clamp refuses oversized boltHoleDiameter cleanly (#2833)', () => {
  assert.throws(
    () =>
      evalPart([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
        { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
        {
          id: 'clamp',
          kind: 'frame-clamp',
          target: 'plate',
          face: 'plate.top',
          center: [0, 0],
          style: 'u-strap',
          tubeDiameter: 20,
          bandWidth: 16,
          thickness: 3,
          earLength: 8,
          boltHoleDiameter: 7,
          join: false,
        },
      ]),
    /boltHoleDiameter/,
  );
});
