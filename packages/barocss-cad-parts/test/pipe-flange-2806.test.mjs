import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

function evalFlange(feature) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 'flange', kind: 'pipe-flange', ...feature }],
  });
}

test('pipe-flange slip-on builds exact analytical raised-face bolted flange (#2806)', () => {
  const res = evalFlange({
    style: 'slip-on',
    outerDiameter: 110,
    flangeThickness: 12,
    boreDiameter: 35,
    boltCircleDiameter: 80,
    boltCount: 6,
    boltHoleDiameter: 10,
    raisedFaceDiameter: 60,
    raisedFaceHeight: 2,
    hubDiameter: 54,
    hubHeight: 14,
  });
  const out = res.outputs[0];
  assert.ok(out?.brep);
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  // Exact analytical volume:
  // RF annulus: pi * (30^2 - 17.5^2) * 2
  // Main disc annulus - 6 bolt holes: pi * (55^2 - 17.5^2 - 6 * 5^2) * 12
  // Slip-on hub annulus: pi * (27^2 - 17.5^2) * 14
  const expected = Math.PI * (
    (30 * 30 - 17.5 * 17.5) * 2
    + (55 * 55 - 17.5 * 17.5 - 6 * 25) * 12
    + (27 * 27 - 17.5 * 17.5) * 14
  );
  const vol = brepMassProperties(out.brep, 1).volume;
  assert.ok(Math.abs(vol - expected) < 0.5, `expected slip-on volume ${expected.toFixed(1)}, got ${vol.toFixed(1)}`);
});

test('pipe-flange weld-neck builds tapered conical neck with exact volume (#2806)', () => {
  const res = evalFlange({
    style: 'weld-neck',
    outerDiameter: 120,
    flangeThickness: 14,
    boreDiameter: 38,
    boltCircleDiameter: 90,
    boltCount: 8,
    boltHoleDiameter: 10,
    raisedFaceDiameter: 64,
    raisedFaceHeight: 2,
    hubDiameter: 60,
    hubHeight: 24,
    neckDiameter: 46,
  });
  const out = res.outputs[0];
  assert.ok(out?.brep);
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const rB = 19, rHub = 30, rNeck = 23;
  const frustum = (Math.PI * 24 / 3) * (rHub * rHub + rHub * rNeck + rNeck * rNeck) - Math.PI * rB * rB * 24;
  const expected = Math.PI * (
    (32 * 32 - rB * rB) * 2
    + (60 * 60 - rB * rB - 8 * 25) * 14
  ) + frustum;
  const vol = brepMassProperties(out.brep, 1).volume;
  assert.ok(Math.abs(vol - expected) < 1.0, `expected weld-neck volume ${expected.toFixed(1)}, got ${vol.toFixed(1)}`);
});

test('pipe-flange blind builds solid blind cover flange with raised face (#2806)', () => {
  const res = evalFlange({
    style: 'blind',
    outerDiameter: 100,
    flangeThickness: 12,
    boltCircleDiameter: 75,
    boltCount: 4,
    boltHoleDiameter: 10,
    raisedFaceDiameter: 54,
    raisedFaceHeight: 2,
  });
  const out = res.outputs[0];
  assert.ok(out?.brep);
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const expected = Math.PI * ((50 * 50 - 4 * 25) * 12 + 27 * 27 * 2);
  const vol = brepMassProperties(out.brep, 1).volume;
  assert.ok(Math.abs(vol - expected) < 0.5, `expected blind volume ${expected.toFixed(1)}, got ${vol.toFixed(1)}`);
});

test('pipe-flange rejects bolt holes colliding with hub (#2806)', () => {
  assert.throws(
    () => evalFlange({
      style: 'slip-on',
      outerDiameter: 100,
      flangeThickness: 12,
      boreDiameter: 40,
      boltCircleDiameter: 68,
      boltCount: 6,
      boltHoleDiameter: 10,
      hubDiameter: 60,
      hubHeight: 12,
    }),
    /hubDiameter must clear/,
  );
});

test('pipe-flange supports flat slip-on plate (hubHeight: 0) with exact closed-form annular volume (#5859)', () => {
  const flatRes = evalFlange({
    style: 'slip-on',
    outerDiameter: 54,
    flangeThickness: 4,
    boreDiameter: 16,
    boltCircleDiameter: 42,
    boltCount: 6,
    boltHoleDiameter: 3.4,
    hubHeight: 0,
  });
  const out = flatRes.outputs[0];
  assert.ok(out?.brep);
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const expected = Math.PI * (27 * 27 - 8 * 8 - 6 * 1.7 * 1.7) * 4;
  const vol = brepMassProperties(out.brep, 1).volume;
  assert.ok(Math.abs(vol - expected) < 0.2, `expected flat flange vol ${expected.toFixed(2)}, got ${vol.toFixed(2)}`);

  const rfFlatRes = evalFlange({
    style: 'slip-on',
    outerDiameter: 54,
    flangeThickness: 4,
    boreDiameter: 16,
    boltCircleDiameter: 42,
    boltCount: 6,
    boltHoleDiameter: 3.4,
    raisedFaceDiameter: 32,
    raisedFaceHeight: 1.5,
    hubHeight: 0,
  });
  const rfOut = rfFlatRes.outputs[0];
  assert.ok(rfOut?.brep);
  assert.equal(checkBrep(rfOut.brep, { strict: true }).valid, true);
  const expectedRf = expected + Math.PI * (16 * 16 - 8 * 8) * 1.5;
  const rfVol = brepMassProperties(rfOut.brep, 1).volume;
  assert.ok(Math.abs(rfVol - expectedRf) < 0.2, `expected RF flat flange vol ${expectedRf.toFixed(2)}, got ${rfVol.toFixed(2)}`);

  // 0 < hubHeight < 2 still rejected
  assert.throws(
    () => evalFlange({
      style: 'slip-on',
      outerDiameter: 54,
      flangeThickness: 4,
      boreDiameter: 16,
      boltCircleDiameter: 42,
      boltCount: 6,
      boltHoleDiameter: 3.4,
      hubHeight: 1.0,
    }),
    /hubHeight must be 0 \(flat\) or at least 2 mm/,
  );
});
