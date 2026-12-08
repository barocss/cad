import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCalloutPosition } from '../src/viewport/ErrorDiagnosticOverlay.tsx';

test('#1982 computeCalloutPosition respects top ribbon and right HUD safe insets', () => {
  // Unanchored error callout in 1440×900 Design workspace (150px ribbon -> safeTop 162, right HUD -> safeRight 1080)
  const unanchored = computeCalloutPosition(null, 1440, 900, {
    top: 162,
    left: 268,
    right: 1080,
    bottom: 840,
  });
  assert.ok(unanchored.top >= 162, `expected top >= 162 below Design ribbon, got ${unanchored.top}`);
  assert.ok(unanchored.left >= 268, `expected left >= 268 clear of Tree, got ${unanchored.left}`);
  assert.ok(unanchored.left + 310 <= 1080, `expected right <= 1080 clear of HUD, got ${unanchored.left + 310}`);

  // Anchored error near the top-right edge must also clamp cleanly below the ribbon and left of the HUD
  const topRight = computeCalloutPosition([1060, 40], 1440, 900, {
    top: 162,
    left: 268,
    right: 1080,
    bottom: 840,
  });
  assert.ok(topRight.top >= 162, `expected anchored top >= 162, got ${topRight.top}`);
  assert.ok(topRight.left + 310 <= 1080, `expected anchored right <= 1080, got ${topRight.left + 310}`);
});
