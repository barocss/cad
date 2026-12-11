import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateSurface, surfaceDomain } from '@barocss/cad';
import { racetrackPathProposal, reviewedRacetrackPathEvidence } from '../src/chat/racetrackPathProposalReview';
import { emptyDoc, withNode } from '../src/engine/doc';
import type { Proposal } from '../src/engine/schema/proposals';
import type { Vec3 } from '../src/engine/vec3';
import { digestOf } from '../src/util/digest';
import { revisionOf } from '../src/util/revision';

const q = Math.SQRT1_2;
const offset: Vec3 = [5, -3, 12];
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);

function rail(x: number, place: (point: Vec3) => Vec3 = point => point) {
  const controls: Vec3[] = [[-x, -10, 0], [0, -10, 0], [x, -10, 0], [x + 10, -10, 0], [x + 10, 0, 0],
    [x + 10, 10, 0], [x, 10, 0], [0, 10, 0], [-x, 10, 0], [-x - 10, 10, 0], [-x - 10, 0, 0], [-x - 10, -10, 0], [-x, -10, 0]];
  return { degree: 2, knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 6],
    controlPoints: controls.map(place), weights: [1, 1, 1, q, 1, q, 1, 1, 1, q, 1, q, 1] };
}

function fixture() {
  const old = rail(18);
  const path = rail(15, ([x, y]) => [offset[0] + (2*x - 2*y)/3, offset[1] + (2*x + y)/3, offset[2] + (x + 2*y)/3]);
  const direct = { objects: [{ id: 'replacement', name: 'Oblique rail', source: 'rail', geometry: 'curve' }], sources: { rail:
    `@model rail { version: 0; length-unit: mm; @curve #curve { type: nurbs; degree: 2;
    knots: ${JSON.stringify(path.knots)}; control-points: ${JSON.stringify(path.controlPoints)}; weights: ${JSON.stringify(path.weights)}; } }` } };
  const sketched = withNode({ ...emptyDoc(), direct, parameters: { BoreRadius: 1.5 } }, { kind: 'sketch', profile: 'circle',
    center: [0, 0], radius: 2, holes: [[{ kind: 'arc', center: [0, 0], start: [{ parameter: 'BoreRadius' }, 0], direction: 'cw' }]] });
  const base = withNode(sketched, { kind: 'sweep-curve', sketch: 0, mode: 'exact', name: 'Original rail', path: old });
  const sweep = base.nodes[1];
  assert.ok(sweep.kind === 'sweep-curve');
  const candidate = { ...base, nodes: [base.nodes[0], { ...sweep, name: 'Oblique rail', path }] };
  const proposal: Proposal = {
    id: 'P2', title: 'Replace the copied path', status: 'open', by: { agent: 'chat' }, at: '2026-11-29T00:00:00Z', base: 'test',
    ops: [{ tool: 'edit_feature', args: { index: 1, expectedRevision: revisionOf(base), values: { path: 'replacement', pathRevision: digestOf(path) } } }],
    risk: { level: 'low', features_touched: 1, references_broken: 0, hard_requirements_changed: [], approval: ['copied Sweep path'] },
    summary: 'Replace the copied path',
  };
  return { base, candidate, proposal };
}

test('a pinned oblique rail replacement reports its analytic exterior and retains the native bore', () => {
  const { base, candidate, proposal } = fixture(), original = digestOf([base, candidate]);
  const edit = racetrackPathProposal(base, proposal);
  assert.ok(edit);
  assert.equal(edit.revision, digestOf(proposal));
  const result = reviewedRacetrackPathEvidence(base, candidate, edit);
  assert.ok(result);
  const { before, after, source, inspectFaces } = result.racetrackPathEdit;
  assert.deepEqual(source, { path: 'replacement', pathRevision: edit.pathRevision });
  assert.deepEqual(before.exteriorBoundsMM, { min: [-30, -12, -2], max: [30, 12, 2] });
  const { min, max } = after.exteriorBoundsMM;
  const half = [12 + 10*Math.sqrt(8)/3, 12 + 10*Math.sqrt(5)/3, 7 + 10*Math.sqrt(5)/3];
  half.forEach((extent, axis) => { near(min[axis], offset[axis] - extent); near(max[axis], offset[axis] + extent); });
  assert.notEqual(before.exteriorSha256, after.exteriorSha256);
  assert.deepEqual([before.boreRadiusMM, after.boreRadiusMM, before.wallThicknessMM, after.wallThicknessMM], [1.5, 1.5, .5, .5]);
  near(after.railLengthMM, 60 + 20*Math.PI);
  near(after.signedShellVolumeMM3.exterior, 4*Math.PI*after.railLengthMM);
  near(after.signedShellVolumeMM3.cavity, -2.25*Math.PI*after.railLengthMM);
  near(after.materialVolumeMM3, 1.75*Math.PI*after.railLengthMM);
  assert.equal(inspectFaces.length, 4);
  assert.equal(result.brep.coedges.filter(use => use.pcurve).length, 64);

  const samples = [0, 1, 2].map(() => ({ min: Infinity, max: -Infinity }));
  for (const face of result.brep.faces) {
    if (face.surface.kind !== 'surface') continue;
    const { u, v } = surfaceDomain(face.surface);
    for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
      const point = evaluateSurface(face.surface, u[0] + (u[1]-u[0])*i/20, v[0] + (v[1]-v[0])*j/20);
      point.forEach((coordinate, axis) => {
        samples[axis].min = Math.min(samples[axis].min, coordinate);
        samples[axis].max = Math.max(samples[axis].max, coordinate);
      });
    }
  }
  samples.forEach((sample, axis) => {
    assert.ok(sample.min >= min[axis] - 1e-7 && sample.max <= max[axis] + 1e-7);
    assert.ok(sample.min - min[axis] < .08 && max[axis] - sample.max < .08);
  });
  assert.equal(digestOf([base, candidate]), original);
});

test('a saved path review refuses unrelated edits, a stale curve pin and a changed bore', () => {
  const { base, candidate, proposal } = fixture();
  const edit = racetrackPathProposal(base, proposal);
  assert.ok(edit);
  assert.equal(racetrackPathProposal(base, { ...proposal, status: 'accepted' }), undefined);
  assert.equal(racetrackPathProposal(base, { ...proposal, ops: [...proposal.ops, ...proposal.ops] }), undefined);
  assert.equal(reviewedRacetrackPathEvidence(base, candidate, { ...edit, pathRevision: '0'.repeat(64) }), undefined);
  assert.equal(reviewedRacetrackPathEvidence(base, { ...candidate, parameters: { BoreRadius: 1.4 } }, edit), undefined);
  assert.equal(reviewedRacetrackPathEvidence(base, { ...candidate, nodes: base.nodes }, edit), undefined);
});
