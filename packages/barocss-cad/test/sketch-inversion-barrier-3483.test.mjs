// #3483: Sketch Dimension Inversion ("Inside-Out Flip") Prevention Barrier.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLoopSignedArea,
  evaluateOrientationBarrier,
  extractClosedPointLoops,
  extractOrientationBarriers,
  solveGcs2D,
} from '../dist/index.js';

const byId = (arr, id) => arr.find(x => x.id === id);

const getXYFromResult = result => {
  const map = new Map(result.points.map(p => [p.id, [p.x, p.y]]));
  return id => map.get(id);
};

test('#3483 large single-dimension shrink (80 mm -> 5 mm) on closed rectangle never flips inside-out', () => {
  const sketch = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 80, y: 0 },
      { id: 'p2', x: 80, y: 40 },
      { id: 'p3', x: 0, y: 40 },
    ],
    lines: [
      { id: 'bot', startPointId: 'p0', endPointId: 'p1' },
      { id: 'right', startPointId: 'p1', endPointId: 'p2' },
      { id: 'top', startPointId: 'p2', endPointId: 'p3' },
      { id: 'left', startPointId: 'p3', endPointId: 'p0' },
    ],
    constraints: [
      { id: 'c_bot_h', kind: 'horizontal', lineId: 'bot' },
      { id: 'c_right_v', kind: 'vertical', lineId: 'right' },
      { id: 'c_top_h', kind: 'horizontal', lineId: 'top' },
      { id: 'c_left_v', kind: 'vertical', lineId: 'left' },
      { id: 'c_w', kind: 'length', lineId: 'bot', value: 5 },
      { id: 'c_h', kind: 'length', lineId: 'left', value: 40 },
    ],
  };

  const res = solveGcs2D(sketch);
  assert.equal(res.converged, true, `expected convergence, maxResidual=${res.maxResidual}`);
  const p1 = byId(res.points, 'p1');
  const p2 = byId(res.points, 'p2');
  const p3 = byId(res.points, 'p3');
  assert.ok(Math.abs(p1.x - 5) < 1e-5, `p1.x should be +5, got ${p1.x}`);
  assert.ok(Math.abs(p2.x - 5) < 1e-5 && Math.abs(p2.y - 40) < 1e-5, `p2 should be (5,40), got (${p2.x},${p2.y})`);
  assert.ok(Math.abs(p3.y - 40) < 1e-5, `p3.y should be +40, got ${p3.y}`);
  const area = computeLoopSignedArea(['p0', 'p1', 'p2', 'p3'], getXYFromResult(res));
  assert.ok(area > 199 && area < 201, `signed area should be +200 (CCW), got ${area}`);
  assert.ok(res.inversionReport?.enabled);
  assert.equal(res.inversionReport?.invertedLoopCount, 0);
  assert.deepEqual(res.inversionReport?.violatedBarrierIds, []);
  assert.ok((res.inversionReport?.homotopySteps ?? 0) > 1, 'large 80->5 edit should use homotopy steps');
});

test('#3483 large expansion on horizontal chain preserves left-to-right ordering without flip', () => {
  const sketch = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 80, y: 0 },
      { id: 'p2', x: 100, y: 0 },
    ],
    lines: [
      { id: 'l0', startPointId: 'p0', endPointId: 'p1' },
      { id: 'l1', startPointId: 'p1', endPointId: 'p2' },
    ],
    constraints: [
      { id: 'h0', kind: 'horizontal', lineId: 'l0' },
      { id: 'h1', kind: 'horizontal', lineId: 'l1' },
      { id: 'len0', kind: 'length', lineId: 'l0', value: 160 },
      { id: 'len1', kind: 'length', lineId: 'l1', value: 20 },
    ],
  };

  const res = solveGcs2D(sketch);
  assert.equal(res.converged, true);
  const p1 = byId(res.points, 'p1');
  const p2 = byId(res.points, 'p2');
  assert.ok(Math.abs(p1.x - 160) < 1e-5, `p1.x should be 160, got ${p1.x}`);
  assert.ok(Math.abs(p2.x - 180) < 1e-5, `p2.x should be 180 (not flipped to 140), got ${p2.x}`);
  assert.deepEqual(res.inversionReport?.violatedBarrierIds, []);
});

