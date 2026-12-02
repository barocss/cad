import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, checkOutput, importStep, loadCadPart, massPropertiesOf, outputOf, saveCadPart } from '@barocss/cad';
import { withNode } from '../src/doc/graph';
import type { Requirement } from '../src/doc/domainTypes';
import { setDrivenDimension } from '../src/engine/parameters';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { defaultRender } from '../src/engine/render';
import { evaluatePart, exportStudioStep, snapshotOf, type BodyResult } from '../src/engine/evaluate';
import { bodyKeyOf, partSnapshot } from '../src/engine/part';
import { encodeStudioFile, isContainer, readStudioFile, readStudioFileWithCache, validateSafeSave, validateSafeSaveSync } from '../src/engine/container';
import { createCommandStack, applyCommand, canUndo, canRedo, undo, redo } from '../src/history/commandStack';
import { commandById, type Ctx } from '../src/app/commands';
import { bodyName, describeChange, lookOf, withLook } from '../src/app/bodies';
import { offsetFaceCommand } from '../src/app/profileCommands';
import { analyzeRemoveHistory, applyRemoveHistory, findBodyForFeatureNode, removeHistoryCommand } from '../src/app/removeHistoryCommand';
import { v2Result } from '../src/chat/groups';
import { CHAT_COMMANDS, COMMAND_DOCS, dispatchTool, runTool, type ChatState } from '../src/chat/tools';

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

const ANALYTIC_PLATE_VOLUME = 40 * 30 * 12 - Math.PI * 16 * 12;

