import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties,
  checkBrep,
  checkOutput,
  evaluateCadPart,
  exportStep,
  hasPartOperation,
  massPropertiesOf,
  outputOf,
} from '@barocss/cad';
import {
  buildHexStandoff,
  registerCadPartsOperations,
  spurGearDimensions,
  unregisterCadPartsOperations,
} from '../src/index.ts';

test('buildHexStandoff builds strict watertight female-female and male-female standoffs with exact volumes (#2821 Stage 2)', () => {
  const ff = buildHexStandoff({
    id: 'm3_ff',
    style: 'female-female',
    acrossFlats: 5.5,
    bodyHeight: 10,
    boreDiameter: 2.5,
  });
  const checkFf = checkBrep(ff.brep, { strict: true });
  assert.equal(checkFf.valid, true, checkFf.issues.join('; '));
  const hexArea = (Math.sqrt(3) / 2) * 5.5 * 5.5;
  const boreArea = Math.PI * (2.5 / 2) ** 2;
  const expectedFfVol = (hexArea - boreArea) * 10;
  const actualFfVol = brepMassProperties(ff.brep, 1).volume;
  assert.ok(Math.abs(actualFfVol - expectedFfVol) / expectedFfVol < 1e-4, `ff vol ${actualFfVol} vs ${expectedFfVol}`);

  const mf = buildHexStandoff({
    id: 'm4_mf',
    style: 'male-female',
    acrossFlats: 7,
    bodyHeight: 12,
    boreDiameter: 3.3,
    boreDepth: 7,
    studDiameter: 4,
    studLength: 6,
  });
  const checkMf = checkBrep(mf.brep, { strict: true });
  assert.equal(checkMf.valid, true, checkMf.issues.join('; '));
  assert.equal(mf.totalHeight, 18);
  const expectedMfVol =
    ((Math.sqrt(3) / 2) * 7 * 7) * 12 +
    Math.PI * 2 * 2 * 6 -
    Math.PI * (3.3 / 2) ** 2 * 7;
  const actualMfVol = brepMassProperties(mf.brep, 1).volume;
  assert.ok(Math.abs(actualMfVol - expectedMfVol) / expectedMfVol < 1e-4, `mf vol ${actualMfVol} vs ${expectedMfVol}`);
});

test('registerCadPartsOperations evaluates hex-standoff via evaluateCadPart, exports STEP, and disposes cleanly', () => {
  unregisterCadPartsOperations();
  const dispose = registerCadPartsOperations();
  try {
    assert.equal(hasPartOperation('hex-standoff'), true);
    const evaluated = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: { H: 14 },
      features: [
        {
          id: 'st1',
          kind: 'hex-standoff',
          style: 'male-female',
          acrossFlats: 6,
          bodyHeight: { parameter: 'H' },
          boreDiameter: 2.5,
          boreDepth: 8,
          studDiameter: 3,
          studLength: 6,
        },
      ],
    });
    const out = outputOf(evaluated, 'st1');
    assert.ok(out);
    assert.equal(checkOutput(out).valid, true);
    assert.ok(massPropertiesOf(out, 1).volume > 300);
    const step = exportStep(out.brep, { name: 'hex_standoff' });
    assert.match(step, /ISO-10303-21;/);
  } finally {
    dispose();
  }
  assert.equal(hasPartOperation('hex-standoff'), false);
});

test('curated domain re-exports work cleanly from @barocss/cad-parts', () => {
  const dims = spurGearDimensions({ module: 2, teeth: 20, faceWidth: 10 });
  assert.equal(dims.referenceDiameter, 40);
});