test('#3483 non-convex L-bracket preserves reflex corner and CCW loop area on 80 mm -> 5 mm shrink', () => {
  // Initial L-bracket: outer 80x60, notch cut 50x35 at top-right -> bottom=80, rightLow=25, stepIn=50, innerUp=35, top=30, left=60
  const sketch = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 80, y: 0 },
      { id: 'p2', x: 80, y: 25 },
      { id: 'p3', x: 30, y: 25 },
      { id: 'p4', x: 30, y: 60 },
      { id: 'p5', x: 0, y: 60 },
    ],
    lines: [
      { id: 'e0', startPointId: 'p0', endPointId: 'p1' },
      { id: 'e1', startPointId: 'p1', endPointId: 'p2' },
      { id: 'e2', startPointId: 'p2', endPointId: 'p3' },
      { id: 'e3', startPointId: 'p3', endPointId: 'p4' },
      { id: 'e4', startPointId: 'p4', endPointId: 'p5' },
      { id: 'e5', startPointId: 'p5', endPointId: 'p0' },
    ],
    constraints: [
      { id: 'h0', kind: 'horizontal', lineId: 'e0' },
      { id: 'v1', kind: 'vertical', lineId: 'e1' },
      { id: 'h2', kind: 'horizontal', lineId: 'e2' },
      { id: 'v3', kind: 'vertical', lineId: 'e3' },
      { id: 'h4', kind: 'horizontal', lineId: 'e4' },
      { id: 'v5', kind: 'vertical', lineId: 'e5' },
      // Shrink step-out from 50 mm -> 5 mm and top width from 30 mm -> 10 mm
      { id: 'len_top', kind: 'length', lineId: 'e4', value: 10 },
      { id: 'len_step', kind: 'length', lineId: 'e2', value: 5 },
      { id: 'len_r', kind: 'length', lineId: 'e1', value: 25 },
      { id: 'len_in', kind: 'length', lineId: 'e3', value: 35 },
    ],
  };

  const res = solveGcs2D(sketch);
  assert.equal(res.converged, true, `L-bracket should converge, maxResidual=${res.maxResidual}`);
  const p1 = byId(res.points, 'p1');
  const p3 = byId(res.points, 'p3');
  const p4 = byId(res.points, 'p4');
  assert.ok(Math.abs(p1.x - 15) < 1e-4, `p1.x should be 15, got ${p1.x}`);
  assert.ok(Math.abs(p3.x - 10) < 1e-4 && Math.abs(p3.y - 25) < 1e-4, `p3 should be (10,25), got (${p3.x},${p3.y})`);
  assert.ok(Math.abs(p4.x - 10) < 1e-4 && Math.abs(p4.y - 60) < 1e-4, `p4 should be (10,60), got (${p4.x},${p4.y})`);
  const area = computeLoopSignedArea(['p0', 'p1', 'p2', 'p3', 'p4', 'p5'], getXYFromResult(res));
  assert.ok(area > 720 && area < 730, `L-bracket area should be +725 (CCW), got ${area}`);
  assert.equal(res.inversionReport?.invertedLoopCount, 0);
  assert.deepEqual(res.inversionReport?.violatedBarrierIds, []);
});

test('#3483 rigid 2-distance triangle preserves apex half-plane on large base shrink (80 mm -> 10 mm)', () => {
  const sketch = {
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
      { id: 'len_base', kind: 'length', lineId: 'base', value: 10 },
      { id: 'd_ac', kind: 'distance', pointA: 'a', pointB: 'c', value: 13 },
      { id: 'd_bc', kind: 'distance', pointA: 'b', pointB: 'c', value: 13 },
    ],
  };

  const res = solveGcs2D(sketch);
  assert.equal(res.converged, true);
  const b = byId(res.points, 'b');
  const c = byId(res.points, 'c');
  assert.ok(Math.abs(b.x - 10) < 1e-5, `b.x should be +10, got ${b.x}`);
  assert.ok(Math.abs(c.x - 5) < 1e-5, `c.x should be +5, got ${c.x}`);
  assert.ok(c.y > 11.9 && c.y < 12.1, `apex c.y should remain positive (+12), got ${c.y}`);
  assert.equal(res.inversionReport?.invertedLoopCount, 0);
});

