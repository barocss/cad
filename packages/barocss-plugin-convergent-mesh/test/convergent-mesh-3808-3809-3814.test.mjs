import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyConvergentMeshFeature,
  encodeBinaryE57,
  meshToBrep,
  parseE57PointCloud,
  parsePlyPointCloud,
  parseXyzPointCloud,
  PointCloudImportError,
} from '../src/index.ts';

// ============================================================================
// #3808: parseXyzPointCloud Header Column Reordering
// ============================================================================

test('#3808: parseXyzPointCloud maps Y,X,Z, Z,Y,X, and fully reordered headers accurately', () => {
  // 1. Y,X,Z header (y at index 0, x at index 1, z at index 2)
  const yxz = [
    'Y,X,Z',
    '20,10,30',
    '200,100,300',
  ].join('\n');
  const parsedYxz = parseXyzPointCloud(yxz, { unit: 'mm' });
  assert.equal(parsedYxz.pointCount, 2);
  assert.deepEqual(Array.from(parsedYxz.positions), [10, 20, 30, 100, 200, 300]);

  // 2. Z,Y,X header (z at index 0, y at index 1, x at index 2)
  const zyx = [
    'Z Y X',
    '30 20 10',
    '-5 15 25',
  ].join('\n');
  const parsedZyx = parseXyzPointCloud(zyx, { unit: 'mm' });
  assert.equal(parsedZyx.pointCount, 2);
  assert.deepEqual(Array.from(parsedZyx.positions), [10, 20, 30, 25, 15, -5]);

  // 3. Fully reordered header with UTF-8 BOM, RGB, normals, and intensity
  const reordered = [
    '\uFEFFR,G,B,Z,X,Y,nz,nx,ny,intensity',
    '255,128,64,30,10,20,1,0,0,0.75',
    '10,20,30,6,4,5,0,0,1,0.25',
  ].join('\n');
  const parsedAll = parseXyzPointCloud(reordered, { unit: 'mm' });
  assert.equal(parsedAll.pointCount, 2);
  assert.deepEqual(Array.from(parsedAll.positions), [10, 20, 30, 4, 5, 6]);
  assert.deepEqual(Array.from(parsedAll.colors), [255, 128, 64, 10, 20, 30]);
  assert.deepEqual(Array.from(parsedAll.normals), [0, 0, 1, 0, 1, 0]);
  assert.equal(parsedAll.scalars.intensity.values[0], 0.75);
  assert.equal(parsedAll.scalars.intensity.values[1], 0.25);
});

// ============================================================================
// #3809: PLY Raw-Byte end_header Offset & E57 Strict Stream Bounds
// ============================================================================

function buildBinaryPlyWithLatin1Comment(littleEndian, lineEnding) {
  const enc = new TextEncoder();
  const part1 = enc.encode(
    `ply${lineEnding}` +
    `format ${littleEndian ? 'binary_little_endian' : 'binary_big_endian'} 1.0${lineEnding}` +
    `comment end_header should not trigger early${lineEnding}` +
    `comment caf`,
  );
  // Raw Latin-1 invalid UTF-8 bytes: 0xE9 ('é'), 0xFC ('ü'), 0xFF, 0x80
  const latin1 = new Uint8Array([0xe9, 0x20, 0xfc, 0xff, 0x80]);
  const part2 = enc.encode(
    `${lineEnding}` +
    `element vertex 2${lineEnding}` +
    `property float x${lineEnding}` +
    `property float y${lineEnding}` +
    `property float z${lineEnding}` +
    `property uchar red${lineEnding}` +
    `property uchar green${lineEnding}` +
    `property uchar blue${lineEnding}` +
    `end_header${lineEnding}`,
  );
  const payload = new Uint8Array(2 * 15);
  const dv = new DataView(payload.buffer);
  // Vertex 0: (1.5, -2.25, 3.75), RGB (200, 100, 50)
  dv.setFloat32(0, 1.5, littleEndian);
  dv.setFloat32(4, -2.25, littleEndian);
  dv.setFloat32(8, 3.75, littleEndian);
  dv.setUint8(12, 200);
  dv.setUint8(13, 100);
  dv.setUint8(14, 50);
  // Vertex 1: (10.0, 20.5, -30.25), RGB (10, 20, 30)
  dv.setFloat32(15, 10.0, littleEndian);
  dv.setFloat32(19, 20.5, littleEndian);
  dv.setFloat32(23, -30.25, littleEndian);
  dv.setUint8(27, 10);
  dv.setUint8(28, 20);
  dv.setUint8(29, 30);

  const out = new Uint8Array(part1.length + latin1.length + part2.length + payload.length);
  let off = 0;
  out.set(part1, off); off += part1.length;
  out.set(latin1, off); off += latin1.length;
  out.set(part2, off); off += part2.length;
  out.set(payload, off);
  return out;
}

