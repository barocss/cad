import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties, tessellateBrep } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

function evalPart(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: features.map((f, i) => ({ id: `f${i + 1}`, ...f })),
  });
}

test('shaft-collar builds single-split clamping collar with radial slit, tangential bolt & counterbore (#2850)', () => {
  const res = evalPart([
    {
      kind: 'shaft-collar',
      style: 'split-clamp',
      boreDiameter: 20,
      outerDiameter: 40,
      width: 14,
      chamfer: 1.0,
      screwDiameter: 4.5,
      slitWidth: 2.0,
    },
  ]);
  const brep = res.outputs[0].brep;
  assert.ok(brep);
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `split-clamp checkBrep failed: ${check.issues.join('; ')}`);
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.indices.length > 0, 'expected non-empty tessellated mesh');
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 8000 && vol < 15000, `unexpected split-clamp volume: ${vol}`);
});

test('shaft-collar builds DIN 705 dual set-screw collar cleanly (#2850)', () => {
  const res = evalPart([
    {
      kind: 'shaft-collar',
      style: 'set-screw',
      boreDiameter: 16,
      outerDiameter: 32,
      width: 12,
      chamfer: 0.8,
      screwDiameter: 5,
      screwCount: 2,
    },
  ]);
  const brep = res.outputs[0].brep;
  assert.ok(brep);
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `set-screw checkBrep failed: ${check.issues.join('; ')}`);
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.indices.length > 0, 'expected non-empty tessellated mesh');
});

test('shaft-collar refuses thin wall or oversized screwDiameter cleanly (#2850)', () => {
  assert.throws(
    () => evalPart([{ kind: 'shaft-collar', style: 'set-screw', boreDiameter: 20, outerDiameter: 23, width: 10, screwDiameter: 4 }]),
    /wall thickness/,
  );
  assert.throws(
    () => evalPart([{ kind: 'shaft-collar', style: 'split-clamp', boreDiameter: 20, outerDiameter: 40, width: 8, screwDiameter: 7 }]),
    /screwDiameter/,
  );
});
