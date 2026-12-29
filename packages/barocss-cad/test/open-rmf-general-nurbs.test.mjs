import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties, CadPartError, checkBrep, evaluateCadPart, evaluateSurfaceD1,
  loadCadPart, saveCadPart, surfaceDomain,
} from '../dist/index.js';
import { dot, len, scale, sub } from '../dist/core/vec3.js';
import { document, measureDSection, measureDSectionSplit, reference, sides } from './helpers/open-rmf-spline-oracle.mjs';

// Independent arbitrary-degree homogeneous de Boor evaluator for degree 3–5 NURBS rails.
function deBoorAny({ points, knots, degree }, t, before) {
  const last = points.length - 1;
  let span = degree;
  while (span < last && (t > knots[span + 1] || (!before && t === knots[span + 1]))) span++;
  const local = points.slice(span - degree, span + 1);
  for (let r = 1; r <= degree; r++) for (let j = degree; j >= r; j--) {
    const i = span - degree + j, alpha = (t - knots[i]) / (knots[i + degree + 1 - r] - knots[i]);
    local[j] = local[j - 1].map((x, k) => (1 - alpha) * x + alpha * local[j][k]);
  }
  return local[degree];
}

function differentiateAny({ points, knots, degree }) {
  return {
    degree: degree - 1,
    knots: knots.slice(1, -1),
    points: points.slice(1).map((p, i) =>
      p.map((x, axis) => degree * (x - points[i][axis]) / (knots[i + degree + 1] - knots[i + 1]))),
  };
}

function generalReference(path) {
  const curve = {
    knots: path.knots,
    degree: path.degree,
    points: path.controlPoints.map((p, i) => [...scale(p, path.weights[i]), path.weights[i]]),
  };
  const first = differentiateAny(curve), second = differentiateAny(first);
  function at(t, before = false) {
    const p = deBoorAny(curve, t, before), d = deBoorAny(first, t, before), e = deBoorAny(second, t, before);
    const center = scale(p.slice(0, 3), 1 / p[3]);
    const velocity = scale(sub(d.slice(0, 3), scale(center, d[3])), 1 / p[3]);
    const acceleration = scale(sub(sub(e.slice(0, 3), scale(center, e[3])), scale(velocity, 2 * d[3])), 1 / p[3]);
    const speed = len(velocity), tangent = scale(velocity, 1 / speed);
    const turn = scale(sub(acceleration, scale(tangent, dot(acceleration, tangent))), 1 / speed);
    return { center, velocity, acceleration, speed, tangent, turn };
  }
  return { at, rate: (t, x, before) => { const { tangent, turn } = at(t, before); return scale(tangent, -dot(turn, x)); } };
}

function integrateLength(path) {
  const breaks = [...new Set(path.knots)];
  const { at } = generalReference(path);
  let lengthMM = 0;
  for (let s = 0; s + 1 < breaks.length; s++) {
    const start = breaks[s], end = breaks[s + 1], count = 1024, step = (end - start) / count;
    for (let i = 0; i <= count; i++) {
      const t = i === count ? end : start + i * step;
      const { speed } = at(t, i === count && s + 2 < breaks.length);
      lengthMM += speed * step / 3 * (i === 0 || i === count ? 1 : i % 2 ? 4 : 2);
    }
  }
  return lengthMM;
}

// ─── 1. All 10 four-span rational layouts with 7–9 interior entries (D2385) ───

const fourBreaks = [0, 4, 8, 12, 16], fourJoins = fourBreaks.slice(1, -1);
const highEntryLayouts = [
  // [3,3,1] permutations (7 entries)
  [3, 3, 1], [3, 1, 3], [1, 3, 3],
  // [3,2,2] permutations (7 entries)
  [3, 2, 2], [2, 3, 2], [2, 2, 3],
  // [3,3,2] permutations (8 entries)
  [3, 3, 2], [3, 2, 3], [2, 3, 3],
  // [3,3,3] (9 entries)
  [3, 3, 3],
];

