import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SketchHistory } from '../src/sketch/history';
import type { SketchShape } from '../src/sketch/types';

describe('SketchHistory structural equality & canRedo hardening', () => {
  it('preserves undo/redo across structurally equal cloned shapes and reports canUndo/canRedo accurately', () => {
    const history = new SketchHistory();
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, false);

    const before: SketchShape = { kind: 'rectangle', a: [0, 0], b: [20, 10], ids: ['e0', 'e1', 'e2', 'e3'] };
    const after: SketchShape = { kind: 'rectangle', a: [0, 0], b: [40, 20], ids: ['e0', 'e1', 'e2', 'e3'] };

    // Structurally identical no-op push is ignored.
    history.push(before, structuredClone(before));
    assert.equal(history.canUndo, false);

    // Real edit pushes step.
    history.push(before, after);
    assert.equal(history.canUndo, true);
    assert.equal(history.canRedo, false);

    // Undo with a deep-cloned (new object identity, equal structure) current shape succeeds without clearing!
    const undone = history.undo(structuredClone(after));
    assert.deepEqual(undone, before);
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, true);

    // Redo with a deep-cloned current shape restores `after`.
    const redone = history.redo(structuredClone(before));
    assert.deepEqual(redone, after);
    assert.equal(history.canUndo, true);
    assert.equal(history.canRedo, false);

    // Divergent current shape clears stale history safely without corrupting state.
    const unrelated: SketchShape = { kind: 'circle', center: [5, 5], radius: 12 };
    assert.equal(history.undo(unrelated), null);
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, false);
  });
});
