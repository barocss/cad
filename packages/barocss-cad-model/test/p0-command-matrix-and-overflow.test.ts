import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { createDefaultCadCommandRegistry } from '../src/commands/commandRegistry';
import { emptyDoc } from '../src/doc/types';
import { cylinderPart, rectanglePart, withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';
import { partSnapshot } from '../src/engine/part';
import { slotSegments } from '../src/sketch';

function evalBodies(doc: ReturnType<typeof emptyDoc>) {
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true, `doc failed to evaluate: ${!ev.ok ? JSON.stringify(ev.error) : ''}`);
  return ev.ok ? ev.bodies : [];
}

test('#146 offsetFaceCommand.available pre-qualifies unsupported faces (0% FP) & extrudeCommand handles non-extreme Boolean +Z faces', () => {
  // Build stepped box+box union (has non-extreme +Z ledge face at Z=10 below top Z=20)
  let doc = rectanglePart(40, 30, 10);
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 20 });
  doc = withNode(doc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });

  const bodies = evalBodies(doc);
  const body = bodies[0];
  const ledgeIdx = body.mesh.faces.findIndex(
    f => f.kind === 'plane' && f.normal[2] > 0.99 && Math.abs(f.centroid[2] - 10) < 0.5,
  );
  assert.ok(ledgeIdx >= 0, 'expected non-extreme +Z ledge face at Z=10');

  const offsetCmd = commandById('offset-face')!;
  const extrudeCmd = commandById('extrude')!;
  const ctx = { doc, bodies, selection: { faces: [{ body: 0, face: ledgeIdx }], edges: [], bodies: [] } };

  // 1. Offset face must NOT report available on non-extreme Boolean ledge
  assert.equal(offsetCmd.available(ctx as never).ok, false);

  // 2. Extrude Join on that exact non-extreme Boolean +Z ledge must succeed cleanly (no Offset face refusal!)
  assert.equal(extrudeCmd.available(ctx as never).ok, true);
  const extruded = extrudeCmd.build!(ctx as never, { ...extrudeCmd.defaults!(ctx as never), h: 5, op: 'join' });
  const extEv = evaluateDoc(extruded, 1);
  assert.equal(extEv.ok, true, `Extrude on non-extreme Boolean +Z ledge failed: ${!extEv.ok ? JSON.stringify(extEv.error) : ''}`);
  assert.ok(extEv.ok && extEv.bodies[0].volume! > bodies[0].volume!);

  // 3. Offset face still accepts valid simple box cap
  const boxDoc = rectanglePart(30, 20, 10);
  const boxBodies = evalBodies(boxDoc);
  const topIdx = boxBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  const boxCtx = { doc: boxDoc, bodies: boxBodies, selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] } };
  assert.equal(offsetCmd.available(boxCtx as never).ok, true);
});

test('#146 draftCommand.available rejects holed caps & partial tangent chains, shellCommand rejects opening every face of a sphere', () => {
  // 1. Plate with through-hole: top face has interior loop -> draftCommand.available must reject
  let holed = rectanglePart(40, 30, 10);
  holed = withNode(holed, { kind: 'hole', parent: { node: 1, side: 'solid' }, face: 'n1.top', center: [20, 15], radius: 4 });
  const holedBodies = evalBodies(holed);
  const topIdx = holedBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  const draftCmd = commandById('draft')!;
  const holedCtx = { doc: holed, bodies: holedBodies, selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] } };
  assert.equal(draftCmd.available(holedCtx as never).ok, false);

  // 2. Extruded Slot: selecting only 1 tangent wall -> draftCommand.available must reject partial chain
  const segs = slotSegments([0, 0], [20, 0], 6);
  let slotDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments: segs });
  slotDoc = withNode(slotDoc, { kind: 'extrude', sketch: 0, height: 12 });
  const slotBodies = evalBodies(slotDoc);
  const sideIdx = slotBodies[0].mesh.faces.findIndex(f => Math.abs(f.normal[2]) < 0.1);
  assert.ok(sideIdx >= 0);
  const partialCtx = { doc: slotDoc, bodies: slotBodies, selection: { faces: [{ body: 0, face: sideIdx }], edges: [], bodies: [] } };
  assert.equal(draftCmd.available(partialCtx as never).ok, false);

  // 3. Sphere: selecting the sole grouped spherical face would open every face and leave no wall to thicken
  const sphereCmd = commandById('sphere')!;
  const sphereDoc = sphereCmd.build!({ doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } } as never, { r: 12, x: 0, y: 0, z: 0 });
  const sphereBodies = evalBodies(sphereDoc);
  const shellCmd = commandById('shell')!;
  const sphereFaceCtx = { doc: sphereDoc, bodies: sphereBodies, selection: { faces: [{ body: 0, face: 0 }], edges: [], bodies: [] } };
  const sphereAvail = shellCmd.available(sphereFaceCtx as never);
  assert.equal(sphereAvail.ok, false);
  if (!sphereAvail.ok) assert.match(sphereAvail.reason, /every face open/i);
});

