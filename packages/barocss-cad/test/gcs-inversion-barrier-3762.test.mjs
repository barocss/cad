import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeLoopSignedArea,
  extractOrientationBarriers,
  solveGcs2D,
} from '../dist/index.js';
import { planDimensionHomotopy } from '../dist/sketch/gcs-inversion-barrier.js';

const byId = (arr, id) => arr.find(x => x.id === id);

const getXYFromResult = result => {
  const map = new Map(result.points.map(p => [p.id, [p.x, p.y]]));
  return id => map.get(id);
};

test('#3762 (1): 80x80 -> 5x5 uniform shrink & 100x100 -> 1x100 single-side shrink converge with zero barrier bias (HV presolve & rotated LM paths)', () => {
  // Case A: Axis-aligned 80x80 -> 5x5 uniform shrink (default preventInversion: true)
  const sq80 = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 80, y: 0 },
      { id: 'p2', x: 80, y: 80 },
      { id: 'p3', x: 0, y: 80 },
    ],
    lines: [
      { id: 'bot', startPointId: 'p0', endPointId: 'p1' },
      { id: 'right', startPointId: 'p1', endPointId: 'p2' },
      { id: 'top', startPointId: 'p2', endPointId: 'p3' },
      { id: 'left', startPointId: 'p3', endPointId: 'p0' },
    ],
    constraints: [
      { id: 'h0', kind: 'horizontal', lineId: 'bot' },
      { id: 'v1', kind: 'vertical', lineId: 'right' },
      { id: 'h2', kind: 'horizontal', lineId: 'top' },
      { id: 'v3', kind: 'vertical', lineId: 'left' },
      { id: 'w', kind: 'length', lineId: 'bot', value: 5 },
      { id: 'h', kind: 'length', lineId: 'left', value: 5 },
    ],
  };
  const resSq = solveGcs2D(sq80);
  assert.equal(resSq.converged, true, `80x80->5x5 must converge, maxResidual=${resSq.maxResidual}`);
  assert.notEqual(resSq.status, 'conflicting');
  assert.ok(Math.abs(byId(resSq.points, 'p1').x - 5) < 1e-6);
  assert.ok(Math.abs(byId(resSq.points, 'p2').x - 5) < 1e-6 && Math.abs(byId(resSq.points, 'p2').y - 5) < 1e-6);
  assert.ok(Math.abs(byId(resSq.points, 'p3').y - 5) < 1e-6);
  const sqArea = computeLoopSignedArea(['p0', 'p1', 'p2', 'p3'], getXYFromResult(resSq));
  assert.ok(Math.abs(sqArea - 25) < 1e-5, `expected area +25, got ${sqArea}`);
  assert.equal(resSq.inversionReport?.invertedLoopCount, 0);
  assert.deepEqual(resSq.inversionReport?.violatedBarrierIds, []);

  // Case B: Axis-aligned 100x100 -> 1x100 single-side shrink
  const rect100 = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 100, y: 0 },
      { id: 'p2', x: 100, y: 100 },
      { id: 'p3', x: 0, y: 100 },
    ],
    lines: [
      { id: 'bot', startPointId: 'p0', endPointId: 'p1' },
      { id: 'right', startPointId: 'p1', endPointId: 'p2' },
      { id: 'top', startPointId: 'p2', endPointId: 'p3' },
      { id: 'left', startPointId: 'p3', endPointId: 'p0' },
    ],
    constraints: [
      { id: 'h0', kind: 'horizontal', lineId: 'bot' },
      { id: 'v1', kind: 'vertical', lineId: 'right' },
      { id: 'h2', kind: 'horizontal', lineId: 'top' },
      { id: 'v3', kind: 'vertical', lineId: 'left' },
      { id: 'w', kind: 'length', lineId: 'bot', value: 1 },
      { id: 'h', kind: 'length', lineId: 'left', value: 100 },
    ],
  };
  const resRect = solveGcs2D(rect100);
  assert.equal(resRect.converged, true, `100x100->1x100 must converge, maxResidual=${resRect.maxResidual}`);
  assert.notEqual(resRect.status, 'conflicting');
  assert.ok(Math.abs(byId(resRect.points, 'p1').x - 1) < 1e-6);
  assert.ok(Math.abs(byId(resRect.points, 'p2').x - 1) < 1e-6 && Math.abs(byId(resRect.points, 'p2').y - 100) < 1e-6);
  const rectArea = computeLoopSignedArea(['p0', 'p1', 'p2', 'p3'], getXYFromResult(resRect));
  assert.ok(Math.abs(rectArea - 100) < 1e-5, `expected area +100, got ${rectArea}`);
  assert.equal(resRect.inversionReport?.invertedLoopCount, 0);
  assert.deepEqual(resRect.inversionReport?.violatedBarrierIds, []);

  // Case C: Non-presolvable rotated 80x80 -> 5x5 square (LM + homotopy + zero-barrier polish path!)
  const cos30 = Math.cos(Math.PI / 6);
  const sin30 = Math.sin(Math.PI / 6);
  const rotSq = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 80 * cos30, y: 80 * sin30 },
      { id: 'p2', x: 80 * (cos30 - sin30), y: 80 * (sin30 + cos30) },
      { id: 'p3', x: -80 * sin30, y: 80 * cos30 },
    ],
    lines: [
      { id: 'bot', startPointId: 'p0', endPointId: 'p1' },
      { id: 'right', startPointId: 'p1', endPointId: 'p2' },
      { id: 'top', startPointId: 'p2', endPointId: 'p3' },
      { id: 'left', startPointId: 'p3', endPointId: 'p0' },
    ],
    constraints: [
      { id: 'perp0', kind: 'perpendicular', lineA: 'bot', lineB: 'right' },
      { id: 'par1', kind: 'parallel', lineA: 'bot', lineB: 'top' },
      { id: 'par2', kind: 'parallel', lineA: 'right', lineB: 'left' },
      { id: 'w', kind: 'length', lineId: 'bot', value: 5 },
      { id: 'h', kind: 'length', lineId: 'left', value: 5 },
    ],
  };
  const resRot = solveGcs2D(rotSq);
  assert.equal(resRot.converged, true, `rotated 80x80->5x5 must converge via LM+polish, maxResidual=${resRot.maxResidual}`);
  const p0r = byId(resRot.points, 'p0');
  const p1r = byId(resRot.points, 'p1');
  const p3r = byId(resRot.points, 'p3');
  const wRot = Math.hypot(p1r.x - p0r.x, p1r.y - p0r.y);
  const hRot = Math.hypot(p3r.x - p0r.x, p3r.y - p0r.y);
  assert.ok(Math.abs(wRot - 5) < 1e-5, `rotated width should be 5.00000, got ${wRot}`);
  assert.ok(Math.abs(hRot - 5) < 1e-5, `rotated height should be 5.00000, got ${hRot}`);
  const rotArea = computeLoopSignedArea(['p0', 'p1', 'p2', 'p3'], getXYFromResult(resRot));
  assert.ok(Math.abs(rotArea - 25) < 1e-4, `rotated area should be +25 (CCW), got ${rotArea}`);
  assert.equal(resRot.inversionReport?.invertedLoopCount, 0);
  assert.deepEqual(resRot.inversionReport?.violatedBarrierIds, []);

  // Case D: CW winding parity (80x80 -> 5x5 CW square preserves -25 signed area with zero inversion)
  const cwSq = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 0, y: 80 },
      { id: 'p2', x: 80, y: 80 },
      { id: 'p3', x: 80, y: 0 },
    ],
    lines: [
      { id: 'left', startPointId: 'p0', endPointId: 'p1' },
      { id: 'top', startPointId: 'p1', endPointId: 'p2' },
      { id: 'right', startPointId: 'p2', endPointId: 'p3' },
      { id: 'bot', startPointId: 'p3', endPointId: 'p0' },
    ],
    constraints: [
      { id: 'v0', kind: 'vertical', lineId: 'left' },
      { id: 'h1', kind: 'horizontal', lineId: 'top' },
      { id: 'v2', kind: 'vertical', lineId: 'right' },
      { id: 'h3', kind: 'horizontal', lineId: 'bot' },
      { id: 'w', kind: 'length', lineId: 'top', value: 5 },
      { id: 'h', kind: 'length', lineId: 'left', value: 5 },
    ],
  };
  const resCw = solveGcs2D(cwSq);
  assert.equal(resCw.converged, true, `CW 80x80->5x5 must converge, maxResidual=${resCw.maxResidual}`);
  const cwArea = computeLoopSignedArea(['p0', 'p1', 'p2', 'p3'], getXYFromResult(resCw));
  assert.ok(Math.abs(cwArea - -25) < 1e-5, `CW square signed area must remain -25, got ${cwArea}`);
  assert.equal(resCw.inversionReport?.invertedLoopCount, 0);
  assert.deepEqual(resCw.inversionReport?.violatedBarrierIds, []);
});

