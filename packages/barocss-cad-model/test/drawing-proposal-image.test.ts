import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { outputSchemaOf, validate } from '../src/chat/contract';
import { runTool, type ChatState } from '../src/chat/tools';
import { type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { type Requirement } from '../src/engine/schema/spec';
import { digestOf } from '../src/util/digest';
import { revisionOf } from '../src/util/revision';

const fixture = join(import.meta.dirname, '../../../apps/cad-studio/test/fixtures/b06-counterbore-two-sheets-depth-four.bcad');
const seed = (): StudioDoc => JSON.parse(readFileSync(fixture, 'utf8'));
const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function read(state: ChatState, args: Record<string, unknown>) {
  const before = digestOf(state.doc);
  const result = await runTool(state, 'drawing', { action: 'dimensions', ...args }, evaluate);
  assert.equal(result.state.doc, state.doc);
  assert.equal(result.changed, false);
  assert.equal(digestOf(state.doc), before);
  return { ...result, data: JSON.parse(result.content) };
}

async function stage(doc: StudioDoc, depth: number) {
  const result = await runTool({ doc, bodies: [] }, 'proposals', {
    action: 'propose', title: `Counterbore depth ${depth} mm`, ops: [{ tool: 'features', args: {
      action: 'edit', index: 3, expectedRevision: revisionOf(doc), values: { depth },
    } }],
  }, evaluate);
  assert.equal(result.isError, false, result.content);
  const listing = await runTool(result.state, 'proposals', { action: 'list' }, evaluate);
  const [proposal] = JSON.parse(listing.content).proposals;
  const current = await read(result.state, { sheet: 2 });
  assert.equal(current.isError, false, current.content);
  return { state: result.state, review: { proposal: proposal.id, expectedProposalRevision: proposal.proposalRevision,
    expectedRevision: current.data.revision } };
}

test('the drawing proposal pins both exact SVGs to the selected sheet and its callout', async () => {
  const base = await stage(seed(), 2);
  const plain = await read(base.state, { sheet: 2, review: base.review });
  assert.equal(plain.isError, false, plain.content);
  assert.equal(plain.data.candidate.image, undefined);
  const options = { sheet: 2, include_svg: true, review: base.review };
  const result = await read(base.state, options);
  assert.equal(result.isError, false, result.content);
  const data = result.data;
  assert.deepEqual(validate(outputSchemaOf('get_drawing_dimensions')!, data), []);
  for (const [sheet, depth] of [[data, 4], [data.candidate, 2]] as const) {
    assert.equal(sheet.image.mediaType, 'image/svg+xml');
    assert.equal(sheet.image.sha256, createHash('sha256').update(sheet.image.text, 'utf8').digest('hex'));
    assert.match(sheet.image.text, /data-view="top" data-dim="d4"/);
    assert.match(sheet.image.text, new RegExp(`× ${depth} DEEP`));
    assert.deepEqual(sheet.callouts, [{ id: 'd4', view: 'top', kind: 'diameter', lines: [`Ø4 THRU  CBORE Ø8 × ${depth} DEEP`] }]);
  }
  assert.notEqual(data.image.sha256, data.candidate.image.sha256);
  const expectedReviewRevision = data.candidate.reviewRevision;
  assert.match(expectedReviewRevision, /^[a-f0-9]{64}$/);
  const repeated = await read(base.state, { ...options, review: { ...base.review, expectedReviewRevision } });
  assert.deepEqual(repeated.data, data);
  const different = await stage(seed(), 3);
  assert.equal(different.review.proposal, base.review.proposal);
  const refused = await read(different.state, { ...options, review: { ...different.review, expectedReviewRevision } });
  assert.equal(refused.data.code, 'DRAWING_REVIEW_IMAGE_STALE');
  assert.equal(refused.data.image, undefined);
  assert.equal(refused.data.candidate, undefined);
});

test('a failed or unknown candidate requirement and a missing dimension withhold the SVG', async () => {
  for (const body of [undefined, 'body-missing']) {
    const requirement: Requirement = { id: 'volume', source: 'Part specification', basis: 'stated', said: 'verified', hard: true,
      check: { query: { fn: 'volume', ...(body ? { body } : {}) }, op: '>=', value: 1e6, unit: 'mm³' } };
    const { state, review } = await stage({ ...seed(), requirements: [requirement] }, 2);
    const refused = await read(state, { sheet: 2, include_svg: true, review });
    assert.equal(refused.data.code, 'DRAWING_REVIEW_REQUIREMENT');
    assert.equal(refused.data.image, undefined);
    assert.equal(refused.data.candidate, undefined);
  }
  const doc = seed();
  const callout = doc.drawing!.dimensions.find(dimension => dimension.kind === 'diameter' && dimension.id === 'd4');
  assert.ok(callout?.kind === 'diameter');
  callout.edge = 'unknown-edge';
  callout.near = [1e6, 1e6, 1e6];
  const refused = await read({ doc, bodies: [] }, { sheet: 2, include_svg: true });
  assert.equal(refused.isError, true);
  assert.match(refused.data.error, /Resolve dimension d4/);
  assert.equal(refused.data.image, undefined);
});
