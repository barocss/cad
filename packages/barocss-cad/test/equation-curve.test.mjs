import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  CadPartError,
  checkBrep,
  equationCurveParameters,
  equationCurveToNurbs3D,
  evaluateCadPart,
  evaluateCurve,
  evaluateEquationCurve,
  evaluateNurbs2,
  evaluateSafeExpression,
  exportStep,
  importStep,
  isValidSafeExpression,
  loadCadPart,
  massPropertiesOf,
  nurbs2Domain,
  renameEquationCurveFormula,
  renameSafeExpressionIdentifier,
  safeExpressionParameters,
  saveCadPart,
} from '../dist/index.js';
import { BarocssError, sketch } from '../dist/api/index.js';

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

function evalFormulaAtX(yExpr, x) {
  const res = evaluateSafeExpression(yExpr, { x });
  assert.equal(res.ok, true, `expected formula "${yExpr}" at x=${x} to evaluate: ${res.ok ? '' : res.error}`);
  return res.value;
}

/**
 * Evaluate `y` on a 2D NURBS curve at a target `x` via bisection (for monotone-x
 * explicit curves), and verify the fitted curve's coordinates & vertical fidelity.
 */
function sampleExplicitNurbsAtX(curve2, xTarget) {
  const [u0, u1] = nurbs2Domain(curve2);
  let lo = u0;
  let hi = u1;
  for (let i = 0; i < 64; i++) {
    const mid = 0.5 * (lo + hi);
    const p = evaluateNurbs2(curve2, mid);
    if (p[0] < xTarget) lo = mid;
    else hi = mid;
  }
  return evaluateNurbs2(curve2, 0.5 * (lo + hi));
}

test('Issue #1371: refuses aliased periodic profiles at low or resonant sample counts with typed accuracy diagnostic', () => {
  // Exact Issue #1371 reproducer: f(x) = 3 - cos(pi*x) over [0, 128] at samples=9.
  // Previously equal-arc-length resampling hit troughs only (Y=2, V=2048 mm^3).
  const evalOut = evaluateEquationCurve({
    mode: 'explicit',
    yExpr: '3 - cos(pi*x)',
    xMin: 0,
    xMax: 128,
    rangeUnit: 'mm',
    samples: 9,
    close: 'x-axis',
  });
  assert.equal(evalOut.ok, false);
  assert.equal(evalOut.code, 'EQUATION_CURVE_ACCURACY');
  assert.match(evalOut.error, /^\[EQUATION_CURVE_ACCURACY\]/);
  assert.ok(evalOut.diagnostic, 'missing KernelDiagnostic on accuracy refusal');
  assert.equal(evalOut.diagnostic.diagnosticCode, 'EQUATION_CURVE_ACCURACY');
  assert.equal(evalOut.diagnostic.unit, 'mm');
  assert.ok((evalOut.diagnostic.measured ?? 0) > 1.9, `expected peak/trough deviation > 1.9mm, got ${evalOut.diagnostic.measured}`);
  assert.ok((evalOut.diagnostic.limit ?? 0) > 0 && (evalOut.diagnostic.limit ?? Infinity) < 0.2);
  assert.ok(evalOut.diagnostic.recoveryHint && evalOut.diagnostic.recoveryHint.length > 0);

  // Full document evaluation -> must throw typed CadPartError (never return flat 2048 mm^3)
  assert.throws(
    () =>
      evaluateCadPart(D([
        {
          id: 'wave',
          kind: 'sketch',
          profile: 'equation-curve',
          mode: 'explicit',
          yExpr: '3 - cos(pi*x)',
          xMin: 0,
          xMax: 128,
          rangeUnit: 'mm',
          samples: 9,
          close: 'x-axis',
        },
        { id: 'solid', kind: 'extrude', sketch: 'wave', height: 8 },
      ])),
    (err) => {
      assert.ok(err instanceof CadPartError, `expected CadPartError, got ${err?.constructor?.name}`);
      assert.equal(err.code, 'EQUATION_CURVE_ACCURACY');
      assert.equal(err.details?.category, 'GEOMETRY');
      assert.equal(err.feature, 'wave');
      assert.equal(err.details?.diagnostic?.diagnosticCode, 'EQUATION_CURVE_ACCURACY');
      return true;
    },
  );

  // Fluent sketch().equationCurve(...) API -> must propagate BarocssError with EQUATION_CURVE_ACCURACY
  assert.throws(
    () =>
      sketch().equationCurve({
        mode: 'explicit',
        yExpr: '3 - cos(pi*x)',
        xMin: 0,
        xMax: 128,
        rangeUnit: 'mm',
        samples: 9,
        close: 'x-axis',
      }),
    (err) => {
      assert.ok(err instanceof BarocssError, `expected BarocssError, got ${err?.constructor?.name}`);
      assert.equal(err.code, 'EQUATION_CURVE_ACCURACY');
      assert.equal(err.details?.diagnostic?.diagnosticCode, 'EQUATION_CURVE_ACCURACY');
      return true;
    },
  );

  // Volume-neutral aliasing trap: 3 + sin(pi*x) has analytic area equal to Y=3 even if flattened,
  // proving refusal is geometry-based rather than a volume-only gate.
  const volumeNeutral = evaluateEquationCurve({
    mode: 'explicit',
    yExpr: '3 + sin(pi*x)',
    xMin: 0,
    xMax: 128,
    rangeUnit: 'mm',
    samples: 9,
    close: 'x-axis',
  });
  assert.equal(volumeNeutral.ok, false);
  assert.equal(volumeNeutral.code, 'EQUATION_CURVE_ACCURACY');
  assert.ok((volumeNeutral.diagnostic?.measured ?? 0) > 0.9);

  // 64 full cycles over [0, 128] also exceed the max 64-pole NURBS budget even at samples=64
  const highBudgetAliased = evaluateEquationCurve({
    mode: 'explicit',
    yExpr: '3 - cos(pi*x)',
    xMin: 0,
    xMax: 128,
    rangeUnit: 'mm',
    samples: 64,
    close: 'x-axis',
  });
  assert.equal(highBudgetAliased.ok, false);
  assert.equal(highBudgetAliased.code, 'EQUATION_CURVE_ACCURACY');

  // Prime-grid resonance trap: frequency matches 509-interval probe spacing
  const primeResonance = evaluateEquationCurve({
    mode: 'explicit',
    yExpr: '3 - cos(2 * pi * 509 * x)',
    xMin: 0,
    xMax: 1,
    rangeUnit: 'mm',
    samples: 9,
    close: 'x-axis',
  });
  assert.equal(primeResonance.ok, false);
  assert.equal(primeResonance.code, 'EQUATION_CURVE_ACCURACY');

  // Parametric aliasing detection (high angular velocity over low sample budget)
  for (const s of [9, 17]) {
    const paramAliased = evaluateEquationCurve({
      mode: 'parametric',
      xExpr: '20 * cos(8 * t)',
      yExpr: '20 * sin(8 * t)',
      tMin: 0,
      tMax: 2 * Math.PI,
      rangeUnit: 'rad',
      samples: s,
      close: 'none',
    });
    assert.equal(paramAliased.ok, false, `expected parametric frequency 8 at samples=${s} to refuse`);
    assert.equal(paramAliased.code, 'EQUATION_CURVE_ACCURACY');
  }
});

