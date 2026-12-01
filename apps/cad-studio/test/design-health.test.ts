import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Problem as RefProblem } from '@barocss/cad-model/engine/references';
import type { Requirement } from '@barocss/cad-model/engine/schema/spec';
import { buildDesignHealthFixPrompt, computeDesignHealth } from '../src/app/designHealth';
import type { InterferenceReport } from '../src/app/checkInterference';

function stubBody(key: string): BodyResult {
  return {
    key,
    family: 'planar',
    mesh: {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      indices: new Uint32Array(0),
      faceOfVertex: new Float32Array(0),
      edgeLines: new Float32Array(0),
      edgeOfSegment: new Float32Array(0),
      faces: [],
      edges: [],
      bounds: { min: [0, 0, 0], max: [10, 10, 10] },
    },
    volume: 1000,
    mass: 2.7,
    area: 600,
  };
}

function sampleRequirement(id: string, source: string, value: number, hard = true): Requirement {
  return {
    id,
    source,
    hard,
    basis: 'stated',
    check: { op: '>=', query: { fn: 'min_wall' }, value, unit: 'mm' },
  };
}

test('computeDesignHealth returns idle state when no checks or issues exist', () => {
  const report = computeDesignHealth({});
  assert.equal(report.status, 'idle');
  assert.equal(report.badgeText, 'Checks');
  assert.equal(report.items.length, 0);
  assert.equal(report.counts.issueTotal, 0);
  assert.equal(report.counts.specTotal, 0);
});

test('computeDesignHealth reports checking status while spec or interference runs', () => {
  const runningSpec = computeDesignHealth({
    requirements: [sampleRequirement('R1', 'Min wall 2mm', 2)],
    specRunning: true,
  });
  assert.equal(runningSpec.status, 'idle');
  assert.equal(runningSpec.badgeText, 'Checking…');

  const runningInterference = computeDesignHealth({ interference: 'busy' });
  assert.equal(runningInterference.status, 'idle');
  assert.equal(runningInterference.badgeText, 'Checking…');
});

test('computeDesignHealth ignores stale spec results', () => {
  const reqs = [sampleRequirement('R1', 'Min wall 2mm', 2)];
  const report = computeDesignHealth({
    requirements: reqs,
    spec: {
      summary: { pass: 0, fail: 1, unknown: 0 },
      outcomes: { R1: { status: 'fail', measured: 1.1 } },
    },
    specStale: true,
  });
  assert.equal(report.status, 'idle');
  assert.equal(report.badgeText, 'Spec 1');
  assert.equal(report.items.length, 0);
  assert.equal(report.counts.specFail, 0);
});

test('computeDesignHealth returns ok when all requirements pass or interference is clean', () => {
  const reqs = [
    sampleRequirement('R1', 'Wall >= 2mm', 2),
    sampleRequirement('R2', 'Base >= 3mm', 3),
    sampleRequirement('R3', 'Rib >= 1.5mm', 1.5),
  ];
  const specOk = computeDesignHealth({
    requirements: reqs,
    spec: {
      summary: { pass: 3, fail: 0, unknown: 0 },
      outcomes: {
        R1: { status: 'pass', measured: 2.5 },
        R2: { status: 'pass', measured: 3.2 },
        R3: { status: 'pass', measured: 2.0 },
      },
    },
  });
  assert.equal(specOk.status, 'ok');
  assert.equal(specOk.badgeText, '✓ Spec 3/3');
  assert.equal(specOk.items.length, 0);
  assert.equal(specOk.counts.specPass, 3);
  assert.equal(specOk.counts.specTotal, 3);

  const clashOk = computeDesignHealth({
    interference: { checked: ['b0', 'b1'], pairs: 1, clashes: [], failures: [] },
  });
  assert.equal(clashOk.status, 'ok');
  assert.equal(clashOk.badgeText, '✓ Checks ok');
  assert.equal(clashOk.items.length, 0);
});

