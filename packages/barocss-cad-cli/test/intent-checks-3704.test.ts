import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  IntentValidationError,
  confirmIntentProbe,
  evaluateDesignIntents,
  suggestIntentProbes,
  validateDesignIntentProbe,
  type DesignIntentProbe,
  type IntentGeometryEvaluator,
  type MirrorIntentProbe,
  type PointClassification,
  type ToolAccessIntentProbe,
  type Vec3,
} from '../src/intentChecks.ts';

interface AxisAlignedBox {
  min: Vec3;
  max: Vec3;
}

function pointInBox(p: Vec3, box: AxisAlignedBox, tol = 0): PointClassification {
  const insideStrict =
    p[0] > box.min[0] + tol && p[0] < box.max[0] - tol
    && p[1] > box.min[1] + tol && p[1] < box.max[1] - tol
    && p[2] > box.min[2] + tol && p[2] < box.max[2] - tol;
  if (insideStrict) return 'inside';
  const outsideStrict =
    p[0] < box.min[0] - tol || p[0] > box.max[0] + tol
    || p[1] < box.min[1] - tol || p[1] > box.max[1] + tol
    || p[2] < box.min[2] - tol || p[2] > box.max[2] + tol;
  if (outsideStrict) return 'outside';
  return 'on_boundary';
}

function makeEvaluator(options: {
  solids: readonly AxisAlignedBox[];
  holes?: readonly AxisAlignedBox[];
  mirrorAsymmetryMm3?: number;
  toolIntrusionMm3?: number;
}): IntentGeometryEvaluator {
  return {
    classifyPoint(point: Vec3, toleranceMm = 0): PointClassification {
      for (const hole of options.holes ?? []) {
        if (pointInBox(point, hole, toleranceMm) === 'inside') {
          return 'outside';
        }
      }
      let sawBoundary = false;
      for (const solid of options.solids) {
        const res = pointInBox(point, solid, toleranceMm);
        if (res === 'inside') return 'inside';
        if (res === 'on_boundary') sawBoundary = true;
      }
      return sawBoundary ? 'on_boundary' : 'outside';
    },
    measureMirrorAsymmetryVolumeMm3(_probe: MirrorIntentProbe): number {
      return options.mirrorAsymmetryMm3 ?? 0;
    },
    measureToolAccessIntrusionVolumeMm3(_probe: ToolAccessIntentProbe): number {
      return options.toolIntrusionMm3 ?? 0;
    },
  };
}

