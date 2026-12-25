import test from 'node:test';
import assert from 'node:assert/strict';
import { part, planCurveFeaturePatternPath, BarocssError } from '../dist/api/index.js';
import { evaluateCadPart, checkBrep, massPropertiesOf, saveCadPart, loadCadPart } from '../dist/index.js';
import { curveCutOffsets } from '../dist/features/curve-cut-pattern.js';
import { planQuadraticCut } from '../dist/features/quadratic-cut-plan.js';
import { QuadraticCutWork } from '../dist/features/quadratic-cut-arithmetic.js';
import { quadraticOracle } from './helpers/quadratic-cut-oracle.mjs';
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const path = (points = [[0, 0], [20, 0], [20, 20]], z = 0) => ({ degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: points.map(p => [...p, z]), weights: [1, 1, 1] });
const refused = fn => assert.throws(fn, e => e instanceof BarocssError && e.code === 'VALUE');
function seed() { return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
  { id: 'stockSketch', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] }, { id: 'stock', kind: 'extrude', sketch: 'stockSketch', height: 10 },
  { id: 'toolSketch', kind: 'sketch', profile: 'rectangle', min: [0, 6], max: [3, 11] }, { id: 'tool', kind: 'extrude', sketch: 'toolSketch', height: 10 },
  { id: 'position', kind: 'translate', target: 'tool', offset: [7, 0, 0] }, { id: 'seed', kind: 'difference', target: 'stock', tool: 'position' },
] }; }

test('quadratic cut: three independent certified placement balls, nonchord offsets and bounded length intervals', () => {
  for (const oracle of quadraticOracle) {
    const raw = path(oracle.points), before = structuredClone(raw), plan = planCurveFeaturePatternPath(raw, 10, 3);
    assert.deepEqual(Object.keys(plan).sort(), ['length', 'offsets']); assert.deepEqual(plan.offsets[0], [0, 0, 0]);
    assert.ok(plan.length.lower <= oracle.totalLength[1] && plan.length.upper >= oracle.totalLength[0]);
    assert.ok(plan.length.lower <= plan.length.estimate && plan.length.estimate <= plan.length.upper);
    oracle.offsets.forEach((o, k) => assert.ok(Math.hypot(plan.offsets[k + 1][0] - o.offset[0], plan.offsets[k + 1][1] - o.offset[1]) <= 2.5e-8 + o.worldEuclideanResidualUpper));
    assert.deepEqual(raw, before); assert.deepEqual(curveCutOffsets(raw, 10, 3, 10000, fail), plan.offsets);
  }
  const p = planCurveFeaturePatternPath(path(), 10, 3); assert.ok(p.offsets[1][1] < 2); // A chord approximation would have y=10/sqrt(2).
});

test('quadratic cut: asymmetric fixed tool corners, names, mass and editable native round trip', () => {
  for (const oracle of [quadraticOracle[0], quadraticOracle[2]]) {
    const raw = path(oracle.points), original = seed(), before = structuredClone(original), model = part('curved cut', original).curveFeaturePattern({ path: raw, spacing: 10, count: 3 });
    const out = evaluateCadPart(model.doc), check = output => {
      assert.equal(output.outputs.length, 1); const body = output.outputs[0], mass = massPropertiesOf(body, 1), report = checkBrep(body.brep, { strict: true });
      assert.equal(report.valid, true, report.issues.join('\n')); assert.equal(body.bodyCount, 1); assert.ok(body.brep.shells.every(s => s.closed));
      assert.ok(Math.abs(mass.volume - 23550) <= 1e-7);
      mass.centroid.forEach((x, k) => assert.ok(Math.abs(x - oracle.stockMinusThreeCutsGuide.centroid[k]) <= 1e-9));
      const names = body.brep.faces.map(f => f.name); assert.equal(new Set(names).size, names.length);
      const offsets = [[0, 0], ...oracle.offsets.map(o => o.offset)];
      offsets.forEach(([dx, dy], k) => {
        for (let side = 0; side < 4; side++) assert.ok(names.includes(`tool.side${side}${k ? `@${k}` : ''}`));
        for (const x of [7 + dx, 10 + dx]) for (const y of [6 + dy, 11 + dy]) for (const z of [0, 10]) assert.ok(body.brep.vertices.some(v => Math.hypot(v.point[0] - x, v.point[1] - y, v.point[2] - z) <= 4e-8));
      }); return names.sort();
    };
    const names = check(out), back = loadCadPart(saveCadPart(out)); assert.deepEqual(back.document, out.document); assert.deepEqual(check(back), names); assert.deepEqual(original, before);
  }
});