function buildFourSpanRail(multiplicities) {
  const interior = fourJoins.flatMap((knot, idx) => Array(multiplicities[idx]).fill(knot));
  const poleCount = 4 + interior.length;
  // Build smooth progressive nonplanar poles; adjust each triple-knot successor for exact equal velocity.
  const controlPoints = Array.from({ length: poleCount }, (_, i) => [
    8 * i,
    Math.floor(i * i / 4),
    Math.floor(i * (i + 1) / 8),
  ]);
  const weights = Array(poleCount).fill(1);
  weights[0] = 17 / 16;
  weights[poleCount - 1] = 15 / 16;
  for (let idx = 0; idx < fourJoins.length; idx++) {
    if (multiplicities[idx] !== 3) continue;
    const pole = 1 + interior.lastIndexOf(fourJoins[idx]);
    // Equal adjacent span widths (4 and 4) and equal neighboring weights (1 and 1) -> symmetric displacement gives exact equal velocity.
    controlPoints[pole + 1] = controlPoints[pole].map((v, axis) => 2 * v - controlPoints[pole - 1][axis]);
  }
  return {
    degree: 3,
    controlPoints,
    knots: [0, 0, 0, 0, ...interior, 16, 16, 16, 16],
    weights,
  };
}

for (const mults of highEntryLayouts) {
  const label = `[${mults.join(',')}] (${mults.reduce((a, b) => a + b, 0)} interior entries)`;
  test(`four-span rational Sweep qualifies layout ${label}`, t => {
    const path = buildFourSpanRail(mults);
    const input = document(path);
    const original = JSON.stringify(input);
    const snapshot = evaluateCadPart(input);
    assert.equal(JSON.stringify(input), original);
    assert.deepEqual(snapshot.document.features[1].path, path);

    const [{ brep, sweepFit: fit }] = snapshot.outputs;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    const splitIndices = mults.flatMap((m, i) => m >= 2 ? [i] : []);
    const splits = splitIndices.map(i => fourJoins[i]);
    const simpleIdx = mults.findIndex(m => m === 1);
    const simple = simpleIdx >= 0 ? fourJoins[simpleIdx] : null;
    const expectedTopology = simple === null
      ? { bodies: 1, shells: 1, faces: 14, loops: 14, coedges: 54, edges: 27, vertices: 15 }
      : { bodies: 1, shells: 1, faces: 11, loops: 11, coedges: 42, edges: 21, vertices: 12 };
    assert.deepEqual(report.counts, expectedTopology);
    assert.equal(report.topology[0].genus, 0);

    // Verify exact shared section edges at every split knot.
    for (let i = 0; i < splits.length; i++) {
      const prefix = i === 0 ? 'w_beforeKnot_ende' : `w_betweenKnots${i}_ende`;
      const section = brep.edges.filter(edge => edge.id.startsWith(prefix));
      assert.equal(section.length, sides.length);
      for (const edge of section) {
        const uses = brep.coedges.filter(use => use.edge === edge.id);
        assert.equal(uses.length, 2);
        assert.notEqual(uses[0].sense, uses[1].sense);
        assert.equal(uses[0].twin, uses[1].id);
        assert.ok(uses.every(use => use.pcurve));
      }
    }

    const domains = [fourBreaks[0], ...splits, fourBreaks.at(-1)];
    const charts = domains.slice(1).map((end, i) => ({
      start: domains[i], end,
      walls: sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]#${i + 1}`).surface),
    }));
    for (const { start, end, walls } of charts) for (const wall of walls) {
      assert.deepEqual(surfaceDomain(wall).v, [start, end]);
      assert.ok(wall.controlPoints[0].length <= 16);
    }
    assert.equal(fit.sampleCount, 257);
    const spans = fourBreaks.slice(1).map((end, i) => ({
      start: fourBreaks[i], end,
      walls: charts.find(chart => chart.start <= fourBreaks[i] && end <= chart.end).walls,
    }));
    const { lengthMM, maxDeviation, joins: frames } = measureDSection(path, spans, fourJoins);
    assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ label, maxDeviation, fit }));
    const { at } = reference(path);
    for (let i = 0; i < fourJoins.length; i++) {
      const knot = fourJoins[i], left = at(knot, true), right = at(knot);
      assert.ok(len(sub(left.center, right.center)) < 1e-12 && len(sub(left.velocity, right.velocity)) < 1e-12);
      const splitRes = measureDSectionSplit(path, [spans[i].walls, spans[i + 1].walls], knot, frames.get(knot).x);
      assert.ok(splitRes.samePoints && splitRes.maxSlopeError < 0.15 && splitRes.maxNormalAngle < 1,
        JSON.stringify({ label, knot, splitRes }));
      if (knot === simple) {
        for (const wall of spans[i].walls) for (const u of [0, 0.5, 1]) {
          const before = evaluateSurfaceD1(wall, u, knot - 1e-6);
          const after = evaluateSurfaceD1(wall, u, knot + 1e-6);
          assert.ok(len(sub(before.dv, after.dv)) < 1e-4);
        }
      }
    }
    const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ label, expectedVolume, volume }));
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.document, snapshot.document);
    assert.deepEqual(reopened.outputs[0].brep, brep);
    assert.deepEqual(reopened.outputs[0].sweepFit, fit);
    t.diagnostic(JSON.stringify({ label, maxDeviation, expectedVolume, volume, fit }));
  });
}

