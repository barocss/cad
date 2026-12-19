import test from 'node:test';
import assert from 'node:assert/strict';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { copyCadPreviewPacket, prepareCadPreviewMesh } from '../dist/packet.js';
import {
  MAX_GLB_PREVIEW_PACKETS,
  encodeCadPreviewGlb,
  encodeCadPreviewGlbWithReport,
} from '../dist/glb-preview.js';
import {
  analyzeGlbUvQuality,
  generateGlbUvAtlas,
  srgbChannelToLinear,
} from '../dist/glb-uv-pbr.js';

function square(surfaceId = 'plate', height = 0) {
  return {
    version: 0, surfaceId, revision: 7, lengthUnit: 'mm',
    coordinateSystem: 'right-handed-z-up', winding: 'ccw',
    positions: [0, 0, height, 1000, 0, height, 0, 1000, height, 1000, 1000, height],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 1, 3, 2],
    parameters: [2, 3, 7, 3, 2, 9, 7, 9],
    bounds: { min: [0, 0, height], max: [1000, 1000, height] },
  };
}

function parseGlb(bytes) {
  const view = new DataView(bytes);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  assert.equal(view.getUint32(8, true), bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  assert.equal(jsonLength % 4, 0);
  assert.equal(view.getUint32(16, true), 0x4e4f534a);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonLength)));
  const binaryStart = 20 + jsonLength;
  assert.equal(view.getUint32(binaryStart + 4, true), 0x004e4942);
  assert.equal(view.getUint32(binaryStart, true), json.buffers[0].byteLength);
  assert.equal(binaryStart + 8 + json.buffers[0].byteLength, bytes.byteLength);
  return { json, binaryStart: binaryStart + 8 };
}

