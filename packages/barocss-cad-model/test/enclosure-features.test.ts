import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  encodeBinaryStl,
  evaluateCadPart,
  exportStep,
  importStep,
  tessellateBrep,
} from '@barocss/cad';
import { commandById, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { checkNode } from '../src/chat/features';
import { withNode } from '../src/doc/graph';
import { emptyDoc } from '../src/doc/types';
import type { StudioDoc } from '../src/doc/types';
import { featureLabel } from '../src/doc/labels';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { toPartDocument } from '../src/engine/part';
import { parseCoreModelNode } from '../src/schema/nodes';

function baseShelledEnclosure(): StudioDoc {
  const seed: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { W: 120, D: 80, H: 28, T: 3, bossH: 15 },
    nextId: 0,
    nodes: [],
    outputs: {},
  };
  let doc = withNode(seed, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, { parameter: 'D' }] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: { parameter: 'H' } });
  doc = withNode(doc, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: { parameter: 'T' }, open: ['n1.top'] });
  return doc;
}

function buildCompleteEnclosureDoc(): StudioDoc {
  let doc = baseShelledEnclosure();
  // 1. Lip & Groove along top rim (n1.top)
  doc = withNode(doc, {
    kind: 'lip-groove',
    parent: { node: 2, side: 'solid' },
    face: 'n1.top',
    lipHeight: 2.5,
    lipThickness: 1.5,
    clearance: 0.15,
    side: 'inner',
    mode: 'lip',
  });
  // 2. Floor radial cooling vent (n2.floor)
  doc = withNode(doc, {
    kind: 'vent',
    parent: { node: 3, side: 'solid' },
    face: 'n2.floor',
    boundary: 'circle',
    center: [60, 40],
    width: 34,
    pattern: 'radial',
    rimWidth: 2,
    sparWidth: 2.4,
    slotWidth: 3.4,
    spokeCount: 6,
  });
  // 3. Side-wall linear cooling vent (n1.side1)
  doc = withNode(doc, {
    kind: 'vent',
    parent: { node: 4, side: 'solid' },
    face: 'n1.side1',
    boundary: 'rectangle',
    center: [40, 14],
    width: 40,
    height: 14,
    pattern: 'linear',
    rimWidth: 1.5,
    sparWidth: 2,
    slotWidth: 2.5,
  });
  // 4. Drafted ribbed mounting bosses at 2 corners (n2.floor)
  doc = withNode(doc, {
    kind: 'mounting-boss',
    parent: { node: 5, side: 'solid' },
    face: 'n2.floor',
    center: [16, 16],
    outerDiameter: 10,
    height: { parameter: 'bossH' },
    holeDiameter: 3.5,
    holeDepth: 11,
    draft: 1.5,
    ribCount: 4,
    ribThickness: 1.6,
    ribHeight: 9,
    ribLength: 5,
  });
  doc = withNode(doc, {
    kind: 'mounting-boss',
    parent: { node: 6, side: 'solid' },
    face: 'n2.floor',
    center: [104, 16],
    outerDiameter: 10,
    height: { parameter: 'bossH' },
    holeDiameter: 3.5,
    holeDepth: 11,
    draft: 1.5,
    ribCount: 4,
    ribThickness: 1.6,
    ribHeight: 9,
    ribLength: 5,
  });
  // 5. Dual cantilever snap-fit hooks on the rim (n1.top)
  doc = withNode(doc, {
    kind: 'snap-fit',
    parent: { node: 7, side: 'solid' },
    face: 'n1.top',
    position: [60, 1.5],
    direction: 90,
    baseThickness: 2.2,
    tipThickness: 1.3,
    beamLength: 10,
    width: 10,
    hookUndercut: 1.4,
    entryAngle: 30,
    retentionAngle: 85,
  });
  doc = withNode(doc, {
    kind: 'snap-fit',
    parent: { node: 8, side: 'solid' },
    face: 'n1.top',
    position: [60, 78.5],
    direction: 270,
    baseThickness: 2.2,
    tipThickness: 1.3,
    beamLength: 10,
    width: 10,
    hookUndercut: 1.4,
    entryAngle: 30,
    retentionAngle: 85,
  });
  return doc;
}

function assertStrictDoc(doc: StudioDoc, label: string) {
  const partDoc = toPartDocument(doc);
  const snap = evaluateCadPart(partDoc);
  assert.equal(snap.outputs.length, 1, `${label}: expected 1 output`);
  const brep = snap.outputs[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `${label}: strict B-rep failed: ${check.issues.join('; ')}`);
  assert.equal(brep.bodies.length, 1);
  assert.equal(brep.bodies[0].kind, 'solid');
  assert.ok(brep.shells.every(s => s.closed));
  const mass = brepMassProperties(brep, 1);
  assert.ok(Number.isFinite(mass.volume) && mass.volume > 0);
  return { brep, mass };
}