test('#3762 (2): canonical sorted triKey deduplicates shared triangle barriers across loop corners and distance triangles', () => {
  // 3-vertex closed triangle where all 3 edges have length/distance constraints
  const tri = {
    points: [
      { id: 'a', x: 0, y: 0, fixed: true },
      { id: 'b', x: 40, y: 0 },
      { id: 'c', x: 20, y: 30 },
    ],
    lines: [
      { id: 'ab', startPointId: 'a', endPointId: 'b' },
      { id: 'bc', startPointId: 'b', endPointId: 'c' },
      { id: 'ca', startPointId: 'c', endPointId: 'a' },
    ],
    constraints: [
      { id: 'lab', kind: 'length', lineId: 'ab', value: 20 },
      { id: 'lbc', kind: 'length', lineId: 'bc', value: 20 },
      { id: 'lca', kind: 'length', lineId: 'ca', value: 20 },
    ],
  };

  const barriers = extractOrientationBarriers(tri);
  const triBarriers = barriers.filter(b => b.kind === 'triangle-orientation');
  assert.equal(
    triBarriers.length,
    1,
    `expected exactly 1 deduplicated triangle-orientation barrier for {a,b,c}, got ${triBarriers.length}: ${triBarriers.map(b => b.id).join(', ')}`,
  );
  assert.ok(triBarriers[0].id.startsWith('auto_dist_tri_'), `rigid triangle barrier should be hard auto_dist_tri_*, got ${triBarriers[0].id}`);

  // 4-vertex quad with diagonal distance constraint: no duplicate sorted triples across all triangle barriers
  const quadDiag = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 30, y: 0 },
      { id: 'p2', x: 30, y: 20 },
      { id: 'p3', x: 0, y: 20 },
    ],
    lines: [
      { id: 'l0', startPointId: 'p0', endPointId: 'p1' },
      { id: 'l1', startPointId: 'p1', endPointId: 'p2' },
      { id: 'l2', startPointId: 'p2', endPointId: 'p3' },
      { id: 'l3', startPointId: 'p3', endPointId: 'p0' },
    ],
    constraints: [
      { id: 'd01', kind: 'distance', pointA: 'p0', pointB: 'p1', value: 30 },
      { id: 'd12', kind: 'distance', pointA: 'p1', pointB: 'p2', value: 20 },
      { id: 'd02', kind: 'distance', pointA: 'p0', pointB: 'p2', value: Math.hypot(30, 20) },
    ],
  };
  const qBarriers = extractOrientationBarriers(quadDiag).filter(b => b.kind === 'triangle-orientation');
  const keys = qBarriers.map(b => [b.pointA, b.pointB, b.pointC].sort().join('|'));
  assert.equal(new Set(keys).size, keys.length, `expected zero duplicate triangle keys, got [${keys.join(', ')}]`);
});

