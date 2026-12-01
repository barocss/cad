import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { encodeStudioFile, decodeStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { commands, type Ctx } from '../src/app/commands';
import { editSavedDraftCommand } from '../src/app/draftEdit';
import { encodeDraftPullVector } from '../src/app/draftInputs';
import { part } from '../src/api';

const draftCmd = commands.find(c => c.id === 'draft')!;

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : res.error.title + ': ' + res.error.detail);
  return res.bodies;
}

function volumeOf(doc: StudioDoc): number {
  const v = bodiesOf(doc)[0].volume;
  assert.ok(v !== null);
  return v;
}

test('Studio Draft infers tilted sketch plane pull, applies adjacent planar walls, edits in History, Undo/Redo, Save & Open', async () => {
  const tiltedPlane = { origin: [10, -5, 7] as [number, number, number], normal: [1, 2, 3] as [number, number, number], xAxis: [-2, 1, 0] as [number, number, number] };
  const baseDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30], plane: tiltedPlane }),
    { kind: 'extrude', sketch: 0, height: 20 },
  );
  const bodies = bodiesOf(baseDoc), [body] = bodies;
  const side0 = body.mesh.faces.findIndex(f => f.name === 'n1.side0');
  const side1 = body.mesh.faces.findIndex(f => f.name === 'n1.side1');
  assert.ok(side0 >= 0 && side1 >= 0);

  const ctx: Ctx = { doc: baseDoc, bodies, selection: { faces: [{ body: 0, face: side0 }, { body: 0, face: side1 }], edges: [], bodies: [] } };
  assert.equal(draftCmd.available(ctx).ok, true, 'Draft command available on tilted planar side faces');
  const defaults = draftCmd.defaults!(ctx);
  assert.ok(String(defaults.pull).startsWith('vec:'), `inferred tilted pull: ${defaults.pull}`);

  // Apply 10 deg draft on the two adjacent tilted walls.
  const inwardDoc = draftCmd.build!(ctx, { ...defaults, deg: 10 });
  const draftIndex = inwardDoc.nodes.length - 1;
  const draftNode = inwardDoc.nodes[draftIndex];
  assert.ok(draftNode.kind === 'draft' && Array.isArray(draftNode.pull));

  const k10 = Math.tan(10 * Math.PI / 180);
  const expected10 = 40 * 30 * 20 - (40 + 30) * k10 * (20 ** 2 / 2) + k10 * k10 * (20 ** 3 / 3);
  assert.ok(Math.abs(volumeOf(inwardDoc) - expected10) < 1e-6);

  // History edit via editSavedDraftCommand: change angle from +10 to -8 deg while keeping tilted vector pull!
  const editCmd = editSavedDraftCommand(inwardDoc, draftIndex);
  assert.ok(editCmd && editCmd.defaults && editCmd.build);
  const editCtx: Ctx = { doc: inwardDoc, bodies: bodiesOf(inwardDoc), selection: { faces: [], edges: [], bodies: [] } };
  const editDefaults = editCmd.defaults(editCtx);
  assert.equal(editDefaults.deg, 10);
  assert.ok(String(editDefaults.pull).startsWith('vec:'));

  // Refused invalid angle leaves document unchanged.
  assert.throws(() => editCmd.build!(editCtx, { ...editDefaults, deg: 45 }), /below 45/);
  assert.throws(() => editCmd.build!(editCtx, { ...editDefaults, deg: 0 }), /nonzero/);

  // Valid History edit to -8 deg.
  const outwardDoc = editCmd.build!(editCtx, { ...editDefaults, deg: -8 });
  const kNeg8 = Math.tan(-8 * Math.PI / 180);
  const expectedNeg8 = 40 * 30 * 20 - (40 + 30) * kNeg8 * (20 ** 2 / 2) + kNeg8 * kNeg8 * (20 ** 3 / 3);
  assert.ok(Math.abs(volumeOf(outwardDoc) - expectedNeg8) < 1e-6);

  // Undo / Redo simulation (document snapshots stay immutable and re-evaluate identically).
  assert.ok(Math.abs(volumeOf(inwardDoc) - expected10) < 1e-6);
  assert.ok(Math.abs(volumeOf(outwardDoc) - expectedNeg8) < 1e-6);

  // Save + fresh Open round-trip via encodeStudioFile / decodeStudioFile / readStudioDoc.
  const saved = encodeStudioFile(outwardDoc);
  const { text } = await decodeStudioFile(saved);
  const loaded = readStudioDoc(text);
  assert.ok('doc' in loaded, 'doc' in loaded ? '' : loaded.error);
  assert.deepEqual(loaded.doc.nodes, outwardDoc.nodes);
  assert.ok(Math.abs(volumeOf(loaded.doc) - expectedNeg8) < 1e-6);
});