test('computeDesignHealth reports failing and unknown requirements with entities and details', () => {
  const reqs = [
    sampleRequirement('R1', 'Minimum wall thickness 2 mm', 2, true),
    sampleRequirement('R2', 'Hole clearance 0.3 mm', 0.3, false),
  ];
  const report = computeDesignHealth({
    requirements: reqs,
    spec: {
      summary: { pass: 0, fail: 1, unknown: 1 },
      outcomes: {
        R1: { status: 'fail', measured: 1.2, entities: ['n1.side0', 'n1.side1'], hint: 'Thicken side walls' },
        R2: { status: 'unknown', why: 'Pending hole feature evaluation', entities: ['n2.cyl0'] },
      },
    },
  });
  assert.equal(report.status, 'fail');
  assert.equal(report.badgeText, '✗ 1 fail');
  assert.equal(report.counts.specFail, 1);
  assert.equal(report.counts.specUnknown, 1);
  assert.equal(report.items.length, 2);

  assert.equal(report.items[0].id, 'spec:R1');
  assert.equal(report.items[0].severity, 'fail');
  assert.equal(report.items[0].category, 'spec');
  assert.match(report.items[0].label, /R1: Minimum wall thickness 2 mm/);
  assert.match(report.items[0].detail, /Measured 1\.2/);
  assert.match(report.items[0].detail, /Thicken side walls/);
  assert.deepEqual(report.items[0].entities, ['n1.side0', 'n1.side1']);

  assert.equal(report.items[1].id, 'spec:R2');
  assert.equal(report.items[1].severity, 'warn');
  assert.equal(report.items[1].detail, 'Pending hole feature evaluation');
  assert.deepEqual(report.items[1].entities, ['n2.cyl0']);
});

test('computeDesignHealth resolves colliding body names and indices for interference clashes', () => {
  const doc: StudioDoc = {
    ...emptyDoc(),
    bodies: {
      b0: { name: 'Bracket' },
      b1: { name: 'Cover' },
    },
  };
  const bodies = [stubBody('b0'), stubBody('b1')];
  const interference: InterferenceReport = {
    checked: ['b0', 'b1'],
    pairs: 1,
    clashes: [{ a: 'b0', b: 'b1', volume: 14.37 }],
    failures: [],
  };
  const report = computeDesignHealth({ doc, bodies, interference });
  assert.equal(report.status, 'fail');
  assert.equal(report.badgeText, '✗ 1 fail');
  assert.equal(report.counts.clashes, 1);
  assert.equal(report.items.length, 1);
  assert.equal(report.items[0].category, 'interference');
  assert.equal(report.items[0].label, 'Interference: Bracket ∩ Cover');
  assert.equal(report.items[0].detail, 'Bodies overlap by 14.4 mm³.');
  assert.deepEqual(report.items[0].entities, ['b0', 'b1']);
  assert.deepEqual(report.items[0].bodyIndices, [0, 1]);
});

test('computeDesignHealth summarizes DFM print warnings and extracts body keys', () => {
  const bodies = [stubBody('b0'), stubBody('b1')];
  const report = computeDesignHealth({
    bodies,
    printWarnings: [
      'Open surface included: Shell (b1), 4 native boundary edges. Layer contours may be incomplete.',
      'Thin feature below nozzle width.',
    ],
  });
  assert.equal(report.status, 'warn');
  assert.equal(report.badgeText, '⚠ 2 checks');
  assert.equal(report.counts.printWarnings, 2);
  assert.equal(report.counts.warnTotal, 2);
  assert.equal(report.items.length, 2);
  assert.deepEqual(report.items[0].entities, ['b1']);
  assert.deepEqual(report.items[0].bodyIndices, [1]);
  assert.equal(report.items[1].entities, undefined);
});

test('computeDesignHealth summarizes evaluation, reference, and assembly problems in severity order', () => {
  const doc: StudioDoc = {
    ...emptyDoc(),
    mates: [
      { id: 'm1', kind: 'coincident', a: { part: 'base', face: 'f0' }, b: { part: 'i1', face: 'f1' } },
    ],
  };
  const refProblems: RefProblem[] = [
    { index: 0, where: 'feature n3', node: null, name: 'n1.e0', candidates: ['n1.e1', 'n1.e2'] },
  ];
  const report = computeDesignHealth({
    doc,
    modelUnavailable: true,
    refProblems,
    assemblyProblems: [{ mate: 'm1', reason: 'Faces are not parallel' }],
  });
  assert.equal(report.status, 'fail');
  assert.equal(report.badgeText, '✗ 2 fails');
  assert.equal(report.counts.evaluationFailed, 1);
  assert.equal(report.counts.assemblyProblems, 1);
  assert.equal(report.counts.refProblems, 1);
  assert.equal(report.counts.failTotal, 2);
  assert.equal(report.counts.warnTotal, 1);

  assert.deepEqual(report.items.map(i => i.category), ['evaluation', 'assembly', 'reference']);
  assert.equal(report.items[1].label, 'Assembly mate: Coincident 1');
  assert.equal(report.items[1].detail, 'Faces are not parallel');
  assert.match(report.items[2].detail, /Needs a reference choice \(2 candidates\)/);
  assert.deepEqual(report.items[2].entities, ['n1.e0']);
});

