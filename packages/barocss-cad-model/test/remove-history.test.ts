import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, checkOutput, importStep } from '@barocss/cad';
import { withNode } from '../src/doc/graph';
import { setDrivenDimension } from '../src/engine/parameters';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { defaultRender } from '../src/engine/render';
import { evaluatePart, exportStudioStep, snapshotOf, type BodyResult } from '../src/engine/evaluate';
import { encodeStudioFile, isContainer, readStudioFile, readStudioFileWithCache, validateSafeSave, validateSafeSaveSync } from '../src/engine/container';
import { createCommandStack, applyCommand, canUndo, canRedo, undo, redo } from '../src/history/commandStack';
import { commandById, type Ctx } from '../src/app/commands';
import { bodyName, describeChange, lookOf } from '../src/app/bodies';
import { offsetFaceCommand } from '../src/app/profileCommands';
import { analyzeRemoveHistory, applyRemoveHistory, findBodyForFeatureNode, removeHistoryCommand } from '../src/app/removeHistoryCommand';
import { CHAT_COMMANDS, COMMAND_DOCS, runTool } from '../src/chat/tools';

async function evalOk(doc: StudioDoc): Promise<BodyResult[]> {
  const res = await evaluatePart(doc, 1);
  assert.ok(res.ok, !res.ok ? `${res.error.title}: ${res.error.detail}` : '');
  return res.bodies;
}

function approx(a: number, b: number, eps = 1e-4, msg?: string) {
  assert.ok(Math.abs(a - b) <= eps, msg ?? `Expected ${a} ≈ ${b} (±${eps})`);
}

function buildMultiFeaturePlate(): StudioDoc {
  let doc = emptyDoc();
  // Node 0: sketch, Node 1: extrude (40 x 30 x 12)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 12 });
  // Node 2: through hole at (20, 15) r = 4 on n1.top
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 15], radius: 4, face: 'n1.top' });
  return doc;
}

async function addTopCornerFillet(doc: StudioDoc, bodies: readonly BodyResult[], radius = 2): Promise<StudioDoc> {
  const b = bodies[0];
  const topEdge = b.mesh.edges.find(e =>
    e.names.length > 0 && Math.abs(e.a[2] - 12) < 1e-4 && Math.abs(e.b[2] - 12) < 1e-4 &&
    Math.hypot(e.a[0] - e.b[0], e.a[1] - e.b[1]) > 25);
  assert.ok(topEdge, 'expected a long top straight edge on extruded block');
  return withNode(doc, { kind: 'fillet', parent: { node: b.ref!.node, side: 'solid' }, edges: [topEdge.names[0]], radius });
}

