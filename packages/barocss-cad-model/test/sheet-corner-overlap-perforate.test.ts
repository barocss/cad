import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, flatPatternDxf, outputOf } from '@barocss/cad';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import { emptyDoc, featureLabel, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart, type BodyResult } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { toPartDocument } from '../src/engine/part';
import { StudioDocEnvelopeSchema } from '../src/schema';

const bodiesOf = (doc: StudioDoc): BodyResult[] => {
  const r = evaluateDoc(doc, 1);
  assert.ok(r.ok, !r.ok ? r.error.detail : '');
  return (r as { bodies: BodyResult[] }).bodies;
};
const none = { faces: [], edges: [], bodies: [] };

test('sheet-flange cornerOverlap and sheet-perforate integrate across commands, Zod schemas, evaluation, editFields, save/load, and chat tools', async () => {
  const flangeCmd = commands.find(c => c.id === 'sheet-flange');
  const perfCmd = commands.find(c => c.id === 'sheet-perforate');
  assert.ok(flangeCmd, 'sheet-flange command should be registered');
  assert.ok(perfCmd, 'sheet-perforate command should be registered');

  let doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [100, 70],
  });
  doc = withNode(doc, {
    kind: 'sheet-base',
    sketch: 0,
    thickness: 1.5,
    bendRadius: 2,
    kFactor: 0.42,
  });

  // 1) Add first flange via command, second adjacent flange with cornerOverlap: 'full', cornerGap: 0.25
  const [plateBody] = bodiesOf(doc);
  const edgeSide1 = plateBody.mesh.edges.findIndex(e => e.names.some(n => n.includes('side1|') && n.includes('top')));
  assert.ok(edgeSide1 >= 0);
  const ctx1: Ctx = { doc, bodies: [plateBody], selection: { ...none, edges: [{ body: 0, edge: edgeSide1 }] } } as never;
  doc = flangeCmd.build!(ctx1, { ...flangeCmd.defaults!(ctx1), length: 22, cornerOverlap: 'full', cornerGap: 0.25 });

  const [b1] = bodiesOf(doc);
  const edgeSide0 = b1.mesh.edges.findIndex(e => e.names.some(n => n.includes('side0|') && n.includes('top')));
  assert.ok(edgeSide0 >= 0);
  const ctx2: Ctx = { doc, bodies: [b1], selection: { ...none, edges: [{ body: 0, edge: edgeSide0 }] } } as never;
  doc = flangeCmd.build!(ctx2, { ...flangeCmd.defaults!(ctx2), length: 22, cornerOverlap: 'full', cornerGap: 0.25 });
  assert.match(featureLabel(doc.nodes[3], 3, doc.nodes), /Flange 22.*full/);

  // 2) Add closed boundary sketch and execute sheetPerforateCommand with face + sketch selection
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [15, 15],
    max: [80, 52],
  });
  const [b2] = bodiesOf(doc);
  const topFaceIdx = b2.mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-6 && Math.abs(f.centroid[2] - 1.5) < 1e-6);
  assert.ok(topFaceIdx >= 0);
  const perfCtx: Ctx = {
    doc,
    bodies: [b2],
    selection: { ...none, faces: [{ body: 0, face: topFaceIdx }], sketches: [4] },
  } as never;
  assert.equal(perfCmd.available(perfCtx).ok, true);
  doc = perfCmd.build!(perfCtx, {
    ...perfCmd.defaults!(perfCtx),
    pattern: 'hex',
    holeSize: 6,
    pitch: 9,
    margin: 2,
    bendMargin: 4,
  });
  assert.equal(StudioDocEnvelopeSchema.safeParse(doc).success, true);
  assert.equal(doc.nodes[5].kind, 'sheet-perforate');
  assert.match(featureLabel(doc.nodes[5], 5, doc.nodes), /Perforate \(hex\)/);

  const [finalBody] = bodiesOf(doc);
  const partSnap = evaluateCadPart(toPartDocument(doc));
  const out = outputOf(partSnap, doc.nodes[5].id!);
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  assert.ok(out.sheet?.perforations?.length === 1);
  const holeCount = out.sheet!.perforations[0].holeCount;
  assert.ok(holeCount >= 6);
  assert.equal(finalBody.flat?.bends.length, 2);
  assert.equal(finalBody.flat?.loops.filter(l => !l.outer).length, holeCount);
  assert.ok(finalBody.notes?.some(n => n.text.includes('full corner')));
  assert.ok(finalBody.notes?.some(n => n.text.includes('Perforation')));

  const dxf = flatPatternDxf(finalBody.flat!, { profile: 'shop' });
  assert.equal(dxf.entities.filter(e => e.layer === 'INNER_CUT').length, holeCount * 6);

  // 3) editFields for cornerOverlap (butt -> partial) and sheet-perforate
  const flangeFields = editFields(doc.nodes, 3);
  assert.ok(flangeFields.some(f => f.key === 'cornerOverlap'));
  assert.ok(flangeFields.some(f => f.key === 'cornerGap'));
  const perfFields = editFields(doc.nodes, 5);
  assert.ok(perfFields.some(f => f.key === 'pattern'));
  assert.ok(perfFields.some(f => f.key === 'holeSize'));
  assert.ok(perfFields.some(f => f.key === 'pitch'));
  assert.ok(perfFields.some(f => f.key === 'margin'));
  assert.ok(perfFields.some(f => f.key === 'bendMargin'));

  const cornerField = flangeFields.find(f => f.key === 'cornerOverlap');
  assert.ok(cornerField && cornerField.kind === 'choice');
  const partialNodes = cornerField.set(doc.nodes, 'partial');
  assert.equal(partialNodes[3].kind, 'sheet-flange');
  const partialFields = editFields(partialNodes, 3);
  assert.ok(partialFields.some(f => f.key === 'overlapRatio'));

  // 4) Native JSON save/load round-trip via readStudioDoc
  const reloaded = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in reloaded, 'doc' in reloaded ? '' : reloaded.error);
  assert.equal(toPartDocument(reloaded.doc).features.length, 6);
  const [reloadedBody] = bodiesOf(reloaded.doc);
  assert.equal(reloadedBody.flat?.loops.filter(l => !l.outer).length, holeCount);

  // 5) Chat add_features end-to-end (butt corner + slotted sketch-bounded perforate)
  const state: ChatState = { doc: emptyDoc(), bodies: [] };
  const added = await dispatchTool(state, 'add_features', {
    features: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
      { kind: 'sheet-base', sketch: 0, thickness: 2, bendRadius: 2, kFactor: 0.4 },
      { kind: 'sheet-flange', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], length: 20, cornerOverlap: 'butt', cornerGap: 0.25 },
      { kind: 'sheet-flange', parent: { node: 2, side: 'solid' }, edges: ['n1.side1|n1.top'], length: 20, cornerOverlap: 'butt', cornerGap: 0.25 },
      { kind: 'sketch', profile: 'circle', center: [40, 30], radius: 22 },
      { kind: 'sheet-perforate', parent: { node: 3, side: 'solid' }, face: 'n1.top', boundarySketch: 4, pattern: 'slotted', holeSize: 4, slotLength: 9, pitch: 12, pitchY: 7, margin: 2, bendMargin: 5 },
    ],
  }, async d => evaluatePart(d, 1));
  assert.ok(!added.isError, added.content);
  assert.ok((added.state.bodies[0].flat?.loops.filter(l => !l.outer).length ?? 0) >= 3);
});
