import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { primitives } from '../src/app/primitives';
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
