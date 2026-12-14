// #2173 Part 1: Model-layer Merge Alias resolution, Split Neighborhood disambiguation, and Fixed-Plane Repair.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { BrepLineageTable } from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart, type BodyResult } from '../src/engine/evaluate';
import { matchSignature, type Signature } from '../src/engine/rematch';
import {
  extractFaceAdjacencyFromBody,
  resolveRematchViaLineage,
  resolveVerifyViaLineage,
} from '../src/engine/lineageResolve';
import {
  detachNodeToFixedPlane,
  inspectPlaneAttachment,
  rebindSketchPlaneRef,
} from '../src/engine/planeRepair';

function stubBodyWithEdges(edgeNames: readonly string[], lineage?: BrepLineageTable): BodyResult {
  return {
    key: 'b1',
    family: 'planar',
    lineage,
    mesh: {
      positions: new Float32Array(),
      normals: new Float32Array(),
      indices: new Uint32Array(),
      faces: [],
      edges: edgeNames.map(name => ({
        a: [0, 0, 0],
        b: [1, 0, 0],
        straight: true,
        names: [name],
      })),
    },
  } as unknown as BodyResult;
}

test('#2173 resolveRematchViaLineage & resolveVerifyViaLineage resolve absorbed edges via merge alias table', () => {
  const afterLineage: BrepLineageTable = {
    version: 1,
    entries: [
      {
        opId: 'n3',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['n1.top', 'n2.top'],
        relation: 'merged',
        targetEntityIds: ['n1.top'],
      },
    ],
  };

  const edgeSig: Signature = { kind: 'line', at: [10, 0, 10], dir: [1, 0, 0], size: 10 };
  const afterEdgeSig: Signature = { kind: 'line', at: [25, 0, 10], dir: [1, 0, 0], size: 20 };
  const candidates = new Map<string, Signature>([
    ['n1.side0|n1.top', afterEdgeSig],
    ['n1.side2|n1.top', { kind: 'line', at: [10, 0, 10], dir: [0, 1, 0], size: 10 }],
  ]);

  const rematched = resolveRematchViaLineage(
    undefined,
    afterLineage,
    'n2.top|n1.side0',
    edgeSig,
    candidates,
    true,
    false,
    matchSignature,
  );
  assert.deepEqual(rematched, { kind: 'resolved', match: 'n1.side0|n1.top' });

  const body = stubBodyWithEdges(['n1.side0|n1.top'], afterLineage);
  const verified = resolveVerifyViaLineage([body], 'n2.top|n1.side0', edgeSig, candidates, true, matchSignature);
  assert.equal(verified, 'n1.side0|n1.top');
});

test('#2173 resolveRematchViaLineage uses adjacent-face neighborhood when split pieces swap numbering and centroids cross', () => {
  const beforeLineage: BrepLineageTable = {
    version: 1,
    entries: [
      { opId: 'n2', entityKind: 'face', opKind: 'difference', sourceEntityIds: ['n1.top'], relation: 'split', targetEntityIds: ['n1.top#1', 'n1.top#2'] },
    ],
  };
  // After edit: numbering flips (#1 <-> #2) AND a third piece #3 appears so identical-set preservation does not trigger,
  // while geometric centroid of #2 (old #1) shifted closer to old #2!
  const afterLineage: BrepLineageTable = {
    version: 1,
    entries: [
      { opId: 'n2', entityKind: 'face', opKind: 'difference', sourceEntityIds: ['n1.top'], relation: 'split', targetEntityIds: ['n1.top#1', 'n1.top#2', 'n1.top#3'] },
    ],
  };

  // Before: n1.top#1 touches side_west + side_front; n1.top#2 touches side_east + side_front.
  const beforeBody = stubBodyWithEdges([
    'n1.top#1|n1.side_west',
    'n1.top#1|n1.side_front',
    'n1.top#1|n2.slot_left',
    'n1.top#2|n1.side_east',
    'n1.top#2|n1.side_front',
    'n1.top#2|n2.slot_right',
  ], beforeLineage);

  // After: n1.top#2 is now the one touching side_west (old #1!), while n1.top#1 touches side_east.
  const afterBody = stubBodyWithEdges([
    'n1.top#2|n1.side_west',
    'n1.top#2|n1.side_front',
    'n1.top#2|n2.slot_left',
    'n1.top#1|n1.side_east',
    'n1.top#1|n1.side_front',
    'n1.top#1|n2.slot_right',
    'n1.top#3|n2.slot_left',
    'n1.top#3|n2.slot_right',
  ], afterLineage);

  const adj = extractFaceAdjacencyFromBody(beforeBody);
  assert.ok(adj.get('n1.top#1')?.has('n1.side_west'));

  const oldSig: Signature = { kind: 'plane', at: [5, 5, 10], dir: [0, 0, 1], size: 40 };
  // Deliberately place n1.top#1 (wrong piece!) closer to oldSig.at than n1.top#2 (correct neighborhood!).
  const candidates = new Map<string, Signature>([
    ['n1.top#1', { kind: 'plane', at: [6, 5, 10], dir: [0, 0, 1], size: 40 }],
    ['n1.top#2', { kind: 'plane', at: [40, 5, 10], dir: [0, 0, 1], size: 40 }],
    ['n1.top#3', { kind: 'plane', at: [25, 5, 10], dir: [0, 0, 1], size: 10 }],
  ]);

  const res = resolveRematchViaLineage(
    beforeLineage,
    afterLineage,
    'n1.top#1',
    oldSig,
    candidates,
    false,
    false,
    matchSignature,
    { beforeBody, afterBody },
  );
  assert.deepEqual(res, { kind: 'resolved', match: 'n1.top#2' });
});

