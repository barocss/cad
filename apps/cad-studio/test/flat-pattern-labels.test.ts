import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutFlatPatternLabels } from '../src/ui/flatPatternLabels';

test('#2164 layoutFlatPatternLabels separates overlapping bend and form SVG labels while preserving clear ones', () => {
  const placed = layoutFlatPatternLabels([
    { id: 'bend-0', x: 30, y: 20, text: 'DOWN 90° R1.5', fontSize: 1.6 },
    { id: 'form-0', x: 31, y: 20.4, text: 'FORM UP · ROUNDED 26.5×15.5', fontSize: 1.5 },
    { id: 'bend-1', x: 30, y: 55, text: 'UP 90° R1.5', fontSize: 1.6 },
  ]);

  const b0 = placed.get('bend-0')!;
  const f0 = placed.get('form-0')!;
  const b1 = placed.get('bend-1')!;
  assert.equal(b0.y, 20);
  assert.ok(Math.abs(f0.y - b0.y) >= 2.0, `expected colliding form label to nudge away from bend label, got dy=${Math.abs(f0.y - b0.y)}`);
  assert.equal(b1.y, 55, 'non-colliding label must stay at its exact anchor Y');
});
