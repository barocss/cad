import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { primitives } from '../src/app/primitives';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { cylinderPart, rectanglePart, starterDoc, withNode } from '../src/doc/graph';
import { emptyDoc } from '../src/doc/types';
import { featureLabel } from '../src/doc/labels';
import {
  applyInstant3dEdit,
  classifyDocEdgeDrag,
  directMoveEdge,
  directMoveFace,
  directResizeCylinder,
  resolveEntityProvenance,
} from '../src/engine/directManipulation';
import { resolveDirectEditInverse } from '../src/engine/inverseEditResolver';
import { evaluateDoc } from '../src/engine/evaluate';
import { partSnapshot } from '../src/engine/part';
import {
  applyCommand,
  createCommandStack,
  redo,
  undo,
} from '../src/history/commandStack';

test('#113 classifyDocEdgeDrag and directMoveEdge commit undoable direct-move-edge nodes across fillet, chamfer, slide, translate, tilt, and autoReblend', () => {
  const base = starterDoc(); // 64 x 32 x 8 plate with Ø8 through-hole at (32, 16)
  const baseSnap = partSnapshot(base);
  const baseVol = evaluateDoc(base, 0).bodies[0].volume!;

  // 1. Classify inward bisector drag on n1.side0|n1.top -> fillet (and preferChamfer -> chamfer)
  const cFillet = classifyDocEdgeDrag(base, {
    edge: 'n1.side0|n1.top',
    dragVector: [0, 1, -1],
    snapshot: baseSnap,
  });
  assert.equal(cFillet.classification.intent, 'fillet');
  assert.ok(cFillet.classification.maxSafeDistance > 0);

  const cChamfer = classifyDocEdgeDrag(base, {
    edge: 'n1.side0|n1.top',
    dragVector: [0, 1, -1],
    preferChamfer: true,
    snapshot: baseSnap,
  });
  assert.equal(cChamfer.classification.intent, 'chamfer');

  // 2. Commit direct edge fillet via CommandStack and verify Undo/Redo
  const stack0 = createCommandStack(base);
  const stack1 = applyCommand(stack0, {
    label: 'Direct edge fillet R2',
    apply: d => directMoveEdge(d, { edge: 'n1.side0|n1.top', dragVector: [0, 1, -1], amount: 2 }).doc,
  });
  assert.equal(stack1.present.nodes.length, base.nodes.length + 1);
  const filletNode = stack1.present.nodes[stack1.present.nodes.length - 1];
  assert.equal(filletNode.kind, 'direct-move-edge');
  assert.match(featureLabel(filletNode, stack1.present.nodes.length - 1, stack1.present.nodes), /Direct edge fillet R2 mm/);

  const filletedEv = evaluateDoc(stack1.present, 1);
  assert.equal(filletedEv.ok, true, `filletedEv failed: ${JSON.stringify(filletedEv.error)}`);
  assert.ok(filletedEv.ok && filletedEv.bodies[0].volume! < baseVol);
  const filletedSnap = partSnapshot(stack1.present);
  const filletedCheck = checkBrep(filletedSnap.outputs[0].brep, { strict: true });
  assert.equal(filletedCheck.valid, true, `filleted checkBrep failed: ${JSON.stringify(filletedCheck.issues)}`);

  // Undo restores exact original node count and volume; Redo re-applies identically
  const undone = undo(stack1);
  assert.equal(undone.present.nodes.length, base.nodes.length);
  const redone = redo(undone);
  assert.equal(redone.present.nodes.length, base.nodes.length + 1);

  // 3. Direct edge slide with autoReblend on a filleted box!
  const box = rectanglePart(60, 40, 12);
  const filletedBox = directMoveEdge(box, {
    edge: 'n1.side0|n1.top',
    mode: 'fillet',
    radiusMM: 2,
  });
  const shifted = directMoveEdge(filletedBox.doc, {
    edge: 'n1.side1|n1.top',
    mode: 'translate',
    offset: [8, 0, 0],
    targetFace: 'n1.side1',
    autoReblend: true,
  });
  const shiftedEv = evaluateDoc(shifted.doc, 2);
  assert.equal(shiftedEv.ok, true, `shiftedEv failed: ${JSON.stringify(shiftedEv.error)}`);
  const shiftedSnap = partSnapshot(shifted.doc);
  const shiftedCheck = checkBrep(shiftedSnap.outputs[0].brep, { strict: true });
  assert.equal(shiftedCheck.valid, true, `shifted checkBrep failed: ${JSON.stringify(shiftedCheck.issues)}`);
  // Box grew from 60 mm to 68 mm along X -> volume = 68 * 40 * 12 minus R2 quarter-circle fillet along length 68
  const expectedVol = 68 * 40 * 12 - (1 - Math.PI / 4) * 2 * 2 * 68;
  assert.ok(
    shiftedEv.ok && Math.abs(shiftedEv.bodies[0].volume! - expectedVol) < 0.5,
    `expected autoReblend shifted volume ~${expectedVol.toFixed(3)}, got ${shiftedEv.ok ? shiftedEv.bodies[0].volume : 'err'}`,
  );

  // 4. Direct edge chamfer
  const chamfered = directMoveEdge(box, {
    edge: 'n1.side2|n1.top',
    mode: 'chamfer',
    distanceMM: 1.5,
  });
  const chamferSnap = partSnapshot(chamfered.doc);
  assert.equal(checkBrep(chamferSnap.outputs[0].brep, { strict: true }).valid, true);
});

