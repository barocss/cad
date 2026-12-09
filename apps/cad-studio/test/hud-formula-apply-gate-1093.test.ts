import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { extrudeCommand } from '@barocss/cad-model/app/profileCommands';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { Active } from '../src/app/commandState';
import { createCommandHudActions } from '../src/app/commandHudActions';
import {
  activeHudExpressionDrafts,
  evaluateExpressionDraft,
  hasActiveHudExpressionDraft,
  withHudExpressionDraft,
} from '../src/app/hudExpressionDraft';
import { evaluateNumericExpressionDetailed } from '../src/app/mathExpression';
import type { StudioNotice } from '../src/app/studioNotice';
import { commandApplyReadiness, createCommandApplyQueue } from '../src/state/commandApply';
import { createValueStore } from '../src/state/valueStore';
import { Hud } from '../src/ui/Hud';

function sketchDoc(parameters: Record<string, number> = {}): StudioDoc {
  return {
    ...emptyDoc(),
    parameters,
    nextId: 1,
    nodes: [{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }],
  };
}

function extrudeActive(overrides: Partial<Active> = {}, parameters: Record<string, number> = {}): Active {
  const doc = sketchDoc(parameters);
  return {
    cmd: extrudeCommand,
    ctx: { doc, bodies: [], selection: { bodies: [], edges: [], faces: [] } },
    values: { h: 8, op: 'new', depth: 'distance', draft: 0 },
    preview: 'ok',
    ...overrides,
  };
}

test('#1093: evaluateNumericExpressionDetailed explains division by zero, syntax errors, unknown params, and blanks', () => {
  assert.deepEqual(evaluateNumericExpressionDetailed('=8/0'), { ok: false, error: 'Cannot divide by zero.' });
  assert.deepEqual(evaluateNumericExpressionDetailed('=10 / (2 - 2)'), { ok: false, error: 'Cannot divide by zero.' });
  assert.deepEqual(evaluateNumericExpressionDetailed('=1+'), { ok: false, error: 'Incomplete formula.' });
  assert.deepEqual(evaluateNumericExpressionDetailed('=(10 + 2'), { ok: false, error: 'Missing closing parenthesis ")".' });
  assert.deepEqual(evaluateNumericExpressionDetailed('=10 + 2)'), { ok: false, error: 'Unexpected closing parenthesis ")".' });
  assert.deepEqual(evaluateNumericExpressionDetailed('=unknown + 4', { w: 20 }), { ok: false, error: 'Unknown parameter "unknown".' });
  assert.deepEqual(evaluateNumericExpressionDetailed('='), { ok: false, error: 'Enter a number or formula.' });
  assert.deepEqual(evaluateNumericExpressionDetailed('   '), { ok: false, error: 'Enter a number or formula.' });
  assert.deepEqual(evaluateNumericExpressionDetailed('=8$2'), { ok: false, error: 'Unexpected character "$".' });
  assert.deepEqual(evaluateNumericExpressionDetailed('=1e308 * 10'), { ok: false, error: 'Formula result is not finite.' });

  assert.deepEqual(evaluateNumericExpressionDetailed('=24/2'), { ok: true, value: 12 });
  assert.deepEqual(evaluateNumericExpressionDetailed('=8/2'), { ok: true, value: 4 });
  assert.deepEqual(evaluateNumericExpressionDetailed('=12/2'), { ok: true, value: 6 });
  assert.deepEqual(evaluateNumericExpressionDetailed('=w/2', { w: 20 }), { ok: true, value: 10 });
});

test('#1093: evaluateExpressionDraft keeps bare "=" quiet until attempted, flags invalid formulas immediately, and hides drafts on hidden fields', () => {
  const bareTyping = evaluateExpressionDraft({ text: '=' });
  assert.equal(bareTyping.ok, false);
  assert.equal(bareTyping.error, null);
  assert.equal(bareTyping.rawError, 'Enter a number or formula.');

  const bareAttempted = evaluateExpressionDraft({ text: '=', attempted: true });
  assert.equal(bareAttempted.ok, false);
  assert.equal(bareAttempted.error, 'Enter a number or formula.');

  const divZero = evaluateExpressionDraft({ text: '=8/0' });
  assert.equal(divZero.ok, false);
  assert.equal(divZero.error, 'Cannot divide by zero.');

  const validDraft = evaluateExpressionDraft({ text: '=12/2' });
  assert.equal(validDraft.ok, true);
  assert.equal(validDraft.value, 6);
  assert.equal(validDraft.error, null);

  // Hidden field draft (Extrude switched to to-face hides `h`) does not block Apply.
  const hiddenFieldActive = extrudeActive({
    values: { h: 8, op: 'new', depth: 'to-face', draft: 0 },
    exprDrafts: { h: { text: '=8/0' } },
  });
  assert.deepEqual(activeHudExpressionDrafts(hiddenFieldActive), {});
  assert.equal(hasActiveHudExpressionDraft(hiddenFieldActive), false);
});