test('public StudioPart.draft supports arbitrary vector pull and refuses invalid vectors cleanly', () => {
  const tiltedPlane = { origin: [0, 0, 5] as [number, number, number], normal: [0, -0.6, 0.8] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const seedDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20], plane: tiltedPlane }),
    { kind: 'extrude', sketch: 0, height: 15 },
  );
  const p = part('tilted', seedDoc);
  const drafted = p.draft(
    b => b.faces().where(f => f.name === 'n1.side0' || f.name === 'n1.side1'),
    { angle: 9, pull: tiltedPlane.normal },
  );
  const k = Math.tan(9 * Math.PI / 180);
  const expected = 30 * 20 * 15 - (30 + 20) * k * (15 ** 2 / 2) + k * k * (15 ** 3 / 3);
  assert.ok(Math.abs(volumeOf(drafted.doc) - expected) < 1e-6);

  // Verify encodeDraftPullVector round-trips through History edit.
  const idx = drafted.doc.nodes.length - 1;
  const editCmd = editSavedDraftCommand(drafted.doc, idx);
  assert.ok(editCmd?.defaults);
  assert.equal(editCmd.defaults({ doc: drafted.doc, bodies: [], selection: { faces: [], edges: [], bodies: [] } }).pull, encodeDraftPullVector(tiltedPlane.normal));

  // Invalid vector pull throws VALUE and preserves p.doc.
  const before = structuredClone(p.doc);
  assert.throws(() => p.draft(b => b.faces().where(f => f.name === 'n1.side0'), { angle: 9, pull: [0, 0, 0] }), /pull/);
  assert.deepEqual(p.doc, before);
});

test('holed tilted drafted extrusion and 4-segment D-profile survive Save + fresh Open in StudioDoc', async () => {
  const tiltedPlane = { origin: [3, -2, 8] as [number, number, number], normal: [1, -2, 2] as [number, number, number], xAxis: [2, 1, 0] as [number, number, number] };
  const dDoc = withNode(
    withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [-8, -4] },
        { kind: 'line', start: [8, -4] },
        { kind: 'arc', start: [8, 6], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [-8, 6] },
      ],
      holes: [[{ kind: 'arc', start: [2.5, 2], center: [0, 2], direction: 'ccw' }]],
      plane: tiltedPlane,
    }),
    { kind: 'extrude', sketch: 0, height: 10, draft: 6 },
  );
  const v1 = volumeOf(dDoc);
  assert.ok(v1 > 0);
  const { text } = await decodeStudioFile(encodeStudioFile(dDoc));
  const loaded = readStudioDoc(text);
  assert.ok('doc' in loaded, 'doc' in loaded ? '' : loaded.error);
  assert.ok(Math.abs(volumeOf(loaded.doc) - v1) < 1e-9);
  assert.equal(bodiesOf(loaded.doc)[0].topology?.kind, 'solid');

  // Verify a hole with 2 mm base clearance (< 2 * 10 * tan 6 deg = 2.10 mm) is refused cleanly!
  const collidingDoc = withNode(
    withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [-8, -4] },
        { kind: 'line', start: [8, -4] },
        { kind: 'arc', start: [8, 6], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [-8, 6] },
      ],
      holes: [[{ kind: 'arc', start: [3, 1], center: [0, 1], direction: 'ccw' }]],
      plane: tiltedPlane,
    }),
    { kind: 'extrude', sketch: 0, height: 10, draft: 6 },
  );
  const res = evaluateDoc(collidingDoc, 1);
  assert.equal(res.ok, false);
});
