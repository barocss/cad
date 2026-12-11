import test from 'node:test';
import assert from 'node:assert/strict';

import type { StudioDoc } from '../src/doc/types';
import { emptyDoc, withNode } from '../src/doc';
import {
  measureBehavioralMetric,
  runSensitivityStudy,
  solveParametricGoalSeek,
  runBehavioralOptimization,
} from '../src/engine/behavioralModeling';

function makeBoxDoc(W: number, D: number, H: number, extraExprs?: Record<string, string>): StudioDoc {
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { W, D, H },
    ...(extraExprs ? { parameterExpressions: extraExprs } : {}),
  };
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [{ parameter: 'W' }, { parameter: 'D' }],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: { parameter: 'H' },
  });
  return doc;
}

function makeCylinderDoc(R: number, H: number): StudioDoc {
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { R, H },
  };
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: { parameter: 'R' },
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: { parameter: 'H' },
  });
  return doc;
}

function makePlateWithHoleDoc(W: number, D: number, H: number, holeR: number): StudioDoc {
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { W, D, H, holeR },
  };
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-W / 2, -D / 2],
    max: [W / 2, D / 2],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: { parameter: 'H' },
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: { parameter: 'holeR' },
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 2,
    height: { parameter: 'H' },
  });
  doc = withNode(doc, {
    kind: 'difference',
    parent: { node: 1, side: 'solid' },
    tool: { node: 3, side: 'solid' },
  });
  return doc;
}

test('BMX Sensitivity Study: exact linear/quadratic derivatives and normalized elasticity', () => {
  // 1. Box 40 x 20 x H: V = 800 * H => dV/dH = 800, elasticity = 1.0
  const boxDoc = makeBoxDoc(40, 20, 10);
  const volStudy = runSensitivityStudy(boxDoc, {
    parameter: 'H',
    min: 5,
    max: 25,
    steps: 5,
    metric: { kind: 'volume' },
  });
  assert.equal(volStudy.validCount, 5);
  assert.equal(volStudy.failedCount, 0);
  assert.equal(volStudy.trend, 'increasing');
  assert.ok(volStudy.meanDerivative !== null);
  assert.ok(Math.abs(volStudy.meanDerivative - 800) < 1e-2, `expected dV/dH ~800, got ${volStudy.meanDerivative}`);
  assert.ok(Math.abs((volStudy.samples[2].elasticity ?? 0) - 1.0) < 1e-3);

  // Steel mass (7.85 g/cm^3): dm/dH = 0.8 * 7.85 = 6.28 g/mm
  const steelStudy = runSensitivityStudy(boxDoc, {
    parameter: 'H',
    min: 5,
    max: 25,
    steps: 5,
    metric: { kind: 'mass', densityGPerCm3: 7.85 },
  });
  assert.ok(Math.abs((steelStudy.meanDerivative ?? 0) - 6.28) < 1e-2);

  // 2. Cylinder V = pi * R^2 * H => normalized elasticity (R/V)(dV/dR) = 2.0
  const cylDoc = makeCylinderDoc(10, 10);
  const cylStudy = runSensitivityStudy(cylDoc, {
    parameter: 'R',
    min: 8,
    max: 12,
    steps: 5,
    metric: { kind: 'volume' },
  });
  assert.equal(cylStudy.trend, 'increasing');
  const midSample = cylStudy.samples[2]; // R = 10
  assert.ok(Math.abs((midSample.elasticity ?? 0) - 2.0) < 0.05, `expected elasticity ~2.0, got ${midSample.elasticity}`);
});

