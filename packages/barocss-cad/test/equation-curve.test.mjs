import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  equationCurveParameters,
  equationCurveToNurbs3D,
  evaluateCadPart,
  evaluateCurve,
  evaluateEquationCurve,
  evaluateSafeExpression,
  exportStep,
  importStep,
  isValidSafeExpression,
  massPropertiesOf,
  renameEquationCurveFormula,
  renameSafeExpressionIdentifier,
  safeExpressionParameters,
} from '../dist/index.js';
import { sketch } from '../dist/api/index.js';

const D = (features, parameters = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });

test('safe expression evaluator handles trig, hyperbolic, exponents, constants, and parameter renaming without eval', () => {
  const r1 = evaluateSafeExpression('2 * sin(pi / 6) + cosh(0) + 2^3', {});
  assert.equal(r1.ok, true);
  assert.ok(Math.abs(r1.value - 10) < 1e-12);

  const r2 = evaluateSafeExpression('amp * sinh(t) + offset', { amp: 3, t: 0, offset: 4 });
  assert.equal(r2.ok, true);
  assert.equal(r2.value, 4);

  const r3 = evaluateSafeExpression('tanh(2) * tau + e^0', {});
  assert.equal(r3.ok, true);
  assert.ok(Math.abs(r3.value - (Math.tanh(2) * 2 * Math.PI + 1)) < 1e-12);

  // Security & numerical safety checks
  for (const unsafe of ['process.exit(1)', '(() => 1)()', 'eval("1")', 'constructor.constructor("1")()', '1 / 0', 'sqrt(-1)', 'tan(pi / 2)']) {
    const res = evaluateSafeExpression(unsafe, {});
    assert.equal(res.ok, false, `Expected failure for: ${unsafe}`);
  }
  assert.equal(isValidSafeExpression('A * sin(t) + cosh(t / B)'), true);
  assert.equal(isValidSafeExpression('Math.sin(t)'), false);

  // Parameter extraction & safe identifier renaming avoid renaming function names or bound variables
  assert.deepEqual(
    safeExpressionParameters('sin(t) + A * sin(A_offset * t) + pi', { boundVariables: new Set(['t']) }),
    ['A', 'A_offset'],
  );
  assert.equal(
    renameSafeExpressionIdentifier('sin(A * t) + A', 'A', 'B', { boundVariables: new Set(['t']) }),
    'sin(B * t) + B',
  );
  assert.equal(
    renameSafeExpressionIdentifier('A * sin(t)', 't', 'ignored', { boundVariables: new Set(['t']) }),
    'A * sin(t)',
  );
});

