import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { evaluatePart } from '../src/engine/evaluate';
import { rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { runTool, dispatchTool, type ChatState } from '../src/chat/tools';
import { outputSchemaOf, validate } from '../src/chat/contract';
import { v2Result } from '../src/chat/groups';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);
const parse = (content: string) => JSON.parse(content) as Record<string, any>;
const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];

async function stateOf(doc: StudioDoc): Promise<ChatState> {
  const r = await evaluate(doc);
  assert.ok(r.ok, 'fixture document should evaluate');
  return { doc, turnBase: doc, bodies: r.bodies };
}

function assertValidPng(base64Data: string, expectedSha256: string) {
  const buf = Buffer.from(base64Data, 'base64');
  assert.deepEqual([...buf.subarray(0, 8)], PNG_MAGIC, 'PNG signature');
  assert.deepEqual([buf.readUInt32BE(16), buf.readUInt32BE(20)], [1000, 1000], '1000x1000 4-view sheet');
  assert.equal(createHash('sha256').update(buf).digest('hex'), expectedSha256, 'imageSha256 matches PNG bytes');
  return buf;
}

test('query.render supports Set-of-Mark labels modes: faces, edges, both, and none', async () => {
  const s = await stateOf(rectanglePart(40, 20, 10));

  const facesOnly = await runTool(s, 'query', { action: 'render', labels: 'faces' }, evaluate);
  assert.ok(!facesOnly.isError, facesOnly.content);
  const facesOut = parse(v2Result(facesOnly.content, 'render_views'));
  assertValidPng(facesOnly.images![0].data, facesOut.imageSha256);
  assert.equal(facesOut.labelMode, 'faces');
  assert.ok(Object.keys(facesOut.legend).length > 0, 'faces mode labels faces');
  assert.equal(facesOut.edgeLegend, undefined);
  assert.deepEqual(validate(outputSchemaOf('render_views')!, facesOut), []);

  const edgesOnly = await runTool(s, 'query', { action: 'render', labels: 'edges' }, evaluate);
  assert.ok(!edgesOnly.isError, edgesOnly.content);
  const edgesOut = parse(v2Result(edgesOnly.content, 'render_views'));
  assertValidPng(edgesOnly.images![0].data, edgesOut.imageSha256);
  assert.equal(edgesOut.labelMode, 'edges');
  assert.deepEqual(edgesOut.legend, {});
  assert.ok(Object.keys(edgesOut.edgeLegend).length > 0, 'edges mode produces edgeLegend');
  assert.ok(Object.keys(edgesOut.edgeLegend).every(k => /^E\d+$/.test(k)), 'edge badges are E1, E2, ...');
  assert.ok(Array.isArray(edgesOut.views.iso.visible_edges) && edgesOut.views.iso.visible_edges.length > 0);
  assert.deepEqual(validate(outputSchemaOf('render_views')!, edgesOut), []);

  const both = await runTool(s, 'query', { action: 'render', labels: 'both' }, evaluate);
  assert.ok(!both.isError, both.content);
  const bothOut = parse(v2Result(both.content, 'render_views'));
  assertValidPng(both.images![0].data, bothOut.imageSha256);
  assert.equal(bothOut.labelMode, 'both');
  assert.ok(Object.keys(bothOut.legend).length > 0);
  assert.ok(Object.keys(bothOut.edgeLegend).length > 0);
  assert.notEqual(bothOut.imageSha256, facesOut.imageSha256);
  assert.deepEqual(validate(outputSchemaOf('render_views')!, bothOut), []);

  const none = await runTool(s, 'query', { action: 'render', labels: 'none' }, evaluate);
  assert.ok(!none.isError, none.content);
  const noneOut = parse(v2Result(none.content, 'render_views'));
  assertValidPng(none.images![0].data, noneOut.imageSha256);
  assert.equal(noneOut.labelMode, 'none');
  assert.deepEqual(noneOut.legend, {});
  assert.equal(noneOut.edgeLegend, undefined);
  assert.notEqual(noneOut.imageSha256, facesOut.imageSha256);
  assert.deepEqual(validate(outputSchemaOf('render_views')!, noneOut), []);

  const badLabels = await runTool(s, 'query', { action: 'render', labels: 'vertices' }, evaluate);
  assert.equal(badLabels.isError, true);
  assert.equal(parse(badLabels.content).code, 'RENDER_INPUT');
  assert.equal(badLabels.images, undefined);
});

test('query.render supports exploded multi-body views and validates explode range (0 < explode <= 3)', async () => {
  const twoBodies = withNode(
    withNode(rectanglePart(20, 15, 8), { kind: 'sketch', profile: 'circle', center: [35, 8], radius: 6 }),
    { kind: 'extrude', sketch: 2, height: 12 },
  );
  const s = await stateOf(twoBodies);
  assert.equal(s.bodies.length, 2);

  const normal = await runTool(s, 'query', { action: 'render' }, evaluate);
  assert.ok(!normal.isError, normal.content);
  const normalOut = parse(normal.content);

  const exploded = await runTool(s, 'query', { action: 'render', explode: 0.75 }, evaluate);
  assert.ok(!exploded.isError, exploded.content);
  const explodedOut = parse(v2Result(exploded.content, 'render_views'));
  assertValidPng(exploded.images![0].data, explodedOut.imageSha256);
  assert.deepEqual(explodedOut.exploded, { factor: 0.75, movedBodies: 2 });
  assert.notEqual(explodedOut.imageSha256, normalOut.imageSha256, 'exploded render differs from assembled render');
  assert.deepEqual(validate(outputSchemaOf('render_views')!, explodedOut), []);

  for (const invalid of [0, -0.5, 3.01, Number.NaN, Number.POSITIVE_INFINITY, '0.5']) {
    const refused = await runTool(s, 'query', { action: 'render', explode: invalid }, evaluate);
    assert.equal(refused.isError, true, `explode=${String(invalid)} should fail`);
    assert.equal(parse(refused.content).code, 'RENDER_INPUT');
    assert.equal(refused.images, undefined);
  }
});

