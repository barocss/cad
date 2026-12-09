import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePrestressedConcreteGirder } from '../dist/index.js';

test('AASHTO Type III prestressed bridge girder passes transfer & service stress checks', () => {
  // Approximate AASHTO Type III I-girder:
  // Ag = 361,000 mm^2, Ig = 5.22e10 mm^4, h = 1143 mm, yb = 515 mm
  // 28 x 12.7 mm strands (98.7 mm^2 each => Aps = 2764 mm^2), e = 360 mm
  const res = analyzePrestressedConcreteGirder({
    grossAreaMm2: 361000,
    grossInertiaMm4: 5.22e10,
    depthMm: 1143,
    centroidToBottomMm: 515,
    tendonEccentricityMm: 360,
    prestressSteelAreaMm2: 2764,
    jackingStressMpa: 1395, // 0.75 * 1860 MPa
    concreteStrengthTransferMpa: 40,
    concreteStrength28dMpa: 55,
    relativeHumidityPct: 70,
    selfWeightMomentKnM: 550,
    superimposedDeadMomentKnM: 350,
    liveLoadMomentKnM: 1200,
  });

  // Kern points: k_top = Ig/(Ag*yb) ≈ 280.8 mm, k_bot = Ig/(Ag*yt) ≈ 230.2 mm
  assert.ok(Math.abs(res.kernTopMm - 280.8) < 1.0);
  assert.ok(Math.abs(res.kernBottomMm - 230.2) < 1.0);

  // Typical pretensioned concrete total prestress loss is 15%–28%
  assert.ok(res.totalLossFraction > 0.14 && res.totalLossFraction < 0.30);
  assert.ok(res.elasticShorteningLossMpa > 60 && res.elasticShorteningLossMpa < 160);
  assert.ok(res.effectivePrestressForceKn > 2700 && res.effectivePrestressForceKn < 3400);

  // Transfer: bottom fiber under compression <= 0.6 * 40 = 24 MPa
  assert.ok(res.transferBottomStressMpa > 10 && res.transferBottomStressMpa <= res.allowableTransferCompMpa);
  // Service: top fiber compression <= 0.6 * 55 = 33 MPa, bottom fiber uncracked
  assert.ok(res.serviceTopStressMpa > 10 && res.serviceTopStressMpa <= res.allowableServiceCompMpa);
  assert.equal(res.passesAllChecks, true);

  // Cracking moment exceeds total applied service moment (2100 kN*m)
  assert.ok(res.crackingMomentMcrKnM > 2100);
});

test('excessive live load fails service tension check and exceeds cracking moment', () => {
  const res = analyzePrestressedConcreteGirder({
    grossAreaMm2: 361000,
    grossInertiaMm4: 5.22e10,
    depthMm: 1143,
    centroidToBottomMm: 515,
    tendonEccentricityMm: 360,
    prestressSteelAreaMm2: 2764,
    jackingStressMpa: 1395,
    concreteStrengthTransferMpa: 40,
    concreteStrength28dMpa: 55,
    selfWeightMomentKnM: 550,
    superimposedDeadMomentKnM: 350,
    liveLoadMomentKnM: 2500, // overloaded
  });

  assert.equal(res.passesServiceCheck, false);
  assert.equal(res.passesAllChecks, false);
  assert.ok(res.serviceBottomStressMpa < res.allowableServiceTensMpa);
});

test('lower ambient relative humidity increases concrete shrinkage prestress loss', () => {
  const base = {
    grossAreaMm2: 361000,
    grossInertiaMm4: 5.22e10,
    depthMm: 1143,
    centroidToBottomMm: 515,
    tendonEccentricityMm: 360,
    prestressSteelAreaMm2: 2764,
    jackingStressMpa: 1395,
    concreteStrengthTransferMpa: 40,
    concreteStrength28dMpa: 55,
    selfWeightMomentKnM: 550,
    liveLoadMomentKnM: 1200,
  };
  const arid = analyzePrestressedConcreteGirder({ ...base, relativeHumidityPct: 40 });
  const humid = analyzePrestressedConcreteGirder({ ...base, relativeHumidityPct: 80 });
  assert.ok(arid.shrinkageLossMpa > humid.shrinkageLossMpa + 35);
  assert.ok(arid.effectivePrestressForceKn < humid.effectivePrestressForceKn);
});