test('remove-history freezes multi-feature B-rep into standalone base-feature preserving face names, materials, appearances, driven dims, and supports 1-step undo/redo', async () => {
  let doc = buildMultiFeaturePlate();
  const midBodies = await evalOk(doc);
  doc = await addTopCornerFillet(doc, midBodies, 2);

  const preBodies = await evalOk(doc);
  assert.equal(preBodies.length, 1);
  const preBody = preBodies[0];
  const preOut = snapshotOf(doc).outputs[0];
  assert.ok(preOut);
  const trackedEdge = preBody.mesh.edges.find(e =>
    e.names.length > 0 && Math.abs(e.a[2]) < 1e-4 && Math.abs(e.b[2]) < 1e-4 &&
    Math.abs(Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]) - 40) < 1e-4);
  assert.ok(trackedEdge, 'expected tracked bottom edge');

  const topFace = preBody.mesh.faces.find(f => f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-4 && Math.abs(f.centroid[2] - 12) < 1e-4);
  assert.ok(topFace?.name);

  // Look on original root body key + custom render appearance & animation track + driven dimension.
  const baseLookKey = 'b1';
  doc = {
    ...doc,
    bodies: {
      [baseLookKey]: {
        name: 'Mounting Bracket',
        color: '#2563eb',
        material: 'aluminium-6061',
        faces: { [topFace.name]: '#f59e0b' },
      },
    },
    render: {
      ...defaultRender(),
      appearances: { [preBody.key]: { color: '#2563eb', metallic: 0.9, roughness: 0.25, opacity: 1 } },
      animation: { duration: 2, tracks: { [preBody.key]: [{ t: 0, offset: [0, 0, 0] }, { t: 2, offset: [10, 0, 0] }] }, turntable: false },
    },
  };
  doc = setDrivenDimension(doc, 'bracket_len', {
    kind: 'edge-length',
    target: { body: { node: preBody.ref!.node, side: 'solid' }, edge: trackedEdge.names[0] },
  });

  const beforeBodies = await evalOk(doc);
  const b0 = beforeBodies[0];
  const preFaceNames = new Set(b0.mesh.faces.map(f => f.name));
  const preEdgeNames = new Set(b0.mesh.edges.flatMap(e => e.names));
  const ctx: Ctx = { doc, bodies: beforeBodies, selection: { faces: [], edges: [], bodies: [0] } };

  assert.equal(commandById('remove-history'), removeHistoryCommand);
  assert.equal(removeHistoryCommand.available(ctx).ok, true);

  let stack = createCommandStack(doc);
  stack = applyCommand(stack, cur => removeHistoryCommand.build!(
    { doc: cur, bodies: beforeBodies, selection: { faces: [], edges: [], bodies: [0] } },
    {},
  ), 'Remove History');

  const frozenDoc = stack.present;
  assert.equal(frozenDoc.nodes.length, 1);
  const baseNode = frozenDoc.nodes[0];
  assert.equal(baseNode.kind, 'base-feature');
  assert.equal(baseNode.name, 'Mounting Bracket');
  assert.equal(baseNode.units, 'mm');
  assert.equal(baseNode.brep.format, 'barocss-brep');
  assert.equal(checkBrep(baseNode.brep, { strict: true }).valid, true);
  assert.equal(describeChange(doc, frozenDoc), 'Remove History');

  const frozenBodies = await evalOk(frozenDoc);
  assert.equal(frozenBodies.length, 1);
  const bf = frozenBodies[0];
  const frozenSnap = snapshotOf(frozenDoc);
  assert.equal(checkOutput(frozenSnap.outputs[0]).valid, true);

  // Geometry, volume, bounds, persistent names, looks, appearances, and driven dims stay exact.
  approx(bf.volume!, b0.volume!, 1e-3, 'frozen volume matches original multi-feature body');
  for (let i = 0; i < 3; i++) {
    approx(bf.mesh.bounds.min[i], b0.mesh.bounds.min[i], 1e-4);
    approx(bf.mesh.bounds.max[i], b0.mesh.bounds.max[i], 1e-4);
  }
  assert.equal(bf.mesh.faces.length, b0.mesh.faces.length);
  for (const name of preFaceNames) assert.ok(bf.mesh.faces.some(f => f.name === name), `missing face name ${name}`);
  for (const name of preEdgeNames) assert.ok(bf.mesh.edges.some(e => e.names.includes(name)), `missing edge name ${name}`);

  assert.equal(bodyName(frozenDoc, bf), 'Mounting Bracket');
  const bfLook = lookOf(frozenDoc, bf);
  assert.equal(bfLook.color, '#2563eb');
  assert.equal(bfLook.material, 'aluminium-6061');
  assert.equal(bfLook.faces?.[topFace.name], '#f59e0b');
  assert.equal(frozenDoc.render?.appearances[bf.key]?.metallic, 0.9);
  assert.equal(frozenDoc.render?.animation.tracks[bf.key]?.length, 2);
  assert.equal(frozenDoc.drivenDimensions?.bracket_len?.kind, 'edge-length');
  assert.deepEqual(frozenDoc.drivenDimensions?.bracket_len?.target.body, { node: 0, side: 'solid' });

  // Already-frozen base feature cannot run remove-history again cleanly.
  const repeatAvail = removeHistoryCommand.available({ doc: frozenDoc, bodies: frozenBodies, selection: { faces: [], edges: [], bodies: [0] } });
  assert.equal(repeatAvail.ok, false);
  const analysis = analyzeRemoveHistory(frozenDoc, bf.ref!, bf.family);
  assert.equal(analysis.ok, false);
  if (!analysis.ok) assert.equal(analysis.code, 'REMOVE_HISTORY_ALREADY_BASE');

  // Single undo restores full 4-node feature tree & metadata in one step; redo restores frozen base-feature.
  assert.equal(canUndo(stack), true);
  stack = undo(stack);
  assert.equal(stack.present.nodes.length, doc.nodes.length);
  assert.equal(stack.present.nodes.map(n => n.kind).join(','), 'sketch,extrude,hole,fillet');
  assert.deepEqual(stack.present.bodies, doc.bodies);
  assert.deepEqual(stack.present.drivenDimensions, doc.drivenDimensions);
  const undoneBodies = await evalOk(stack.present);
  approx(undoneBodies[0].volume!, b0.volume!, 1e-6);

  assert.equal(canRedo(stack), true);
  stack = redo(stack);
  assert.equal(stack.present.nodes.length, 1);
  assert.equal(stack.present.nodes[0].kind, 'base-feature');
});

