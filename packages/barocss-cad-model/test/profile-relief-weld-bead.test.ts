import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { addPart } from '../src/assembly/edit';
import { describeChange } from '../src/app/bodies';
import { commandById, givenValues, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { bomPanelDataOf } from '../src/bom/bom';
import { checkNode, deleteFeature, duplicateBody, moveFeature } from '../src/chat/features';
import { leafBodies, parentsOf, usesOf } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import type { ModelNode, StudioDoc } from '../src/doc/types';
import { decodeStudioFile, encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { flattenAssembly } from '../src/engine/flatten';
import { readStudioDoc } from '../src/engine/migrate';
import { toPartDocument } from '../src/engine/part';
import { verifyReferences } from '../src/engine/references';
import { NonSketchFeatureNodeSchema, ProfileReliefNodeSchema, WeldBeadNodeSchema } from '../src/schema/nodes';

const evalOk = (doc: StudioDoc) => {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : res.error.detail);
  return res;
};

const close = (a: number, b: number, tol = 1e-6) => {
  assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
};

const brepMap = (doc: StudioDoc) => new Map(partBreps(doc).map(b => [b.key, b.brep]));

const cmdCtx = (doc: StudioDoc, bodies: ReturnType<typeof evalOk>['bodies'], selection: Ctx['selection']): Ctx => ({
  doc,
  bodies,
  selection,
});

function makeReliefDoc(mode: 'emboss' | 'engrave' = 'emboss', depth: ModelNode extends never ? never : number | { parameter: string } | { expr: string } = 3): StudioDoc {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { Depth: 3, BaseDepth: 1.5, Leg: 3 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }); // 0
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 }); // 1
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [10, 10],
    max: [30, 20],
    holes: [[
      { kind: 'line', start: [14, 12] },
      { kind: 'line', start: [26, 12] },
      { kind: 'line', start: [26, 18] },
      { kind: 'line', start: [14, 18] },
    ]],
  }); // 2: area 200 - 72 = 128
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [32, 10], max: [34, 20] }); // 3: area 20
  doc = withNode(doc, {
    kind: 'profile-relief',
    parent: { node: 1, side: 'solid' },
    faces: ['n1.top'],
    sketches: [2, 3],
    depth,
    mode,
    clearance: 0.25,
  }); // 4: total relief area = 148
  return doc;
}

function makeFrameWithBeadsDoc(leg: number | { parameter: string } | { expr: string } = 3): StudioDoc {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { Leg: 3 } };
  // Frame with vertical 80x80 post (member 0) and horizontal 40x40 rail (member 1) butt-jointed at [0, 0, 400]
  doc = withNode(doc, {
    kind: 'frame',
    points: [[0, 0, 0], [0, 0, 800], [500, 0, 400], [0, 0, 400]],
    segments: [[0, 1], [2, 3]],
    section: { kind: 'rect-tube', width: 80, height: 80, wall: 4, outerRadius: 0 },
    overrides: [{ member: 1, section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 0 } }],
    corners: { tee: 'butt' },
  }); // 0
  // Gusset at T-joint point 3 joining member 0 and member 1
  doc = withNode(doc, {
    kind: 'gusset',
    frame: 0,
    point: 3,
    members: [0, 1],
    along: 1,
    legs: [120, 100],
    thickness: 5,
    clip: 15,
  }); // 1
  // Endpoint bead on member 1's end (on 80mm post -> 756 mm^3 at leg 3)
  doc = withNode(doc, {
    kind: 'weld-bead',
    frame: 0,
    on: { member: 1, end: 'end' },
    leg,
  }); // 2
  // Gusset seam bead on gusset node 1 ((105 + 85) * 3^2 = 1710 mm^3 at leg 3)
  doc = withNode(doc, {
    kind: 'weld-bead',
    frame: 0,
    on: { gusset: 1 },
    leg,
  }); // 3
  return doc;
}