// ─── 2. Three-span [3,3] (two triple knots) ───

test('three-span rational Sweep with two triple knots [3,3] shares both exact sections', t => {
  const path = {
    degree: 3,
    knots: [0, 0, 0, 0, 4, 4, 4, 8, 8, 8, 12, 12, 12, 12],
    controlPoints: [
      [0, 0, 0], [8, 0, 0], [16, 1, 0], [24, 3, 1],
      [32, 5, 2], [40, 7, 4], [48, 10, 7],
      [56, 13, 10], [64, 15, 12], [72, 18, 15],
    ],
    weights: [17 / 16, 1, 1, 1, 1, 1, 1, 1, 1, 15 / 16],
  };
  const snapshot = evaluateCadPart(document(path));
  const [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 11, loops: 11, coedges: 42, edges: 21, vertices: 12 });
  assert.equal(report.topology[0].genus, 0);
  const spans = [[0, 4], [4, 8], [8, 12]].map(([start, end], i) => ({
    start, end, walls: sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]#${i + 1}`).surface),
  }));
  const { lengthMM, maxDeviation } = measureDSection(path, spans, [4, 8]);
  assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
  const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
  t.diagnostic(JSON.stringify({ maxDeviation, expectedVolume, volume, fit }));
});

// ─── 3. Longer multi-span rational rails (5-span smooth, 6-span mixed knots, 8-span rational) ───

test('a 5-span smooth rational cubic rail sweeps cleanly within the 16-pole wall limit', t => {
  const path = {
    degree: 3,
    knots: [0, 0, 0, 0, 3, 6, 9, 12, 15, 15, 15, 15],
    controlPoints: [
      [0, 0, 0], [10, 0, 0], [20, 1.5, 0.5], [30, 3.5, 2],
      [40, 6, 4], [50, 8.5, 6.5], [60, 11.5, 9], [70, 14, 12],
    ],
    weights: [1, 15 / 16, 17 / 16, 1, 31 / 32, 33 / 32, 1, 1],
  };
  const snapshot = evaluateCadPart(document(path));
  const [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.equal(report.topology[0].genus, 0);
  const wallFaces = brep.faces.filter(face => face.name?.startsWith('w.side['));
  assert.equal(wallFaces.length % sides.length, 0);
  const carrierCount = wallFaces.length / sides.length;
  assert.equal(report.counts.faces, 2 + sides.length * carrierCount);
  assert.ok(brep.coedges.every(use => use.pcurve && use.twin));
  const charts = Array.from({ length: carrierCount }, (_, i) => {
    const walls = sides.map(tag => brep.faces.find(face =>
      face.name === (carrierCount === 1 ? `w.side[${tag}]` : `w.side[${tag}]#${i + 1}`)).surface);
    const [start, end] = surfaceDomain(walls[0]).v;
    for (const wall of walls) assert.ok(wall.controlPoints[0].length <= 16);
    return { start, end, walls };
  });
  const breaks = [0, 3, 6, 9, 12, 15];
  const spans = breaks.slice(1).map((end, i) => ({
    start: breaks[i], end,
    walls: charts.find(chart => chart.start <= breaks[i] && end <= chart.end).walls,
  }));
  const { lengthMM, maxDeviation } = measureDSection(path, spans, [3, 6, 9, 12]);
  assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, fit }));
  const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.outputs[0].brep, brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, fit);
  t.diagnostic(JSON.stringify({ carrierCount, maxDeviation, expectedVolume, volume, fit }));
});

