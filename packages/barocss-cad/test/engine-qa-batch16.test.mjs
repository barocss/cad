import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  checkBrep,
  evaluateCadPart,
  solveGcs2D,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';
import { facetBoolean, facetBrepFromTriangles } from '../dist/mesh/index.js';

test('#4354 [P1]: solveGcs2D curvature-line-spline avoids q1->q0 cusp collapse and converges jointly with curvature-spline-spline', () => {
  // 1) Standalone curvature-line-spline: s1 and s2 must lie on y=0 with non-degenerate handle |s1 - p1| > 1mm
  const res = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 20, y: 0, fixed: true },
      { id: 's1', x: 30, y: 2 },
      { id: 's2', x: 45, y: 12 },
      { id: 's3', x: 60, y: 20, fixed: true },
    ],
    lines: [{ id: 'L0', startPointId: 'p0', endPointId: 'p1' }],
    splines: [{ id: 'S0', controlPointIds: ['p1', 's1', 's2', 's3'] }],
    constraints: [
      { id: 'k_ls', kind: 'curvature-line-spline', lineId: 'L0', splineId: 'S0', end: 'start' },
    ],
  });
  assert.equal(res.converged, true);
  assert.ok(res.maxResidual < 1e-6);
  const s1 = res.points.find(p => p.id === 's1');
  const s2 = res.points.find(p => p.id === 's2');
  assert.ok(Math.abs(s1.y) < 1e-5, `s1.y should be 0, got ${s1.y}`);
  assert.ok(Math.abs(s2.y) < 1e-5, `s2.y should be 0, got ${s2.y}`);
  assert.ok(Math.hypot(s1.x - 20, s1.y) > 2.0, `s1 collapsed to cusp near p1: (${s1.x}, ${s1.y})`);

  // 2) Joint curvature-line-spline + curvature-spline-spline on a 2-spline G2 chain
  const resJoint = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 20, y: 0, fixed: true },
      { id: 'a1', x: 30, y: 2 },
      { id: 'a2', x: 45, y: 12 },
      { id: 'j0', x: 60, y: 20, fixed: true },
      { id: 'b1', x: 75, y: 28 },
      { id: 'b2', x: 90, y: 30 },
      { id: 'b3', x: 110, y: 20, fixed: true },
    ],
    lines: [{ id: 'L0', startPointId: 'p0', endPointId: 'p1' }],
    splines: [
      { id: 'S0', controlPointIds: ['p1', 'a1', 'a2', 'j0'] },
      { id: 'S1', controlPointIds: ['j0', 'b1', 'b2', 'b3'] },
    ],
    constraints: [
      { id: 'k_ls', kind: 'curvature-line-spline', lineId: 'L0', splineId: 'S0', end: 'start' },
      { id: 'k_ss', kind: 'curvature-spline-spline', splineA: 'S0', endA: 'end', splineB: 'S1', endB: 'start' },
    ],
  });
  assert.equal(resJoint.converged, true);
  assert.notEqual(resJoint.status, 'conflicting');
  assert.ok(resJoint.maxResidual < 1e-5);
});

test('#4362 [P1]: facetBoolean handles multi-component near-AABB clips on holed mesh B-Reps without shell-not-connected error', () => {
  const translate = (b, dx, dy, dz) =>
    transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [dx, dy, dz] });

  const holedBox = evaluateCadPart(
    part('hb')
      .box({ w: 40, d: 30, h: 20 })
      .hole((s) => s.faces().top(), { x: 20, y: 15, d: 14, depth: 20 })
      .document,
  ).outputs[0].brep;
  const m = tessellateBrep(holedBox);
  const fb = facetBrepFromTriangles(m.positions, m.indices);

  const slot = translate(evaluateCadPart(part('sl').box({ w: 50, d: 4, h: 4 }).document).outputs[0].brep, -5, 13, 8);
  const ra = booleanAnalytic(holedBox, slot, 'difference');
  assert.equal(checkBrep(ra, { strict: true }).valid, true);

  const r = facetBoolean(fb, slot, 'difference', { id: 'cut_slot' });
  assert.equal(checkBrep(r, { strict: true }).valid, true);
  assert.equal(r.bodies.length, 1);
});

test('#4431 [P1]: Part.shell open-top shell succeeds on micro (<1mm) and ultra-thin prisms without SHELL_NO_HOLLOW false refusal', () => {
  // 1) 0.05 mm micro cube with 0.005 mm wall
  const micro = evaluateCadPart(
    part('micro')
      .box({ w: 0.05, d: 0.05, h: 0.05 })
      .shell(b => b.faces().facing('+z'), { t: 0.005 })
      .document,
  ).outputs[0].brep;
  assert.equal(checkBrep(micro, { strict: true }).valid, true);

  // 2) 100 x 100 x 0.5 mm ultra-thin plate with 0.05 mm wall
  const thin = evaluateCadPart(
    part('thin')
      .box({ w: 100, d: 100, h: 0.5 })
      .shell(b => b.faces().facing('+z'), { t: 0.05 })
      .document,
  ).outputs[0].brep;
  assert.equal(checkBrep(thin, { strict: true }).valid, true);
});
