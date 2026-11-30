import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCurve } from '@barocss/cad';
import { rectangularSweepCavityWidthField } from '../src/app/rectangularSweepCavityEdit';
import { racetrackCavityWidthProposal, reviewedRacetrackCavityWidthEvidence } from '../src/chat/racetrackCavityWidthProposalReview';
import { emptyDoc, withNode, type DocPlane, type StudioDoc } from '../src/engine/doc';
import type { Proposal } from '../src/engine/schema/proposals';
import type { Vec3 } from '../src/engine/vec3';
import { digestOf } from '../src/util/digest';
import { revisionOf } from '../src/util/revision';

const quarter = Math.SQRT1_2;
const rail: Vec3[] = [[-18, -10, 0], [0, -10, 0], [18, -10, 0], [28, -10, 0], [28, 0, 0], [28, 10, 0],
  [18, 10, 0], [0, 10, 0], [-18, 10, 0], [-28, 10, 0], [-28, 0, 0], [-28, -10, 0], [-18, -10, 0]];
const near = (actual: number, expected: number, eps = 1e-7) => assert.ok(Math.abs(actual - expected) <= eps, `${actual} differs from ${expected}`);

function fixture(plane?: DocPlane, place: (point: Vec3) => Vec3 = point => point) {
  const base = withNode(withNode(emptyDoc(), {
    kind: 'sketch', profile: 'rectangle', min: [2, 6], max: [6, 8], ...(plane ? { plane } : {}),
    holes: [[{ kind: 'line', start: [3, 6.5] }, { kind: 'line', start: [3, 7.5] },
      { kind: 'line', start: [5, 7.5] }, { kind: 'line', start: [5, 6.5] }]],
  }), {
    kind: 'sweep-curve', sketch: 0, name: 'Racetrack', mode: 'exact',
    path: { degree: 2, controlPoints: rail.map(place), knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 6],
      weights: [1, 1, 1, quarter, 1, quarter, 1, 1, 1, quarter, 1, quarter, 1] },
  });
  const proposal: Proposal = {
    id: 'P1', title: 'Widen the cavity', status: 'open', by: { agent: 'chat' }, at: '2026-11-30T00:00:00Z', base: 'test',
    ops: [{ tool: 'edit_feature', args: { index: 1, expectedRevision: revisionOf(base), values: { cavityWidth: 3 } } }],
    risk: { level: 'low', features_touched: 1, references_broken: 0, hard_requirements_changed: [], approval: ['Sweep cavity width'] },
    summary: 'Widen the cavity',
  };
  const field = rectangularSweepCavityWidthField(base.nodes, 1);
  assert.ok(field?.kind === 'number');
  return { base, candidate: { ...base, nodes: field.set(base.nodes, 3) }, proposal };
}

test('native cavity width follows the authored sketch X axis in either signed roll', () => {
  for (const xAxis of [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as Vec3[]) {
    const { base, candidate, proposal } = fixture({ origin: [1, 2, 3], normal: [1, 0, 0], xAxis });
    const modelDigest = digestOf([base, candidate]);
    const edit = racetrackCavityWidthProposal(base, proposal);
    assert.ok(edit);
    assert.equal(edit.revision, digestOf(proposal));
    const review = reviewedRacetrackCavityWidthEvidence(base, candidate, edit);
    assert.ok(review);
    const { before, after, exteriorBoundsMM, exteriorSha256, inspectFaces, cavityFaces, railLengthMM } = review.racetrackCavityWidthEdit;
    assert.deepEqual([before.cavityWidthMM, after.cavityWidthMM, before.cavityDepthMM, after.cavityDepthMM], [2, 3, 1, 1]);
    assert.deepEqual([before.widthWallMM, after.widthWallMM, before.depthWallMM, after.depthWallMM], [1, .5, .5, .5]);
    const radialHalf = xAxis[1] === 0 ? 1 : 2, axialHalf = 3 - radialHalf;
    assert.deepEqual(exteriorBoundsMM, {
      min: [-28 - radialHalf, -10 - radialHalf, -axialHalf], max: [28 + radialHalf, 10 + radialHalf, axialHalf],
    });
    assert.match(exteriorSha256, /^[a-f0-9]{64}$/);
    assert.equal(cavityFaces.length, 16);
    assert.equal(inspectFaces.length, 8);
    assert.ok(inspectFaces.every(face => cavityFaces.includes(face)));
    near(railLengthMM, 72 + 20 * Math.PI);
    for (const [state, width] of [[before, 2], [after, 3]] as const) {
      near(state.materialVolumeMM3, (8 - width) * railLengthMM);
      near(state.signedShellVolumeMM3.exterior, 8 * railLengthMM);
      near(state.signedShellVolumeMM3.cavity, -width * railLengthMM);
    }
    assert.equal(digestOf([base, candidate]), modelDigest);
  }
});

test('analytic oblique bounds enclose native longitudinal edge samples and agree at their extrema', () => {
  const place = ([x, y]: Vec3): Vec3 => [13 + .6 * x - .48 * y, -7 + .8 * x + .36 * y, 4 + .8 * y];
  const { base, candidate, proposal } = fixture({ origin: [1, 2, 3], normal: [.6, .8, 0], xAxis: [-.48, .36, .8] }, place);
  const edit = racetrackCavityWidthProposal(base, proposal);
  assert.ok(edit);
  const review = reviewedRacetrackCavityWidthEvidence(base, candidate, edit);
  assert.ok(review);
  const { min, max } = review.racetrackCavityWidthEdit.exteriorBoundsMM;
  const edges = review.brep.edges.filter(edge => !edge.id.includes('_hole0') && edge.id.includes('_seam'));
  assert.equal(edges.length, 16);
  const actual = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const edge of edges) for (let i = 0; i <= 512; i++) {
    evaluateCurve(edge.curve, i / 512).forEach((value, axis) => {
      actual.min[axis] = Math.min(actual.min[axis], value);
      actual.max[axis] = Math.max(actual.max[axis], value);
    });
  }
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(min[axis] <= actual.min[axis] + 1e-7);
    assert.ok(max[axis] >= actual.max[axis] - 1e-7);
    near(min[axis], actual.min[axis], .0002);
    near(max[axis], actual.max[axis], .0002);
  }
});

test('cavity evidence refuses a different replay, unrelated input changes and a misbound frame', () => {
  const { base, candidate, proposal } = fixture();
  const edit = racetrackCavityWidthProposal(base, proposal);
  assert.ok(edit);
  const changedOutputs: StudioDoc = { ...candidate, outputs: {} };
  const changedLook: StudioDoc = { ...candidate, bodies: { b1: { name: 'Changed' } } };
  for (const changed of [base, changedOutputs, changedLook, { ...candidate, parameters: { spare: 1 } }])
    assert.equal(reviewedRacetrackCavityWidthEvidence(base, changed, edit), undefined);
  const frame = { ...edit.frame, bendRadius: edit.frame.bendRadius + 1 };
  assert.equal(reviewedRacetrackCavityWidthEvidence(base, candidate, { ...edit, frame }), undefined);
  assert.equal(racetrackCavityWidthProposal(base, { ...proposal, status: 'accepted' }), undefined);
  assert.equal(racetrackCavityWidthProposal(base, { ...proposal, ops: [...proposal.ops, ...proposal.ops] }), undefined);
});
