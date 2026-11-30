import assert from 'node:assert/strict';
import test from 'node:test';
import { outputSchemaOf, validate } from '../src/chat/contract';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import type { Proposal } from '../src/engine/schema/proposals';
import type { Requirement } from '../src/engine/schema/spec';
import { digestOf, requirementEvidenceRevision, sha256Hex } from '../src/util/digest';
import { revisionOf } from '../src/util/revision';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);
const call = (state: ChatState, tool: string, input: Record<string, unknown>) => dispatchTool(state, tool, input, evaluate);
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} vs ${expected}`);

function pending(height = 10, check: Requirement['check'] = { query: { fn: 'bbox', axis: 'z' }, op: '<=', value: 10, unit: 'mm' }): ChatState {
  const sketch = withNode({ ...emptyDoc(), parameters: { H: 11 } }, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] });
  const plate = withNode(sketch, { kind: 'extrude', sketch: 0, height: { parameter: 'H' } });
  const requirement: Requirement = { id: 'limit', source: 'Plate drawing', basis: 'stated', said: 'verified', hard: true, check };
  const doc: StudioDoc = { ...emptyDoc(), instances: [
    { id: 'p1', name: 'Plate', doc: { ...plate, requirements: [requirement] }, position: [4, 5, 6], rotation: [0, 0, 0] },
    { id: 'p2', name: 'Plate', doc: plate, position: [44, 5, 6], rotation: [0, 0, 0] },
  ] };
  const proposal: Proposal = { id: 'P1', title: 'Set plate height', summary: 'Edit p1', at: '2026-11-30T00:00:00Z', status: 'open',
    by: { agent: 'chat' }, base: revisionOf(doc), base_evidence_revision: requirementEvidenceRevision(doc),
    ops: [{ tool: 'set_parameters', args: { part: 'p1', set: { H: height } } }],
    risk: { level: 'low', features_touched: 0, references_broken: 0, hard_requirements_changed: [], approval: ['assembly'] } };
  return { doc: { ...doc, proposals: [proposal] }, bodies: [] };
}

async function pins(state: ChatState) {
  const listed = await call(state, 'proposals', { action: 'list' });
  assert.equal(listed.isError, false, listed.content);
  const [proposal] = JSON.parse(listed.content).proposals;
  assert.match(proposal.modelReviewRevision, /^[a-f0-9]{64}$/);
  return { proposal: proposal.id, expectedRevision: revisionOf(state.doc), expectedProposalRevision: proposal.modelReviewRevision };
}

test('a placed height review pins both world-space occurrences and measures their visible native faces', async () => {
  const state = pending(), before = digestOf(state.doc), options = await pins(state);
  const request = { ...options, action: 'render' };
  const rendered = await call(state, 'query', request);
  assert.equal(rendered.isError, false, rendered.content);
  assert.equal(rendered.state, state);
  assert.equal(rendered.changed, false);
  const data = JSON.parse(rendered.content);
  const { candidate, imageSha256, legend, placedHeightEdit } = data;
  const schema = outputSchemaOf('render_views')!;
  assert.deepEqual(validate(schema, data), []);
  assert.deepEqual(validate(schema, { ...data, candidate: { ...candidate, reviewRevision: null } }),
    ['$.candidate: matches none of the allowed forms']);
  assert.equal(sha256Hex(Buffer.from(rendered.images![0].data, 'base64')), imageSha256);
  assert.deepEqual(placedHeightEdit.occurrences.map((entry: { occurrence: string; before: { heightMm: number }; after: { heightMm: number } }) =>
    [entry.occurrence, entry.before.heightMm, entry.after.heightMm]),
    [['p1', 11, 10], ['p2', 11, 11]]);
  near(placedHeightEdit.volumeChangeMm3, -200);
  assert.deepEqual(placedHeightEdit.occurrences[0].after.boundsMm, { min: [4, 5, 6], max: [24, 15, 16] });
  const control = placedHeightEdit.occurrences[1];
  assert.deepEqual(control.before, control.after);
  assert.deepEqual(control.after.boundsMm, { min: [44, 5, 6], max: [64, 15, 17] });
  const faces = ['p1/n1.top', 'p2/n1.top'];
  assert.ok(faces.every(face => Object.values(legend).includes(face)));
  const inspect = { ...options, action: 'inspect', expectedReviewRevision: candidate.reviewRevision, faces };
  const measured = await call(state, 'query', inspect);
  assert.equal(measured.isError, false, measured.content);
  assert.deepEqual(validate(outputSchemaOf('inspect')!, JSON.parse(measured.content)), []);
  assert.deepEqual(JSON.parse(measured.content).candidate, candidate);
  const native = JSON.parse(measured.content).faces;
  assert.deepEqual(native.map((face: { name: string; body: string; geometry: { point: number[] } }) =>
    [face.name, face.body, face.geometry.point[2]]),
    [['p1/n1.top', 'p1/b1', 16], ['p2/n1.top', 'p2/b1', 17]]);
  assert.equal(JSON.parse((await call(state, 'query', { ...inspect, faces: ['n1.top'] })).content).code, 'NATIVE_FACE_NAME');
  const different = pending(9), differentPin = await pins(different);
  assert.equal(JSON.parse((await call(different, 'query', inspect)).content).code, 'MODEL_REVIEW_PROPOSAL_STALE');
  assert.equal(JSON.parse((await call(different, 'query', { ...inspect, ...differentPin })).content).code, 'MODEL_REVIEW_IMAGE_STALE');
  assert.equal(digestOf(state.doc), before);
});

test('a failed or unknown required measurement cannot yield a placed candidate image', async () => {
  const cases = [pending(10.5), pending(10, { query: { fn: 'bbox', axis: 'z', body: 'missing' }, op: '<=', value: 10, unit: 'mm' })];
  for (const state of cases) {
    const before = digestOf(state.doc);
    const result = await call(state, 'query', { ...await pins(state), action: 'render' });
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content).code, 'MODEL_REVIEW_REPLAY_FAILED');
    assert.match(JSON.parse(result.content).error, /Required check limit did not pass on p1/);
    assert.equal(result.images, undefined);
    assert.equal(result.state, state);
    assert.equal(digestOf(state.doc), before);
  }
});
