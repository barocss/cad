import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, loadCadPart, outputOf, saveCadPart } from '@barocss/cad';
import { flatPatternDxf } from '@barocss/cad-sheet';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import { emptyDoc, featureLabel, prefixDoc, spliceRolledBackSuffix, withNode, type StudioDoc } from '../src/engine/doc';
import { captureSignatures } from '../src/engine';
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

test('Issue #1404: sheetPerforateCommand, run_command, and evaluateDoc refuse below-margin oblique square and keep 14.04 mm control', async () => {
  const perfCmd = commands.find(c => c.id === 'sheet-perforate')!;
  assert.ok(perfCmd);

  const rotatedSquare = (size: number, angleDeg: number) => {
    const h = size / 2;
    const rad = (angleDeg * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    return [[-h, -h], [h, -h], [h, h], [-h, h]].map(([lx, ly]) => ({
      kind: 'line' as const,
      start: [30 + lx * c - ly * s, 30 + lx * s + ly * c] as [number, number],
    }));
  };

  const makeBaseWithSketch = (size: number, angleDeg: number): StudioDoc => {
    let doc = withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [60, 60],
    });
    doc = withNode(doc, {
      kind: 'sheet-base',
      sketch: 0,
      thickness: 2,
      bendRadius: 2,
      kFactor: 0.4,
    });
    return withNode(doc, {
      kind: 'sketch',
      profile: 'loop',
      segments: rotatedSquare(size, angleDeg),
    });
  };

  // Below-margin controls (13.96 @ 7.5°, 13.96 @ 0°, 13.90 @ 7.5°) must refuse in evaluateDoc and run_command:
  for (const [size, angleDeg] of [[13.96, 7.5], [13.96, 0], [13.90, 7.5]] as const) {
    const baseDoc = makeBaseWithSketch(size, angleDeg);
    const baseBodies = bodiesOf(baseDoc);
    const topFaceIdx = baseBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-6 && Math.abs(f.centroid[2] - 2) < 1e-6);
    assert.ok(topFaceIdx >= 0);

    const ctx: Ctx = {
      doc: baseDoc,
      bodies: baseBodies,
      selection: { ...none, faces: [{ body: 0, face: topFaceIdx }], sketches: [2] },
    } as never;
    const candidateDoc = perfCmd.build!(ctx, {
      ...perfCmd.defaults!(ctx),
      pattern: 'round',
      holeSize: 10,
      pitch: 20,
      margin: 2,
      bendMargin: 2,
      angle: 0,
    });
    const evalRes = evaluateDoc(candidateDoc, 1);
    assert.equal(evalRes.ok, false, `${size}mm @ ${angleDeg}deg must fail evaluation`);
    if (!evalRes.ok) {
      assert.equal(evalRes.error.code, 'PERFORATE_NO_HOLES');
    }

    const chatState: ChatState = { doc: baseDoc, bodies: baseBodies };
    const toolRes = await dispatchTool(chatState, 'run_command', {
      command: 'sheet-perforate',
      faces: ['n1.top'],
      sketches: [2],
      values: { pattern: 'round', holeSize: 10, pitch: 20, margin: 2, bendMargin: 2, angle: 0 },
    }, async d => evaluatePart(d, 1));
    assert.equal(toolRes.isError, true, `run_command ${size}mm @ ${angleDeg}deg must refuse`);
    assert.equal(toolRes.state.doc.nodes.length, baseDoc.nodes.length);
  }

  // Passing control: 14.04 mm at 7.5° keeps 1 hole and matches native save/load and DXF INNER_CUT:
  const passBase = makeBaseWithSketch(14.04, 7.5);
  const passBodies = bodiesOf(passBase);
  const passTopIdx = passBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-6 && Math.abs(f.centroid[2] - 2) < 1e-6);
  const passCtx: Ctx = {
    doc: passBase,
    bodies: passBodies,
    selection: { ...none, faces: [{ body: 0, face: passTopIdx }], sketches: [2] },
  } as never;
  const passDoc = perfCmd.build!(passCtx, {
    ...perfCmd.defaults!(passCtx),
    pattern: 'round',
    holeSize: 10,
    pitch: 20,
    margin: 2,
    bendMargin: 2,
    angle: 0,
  });
  const [passBody] = bodiesOf(passDoc);
  assert.equal(passBody.flat?.loops.filter(l => !l.outer).length, 1);

  const partSnap = evaluateCadPart(toPartDocument(passDoc));
  const nativeOut = outputOf(partSnap, passDoc.nodes[3].id!);
  assert.equal(checkBrep(nativeOut.brep, { strict: true }).valid, true);
  assert.equal(nativeOut.sheet?.perforations?.[0]?.holeCount, 1);

  const nativeReloaded = loadCadPart(saveCadPart(partSnap));
  const reloadedNativeOut = outputOf(nativeReloaded, passDoc.nodes[3].id!);
  assert.equal(reloadedNativeOut.sheet?.perforations?.[0]?.holeCount, 1);

  const studioReloaded = readStudioDoc(JSON.stringify(passDoc));
  assert.ok('doc' in studioReloaded);
  const [studioReloadedBody] = bodiesOf(studioReloaded.doc);
  assert.equal(studioReloadedBody.flat?.loops.filter(l => !l.outer).length, 1);

  const dxf = flatPatternDxf(passBody.flat!, { profile: 'shop' });
  const innerCuts = dxf.entities.filter(e => e.layer === 'INNER_CUT');
  assert.equal(innerCuts.length, 1);
  assert.equal(innerCuts[0].type, 'circle');
  if (innerCuts[0].type === 'circle') {
    assert.ok(Math.abs(innerCuts[0].center[0] - 30) <= 1e-6);
    assert.ok(Math.abs(innerCuts[0].center[1] - 30) <= 1e-6);
    assert.ok(Math.abs(innerCuts[0].radius - 5) <= 1e-6);
  }
});

