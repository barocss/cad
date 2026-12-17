import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEquationSurface3D } from '../src/index.ts';

test('#4294 buildEquationSurface3D reports toleranceMet=false and valid=false when toleranceMM cannot be met', () => {
  const hemisphere = buildEquationSurface3D({
    id: 'hemisphere_tight_tol',
    coordSystem: 'explicit',
    zExpr: 'sqrt(max(0, 400 - x * x - y * y))',
    uRange: [-19, 19],
    vRange: [-19, 19],
    toleranceMM: 0.001,
  });

  assert.equal(hemisphere.toleranceMM, 0.001);
  assert.ok(hemisphere.maxDeviationMM > hemisphere.toleranceMM);
  assert.equal(hemisphere.toleranceMet, false);
  assert.equal(hemisphere.checkReport.valid, true);
  assert.equal(hemisphere.valid, false);

  const ripple = buildEquationSurface3D({
    id: 'ripple_ultra_tight_tol',
    coordSystem: 'explicit',
    zExpr: '3 * sin(x / 6) * cos(y / 6)',
    uRange: [-20, 20],
    vRange: [-20, 20],
    toleranceMM: 1e-6,
  });

  assert.equal(ripple.toleranceMM, 1e-6);
  assert.ok(ripple.maxDeviationMM > ripple.toleranceMM);
  assert.equal(ripple.toleranceMet, false);
  assert.equal(ripple.valid, false);
});

test('#4294 buildEquationSurface3D reports toleranceMet=true and valid=true when toleranceMM is met', () => {
  const paraboloid = buildEquationSurface3D({
    id: 'paraboloid_met_tol',
    coordSystem: 'explicit',
    zExpr: '0.02 * (x^2 + y^2)',
    uRange: [-10, 10],
    vRange: [-10, 10],
    toleranceMM: 0.05,
  });

  assert.equal(paraboloid.toleranceMM, 0.05);
  assert.ok(paraboloid.maxDeviationMM <= paraboloid.toleranceMM);
  assert.equal(paraboloid.toleranceMet, true);
  assert.equal(paraboloid.checkReport.valid, true);
  assert.equal(paraboloid.valid, true);
});
