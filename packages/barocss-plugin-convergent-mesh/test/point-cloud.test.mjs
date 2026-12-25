import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  CAD_ERROR_CODES,
  buildPointCloudDisplayBuffers,
  buildPointCloudOctree,
  downsamplePointCloudIndices,
  queryNearestToPoint,
  queryPointsWithinRadius,
  queryRayPointCloud,
  queryScreenPointCloud,
} from '@barocss/cad';
import {
  encodeBinaryE57,
  parseE57PointCloud,
  parsePlyPointCloud,
  parsePtsPointCloud,
  parseXyzPointCloud,
  PointCloudImportError,
  readPointCloud,
} from '../src/index.ts';

function buildBinaryPly(littleEndian) {
  const header = [
    'ply',
    `format ${littleEndian ? 'binary_little_endian' : 'binary_big_endian'} 1.0`,
    'comment synthetic scan fixture',
    'element vertex 3',
    'property float x',
    'property float y',
    'property float z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'property float intensity',
    'property float temperature',
    'element face 1',
    'property list uchar int vertex_indices',
    'end_header\n',
  ].join('\n');
  const headerBytes = new TextEncoder().encode(header);
  const stride = 23; // 3*4 + 3*1 + 4 + 4
  const buf = new ArrayBuffer(headerBytes.byteLength + 3 * stride + 13);
  const out = new Uint8Array(buf);
  out.set(headerBytes, 0);
  const dv = new DataView(buf);
  const pts = [
    [0, 0, 0, 255, 10, 20, 0.25, 21.5],
    [10, 5, 2, 20, 220, 40, 0.75, 24.0],
    [-4, 8, 12, 30, 80, 240, 1.0, 29.5],
  ];
  for (let i = 0; i < pts.length; i++) {
    const base = headerBytes.byteLength + i * stride;
    const [x, y, z, r, g, b, inten, temp] = pts[i];
    dv.setFloat32(base, x, littleEndian);
    dv.setFloat32(base + 4, y, littleEndian);
    dv.setFloat32(base + 8, z, littleEndian);
    dv.setUint8(base + 12, r);
    dv.setUint8(base + 13, g);
    dv.setUint8(base + 14, b);
    dv.setFloat32(base + 15, inten, littleEndian);
    dv.setFloat32(base + 19, temp, littleEndian);
  }
  return out;
}

test('PLY parser supports ASCII and binary LE/BE with RGB and arbitrary scalar properties', () => {
  const ascii = [
    'ply',
    'format ascii 1.0',
    'element vertex 3',
    'property float x',
    'property float y',
    'property float z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'property float intensity',
    'property float reflectance',
    'end_header',
    '1 2 3 255 0 0 0.2 10.5',
    '4 5 6 0 255 0 0.6 15.5',
    '7 8 9 0 0 255 1.0 25.5',
  ].join('\n');

  const parsedAscii = parsePlyPointCloud(ascii, { unit: 'cm' });
  assert.equal(parsedAscii.format, 'ply');
  assert.equal(parsedAscii.pointCount, 3);
  assert.deepEqual(Array.from(parsedAscii.positions.slice(0, 3)), [10, 20, 30]);
  assert.deepEqual(Array.from(parsedAscii.colors), [255, 0, 0, 0, 255, 0, 0, 0, 255]);
  assert.equal(parsedAscii.scalars.reflectance.min, 10.5);
  assert.equal(parsedAscii.scalars.reflectance.max, 25.5);

  for (const le of [true, false]) {
    const parsedBin = readPointCloud(buildBinaryPly(le), { filename: 'fixture.ply', unit: 'mm' });
    assert.equal(parsedBin.pointCount, 3);
    assert.deepEqual(Array.from(parsedBin.positions.slice(3, 6)), [10, 5, 2]);
    assert.deepEqual(Array.from(parsedBin.colors.slice(0, 6)), [255, 10, 20, 20, 220, 40]);
    assert.ok(Math.abs(parsedBin.scalars.temperature.max - 29.5) < 1e-4);
    assert.ok(Math.abs(parsedBin.intensity[1] - 0.75) < 1e-5);
  }
});

