import test from 'node:test';
import assert from 'node:assert/strict';
import { isMeshBrepError } from '@barocss/cad';
import { part } from '../src/api';
import { readReferences, referenceLocal, runReferenceTool } from '../src/chat/references';
import { emptyDoc, rectanglePart, withNode } from '../src/engine/doc';
import { evaluateDoc, evaluatePart, exportStudioStep, stlFor } from '../src/engine/evaluate';
import { MESH_UNITS, meshInMM, readMeshFile, type MeshUnit } from '../src/engine/meshImport';

type Point = [number, number, number];

/** Zero-kernel-import independent binary STL parser. */
function parseBinaryStlIndependent(bytes: Uint8Array) {
  assert.ok(bytes.byteLength >= 84);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  assert.ok(count > 0);
  assert.equal(bytes.byteLength, 84 + count * 50);
  const triangles: { normal: Point; vertices: [Point, Point, Point] }[] = [];
  const min: Point = [Infinity, Infinity, Infinity];
  const max: Point = [-Infinity, -Infinity, -Infinity];
  let signedVolume6 = 0;

  for (let t = 0; t < count; t++) {
    const base = 84 + t * 50;
    const normal: Point = [
      view.getFloat32(base, true),
      view.getFloat32(base + 4, true),
      view.getFloat32(base + 8, true),
    ];
    const vertices = [0, 1, 2].map(v => [
      view.getFloat32(base + 12 + v * 12, true),
      view.getFloat32(base + 16 + v * 12, true),
      view.getFloat32(base + 20 + v * 12, true),
    ] as Point) as [Point, Point, Point];
    assert.equal(view.getUint16(base + 48, true), 0);
    for (const p of vertices) {
      for (let k = 0; k < 3; k++) {
        assert.ok(Number.isFinite(p[k]));
        min[k] = Math.min(min[k], p[k]);
        max[k] = Math.max(max[k], p[k]);
      }
    }
    const [a, b, c] = vertices;
    const cp: Point = [
      (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
      (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
      (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
    ];
    const area2 = Math.hypot(...cp);
    assert.ok(area2 > 0);
    const dotN = normal[0] * cp[0] / area2 + normal[1] * cp[1] / area2 + normal[2] * cp[2] / area2;
    assert.ok(dotN > 0.999999);
    signedVolume6 += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    triangles.push({ normal, vertices });
  }
  return {
    count,
    triangles,
    bounds: { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as Point },
    volume: signedVolume6 / 6,
  };
}

/** Independently re-scales raw binary STL bytes by dividing vertex coordinates by `factor`. */
function rescaleBinaryStlIndependent(bytes: Uint8Array, factor: number): Uint8Array {
  const out = bytes.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const count = view.getUint32(80, true);
  for (let t = 0; t < count; t++) {
    const base = 84 + t * 50;
    for (let k = 0; k < 9; k++) {
      const v = view.getFloat32(base + 12 + k * 4, true);
      view.setFloat32(base + 12 + k * 4, v / factor, true);
    }
  }
  return out;
}

const nativeHoledPlate = () => part('holed-plate')
  .box({ w: 40, d: 30, h: 12 })
  .hole(b => b.faces().facing('+z'), { d: 10, x: 20, y: 15 });

test('XCHG-06 / XCHG-08: StudioDoc STL export matches native bounds, volume convergence, and mm/cm/m/in unit scaling round-trip', () => {
  const plate = nativeHoledPlate();
  const doc = plate.doc;
  const savedDoc = JSON.stringify(doc);
  const evalRes = evaluatePart(doc, 1);
  assert.ok(evalRes.ok);
  const [body] = evalRes.bodies;
  assert.ok(body.volume !== null);
  const analyticVolume = 40 * 30 * 12 - Math.PI * 25 * 12;
  assert.ok(Math.abs(body.volume - analyticVolume) < 1e-6);

  // Verify quality ladder 8 -> 16 -> 32 against native control bounds and volume.
  let prevTriangles = 0;
  let prevError = Infinity;
  let standardStl!: Uint8Array;
  let standardVolume = 0;

  for (const q of [8, 16, 32] as const) {
    const bytes = stlFor(doc, body.key, { segmentsPerQuarter: q });
    assert.ok(bytes);
    const parsed = parseBinaryStlIndependent(bytes);
    assert.ok(parsed.count > prevTriangles);
    prevTriangles = parsed.count;
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(parsed.bounds.min[k] - body.mesh.bounds.min[k]) <= 1e-5);
      assert.ok(Math.abs(parsed.bounds.max[k] - body.mesh.bounds.max[k]) <= 1e-5);
    }
    const err = Math.abs(parsed.volume - body.volume);
    assert.ok(err < prevError);
    prevError = err;
    if (q === 16) { standardStl = bytes; standardVolume = parsed.volume; }
  }
  assert.equal(JSON.stringify(doc), savedDoc, 'STL export leaves native StudioDoc immutable');

  // Verify unit scaling across all 4 supported STL units: mm, cm, m, in.
  for (const entry of MESH_UNITS) {
    const unitStl = rescaleBinaryStlIndependent(standardStl, entry.to);
    const read = readMeshFile(`plate-${entry.value}.stl`, unitStl);
    const scaled = meshInMM(read, entry.value);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(scaled.size[k] - [40, 30, 12][k]) <= 1e-2, `${entry.value} axis ${k}: ${scaled.size[k]}`);
    }
    const importedDoc = withNode(emptyDoc(), { kind: 'mesh', name: `plate-${entry.value}`, unit: entry.value, ...scaled, representation: 'facets' });
    const importedEval = evaluateDoc(importedDoc, 1);
    assert.ok(importedEval.ok, importedEval.ok ? '' : importedEval.error.hint);
    assert.equal(importedEval.bodies.length, 1);
    assert.ok(
      importedEval.bodies[0].volume !== null && Math.abs(importedEval.bodies[0].volume - standardVolume) <= 0.1,
      `${entry.value} round-trip volume ${importedEval.bodies[0].volume} vs ${standardVolume}`,
    );
  }
});