test('quadratic cut: represented translation, constant nonzero Z and nonunit clamped domain preserve offsets', () => {
  const initial = path(), base = planCurveFeaturePatternPath(initial, 10, 3), shifted = path([[3.25, -7.5], [23.25, -7.5], [23.25, 12.5]], 17.25);
  shifted.knots = [-2, -2, -2, 7.25, 7.25, 7.25]; assert.deepEqual(planCurveFeaturePatternPath(shifted, 10, 3).offsets, base.offsets);
  const large = path([[0, 0], [10000, 0], [10000, 10000]]); const early = planCurveFeaturePatternPath(large, 10, 3);
  assert.equal(early.offsets.length, 3); assert.ok(early.length.upper - early.length.lower > 1e-7); // Tail precision is not required for early targets.
});

test('quadratic cut: count one validates geometry; signed spacing and endpoint uncertainty fail atomically', () => {
  const raw = path(), before = structuredClone(raw); assert.deepEqual(planCurveFeaturePatternPath(raw, 10000, 1).offsets, [[0, 0, 0]]);
  for (const spacing of [0, -1, NaN, Infinity, 10001]) refused(() => planCurveFeaturePatternPath(raw, spacing, 3));
  for (const count of [0, 1.5, 65]) refused(() => planCurveFeaturePatternPath(raw, 1, count));
  refused(() => planCurveFeaturePatternPath(raw, 17, 3));
  refused(() => planCurveFeaturePatternPath(raw, 32.46450480280461, 2)); // An uncertified near-endpoint Number must not clamp.
  assert.deepEqual(raw, before); assert.equal(planCurveFeaturePatternPath(raw, 10, 3).offsets.length, 3);
});

test('quadratic cut: cusp, collinear nonmidpoint, rational, curved multispan and varying Z remain refused', () => {
  const variants = [path([[0, 0], [20, 0], [0, 0]]), path([[0, 0], [0, 0], [20, 0]]), path([[0, 0], [3, 0], [20, 0]]), { ...path(), weights: [1, .5, 1] }, { ...path(), controlPoints: [[0, 0, 0], [20, 0, 1], [20, 20, 0]] }, { degree: 2, knots: [0, 0, 0, 1, 1, 2, 2, 2], controlPoints: [[0, 0, 0], [20, 0, 0], [20, 20, 0], [30, 20, 0], [40, 20, 0]], weights: [1, 1, 1, 1, 1] }];
  for (const raw of variants) { const before = structuredClone(raw); refused(() => planCurveFeaturePatternPath(raw, 1, 1)); assert.deepEqual(raw, before); }
});

test('quadratic cut: owned plain numeric descriptors reject getters, sparse arrays and unknown frame fields', () => {
  let called = 0; const getter = () => { called++; throw Error('getter must not execute'); };
  for (const raw of [Object.defineProperty(path(), 'degree', { get: getter }), Object.defineProperty(path(), 'controlPoints', { get: getter }), { ...path(), frame: {} }, { ...path(), weights: [1, , 1] }, { ...path(), extra: 0 }]) refused(() => planCurveFeaturePatternPath(raw, 10, 3));
  const nested = path(); Object.defineProperty(nested.controlPoints[1], '0', { get: getter }); refused(() => planCurveFeaturePatternPath(nested, 10, 3));
  assert.equal(called, 0); const raw = path(), first = planCurveFeaturePatternPath(raw, 10, 3); raw.controlPoints[1][0] = 18; assert.notDeepEqual(planCurveFeaturePatternPath(raw, 10, 3).offsets, first.offsets);
});