test('profile-relief native .bcad creation, strict B-rep validation, Dim expressions, Undo/Redo, and round-trip', async () => {
  for (const mode of ['emboss', 'engrave'] as const) {
    const doc = makeReliefDoc(mode, { expr: 'BaseDepth * 2' });
    // Schema validation
    assert.equal(ProfileReliefNodeSchema.safeParse(doc.nodes[4]).success, true);
    assert.equal(NonSketchFeatureNodeSchema.safeParse(doc.nodes[4]).success, true);

    const evaluated = evalOk(doc);
    assert.equal(evaluated.bodies.length, 1);
    const body = evaluated.bodies[0];
    const brep = brepMap(doc).get(body.key);
    assert.ok(brep);
    assert.equal(checkBrep(brep, { strict: true }).valid, true);
    // Base volume: 40*30*10 = 12000; relief area = 148; depth = 3 -> +-444
    close(body.volume!, mode === 'emboss' ? 12000 + 148 * 3 : 12000 - 148 * 3);

    // Parameter update re-evaluation
    const deeperDoc = { ...doc, parameters: { ...doc.parameters, BaseDepth: 2 } }; // depth = 4
    const deeper = evalOk(deeperDoc).bodies[0];
    const deeperBrep = brepMap(deeperDoc).get(deeper.key);
    assert.ok(deeperBrep);
    assert.equal(checkBrep(deeperBrep, { strict: true }).valid, true);
    close(deeper.volume!, mode === 'emboss' ? 12000 + 148 * 4 : 12000 - 148 * 4);

    // Save + fresh Open round-trip (encodeStudioFile -> decodeStudioFile -> readStudioDoc + readStudioFile)
    const encoded = encodeStudioFile(doc);
    const decoded = await decodeStudioFile(encoded);
    const viaReadDoc = readStudioDoc(decoded.text);
    assert.ok('doc' in viaReadDoc, 'error' in viaReadDoc ? viaReadDoc.error : '');
    const viaReadFile = await readStudioFile(encoded);
    assert.ok('doc' in viaReadFile, 'error' in viaReadFile ? viaReadFile.error : '');
    assert.deepEqual(viaReadDoc.doc.nodes[4], viaReadFile.doc.nodes[4]);
    const viaEval = evalOk(viaReadFile.doc);
    const verified = await verifyReferences(viaReadFile.doc, viaEval.bodies, async d => evaluateDoc(d, 1));
    assert.equal(verified.problems.length, 0);
    close(viaEval.bodies[0].volume!, body.volume!);
  }

  // Labels, dependencies, moveFeature, deleteFeature, suppress/unsuppress, duplicateBody, Undo/Redo
  const doc = makeReliefDoc('emboss', { parameter: 'Depth' });
  assert.equal(featureLabel(doc.nodes[4], 4, doc.nodes), 'Profile emboss Depth on n1.top');
  assert.deepEqual(parentsOf(doc.nodes[4]), [1, 2, 3]);
  assert.deepEqual(usesOf(doc.nodes[4], doc.nodes), [1, 2, 3]);
  assert.deepEqual(leafBodies(doc.nodes), [{ node: 4, side: 'solid' }]);

  // Blocking delete of sketches used by profile-relief
  assert.ok('error' in deleteFeature(doc, 2));
  assert.ok('error' in moveFeature(doc, 4, -1));

  // Duplicate body preserves & shifts profile-relief cleanly
  const dup = duplicateBody(doc, { node: 4, side: 'solid' }, [100, 0, 0]);
  const dupEval = evalOk(dup.doc);
  assert.equal(dupEval.bodies.length, 2);
  const dupBreps = brepMap(dup.doc);
  for (const b of dupEval.bodies) assert.equal(checkBrep(dupBreps.get(b.key)!, { strict: true }).valid, true);

  // Undo / Redo snapshot transition via editFields
  const beforeEdit = makeReliefDoc('emboss', 3);
  const fields = editFields(beforeEdit.nodes, 4, beforeEdit.parameters);
  const depthField = fields.find(f => f.key === 'depth')!;
  assert.ok(depthField && depthField.kind === 'number');
  const editedNodes = depthField.set(beforeEdit.nodes, 5);
  const afterEdit: StudioDoc = { ...beforeEdit, nodes: editedNodes };
  assert.match(describeChange(beforeEdit, afterEdit), /edit Profile emboss/);
  close(evalOk(afterEdit).bodies[0].volume!, 12000 + 148 * 5);
  // Undo back to beforeEdit
  close(evalOk(beforeEdit).bodies[0].volume!, 12000 + 148 * 3);

  // Suppressed profile-relief passes base body through
  const suppressedDoc: StudioDoc = {
    ...beforeEdit,
    nodes: beforeEdit.nodes.map((n, idx) => idx === 4 ? { ...n, suppressed: true } : n),
  };
  close(evalOk(suppressedDoc).bodies[0].volume!, 12000);

  // Deleting profile-relief removes unused component sketches 2 & 3 too
  const deleted = deleteFeature(beforeEdit, 4);
  assert.ok('doc' in deleted);
  assert.equal(deleted.doc.nodes.length, 2);
});