test('#3483 explicit half-plane barrier keeps constrained point on requested side of reference line', () => {
  const sketch = {
    points: [
      { id: 'a', x: 0, y: 0, fixed: true },
      { id: 'b', x: 20, y: 0, fixed: true },
      { id: 'p', x: 10, y: 2 },
    ],
    lines: [{ id: 'ref', startPointId: 'a', endPointId: 'b' }],
    constraints: [
      { id: 'da', kind: 'distance', pointA: 'a', pointB: 'p', value: 15 },
      { id: 'db', kind: 'distance', pointA: 'b', pointB: 'p', value: 15 },
    ],
  };

  const res = solveGcs2D(sketch, {
    orientationBarriers: [
      {
        id: 'keep_above',
        kind: 'half-plane',
        pointId: 'p',
        lineStartPointId: 'a',
        lineEndPointId: 'b',
        sign: 1,
      },
    ],
  });
  assert.equal(res.converged, true);
  const p = byId(res.points, 'p');
  assert.ok(p.y > 11.1, `p.y should stay strictly positive (+sqrt(125)≈11.18), got ${p.y}`);
  assert.deepEqual(res.inversionReport?.violatedBarrierIds, []);
});

test('#3483 closed loop extraction, barrier extraction, and preventInversion opt-out behave cleanly', () => {
  const rect = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 40, y: 0 },
      { id: 'p2', x: 40, y: 20 },
      { id: 'p3', x: 0, y: 20 },
    ],
    lines: [
      { id: 'l0', startPointId: 'p0', endPointId: 'p1' },
      { id: 'l1', startPointId: 'p1', endPointId: 'p2' },
      { id: 'l2', startPointId: 'p2', endPointId: 'p3' },
      { id: 'l3', startPointId: 'p3', endPointId: 'p0' },
    ],
    constraints: [
      { id: 'h0', kind: 'horizontal', lineId: 'l0' },
      { id: 'v1', kind: 'vertical', lineId: 'l1' },
      { id: 'h2', kind: 'horizontal', lineId: 'l2' },
      { id: 'v3', kind: 'vertical', lineId: 'l3' },
      { id: 'len0', kind: 'length', lineId: 'l0', value: 10 },
      { id: 'len3', kind: 'length', lineId: 'l3', value: 20 },
    ],
  };

  const loops = extractClosedPointLoops(rect);
  assert.equal(loops.length, 1);
  assert.equal(loops[0].length, 4);

  const barriers = extractOrientationBarriers(rect);
  assert.ok(barriers.some(b => b.kind === 'loop-area'), 'should extract loop-area barrier');
  assert.ok(barriers.some(b => b.kind === 'triangle-orientation'), 'should extract corner triangle barriers');
  assert.ok(barriers.some(b => b.kind === 'axis-order'), 'should extract HV axis-order barriers');

  const ptMap = new Map(rect.points.map(p => [p.id, [p.x, p.y]]));
  for (const b of barriers) {
    const ev = evaluateOrientationBarrier(b, id => ptMap.get(id));
    assert.ok(ev.signedValue > 0, `barrier ${b.id} must be initially positive, got ${ev.signedValue}`);
  }

  const optOut = solveGcs2D(rect, { preventInversion: false });
  assert.equal(optOut.converged, true);
  assert.equal(optOut.inversionReport, undefined);
});

test('#3483 degenerate collinear initial sketch does not emit false barriers or block convergence', () => {
  const sketch = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 10, y: 0 },
      { id: 'p2', x: 20, y: 0 },
    ],
    lines: [
      { id: 'l0', startPointId: 'p0', endPointId: 'p1' },
      { id: 'l1', startPointId: 'p1', endPointId: 'p2' },
    ],
    constraints: [
      { id: 'h0', kind: 'horizontal', lineId: 'l0' },
      { id: 'v1', kind: 'vertical', lineId: 'l1' },
      { id: 'len0', kind: 'length', lineId: 'l0', value: 15 },
      { id: 'len1', kind: 'length', lineId: 'l1', value: 10 },
    ],
  };

  const res = solveGcs2D(sketch);
  assert.equal(res.converged, true);
  const p1 = byId(res.points, 'p1');
  const p2 = byId(res.points, 'p2');
  assert.ok(Math.abs(p1.x - 15) < 1e-5);
  assert.ok(Math.abs(p2.x - 15) < 1e-5 && Math.abs(Math.abs(p2.y) - 10) < 1e-5);
});
