import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { emptyDoc, rectanglePart, withNode } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { deleteFeature, deleteFeatures, featureDependents } from '../src/chat/features';
import { splitStep } from '../src/app/sweepChainOps';
import { publishComponentElement } from '../src/assembly';
import { deriveSketchFromPublished, inspectDerivedSketchLinks } from '../src/sketch';
import { withIds } from '../src/doc/ids';
import type { SketchNode } from '../src/doc/types';

test('dependents: what is built on a feature, directly, through others and by naming its edges', () => {
  let doc = rectanglePart(32, 32, 8);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [16, 16], radius: 3 });
  doc = withNode(doc, { kind: 'chamfer', parent: { node: 2, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 1 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [50, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 4, height: 5 });
  assert.deepEqual(featureDependents(doc, 1), [2, 3]);
  assert.deepEqual(featureDependents(doc, 2), [3]);
  assert.deepEqual(featureDependents(doc, 5), []);
  assert.ok('error' in deleteFeature(doc, 1), 'refused alone');
  const r = deleteFeatures(doc, [1, ...featureDependents(doc, 1)]);
  assert.ok('doc' in r);
  assert.deepEqual(r.doc.nodes.map(n => n.kind), ['sketch', 'extrude'], 'the other block stays');
});

test('reorder: a step moves past one it does not depend on, names kept (A1); not before what it is built on', async () => {
  const { moveFeature } = await import('../src/chat/features');
  const { evaluateDoc } = await import('../src/engine/evaluate');
  let doc = rectanglePart(32, 32, 8);                                                                              // 0, 1
  doc = withNode(doc, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 1 }); // 2
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [50, 10] });                      // 3
  doc = withNode(doc, { kind: 'extrude', sketch: 3, height: 5 });                                                   // 4
  const vols = (d: typeof doc) => { const r = evaluateDoc(d, 1); assert.ok(r.ok); return r.bodies.map(b => Math.round(b.volume!)).sort((a, b) => a - b); };
  const before = vols(doc);
  const once = moveFeature(doc, 4, -1);
  assert.ok('doc' in once);
  assert.deepEqual(once.doc.nodes.map(n => n.kind), ['sketch', 'extrude', 'sketch', 'extrude', 'chamfer'], 'the block with its sketch before the chamfer');
  const twice = moveFeature(once.doc, 3, -1);
  assert.ok('doc' in twice);
  const ch = twice.doc.nodes[4] as { parent: { node: number }; edges: string[] };
  assert.deepEqual([ch.parent.node, ch.edges[0]], [3, 'n1.side0|n1.top'], 'the chamfer follows its plate by its new number; the edge keeps its name');
  assert.deepEqual(twice.doc.nodes.map(n => n.id), ['n3', 'n4', 'n0', 'n1', 'n2'], 'each feature keeps its id');
  assert.deepEqual(vols(twice.doc), before);
  assert.match((moveFeature(doc, 2, -1) as { error: string }).error, /built on/);
  assert.match((moveFeature(doc, 1, 1) as { error: string }).error, /built on/);
});