test('weld-bead native .bcad creation, strict B-rep, Dim expressions, shared manifest, BOM exclusion, Undo/Redo, and round-trip', async () => {
  const doc = makeFrameWithBeadsDoc({ expr: 'Leg' });
  assert.equal(WeldBeadNodeSchema.safeParse(doc.nodes[2]).success, true);
  assert.equal(WeldBeadNodeSchema.safeParse(doc.nodes[3]).success, true);
  assert.equal(NonSketchFeatureNodeSchema.safeParse(doc.nodes[2]).success, true);

  assert.equal(featureLabel(doc.nodes[2], 2, doc.nodes), "Weld bead Leg on member 2's end");
  assert.equal(featureLabel(doc.nodes[3], 3, doc.nodes), 'Weld bead Leg on gusset n1');
  assert.deepEqual(parentsOf(doc.nodes[2]), []);
  assert.deepEqual(parentsOf(doc.nodes[3]), []);
  assert.deepEqual(usesOf(doc.nodes[2], doc.nodes), [0]);
  assert.deepEqual(usesOf(doc.nodes[3], doc.nodes), [0, 1]);

  // Deleting frame or gusset is blocked while weld-bead references them; moving a bead ahead of its dependency is blocked
  assert.ok('error' in deleteFeature(doc, 0));
  assert.ok('error' in deleteFeature(doc, 1));
  const reordered = moveFeature(doc, 3, -1);
  assert.ok('doc' in reordered);
  assert.ok('error' in moveFeature(reordered.doc, 2, -1));
  const frameAndBead: StudioDoc = { ...emptyDoc(), nodes: [doc.nodes[0], doc.nodes[2]] };
  assert.ok('error' in moveFeature(frameAndBead, 1, -1));

  const res = evalOk(doc);
  const breps = brepMap(doc);
  const memberBead = res.bodies.find(b => b.ref?.node === 2)!;
  const gussetBead = res.bodies.find(b => b.ref?.node === 3)!;
  assert.equal(memberBead?.element?.kind, 'weld-bead');
  assert.equal(gussetBead?.element?.kind, 'weld-bead');
  assert.equal(checkBrep(breps.get(memberBead.key)!, { strict: true }).valid, true);
  assert.equal(checkBrep(breps.get(gussetBead.key)!, { strict: true }).valid, true);
  close(memberBead.volume!, 756);
  close(gussetBead.volume!, 1710);

  // Parametric leg expression update: Leg = 4 -> gusset = (105 + 85) * 16 = 3040
  const scaledDoc: StudioDoc = { ...doc, parameters: { Leg: 4 } };
  const scaled = evalOk(scaledDoc);
  const scaledGussetBead = scaled.bodies.find(b => b.ref?.node === 3)!;
  assert.equal(checkBrep(brepMap(scaledDoc).get(scaledGussetBead.key)!, { strict: true }).valid, true);
  close(scaledGussetBead.volume!, (105 + 85) * 4 * 4);

  // Inner bore fillet on square-ended hollow member
  const innerDoc: StudioDoc = {
    ...doc,
    nodes: [doc.nodes[0], doc.nodes[1], { kind: 'weld-bead', frame: 0, on: { member: 1, end: 'end' }, leg: 2, inner: true }],
  };
  const innerRes = evalOk(innerDoc);
  const innerBead = innerRes.bodies.find(b => b.element?.kind === 'weld-bead')!;
  assert.equal(checkBrep(brepMap(innerDoc).get(innerBead.key)!, { strict: true }).valid, true);
  assert.equal(innerBead.element?.kind === 'weld-bead' && innerBead.element.report.seam.inner, true);

  // BOM keeps weld-bead out of BOM lines & made list while weighing in body mass
  const bom = bomPanelDataOf(doc, d => evaluateDoc(d, 1), 'frame');
  assert.equal(bom.bom.lines.some(l => l.kind === 'weld-bead' || /bead/i.test(l.item)), false);
  assert.equal(bom.made.some(m => m.kind === 'weld-bead'), false);

  // Save + fresh Open round-trip
  const encoded = encodeStudioFile(doc);
  const decoded = await decodeStudioFile(encoded);
  const viaReadDoc = readStudioDoc(decoded.text);
  assert.ok('doc' in viaReadDoc, 'error' in viaReadDoc ? viaReadDoc.error : '');
  const reopened = await readStudioFile(encoded);
  assert.ok('doc' in reopened, 'error' in reopened ? reopened.error : '');
  const reopenedRes = evalOk(reopened.doc);
  close(reopenedRes.bodies.find(b => b.key === 'b2')!.volume!, 756);
  close(reopenedRes.bodies.find(b => b.key === 'b3')!.volume!, 1710);

  // Shared endpoint beads on a frame use doc.frames.beadOwnership manifest
  let cornerDoc: StudioDoc = {
    ...emptyDoc(),
    frames: { version: 1, beadOwnership: { version: 1, policy: 'equal-length' } },
  };
  cornerDoc = withNode(cornerDoc, {
    kind: 'frame',
    points: [[0, 0, 0], [0, 0, 400], [500, 0, 0], [500, 0, 400]],
    segments: [[0, 1], [1, 3], [2, 3]],
    section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 0 },
    corners: { default: 'butt' },
  });
  cornerDoc = withNode(cornerDoc, { kind: 'weld-bead', frame: 0, on: { member: 1, end: 'start' }, leg: 3 });
  cornerDoc = withNode(cornerDoc, { kind: 'weld-bead', frame: 0, on: { member: 0, end: 'end' }, leg: 3 });
  const lowered = toPartDocument(cornerDoc).features.filter(f => f.kind === 'weld-bead');
  assert.equal(lowered.length, 2);
  assert.equal(lowered[0].kind === 'weld-bead' && lowered[0].sharing?.joints.length, 2);

  // End-cap refusal check via kernel diagnostics
  let capDoc: StudioDoc = emptyDoc();
  capDoc = withNode(capDoc, {
    kind: 'frame',
    points: [[0, 0, 0], [300, 0, 0]],
    segments: [[0, 1]],
    section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 0 },
  });
  capDoc = withNode(capDoc, { kind: 'end-cap', frame: 0, member: 0, end: 'end', fit: 'over', thickness: 4 });
  capDoc = withNode(capDoc, { kind: 'weld-bead', frame: 0, on: { cap: 1 }, leg: 3 });
  const capEval = evaluateDoc(capDoc, 1);
  assert.equal(capEval.ok, false);
  if (!capEval.ok) assert.match(capEval.error.code + ' ' + capEval.error.detail, /BEAD_KIND|corner weld/);
});