test('buildDesignHealthFixPrompt formats single-item, multi-item, and empty prompts cleanly', () => {
  const report = computeDesignHealth({
    requirements: [sampleRequirement('R1', 'Min wall 2 mm', 2)],
    spec: {
      summary: { pass: 0, fail: 1, unknown: 0 },
      outcomes: { R1: { status: 'fail', measured: 1.0, entities: ['n1.side0'] } },
    },
    printWarnings: ['Overhang exceeds 45 deg.'],
  });

  const single = buildDesignHealthFixPrompt(report, report.items[0]);
  assert.match(single, /Fix this design health issue/);
  assert.match(single, /\[FAIL · SPEC\] R1: Min wall 2 mm/);
  assert.match(single, /\(entities: n1\.side0\)/);

  const all = buildDesignHealthFixPrompt(report);
  assert.match(all, /Fix the following design health issues/);
  assert.match(all, /1\. \[FAIL · SPEC\]/);
  assert.match(all, /2\. \[WARN · DFM\]/);

  const idlePrompt = buildDesignHealthFixPrompt(computeDesignHealth({}));
  assert.match(idlePrompt, /Review the current model/);
});

test('computeDesignHealth surfaces tipping (fail) and marginal (warn) stability items and AI fix guidance', () => {
  const bodies = [stubBody('b1'), stubBody('b2')];

  const tipping = computeDesignHealth({
    bodies,
    stability: { status: 'tipping', marginMm: -14.26, totalMassKg: 0.425, bodyIds: ['b1'] },
  });
  assert.equal(tipping.status, 'fail');
  assert.equal(tipping.badgeText, '✗ 1 fail');
  assert.equal(tipping.counts.stabilityIssues, 1);
  assert.equal(tipping.counts.failTotal, 1);
  assert.equal(tipping.items.length, 1);
  assert.equal(tipping.items[0].category, 'stability');
  assert.equal(tipping.items[0].severity, 'fail');
  assert.equal(tipping.items[0].label, 'Tipping risk: CoM outside support by 14.3 mm');
  assert.deepEqual(tipping.items[0].entities, ['b1']);
  assert.deepEqual(tipping.items[0].bodyIndices, [0]);

  const fixPrompt = buildDesignHealthFixPrompt(tipping, tipping.items[0]);
  assert.match(fixPrompt, /\[FAIL · STABILITY\]/);
  assert.match(fixPrompt, /Tipping risk: CoM outside support by 14\.3 mm/);
  assert.match(fixPrompt, /query\.stability/);
  assert.match(fixPrompt, /\(entities: b1\)/);

  const marginal = computeDesignHealth({
    bodies,
    stability: { status: 'marginal', marginMm: 1.84, totalMassKg: 0.08, bodyIds: ['b1', 'b2'] },
  });
  assert.equal(marginal.status, 'warn');
  assert.equal(marginal.badgeText, '⚠ 1 check');
  assert.equal(marginal.counts.stabilityIssues, 1);
  assert.equal(marginal.counts.warnTotal, 1);
  assert.equal(marginal.items[0].category, 'stability');
  assert.equal(marginal.items[0].severity, 'warn');
  assert.equal(marginal.items[0].label, 'Low tipping margin: 1.8 mm');
  assert.deepEqual(marginal.items[0].entities, ['b1', 'b2']);
  assert.deepEqual(marginal.items[0].bodyIndices, [0, 1]);

  const stable = computeDesignHealth({
    bodies,
    stability: { status: 'stable', marginMm: 15, totalMassKg: 0.3, bodyIds: ['b1'] },
  });
  assert.equal(stable.status, 'idle');
  assert.equal(stable.counts.stabilityIssues, 0);
  assert.equal(stable.items.length, 0);
});
