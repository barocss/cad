import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode } from '../src/engine/doc';
import { partBreps } from '../src/engine/evaluate';
import { SketchHistory } from '../src/sketch/history';
import { profileOf } from '../src/sketch/loops';
import { sketchShapes } from '../src/sketch/reopen';
import { applyConstraint, constraintEntries, constraintOptions, dimensionKey, dimensionValue, solveShape, type ConstraintKind, type Polygon, type SketchPick } from '../src/sketch/rules';

const source = (): Polygon => ({
  kind: 'polygon', closed: true,
  points: [[0, 0], [40, 0], [40, 20], [0, 20]],
  hv: { h: [0], v: [] },
});
const edge = (i: number): SketchPick => ({ kind: 'edge', i });
const point = (i: number): SketchPick => ({ kind: 'point', i });

test('a stale, fractional or non-finite point cannot throw or add a Fix', () => {
  const base = source(), before = structuredClone(base);
  for (const i of [4, -1, 1.5, NaN, Infinity]) {
    const result = applyConstraint(base, [point(2), point(i)], 'fix');
    assert.equal(result.ok, false);
    assert.equal(result.classification, 'invalid');
    assert.match(result.reason, /point.*current outline/i);
    assert.equal(constraintOptions(base, [point(2), point(i)]).fix, result.reason);
    assert.deepEqual(base, before);
  }
});

test('batch H/V edits with a missing edge refuse the entire selection', () => {
  const base = source(), before = structuredClone(base);
  for (const kind of ['horizontal', 'vertical'] as const) {
    for (const i of [4, -1, 1.5, NaN, Infinity]) {
      const picks = [edge(kind === 'horizontal' ? 2 : 1), edge(i)];
      const result = applyConstraint(base, picks, kind);
      assert.equal(result.ok, false, `${kind} accepted an edge with index ${i}`);
      assert.equal(result.classification, 'invalid');
      assert.match(result.reason, /edge.*current outline/i);
      assert.equal(constraintOptions(base, picks)[kind], result.reason);
      assert.deepEqual(base, before);
    }
  }
});

test('valid Fix and axis constraints preserve rank, geometry, history and native reopening', async () => {
  const base = source();
  const apply = (s: Polygon, p: SketchPick, kind: ConstraintKind) => {
    const next = applyConstraint(s, [p], kind);
    assert.ok(next.ok, next.ok ? '' : next.reason);
    return next.shape;
  };
  const first = apply(base, point(2), 'fix');
  const before = structuredClone(first);
  const conflict = applyConstraint(first, [edge(1)], 'horizontal');
  assert.equal(conflict.ok, false);
  assert.equal(conflict.classification, 'inconsistent');
  assert.deepEqual(first, before);
  const horizontal = apply(first, edge(2), 'horizontal');
  const final = apply(horizontal, edge(1), 'vertical');
  assert.deepEqual(final.points, base.points);
  const solve = solveShape(final);
  assert.ok(solve.ok);
  assert.equal(solve.rank, 7);
  assert.equal(solve.dof, 1);
  const history = new SketchHistory();
  history.push(horizontal, final);
  assert.equal(history.undo(final), horizontal);
  assert.equal(applyConstraint(horizontal, [edge(4)], 'horizontal').ok, false);
  assert.equal(history.redo(horizontal), final);
  const profile = profileOf([final]);
  assert.ok('node' in profile, 'error' in profile ? profile.error : '');
  const doc = withNode(withNode(emptyDoc(), profile.node), { kind: 'extrude', sketch: 0, height: 10 });
  const result = await readStudioFile(encodeStudioFile(doc));
  assert.ok('doc' in result, 'error' in result ? result.error : '');
  const sketch = result.doc.nodes[0];
  assert.equal(sketch.kind, 'sketch');
  const reopened = sketchShapes(sketch).shape;
  assert.ok(reopened?.kind === 'polygon');
  assert.deepEqual(constraintEntries(reopened), constraintEntries(final));
  const [{ brep }] = partBreps(result.doc);
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(brep, 1).volume - 40 * 20 * 10) < 1e-8);
});

test('#5432 split()/dimensionKey() respect Polygon.beziers and NaN bulges; dimensionValue guards non-finite inputs', () => {
  const bezQuad: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [40, 0], [40, 20], [0, 20]],
    bulges: [0, 0, 0, 0],
    beziers: [{ cp1: [12, 10], cp2: [28, 10] }, null, null, null],
  };
  // Cubic Bézier edge 0 must NOT be offered straight-line constraints
  const opt0 = constraintOptions(bezQuad, [edge(0)]);
  assert.notEqual(opt0.horizontal, null);
  assert.notEqual(opt0.vertical, null);

  const opt02 = constraintOptions(bezQuad, [edge(0), edge(2)]);
  assert.notEqual(opt02.parallel, null);
  assert.notEqual(opt02.perpendicular, null);
  assert.notEqual(opt02.equal, null);
  assert.notEqual(opt02.horizontal, null);

  const optSym = constraintOptions(bezQuad, [point(2), point(3), edge(0)]);
  assert.notEqual(optSym.symmetric, null);

  // Angle dimension between a Bézier edge and a straight edge must be null
  assert.equal(dimensionKey(bezQuad, [edge(0), edge(2)]), null);
  // Single Bézier edge still supports length dimension
  assert.equal(dimensionKey(bezQuad, [edge(0)]), 'len0');
  const bezLen = dimensionValue(bezQuad, 'len0');
  assert.ok(bezLen !== null && bezLen > 40 && Number.isFinite(bezLen));

  // NaN bulge must NOT be treated as a straight line
  const nanBulgePoly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [40, 0], [40, 20], [0, 20]],
    bulges: [Number.NaN, 0, 0, 0],
  };
  assert.notEqual(constraintOptions(nanBulgePoly, [edge(0)]).horizontal, null);
  assert.equal(dimensionKey(nanBulgePoly, [edge(0)]), null);
  assert.equal(dimensionKey(nanBulgePoly, [edge(0), edge(2)]), null);
  assert.equal(dimensionValue(nanBulgePoly, 'len0'), null);
  assert.equal(dimensionValue(nanBulgePoly, 'rad0'), null);

  // Non-finite point coordinates must return null from dimensionValue, never NaN
  const nanPtPoly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[Number.NaN, 0], [100, 0], [100, 100], [0, 100]],
  };
  assert.equal(dimensionValue(nanPtPoly, 'len0'), null);
  assert.equal(dimensionValue(nanPtPoly, 'dist0_1'), null);
  assert.equal(dimensionValue(nanPtPoly, 'dx0_1'), null);
  assert.equal(dimensionValue(nanPtPoly, 'ang0_2'), null);

  // Zero-chord bulged edge and extreme-bulge overflow must return null rather than throwing RangeError
  const zeroChordArcPoly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [0, 0], [40, 20]],
    bulges: [0.5, 0, 0],
  };
  assert.equal(dimensionValue(zeroChordArcPoly, 'rad0'), null);
  const overflowBulgePoly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [40, 0], [40, 20]],
    bulges: [1e200, 0, 0],
  };
  assert.equal(dimensionValue(overflowBulgePoly, 'rad0'), null);
});