test('multi-body independence, shared root sketch preservation, and dependency/mesh refusals', async () => {
  // 1. Shared pure root sketch 0 -> extrude 1 (Body A + fillet 2) & extrude 3 (Body B)
  let sharedDoc = emptyDoc();
  sharedDoc = withNode(sharedDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  sharedDoc = withNode(sharedDoc, { kind: 'extrude', sketch: 0, height: 10 });
  const initBodies = await evalOk(sharedDoc);
  const edgeA = initBodies[0].mesh.edges.find(e => e.names.length > 0 && Math.abs(e.a[2] - 10) < 1e-4 && Math.abs(e.b[2] - 10) < 1e-4)!;
  sharedDoc = withNode(sharedDoc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [edgeA.names[0]], radius: 1.5 });
  // Independent Body B sharing pure sketch 0 with a translation.
  sharedDoc = withNode(sharedDoc, { kind: 'extrude', sketch: 0, height: 6 });
  sharedDoc = withNode(sharedDoc, { kind: 'translate', parent: { node: 3, side: 'solid' }, offset: [35, 0, 0] });
  sharedDoc = { ...sharedDoc, bodies: { b1: { color: '#10b981', name: 'Body A' }, b3: { color: '#ef4444', name: 'Body B' } } };

  const bothBodies = await evalOk(sharedDoc);
  assert.equal(bothBodies.length, 2);
  const idxA = bothBodies.findIndex(b => b.ref?.node === 2);
  const idxB = bothBodies.findIndex(b => b.ref?.node === 4);
  assert.ok(idxA >= 0 && idxB >= 0);
  const bodyBPreVol = bothBodies[idxB].volume!;

  const afterShared = applyRemoveHistory(sharedDoc, bothBodies, idxA);
  // Shared sketch 0 is KEPT for Body B; Body A collapsed from (extrude 1, fillet 2) -> base-feature; Body B renumbered cleanly.
  assert.equal(afterShared.nodes[0].kind, 'sketch');
  assert.ok(afterShared.nodes.some(n => n.kind === 'base-feature'));
  const evalAfterShared = await evalOk(afterShared);
  assert.equal(evalAfterShared.length, 2);
  const newA = evalAfterShared.find(b => afterShared.nodes[b.ref!.node].kind === 'base-feature')!;
  const newB = evalAfterShared.find(b => afterShared.nodes[b.ref!.node].kind === 'translate')!;
  assert.ok(newA && newB);
  approx(newB.volume!, bodyBPreVol, 1e-6, 'independent sibling Body B stays untouched');
  assert.equal(bodyName(afterShared, newA), 'Body A');
  assert.equal(bodyName(afterShared, newB), 'Body B');

  // 2. Dependent Body B referencing intermediate body of Body A refuses cleanly
  // Dependent construction plane blocking intermediate collapse (Body A: sketch -> extrude -> translate)

  // Use a branch: Body A = sketch 0 -> extrude 1 -> fillet 2; Body B = sketch 3 -> extrude 4 -> difference with node 1 (if we add translate on node 1)
  let branchDoc = emptyDoc();
  branchDoc = withNode(branchDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] });
  branchDoc = withNode(branchDoc, { kind: 'extrude', sketch: 0, height: 10 }); // node 1
  branchDoc = withNode(branchDoc, { kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [0, 0, 2] }); // node 2 -> surviving Body A
  branchDoc = withNode(branchDoc, { kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [20, 20] });
  branchDoc = withNode(branchDoc, { kind: 'extrude', sketch: 3, height: 20 }); // node 4
  // Midplane using face of node 1 + plane
  branchDoc = withNode(branchDoc, {
    kind: 'midplane',
    a: { kind: 'face', parent: { node: 1, side: 'solid' }, faces: ['n1.top'] },
    b: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
  }); // node 5 depends on node 1!

  const depEval = await evalOk(branchDoc);
  const bodyAIdx = depEval.findIndex(b => b.ref?.node === 2);
  assert.ok(bodyAIdx >= 0);
  const depAnalysis = analyzeRemoveHistory(branchDoc, depEval[bodyAIdx].ref!, depEval[bodyAIdx].family);
  assert.equal(depAnalysis.ok, false);
  if (!depAnalysis.ok) {
    assert.equal(depAnalysis.code, 'REMOVE_HISTORY_DEPENDENCY');
    assert.ok((depAnalysis.blockers?.length ?? 0) > 0);
  }
  assert.throws(() => applyRemoveHistory(branchDoc, depEval, bodyAIdx), /\[REMOVE_HISTORY_DEPENDENCY\]/);

  // 3. Shared multi-output terminal node (split) refuses cleanly
  let splitDoc = emptyDoc();
  splitDoc = withNode(splitDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  splitDoc = withNode(splitDoc, { kind: 'extrude', sketch: 0, height: 10 });
  splitDoc = withNode(splitDoc, { kind: 'split', parent: { node: 1, side: 'solid' }, at: 10, axis: 'x' });
  const splitBodies = await evalOk(splitDoc);
  assert.equal(splitBodies.length, 2);
  const splitAnalysis = analyzeRemoveHistory(splitDoc, splitBodies[0].ref!, splitBodies[0].family);
  assert.equal(splitAnalysis.ok, false);
  if (!splitAnalysis.ok) assert.equal(splitAnalysis.code, 'REMOVE_HISTORY_DEPENDENCY');

  // 4. Faceted mesh body refuses with REMOVE_HISTORY_UNSUPPORTED
  const meshDoc = withNode(emptyDoc(), {
    kind: 'mesh',
    name: 'tetra',
    unit: 'mm',
    representation: 'facets',
    positions: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10],
    indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
  });
  const meshBodies = await evalOk(meshDoc);
  const meshAnalysis = analyzeRemoveHistory(meshDoc, meshBodies[0].ref!, meshBodies[0].family);
  assert.equal(meshAnalysis.ok, false);
  if (!meshAnalysis.ok) assert.equal(meshAnalysis.code, 'REMOVE_HISTORY_UNSUPPORTED');
});