test('issue #1389: remove-history preserves body-scoped Hard Spec through runTool commit, check_spec, Undo/Redo, studio reopen, and native CAD round-trip', async () => {
  const evalFn = async (d: StudioDoc) => evaluatePart(d, 1);
  const initialDoc = buildMultiFeaturePlate();
  const initialBodies = await evalOk(initialDoc);
  assert.equal(initialBodies.length, 1);
  assert.equal(initialBodies[0].key, 'b2');
  approx(initialBodies[0].volume!, ANALYTIC_PLATE_VOLUME, 1e-4);

  const setOut = await runTool({ doc: initialDoc, bodies: initialBodies }, 'set_requirements', {
    requirements: [
      { id: 'BODY_VOL', source: 'plate volume >= 13000', hard: true, check: { op: '>=', query: { fn: 'volume', body: 'b2' }, value: 13000 } },
      { id: 'DOC_VOL', source: 'document volume >= 13000', hard: true, check: { op: '>=', query: { fn: 'volume' }, value: 13000 } },
    ],
  }, evalFn);
  assert.equal(setOut.isError, false, setOut.content);

  const beforeSpec = await runTool(setOut.state, 'check_spec', {}, evalFn);
  assert.equal(beforeSpec.isError, false, beforeSpec.content);
  const beforeReport = JSON.parse(beforeSpec.content) as {
    summary: { pass: number; fail: number; unknown: number; hard_failing: number };
    unknowns: { req_id: string; why: string }[];
  };
  assert.deepEqual(beforeReport.summary, { pass: 2, fail: 0, unknown: 0, hard_failing: 0 });
  assert.deepEqual(beforeSpec.state.policy?.passedHard, ['BODY_VOL', 'DOC_VOL']);

  const committed = await runTool(beforeSpec.state, 'run_command', {
    command: 'remove-history',
    bodies: ['b2'],
    values: {},
  }, evalFn);
  assert.equal(committed.isError, false, committed.content);
  assert.equal(committed.changed, true);
  assert.equal(committed.state.doc.nodes.length, 1);
  assert.equal(committed.state.doc.nodes[0].kind, 'base-feature');
  assert.equal(committed.state.bodies.length, 1);
  assert.equal(committed.state.bodies[0].key, 'b3');
  approx(committed.state.bodies[0].volume!, ANALYTIC_PLATE_VOLUME, 1e-4);

  const committedBodyReq = committed.state.doc.requirements!.find(r => r.id === 'BODY_VOL')!;
  const committedDocReq = committed.state.doc.requirements!.find(r => r.id === 'DOC_VOL')!;
  assert.equal(committedBodyReq.hard, true);
  assert.deepEqual(committedBodyReq.check, { op: '>=', query: { fn: 'volume', body: 'b3' }, value: 13000 });
  assert.equal(committedDocReq.hard, true);
  assert.deepEqual(committedDocReq.check, { op: '>=', query: { fn: 'volume' }, value: 13000 });

  const afterSpec = await runTool(committed.state, 'check_spec', {}, evalFn);
  assert.equal(afterSpec.isError, false, afterSpec.content);
  const afterReport = JSON.parse(afterSpec.content) as typeof beforeReport;
  assert.deepEqual(afterReport.summary, { pass: 2, fail: 0, unknown: 0, hard_failing: 0 });
  assert.deepEqual(afterReport.unknowns, []);

  // Requirement evidence artifact confirms hard PASS + current freshness + preserved numeric volume
  const evidenceOut = await dispatchTool(committed.state, 'requirements', { action: 'evidence' }, evalFn);
  assert.equal(evidenceOut.isError, false, evidenceOut.content);
  const evidencePayload = JSON.parse(JSON.parse(v2Result(evidenceOut.content)).files[0].text) as {
    evidence: Array<{
      requirement: Requirement;
      result: { verdict?: string; status: string; number: number | null };
      freshness: { state: string };
    }>;
  };
  const bodyEvidence = evidencePayload.evidence.find(e => e.requirement.id === 'BODY_VOL')!;
  const docEvidence = evidencePayload.evidence.find(e => e.requirement.id === 'DOC_VOL')!;
  assert.equal(bodyEvidence.requirement.hard, true);
  assert.deepEqual(bodyEvidence.requirement.check, { op: '>=', query: { fn: 'volume', body: 'b3' }, value: 13000 });
  assert.equal(bodyEvidence.result.verdict, 'pass');
  assert.equal(bodyEvidence.freshness.state, 'current');
  approx(bodyEvidence.result.number!, ANALYTIC_PLATE_VOLUME, 0.05);
  assert.equal(docEvidence.result.verdict, 'pass');
  assert.equal(docEvidence.freshness.state, 'current');

  // Undo/Redo cycle restores and rebinds BODY_VOL between b2 and b3 without losing passing hard check
  let stack = createCommandStack(beforeSpec.state.doc);
  stack = applyCommand(
    stack,
    cur => removeHistoryCommand.build!(
      { doc: cur, bodies: initialBodies, selection: { faces: [], edges: [], bodies: [0] } },
      {},
    ),
    'Remove history',
  );
  assert.deepEqual(stack.present.requirements!.find(r => r.id === 'BODY_VOL')?.check, { op: '>=', query: { fn: 'volume', body: 'b3' }, value: 13000 });
  const undoCheck = await runTool({ doc: stack.present, bodies: await evalOk(stack.present) }, 'check_spec', {}, evalFn);
  assert.deepEqual(JSON.parse(undoCheck.content).summary, { pass: 2, fail: 0, unknown: 0, hard_failing: 0 });

  stack = undo(stack);
  assert.equal(stack.present.nodes.length, 3);
  assert.deepEqual(stack.present.requirements!.find(r => r.id === 'BODY_VOL')?.check, { op: '>=', query: { fn: 'volume', body: 'b2' }, value: 13000 });
  const undoneBodies = await evalOk(stack.present);
  assert.equal(undoneBodies[0].key, 'b2');
  approx(undoneBodies[0].volume!, ANALYTIC_PLATE_VOLUME, 1e-4);
  const undoneCheck = await runTool({ doc: stack.present, bodies: undoneBodies }, 'check_spec', {}, evalFn);
  assert.deepEqual(JSON.parse(undoneCheck.content).summary, { pass: 2, fail: 0, unknown: 0, hard_failing: 0 });

  stack = redo(stack);
  assert.equal(stack.present.nodes.length, 1);
  assert.deepEqual(stack.present.requirements!.find(r => r.id === 'BODY_VOL')?.check, { op: '>=', query: { fn: 'volume', body: 'b3' }, value: 13000 });
  const redoneBodies = await evalOk(stack.present);
  assert.equal(redoneBodies[0].key, 'b3');
  approx(redoneBodies[0].volume!, ANALYTIC_PLATE_VOLUME, 1e-4);
  const redoneCheck = await runTool({ doc: stack.present, bodies: redoneBodies }, 'check_spec', {}, evalFn);
  assert.deepEqual(JSON.parse(redoneCheck.content).summary, { pass: 2, fail: 0, unknown: 0, hard_failing: 0 });

  // Studio container round-trip in a fresh session
  const studioText = encodeStudioFile(committed.state.doc);
  const reopened = await readStudioFile(studioText);
  assert.ok(!('error' in reopened), 'error' in reopened ? reopened.error : '');
  const reopenedBodies = await evalOk(reopened.doc);
  assert.equal(reopenedBodies.length, 1);
  assert.equal(reopenedBodies[0].key, 'b3');
  approx(reopenedBodies[0].volume!, ANALYTIC_PLATE_VOLUME, 1e-4);
  const reopenedSpec = await runTool({ doc: reopened.doc, bodies: reopenedBodies }, 'check_spec', {}, evalFn);
  assert.equal(reopenedSpec.isError, false, reopenedSpec.content);
  assert.deepEqual(JSON.parse(reopenedSpec.content).summary, { pass: 2, fail: 0, unknown: 0, hard_failing: 0 });

  // Native @barocss/cad part snapshot round-trip (saveCadPart -> loadCadPart)
  const nativeSnap = partSnapshot(committed.state.doc);
  const savedCad = saveCadPart(nativeSnap);
  const loadedCad = loadCadPart(savedCad);
  assert.equal(loadedCad.outputs.length, 1);
  assert.equal(bodyKeyOf(loadedCad.outputs[0].id, committed.state.doc.nodes), 'b3');
  const loadedOut = outputOf(loadedCad, loadedCad.outputs[0].id);
  approx(massPropertiesOf(loadedOut).volume, ANALYTIC_PLATE_VOLUME, 1e-4);
});