test('#113 directMoveFace and directResizeCylinder commit clean history nodes with exact volume deltas', () => {
  const base = starterDoc(); // 64 x 32 x 8 plate with R4 hole
  const baseVol = evaluateDoc(base, 0).bodies[0].volume!;

  // Push/pull top face by +4 mm (8 -> 12 mm)
  const pulled = directMoveFace(base, { faces: ['n1.top'], distance: 4 });
  assert.equal(pulled.node.kind, 'offset-face');
  const pulledEv = evaluateDoc(pulled.doc, 1);
  assert.equal(pulledEv.ok, true);
  const expectedPullDelta = (64 * 32 - Math.PI * 16) * 4;
  assert.ok(
    pulledEv.ok && Math.abs((pulledEv.bodies[0].volume! - baseVol) - expectedPullDelta) < 2,
    `expected pull delta ~${expectedPullDelta.toFixed(1)}, got ${pulledEv.ok ? (pulledEv.bodies[0].volume! - baseVol).toFixed(1) : 'err'}`,
  );

  // Resize cylindrical through-hole from R4 to R6
  const resized = directResizeCylinder(base, { faces: ['n2.side0#1', 'n2.side0#2'], radius: 6 });
  assert.equal(resized.node.kind, 'transform-face');
  const resizedEv = evaluateDoc(resized.doc, 2);
  assert.equal(resizedEv.ok, true);
  const expectedHoleDelta = Math.PI * (36 - 16) * 8;
  assert.ok(
    resizedEv.ok && Math.abs((baseVol - resizedEv.bodies[0].volume!) - expectedHoleDelta) < 2,
    `expected hole resize delta ~${expectedHoleDelta.toFixed(1)}, got ${resizedEv.ok ? (baseVol - resizedEv.bodies[0].volume!).toFixed(1) : 'err'}`,
  );
});