test('#146 holeCommand.defaults places hole strictly inside annular tube face (never in central void)', () => {
  // Annular tube (OD R16, ID R8, H20) -> face.centroid is at (0, 0) right inside the bore void!
  let tube = cylinderPart(16, 20);
  tube = withNode(tube, { kind: 'hole', parent: { node: 1, side: 'solid' }, face: 'n1.top', center: [0, 0], radius: 8 });
  const bodies = evalBodies(tube);
  const topIdx = bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topIdx >= 0);

  const holeCmd = commandById('hole')!;
  const ctx = { doc: tube, bodies, selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] } };
  assert.equal(holeCmd.available(ctx as never).ok, true);
  const defaults = holeCmd.defaults!(ctx as never);
  const radialDist = Math.hypot(Number(defaults.x), Number(defaults.y));
  assert.ok(radialDist > 8.5 && radialDist < 15.5, `expected smart hole center inside annular wall (8..16), got (${defaults.x}, ${defaults.y}) r=${radialDist.toFixed(2)}`);

  const drilled = holeCmd.build!(ctx as never, { ...defaults, type: 'blind', d: 3, depth: 6 });
  const ev = evaluateDoc(drilled, 1);
  assert.equal(ev.ok, true, `Hole at smart annular default failed: ${!ev.ok ? JSON.stringify(ev.error) : ''}`);
  assert.equal(checkBrep(partSnapshot(drilled).outputs[0].brep, { strict: true }).valid, true);
});

test('#146 Wave 9 overflow="auto" wired cleanly on chamfer and fillet commands consumes narrow prior bevel', () => {
  // Box with prior 1.5 mm chamfer -> apply overflow='auto' chamfer d=4 mm cleanly consuming the narrow bevel strip
  let doc = rectanglePart(40, 30, 20);
  doc = withNode(doc, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 1.5 });
  const bodies = evalBodies(doc);
  const edgeIdx = bodies[0].mesh.edges.findIndex(e => e.names.some(n => n.includes('n2.')));
  assert.ok(edgeIdx >= 0, 'expected edge bordering prior chamfer face');

  const chamferCmd = commandById('chamfer')!;
  const filletCmd = commandById('fillet')!;
  const ctx = { doc, bodies, selection: { faces: [], edges: [{ body: 0, edge: edgeIdx }], bodies: [] } };

  // Defaults remain 'none' for strict backward compatibility
  assert.equal(chamferCmd.defaults!(ctx as never).overflow, 'none');
  assert.equal(filletCmd.defaults!(ctx as never).overflow, 'none');

  // With overflow: 'auto', chamfer d=4 mm cleanly consumes the 1.5 mm prior bevel strip!
  const overChamfer = chamferCmd.build!(ctx as never, { ...chamferCmd.defaults!(ctx as never), distance: 4, overflow: 'auto' });
  const cNode = overChamfer.nodes[overChamfer.nodes.length - 1] as { kind: string; overflow?: string };
  assert.equal(cNode.kind, 'chamfer');
  assert.equal(cNode.overflow, 'auto');
  const cEv = evaluateDoc(overChamfer, 1);
  assert.equal(cEv.ok, true, `overflow='auto' chamfer failed: ${!cEv.ok ? JSON.stringify(cEv.error) : ''}`);
  assert.equal(checkBrep(partSnapshot(overChamfer).outputs[0].brep, { strict: true }).valid, true);

  // With overflow: 'auto', fillet r=4 mm cleanly consumes the 1.5 mm prior bevel strip!
  const overFillet = filletCmd.build!(ctx as never, { ...filletCmd.defaults!(ctx as never), radius: 4, overflow: 'auto' });
  const fNode = overFillet.nodes[overFillet.nodes.length - 1] as { kind: string; overflow?: string };
  assert.equal(fNode.kind, 'fillet');
  assert.equal(fNode.overflow, 'auto');
  const fEv = evaluateDoc(overFillet, 2);
  assert.equal(fEv.ok, true, `overflow='auto' fillet failed: ${!fEv.ok ? JSON.stringify(fEv.error) : ''}`);
  assert.equal(checkBrep(partSnapshot(overFillet).outputs[0].brep, { strict: true }).valid, true);
});

