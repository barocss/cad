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

test('displayMesh keeps disjoint collinear straight edges separated by a hole distinct while merging touching collinear pieces (#6297)', () => {
  // Cut a box straight across one vertical edge with a transverse cylinder, splitting that vertical
  // edge into two disjoint collinear segments separated by the cylinder diameter (8 mm gap).
  let doc = rectanglePart(20, 20, 24);
  const boxNodeIdx = doc.nodes.length - 1;
  const cylSkIdx = doc.nodes.length;
  const invSqrt2 = 1 / Math.SQRT2;
  doc = withNode(doc, {
    kind: 'sketch',
    plane: { origin: [20, 20, 12], normal: [invSqrt2, invSqrt2, 0], xAxis: [-invSqrt2, invSqrt2, 0] },
    profile: 'circle',
    center: [0, 0],
    radius: 4,
  });
  const cylExtIdx = doc.nodes.length;
  doc = withNode(doc, { kind: 'extrude', sketch: cylSkIdx, height: 20 });
  const cylMoveIdx = doc.nodes.length;
  doc = withNode(doc, { kind: 'translate', parent: { node: cylExtIdx, side: 'solid' }, offset: [-10 * invSqrt2, -10 * invSqrt2, 0] });
  doc = withNode(doc, {
    kind: 'difference',
    parent: { node: boxNodeIdx, side: 'solid' },
    tool: { node: cylMoveIdx, side: 'solid' },
  });
  const breps = partBreps(doc);
  assert.equal(breps.length, 1);
  const baseBrep = breps[0].brep;
  const baseMesh = bodyMesh(baseBrep, 1);

  // Every straight DisplayEdge must have chord length matching nativeLength (no phantom edge spanning a hole).
  for (const e of baseMesh.edges) {
    if (e.straight && typeof e.nativeLength === 'number') {
      const chord = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
      assert.ok(
        Math.abs(chord - e.nativeLength) < 1e-6,
        `straight DisplayEdge ${e.index} (${e.names.join(',')}) chord=${chord} != nativeLength=${e.nativeLength}`,
      );
    }
  }
  const splitCorner = baseMesh.edges.filter(
    e => e.straight && Math.abs(e.a[0] - 20) < 1e-4 && Math.abs(e.a[1] - 20) < 1e-4 && Math.abs(e.b[0] - 20) < 1e-4 && Math.abs(e.b[1] - 20) < 1e-4,
  );
  assert.equal(splitCorner.length, 2, 'split vertical corner edge must stay as 2 disjoint DisplayEdges');
  // Reversing B-Rep edge order must produce the exact same split count.
  const revMesh = bodyMesh({ ...baseBrep, edges: [...baseBrep.edges].reverse() }, 1);
  assert.equal(revMesh.edges.length, baseMesh.edges.length);

  // Verify touching collinear straight edges (including out-of-order bridge piece) still merge into 1.
  const baseBox = partBreps(rectanglePart(20, 20, 10))[0].brep;
  const vEdge = baseBox.edges.find(e => {
    const p0 = baseBox.vertices.find(v => v.id === e.vertices[0])!.point;
    const p1 = baseBox.vertices.find(v => v.id === e.vertices[1])!.point;
    return Math.abs(p0[0] - 20) < 1e-6 && Math.abs(p0[1] - 20) < 1e-6 && Math.abs(p1[2] - p0[2]) > 9;
  })!;
  const pStart = baseBox.vertices.find(v => v.id === vEdge.vertices[0])!.point;
  const pEnd = baseBox.vertices.find(v => v.id === vEdge.vertices[1])!.point;
  const lerp = (t: number): [number, number, number] => [
    pStart[0] + (pEnd[0] - pStart[0]) * t,
    pStart[1] + (pEnd[1] - pStart[1]) * t,
    pStart[2] + (pEnd[2] - pStart[2]) * t,
  ];
  const makeLine = (a: [number, number, number], b: [number, number, number]) => ({
    ...vEdge.curve,
    controlPoints: [a, b],
  });
  const m1 = { id: 'v_split_1', point: lerp(0.3) };
  const m2 = { id: 'v_split_2', point: lerp(0.7) };
  const s1 = { ...vEdge, id: `${vEdge.id}_s1`, name: `${vEdge.name ?? vEdge.id}_s1`, vertices: [vEdge.vertices[0], m1.id] as [string, string], curve: makeLine(pStart, m1.point) };
  const s2 = { ...vEdge, id: `${vEdge.id}_s2`, name: `${vEdge.name ?? vEdge.id}_s2`, vertices: [m1.id, m2.id] as [string, string], curve: makeLine(m1.point, m2.point) };
  const s3 = { ...vEdge, id: `${vEdge.id}_s3`, name: `${vEdge.name ?? vEdge.id}_s3`, vertices: [m2.id, vEdge.vertices[1]] as [string, string], curve: makeLine(m2.point, pEnd) };
  const restEdges = baseBox.edges.filter(e => e.id !== vEdge.id);
  const splitEdges = [s1, s2, s3];
  const newCoedges = [...baseBox.coedges];
  const newLoops = baseBox.loops.map(loop => {
    const out: string[] = [];
    for (const cid of loop.coedges) {
      const ce = baseBox.coedges.find(c => c.id === cid)!;
      if (ce.edge !== vEdge.id) {
        out.push(cid);
        continue;
      }
      const ordered = ce.orientation === 'forward' ? splitEdges : [...splitEdges].reverse();
      const idx = newCoedges.findIndex(c => c.id === cid);
      newCoedges.splice(idx, 1);
      for (const se of ordered) {
        const sc = { ...ce, id: `${cid}_${se.id}`, edge: se.id };
        newCoedges.push(sc);
        out.push(sc.id);
      }
    }
    return { ...loop, coedges: out };
  });
  const splitBoxBrep = {
    ...baseBox,
    vertices: [...baseBox.vertices, m1, m2],
    // Insert [s1, s3, s2] so the middle bridge arrives last.
    edges: [s1, s3, s2, ...restEdges],
    coedges: newCoedges,
    loops: newLoops,
  };
  const mergedBoxMesh = bodyMesh(splitBoxBrep, 1);
  assert.equal(mergedBoxMesh.edges.length, 12, 'contiguous out-of-order collinear straight segments must still fuse into 1');
  const fused = mergedBoxMesh.edges.find(e => e.names.includes(s1.name) && e.names.includes(s2.name) && e.names.includes(s3.name));
  assert.ok(fused, 'all 3 touching straight pieces must merge into one DisplayEdge');
  assert.ok(Math.abs((fused.nativeLength ?? 0) - 10) < 1e-6);
});