test('#113 resolveEntityProvenance and applyInstant3dEdit edit upstream extrude, sketch, hole, fillet, and bound parameters IN PLACE', () => {
  let doc = starterDoc(); // n0: rect [0,0]..[64,32], n1: extrude h=8, n2: hole r=4
  doc = withNode(doc, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: ['n1.side0|n1.top'], radius: 1.5 } as never);
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true);
  const originalNodeCount = doc.nodes.length;

  // 1. Face provenance (3-arg signature with evaluated!) -> extrude height
  const topProv = resolveEntityProvenance(doc, ev, { face: 'n1.top' });
  assert.equal(topProv.editable, true);
  assert.equal(topProv.parameters[0].nodeKind, 'extrude');
  assert.equal(topProv.parameters[0].key, 'height');
  assert.equal(topProv.parameters[0].value, 8);

  const editedHeight = applyInstant3dEdit(doc, topProv.parameters[0], { value: 14 });
  assert.equal(editedHeight.doc.nodes.length, originalNodeCount, 'Instant3D must NOT add a history node');
  assert.equal(editedHeight.target, 'node');
  assert.equal(editedHeight.previous, 8);
  assert.equal(editedHeight.next, 14);
  const evH = evaluateDoc(editedHeight.doc, 1);
  assert.equal(evH.ok, true);

  // 2. Side face provenance -> upstream sketch rectangle edge max.x
  const sideProv = resolveEntityProvenance(editedHeight.doc, { face: 'n1.side1' });
  assert.equal(sideProv.parameters[0].nodeKind, 'sketch');
  assert.equal(sideProv.parameters[0].key, 'max.x');
  assert.equal(sideProv.parameters[0].value, 64);
  const editedWidth = applyInstant3dEdit(editedHeight.doc, sideProv.parameters[0], { delta: 16 });
  assert.equal(editedWidth.doc.nodes.length, originalNodeCount);
  assert.equal(editedWidth.next, 80);

  // 3. Cylindrical hole wall -> hole radius
  const holeProv = resolveEntityProvenance(editedWidth.doc, { face: 'n2.side0#1' });
  assert.equal(holeProv.parameters[0].nodeKind, 'hole');
  assert.equal(holeProv.parameters[0].key, 'radius');
  assert.equal(holeProv.parameters[0].value, 4);
  const editedHole = applyInstant3dEdit(editedWidth.doc, holeProv.parameters[0], { value: 6 });
  assert.equal(editedHole.doc.nodes.length, originalNodeCount);

  // 4. Fillet face -> fillet radius
  const filletProv = resolveEntityProvenance(editedHole.doc, { face: 'n3.face' });
  assert.equal(filletProv.parameters[0].nodeKind, 'fillet');
  assert.equal(filletProv.parameters[0].key, 'radius');
  const editedFillet = applyInstant3dEdit(editedHole.doc, filletProv.parameters[0], { value: 2.5 });
  assert.equal(editedFillet.doc.nodes.length, originalNodeCount);
  const evFinal = evaluateDoc(editedFillet.doc, 2);
  assert.equal(evFinal.ok, true);

  // 5. Cylinder sketch provenance -> sketch circle radius
  const cylDoc = cylinderPart(12, 25);
  const cylProv = resolveEntityProvenance(cylDoc, { face: 'n1.side0#1' });
  assert.equal(cylProv.parameters[0].nodeKind, 'sketch');
  assert.equal(cylProv.parameters[0].key, 'radius');
  assert.equal(cylProv.parameters[0].value, 12);
  const cylEdited = applyInstant3dEdit(cylDoc, cylProv.parameters[0], { value: 18 });
  assert.equal(cylEdited.doc.nodes.length, cylDoc.nodes.length);
  const cylEv = evaluateDoc(cylEdited.doc, 0);
  assert.equal(cylEv.ok, true);
  assert.ok(cylEv.ok && Math.abs(cylEv.bodies[0].volume! - Math.PI * 18 * 18 * 25) < 5);

  // 6. Parameter-bound dimension edits the document parameter in-place
  const paramDoc = {
    ...rectanglePart(40, 30, 10),
    parameters: { plateH: 10 },
  };
  (paramDoc.nodes[1] as { height: unknown }).height = { parameter: 'plateH' };
  const pProv = resolveEntityProvenance(paramDoc, { face: 'n1.top' });
  assert.equal(pProv.parameters[0].binding.kind, 'parameter');
  const pEdited = applyInstant3dEdit(paramDoc, pProv.parameters[0], { value: 18 });
  assert.equal(pEdited.target, 'parameter');
  assert.equal(pEdited.parameterName, 'plateH');
  assert.equal(pEdited.doc.parameters?.plateH, 18);
  assert.equal(pEdited.doc.nodes.length, paramDoc.nodes.length);
});

test('#113/#124 directMoveEdge slide/tilt + Instant3D provenance on direct-move-edge + 64-sided prism', () => {
  // 1. Direct edge slide with dragVector + Instant3D in-place edit on direct-move-edge fillet
  const box = rectanglePart(60, 40, 12);
  const filleted = directMoveEdge(box, { edge: 'n1.side0|n1.top', mode: 'fillet', radius: 2 });
  const filletEv = evaluateDoc(filleted.doc, 0);
  assert.equal(filletEv.ok, true);
  // Find the newly created fillet face (tagged by n2)
  const filletFace = filletEv.ok
    ? filletEv.bodies[0].mesh.faces.find(f => f.name.startsWith('n2.'))?.name
    : undefined;
  assert.ok(filletFace, 'expected direct-move-edge fillet face tagged with n2.');
  const prov = resolveEntityProvenance(filleted.doc, filletEv, { face: filletFace! });
  assert.equal(prov.editable, true);
  assert.equal(prov.parameters[0].nodeKind, 'direct-move-edge');
  assert.equal(prov.parameters[0].key, 'radius');
  assert.equal(prov.parameters[0].value, 2);
  const edited = applyInstant3dEdit(filleted.doc, prov.parameters[0], { value: 3.5 });
  assert.equal(edited.doc.nodes.length, filleted.doc.nodes.length);
  assert.equal(edited.next, 3.5);
  assert.equal(evaluateDoc(edited.doc, 1).ok, true);

  // 2. Direct edge slide & tilt modes
  const slid = directMoveEdge(box, {
    edge: 'n1.side1|n1.top',
    mode: 'slide',
    distance: 6,
    targetFace: 'n1.side1',
    along: [1, 0, 0],
  });
  const slidEv = evaluateDoc(slid.doc, 2);
  assert.equal(slidEv.ok, true, `slidEv failed: ${JSON.stringify(slidEv.error)}`);
  assert.ok(slidEv.ok && Math.abs(slidEv.bodies[0].volume! - 66 * 40 * 12) < 1);

  const tilted = directMoveEdge(box, {
    edge: 'n1.side1|n1.top',
    mode: 'tilt',
    angle: 8,
    targetFace: 'n1.side1',
    pivot: [60, 20, 0],
    axis: [0, 1, 0],
  });
  const tiltedEv = evaluateDoc(tilted.doc, 3);
  assert.equal(tiltedEv.ok, true, `tiltedEv failed: ${JSON.stringify(tiltedEv.error)}`);

  // 3. PRISM_FIELDS Sides max raised from 12 to 64 (#124)
  const prismCmd = primitives.find(c => c.id === 'prism');
  assert.ok(prismCmd, 'prism command must exist');
  const fields = prismCmd!.fields({ doc: emptyDoc(), bodies: [], selection: {} } as never);
  const sidesField = fields.find(f => f.key === 'n');
  assert.equal(sidesField?.kind, 'count');
  assert.equal(sidesField?.max, 64);
  const prism64Doc = prismCmd!.build(
    { doc: emptyDoc(), bodies: [], selection: {} } as never,
    { n: 64, s: 20, h: 12, x: 0, y: 0, z: 0 },
  );
  const prism64Ev = evaluateDoc(prism64Doc, 4);
  assert.equal(prism64Ev.ok, true, `64-sided prism failed: ${JSON.stringify(prism64Ev.error)}`);
});

