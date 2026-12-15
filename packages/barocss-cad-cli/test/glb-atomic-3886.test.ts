import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { withNode } from '@barocss/cad-model/doc/graph';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { srgbChannelToLinear } from '@barocss/cad-model/io/glbMaterial';
import { exportDocument } from '../src/export.ts';
import { encodeBodiesGlb, encodeBodiesGlbWithReport } from '../src/glb.ts';
import { CliRefusalError, writeAtomicBytes } from '../src/refusal.ts';

function parseGlb(bytes: Uint8Array): { json: Record<string, unknown>; bin: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  assert.equal(view.getUint32(8, true), bytes.byteLength);
  const jsonLen = view.getUint32(12, true);
  assert.equal(view.getUint32(16, true), 0x4e4f534a);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen))) as Record<string, unknown>;
  const binHeader = 20 + jsonLen;
  const binLen = view.getUint32(binHeader, true);
  assert.equal(view.getUint32(binHeader + 4, true), 0x004e4942);
  const bin = bytes.subarray(binHeader + 8, binHeader + 8 + binLen);
  return { json, bin };
}

test('#3886 encodeBodiesGlb computes exact Float32 accessor min/max, enforces unit normals, and rejects non-finite positions', () => {
  const doc = emptyDoc();
  const body = {
    key: 'part_1',
    mesh: {
      // 100 mm -> 0.1 f64 vs 0.10000000149011612 f32 (would trigger ACCESSOR_MAX_MISMATCH if computed in f64)
      positions: new Float64Array([
        0, 0, 0,
        100, -100, 300,
        -300, 200, 700,
      ]),
      // Includes zero-length normal [0, 0, 0], non-unit normal [3, 4, 0], and NaN normal
      normals: new Float64Array([
        0, 0, 0,
        3, 4, 0,
        Number.NaN, 0, 0,
      ]),
      indices: new Uint32Array([0, 1, 2]),
    },
  } as unknown as Parameters<typeof encodeBodiesGlb>[0][number];

  const glb = encodeBodiesGlb([body], doc, 'test-3886');
  const { json, bin } = parseGlb(glb);
  const accessors = json.accessors as Array<{ bufferView: number; count: number; min?: number[]; max?: number[] }>;
  const bufferViews = json.bufferViews as Array<{ byteOffset: number; byteLength: number }>;

  const posAcc = accessors[0];
  const posView = bufferViews[posAcc.bufferView];
  const posF32 = new Float32Array(bin.buffer, bin.byteOffset + posView.byteOffset, posAcc.count * 3);
  for (let axis = 0; axis < 3; axis++) {
    const vals = [posF32[axis], posF32[3 + axis], posF32[6 + axis]];
    assert.equal(posAcc.min?.[axis], Math.min(...vals), `axis ${axis} min must match exact stored Float32 value`);
    assert.equal(posAcc.max?.[axis], Math.max(...vals), `axis ${axis} max must match exact stored Float32 value`);
    for (const v of vals) {
      assert.ok(v >= (posAcc.min?.[axis] ?? Infinity) && v <= (posAcc.max?.[axis] ?? -Infinity));
    }
  }
  assert.equal(posAcc.max?.[0], Math.fround(0.1));

  // Verify ALL NORMAL vectors are unit length (glTF 2.0 §3.7.2.1), with [0, 0, 1] fallback on zero/NaN
  const normAcc = accessors[1];
  const normView = bufferViews[normAcc.bufferView];
  const normF32 = new Float32Array(bin.buffer, bin.byteOffset + normView.byteOffset, normAcc.count * 3);
  for (let i = 0; i < normAcc.count; i++) {
    const nx = normF32[i * 3];
    const ny = normF32[i * 3 + 1];
    const nz = normF32[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    assert.ok(Math.abs(len - 1) < 1e-5, `normal[${i}] must be unit length, got ${len}`);
  }
  assert.deepEqual([normF32[0], normF32[1], normF32[2]], [0, 0, 1]);
  assert.ok(Math.abs(normF32[3] - 0.6) < 1e-5 && Math.abs(normF32[4] - 0.8) < 1e-5);
  assert.deepEqual([normF32[6], normF32[7], normF32[8]], [0, 0, 1]);

  // Reject non-finite vertex positions with CliRefusalError('INVALID_MESH')
  const badBody = {
    key: 'bad_part',
    mesh: {
      positions: new Float64Array([0, 0, 0, Number.NaN, 0, 0, 0, 10, 0]),
      normals: new Float64Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
  } as unknown as Parameters<typeof encodeBodiesGlb>[0][number];
  assert.throws(
    () => encodeBodiesGlb([badBody], doc),
    (err: unknown) => err instanceof CliRefusalError && err.refusal.code === 'INVALID_MESH',
  );
});

test('#3886 writeAtomicBytes handles rapid same-millisecond writes in the same directory without temp-file collision', () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-atomic-3886-'));
  try {
    const writes = 40;
    for (let i = 0; i < writes; i++) {
      const target = join(dir, `out-${i}.json`);
      const payload = JSON.stringify({ index: i, value: `payload-${i}` });
      const res = writeAtomicBytes(target, payload);
      assert.equal(res.bytes, Buffer.byteLength(payload));
    }
    for (let i = 0; i < writes; i++) {
      const content = JSON.parse(readFileSync(join(dir, `out-${i}.json`), 'utf8')) as { index: number; value: string };
      assert.equal(content.index, i);
      assert.equal(content.value, `payload-${i}`);
    }
    // Zero leftover .tmp files in directory
    const leftovers = readdirSync(dir).filter(f => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#4066 encodeBodiesGlbWithReport & exportDocument(glb): TEXCOORD_0 UV unwrap/atlas, UV distortion/overlap report, document PBR materials, per-face COLOR_0 & no-material fallback', async () => {
  // Build a real evaluated B-Rep document with a rectangular block + cylindrical boss (both planar & curved faces)
  let baseDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [60, 40],
  });
  baseDoc = withNode(baseDoc, {
    kind: 'extrude',
    sketch: 0,
    height: 20,
  });
  baseDoc = withNode(baseDoc, {
    kind: 'sketch',
    profile: 'circle',
    center: [30, 20],
    radius: 10,
  });
  baseDoc = withNode(baseDoc, {
    kind: 'extrude',
    sketch: 2,
    from: 20,
    height: 15,
    op: 'new',
  });

  const evalRes = evaluateDoc(baseDoc, 0, 8, false);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  assert.equal(evalRes.bodies.length, 2);
  const [boxBody, cylBody] = [...evalRes.bodies].sort((a, b) => (a.key < b.key ? -1 : 1));

  // 1. Document WITHOUT any materials/appearances/colors keeps exact legacy fallback PBR values + emits valid TEXCOORD_0
  const plainExport = encodeBodiesGlbWithReport(evalRes.bodies, baseDoc, 'plain-4066');
  const plainParsed = parseGlb(plainExport.glb);
  const plainMats = plainParsed.json.materials as Array<{ pbrMetallicRoughness: { baseColorFactor: number[]; metallicFactor: number; roughnessFactor: number } }>;
  assert.equal(plainMats.length, 2);
  for (const mat of plainMats) {
    assert.deepEqual(mat.pbrMetallicRoughness.baseColorFactor, [0.72, 0.75, 0.79, 1]);
    assert.equal(mat.pbrMetallicRoughness.metallicFactor, 0.2);
    assert.equal(mat.pbrMetallicRoughness.roughnessFactor, 0.55);
  }
  assert.equal(plainExport.materials.every(m => m.source === 'fallback'), true);
  assert.equal(plainExport.uvReport.hasOverlap, false);
  assert.equal(plainExport.uvReport.flippedTriangleCount, 0);
  assert.ok(plainExport.uvReport.chartCount >= 9, `box (6) + cylinder (3) must yield >=9 UV charts, got ${plainExport.uvReport.chartCount}`);
  assert.ok(plainExport.uvReport.meanStretchDistortion <= 1.05, `expected low UV stretch <= 1.05, got ${plainExport.uvReport.meanStretchDistortion}`);

  // Verify TEXCOORD_0 accessor exists on every primitive and all UV coordinates lie in [0, 1]
  const plainMeshes = plainParsed.json.meshes as Array<{ primitives: Array<{ attributes: Record<string, number> }> }>;
  const plainAccessors = plainParsed.json.accessors as Array<{ type: string; min?: number[]; max?: number[] }>;
  for (const mesh of plainMeshes) {
    const uvIdx = mesh.primitives[0].attributes.TEXCOORD_0;
    assert.ok(Number.isInteger(uvIdx), 'every GLB body primitive must export TEXCOORD_0');
    const uvAcc = plainAccessors[uvIdx];
    assert.equal(uvAcc.type, 'VEC2');
    assert.ok((uvAcc.min?.[0] ?? -1) >= 0 && (uvAcc.min?.[1] ?? -1) >= 0);
    assert.ok((uvAcc.max?.[0] ?? 2) <= 1 && (uvAcc.max?.[1] ?? 2) <= 1);
  }

  // 2. Document WITH Render PBR appearances, physical material, and per-face colors (COLOR_0)
  const topFace = boxBody.mesh.faces.find(f => f.normal[2] > 0.9);
  assert.ok(topFace, 'box body must have a +Z top face');
  const styledDoc = {
    ...baseDoc,
    bodies: {
      [boxBody.key]: {
        name: 'PaintedBlock',
        color: '#204080',
        faces: { [topFace!.name || topFace!.id]: '#ff3300' },
      },
      [cylBody.key]: {
        name: 'CopperPin',
        material: 'copper',
      },
    },
    render: {
      version: 1 as const,
      appearances: {
        [boxBody.key]: {
          color: '#204080' as const,
          metallic: 0.75,
          roughness: 0.3,
          opacity: 0.9,
          twoSided: true,
        },
      },
      defaultAppearance: { color: '#bfc2c8' as const, metallic: 0, roughness: 0.6, opacity: 1 },
      lights: [],
      environment: {
        top: '#ffffff' as const,
        bottom: '#cccccc' as const,
        ambient: 0.4,
        exposure: 1,
        toneMapping: 'aces' as const,
        occlusion: false,
        ground: false,
        grid: false,
        edges: false,
      },
      camera: null,
      materials: { [cylBody.key]: 'copper' },
      scene: 'studio',
      sceneScale: 1,
      animation: { duration: 4, tracks: {}, turntable: false },
    },
  };

  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-glb-4066-'));
  try {
    const outPath = join(dir, 'styled.glb');
    const res = exportDocument(styledDoc, { format: 'glb', out: outPath, name: 'styled-4066' });
    assert.equal(res.ok, true);
    assert.equal(res.format, 'glb');
    assert.ok(res.metadata && 'uvReport' in res.metadata, 'GLB export report metadata must include uvReport');
    const uvReport = res.metadata.uvReport as { hasOverlap: boolean; flippedTriangleCount: number; meanStretchDistortion: number };
    assert.equal(uvReport.hasOverlap, false);
    assert.equal(uvReport.flippedTriangleCount, 0);
    assert.ok(uvReport.meanStretchDistortion <= 1.05);

    const styledBytes = readFileSync(outPath);
    const { json } = parseGlb(new Uint8Array(styledBytes.buffer, styledBytes.byteOffset, styledBytes.byteLength));
    const meshes = json.meshes as Array<{ name: string; primitives: Array<{ attributes: Record<string, number>; material: number }> }>;
    const mats = json.materials as Array<{
      name: string;
      doubleSided?: boolean;
      alphaMode?: string;
      pbrMetallicRoughness: { baseColorFactor: number[]; metallicFactor: number; roughnessFactor: number };
    }>;

    const blockMesh = meshes.find(m => m.name === 'PaintedBlock')!;
    const pinMesh = meshes.find(m => m.name === 'CopperPin')!;
    assert.ok(blockMesh && pinMesh);
    assert.ok(Number.isInteger(blockMesh.primitives[0].attributes.TEXCOORD_0));
    assert.ok(Number.isInteger(blockMesh.primitives[0].attributes.COLOR_0), 'per-face painted body must emit COLOR_0');
    assert.ok(Number.isInteger(pinMesh.primitives[0].attributes.TEXCOORD_0));
    assert.equal(pinMesh.primitives[0].attributes.COLOR_0, undefined);

    const blockMat = mats[blockMesh.primitives[0].material];
    assert.equal(blockMat.pbrMetallicRoughness.metallicFactor, 0.75);
    assert.equal(blockMat.pbrMetallicRoughness.roughnessFactor, 0.3);
    assert.equal(blockMat.alphaMode, 'BLEND');
    assert.equal(blockMat.doubleSided, true);
    // Neutralized baseColorFactor [1,1,1,1] when COLOR_0 carries per-face linear RGBA
    assert.deepEqual(blockMat.pbrMetallicRoughness.baseColorFactor, [1, 1, 1, 1]);

    const pinMat = mats[pinMesh.primitives[0].material];
    assert.equal(pinMat.pbrMetallicRoughness.metallicFactor, 0.95);
    assert.equal(pinMat.pbrMetallicRoughness.roughnessFactor, 0.28);
    assert.ok(Math.abs(pinMat.pbrMetallicRoughness.baseColorFactor[0] - srgbChannelToLinear(0xc8 / 255)) < 1e-6);

    // Deterministic output: re-exporting produces byte-identical GLB
    const second = encodeBodiesGlb(evalRes.bodies, styledDoc, 'styled-4066');
    assert.deepEqual(Buffer.from(second), styledBytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // 3. Single-step Float64 mm -> Float32 metres scaling avoids Float32 mm overflow on 1e39 mm (#1305)
  const hugeBody = {
    key: 'huge_mm',
    mesh: {
      positions: new Float64Array([
        0, 0, 0,
        1e39, 0, 0,
        0, 1e39, 0,
      ]),
      normals: new Float64Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
  } as unknown as Parameters<typeof encodeBodiesGlb>[0][number];
  const hugeGlb = encodeBodiesGlbWithReport([hugeBody], baseDoc, 'huge-4066');
  const hugeParsed = parseGlb(hugeGlb.glb);
  const hugePosAcc = (hugeParsed.json.accessors as Array<{ min?: number[]; max?: number[] }>)[0];
  assert.equal(hugePosAcc.max?.[0], Math.fround(1e39 * 0.001));
  assert.ok(Number.isFinite(hugePosAcc.max?.[0] ?? Number.NaN), '1e39 mm (= 1e36 m) must remain finite without Float32 mm overflow');
});