test('owned renderer buffers keep XYZ and CAD parameters with an explicit scale', () => {
  const packet = square();
  const copy = copyCadPreviewPacket(packet);
  packet.positions[0] = 999;
  assert.equal(copy.positions[0], 0);
  const mesh = prepareCadPreviewMesh(copy, 0.001);
  assert.deepEqual(Array.from(mesh.positions), [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
  assert.deepEqual(Array.from(mesh.parameters), [2, 3, 7, 3, 2, 9, 7, 9]);
  assert.deepEqual(Array.from(mesh.indices), [0, 1, 2, 1, 3, 2]);
});

test('GLB stores metres, exact Float32 bounds, CAD provenance, and two surfaces', () => {
  const bytes = encodeCadPreviewGlb([square(), square('upper', 500)]);
  const { json, binaryStart } = parseGlb(bytes);
  assert.equal(json.asset.version, '2.0');
  assert.equal(json.scenes[0].nodes.length, 2);
  assert.equal(json.meshes.length, 2);
  assert.equal(json.materials[0].doubleSided, true);
  assert.deepEqual(json.accessors[0].min, [0, 0, 0]);
  assert.deepEqual(json.accessors[0].max, [1, 1, 0]);
  assert.deepEqual(json.accessors[4].min, [0, 0, 0.5]);
  assert.equal(json.nodes[1].extras.barocss.surfaceId, 'upper');
  assert.equal(json.nodes[1].extras.barocss.sourceLengthUnit, 'mm');
  const primitive = json.meshes[0].primitives[0];
  assert.equal(primitive.mode, 4);
  assert.equal(json.accessors[primitive.attributes._CAD_UV].type, 'VEC2');
  const positionView = json.bufferViews[json.accessors[primitive.attributes.POSITION].bufferView];
  const view = new DataView(bytes, binaryStart + positionView.byteOffset, positionView.byteLength);
  assert.equal(view.getFloat32(3 * 4, true), 1);
  for (const bufferView of json.bufferViews) assert.equal(bufferView.byteOffset % 4, 0);
});

test('Three.js GLTFLoader parses the generated GLB as two renderable meshes', async () => {
  const gltf = await new GLTFLoader().parseAsync(encodeCadPreviewGlb([square(), square('upper', 500)]), '');
  const loaded = [];
  gltf.scene.traverse(object => { if (object.isMesh) loaded.push(object); });
  assert.equal(loaded.length, 2);
  assert.equal(loaded[0].geometry.getAttribute('position').getX(1), 1);
  assert.equal(loaded[1].geometry.getAttribute('position').getZ(0), 0.5);
  assert.equal(loaded[0].geometry.index.count, 6);
  assert.equal(loaded[0].material.side, 2); // DoubleSide
});

test('rejects invalid packet data and Float32 collapse', () => {
  const inverted = square();
  inverted.indices = [0, 2, 1, 1, 3, 2];
  assert.throws(() => encodeCadPreviewGlb(inverted), /winding/);
  const wrongBounds = square();
  wrongBounds.bounds.max[0] = 999;
  assert.throws(() => encodeCadPreviewGlb(wrongBounds), /bounds/);
  const accessor = square();
  Object.defineProperty(accessor, 'positions', { get: () => { throw new Error('getter called'); }, enumerable: true });
  assert.throws(() => encodeCadPreviewGlb(accessor), /must be data/);
  const tiny = square();
  tiny.positions = [0, 0, 0, 1e-44, 0, 0, 0, 1e-44, 0, 1e-44, 1e-44, 0];
  tiny.bounds.max = [1e-44, 1e-44, 0];
  assert.throws(() => prepareCadPreviewMesh(tiny, 0.001), /collapses/);
  assert.throws(() => encodeCadPreviewGlb([square(), square()]), /unique/);
});

test('#4066 GLB TEXCOORD_0 UV atlas, preserved _CAD_UV, PBR material/COLOR_0 mapping, fallback, and UV distortion/overlap report', async () => {
  // 1. Box mesh with shared corners tests multi-chart face unwrapping, seam splitting, and zero-overlap packing
  const boxPositions = [
    // bottom z=0
    0, 0, 0, 100, 0, 0, 100, 60, 0, 0, 60, 0,
    // top z=40
    0, 0, 40, 100, 0, 40, 100, 60, 40, 0, 60, 40,
  ];
  const boxIndices = [
    // bottom (-Z)
    0, 3, 2, 0, 2, 1,
    // top (+Z)
    4, 5, 6, 4, 6, 7,
    // front (-Y)
    0, 1, 5, 0, 5, 4,
    // back (+Y)
    2, 3, 7, 2, 7, 6,
    // left (-X)
    3, 0, 4, 3, 4, 7,
    // right (+X)
    1, 2, 6, 1, 6, 5,
  ];
  const boxAtlas = generateGlbUvAtlas({ positions: boxPositions, indices: boxIndices });
  assert.equal(boxAtlas.report.schema, 'barocss-glb-uv-report');
  assert.equal(boxAtlas.report.chartCount, 6, 'box must unwrap into 6 planar charts');
  assert.ok(boxAtlas.report.seamSplitCount > 0, 'shared box corners must split along UV seams');
  assert.equal(boxAtlas.report.flippedTriangleCount, 0);
  assert.equal(boxAtlas.report.overlappingTrianglePairs, 0);
  assert.equal(boxAtlas.report.hasOverlap, false);
  assert.ok(boxAtlas.report.meanStretchDistortion <= 1.01, `expected isometric stretch ~1, got ${boxAtlas.report.meanStretchDistortion}`);
  assert.ok(boxAtlas.report.maxAreaDistortion <= 1.01, `expected uniform area scale ~1, got ${boxAtlas.report.maxAreaDistortion}`);
  assert.ok(boxAtlas.uvMin[0] >= 0 && boxAtlas.uvMin[1] >= 0 && boxAtlas.uvMax[0] <= 1 && boxAtlas.uvMax[1] <= 1);

  // 2. encodeCadPreviewGlbWithReport emits TEXCOORD_0 + preserves _CAD_UV + maps PBR metallic/roughness/sRGB->linear + COLOR_0
  const vertexColors = [
    1, 0, 0, 1,
    0, 1, 0, 1,
    0, 0, 1, 1,
    1, 1, 0, 1,
  ];
  const exported = encodeCadPreviewGlbWithReport([square('plate', 0), square('upper', 500)], {
    materials: {
      plate: { name: 'Anodized Blue', color: '#3366cc', metallic: 0.85, roughness: 0.25, opacity: 0.8 },
    },
    vertexColors: {
      plate: vertexColors,
    },
  });
  assert.equal(exported.report.schema, 'barocss-cad-preview-glb-report');
  assert.ok(exported.report.uvReport);
  assert.equal(exported.report.uvReport.hasOverlap, false);
  assert.equal(exported.report.uvReport.flippedTriangleCount, 0);
  assert.ok(exported.report.uvReport.meanStretchDistortion <= 1.01);

  const { json } = parseGlb(exported.glb);
  // Plate keeps BOTH TEXCOORD_0 (normalized [0,1]) and _CAD_UV (raw CAD params [2..7, 3..9])
  const platePrim = json.meshes[0].primitives[0];
  assert.ok(Number.isInteger(platePrim.attributes.TEXCOORD_0));
  assert.ok(Number.isInteger(platePrim.attributes._CAD_UV));
  assert.ok(Number.isInteger(platePrim.attributes.COLOR_0));
  const uvAcc = json.accessors[platePrim.attributes.TEXCOORD_0];
  assert.equal(uvAcc.type, 'VEC2');
  assert.ok(uvAcc.min[0] >= 0 && uvAcc.min[1] >= 0 && uvAcc.max[0] <= 1 && uvAcc.max[1] <= 1);

  // Plate material mapped to linear sRGB + metallic/roughness + BLEND alphaMode
  const plateMat = json.materials[platePrim.material];
  assert.equal(plateMat.name, 'Anodized Blue');
  assert.ok(Math.abs(plateMat.pbrMetallicRoughness.baseColorFactor[0] - srgbChannelToLinear(0x33 / 255)) < 1e-6);
  assert.ok(Math.abs(plateMat.pbrMetallicRoughness.baseColorFactor[2] - srgbChannelToLinear(0xcc / 255)) < 1e-6);
  assert.ok(Math.abs(plateMat.pbrMetallicRoughness.baseColorFactor[3] - 0.8) < 1e-6);
  assert.equal(plateMat.pbrMetallicRoughness.metallicFactor, 0.85);
  assert.equal(plateMat.pbrMetallicRoughness.roughnessFactor, 0.25);
  assert.equal(plateMat.alphaMode, 'BLEND');

  // Unstyled second surface ('upper') keeps exact default fallback ([0.8, 0.8, 0.8, 1], metallic 0, roughness 1)
  const upperPrim = json.meshes[1].primitives[0];
  const upperMat = json.materials[upperPrim.material];
  assert.deepEqual(upperMat.pbrMetallicRoughness.baseColorFactor, [0.8, 0.8, 0.8, 1]);
  assert.equal(upperMat.pbrMetallicRoughness.metallicFactor, 0);
  assert.equal(upperMat.pbrMetallicRoughness.roughnessFactor, 1);

  // Three.js GLTFLoader sees standard `uv`, custom `_CAD_UV`, `color`, and PBR material factors
  const loaded = await new GLTFLoader().parseAsync(exported.glb, '');
  const loadedMeshes = [];
  loaded.scene.traverse(obj => { if (obj.isMesh) loadedMeshes.push(obj); });
  assert.equal(loadedMeshes.length, 2);
  assert.ok(loadedMeshes[0].geometry.getAttribute('uv'), 'Three.js must load TEXCOORD_0 as uv attribute');
  const loadedCadUv = loadedMeshes[0].geometry.getAttribute('_cad_uv') ?? loadedMeshes[0].geometry.getAttribute('_CAD_UV');
  assert.ok(loadedCadUv, 'Three.js must preserve _CAD_UV separately');
  assert.equal(loadedCadUv.getX(0), 2);
  assert.equal(loadedCadUv.getY(0), 3);
  assert.ok(loadedMeshes[0].geometry.getAttribute('color'), 'Three.js must load COLOR_0 as color attribute');
  assert.ok(Math.abs(loadedMeshes[0].material.metalness - 0.85) < 1e-5);
  assert.ok(Math.abs(loadedMeshes[0].material.roughness - 0.25) < 1e-5);
  assert.equal(loadedMeshes[0].material.transparent, true);
  assert.equal(loadedMeshes[1].material.metalness, 0);
  assert.equal(loadedMeshes[1].material.roughness, 1);

  // 3. analyzeGlbUvQuality detects overlapping, flipped, and highly stretched UVs
  const badReport = analyzeGlbUvQuality(
    [0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 0, 0, 20, 0, 0, 10, 10, 0],
    // Second triangle intentionally overlaps first triangle and is wound backwards (flipped)
    [0, 0, 0.8, 0, 0, 0.2, 0.1, 0.05, 0.1, 0.15, 0.9, 0.05],
    [0, 1, 2, 3, 4, 5],
  );
  assert.equal(badReport.hasOverlap, true);
  assert.ok(badReport.overlappingTrianglePairs >= 1);
  assert.equal(badReport.flippedTriangleCount, 1);
  assert.ok(badReport.maxStretchDistortion > 1.5);

  // 4. Rejects wrong-length or non-finite vertexColors even when textureUv: true (#1305)
  assert.throws(
    () => encodeCadPreviewGlbWithReport([square('plate', 0)], {
      textureUv: true,
      vertexColors: { plate: [1, 0, 0, 1] }, // too short (expected 16 floats)
    }),
    RangeError,
  );
  assert.throws(
    () => encodeCadPreviewGlbWithReport([square('plate', 0)], {
      textureUv: true,
      vertexColors: {
        plate: [1, Number.NaN, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 0, 1],
      },
    }),
    RangeError,
  );
});

test('#4905 encodes 108+ distinct preview packets as valid glTF 2.0 binary and enforces MAX_GLB_PREVIEW_PACKETS', () => {
  assert.equal(MAX_GLB_PREVIEW_PACKETS, 4096);
  const packetCount = 108;
  const packets = Array.from({ length: packetCount }, (_, i) => square(`part_${i}`, i * 10));

  const bytes = encodeCadPreviewGlb(packets);
  const { json } = parseGlb(bytes);
  assert.equal(json.asset.version, '2.0');
  assert.equal(json.scenes[0].nodes.length, packetCount);
  assert.equal(json.meshes.length, packetCount);
  assert.equal(json.nodes[0].extras.barocss.surfaceId, 'part_0');
  assert.equal(json.nodes[packetCount - 1].extras.barocss.surfaceId, `part_${packetCount - 1}`);
  for (const bufferView of json.bufferViews) assert.equal(bufferView.byteOffset % 4, 0);

  const reported = encodeCadPreviewGlbWithReport(packets, { textureUv: false });
  const reportedGlb = parseGlb(reported.glb);
  assert.equal(reportedGlb.json.meshes.length, packetCount);
  assert.equal(reported.report.surfaces.length, packetCount);

  assert.throws(() => encodeCadPreviewGlb([]), /GLB needs 1\.\.4096 preview packets/);
  assert.throws(() => encodeCadPreviewGlbWithReport([]), /GLB needs 1\.\.4096 preview packets/);
  assert.throws(
    () => encodeCadPreviewGlb(Array.from({ length: MAX_GLB_PREVIEW_PACKETS + 1 }, (_, i) => square(`overflow_${i}`, 0))),
    RangeError,
  );
  assert.throws(
    () => encodeCadPreviewGlbWithReport(Array.from({ length: MAX_GLB_PREVIEW_PACKETS + 1 }, (_, i) => square(`overflow_${i}`, 0))),
    RangeError,
  );
});