test('#4145 renumber & graph: extrude/revolve/hole fromObject/to boundaries and sketch.derivedLink.targetPlaneRef survive upstream deleteFeature and block deleting referenced plane', () => {
  const assertStrictEval = (doc: ReturnType<typeof emptyDoc>, label: string) => {
    const res = evaluateDoc(doc, 2);
    assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.error}`);
    const breps = partBreps(doc);
    assert.ok(Array.isArray(breps), `${label}: ${!Array.isArray(breps) ? breps.error : ''}`);
    if (Array.isArray(breps)) {
      assert.ok(breps.length > 0, `${label}: expected >= 1 solid brep`);
      for (const b of breps) {
        const chk = checkBrep(b.brep, { strict: true });
        assert.deepEqual(chk.issues, [], `${label}: strict B-Rep failed: ${JSON.stringify(chk.issues)}`);
      }
    }
  };

  // 1a. extrude with fromObject.planeRef & to.planeRef + to.constructPoint + to.target
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [100, 100], max: [110, 110] }); // 0 (deleted)
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 5 }); // 1 (deleted)
  doc = withNode(doc, { kind: 'offset-plane', source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }, offset: 5 }); // 2 -> 0
  doc = withNode(doc, { kind: 'offset-plane', source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }, offset: 25 }); // 3 -> 1
  doc = withNode(doc, { kind: 'skeleton', points: [[15, 15, 30], [15, 15, 40]], segments: [[0, 1]] }); // 4 -> 2
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }); // 5 -> 3
  doc = withNode(doc, { kind: 'extrude', sketch: 5, fromObject: { planeRef: 2 }, to: { planeRef: 3 } }); // 6 -> 4
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [20, 20] }); // 7 -> 5
  doc = withNode(doc, { kind: 'extrude', sketch: 7, fromObject: { planeRef: 2 }, to: { constructPoint: { node: 4, point: 0 } } }); // 8 -> 6
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [80, 20] }); // 9 -> 7
  doc = withNode(doc, { kind: 'extrude', sketch: 9, height: 15 }); // 10 -> 8 (stop target)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [62, 2], max: [78, 18], plane: { origin: [0, 0, -5], normal: [0, 0, 1], xAxis: [1, 0, 0] } }); // 11 -> 9
  doc = withNode(doc, { kind: 'extrude', sketch: 11, to: { target: { node: 10, side: 'solid' } } }); // 12 -> 10
  // hole with fromObject.planeRef + to.constructPoint
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 6, side: 'solid' },
    center: [30, 15],
    radius: 3,
    fromObject: { planeRef: 3 },
    to: { constructPoint: { node: 4, point: 0 } },
  }); // 13 -> 11
  // revolve with fromObject.planeRef + to.planeRef
  doc = withNode(doc, {
    kind: 'offset-plane',
    source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    offset: 0,
  }); // 14 -> 12 (reference plane containing Y axis for revolve)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [10, -50], max: [18, -40] }); // 15 -> 13
  doc = withNode(doc, {
    kind: 'revolve',
    sketch: 15,
    axis: 'y',
    origin: [0, 0],
    fromObject: { planeRef: 14 },
    to: { constructPoint: { node: 4, point: 0 } },
  }); // 16 -> 14

  const del = deleteFeature(doc, 1);
  assert.ok('doc' in del, `expected deleteFeature(doc, 1) to succeed, got: ${'error' in del ? del.error : ''}`);
  const next = del.doc;
  const exPlane = next.nodes[4] as { fromObject?: { planeRef?: number }; to?: { planeRef?: number } };
  assert.equal(exPlane.fromObject?.planeRef, 0);
  assert.equal(exPlane.to?.planeRef, 1);
  const exPt = next.nodes[6] as { fromObject?: { planeRef?: number }; to?: { constructPoint?: { node: number; point?: number } } };
  assert.equal(exPt.fromObject?.planeRef, 0);
  assert.deepEqual(exPt.to?.constructPoint, { node: 2, point: 0 });
  const exTarget = next.nodes[10] as { to?: { target?: { node: number; side: string } } };
  assert.deepEqual(exTarget.to?.target, { node: 8, side: 'solid' });
  const holeNode = next.nodes[11] as { fromObject?: { planeRef?: number }; to?: { constructPoint?: { node: number; point?: number } } };
  assert.equal(holeNode.fromObject?.planeRef, 1);
  assert.deepEqual(holeNode.to?.constructPoint, { node: 2, point: 0 });
  const revNode = next.nodes[14] as { fromObject?: { planeRef?: number }; to?: { constructPoint?: { node: number; point?: number } } };
  assert.equal(revNode.fromObject?.planeRef, 12);
  assert.deepEqual(revNode.to?.constructPoint, { node: 2, point: 0 });

  // Evaluate trimmed extrude-only doc strictly to confirm exact B-Rep validity post-renumber
  const evalDocSubset = withIds({ ...emptyDoc(), nodes: next.nodes.slice(0, 11) });
  assertStrictEval(evalDocSubset, 'extrude boundaries post-deleteFeature');
  // Also confirm hole referencing planeRef cannot delete its referenced plane
  assert.ok('error' in deleteFeature(next, 1), 'referenced planeRef used by extrude/hole must refuse direct deletion');

  // 2. sketch.derivedLink.targetPlaneRef: remaps on unrelated upstream delete AND blocks deleting referenced plane
  let pcbDoc = withIds({
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
    ],
  });
  pcbDoc = publishComponentElement(pcbDoc, {
    id: 'pub_pcb_mounts',
    name: 'PCB Mounts',
    kind: 'sketch',
    targetRef: 'n0',
  }).doc;

  let targetDoc = emptyDoc();
  targetDoc = withNode(targetDoc, { kind: 'sketch', profile: 'rectangle', min: [100, 100], max: [110, 110] }); // 0 (deleted)
  targetDoc = withNode(targetDoc, { kind: 'extrude', sketch: 0, height: 5 }); // 1 (deleted)
  targetDoc = withNode(targetDoc, {
    kind: 'offset-plane',
    source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    offset: 15,
  }); // 2 -> 0
  const derived = deriveSketchFromPublished({
    targetDoc,
    sourceComponentId: 'pcb',
    sourceDoc: pcbDoc,
    publishedId: 'pub_pcb_mounts',
    targetPlaneRef: 2,
  });
  targetDoc = derived.doc;
  const derivedNodeBefore = targetDoc.nodes[derived.nodeIndex] as SketchNode;
  assert.equal(derivedNodeBefore.derivedLink?.targetPlaneRef, 2);

  // B-2: Deleting referenced construction plane (node 2) MUST be refused because derivedLink depends on it
  const blockedPlaneDel = deleteFeature(targetDoc, 2);
  assert.ok('error' in blockedPlaneDel, 'deleting targetPlaneRef referenced by derived sketch must be refused');

  // B-1: Deleting unrelated upstream feature (node 1, also removes its sketch 0) shifts 2 -> 0 cleanly
  const shiftedDerived = deleteFeature(targetDoc, 1);
  assert.ok('doc' in shiftedDerived, `deleting unrelated upstream feature should succeed: ${'error' in shiftedDerived ? shiftedDerived.error : ''}`);
  const derivedNodeAfter = shiftedDerived.doc.nodes[1] as SketchNode;
  assert.equal(derivedNodeAfter.kind, 'sketch');
  assert.equal(derivedNodeAfter.derivedLink?.targetPlaneRef, 0);
  const inspected = inspectDerivedSketchLinks(shiftedDerived.doc, { pcb: pcbDoc });
  assert.equal(inspected.length, 1);
  assert.equal(inspected[0].status, 'up-to-date');
});

test('#4153 renumber & graph: sweep tee branch childSweepNode and parentBranch.sweepNode remap on deleteFeature, block deleting parent sweep, and clear dangling childSweepNode on child delete', () => {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [100, 100], max: [110, 110] }); // 0 (deleted)
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 5 }); // 1 (deleted)
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 }); // 2 -> 0
  doc = withNode(doc, { kind: 'sweep', sketch: 2, path: [{ kind: 'straight', length: 80 }] }); // 3 -> 1

  const branched = splitStep(doc, 3, 0, { atDistance: 30, toward: 'y', angleDeg: 90, stubLength: 45 });
  assert.ok('doc' in branched, `splitStep failed: ${'error' in branched ? branched.error : ''}`);
  const bDoc = branched.doc;
  const parentBefore = bDoc.nodes[3] as { kind: 'sweep'; path: Array<{ kind: string; branch?: { childSweepNode?: number } }> };
  const childBefore = bDoc.nodes[5] as { kind: 'sweep'; parentBranch?: { sweepNode: number; stepIndex: number } };
  assert.equal(parentBefore.path[0].branch?.childSweepNode, 5);
  assert.equal(childBefore.parentBranch?.sweepNode, 3);

  // Case B: Deleting parent sweep (3) MUST be refused because child branch sweep (5) depends on it
  const blockedParentDel = deleteFeature(bDoc, 3);
  assert.ok('error' in blockedParentDel, 'deleting parent sweep referenced by child parentBranch.sweepNode must be refused');
  assert.ok(featureDependents(bDoc, 3).includes(5), 'featureDependents(3) must include child branch sweep 5');

  // Case A: Deleting unrelated upstream feature (1) shifts 2->0, 3->1, 4->2, 5->3
  const shifted = deleteFeature(bDoc, 1);
  assert.ok('doc' in shifted, `deleting unrelated upstream feature failed: ${'error' in shifted ? shifted.error : ''}`);
  const parentAfter = shifted.doc.nodes[1] as { kind: 'sweep'; sketch: number; path: Array<{ kind: string; branch?: { childSweepNode?: number } }> };
  const childAfter = shifted.doc.nodes[3] as { kind: 'sweep'; sketch: number; parentBranch?: { sweepNode: number; stepIndex: number } };
  assert.equal(parentAfter.sketch, 0);
  assert.equal(parentAfter.path[0].branch?.childSweepNode, 3);
  assert.equal(childAfter.sketch, 2);
  assert.equal(childAfter.parentBranch?.sweepNode, 1);

  const evalShifted = evaluateDoc(shifted.doc, 1);
  assert.equal(evalShifted.ok, true, evalShifted.ok ? '' : JSON.stringify(evalShifted.error));

  // Case C: Deleting child branch sweep (3) succeeds cleanly and clears dangling childSweepNode on parent sweep (1)
  const delChild = deleteFeature(shifted.doc, 3);
  assert.ok('doc' in delChild, `deleting child branch sweep failed: ${'error' in delChild ? delChild.error : ''}`);
  const parentCleaned = delChild.doc.nodes[1] as { kind: 'sweep'; path: Array<{ kind: string; branch?: { childSweepNode?: number } }> };
  assert.equal(parentCleaned.path[0].branch?.childSweepNode, undefined, 'dangling childSweepNode must be stripped when child branch is deleted');
});
