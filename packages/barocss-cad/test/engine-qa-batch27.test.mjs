import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STEP_IDENTITY_PLACEMENT,
  blendSurfaceSheet,
  checkBrep,
  exportStep,
  exportStepAssembly,
  extrudeProfileWithHoles,
  flattenStepAssemblyBreps,
  importStepAssembly,
  sewBreps,
  solveGcs3D,
  unstitchSurfaceSheet,
} from '../dist/index.js';

test('#4504: flattenStepAssemblyBreps rejects exponential STEP assembly DAG bombs before OOM expansion', () => {
  const D = 20;
  const box = extrudeProfileWithHoles({
    id: 'leaf',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [10, 0] },
      { kind: 'line', start: [10, 10] },
      { kind: 'line', start: [0, 10] },
    ],
    height: 10,
  });
  const definitions = [];
  for (let i = 0; i < D; i++) {
    definitions.push({
      id: `L${i}`,
      name: `Level_${i}`,
      breps: [],
      occurrences: [
        { id: `o_${i}_a`, name: 'a', definitionId: `L${i + 1}`, placement: STEP_IDENTITY_PLACEMENT },
        { id: `o_${i}_b`, name: 'b', definitionId: `L${i + 1}`, placement: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0.001, 0, 0] } },
      ],
    });
  }
  definitions.push({ id: `L${D}`, name: 'LeafBox', breps: [box], occurrences: [] });

  const stepText = exportStepAssembly({ schema: 'AP242', rootId: 'L0', definitions });
  const asm = importStepAssembly(stepText);
  const t0 = performance.now();
  assert.throws(
    () => flattenStepAssemblyBreps(asm),
    /budget|50000|EXPORT_CROSS_VALIDATION_INVALID_INPUT/i,
  );
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 1000, `expected fast rejection, took ${elapsed.toFixed(1)} ms`);
});

test('#4502: solveGcs3D rejects degenerate zero-length lines in tangent(line-arc), angle_line_line(90), and angle_line_plane(0)', () => {
  const rTan = solveGcs3D({
    points: [
      { id: 'a0', x: 10, y: 0, z: 0, fixed: true },
      { id: 'a1', x: 0, y: 10, z: 0, fixed: true },
      { id: 'a2', x: -10, y: 0, z: 0, fixed: true },
      { id: 'l1', x: 10, y: 0, z: 0, fixed: true },
    ],
    lines: [{ id: 'L1', startPointId: 'a0', endPointId: 'l1' }],
    arcs: [{ id: 'A1', startPointId: 'a0', throughPointId: 'a1', endPointId: 'a2' }],
    constraints: [{ id: 't1', kind: 'tangent', lineId: 'L1', arcId: 'A1' }],
  });
  assert.equal(rTan.converged, false);
  assert.ok(rTan.maxResidual >= 0.5);

  const rAngLL = solveGcs3D({
    points: [
      { id: 'a0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'a1', x: 0, y: 0, z: 0, fixed: true },
      { id: 'b0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'b1', x: 10, y: 0, z: 0, fixed: true },
    ],
    lines: [
      { id: 'LA', startPointId: 'a0', endPointId: 'a1' },
      { id: 'LB', startPointId: 'b0', endPointId: 'b1' },
    ],
    constraints: [{ id: 'ang90', kind: 'angle_line_line', lineA: 'LA', lineB: 'LB', valueDeg: 90 }],
  });
  assert.equal(rAngLL.converged, false);
  assert.ok(rAngLL.maxResidual >= 0.5);

  const rAngLP = solveGcs3D({
    points: [
      { id: 'a0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'a1', x: 0, y: 0, z: 0, fixed: true },
    ],
    lines: [{ id: 'LA', startPointId: 'a0', endPointId: 'a1' }],
    constraints: [{ id: 'ang0', kind: 'angle_line_plane', lineId: 'LA', plane: { origin: [0, 0, 0], normal: [0, 0, 1] }, valueDeg: 0 }],
  });
  assert.equal(rAngLP.converged, false);
  assert.ok(rAngLP.maxResidual >= 0.5);
});

test('#4505: blendSurfaceSheet -> sewBreps -> exportStep succeeds for R>=14.2mm (R=20 and R=100) circular blends within STEP 1e-6mm accuracy', () => {
  const cyl = (r, z0, h = 15) => extrudeProfileWithHoles({
    id: `c_${r}`,
    outer: [
      { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [-r, 0], center: [0, 0], direction: 'ccw' },
    ],
    height: h,
    ...(z0 ? { from: z0 } : {}),
  });

  for (const [rA, rB, zB] of [[20, 12, 35], [100, 60, 60]]) {
    const cylA = cyl(rA, 0, 15);
    const cylB = cyl(rB, zB, 15);
    const topA = cylA.edges.filter(e => e.vertices.every(v => Math.abs(cylA.vertices.find(p => p.id === v).point[2] - 15) < 1e-3)).map(e => e.name || e.id);
    const botB = cylB.edges.filter(e => e.vertices.every(v => Math.abs(cylB.vertices.find(p => p.id === v).point[2] - zB) < 1e-3)).map(e => e.name || e.id);

    const blend = blendSurfaceSheet({ sideA: { brep: cylA, edges: topA }, sideB: { brep: cylB, edges: botB }, continuity: 'g2' });
    const unA = unstitchSurfaceSheet({ brep: cylA }).breps.filter(b => !(Math.min(...b.vertices.map(v => v.point[2])) > 14.9));
    const unB = unstitchSurfaceSheet({ brep: cylB }).breps.filter(b => !(Math.max(...b.vertices.map(v => v.point[2])) < zB + 0.1));
    const sewn = sewBreps({ breps: [...unA, blend.brep, ...unB] });

    assert.equal(checkBrep(sewn, { strict: true }).valid, true);
    const step = exportStep(sewn);
    assert.ok(step.includes('ISO-10303-21;') && step.includes('ADVANCED_FACE'));
  }
});
