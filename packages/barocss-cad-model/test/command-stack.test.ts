import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCommand,
  beginTransaction,
  canRedo,
  canUndo,
  clearHistory,
  CommandStack,
  CommandStackError,
  commitTransaction,
  createCommandStack,
  currentDoc,
  deserializeCommandStack,
  inTransaction,
  jumpHistory,
  pruneHistory,
  pushSnapshot,
  redo,
  redoLabel,
  redoLabels,
  rollbackTransaction,
  runTransaction,
  serializeCommandStack,
  stackDepth,
  undo,
  undoLabel,
  undoLabels,
  type DocumentCommand,
} from '../src/history/commandStack';
import { rectanglePart, starterDoc, withNode } from '../src/doc/graph';
import { emptyDoc, type StudioDoc } from '../src/doc/types';

function makeClock(start = 1_700_000_000_000) {
  let t = start;
  return () => (t += 10);
}

const addHoleCmd = (cx: number, cy: number, radius: number, label = `Add hole Ø${radius * 2}`): DocumentCommand<StudioDoc> => ({
  label,
  apply: doc => withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [cx, cy], radius }),
  meta: { kind: 'hole', radius },
});

const setParamCmd = (name: string, value: number): DocumentCommand<StudioDoc> => ({
  label: `Set ${name} = ${value}`,
  apply: doc => ({ ...doc, parameters: { ...doc.parameters, [name]: value } }),
});

test('CommandStack functional API: apply, undo, redo, labels, immutability, and redo-branch truncation', () => {
  const clock = makeClock();
  const base = rectanglePart(80, 40, 10);
  const s0 = createCommandStack(base, { now: clock });

  assert.equal(currentDoc(s0), base);
  assert.equal(canUndo(s0), false);
  assert.equal(canRedo(s0), false);
  assert.equal(undoLabel(s0), undefined);
  assert.equal(redoLabel(s0), undefined);

  const s1 = applyCommand(s0, addHoleCmd(20, 20, 4, 'Add left hole'));
  const s2 = applyCommand(s1, addHoleCmd(60, 20, 5, 'Add right hole'));

  // Previous states remain completely immutable.
  assert.equal(s0.present.nodes.length, 2);
  assert.equal(s1.present.nodes.length, 3);
  assert.equal(s2.present.nodes.length, 4);
  assert.deepEqual(stackDepth(s2), { undo: 2, redo: 0 });
  assert.equal(undoLabel(s2), 'Add right hole');
  assert.deepEqual(undoLabels(s2), ['Add right hole', 'Add left hole']);
  assert.deepEqual(redoLabels(s2), []);

  // Undo twice back to base.
  const u1 = undo(s2);
  assert.equal(u1.present.nodes.length, 3);
  assert.equal(undoLabel(u1), 'Add left hole');
  assert.equal(redoLabel(u1), 'Add right hole');
  assert.deepEqual(stackDepth(u1), { undo: 1, redo: 1 });

  const u2 = undo(u1);
  assert.equal(u2.present, base);
  assert.equal(canUndo(u2), false);
  assert.equal(canRedo(u2), true);
  assert.deepEqual(redoLabels(u2), ['Add left hole', 'Add right hole']);

  // Redo once, then apply a new command: future branch is truncated.
  const r1 = redo(u2);
  assert.equal(r1.present.nodes.length, 3);
  assert.equal(redoLabel(r1), 'Add right hole');

  const branched = applyCommand(r1, setParamCmd('wall', 3));
  assert.equal(branched.present.parameters.wall, 3);
  assert.equal(canRedo(branched), false);
  assert.deepEqual(redoLabels(branched), []);
  assert.deepEqual(undoLabels(branched), ['Set wall = 3', 'Add left hole']);
});