test('a 6-span rational cubic rail with mixed double and simple knots sews exact shared sections', t => {
  // 6 spans: knots at 4 (simple), 8 (double), 12 (simple), 16 (double), 20 (simple) -> 3 wall charts
  const path = {
    degree: 3,
    knots: [0, 0, 0, 0, 4, 8, 8, 12, 16, 16, 20, 24, 24, 24, 24],
    controlPoints: [
      [0, 0, 0], [8, 0, 0], [16, 1, 0], [24, 2.5, 1],
      [32, 4, 2.5], [40, 6, 4], [48, 8, 6],
      [56, 10, 8], [64, 12.5, 10], [72, 15, 12.5], [80, 18, 15],
    ],
    weights: [1, 17 / 16, 1, 15 / 16, 1, 1, 33 / 32, 1, 31 / 32, 1, 1],
  };
  const snapshot = evaluateCadPart(document(path));
  const [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 11, loops: 11, coedges: 42, edges: 21, vertices: 12 });
  assert.equal(report.topology[0].genus, 0);
  const lengthMM = integrateLength(path);
  const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(expectedVolume - volume) < 0.01, JSON.stringify({ expectedVolume, volume }));
  assert.ok(fit.sampledDeviationMM <= fit.fitTargetMM, JSON.stringify(fit));
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.outputs[0].brep, brep);
  t.diagnostic(JSON.stringify({ expectedVolume, volume, fit }));
});

// ─── 4. General degree open NURBS rails (degree 4 quartic & degree 5 quintic) ───

test('a nonplanar rational degree-4 open NURBS rail sweeps a mixed line-and-arc section cleanly', t => {
  const path = {
    degree: 4,
    knots: [0, 0, 0, 0, 0, 4, 8, 8, 8, 8, 8],
    controlPoints: [
      [0, 0, 0], [12, 0, 0], [25, 3, 1], [38, 7, 4], [52, 11, 8], [66, 15, 12],
    ],
    weights: [1, 15 / 16, 17 / 16, 1, 31 / 32, 1],
  };
  const snapshot = evaluateCadPart(document(path));
  const [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(fit.sampledDeviationMM <= fit.fitTargetMM && fit.frameConvergenceMM <= fit.fitTargetMM / 16);
  const lengthMM = integrateLength(path);
  const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.outputs[0].brep, brep);
  t.diagnostic(JSON.stringify({ lengthMM, expectedVolume, volume, fit }));
});

test('a nonplanar rational degree-5 open NURBS rail sweeps a mixed line-and-arc section cleanly', t => {
  const path = {
    degree: 5,
    knots: [0, 0, 0, 0, 0, 0, 10, 10, 10, 10, 10, 10],
    controlPoints: [
      [0, 0, 0], [12, 0, 0], [24, 2, 0], [36, 5, 2], [48, 9, 5], [60, 13, 9],
    ],
    weights: [1, 17 / 16, 1, 15 / 16, 33 / 32, 1],
  };
  const snapshot = evaluateCadPart(document(path));
  const [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(fit.sampledDeviationMM <= fit.fitTargetMM && fit.frameConvergenceMM <= fit.fitTargetMM / 16);
  const lengthMM = integrateLength(path);
  const expectedVolume = lengthMM * Math.PI / 2, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(expectedVolume - volume) < 0.005, JSON.stringify({ expectedVolume, volume }));
  t.diagnostic(JSON.stringify({ lengthMM, expectedVolume, volume, fit }));
});

