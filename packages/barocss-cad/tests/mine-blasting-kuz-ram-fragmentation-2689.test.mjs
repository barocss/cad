import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateRosinRammlerPassing,
  analyzeMineBlastingKuzRam,
} from '../dist/index.js';

test('Rosin-Rammler distribution hits exact 0.50 passing at x = X50 and approaches 1.0 for coarse sizes', () => {
  assert.equal(evaluateRosinRammlerPassing(0, 250, 1.5), 0);
  assert.ok(Math.abs(evaluateRosinRammlerPassing(250, 250, 1.5) - 0.5) < 1e-12);
  assert.ok(evaluateRosinRammlerPassing(2000, 250, 1.5) > 0.999);
});

test('Open-pit 165 mm bench blast verifies Kuz-Ram fragmentation, powder factor, oversize & USBM PPV', () => {
  const anfo = analyzeMineBlastingKuzRam({
    rockFactorA: 7.0,
    burdenM: 4.5,
    spacingM: 5.5,
    benchHeightM: 12.0,
    subdrillM: 1.5,
    stemmingLengthM: 3.5,
    holeDiameterMm: 165,
    explosiveDensityGPerCm3: 0.85,
    explosiveRws: 100,
    oversizeThresholdMm: 800,
    finesThresholdMm: 50,
    vibrationDistanceM: 300,
    maxAllowablePpvMmPerS: 25,
  });

  // Charge length = 13.5 - 3.5 = 10.0 m; linear density = pi/4 * 0.165^2 * 850 = 18.176 kg/m -> 181.76 kg/hole
  assert.equal(anfo.chargeLengthM, 10.0);
  assert.ok(Math.abs(anfo.chargeMassPerHoleKg - 181.76) < 0.2);
  assert.equal(anfo.rockVolumePerHoleM3, 4.5 * 5.5 * 12);
  assert.ok(anfo.powderFactorKgPerM3 > 0.55 && anfo.powderFactorKgPerM3 < 0.68);
  assert.ok(anfo.meanFragmentSizeX50Mm > 180 && anfo.meanFragmentSizeX50Mm < 360);
  assert.ok(anfo.size80PassingX80Mm > anfo.meanFragmentSizeX50Mm);
  assert.ok(anfo.oversizePercent > 0 && anfo.oversizePercent < 25);
  assert.ok(anfo.finesPercent > 0 && anfo.finesPercent < 25);
  assert.equal(anfo.withinVibrationLimit, true);

  // Higher-density/RWS emulsion yields finer fragmentation (lower X50) and lower oversize than ANFO
  const emulsion = analyzeMineBlastingKuzRam({
    rockFactorA: 7.0,
    burdenM: 4.5,
    spacingM: 5.5,
    benchHeightM: 12.0,
    subdrillM: 1.5,
    stemmingLengthM: 3.5,
    holeDiameterMm: 165,
    explosiveDensityGPerCm3: 1.2,
    explosiveRws: 115,
    oversizeThresholdMm: 800,
    vibrationDistanceM: 300,
  });
  assert.ok(emulsion.powderFactorKgPerM3 > anfo.powderFactorKgPerM3);
  assert.ok(emulsion.meanFragmentSizeX50Mm < anfo.meanFragmentSizeX50Mm);
  assert.ok(emulsion.oversizePercent < anfo.oversizePercent);
});
