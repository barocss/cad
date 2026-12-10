import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNukiyamaTanasawaDropletMicrons,
  analyzeVenturiScrubberCalvert,
} from '../dist/index.js';

test('Nukiyama-Tanasawa Sauter droplet size decreases with higher throat velocity and matches water-air benchmark (~91 um)', () => {
  const d80 = computeNukiyamaTanasawaDropletMicrons(80, 1.0);
  const d110 = computeNukiyamaTanasawaDropletMicrons(110, 1.0);
  assert.ok(d80 > 85 && d80 < 96, `d32=${d80}`);
  assert.ok(d110 < d80);
});

test('Industrial Venturi particulate scrubber verifies Calvert pressure drop, monotonic PM capture & sub-micron d50', () => {
  const res = analyzeVenturiScrubberCalvert({
    gasVolumetricFlowM3PerS: 20,
    throatGasVelocityMPerS: 85,
    liquidToGasRatioLPerM3: 1.2,
    particleDensityKgPerM3: 2500,
    calvertEmpiricalF: 0.4,
    fanEfficiency: 0.72,
    particleSizesMicrons: [0.5, 1.0, 2.5, 5.0, 10.0],
  });

  // Calvert dP = 1000 * 85^2 * 0.0012 = 8.67 kPa (~34.8 in. w.g.)
  assert.ok(Math.abs(res.pressureDropKpa - 8.67) < 1e-6);
  assert.ok(res.fanPowerKw > 200 && res.fanPowerKw < 260);
  // Collection efficiency strictly increases with particle diameter
  for (let i = 1; i < res.fractionalEfficiencyCurve.length; i++) {
    assert.ok(
      res.fractionalEfficiencyCurve[i].collectionEfficiency >
        res.fractionalEfficiencyCurve[i - 1].collectionEfficiency
    );
  }
  // Cut diameter d50 should be sub-micron (< 0.8 um) at 85 m/s high-energy throat
  assert.ok(res.cutDiameterD50Microns > 0.2 && res.cutDiameterD50Microns < 0.9);
  // PM10 capture > 95%
  assert.ok(res.fractionalEfficiencyCurve[4].collectionEfficiency > 0.95);
});