test('quadratic cut: legacy query gives genuine norm bounds while preserving old Number admission and offsets', () => {
  const raw = { degree: 1, knots: [0, 0, 1, 2, 2], controlPoints: [[0, 0, 0], [1, 0, 0], [1, .1, 0]], weights: [1, 1, 1] };
  const p = planCurveFeaturePatternPath(raw, 1.1, 2); assert.deepEqual(p.offsets, [[0, 0, 0], [1, .1, 0]]); assert.equal(p.length.estimate, 1.1); assert.ok(p.length.lower <= 1.1 && p.length.upper >= 1.1);
  refused(() => planCurveFeaturePatternPath(raw, 1.1000000000000003, 2));
  const diagonal = { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [1, 1, 0]], weights: [1, 1] }, d = planCurveFeaturePatternPath(diagonal, 1, 2); assert.ok(d.length.lower ** 2 <= 2 && d.length.upper ** 2 >= 2); assert.equal(d.length.estimate, Math.SQRT2);
});

test('quadratic cut: scalar directed conversion covers signed underflow, ties, carry and the same pre-operation budget', () => {
  const w = new QuadraticCutWork(fail);
  assert.equal(w.number({ n: (1n << 53n) + 1n, e: -53 }), 1); assert.equal(w.number({ n: (1n << 53n) + 3n, e: -53 }), 1 + 2 ** -51);
  assert.equal(w.number({ n: (1n << 54n) - 1n, e: -53 }), 2);
  assert.equal(w.number({ n: 1n, e: -1075 }), 0); assert.ok(Object.is(w.number({ n: -1n, e: -1075 }), -0)); assert.ok(Object.is(w.number({ n: -1n, e: -1075 }, 'up'), -0));
  assert.equal(w.number({ n: 1n, e: -1075 }, 'up'), Number.MIN_VALUE); assert.equal(w.number({ n: -1n, e: -1075 }, 'down'), -Number.MIN_VALUE);
  const exhausted = new QuadraticCutWork(fail); exhausted.take(200000); assert.throws(() => exhausted.number({ n: 1n, e: 0 }), /budget/); assert.equal(exhausted.counts.operations, 200000);
});

test('quadratic cut: all63 added ordinary placements share one bounded work owner', () => {
  const result = planQuadraticCut(path().controlPoints, .5, 64, 10000, fail);
  assert.equal(result.offsets.length, 64); assert.ok(result.work.operations <= 200000); assert.ok(result.work.maximumIntegerBits <= 8192); assert.ok(result.work.speedEvaluations <= 16384); assert.ok(result.work.subdivisions <= 512); assert.ok(result.work.integrationDepth <= 16);
  assert.equal(planCurveFeaturePatternPath(path(), .5, 64).offsets.length, 64);
});


