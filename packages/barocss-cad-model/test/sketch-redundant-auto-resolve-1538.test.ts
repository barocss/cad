import test from 'node:test';
import assert from 'node:assert/strict';
import { redundancy, solveShape, type Polygon } from '../src/sketch/rules.ts';
import { autoResolveRedundantConstraints, findRedundantConstraintIds } from '../src/sketch/redundant.ts';

function rectPolygon(overrides: Partial<Polygon> = {}): Polygon {
  return {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [40, 0], [40, 20], [0, 20]],
    hv: { h: [0, 2], v: [1, 3] },
    lengths: { 0: 40, 1: 20 },
    ...overrides,
  };
}

test('#1538 findRedundantConstraintIds returns empty for a clean fully-defined rectangle', () => {
  const clean = rectPolygon();
  const solved = solveShape(clean);
  assert.equal(solved.ok, true);
  assert.equal(solved.dof, 0);
  assert.equal(redundancy(solved), 0);
  assert.deepEqual(findRedundantConstraintIds(clean), []);

  const res = autoResolveRedundantConstraints(clean);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.removedIds, []);
    assert.equal(redundancy(res.report), 0);
  }
});

test('#1538 autoResolveRedundantConstraints removes redundant geometric rules first and preserves driving dimensions', () => {
  // Rectangle already has H(0,2), V(1,3), len(0)=40, len(1)=20.
  // Add redundant parallel(0,2), equal(0,2), and redundant len(2)=40 -> 3 redundant rows.
  const over = rectPolygon({
    lengths: { 0: 40, 1: 20, 2: 40 },
    rules: [
      { kind: 'parallel', a: 0, b: 2 },
      { kind: 'equal', a: 0, b: 2 },
    ],
  });
  const before = solveShape(over);
  assert.equal(before.ok, true);
  assert.ok(redundancy(before) >= 2, `expected redundant rows, got ${redundancy(before)}`);

  const redundantIds = findRedundantConstraintIds(over);
  assert.ok(redundantIds.length >= 2);
  // Geometric rules must be prioritized before driving lengths
  assert.ok(redundantIds[0].startsWith('rule:'), `expected rule:* first, got ${redundantIds[0]}`);

  const resolved = autoResolveRedundantConstraints(over);
  assert.equal(resolved.ok, true);
  if (resolved.ok) {
    assert.ok(resolved.removedIds.length >= 2);
    assert.equal(redundancy(resolved.report), 0);
    assert.equal(resolved.report.dof, 0);
    assert.equal(resolved.report.rank, before.ok ? before.rank : -1);
    // Geometry preserved
    assert.deepEqual(
      resolved.shape.points.map(([x, y]) => [Math.round(x * 1e3) / 1e3, Math.round(y * 1e3) / 1e3]),
      [[0, 0], [40, 0], [40, 20], [0, 20]],
    );
  }
});

test('#1538 autoResolveRedundantConstraints resolves redundant driving dimension when only lengths are redundant', () => {
  // H(0,2) + V(1,3) + len(0)=40 + len(1)=20 + len(2)=40 + len(3)=20 -> 2 redundant rows
  const over = rectPolygon({
    lengths: { 0: 40, 1: 20, 2: 40, 3: 20 },
  });
  const before = solveShape(over);
  assert.equal(before.ok, true);
  assert.equal(redundancy(before), 2);

  const resolved = autoResolveRedundantConstraints(over);
  assert.equal(resolved.ok, true);
  if (resolved.ok) {
    assert.equal(resolved.removedIds.length, 2);
    assert.equal(redundancy(resolved.report), 0);
    assert.equal(resolved.report.dof, 0);
    assert.equal(resolved.report.rank, before.ok ? before.rank : -1);
  }
});
