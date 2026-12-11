import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDoc } from '../src/engine/evaluate';
import { withNode } from '../src/doc/graph';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { commands, type Ctx } from '../src/app/commands';
import { editCommand } from '../src/app/editCommand';
import { editFields } from '../src/app/editFields';
import { featureLabel } from '../src/doc/labels';

const EMPTY_SELECTION = { faces: [], edges: [], bodies: [] };

function makeTwoSheetDoc(): StudioDoc {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 12], plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });
  doc = withNode(doc, { kind: 'offset-surface', version: 1, parent: { node: 1, side: 'solid' }, faces: ['n1.top'], distance: 0 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 12], plane: { origin: [0, 26, 18], normal: [0, 1, 0], xAxis: [1, 0, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 3, height: 8 });
  doc = withNode(doc, { kind: 'offset-surface', version: 1, parent: { node: 4, side: 'solid' }, faces: ['n4.bottom'], distance: 0 });
  return doc;
}

test('Surface -> Create -> Blend Surface command builds G1/G2 sheets with 3D bulge handles & live editing (#2678)', () => {
  const cmd = commands.find(c => c.id === 'blend-surface');
  assert.ok(cmd, 'blend-surface command registered');

  const baseDoc = makeTwoSheetDoc();
  const baseEval = evaluateDoc(baseDoc, 0);
  assert.equal(baseEval.ok, true, baseEval.ok ? '' : JSON.stringify(baseEval.error));
  if (!baseEval.ok) return;

  const idxA = baseEval.bodies.findIndex(b => b.ref?.node === 2);
  const idxB = baseEval.bodies.findIndex(b => b.ref?.node === 5);
  assert.ok(idxA >= 0 && idxB >= 0, 'both open sheet bodies evaluated');

  const edgeA = baseEval.bodies[idxA].mesh.edges.findIndex(e => Math.abs((e.a[1] + e.b[1]) / 2 - 6) < 0.1 || Math.abs((e.a[1] + e.b[1]) / 2 - 12) < 0.1);
  const edgeB = baseEval.bodies[idxB].mesh.edges.findIndex(e => Math.abs((e.a[2] + e.b[2]) / 2 - 12) < 0.1 || Math.abs((e.a[2] + e.b[2]) / 2 - 18) < 0.1);
  assert.ok(edgeA >= 0 && edgeB >= 0, 'found boundary edges on both sheets');

  // 1. Pre-select both edges -> available immediately with both A & B populated!
  const ctx: Ctx = {
    doc: baseDoc,
    bodies: baseEval.bodies,
    selection: {
      ...EMPTY_SELECTION,
      edges: [
        { body: idxA, edge: edgeA },
        { body: idxB, edge: edgeB },
      ],
    },
  };
  assert.equal(cmd.available(ctx).ok, true);
  const defaults = cmd.defaults(ctx);
  assert.ok(String(defaults.a).length > 0 && String(defaults.b).length > 0, 'auto-paired Side A and Side B');
  assert.equal(defaults.continuity, 'g1');

  // 2. 3D handles exist for bulge1 and bulge2 in G1/G2 mode and disappear in G0 mode
  const handlesG1 = cmd.handles?.(ctx, defaults) ?? [];
  assert.equal(handlesG1.length, 2);
  assert.deepEqual(handlesG1.map(h => h.key), ['bulge1', 'bulge2']);
  const handlesG0 = cmd.handles?.(ctx, { ...defaults, continuity: 'g0' }) ?? [];
  assert.equal(handlesG0.length, 0);

  // 3. Build G2 blend surface and evaluate
  const nextDoc = cmd.build(ctx, { ...defaults, continuity: 'g2', bulge1: 1.2, bulge2: 0.8 });
  const blendIdx = nextDoc.nodes.length - 1;
  const blendNode = nextDoc.nodes[blendIdx];
  assert.equal(blendNode.kind, 'blend-surface');
  assert.equal(featureLabel(blendNode, blendIdx, nextDoc.nodes), 'Blend surface G2');

  const res = evaluateDoc(nextDoc, 0);
  assert.equal(res.ok, true, res.ok ? '' : JSON.stringify(res.error));
  if (!res.ok) return;
  const blendBody = res.bodies.find(b => b.ref?.node === blendIdx);
  assert.ok(blendBody && blendBody.mesh.faces.length >= 1, 'blend surface body evaluated');

  // 4. Live Inspector editFields + BlendSurfaceEdit history command
  const fields = editFields(nextDoc.nodes, blendIdx);
  assert.ok(fields.some(f => f.key === 'continuity'), 'continuity Inspector field present');
  assert.ok(fields.some(f => f.key === 'bulge1'), 'bulge1 Inspector field present');
  const editCmd = editCommand(blendIdx, nextDoc.nodes, nextDoc);
  assert.ok(editCmd, 'BlendSurfaceEdit command created');
  const editCtx: Ctx = { doc: nextDoc, bodies: res.bodies, selection: EMPTY_SELECTION };
  const editDefaults = editCmd.defaults(editCtx);
  assert.equal(editDefaults.continuity, 'g2');
  const editedDoc = editCmd.build(editCtx, { ...editDefaults, continuity: 'g1', bulge1: 1.5 });
  const editedEval = evaluateDoc(editedDoc, 0);
  assert.equal(editedEval.ok, true, editedEval.ok ? '' : JSON.stringify(editedEval.error));
});
