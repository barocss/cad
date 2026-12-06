import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SKETCH_TOOL_GROUPS, TOOLS } from '../src/app/sketchControls.ts';

test('Categorized 2-column Sketch tool palette covers 100% of registered Sketch TOOLS with zero duplicates or omissions', () => {
  const grouped = SKETCH_TOOL_GROUPS.flatMap(g => g.tools);
  const expected = TOOLS.map(t => t.tool);

  assert.equal(new Set(grouped).size, grouped.length, 'Sketch tool groups must have zero duplicate tools');
  assert.equal(grouped.length, expected.length, 'Every Sketch tool in TOOLS must belong to a categorized group');
  for (const tool of expected) {
    assert.ok(grouped.includes(tool), `Sketch tool "${tool}" missing from SKETCH_TOOL_GROUPS`);
  }
});
