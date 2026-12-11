import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, massPropertiesOf } from '@barocss/cad';
import { part } from '../src/api';
import type { Ctx } from '../src/app/commands';
import { loftCommand } from '../src/app/profileCommands';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { readStudioDoc } from '../src/engine/migrate';
import { evaluateDoc } from '../src/engine/evaluate';
import { toPartDocument } from '../src/engine/part';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);

test('#1213 loft from solid flat faces: parallel opposing faces across two boxes bridge with strict valid B-rep', () => {
  // Body 1: 40x40x10 box sitting on Z=0..10 (top face at Z=10, normal +Z)
  // Body 2: 20x20x10 box translated to Z=30..40 (bottom face at Z=30, normal -Z)
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10], plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 });

  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 2);
  const top1 = ev.bodies[0].mesh.faces.findIndex(f => Math.abs(f.normal[2] - 1) < 1e-6 && Math.abs(f.centroid[2] - 10) < 1e-6);
  const bot2 = ev.bodies[1].mesh.faces.findIndex(f => Math.abs(f.normal[2] + 1) < 1e-6 && Math.abs(f.centroid[2] - 30) < 1e-6);
  assert.ok(top1 >= 0 && bot2 >= 0);

  const ctx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], edges: [], faces: [{ body: 0, face: top1 }, { body: 1, face: bot2 }] },
  };
  assert.deepEqual(loftCommand.available(ctx), { ok: true });
  const next = loftCommand.build!(ctx, loftCommand.defaults!(ctx));
  const loftNode = next.nodes.at(-1)!;
  assert.equal(loftNode.kind, 'loft');
  assert.deepEqual(loftNode.from, [1, 3]);

  const snap = evaluateCadPart(toPartDocument(next));
  assert.equal(snap.outputs.length, 3);
  const bridge = snap.outputs[2];
  assert.equal(checkBrep(bridge.brep, { strict: true }).valid, true);
  // Frustum volume of 40x40 to 20x20 over height 20: 20/3 * (1600 + 400 + sqrt(1600*400)) = 20/3 * 2800
  near(massPropertiesOf(bridge).volume, (20 / 3) * 2800, 1e-2);
  // Save & open round-trip preserves flat-face loft and its from dependency
  const opened = readStudioDoc(JSON.stringify(next));
  assert.ok('doc' in opened, JSON.stringify(opened));
  assert.equal(evaluateCadPart(toPartDocument(opened.doc)).outputs.length, 3);
});

test('#1213 loft from solid flat faces: works along X axis (circle cap + shifted square face)', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 }); // X=0..10
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-8, -8], max: [8, 8], plane: { origin: [35, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 }); // X=35..45

  const ev = evaluateDoc(doc, 2);
  assert.ok(ev.ok && ev.bodies.length === 2);
  const faceX10 = ev.bodies[0].mesh.faces.findIndex(f => Math.abs(f.normal[0] - 1) < 1e-6 && Math.abs(f.centroid[0] - 10) < 1e-6);
  const faceX35 = ev.bodies[1].mesh.faces.findIndex(f => Math.abs(f.normal[0] + 1) < 1e-6 && Math.abs(f.centroid[0] - 35) < 1e-6);
  assert.ok(faceX10 >= 0 && faceX35 >= 0);

  const ctx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], edges: [], faces: [{ body: 0, face: faceX10 }, { body: 1, face: faceX35 }] },
  };
  assert.deepEqual(loftCommand.available(ctx), { ok: true });
  const next = loftCommand.build!(ctx, loftCommand.defaults!(ctx));
  const snap = evaluateCadPart(toPartDocument(next));
  assert.equal(snap.outputs.length, 3);
  const bridge = snap.outputs[2];
  assert.equal(checkBrep(bridge.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(bridge.brep.vertices.reduce((m, v) => Math.min(m, v.point[0]), Infinity) - 10) < 1e-5);
  assert.ok(Math.abs(bridge.brep.vertices.reduce((m, v) => Math.max(m, v.point[0]), -Infinity) - 35) < 1e-5);
});

