import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { bodyMesh } from '../src/engine/mesh';
import { cylinderPart, rectanglePart, withNode } from '../src/engine/doc';
import { edgeChain } from '../src/app/edgeChain';

test('a double-click chain runs round a rounded rim and stops at sharp corners', () => {
  const vertical = ['n1.side0|n1.side1', 'n1.side1|n1.side2', 'n1.side2|n1.side3', 'n1.side0|n1.side3'];
  const doc = withNode(rectanglePart(40, 20, 10), { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: vertical, radius: 4 });
  const r = evaluateDoc(doc, 1); assert.ok(r.ok);
  const m = r.bodies[0].mesh, topLine = m.edges.findIndex(e => e.straight && e.a[2] > 9.9 && e.b[2] > 9.9);
  const chain = edgeChain(m, topLine);
  assert.equal(chain.length, 8, 'four lines and four arcs round the top');
  assert.ok(chain.every(i => m.edges[i].a[2] > 9.9 && m.edges[i].b[2] > 9.9));
  // A plain box: its top edges meet at right angles, so each is a chain of one.
  const box = evaluateDoc(rectanglePart(40, 20, 10), 2); assert.ok(box.ok);
  const bm = box.bodies[0].mesh;
  assert.equal(edgeChain(bm, bm.edges.findIndex(e => e.a[2] > 9.9 && e.b[2] > 9.9)).length, 1);
});

test('displayMesh merges contiguous curved B-Rep edge chains identically regardless of edge arrival order', () => {
  // Build a chamfered cylinder intersected by a side box so circular rim arcs split into 3+ pieces
  // between the same pair of display faces; permuting brep.edges must yield identical DisplayEdge counts,
  // sequential edge indices, valid edgeOfSegment references, and identical nativeLength totals.
  let doc = cylinderPart(11, 10.5);
  doc = withNode(doc, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0#1|n1.top', 'n1.side0#2|n1.top'], distance: 0.55 });
  const spineSketch = withNode(doc, {
    kind: 'sketch',
    plane: { origin: [0, 0, -2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    profile: 'rectangle',
    min: [5, 1],
    max: [15, 7],
  });
  const spineIdx = spineSketch.nodes.length;
  const spineDoc = withNode(spineSketch, { kind: 'extrude', sketch: spineIdx - 1, height: 15 });
  const unionDoc = withNode(spineDoc, {
    kind: 'union',
    left: { node: 2, side: 'solid' },
    right: { node: spineIdx, side: 'solid' },
  });
  const breps = partBreps(unionDoc);
  assert.equal(breps.length, 1);
  const baseBrep = breps[0].brep;
  const baseMesh = bodyMesh(baseBrep, 1);
  const multiPieceCurved = baseMesh.edges.filter(e => !e.straight && e.names.length >= 3);
  assert.ok(multiPieceCurved.length >= 1, 'fixture must contain at least one >=3-piece curved DisplayEdge chain');
  const tripleNames = multiPieceCurved[0].names.slice(0, 3);
  const byName = new Map(baseBrep.edges.map(e => [e.name ?? e.id, e]));
  const otherEdges = baseBrep.edges.filter(e => !tripleNames.includes(e.name ?? e.id));
  const [eA, eB, eC] = tripleNames.map(n => byName.get(n)!);

  // Permute the 3 contiguous rim edges through all 6 orders (guaranteeing [end1, end2, bridge] hits bridge-merge)
  // plus reverse / interleaved permutations of the full B-Rep edge list.
  const permutations = [
    [eA, eB, eC, ...otherEdges],
    [eA, eC, eB, ...otherEdges],
    [eB, eA, eC, ...otherEdges],
    [eB, eC, eA, ...otherEdges],
    [eC, eA, eB, ...otherEdges],
    [eC, eB, eA, ...otherEdges],
    [...baseBrep.edges].reverse(),
    [...baseBrep.edges.filter((_, i) => i % 2 === 0), ...baseBrep.edges.filter((_, i) => i % 2 === 1)],
  ];
  const baseTotalNativeLen = baseMesh.edges.reduce((acc, e) => acc + (e.nativeLength ?? 0), 0);

  for (const edges of permutations) {
    const permuted = bodyMesh({ ...baseBrep, edges }, 1);
    assert.equal(permuted.edges.length, baseMesh.edges.length, 'DisplayEdge count must be order-independent');
    const mergedTriple = permuted.edges.find(e => tripleNames.every(n => e.names.includes(n)));
    assert.ok(mergedTriple, 'all 3 contiguous rim pieces must merge into one DisplayEdge regardless of arrival order');
    assert.ok(mergedTriple.nativeCircle, 'merged circular rim pieces must preserve nativeCircle');
    for (let i = 0; i < permuted.edges.length; i++) {
      assert.equal(permuted.edges[i].index, i, 'compacted DisplayEdge.index must stay sequential');
    }
    for (let k = 0; k < permuted.edgeOfSegment.length; k++) {
      const idx = permuted.edgeOfSegment[k];
      assert.ok(Number.isInteger(idx) && idx >= 0 && idx < permuted.edges.length, `edgeOfSegment[${k}]=${idx} out of range`);
    }
    const permTotalNativeLen = permuted.edges.reduce((acc, e) => acc + (e.nativeLength ?? 0), 0);
    assert.ok(
      Math.abs(permTotalNativeLen - baseTotalNativeLen) < 1e-6,
      `merged nativeLength total ${permTotalNativeLen} must match ${baseTotalNativeLen}`,
    );
  }
});