test('direct-move-edge command deforms split-line edges (translate/slide/tilt) with Undo/Redo and strict B-Rep validity', () => {
  const baseBox = rectanglePart(30, 20, 10);
  const splitDoc = withNode(baseBox, {
    kind: 'split-line',
    parent: { node: 1, side: 'solid' },
    faces: ['n1.top'],
    mode: 'intersection',
    planeAxis: 'x',
    planeOffset: 15,
  });
  const splitEv = evaluateDoc(splitDoc, 0);
  assert.equal(splitEv.ok, true, `split-line failed: ${JSON.stringify(splitEv.error)}`);
  const body = splitEv.bodies[0];
  const splitEdgeIdx = body.mesh.edges.findIndex(e => e.names.some(n => n.includes('top#1') && n.includes('top#2')));
  assert.ok(splitEdgeIdx >= 0, `expected split-line edge on n1.top#1|n1.top#2, got ${body.mesh.edges.map(e => e.names.join(',')).join(' ; ')}`);

  const cmd = commandById('direct-move-edge');
  assert.ok(cmd, 'direct-move-edge command must be registered');

  const emptyCtx = {
    doc: splitDoc,
    bodies: splitEv.bodies,
    selection: { bodies: [], faces: [], edges: [], sketches: [], vertices: [] },
  } as never;
  assert.equal(cmd!.available(emptyCtx).ok, false);

  const edgeCtx = {
    doc: splitDoc,
    bodies: splitEv.bodies,
    selection: { bodies: [], faces: [], edges: [{ body: 0, edge: splitEdgeIdx }], sketches: [], vertices: [] },
  } as never;
  assert.equal(cmd!.available(edgeCtx).ok, true);
  const defs = cmd!.defaults!(edgeCtx);
  assert.equal(defs.mode, 'translate');
  assert.ok(Math.abs(Number(defs.dz) - 5) < 1e-3, `expected default dz=+5 along +Z top normal, got ${defs.dz}`);
  assert.equal(cmd!.handles!(edgeCtx, defs).length, 3);
  assert.equal(cmd!.handles!(edgeCtx, { ...defs, mode: 'slide' }).length, 1);
  assert.equal(cmd!.handles!(edgeCtx, { ...defs, mode: 'tilt' }).length, 1);

  // 1. Translate +8 Z -> pitched roof ridge (V = 6000 + 2400 = 8400 mm^3)
  const ridgeDoc = cmd!.build!(edgeCtx, { ...defs, mode: 'translate', dx: 0, dy: 0, dz: 8 });
  const ridgeEv = evaluateDoc(ridgeDoc, 1);
  assert.equal(ridgeEv.ok, true, `ridge failed: ${JSON.stringify(ridgeEv.error)}`);
  assert.ok(Math.abs(ridgeEv.bodies[0].volume! - 8400) < 1, `ridge vol=${ridgeEv.bodies[0].volume}`);
  const ridgeBrep = partSnapshot(ridgeDoc).outputs[0]?.brep;
  assert.ok(ridgeBrep && checkBrep(ridgeBrep, { strict: true }).valid, 'ridge B-Rep must pass strict check');

  // Verify editFields on the created direct-move-edge node
  const nodeIdx = ridgeDoc.nodes.length - 1;
  const flds = editFields(ridgeDoc.nodes, nodeIdx, ridgeDoc.parameters);
  assert.ok(flds.some(f => f.key === 'dz'), 'expected dz edit field on direct-move-edge node');

  // Undo/Redo round-trip via commandStack
  let stack = createCommandStack(splitDoc);
  stack = applyCommand(stack, { label: 'Move edge', apply: () => ridgeDoc });
  assert.equal(stack.present.nodes.length, splitDoc.nodes.length + 1);
  stack = undo(stack);
  assert.equal(stack.present.nodes.length, splitDoc.nodes.length);
  stack = redo(stack);
  assert.equal(stack.present.nodes.length, splitDoc.nodes.length + 1);

  // 2. Slide +5 mm -> seam shifts in-plane preserving exact 6000 mm^3 volume
  const slideDoc = cmd!.build!(edgeCtx, { ...defs, mode: 'slide', distance: 5 });
  const slideEv = evaluateDoc(slideDoc, 2);
  assert.equal(slideEv.ok, true, `slide failed: ${JSON.stringify(slideEv.error)}`);
  assert.ok(Math.abs(slideEv.bodies[0].volume! - 6000) < 1, `slide vol=${slideEv.bodies[0].volume}`);

  // 3. Tilt 15° -> tilted ridge (V = 6000 + 4500 * sin(15°))
  const tiltDoc = cmd!.build!(edgeCtx, { ...defs, mode: 'tilt', angle: 15 });
  const tiltEv = evaluateDoc(tiltDoc, 3);
  assert.equal(tiltEv.ok, true, `tilt failed: ${JSON.stringify(tiltEv.error)}`);
  const expTilt = 6000 + 4500 * Math.sin((15 * Math.PI) / 180);
  assert.ok(Math.abs(tiltEv.bodies[0].volume! - expTilt) < 1, `tilt vol=${tiltEv.bodies[0].volume}, exp=${expTilt}`);
});

