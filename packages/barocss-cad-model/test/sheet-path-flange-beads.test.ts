import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import { flatPatternDxf } from '@barocss/cad-sheet';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import { checkNode } from '../src/chat/features';
import { emptyDoc, featureLabel, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart, type BodyResult } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { toPartDocument } from '../src/engine/part';
import { parseCoreModelNode, StudioDocEnvelopeSchema } from '../src/schema';

const bodiesOf = (doc: StudioDoc): BodyResult[] => {
  const r = evaluateDoc(doc, 1);
  assert.ok(r.ok, !r.ok ? r.error.detail : '');
  return (r as { bodies: BodyResult[] }).bodies;
};
const none = { faces: [], edges: [], bodies: [] };

test('sheet-path-flange and sheet-bead integrate across commands, Zod schemas, evaluation, editFields, save/load, and chat tools', async () => {
  const pathCmd = commands.find(c => c.id === 'sheet-path-flange');
  const beadCmd = commands.find(c => c.id === 'sheet-bead');
  assert.ok(pathCmd, 'sheet-path-flange command should be registered');
  assert.ok(beadCmd, 'sheet-bead command should be registered');

  // 1) Standalone sheet-path-flange via Zod schema & model evaluation
  const standaloneRaw = parseCoreModelNode({
    kind: 'sheet-path-flange',
    segments: [
      { kind: 'line', start: [0, 0], end: [40, 0] },
      { kind: 'arc', start: [40, 0], end: [60, 20], center: [40, 20], direction: 'ccw' },
      { kind: 'line', start: [60, 20], end: [60, 50] },
    ],
    side: 'left',
    width: 18,
    height: 16,
    angle: 90,
    thickness: 1.5,
    bendRadius: 2,
    kFactor: 0.44,
  });
  const sDoc = withNode(emptyDoc(), standaloneRaw as never);
  assert.equal(StudioDocEnvelopeSchema.safeParse(sDoc).success, true);
  assert.match(featureLabel(sDoc.nodes[0], 0, sDoc.nodes), /Path flange/);
  const [standaloneBody] = bodiesOf(sDoc);
  assert.ok(standaloneBody.flat);
  assert.ok(standaloneBody.flat.bends.some(b => !!b.arc), 'unfolded flat pattern should include curved arc bend');
  const standaloneSnap = evaluateCadPart(toPartDocument(sDoc));
  assert.equal(checkBrep(outputOf(standaloneSnap, sDoc.nodes[0].id!).brep, { strict: true }).valid, true);

  // 2) Attached sheet-path-flange + sheet-bead built on an obround plate via commands + editFields + save/load
  let plateDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [20, 0] },
      { kind: 'arc', start: [100, 0], center: [100, 35], direction: 'ccw' },
      { kind: 'line', start: [100, 70] },
      { kind: 'arc', start: [20, 70], center: [20, 35], direction: 'ccw' },
    ],
  });
  plateDoc = withNode(plateDoc, {
    kind: 'sheet-base',
    sketch: 0,
    thickness: 1.5,
    bendRadius: 2,
    kFactor: 0.44,
  });
  const [plateBody] = bodiesOf(plateDoc);
  const topEdges = plateBody.mesh.edges
    .map((e, edgeIdx) => ({ e, edgeIdx }))
    .filter(({ e }) =>
      Math.abs(e.a[2] - 1.5) < 1e-6 &&
      Math.abs(e.b[2] - 1.5) < 1e-6 &&
      ['side0|', 'side1|', 'side2|'].some(s => e.names.some(n => n.includes(s)))
    );
  assert.equal(topEdges.length, 3);
  const pathCtx: Ctx = {
    doc: plateDoc,
    bodies: [plateBody],
    selection: { ...none, edges: topEdges.map(it => ({ body: 0, edge: it.edgeIdx })) },
  } as never;
  assert.equal(pathCmd.available(pathCtx).ok, true);
  let partDoc = pathCmd.build!(pathCtx, { ...pathCmd.defaults!(pathCtx), height: 18, angle: 90 });
  assert.equal(partDoc.nodes[2].kind, 'sheet-path-flange');
  const [rimBody] = bodiesOf(partDoc);
  assert.ok(rimBody.flat);

  const topFaceIdx = rimBody.mesh.faces.findIndex(f =>
    f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-6 && Math.abs(f.centroid[2] - 1.5) < 1e-6
  );
  assert.ok(topFaceIdx >= 0);
  const beadCtx: Ctx = {
    doc: partDoc,
    bodies: [rimBody],
    selection: { ...none, faces: [{ body: 0, face: topFaceIdx }] },
  } as never;
  assert.equal(beadCmd.available(beadCtx).ok, true);
  partDoc = beadCmd.build!(beadCtx, { ...beadCmd.defaults!(beadCtx), width: 10, depth: 3, draftAngle: 15, filletRadius: 0.6, endCondition: 'rounded', direction: 'up' });
  assert.equal(partDoc.nodes[3].kind, 'sheet-bead');
  assert.match(featureLabel(partDoc.nodes[3], 3, partDoc.nodes), /Bead 10×3 · rounded/);

  const [beadedBody] = bodiesOf(partDoc);
  const beadedSnap = evaluateCadPart(toPartDocument(partDoc));
  assert.equal(checkBrep(outputOf(beadedSnap, partDoc.nodes[3].id!).brep, { strict: true }).valid, true);
  assert.equal(beadedBody.flat?.forms?.length, 1);
  assert.ok(beadedBody.notes!.some(n => n.text.includes('1 form')));
  const dxf = flatPatternDxf(beadedBody.flat!);
  assert.ok((dxf.layers ?? []).some(l => l.name === 'FORM_UP'));

  // Edit fields & migrate roundtrip
  const fields = editFields(partDoc.nodes, 3);
  assert.ok(fields.some(f => f.key === 'width'));
  assert.ok(fields.some(f => f.key === 'endCondition'));
  const reloaded = readStudioDoc(JSON.stringify(partDoc));
  assert.ok('doc' in reloaded, 'doc' in reloaded ? '' : reloaded.error);
  assert.equal(toPartDocument(reloaded.doc).features.length, 4);

  // Chat add_features validation & execution
  const bad = checkNode({ kind: 'sheet-bead', parent: { node: 3, side: 'solid' }, face: 'n1.top', width: 8, depth: 2 } as never, reloaded.doc.nodes, {}, [], []);
  assert.ok(bad && bad.includes('sketch'));
  const state: ChatState = { doc: emptyDoc(), bodies: [] };
  const added = await dispatchTool(state, 'add_features', {
    features: [{
      kind: 'sheet-path-flange',
      segments: [
        { kind: 'line', start: [0, 0], end: [40, 0] },
        { kind: 'arc', start: [40, 0], end: [60, 20], center: [40, 20], direction: 'ccw' },
      ],
      side: 'left',
      width: 16,
      height: 14,
      angleDegrees: 90,
      thickness: 1.5,
      bendRadius: 2,
      kFactor: 0.44,
    }],
  }, async d => evaluatePart(d, 1));
  assert.ok(!added.isError, added.content);
  assert.ok(added.state.bodies[0].flat?.bends.some(b => !!b.arc));
});
