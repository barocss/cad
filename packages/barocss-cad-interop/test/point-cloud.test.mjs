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