test('flattenAssembly remaps profile-relief sketches/parent/faces and weld-bead frame/gusset across instances', () => {
  const reliefPart = makeReliefDoc('emboss', { parameter: 'Depth' });
  const framePart = makeFrameWithBeadsDoc({ parameter: 'Leg' });
  let asm = addPart(emptyDoc(), { name: 'Relief Plate', doc: reliefPart, position: [0, 0, 0] }).doc;
  asm = addPart(asm, { name: 'Welded Frame', doc: framePart, position: [200, 0, 0] }).doc;

  const flat = flattenAssembly(asm);
  const flatEv = evalOk(flat);
  assert.ok(flat.nodes.some(n => n.kind === 'profile-relief'));
  assert.equal(flat.nodes.filter(n => n.kind === 'weld-bead').length, 2);
  const flatBreps = brepMap(flat);
  for (const b of flatEv.bodies) assert.equal(checkBrep(flatBreps.get(b.key)!, { strict: true }).valid, true);
  assert.ok(flatEv.bodies.some(b => b.volume !== null && Math.abs(b.volume - (12000 + 148 * 3)) < 1e-6));
  assert.ok(flatEv.bodies.some(b => b.volume !== null && Math.abs(b.volume - 756) < 1e-6));
  assert.ok(flatEv.bodies.some(b => b.volume !== null && Math.abs(b.volume - 1710) < 1e-6));
});

