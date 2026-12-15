import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyConvergentMeshFeature,
  encodeBinaryE57,
  meshToBrep,
  parseE57PointCloud,
  parsePlyPointCloud,
  PointCloudImportError,
} from '../src/index.ts';

function makeBoxMesh() {
  const positions = [
    [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
    [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10],
  ];
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ];
  return { id: 'fuzz_box', positions, indices };
}

function buildBinaryPly(headerLines, payloadBytes) {
  const header = new TextEncoder().encode(`${headerLines.join('\n')}\n`);
  const out = new Uint8Array(header.length + payloadBytes.length);
  out.set(header, 0);
  out.set(payloadBytes, header.length);
  return out;
}

function patchE57Xml(baseE57, replacer) {
  // Rewrite the XML section of a valid encoded E57 buffer (with valid CRC32C pages).
  const view = new DataView(baseE57.buffer, baseE57.byteOffset, baseE57.byteLength);
  const pageSize = view.getUint32(40, true);
  const payloadPerPage = pageSize - 4;
  const xmlPhysOffset = view.getUint32(24, true);
  const xmlLogicalLen = view.getUint32(32, true);
  const totalPages = Math.floor(baseE57.byteLength / pageSize);

  const logical = new Uint8Array(totalPages * payloadPerPage);
  for (let p = 0; p < totalPages; p++) {
    logical.set(baseE57.subarray(p * pageSize, p * pageSize + payloadPerPage), p * payloadPerPage);
  }
  const xmlStartLogical = Math.floor(xmlPhysOffset / pageSize) * payloadPerPage + (xmlPhysOffset % pageSize);
  const oldXml = new TextDecoder().decode(logical.subarray(xmlStartLogical, xmlStartLogical + xmlLogicalLen));
  const newXml = replacer(oldXml);
  const newXmlBytes = new TextEncoder().encode(newXml);

  const newTotalLogical = xmlStartLogical + newXmlBytes.length;
  const newTotalPages = Math.ceil(newTotalLogical / payloadPerPage);
  const newLogical = new Uint8Array(newTotalPages * payloadPerPage);
  newLogical.set(logical.subarray(0, xmlStartLogical), 0);
  newLogical.set(newXmlBytes, xmlStartLogical);

  const hdr = new DataView(newLogical.buffer, 0, 48);
  const newFilePhysLen = newTotalPages * pageSize;
  hdr.setUint32(16, newFilePhysLen, true);
  hdr.setUint32(20, 0, true);
  hdr.setUint32(32, newXmlBytes.length, true);
  hdr.setUint32(36, 0, true);

  const out = new Uint8Array(newFilePhysLen);
  for (let p = 0; p < newTotalPages; p++) {
    out.set(newLogical.subarray(p * payloadPerPage, (p + 1) * payloadPerPage), p * pageSize);
  }
  return out;
}

test('convergent-mesh sweep: meshToBrep & applyConvergentMeshFeature reject non-finite and out-of-range options', () => {
  const mesh = makeBoxMesh();

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -0.1]) {
    assert.throws(() => meshToBrep(mesh, { distanceToleranceMM: bad }));
    assert.throws(() => meshToBrep(mesh, { normalAngleDeg: bad }));
  }
  assert.throws(() => meshToBrep(mesh, { normalAngleDeg: 180 }));
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1.5]) {
    assert.throws(() => meshToBrep(mesh, { minRegionTriangles: bad }));
  }

  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'datum-plane-cut', origin: [Number.NaN, 0, 5], normal: [0, 0, 1],
  }));
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'datum-plane-cut', origin: [0, 0, 5], normal: [0, 0, 0],
  }));
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'datum-plane-cut', origin: [0, 0, 5], normal: [Number.POSITIVE_INFINITY, 0, 0],
  }));

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 0, -2]) {
    assert.throws(() => applyConvergentMeshFeature(mesh, {
      kind: 'mounting-boss', origin: [5, 5, 10], axis: [0, 0, 1], radius: bad, height: 5,
    }));
    assert.throws(() => applyConvergentMeshFeature(mesh, {
      kind: 'mounting-boss', origin: [5, 5, 10], axis: [0, 0, 1], radius: 2, height: bad,
    }));
  }
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'cylindrical-hole', origin: [5, 5, 10], axis: [0, 0, 0], radius: 2, depth: 5,
  }));
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'cylindrical-hole', origin: [5, 5, 10], axis: [0, 0, 1], radius: 2, depth: 5, radialSegments: Number.NaN,
  }));
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'cylindrical-hole', origin: [5, 5, 10], axis: [0, 0, 1], radius: 2, depth: 5, radialSegments: 1000,
  }));
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'unknown-op', origin: [5, 5, 10], axis: [0, 0, 1],
  }));
});

