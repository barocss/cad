import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, massPropertiesOf } from '@barocss/cad';
import type { Ctx } from '../src/app/commands';
import { editSavedDraftCommand, followDraftCornerFillet } from '../src/app/draftEdit';
import { dispatchTool, previewProposal } from '../src/chat/tools';
import { revisionOf } from '../src/util/revision';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { partSnapshot } from '../src/engine/part';
import { toSig } from '../src/engine/references';
import { signaturesOf } from '../src/engine/rematch';

const name = 'n1.side0|n1.side1';
const wrap = 'n1.side0|n1.side5';

function fixture(wallCount: 3 | 4 | 5 | 6 = 3) {
  const polygon = withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon',
    points: [[0, 0], [40, 0], [40, 20], [30, 30], [10, 30], [0, 20]] });
  const stock = withNode(polygon, { kind: 'extrude', sketch: 0, height: 40 });
  const faces = ['n1.side0', 'n1.side1', 'n1.side2'];
  if (wallCount >= 4) faces.push('n1.side5');
  if (wallCount >= 5) faces.push('n1.side4');
  if (wallCount === 6) faces.push('n1.side3');
  const owner = wallCount >= 4 ? wrap : name;
  const drafted = withNode(stock, { kind: 'draft', parent: { node: 1, side: 'solid' },
    faces, angle: 10, neutral: 4 });
  const result = evaluateDoc(drafted, 1);
  assert.ok(result.ok);
  const sig = signaturesOf(result.bodies[0]).edges.get(owner);
  assert.ok(sig);
  return withNode(drafted, { kind: 'fillet', parent: { node: 2, side: 'solid' },
    edges: [owner], radius: 0.5, sigs: { [owner]: toSig(sig) } });
}

function angleEdit(doc: StudioDoc) {
  const draft = doc.nodes[2];
  assert.equal(draft.kind, 'draft');
  return { ...doc, nodes: doc.nodes.map((node, i) => i === 2 ? { ...draft, angle: -12 } : node) };
}

test('Draft History keeps its original common edge and refreshes only the proven Fillet signature', async () => {
  const doc = fixture(), before = structuredClone(doc);
  const result = evaluateDoc(doc, 1);
  assert.ok(result.ok);
  const ctx: Ctx = { doc, bodies: result.bodies, selection: { edges: [], faces: [], bodies: [] } };
  const edit = editSavedDraftCommand(doc, 2);
  assert.ok(edit?.build && edit.defaults);
  const values = edit.defaults(ctx);
  assert.equal(edit.build(ctx, values), doc);
  const raw = angleEdit(doc);
  assert.throws(() => partSnapshot(raw), /REFERENCE_MOVED.*faces another way/);
  const edited = edit.build(ctx, { ...values, deg: -12 });
  assert.deepEqual(edited, followDraftCornerFillet(doc, raw, 2));
  assert.deepEqual(edited.nodes.slice(0, 3), raw.nodes.slice(0, 3));
  assert.deepEqual({ ...edited.nodes[3], sigs: undefined }, { ...doc.nodes[3], sigs: undefined });
  assert.notDeepEqual(edited.nodes[3].sigs, doc.nodes[3].sigs);
  assert.deepEqual(doc, before);
  const [solid] = partSnapshot(edited).outputs;
  assert.ok(checkBrep(solid.brep, { strict: true }).valid);
  assert.ok(Math.abs(massPropertiesOf(solid).volume - 54727.23748782215) < 1e-6);
  const opened = await readStudioFile(encodeStudioFile(edited));
  assert.ok('doc' in opened);
  assert.deepEqual(partSnapshot(opened.doc).outputs[0].brep, solid.brep);
});

test('Draft corner proof keeps stale, different and unsigned finishing references behind the existing guard', () => {
  const doc = fixture(), finish = doc.nodes[3];
  assert.equal(finish.kind, 'fillet');
  const other = 'n1.side1|n1.side2';
  const variants: (typeof finish)[] = [
    { ...finish, sigs: undefined },
    { ...finish, edges: [other], sigs: { [other]: finish.sigs![name] } },
    { ...finish, sigs: { [name]: { ...finish.sigs![name], p: [1, 2, 3] as [number, number, number] } } },
    { ...finish, rematched: { [name]: other } },
  ];
  for (const replacement of variants) {
    const base = { ...doc, nodes: [...doc.nodes.slice(0, 3), replacement] };
    const edited = angleEdit(base);
    assert.equal(followDraftCornerFillet(base, edited, 2), edited);
  }
  const edited = angleEdit(doc), draft = edited.nodes[2];
  assert.equal(draft.kind, 'draft');
  edited.nodes[2] = { ...draft, neutral: 5 };
  assert.equal(followDraftCornerFillet(doc, edited, 2), edited);
});