test('XYZ/CSV and PTS parsers handle headers, float RGB normalization, intensity, normals, and units', () => {
  const csv = [
    '# scanner export',
    'x,y,z,r,g,b,intensity,confidence',
    '0.0,0.0,0.0,1.0,0.0,0.0,0.1,0.95',
    '0.05,0.02,0.01,0.0,1.0,0.5,0.9,0.88',
  ].join('\n');
  const parsedCsv = parseXyzPointCloud(csv, { unit: 'm' });
  assert.equal(parsedCsv.pointCount, 2);
  assert.ok(Math.abs(parsedCsv.positions[3] - 50) < 1e-3);
  assert.deepEqual(Array.from(parsedCsv.colors), [255, 0, 0, 0, 255, 128]);
  assert.ok(Math.abs(parsedCsv.scalars.confidence.min - 0.88) < 1e-4);

  const pts = [
    '2',
    '10 20 30 -512 200 100 50',
    '15 25 35 1024 40 210 180',
  ].join('\n');
  const parsedPts = parsePtsPointCloud(pts, { unit: 'mm' });
  assert.equal(parsedPts.format, 'pts');
  assert.equal(parsedPts.pointCount, 2);
  assert.equal(parsedPts.scalars.intensity.min, -512);
  assert.equal(parsedPts.scalars.intensity.max, 1024);
  assert.deepEqual(Array.from(parsedPts.colors.slice(0, 3)), [200, 100, 50]);
});

test('E57 binary encoder/decoder round-trips paged streams and refuses unsupported compressed variants cleanly', () => {
  const rawPositions = new Float32Array([
    100, 200, 300,
    -50, 120, 450,
    0, 0, 1000,
    25, -75, 500,
  ]);
  const rawColors = new Uint8Array([
    240, 20, 10,
    10, 230, 30,
    40, 60, 250,
    200, 200, 200,
  ]);
  const rawIntensity = new Float32Array([0.1, 0.4, 0.9, 0.65]);
  const rawThermal = new Float32Array([18, 22, 31, 25]);
  const e57Bytes = encodeBinaryE57({
    positions: rawPositions,
    colors: rawColors,
    intensity: rawIntensity,
    scalars: { thermal: rawThermal },
    unit: 'm',
    pageSize: 256, // force multi-page CRC stripping
  });
  const parsed = readPointCloud(e57Bytes, { filename: 'fixture.e57' });
  assert.equal(parsed.format, 'e57');
  assert.equal(parsed.pointCount, 4);
  for (let i = 0; i < rawPositions.length; i++) {
    assert.ok(Math.abs(parsed.positions[i] - rawPositions[i]) < 1e-2, `coord ${i}`);
  }
  assert.deepEqual(Array.from(parsed.colors), Array.from(rawColors));
  assert.ok(Math.abs(parsed.scalars.thermal.max - 31) < 1e-3);

  // Refuse corrupted/unsupported codec packets cleanly with typed error.
  const dv = new DataView(e57Bytes.buffer, e57Bytes.byteOffset, e57Bytes.byteLength);
  const xmlLen = dv.getUint32(32, true);
  assert.ok(xmlLen > 10);
  const badMagic = e57Bytes.slice();
  badMagic[0] = 0x00;
  assert.throws(() => parseE57PointCloud(badMagic), err => err instanceof PointCloudImportError && err.code === 'INVALID_FORMAT');

  const futureVer = e57Bytes.slice();
  new DataView(futureVer.buffer).setUint32(8, 2, true);
  assert.throws(() => parseE57PointCloud(futureVer), err => err instanceof PointCloudImportError && err.code === 'E57_UNSUPPORTED_VARIANT');
});

test('Spatial octree picking, LOD downsampling, filtering, and property colormaps work accurately', () => {
  const n = 2000;
  const positions = new Float32Array(n * 3);
  const intensity = new Float32Array(n);
  const grade = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const angle = (i / n) * Math.PI * 12;
    positions[3 * i] = (i % 50) * 2;
    positions[3 * i + 1] = Math.floor(i / 50) * 2;
    positions[3 * i + 2] = Math.sin(angle) * 20;
    intensity[i] = i / (n - 1);
    grade[i] = i % 10;
  }

  const tree = buildPointCloudOctree(positions, { maxLeafPoints: 32 });
  assert.equal(tree.pointCount, n);

  const exactIdx = 1234;
  const target = [positions[3 * exactIdx], positions[3 * exactIdx + 1], positions[3 * exactIdx + 2]];
  const nearest = queryNearestToPoint(tree, positions, [target[0] + 0.05, target[1] - 0.05, target[2] + 0.02]);
  assert.ok(nearest);
  assert.equal(nearest.index, exactIdx);
  assert.ok(nearest.distance < 0.1);

  const rayHit = queryRayPointCloud(tree, positions, [target[0], target[1], 100], [0, 0, -1], 0.5);
  assert.ok(rayHit);
  assert.equal(rayHit.index, exactIdx);

  const screenHit = queryScreenPointCloud(
    tree,
    positions,
    p => [p[0] * 4 + 200, 300 - p[1] * 4, 0.5 - p[2] * 0.001],
    target[0] * 4 + 200.5,
    300 - target[1] * 4,
    8,
  );
  assert.ok(screenHit);
  assert.equal(screenHit.index, exactIdx);

  const within = queryPointsWithinRadius(tree, positions, target, 0.25);
  assert.ok(within.includes(exactIdx));

  const lod = downsamplePointCloudIndices(positions, n, { maxPoints: 250 });
  assert.equal(lod.length, 250);

  const display = buildPointCloudDisplayBuffers(
    {
      pointCount: n,
      positions,
      intensity,
      scalars: {
        intensity: { name: 'intensity', values: intensity, min: 0, max: 1 },
        grade: { name: 'grade', values: grade, min: 0, max: 9 },
      },
    },
    {
      colorMode: 'scalar',
      colorProperty: 'grade',
      colormap: 'viridis',
      filterProperty: 'z',
      filterMin: 0,
      filterMax: 25,
      subsample: 0.5,
    },
  );
  assert.ok(display.displayedCount > 0 && display.displayedCount <= display.activeCount);
  assert.ok(display.bounds.min[2] >= -1e-5);
  assert.deepEqual(display.valueRange, [0, 9]);
  assert.equal(display.effectiveColorMode, 'scalar');
});