test('#3977 PLY: rejects huge vertex count before allocating buffers (binary & ASCII) with TRUNCATED_DATA', () => {
  const hugeBinary = buildBinaryPly([
    'ply',
    'format binary_little_endian 1.0',
    'element vertex 500000000',
    'property float x',
    'property float y',
    'property float z',
    'end_header',
  ], new Uint8Array(12));
  assert.throws(
    () => parsePlyPointCloud(hugeBinary),
    err => err instanceof PointCloudImportError && err.code === 'TRUNCATED_DATA',
  );

  const hugeAscii = [
    'ply',
    'format ascii 1.0',
    'element vertex 500000000',
    'property float x',
    'property float y',
    'property float z',
    'end_header',
    '0 0 0',
  ].join('\n');
  assert.throws(
    () => parsePlyPointCloud(hugeAscii),
    err => err instanceof PointCloudImportError && err.code === 'TRUNCATED_DATA',
  );

  const hugePriorElement = buildBinaryPly([
    'ply',
    'format binary_little_endian 1.0',
    'element face 500000000',
    'property list uchar int vertex_indices',
    'element vertex 1',
    'property float x',
    'property float y',
    'property float z',
    'end_header',
  ], new Uint8Array(16));
  assert.throws(
    () => parsePlyPointCloud(hugePriorElement),
    err => err instanceof PointCloudImportError && err.code === 'TRUNCATED_DATA',
  );
});

test('#3977 PLY: rejects float/double list countKind and negative binary listCount', () => {
  const floatListCount = buildBinaryPly([
    'ply',
    'format binary_little_endian 1.0',
    'element meta 1',
    'property list float int indices',
    'element vertex 1',
    'property float x',
    'property float y',
    'property float z',
    'end_header',
  ], new Uint8Array(16));
  const dvFloat = new DataView(floatListCount.buffer, floatListCount.byteLength - 16);
  dvFloat.setFloat32(0, Number.NaN, true);
  assert.throws(
    () => parsePlyPointCloud(floatListCount),
    err => err instanceof PointCloudImportError && err.code === 'INVALID_HEADER',
  );

  const negPayload = new Uint8Array(16);
  const dvNeg = new DataView(negPayload.buffer);
  dvNeg.setInt32(0, -1, true);
  dvNeg.setFloat32(4, 1, true);
  dvNeg.setFloat32(8, 2, true);
  dvNeg.setFloat32(12, 3, true);
  const negListCount = buildBinaryPly([
    'ply',
    'format binary_little_endian 1.0',
    'element meta 1',
    'property list int int indices',
    'element vertex 1',
    'property float x',
    'property float y',
    'property float z',
    'end_header',
  ], negPayload);
  assert.throws(
    () => parsePlyPointCloud(negListCount),
    err => err instanceof PointCloudImportError && err.code === 'INVALID_FORMAT',
  );

  // Prototype-key property type lookup must also be rejected cleanly
  const protoProp = [
    'ply',
    'format ascii 1.0',
    'element vertex 1',
    'property toString x',
    'property float y',
    'property float z',
    'end_header',
    '0 0 0',
  ].join('\n');
  assert.throws(
    () => parsePlyPointCloud(protoProp),
    err => err instanceof PointCloudImportError && err.code === 'INVALID_HEADER',
  );
});

