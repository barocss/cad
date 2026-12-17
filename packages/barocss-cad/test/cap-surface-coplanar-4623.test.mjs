import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CapSurfaceError,
  brepMassProperties,
  capSurfaceSheet,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  extendSurfaceSheet,
  loftSurfaceSheet,
  offsetSurfaceSheet,
  sweepSurfaceSheet,
  trimSurfaceSheet,
} from '../dist/index.js';

const mkLine = (p0, p1, id) => ({
  kind: 'curve',
  id,
  degree: 1,
  knots: [0, 0, 1, 1],
  controlPoints: [p0, p1],
  weights: [1, 1],
});

const mkRectLoop = (half, z, prefix) => [
  mkLine([-half, -half, z], [half, -half, z], `${prefix}_0`),
  mkLine([half, -half, z], [half, half, z], `${prefix}_1`),
  mkLine([half, half, z], [-half, half, z], `${prefix}_2`),
  mkLine([-half, half, z], [-half, -half, z], `${prefix}_3`),
];

test('#4623: capSurfaceSheet refuses unsewn flat offset+extended panels with clear coplanar GEOMETRY error instead of self-touching/zero-volume faces', () => {
  // Case A: tapered loft -> offset(1mm) -> trim -> extend -> cap(solid)
  const loft = loftSurfaceSheet({
    id: 'lf4623a',
    sections: [mkRectLoop(20, 0, 'b'), mkRectLoop(12, 25, 't')],
    smooth: false,
  });
  const offA = offsetSurfaceSheet({ id: 'off4623a', brep: loft.brep, faces: loft.brep.faces.map(f => f.id), distance: 1 });
  const trA = trimSurfaceSheet({
    id: 'tr4623a',
    target: offA.brep,
    tool: { kind: 'plane', origin: [0, 0, 20], normal: [0, 0, 1] },
    keep: 'negative',
  });
  const topEdgesA = trA.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 20) < 0.2))
    .map(e => e.id);
  const extA = extendSurfaceSheet({ id: 'ext4623a', brep: trA.brep, edges: topEdgesA, distance: 5, mode: 'linear' });
  assert.throws(
    () => capSurfaceSheet({ id: 'cap4623a', brep: extA.brep, mode: 'solid' }),
    err => err instanceof CapSurfaceError && err.code === 'GEOMETRY' && /coplanar/i.test(err.message),
  );

  // Case B: surface-extrude -> offset(1mm) -> trim -> extend -> cap(solid)
  const res = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 15 },
    ],
  });
  const se = res.outputs.find(o => o.id === 'se').brep;
  const offB = offsetSurfaceSheet({ id: 'off4623b', brep: se, faces: se.faces.map(f => f.id), distance: 1 });
  const trB = trimSurfaceSheet({
    id: 'tr4623b',
    target: offB.brep,
    tool: { kind: 'plane', origin: [0, 0, 12], normal: [0, 0, 1] },
    keep: 'negative',
  });
  const topEdgesB = trB.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 12) < 0.2))
    .map(e => e.id);
  const extB = extendSurfaceSheet({ id: 'ext4623b', brep: trB.brep, edges: topEdgesB, distance: 5, mode: 'linear' });
  assert.throws(
    () => capSurfaceSheet({ id: 'cap4623b', brep: extB.brep, mode: 'solid' }),
    err => err instanceof CapSurfaceError && err.code === 'GEOMETRY' && /coplanar/i.test(err.message),
  );
});

test('#4623: connected tapered sheet still caps cleanly into a watertight solid after trim and linear extend', () => {
  const loft = loftSurfaceSheet({
    id: 'lf4623ok',
    sections: [mkRectLoop(20, 0, 'b'), mkRectLoop(12, 25, 't')],
    smooth: false,
  });
  const tr = trimSurfaceSheet({
    id: 'tr4623ok',
    target: loft.brep,
    tool: { kind: 'plane', origin: [0, 0, 20], normal: [0, 0, 1] },
    keep: 'negative',
  });
  const topEdges = tr.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 20) < 0.2))
    .map(e => e.id);
  const ext = extendSurfaceSheet({ id: 'ext4623ok', brep: tr.brep, edges: topEdges, distance: 5, mode: 'linear' });
  const cap = capSurfaceSheet({ id: 'cap4623ok', brep: ext.brep, mode: 'solid' });
  assert.equal(cap.report.closed, true);
  assert.equal(cap.report.solid, true);
  assert.equal(cap.report.faceCount, 10);
  assert.equal(checkBrep(cap.brep, { strict: true }).valid, true);
  assert.ok(brepMassProperties(cap.brep, 1).volume > 25000);

  const sw = sweepSurfaceSheet({ id: 'sw4623ok', profile: mkRectLoop(10, 0, 'p'), path: [mkLine([0, 0, 0], [0, 0, 30], 'sp')], endScale: 0.75 });
  const swTop = sw.brep.edges.filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 30) < 0.2)).map(e => e.id);
  const swExt = extendSurfaceSheet({ id: 'swExt4623ok', brep: sw.brep, edges: swTop, distance: 5, mode: 'linear' });
  const swCap = capSurfaceSheet({ id: 'swCap4623ok', brep: swExt.brep, mode: 'solid' });
  assert.equal(swCap.report.solid, true);
  assert.equal(checkBrep(swCap.brep, { strict: true }).valid, true);
});