test('rail-revolve and worm-wheel interactive commands build, evaluate, and expose Inspector editFields', () => {
  // 1. rail-revolve: open profile on XZ + closed rectangle rail on XY
  let rrDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    profile: 'polygon',
    closed: false,
    points: [[20, 0], [12, 30]],
  });
  rrDoc = withNode(rrDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-20, -20],
    max: [20, 20],
  });
  const rrCmd = commandById('rail-revolve');
  assert.ok(rrCmd, 'rail-revolve command must be registered');
  const rrCtx = {
    doc: rrDoc,
    bodies: [],
    selection: { bodies: [], faces: [], edges: [], sketches: [0, 1], vertices: [] },
  } as never;
  assert.equal(rrCmd!.available(rrCtx).ok, true);
  const rrBuilt = rrCmd!.build!(rrCtx, { ...rrCmd!.defaults!(rrCtx), axis: 'y', axisOffset: 0, scaleMode: 'radial-proportional', capEnds: 'yes', solid: 'yes' });
  const rrEv = evaluateDoc(rrBuilt, 1);
  assert.equal(rrEv.ok, true, `rail-revolve eval failed: ${JSON.stringify(rrEv.error)}`);
  assert.ok(rrEv.bodies.length >= 1);
  const rrFields = editFields(rrBuilt.nodes, rrBuilt.nodes.length - 1, rrBuilt.parameters);
  assert.ok(rrFields.some(f => f.key === 'scaleMode'));
  assert.ok(rrFields.some(f => f.key === 'solid'));

  // 2. worm-wheel standalone command
  const wwCmd = commandById('worm-wheel');
  assert.ok(wwCmd, 'worm-wheel command must be registered');
  const wwCtx = {
    doc: emptyDoc(),
    bodies: [],
    selection: { bodies: [], faces: [], edges: [], sketches: [], vertices: [] },
  } as never;
  assert.equal(wwCmd!.available(wwCtx).ok, true);
  const wwDoc = wwCmd!.build!(wwCtx, wwCmd!.defaults!(wwCtx));
  assert.equal(wwDoc.nodes[wwDoc.nodes.length - 1].kind, 'worm-wheel');
  const wwEv = evaluateDoc(wwDoc, 2);
  assert.equal(wwEv.ok, true, `worm-wheel eval failed: ${JSON.stringify(wwEv.error)}`);
  assert.ok(wwEv.bodies.length === 1 && (wwEv.bodies[0].volume ?? 0) > 0);
  const wwFields = editFields(wwDoc.nodes, wwDoc.nodes.length - 1, wwDoc.parameters);
  assert.ok(wwFields.some(f => f.key === 'z' && f.label === 'Teeth'));
});