test('frozen base-feature persists across .bcad JSON, BCADPACK container with cache, STEP export/re-import, and supports subsequent hole, fillet, and offset-face edits', async () => {
  let doc = buildMultiFeaturePlate();
  const bodiesPre = await evalOk(doc);
  // Fillet a vertical corner edge so the top planar cap stays perpendicular to all adjacent faces/cylinders and supports direct offset-face after freezing.
  const vertEdge = bodiesPre[0].mesh.edges.find(e =>
    e.names.length > 0 && Math.abs(Math.abs(e.b[2] - e.a[2]) - 12) < 1e-4 &&
    Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]) < 1e-4);
  assert.ok(vertEdge, 'expected a vertical corner edge');
  doc = withNode(doc, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: [vertEdge.names[0]], radius: 3 });
  doc = { ...doc, bodies: { b1: { name: 'Persisted Block', color: '#f97316', material: 'brass' } } };

  const pre = await evalOk(doc);
  const preVol = pre[0].volume!;
  const frozenDoc = applyRemoveHistory(doc, pre, 0);
  const frozenBodies = await evalOk(frozenDoc);
  assert.equal(frozenBodies.length, 1);

  // 1. Plain .bcad JSON safe save & reopen
  const syncJson = validateSafeSaveSync(frozenDoc);
  assert.equal(syncJson.ok, true, syncJson.ok ? '' : syncJson.message);
  if (syncJson.ok) assert.equal(syncJson.report.format, 'json');
  const jsonBytes = encodeStudioFile(frozenDoc);
  assert.equal(isContainer(jsonBytes), false);
  const reopenedJson = await readStudioFile(jsonBytes);
  assert.ok('doc' in reopenedJson, 'error' in reopenedJson ? reopenedJson.error : '');
  const reopenedJsonBodies = await evalOk(reopenedJson.doc);
  assert.equal(reopenedJsonBodies.length, 1);
  approx(reopenedJsonBodies[0].volume!, preVol, 1e-4);
  assert.equal(bodyName(reopenedJson.doc, reopenedJsonBodies[0]), 'Persisted Block');
  assert.equal(lookOf(reopenedJson.doc, reopenedJsonBodies[0]).material, 'brass');

  // 2. BCADPACK binary container save & reopen with cachedBodies
  const packResult = await validateSafeSave(frozenDoc, { cachedBodies: frozenBodies });
  assert.equal(packResult.ok, true, packResult.ok ? '' : packResult.message);
  if (packResult.ok) {
    assert.equal(packResult.format, 'bcadpack');
    assert.equal(isContainer(packResult.bytes), true);
    const reopenedPack = await readStudioFileWithCache(packResult.bytes);
    assert.ok('doc' in reopenedPack, 'error' in reopenedPack ? reopenedPack.error : '');
    assert.equal(reopenedPack.cachedBodies?.length, 1);
    const evalPack = await evalOk(reopenedPack.doc);
    approx(evalPack[0].volume!, preVol, 1e-4);
  }

  // 3. STEP export + kernel STEP re-import verification
  const stepExport = exportStudioStep(frozenDoc, { name: 'Persisted Block' });
  assert.ok(stepExport.text.includes('ISO-10303-21;'));
  assert.ok(stepExport.text.includes('ADVANCED_BREP_SHAPE_REPRESENTATION'));
  const reimportedBrep = importStep(stepExport.text);
  assert.equal(reimportedBrep.bodies.length, 1);
  assert.equal(checkBrep(reimportedBrep, { strict: true }).valid, true);

  // 4. Subsequent direct edits on the frozen base-feature:
  // 4a. Direct offset-face (+3 mm on top planar face) works even on multi-feature frozen B-rep with existing through-hole
  const baseBody = frozenBodies[0];
  const topFaceIdx = baseBody.mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-4 && Math.abs(f.centroid[2] - 12) < 1e-4);
  assert.ok(topFaceIdx >= 0);
  const offsetCtx: Ctx = { doc: frozenDoc, bodies: frozenBodies, selection: { faces: [{ body: 0, face: topFaceIdx }], edges: [], bodies: [] } };
  assert.equal(offsetFaceCommand.available(offsetCtx).ok, true);
  const afterOffset = offsetFaceCommand.build!(offsetCtx, { offsetMode: 'distance', d: 3 });
  const afterOffsetBodies = await evalOk(afterOffset);
  approx(afterOffsetBodies[0].mesh.bounds.max[2], 15, 1e-4, 'offset-face lifted top of frozen base feature by +3 mm');

  // 4b. Subsequent hole on the frozen body
  const afterHole = withNode(afterOffset, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [8, 15],
    radius: 2.5,
    face: afterOffsetBodies[0].mesh.faces.find(f => f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-4)!.name,
  });
  const afterHoleBodies = await evalOk(afterHole);
  assert.ok(afterHoleBodies[0].volume! < afterOffsetBodies[0].volume!, 'new hole cuts material from frozen body');

  // 4c. Subsequent fillet on a bottom straight edge of the frozen body
  const bottomEdge = afterHoleBodies[0].mesh.edges.find(e => e.names.length > 0 && Math.abs(e.a[2]) < 1e-4 && Math.abs(e.b[2]) < 1e-4)!;
  assert.ok(bottomEdge);
  const afterFillet = withNode(afterHole, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: [bottomEdge.names[0]], radius: 1 });
  const afterFilletBodies = await evalOk(afterFillet);
  assert.equal(afterFilletBodies.length, 1);

  // 4d. Removing history again collapses all subsequent edits into one updated base-feature!
  const refrozen = applyRemoveHistory(afterFillet, afterFilletBodies, 0);
  assert.equal(refrozen.nodes.length, 1);
  assert.equal(refrozen.nodes[0].kind, 'base-feature');
  const refrozenBodies = await evalOk(refrozen);
  approx(refrozenBodies[0].volume!, afterFilletBodies[0].volume!, 1e-4);
});

