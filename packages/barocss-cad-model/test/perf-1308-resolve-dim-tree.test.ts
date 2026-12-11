import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { resolveDimTree } from '../src/doc/dim';
import { splitOutputNodesProblem } from '../src/doc/splitOutput';
import { canonical } from '../src/util/revision';
import { digestOf } from '../src/util/digest';
import { emptyDoc, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { toPartDocument } from '../src/engine/part';
import { evaluateDoc, shareMeshes } from '../src/engine/evaluate';
import { meshNodeBlobs } from '../src/engine/blobs';
import { flattenAssembly } from '../src/engine/flatten';
import { parameterUses, referencesRenamed } from '../src/engine/parameters';

function buildTorusMeshData(uSegs = 316, vSegs = 316, R = 40, r = 10): {
  positions: Float64Array;
  indices: Uint32Array;
  normals: Float32Array;
  triangles: number;
} {
  const verts = uSegs * vSegs;
  const triangles = verts * 2;
  const positions = new Float64Array(verts * 3);
  const normals = new Float32Array(verts * 3);
  const indices = new Uint32Array(triangles * 3);

  let p = 0;
  for (let i = 0; i < uSegs; i++) {
    const u = (i / uSegs) * Math.PI * 2;
    const cu = Math.cos(u);
    const su = Math.sin(u);
    for (let j = 0; j < vSegs; j++) {
      const v = (j / vSegs) * Math.PI * 2;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      const ring = R + r * cv;
      positions[p] = ring * cu;
      positions[p + 1] = ring * su;
      positions[p + 2] = r * sv;
      normals[p] = cv * cu;
      normals[p + 1] = cv * su;
      normals[p + 2] = sv;
      p += 3;
    }
  }

  let k = 0;
  for (let i = 0; i < uSegs; i++) {
    const i1 = (i + 1) % uSegs;
    for (let j = 0; j < vSegs; j++) {
      const j1 = (j + 1) % vSegs;
      const a = i * vSegs + j;
      const b = i1 * vSegs + j;
      const c = i1 * vSegs + j1;
      const d = i * vSegs + j1;
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = a;
      indices[k++] = c;
      indices[k++] = d;
    }
  }

  return { positions, indices, normals, triangles };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

test('resolveDimTree preserves TypedArrays and DataView by reference while resolving sibling Dims', () => {
  const f64 = new Float64Array([1.5, 2.5, 3.5]);
  const u32 = new Uint32Array([0, 1, 2]);
  const f32 = new Float32Array([0, 0, 1]);
  const i32 = new Int32Array([-1, 0, 1]);
  const u8 = new Uint8Array([10, 20, 30]);
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, 42);

  const input = {
    kind: 'custom',
    positions: f64,
    indices: u32,
    normals: f32,
    groups: i32,
    bytes: u8,
    raw: dv,
    depth: { parameter: 'h', scale: 2, offset: 3 },
    nested: {
      span: { expr: 'w * 3 + 1' },
      items: [
        { parameter: 'h' },
        f64,
        { expr: 'w + h' },
      ],
    },
  };

  const out = resolveDimTree(input, { h: 10, w: 5 }) as typeof input & {
    depth: number;
    nested: { span: number; items: [number, Float64Array, number] };
  };

  assert.equal(out.positions, f64);
  assert.equal(out.indices, u32);
  assert.equal(out.normals, f32);
  assert.equal(out.groups, i32);
  assert.equal(out.bytes, u8);
  assert.equal(out.raw, dv);
  assert.equal(out.nested.items[1], f64);

  assert.equal(out.depth, 23);
  assert.equal(out.nested.span, 16);
  assert.equal(out.nested.items[0], 10);
  assert.equal(out.nested.items[2], 15);
});

test('resolveDimTree skips walking 200k TypedArray and inline mesh buffers', () => {
  const mesh = buildTorusMeshData(316, 316);
  assert.ok(mesh.triangles >= 199_000);

  const blobTree = {
    kind: 'mesh',
    positions: mesh.positions,
    indices: mesh.indices,
    normals: mesh.normals,
    extra: { parameter: 'h', scale: 2, offset: 1 },
  };
  const inlineTree = {
    kind: 'mesh',
    positions: Array.from(mesh.positions),
    indices: Array.from(mesh.indices),
    normals: Array.from(mesh.normals),
    extra: { expr: 'h + 5' },
  };

  // Warm up
  resolveDimTree(blobTree, { h: 4 });
  resolveDimTree(inlineTree, { h: 4 });

  const blobTimes: number[] = [];
  const inlineTimes: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const resBlob = resolveDimTree(blobTree, { h: 4 + i }) as typeof blobTree & { extra: number };
    const t1 = performance.now();
    const resInline = resolveDimTree(inlineTree, { h: 4 + i }) as typeof inlineTree & { extra: number };
    const t2 = performance.now();

    assert.equal(resBlob.positions, mesh.positions);
    assert.equal(resBlob.indices, mesh.indices);
    assert.equal(resBlob.normals, mesh.normals);
    assert.equal(resBlob.extra, (4 + i) * 2 + 1);

    assert.equal(resInline.positions, inlineTree.positions);
    assert.equal(resInline.indices, inlineTree.indices);
    assert.equal(resInline.normals, inlineTree.normals);
    assert.equal(resInline.extra, 4 + i + 5);

    blobTimes.push(t1 - t0);
    inlineTimes.push(t2 - t1);
  }

  assert.ok(median(blobTimes) < 5, `resolveDimTree 200k TypedArray median ${median(blobTimes).toFixed(2)} ms >= 5 ms`);
  assert.ok(median(inlineTimes) < 5, `resolveDimTree 200k inline median ${median(inlineTimes).toFixed(2)} ms >= 5 ms`);
});