test('Issue #1371: constant and low-frequency controls remain cleanly accepted at samples=9 with strict B-rep + round-trip', () => {
  const controls = [
    { name: 'constant y=2', yExpr: '2', expectedVolume: 128 * 2 * 8 },
    { name: 'half-cycle cosine 3 - cos(pi*x/128)', yExpr: '3 - cos(pi*x/128)', expectedVolume: 128 * 3 * 8 },
    { name: 'full-cycle cosine 3 - cos(pi*x/64)', yExpr: '3 - cos(pi*x/64)', expectedVolume: 128 * 3 * 8 },
    { name: 'full-cycle sine 3 + sin(pi*x/64)', yExpr: '3 + sin(pi*x/64)', expectedVolume: 128 * 3 * 8 },
  ];

  for (const { name, yExpr, expectedVolume } of controls) {
    const curveRes = evaluateEquationCurve({
      mode: 'explicit',
      yExpr,
      xMin: 0,
      xMax: 128,
      rangeUnit: 'mm',
      samples: 9,
      close: 'x-axis',
    });
    assert.equal(curveRes.ok, true, `${name}: expected ok=true, got ${curveRes.ok ? '' : curveRes.error}`);

    // Verify independent off-grid formula fidelity on the fitted NURBS curve
    for (const x of [0, 7.3, 32, 64, 91.7, 128]) {
      const p = sampleExplicitNurbsAtX(curveRes.result.curve2, x);
      const yExact = evalFormulaAtX(yExpr, x);
      assert.ok(
        Math.abs(p[1] - yExact) < 0.05,
        `${name} at x=${x}: NURBS y=${p[1]} differs from formula y=${yExact}`,
      );
    }

    assertExtrudedWaveAndRoundTrip(name, yExpr, 128, 9, expectedVolume);
  }
});

