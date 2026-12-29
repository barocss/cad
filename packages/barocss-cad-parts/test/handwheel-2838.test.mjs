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

test('handwheel builds 3-spoke DIN 950 wheel with keyed bore, crank handle & strict B-Rep (#2838)', () => {
  const res = evalPart([
    {
      kind: 'handwheel',
      outerDiameter: 100,
      rimDiameter: 14,
      spokeCount: 3,
      spokeWidth: 10,
      spokeThickness: 8,
      hubDiameter: 28,
      hubHeight: 24,
      boreDiameter: 12,
      keywayWidth: 4,
      keywayDepth: 1.8,
      handleHeight: 36,
      handleDiameter: 14,
    },
  ]);
  assert.equal(res.outputs.length, 1);
  const brep = res.outputs[0].brep;
  assert.ok(brep);
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `strict checkBrep failed: ${check.issues.join('; ')}`);
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.indices.length > 0, 'expected non-empty tessellated mesh');
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 50000 && vol < 150000, `unexpected handwheel volume: ${vol}`);
});

test('handwheel builds 5-spoke plain wheel without crank handle and plain bore cleanly (#2838)', () => {
  const res = evalPart([
    {
      kind: 'handwheel',
      outerDiameter: 120,
      rimDiameter: 16,
      spokeCount: 5,
      spokeWidth: 9,
      spokeThickness: 8,
      hubDiameter: 30,
      hubHeight: 22,
      boreDiameter: 14,
      handleHeight: 0,
    },
  ]);
  const brep = res.outputs[0].brep;
  assert.ok(brep);
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `5-spoke strict checkBrep failed: ${check.issues.join('; ')}`);
});

test('handwheel refuses oversized bore or out-of-range spokeCount cleanly (#2838)', () => {
  assert.throws(
    () => evalPart([{ kind: 'handwheel', outerDiameter: 100, spokeCount: 9 }]),
    /spokeCount/,
  );
  assert.throws(
    () => evalPart([{ kind: 'handwheel', outerDiameter: 100, hubDiameter: 24, boreDiameter: 22 }]),
    /boreDiameter/,
  );
  // #5948: omitted spokeThickness auto-scales to fit smaller rimDiameter (10 mm and 6 mm min), while explicit oversized spokeThickness still refuses
  for (const spec of [
    { kind: 'handwheel', outerDiameter: 80, rimDiameter: 10, spokeCount: 4, boreDiameter: 8, handleHeight: 24 },
    { kind: 'handwheel', outerDiameter: 60, rimDiameter: 6, hubHeight: 8, spokeCount: 3, boreDiameter: 6, handleHeight: 0 },
  ]) {
    const out = evalPart([spec]);
    assert.equal(checkBrep(out.outputs[0].brep, { strict: true }).valid, true);
  }
  assert.throws(
    () => evalPart([{ kind: 'handwheel', outerDiameter: 80, rimDiameter: 10, spokeThickness: 9 }]),
    /spokeThickness/,
  );
});