describe('intentChecks (mirror, material_at, empty_at, tool_access)', () => {
  it('detects shifted ribs via material_at probes even when the solid is otherwise valid', () => {
    // Intended ribs at x=[-12..-8] and x=[8..12], shifted by +4mm to [-8..-4] and [12..16].
    const shiftedEvaluator = makeEvaluator({
      solids: [
        { min: [-8, -2, 0], max: [-4, 2, 10] },
        { min: [12, -2, 0], max: [16, 2, 10] },
      ],
    });
    const probes: DesignIntentProbe[] = [
      { id: 'rib-left', kind: 'material_at', point: [-10, 0, 5], sourceFeatureId: 'feat-rib-l' },
      { id: 'rib-right', kind: 'material_at', point: [10, 0, 5], sourceFeatureId: 'feat-rib-r' },
    ];
    const report = evaluateDesignIntents(probes, shiftedEvaluator, {
      docRevision: 'rev-1',
      featureIds: ['feat-rib-l', 'feat-rib-r', 'feat-base'],
    });
    assert.equal(report.passed, false);
    assert.equal(report.evidence.gate.passed, false);
    assert.equal(report.evidence.gate.counts.FAIL, 2);
    assert.equal(report.results[0].measuredValue, 'outside');
    assert.equal(report.probeCoverage.totalFeatures, 3);
    assert.equal(report.probeCoverage.coveredFeatures, 2);
    assert.deepEqual(report.probeCoverage.uncoveredFeatureIds, ['feat-base']);
  });

  it('detects hole position error, broken symmetry, and driver-path intrusion', () => {
    // Hole is intended at (0, 0, 5), but actually drilled at (5, 0, 5).
    const evaluator = makeEvaluator({
      solids: [{ min: [-20, -20, 0], max: [20, 20, 10] }],
      holes: [{ min: [3, -2, 0], max: [7, 2, 10] }],
      mirrorAsymmetryMm3: 18.4,
      toolIntrusionMm3: 4.25,
    });
    const probes: DesignIntentProbe[] = [
      { id: 'hole-center', kind: 'empty_at', point: [0, 0, 5], sourceFeatureId: 'hole-1' },
      {
        id: 'part-sym',
        kind: 'mirror',
        planeOrigin: [0, 0, 0],
        planeNormal: [1, 0, 0],
        maxAsymmetryVolumeMm3: 0.5,
      },
      {
        id: 'driver-1',
        kind: 'tool_access',
        from: [0, 0, 50],
        to: [0, 0, 0],
        diameterMm: 6,
        maxIntrusionVolumeMm3: 0.1,
        includeAssemblyParts: true,
        sourceFeatureId: 'bolt-1',
      },
    ];
    const report = evaluateDesignIntents(probes, evaluator, { docRevision: 'rev-2' });
    assert.equal(report.passed, false);
    assert.equal(report.evidence.gate.counts.FAIL, 3);
    assert.equal(report.dfmToolAccessChecks.length, 1);
    assert.equal(report.dfmToolAccessChecks[0].accessible, false);
    assert.equal(report.dfmToolAccessChecks[0].includeAssemblyParts, true);
    assert.equal(report.dfmToolAccessChecks[0].intrusionVolumeMm3, 4.25);
  });

  it('auto-suggests probes on feature creation and confirms them cleanly', () => {
    const suggested = suggestIntentProbes([
      {
        id: 'h1',
        type: 'hole',
        center: [0, 0, 5],
        toolAccess: { from: [0, 0, 30], to: [0, 0, 5], diameterMm: 5 },
      },
      {
        id: 'r1',
        type: 'rib',
        center: [10, 0, 5],
        mirrorPlane: { origin: [0, 0, 0], normal: [1, 0, 0] },
      },
    ]);
    assert.equal(suggested.length, 4);
    assert.ok(suggested.every((p) => p.status === 'suggested'));
    const confirmed = confirmIntentProbe(suggested[0]);
    assert.equal(confirmed.status, 'confirmed');
    assert.throws(
      () => validateDesignIntentProbe({ id: 'bad', kind: 'mirror', planeOrigin: [0, 0, 0], planeNormal: [0, 0, 0], maxAsymmetryVolumeMm3: 1 }),
      IntentValidationError,
    );
  });

  it('enforces missing-intent policy (warn / fail / allow) in EvidenceReport', () => {
    const emptyEval = makeEvaluator({ solids: [{ min: [0, 0, 0], max: [10, 10, 10] }] });

    const warnReport = evaluateDesignIntents([], emptyEval, { missingIntentPolicy: 'warn' });
    assert.equal(warnReport.missingIntentTriggered, true);
    assert.equal(warnReport.passed, true);
    assert.equal(warnReport.warnings.length, 1);
    assert.equal(warnReport.evidence.gate.counts.NOT_RUN, 1);

    const warnStrict = evaluateDesignIntents([], emptyEval, { missingIntentPolicy: 'warn', strict: true });
    assert.equal(warnStrict.passed, false);

    const failReport = evaluateDesignIntents([], emptyEval, { missingIntentPolicy: 'fail' });
    assert.equal(failReport.passed, false);
    assert.equal(failReport.evidence.gate.counts.FAIL, 1);

    const allowReport = evaluateDesignIntents([], emptyEval, { missingIntentPolicy: 'allow' });
    assert.equal(allowReport.passed, true);
    assert.equal(allowReport.evidence.gate.counts.SKIP, 1);
  });
});
