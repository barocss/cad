import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSurfaceContinuity,
  boundaryFillSolid,
  BoundaryFillError,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  extrudeProfileWithHoles,
  healBrep,
  inspectBoundaryFillCells,
  loftSurfaceSheet,
  offsetCavity,
  shellSolidResilient,
  trimSurfaceSheet,
} from '../dist/index.js';
import { createBoxBrep, part, Plane, sketch } from '../dist/api/index.js';
import * as asm from '../dist/assembly/index.js';

test('#4357: offsetCavity on R=15 sphere with thin wall t=0.01 and t=0.001 succeeds rapidly without OOM', () => {
  const sphere = evaluateCadPart(
    part('s')
      .revolve(sketch().moveTo([0, -15]).arcTo([0, 15], { center: [0, 0] }).close(), { axis: 'y' })
      .doc,
  ).outputs[0].brep;

  for (const t of [0.01, 0.001]) {
    const t0 = performance.now();
    const { cavity } = offsetCavity(sphere, t, `cav_${t}`);
    const dt = performance.now() - t0;
    assert.ok(dt < 5000, `t=${t} took ${dt.toFixed(0)}ms (expected < 5000ms)`);
    assert.equal(checkBrep(cavity, { strict: true }).valid, true);
    const expectedVol = (4 / 3) * Math.PI * (15 - t) ** 3;
    const vol = brepMassProperties(cavity, 1).volume;
    assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-4, `t=${t} vol=${vol} vs ${expectedVol}`);
  }
});