test('the local Agent proposes the same Draft corner edit with a current revision and review', async () => {
  const doc = fixture(), result = evaluateDoc(doc, 1);
  assert.ok(result.ok);
  const base = { doc, bodies: result.bodies }, evaluate = async (candidate: StudioDoc) => evaluateDoc(candidate, 2);
  const values = { deg: -12 }, edit = { action: 'edit', index: 2, expectedRevision: revisionOf(doc), values };
  const propose = (args: object) => ({ action: 'propose', title: 'Edit Draft and retain its original Fillet',
    ops: [{ tool: 'features', args }] });
  const direct = await dispatchTool(base, 'features', edit, evaluate);
  assert.ok(direct.isError);
  assert.match(direct.content, /approve it in Studio/);
  const stale = await dispatchTool(base, 'proposals', propose({ ...edit, expectedRevision: '0'.repeat(16) }), evaluate);
  assert.ok(stale.isError);
  assert.match(stale.content, /changed since the requested revision/);
  const unpinned = await dispatchTool(base, 'proposals', propose({ ...edit, expectedRevision: undefined }), evaluate);
  assert.ok(unpinned.isError);
  assert.match(unpinned.content, /current expectedRevision/);
  const collapse = await dispatchTool(base, 'proposals', propose({ ...edit, values: { deg: 40 } }), evaluate);
  assert.ok(collapse.isError);
  const pending = await dispatchTool(base, 'proposals', propose(edit), evaluate);
  assert.equal(pending.isError, false, pending.content);
  assert.deepEqual(pending.state.doc.nodes, doc.nodes);
  const id = pending.state.doc.proposals![0].id;
  const shown = await previewProposal(pending.state, id, evaluate);
  assert.ok('doc' in shown);
  assert.deepEqual(shown.doc.nodes, followDraftCornerFillet(doc, angleEdit(doc), 2).nodes);
});

for (const [wallCount, draftVolume] of [[4, 57801.78995710815], [5, 60017.0762107153], [6, 64024.29568805197]] as const) test(`the ${wallCount}-wall Draft keeps the wraparound Fillet on its original corner`, async () => {
  const doc = fixture(wallCount);
  const raw = angleEdit(doc);
  assert.throws(() => partSnapshot(raw), /REFERENCE_MOVED.*side0[|]n1[.]side5.*faces another way/);
  const next = followDraftCornerFillet(doc, raw, 2);
  assert.notEqual(next, raw);
  const finish = next.nodes[3];
  assert.ok(finish.kind === 'fillet');
  assert.deepEqual(finish.edges, [wrap]);
  assert.equal(finish.radius, 0.5);
  assert.notDeepEqual(finish.sigs, doc.nodes[3].sigs);
  const [solid] = partSnapshot(next).outputs;
  assert.ok(checkBrep(solid.brep, { strict: true }).valid);
  const slope = Math.tan(-12 * Math.PI / 180), axisScale = Math.hypot(slope, slope, 1);
  const turn = Math.acos(slope ** 2 / (1 + slope ** 2));
  const removalVolume = 40 * axisScale * 0.5 ** 2 * (Math.tan(turn / 2) - turn / 2);
  assert.ok(Math.abs(massPropertiesOf(solid).volume - (draftVolume - removalVolume)) < 1e-6);

  const live = evaluateDoc(doc, 1);
  assert.ok(live.ok);
  const evaluate = async (candidate: StudioDoc) => evaluateDoc(candidate, 2);
  const proposal = await dispatchTool({ doc, bodies: live.bodies }, 'proposals', {
    action: 'propose', title: 'Keep the original wraparound Fillet',
    ops: [{ tool: 'features', args: { action: 'edit', index: 2, expectedRevision: revisionOf(doc), values: { deg: -12 } } }],
  }, evaluate);
  assert.equal(proposal.isError, false, proposal.content);
  assert.deepEqual(proposal.state.doc.nodes, doc.nodes);
  const preview = await previewProposal(proposal.state, proposal.state.doc.proposals![0].id, evaluate);
  assert.ok('doc' in preview);
  assert.deepEqual(preview.doc.nodes, next.nodes);
});
