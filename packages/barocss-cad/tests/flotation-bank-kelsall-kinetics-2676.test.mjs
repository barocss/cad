import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeKelsallBankRecovery,
  analyzeFlotationBankKelsall,
} from '../dist/index.js';

test('Kelsall CSTR bank recovery converges toward plug-flow limit as cell count N increases at fixed total residence time', () => {
  const totalTime = 20;
  const r1 = computeKelsallBankRecovery(1, totalTime, 0.75, 0.4, 0.05);
  const r6 = computeKelsallBankRecovery(6, totalTime / 6, 0.75, 0.4, 0.05);
  const r200 = computeKelsallBankRecovery(200, totalTime / 200, 0.75, 0.4, 0.05);
  const rPfr = 0.75 * (1 - Math.exp(-0.4 * totalTime)) + 0.25 * (1 - Math.exp(-0.05 * totalTime));

  assert.ok(r1 < r6 && r6 < r200 && r200 < rPfr);
  assert.ok(Math.abs(r200 - rPfr) < 0.002);
});

test('6-cell chalcopyrite rougher flotation bank satisfies strict metal & solids mass balance and grade-recovery tradeoff', () => {
  const res = analyzeFlotationBankKelsall({
    feedVolumetricRateM3PerHr: 600,
    feedSolidsTph: 250,
    feedGradePercent: 0.85,
    pureMineralGradePercent: 34.6,
    cellEffectiveVolumeM3: 30,
    numberOfCells: 6,
    fastFloatingFraction: 0.82,
    fastRateConstantPerMin: 0.45,
    slowRateConstantPerMin: 0.06,
    gangueRateConstantPerMin: 0.004,
  });

  // tau = 30 / 10 = 3.0 min/cell -> 18 min total
  assert.equal(res.cellResidenceTimeMin, 3.0);
  assert.equal(res.totalResidenceTimeMin, 18.0);
  assert.equal(res.cellProfile.length, 6);

  // Strict overall solids & valuable metal conservation: F = C + T, F*gF = C*gC + T*gT
  assert.ok(Math.abs(res.concentrateTph + res.tailingsTph - 250) < 1e-9);
  const metalFeed = 250 * 0.85;
  const metalOut = res.concentrateTph * res.concentrateGradePercent + res.tailingsTph * res.tailingsGradePercent;
  assert.ok(Math.abs(metalFeed - metalOut) < 1e-6);

  // Typical rougher bank: high recovery (~85-93%), declining cumulative concentrate grade down the bank
  assert.ok(res.valuableRecovery > 0.82 && res.valuableRecovery < 0.96);
  assert.ok(res.enrichmentRatio > 5);
  assert.ok(res.cellProfile[0].cumulativeConcentrateGradePercent > res.cellProfile[5].cumulativeConcentrateGradePercent);
  assert.ok(res.cstrBypassPenalty > 0);
});