test('quadratic cut: legacy63-pole trailing-zero normalization stays outside the charged query path', () => {
  const raw = { degree: 2, controlPoints: Array.from({ length: 63 }, (_, i) => [i / 2, .5, .5]), weights: Array(63).fill(1), knots: [0, 0, 0] };
  for (let i = 1; i < 31; i++) raw.knots.push(i, i); raw.knots.push(31, 31, 31);
  const before = structuredClone(raw), result = planCurveFeaturePatternPath(raw, .25, 64);
  assert.equal(result.length.estimate, 31); assert.ok(result.length.lower <= 31 && result.length.upper >= 31);
  assert.deepEqual(result.offsets, Array.from({ length: 64 }, (_, i) => [i / 4, 0, 0]));
  assert.deepEqual(result.offsets, curveCutOffsets(raw, .25, 64, 10000, fail)); assert.deepEqual(raw, before);
  const rational = { ...path([[0, 0], [10, 0], [20, 0]]), weights: [1, 2, 1] }; refused(() => planCurveFeaturePatternPath(rational, 1, 2));
  const nonC0 = { degree: 2, knots: [0, 0, 0, 1, 2, 3, 3, 3], controlPoints: [[0, 0, 0], [5, 0, 0], [10, 0, 0], [15, 0, 0], [20, 0, 0]], weights: [1, 1, 1, 1, 1] };
  refused(() => planCurveFeaturePatternPath(nonC0, 1, 2));
});

test('quadratic cut: out-of-range numeric array keys are unknown fields, including accessors', () => {
  let calls = 0;
  for (const property of ['4294967295', '9007199254740993', '99999999999999999999999999999']) {
    for (const field of ['knots', 'weights', 'controlPoints']) {
      const raw = path(); Object.defineProperty(raw[field], property, { get: () => { calls++; return 1; } });
      refused(() => planCurveFeaturePatternPath(raw, 10, 3));
    }
    const raw = path(); Object.defineProperty(raw.controlPoints[1], property, { value: 0 }); refused(() => planCurveFeaturePatternPath(raw, 10, 3));
  }
  assert.equal(calls, 0);
});

test('quadratic cut: small signed reflections and XY swap respect independent certified placement balls', () => {
  const source = quadraticOracle[1], scale = .125;
  for (const transform of [([x, y]) => [-x, y], ([x, y]) => [y, x], ([x, y]) => [-y, -x]]) {
    const points = source.points.map(p => transform(p).map(x => x * scale)), result = planCurveFeaturePatternPath(path(points, -.5), 10 * scale, 3);
    source.offsets.forEach((value, index) => {
      const expected = transform(value.offset).map(x => x * scale);
      assert.ok(Math.hypot(result.offsets[index + 1][0] - expected[0], result.offsets[index + 1][1] - expected[1]) <= 2.5e-8 + value.worldEuclideanResidualUpper * scale);
    });
    assert.ok(result.length.lower <= source.totalLength[1] * scale && result.length.upper >= source.totalLength[0] * scale);
  }
});

test('canonical quarter arc: fixed-orientation translations agree with the independent circle law', () => {
  const quarter = { ...path(), weights: [1, Math.SQRT1_2, 1] };
  const cases = [
    { raw: quarter, radius: 20, sign: 1, swap: false },
    { raw: { ...quarter, controlPoints: [[30, 40, 2], [30, 20, 2], [10, 20, 2]] }, radius: 20, sign: -1, swap: true },
    { raw: { ...quarter, controlPoints: [[0, 0, 0], [10000, 0, 0], [10000, 10000, 0]] }, radius: 10000, sign: 1, swap: false },
  ];
  for (const { raw, radius, sign, swap } of cases) {
    const original = structuredClone(raw), spacing = radius / 64;
    const plan = planCurveFeaturePatternPath(raw, spacing, 64);
    assert.ok(plan.length.lower <= Math.PI * radius / 2 && plan.length.upper >= Math.PI * radius / 2);
    assert.deepEqual(curveCutOffsets(raw, spacing, 64, 10000, fail), plan.offsets);
    assert.deepEqual(curveCutOffsets(raw, spacing, 64, 10000, fail, 'prior-xy-linear'), plan.offsets);
    plan.offsets.forEach(([x, y, z], i) => {
      const angle = i * spacing / radius;
      const u = sign * radius * Math.sin(angle), v = sign * radius * (1 - Math.cos(angle));
      assert.ok(Math.hypot(x - (swap ? v : u), y - (swap ? u : v), z) < 1e-9);
    });
    assert.deepEqual(raw, original);
  }
});