test('CommandStack skips no-op transitions and preserves redo stack on no-op', () => {
  const s0 = createCommandStack(starterDoc(), {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const s1 = applyCommand(s0, setParamCmd('a', 10));
  const u1 = undo(s1);
  assert.equal(canRedo(u1), true);

  // Returning identical reference or structurally equal clone is a no-op.
  const noopRef = applyCommand(u1, doc => doc, 'No-op ref');
  assert.equal(noopRef, u1);
  const noopClone = pushSnapshot(u1, structuredClone(u1.present), 'No-op clone');
  assert.equal(noopClone, u1);
  assert.equal(canRedo(noopClone), true);
});

test('Transaction batching: multi-step edits collapse into one undoable entry; nested commit and rollback work cleanly', () => {
  const clock = makeClock();
  const base = rectanglePart(100, 50, 12);
  let state = createCommandStack(base, { now: clock });

  // Outer transaction with a nested inner transaction.
  state = beginTransaction(state, 'Add mounting pattern', { source: 'mcp' });
  assert.equal(inTransaction(state), true);
  assert.equal(canUndo(state), false);

  state = applyCommand(state, addHoleCmd(15, 25, 3, 'Hole 1'));
  state = beginTransaction(state, 'Inner holes');
  state = applyCommand(state, addHoleCmd(50, 25, 3, 'Hole 2'));
  state = applyCommand(state, addHoleCmd(85, 25, 3, 'Hole 3'));
  state = commitTransaction(state); // Inner commit folds into outer.
  assert.equal(inTransaction(state), true);
  assert.equal(state.past.length, 0);

  // Undo/redo refused while transaction is open.
  assert.throws(() => undo(state), (err: unknown) => err instanceof CommandStackError && err.code === 'TRANSACTION_OPEN');
  assert.throws(() => redo(state), (err: unknown) => err instanceof CommandStackError && err.code === 'TRANSACTION_OPEN');

  state = commitTransaction(state);
  assert.equal(inTransaction(state), false);
  assert.equal(state.present.nodes.length, 5);
  assert.deepEqual(stackDepth(state), { undo: 1, redo: 0 });
  assert.equal(undoLabel(state), 'Add mounting pattern');
  assert.deepEqual(state.past[0].meta, { source: 'mcp' });

  // Single undo reverts all 3 holes atomically.
  const reverted = undo(state);
  assert.equal(reverted.present, base);
  assert.equal(redoLabel(reverted), 'Add mounting pattern');

  // Redo restores all 3 holes atomically.
  const redone = redo(reverted);
  assert.equal(redone.present.nodes.length, 5);

  // Rollback restores present and preserves prior redo stack.
  let tx = beginTransaction(reverted, 'Aborted edit');
  tx = applyCommand(tx, setParamCmd('tmp', 99));
  assert.equal(tx.present.parameters.tmp, 99);
  const rolledBack = rollbackTransaction(tx);
  assert.equal(rolledBack.present, base);
  assert.equal(canRedo(rolledBack), true);
  assert.equal(redoLabel(rolledBack), 'Add mounting pattern');

  // Empty transaction commit does not push a history entry or clear future.
  const emptyTx = commitTransaction(beginTransaction(reverted, 'No changes'));
  assert.equal(emptyTx.past.length, 0);
  assert.equal(canRedo(emptyTx), true);
});

test('runTransaction and CommandStack class wrapper handle atomic commit and rollback on error', () => {
  const base = emptyDoc();
  const s0 = createCommandStack(base);
  const committed = runTransaction(s0, 'Configure parameters', tx => {
    let cur = applyCommand(tx, setParamCmd('width', 64));
    cur = applyCommand(cur, setParamCmd('depth', 32));
    return cur;
  });
  assert.deepEqual(committed.present.parameters, { width: 64, depth: 32 });
  assert.deepEqual(undoLabels(committed), ['Configure parameters']);

  // Throwing inside runTransaction leaves original state untouched.
  assert.throws(() => {
    runTransaction(committed, 'Failing batch', tx => {
      applyCommand(tx, setParamCmd('bad', -1));
      throw new Error('Validation failed');
    });
  }, /Validation failed/);
  assert.deepEqual(committed.present.parameters, { width: 64, depth: 32 });

  // Imperative class controller rolls back automatically on throw.
  const stack = new CommandStack(rectanglePart(40, 20, 5));
  stack.transaction('Batch add params', () => {
    stack.apply(setParamCmd('w', 40));
    stack.apply(setParamCmd('h', 20));
  });
  assert.deepEqual(stack.undoLabels, ['Batch add params']);
  assert.throws(() => {
    stack.transaction('Boom', () => {
      stack.apply(setParamCmd('broken', 1));
      throw new Error('boom');
    });
  }, /boom/);
  assert.equal(stack.inTransaction, false);
  assert.equal(stack.doc.parameters.broken, undefined);
  assert.deepEqual(stack.undoLabels, ['Batch add params']);
});

test('Snapshot pruning, jumpHistory, clearHistory, and deterministic serialization round-trip', () => {
  const clock = makeClock();
  let state = createCommandStack(emptyDoc(), { maxDepth: 3, now: clock });
  for (let i = 1; i <= 5; i++) {
    state = applyCommand(state, setParamCmd(`p${i}`, i));
  }
  // Only the 3 most recent entries are retained.
  assert.deepEqual(stackDepth(state), { undo: 3, redo: 0 });
  assert.deepEqual(undoLabels(state), ['Set p5 = 5', 'Set p4 = 4', 'Set p3 = 3']);

  // Explicit prune to 2 drops the oldest entry.
  const pruned = pruneHistory(state, 2);
  assert.deepEqual(undoLabels(pruned), ['Set p5 = 5', 'Set p4 = 4']);

  // Jump -2 undoes twice; jump +1 redoes once.
  const jumpedBack = jumpHistory(pruned, -2);
  assert.equal(jumpedBack.present.parameters.p4, undefined);
  assert.equal(jumpedBack.present.parameters.p3, 3);
  const jumpedFwd = jumpHistory(jumpedBack, 1);
  assert.equal(jumpedFwd.present.parameters.p4, 4);

  // Serialize -> JSON -> Deserialize roundtrip preserves present, past, future, labels, and revision.
  const raw = JSON.parse(JSON.stringify(serializeCommandStack(jumpedFwd)));
  const restored = deserializeCommandStack<StudioDoc>(raw, { now: clock });
  assert.deepEqual(restored.present, jumpedFwd.present);
  assert.deepEqual(undoLabels(restored), undoLabels(jumpedFwd));
  assert.deepEqual(redoLabels(restored), redoLabels(jumpedFwd));
  assert.equal(restored.revision, jumpedFwd.revision);

  // Class wrapper deserialization and clearHistory.
  const ctrl = CommandStack.fromSerialized<StudioDoc>(raw);
  assert.equal(ctrl.canUndo, true);
  assert.equal(ctrl.canRedo, true);
  ctrl.redo();
  assert.equal(ctrl.doc.parameters.p5, 5);
  ctrl.clear();
  assert.deepEqual(ctrl.depth, { undo: 0, redo: 0 });
  assert.equal(ctrl.doc.parameters.p5, 5);

  const cleared = clearHistory(jumpedFwd);
  assert.deepEqual(stackDepth(cleared), { undo: 0, redo: 0 });
  assert.throws(() => createCommandStack(emptyDoc(), { maxDepth: -1 }), (err: unknown) => err instanceof CommandStackError && err.code === 'INVALID_MAX_DEPTH');
  assert.throws(() => deserializeCommandStack({ version: 99 }), (err: unknown) => err instanceof CommandStackError && err.code === 'INVALID_SERIALIZED_STACK');
});
