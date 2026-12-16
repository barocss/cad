import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  offsetSurfaceSheet,
  blendSurfaceSheet,
  sewBreps,
  checkBrep,
  brepMassProperties,
} from '../dist/index.js';

const evalT = (features) =>
  evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features })
    .outputs.at(-1).brep;

test('#4578: sewBreps deduplicates internal shared edge names across default-id multi-face sheets', () => {
  const cyl1 = evalT([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'e', kind: 'extrude', sketch: 's', height: 15 },
  ]);
  const cyl2 = evalT([
    {
      id: 's',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 12,
      plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'e', kind: 'extrude', sketch: 's', height: 15 },
  ]);

  // All sheets intentionally omit `id` so their default face/edge names collide.
  const sA = offsetSurfaceSheet({
    brep: cyl1,
    faces: cyl1.faces.filter((f) => f.analytic?.kind === 'cylinder').map((f) => f.name),
    distance: 0,
  }).brep;
  const capA = offsetSurfaceSheet({ brep: cyl1, faces: ['e.bottom'], distance: 0 }).brep;
  const sB = offsetSurfaceSheet({
    brep: cyl2,
    faces: cyl2.faces.filter((f) => f.analytic?.kind === 'cylinder').map((f) => f.name),
    distance: 0,
  }).brep;
  const capB = offsetSurfaceSheet({ brep: cyl2, faces: ['e.top'], distance: 0 }).brep;

  const zEdges = (b, z) =>
    b.edges
      .filter(
        (e) =>
          Math.abs(e.curve.controlPoints[0][2] - z) < 1e-3 &&
          Math.abs(e.curve.controlPoints.at(-1)[2] - z) < 1e-3,
      )
      .map((e) => e.name);

  const bl = blendSurfaceSheet({
    sideA: { brep: sA, edges: zEdges(sA, 15) },
    sideB: { brep: sB, edges: zEdges(sB, 30) },
    continuity: 'g1',
  }).brep;

  const solid = sewBreps({ breps: [capA, sA, bl, sB, capB] });
  const report = checkBrep(solid, { strict: true });
  assert.equal(report.valid, true, `strict check issues: ${report.issues.join('; ')}`);

  // Edge names must be unique across the sewn solid.
  const edgeNames = solid.edges.map((e) => e.name).filter(Boolean);
  assert.equal(new Set(edgeNames).size, edgeNames.length, 'edge names must be unique');

  const mass = brepMassProperties(solid, 1);
  assert.ok(mass.volume > 25_000, `expected positive sewn solid volume, got ${mass.volume}`);
});
