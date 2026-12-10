import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBridgeScourHec18 } from '../dist/index.js';

test('FHWA HEC-18 bridge pier scour verifies live-bed regime, skew angle amplification & contraction scour', () => {
  const aligned = analyzeBridgeScourHec18({
    pierWidthM: 1.5,
    pierLengthM: 9.0,
    pierNoseShape: 'round',
    flowAttackAngleDeg: 0,
    bedCondition: 'plane_bed',
    approachFlowDepthY1M: 4.5,
    approachVelocityV1MPerS: 2.8,
    bedMedianGrainSizeD50Mm: 2.0,
    upstreamChannelWidthW1M: 60,
    contractedBridgeWidthW2M: 45,
  });

  // Neill Vc ~ 6.19 * 4.5^(1/6) * 0.002^(1/3) = 1.00 m/s < 2.8 m/s -> live_bed
  assert.equal(aligned.transportRegime, 'live_bed');
  assert.equal(aligned.k1NoseFactor, 1.0);
  assert.equal(aligned.k2SkewFactor, 1.0);
  assert.ok(aligned.localPierScourDepthM > 2.2 && aligned.localPierScourDepthM < 3.6);
  assert.ok(aligned.contractionScourDepthM > 0.5 && aligned.contractionScourDepthM < 1.5);
  assert.ok(
    Math.abs(aligned.totalScourDepthM - (aligned.localPierScourDepthM + aligned.contractionScourDepthM)) < 1e-9
  );
  // Isbash riprap D50 for V=2.8 m/s, Kp=1.5 -> ~380 mm
  assert.ok(aligned.requiredRiprapD50Mm > 300 && aligned.requiredRiprapD50Mm < 500);

  // Skewed flow attack angle (20 deg) drastically increases K2 and local pier scour depth
  const skewed = analyzeBridgeScourHec18({
    pierWidthM: 1.5,
    pierLengthM: 9.0,
    pierNoseShape: 'round',
    flowAttackAngleDeg: 20,
    bedCondition: 'plane_bed',
    approachFlowDepthY1M: 4.5,
    approachVelocityV1MPerS: 2.8,
    bedMedianGrainSizeD50Mm: 2.0,
  });
  assert.ok(skewed.k2SkewFactor > 1.8);
  assert.ok(skewed.localPierScourDepthM > 1.8 * aligned.localPierScourDepthM);
});

test('Low-velocity coarse gravel river operates in clear-water scour regime', () => {
  const clearWater = analyzeBridgeScourHec18({
    pierWidthM: 1.2,
    pierLengthM: 6.0,
    pierNoseShape: 'sharp',
    approachFlowDepthY1M: 3.0,
    approachVelocityV1MPerS: 1.2,
    bedMedianGrainSizeD50Mm: 35,
  });
  assert.equal(clearWater.transportRegime, 'clear_water');
  assert.equal(clearWater.k1NoseFactor, 0.9);
  assert.equal(clearWater.contractionScourDepthM, 0);
});