test('#1213 loft from solid flat faces: non-parallel flat faces build oriented framed Loft with strict valid B-rep', () => {
  // Base block with chamfered/drafted face at X=10..20 or tilted sketch extruded -> tilted flat end cap + level base face
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const tiltedPlane = {
    origin: [0, 0, 35] as [number, number, number],
    normal: [0, Math.sin(0.25), Math.cos(0.25)] as [number, number, number],
    xAxis: [1, 0, 0] as [number, number, number],
  };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-6, -6], max: [6, 6], plane: tiltedPlane });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 });

  const ev = evaluateDoc(doc, 3);
  assert.ok(ev.ok && ev.bodies.length === 2);
  const top1 = ev.bodies[0].mesh.faces.findIndex(f => Math.abs(f.normal[2] - 1) < 1e-6 && Math.abs(f.centroid[2] - 10) < 1e-6);
  const botTilted = ev.bodies[1].mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2] + Math.cos(0.25)) < 1e-4 && f.centroid[2] < 38);
  assert.ok(top1 >= 0 && botTilted >= 0);

  const ctx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], edges: [], faces: [{ body: 0, face: top1 }, { body: 1, face: botTilted }] },
  };
  assert.deepEqual(loftCommand.available(ctx), { ok: true });
  const next = loftCommand.build!(ctx, loftCommand.defaults!(ctx));
  const snap = evaluateCadPart(toPartDocument(next));
  assert.equal(snap.outputs.length, 3);
  assert.equal(checkBrep(snap.outputs[2].brep, { strict: true }).valid, true);
});

test('#1213 loft from solid flat faces: StudioPart.loft accepts face selectors and refuses curved or hole faces', () => {
  const p = part('face-bridge')
    .box({ w: 30, d: 30, h: 10, x: -15, y: -15, z: 0 })
    .box({ w: 16, d: 16, h: 10, x: -8, y: -8, z: 30 });
  const [b1, b2] = p.bodies();
  const bridged = p.loft([
    { body: b1, face: f => f.faces().facing('+z') },
    { body: b2, face: f => f.faces().facing('-z') },
  ]);
  assert.equal(bridged.bodies().length, 3);
  const snap = evaluateCadPart(toPartDocument(bridged.doc));
  assert.equal(checkBrep(snap.outputs[2].brep, { strict: true }).valid, true);

  // Refuses curved cylinder side face
  const withCyl = part('curved-refusal').cylinder({ r: 10, h: 20 });
  const [bc] = withCyl.bodies();
  assert.throws(() => withCyl.loft([
    { body: bc, face: f => f.faces().curved().first(1) },
    { body: bc, face: f => f.faces().facing('+z') },
  ]), /curved|flat/i);

  // Refuses face with hole
  let holed: StudioDoc = emptyDoc();
  holed = withNode(holed, { kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] });
  holed = withNode(holed, { kind: 'extrude', sketch: 0, height: 10 });
  holed = withNode(holed, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0, 0], radius: 4 });
  holed = withNode(holed, { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10], plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  holed = withNode(holed, { kind: 'extrude', sketch: 3, height: 10 });
  const evHoled = evaluateDoc(holed, 4);
  assert.ok(evHoled.ok);
  const holedTop = evHoled.bodies[0].mesh.faces.findIndex(f => Math.abs(f.normal[2] - 1) < 1e-6 && Math.abs(f.centroid[2] - 10) < 1e-6);
  const top2 = evHoled.bodies[1].mesh.faces.findIndex(f => Math.abs(f.normal[2] + 1) < 1e-6);
  const hAvail = loftCommand.available({ doc: holed, bodies: evHoled.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: holedTop }, { body: 1, face: top2 }] } });
  assert.equal(hAvail.ok, false);
  if (!hAvail.ok) assert.match(hAvail.reason, /hole/i);
});
