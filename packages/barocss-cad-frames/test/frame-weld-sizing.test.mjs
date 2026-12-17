import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeTimoshenkoCantileverDeflection,
  evaluateMemberUtilization,
  sizeFilletWeldThroat,
} from '../src/frame-weld-sizing.ts';

test('evaluateMemberUtilization computes combined utilization and clamped color factor', () => {
  const res = evaluateMemberUtilization(
    {
      axialN: 25000,
      shearYN: 8000,
      shearZN: 0,
      torqueNMM: 200000,
      momentYNMM: 1200000,
      momentZNMM: 0,
    },
    {
      areaMM2: 1200,
      wYMM3: 24000,
      wZMM3: 24000,
      wTMM3: 40000,
      shearAreaMM2: 600,
    },
    250,
  );
  assert.ok(res.normalStressMPa > 0);
  assert.ok(res.shearStressMPa > 0);
  assert.ok(res.vonMisesMPa >= res.normalStressMPa);
  assert.ok(res.combinedUtilization > 0 && res.combinedUtilization < 1);
  assert.equal(res.colorFactor, res.combinedUtilization);
  assert.equal(res.pass, true);
});

test('computeTimoshenkoCantileverDeflection includes transverse shear contribution', () => {
  const res = computeTimoshenkoCantileverDeflection(10000, 300, 210000, 2000000, 81000, 800);
  assert.ok(res.bendingDeflectionMM > 0);
  assert.ok(res.shearDeflectionMM > 0);
  assert.ok(Math.abs(res.totalDeflectionMM - (res.bendingDeflectionMM + res.shearDeflectionMM)) < 1e-12);
  assert.ok(res.shearFraction > 0 && res.shearFraction < 1);
});

test('sizeFilletWeldThroat supports AISC-360-22, EC3, and AWS-D1.1 standards', () => {
  const aisc = sizeFilletWeldThroat({
    standard: 'AISC-360-22',
    weldForceN: 60000,
    weldLengthMM: 100,
  });
  const ec3 = sizeFilletWeldThroat({
    standard: 'EC3',
    weldForceN: 60000,
    weldLengthMM: 100,
  });
  const aws = sizeFilletWeldThroat({
    standard: 'AWS-D1.1',
    weldForceN: 60000,
    weldLengthMM: 100,
  });

  assert.ok(aisc.requiredThroatMM > 0);
  assert.ok(Math.abs(aisc.requiredLegMM - aisc.requiredThroatMM * Math.SQRT2) < 1e-9);
  assert.ok(ec3.requiredThroatMM > 0);
  assert.ok(aws.requiredThroatMM > aisc.requiredThroatMM);
});

test('frame weld sizing rejects invalid inputs', () => {
  assert.throws(
    () =>
      sizeFilletWeldThroat({
        standard: 'INVALID',
        weldForceN: 1000,
        weldLengthMM: 50,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      sizeFilletWeldThroat({
        standard: 'EC3',
        weldForceN: -10,
        weldLengthMM: 50,
      }),
    RangeError,
  );
  assert.throws(
    () => computeTimoshenkoCantileverDeflection(1000, 0, 210000, 100000, 81000, 500),
    RangeError,
  );
});
