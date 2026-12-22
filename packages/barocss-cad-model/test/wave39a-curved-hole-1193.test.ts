import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { evaluateDoc } from '../src/engine/evaluate';
import { editFields } from '../src/app/editFields';
import { editCommand } from '../src/app/editCommand';
import type { StudioDoc } from '../src/doc/types';

const holeCmd = commands.find(c => c.id === 'hole')!;
const sphereCmd = commands.find(c => c.id === 'sphere')!;
const coneCmd = commands.find(c => c.id === 'cone')!;

function cylinderDoc(radius = 12, height = 40): StudioDoc {
  return {
    parameters: {},
    nodes: [
      { kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { kind: 'extrude', sketch: 0, height },
    ],
  };
}

function makeFaceCtx(doc: StudioDoc, pred: (face: ReturnType<typeof evaluateDoc> extends { ok: true; bodies: infer B } ? B extends (infer E)[] ? E extends { mesh: { faces: (infer F)[] } } ? F : never : never : never) => boolean, pick?: [number, number, number]): Ctx {
  const ev = evaluateDoc(doc, 1);
  assert.equal(ev.ok, true, ev.ok ? '' : ev.error.detail);
  const body = ev.bodies[0];
  const face = body.mesh.faces.find(pred);
  assert.ok(face, 'expected matching face on evaluated body');
  return {
    doc,
    bodies: ev.bodies,
    selection: { faces: [{ body: 0, face: face.index }], edges: [], bodies: [] },
    ...(pick ? { pick } : {}),
  };
}

test('#1193: hole.available returns ok on cylindrical, spherical, and conical faces', () => {
  // 1. Cylindrical shaft face
  const cylCtx = makeFaceCtx(cylinderDoc(12, 40), f => f.exact?.kind === 'cylinder');
  assert.deepEqual(holeCmd.available(cylCtx), { ok: true });

  // 2. Spherical face
  const sphereDoc = sphereCmd.build!({ doc: { parameters: {}, nodes: [] }, bodies: [], selection: { faces: [], edges: [], bodies: [] } }, { r: 12, x: 0, y: 0, z: 0 });
  const sphereCtx = makeFaceCtx(sphereDoc, f => f.kind === 'curved' && typeof f.radius === 'number');
  assert.deepEqual(holeCmd.available(sphereCtx), { ok: true });

  // 3. Conical face (frustum)
  const coneDoc = coneCmd.build!({ doc: { parameters: {}, nodes: [] }, bodies: [], selection: { faces: [], edges: [], bodies: [] } }, { r: 14, rt: 6, h: 24, x: 0, y: 0, z: 0 });
  const coneCtx = makeFaceCtx(coneDoc, f => f.kind === 'curved' && f.revolutionAxis !== undefined);
  assert.deepEqual(holeCmd.available(coneCtx), { ok: true });
});

test('#1193: radial cross-drilled through, blind (including 45 deg), and counterbore holes on a cylinder evaluate, reduce volume accurately, and survive History re-edit', () => {
  const baseDoc = cylinderDoc(12, 40);
  const baseEv = evaluateDoc(baseDoc, 1);
  assert.equal(baseEv.ok, true);
  const baseVol = baseEv.bodies[0].volume!;
  assert.ok(baseVol > 1000);

  const cylCtx = makeFaceCtx(baseDoc, f => f.exact?.kind === 'cylinder');

  // A. Radial through hole (Ø6 mm)
  const throughDefaults = holeCmd.defaults!(cylCtx);
  const throughHandles = holeCmd.handles!(cylCtx, { ...throughDefaults, type: 'through', d: 6 });
  assert.ok(throughHandles.some(h => h.key === 'd'), 'expected diameter handle on curved face');
  assert.ok(throughHandles.some(h => h.key === 'x'), 'expected tangent/axial centre puck on curved face');

  const throughDoc = holeCmd.build!(cylCtx, { ...throughDefaults, type: 'through', d: 6, angleDeg: 0, x: 0, y: 0 });
  const throughHoleNode = throughDoc.nodes[throughDoc.nodes.length - 1];
  assert.equal(throughHoleNode.kind, 'hole');
  assert.ok(throughHoleNode.plane, 'curved-face hole must bind DocPlane directly');
  const throughEv = evaluateDoc(throughDoc, 1);
  assert.equal(throughEv.ok, true, throughEv.ok ? '' : throughEv.error.detail);
  const throughVol = throughEv.bodies[0].volume!;
  const throughRemoved = baseVol - throughVol;
  // Cross-drilled Ø6 mm through Ø24 mm cylinder removes ~pi * 3^2 * 24 ≈ 678.6 mm^3 (minus slight curvature cap)
  assert.ok(throughRemoved > 600 && throughRemoved < 700, `unexpected through removed volume: ${throughRemoved}`);

  // History re-edit: increase diameter from 6 mm -> 8 mm and verify plane is preserved
  const holeIndex = throughDoc.nodes.length - 1;
  const fields = editFields(throughDoc.nodes, holeIndex);
  const diaField = fields.find(f => f.key === 'dia' && f.kind === 'number');
  assert.ok(diaField && diaField.kind === 'number');
  const editedNodes = diaField.set(throughDoc.nodes, 8);
  const editedHole = editedNodes[holeIndex];
  assert.equal(editedHole.kind, 'hole');
  assert.deepEqual(editedHole.plane, throughHoleNode.plane, 'History re-edit must preserve curved-face hole.plane');
  const editedEv = evaluateDoc({ ...throughDoc, nodes: editedNodes }, 1);
  assert.equal(editedEv.ok, true, editedEv.ok ? '' : editedEv.error.detail);
  assert.ok(editedEv.bodies[0].volume! < throughVol - 400, 'widened hole must remove more volume');

  // Verify editCommand handles render cleanly for curved-face hole
  const editCmd = editCommand(holeIndex, throughDoc.nodes);
  assert.ok(editCmd?.handles);
  const editHandles = editCmd!.handles!({ doc: throughDoc, bodies: throughEv.bodies, selection: { faces: [], edges: [], bodies: [] } }, editCmd!.defaults!({ doc: throughDoc, bodies: throughEv.bodies, selection: { faces: [], edges: [], bodies: [] } }));
  assert.ok(editHandles.some(h => h.key === 'dia'), 'History re-edit must produce diameter handle for plane-bound hole');

  // B. Radial blind hole at 45° with axial offset y = 5 mm (Ø5 mm × 6 mm deep)
  const blindHandles = holeCmd.handles!(cylCtx, { ...throughDefaults, type: 'blind', d: 5, depth: 6, angleDeg: 45, y: 5 });
  assert.ok(blindHandles.some(h => h.key === 'depth'), 'expected depth handle for blind curved-face hole');

  const blindDoc = holeCmd.build!(cylCtx, { ...throughDefaults, type: 'blind', d: 5, depth: 6, angleDeg: 45, x: 0, y: 5 });
  const blindEv = evaluateDoc(blindDoc, 1);
  assert.equal(blindEv.ok, true, blindEv.ok ? '' : blindEv.error.detail);
  const blindRemoved = baseVol - blindEv.bodies[0].volume!;
  // Ø5 mm × 6 mm deep ≈ pi * 2.5^2 * 6 ≈ 117.8 mm^3 (minus small outer cylinder curvature segment)
  assert.ok(blindRemoved > 85 && blindRemoved < 125, `unexpected 45° blind removed volume: ${blindRemoved}`);

  // C. Radial counterbore through hole (Ø4 mm through + Ø8 mm × 3 mm counterbore)
  const cbDoc = holeCmd.build!(cylCtx, { ...throughDefaults, type: 'counterbore', tend: 'through', d: 4, cd: 8, ch: 3, angleDeg: 90, x: 0, y: 0 });
  const cbEv = evaluateDoc(cbDoc, 1);
  assert.equal(cbEv.ok, true, cbEv.ok ? '' : cbEv.error.detail);
  const cbRemoved = baseVol - cbEv.bodies[0].volume!;
  // Ø4 through (pi * 4 * 24 ≈ 301.6) + counterbore ring (~pi * (16 - 4) * 3 ≈ 113.1 minus curvature)
  assert.ok(cbRemoved > 340 && cbRemoved < 440, `unexpected counterbore removed volume: ${cbRemoved}`);
});