test('query.render diff: true computes deterministic Before/After visual diff against turnBase and open proposals', async () => {
  const baseState = await stateOf(rectanglePart(40, 20, 8));

  // 1. No baseline difference yet -> clean refusal.
  const noDiff = await runTool(baseState, 'query', { action: 'render', diff: true }, evaluate);
  assert.equal(noDiff.isError, true);
  assert.equal(parse(noDiff.content).code, 'RENDER_DIFF_NO_BASELINE');
  assert.equal(noDiff.images, undefined);

  // 2. In-turn edit (resize box height 8 -> 16 mm) -> diff against turnBase shows non-zero change.
  const edited = await runTool(baseState, 'features', { action: 'edit', index: 1, values: { h: 16 } }, evaluate);
  assert.ok(!edited.isError && edited.changed, edited.content);
  assert.equal(edited.state.turnBase, baseState.doc);

  const inTurnDiff = await runTool(edited.state, 'query', { action: 'render', diff: true }, evaluate);
  assert.ok(!inTurnDiff.isError, inTurnDiff.content);
  assert.equal(inTurnDiff.changed, false);
  const inTurnOut = parse(v2Result(inTurnDiff.content, 'render_views'));
  assertValidPng(inTurnDiff.images![0].data, inTurnOut.imageSha256);
  assert.equal(inTurnOut.diff.baseline, 'turnBase');
  assert.equal(inTurnOut.diff.changed, true);
  assert.ok(inTurnOut.diff.totalChangedPixels > 0, 'in-turn diff must report changed pixels');
  assert.ok(inTurnOut.diff.changedPixelRatio > 0 && inTurnOut.diff.changedPixelRatio <= 1);
  assert.deepEqual(Object.keys(inTurnOut.diff.views).sort(), ['front', 'iso', 'right', 'top']);
  assert.deepEqual(validate(outputSchemaOf('render_views')!, inTurnOut), []);

  // Deterministic: running the exact same diff again yields the identical imageSha256.
  const inTurnDiff2 = await runTool(edited.state, 'query', { action: 'render', diff: true }, evaluate);
  assert.equal(parse(inTurnDiff2.content).imageSha256, inTurnOut.imageSha256);

  // 3. Proposal diff: create a proposal adding a cylinder, diff it without changing the base part.
  const proposed = await dispatchTool(baseState, 'proposals', {
    action: 'propose',
    title: 'Add mounting boss',
    ops: [{ tool: 'features', args: { action: 'command', command: 'cylinder', values: { r: 6, h: 14, x: 20, y: 10, z: 8 } } }],
  }, evaluate);
  assert.ok(!proposed.isError && proposed.changed, proposed.content);
  const proposalId = parse(proposed.content).proposal as string;
  assert.match(proposalId, /^P\d+$/);

  const propDiff = await runTool(proposed.state, 'query', { action: 'render', diff: true, proposal: proposalId }, evaluate);
  assert.ok(!propDiff.isError, propDiff.content);
  assert.equal(propDiff.changed, false);
  assert.equal(propDiff.state.doc, proposed.state.doc, 'proposal diff does not mutate doc');
  const propOut = parse(v2Result(propDiff.content, 'render_views'));
  assertValidPng(propDiff.images![0].data, propOut.imageSha256);
  assert.equal(propOut.proposal, proposalId);
  assert.equal(propOut.diff.baseline, 'proposal');
  assert.equal(propOut.diff.changed, true);
  assert.ok(propOut.diff.totalChangedPixels > 0, 'proposal diff must detect added boss geometry');
  assert.ok(propOut.diff.addedPixels > 0 || propOut.diff.modifiedDepthPixels > 0);
  assert.deepEqual(validate(outputSchemaOf('render_views')!, propOut), []);

  // 4. Invalid diff combinations fail cleanly without images.
  const withSection = await runTool(edited.state, 'query', { action: 'render', diff: true, section: { axis: 'z', at: 4 } }, evaluate);
  assert.equal(withSection.isError, true);
  assert.equal(parse(withSection.content).code, 'RENDER_DIFF_INPUT');
  assert.equal(withSection.images, undefined);

  const unknownProp = await runTool(proposed.state, 'query', { action: 'render', diff: true, proposal: 'P999' }, evaluate);
  assert.equal(unknownProp.isError, true);
  assert.equal(parse(unknownProp.content).code, 'RENDER_DIFF_PROPOSAL');
  assert.equal(unknownProp.images, undefined);
});