test('#3762 (3): valid convex -> concave corner transition inside a positive-area simple loop converges cleanly without false inversion lock', () => {
  // Pentagon starts convex with p3 at (20, 38) above p4(0,30)--p2(40,30);
  // constraints pull p3 inward to (20, 20) creating a valid concave chevron with CCW area = +1000 mm^2 > 0
  const pentagon = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 40, y: 0, fixed: true },
      { id: 'p2', x: 40, y: 30, fixed: true },
      { id: 'p3', x: 20, y: 38 },
      { id: 'p4', x: 0, y: 30, fixed: true },
    ],
    lines: [
      { id: 'e0', startPointId: 'p0', endPointId: 'p1' },
      { id: 'e1', startPointId: 'p1', endPointId: 'p2' },
      { id: 'e2', startPointId: 'p2', endPointId: 'p3' },
      { id: 'e3', startPointId: 'p3', endPointId: 'p4' },
      { id: 'e4', startPointId: 'p4', endPointId: 'p0' },
    ],
    constraints: [
      { id: 'd_p0_p3', kind: 'distance', pointA: 'p0', pointB: 'p3', value: Math.hypot(20, 20) },
      { id: 'd_p1_p3', kind: 'distance', pointA: 'p1', pointB: 'p3', value: Math.hypot(20, 20) },
    ],
  };

  const res = solveGcs2D(pentagon);
  assert.equal(res.converged, true, `valid convex->concave corner edit must converge, maxResidual=${res.maxResidual}`);
  const p3 = byId(res.points, 'p3');
  assert.ok(Math.abs(p3.x - 20) < 1e-5 && Math.abs(p3.y - 20) < 1e-5, `expected p3 at (20, 20), got (${p3.x}, ${p3.y})`);
  const area = computeLoopSignedArea(['p0', 'p1', 'p2', 'p3', 'p4'], getXYFromResult(res));
  assert.ok(Math.abs(area - 1000) < 1e-4, `expected positive CCW loop area +1000, got ${area}`);
  assert.equal(res.inversionReport?.invertedLoopCount, 0);
  assert.deepEqual(res.inversionReport?.violatedBarrierIds, []);
});

