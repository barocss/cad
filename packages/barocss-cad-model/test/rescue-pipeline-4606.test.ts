import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  RESCUE_REPORT_SCHEMA,
  buildPromotionWorkflow,
  clusterRescueReports,
  collectRescueReport,
  planSolverFeatureMigration,
  sanitizeRescueReport,
} from '../src/analysis/rescuePipeline.ts';

describe('rescue collection, clustering, and promotion pipeline (#4606)', () => {
  it('sanitizes rescue reports to exclude raw personal document payloads', () => {
    const raw = {
      id: 'r1',
      refusalCode: 'GEOMETRY',
      configAxes: {
        opKind: 'fillet',
        convexity: 'concave' as const,
        cornerValence: 3,
        adjacentFaceKinds: ['cylinder', 'plane', 'plane'],
        radiusToWidthRatio: 'medium',
      },
      solverHash: 'sha256:abc',
      succeeded: true,
      documentJson: '{"secret":"must-not-be-kept"}',
    } as Parameters<typeof sanitizeRescueReport>[0];

    const sanitized = sanitizeRescueReport(raw);
    assert.equal(sanitized.schema, RESCUE_REPORT_SCHEMA);
    assert.deepEqual(sanitized.configAxes.adjacentFaceKinds, ['cylinder', 'plane']);
    assert.equal('documentJson' in sanitized, false);
  });

  it('clusters repeated rescue patterns and ranks by generalization payoff', () => {
    let ledger = collectRescueReport([], {
      id: 'r1',
      refusalCode: 'GEOMETRY',
      configAxes: { opKind: 'fillet', convexity: 'concave', cornerValence: 3, adjacentFaceKinds: ['plane', 'cylinder'] },
      solverHash: 'h1',
      succeeded: true,
    });
    ledger = collectRescueReport(ledger, {
      id: 'r2',
      refusalCode: 'GEOMETRY',
      configAxes: { opKind: 'fillet', convexity: 'concave', cornerValence: 3, adjacentFaceKinds: ['cylinder', 'plane'] },
      solverHash: 'h2',
      succeeded: true,
    });
    ledger = collectRescueReport(ledger, {
      id: 'r3',
      refusalCode: 'RADIUS_TOO_LARGE',
      configAxes: { opKind: 'fillet', convexity: 'convex', cornerValence: 2, adjacentFaceKinds: ['plane'] },
      solverHash: 'h3',
      succeeded: false,
    });
    // Duplicate id is ignored
    ledger = collectRescueReport(ledger, {
      id: 'r1',
      refusalCode: 'GEOMETRY',
      configAxes: { opKind: 'fillet' },
      solverHash: 'h1',
      succeeded: true,
    });

    assert.equal(ledger.length, 3);
    const clusters = clusterRescueReports(ledger);
    assert.equal(clusters.length, 2);
    assert.equal(clusters[0].refusalCode, 'GEOMETRY');
    assert.equal(clusters[0].occurrences, 2);
    assert.equal(clusters[0].successRate, 1);
    assert.deepEqual(clusters[0].uniqueSolverHashes, ['h1', 'h2']);
    assert.ok(clusters[0].payoffScore > clusters[1].payoffScore);
  });

  it('tracks promotion workflow stages and plans custom solver migration', () => {
    const workflow = buildPromotionWorkflow(
      { patternKey: 'GEOMETRY|fillet|concave|v3|cylinder+plane|*', refusalCode: 'GEOMETRY' },
      {
        'pattern-identified': { artifactRef: 'cluster-001' },
        'corpus-case-added': { artifactRef: 'rescue-rib-pocket-v3' },
        'candidate-implemented': { artifactRef: 'pr-candidate-123' },
        'shadow-compared': { artifactRef: 'shadow-report-001' },
        'corpus-certified': { artifactRef: 'scoreboard-cert-001' },
      },
    );
    assert.equal(workflow.completed, false);
    assert.equal(workflow.currentStage, 'promoted-to-kernel');
    assert.equal(workflow.stages.filter(s => s.status === 'done').length, 5);

    const plan = planSolverFeatureMigration(
      [
        { featureId: 'f1', solverHash: 'h1', opKind: 'custom-fillet', params: { radius: 4 } },
        { featureId: 'f2', solverHash: 'h9', opKind: 'custom-fillet', params: { radius: 2 } },
      ],
      'h1',
      'fillet',
    );
    assert.equal(plan.totalCandidates, 1);
    assert.equal(plan.entries[0]?.featureId, 'f1');
    assert.equal(plan.entries[0]?.toOpKind, 'fillet');
    assert.deepEqual(plan.entries[0]?.preservedParams, { radius: 4 });
  });
});
