import test from 'node:test';
import assert from 'node:assert/strict';
import { SHARED_HOLE_LAYOUT_EDIT } from '../src/app/sharedHoleLayout';
import { shouldClearSelectionAfterApply } from '../src/state/postApplySelection';

test('shouldClearSelectionAfterApply clears selection after solid modeling features', () => {
  for (const id of [
    'hole', SHARED_HOLE_LAYOUT_EDIT,
    'extrude', 'thin-extrude', 'revolve', 'sweep', 'loft', 'pipe',
    'fillet', 'face-fillet', 'full-round', 'chamfer',
    'shell', 'draft', 'transform-face', 'pivot-face',
    'offset-face', 'offset-face-edit', 'delete-face', 'replace-face', 'replace-face-edit',
    'mounting-boss', 'snap-fit', 'lip-groove', 'vent', 'attached-rib', 'rib', 'thicken',
    'mirror', 'linear-pattern', 'circular-pattern', 'fill-feature-pattern', 'curve-feature-pattern',
  ]) {
    assert.equal(shouldClearSelectionAfterApply(id), true, `expected ${id} to clear selection after Apply`);
  }
});

test('shouldClearSelectionAfterApply preserves selection for body positioning commands', () => {
  for (const id of ['align', 'distribute', 'center-between-faces', 'snap-move', 'move', 'rotate', 'scale', 'place-on-face']) {
    assert.equal(shouldClearSelectionAfterApply(id), false, `expected ${id} to preserve body selection after Apply`);
  }
});
