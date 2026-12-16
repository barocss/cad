import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeFilletWeldGroup } from '../src/index.ts';

test('#4340 [P1]: analyzeFilletWeldGroup computes exact collinear inclined bending flow (no 2x double-count) and rejects unstable axial roll moment', () => {
  // Case 1: 45-deg inclined collinear weld (L = 100*sqrt(2)) with end Fz = -1000 N
  const wg45 = analyzeFilletWeldGroup({
    segments: [{ id: 'w1', startMM: [-50, -50], endMM: [50, 50] }],
    legSizeMM: 6,
    appliedForceN: [0, 0, -1000],
    applicationPointMM: [50, 50, 0],
    electrode: 'E70XX',
  });
  const expectedMaxFlow = 1000 / (100 * Math.SQRT2) + 3 * 1000 / (100 * Math.SQRT2); // 28.284271 N/mm
  assert.ok(
    Math.abs(wg45.segments[0].maxForceFlowNPerMM - expectedMaxFlow) < 1e-4,
    `expected ${expectedMaxFlow}, got ${wg45.segments[0].maxForceFlowNPerMM}`,
  );
  assert.ok(
    wg45.equilibriumResidual.momentNmm < 1e-4,
    `expected ~0 moment residual, got ${wg45.equilibriumResidual.momentNmm}`,
  );

  // Case 2: X-axis collinear weld under unstable out-of-plane roll moment Mx (Ixx = 0)
  assert.throws(
    () => analyzeFilletWeldGroup({
      segments: [{ id: 'w1', startMM: [0, 0], endMM: [100, 0] }],
      legSizeMM: 6,
      appliedForceN: [0, 0, 0],
      applicationPointMM: [50, 0, 0],
      appliedMomentNm: [10000, 0, 0],
      electrode: 'E70XX',
    }),
    /unstable/i,
  );
});
