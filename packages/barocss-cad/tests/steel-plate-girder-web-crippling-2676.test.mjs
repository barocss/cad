import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSteelWebCripplingAisc } from '../dist/index.js';

test('AISC 360-22 W610x101 interior vs end bearing halves crippling coefficient and triggers stiffener sizing', () => {
  const base = {
    sectionDepthMm: 603,
    webThicknessMm: 10.5,
    flangeThicknessMm: 14.9,
    filletDistanceKMm: 30,
    bearingLengthLbMm: 150,
    factoredLoadKn: 900,
    webYieldStrengthMpa: 345,
  };

  const interior = analyzeSteelWebCripplingAisc({
    ...base,
    distanceFromMemberEndMm: 1000, // > d -> interior yielding & crippling
  });
  const endBearing = analyzeSteelWebCripplingAisc({
    ...base,
    distanceFromMemberEndMm: 100, // < d/2 -> end yielding & crippling
  });

  // Interior web yielding: 345 * 10.5 * (5*30 + 150) / 1000 = 1086.75 kN
  assert.ok(Math.abs(interior.phiRnWebYieldingKn - 1086.75) < 1e-6);
  // End web yielding: 345 * 10.5 * (2.5*30 + 150) / 1000 = 815.0625 kN
  assert.ok(Math.abs(endBearing.phiRnWebYieldingKn - 815.0625) < 1e-6);
  assert.equal(interior.stiffenerRequired, false);
  assert.equal(endBearing.stiffenerRequired, true);
  assert.ok(endBearing.phiRnWebCripplingKn < interior.phiRnWebCripplingKn);
  assert.ok(endBearing.requiredStiffenerBearingAreaMm2 > 0);
  assert.ok(endBearing.requiredStiffenerAxialAreaMm2 > 0);
});

test('Opposed flange compression activates AISC §J10.5 web compression buckling on slender plate girders', () => {
  const slenderGirder = analyzeSteelWebCripplingAisc({
    sectionDepthMm: 1200,
    webThicknessMm: 10,
    flangeThicknessMm: 22,
    filletDistanceKMm: 32,
    bearingLengthLbMm: 200,
    distanceFromMemberEndMm: 2000,
    factoredLoadKn: 700,
    webYieldStrengthMpa: 345,
    opposedFlangeForces: true,
  });

  assert.ok(slenderGirder.phiRnWebBucklingKn !== null);
  assert.equal(slenderGirder.governingLimitState, 'web_compression_buckling');
  assert.equal(slenderGirder.stiffenerRequired, true);
  assert.ok(slenderGirder.utilizationRatio > 1.0);
});