test('#2173 inspectPlaneAttachment, detachNodeToFixedPlane, and rebindSketchPlaneRef recover sketches and offset planes cleanly', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, {
    kind: 'offset-plane',
    source: { kind: 'face', parent: { node: 1, side: 'solid' }, faces: ['n1.top'] },
    offset: 5,
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [10, 10],
    radius: 3,
    planeRef: 2,
  });

  // 1. Healthy sketch attached to offset plane evaluates plane at z=15.
  const healthySketch = inspectPlaneAttachment(doc, 3);
  assert.ok(healthySketch);
  assert.equal(healthySketch.status, 'ok');
  assert.equal(healthySketch.canFreezeFixedPlane, true);
  assert.ok(healthySketch.fallbackPlane);
  assert.ok(Math.abs(healthySketch.fallbackPlane.origin[2] - 15) < 1e-6);

  // 2. Detaching sketch to fixed plane preserves z=15 world plane and clears planeRef.
  const detachedSketch = detachNodeToFixedPlane(doc, 3);
  assert.ok('doc' in detachedSketch);
  assert.ok(Math.abs(detachedSketch.plane.origin[2] - 15) < 1e-6);
  const sketchAfter = detachedSketch.doc.nodes[3];
  assert.equal(sketchAfter.kind, 'sketch');
  assert.equal(sketchAfter.planeRef, undefined);
  assert.ok(sketchAfter.plane && Math.abs(sketchAfter.plane.origin[2] - 15) < 1e-6);

  // Evaluate detached doc + boss extrusion to confirm geometry still builds at z=15!
  const withBoss = withNode(detachedSketch.doc, { kind: 'extrude', sketch: 3, height: 4 });
  const ev = evaluatePart(withBoss, 1);
  assert.ok(ev.ok, JSON.stringify(!ev.ok && ev.error));

  // 3. Suppressing the construction plane flags suppressed-plane-ref and refuses to guess when no cached plane exists.
  const suppressedDoc: StudioDoc = {
    ...doc,
    nodes: doc.nodes.map((n, i) => (i === 2 ? { ...n, suppressed: true } : n)),
  };
  const broken = inspectPlaneAttachment(suppressedDoc, 3);
  assert.ok(broken);
  assert.equal(broken.status, 'suppressed-plane-ref');
  assert.equal(broken.canFreezeFixedPlane, false);
  const refused = detachNodeToFixedPlane(suppressedDoc, 3);
  assert.ok('error' in refused, 'refuses to guess a nearby parallel face without cached/explicit plane');

  // With an explicit last-known plane, detachment succeeds cleanly!
  const recovered = detachNodeToFixedPlane(suppressedDoc, 3, healthySketch.fallbackPlane);
  assert.ok('doc' in recovered);
  assert.equal(recovered.doc.nodes[3].kind, 'sketch');
  assert.equal((recovered.doc.nodes[3] as { planeRef?: number }).planeRef, undefined);

  // 4. Face-backed offset-plane detaches to explicit `{ source: { kind: 'plane', plane }, offset: 0 }`.
  const detachedOffset = detachNodeToFixedPlane(doc, 2);
  assert.ok('doc' in detachedOffset);
  const offNode = detachedOffset.doc.nodes[2];
  assert.equal(offNode.kind, 'offset-plane');
  assert.equal(offNode.source.kind, 'plane');
  assert.equal(offNode.offset, 0);
  assert.ok(Math.abs(offNode.source.plane.origin[2] - 15) < 1e-6);

  // 5. Rebinding sketch to another valid construction plane works and rejects suppressed targets.
  const docWithSecondPlane: StudioDoc = {
    ...doc,
    nodes: [
      doc.nodes[0],
      doc.nodes[1],
      doc.nodes[2],
      { kind: 'offset-plane', source: { kind: 'plane', plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } }, offset: 0 },
      { kind: 'sketch', profile: 'circle', center: [5, 5], radius: 2, planeRef: 2 },
    ],
  };
  const rebound = rebindSketchPlaneRef(docWithSecondPlane, 4, 3);
  assert.ok('doc' in rebound);
  assert.equal((rebound.doc.nodes[4] as { planeRef?: number }).planeRef, 3);
  const badRebind = rebindSketchPlaneRef(suppressedDoc, 3, 2);
  assert.ok('error' in badRebind);
});

test('#3673-4: extractFaceAdjacencyFromBody reuses WeakMap cache per BodyResult and respects split-face merge aliases', () => {
  const lineage: BrepLineageTable = {
    version: 1,
    entries: [
      {
        opId: 'u1',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['n1.top#2', 'n2.top'],
        relation: 'merged',
        targetEntityIds: ['n2.top'],
      },
    ],
  };
  const body = stubBodyWithEdges(['n1.side_west|n1.top#2', 'n1.side_east|n2.top'], lineage);
  const first = extractFaceAdjacencyFromBody(body);
  const second = extractFaceAdjacencyFromBody(body);
  assert.strictEqual(first, second, 'repeated calls on the same BodyResult must return cached adjacency map');
  assert.ok(first.get('n1.side_west')?.has('n2.top'), 'split-face alias n1.top#2 -> n2.top must be preserved');

  const otherBody = stubBodyWithEdges(['n1.side_west|n2.top'], lineage);
  const third = extractFaceAdjacencyFromBody(otherBody);
  assert.notStrictEqual(first, third, 'distinct BodyResult must not share cached map');
});