test('chat/MCP run_command and findBodyForFeatureNode support remove-history', async () => {
  assert.ok(CHAT_COMMANDS.includes('remove-history'));
  assert.ok(COMMAND_DOCS['remove-history']);

  const doc = buildMultiFeaturePlate();
  const bodies = await evalOk(doc);

  // findBodyForFeatureNode maps both root node 1 and downstream hole node 2 to body 0
  const fromRoot = findBodyForFeatureNode(doc, bodies, 1);
  assert.equal(fromRoot.ok, true);
  if (fromRoot.ok) assert.equal(fromRoot.bodyIndex, 0);
  const fromHole = findBodyForFeatureNode(doc, bodies, 2);
  assert.equal(fromHole.ok, true);
  if (fromHole.ok) assert.equal(fromHole.bodyIndex, 0);

  const evalFn = async (d: StudioDoc) => evaluatePart(d, 1);
  const outcome = await runTool({ doc, bodies }, 'run_command', {
    command: 'remove-history',
    bodies: [bodies[0].key],
    values: {},
  }, evalFn);
  assert.equal(outcome.isError, false, outcome.content);
  assert.equal(outcome.changed, true);
  assert.equal(outcome.state.doc.nodes.length, 1);
  assert.equal(outcome.state.doc.nodes[0].kind, 'base-feature');
  approx(outcome.state.bodies[0].volume!, bodies[0].volume!, 1e-4);
});