test('evaluateEquationCurve compiles parametric & explicit formulas into accurate B-spline segments with unit & closure handling', () => {
  // Periodic parametric circle
  const circle = evaluateEquationCurve({
    mode: 'parametric',
    xExpr: '20 * cos(t)',
    yExpr: '20 * sin(t)',
    tMin: 0,
    tMax: 2 * Math.PI,
    rangeUnit: 'rad',
    samples: 64,
    close: 'none',
  });
  assert.equal(circle.ok, true);
  assert.equal(circle.result.closedProfile, true);
  assert.ok(circle.result.segments.length >= 2, 'naturally closed periodic curve splits into >= 2 chunks for STEP/surface caps');
  assert.ok(circle.result.segments.every(s => s.kind !== 'nurbs' || s.controlPoints.length <= 12));
  for (let i = 0; i <= 32; i++) {
    const p = evaluateCurve({
      kind: 'curve',
      id: 'c',
      degree: circle.result.curve2.degree,
      knots: [...circle.result.curve2.knots],
      controlPoints: circle.result.curve2.controlPoints.map(q => [q[0], q[1], 0]),
      weights: [...circle.result.curve2.weights],
    }, i / 32);
    assert.ok(Math.abs(Math.hypot(p[0], p[1]) - 20) < 0.01, `radial error too large at ${i}/32`);
  }

  // Parametric degrees mode + chord closure + document parameter
  const arcDeg = evaluateEquationCurve({
    mode: 'parametric',
    xExpr: 'R * cos(t)',
    yExpr: 'R * sin(t)',
    tMin: 0,
    tMax: 180,
    rangeUnit: 'deg',
    samples: 48,
    close: 'chord',
  }, { R: 15 });
  assert.equal(arcDeg.ok, true);
  assert.equal(arcDeg.result.closedProfile, true);
  assert.ok(Math.abs(arcDeg.result.end[0] - (-15)) < 1e-6 && Math.abs(arcDeg.result.end[1]) < 1e-6);
  assert.equal(arcDeg.result.segments.some(s => s.kind === 'line'), true, 'chord closure appends closing line');

  // Explicit y = f(x) in cm with x-axis closure and hyperbolic curve
  const catenary = evaluateEquationCurve({
    mode: 'explicit',
    yExpr: '18 - 4 * cosh(x / 18)',
    xMin: -2,
    xMax: 2,
    rangeUnit: 'cm',
    samples: 48,
    close: 'x-axis',
  });
  assert.equal(catenary.ok, true);
  assert.equal(catenary.result.closedProfile, true);
  assert.ok(Math.abs(catenary.result.start[0] - (-20)) < 1e-9);
  assert.ok(Math.abs(catenary.result.end[0] - 20) < 1e-9);

  // Explicit mode rejects angular range units
  const badUnit = evaluateEquationCurve({
    mode: 'explicit',
    yExpr: '10 + sin(x / 5)',
    xMin: 0,
    xMax: 20,
    rangeUnit: 'deg',
    close: 'x-axis',
  });
  assert.equal(badUnit.ok, false);

  // Parameter tracking & renaming across curve inputs
  assert.deepEqual(equationCurveParameters({
    mode: 'parametric',
    xExpr: 'amp * cos(t)',
    yExpr: 'amp * sin(freq * t) + t',
  }), ['amp', 'freq']);
  assert.equal(renameEquationCurveFormula('amp * cos(t)', 'parametric', 'amp', 'radius'), 'radius * cos(t)');

  // 3D curve lifting
  const c3d = equationCurveToNurbs3D({
    mode: 'explicit',
    yExpr: '5 * sin(x / 5)',
    xMin: 0,
    xMax: 20,
    close: 'none',
  }, {}, 'eq3d', p => [p[0], p[1], 10]);
  const ptMid = evaluateCurve(c3d, 0.5);
  assert.ok(Math.abs(ptMid[2] - 10) < 1e-9);
});

