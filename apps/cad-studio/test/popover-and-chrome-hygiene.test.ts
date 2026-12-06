import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sliderBoundsForParameter } from '../src/app/quickstartTemplates.ts';
import { shouldDismissPopover } from '../src/app/popoverBus.ts';

test('sliderBoundsForParameter aligns step and min cleanly for decimal values like bolt_radius=3.3 and HOLE_DIA=6.2', () => {
  for (const [name, value] of [['bolt_radius', 3.3], ['HOLE_DIA', 6.2], ['wall_thick', 2.4]] as const) {
    const b = sliderBoundsForParameter(name, value);
    assert.equal(b.step, 0.1, `${name}=${value} should use 0.1 step so range input never drifts`);
    assert.ok(value >= b.min && value <= b.max, `${name}=${value} must stay inside [${b.min}, ${b.max}]`);
    const stepsFromMin = (value - b.min) / b.step;
    assert.ok(
      Math.abs(stepsFromMin - Math.round(stepsFromMin)) < 1e-6,
      `${name}=${value} must land on exact step grid from min=${b.min} (got ${stepsFromMin})`,
    );
  }
});

test('Single-popover exclusivity dismisses every sibling popover except the active owner', () => {
  assert.equal(shouldDismissPopover('display', 'display'), false);
  assert.equal(shouldDismissPopover('variants', 'display'), true);
  assert.equal(shouldDismissPopover('checks', 'variants'), true);
  assert.equal(shouldDismissPopover('templates', 'export'), true);
  assert.equal(shouldDismissPopover('export', null), true);
});
