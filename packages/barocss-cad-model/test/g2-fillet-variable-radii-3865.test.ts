import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultCadCommandRegistry } from '../src/commands/commandRegistry';
import { exportDocumentToCommandScript } from '../src/commands/commandScript';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';
import { FilletNodeSchema } from '../src/schema/nodes';

function makeBoxDoc() {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 25 });
  return doc;
}

test('#3865 cad-model fillet node supports continuity: "g2", edgeRadii, corner: "g2", setback, schema, labels, and commands', () => {
  const base = makeBoxDoc();
  const baseEv = evaluateDoc(base, 1);
  assert.ok(baseEv.ok);
  const boxId = base.nodes[1].id ?? 'n2';

  // 1. G2 continuity on planar edge
  const g2Doc = withNode(base, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: [`${boxId}.side0|${boxId}.top`],
    radius: 3,
    continuity: 'g2',
  });
  const g2Idx = g2Doc.nodes.length - 1;
  assert.equal(FilletNodeSchema.safeParse(g2Doc.nodes[g2Idx]).success, true);
  assert.equal(featureLabel(g2Doc.nodes[g2Idx], g2Idx, g2Doc.nodes), 'Fillet R3 G2');
  const g2Ev = evaluateDoc(g2Doc, 1);
  assert.ok(g2Ev.ok, g2Ev.ok ? '' : JSON.stringify(g2Ev.error));
  assert.ok(typeof g2Ev.bodies[0].volume === 'number' && g2Ev.bodies[0].volume < 40 * 40 * 25);

  // 2. Per-edge variable radii [3, 6, 4] + corner: 'g2' + setback: 8 mm
  const cornerEdges = [
    `${boxId}.side0|${boxId}.top`,
    `${boxId}.side1|${boxId}.top`,
    `${boxId}.side0|${boxId}.side1`,
  ];
  const reg = createDefaultCadCommandRegistry();
  const cmdRes = reg.execute({ doc: base }, 'fillet', {
    edges: cornerEdges,
    edgeRadii: [3, 6, 4],
    corner: 'g2',
    setback: 8,
  });
  assert.equal(cmdRes.ok, true, cmdRes.ok ? '' : JSON.stringify(cmdRes));
  const cornerDoc = cmdRes.doc!;
  const cornerIdx = cornerDoc.nodes.length - 1;
  assert.equal(FilletNodeSchema.safeParse(cornerDoc.nodes[cornerIdx]).success, true);
  assert.equal(featureLabel(cornerDoc.nodes[cornerIdx], cornerIdx, cornerDoc.nodes), 'Fillet [3, 6, 4] G2-corner');

  const cornerEv = evaluateDoc(cornerDoc, 1);
  assert.ok(cornerEv.ok, cornerEv.ok ? '' : JSON.stringify(cornerEv.error));
  assert.ok(typeof cornerEv.bodies[0].volume === 'number' && cornerEv.bodies[0].volume > 0);

  // CommandScript export preserves edgeRadii, corner, setback
  const exported = exportDocumentToCommandScript(cornerDoc);
  const filletCmd = exported.script.commands.find(c => c.id === 'fillet');
  assert.ok(filletCmd);
  assert.deepEqual(filletCmd.params?.edgeRadii, [3, 6, 4]);
  assert.equal(filletCmd.params?.corner, 'g2');
  assert.equal(filletCmd.params?.setback, 8);

  // 3. Mismatched edgeRadii rejected cleanly by command registry
  const badRes = reg.execute({ doc: base }, 'fillet', {
    edges: cornerEdges,
    edgeRadii: [3, 6],
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.refusal?.code, 'EDGE_RADII_LENGTH_MISMATCH');

  // 4. Curved cylinder rim with continuity: 'g2' refuses explicitly without silent G1 fallback
  let cylDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 });
  cylDoc = withNode(cylDoc, { kind: 'extrude', sketch: 0, height: 20 });
  const cylId = cylDoc.nodes[1].id ?? 'n2';
  cylDoc = withNode(cylDoc, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: [`${cylId}.side0#1|${cylId}.top`],
    radius: 2,
    continuity: 'g2',
  });
  const cylEv = evaluateDoc(cylDoc, 1);
  assert.equal(cylEv.ok, false, 'G2 continuity on curved cylinder rim must refuse without G1 fallback');
  if (!cylEv.ok) {
    assert.equal(cylEv.error.diagnostic?.diagnosticCode, 'G2_FILLET_UNSUPPORTED_TOPOLOGY');
  }
});
