import test from 'node:test';
import assert from 'node:assert/strict';
import { HUD_BUSY_HOLD_MS, holdHudPreview, type HudPreview, type HudPreviewHold } from '../src/app/hudPreviewHold';

const cmd = { id: 'edit' }, ctx = { doc: {} };

/** Run a sequence of [preview, holding, time] through holdHudPreview; returns what the HUD shows each time. */
function shown(steps: [HudPreview, boolean, number][], owner: () => [unknown, unknown] = () => [cmd, ctx]) {
  let hold: HudPreviewHold | null = null;
  return steps.map(([preview, holding, now]) => { const [c, x] = owner(); hold = holdHudPreview(hold, c, x, preview, holding, now); return hold.shown; });
}

test('a held handle drag keeps the answered state through each move\'s brief busy (no per-move flicker)', () => {
  // Hole centre drag: every 16 ms move publishes values (busy) and the worker answers ~10 ms later (ok).
  const steps: [HudPreview, boolean, number][] = [];
  for (let i = 0; i < 60; i++) steps.push(['busy', true, 100 + i * 16], ['ok', true, 110 + i * 16]);
  const out = shown([['ok', false, 0], ...steps]);
  assert.deepEqual([...new Set(out)], ['ok'], 'the badge, Apply and notices stay steady during the drag');
});

test('a refused spot keeps its notice through the next move\'s busy instead of mounting and unmounting it', () => {
  const steps: [HudPreview, boolean, number][] = [['ok', true, 0]];
  for (let i = 0; i < 20; i++) steps.push(['busy', true, 10 + i * 16], ['error', true, 18 + i * 16]);
  const out = shown(steps);
  assert.deepEqual(out.slice(2), out.slice(2).map(() => 'error'));
});

test('a busy that outlasts the hold during a drag is shown', () => {
  assert.deepEqual(shown([['ok', true, 0], ['busy', true, 10], ['busy', true, 10 + HUD_BUSY_HOLD_MS - 1], ['busy', true, 10 + HUD_BUSY_HOLD_MS], ['busy', true, 10 + HUD_BUSY_HOLD_MS + 5], ['ok', true, 400]]),
    ['ok', 'ok', 'ok', 'busy', 'busy', 'ok']);
});

test('without a held pointer (typed input) busy is shown at once, and releasing the drag shows the real state', () => {
  assert.deepEqual(shown([['ok', false, 0], ['busy', false, 5], ['ok', false, 20]]), ['ok', 'busy', 'ok']);
  assert.deepEqual(shown([['ok', true, 0], ['busy', true, 5], ['busy', false, 8]]), ['ok', 'ok', 'busy']);
});

test('a new command or context never inherits the previous command\'s answer', () => {
  let n = 0;
  const owners: [unknown, unknown][] = [[cmd, ctx], [{ id: 'hole' }, { doc: {} }]];
  assert.deepEqual(shown([['ok', true, 0], ['busy', true, 5]], () => owners[n++]), ['ok', 'busy']);
});

test('the hold is stable: an unchanged state returns the same object (no extra renders)', () => {
  const a = holdHudPreview(null, cmd, ctx, 'ok', true, 0);
  assert.equal(holdHudPreview(a, cmd, ctx, 'ok', true, 5), a);
  const b = holdHudPreview(a, cmd, ctx, 'busy', true, 10);
  assert.equal(holdHudPreview(b, cmd, ctx, 'busy', true, 20), b);
});

test('one shared held store per command store; it follows the command and falls back to the real state for another command', async () => {
  const { createValueStore } = await import('../src/state/valueStore');
  const { heldPreviewOf, presentedPreview } = await import('../src/state/heldPreview');
  type A = import('../src/app/commandState').Active;
  const a = { cmd, ctx, values: {}, preview: 'ok' } as unknown as A;
  const store = createValueStore<A | null>(a);
  const held = heldPreviewOf(store);
  assert.equal(heldPreviewOf(store), held, 'HUD and viewport callout read the same store');
  assert.equal(presentedPreview(a, held.get()), 'ok');
  // (No pointer held in this runtime: a busy is presented at once.)
  const busy = { ...a, preview: 'busy' } as A; store.set(busy);
  assert.equal(presentedPreview(busy, held.get()), 'busy');
  const other = { ...a, cmd: { id: 'hole' }, preview: 'error' } as unknown as A;
  assert.equal(presentedPreview(other, held.get()), 'error', 'a hold of another command is never applied');
  store.set(null); assert.equal(held.get(), null);
});