function assertExtrudedWaveAndRoundTrip(name, yExpr, xMax, samples, expectedVolume) {
  const doc = D([
    {
      id: 'wave',
      kind: 'sketch',
      profile: 'equation-curve',
      mode: 'explicit',
      yExpr,
      xMin: 0,
      xMax,
      rangeUnit: 'mm',
      samples,
      close: 'x-axis',
    },
    { id: 'solid', kind: 'extrude', sketch: 'wave', height: 8 },
  ]);
  const evaluated = evaluateCadPart(doc);
  assert.equal(evaluated.outputs.length, 1, `${name}: expected 1 solid output`);
  const out = evaluated.outputs[0];
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true, `${name}: strict B-rep check failed`);
  const vol = massPropertiesOf(out).volume;
  assert.ok(
    Math.abs(vol - expectedVolume) <= expectedVolume * 1e-4,
    `${name}: expected volume ~${expectedVolume}, got ${vol}`,
  );

  const saved = saveCadPart(evaluated);
  const reloaded = loadCadPart(saved);
  assert.equal(reloaded.outputs.length, 1, `${name}: expected 1 reloaded solid output`);
  const reloadedOut = reloaded.outputs[0];
  assert.equal(checkBrep(reloadedOut.brep, { strict: true }).valid, true, `${name}: reloaded strict B-rep check failed`);
  const roundTripVol = massPropertiesOf(reloadedOut).volume;
  assert.ok(
    Math.abs(roundTripVol - expectedVolume) <= expectedVolume * 1e-4,
    `${name}: expected round-trip volume ~${expectedVolume}, got ${roundTripVol}`,
  );
}

test('Issue #1371: phase-shifted periodic waves preserve peaks, troughs, and round-trip extruded volume at sufficient budget', () => {
  const periodicCases = [
    {
      name: 'phase-shifted 3 - cos(pi*x + 0.7) at samples=48',
      yExpr: '3 - cos(pi*x + 0.7)',
      xMax: 8,
      samples: 48,
      // Analytically: \int_0^8 (3 - cos(pi*x + 0.7)) dx = 24 - [sin(8*pi + 0.7) - sin(0.7)]/pi = 24
      expectedVolume: 24 * 8,
      checkXs: [
        0,
        (Math.PI - 0.7) / Math.PI, // first analytic peak y = 4
        (2 * Math.PI - 0.7) / Math.PI, // first analytic trough y = 2
        Math.SQRT2,
        Math.PI,
        5.37,
        (7 * Math.PI - 0.7) / Math.PI, // last analytic peak y = 4
        8,
      ],
    },
    {
      name: 'phase-shifted 3 - cos(pi*x + 0.7) at samples=64',
      yExpr: '3 - cos(pi*x + 0.7)',
      xMax: 8,
      samples: 64,
      expectedVolume: 24 * 8,
      checkXs: [0, (Math.PI - 0.7) / Math.PI, (2 * Math.PI - 0.7) / Math.PI, 3.19, 8],
    },
    {
      name: 'sine wave 3 + sin(pi*x) at samples=64',
      yExpr: '3 + sin(pi*x)',
      xMax: 8,
      samples: 64,
      expectedVolume: 24 * 8,
      checkXs: [0, 0.5, 1.5, 2.5, 3.5, 5.5, 7.5, 8], // hits every peak y=4 and trough y=2
    },
  ];

  for (const tc of periodicCases) {
    const curveRes = evaluateEquationCurve({
      mode: 'explicit',
      yExpr: tc.yExpr,
      xMin: 0,
      xMax: tc.xMax,
      rangeUnit: 'mm',
      samples: tc.samples,
      close: 'x-axis',
    });
    assert.equal(curveRes.ok, true, `${tc.name}: expected ok=true, got ${curveRes.ok ? '' : curveRes.error}`);

    for (const x of tc.checkXs) {
      const p = sampleExplicitNurbsAtX(curveRes.result.curve2, x);
      const yExact = evalFormulaAtX(tc.yExpr, x);
      const err = Math.abs(p[1] - yExact);
      assert.ok(
        err < 0.01,
        `${tc.name} at x=${x.toFixed(4)}: expected y≈${yExact.toFixed(5)}, got ${p[1].toFixed(5)} (err=${err})`,
      );
    }

    assertExtrudedWaveAndRoundTrip(tc.name, tc.yExpr, tc.xMax, tc.samples, tc.expectedVolume);
  }
});
