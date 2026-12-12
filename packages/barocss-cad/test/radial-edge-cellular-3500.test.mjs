import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignCellMaterials,
  buildRadialEdgeComplex,
  exportConformalCellularMesh,
  getEdgeRadialRing,
  stepRadialEdgeUse,
  verifyRadialEdgeComplex,
} from '../dist/index.js';

function makeBoxPolygonFaces(prefix, x0, x1, y0, y1, z0, z1) {
  // Outward-oriented CCW quads for a box [x0, x1] x [y0, y1] x [z0, z1]
  return [
    { id: `${prefix}_z0`, vertices: [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]] }, // -Z
    { id: `${prefix}_z1`, vertices: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] }, // +Z
    { id: `${prefix}_y0`, vertices: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]] }, // -Y
    { id: `${prefix}_y1`, vertices: [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]] }, // +Y
    { id: `${prefix}_x0`, vertices: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]] }, // -X
    { id: `${prefix}_x1`, vertices: [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]] }, // +X
  ];
}

test('buildRadialEdgeComplex: two touching boxes produce 4 non-manifold 3-face edges, 2 interior cells & conformal multi-material mesh', () => {
  const boxLeft = makeBoxPolygonFaces('left', 0, 10, 0, 10, 0, 10);
  const boxRight = makeBoxPolygonFaces('right', 10, 20, 0, 10, 0, 10);

  const complex = buildRadialEdgeComplex({
    id: 'two_cell_hx',
    polygonFaces: [...boxLeft, ...boxRight],
    tolerance: 1e-4,
  });

  const check = verifyRadialEdgeComplex(complex);
  assert.equal(check.valid, true, `verification failed: ${check.issues.join('; ')}`);

  // 12 vertices, 20 edges (16 manifold 2-face edges + 4 non-manifold 3-face edges along x=10), 11 unique faces
  assert.equal(complex.vertices.length, 12);
  assert.equal(complex.edges.length, 20);
  assert.equal(complex.manifoldEdgeIds.length, 16);
  assert.equal(complex.nonManifoldEdgeIds.length, 4);
  assert.equal(complex.boundaryEdgeIds.length, 0);
  assert.equal(complex.faces.length, 11);
  assert.equal(complex.sharedInternalFaceIds.length, 1);

  // Verify O(1) manifold fast-path on manifold edges and 3-use circular radial ring on non-manifold edges
  for (const eid of complex.manifoldEdgeIds) {
    const e = complex.edges.find((x) => x.id === eid);
    assert.equal(e.isManifold, true);
    assert.equal(e.manifoldMateIds.length, 2);
  }
  for (const eid of complex.nonManifoldEdgeIds) {
    const ring = getEdgeRadialRing(complex, eid);
    assert.equal(ring.length, 3);
    // Stepping 3 times CCW returns to the exact starting edge-use
    const u0 = ring[0];
    const u1 = stepRadialEdgeUse(complex, u0.id, 'next');
    const u2 = stepRadialEdgeUse(complex, u1.id, 'next');
    const u3 = stepRadialEdgeUse(complex, u2.id, 'next');
    assert.equal(u3.id, u0.id);
    assert.equal(stepRadialEdgeUse(complex, u0.id, 'prev').id, u2.id);
  }

  // Cellular region classification: 2 interior cells (1000 mm^3 each) + 1 exterior shell (-2000 mm^3)
  const interiorCells = complex.cells.filter((c) => c.kind === 'interior');
  const exteriorCells = complex.cells.filter((c) => c.kind === 'exterior');
  assert.equal(interiorCells.length, 2);
  assert.equal(exteriorCells.length, 1);
  for (const cell of interiorCells) {
    assert.ok(
      Math.abs(cell.signedVolumeMM3 - 1000) < 1e-3,
      `expected interior cell volume 1000 mm^3, got ${cell.signedVolumeMM3}`,
    );
  }

  // Assign distinct materials via 3D probe points
  const labeled = assignCellMaterials(complex, [
    { probePoint: [5, 5, 5], domainId: 'solid_copper', materialId: 'copper' },
    { probePoint: [15, 5, 5], domainId: 'fluid_water', materialId: 'water' },
  ]);

  const mats = new Set(labeled.cells.filter((c) => c.kind === 'interior').map((c) => c.materialId));
  assert.deepEqual(mats, new Set(['copper', 'water']));

  // Export conformal multi-domain FEA / CFD mesh
  const mesh = exportConformalCellularMesh(labeled);
  assert.equal(mesh.nodes.length, 12);
  assert.equal(mesh.nonManifoldEdgeCount, 4);
  assert.equal(mesh.conformalInterfaceTriangleCount, 2);
  assert.equal(mesh.maxInterfaceGapMM, 0);

  const interfaceTris = mesh.triangles.filter((t) => t.isInternalInterface);
  assert.equal(interfaceTris.length, 2);
  for (const t of interfaceTris) {
    const pair = new Set([t.frontMaterialId, t.backMaterialId]);
    assert.deepEqual(pair, new Set(['copper', 'water']));
  }
});