// ─── 5. General mixed line-and-arc profiles (rounded rect, stadium, 60° arc, concave CW fillet) ───

test('a 10x6 mm rounded rectangle (8 segments, non-dyadic UV) sweeps along a 5-span rational NURBS rail', t => {
  // 10 x 6 mm outer box with R2 corner fillets -> 4 lines + 4 quarter arcs = 8 segments
  const roundedRect = [
    { kind: 'line', start: [-3, -3] },
    { kind: 'arc', start: [3, -3], center: [3, -1], direction: 'ccw' },
    { kind: 'line', start: [5, -1] },
    { kind: 'arc', start: [5, 1], center: [3, 1], direction: 'ccw' },
    { kind: 'line', start: [3, 3] },
    { kind: 'arc', start: [-3, 3], center: [-3, 1], direction: 'ccw' },
    { kind: 'line', start: [-5, 1] },
    { kind: 'arc', start: [-5, -1], center: [-3, -1], direction: 'ccw' },
  ];
  const area = 10 * 6 - 4 * (4 - Math.PI); // 60 - 16 + 4*pi = 44 + 4*pi
  const path = {
    degree: 3,
    knots: [0, 0, 0, 0, 4, 8, 12, 16, 20, 20, 20, 20],
    controlPoints: [
      [0, 0, 0], [20, 0, 0], [40, 3, 1], [60, 7, 4],
      [80, 12, 8], [100, 17, 13], [120, 23, 18], [140, 28, 24],
    ],
    weights: [1, 15 / 16, 17 / 16, 1, 31 / 32, 33 / 32, 1, 1],
  };
  const part = document(path);
  part.features[0].segments = roundedRect;
  part.features[0].sideTags = { outer: ['bot', 'br', 'right', 'tr', 'top', 'tl', 'left', 'bl'] };
  const snapshot = evaluateCadPart(part);
  const [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  const wallFaces = brep.faces.filter(face => face.name?.startsWith('w.side['));
  assert.equal(wallFaces.length % 8, 0);
  assert.equal(report.counts.faces, 2 + wallFaces.length);
  assert.equal(report.topology[0].genus, 0);
  assert.ok(brep.coedges.every(use => use.pcurve && use.twin));
  assert.ok(wallFaces.every(face => face.surface.controlPoints[0].length <= 16));
  assert.ok(fit.sampledDeviationMM <= fit.fitTargetMM);
  const lengthMM = integrateLength(path);
  const expectedVolume = lengthMM * area, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(expectedVolume - volume) / expectedVolume < 1e-4, JSON.stringify({ expectedVolume, volume }));
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.outputs[0].brep, brep);
  t.diagnostic(JSON.stringify({ area, lengthMM, expectedVolume, volume, fit }));
});

test('a stadium/slot profile (non-dyadic UV 1/7) sweeps along a degree-4 rational open NURBS rail', t => {
  // Straight length 10 mm, R2 semicircles -> width 14, height 4 (u = 2/14 = 1/7)
  const slot = [
    { kind: 'line', start: [-5, -2] },
    { kind: 'arc', start: [5, -2], center: [5, 0], direction: 'ccw' },
    { kind: 'line', start: [5, 2] },
    { kind: 'arc', start: [-5, 2], center: [-5, 0], direction: 'ccw' },
  ];
  const area = 10 * 4 + Math.PI * 4;
  const path = {
    degree: 4,
    knots: [0, 0, 0, 0, 0, 10, 10, 10, 10, 10],
    controlPoints: [[0, 0, 0], [25, 0, 0], [50, 4, 2], [75, 10, 6], [100, 16, 12]],
    weights: [1, 17 / 16, 1, 15 / 16, 1],
  };
  const part = document(path);
  part.features[0].segments = slot;
  part.features[0].sideTags = { outer: ['bottom', 'rightArc', 'top', 'leftArc'] };
  const snapshot = evaluateCadPart(part);
  const [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
  assert.equal(report.topology[0].genus, 0);
  const lengthMM = integrateLength(path);
  const expectedVolume = lengthMM * area, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(expectedVolume - volume) / expectedVolume < 1e-4, JSON.stringify({ expectedVolume, volume }));
  t.diagnostic(JSON.stringify({ area, lengthMM, expectedVolume, volume, fit }));
});