test('equation-curve sketches extrude, hole-cut, revolve, sweep, update with parameters, and STEP round-trip cleanly', () => {
  // 1. Extruded harmonic cam + through hole + STEP round-trip
  const camDoc = D([
    {
      id: 'cam',
      kind: 'sketch',
      profile: 'equation-curve',
      mode: 'parametric',
      xExpr: 'R * cos(t) + lobe * cos(3 * t)',
      yExpr: 'R * sin(t) + lobe * sin(3 * t)',
      tMin: 0,
      tMax: 2 * Math.PI,
      rangeUnit: 'rad',
      samples: 64,
      close: 'none',
    },
    { id: 'pad', kind: 'extrude', sketch: 'cam', height: { parameter: 'h' } },
    { id: 'bore', kind: 'hole', target: 'pad', center: [0, 0], radius: 4 },
  ], { R: 20, lobe: 3, h: 10 });

  const camSnap = evaluateCadPart(camDoc);
  assert.equal(camSnap.outputs.length, 1);
  const camOut = camSnap.outputs[0];
  assert.equal(checkBrep(camOut.brep).valid, true);
  assert.ok(camOut.brep.faces.every(f => f.name) && camOut.brep.edges.every(e => e.name));
  const v10 = massPropertiesOf(camOut).volume;
  assert.ok(v10 > 10000 && v10 < 15000, `unexpected extruded cam volume: ${v10}`);

  // Parameter change updates solid volume proportionally with h and quadratically with R
  const camLarger = evaluateCadPart({ ...camDoc, parameters: { R: 20, lobe: 3, h: 20 } }).outputs[0];
  assert.ok(Math.abs(massPropertiesOf(camLarger).volume - 2 * v10) < 1e-6 * v10);

  // STEP export + import round-trip preserves valid B-rep, face count, and volume
  const stepText = exportStep(camOut, { name: 'harmonic_cam' });
  assert.match(stepText, /B_SPLINE_CURVE_WITH_KNOTS|RATIONAL_B_SPLINE_SURFACE/);
  const back = importStep(stepText);
  assert.equal(checkBrep(back).valid, true);
  assert.equal(back.faces.length, camOut.brep.faces.length);
  const backVol = brepMassProperties(back, 1, { segmentsPerQuarter: 24 }).volume;
  assert.ok(Math.abs(backVol - v10) < 1e-5 * v10, `STEP volume ${backVol} vs ${v10}`);

  // 2. Explicit y = f(x) closed to X-axis -> Extrude
  const waveSnap = evaluateCadPart(D([
    {
      id: 'wave',
      kind: 'sketch',
      profile: 'equation-curve',
      mode: 'explicit',
      yExpr: '10 * sin(x / 10) + 16',
      xMin: 0,
      xMax: 20 * Math.PI,
      rangeUnit: 'mm',
      samples: 64,
      close: 'x-axis',
    },
    { id: 'solid', kind: 'extrude', sketch: 'wave', height: 8 },
  ]));
  assert.equal(waveSnap.outputs.length, 1);
  assert.equal(checkBrep(waveSnap.outputs[0].brep).valid, true);
  // Analytic area of integral_0^{20pi} (10 sin(x/10) + 16) dx = 16 * 20pi = 320pi -> volume = 2560pi
  const expectedWaveVol = 2560 * Math.PI;
  const waveVol = massPropertiesOf(waveSnap.outputs[0]).volume;
  assert.ok(Math.abs(waveVol - expectedWaveVol) < 0.01 * expectedWaveVol, `${waveVol} vs ${expectedWaveVol}`);

  // 3. Revolve off-axis closed equation curve around Y axis
  const revSnap = evaluateCadPart(D([
    {
      id: 'toroid',
      kind: 'sketch',
      profile: 'equation-curve',
      mode: 'parametric',
      xExpr: '20 + 4 * cos(t) + 0.8 * cos(2 * t)',
      yExpr: '4 * sin(t) + 0.8 * sin(2 * t)',
      tMin: 0,
      tMax: 2 * Math.PI,
      rangeUnit: 'rad',
      samples: 48,
      close: 'none',
    },
    { id: 'rev', kind: 'revolve', sketch: 'toroid', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ]));
  assert.equal(revSnap.outputs.length, 1);
  assert.equal(checkBrep(revSnap.outputs[0].brep).valid, true);
  assert.ok(massPropertiesOf(revSnap.outputs[0]).volume > 5000);

  // 4. Smooth sweep of closed equation-curve profile along a straight-plus-arc rail
  const sweepSnap = evaluateCadPart(D([
    {
      id: 'foil',
      kind: 'sketch',
      profile: 'equation-curve',
      mode: 'parametric',
      xExpr: '6 * cos(t)',
      yExpr: '3 * sin(t) + 0.5 * sin(2 * t)',
      tMin: 0,
      tMax: 2 * Math.PI,
      rangeUnit: 'rad',
      samples: 32,
      close: 'none',
    },
    {
      id: 'sw',
      kind: 'sweep-curve',
      sketch: 'foil',
      path: {
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[0, 0, 0], [0, 0, 15], [10, 0, 30], [20, 0, 40]],
        weights: [1, 1, 1, 1],
      },
    },
  ]));
  assert.equal(sweepSnap.outputs.length, 1);
  assert.equal(checkBrep(sweepSnap.outputs[0].brep).valid, true);
  assert.ok(massPropertiesOf(sweepSnap.outputs[0]).volume > 1000);

  // 5. Fluent sketch().equationCurve(...) facade API
  const sk = sketch().equationCurve({
    mode: 'parametric',
    xExpr: '12 * cos(t)',
    yExpr: '8 * sin(t)',
    tMin: 0,
    tMax: 2 * Math.PI,
    close: 'none',
  });
  assert.equal(sk.data.profile, 'equation-curve');
  assert.equal(sk.data.xExpr, '12 * cos(t)');
  assert.equal(sk.data.yExpr, '8 * sin(t)');
});