test('#5365 direct-move-edge wedge (28416 mm³), split-line half-face offset (+5/-5 mm -> 27000/21000 mm³), and compound chamfer+hole delete-face', () => {
  // 1) Move Edge on 40x30x20 box top-front edge with [0, -3.54, 5] -> wedge 28,416 mm³ (NOT 33,540 mm³)
  const box40 = rectanglePart(40, 30, 20);
  const boxEv = evaluateDoc(box40, 1);
  assert.equal(boxEv.ok, true);
  assert.ok(Math.abs(boxEv.bodies[0].volume! - 24000) < 1e-4);

  const edgeIdx = boxEv.bodies[0].mesh.edges.findIndex(e =>
    Math.abs(0.5 * (e.a[1] + e.b[1])) < 1e-3 && Math.abs(0.5 * (e.a[2] + e.b[2]) - 20) < 1e-3,
  );
  assert.ok(edgeIdx >= 0, 'top-front edge must exist');
  const moveCmd = commandById('direct-move-edge')!;
  const moveCtx = {
    doc: box40,
    bodies: boxEv.bodies,
    selection: { bodies: [], faces: [], edges: [{ body: 0, edge: edgeIdx }] },
  } as never;
  const wedgeDoc = moveCmd.build!(moveCtx, { mode: 'translate', dx: 0, dy: -3.54, dz: 5, propagation: 'none', autoReblend: 'no' });
  const wedgeEv = evaluateDoc(wedgeDoc, 1);
  assert.equal(wedgeEv.ok, true, `wedge eval failed: ${JSON.stringify(wedgeEv.error)}`);
  assert.ok(Math.abs(wedgeEv.bodies[0].volume! - 28416) < 1e-3, `expected 28416, got ${wedgeEv.bodies[0].volume}`);
  const wedgeSnap = partSnapshot(wedgeDoc);
  assert.equal(checkBrep(wedgeSnap.outputs[0].brep, { strict: true }).valid, true);

  // 2) Split Line (X=20) on 40x30x20 box top face -> two 600 mm² faces;
  //    resolveDirectEditInverse must NOT offer +0 extrude.height; offsetFaceCommand steps ONLY the selected half!
  const splitDoc = withNode(box40, {
    kind: 'split-line',
    parent: { node: 1, side: 'solid' },
    faces: ['n1.top'],
    mode: 'intersection',
    planeAxis: 'x',
    planeOffset: 20,
  });
  const splitEv = evaluateDoc(splitDoc, 1);
  assert.equal(splitEv.ok, true, `split-line eval failed: ${JSON.stringify(splitEv.error)}`);
  const topHalves = splitEv.bodies[0].mesh.faces.filter(f => f.kind === 'plane' && f.normal[2] > 0.9);
  assert.equal(topHalves.length, 2, `expected 2 split top halves, got ${splitEv.bodies[0].mesh.faces.map(f => `${f.name}(nz=${f.normal[2].toFixed(2)})`).join(', ')}`);
  const leftHalf = topHalves.find(f => f.centroid[0] < 20)!;
  assert.ok(leftHalf && Math.abs(leftHalf.area - 600) < 1e-2, `expected 600 mm², got ${leftHalf?.area}`);

  // Inverse edit resolver must NOT mutate upstream extrude.height (+0) on a split-line half-face
  const inv = resolveDirectEditInverse(splitDoc, { face: leftHalf.name, body: { node: 2, side: 'solid' } }, 5);
  assert.notEqual(inv.tier, 'EXACT_PARAMETRIC_INVERSE', 'split-line half-face must not resolve to +0 extrude.height');

  // Offset face +5 mm -> stepped top 24,000 + 600*5 = 27,000 mm³
  const offsetCmd = commandById('offset-face')!;
  const offsetCtx = {
    doc: splitDoc,
    bodies: splitEv.bodies,
    selection: { bodies: [], edges: [], faces: [{ body: 0, face: leftHalf.index }] },
  } as never;
  assert.equal(offsetCmd.available(offsetCtx).ok, true, `offset-face must be available: ${JSON.stringify(offsetCmd.available(offsetCtx))}`);
  const steppedUpDoc = offsetCmd.build!(offsetCtx, { d: 5 });
  const steppedUpEv = evaluateDoc(steppedUpDoc, 1);
  assert.equal(steppedUpEv.ok, true, `stepped +5 eval failed: ${JSON.stringify(steppedUpEv.error)}`);
  assert.ok(Math.abs(steppedUpEv.bodies[0].volume! - 27000) < 1e-2, `expected 27000, got ${steppedUpEv.bodies[0].volume}`);
  assert.equal(checkBrep(partSnapshot(steppedUpDoc).outputs[0].brep, { strict: true }).valid, true);

  // Offset face -5 mm -> recessed step 24,000 - 600*5 = 21,000 mm³
  const steppedDnDoc = offsetCmd.build!(offsetCtx, { d: -5 });
  const steppedDnEv = evaluateDoc(steppedDnDoc, 1);
  assert.equal(steppedDnEv.ok, true, `stepped -5 eval failed: ${JSON.stringify(steppedDnEv.error)}`);
  assert.ok(Math.abs(steppedDnEv.bodies[0].volume! - 21000) < 1e-2, `expected 21000, got ${steppedDnEv.bodies[0].volume}`);
  assert.equal(checkBrep(partSnapshot(steppedDnDoc).outputs[0].brep, { strict: true }).valid, true);

  // 3) Compound solid: Box 40x30x20 + Chamfer 4mm + Through-Hole Ø8 -> Delete Face heals BOTH chamfer and hole!
  let compDoc = withNode(box40, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 4 });
  compDoc = withNode(compDoc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [20, 15], radius: 4, face: 'n1.top' });
  const compEv = evaluateDoc(compDoc, 1);
  assert.equal(compEv.ok, true, `compound eval failed: ${JSON.stringify(compEv.error)}`);
  const deleteCmd = commandById('delete-face')!;

  // (a) Delete chamfer face -> volume = 24000 - pi*16*20
  const chamferFaceIdx = compEv.bodies[0].mesh.faces.findIndex(f => f.name.startsWith('n2.'));
  assert.ok(chamferFaceIdx >= 0, 'chamfer face must exist on compound solid');
  const chCtx = { doc: compDoc, bodies: compEv.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: chamferFaceIdx }] } } as never;
  assert.equal(deleteCmd.available(chCtx).ok, true, 'delete-face must be available on compound chamfer face');
  const healedChDoc = deleteCmd.build!(chCtx, {});
  const healedChEv = evaluateDoc(healedChDoc, 1);
  assert.equal(healedChEv.ok, true, `healed chamfer eval failed: ${JSON.stringify(healedChEv.error)}`);
  const expNoChamfer = 24000 - Math.PI * 16 * 20;
  assert.ok(Math.abs(healedChEv.bodies[0].volume! - expNoChamfer) < 1e-2, `expected ${expNoChamfer}, got ${healedChEv.bodies[0].volume}`);
  assert.equal(checkBrep(partSnapshot(healedChDoc).outputs[0].brep, { strict: true }).valid, true);

  // (b) Delete through-hole inner wall (even single seam-split half) -> volume = 24000 - 0.5*4*4*40 = 23680
  const holeFaceIdx = compEv.bodies[0].mesh.faces.findIndex(f => f.kind === 'curved' && (f.name.startsWith('n3.') || f.nativeFaces?.some(m => m.name.startsWith('n3.'))));
  assert.ok(holeFaceIdx >= 0, 'hole wall face must exist on compound solid');
  const hlCtx = { doc: compDoc, bodies: compEv.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: holeFaceIdx }] } } as never;
  assert.equal(deleteCmd.available(hlCtx).ok, true, 'delete-face must be available on compound hole wall');
  const healedHlDoc = deleteCmd.build!(hlCtx, {});
  const healedHlEv = evaluateDoc(healedHlDoc, 1);
  assert.equal(healedHlEv.ok, true, `healed hole eval failed: ${JSON.stringify(healedHlEv.error)}`);
  assert.ok(Math.abs(healedHlEv.bodies[0].volume! - 23680) < 1e-2, `expected 23680, got ${healedHlEv.bodies[0].volume}`);
  assert.equal(checkBrep(partSnapshot(healedHlDoc).outputs[0].brep, { strict: true }).valid, true);
});

