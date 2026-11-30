import assert from 'node:assert/strict';
import test from 'node:test';
import { racetrackBoreProposal, reviewedRacetrackBoreEvidence } from '../src/chat/racetrackBoreProposalReview';
import { emptyDoc, withNode } from '../src/engine/doc';
import type { Proposal } from '../src/engine/schema/proposals';
import type { Vec3 } from '../src/engine/vec3';
import { digestOf } from '../src/util/digest';

function fixture(place: (point: Vec3) => Vec3 = point => point) {
  const parameters = { BoreRadius: 1, Spare: 5 };
  const sketch = withNode({ ...emptyDoc(), parameters }, {
    kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2,
    holes: [[{ kind: 'arc', start: [{ parameter: 'BoreRadius' }, 0], center: [0, 0], direction: 'cw' }]],
  });
  const points: Vec3[] = [[-18, -10, 0], [0, -10, 0], [18, -10, 0], [28, -10, 0], [28, 0, 0], [28, 10, 0],
    [18, 10, 0], [0, 10, 0], [-18, 10, 0], [-28, 10, 0], [-28, 0, 0], [-28, -10, 0], [-18, -10, 0]];
  const base = withNode(sketch, { kind: 'sweep-curve', sketch: 0, name: 'Racetrack', mode: 'exact', path: {
    degree: 2, knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 6], controlPoints: points.map(place),
    weights: [1, 1, 1, Math.SQRT1_2, 1, Math.SQRT1_2, 1, 1, 1, Math.SQRT1_2, 1, Math.SQRT1_2, 1],
  } });
  const candidate = { ...base, parameters: { ...parameters, BoreRadius: 1.5 } };
  const proposal: Proposal = {
    id: 'P1', title: 'Raise the bore radius to 1.5 mm', status: 'open', by: { agent: 'chat' }, at: '2026-11-29T00:00:00Z', base: 'test',
    ops: [{ tool: 'set_parameters', args: { set: { BoreRadius: 1.5 } } }],
    risk: { level: 'medium', features_touched: 0, references_broken: 0, hard_requirements_changed: [], approval: [] }, summary: 'Set the bore radius',
  };
  return { base, candidate, proposal };
}

test('verifies the four racetrack meridians and both shells in the pending edit', () => {
  for (const place of [undefined, ([x, y, z]: Vec3): Vec3 => [300 + z, 20 + x, 50 + y]]) {
    const { base, candidate, proposal } = fixture(place), unchanged = digestOf([base, candidate]);
    const edit = racetrackBoreProposal(base, proposal);
    assert.ok(edit);
    assert.equal(edit.revision, digestOf(proposal));
    const review = reviewedRacetrackBoreEvidence(base, candidate, edit);
    assert.ok(review);
    const { body, feature, parameter, before, after, railLengthMM, exteriorSha256, cavityFaces, inspectFaces } = review.racetrackBoreEdit;
    assert.deepEqual([body, feature, parameter], ['b1', 'n1', { name: 'BoreRadius', before: 1, after: 1.5 }]);
    assert.deepEqual([before.boreRadiusMM, after.boreRadiusMM, before.wallThicknessMM, after.wallThicknessMM], [1, 1.5, 1, .5]);
    assert.match(exteriorSha256, /^[0-9a-f]{64}$/);
    assert.equal(new Set(cavityFaces).size, 8);
    assert.deepEqual(inspectFaces, [1, 3].flatMap(span => [1, 2].map(half => `n1.hole0.span${span}.side0#${half}`)));
    assert.equal(railLengthMM, 72 + 20 * Math.PI);
    for (const [actual, area] of [[before.cavityVolumeMM3, 1], [after.cavityVolumeMM3, 2.25],
      [before.materialVolumeMM3, 3], [after.materialVolumeMM3, 1.75]]) {
      assert.ok(Math.abs(actual - area * Math.PI * railLengthMM) < 1e-7);
    }
    assert.equal(digestOf([base, candidate]), unchanged);
  }
});

test('refuses unrelated and wall-contact edits, changed sources and a false native radius', () => {
  const { base, candidate, proposal } = fixture();
  for (const set of [{ Spare: 6 }, { BoreRadius: 1 }, { BoreRadius: 2 }, { BoreRadius: 1.5, Spare: 6 }]) {
    assert.equal(racetrackBoreProposal(base, { ...proposal, ops: [{ tool: 'set_parameters', args: { set } }] }), undefined);
  }
  const edit = racetrackBoreProposal(base, proposal);
  assert.ok(edit);
  const [sketch, sweep] = candidate.nodes;
  assert.ok(sweep.kind === 'sweep-curve');
  assert.equal(reviewedRacetrackBoreEvidence(base, { ...candidate, nodes: [sketch, { ...sweep, name: 'Changed' }] }, edit), undefined);
  assert.equal(reviewedRacetrackBoreEvidence(base, { ...candidate, parameters: { ...candidate.parameters, Spare: 6 } }, edit), undefined);
  assert.equal(reviewedRacetrackBoreEvidence(base, candidate, { ...edit, after: 1.4 }), undefined);
});
