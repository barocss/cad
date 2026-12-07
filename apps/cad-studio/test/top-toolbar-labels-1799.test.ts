import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeVariableWidthFit } from '../src/ui/toolsTrayFit.ts';

test('#1799 computeVariableWidthFit fits variable-width labeled actions (AI, Templates, Export) accurately at desktop and narrow widths', () => {
  // 13 toolbar items where AI (48px), Templates (88px), Export (72px) are wider than icon buttons (34px)
  const widths = [48, 43, 34, 43, 88, 34, 34, 34, 43, 34, 34, 72, 34];

  // Wide desktop (1440px): ~700px available -> all 13 items fit cleanly
  assert.equal(computeVariableWidthFit(widths, 700, 5, 34), 13);

  // Medium desktop (1024px): ~340px available -> reserves 34px More trigger + gap and folds trailing items
  const fit1024 = computeVariableWidthFit(widths, 340, 5, 34);
  assert.ok(fit1024 > 0 && fit1024 < 13, `Expected partial fold at 340px, got ${fit1024}`);
  const inlineUsed = widths.slice(0, fit1024).reduce((s, w, i) => s + w + (i > 0 ? 5 : 0), 0);
  assert.ok(inlineUsed + 5 + 34 <= 340.5, 'Inline items + More trigger must never overflow available width');

  // Very narrow (120px) -> folds aggressively without negative count
  const fitNarrow = computeVariableWidthFit(widths, 120, 5, 34);
  assert.equal(fitNarrow, 1);

  // Empty toolbar
  assert.equal(computeVariableWidthFit([], 500, 5, 34), 0);
});