test('buildRadialEdgeComplex: cruciform 4-way non-manifold sheet orders 4 radial face-uses monotonically', () => {
  // 4 rectangular fins meeting along central Z-axis spine [0,0,0] -> [0,0,10]
  const fins = [
    { id: 'fin_px', vertices: [[0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]] }, // +X
    { id: 'fin_py', vertices: [[0, 0, 0], [0, 10, 0], [0, 10, 10], [0, 0, 10]] }, // +Y
    { id: 'fin_nx', vertices: [[0, 0, 0], [-10, 0, 0], [-10, 0, 10], [0, 0, 10]] }, // -X
    { id: 'fin_ny', vertices: [[0, 0, 0], [0, -10, 0], [0, -10, 10], [0, 0, 10]] }, // -Y
  ];

  const complex = buildRadialEdgeComplex({
    id: 'cruciform_4way',
    polygonFaces: fins,
  });

  const check = verifyRadialEdgeComplex(complex);
  assert.equal(check.valid, true, `cruciform verification failed: ${check.issues.join('; ')}`);
  assert.equal(complex.nonManifoldEdgeIds.length, 1);

  const spineRing = getEdgeRadialRing(complex, complex.nonManifoldEdgeIds[0]);
  assert.equal(spineRing.length, 4);

  // Adjacent radial angles must be separated by ~90 deg (pi/2)
  for (let i = 0; i < 4; i++) {
    const a = spineRing[i].radialAngleRad;
    const b = spineRing[(i + 1) % 4].radialAngleRad + (i === 3 ? 2 * Math.PI : 0);
    const diff = b - a;
    assert.ok(Math.abs(diff - Math.PI / 2) < 1e-3, `expected 90 deg spacing, got ${diff} rad`);
  }
});

test('buildRadialEdgeComplex: T-junction sheet (3 fins) preserves exact 3-face non-manifold edge & boundary edges', () => {
  const tFins = [
    { id: 'base_left', vertices: [[-10, 0, 0], [0, 0, 0], [0, 10, 0], [-10, 10, 0]] },
    { id: 'base_right', vertices: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]] },
    { id: 'stem_up', vertices: [[0, 0, 0], [0, 10, 0], [0, 10, 8], [0, 0, 8]] },
  ];

  const complex = buildRadialEdgeComplex({
    id: 't_junction',
    polygonFaces: tFins,
  });

  assert.equal(verifyRadialEdgeComplex(complex).valid, true);
  assert.equal(complex.nonManifoldEdgeIds.length, 1);
  assert.equal(complex.boundaryEdgeIds.length, 9);
  assert.equal(getEdgeRadialRing(complex, complex.nonManifoldEdgeIds[0]).length, 3);
});

test('radial-edge-cellular: refuses invalid inputs with [INVALID_INPUT]', () => {
  assert.throws(
    () => buildRadialEdgeComplex({ id: 'empty' }),
    /\[INVALID_INPUT\]/,
  );

  assert.throws(
    () => buildRadialEdgeComplex({ polygonFaces: [{ id: 'bad', vertices: [[0, 0, 0], [1, 0, 0]] }] }),
    /\[INVALID_INPUT\]/,
  );

  const complex = buildRadialEdgeComplex({
    polygonFaces: [{ id: 'tri', vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] }],
  });
  assert.throws(
    () => getEdgeRadialRing(complex, 'missing_edge'),
    /\[INVALID_INPUT\]/,
  );
});
