import test from 'node:test';
import assert from 'node:assert/strict';
import { createCircularQueryBudget, CircularQueryInvariantError } from '../dist/brep/brep-hidden-circle-query-budget.js';
import { runNativeProbeCleanup } from '../dist/brep/brep-hidden-native-probe-budget.js';

const owner = () => ({ body: {}, edge: {} });
function start(work, n = 2, hooks = { front: true, hidden: true }) {
  const budget = createCircularQueryBudget(), key = owner();
  budget.charge(work); budget.seal();
  const reservation = budget.begin(key, n, hooks);
  return { budget, key, reservation };
}
function paired(budget, key, lease, result = false) {
  return lease.evaluate(() => { budget.query(128, key.body, key.edge); budget.query(64, key.body, key.edge); return result; });
}

test('unsealed direct support charges retain the original single hard limit and error', () => {
  const budget = createCircularQueryBudget(), key = owner();
  budget.charge(1999808); budget.query(64, key.body, key.edge); budget.query(128, key.body, key.edge);
  assert.equal(budget.snapshot().work, 2000000);
  assert.throws(() => budget.query(64, key.body, key.edge), { message: 'Circular silhouette coefficient work budget exceeded.' });
  assert.equal(budget.snapshot().work, 2000064);
});
test('initial capacity declines before any optional query, not by catching a thrown cap', () => {
  const { budget, reservation } = start(2000000 - 383);
  assert.deepEqual(reservation, { kind: 'declined', reason: 'optional-initial-query-capacity' });
  assert.deepEqual(budget.snapshot(), { work: 1999617, held: 0, phase: 'visibility', active: false });
  budget.close();
});
test('all initial charges survive refinement decline and unused hold alone is released', () => {
  const { budget, key, reservation } = start(2000000 - 384 - 100);
  assert.equal(reservation.kind, 'active'); const lease = reservation.lease;
  paired(budget, key, lease); paired(budget, key, lease);
  assert.equal(lease.refine(1), 'optional-refinement-capacity-decline');
  assert.equal(budget.snapshot().work, 1999900); assert.equal(budget.snapshot().held, 0);
  assert.throws(() => paired(budget, key, lease), CircularQueryInvariantError);
  lease.finish(); budget.close();
});
test('zero transitions need no refinement capacity even at exactly the existing limit', () => {
  const { budget, key, reservation } = start(2000000 - 384);
  assert.equal(reservation.kind, 'active'); const lease = reservation.lease;
  paired(budget, key, lease); paired(budget, key, lease);
  assert.equal(lease.refine(0), 'native'); lease.finish(); budget.close();
  assert.equal(budget.snapshot().work, 2000000);
});
test('hidden true still charges128 and omits the64 front query', () => {
  const { budget, key, reservation } = start(0); assert.equal(reservation.kind, 'active'); const lease = reservation.lease;
  for (let k = 0; k < 2; k++) lease.evaluate(() => { budget.query(128, key.body, key.edge); return false; });
  assert.equal(lease.refine(0), 'native'); lease.finish();
  assert.equal(budget.snapshot().work, 256); assert.equal(budget.snapshot().held, 0); budget.close();
});
test('setup after seal, foreign owner, duplicate query and stale lease remain fatal', () => {
  const { budget, key, reservation } = start(0); assert.equal(reservation.kind, 'active'); const lease = reservation.lease;
  assert.throws(() => budget.charge(1), CircularQueryInvariantError);
  assert.throws(() => lease.evaluate(() => { budget.query(128, {}, key.edge); return false; }), CircularQueryInvariantError);
  assert.throws(() => lease.evaluate(() => { budget.query(128, key.body, key.edge); budget.query(128, key.body, key.edge); return false; }), CircularQueryInvariantError);
  lease.finish(); assert.throws(() => lease.finish(), CircularQueryInvariantError); budget.close();
});
test('a throwing predicate preserves thrown undefined through actual lease cleanup', () => {
  const { budget, reservation } = start(17); assert.equal(reservation.kind, 'active'); const lease = reservation.lease;
  let caught = false;
  try { runNativeProbeCleanup(() => lease.evaluate(() => { throw undefined; }), () => lease.finish(), 'double'); }
  catch (error) { caught = true; assert.equal(error, undefined); }
  assert.ok(caught); assert.deepEqual(budget.snapshot(), { work: 17, held: 0, phase: 'visibility', active: false }); budget.close();
});
test('the actual cleanup helper keeps primary/secondary order and cause on double failure', () => {
  const { budget, reservation } = start(0); assert.equal(reservation.kind, 'active'); const lease = reservation.lease, primary = {};
  assert.throws(() => runNativeProbeCleanup(() => { throw primary; }, () => { lease.finish(); lease.finish(); }, 'double'), error => {
    assert.ok(error instanceof AggregateError); assert.equal(error.errors[0], primary); assert.ok(error.errors[1] instanceof CircularQueryInvariantError); assert.equal(error.cause, primary); return true;
  }); budget.close();
});
test('available front-only and hidden-only holds use64 and128 rather than paired192', () => {
  for (const [hooks, unit] of [[{ front: true, hidden: false }, 64], [{ front: false, hidden: true }, 128]]) {
    const { budget, key, reservation } = start(2000000 - 2 * unit, 2, hooks); assert.equal(reservation.kind, 'active'); const lease = reservation.lease;
    for (let k = 0; k < 2; k++) lease.evaluate(() => { budget.query(unit, key.body, key.edge); return true; });
    assert.equal(lease.refine(0), 'native'); lease.finish(); budget.close(); assert.equal(budget.snapshot().work, 2000000);
  }
});
