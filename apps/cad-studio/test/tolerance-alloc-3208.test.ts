import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateToleranceAllocationPanel,
  TOLERANCE_ALLOC_DEFAULTS,
  TOLERANCE_ALLOC_PRESETS,
} from '../src/ui/toleranceAllocationPanelModel';

test('Cost-Optimal Tolerance Allocation & Histogram (#3208): optimizes Cpk and renders SVG', () => {
  for (const preset of TOLERANCE_ALLOC_PRESETS) {
    const res = evaluateToleranceAllocationPanel({
      ...TOLERANCE_ALLOC_DEFAULTS,
      presetId: preset.id,
      samples: 1500,
    });
    assert.equal(res.valid, true, `preset ${preset.id} failed: ${res.error}`);
    assert.ok(res.allocation, 'allocation missing');
    assert.ok(res.baseline, 'baseline missing');
    assert.ok(res.optimized, 'optimized missing');
    assert.ok(
      res.allocation.achievedCpk >= TOLERANCE_ALLOC_DEFAULTS.targetCpk - 0.1,
      `expected achieved Cpk near target for ${preset.id}, got ${res.allocation.achievedCpk}`,
    );
    assert.equal(res.allocation.items.length, preset.items.length);
    assert.ok(res.histogramSvg.includes('<svg'), 'expected histogram SVG');
    assert.ok(res.histogramSvg.includes('PARETO'), 'expected Pareto section in SVG');
  }

  const baseView = evaluateToleranceAllocationPanel({
    ...TOLERANCE_ALLOC_DEFAULTS,
    view: 'baseline',
    samples: 1000,
  });
  assert.equal(baseView.valid, true);
  assert.ok(baseView.histogramSvg.includes('BASELINE STACK-UP'));
});
