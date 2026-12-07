import assert from 'node:assert/strict';
import test from 'node:test';
import { fitLoop, faceProfile } from '../src/app/faceProfile';
import { checkNode } from '../src/chat/features';
import { emptyDoc, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

test('fitLoop projects arc centers onto the exact perpendicular bisector of rounded endpoints', () => {
  // Build a non-axis-aligned rounded rectangle (rotated by 17 deg) so r4 endpoint rounding would
  // otherwise shift |r0 - r1| above the kernel's 1e-6 mm circle check.
  const theta = (17 * Math.PI) / 180;
  const rot = (x: number, y: number): [number, number] => [
    x * Math.cos(theta) - y * Math.sin(theta) + 1.23456,
    x * Math.sin(theta) + y * Math.cos(theta) - 2.34567,
  ];
  const w = 24.3, h = 15.7, r = 3.75;
  const ring: [number, number][] = [];
  const corners: Array<{ cx: number; cy: number; a0: number; a1: number }> = [
    { cx: w - r, cy: r, a0: -Math.PI / 2, a1: 0 },
    { cx: w - r, cy: h - r, a0: 0, a1: Math.PI / 2 },
    { cx: r, cy: h - r, a0: Math.PI / 2, a1: Math.PI },
    { cx: r, cy: r, a0: Math.PI, a1: (3 * Math.PI) / 2 },
  ];
  for (const c of corners) {
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const a = c.a0 + ((c.a1 - c.a0) * i) / steps;
      ring.push(rot(c.cx + r * Math.cos(a), c.cy + r * Math.sin(a)));
    }
  }
  const segs = fitLoop(ring, 2e-3);
  const arcs = segs.filter(s => s.kind === 'arc');
  assert.ok(arcs.length >= 4, `expected 4 fitted corner arcs, got ${arcs.length}`);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.kind !== 'arc') continue;
    const next = segs[(i + 1) % segs.length];
    const r0 = Math.hypot(Number(s.start[0]) - Number(s.center[0]), Number(s.start[1]) - Number(s.center[1]));
    const r1 = Math.hypot(Number(next.start[0]) - Number(s.center[0]), Number(next.start[1]) - Number(s.center[1]));
    assert.ok(Math.abs(r0 - r1) < 1e-12, `arc ${i} radii diverged: r0=${r0}, r1=${r1}, diff=${Math.abs(r0 - r1)}`);
  }
});

test('faceProfile on a filleted top face extrudes cleanly without arc radius divergence', () => {
  const base: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [42.3, 28.7] },
      { kind: 'extrude', sketch: 0, height: 26 },
      {
        kind: 'fillet',
        parent: { node: 1, side: 'solid' },
        edges: ['n1.side0|n1.side1', 'n1.side1|n1.side2', 'n1.side2|n1.side3', 'n1.side0|n1.side3'],
        radius: 6.3,
        section: { kind: 'conic', rho: 0.65 },
      },
    ],
  };
  const ev = evaluateDoc(base, 0, 8, false);
  assert.ok(ev.ok, ev.ok ? '' : JSON.stringify(ev.error));
  const body = ev.bodies[0];
  const topIndex = body.mesh.faces.findIndex(f => f.normal[2] > 0.99);
  assert.ok(topIndex >= 0, 'top face should exist');
  const profile = faceProfile(body.mesh, topIndex);
  assert.ok(profile, 'faceProfile should succeed on filleted top face');
  const extruded: StudioDoc = {
    ...base,
    nodes: [
      ...base.nodes,
      profile,
      { kind: 'extrude', sketch: base.nodes.length, height: 18 },
    ],
  };
  const ev2 = evaluateDoc(extruded, 0, 8, false);
  assert.ok(ev2.ok, ev2.ok ? '' : ev2.error.message);
});

test('checkNode accepts gear, internal-gear, bevel-gear, spring, and sweep-curve', () => {
  assert.equal(
    checkNode({ kind: 'gear', module: 2, teeth: 20, faceWidth: 10, center: [0, 0], generator: 'spur-gear@1' }, [], {}),
    null,
  );
  assert.equal(
    checkNode({ kind: 'internal-gear', module: 2, teeth: 48, faceWidth: 10, rim: 112, center: [0, 0], generator: 'internal-gear@1' }, [], {}),
    null,
  );
  assert.equal(
    checkNode({ kind: 'bevel-gear', module: 2, teeth: 18, mateTeeth: 36, faceWidth: 12, center: [0, 0], generator: 'bevel-gear@0' }, [], {}),
    null,
  );
  assert.equal(
    checkNode({ kind: 'spring', wire: 2, diameter: 20, activeCoils: 6, freeLength: 40, hand: 'right', center: [0, 0], generator: 'spring@0' }, [], {}),
    null,
  );
  assert.equal(
    checkNode(
      {
        kind: 'sweep-curve',
        sketch: 0,
        name: 'arm',
        mode: 'exact',
        path: { degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[0, 0, 0], [10, 0, 5], [20, 10, 15], [30, 10, 25]], weights: [1, 1, 1, 1] },
        sectionLaw: { twist: 30, scale: 0.8 },
      },
      [{ kind: 'sketch', profile: 'rectangle', min: [-2, -2], max: [2, 2] }],
      {},
    ),
    null,
  );
});