test('XCHG-09: unsupported mesh formats/units and malformed STL inputs throw typed MESH_BREP and keep existing native reference intact', async () => {
  // 1. Unsupported extensions refused explicitly at readMeshFile.
  for (const name of ['part.3mf', 'scan.ply', 'scene.glb', 'model.fbx', 'notes.txt']) {
    assert.throws(
      () => readMeshFile(name, new Uint8Array([1, 2, 3, 4])),
      e => isMeshBrepError(e) && /unsupported mesh format/.test(e.message),
      name,
    );
  }

  // 2. Unsupported unit refused explicitly at meshInMM.
  assert.throws(
    () => meshInMM({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: null }, 'ft' as unknown as MeshUnit),
    e => isMeshBrepError(e) && /unsupported mesh unit/.test(e.message),
  );

  // 3. Existing native STEP reference on a native part remains intact after refused malformed/unsupported mesh reference attempts.
  const baseDoc = rectanglePart(40, 30, 12);
  const baseEval = evaluatePart(baseDoc, 1);
  assert.ok(baseEval.ok);
  const refStep = exportStudioStep(rectanglePart(10, 10, 5), { name: 'native-ref-control' }).text;
  const evalFn = async (d: typeof baseDoc) => evaluatePart(d, 2, 8, 'read');

  const added = await runReferenceTool(baseDoc, baseEval.bodies, 'add_reference', { name: 'native-fixture', step: refStep }, evalFn);
  assert.ok(!('error' in added));
  const docWithNativeRef = added.doc;
  const snapshotBefore = JSON.stringify(docWithNativeRef);

  const badRefInputs: Record<string, unknown>[] = [
    { name: 'empty-mesh', mesh: { positions: [], indices: [] } },
    { name: 'nan-mesh', mesh: { positions: [NaN, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] } },
    { name: 'bad-index', mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 9] } },
    { name: 'open-tri', mesh: { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0], indices: [0, 1, 2] } },
  ];
  for (const args of badRefInputs) {
    const refused = await runReferenceTool(docWithNativeRef, baseEval.bodies, 'add_reference', args, evalFn);
    assert.ok('error' in refused, `expected refusal for ${String(args.name)}`);
  }

  // Native document and existing native reference remain completely intact and evaluable.
  assert.equal(JSON.stringify(docWithNativeRef), snapshotBefore);
  const refs = readReferences(docWithNativeRef.references).references;
  assert.equal(refs.length, 1);
  assert.equal(refs[0].id, 'ref1');
  assert.deepEqual(refs[0].source, { step: refStep });
  const localBodies = await referenceLocal(refs[0], evalFn);
  assert.equal(localBodies.length, 1);
  assert.ok(localBodies[0].volume !== null && Math.abs(localBodies[0].volume - 500) <= 1e-9);
});