test('#1411 preserves double-precision offset scan distances across PLY, XYZ, PTS, E57, octree snap, and display buffers', () => {
  const buildAsciiPly = (offsetX) => [
    'ply',
    'format ascii 1.0',
    'element vertex 3',
    'property double x',
    'property double y',
    'property double z',
    'end_header',
    `${offsetX} 0 0`,
    `${offsetX + 2} 1 0`,
    `${offsetX + 20} 0 0`,
  ].join('\n');

  const controls = [0, 1_000_000, 100_000_000];
  for (const offsetX of controls) {
    const parsed = parsePlyPointCloud(buildAsciiPly(offsetX), { unit: 'mm' });
    assert.equal(parsed.pointCount, 3);
    assert.equal(parsed.positions[0], offsetX);
    assert.equal(parsed.positions[1], 0);
    assert.equal(parsed.positions[2], 0);
    assert.equal(parsed.positions[3], offsetX + 2);
    assert.equal(parsed.positions[4], 1);
    assert.equal(parsed.positions[5], 0);
    assert.equal(parsed.positions[6], offsetX + 20);

    const d = Math.hypot(
      parsed.positions[3] - parsed.positions[0],
      parsed.positions[4] - parsed.positions[1],
      parsed.positions[5] - parsed.positions[2],
    );
    assert.ok(Math.abs(d - Math.sqrt(5)) < 1e-12, `offset=${offsetX} d=${d}`);

    // Both standard positive NDC and translated orthographic OpenGL NDC (z ≈ -0.97) snap vertex 1 accurately.
    const tree = buildPointCloudOctree(parsed.positions);
    for (const ndcZ of [0.5, -0.97]) {
      const proj = (p) => [(p[0] - offsetX) * 20 + 200, 300 - p[1] * 20, ndcZ];
      const hit1 = queryScreenPointCloud(tree, parsed.positions, proj, 240, 280, 6);
      assert.ok(hit1, `expected screen snap hit for offset=${offsetX} ndcZ=${ndcZ}`);
      assert.equal(hit1.index, 1);
      assert.equal(hit1.point[0], offsetX + 2);
      assert.equal(hit1.point[1], 1);
    }

    const display = buildPointCloudDisplayBuffers(parsed, {
      colorMode: 'elevation',
      elevationAxis: 'x',
      filterProperty: 'x',
      filterMin: offsetX + 1,
      filterMax: offsetX + 10,
    });
    assert.equal(display.activeCount, 1);
    assert.equal(display.positions[0], offsetX + 2);
    assert.equal(display.positions[1], 1);
  }

  // Origin control stays compact Float32 when exact; 1e8 offset promotes cleanly to Float64.
  assert.ok(parsePlyPointCloud(buildAsciiPly(0), { unit: 'mm' }).positions instanceof Float32Array);
  const offsetParsed = parsePlyPointCloud(buildAsciiPly(100_000_000), { unit: 'mm' });
  assert.ok(offsetParsed.positions instanceof Float64Array);

  // Binary double PLY (LE & BE), XYZ, PTS, and E57 double precision round-trip at X=100_000_000.
  for (const littleEndian of [true, false]) {
    const header = [
      'ply',
      `format ${littleEndian ? 'binary_little_endian' : 'binary_big_endian'} 1.0`,
      'element vertex 3',
      'property double x',
      'property double y',
      'property double z',
      'end_header\n',
    ].join('\n');
    const hb = new TextEncoder().encode(header);
    const bytes = new Uint8Array(hb.byteLength + 3 * 24);
    bytes.set(hb, 0);
    const dv = new DataView(bytes.buffer);
    const pts = [[100_000_000, 0, 0], [100_000_002, 1, 0], [100_000_020, 0, 0]];
    for (let i = 0; i < pts.length; i++) {
      dv.setFloat64(hb.byteLength + i * 24, pts[i][0], littleEndian);
      dv.setFloat64(hb.byteLength + i * 24 + 8, pts[i][1], littleEndian);
      dv.setFloat64(hb.byteLength + i * 24 + 16, pts[i][2], littleEndian);
    }
    const binParsed = parsePlyPointCloud(bytes, { unit: 'mm' });
    assert.equal(binParsed.positions[3], 100_000_002);
    assert.equal(binParsed.positions[6], 100_000_020);
  }

  const xyz = parseXyzPointCloud('100000000 0 0\n100000002 1 0\n100000020 0 0\n', { unit: 'mm' });
  assert.equal(xyz.positions[3], 100_000_002);
  const ptsParsed = parsePtsPointCloud('3\n100000000 0 0 100\n100000002 1 0 150\n100000020 0 0 200\n', { unit: 'mm' });
  assert.equal(ptsParsed.positions[3], 100_000_002);

  const e57Bytes = encodeBinaryE57({
    positions: new Float64Array([100_000_000, 0, 0, 100_000_002, 1, 0, 100_000_020, 0, 0]),
    unit: 'mm',
  });
  const e57Parsed = readPointCloud(e57Bytes, { filename: 'offset.e57', unit: 'mm' });
  assert.ok(e57Parsed.positions instanceof Float64Array);
  assert.equal(e57Parsed.positions[3], 100_000_002);
  assert.equal(e57Parsed.positions[6], 100_000_020);
});

