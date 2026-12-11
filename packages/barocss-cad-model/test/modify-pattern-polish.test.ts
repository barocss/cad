import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { friendly } from '../src/engine/errors';
import { commands, type Ctx } from '../src/app/commands';
import { isRefusal } from '../src/engine/refusal';

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.hint}`);
  return res.bodies;
}

function cmd(id: string) {
  const found = commands.find(c => c.id === id);
  assert.ok(found, `expected command ${id}`);
  return found;
}

test('Path cut pattern surfaces a friendly refusal when no path curve is selected instead of raw objectId error', () => {
  let doc = rectanglePart(60, 40, 10);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, face: 'n1.top', center: [15, 20], radius: 3, depth: 10 });
  const bodies = bodiesOf(doc);
  const ctx: Ctx = { doc, bodies, selection: { bodies: [0], faces: [], edges: [] } };
  const pathCut = cmd('curve-feature-pattern');

  assert.equal(pathCut.available(ctx).ok, true);
  assert.throws(
    () => pathCut.build!(ctx, { path: '', spacing: 8, count: 3 }),
    error => isRefusal(error, 'VALUE') && /draw or select an open polyline/i.test(error.message),
  );

  const mappedDirect = friendly('Path cut pattern: draw or select an open polyline or planar quadratic curve first.');
  assert.equal(mappedDirect.title, 'Select a path curve first');
  assert.match(mappedDirect.hint, /polyline|quadratic/i);

  const mappedLegacy = friendly('BarocssError: [VALUE] Path cut pattern: use exactly one objectId reference.');
  assert.equal(mappedLegacy.title, 'Select a path curve first');
  assert.match(mappedLegacy.hint, /polyline|quadratic/i);
});

test('Shell OFFSET_FOLDS maps to actionable curve-radius error instead of generic kernel fallback', () => {
  const fromProse = friendly(
    '[OFFSET_FOLDS] face n0.cap27_0 curves more tightly than the wall (2 mm > radius 0.748 mm)',
    'GEOMETRY',
  );
  assert.equal(fromProse.title, 'The wall thickness folds across a tight curve');
  assert.match(fromProse.hint, /0\.748 mm/);

  const fromDiagnostic = friendly('offset folds', 'GEOMETRY', {
    diagnosticCode: 'OFFSET_FOLDS',
    measured: 2,
    limit: 0.748,
    unit: 'mm',
  });
  assert.equal(fromDiagnostic.title, 'The wall thickness folds across a tight curve');
  assert.match(fromDiagnostic.hint, /0\.748 mm/);
});

test('Chamfer errors use "chamfer" copy instead of "fillet" (oversized cylinder rim and CONTACT_LEAVES_FACE)', () => {
  // 1. Oversized chamfer on cylinder rim
  let cyl = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 });
  cyl = withNode(cyl, { kind: 'extrude', sketch: 0, height: 20 });
  const cylRes = evaluateDoc(
    withNode(cyl, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0#1|n1.top', 'n1.side0#2|n1.top'], distance: 11 }),
    2,
  );
  assert.equal(cylRes.ok, false);
  if (!cylRes.ok) {
    assert.equal(cylRes.error.title, 'The chamfer is as large as the circle');
    assert.match(cylRes.error.hint, /Distance/);
    assert.doesNotMatch(cylRes.error.title, /\bfillet\b/i);
  }

  // 2. Oversized chamfer on box edge -> never calls a chamfer "The fillet ..."
  const box = rectanglePart(20, 20, 10);
  const boxRes = evaluateDoc(
    withNode(box, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 12 }),
    3,
  );
  assert.equal(boxRes.ok, false);
  if (!boxRes.ok) {
    assert.doesNotMatch(boxRes.error.title, /^The fillet\b/i);
  }

  // 3. Stepped block inner top edge (4 mm tall wall) with distance=5 overflows onto adjacent face
  let stepped = rectanglePart(30, 20, 10);
  stepped = withNode(stepped, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [8, 20] });
  stepped = withNode(stepped, { kind: 'extrude', sketch: 2, from: 10, height: 4 });
  stepped = withNode(stepped, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  const stepBodies = bodiesOf(stepped);
  const innerTopEdge = stepBodies[0].mesh.edges.find(e => e.names.some(n => n.includes('n3.top') && n.includes('n3.side1')));
  assert.ok(innerTopEdge);
  const stepRes = evaluateDoc(
    withNode(stepped, { kind: 'chamfer', parent: { node: 4, side: 'solid' }, edges: [innerTopEdge.names[0]], distance: 5 }),
    4,
  );
  assert.equal(stepRes.ok, false);
  if (!stepRes.ok) {
    if (stepRes.error.code === 'CONTACT_LEAVES_FACE') {
      assert.equal(stepRes.error.title, 'The chamfer runs off its faces');
    }
    assert.doesNotMatch(stepRes.error.title, /^The fillet\b/i);
  }
});
