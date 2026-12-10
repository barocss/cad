import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMasonryArchHeyman } from '../dist/index.js';

test('Segmental stone masonry arch bridge satisfies Heyman Safe Theorem, middle-third kern & thrust bounds [H_min, H_max]', () => {
  const bridge = analyzeMasonryArchHeyman({
    clearSpanLM: 12.0,
    archRiseM: 3.0,
    ringThicknessM: 0.75,
    archWidthM: 1.0,
    masonryUnitWeightKnPerM3: 22,
    spandrelFillUnitWeightKnPerM3: 19,
    fillDepthAtCrownM: 0.6,
    quarterSpanLiveLoadKn: 0,
  });

  // Symmetric dead load -> equal vertical abutment reactions
  assert.ok(
    Math.abs(bridge.leftAbutmentVerticalReactionKn - bridge.rightAbutmentVerticalReactionKn) < 1e-6
  );
  assert.equal(bridge.staticallyStable, true);
  assert.ok(bridge.minHorizontalThrustKn < bridge.optimalHorizontalThrustKn);
  assert.ok(bridge.optimalHorizontalThrustKn < bridge.maxHorizontalThrustKn);
  assert.ok(bridge.heymanGeometricSafetyFactor >= 3.0);
  assert.equal(bridge.withinMiddleThirdKern, true);
  assert.ok(bridge.meanAbutmentCompressiveStressMpa < 2.0);
});

test('Asymmetric quarter-span live axle load reduces Heyman Geometric Safety Factor and increases left abutment reaction', () => {
  const deadOnly = analyzeMasonryArchHeyman({
    clearSpanLM: 10.0,
    archRiseM: 2.5,
    ringThicknessM: 0.6,
    fillDepthAtCrownM: 0.5,
    quarterSpanLiveLoadKn: 0,
  });
  const withLive = analyzeMasonryArchHeyman({
    clearSpanLM: 10.0,
    archRiseM: 2.5,
    ringThicknessM: 0.6,
    fillDepthAtCrownM: 0.5,
    quarterSpanLiveLoadKn: 140,
  });

  assert.ok(withLive.leftAbutmentVerticalReactionKn > withLive.rightAbutmentVerticalReactionKn);
  assert.ok(withLive.heymanGeometricSafetyFactor < deadOnly.heymanGeometricSafetyFactor);
  assert.ok(withLive.minCollapseThicknessM > deadOnly.minCollapseThicknessM);
});
