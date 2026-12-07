import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { dispatchTool, type ChatState } from '../src/chat/tools';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function emptyState(): Promise<ChatState> {
  return { doc: emptyDoc(), bodies: [] };
}

test('#1867 features.command union merges 4 overlapping bodies in one atomic call', async () => {
  // Build 4 overlapping stacked boxes via model script first
  const built = await dispatchTool(
    await emptyState(),
    'model',
    {
      source: [
        'const a = box({w: 20, d: 20, h: 10, x: 0, y: 0, z: 0})',
        'const b = box({w: 20, d: 20, h: 10, x: 10, y: 0, z: 0})',
        'const c = box({w: 20, d: 20, h: 10, x: 20, y: 0, z: 0})',
        'const d = box({w: 20, d: 20, h: 10, x: 30, y: 0, z: 0})',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(built.isError, false, built.content);
  assert.equal(built.state.bodies.length, 4);

  const keys = built.state.bodies.map(b => b.key);
  const merged = await dispatchTool(
    built.state,
    'features',
    { action: 'command', command: 'union', bodies: keys },
    evaluate,
  );
  assert.equal(merged.isError, false, merged.content);
  assert.equal(merged.state.bodies.length, 1);
  // Total span: X [0..50] = 50, Y [0..20] = 20, Z [0..10] = 10 => volume = 10,000 mm^3
  assert.ok(Math.abs((merged.state.bodies[0].volume ?? 0) - 10000) < 1, String(merged.state.bodies[0].volume));
});

test('#1867 model script union accepts array, variadic handles, and body key strings for 3+ bodies', async () => {
  // Array form: union([a, b, c, d])
  const arrayForm = await dispatchTool(
    await emptyState(),
    'model',
    {
      source: [
        'const a = box({w: 10, d: 10, h: 10, x: 0, y: 0, z: 0})',
        'const b = box({w: 10, d: 10, h: 10, x: 5, y: 0, z: 0})',
        'const c = box({w: 10, d: 10, h: 10, x: 10, y: 0, z: 0})',
        'union([a, b, c])',
        'hole(face({normal: [0, 0, 1], pick: "max"}), {d: 4, x: 10, y: 5})',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(arrayForm.isError, false, arrayForm.content);
  assert.equal(arrayForm.state.bodies.length, 1);
  const expectedVol = 20 * 10 * 10 - Math.PI * 2 * 2 * 10;
  assert.ok(Math.abs((arrayForm.state.bodies[0].volume ?? 0) - expectedVol) < 1, String(arrayForm.state.bodies[0].volume));

  // Variadic form: union(a, b, c)
  const variadicForm = await dispatchTool(
    await emptyState(),
    'model',
    {
      source: [
        'const a = box({w: 10, d: 10, h: 10, x: 0, y: 0, z: 0})',
        'const b = box({w: 10, d: 10, h: 10, x: 5, y: 0, z: 0})',
        'const c = box({w: 10, d: 10, h: 10, x: 10, y: 0, z: 0})',
        'union(a, b, c)',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(variadicForm.isError, false, variadicForm.content);
  assert.equal(variadicForm.state.bodies.length, 1);
  assert.ok(Math.abs((variadicForm.state.bodies[0].volume ?? 0) - 2000) < 1);

  // Body key string form: union(["b1", "b3", "b5"])
  const keyForm = await dispatchTool(
    await emptyState(),
    'model',
    {
      source: [
        'box({w: 10, d: 10, h: 10, x: 0, y: 0, z: 0})',
        'box({w: 10, d: 10, h: 10, x: 5, y: 0, z: 0})',
        'box({w: 10, d: 10, h: 10, x: 10, y: 0, z: 0})',
        'union(["b1", "b3", "b5"])',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(keyForm.isError, false, keyForm.content);
  assert.equal(keyForm.state.bodies.length, 1);

  // Single body still refused cleanly
  const single = await dispatchTool(
    await emptyState(),
    'model',
    {
      source: [
        'const a = box({w: 10, d: 10, h: 10})',
        'union([a])',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(single.isError, true);
  assert.match(single.content, /two or more bodies/i);
});