test('remove-history preserves all typed body-scoped queries, unaffected multi-body controls, shifted surviving indices, and direct face selectors', async () => {
  const evalFn = async (d: StudioDoc) => evaluatePart(d, 1);

  // Reference STEP block at z = 30 for real datum + keepout checks
  let refSrc: StudioDoc = emptyDoc();
  refSrc = withNode(refSrc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  refSrc = withNode(refSrc, { kind: 'extrude', sketch: 0, height: 10 });
  const refStep = exportStudioStep(refSrc, { name: 'fixture' }).text;

  // Multi-body document:
  // 1) Untouched surviving Body A BEFORE target (nodes 0..1 -> b1, volume 1200)
  // 2) Targeted Body B (nodes 2..4 -> b4, 40x30x12 plate + R4 hole)
  // 3) Untouched surviving Body C AFTER target (nodes 5..6 -> b6, shifts to nodes 2..3 -> b3, volume 750)
  let doc: StudioDoc = { ...emptyDoc(), process: 'fdm', printer: 'fdm-256' };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [100, 0], max: [120, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 6 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 12 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 3, side: 'solid' }, center: [20, 15], radius: 4, face: 'n3.top' });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [200, 0], max: [215, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 5, height: 5 });

  let bodies = await evalOk(doc);
  assert.deepEqual(bodies.map(b => b.key), ['b1', 'b4', 'b6']);
  doc = withLook(doc, bodies[1], { material: 'al6061' });
  doc = withLook(doc, bodies[0], { material: 'al6061' });
  bodies = await evalOk(doc);

  let state: ChatState = { doc, bodies };
  const addRef = await dispatchTool(state, 'add_reference', { name: 'fixture', step: refStep, at: { position: [0, 0, 30], rotation: [0, 0, 0] } }, evalFn);
  assert.equal(addRef.isError, false, addRef.content);
  state = addRef.state;
  const addDatum = await dispatchTool(state, 'add_datum', { reference: 'ref1', face: 'ref1.n1.bottom', kind: 'plane', name: 'ref bottom' }, evalFn);
  assert.equal(addDatum.isError, false, addDatum.content);
  state = addDatum.state;
  const addKeepout = await dispatchTool(state, 'add_keepout', { around: 'ref1', offset: 2, shape: 'box', clearance: 3 }, evalFn);
  assert.equal(addKeepout.isError, false, addKeepout.content);
  state = addKeepout.state;

  const requirements: Requirement[] = [
    { id: 'Q_BBOX', source: '40 long', hard: true, check: { op: '==', query: { fn: 'bbox', axis: 'x', body: 'b4' }, value: 40, tol: 0.01 } },
    { id: 'Q_VOL', source: 'vol >= 13000', hard: true, check: { op: '>=', query: { fn: 'volume', body: 'b4' }, value: 13000 } },
    { id: 'Q_MASS', source: 'mass > 10', hard: true, check: { op: '>=', query: { fn: 'mass', body: 'b4' }, value: 10 } },
    { id: 'Q_FACES_CURVED', source: '1 curved bore face', hard: true, check: { op: '==', query: { fn: 'count_faces_of_kind', kind: 'curved', body: 'b4' }, value: 1 } },
    { id: 'Q_MIN_WALL', source: 'min wall >= 5', hard: true, check: { op: '>=', query: { fn: 'min_wall', body: 'b4' }, value: 5 } },
    { id: 'Q_DRAFT', source: 'draft >= 0', hard: true, check: { op: '>=', query: { fn: 'draft_min', body: 'b4', pull: [0, 0, 1] }, value: 0 } },
    { id: 'Q_OVERHANG', source: 'no overhang', hard: true, check: { op: '<=', query: { fn: 'overhang_area', body: 'b4' }, value: 0 } },
    { id: 'Q_KEEPOUT', source: 'keepout clear >= 3', hard: true, check: { op: '>=', query: { fn: 'keepout', keepout: 'K1', body: 'b4' }, value: 3 } },
    { id: 'Q_CLEAR_A', source: 'gap from b4 to b1', hard: true, check: { op: '>=', query: { fn: 'clearance', a: 'b4', b: 'b1' }, value: 50 } },
    { id: 'Q_CLEAR_B', source: 'gap from b6 to b4', hard: true, check: { op: '>=', query: { fn: 'clearance', a: 'b6', b: 'b4' }, value: 150 } },
    { id: 'Q_DIST_ON', source: 'thickness 12', hard: true, check: { op: '==', query: { fn: 'distance_between', a: { normal: [0, 0, 1], on: 'b4' }, b: { normal: [0, 0, -1], on: 'b4' } }, value: 12, tol: 0.01 } },
    { id: 'Q_HOLE_STR', source: 'bore 8', hard: true, check: { op: '==', query: { fn: 'hole_diameter', face: 'n4.side0' }, value: 8, tol: 0.01 } },
    { id: 'Q_RAD_STR', source: 'radius 4', hard: true, check: { op: '==', query: { fn: 'radius', face: 'n4.side0' }, value: 4, tol: 0.01 } },
    { id: 'Q_DATUM_ON', source: 'top distance to datum', hard: true, check: { op: '>=', query: { fn: 'datum_distance', datum: 'D1', face: { normal: [0, 0, 1], on: 'b4' } }, value: 0 } },
    // Unaffected body A (b1 unchanged) + surviving shifted body C (b6 -> b3, feature 6 -> 3)
    { id: 'CTRL_B1', source: 'b1 volume 1200', hard: true, check: { op: '==', query: { fn: 'volume', body: 'b1' }, value: 1200, tol: 0.01 } },
    { id: 'CTRL_B6_VOL', source: 'b6 volume 750', hard: true, check: { op: '==', query: { fn: 'volume', body: 'b6' }, value: 750, tol: 0.01 } },
    { id: 'CTRL_B6_FEAT', source: 'b6 height 5 via feature selector', hard: true, check: { op: '==', query: { fn: 'distance_between', a: { feature: 6, role: 'top', on: 'b6' }, b: { feature: 6, role: 'bottom', on: 'b6' } }, value: 5, tol: 0.01 } },
    // Document-wide controls
    { id: 'CTRL_SOLIDS', source: '3 solids', hard: true, check: { op: '==', query: { fn: 'count_solids' }, value: 3 } },
    { id: 'CTRL_PRINT', source: 'print overhang rule', hard: true, check: { op: '>=', query: { fn: 'print_rule', rule: 'overhang', direction: [0, 0, 1] }, value: 0 } },
    { id: 'CTRL_STAB', source: 'stable upright', hard: true, check: { kind: 'stability', minMarginMm: 0.1, datumZ: 0 } },
  ];

  const setOut = await runTool(state, 'set_requirements', { requirements }, evalFn);
  assert.equal(setOut.isError, false, setOut.content);
  const preCheck = await runTool(setOut.state, 'check_spec', {}, evalFn);
  assert.equal(preCheck.isError, false, preCheck.content);
  const preRep = JSON.parse(preCheck.content);
  assert.deepEqual(preRep.summary, { pass: requirements.length, fail: 0, unknown: 0, hard_failing: 0 }, preCheck.content);

  // Commit remove-history targeting only 'b4' via runTool
  const frozenOut = await runTool(preCheck.state, 'run_command', {
    command: 'remove-history',
    bodies: ['b4'],
    values: {},
  }, evalFn);
  assert.equal(frozenOut.isError, false, frozenOut.content);
  assert.equal(frozenOut.changed, true);

  const frozenBodies = frozenOut.state.bodies;
  const frozenTargetKey = frozenBodies.find(b => Math.abs((b.volume ?? 0) - ANALYTIC_PLATE_VOLUME) < 1e-2)!.key;
  const shiftedSurvivingKey = frozenBodies.find(b => Math.abs((b.volume ?? 0) - 750) < 1e-2)!.key;
  assert.ok(frozenTargetKey !== 'b4', `Expected new body key for frozen plate, got ${frozenTargetKey}`);
  assert.equal(frozenBodies.some(b => b.key === 'b1'), true);
  assert.equal(shiftedSurvivingKey, 'b6');

  const reqById = new Map(frozenOut.state.doc.requirements!.map(r => [r.id, r]));
  assert.equal((reqById.get('Q_BBOX')!.check as { query: { body?: string } }).query.body, frozenTargetKey);
  assert.equal((reqById.get('Q_VOL')!.check as { query: { body?: string } }).query.body, frozenTargetKey);
  assert.equal((reqById.get('Q_MASS')!.check as { query: { body?: string } }).query.body, frozenTargetKey);
  assert.equal((reqById.get('Q_FACES_CURVED')!.check as { query: { body?: string } }).query.body, frozenTargetKey);
  assert.equal((reqById.get('Q_MIN_WALL')!.check as { query: { body?: string } }).query.body, frozenTargetKey);
  assert.equal((reqById.get('Q_DRAFT')!.check as { query: { body?: string } }).query.body, frozenTargetKey);
  assert.equal((reqById.get('Q_OVERHANG')!.check as { query: { body?: string } }).query.body, frozenTargetKey);
  assert.equal((reqById.get('Q_KEEPOUT')!.check as { query: { body?: string } }).query.body, frozenTargetKey);
  assert.deepEqual((reqById.get('Q_CLEAR_A')!.check as { query: { a: string; b: string } }).query, { fn: 'clearance', a: frozenTargetKey, b: 'b1' });
  assert.deepEqual((reqById.get('Q_CLEAR_B')!.check as { query: { a: string; b: string } }).query, { fn: 'clearance', a: shiftedSurvivingKey, b: frozenTargetKey });
  assert.deepEqual((reqById.get('Q_DIST_ON')!.check as { query: unknown }).query, {
    fn: 'distance_between',
    a: { normal: [0, 0, 1], on: frozenTargetKey },
    b: { normal: [0, 0, -1], on: frozenTargetKey },
  });
  assert.deepEqual((reqById.get('Q_HOLE_STR')!.check as { query: unknown }).query, {
    fn: 'hole_diameter',
    face: 'n4.side0',
  });
  assert.deepEqual((reqById.get('Q_RAD_STR')!.check as { query: unknown }).query, {
    fn: 'radius',
    face: 'n4.side0',
  });
  assert.deepEqual((reqById.get('Q_DATUM_ON')!.check as { query: unknown }).query, {
    fn: 'datum_distance',
    datum: 'D1',
    face: { normal: [0, 0, 1], on: frozenTargetKey },
  });
  assert.equal((reqById.get('CTRL_B1')!.check as { query: { body?: string } }).query.body, 'b1');
  assert.equal((reqById.get('CTRL_B6_VOL')!.check as { query: { body?: string } }).query.body, shiftedSurvivingKey);
  assert.deepEqual((reqById.get('CTRL_B6_FEAT')!.check as { query: unknown }).query, {
    fn: 'distance_between',
    a: { feature: 4, role: 'top', on: shiftedSurvivingKey },
    b: { feature: 4, role: 'bottom', on: shiftedSurvivingKey },
  });
  assert.deepEqual(reqById.get('CTRL_SOLIDS')!.check, { op: '==', query: { fn: 'count_solids' }, value: 3 });
  assert.deepEqual(reqById.get('CTRL_PRINT')!.check, { op: '>=', query: { fn: 'print_rule', rule: 'overhang', direction: [0, 0, 1] }, value: 0 });
  assert.deepEqual(reqById.get('CTRL_STAB')!.check, { kind: 'stability', minMarginMm: 0.1, datumZ: 0 });

  const postCheck = await runTool(frozenOut.state, 'check_spec', {}, evalFn);
  assert.equal(postCheck.isError, false, postCheck.content);
  assert.deepEqual(JSON.parse(postCheck.content).summary, { pass: requirements.length, fail: 0, unknown: 0, hard_failing: 0 }, postCheck.content);

  // Encode -> readStudioFile fresh evaluation also preserves all checks
  const reopened = await readStudioFile(encodeStudioFile(frozenOut.state.doc));
  assert.ok(!('error' in reopened));
  const reopenedBodies = await evalOk(reopened.doc);
  const reopenedCheck = await runTool({ doc: reopened.doc, bodies: reopenedBodies }, 'check_spec', {}, evalFn);
  assert.deepEqual(JSON.parse(reopenedCheck.content).summary, { pass: requirements.length, fail: 0, unknown: 0, hard_failing: 0 }, reopenedCheck.content);
});