test('#1093: commandApplyReadiness and apply queue block global Enter / queued Apply whenever a HUD formula draft is open', () => {
  const base = extrudeActive();
  const scope = { commandDoc: base.ctx.doc, modelCurrent: true, bearingRootCurrent: true, canChangeDocument: () => true };

  assert.equal(commandApplyReadiness(base, scope).kind, 'ready');

  const withInvalid = withHudExpressionDraft(base, 'h', { text: '=8/0' });
  assert.deepEqual(commandApplyReadiness(withInvalid, scope), { kind: 'blocked', clearRepeat: true });

  const withUncommittedValid = withHudExpressionDraft(base, 'h', { text: '=24/2' });
  assert.deepEqual(commandApplyReadiness(withUncommittedValid, scope), { kind: 'blocked', clearRepeat: true });

  // A queued apply/repeat must be cleared if a formula draft opens before preview finishes.
  const busy = extrudeActive({ preview: 'busy' });
  const store = createValueStore<Active | null>(busy);
  const queue = createCommandApplyQueue();
  queue.requestApply(busy);
  queue.requestRepeat(busy.cmd);
  let applied = 0;
  const stop = queue.watch(store, () => { applied++; });
  store.set(withHudExpressionDraft(busy, 'h', { text: '=8/0' }));
  store.set({ ...store.get()!, preview: 'ok' });
  stop();
  assert.equal(applied, 0);
  assert.equal(queue.takeRepeat(), null);
});

test('#1093: createCommandHudActions blocks Apply on invalid or uncommitted formula, preserves other field drafts, and clears atomically on valid commit or Escape', () => {
  const active = extrudeActive();
  const store = createValueStore<Active | null>(active);
  const notice = createValueStore<StudioNotice | null>(null);
  const events: string[] = [];
  const actions = createCommandHudActions({
    commandDoc: active.ctx.doc,
    activeStore: store,
    preview: {
      retire: () => events.push('retire'),
      typed: () => events.push('typed'),
      publishValues: () => events.push('publish'),
    },
    pending: {
      clearApply: () => events.push('clear-apply'),
      clearRepeat: () => events.push('clear-repeat'),
    },
    canChangeDocument: () => true,
    apply: () => events.push('apply'),
    onNotice: notice.set,
  });

  // 1. Typing invalid `=8/0` retires pending apply/repeat and blocks applyHud without mutating height: 8.
  actions.setHudExpressionDraft('h', { text: '=8/0' }, active);
  assert.deepEqual(events, ['clear-apply', 'clear-repeat']);
  assert.equal(store.get()?.values.h, 8);
  assert.equal(store.get()?.exprDrafts?.h?.text, '=8/0');

  actions.applyHud(store.get()!);
  assert.deepEqual(events, ['clear-apply', 'clear-repeat']);

  // 2. Editing another field (`draft`) preserves the invalid Distance draft and keeps Apply blocked.
  actions.changeHudValue('draft', 3, store.get()!);
  assert.equal(store.get()?.values.draft, 3);
  assert.equal(store.get()?.exprDrafts?.h?.text, '=8/0');
  actions.applyHud(store.get()!);
  assert.ok(!events.includes('apply'));

  // 3. Typing valid uncommitted `=12/2` still blocks Apply until committed.
  actions.setHudExpressionDraft('h', { text: '=12/2' }, store.get()!);
  actions.applyHud(store.get()!);
  assert.ok(!events.includes('apply'));

  // 4. Committing `6` via changeHudValue clears exprDrafts.h atomically and triggers preview.
  actions.changeHudValue('h', 6, store.get()!);
  assert.equal(store.get()?.values.h, 6);
  assert.equal(store.get()?.exprDrafts, undefined);
  assert.equal(store.get()?.preview, 'busy');

  // 5. Once preview is ready, applyHud succeeds.
  store.set({ ...store.get()!, preview: 'ok' });
  actions.applyHud(store.get()!);
  assert.equal(events.filter(e => e === 'apply').length, 1);

  // 6. Escape discards draft without touching values and restores Apply.
  actions.setHudExpressionDraft('h', { text: '=8/0', attempted: true }, store.get()!);
  actions.setHudExpressionDraft('h', null, store.get()!);
  assert.equal(store.get()?.values.h, 6);
  assert.equal(store.get()?.exprDrafts, undefined);
  actions.applyHud(store.get()!);
  assert.equal(events.filter(e => e === 'apply').length, 2);
});