test('#3978 E57: rejects NaN/Infinity coords, normalizes non-unit pose quaternions, rejects zero/non-finite pose, guards recordCount OOM & pageSize', () => {
  // 1. Non-finite coordinates in E57 Cartesian Float32/Float64 stream
  for (const badCoord of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const badF32 = encodeBinaryE57({ positions: new Float32Array([badCoord, 1, 2]) });
    assert.throws(
      () => parseE57PointCloud(badF32),
      err => err instanceof PointCloudImportError && err.code === 'INVALID_FORMAT',
    );
    const badF64 = encodeBinaryE57({ positions: new Float64Array([1, badCoord, 2]) });
    assert.throws(
      () => parseE57PointCloud(badF64),
      err => err instanceof PointCloudImportError && err.code === 'INVALID_FORMAT',
    );
  }

  // 2. Non-unit pose quaternion (w=1, x=1, y=0, z=0 => 90° around X) must be normalized so rotation is rigid!
  const baseValid = encodeBinaryE57({ positions: new Float64Array([0, 1000, 0]), unit: 'm' });
  const unnormPoseE57 = patchE57Xml(baseValid, xml =>
    xml.replace(
      '<points ',
      `<pose type="Structure">
        <rotation type="Structure"><w>1</w><x>1</x><y>0</y><z>0</z></rotation>
        <translation type="Structure"><x>0</x><y>0</y><z>0</z></translation>
      </pose>
      <points `,
    ),
  );
  const rotated = parseE57PointCloud(unnormPoseE57, { unit: 'm' });
  assert.equal(rotated.pointCount, 1);
  // Rigid +90° rotation about X maps (0, 1m, 0) -> (0, 0, 1m) = (0, 0, 1000mm), NOT (0, -1000, 2000)!
  assert.ok(Math.abs(rotated.positions[0]) < 1e-6, `expected x≈0, got ${rotated.positions[0]}`);
  assert.ok(Math.abs(rotated.positions[1]) < 1e-6, `expected y≈0, got ${rotated.positions[1]}`);
  assert.ok(Math.abs(rotated.positions[2] - 1000) < 1e-6, `expected z≈1000, got ${rotated.positions[2]}`);

  // 3. Zero-norm and non-finite pose quaternions must throw INVALID_HEADER
  const zeroPoseE57 = patchE57Xml(baseValid, xml =>
    xml.replace(
      '<points ',
      `<pose type="Structure">
        <rotation type="Structure"><w>0</w><x>0</x><y>0</y><z>0</z></rotation>
        <translation type="Structure"><x>0</x><y>0</y><z>0</z></translation>
      </pose>
      <points `,
    ),
  );
  assert.throws(
    () => parseE57PointCloud(zeroPoseE57),
    err => err instanceof PointCloudImportError && err.code === 'INVALID_HEADER',
  );

  const nanPoseE57 = patchE57Xml(baseValid, xml =>
    xml.replace(
      '<points ',
      `<pose type="Structure">
        <rotation type="Structure"><w>NaN</w><x>0</x><y>0</y><z>0</z></rotation>
        <translation type="Structure"><x>0</x><y>0</y><z>0</z></translation>
      </pose>
      <points `,
    ),
  );
  assert.throws(
    () => parseE57PointCloud(nanPoseE57),
    err => err instanceof PointCloudImportError && err.code === 'INVALID_HEADER',
  );

  // 4. Huge recordCount in XML on small file must fail with TRUNCATED_DATA before buffer allocation
  const oomRecordCountE57 = patchE57Xml(baseValid, xml =>
    xml.replace(/recordCount="\d+"/, 'recordCount="500000000"'),
  );
  assert.throws(
    () => parseE57PointCloud(oomRecordCountE57),
    err => err instanceof PointCloudImportError && err.code === 'TRUNCATED_DATA',
  );

  // 5. encodeBinaryE57 rejects invalid pageSize with RangeError
  for (const badPageSize of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -128, 64, 127]) {
    assert.throws(
      () => encodeBinaryE57({ positions: [0, 0, 0], pageSize: badPageSize }),
      RangeError,
    );
  }
});