test('remove-history refuses loaded, ambiguous, or collapsed-feature requirements without mutating document or weakening specs', async () => {
  const evalFn = async (d: StudioDoc) => evaluatePart(d, 1);
  const basePlate = buildMultiFeaturePlate();
  const baseBodies = await evalOk(basePlate);
  assert.equal(baseBodies[0].key, 'b2');

  const expectRefused = async (
    label: string,
    doc: StudioDoc,
    bodies: BodyResult[],
    expectedReqId: string,
    targetBodyKey = bodies[0].key,
  ) => {
    const beforeSnapshot = structuredClone(doc);
    const targetIdx = bodies.findIndex(b => b.key === targetBodyKey);
    assert.notEqual(targetIdx, -1, `${label}: target body ${targetBodyKey} missing`);
    const targetBody = bodies[targetIdx];
    const analysis = analyzeRemoveHistory(doc, targetBody.ref!, targetBody.family);
    assert.equal(analysis.ok, false, `${label}: expected analyzeRemoveHistory refusal`);
    if (!analysis.ok) {
      assert.equal(analysis.code, 'REMOVE_HISTORY_DEPENDENCY', `${label}: ${analysis.reason}`);
      assert.ok(analysis.reason.includes(expectedReqId), `${label}: reason "${analysis.reason}" should name ${expectedReqId}`);
    }

    assert.throws(
      () => applyRemoveHistory(doc, bodies, targetIdx),
      (err: unknown) => {
        const e = err as { code?: string; message?: string };
        return e.code === 'REMOVE_HISTORY_DEPENDENCY' && (e.message ?? '').includes(expectedReqId);
      },
      `${label}: applyRemoveHistory must throw REMOVE_HISTORY_DEPENDENCY naming ${expectedReqId}`,
    );

    const out = await runTool({ doc, bodies }, 'run_command', {
      command: 'remove-history',
      bodies: [targetBodyKey],
      values: {},
    }, evalFn);
    assert.equal(out.isError, true, `${label}: expected runTool error`);
    assert.equal(out.changed, false, `${label}: must not mark changed on refusal`);
    assert.equal(out.state.doc, doc, `${label}: state.doc reference must remain intact on refusal`);
    assert.deepEqual(doc, beforeSnapshot, `${label}: input doc must not be mutated`);
    assert.match(JSON.parse(out.content).error, new RegExp(expectedReqId), `${label}: tool error must name ${expectedReqId}`);
  };

  // Loaded unknown query.fn
  await expectRefused('unknown query fn', {
    ...basePlate,
    requirements: [{ id: 'REQ_UNKNOWN_FN', source: 'future metric', hard: true, check: { op: '>=', query: { fn: 'future_metric', body: 'b2' }, value: 1 } } as unknown as Requirement],
  }, baseBodies, 'REQ_UNKNOWN_FN');

  // Extra unexpected operand key on a typed query
  await expectRefused('extra query key', {
    ...basePlate,
    requirements: [{ id: 'REQ_EXTRA_QUERY_KEY', source: 'extra operand', hard: true, check: { op: '>=', query: { fn: 'volume', body: 'b2', hiddenTarget: 'b2' }, value: 100 } } as unknown as Requirement],
  }, baseBodies, 'REQ_EXTRA_QUERY_KEY');

  // Extra unexpected key inside FaceSelector
  await expectRefused('extra selector key', {
    ...basePlate,
    requirements: [{ id: 'REQ_EXTRA_SEL_KEY', source: 'extra selector field', hard: true, check: { op: '==', query: { fn: 'distance_between', a: { normal: [0, 0, 1], on: 'b2', extraRef: 'b2' }, b: { normal: [0, 0, -1], on: 'b2' } }, value: 12 } } as unknown as Requirement],
  }, baseBodies, 'REQ_EXTRA_SEL_KEY');

  // EdgeSelector { between, on } with collapsed or ambiguous form, vs valid edge-between missing body ref etc.:
  // Ambiguous pre-hole extrude key b1 (oldLookKey) instead of evaluated b2
  await expectRefused('ambiguous oldLookKey b1', {
    ...basePlate,
    requirements: [{ id: 'REQ_OLD_LOOK_KEY', source: 'stale extrude body key', hard: true, check: { op: '>=', query: { fn: 'volume', body: 'b1' }, value: 1000 } }],
  }, baseBodies, 'REQ_OLD_LOOK_KEY');

  // Non-canonical body keys ('b02', 'b2_solid', body display name 'Plate')
  for (const [label, badKey] of [
    ['zero-padded b02', 'b02'],
    ['legacy b2_solid', 'b2_solid'],
    ['display name Plate', 'Plate'],
  ] as const) {
    await expectRefused(label, {
      ...basePlate,
      requirements: [{ id: 'REQ_ALIAS_BODY', source: label, hard: true, check: { op: '>=', query: { fn: 'volume', body: badKey }, value: 1000 } }],
    }, baseBodies, 'REQ_ALIAS_BODY');
  }

  // Malformed empty body string or pre-existing newBodyKey collision ('b3')
  await expectRefused('collision with future base key b3', {
    ...basePlate,
    requirements: [{ id: 'REQ_COLLIDES_B3', source: 'points to future key', hard: true, check: { op: '>=', query: { fn: 'volume', body: 'b3' }, value: 1000 } }],
  }, baseBodies, 'REQ_COLLIDES_B3');

  // Duplicate requirement ids
  await expectRefused('duplicate requirement id', {
    ...basePlate,
    requirements: [
      { id: 'REQ_DUP', source: 'first', hard: true, check: { op: '>=', query: { fn: 'volume', body: 'b2' }, value: 1000 } },
      { id: 'REQ_DUP', source: 'second', hard: true, check: { op: '>=', query: { fn: 'volume' }, value: 1000 } },
    ],
  }, baseBodies, 'REQ_DUP');

  // Collapsed numeric { feature, role } selector
  await expectRefused('collapsed feature/role selector', {
    ...basePlate,
    requirements: [{ id: 'REQ_FEAT_SEL', source: '8mm hole by feature id', hard: true, check: { op: '==', query: { fn: 'hole_diameter', face: { feature: 2, role: 'side0' } }, value: 8 } }],
  }, baseBodies, 'REQ_FEAT_SEL');

  // EdgeSelector { between } where one of between entries is a collapsed numeric { feature, role }
  await expectRefused('collapsed feature inside EdgeSelector between', {
    ...basePlate,
    requirements: [{ id: 'REQ_BETWEEN_FEAT', source: 'edge between collapsed features', hard: true, check: { op: '==', query: { fn: 'distance_between', a: { between: [{ feature: 1, role: 'top' }, 'n2.side0'] }, b: 'n1.bottom' }, value: 4 } }],
  }, baseBodies, 'REQ_BETWEEN_FEAT');

  // Unexpected field inside EdgeSelector { between, on }
  await expectRefused('unexpected on field on EdgeSelector', {
    ...basePlate,
    requirements: [{ id: 'REQ_BETWEEN_EXTRA', source: 'edge selector extra field', hard: true, check: { op: '==', query: { fn: 'distance_between', a: { between: ['n1.top', 'n2.side0'], on: 'b2' } as unknown as string, b: 'n1.bottom' }, value: 4 } }],
  }, baseBodies, 'REQ_BETWEEN_EXTRA');

  // distance_between with valid EdgeSelector { between: [{ normal, on: 'b2' }, ...] } rebinds inner body keys cleanly
  const edgeBetweenDoc: StudioDoc = {
    ...basePlate,
    requirements: [{
      id: 'REQ_BETWEEN_REBIND',
      source: 'edge between body-scoped normals',
      hard: true,
      check: {
        op: '==',
        query: {
          fn: 'distance_between',
          a: { between: [{ normal: [0, 0, 1], on: 'b2' }, { normal: [1, 0, 0], on: 'b2' }] },
          b: { normal: [0, 0, -1], on: 'b2' },
        },
        value: 12,
      },
    }],
  };
  const edgeFrozen = applyRemoveHistory(edgeBetweenDoc, baseBodies, 0);
  assert.deepEqual((edgeFrozen.requirements![0].check as { query: unknown }).query, {
    fn: 'distance_between',
    a: { between: [{ normal: [0, 0, 1], on: 'b3' }, { normal: [1, 0, 0], on: 'b3' }] },
    b: { normal: [0, 0, -1], on: 'b3' },
  });

  // planar_wall / radial_wall targeting a collapsed body face (wall telemetry unavailable on base-feature)
  const topFaceIdx = baseBodies[0].mesh.faces.findIndex(f => f.name === 'n1.top');
  assert.ok(topFaceIdx >= 0);
  const offsetPlate = offsetFaceCommand.build!(
    { doc: basePlate, bodies: baseBodies, selection: { faces: [{ body: 0, face: topFaceIdx }], edges: [], bodies: [] } },
    { offsetMode: 'distance', d: 2 },
  );
  const offsetBodies = await evalOk(offsetPlate);
  await expectRefused('planar_wall on collapsed body', {
    ...offsetPlate,
    requirements: [{ id: 'REQ_PLANAR_WALL', source: 'offset wall', hard: true, check: { op: '==', query: { fn: 'planar_wall', a: 'n1.bottom', b: 'n3.top' }, value: 14 } }],
  }, offsetBodies, 'REQ_PLANAR_WALL');

  await expectRefused('radial_wall on collapsed body', {
    ...basePlate,
    requirements: [{ id: 'REQ_RADIAL_WALL', source: 'bore radial wall', hard: true, check: { op: '==', query: { fn: 'radial_wall', a: 'n2.side0', b: 'n1.side0' }, value: 11 } }],
  }, baseBodies, 'REQ_RADIAL_WALL');

  // gear_*, library_check, and hole_alignment referencing collapsed features
  await expectRefused('gear_center_distance referencing collapsed node', {
    ...basePlate,
    requirements: [{ id: 'REQ_GEAR_COLLAPSED', source: 'gear spacing', hard: true, check: { op: '==', query: { fn: 'gear_center_distance', a: 'n1', b: 'n2' }, value: 10 } }],
  }, baseBodies, 'REQ_GEAR_COLLAPSED');

  await expectRefused('library_check referencing collapsed node', {
    ...basePlate,
    requirements: [{ id: 'REQ_LIB_COLLAPSED', source: 'boss margin', hard: true, check: { op: '>=', query: { fn: 'library_check', feature: 'n2', check: 'engagement' }, value: 1 } }],
  }, baseBodies, 'REQ_LIB_COLLAPSED');

  await expectRefused('hole_alignment referencing collapsed feature id', {
    ...basePlate,
    requirements: [{ id: 'REQ_ALIGN_COLLAPSED', source: 'standoff alignment', hard: true, check: { op: '<=', query: { fn: 'hole_alignment', board: 'base', features: ['n2'] }, value: 0.05 } }],
  }, baseBodies, 'REQ_ALIGN_COLLAPSED');
});