test('enclosure features: .bcad save/open round-trip, Zod schemas, labels, chat validation, and STEP/STL export', async () => {
  const doc = buildCompleteEnclosureDoc();

  // Verify Zod schema parsing, human labels, and chat checkNode for every enclosure node.
  for (let i = 3; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    assert.doesNotThrow(() => parseCoreModelNode(node), `Zod schema failed for ${node.kind}`);
    assert.ok(featureLabel(node, i, doc.nodes).length > 3, `label missing for ${node.kind}`);
    const err = checkNode(node, doc.nodes.slice(0, i), doc.parameters);
    assert.equal(err, null, `checkNode refused ${node.kind}: ${err}`);
    const fields = editFields(doc.nodes, i, doc.parameters);
    assert.ok(fields.length >= 4, `editFields should expose editable parameters for ${node.kind}`);
  }

  const before = assertStrictDoc(doc, 'before save');

  // .bcad binary/JSON container save & fresh open round-trip.
  const encoded = encodeStudioFile(doc);
  const opened = await readStudioFile(encoded);
  assert.ok('doc' in opened, JSON.stringify(opened));
  assert.deepEqual(opened.doc, doc);

  const after = assertStrictDoc(opened.doc, 'after reopen');
  assert.ok(Math.abs(after.mass.volume - before.mass.volume) < 1e-6);

  // Verify partBreps + STEP + STL export compatibility.
  const breps = partBreps(opened.doc);
  assert.equal(breps.length, 1);
  const step = exportStep(breps[0].brep, { name: 'enclosure-bcad' });
  assert.ok(step.includes('ISO-10303-21;') && step.includes('MANIFOLD_SOLID_BREP'));
  const reimported = importStep(step, { id: 'reimported' });
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);

  const mesh = tessellateBrep(breps[0].brep, { segmentsPerQuarter: 8 });
  const stl = encodeBinaryStl(mesh.positions, mesh.indices);
  assert.equal(stl.byteLength, 84 + (mesh.indices.length / 3) * 50);
});

test('enclosure features: interactive Studio commands build valid features from planar face selection', () => {
  let doc = baseShelledEnclosure();
  let rev = 1;
  const eval0 = evaluateDoc(doc, rev++);
  if (!eval0.ok) throw new Error(eval0.error.title);
  assert.equal(eval0.bodies.length, 1);

  const pickFace = (currentDoc: StudioDoc, faceName: string): Ctx => {
    const res = evaluateDoc(currentDoc, rev++);
    if (!res.ok) throw new Error(res.error.title);
    const body = res.bodies[0];
    const fi = body.mesh.faces.findIndex((f) => f.name.split('+').includes(faceName));
    assert.ok(fi >= 0, `face ${faceName} not found in ${body.mesh.faces.map((f) => f.name).join(', ')}`);
    return { doc: currentDoc, bodies: res.bodies, selection: { faces: [{ body: 0, face: fi }], edges: [], bodies: [] } };
  };

  // 1. Lip & Groove command
  const lipCmd = commandById('lip-groove')!;
  assert.ok(lipCmd);
  const ctxLip = pickFace(doc, 'n1.top');
  assert.equal(lipCmd.available(ctxLip).ok, true);
  doc = lipCmd.build!(ctxLip, lipCmd.defaults!(ctxLip));
  assertStrictDoc(doc, 'after lip-groove command');

  // 2. Mounting Boss command
  const bossCmd = commandById('mounting-boss')!;
  assert.ok(bossCmd);
  const ctxBoss = pickFace(doc, 'n2.floor');
  assert.equal(bossCmd.available(ctxBoss).ok, true);
  doc = bossCmd.build!(ctxBoss, { ...bossCmd.defaults!(ctxBoss), x: 20, y: 20 });
  assertStrictDoc(doc, 'after mounting-boss command');

  // 3. Snap-Fit Hook command
  const snapCmd = commandById('snap-fit')!;
  assert.ok(snapCmd);
  const ctxSnap = pickFace(doc, 'n1.top');
  assert.equal(snapCmd.available(ctxSnap).ok, true);
  doc = snapCmd.build!(ctxSnap, { ...snapCmd.defaults!(ctxSnap), x: 60, y: 1.5, direction: 90 });
  assertStrictDoc(doc, 'after snap-fit command');

  // 4. Vent / Grill command (honeycomb)
  const ventCmd = commandById('vent')!;
  assert.ok(ventCmd);
  const ctxVent = pickFace(doc, 'n2.floor');
  assert.equal(ventCmd.available(ctxVent).ok, true);
  doc = ventCmd.build!(ctxVent, { ...ventCmd.defaults!(ctxVent), pattern: 'honeycomb', x: 75, y: 40, width: 42, height: 32, slotWidth: 6 });
  assertStrictDoc(doc, 'after vent command');
});

test('#5429: mounting-boss and snap-fit Studio commands validate cavity height, negative ribCount, pilotDiameter >= outerDiameter, and excessive hookUndercut', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 28 });
  doc = withNode(doc, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2.5, open: ['n1.top'] });
  const ev = evaluateDoc(doc, 1);
  if (!ev.ok) throw new Error(ev.error.title);
  const floorIdx = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99 && Math.abs(f.centroid[2] - 2.5) < 0.05);
  assert.ok(floorIdx >= 0);
  const ctxFloor: Ctx = { doc, bodies: ev.bodies, selection: { faces: [{ body: 0, face: floorIdx }], edges: [], bodies: [] } };

  const bossCmd = commandById('mounting-boss')!;
  const bossDefs = bossCmd.defaults!(ctxFloor);
  const bossHeightField = bossCmd.fields(ctxFloor, bossDefs).find(f => f.key === 'height');
  assert.equal(bossHeightField?.max, 25.5);

  assert.throws(() => bossCmd.build!(ctxFloor, { ...bossDefs, height: 60 }), /25\.5/);
  assert.throws(() => bossCmd.build!(ctxFloor, { ...bossDefs, ribCount: -1 }), /0 and 12/);
  assert.throws(() => bossCmd.build!(ctxFloor, { ...bossDefs, outerDiameter: 10, holeDiameter: 12 }), /smaller than boss outer diameter/);

  const snapCmd = commandById('snap-fit')!;
  const snapDefs = snapCmd.defaults!(ctxFloor);
  assert.throws(() => snapCmd.build!(ctxFloor, { ...snapDefs, beamLength: 10, hookUndercut: 25 }), /exceeds cantilever beam length/);
});
