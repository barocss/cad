// #2173 Part 1: Verify NodeEditor surfaces Plane Attachment status & 1-click "Use fixed plane" recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { detachNodeToFixedPlane, inspectPlaneAttachment } from '@barocss/cad-model/engine';

const nodeEditorSrc = readFileSync(resolve(process.cwd(), 'src/ui/NodeEditor.tsx'), 'utf8');

test('NodeEditor exposes plane attachment inspection and explicit Use fixed plane recovery actions', () => {
  assert.match(nodeEditorSrc, /inspectPlaneAttachment/);
  assert.match(nodeEditorSrc, /detachNodeToFixedPlane/);
  assert.match(nodeEditorSrc, /data-plane-attachment-status=/);
  assert.match(nodeEditorSrc, /data-action="use-fixed-plane"/);
  assert.match(nodeEditorSrc, /Use fixed plane/);
  assert.match(nodeEditorSrc, /data-action="rebind-xy-plane"/);
});

test('Studio plane attachment workflow detects suppressed upstream plane and freezes cleanly with cached plane', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, {
    kind: 'offset-plane',
    source: { kind: 'face', parent: { node: 1, side: 'solid' }, faces: ['n1.top'] },
    offset: 8,
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [10, 10],
    radius: 3,
    planeRef: 2,
    plane: { origin: [0, 0, 18], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });

  const brokenDoc: StudioDoc = {
    ...doc,
    nodes: doc.nodes.map((n, i) => (i === 2 ? { ...n, suppressed: true } : n)),
  };
  const diag = inspectPlaneAttachment(brokenDoc, 3);
  assert.ok(diag);
  assert.equal(diag.status, 'suppressed-plane-ref');
  assert.equal(diag.canFreezeFixedPlane, true);
  assert.deepEqual(diag.fallbackPlane?.origin, [0, 0, 18]);

  const detached = detachNodeToFixedPlane(brokenDoc, 3);
  assert.ok('doc' in detached);
  assert.equal((detached.doc.nodes[3] as { planeRef?: number }).planeRef, undefined);
  assert.deepEqual((detached.doc.nodes[3] as { plane?: { origin: number[] } }).plane?.origin, [0, 0, 18]);
});
