import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import { routeObstacleAvoidingHarness } from '../src/index.ts';

function makeBoxBrep(x0, y0, z0, x1, y1, z1) {
  const r = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [x0, y0],
        max: [x1, y1],
      },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: z1 - z0 },
    ],
  });
  return outputOf(r, 'b').brep;
}

test('#4561: routeObstacleAvoidingHarness buildBrep=true respects bundle curvature without unhandled sweepSolid RangeError', () => {
  const report = routeObstacleAvoidingHarness({
    start: { position: [0, 0, 0], tangent: [1, 0, 0] },
    end: { position: [160, 0, 0], tangent: [-1, 0, 0] },
    obstacles: [
      makeBoxBrep(30, -20, -20, 70, 20, 20),
      makeBoxBrep(90, -20, -20, 130, 60, 20),
    ],
    bundleDiameterMM: 8,
    clearanceMM: 3,
    minBendRadiusMM: 25,
    buildBrep: true,
  });
  assert.equal(report.routed, true);
  assert.ok(report.brep, 'expected valid swept wire harness B-Rep');
  const chk = checkBrep(report.brep, { strict: true });
  assert.equal(chk.valid, true, `harness B-Rep strict check failed: ${chk.issues.join('; ')}`);
  assert.ok(report.minAchievedBendRadiusMM > 4, `bend radius ${report.minAchievedBendRadiusMM} must exceed bundle radius 4mm`);
});