test('#1093: Creation HUD keeps invalid formula visible with aria-invalid, inline error, invalid status, and disabled Apply', () => {
  const renderHud = (active: Active) => renderToStaticMarkup(createElement(Hud, {
    store: createValueStore<Active | null>(active),
    onChange: () => {},
    onApply: () => {},
    onCancel: () => {},
    onHoleOptions: () => true,
  }));

  // Prior valid 8 mm preview -> Apply enabled, status preview
  const baselineHtml = renderHud(extrudeActive());
  assert.match(baselineHtml, /data-cad-status="ready">preview<\/span>/);
  assert.doesNotMatch(baselineHtml, /<button[^>]*disabled=""[^>]*>Apply<\/button>/);

  // Invalid `=8/0` open -> expression preserved, aria-invalid="true", inline error linked, status invalid, Apply disabled
  const invalidHtml = renderHud(withHudExpressionDraft(extrudeActive(), 'h', { text: '=8/0', attempted: true }));
  assert.match(invalidHtml, /data-expression-input="true"/);
  assert.match(invalidHtml, /value="=8\/0"/);
  assert.match(invalidHtml, /aria-label="Distance"[^>]*aria-invalid="true"/);
  assert.match(invalidHtml, /aria-describedby="hud-expr-error-h"/);
  assert.match(invalidHtml, /id="hud-expr-error-h"[^>]*role="status">Cannot divide by zero\.<\/span>/);
  assert.match(invalidHtml, /data-cad-status="invalid">invalid<\/span>/);
  assert.match(invalidHtml, /<button[^>]*disabled=""[^>]*>Apply<\/button>/);

  // Valid uncommitted `=12/2` -> error cleared, live result hint shown, status formula (stale), Apply still disabled
  const uncommittedHtml = renderHud(withHudExpressionDraft(extrudeActive(), 'h', { text: '=12/2' }));
  assert.match(uncommittedHtml, /value="=12\/2"/);
  assert.doesNotMatch(uncommittedHtml, /aria-invalid="true"/);
  assert.match(uncommittedHtml, /id="hud-expr-hint-h">= 6 mm · press Enter<\/span>/);
  assert.match(uncommittedHtml, /data-cad-status="stale">formula<\/span>/);
  assert.match(uncommittedHtml, /<button[^>]*disabled=""[^>]*>Apply<\/button>/);

  // Committed `6 mm` with ready preview -> Apply re-enabled, status preview
  const recoveredHtml = renderHud(extrudeActive({ values: { h: 6, op: 'new', depth: 'distance', draft: 0 }, preview: 'ok' }));
  assert.match(recoveredHtml, /type="number"[^>]*value="6"/);
  assert.match(recoveredHtml, /data-cad-status="ready">preview<\/span>/);
  assert.doesNotMatch(recoveredHtml, /<button[^>]*disabled=""[^>]*>Apply<\/button>/);

  // #2130 Wrapper shape around numeric controls stays identical (<span class="min-w-0">) across valid and cleared values so Input never unmounts mid-typing.
  const validShape = /<label class="field"><span>Distance<\/span><span class="min-w-0"><span class="num">/;
  assert.match(baselineHtml, validShape);
  const clearedHtml = renderHud(extrudeActive({ values: { h: '', op: 'new', depth: 'distance', draft: 0 }, preview: 'error' }));
  assert.match(clearedHtml, validShape);
});