test('#4360: trimSurfaceSheet at default tolerance fits curved NURBS plane intersection without LS knot collapse', () => {
  const c0 = {
    kind: 'curve',
    id: 'arch0',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0, 0], [15, 0, 16], [30, 0, 0]],
    weights: [1, 1, 1],
  };
  const c1 = {
    kind: 'curve',
    id: 'arch1',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 20, 0], [15, 20, 16], [30, 20, 0]],
    weights: [1, 1, 1],
  };
  const arch = loftSurfaceSheet({ id: 'arch', sections: [[c0], [c1]] }).brep;
  const trimmed = trimSurfaceSheet({
    id: 'arch_trim',
    target: arch,
    tool: { kind: 'plane', origin: [15, 10, 0], normal: [1, 0.3, 0] },
    keep: 'positive',
  });
  const chk = checkBrep(trimmed.brep, { strict: true });
  assert.equal(chk.valid, true, `strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
  assert.ok(trimmed.brep.faces.length >= 1);
});

test('#4346: analyzeSurfaceContinuity computes conormal curvature invariant to 45-deg sheared parameterization', () => {
  const makePatch = (id, fn) => ({
    id,
    kind: 'surface',
    degreeU: 3,
    degreeV: 3,
    knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: Array.from({ length: 4 }, (_, i) => Array.from({ length: 4 }, (_, j) => fn(i, j))),
    weights: Array.from({ length: 4 }, () => [1, 1, 1, 1]),
  });

  // Same paraboloid z = 0.05 * x^2: sA orthogonal, sB 45° sheared (y = 10v + 10u)
  const sA = makePatch('sA', (i, j) => [-10 + (10 * i) / 3, (10 * j) / 3, [5, 5 / 3, 0, 0][i]]);
  const sB = makePatch('sB', (i, j) => [(10 * i) / 3, (10 * j) / 3 + (10 * i) / 3, [0, 0, 5 / 3, 5][i]]);

  const rep = analyzeSurfaceContinuity(sA, sB, { edgeA: 'u1', edgeB: 'u0', samples: 11 });
  assert.equal(rep.achievedOrder, 'G3', `expected G3, got ${rep.achievedOrder} (maxCurvDiff=${rep.maxNormalCurvatureDiffPerMM})`);
  assert.ok(rep.maxNormalCurvatureDiffPerMM < 1e-8, `maxNormalCurvatureDiffPerMM=${rep.maxNormalCurvatureDiffPerMM}`);
});

test('#4356: solveAssembly preserves initial relative spin/offset on free revolute/slider mates across ±90° slider-crank', () => {
  const a = asm.createAssembly('sc')
    .addPart('frame', createBoxBrep(120, 10, 10, { origin: [-10, -20, -10] }), { fixed: true })
    .addPart('crank', createBoxBrep(30, 6, 4, { origin: [0, -3, 0] }), { fixed: false, transform: { position: [0, 0, 0], rotationDeg: [0, 0, 85] } })
    .addPart('rod', createBoxBrep(80, 6, 4, { origin: [0, -3, 0] }), { fixed: false, transform: { position: [2, 29.8, 4], rotationDeg: [0, 0, -21] } })
    .addPart('piston', createBoxBrep(16, 12, 10, { origin: [-8, -6, 0] }), { fixed: false, transform: { position: [76, 0, 4] } })
    .addMate({ id: 'j_crank', kind: 'revolute', targetA: { part: 'frame', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] }, targetB: { part: 'crank', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] }, orientation: 'aligned' })
    .addMate({ id: 'j_pin1', kind: 'revolute', targetA: { part: 'crank', origin: [30, 0, 4], axis: [0, 0, 1], xAxis: [1, 0, 0] }, targetB: { part: 'rod', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] }, orientation: 'aligned' })
    .addMate({ id: 'j_pin2', kind: 'revolute', targetA: { part: 'rod', origin: [80, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] }, targetB: { part: 'piston', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] }, orientation: 'aligned' })
    .addMate({ id: 'j_slide', kind: 'slider', targetA: { part: 'frame', origin: [0, 0, 4], axis: [1, 0, 0], xAxis: [0, 1, 0] }, targetB: { part: 'piston', origin: [0, 0, 0], axis: [1, 0, 0], xAxis: [0, 1, 0] }, orientation: 'aligned' });

  for (const deg of [89, 90, 91]) {
    const s = asm.solveAssembly(a, { drives: { j_crank: deg } });
    assert.equal(s.ok, true, `deg=${deg} failed: status=${s.status} residual=${s.residualMm}`);
    assert.ok(s.poses.piston.position[0] > 70, `deg=${deg} piston flipped branch to ${s.poses.piston.position[0]}`);
    assert.ok(Math.abs(s.poses.rod.position[2] - 4) < 1e-2, `deg=${deg} rod Z drifted to ${s.poses.rod.position[2]}`);
  }
});

test('#4336: boundaryFillSolid refuses checkerboard diagonal cells sharing a non-manifold edge', () => {
  const pts = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
  const box = extrudeProfileWithHoles({
    id: 'box',
    outer: pts.map((p, i) => ({ kind: 'line', start: p, end: pts[(i + 1) % 4] })),
    height: 20,
    z0: -10,
  });
  const inputs = [
    { kind: 'brep', brep: box },
    { kind: 'plane', origin: [0, 0, 0], normal: [1, 0, 0] },
    { kind: 'plane', origin: [0, 0, 0], normal: [0, 1, 0] },
  ];
  const cells = inspectBoundaryFillCells(inputs);
  const q1 = cells.findIndex(c => c.centroid[0] > 0 && c.centroid[1] > 0);
  const q3 = cells.findIndex(c => c.centroid[0] < 0 && c.centroid[1] < 0);
  assert.ok(q1 >= 0 && q3 >= 0);

  assert.throws(
    () => boundaryFillSolid(inputs, { indices: [q1, q3] }),
    err => err instanceof BoundaryFillError && err.code === 'GEOMETRY' && /non-manifold edge/i.test(err.message),
  );
});

test('#4324: healBrep merges coincident split vertices and snaps drifted vertices back to curve endpoints', () => {
  const orig = evaluateCadPart(part('b').box({ w: 40, d: 30, h: 20 }).doc).outputs[0].brep;

  // (A) Coincident split vertex on one edge endpoint
  const d = JSON.parse(JSON.stringify(orig));
  const edge = d.edges[0];
  const vid = edge.vertices[0];
  const src = d.vertices.find(v => v.id === vid);
  d.vertices.push({ id: `${vid}_split`, point: [...src.point], tolerance: src.tolerance });
  edge.vertices = [`${vid}_split`, edge.vertices[1]];
  assert.equal(checkBrep(d, { strict: true }).valid, false);
  const hA = healBrep(d);
  assert.ok(hA.mergedVertices.length >= 1, 'expected coincident split vertex merged');
  assert.equal(checkBrep(hA.brep, { strict: true }).valid, true);

  // (B) Drifted vertex 1e-4 mm off its incident curve endpoints
  const d2 = JSON.parse(JSON.stringify(orig));
  d2.vertices[0].point = [d2.vertices[0].point[0] + 1e-4, d2.vertices[0].point[1], d2.vertices[0].point[2]];
  assert.equal(checkBrep(d2, { strict: true }).valid, false);
  const hB = healBrep(d2);
  assert.equal(hB.checkReport.valid, true);
  assert.equal(checkBrep(hB.brep, { strict: true }).valid, true);
});

test('#4345: shellSolidResilient respects time budget on variable-radius filleted L-bracket without blocking', () => {
  const lSk = sketch(Plane.xy)
    .moveTo([0, 0]).lineTo([40, 0]).lineTo([40, 12]).lineTo([12, 12]).lineTo([12, 40]).lineTo([0, 40]).close();
  const lPart = part().extrude(lSk, { h: 20 });
  const longTop = lPart.edges().atZ(20).longest().first().list()[0].names[0];
  const pVar = lPart.fillet(q => q.edges().where(e => e.names[0] === longTop), { radius: 1, endRadius: 4 });
  const vBrep = evaluateCadPart(pVar.doc).outputs[0].brep;

  const t0 = performance.now();
  try {
    const res = shellSolidResilient(vBrep, { thicknessMM: 0.5, openFaces: ['extrude1.bottom'], id: 'shResVarL' });
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  } catch (err) {
    assert.ok(/budget|SHELL_WALL_UNION|CAPABILITY|GEOMETRY/i.test(err?.message ?? ''), `unexpected error: ${err?.message}`);
  }
  const dt = performance.now() - t0;
  assert.ok(dt < 20_000, `shellSolidResilient blocked for ${Math.round(dt)}ms (expected < 20s)`);
});
