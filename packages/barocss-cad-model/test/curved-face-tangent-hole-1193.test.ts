import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { parentsOf } from '../src/doc/graph';
import { commandById, patchValues, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { editCommand } from '../src/app/editCommand';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { withSampleRows } from './person-file';

const hole = commandById('hole')!;

function evalBodies(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.detail}`);
  for (const entry of partBreps(doc)) {
    const rep = checkBrep(entry.brep, { strict: true });
    assert.equal(rep.valid, true, `strict checkBrep failed (${entry.key}): ${rep.issues.join('; ')}`);
  }
  return res.bodies;
}

function makeShaftDoc(radius = 20, height = 40): StudioDoc {
  let doc = withSampleRows(emptyDoc());
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  return doc;
}

test('Issue #1193: Cylindrical face enables Hole directly, projects 3D pick, and supports all 6 hole types', () => {
  const doc = makeShaftDoc(20, 40);
  const bodies = evalBodies(doc);
  const barrelFace = bodies[0].mesh.faces.find(f => f.kind === 'curved')!;
  assert.ok(barrelFace, 'expected curved cylindrical barrel face');

  const ctx: Ctx = {
    doc,
    bodies,
    selection: { faces: [{ body: 0, face: barrelFace.index }], edges: [], bodies: [] },
    pick: [0, 20, 28],
    holeSnapStep: 0,
  };

  assert.deepEqual(hole.available(ctx), { ok: true });

  const fields = hole.fields!(ctx);
  const fieldKeys = fields.map(f => f.key);
  assert.ok(fieldKeys.includes('angleDeg'), 'expected angleDeg field');
  assert.equal(fields.find(f => f.key === 'angleDeg')?.label, 'Angular position');
  assert.equal(fields.find(f => f.key === 'y')?.label, 'Axial offset');
  assert.equal(fields.find(f => f.key === 'x')?.label, 'Tangential offset');

  const defs = hole.defaults!(ctx);
  assert.ok(Math.abs(Number(defs.angleDeg) - 90) < 1e-3, `expected angleDeg=90, got ${defs.angleDeg}`);
  assert.ok(Math.abs(Number(defs.y) - 8) < 1e-3, `expected axial offset y=8, got ${defs.y}`);
  assert.ok(Math.abs(Number(defs.x)) < 1e-3, `expected tangential offset x=0, got ${defs.x}`);

  // Active onPick re-projects onto curved carrier
  const repicked = hole.onPick!(ctx, defs, { vertex: { body: 0, at: [-20, 0, 12] } });
  assert.ok(repicked);
  assert.ok(Math.abs(Math.abs(Number(repicked!.angleDeg)) - 180) < 1e-3);
  assert.ok(Math.abs(Number(repicked!.y) - (-8)) < 1e-3);

  // 3D handles include centre puck, diameter rim, and angular arc handle
  const handles = hole.handles!(ctx, { ...defs, type: 'counterbore' });
  assert.ok(handles.some(h => h.key === 'x' && h.pair?.key === 'y'));
  assert.ok(handles.some(h => h.key === 'd'));
  assert.ok(handles.some(h => h.key === 'cd'));
  assert.ok(handles.some(h => h.key === 'ch'));
  assert.ok(handles.some(h => h.key === 'angleDeg' && h.arc !== undefined));

  const baseVol = bodies[0].volume!;

  // 1) Through radial cross-hole (Ø8 across Ø40 shaft)
  const throughDoc = hole.build!(ctx, { ...defs, type: 'through', d: 8 });
  const tpNode = throughDoc.nodes.at(-2)!;
  const holeNode = throughDoc.nodes.at(-1)!;
  assert.equal(tpNode.kind, 'tangent-plane');
  assert.equal(holeNode.kind, 'hole');
  if (holeNode.kind === 'hole') {
    assert.equal(holeNode.planeRef, throughDoc.nodes.length - 2);
    assert.deepEqual(holeNode.fromObject, { planeRef: throughDoc.nodes.length - 2 });
    assert.deepEqual(parentsOf(holeNode), [1, throughDoc.nodes.length - 2]);
  }
  const throughVol = evalBodies(throughDoc)[0].volume!;
  assert.ok(throughVol < baseVol - Math.PI * 16 * 38, `expected full cross-hole cut, got ${baseVol - throughVol}`);

  // 2) Blind radial hole (Ø8 × 10 deep from cylinder surface)
  const blindDoc = hole.build!(ctx, { ...defs, type: 'blind', d: 8, depth: 10 });
  const blindVol = evalBodies(blindDoc)[0].volume!;
  const blindRemoved = baseVol - blindVol;
  // Sagitta lowers volume slightly vs flat-plate cylinder (Math.PI * 16 * 10 ≈ 502.65); on R=20 sagitta ≈ 0.404 mm
  assert.ok(blindRemoved > 480 && blindRemoved < 503, `blind removed volume ${blindRemoved}`);

  // 3) Blind with drill point (Ø8, cylindrical depth 8, 118° tip)
  const drillDoc = hole.build!(ctx, { ...defs, type: 'blind-drill', d: 8, drillDepth: 8, pointAngle: 118 });
  const drillVol = evalBodies(drillDoc)[0].volume!;
  assert.ok(baseVol - drillVol > 480 && baseVol - drillVol < 525, `drill removed volume ${baseVol - drillVol}`);

  // 4) Counterbored blind hole (Ø6 × 14 deep, CBORE Ø12 × 5 deep)
  const cbDoc = hole.build!(ctx, { ...defs, type: 'counterbore', tend: 'blind', d: 6, depth: 14, cd: 12, ch: 5 });
  const cbVol = evalBodies(cbDoc)[0].volume!;
  assert.ok(baseVol - cbVol > baseVol - evalBodies(hole.build!(ctx, { ...defs, type: 'blind', d: 6, depth: 14 }))[0].volume! + 150);

  // 5) Countersunk blind hole (Ø6 × 14 deep, CSK Ø12 × 90°)
  const cskDoc = hole.build!(ctx, { ...defs, type: 'countersink', tend: 'blind', d: 6, depth: 14, csd: 12, csa: 90 });
  const cskVol = evalBodies(cskDoc)[0].volume!;
  assert.ok(baseVol - cskVol > 380 && baseVol - cskVol < 560);

  // 6) Tapped hole (M6 -> tap drill Ø5.0, blind 12 mm)
  const tapVals = patchValues(hole, ctx, defs, { type: 'tapped', thread: 'M6' });
  assert.equal(tapVals.d, 5);
  const tapDoc = hole.build!(ctx, { ...tapVals, tend: 'blind', depth: 12 });
  const tapNode = tapDoc.nodes.at(-1)!;
  assert.equal(tapNode.kind, 'hole');
  if (tapNode.kind === 'hole') assert.equal(tapNode.thread, 'M6×1');
  const tapVol = evalBodies(tapDoc)[0].volume!;
  assert.ok(baseVol - tapVol > 220 && baseVol - tapVol < 245);
});

test('Issue #1193: Stepped flanged shaft & concave hollow pipe bore anchor blind/through holes strictly at picked barrel', () => {
  // Stepped shaft: R=35 bottom flange (h=12) + R=15 upper shaft (h=30) fused into one solid
  let stepped = emptyDoc();
  stepped = withNode(stepped, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 35 });
  stepped = withNode(stepped, { kind: 'extrude', sketch: 0, height: 12 });
  stepped = withNode(stepped, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: 15,
    plane: { origin: [0, 0, 12], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  stepped = withNode(stepped, { kind: 'extrude', sketch: 2, height: 30, boolean: 'union', target: { node: 1, side: 'solid' } });
  const sb = evalBodies(stepped);
  // Pick the upper R=15 cylindrical barrel face (radius ~ 15)
  const smallBarrel = sb[0].mesh.faces.find(f => f.kind === 'curved' && f.radius !== undefined && Math.abs(f.radius - 15) < 0.5)!;
  assert.ok(smallBarrel, 'expected R=15 shaft barrel face');
  const stepCtx: Ctx = {
    doc: stepped,
    bodies: sb,
    selection: { faces: [{ body: 0, face: smallBarrel.index }], edges: [], bodies: [] },
    pick: [15, 0, 27],
    holeSnapStep: 0,
  };
  const stepDefs = hole.defaults!(stepCtx);
  // Blind hole 8 mm deep on R=15 shaft must cut ~ pi * 3^2 * 8 ≈ 226 mm^3 (NOT start at R=35 outer flange!)
  const stepHoleDoc = hole.build!(stepCtx, { ...stepDefs, type: 'blind', d: 6, depth: 8 });
  const stepRemoved = sb[0].volume! - evalBodies(stepHoleDoc)[0].volume!;
  assert.ok(stepRemoved > 205 && stepRemoved < 230, `expected ~220 mm^3 cut on R=15 barrel, got ${stepRemoved}`);

  // Hollow pipe: outer R=24, inner bore R=12, height=30 -> drill radially outward from inner bore!
  let pipe = emptyDoc();
  pipe = withNode(pipe, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 24 });
  pipe = withNode(pipe, { kind: 'extrude', sketch: 0, height: 30 });
  pipe = withNode(pipe, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0, 0], radius: 12, face: 'n1.top' });
  const pb = evalBodies(pipe);
  const innerBore = pb[0].mesh.faces.find(f => f.kind === 'curved' && f.radius !== undefined && Math.abs(f.radius - 12) < 0.5)!;
  assert.ok(innerBore, 'expected R=12 inner bore face');
  const boreCtx: Ctx = {
    doc: pipe,
    bodies: pb,
    selection: { faces: [{ body: 0, face: innerBore.index }], edges: [], bodies: [] },
    pick: [12, 0, 15],
    holeSnapStep: 0,
  };
  assert.deepEqual(hole.available(boreCtx), { ok: true });
  const boreDefs = hole.defaults!(boreCtx);
  const boreHoleDoc = hole.build!(boreCtx, { ...boreDefs, type: 'through', d: 6 });
  const boreRemoved = pb[0].volume! - evalBodies(boreHoleDoc)[0].volume!;
  // Wall thickness = 12 mm -> single radial wall perforation ~ pi * 9 * 12 ≈ 339 mm^3
  assert.ok(boreRemoved > 315 && boreRemoved < 365, `expected clean outward wall hole from inner bore, got ${boreRemoved}`);
});

test('Issue #1193: Conical frustum and spherical faces resolve auto-tangent frames and drill cleanly', () => {
  // 1) Conical frustum via revolved trapezoid around Z axis (XZ plane: x = radial, y = Z)
  const xzPlane = { origin: [0, 0, 0] as [number, number, number], normal: [0, -1, 0] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  let coneDoc = emptyDoc();
  coneDoc = withNode(coneDoc, {
    kind: 'sketch',
    profile: 'polygon',
    points: [[0, 0], [24, 0], [14, 30], [0, 30]],
    plane: xzPlane,
  });
  coneDoc = withNode(coneDoc, { kind: 'revolve', sketch: 0, axis: 'y' });
  const coneBodies = evalBodies(coneDoc);
  const coneFace = coneBodies[0].mesh.faces.find(f => f.kind === 'curved')!;
  assert.ok(coneFace, 'expected conical curved face');
  const coneCtx: Ctx = {
    doc: coneDoc,
    bodies: coneBodies,
    selection: { faces: [{ body: 0, face: coneFace.index }], edges: [], bodies: [] },
    pick: [19, 0, 15],
    holeSnapStep: 0,
  };
  assert.deepEqual(hole.available(coneCtx), { ok: true });
  assert.equal(hole.fields!(coneCtx).find(f => f.key === 'y')?.label, 'Slant offset');
  const coneHoleDoc = hole.build!(coneCtx, { ...hole.defaults!(coneCtx), type: 'blind', d: 6, depth: 8 });
  const coneRemoved = coneBodies[0].volume! - evalBodies(coneHoleDoc)[0].volume!;
  assert.ok(coneRemoved > 205 && coneRemoved < 235, `expected conical blind hole cut, got ${coneRemoved}`);

  // 2) Sphere of radius 20 centered at (0, 0, 20) via standard sphere command
  const sphereCmd = commandById('sphere')!;
  const emptyCtx: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const sphereDoc = sphereCmd.build!(emptyCtx, { r: 20, x: 0, y: 0, z: 0 });
  const sphereBodies = evalBodies(sphereDoc);
  const sphereFace = sphereBodies[0].mesh.faces.find(f => f.kind === 'curved')!;
  assert.ok(sphereFace, 'expected spherical curved face');
  const elev30 = Math.PI / 6;
  const az45 = Math.PI / 4;
  const pickSphere: [number, number, number] = [
    20 * Math.cos(elev30) * Math.cos(az45),
    20 * Math.cos(elev30) * Math.sin(az45),
    20 + 20 * Math.sin(elev30),
  ];
  const sphereCtx: Ctx = {
    doc: sphereDoc,
    bodies: sphereBodies,
    selection: { faces: [{ body: 0, face: sphereFace.index }], edges: [], bodies: [] },
    pick: pickSphere,
    holeSnapStep: 0,
  };
  assert.deepEqual(hole.available(sphereCtx), { ok: true });
  const sphereFields = hole.fields!(sphereCtx);
  assert.equal(sphereFields.find(f => f.key === 'angleDeg')?.label, 'Azimuth');
  assert.equal(sphereFields.find(f => f.key === 'elevationDeg')?.label, 'Elevation');
  const sphereDefs = hole.defaults!(sphereCtx);
  assert.ok(Math.abs(Number(sphereDefs.angleDeg) - 45) < 1e-2);
  assert.ok(Math.abs(Number(sphereDefs.elevationDeg) - 30) < 1e-2);
  const sphereHoleDoc = hole.build!(sphereCtx, { ...sphereDefs, type: 'blind', d: 6, depth: 10 });
  const sphereRemoved = sphereBodies[0].volume! - evalBodies(sphereHoleDoc)[0].volume!;
  assert.ok(sphereRemoved > 260 && sphereRemoved < 290, `expected spherical radial hole cut, got ${sphereRemoved}`);
});

test('Issue #1193: History editFields, editCommand 3D handles, parametric shaft diameter resize, and .bcad round-trip', async () => {
  const baseDoc = makeShaftDoc(20, 40);
  const bodies = evalBodies(baseDoc);
  const barrelFace = bodies[0].mesh.faces.find(f => f.kind === 'curved')!;
  const ctx: Ctx = {
    doc: baseDoc,
    bodies,
    selection: { faces: [{ body: 0, face: barrelFace.index }], edges: [], bodies: [] },
    pick: [20, 0, 20],
    holeSnapStep: 0,
  };
  const defs = hole.defaults!(ctx);
  let doc = hole.build!(ctx, { ...defs, type: 'counterbore', tend: 'blind', d: 6, depth: 12, cd: 11, ch: 4 });
  const holeIdx = doc.nodes.length - 1;
  const tpIdx = doc.nodes.length - 2;

  // History editFields expose angleDeg, Tangential offset, Axial offset, cbDia, cbDepth
  const eFields = editFields(doc.nodes, holeIdx, doc.parameters, undefined, { doc });
  const angleField = eFields.find(f => f.key === 'angleDeg');
  const axialField = eFields.find(f => f.key === 'c1');
  const cbDiaField = eFields.find(f => f.key === 'cbDia');
  assert.ok(angleField && angleField.kind === 'number');
  assert.equal(axialField?.label, 'Axial offset');
  assert.ok(cbDiaField && cbDiaField.kind === 'number');

  // Edit angleDeg -> mutates linked tangent-plane node; edit axial offset -> mutates hole center[1]
  let updatedNodes: readonly ModelNode[] = angleField.set(doc.nodes, 60);
  updatedNodes = (axialField as Extract<typeof axialField, { kind: 'number' }>).set(updatedNodes, 5);
  updatedNodes = cbDiaField.set(updatedNodes, 12);
  doc = { ...doc, nodes: [...updatedNodes] };
  assert.equal((doc.nodes[tpIdx] as Extract<ModelNode, { kind: 'tangent-plane' }>).angleDeg, 60);
  const editedBodies = evalBodies(doc);

  // History editCommand 3D handles sit on the tangent plane entry point
  const eCmd = editCommand(holeIdx, doc.nodes, doc)!;
  assert.ok(eCmd, 'expected editCommand for curved-face hole');
  const editCtx: Ctx = { doc, bodies: editedBodies, selection: { faces: [], edges: [], bodies: [] } };
  const eVals = eCmd.defaults!(editCtx);
  const eHandles = eCmd.handles!(editCtx, eVals);
  const centerHandle = eHandles.find(h => h.key === 'c0');
  assert.ok(centerHandle, 'expected c0 centre handle on tangent plane');
  const radialDist = Math.hypot(centerHandle!.at[0], centerHandle!.at[1]);
  assert.ok(Math.abs(radialDist - 20) < 1e-3, `expected handle on R=20 cylinder surface, got ${radialDist}`);
  assert.ok(Math.abs(centerHandle!.at[2] - 25) < 1e-3, `expected handle at Z=20+5=25, got ${centerHandle!.at[2]}`);

  // Parametric upstream edit: widen cylinder radius from 20 -> 28 and verify hole shifts to R=28 surface!
  const holeCutBefore = bodies[0].volume! - editedBodies[0].volume!;
  const widerBaseNodes = [...doc.nodes];
  const sk0 = widerBaseNodes[0];
  assert.equal(sk0.kind, 'sketch');
  if (sk0.kind === 'sketch' && sk0.profile === 'circle') {
    widerBaseNodes[0] = { ...sk0, radius: 28 };
  }
  const widerDoc: StudioDoc = { ...doc, nodes: widerBaseNodes };
  const widerBodies = evalBodies(widerDoc);
  const widerNoHoleVol = Math.PI * 28 * 28 * 40;
  const holeCutAfter = widerNoHoleVol - widerBodies[0].volume!;
  // Depth and counterbore remain anchored at the new R=28 tangent plane, so removed volume stays ~identical (within tiny sagitta delta)
  assert.ok(Math.abs(holeCutAfter - holeCutBefore) < 15, `parametric rebuild cut volume ${holeCutAfter} vs ${holeCutBefore}`);

  // .bcad save / fresh open round-trip
  const bytes = encodeStudioFile(widerDoc);
  const loaded = await readStudioFile(bytes);
  assert.ok('doc' in loaded, 'error' in loaded ? loaded.error : '');
  if (!('doc' in loaded)) throw new Error(loaded.error);
  const reopened = loaded.doc;
  const reopenedBodies = evalBodies(reopened);
  assert.ok(Math.abs(reopenedBodies[0].volume! - widerBodies[0].volume!) < 1e-4);
});
