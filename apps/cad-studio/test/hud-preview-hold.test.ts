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

test('a held busy presents the last answer\'s error even when the move cleared it (Place on face hover)', async () => {
  const { presentedActive, heldAnswer } = await import('../src/state/heldPreview');
  type A = import('../src/app/commandState').Active;
  const refused = { cmd, ctx, values: { tx: 1 }, preview: 'error', error: { title: 'Target face normal is degenerate.' } } as unknown as A;
  const answered = holdHudPreview(null, cmd, ctx, 'error', true, 0, HUD_BUSY_HOLD_MS, refused);
  // (The hover move: new values, busy, error cleared.)
  const moving = { ...refused, values: { tx: 2 }, preview: 'busy', error: undefined } as unknown as A;
  const held = holdHudPreview(answered, cmd, ctx, 'busy', true, 10);
  const shown = presentedActive(moving, held);
  assert.equal(shown.preview, 'error');
  assert.equal(shown.error?.title, 'Target face normal is degenerate.');
  assert.equal(shown.values, moving.values, 'the current values are shown');
  assert.equal(heldAnswer(moving, held), refused);
  // (Nothing held: the same object.)
  const unheld = holdHudPreview(answered, cmd, ctx, 'busy', false, 10);
  assert.equal(presentedActive(moving, unheld), moving);
});

test('the drag readout chip is kept inside the visible stage box (not under the docked panel)', async () => {
  const { placeReadout, READOUT_H } = await import('../src/viewport/GizmoMarks');
  const bounds = { left: 4, top: 4, right: 516, bottom: 796 };
  assert.deepEqual(placeReadout([100, 300], 120, bounds), [116, 268], 'room on the right: unchanged');
  const [x] = placeReadout([500, 300], 140, bounds);
  assert.ok(x + 140 <= bounds.right, 'flipped / pulled left of the dock edge');
  assert.deepEqual(placeReadout([2, 10], 60, bounds), [18, 4], 'kept below the top edge');
  const [, y] = placeReadout([200, 900], 60, bounds);
  assert.equal(y, bounds.bottom - READOUT_H);
  assert.deepEqual(placeReadout([500, 300], 140), [516, 268], 'no bounds: the old placement');
});

test('the HUD key HolePresets uses ignores the values (a drag does not remount it)', async () => {
  const { activeKey } = await import('../src/app/commandState');
  type A = import('../src/app/commandState').Active;
  const a = { cmd: { id: 'hole' }, ctx, values: { d: 5 }, preview: 'ok' } as unknown as A;
  const moved = { ...a, values: { d: 5, x: 3 }, preview: 'busy' } as A;
  assert.equal(activeKey(moved, moved.values), activeKey(a, a.values));
  assert.notEqual(activeKey({ ...a, ctx: { doc: {} } } as unknown as A, a.values), activeKey(a, a.values), 'a new context (another face) still resets it');
});

test('only the placement hover update holds its answer, even when a typed edit follows immediately', async () => {
  const { createValueStore } = await import('../src/state/valueStore');
  const { heldPreviewOf, placementHoverUpdate, presentedActive } = await import('../src/state/heldPreview');
  type A = import('../src/app/commandState').Active;
  const refused = { cmd, ctx, values: { tx: 1 }, placing: true, preview: 'error', error: { title: 'Refused target' } } as unknown as A;
  const store = createValueStore<A | null>(refused);
  const held = heldPreviewOf(store);
  const moving = placementHoverUpdate({ ...refused, preview: 'busy', error: undefined, values: { tx: 2 } });
  store.set(moving);
  assert.equal(presentedActive(moving, held.get()).error, refused.error);

  const typed = { ...moving, values: { tx: 3 } };
  store.set(typed);
  assert.equal(presentedActive(typed, held.get()), typed);
  store.set(refused);
  store.set(moving);
  const fixed = { ...moving, placing: false };
  store.set(fixed);
  assert.equal(presentedActive(fixed, held.get()), fixed);
  store.set(null);
});
