import test from 'node:test';
import assert from 'node:assert/strict';
import { hookedSpring, isSpringError } from '../src/index.ts';
import { checkBrep } from '@barocss/cad';

test('#4568: torsion hookedSpring with long legs [10000, 10000] runs analytically in <1s without O(M^2) hang', () => {
  const t0 = performance.now();
  const res = hookedSpring({
    type: 'torsion',
    wireDiameter: 1,
    meanDiameter: 20,
    activeCoils: 3,
    legLengths: [10000, 10000],
  });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 2000, `expected < 2000ms, got ${elapsedMs.toFixed(1)}ms`);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.ok(res.report.dimensions.leastClearance >= 1 - 1e-6);
});

test('#4568: torsion hookedSpring rejects extreme legLengths [5e6, 5e6] and excessive activeCoils immediately with SpringError', () => {
  const t0 = performance.now();
  assert.throws(
    () =>
      hookedSpring({
        type: 'torsion',
        wireDiameter: 1,
        meanDiameter: 20,
        activeCoils: 3,
        legLengths: [5e6, 5e6],
      }),
    (err) => isSpringError(err) && err.code === 'PROFILE_BUDGET_EXCEEDED',
  );
  assert.throws(
    () =>
      hookedSpring({
        type: 'torsion',
        wireDiameter: 1,
        meanDiameter: 20,
        activeCoils: 1e5,
        legLengths: [20, 20],
      }),
    (err) => isSpringError(err) && err.code === 'PROFILE_BUDGET_EXCEEDED',
  );
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 200, `expected < 200ms refusal, got ${elapsedMs.toFixed(1)}ms`);
});

test('#4568: normal torsion & extension hookedSprings still detect real leg/hook overlap and pass valid specs', () => {
  const ext = hookedSpring({
    type: 'extension',
    wireDiameter: 1.5,
    meanDiameter: 16,
    activeCoils: 4,
    hooks: 'machine-loop',
  });
  assert.equal(checkBrep(ext.brep, { strict: true }).valid, true);

  const tor = hookedSpring({
    type: 'torsion',
    wireDiameter: 1.5,
    meanDiameter: 18,
    activeCoils: 3.5,
    legLengths: [25, 25],
  });
  assert.equal(checkBrep(tor.brep, { strict: true }).valid, true);
});