test('#5398: sheetFlangeCommand auto-defaults adjacent corners to butt gap 0.2, supports post-flange corner relief, rollback path-flange splice, and parent thickness 2->3 mm rebuild', () => {
  const flangeCmd = commands.find(c => c.id === 'sheet-flange');
  const cornerCmd = commands.find(c => c.id === 'sheet-corner-relief');
  assert.ok(flangeCmd?.defaults && flangeCmd.build);
  assert.ok(cornerCmd?.defaults && cornerCmd.build);

  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] });
  doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 2, bendRadius: 2, kFactor: 0.44 });
  const baseBodies = bodiesOf(doc);

  // 1) First flange on plain plate keeps cornerOverlap: 'none'
  const e0 = baseBodies[0].mesh.edges.findIndex(e => e.names.includes('n1.side0|n1.top'));
  assert.ok(e0 >= 0);
  const ctx1: Ctx = { doc, bodies: baseBodies, selection: { ...none, edges: [{ body: 0, edge: e0 }] } } as never;
  const def1 = flangeCmd.defaults(ctx1);
  assert.equal(def1.cornerOverlap, 'none');
  doc = captureSignatures(flangeCmd.build(ctx1, { ...def1, length: 30 }), baseBodies);
  const afterF1 = bodiesOf(doc);

  // 2) Second flange on adjacent edge automatically defaults to cornerOverlap: 'butt', cornerGap: 0.2
  const e1 = afterF1[0].mesh.edges.findIndex(e => e.names.includes('n1.side1|n1.top'));
  assert.ok(e1 >= 0);
  const ctx2: Ctx = { doc, bodies: afterF1, selection: { ...none, edges: [{ body: 0, edge: e1 }] } } as never;
  const def2 = flangeCmd.defaults(ctx2);
  assert.equal(def2.cornerOverlap, 'butt');
  assert.equal(def2.cornerGap, 0.2);
  doc = captureSignatures(flangeCmd.build(ctx2, { ...def2, length: 30 }), afterF1);
  const afterF2 = bodiesOf(doc);
  assert.equal(afterF2[0].flat?.bends.length, 2);

  // 3) Post-flange corner relief (square & round) on the vertical 2-flange corner edge succeeds
  const cornerEdgeIdx = afterF2[0].mesh.edges.findIndex(e => e.names.some(n => n.includes('n3.end#2|n3.leg.outer')));
  assert.ok(cornerEdgeIdx >= 0);
  const ctxCR: Ctx = { doc, bodies: afterF2, selection: { ...none, edges: [{ body: 0, edge: cornerEdgeIdx }] } } as never;
  for (const shape of ['square', 'round'] as const) {
    const docCR = cornerCmd.build(ctxCR, { shape, size: 4 });
    const resCR = evaluateDoc(docCR, 1);
    assert.equal(resCR.ok, true, `post-flange corner relief (${shape}) must succeed`);
    if (resCR.ok) {
      assert.ok(resCR.bodies[0].volume < afterF2[0].volume - 100);
    }
  }

  // 4) Rollback before F1 (marker = 2) with keep-after splice of sheet-path-flange on non-conflicting edge rebuilds at T=2 and T=3
  const prefix = prefixDoc(doc, 2);
  const prefixBodies = bodiesOf(prefix);
  const insertedPrefix = captureSignatures(
    withNode(prefix, { kind: 'sheet-path-flange', parent: { node: 1, side: 'solid' }, edges: ['n1.side2|n1.top'], height: 18, position: 'bend-outside' }),
    prefixBodies,
  );
  const spliced = spliceRolledBackSuffix(doc, insertedPrefix, 2);
  assert.ok(spliced, 'spliceRolledBackSuffix must succeed');
  const splicedT2 = bodiesOf(spliced!);
  assert.equal(splicedT2[0].flat?.bends.length, 3);

  // 5) Parent sheet-base thickness edit (2 -> 3 mm) rebuilds the multi-flange + path-flange part cleanly
  const splicedT3Doc: StudioDoc = {
    ...spliced!,
    nodes: spliced!.nodes.map((n, i) => (i === 1 && n.kind === 'sheet-base' ? { ...n, thickness: 3 } : n)),
  };
  const splicedT3 = bodiesOf(splicedT3Doc);
  assert.equal(splicedT3[0].sheet?.thickness, 3);
  assert.equal(splicedT3[0].flat?.bends.length, 3);
  assert.ok(splicedT3[0].volume > 1.45 * splicedT2[0].volume);
});