test('a concave mixed profile with an inward CW circular fillet sweeps with exact outward volume', t => {
  // 4 x 4 square [-2,2]x[-2,2] with a CW semicircular scoop of radius 1 carved into the top edge (center [0, 2])
  // Area = 16 - pi/2
  const scooped = [
    { kind: 'line', start: [-2, -2] },
    { kind: 'line', start: [2, -2] },
    { kind: 'line', start: [2, 2] },
    { kind: 'arc', start: [1, 2], center: [0, 2], direction: 'cw' },
    { kind: 'line', start: [-1, 2] },
    { kind: 'line', start: [-2, 2] },
  ];
  const area = 16 - Math.PI / 2;
  const path = {
    degree: 3,
    knots: [0, 0, 0, 0, 5, 10, 10, 10, 10],
    controlPoints: [[0, 0, 0], [18, 0, 0], [36, 4, 2], [54, 9, 5], [72, 15, 10]],
    weights: [1, 15 / 16, 17 / 16, 1, 1],
  };
  const part = document(path);
  part.features[0].segments = scooped;
  part.features[0].sideTags = { outer: ['bot', 'right', 'topR', 'scoop', 'topL', 'left'] };
  const snapshot = evaluateCadPart(part);
  const [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
  assert.equal(report.topology[0].genus, 0);
  const lengthMM = integrateLength(path);
  const expectedVolume = lengthMM * area, volume = brepMassProperties(brep, 1).volume;
  assert.ok(volume > 0 && Math.abs(expectedVolume - volume) / expectedVolume < 1e-4,
    JSON.stringify({ expectedVolume, volume }));
  t.diagnostic(JSON.stringify({ area, lengthMM, expectedVolume, volume, fit }));
});

test('a teardrop profile with an obtuse join turn (> 90 deg) and arbitrary non-dyadic 240 deg arc sweeps cleanly', t => {
  // Circle of R=1 centered at (0,0) with tangent lines meeting at (-2, 0) (60 deg interior tip -> 120 deg exterior turn!)
  // Tangent points on unit circle: (-0.5, sqrt(3)/2) and (-0.5, -sqrt(3)/2)
  // Arc sweeps 240 deg CCW from (-0.5, -sqrt(3)/2) to (-0.5, sqrt(3)/2)
  const s3 = Math.sqrt(3) / 2;
  const teardrop = [
    { kind: 'line', start: [-2, 0] },
    { kind: 'arc', start: [-0.5, -s3], center: [0, 0], direction: 'ccw' },
    { kind: 'line', start: [-0.5, s3] },
  ];
  // Area = 2 * (0.5 * 1 * sqrt(3)) + (2/3) * pi * 1^2 = sqrt(3) + 2*pi/3
  const area = Math.sqrt(3) + 2 * Math.PI / 3;
  const path = {
    degree: 3,
    knots: [2, 2, 2, 2, 5, 5, 5, 5],
    controlPoints: [[0, 0, 0], [18, 0, 0], [36, 6, 2], [54, 10, 7]],
    weights: [1, 7 / 8, 9 / 8, 1],
  };
  const part = document(path);
  part.features[0].segments = teardrop;
  part.features[0].sideTags = { outer: ['lowerTangent', 'noseArc', 'upperTangent'] };
  const snapshot = evaluateCadPart(part);
  const [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.equal(report.topology[0].genus, 0);
  const lengthMM = integrateLength(path);
  const expectedVolume = lengthMM * area, volume = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(expectedVolume - volume) / expectedVolume < 1e-4, JSON.stringify({ expectedVolume, volume }));
  t.diagnostic(JSON.stringify({ area, lengthMM, expectedVolume, volume, fit }));
});

// ─── 6. Strict typed refusals across new rails & profiles ───

test('general open NURBS sweep enforces typed refusals for velocity mismatch, fold, clearance, self-intersection and segment limit', () => {
  // 1) Unequal velocity at a triple knot on [3,3,3]
  const threeTriples = buildFourSpanRail([3, 3, 3]);
  const badSpeed = { ...threeTriples, controlPoints: threeTriples.controlPoints.map((p, i) => i === 4 ? [p[0] + 1, p[1], p[2]] : p) };
  assert.throws(() => evaluateCadPart(document(badSpeed)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL' && /same velocity/.test(error.message));

  // 2) Initial physical curvature fold on a degree-4 rational rail
  const deg4Rail = {
    degree: 4,
    knots: [0, 0, 0, 0, 0, 10, 10, 10, 10, 10],
    controlPoints: [[0, 0, 0], [10, 0, 0], [20, 4, 1], [30, 9, 4], [40, 15, 8]],
    weights: [1, 1, 1, 1, 1],
  };
  assert.throws(() => evaluateCadPart(document(deg4Rail, 80)),
    error => error instanceof CadPartError && error.code === 'SWEEP_SELF_INTERSECTS');

  // 3) Whole-rail turn-back clearance refusal on a 5-span rational rail
  const turnBack5 = {
    degree: 3,
    knots: [0, 0, 0, 0, 3, 6, 9, 12, 15, 15, 15, 15],
    controlPoints: [
      [0, 0, 0], [10, 0, 0], [25, 4, 0], [38, 18, 2],
      [30, 38, 5], [14, 48, 7], [0, 48, 9], [-12, 46, 11],
    ],
    weights: [1, 15 / 16, 17 / 16, 1, 1, 1, 1, 1],
  };
  assert.throws(() => evaluateCadPart(document(turnBack5)),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_CLEARANCE');

  // 4) Self-intersecting mixed loop (bowtie with an arc)
  const bowtie = [
    { kind: 'line', start: [-1, -1] },
    { kind: 'line', start: [1, 1] },
    { kind: 'arc', start: [1, -1], center: [0, 0], direction: 'ccw' },
    { kind: 'line', start: [-1, 1] },
  ];
  const validRail = buildFourSpanRail([3, 3, 3]);
  const selfCross = document(validRail);
  selfCross.features[0].segments = bowtie;
  delete selfCross.features[0].sideTags;
  assert.throws(() => evaluateCadPart(selfCross),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_PROFILE');

  // 5) Over segment budget (> 64 segments)
  const sixtyFiveSegs = Array.from({ length: 65 }, (_, i) => {
    const a = (2 * Math.PI * i) / 65;
    const p = [2 * Math.cos(a), 2 * Math.sin(a)];
    return i === 0 ? { kind: 'arc', start: p, center: [0, 0], direction: 'ccw' } : { kind: 'line', start: p };
  });
  const tooMany = document(validRail);
  tooMany.features[0].segments = sixtyFiveSegs;
  delete tooMany.features[0].sideTags;
  assert.throws(() => evaluateCadPart(tooMany),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_PROFILE');
});

test('#5992 rational semicircular and major-arc rails support sectionLaw scale/twist with exact volumes and strict refusals', () => {
  const buildArcRail = (rBend, sweepRad, cw = false) => {
    const signedSweep = cw ? -sweepRad : sweepRad;
    const nArcs = Math.max(1, Math.ceil(sweepRad / (Math.PI / 2) - 1e-5));
    const dTheta = signedSweep / nArcs;
    const halfAbs = Math.abs(dTheta) * 0.5;
    const w1 = Math.cos(halfAbs);
    const rMid = rBend / w1;
    const wMid = (1 + 2 * w1) / 3;
    const denom = 1 + 2 * w1;
    const pts = [];
    const weights = [];
    const knots = [0, 0, 0, 0];
    for (let k = 0; k < nArcs; k++) {
      const th0 = k * dTheta;
      const th1 = (k + 1) * dTheta;
      const thMid = (k + 0.5) * dTheta;
      const q0 = [rBend * Math.cos(th0), 0, rBend * Math.sin(th0)];
      const q2 = [rBend * Math.cos(th1), 0, rBend * Math.sin(th1)];
      const q1 = [rMid * Math.cos(thMid), 0, rMid * Math.sin(thMid)];
      const c1 = [0, 1, 2].map(i => (q0[i] + 2 * w1 * q1[i]) / denom);
      const c2 = [0, 1, 2].map(i => (2 * w1 * q1[i] + q2[i]) / denom);
      if (k === 0) { pts.push(q0); weights.push(1); }
      pts.push(c1, c2, q2);
      weights.push(wMid, wMid, 1);
      const u = (k + 1) / nArcs;
      if (k < nArcs - 1) knots.push(u, u, u);
      else knots.push(1, 1, 1, 1);
    }
    return { degree: 3, knots, controlPoints: pts, weights };
  };
  const makeArcDoc = (path, radius, sectionLaw) => ({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius, plane: { origin: [30, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'w', kind: 'sweep-curve', sketch: 's', path, mode: 'exact', sectionLaw },
    ],
  });

  const rBend = 30;
  const semi = buildArcRail(rBend, Math.PI, false);
  const semiCw = buildArcRail(rBend, Math.PI, true);
  const major270 = buildArcRail(rBend, 1.5 * Math.PI, false);

  const outScale = evaluateCadPart(makeArcDoc(semi, 6, { scale: 0.6, twist: 0 })).outputs[0];
  assert.ok(checkBrep(outScale.brep, { strict: true }).valid);
  const expectedSemiScale = Math.PI * Math.PI * rBend * 36 * (1 + 0.6 + 0.36) / 3;
  assert.ok(Math.abs(brepMassProperties(outScale.brep, 1).volume - expectedSemiScale) / expectedSemiScale < 5e-4);

  const outCwTwist = evaluateCadPart(makeArcDoc(semiCw, 6, { scale: 0.6, twist: -90 })).outputs[0];
  assert.ok(checkBrep(outCwTwist.brep, { strict: true }).valid);
  assert.ok(Math.abs(brepMassProperties(outCwTwist.brep, 1).volume - brepMassProperties(outScale.brep, 1).volume) <= 1e-2);

  const outMajor = evaluateCadPart(makeArcDoc(major270, 5, { scale: 0.7, twist: 60 })).outputs[0];
  assert.ok(checkBrep(outMajor.brep, { strict: true }).valid);
  const expectedMajor = 1.5 * Math.PI * rBend * Math.PI * 25 * (1 + 0.7 + 0.49) / 3;
  assert.ok(Math.abs(brepMassProperties(outMajor.brep, 1).volume - expectedMajor) / expectedMajor < 5e-4);

  // Adversarial refusal 1: oversized profile radius crossing arc curvature center (r=32 > R=30)
  assert.throws(
    () => evaluateCadPart(makeArcDoc(semi, 32, { scale: 0.8, twist: 0 })),
    err => err instanceof CadPartError && (err.code === 'SWEEP_SELF_INTERSECTS' || err.code === 'OPEN_SWEEP_CLEARANCE'),
  );
  // Adversarial refusal 2: genuine C1 velocity discontinuity at rational join still refused with OPEN_SWEEP_RAIL
  const brokenJoin = { ...semi, weights: [1, 0.5, 0.5, 1, semi.weights[4], semi.weights[5], 1] };
  assert.throws(
    () => evaluateCadPart(makeArcDoc(brokenJoin, 6, { scale: 0.6, twist: 0 })),
    err => err instanceof CadPartError && err.code === 'OPEN_SWEEP_RAIL' && /same velocity/.test(err.message),
  );
});