test('#3809 (PLY): binary PLY with non-UTF8 Latin-1 header comment parses exact vertex coordinates on LF and CRLF', () => {
  for (const littleEndian of [true, false]) {
    for (const eol of ['\n', '\r\n']) {
      const bytes = buildBinaryPlyWithLatin1Comment(littleEndian, eol);
      const parsed = parsePlyPointCloud(bytes, { unit: 'mm' });
      assert.equal(parsed.pointCount, 2);
      assert.deepEqual(Array.from(parsed.positions), [1.5, -2.25, 3.75, 10.0, 20.5, -30.25]);
      assert.deepEqual(Array.from(parsed.colors), [200, 100, 50, 10, 20, 30]);
    }
  }
});

test('#3809 (E57): truncated cartesianY float stream and truncated colorRed integer stream throw PointCloudImportError(TRUNCATED_DATA)', () => {
  const validE57 = encodeBinaryE57({
    positions: new Float32Array([
      1, 2, 3,
      4, 5, 6,
      7, 8, 9,
      10, 11, 12,
    ]),
    colors: new Uint8Array([
      255, 0, 0,
      0, 255, 0,
      0, 0, 255,
      128, 128, 128,
    ]),
    unit: 'mm',
    pageSize: 1024,
  });

  // Sanity: uncorrupted E57 round-trips cleanly
  const ok = parseE57PointCloud(validE57, { unit: 'mm' });
  assert.equal(ok.pointCount, 4);
  assert.deepEqual(Array.from(ok.positions), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

  // Locate the DataPacket inside page 1 (logicalStreamStart = 1020 -> physical page 1 offset 1024;
  // section header is 32 bytes -> DataPacket begins at physical offset 1024 + 32 = 1056)
  const pktPhysOff = 1024 + 32;
  assert.equal(validE57[pktPhysOff], 1, 'expected DataPacket type=1 at physical offset 1056');
  const pktView = new DataView(validE57.buffer, validE57.byteOffset + pktPhysOff);
  assert.equal(pktView.getUint16(4, true), 6, 'expected 6 streams (X, Y, Z, R, G, B)');
  assert.equal(pktView.getUint16(6, true), 16, 'expected cartesianX length = 16 bytes (4 float32)');
  assert.equal(pktView.getUint16(8, true), 16, 'expected cartesianY length = 16 bytes (4 float32)');
  assert.equal(pktView.getUint16(12, true), 4, 'expected colorRed length = 4 bytes (4 uint8)');

  // 1. Corrupt cartesianY stream length from 16 -> 8 bytes (truncated Y stream!)
  const truncY = new Uint8Array(validE57);
  new DataView(truncY.buffer, truncY.byteOffset + pktPhysOff).setUint16(8, 8, true);
  assert.throws(
    () => parseE57PointCloud(truncY, { unit: 'mm' }),
    (err) => err instanceof PointCloudImportError && err.code === 'TRUNCATED_DATA',
  );

  // 2. Corrupt colorRed integer stream length from 4 -> 2 bytes (truncated Integer stream!)
  const truncColor = new Uint8Array(validE57);
  new DataView(truncColor.buffer, truncColor.byteOffset + pktPhysOff).setUint16(12, 2, true);
  assert.throws(
    () => parseE57PointCloud(truncColor, { unit: 'mm' }),
    (err) => err instanceof PointCloudImportError && err.code === 'TRUNCATED_DATA',
  );

  // 3. Corrupt packetLogicalLength so length table exceeds packet bounds (e.g. packetLen = 8 < 6 + 6*2 = 18)
  const truncTable = new Uint8Array(validE57);
  new DataView(truncTable.buffer, truncTable.byteOffset + pktPhysOff).setUint16(2, 7, true);
  assert.throws(
    () => parseE57PointCloud(truncTable, { unit: 'mm' }),
    (err) => err instanceof PointCloudImportError && err.code === 'TRUNCATED_DATA',
  );
});

// ============================================================================
// #3814: Non-Manifold/Reversed Watertight Check, Empty Cut Group & Residual Patches
// ============================================================================

function makeBoxScanMesh(dx = 20, dy = 12, dz = 8) {
  const positions = [
    [0, 0, 0], [dx, 0, 0], [dx, dy, 0], [0, dy, 0],
    [0, 0, dz], [dx, 0, dz], [dx, dy, dz], [0, dy, dz],
  ];
  const indices = [
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    0, 4, 7, 0, 7, 3, // -X
    1, 2, 6, 1, 6, 5, // +X
  ];
  return { id: 'scan_box', positions, indices };
}

test('#3814 (1 & 2): non-manifold & reversed-orientation meshes report watertight=false, and non-intersecting datum cut omits empty analytic face group', () => {
  const box = makeBoxScanMesh(20, 12, 8);

  // 1. Non-intersecting datum cut (plane z = 100 above box):
  //    Valid closed box remains watertight, capTriCount === 0 -> analyticFaceGroupCount === 0 & no empty analytic-feature group
  const missCut = applyConvergentMeshFeature(box, {
    kind: 'datum-plane-cut',
    id: 'miss_cut',
    origin: [0, 0, 100],
    normal: [0, 0, 1],
  });
  assert.equal(missCut.watertight, true);
  assert.equal(missCut.openBoundaryEdgeCount, 0);
  assert.equal(missCut.addedTriangleCount, 0);
  assert.equal(missCut.analyticFaceGroupCount, 0);
  assert.equal(
    missCut.mesh.faceGroups.some((g) => g.source === 'analytic-feature'),
    false,
    'empty cap must not emit an analytic-feature face group',
  );

  // 2. Non-manifold mesh: closed box + internal diagonal partition triangles (edges shared by 3 triangles!)
  const nonManifoldBox = {
    id: 'non_manifold_box',
    positions: [...box.positions],
    indices: [
      ...box.indices,
      // Internal vertical septum across diagonal (0 -> 2 -> 6 -> 4) creates 4 edges with count = 3 (0 open edges!)
      0, 2, 6,
      0, 6, 4,
    ],
  };
  const nmRes = applyConvergentMeshFeature(nonManifoldBox, {
    kind: 'datum-plane-cut',
    id: 'nm_check',
    origin: [0, 0, 100],
    normal: [0, 0, 1],
  });
  assert.equal(nmRes.openBoundaryEdgeCount, 0, 'all edges have count >= 2');
  assert.equal(nmRes.watertight, false, 'non-manifold edges (cnt === 3) MUST fail watertight check');
  assert.equal(nmRes.analyticFaceGroupCount, 0);

  // 3. Reversed half-edge orientation: flip 1 triangle on the +Z face so its 3 edges have cnt === 2 with matching direction!
  const reversedIndices = [...box.indices];
  // Flip triangle 2 (indices 6,7,8: [4,5,6] -> [4,6,5])
  reversedIndices[7] = 6;
  reversedIndices[8] = 5;
  const reversedBox = {
    id: 'reversed_box',
    positions: [...box.positions],
    indices: reversedIndices,
  };
  const revRes = applyConvergentMeshFeature(reversedBox, {
    kind: 'datum-plane-cut',
    id: 'rev_check',
    origin: [0, 0, 100],
    normal: [0, 0, 1],
  });
  assert.equal(revRes.openBoundaryEdgeCount, 0);
  assert.equal(revRes.watertight, false, 'reversed half-edge orientation MUST fail watertight check');
});

test('#3814 (3): meshToBrep preserves below-minRegionTriangles curved clusters as residual mesh patches with 100% triangle conservation', () => {
  // Build a box (each planar face subdivided into 2x2 quads = 8 triangles -> 48 planar tris)
  // plus a small 3-triangle curved corner fillet patch (< minRegionTriangles = 6).
  const positions = [];
  const indices = [];
  const addSubdivQuad = (p00, p10, p11, p01, nx, ny) => {
    const base = positions.length;
    for (let j = 0; j <= ny; j++) {
      const v = j / ny;
      for (let i = 0; i <= nx; i++) {
        const u = i / nx;
        positions.push([
          (1 - u) * (1 - v) * p00[0] + u * (1 - v) * p10[0] + u * v * p11[0] + (1 - u) * v * p01[0],
          (1 - u) * (1 - v) * p00[1] + u * (1 - v) * p10[1] + u * v * p11[1] + (1 - u) * v * p01[1],
          (1 - u) * (1 - v) * p00[2] + u * (1 - v) * p10[2] + u * v * p11[2] + (1 - u) * v * p01[2],
        ]);
      }
    }
    const stride = nx + 1;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const a = base + j * stride + i;
        const b = a + 1;
        const c = a + stride + 1;
        const d = a + stride;
        indices.push(a, b, c, a, c, d);
      }
    }
  };

  // 6 planar faces (8 triangles each)
  addSubdivQuad([0, 0, 0], [0, 20, 0], [20, 20, 0], [20, 0, 0], 2, 2);   // -Z
  addSubdivQuad([0, 0, 10], [20, 0, 10], [20, 20, 10], [0, 20, 10], 2, 2); // +Z
  addSubdivQuad([0, 0, 0], [20, 0, 0], [20, 0, 10], [0, 0, 10], 2, 2);   // -Y
  addSubdivQuad([20, 20, 0], [0, 20, 0], [0, 20, 10], [20, 20, 10], 2, 2); // +Y
  addSubdivQuad([0, 20, 0], [0, 0, 0], [0, 0, 10], [0, 20, 10], 2, 2);   // -X
  addSubdivQuad([20, 0, 0], [20, 20, 0], [20, 20, 10], [20, 0, 10], 2, 2); // +X

  // Add a small 3-triangle curved fillet strip (tilted facets at 20 deg, 40 deg, 60 deg)
  const fBase = positions.length;
  positions.push(
    [22, 0, 10], [22, 5, 10], [23.8, 0, 9.3], [23.8, 5, 9.3],
    [25.2, 0, 7.8], [25.2, 5, 7.8], [26.0, 0, 5.8],
  );
  indices.push(
    fBase, fBase + 1, fBase + 2,
    fBase + 2, fBase + 1, fBase + 3,
    fBase + 2, fBase + 3, fBase + 4,
  );

  const totalInputTris = indices.length / 3; // 48 + 3 = 51
  const res = meshToBrep(
    { id: 'box_with_small_fillet', positions, indices },
    { minRegionTriangles: 6, distanceToleranceMM: 0.05, synthesizeFeatureTree: true },
  );

  assert.equal(res.strictCheck.valid, true, `strictCheck errors: ${JSON.stringify(res.strictCheck.errors)}`);
  const coveredTris = res.regions.reduce((sum, r) => sum + r.triangleIndices.length, 0);
  assert.equal(
    coveredTris,
    totalInputTris,
    `all ${totalInputTris} triangles (including 3-tri residual curved fillet) must be preserved, got ${coveredTris}`,
  );
  const residualRegs = res.regions.filter((r) => r.regionId.includes('residual_patch'));
  assert.ok(residualRegs.length >= 1, 'expected at least 1 residual_patch region');
  assert.equal(
    res.synthesizedFeatures.some((f) => f.kind === 'shell-patch'),
    true,
    'expected synthesized shell-patch feature for residual curved cluster',
  );
});
