import assert from 'node:assert/strict';
import test from 'node:test';
import { moveOp, renameIds } from '../src/chat/remap';

test('Sweep proposal replay remaps the sketch but keeps Direct path identity and revision', () => {
  const values = { sketch: 'n7', path: 'n7-line', pathRevision: 'a'.repeat(64), representation: 'exact-straight' };
  const one = { tool: 'run_command', args: { command: 'sweep-curve', values } };
  const two = { tool: 'features', args: { action: 'command', command: 'sweep-curve', values } };
  assert.deepEqual(renameIds([one, two], new Map([['n7', 'n12']])),
    [one, two].map(op => ({ ...op, args: { ...op.args, values: { ...values, sketch: 'n12' } } })));
});

test('saved Sweep path proposals move the feature index and retain a Direct ID that looks like a feature ID', () => {
  const values = { path: 'n7-line', pathRevision: 'a'.repeat(64) };
  const args = { index: 1, expectedRevision: 'b'.repeat(16), values };
  const edit = { tool: 'edit_feature', args };
  const grouped = { tool: 'features', args: { action: 'edit', ...args } };
  const ids = new Map([['n7', 'n12']]);
  const result = moveOp(edit, { from: ['n1', 'n7'], to: ['n1', 'n2', 'n12'], ids });
  assert.deepEqual(result, { op: { ...edit, args: { ...args, index: 2 } }, missing: [] });
  assert.deepEqual(renameIds(grouped, ids), grouped);
});