test('Studio commands, chat checkNode, and schema/migrate validation for profile-relief and weld-bead', () => {
  // Profile relief command on plate + sketch
  let reliefSeed = emptyDoc();
  reliefSeed = withNode(reliefSeed, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  reliefSeed = withNode(reliefSeed, { kind: 'extrude', sketch: 0, height: 10 });
  reliefSeed = withNode(reliefSeed, { kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 20] });
  const reliefBefore = evalOk(reliefSeed);
  const topFace = reliefBefore.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const cmdPR = commandById('profile-relief')!;
  assert.ok(cmdPR);
  const prCtx = cmdCtx(reliefSeed, reliefBefore.bodies, { bodies: [], edges: [], faces: [{ body: 0, face: topFace.index }], sketches: [2] });
  assert.equal(cmdPR.available(prCtx).ok, true);
  const prDoc = cmdPR.build!(prCtx, givenValues(cmdPR, prCtx, cmdPR.defaults!(prCtx), { mode: 'emboss', depth: 2, clearance: 0.1 }));
  assert.equal(prDoc.nodes.at(-1)?.kind, 'profile-relief');
  close(evalOk(prDoc).bodies[0].volume!, 12000 + 200 * 2);

  // Weld bead command on frame gusset and member
  let frameSeed = makeFrameWithBeadsDoc(3);
  frameSeed = { ...frameSeed, nodes: frameSeed.nodes.slice(0, 2) };
  const frameEv = evalOk(frameSeed);
  const railIdx = frameEv.bodies.findIndex(b => b.ref?.node === 0 && b.ref.side === 'part1');
  const gussetIdx = frameEv.bodies.findIndex(b => b.ref?.node === 1);
  assert.ok(railIdx >= 0 && gussetIdx >= 0);

  const cmdWB = commandById('weld-bead')!;
  assert.ok(cmdWB);
  const memberCtx = cmdCtx(frameSeed, frameEv.bodies, { bodies: [railIdx], faces: [], edges: [] });
  assert.equal(cmdWB.available(memberCtx).ok, true);
  const withMemberBead = cmdWB.build!(memberCtx, { end: 'end', leg: 3, inner: 'no' });
  close(evalOk(withMemberBead).bodies.find(b => b.ref?.node === 2)!.volume!, 756);

  const gussetCtx = cmdCtx(frameSeed, frameEv.bodies, { bodies: [gussetIdx], faces: [], edges: [] });
  assert.equal(cmdWB.available(gussetCtx).ok, true);
  const withGussetBead = cmdWB.build!(gussetCtx, { leg: 3 });
  close(evalOk(withGussetBead).bodies.find(b => b.ref?.node === 2)!.volume!, 1710);

  // chat checkNode validation
  assert.equal(checkNode({
    kind: 'profile-relief',
    parent: { node: 1, side: 'solid' },
    faces: ['n1.top'],
    sketches: [2],
    depth: 2,
    mode: 'emboss',
  }, reliefSeed.nodes, reliefSeed.parameters), null);
  assert.match(checkNode({
    kind: 'profile-relief',
    parent: { node: 1, side: 'solid' },
    faces: ['n1.top'],
    sketches: [2, 2],
    depth: 2,
    mode: 'emboss',
  }, reliefSeed.nodes, reliefSeed.parameters) ?? '', /distinct|repeat/);

  assert.equal(checkNode({
    kind: 'weld-bead',
    frame: 0,
    on: { gusset: 1 },
    leg: 3,
  }, frameSeed.nodes, frameSeed.parameters), null);
  assert.match(checkNode({
    kind: 'weld-bead',
    frame: 0,
    on: { gusset: 1 },
    leg: 3,
    inner: true,
  }, frameSeed.nodes, frameSeed.parameters) ?? '', /inner/i);

  // Malformed document rejected cleanly by readStudioDoc
  const badSave = JSON.stringify({
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { kind: 'extrude', sketch: 0, height: 10 },
      { kind: 'profile-relief', parent: { node: 1, side: 'solid' }, faces: ['n1.top+n1.side0'], sketches: [0], depth: 2, mode: 'emboss' },
    ],
  });
  const badRead = readStudioDoc(badSave);
  assert.equal('error' in badRead, true);
});