test('other doc and engine walkers guard TypedArrays and inline 200k mesh nodes cleanly', () => {
  const mesh = buildTorusMeshData(316, 316);
  const meshNode = {
    kind: 'mesh',
    name: 'scan',
    unit: 'mm',
    positions: mesh.positions,
    indices: mesh.indices,
    normals: mesh.normals,
    representation: 'facets',
  } as unknown as ModelNode;

  const doc: StudioDoc = {
    ...withNode(
      withNode(
        withNode(emptyDoc(), meshNode),
        { kind: 'sketch', profile: 'rectangle', min: [100, 0], max: [{ expr: '100 + w' }, 30] } as ModelNode,
      ),
      { kind: 'extrude', sketch: 1, height: { parameter: 'h', scale: 2, offset: 1 } } as ModelNode,
    ),
    parameters: { w: 25, h: 4 },
  };

  assert.equal(splitOutputNodesProblem(doc.nodes), null);
  assert.equal(parameterUses(doc.nodes, 'w'), 1);
  assert.equal(parameterUses(doc.nodes, 'h'), 1);

  const renamed = referencesRenamed(doc.nodes, 'w', 'width');
  assert.equal((renamed[0] as unknown as { positions: Float64Array }).positions, mesh.positions);
  assert.equal((renamed[0] as unknown as { indices: Uint32Array }).indices, mesh.indices);
  assert.equal(parameterUses(renamed, 'w'), 0);
  assert.equal(parameterUses(renamed, 'width'), 1);

  assert.equal(canonical(new Float32Array([1, 2, 3])), '[1,2,3]');
  assert.equal(canonical(new DataView(new ArrayBuffer(4))), '{}');

  const part = toPartDocument(doc);
  assert.equal(part.features[1]?.kind, 'sketch');
  const sketchFeature = part.features[1] as unknown as { max: [number, number] };
  assert.equal(sketchFeature.max[0], 125);
  const extrudeFeature = part.features[2] as unknown as { height: number };
  assert.equal(extrudeFeature.height, 9);

  // Flatten assembly containing parameterized sub-part + 200k mesh
  const assemblyDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [{
      id: 'scan_inst',
      name: 'Rotor',
      doc: { ...doc, parameters: { w: 12, h: 3 } },
      position: [0, 0, 0],
      rotation: [0, 0, 0],
    }],
  };
  const flat = flattenAssembly(assemblyDoc);
  const flatExtrude = flat.nodes[2] as unknown as { height: number };
  assert.equal(flatExtrude.height, 7);
  assert.equal((flat.nodes[0] as unknown as { positions: Float64Array }).positions, mesh.positions);
  assert.ok(digestOf({ arr: new Uint32Array([1, 2, 3]) }).length > 0);
});

test('editing a parameterized feature beside a 200k-triangle mesh stays within the 5 ms budget', async () => {
  const mesh = buildTorusMeshData(316, 316);

  const blobNode = await meshNodeBlobs(
    { kind: 'mesh', name: 'scan', unit: 'mm', representation: 'facets' },
    mesh.positions,
    mesh.indices,
  );
  const blobBase = withNode(emptyDoc(), blobNode as unknown as ModelNode);

  const inlineBase = withNode(emptyDoc(), {
    kind: 'mesh',
    name: 'scan',
    unit: 'mm',
    representation: 'facets',
    positions: Array.from(mesh.positions),
    indices: Array.from(mesh.indices),
  } as unknown as ModelNode);

  for (const [label, base] of [['blob', blobBase], ['inline', inlineBase]] as const) {
    const at = (w: number): StudioDoc => {
      const d = withNode(base, {
        kind: 'sketch',
        profile: 'rectangle',
        min: [100, 0],
        max: [{ expr: '100 + w' }, 30],
      } as unknown as ModelNode);
      const d2 = withNode(d, {
        kind: 'extrude',
        sketch: d.nodes.length - 1,
        height: { parameter: 'h', scale: 1, offset: 0 },
      } as unknown as ModelNode);
      return { ...d2, parameters: { w, h: 5 } };
    };

    const toPartTimes: number[] = [];
    const evalTimes: number[] = [];

    shareMeshes(true);
    try {
      evaluateDoc(at(30), 0);
      for (let k = 1; k <= 5; k++) {
        const doc = at(30 + k * 1e-3);
        const t0 = performance.now();
        const part = toPartDocument(doc);
        const t1 = performance.now();
        const res = evaluateDoc(doc, k);
        const t2 = performance.now();

        assert.equal(res.ok, true);
        const sketchF = part.features[1] as unknown as { max: [number, number] };
        assert.ok(Math.abs(sketchF.max[0] - (130 + k * 1e-3)) < 1e-9);
        const extrudeF = part.features[2] as unknown as { height: number };
        assert.equal(extrudeF.height, 5);

        toPartTimes.push(t1 - t0);
        evalTimes.push(t2 - t1);
      }
    } finally {
      shareMeshes(false);
    }

    assert.ok(
      median(toPartTimes) < 5,
      `${label} toPartDocument median ${median(toPartTimes).toFixed(2)} ms >= 5 ms`,
    );
    assert.ok(
      median(evalTimes) < 5,
      `${label} evaluateDoc median ${median(evalTimes).toFixed(2)} ms >= 5 ms`,
    );
  }
});