test('canonical quarter arc: close-to-end and malformed rational shapes remain refused', () => {
  const quarter = { ...path(), weights: [1, Math.SQRT1_2, 1] };
  assert.deepEqual(planCurveFeaturePatternPath(quarter, 10000, 1).offsets, [[0, 0, 0]]);
  assert.equal(planCurveFeaturePatternPath(quarter, 31.41592653588, 2).offsets.length, 2);
  refused(() => planCurveFeaturePatternPath(quarter, 10 * Math.PI, 2));
  refused(() => planCurveFeaturePatternPath(quarter, 16, 3));
  for (const raw of [
    { ...quarter, weights: [1.000001, Math.SQRT1_2, 1] },
    { ...quarter, weights: [1, 0.5, 1] },
    { ...quarter, weights: [1, 0.75, 1] },
    { ...quarter, controlPoints: [[0, 0, 0], [20, 0, 0], [20, 15, 0]] },
    { ...quarter, knots: [0, 0, 0.25, 1, 1, 1] },
  ]) refused(() => planCurveFeaturePatternPath(raw, 10, 1));
});

test('general rational circular arcs (arbitrary central angle, rotated, multi-span, tilted 3D) place cuts by exact arc length', () => {
  const makeArcPath = (radius, startDeg, sweepDeg, origin = [0, 0, 0], xAxis = [1, 0, 0], yAxis = [0, 1, 0]) => {
    const start = startDeg * Math.PI / 180, sweep = sweepDeg * Math.PI / 180;
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
    const d = sweep / n, w = Math.cos(d / 2), rMid = radius / w;
    const to3 = (ang, r) => {
      const lx = r * Math.cos(ang), ly = r * Math.sin(ang);
      return [origin[0] + lx * xAxis[0] + ly * yAxis[0], origin[1] + lx * xAxis[1] + ly * yAxis[1], origin[2] + lx * xAxis[2] + ly * yAxis[2]];
    };
    const controlPoints = [to3(start, radius)], weights = [1], knots = [0, 0, 0];
    for (let k = 0; k < n; k++) {
      const a = start + k * d, b = a + d;
      controlPoints.push(to3(0.5 * (a + b), rMid), to3(b, radius));
      weights.push(w, 1);
      if (k === n - 1) knots.push(k + 1, k + 1, k + 1); else knots.push(k + 1, k + 1);
    }
    return { degree: 2, knots, controlPoints, weights };
  };

  // 1) Single-span 60° arc (R = 34.3 mm, w1 = cos(30°) ≠ √2/2)
  const arc60 = makeArcPath(34.3, 15, 60);
  const plan60 = planCurveFeaturePatternPath(arc60, 10, 4);
  const expectedLen60 = 34.3 * (Math.PI / 3);
  assert.ok(Math.abs(plan60.length.estimate - expectedLen60) <= 1e-9);
  for (let k = 0; k < 4; k++) {
    const a0 = 15 * Math.PI / 180, ak = a0 + (k * 10) / 34.3;
    const ex = 34.3 * (Math.cos(ak) - Math.cos(a0)), ey = 34.3 * (Math.sin(ak) - Math.sin(a0));
    assert.ok(Math.hypot(plan60.offsets[k][0] - ex, plan60.offsets[k][1] - ey, plan60.offsets[k][2]) <= 1e-9);
  }
  refused(() => planCurveFeaturePatternPath(arc60, 15, 4)); // 45 > 35.918

  // 2) Multi-span 150° arc (2 spans of 75°, w1 = cos(37.5°)) & 240° arc (3 spans of 80°)
  for (const [radius, sweepDeg, spacing, count] of [[25, 150, 15, 5], [20, 240, 20, 5]]) {
    const raw = makeArcPath(radius, -30, sweepDeg);
    const plan = planCurveFeaturePatternPath(raw, spacing, count);
    const expectedLen = radius * (sweepDeg * Math.PI / 180);
    assert.ok(Math.abs(plan.length.estimate - expectedLen) <= 1e-9);
    const a0 = -30 * Math.PI / 180;
    for (let k = 0; k < count; k++) {
      const ak = a0 + (k * spacing) / radius;
      const ex = radius * (Math.cos(ak) - Math.cos(a0)), ey = radius * (Math.sin(ak) - Math.sin(a0));
      assert.ok(Math.hypot(plan.offsets[k][0] - ex, plan.offsets[k][1] - ey, plan.offsets[k][2]) <= 1e-9);
    }
  }

  // 3) Rotated 90° arc (Pythagorean 3-4-5 frame, radius 20)
  const rot90 = { degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [16, 12, 0], [4, 28, 0]], weights: [1, Math.SQRT1_2, 1] };
  const planRot = planCurveFeaturePatternPath(rot90, 10, 4);
  assert.ok(Math.abs(planRot.length.estimate - 10 * Math.PI) <= 1e-9);
  assert.equal(planRot.offsets.length, 4);

  // 4) Tilted / off-origin 3D plane circular arc (normal = [-0.8, 0, 0.6], xAxis = [0.6, 0, 0.8], yAxis = [0, 1, 0])
  const tilted = makeArcPath(30, 0, 120, [10, -5, 12], [0.6, 0, 0.8], [0, 1, 0]);
  const planTilted = planCurveFeaturePatternPath(tilted, 15, 4);
  assert.ok(Math.abs(planTilted.length.estimate - 30 * (2 * Math.PI / 3)) <= 1e-9);
  for (let k = 0; k < 4; k++) {
    const a = (k * 15) / 30;
    const lx = 30 * (Math.cos(a) - 1), ly = 30 * Math.sin(a);
    const ex = lx * 0.6, ey = ly, ez = lx * 0.8;
    assert.ok(Math.hypot(planTilted.offsets[k][0] - ex, planTilted.offsets[k][1] - ey, planTilted.offsets[k][2] - ez) <= 1e-9);
  }

  // 5) Mixed straight + circular arc multi-span path
  const mixed = {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 2],
    controlPoints: [[0, 0, 0], [5, 0, 0], [10, 0, 0], [20, 0, 0], [20, 10, 0]],
    weights: [1, 1, 1, Math.SQRT1_2, 1],
  };
  const planMixed = planCurveFeaturePatternPath(mixed, 10, 3);
  assert.ok(Math.abs(planMixed.length.estimate - (10 + 5 * Math.PI)) <= 1e-9);
  assert.ok(Math.hypot(planMixed.offsets[1][0] - 10, planMixed.offsets[1][1]) <= 1e-9);
  const a2 = 10 / 10;
  assert.ok(Math.hypot(planMixed.offsets[2][0] - (10 + 10 * Math.sin(a2)), planMixed.offsets[2][1] - (10 * (1 - Math.cos(a2)))) <= 1e-9);

  // 6) End-to-end solid evaluation on a 60° arc
  const model = part('arc60 cut', seed()).curveFeaturePattern({ path: makeArcPath(20, 0, 60), spacing: 8, count: 3 });
  const out = evaluateCadPart(model.doc);
  assert.equal(out.outputs.length, 1);
  const report = checkBrep(out.outputs[0].brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('\n'));
  assert.ok(Math.abs(massPropertiesOf(out.outputs[0], 1).volume - (24000 - 3 * 3 * 5 * 10)) <= 1e-7);

  // 7) Closed 360° circular arc and kernel sketch reference are refused
  const closed360 = makeArcPath(20, 0, 360);
  refused(() => planCurveFeaturePatternPath(closed360, 10, 2));
  assert.throws(() => curveCutOffsets({ sketch: 0 }, 10, 2, 10000, fail), /direct or sketch references require cad-model/);
});
