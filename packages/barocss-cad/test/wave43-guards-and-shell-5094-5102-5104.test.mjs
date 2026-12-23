import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  BrepError,
  brepMassProperties,
  buildBrokenReferenceDiagnostic,
  checkBrep,
  filletEdgesConicRho,
  finishBrepEdges,
  measureFaceWallThicknesses,
  perFaceShell,
} from '../dist/index.js';
import {
  createBoxBrep,
  createCylinderBrep,
  createExtrudedBrep,
} from '../dist/api/index.js';
import { sweepSolid } from '../dist/brep/sweep-solid.js';
import { trySmoothSweepSolid } from '../dist/features/smooth-sweep-solid.js';

test('#5094: sweepSolid and trySmoothSweepSolid derive deterministic orthonormal frames when xAxis/yAxis are omitted', () => {
  const sq = [
    [-2, -2],
    [2, -2],
    [2, 2],
    [-2, 2],
  ];
  // Straight Z spine (tests |t0.z| >= 0.9 branch) and straight X spine (tests |t0.z| < 0.9 branch)
  const zLine = { id: 'z_line', kind: 'curve', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 25]], weights: [1, 1] };
  const xLine = { id: 'x_line', kind: 'curve', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [30, 0, 0]], weights: [1, 1] };
  // C0-cornered L-path (exercises sweepSolidWithCorners without xAxis/yAxis)
  const lCornerPath = {
    id: 'l_path',
    kind: 'curve',
    degree: 1,
    knots: [0, 0, 0.5, 1, 1],
    controlPoints: [[0, 0, 0], [0, 0, 20], [20, 0, 20]],
    weights: [1, 1, 1],
  };

  for (const [path, expectedVol] of [[zLine, 16 * 25], [xLine, 16 * 30]]) {
    const swept = sweepSolid({ id: 'sw_no_axes', outer: sq, path });
    assert.equal(checkBrep(swept).valid, true);
    const vol = brepMassProperties(swept, 1).volume;
    assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-3, `expected ${expectedVol}, got ${vol}`);
  }

  const cornerSwept = sweepSolid({ id: 'sw_corner_no_axes', outer: sq, path: lCornerPath });
  assert.equal(checkBrep(cornerSwept).valid, true);
  assert.ok(brepMassProperties(cornerSwept, 1).volume > 500);

  // Smooth quarter-circle NURBS sweep without xAxis/yAxis
  const w = Math.SQRT1_2;
  const quarterArc = {
    id: 'q_arc',
    kind: 'curve',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[20, 0, 0], [20, 0, 20], [0, 0, 20]],
    weights: [1, w, 1],
  };
  const smoothProfile = [
    { kind: 'line', start: [-1.5, -1.5] },
    { kind: 'line', start: [1.5, -1.5] },
    { kind: 'line', start: [1.5, 1.5] },
    { kind: 'line', start: [-1.5, 1.5] },
  ];
  const smoothBrep = trySmoothSweepSolid({ id: 'sm_no_axes', outer: smoothProfile, path: quarterArc });
  assert.ok(smoothBrep, 'trySmoothSweepSolid should succeed when xAxis/yAxis are omitted');
  assert.equal(checkBrep(smoothBrep, { strict: true }).valid, true);

  // Malformed xAxis / yAxis / path throw structured BrepError('INPUT') instead of TypeError
  assert.throws(
    () => sweepSolid({ outer: sq, path: zLine, xAxis: [NaN, 0, 0] }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => sweepSolid({ outer: sq, path: null }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});

test('#5102: filletEdgesConicRho and finishBrepEdges reject malformed radii stations and non-string edgeNames with structured BrepError', () => {
  const box = createBoxBrep(36, 30, 22, { id: 'b5102' });
  const topEdge = box.edges.find(e => {
    const v0 = box.vertices.find(v => v.id === e.vertices[0]);
    const v1 = box.vertices.find(v => v.id === e.vertices[1]);
    return v0 && v1 && v0.point[1] === 0 && v1.point[1] === 0 && v0.point[2] === 22 && v1.point[2] === 22;
  });
  assert.ok(topEdge);

  // Malformed radii missing 3D `at` tuple (previously threw raw TypeError reading '0')
  for (const badRadii of [
    [{ t: 0.5, radius: 3.2 }],
    [{ at: undefined, radius: 3.2 }],
    [{ at: [18, 0], radius: 3.2 }],
    [{ at: [18, Number.NaN, 22], radius: 3.2 }],
  ]) {
    assert.throws(
      () => filletEdgesConicRho(box, [topEdge.id], 3.0, 0.75, { radii: badRadii }),
      err => err instanceof BarocssError && !(err instanceof TypeError) && err.code === 'INPUT',
    );
  }

  // Non-string / empty edgeNames entries (previously threw raw TypeError reading 'replace')
  for (const badNames of [[undefined], [''], ['   '], [null]]) {
    assert.throws(
      () => filletEdgesConicRho(box, badNames, 2.5, 0.5),
      err => err instanceof BarocssError && !(err instanceof TypeError) && err.code === 'INPUT',
    );
    assert.throws(
      () => finishBrepEdges(box, badNames, 2.0, 'fillet', 'bad_fil'),
      err => err instanceof BarocssError && !(err instanceof TypeError) && err.code === 'INPUT',
    );
  }

  // Defensive guard directly on buildBrokenReferenceDiagnostic
  const diag = buildBrokenReferenceDiagnostic(box, 'edge', undefined);
  assert.equal(diag.diagnosticCode, 'TNP_BROKEN_REFERENCE');

  // Valid variable-radius conic-rho station schedule succeeds and passes strict B-Rep check
  const validVar = filletEdgesConicRho(box, [topEdge.id], 3.0, 0.72, {
    radii: [
      { at: [0, 0, 22], radius: 1.8 },
      { at: [18, 0, 22], radius: 3.8 },
      { at: [36, 0, 22], radius: 2.0 },
    ],
  });
  assert.equal(checkBrep(validVar.brep, { strict: true }).valid, true);
});

test('#5104: perFaceShell and measureFaceWallThicknesses support unnamed solids from createBoxBrep, createCylinderBrep, and createExtrudedBrep', () => {
  const box = createBoxBrep(40, 32, 24, { id: 'pfs_box' });
  const faceVertices = (brep, face) => {
    const lp = brep.loops.find(l => l.id === face.loops[0]);
    return lp.coedges.map(cid => {
      const ce = brep.coedges.find(c => c.id === cid);
      const ed = brep.edges.find(e => e.id === ce.edge);
      return brep.vertices.find(v => v.id === ed.vertices[0]).point;
    });
  };
  const topFace = box.faces.find(f => faceVertices(box, f).every(p => Math.abs(p[2] - 24) < 1e-6));
  assert.ok(topFace);
  assert.equal(topFace.name, topFace.id);

  const openIds = [topFace.id];
  const walls = {};
  box.faces.forEach((f, idx) => {
    if (f.id !== topFace.id) {
      walls[f.id] = idx % 2 === 0 ? 1.5 : 3.5;
    }
  });

  const shelledBox = perFaceShell(box, walls, openIds);
  assert.equal(checkBrep(shelledBox.brep, { strict: true }).valid, true);
  const measured = measureFaceWallThicknesses(box, shelledBox.brep, walls, openIds);
  for (const [fid, targetT] of Object.entries(walls)) {
    assert.ok(measured[fid].error < 0.02, `face ${fid} wall thickness error ${measured[fid].error} >= 0.02`);
    assert.equal(measured[fid].target, targetT);
  }

  // Extruded L-prism via createExtrudedBrep / extrudeProfileWithHoles
  const lPrism = createExtrudedBrep({
    id: 'pfs_l',
    height: 22,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [36, 0] },
      { kind: 'line', start: [36, 14] },
      { kind: 'line', start: [16, 14] },
      { kind: 'line', start: [16, 32] },
      { kind: 'line', start: [0, 32] },
    ],
  });
  const lTop = lPrism.faces.find(f => faceVertices(lPrism, f).every(p => Math.abs(p[2] - 22) < 1e-6));
  const lWalls = {};
  lPrism.faces.forEach((f, idx) => {
    if (f.id !== lTop.id) lWalls[f.id] = idx % 3 === 0 ? 1.2 : 2.6;
  });
  const shelledL = perFaceShell(lPrism, lWalls, [lTop.id]);
  assert.equal(checkBrep(shelledL.brep, { strict: true }).valid, true);

  // Cylinder via createCylinderBrep
  const cyl = createCylinderBrep(15, 26, { id: 'pfs_cyl' });
  const cylTop = cyl.faces.find(f => faceVertices(cyl, f).every(p => Math.abs(p[2] - 26) < 1e-6));
  const cylWalls = {};
  for (const f of cyl.faces) {
    if (f.id !== cylTop.id) cylWalls[f.id] = 2.0;
  }
  const shelledCyl = perFaceShell(cyl, cylWalls, [cylTop.id]);
  assert.equal(checkBrep(shelledCyl.brep, { strict: true }).valid, true);
});
