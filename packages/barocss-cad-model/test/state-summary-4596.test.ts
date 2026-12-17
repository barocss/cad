import assert from 'node:assert/strict';
import test from 'node:test';
import type { StudioDoc } from '../src/doc/types';
import type { Report } from '../src/engine/schema/spec';
import {
  STATE_SUMMARY_SCHEMA,
  attachStateSummary,
  buildStateSummary,
} from '../src/analysis/stateSummary.ts';

function makeDoc(height = 10): StudioDoc {
  return {
    version: 1,
    parameters: { h: height },
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
      { kind: 'extrude', sketch: 0, height: { parameter: 'h' } },
    ],
  } as unknown as StudioDoc;
}

test('#4596 buildStateSummary computes revision, bbox, totals, check status, and deltas across edits', () => {
  const beforeDoc = makeDoc(10);
  const beforeReport: Report = {
    model_hash: 'h1',
    summary: { pass: 1, fail: 1, unknown: 0, hard_failing: 1 },
    failures: [],
    unknowns: [],
  };
  const before = buildStateSummary({
    doc: beforeDoc,
    bodies: [
      {
        key: 'body_0',
        volume: 2000,
        massG: 5.4,
        mesh: { bounds: { min: [0, 0, 0], max: [20, 10, 10] } },
      },
    ],
    report: beforeReport,
    unconfirmedCount: 2,
  });

  assert.equal(before.schema, STATE_SUMMARY_SCHEMA);
  assert.equal(before.bodies.count, 1);
  assert.deepEqual(before.bodies.bbox?.size, [20, 10, 10]);
  assert.equal(before.check.status, 'fail');
  assert.equal(before.unconfirmedCount, 2);
  assert.equal(before.deltas.massG, null);

  const afterDoc = makeDoc(15);
  const afterReport: Report = {
    model_hash: 'h2',
    summary: { pass: 2, fail: 0, unknown: 0, hard_failing: 0 },
    failures: [],
    unknowns: [],
  };
  const response = attachStateSummary(
    { ok: true, op: 'feature_add' },
    {
      doc: afterDoc,
      bodies: [
        {
          key: 'body_0',
          volume: 3000,
          massG: 8.1,
          mesh: { bounds: { min: [0, 0, 0], max: [20, 10, 15] } },
        },
      ],
      report: afterReport,
      unconfirmedCount: 1,
      previous: before,
    },
  );

  assert.equal(response.ok, true);
  assert.equal(response.op, 'feature_add');
  assert.notEqual(response.stateSummary.revision, before.revision);
  assert.equal(response.stateSummary.check.status, 'pass');
  assert.equal(response.stateSummary.deltas.volumeMM3, 1000);
  assert.equal(response.stateSummary.deltas.massG, 2.7);
  assert.equal(response.stateSummary.deltas.requirementsPassed, 1);
  assert.equal(response.stateSummary.deltas.requirementsFailed, -1);
  assert.equal(response.stateSummary.deltas.unconfirmedCount, -1);
});

test('#4596 buildStateSummary handles missing report as not_run without fabricating pass status', () => {
  const doc = makeDoc(10);
  const summary = buildStateSummary({ doc, bodies: [] });
  assert.equal(summary.bodies.count, 0);
  assert.equal(summary.bodies.bbox, null);
  assert.equal(summary.check.status, 'not_run');
  assert.equal(summary.deltas.requirementsPassed, null);
  assert.equal(summary.deltas.requirementsFailed, null);
});
