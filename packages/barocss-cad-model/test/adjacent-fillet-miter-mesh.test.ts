import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function adjacentFilletDoc(filletExtra: Record<string, unknown> = {}) {
  let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 20 });
  d = withNode(d, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [30, 20], radius: 8 });
  d = withNode(d, {
    kind: 'fillet',
    parent: { node: 2, side: 'solid' },
    edges: ['n1.side0|n1.top', 'n1.side1|n1.top'],
    radius: 3,
    ...filletExtra,
  } as Parameters<typeof withNode>[1]);
  return d;
}

test('3D displayMesh keeps adjacent perpendicular fillet faces separate and strokes the full corner miter crease (#1172)', () => {
  for (const [label, extra, expectedMiterNames] of [
    ['circular', {}, ['n3.face#1|n3.face#2#1', 'n3.face#1|n3.face#2#2']],
    ['conic', { section: { kind: 'conic', rho: 0.6 } }, ['n3.face#3|n3.face#4#1', 'n3.face#3|n3.face#4#11']],
  ] as const) {
    const res = evaluateDoc(adjacentFilletDoc(extra), 0);
    assert.equal(res.ok, true, `${label}: evaluation failed`);
    const mesh = res.bodies[0].mesh;

    // Two perpendicular fillets must not be merged by sameNamed into one display face.
    const filletFaces = mesh.faces.filter(f => f.name.startsWith('n3.face'));
    assert.equal(filletFaces.length, 2, `${label}: expected 2 separate display faces for the 2 perpendicular fillets`);

    // The sharp corner miter edge must be present in displayMesh.edges and span from (60,0,17) to (57,3,20).
    const miterEdges = mesh.edges.filter(e => e.names.some(n => n.includes('n3.face#1|n3.face#2') || n.includes('n3.face#3|n3.face#4')));
    assert.ok(miterEdges.length >= 1, `${label}: expected 3D corner miter display edge`);
    const allNames = new Set(miterEdges.flatMap(e => e.names));
    for (const expected of expectedMiterNames) {
      assert.equal(allNames.has(expected), true, `${label}: expected miter segment ${expected} in displayMesh.edges`);
    }
    const ends = miterEdges.flatMap(e => [e.a, e.b]);
    const near = (p: readonly number[], q: readonly number[]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-2;
    assert.ok(ends.some(p => near(p, [60, 0, 17])), `${label}: 3D miter must reach (60, 0, 17)`);
    assert.ok(ends.some(p => near(p, [57, 3, 20])), `${label}: 3D miter must reach (57, 3, 20)`);

    // Smooth cylinder hole halves must still merge into one display face.
    const holeFaces = mesh.faces.filter(f => f.name.startsWith('n2.side0'));
    assert.equal(holeFaces.length, 1, `${label}: smooth hole cylinder halves must remain merged`);
  }
});
