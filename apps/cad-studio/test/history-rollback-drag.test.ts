import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { rollbackMarkerFromPointerX, type HistoryChipSpan } from '../src/ui/historyRollbackDrag';

test('#2155 rollbackMarkerFromPointerX maps horizontal drag across visible chips', () => {
  const chips: HistoryChipSpan[] = [
    { nodeIndex: 1, left: 100, right: 130 }, // Extrude (mid = 115)
    { nodeIndex: 2, left: 134, right: 164 }, // Hole (mid = 149)
    { nodeIndex: 3, left: 168, right: 198 }, // Fillet (mid = 183)
  ];
  const totalNodes = 4;

  // Dragging past the rightmost chip midpoint restores the end (null)
  assert.equal(rollbackMarkerFromPointerX(chips, 190, totalNodes), null);
  assert.equal(rollbackMarkerFromPointerX(chips, 183, totalNodes), null);

  // Dragging between Hole and Fillet rolls back after Hole (nodeIndex 2 -> marker 3)
  assert.equal(rollbackMarkerFromPointerX(chips, 166, totalNodes), 3);
  assert.equal(rollbackMarkerFromPointerX(chips, 150, totalNodes), 3);

  // Dragging left of Hole midpoint rolls back after Extrude (nodeIndex 1 -> marker 2)
  assert.equal(rollbackMarkerFromPointerX(chips, 132, totalNodes), 2);
  assert.equal(rollbackMarkerFromPointerX(chips, 115, totalNodes), 2);

  // Dragging far left still keeps the first feature instead of emptying the part
  assert.equal(rollbackMarkerFromPointerX(chips, 40, totalNodes), 2);
});

test('#2155 FeatureHistoryBar wires pointer-drag and inline marker placement with ew-resize grab area', () => {
  const src = readFileSync(resolve(import.meta.dirname, '../src/ui/FeatureHistoryBar.tsx'), 'utf8');
  const css = readFileSync(resolve(import.meta.dirname, '../src/styles.css'), 'utf8');
  assert.match(src, /rollbackMarkerFromPointerX/);
  assert.match(src, /onPointerDown=\{handleMarkerPointerDown\}/);
  assert.match(src, /onPointerMove=\{handleMarkerPointerMove\}/);
  assert.match(src, /inlineMarkerRendered = true/);
  assert.match(css, /\.marker\s*\{[^}]*cursor:\s*ew-resize/);
});