test('point cloud imports expose the shared BarocssError refusal without rewriting format, name or message', () => {
  assert.throws(() => parsePlyPointCloud(''), error => {
    assert.ok(error instanceof PointCloudImportError && error instanceof BarocssError);
    assert.equal(error.name, 'PointCloudImportError');
    assert.equal(error.code, 'EMPTY_INPUT');
    assert.equal(error.format, 'ply');
    assert.equal(error.message, 'PLY: input is empty.');
    assert.equal(Object.hasOwn(error, 'where'), false);
    assert.equal(Object.hasOwn(error, 'details'), false);
    assert.ok(CAD_ERROR_CODES.includes(error.code));
    return true;
  });
});

test('#5178 encodeBinaryE57 preserves unit metadata on round-trip and sanitizes spaced/special XML scalar keys', () => {
  // 1) Unit round-trip without explicit parser unit override: inches, mm, cm, ft
  for (const unit of ['in', 'mm', 'cm', 'ft', 'm']) {
    const pts = new Float64Array([25.4, 50.8, 76.2, -12.7, 0, 304.8]);
    const e57 = encodeBinaryE57({
      positions: pts,
      unit,
      scalars: {
        'return count': new Float32Array([1, 2]),
        '123 sensor/temp': new Float32Array([22.5, 24.0]),
      },
    });
    const parsed = parseE57PointCloud(e57);
    assert.equal(parsed.pointCount, 2);
    for (let i = 0; i < pts.length; i++) {
      assert.ok(
        Math.abs(parsed.positions[i] - pts[i]) < 1e-6,
        `unit=${unit} coord[${i}]: expected ${pts[i]}, got ${parsed.positions[i]}`,
      );
    }
    assert.ok('return_count' in parsed.scalars, `expected sanitized scalar 'return_count', got ${Object.keys(parsed.scalars)}`);
    assert.ok('_123_sensor_temp' in parsed.scalars, `expected sanitized scalar '_123_sensor_temp', got ${Object.keys(parsed.scalars)}`);
    assert.equal('return' in parsed.scalars, false, 'must not truncate spaced scalar key to bogus tag');
    assert.equal(parsed.scalars.return_count.values[0], 1);
    assert.equal(parsed.scalars.return_count.values[1], 2);
    assert.equal(parsed.scalars._123_sensor_temp.values[0], 22.5);
  }

  // 2) Duplicate colliding scalar keys after sanitization are deduplicated cleanly
  const dupE57 = encodeBinaryE57({
    positions: new Float64Array([1, 2, 3]),
    unit: 'mm',
    scalars: {
      'a b': new Float32Array([10]),
      'a/b': new Float32Array([20]),
    },
  });
  const dupParsed = parseE57PointCloud(dupE57);
  assert.deepEqual(Object.keys(dupParsed.scalars).sort(), ['a_b', 'a_b_2']);
  assert.equal(dupParsed.scalars.a_b.values[0], 10);
  assert.equal(dupParsed.scalars.a_b_2.values[0], 20);

  // 3) Empty/whitespace scalar key is refused with RangeError
  assert.throws(
    () => encodeBinaryE57({ positions: new Float64Array([0, 0, 0]), scalars: { '   ': new Float32Array([1]) } }),
    RangeError,
  );
});