test('#3762 (4): planDimensionHomotopy uses effective fixed constraint coordinates instead of raw sketch.points', () => {
  // Raw sketch.points has p0=(0,0), p1=(80,0) (dist 80), but fixed constraint moves p0 to (75,0) (effective dist 5)
  const sketchFixedNear = {
    points: [
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: 80, y: 0 },
    ],
    lines: [{ id: 'l0', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'fix0', kind: 'fixed', pointId: 'p0', x: 75, y: 0 },
      { id: 'len0', kind: 'length', lineId: 'l0', value: 5 },
    ],
  };
  const planNear = planDimensionHomotopy(sketchFixedNear, sketchFixedNear.constraints);
  assert.equal(planNear.entries.length, 0, 'effective distance already matches target 5 -> zero homotopy entries');
  assert.equal(planNear.steps, 1);

  // Raw sketch.points has p0=(0,0), p1=(5,0) (dist 5), but fixed constraint moves p0 to (-75,0) (effective dist 80)
  const sketchFixedFar = {
    points: [
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: 5, y: 0 },
    ],
    lines: [{ id: 'l0', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'fix0', kind: 'fixed', pointId: 'p0', x: -75, y: 0 },
      { id: 'len0', kind: 'length', lineId: 'l0', value: 5 },
    ],
  };
  const planFar = planDimensionHomotopy(sketchFixedFar, sketchFixedFar.constraints);
  assert.equal(planFar.entries.length, 1);
  assert.ok(Math.abs(planFar.entries[0].initialValue - 80) < 1e-6, `expected effective initialValue 80, got ${planFar.entries[0].initialValue}`);
  assert.ok(planFar.steps > 1, '16x effective shrink must plan multi-step homotopy');
});

test('#3762 (5): real inversion attacks remain strictly blocked (rigid 2-distance triangle 80->5 shrink & explicit half-plane)', () => {
  // Rigid 2-distance triangle shrinking base 80 -> 5 must keep apex c.y > 0 (never mirror-flip to -y)
  const tri = {
    points: [
      { id: 'a', x: 0, y: 0, fixed: true },
      { id: 'b', x: 80, y: 0 },
      { id: 'c', x: 40, y: 50 },
    ],
    lines: [
      { id: 'base', startPointId: 'a', endPointId: 'b' },
      { id: 's1', startPointId: 'b', endPointId: 'c' },
      { id: 's2', startPointId: 'c', endPointId: 'a' },
    ],
    constraints: [
      { id: 'h_base', kind: 'horizontal', lineId: 'base' },
      { id: 'len_base', kind: 'length', lineId: 'base', value: 5 },
      { id: 'd_ac', kind: 'distance', pointA: 'a', pointB: 'c', value: 6.5 },
      { id: 'd_bc', kind: 'distance', pointA: 'b', pointB: 'c', value: 6.5 },
    ],
  };
  const res = solveGcs2D(tri);
  assert.equal(res.converged, true, `80->5 rigid triangle must converge, maxResidual=${res.maxResidual}`);
  const b = byId(res.points, 'b');
  const c = byId(res.points, 'c');
  assert.ok(Math.abs(b.x - 5) < 1e-5);
  assert.ok(Math.abs(c.x - 2.5) < 1e-5);
  assert.ok(Math.abs(c.y - 6) < 1e-5, `apex c.y must remain strictly positive (+6), got ${c.y}`);
  assert.equal(res.inversionReport?.invertedLoopCount, 0);
  assert.deepEqual(res.inversionReport?.violatedBarrierIds, []);
});
