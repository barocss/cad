import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInverseCoverageCorpus,
  categorizeFallbackReason,
  checkInverseCoverageThresholds,
  formatInverseCoverageReport,
  INVERSE_COVERAGE_THRESHOLDS,
  probeInverseEditCorpus,
} from '../src/engine/inverseEditResolverCoverage';

describe('Inverse Class 1 (+0) Coverage Suite (#3595)', () => {
  const corpus = buildInverseCoverageCorpus();
  const report = probeInverseEditCorpus(corpus, { verifyPostEditEvaluation: true });
  const formatted = formatInverseCoverageReport(report);

  it('1. Exhaustively probes all faces & edges across the 15-model representative corpus and prints CI distribution table', () => {
    // Emit formatted distribution & top fallback reasons table for CI logs.
    console.log(`\n${formatted}\n`);

    assert.equal(report.modelCount, 15);
    assert.ok(report.overall.total >= INVERSE_COVERAGE_THRESHOLDS.minTotalProbes);
    assert.ok(report.faces.total > 0, 'corpus must probe faces');
    assert.ok(report.edges.total > 0, 'corpus must probe edges');

    // Every corpus model must contribute both faces and edges.
    for (const m of report.models) {
      assert.ok(m.faces.total > 0, `${m.modelId}: expected >= 1 face probed`);
      assert.ok(m.edges.total > 0, `${m.modelId}: expected >= 1 edge probed`);
      assert.equal(m.overall.total, m.faces.total + m.edges.total);
    }

    // Class distribution table + top fallback reasons must be present in formatted output.
    assert.ok(formatted.includes('Inverse Edit Class 1 (+0) Coverage Report (#3595)'));
    assert.ok(formatted.includes('| Model | Category | Probes |'));
    assert.ok(formatted.includes('Top Fallback / Refusal Reasons'));
  });

  it('2. Meets CI regression floor thresholds for Class 1 (+0), zero-bloat rate, and post-edit evaluation validity', () => {
    const gate = checkInverseCoverageThresholds(report, INVERSE_COVERAGE_THRESHOLDS);
    assert.equal(gate.ok, true, `Inverse coverage regression gate failed:\n  - ${gate.failures.join('\n  - ')}\n\n${formatted}`);
  });

  it('3. Identifies top fallback/refusal reasons in descending rank order with exact partition invariants', () => {
    const nonZeroBloatTotal = report.overall.class3 + report.overall.refused;
    assert.ok(nonZeroBloatTotal > 0, 'corpus should exercise realistic Class 3 / refused cases for prioritization');
    assert.ok(report.topFallbackReasons.length >= 3, 'should identify distinct fallback reason categories');

    let bucketSum = 0;
    for (let i = 0; i < report.topFallbackReasons.length; i++) {
      const r = report.topFallbackReasons[i];
      bucketSum += r.count;
      assert.equal(r.count, r.class3Count + r.refusedCount);
      assert.equal(r.count, r.faceCount + r.edgeCount);
      assert.ok(r.examples.length >= 1, `reason ${r.category} must include witness examples`);
      if (i > 0) {
        assert.ok(
          report.topFallbackReasons[i - 1].count >= r.count,
          'topFallbackReasons must be sorted descending by count',
        );
      }
    }
    assert.equal(bucketSum, nonZeroBloatTotal, 'fallback reason buckets must partition all non-+0 probes');

    // Key known gap archetypes in the corpus must be surfaced for roadmap prioritization:
    const categories = new Set(report.topFallbackReasons.map(r => r.category));
    assert.ok(
      [...categories].some(c => c.includes('untagged-or-imported')),
      `expected imported/base-feature fallback reason in ${[...categories].join(', ')}`,
    );
    assert.ok(
      categories.has('expression-locked'),
      `expected expression-locked fallback reason in ${[...categories].join(', ')}`,
    );
    assert.ok(
      [...categories].some(c => c.includes('loft')),
      `expected loft feature fallback reason in ${[...categories].join(', ')}`,
    );
    assert.ok(
      [...categories].some(c => c.includes('sweep-curve') || c.includes('sweep-cap')),
      `expected sweep fallback reason in ${[...categories].join(', ')}`,
    );
  });

  it('4. Exercises all three InverseEditClass buckets across the corpus (Class 1, Class 2, Class 3)', () => {
    assert.ok(report.overall.class1 > 0, 'must record Class 1 (EXACT_PARAMETRIC_INVERSE)');
    assert.ok(report.overall.class2 > 0, 'must record Class 2 (MULTI_CANDIDATE_INTENT)');
    assert.ok(report.overall.class3 > 0, 'must record Class 3 (DIRECT_DELTA_FALLBACK)');

    // Specific archetype sanity checks:
    const byId = new Map(report.models.map(m => [m.modelId, m]));
    const rect = byId.get('rect-extrude')!;
    assert.equal(rect.faces.zeroBloatRate, 1, 'rect-extrude faces should be 100% +0');

    const shared = byId.get('shared-sketch-twin-boss')!;
    assert.ok(shared.overall.class2 > 0, 'shared-sketch-twin-boss must trigger Class 2');

    const imported = byId.get('imported-base-feature')!;
    assert.ok(imported.faces.class3 > 0, 'imported-base-feature faces must fall back to Class 3 (+1)');
  });

  it('5. categorizeFallbackReason deterministically classifies common solver refusal & fallback messages', () => {
    assert.equal(categorizeFallbackReason('EXACT_PARAMETRIC_INVERSE', 'ok', 'face', 'extrude'), null);
    assert.equal(categorizeFallbackReason('MULTI_CANDIDATE_INTENT', 'ok', 'face', 'extrude'), null);
    assert.equal(
      categorizeFallbackReason('DIRECT_DELTA_FALLBACK', 'Value is driven by an expression', 'face', 'extrude'),
      'expression-locked',
    );
    assert.equal(
      categorizeFallbackReason('DIRECT_DELTA_FALLBACK', 'Feature kind "draft" has no Instant3D parameters.', 'face', 'draft'),
      'unsupported-feature-kind:draft',
    );
    assert.equal(
      categorizeFallbackReason('REFUSED', 'Feature kind "draft" has no Instant3D parameters.', 'edge', 'draft'),
      'unsupported-feature-kind:draft:edge',
    );
    assert.equal(
      categorizeFallbackReason('DIRECT_DELTA_FALLBACK', 'No current feature made f0.', 'face', 'untagged'),
      'untagged-or-imported:face',
    );
    assert.equal(
      categorizeFallbackReason('REFUSED', 'Sweep-curve n1 wall "start" has no direct parametric section inverse.', 'face', 'sweep-curve'),
      'sweep-cap-no-section-inverse',
    );
  });

  it('6. checkInverseCoverageThresholds catches regressions when any floor threshold is breached', () => {
    const strict = {
      ...INVERSE_COVERAGE_THRESHOLDS,
      minOverallZeroBloatRate: 0.99,
      minFaceClass1Rate: 0.99,
    };
    const gate = checkInverseCoverageThresholds(report, strict);
    assert.equal(gate.ok, false);
    assert.ok(gate.failures.some(f => f.includes('overall.zeroBloatRate')));
    assert.ok(gate.failures.some(f => f.includes('faces.class1Rate')));
  });
});
