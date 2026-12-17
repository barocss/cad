import test from 'node:test';
import assert from 'node:assert/strict';

import { brepFromPrismatic, checkBrep, curveDomain, evaluateCurve, prismaticFromProfile } from '../dist/index.js';
import { finishBrepEdges } from '../dist/blend/edge-finish.js';

function makeChamferedCross() {
  const pts = [
    [15, 0], [35, 0], [35, 15], [50, 15], [50, 35], [35, 35],
    [35, 50], [15, 50], [15, 35], [0, 35], [0, 15], [15, 15],
  ];
  const prism = prismaticFromProfile({
    outer: pts.map(start => ({ kind: 'line', start })),
    from: 0,
    height: 15,
    tag: 'ex1',
  });
  const base = brepFromPrismatic(prism, { id: 'ex1' });
  const endsOf = e => {
    const [t0, t1] = curveDomain(e.curve);
    return [evaluateCurve(e.curve, t0), evaluateCurve(e.curve, t1)];
  };
  const vertEdges = base.edges
    .filter(e => {
      const [a, b] = endsOf(e);
      return Math.abs(a[2] - b[2]) > 14;
    })
    .map(e => e.name ?? e.id);
  const chamfered = finishBrepEdges(base, vertEdges, 2, 'chamfer', 'ch1');
  const topEdges = chamfered.edges
    .filter(e => {
      const [a, b] = endsOf(e);
      return Math.abs(a[2] - 15) < 1e-3 && Math.abs(b[2] - 15) < 1e-3;
    })
    .map(e => e.name ?? e.id);
  return { chamfered, topEdges };
}

test('chamfered concave cross top-edge fillet succeeds without non-manifold fold on partial chains (#4285)', () => {
  const { chamfered, topEdges } = makeChamferedCross();
  assert.equal(topEdges.length, 24);

  for (const k of [2, 4, 8, 12]) {
    const t0 = performance.now();
    const filleted = finishBrepEdges(chamfered, topEdges.slice(0, k), 1, 'fillet', `f${k}`);
    const elapsedMs = performance.now() - t0;
    const report = checkBrep(filleted, { strict: true });
    assert.equal(report.valid, true, `k=${k} strict check failed: ${JSON.stringify(report.errors)}`);
    assert.equal(filleted.bodies.length, 1);
    assert.ok(elapsedMs < 6000, `k=${k} took ${elapsedMs.toFixed(1)} ms (limit 6000 ms)`);
  }
});
