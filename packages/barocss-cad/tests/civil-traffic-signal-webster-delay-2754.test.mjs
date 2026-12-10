import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyHcmSignalLos,
  analyzeTrafficSignalWebster,
} from '../dist/index.js';

describe('Wave 82-3: Webster (1958) & HCM Signalized Intersection Timing & Delay (#2754)', () => {
  it('computes exact Webster optimal cycle length C_0, proportional green splits, and HCM LOS', () => {
    assert.equal(classifyHcmSignalLos(8), 'A');
    assert.equal(classifyHcmSignalLos(28), 'C');
    assert.equal(classifyHcmSignalLos(90), 'F');

    const res = analyzeTrafficSignalWebster({
      phases: [
        { name: 'NB/SB Through', criticalVolumeVph: 630, saturationFlowVph: 1800, lostTimeS: 4 },
        { name: 'EB/WB Through', criticalVolumeVph: 540, saturationFlowVph: 1800, lostTimeS: 4 },
        { name: 'Protected Lefts', criticalVolumeVph: 270, saturationFlowVph: 1800, lostTimeS: 4 },
      ],
    });

    // Y = 0.35 + 0.30 + 0.15 = 0.80, L = 12 s => C_0 = (1.5*12 + 5) / (1 - 0.80) = 23 / 0.20 = 115 s
    assert.ok(Math.abs(res.totalCriticalFlowRatioY - 0.8) < 1e-9);
    assert.equal(res.totalLostTimeS, 12);
    assert.ok(res.websterOptimalCycleS !== null && Math.abs(res.websterOptimalCycleS - 115) < 1e-9);
    assert.ok(Math.abs(res.appliedCycleLengthS - 115) < 1e-9);
    assert.equal(res.isUndersaturated, true);

    // Proportional splits equalize degree of saturation X_i across all phases
    const x0 = res.phases[0].degreeOfSaturationX;
    assert.ok(Math.abs(res.phases[1].degreeOfSaturationX - x0) < 1e-9);
    assert.ok(Math.abs(res.phases[2].degreeOfSaturationX - x0) < 1e-9);
    assert.ok(res.intersectionAverageDelayS > 25 && res.intersectionAverageDelayS < 75);
  });

  it('detects oversaturated demand (Y > 0.95) resulting in LOS F and high overflow delay', () => {
    const oversat = analyzeTrafficSignalWebster({
      phases: [
        { name: 'Main Arterial', criticalVolumeVph: 990, saturationFlowVph: 1800, lostTimeS: 4 },
        { name: 'Cross Street', criticalVolumeVph: 810, saturationFlowVph: 1800, lostTimeS: 4 },
      ],
    });

    assert.equal(oversat.isUndersaturated, false);
    assert.equal(oversat.websterOptimalCycleS, null);
    assert.equal(oversat.intersectionLos, 'F');
    assert.ok(oversat.intersectionAverageDelayS > 80);

    assert.throws(() =>
      analyzeTrafficSignalWebster({
        phases: [{ name: 'Only One', criticalVolumeVph: 500 }],
      })
    );
  });
});