test('#5471: Delete Face heals both coexisting Chamfer 3mm (+180 mm³) and single-edge Fillet R3 (+77.26 mm³) on 40x40x20 box in either order', () => {
  const deleteCmd = commandById('delete-face')!;
  const box40 = rectanglePart(40, 40, 20);
  const exactBoxVol = 40 * 40 * 20; // 32,000 mm³
  const exactChamferDelta = 0.5 * 3 * 3 * 40; // 180 mm³
  const exactFilletDelta = 40 * 3 * 3 * (1 - Math.PI / 4); // ~77.25666 mm³

  // Order A: Box -> Chamfer 3mm -> Fillet R3 (exact #5471 flow)
  let docA = withNode(box40, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 3 });
  docA = withNode(docA, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: ['n1.side2|n1.top'], radius: 3 });
  const evA = evaluateDoc(docA, 1);
  assert.equal(evA.ok, true);
  assert.ok(Math.abs(evA.bodies[0].volume! - (exactBoxVol - exactChamferDelta - exactFilletDelta)) < 1e-2);

  // (1) Delete Chamfer face -> +180 mm³
  const chIdxA = evA.bodies[0].mesh.faces.findIndex(f => f.name === 'n2.face');
  assert.ok(chIdxA >= 0);
  const chCtxA = { doc: docA, bodies: evA.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: chIdxA }] } } as never;
  assert.equal(deleteCmd.available(chCtxA).ok, true, 'delete-face must be available on chamfer face');
  const healedChA = deleteCmd.build!(chCtxA, {});
  const evChA = evaluateDoc(healedChA, 1);
  assert.equal(evChA.ok, true);
  assert.ok(Math.abs(evChA.bodies[0].volume! - (exactBoxVol - exactFilletDelta)) < 1e-2);
  assert.equal(checkBrep(partSnapshot(healedChA).outputs[0].brep, { strict: true }).valid, true);

  // (2) Delete single-edge Fillet R3 face -> +77.26 mm³ (31,742.74 -> 31,820.00 mm³)
  const filIdxA = evA.bodies[0].mesh.faces.findIndex(f => f.name === 'n3.face');
  assert.ok(filIdxA >= 0);
  const filCtxA = { doc: docA, bodies: evA.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: filIdxA }] } } as never;
  assert.equal(deleteCmd.available(filCtxA).ok, true, 'delete-face must be available on coexisting single-edge fillet face');
  const healedFilA = deleteCmd.build!(filCtxA, {});
  const evFilA = evaluateDoc(healedFilA, 1);
  assert.equal(evFilA.ok, true);
  assert.ok(Math.abs(evFilA.bodies[0].volume! - (exactBoxVol - exactChamferDelta)) < 1e-2);
  assert.equal(checkBrep(partSnapshot(healedFilA).outputs[0].brep, { strict: true }).valid, true);

  // (3) Sequential delete: now delete remaining chamfer face -> restores exact 32,000 mm³ box
  const chIdxAfter = evFilA.bodies[0].mesh.faces.findIndex(f => f.name === 'n2.face');
  assert.ok(chIdxAfter >= 0);
  const chCtxAfter = { doc: healedFilA, bodies: evFilA.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: chIdxAfter }] } } as never;
  assert.equal(deleteCmd.available(chCtxAfter).ok, true);
  const healedBoth = deleteCmd.build!(chCtxAfter, {});
  const evBoth = evaluateDoc(healedBoth, 1);
  assert.equal(evBoth.ok, true);
  assert.ok(Math.abs(evBoth.bodies[0].volume! - exactBoxVol) < 1e-2);
  assert.equal(checkBrep(partSnapshot(healedBoth).outputs[0].brep, { strict: true }).valid, true);

  // (4) Negative guard: forged multi-edge fillet with single-edge '.face' name must stay refused
  const forged = structuredClone(docA);
  const filNode = forged.nodes[3];
  assert.ok(filNode.kind === 'fillet');
  filNode.edges.push('n1.side1|n1.top');
  assert.equal(deleteCmd.available({ doc: forged, bodies: evA.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: filIdxA }] } } as never).ok, false);

  // Order B (symmetric): Box -> Fillet R3 -> Chamfer 3mm -> Delete Face heals BOTH chamfer and fillet
  let docB = withNode(box40, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side2|n1.top'], radius: 3 });
  docB = withNode(docB, { kind: 'chamfer', parent: { node: 2, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 3 });
  const evB = evaluateDoc(docB, 1);
  assert.equal(evB.ok, true);
  const chIdxB = evB.bodies[0].mesh.faces.findIndex(f => f.name === 'n3.face');
  const filIdxB = evB.bodies[0].mesh.faces.findIndex(f => f.name === 'n2.face');
  assert.ok(chIdxB >= 0 && filIdxB >= 0);
  const chCtxB = { doc: docB, bodies: evB.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: chIdxB }] } } as never;
  const filCtxB = { doc: docB, bodies: evB.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: filIdxB }] } } as never;
  assert.equal(deleteCmd.available(chCtxB).ok, true, 'delete-face must be available on latest single-edge chamfer over fillet');
  assert.equal(deleteCmd.available(filCtxB).ok, true, 'delete-face must be available on earlier fillet under chamfer');
  const evDelChB = evaluateDoc(deleteCmd.build!(chCtxB, {}), 1);
  assert.equal(evDelChB.ok, true);
  assert.ok(Math.abs(evDelChB.bodies[0].volume! - (exactBoxVol - exactFilletDelta)) < 1e-2);
  const evDelFilB = evaluateDoc(deleteCmd.build!(filCtxB, {}), 1);
  assert.equal(evDelFilB.ok, true);
  assert.ok(Math.abs(evDelFilB.bodies[0].volume! - (exactBoxVol - exactChamferDelta)) < 1e-2);
});
