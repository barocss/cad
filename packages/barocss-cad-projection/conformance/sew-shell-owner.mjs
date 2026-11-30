// Actual original-call references only. No CAD import, query or geometry discovery.
import assert from 'node:assert/strict';
import {types} from 'node:util';
import {createExactOwner} from './exact-owner.mjs';

export const SEW_SHELL_MODELS = Object.freeze(['evaluateCadPart', 'reevaluate', 'loadCadPart']);
export const SEW_SHELL_DIRECT = Object.freeze(['importStep']);
export const SEW_SHELL_REPORTS = Object.freeze(['checkBrep', 'faceGeometry', 'massPropertiesOf', 'brepMassProperties', 'brepSurfaceArea']);
export const SEW_SHELL_EXCHANGES = Object.freeze(['exportStep', 'saveCadPart']);
const producers = [...SEW_SHELL_MODELS, ...SEW_SHELL_DIRECT];
const names = [...producers, ...SEW_SHELL_REPORTS, ...SEW_SHELL_EXCHANGES];

export function createSewShellOwner({onEvent} = {}) {
  let active;
  const attempts = new Map(), counters = new Map(), handledPromises = new WeakSet();
  function consumePromise(value) {
    if (!handledPromises.has(value)) {
      handledPromises.add(value);
      Reflect.apply(Promise.prototype.then, value, [undefined, () => {}]);
    }
  }
  const base = createExactOwner({onEvent(phase, row) {
    if (phase === 'callback-before') active = row;
    if (phase === 'callback-after') active = undefined;
    if (phase === 'native-before') {
      if (SEW_SHELL_REPORTS.includes(row.name)) capture.reportRows.push(row);
      if (SEW_SHELL_EXCHANGES.includes(row.name)) capture.exchangeRows.push(row);
      if (producers.includes(row.name)) {
        const attempt = {ordinal: capture.producerAttempts.length, call: row.ordinal,
          callback: row.callback, api: row.name, module: row.module, callRow: row,
          bindingAttempted: false};
        capture.producerAttempts.push(attempt);
        attempts.set(row.ordinal, attempt);
      }
    }
    if (phase === 'native-returned') {
      if (types.isPromise(row.value)) {
        consumePromise(row.value);
        assert.fail('Original imported APIs must return synchronously.');
      }
      if (producers.includes(row.name)) bind(attempts.get(row.ordinal), row, true);
    }
    if (onEvent) return onEvent(phase, row);
  }});
  const capture = base.capture;
  Object.assign(capture, {producerAttempts: [], producerGroups: [], reportRows: [],
    exchangeRows: [], counters: [], observationScope:
      'all original imported function args/results/errors; no private native calls or added queries'});

  function bind(attempt, row, inspectDirect) {
    if (row.outcome !== 'returned') return;
    if (!attempt.group) {
      attempt.group = {ordinal: capture.producerGroups.length, attempt: attempt.ordinal,
        call: row.ordinal, callback: row.callback, api: row.name, module: row.module,
        result: row.value, kind: SEW_SHELL_DIRECT.includes(row.name) ? 'brep' : 'model',
        complete: false};
      capture.producerGroups.push(attempt.group);
    }
    const group = attempt.group;
    if (group.kind === 'model') {
      const snapshot = capture.snapshots.find(value => value.call === row.ordinal);
      if (snapshot) {
        Object.assign(group, {snapshot, outputs: snapshot.outputs,
          occurrences: snapshot.occurrences, breps: snapshot.breps, complete: snapshot.complete});
      }
    } else if (inspectDirect && !attempt.bindingAttempted) {
      attempt.bindingAttempted = true;
      // Explicit importStep result role, not arbitrary returned-object shape discovery.
      group.breps = [row.value];
      assert.ok(row.value !== null && typeof row.value === 'object' && !Array.isArray(row.value),
        'Original importStep must return its actual BRep object.');
      group.complete = true;
    }
  }

  function call(name, fn, args, module) {
    assert.ok(active && active.invoked);
    assert.ok(names.includes(name), 'An explicit original API role is required.');
    const key = JSON.stringify([active.ordinal, name, module ?? null]);
    if (!counters.has(key)) {
      const row = {callback: active.ordinal, api: name, module, attempted: 0,
        invoked: 0, returned: 0, threw: 0, notInvoked: 0};
      counters.set(key, row); capture.counters.push(row);
    }
    const counter = counters.get(key), index = capture.calls.length;
    counter.attempted++;
    try {
      return base.call(name, fn, args, module);
    } finally {
      // Reconcile only already-owned rows, never reread a failed native descriptor.
      const row = capture.calls[index];
      if (row) {
        if (row.outcome === 'returned' && types.isPromise(row.value)) {
          try { consumePromise(row.value); }
          catch (reason) { capture.observationErrors.push({phase: 'returned-promise-handler', reason}); }
        }
        counter.invoked += row.invoked ? 1 : 0;
        counter.returned += row.outcome === 'returned' ? 1 : 0;
        counter.threw += row.outcome === 'threw' ? 1 : 0;
        counter.notInvoked += row.invoked ? 0 : 1;
        const attempt = attempts.get(index);
        if (attempt) bind(attempt, row, false);
      } else counter.notInvoked++;
    }
  }
  return {capture, test: base.test, call, markNotInvoked: base.markNotInvoked,
    runCallbacks: base.runCallbacks};
}
