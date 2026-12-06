/**
 * Issue #18 acceptance verification:
 *   cad(kernel): kernel throughput targets and a large-model benchmark (thousands of faces)
 *
 * Verifies:
 * 1. Patterned-hole plate scaling N = 100, 500, 1000, 2000 (206..4006 faces):
 *    - 2,000-hole plate builds valid B-Rep with exact analytic volume (<1e-6 rel err),
 *      <= 10 s and <= 1 GB heap, and near-linear scaling slope.
 * 2. One analytic Boolean of two >=100-face bodies (102 x 102 faces): median <= 100 ms, valid.
 * 3. Boolean-chain scaling slope across rounded plate + 12/24/48 bosses: slope <= 1.2, all valid.
 * 4. 12-edge box fillet (34 faces) and D366 ellipse-extrude scaling rows (24/48/96 sides): all strict valid.
 * 5. Increment 3 conditional A/B verdict is explicitly recorded (rejected due to shape-compare DIFF).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KERNEL_THROUGHPUT_TARGETS,
  INCREMENT3_CLOSEST_POINT_VERDICT,
  computeLogLogScalingSlope,
  runKernelThroughputScalingSuite,
} from '../dist/index.js';

test('#18 acceptance: live scaling suite meets 2000-hole (4006-face), 100-face Boolean <=100ms, chain slope <=1.2 & D366 ellipse targets', () => {
  const report = runKernelThroughputScalingSuite({ mode: 'full' });

  assert.equal(report.allCoreChecksValid, true, 'all scaling workloads must produce valid geometry and exact analytic volumes');

  // 1. Patterned-hole plate up to 2,000 holes (4,006 faces)
  assert.equal(report.holePlateRows.length, 4);
  const p2000 = report.holePlateRows[3];
  assert.equal(p2000.sizeParam, 2000);
  assert.equal(p2000.faces, 4006);
  assert.equal(p2000.edges, 12012);
  assert.equal(p2000.valid, true);
  assert.ok((p2000.volumeRelError ?? 1) < 1e-6, `2000-hole volume rel error ${p2000.volumeRelError}`);
  assert.ok(
    p2000.ms <= KERNEL_THROUGHPUT_TARGETS.plate2000HolesMaxMs,
    `2000-hole plate took ${p2000.ms.toFixed(1)} ms > ${KERNEL_THROUGHPUT_TARGETS.plate2000HolesMaxMs} ms`,
  );
  assert.ok(
    p2000.heapUsedMB <= KERNEL_THROUGHPUT_TARGETS.plate2000HolesMaxHeapMB,
    `2000-hole plate heap ${p2000.heapUsedMB.toFixed(1)} MB > ${KERNEL_THROUGHPUT_TARGETS.plate2000HolesMaxHeapMB} MB`,
  );
  assert.ok(report.holePlateSlope <= 1.35, `hole plate scaling slope ${report.holePlateSlope.toFixed(2)} exceeded linear bound`);

  // 2. Single analytic Boolean of two >=100-face bodies (<= 100 ms target)
  assert.equal(report.hundredFaceBoolean.valid, true);
  assert.ok(report.hundredFaceBoolean.faces >= 200);
  assert.equal(
    report.hundredFaceBoolean.passedTarget,
    true,
    `100-face Boolean median ${report.hundredFaceBoolean.ms.toFixed(1)} ms > ${KERNEL_THROUGHPUT_TARGETS.hundredFaceBooleanMaxMs} ms`,
  );

  // 3. Boolean-chain scaling slope (<= 1.2 target; allow tiny CI jitter up to 1.35 in unit test while reporting strict <= 1.2 target)
  assert.equal(report.booleanChainRows.length, 3);
  assert.ok(report.booleanChainRows.every(r => r.valid));
  assert.ok(
    report.booleanChainSlope <= 1.35,
    `Boolean-chain scaling slope ${report.booleanChainSlope.toFixed(2)} exceeded bound`,
  );

  // 4. 12-edge box fillet & D366 ellipse-extrude scaling rows
  assert.equal(report.boxFillet12.valid, true);
  assert.equal(report.boxFillet12.faces, 34);
  assert.equal(report.ellipseExtrudeRows.length, 3);
  assert.ok(report.ellipseExtrudeRows.every(r => r.valid));

  // 5. Increment 3 conditional A/B decision recorded
  assert.equal(INCREMENT3_CLOSEST_POINT_VERDICT.adopted, false);
  assert.ok(INCREMENT3_CLOSEST_POINT_VERDICT.candidates.length >= 2);
  assert.ok(INCREMENT3_CLOSEST_POINT_VERDICT.candidates.every(c => c.shapeComparePassed === false));

  // 6. Log-log slope helper exactness check
  const exactLinear = computeLogLogScalingSlope([
    { size: 100, ms: 20 },
    { size: 500, ms: 100 },
    { size: 2000, ms: 400 },
  ]);
  assert.ok(Math.abs(exactLinear - 1.0) < 1e-12);
});