test('fillet cornerSolution create + re-edit + commandRegistry wiring produces hollow vs raised duality', () => {
  const zPlane = { origin: [0, 0, -10] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', plane: zPlane, min: [-10, -10], max: [10, 0] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', plane: zPlane, min: [-10, -10], max: [0, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 });
  doc = withNode(doc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', plane: zPlane, min: [-10, -10], max: [0, 0] });
  doc = withNode(doc, { kind: 'extrude', sketch: 5, height: 20 });
  doc = withNode(doc, { kind: 'union', left: { node: 4, side: 'solid' }, right: { node: 6, side: 'solid' } });

  const bodies = evalBodies(doc);
  const brep = partSnapshot(doc).outputs[0].brep;
  const cornerVertex = brep.vertices.find(v => Math.hypot(v.point[0], v.point[1], v.point[2]) < 1e-5);
  assert.ok(cornerVertex, 'expected 6-valent Teddy Bear corner vertex at origin');
  const cornerEdgeNames = brep.edges.filter(e => e.vertices.includes(cornerVertex.id)).map(e => e.name);
  assert.equal(cornerEdgeNames.length, 6);

  const selectedEdges = cornerEdgeNames.map(name => {
    const idx = bodies[0].mesh.edges.findIndex(e => e.names.includes(name));
    assert.ok(idx >= 0, `expected mesh edge for ${name}`);
    return { body: 0, edge: idx };
  });

  const filletCmd = commandById('fillet')!;
  const ctx = { doc, bodies, selection: { faces: [], edges: selectedEdges, bodies: [] } };
  const defaults = filletCmd.defaults!(ctx as never);
  assert.equal(defaults.cornerSolution, 'hollow');

  const fields = filletCmd.fields!(ctx as never, defaults);
  const csField = fields.find(f => f.key === 'cornerSolution');
  assert.ok(csField && csField.kind === 'choice', 'expected cornerSolution choice field on fillet command');
  assert.deepEqual(csField.options.map(o => o.value), ['hollow', 'raised']);

  // Create with default ('hollow') omits cornerSolution on the persisted node; create with 'raised' persists it.
  const hollowDoc = filletCmd.build!(ctx as never, { ...defaults, radius: 1, cornerSolution: 'hollow' });
  const hollowNode = hollowDoc.nodes[hollowDoc.nodes.length - 1] as { kind: string; cornerSolution?: string };
  assert.equal(hollowNode.kind, 'fillet');
  assert.equal(hollowNode.cornerSolution, undefined);

  const raisedDoc = filletCmd.build!(ctx as never, { ...defaults, radius: 1, cornerSolution: 'raised' });
  const raisedNode = raisedDoc.nodes[raisedDoc.nodes.length - 1] as { kind: string; cornerSolution?: string };
  assert.equal(raisedNode.kind, 'fillet');
  assert.equal(raisedNode.cornerSolution, 'raised');

  const hollowBodies = evalBodies(hollowDoc);
  const raisedBodies = evalBodies(raisedDoc);
  const vH = hollowBodies[0].volume!;
  const vR = raisedBodies[0].volume!;
  assert.ok(Math.abs(vH - 3999.659) < 0.02, `expected hollow volume ~3999.659, got ${vH}`);
  assert.ok(Math.abs(vR - 4000.341) < 0.02, `expected raised volume ~4000.341, got ${vR}`);
  assert.ok(Math.abs(vH + vR - 8000) < 0.02, `expected Vol(hollow)+Vol(raised)=8000, got ${vH + vR}`);

  // History re-edit toggles cornerSolution cleanly between 'hollow' and 'raised'.
  const filletIdx = raisedDoc.nodes.length - 1;
  const reEditFields = editFields(raisedDoc.nodes, filletIdx);
  const reEditCs = reEditFields.find(f => f.key === 'cornerSolution');
  assert.ok(reEditCs && reEditCs.kind === 'choice', 'expected cornerSolution choice field in fillet re-edit');
  assert.equal(reEditCs.get(raisedDoc.nodes), 'raised');

  const toggledToHollowNodes = reEditCs.set(raisedDoc.nodes, 'hollow');
  assert.equal((toggledToHollowNodes[filletIdx] as { cornerSolution?: string }).cornerSolution, undefined);
  assert.ok(Math.abs(evalBodies({ ...raisedDoc, nodes: toggledToHollowNodes })[0].volume! - vH) < 1e-3);

  const toggledBackField = editFields(toggledToHollowNodes, filletIdx).find(f => f.key === 'cornerSolution')!;
  assert.equal(toggledBackField.kind === 'choice' && toggledBackField.get(toggledToHollowNodes), 'hollow');
  const backNodes = toggledBackField.kind === 'choice' ? toggledBackField.set(toggledToHollowNodes, 'raised') : toggledToHollowNodes;
  assert.equal((backNodes[filletIdx] as { cornerSolution?: string }).cornerSolution, 'raised');
  assert.ok(Math.abs(evalBodies({ ...raisedDoc, nodes: backNodes })[0].volume! - vR) < 1e-3);

  // Command registry exposes and executes cornerSolution: 'raised'.
  const registry = createDefaultCadCommandRegistry();
  const regResult = registry.execute({ doc }, 'fillet', { edges: cornerEdgeNames, radius: 1, cornerSolution: 'raised' });
  assert.equal(regResult.ok, true, `registry fillet failed: ${!regResult.ok ? JSON.stringify(regResult.refusal) : ''}`);
  if (regResult.ok) {
    assert.equal((regResult.doc.nodes[regResult.doc.nodes.length - 1] as { cornerSolution?: string }).cornerSolution, 'raised');
    assert.ok(Math.abs(evalBodies(regResult.doc)[0].volume! - vR) < 1e-3);
  }
});
