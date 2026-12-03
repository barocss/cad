import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { part, BarocssError, type BodyQuery, type EdgeQuery } from '../src/api';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { checkNode } from '../src/chat/features';
import { withNode } from '../src/doc/graph';
import type { StudioDoc } from '../src/doc/types';
import { emptyDoc } from '../src/doc/types';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine/evaluate';
import { rematchNames } from '../src/engine/rematch';
import { captureSignatures } from '../src/engine/references';
import { parseCoreModelNode } from '../src/schema/nodes';

const evalBodies = (doc: StudioDoc): BodyResult[] => {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : res.error.detail);
  return res.bodies;
};

const strictFirstBrep = (doc: StudioDoc, label: string) => {
  const bodies = evalBodies(doc);
  assert.equal(bodies.length, 1, `${label}: expected 1 body`);
  const native = partBreps(doc);
  assert.equal(native.length, 1, `${label}: expected 1 native brep`);
  const chk = checkBrep(native[0].brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: ${JSON.stringify(chk.issues)}`);
  return { body: bodies[0], brep: native[0].brep };
};

test('cad-model transform-face: schema, command, bcad round-trip, strict eval, and rematch', async () => {
  const base = part('block').box({ w: 20, d: 20, h: 10 }).doc;
  const bodies0 = evalBodies(base);
  const topIdx = bodies0[0].mesh.faces.findIndex(f => Math.abs(f.normal[2] - 1) < 1e-6);
  assert.ok(topIdx >= 0);

  const cmd = commandById('transform-face')!;
  assert.ok(cmd);
  const rotatedDoc = cmd.build!(
    {
      doc: base,
      bodies: bodies0,
      selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] },
    },
    { mode: 'rotate', px: 10, py: 10, pz: 10, ax: 0, ay: 1, az: 0, angle: 15 },
  );

  const tfNode = rotatedDoc.nodes.at(-1)!;
  assert.equal(tfNode.kind, 'transform-face');
  assert.equal(checkNode(tfNode, rotatedDoc.nodes.slice(0, -1), rotatedDoc.parameters), null);
  parseCoreModelNode(tfNode);

  const { body } = strictFirstBrep(rotatedDoc, 'transform-face rotate');
  assert.ok(Math.abs((body.volume ?? 0) - 4000) < 1e-3);

  const opened = await readStudioFile(encodeStudioFile(rotatedDoc));
  assert.ok('doc' in opened, JSON.stringify(opened));
  assert.deepEqual(opened.doc.nodes, rotatedDoc.nodes);
  strictFirstBrep(opened.doc, 'transform-face reopened');

  const editedSketch = {
    ...rotatedDoc,
    nodes: rotatedDoc.nodes.map((n, i) => (i === 0 ? { ...n, max: [26, 20] as [number, number] } : n)),
  } as StudioDoc;
  const rematched = await rematchNames(rotatedDoc, editedSketch, async d => evaluateDoc(d, 1));
  assert.ok('doc' in rematched, JSON.stringify(rematched));
  strictFirstBrep(rematched.doc, 'transform-face after upstream edit');

  const fields = editFields(rotatedDoc.nodes, rotatedDoc.nodes.length - 1, rotatedDoc.parameters);
  assert.ok(fields.some(f => f.key === 'angle'));
});

test('cad-model fillet keepTopEdge and rollOver: Studio API, schema, editFields, and bcad round-trip', async () => {
  const lowWall = part('wall').box({ w: 20, d: 20, h: 4 });
  const frontTop = (b: BodyQuery): EdgeQuery => b.edges().where(e => Math.abs(e.a[2] - 4) < 1e-4 && Math.abs(e.b[2] - 4) < 1e-4 && Math.abs(e.a[1]) < 1e-4);

  assert.throws(
    () => lowWall.fillet(frontTop, { radius: 6 }),
    e => e instanceof BarocssError && e.code === 'RADIUS_EXCEEDS_FACE',
  );

  const rolled = lowWall.fillet(frontTop, { radius: 6, keepTopEdge: true });
  const fNode = rolled.doc.nodes.at(-1)!;
  assert.equal(fNode.kind, 'fillet');
  assert.equal(fNode.keepTopEdge, true);
  assert.equal(checkNode(fNode, rolled.doc.nodes.slice(0, -1), rolled.doc.parameters), null);
  parseCoreModelNode(fNode);
  strictFirstBrep(rolled.doc, 'keepTopEdge fillet');

  const opened = await readStudioFile(encodeStudioFile(rolled.doc));
  assert.ok('doc' in opened, JSON.stringify(opened));
  strictFirstBrep(opened.doc, 'keepTopEdge reopened');

  const stepDoc = captureSignatures(
    withNode(
      withNode(
        withNode(emptyDoc(), {
          kind: 'sketch',
          profile: 'loop',
          plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
          segments: [
            { kind: 'line', start: [0, 0] },
            { kind: 'line', start: [20, 0] },
            { kind: 'line', start: [20, 6] },
            { kind: 'line', start: [6, 6] },
            { kind: 'line', start: [6, 9] },
            { kind: 'line', start: [0, 9] },
          ],
        }),
        { kind: 'extrude', sketch: 0, height: 24 },
      ),
      { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side2|n1.side3'], radius: 5, rollOver: true },
    ),
    [],
  );
  parseCoreModelNode(stepDoc.nodes.at(-1)!);
  strictFirstBrep(stepDoc, 'step rollOver fillet');

  const fields = editFields(stepDoc.nodes, stepDoc.nodes.length - 1, stepDoc.parameters);
  assert.ok(fields.some(f => f.key === 'rollOver'));
  assert.ok(fields.some(f => f.key === 'keepTopEdge'));
});

test('cad-model thread: 90 deg flankAngle, toleranceClass, and startOffset via StudioPart and bcad round-trip', async () => {
  const round = (b: BodyQuery) => b.faces().curved().first();
  const ext = part('shaft')
    .cylinder({ r: 4, h: 20 })
    .thread(round, { pitch: 1.25, length: 12, flankAngle: 90, toleranceClass: 'M8-6g', startOffset: 2 });
  const extNode = ext.doc.nodes.at(-1)!;
  assert.equal(extNode.kind, 'face-thread');
  assert.equal(extNode.flankAngle, 90);
  assert.equal(extNode.toleranceClass, 'M8-6g');
  assert.equal(extNode.startOffset, 2);
  assert.equal(checkNode(extNode, ext.doc.nodes.slice(0, -1), ext.doc.parameters), null);
  strictFirstBrep(ext.doc, 'StudioPart external 90 deg thread');

  const openedExt = await readStudioFile(encodeStudioFile(ext.doc));
  assert.ok('doc' in openedExt, JSON.stringify(openedExt));
  strictFirstBrep(openedExt.doc, 'StudioPart external 90 deg thread reopened');

  const tapped = part('plate')
    .box({ w: 30, d: 30, h: 12 })
    .hole(b => b.faces().facing('+z'), { d: 6.75, x: 15, y: 15 })
    .thread(round, { pitch: 1.25, diameter: 8, flankAngle: 90, toleranceClass: 'M8-6H', startOffset: 1.5 });
  const tapNode = tapped.doc.nodes.at(-1)!;
  assert.equal(tapNode.kind, 'face-thread');
  assert.equal(tapNode.flankAngle, 90);
  assert.equal(tapNode.toleranceClass, 'M8-6H');
  assert.equal(tapNode.startOffset, 1.5);
  strictFirstBrep(tapped.doc, 'StudioPart internal 90 deg thread');

  const fields = editFields(ext.doc.nodes, ext.doc.nodes.length - 1, ext.doc.parameters);
  assert.ok(fields.some(f => f.key === 'flankAngle'));
  assert.ok(fields.some(f => f.key === 'startOffset'));
});

test('adjacent normal offset moves the two supports and extends their native trims', async () => {
  const doc = part('stock').box({ w: 20, d: 12, h: 8 }).doc;
  const original = structuredClone(doc);
  const { body, brep: stock } = strictFirstBrep(doc, 'stock');
  const faces = body.mesh.faces;
  const top = faces.findIndex(f => f.normal[2] > .99);
  const end = faces.findIndex(f => f.normal[0] > .99);
  const ctx = { doc, bodies: [body], selection: { faces: [top, end].map(face => ({ body: 0, face })), edges: [], bodies: [] } };
  const command = commandById('transform-face')!;
  for (const distance of [2, -2]) {
    const changed = command.build!(ctx, { mode: 'normal-offset', distance });
    const feature = changed.nodes.at(-1)!;
    assert.ok(feature.kind === 'transform-face');
    assert.deepEqual(feature.parent, { node: 1, side: 'solid' });
    assert.deepEqual(feature.faces, [faces[top].nativePlaneName, faces[end].nativePlaneName]);
    assert.deepEqual(Object.keys(feature.sigs ?? {}).sort(), [...feature.faces].sort());
    const opened = await readStudioFile(encodeStudioFile(changed));
    assert.ok('doc' in opened);
    assert.deepEqual(opened.doc.nodes, changed.nodes);
    const result = strictFirstBrep(opened.doc, 'reopened offset');
    assert.ok(result.brep.lineage?.entries.some(entry => entry.opId === feature.id && entry.opKind === 'transform-face'));
    assert.ok(result.brep.coedges.every(co => co.pcurve));
    assert.ok(Math.abs(result.body.volume! - (20 + distance) * 12 * (8 + distance)) < 1e-7);
    const hi = body.mesh.bounds.max;
    for (const vertex of stock.vertices) {
      const [x, y, z] = vertex.point;
      const expected = [x === hi[0] ? x + distance : x, y, z === hi[2] ? z + distance : z];
      const actual = result.brep.vertices.find(v => v.id === vertex.id)!.point;
      assert.ok(actual.every((p, k) => Math.abs(p - expected[k]) < 1e-7));
    }
    for (const key of ['faces', 'edges', 'coedges', 'loops'] as const) {
      assert.deepEqual(result.brep[key].map(x => x.id), stock[key].map(x => x.id));
    }
  }
  const values = { mode: 'normal-offset', distance: 2 };
  assert.throws(() => command.build!({ ...ctx, bodies: [body, body] }, values), /individually named/);
  const bottom = faces.findIndex(f => f.normal[2] < -.99);
  const opposite = command.build!({ ...ctx, selection: { ...ctx.selection, faces: [top, bottom].map(face => ({ body: 0, face })) } }, values);
  assert.equal(evaluateDoc(opposite, 1).ok, false);
  assert.deepEqual(doc, original);
});