test('BMX Goal-Seek (Brent): nonlinear cylinder volume, drilled plate target mass, and unbracketed failure', () => {
  // 1. Nonlinear exact volume target on a cylinder: V = pi * R^2 * 20 = 10,000 mm^3 => R* = sqrt(500 / pi) ≈ 12.6156626
  const cylDoc = makeCylinderDoc(8, 20);
  const expectedR = Math.sqrt(10000 / (20 * Math.PI));
  const volSeek = solveParametricGoalSeek(cylDoc, {
    parameter: 'R',
    min: 4,
    max: 25,
    metric: { kind: 'volume' },
    target: 10000,
    tolerance: 1e-2,
  });
  assert.equal(volSeek.converged, true);
  assert.ok(Math.abs(volSeek.value - expectedR) < 1e-3, `expected R ~${expectedR}, got ${volSeek.value}`);
  assert.ok(Math.abs(volSeek.residual) < 1e-2);
  assert.ok(volSeek.evaluations < 18, `Brent should converge quickly, took ${volSeek.evaluations} evals`);
  const recheck = measureBehavioralMetric(volSeek.doc, { kind: 'volume' });
  assert.equal(recheck.ok, true);
  assert.ok(Math.abs(recheck.value - 10000) < 1e-2);

  // 2. Plate 40 x 30 x 10 (solid V = 12,000 mm^3) with through-bore of radius holeR:
  //    Solve holeR so aluminium mass (density 2.7 g/cm^3) equals exactly 25.0 g
  const plateDoc = makePlateWithHoleDoc(40, 30, 10, 5);
  const expectedHoleR = Math.sqrt((12000 - 25000 / 2.7) / (10 * Math.PI));
  const massSeek = solveParametricGoalSeek(plateDoc, {
    parameter: 'holeR',
    min: 2,
    max: 13,
    metric: { kind: 'mass', densityGPerCm3: 2.7 },
    target: 25.0,
    tolerance: 1e-3,
  });
  assert.equal(massSeek.converged, true);
  assert.ok(Math.abs(massSeek.value - expectedHoleR) < 2e-2, `expected holeR ~${expectedHoleR}, got ${massSeek.value}`);
  assert.ok(Math.abs(massSeek.measured - 25.0) < 1e-2);

  // 3. Unbracketed target returns converged=false cleanly
  const impossible = solveParametricGoalSeek(cylDoc, {
    parameter: 'R',
    min: 4,
    max: 10,
    metric: { kind: 'volume' },
    target: 500000,
  });
  assert.equal(impossible.converged, false);
  assert.ok(impossible.reason?.includes('not bracketed'));
});

test('BMX Constrained Optimization: minimum-surface-area cube under volume constraint and multi-constraint mass minimization', () => {
  // 1. Square-base prism W x W x H (parameterExpressions D = 'W') minimizing surfaceArea s.t. volume >= 8000 mm^3.
  //    Analytical optimum: cube W = H = 20 mm, S* = 6 * 20^2 = 2400 mm^2.
  const tankDoc = makeBoxDoc(34, 34, 8, { D: 'W' });
  const tankOpt = runBehavioralOptimization(tankDoc, {
    variables: [
      { parameter: 'W', min: 10, max: 40, initial: 32 },
      { parameter: 'H', min: 5, max: 40, initial: 10 },
    ],
    objective: { kind: 'surfaceArea' },
    goal: 'minimize',
    constraints: [
      { id: 'min_volume', metric: { kind: 'volume' }, op: '>=', value: 8000, tolerance: 1 },
    ],
    maxEvaluations: 140,
    tolerance: 1e-3,
  });
  assert.equal(tankOpt.feasible, true);
  assert.equal(tankOpt.constraintResults[0].satisfied, true);
  assert.ok(tankOpt.objectiveValue >= 2395 && tankOpt.objectiveValue < 2435, `expected S ~2400, got ${tankOpt.objectiveValue}`);
  assert.ok(Math.abs(tankOpt.variables.W - 20) < 2.5, `expected W ~20, got ${tankOpt.variables.W}`);
  assert.ok(Math.abs(tankOpt.variables.H - 20) < 2.5, `expected H ~20, got ${tankOpt.variables.H}`);
  assert.ok(Math.abs(tankOpt.doc.parameters.D - tankOpt.doc.parameters.W) < 1e-9);

  // 2. Minimize aluminium mass subject to volume >= 12000 mm^3 and bboxZ <= 15 mm
  const massDoc = makeBoxDoc(30, 30, 20);
  const massOpt = runBehavioralOptimization(massDoc, {
    variables: [
      { parameter: 'W', min: 15, max: 50, initial: 35 },
      { parameter: 'D', min: 15, max: 50, initial: 35 },
      { parameter: 'H', min: 5, max: 25, initial: 18 },
    ],
    objective: { kind: 'mass', densityGPerCm3: 2.7 },
    goal: 'minimize',
    constraints: [
      { id: 'min_vol', metric: { kind: 'volume' }, op: '>=', value: 12000, tolerance: 10 },
      { id: 'max_height', metric: { kind: 'bboxZ' }, op: '<=', value: 15, tolerance: 0.05 },
    ],
    maxEvaluations: 160,
    tolerance: 1e-3,
  });
  assert.equal(massOpt.feasible, true);
  assert.equal(massOpt.constraintResults.every((c) => c.satisfied), true);
  assert.ok(massOpt.variables.H <= 15.05, `expected H <= 15.05, got ${massOpt.variables.H}`);
  assert.ok(massOpt.objectiveValue >= 32.3 && massOpt.objectiveValue < 34.5, `expected mass ~32.4g, got ${massOpt.objectiveValue}`);
});
