import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

async function loadPointCloudInterop() {
  const entry = resolve(dirname(fileURLToPath(import.meta.url)), '../src/point-cloud.ts');
  const res = await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    write: false,
  });
  const code = res.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

test('point-cloud interop module parses synthetic PLY/XYZ/PTS/E57 and writes glTF 2.0 POINTS GLB', async () => {
  const {
    buildPointCloudOctree,
    encodeBinaryE57,
    encodePointCloudGlb,
    preparePointCloudInterchangePacket,
    queryNearestToPoint,
    readPointCloud,
  } = await loadPointCloudInterop();
  const ply = [
    'ply',
    'format ascii 1.0',
    'element vertex 3',
    'property float x',
    'property float y',
    'property float z',
    'property float intensity',
    'end_header',
    '0 0 0 0.2',
    '100 0 10 0.5',
    '50 80 20 0.9',
  ].join('\n');

  const cloud = readPointCloud(ply, { filename: 'scan.ply', unit: 'mm' });
  const tree = buildPointCloudOctree(cloud.positions);
  const snap = queryNearestToPoint(tree, cloud.positions, [100.1, -0.1, 10]);
  assert.ok(snap);
  assert.equal(snap.index, 1);

  const packet = preparePointCloudInterchangePacket('scan_part', cloud, { colorMode: 'intensity', colormap: 'turbo' });
  assert.equal(packet.displayedCount, 3);
  const glb = encodePointCloudGlb(packet);
  const view = new DataView(glb);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  const jsonLen = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLen)));
  assert.equal(json.meshes[0].primitives[0].mode, 0);
  assert.equal(json.accessors[0].count, 3);

  const e57 = encodeBinaryE57({ positions: cloud.positions, intensity: cloud.intensity, unit: 'm' });
  const roundTrip = readPointCloud(e57, { filename: 'scan.e57' });
  assert.equal(roundTrip.pointCount, 3);
});

test('#3885 encodePointCloudGlb computes exact Float32 accessor min/max, handles displayedCount=0 cleanly, and rejects invalid buffers', async () => {
  const { encodePointCloudGlb } = await loadPointCloudInterop();

  // 1. Float32 vs Float64 rounding case: 100 mm -> 0.1 f64 vs 0.10000000149011612 f32
  const packet = {
    version: 1,
    id: 'f32_bounds_cloud',
    format: 'xyz',
    lengthUnit: 'mm',
    pointCount: 2,
    displayedCount: 2,
    positions: new Float64Array([100, -100, 300, -300, 200, 700]),
    colors: new Float32Array([1, 0, 0, 0, 1, 0]),
    bounds: { min: [-300, -100, 300], max: [100, 200, 700] },
    colorMode: 'rgb',
    scalarNames: [],
  };
  const glb = encodePointCloudGlb(packet);
  const view = new DataView(glb);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  assert.equal(view.getUint32(8, true), glb.byteLength);
  const jsonLen = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLen)));
  const binHeaderAt = 20 + jsonLen;
  assert.equal(view.getUint32(binHeaderAt + 4, true), 0x004e4942);
  const posF32 = new Float32Array(glb.slice(binHeaderAt + 8, binHeaderAt + 8 + 2 * 12));

  // Verify every stored Float32 coordinate lies within [min, max] AND min/max match actual Float32 extrema
  const acc = json.accessors[0];
  for (let axis = 0; axis < 3; axis++) {
    const vals = [posF32[axis], posF32[3 + axis]];
    assert.equal(acc.min[axis], Math.min(...vals), `axis ${axis} min must equal exact Float32 minimum`);
    assert.equal(acc.max[axis], Math.max(...vals), `axis ${axis} max must equal exact Float32 maximum`);
    for (const v of vals) {
      assert.ok(v >= acc.min[axis] && v <= acc.max[axis], `axis ${axis}: stored f32 ${v} outside [${acc.min[axis]}, ${acc.max[axis]}]`);
    }
  }
  assert.equal(acc.max[0], Math.fround(0.1));

  // 2. Empty point cloud (displayedCount === 0) produces valid glTF 2.0 empty scene with no 0-length buffers/accessors/BIN chunk
  const emptyGlb = encodePointCloudGlb({
    ...packet,
    id: 'empty_cloud',
    pointCount: 0,
    displayedCount: 0,
    positions: new Float32Array(0),
    colors: new Float32Array(0),
  });
  const eView = new DataView(emptyGlb);
  assert.equal(eView.getUint32(0, true), 0x46546c67);
  assert.equal(eView.getUint32(4, true), 2);
  const eJsonLen = eView.getUint32(12, true);
  assert.equal(eView.getUint32(8, true), 12 + 8 + eJsonLen, 'empty GLB must omit 0-byte BIN chunk');
  const eJson = JSON.parse(new TextDecoder().decode(new Uint8Array(emptyGlb, 20, eJsonLen)));
  assert.equal(eJson.buffers, undefined);
  assert.equal(eJson.bufferViews, undefined);
  assert.equal(eJson.accessors, undefined);
  assert.equal(eJson.meshes, undefined);
  assert.equal(eJson.nodes[0].name, 'empty_cloud');

  // 3. Reject negative/non-integer displayedCount, short buffers, and non-finite coordinates/colors
  assert.throws(() => encodePointCloudGlb({ ...packet, displayedCount: -1 }), RangeError);
  assert.throws(() => encodePointCloudGlb({ ...packet, displayedCount: 1.5 }), RangeError);
  assert.throws(() => encodePointCloudGlb({ ...packet, displayedCount: 5 }), RangeError);
  assert.throws(() => encodePointCloudGlb({ ...packet, colors: new Float32Array(3) }), RangeError);
  assert.throws(
    () => encodePointCloudGlb({ ...packet, positions: new Float64Array([Number.NaN, 0, 0, 1, 2, 3]) }),
    RangeError,
  );
  assert.throws(
    () => encodePointCloudGlb({ ...packet, colors: new Float32Array([Number.POSITIVE_INFINITY, 0, 0, 0, 1, 0]) }),
    RangeError,
  );
});
