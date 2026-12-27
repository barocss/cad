import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync, crc32 as zlibCrc32 } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateDoc } from '../src/engine/evaluate';
import { emptyDoc, rectanglePart, type StudioDoc } from '../src/engine/doc';
import { withLook } from '../src/app/bodies';
import { crc32 } from '../src/io/zip';
import { write3mf, type ThreeMfModel } from '../src/print/threemf';
import { arrangeBuildPlates } from '../src/print/buildPlateLayout';
import { exportMultiPlate3mf, rotationToUp, threeMfModelOf, threeMfModelsByPlateOf } from '../src/print/export3mf';

// AM5 (D76): 3MF written by our own code, read back by an independent reader — Node's zlib (inflate, CRC-32) and this
// file's own ZIP and XML scanning, not the writer's — and by Python's zipfile and ElementTree when Python is there.
const bodiesOf = (doc: StudioDoc) => { const r = evaluateDoc(doc, 1); assert.ok(r.ok, r.ok ? '' : r.error.hint); return r.ok ? r.bodies : []; };
let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}`;
const DATE = new Date(2026, 9, 18, 12, 0, 0);

/** The archive's entries by its central directory, each checked against its CRC by zlib's. */
function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22; while (end >= 0 && dv.getUint32(end, true) !== 0x06054b50) end--;
  assert.ok(end >= 0, 'no end of central directory');
  const n = dv.getUint16(end + 10, true), out = new Map<string, Uint8Array>();
  let at = dv.getUint32(end + 16, true);
  for (let i = 0; i < n; i++) {
    assert.equal(dv.getUint32(at, true), 0x02014b50);
    const method = dv.getUint16(at + 10, true), crc = dv.getUint32(at + 16, true), csize = dv.getUint32(at + 20, true), usize = dv.getUint32(at + 24, true);
    const nlen = dv.getUint16(at + 28, true), xlen = dv.getUint16(at + 30, true), clen = dv.getUint16(at + 32, true), local = dv.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nlen));
    assert.equal(dv.getUint32(local, true), 0x04034b50);
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true), body = bytes.subarray(start, start + csize);
    const data = method === 8 ? new Uint8Array(inflateRawSync(body)) : method === 0 ? body : assert.fail(`method ${method}`);
    assert.equal(data.length, usize, name); assert.equal(zlibCrc32(data) >>> 0, crc, `${name} CRC`);
    out.set(name, data);
    at += 46 + nlen + xlen + clen;
  }
  return out;
}
interface Read { xml: string; objects: { id: number; name: string; pid: string | null; pindex: string | null; v: number[]; t: number[]; tp: (string | null)[] }[]; items: { objectid: number; transform: number[] | null; uuid: string }[]; bases: { name: string; color: string }[] }
const attr = (tag: string, a: string) => { const m = new RegExp(`\\s${a}="([^"]*)"`).exec(tag); return m ? m[1] : null; };
/** The model's objects, items and base materials, read by scanning its XML. */
function readModel(entries: Map<string, Uint8Array>): Read {
  const xml = new TextDecoder().decode(entries.get('3D/3dmodel.model')!);
  const objects: Read['objects'] = [];
  for (const m of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
    const v: number[] = [], t: number[] = [], tp: (string | null)[] = [];
    for (const x of m[2].matchAll(/<vertex\b[^>]*\/>/g)) v.push(+attr(x[0], 'x')!, +attr(x[0], 'y')!, +attr(x[0], 'z')!);
    for (const x of m[2].matchAll(/<triangle\b[^>]*\/>/g)) { t.push(+attr(x[0], 'v1')!, +attr(x[0], 'v2')!, +attr(x[0], 'v3')!); tp.push(attr(x[0], 'p1')); }
    objects.push({ id: +attr(m[1], 'id')!, name: attr(m[1], 'name')!, pid: attr(m[1], 'pid'), pindex: attr(m[1], 'pindex'), v, t, tp });
  }
  const items = [...xml.matchAll(/<item\b[^>]*\/>/g)].map(x => ({ objectid: +attr(x[0], 'objectid')!, transform: attr(x[0], 'transform')?.split(' ').map(Number) ?? null, uuid: attr(x[0], 'p:UUID')! }));
  const bases = [...xml.matchAll(/<base\b[^>]*\/>/g)].map(x => ({ name: attr(x[0], 'name')!, color: attr(x[0], 'displaycolor')! }));
  return { xml, objects, items, bases };
}
/** A closed mesh's volume (divergence theorem), its points first moved by a 3MF transform. */
function volumeOf(v: number[], t: number[], m: number[] | null): number {
  const p = (i: number) => m ? [0, 1, 2].map(c => v[3 * i] * m[c] + v[3 * i + 1] * m[3 + c] + v[3 * i + 2] * m[6 + c] + m[9 + c]) : [v[3 * i], v[3 * i + 1], v[3 * i + 2]];
  let s = 0;
  for (let k = 0; k < t.length; k += 3) { const a = p(t[k]), b = p(t[k + 1]), c = p(t[k + 2]); s += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]); }
  return s / 6;
}
const pointsOf = (v: number[], m: number[] | null) => { const out: number[][] = []; for (let i = 0; i < v.length / 3; i++) out.push(m ? [0, 1, 2].map(c => v[3 * i] * m[c] + v[3 * i + 1] * m[3 + c] + v[3 * i + 2] * m[6 + c] + m[9 + c]) : [v[3 * i], v[3 * i + 1], v[3 * i + 2]]); return out; };

test('AM5 a box as 3MF: the package\'s parts (content types, relationships, model), CRCs equal to zlib\'s, the display mesh welded to 8 vertices and 12 triangles, closed (no open or repeated edge), the volume 1000 mm³ read back, ABS as its base material, Production UUIDs on the object, build and item', async () => {
  const doc = withLook(rectanglePart(20, 10, 5), bodiesOf(rectanglePart(20, 10, 5))[0], { material: 'abs', color: '#c33' });
  const model = threeMfModelOf(doc, [{ doc, bodies: bodiesOf(doc) }], 'box');
  assert.ok(typeof model !== 'string');
  const r = await write3mf({ ...model, uuid, date: DATE });
  assert.ok('bytes' in r, 'error' in r ? r.error : '');
  assert.deepEqual([r.stats.vertices, r.stats.triangles, r.stats.openEdges, r.stats.repeatedEdges, r.stats.droppedTriangles], [8, 12, 0, 0, 0]);
  assert.ok(r.stats.verticesIn > 8);
  const z = readZip(r.bytes);
  assert.deepEqual([...z.keys()], ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model']);
  assert.match(new TextDecoder().decode(z.get('[Content_Types].xml')!), /Extension="model" ContentType="application\/vnd\.ms-package\.3dmanufacturing-3dmodel\+xml"/);
  assert.match(new TextDecoder().decode(z.get('_rels/.rels')!), /Target="\/3D\/3dmodel\.model"[^>]*Type="http:\/\/schemas\.microsoft\.com\/3dmanufacturing\/2013\/01\/3dmodel"/);
  const m = readModel(z);
  assert.match(m.xml, /<model unit="millimeter" xml:lang="en-US" xmlns="http:\/\/schemas\.microsoft\.com\/3dmanufacturing\/core\/2015\/02" xmlns:p="http:\/\/schemas\.microsoft\.com\/3dmanufacturing\/production\/2015\/06" xmlns:barocss="https:\/\/barocss\.com\/3mf\/2026">/);
  assert.match(m.xml, /<metadata name="CreationDate">2026-10-18<\/metadata>/); assert.doesNotMatch(m.xml, /requiredextensions/);
  assert.deepEqual(m.bases, [{ name: 'ABS', color: '#CC3333' }]);
  assert.equal(m.objects.length, 1); assert.deepEqual([m.objects[0].pid, m.objects[0].pindex], ['1', '0']);
  assert.ok(Math.abs(volumeOf(m.objects[0].v, m.objects[0].t, null) - 1000) < 1e-9, String(volumeOf(m.objects[0].v, m.objects[0].t, null)));
  assert.equal(m.items.length, 1); assert.equal(m.items[0].transform, null); assert.equal(m.items[0].objectid, m.objects[0].id);
  assert.equal((m.xml.match(/p:UUID="[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"/g) ?? []).length, 3);
  // Our CRC-32 against zlib's on the model.
  assert.equal(crc32(z.get('3D/3dmodel.model')!), zlibCrc32(z.get('3D/3dmodel.model')!) >>> 0);
  // The same model, the same uuids and date: the same bytes.
  seq = 0; const a = await write3mf({ ...model, uuid, date: DATE }); seq = 0; const b = await write3mf({ ...model, uuid, date: DATE });
  assert.ok('bytes' in a && 'bytes' in b); assert.deepEqual(a.bytes, b.bytes);
  // Python's zipfile (CRC test) and ElementTree, another reader, when Python is there.
  let py = ''; try { py = execFileSync('python3', ['-c', 'print(1)'], { encoding: 'utf8' }); } catch { /* no Python: skipped */ }
  if (py.trim() === '1') {
    const dir = mkdtempSync(join(tmpdir(), 'am5-')), file = join(dir, 'box.3mf'); writeFileSync(file, r.bytes);
    const out = execFileSync('python3', ['-I', '-c', [
      'import sys, zipfile, xml.etree.ElementTree as ET',
      'z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None',
      'ns = {"c": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}',
      'root = ET.fromstring(z.read("3D/3dmodel.model"))',
      'print(len(root.findall(".//c:vertex", ns)), len(root.findall(".//c:triangle", ns)), root.get("unit"))',
    ].join('\n'), file], { encoding: 'utf8' });
    assert.equal(out.trim(), '8 12 millimeter');
  }
});

test('AM5 face colours and placed items: a coloured top face as a further base material (core, every reader) or a colour group (the Materials extension, then required); one object built twice by transforms; refusals for nothing to write and a bad item', async () => {
  const doc0 = rectanglePart(20, 10, 5), b = bodiesOf(doc0)[0], top = b.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const doc = withLook(doc0, b, { faces: { [top.name]: '#00ff00' } });
  const model = threeMfModelOf(doc, [{ doc, bodies: bodiesOf(doc) }], 'coloured');
  assert.ok(typeof model !== 'string');
  const base = await write3mf({ ...model, uuid, date: DATE }); assert.ok('bytes' in base);
  const mb = readModel(readZip(base.bytes));
  assert.deepEqual(mb.bases, [{ name: 'Default', color: '#B4B8BE' }, { name: 'Default (#00FF00)', color: '#00FF00' }]);
  assert.equal(mb.objects[0].tp.filter(p => p === '1').length, 2); assert.equal(mb.objects[0].tp.filter(p => p === null).length, 10);
  const group = await write3mf({ ...model, faceColors: 'colorgroup', uuid, date: DATE }); assert.ok('bytes' in group);
  const mg = readModel(readZip(group.bytes));
  assert.match(mg.xml, /xmlns:m="http:\/\/schemas\.microsoft\.com\/3dmanufacturing\/material\/2015\/02" requiredextensions="m"/);
  assert.match(mg.xml, /<m:colorgroup id="2"><m:color color="#00FF00"\/><\/m:colorgroup>/); assert.equal(mg.bases.length, 1);
  assert.equal((mg.xml.match(/pid="2" p1="0"/g) ?? []).length, 2);
  // One object, two items (a shared mesh), the second turned a quarter about Z and moved 50 along X.
  const obj = model.objects[0], two: ThreeMfModel = { title: 'two', objects: [obj], items: [{ object: 0 }, { object: 0, transform: [0, 1, 0, -1, 0, 0, 0, 0, 1, 50, 0, 0] }], uuid, date: DATE };
  const w = await write3mf(two); assert.ok('bytes' in w);
  const m2 = readModel(readZip(w.bytes));
  assert.equal(m2.objects.length, 1); assert.deepEqual(m2.items.map(i => i.objectid), [3, 3]); assert.deepEqual(m2.items[1].transform, [0, 1, 0, -1, 0, 0, 0, 0, 1, 50, 0, 0]);
  assert.ok(Math.abs(volumeOf(m2.objects[0].v, m2.objects[0].t, m2.items[1].transform) - 1000) < 1e-9);
  const moved = pointsOf(m2.objects[0].v, m2.items[1].transform), xs = moved.map(p => p[0]), ys = moved.map(p => p[1]);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [40, 50, 0, 20]);
  assert.deepEqual(await write3mf({ ...two, objects: [] }), { error: 'there is no body to write' });
  assert.deepEqual(await write3mf({ ...two, items: [{ object: 3 }] }), { error: 'a build item names object 3, which is not there' });
  assert.deepEqual(await write3mf({ ...two, items: [{ object: 0, transform: [1, 2] }] }), { error: 'a build item\'s transform is not 12 finite numbers' });
});

test('AM5 printed the way AM4 chose: the item turned so the print direction is up, its lowest point on the bed (z 0), centred on the printer\'s bed; the shortest turn onto +Z for any direction', async () => {
  for (const d of [[0, 0, 1], [0, 0, -1], [1, 0, 0], [0, -1, 0], [0.3, -0.5, 0.81], [-0.6, 0.1, -0.79]]) {
    const R = rotationToUp(d), l = Math.hypot(d[0], d[1], d[2]), up = [0, 1, 2].map(a => (R[3 * a] * d[0] + R[3 * a + 1] * d[1] + R[3 * a + 2] * d[2]) / l);
    assert.ok(Math.abs(up[0]) < 1e-12 && Math.abs(up[1]) < 1e-12 && Math.abs(up[2] - 1) < 1e-12, `${d}: ${up}`);
    const RRt = [0, 1, 2].flatMap(i => [0, 1, 2].map(j => R[3 * i] * R[3 * j] + R[3 * i + 1] * R[3 * j + 1] + R[3 * i + 2] * R[3 * j + 2]));
    assert.ok(RRt.every((v, k) => Math.abs(v - (k % 4 === 0 ? 1 : 0)) < 1e-12), `${d} orthonormal`);
  }
  // A 20 × 10 × 5 block printed standing on its 10 × 5 end (+X up), on the 256 mm FDM bed.
  const doc: StudioDoc = { ...rectanglePart(20, 10, 5), process: 'fdm', printer: 'fdm-256', print: { direction: [1, 0, 0] } };
  const model = threeMfModelOf(doc, [{ doc, bodies: bodiesOf(doc) }], 'standing');
  assert.ok(typeof model !== 'string');
  const r = await write3mf({ ...model, uuid, date: DATE }); assert.ok('bytes' in r);
  const m = readModel(readZip(r.bytes)), pts = pointsOf(m.objects[0].v, m.items[0].transform);
  const ext = [0, 1, 2].map(a => [Math.min(...pts.map(p => p[a])), Math.max(...pts.map(p => p[a]))]);
  assert.ok(Math.abs(ext[2][0]) < 1e-9 && Math.abs(ext[2][1] - 20) < 1e-9, JSON.stringify(ext));
  assert.ok(Math.abs((ext[0][0] + ext[0][1]) / 2 - 128) < 1e-9 && Math.abs((ext[1][0] + ext[1][1]) / 2 - 128) < 1e-9, JSON.stringify(ext));
  assert.ok(Math.abs(volumeOf(m.objects[0].v, m.objects[0].t, m.items[0].transform) - 1000) < 1e-9);
  // With nothing to write: said.
  assert.equal(threeMfModelOf(emptyDoc(), [{ doc: emptyDoc(), bodies: [] }], 'none'), 'there is no visible body to write');
});

test('AM5 size and time: 200 000 triangles written, deflated and zipped; the numbers reported', async () => {
  // A bumpy sphere, 317 × 317 quads with welded poles: 200 344 triangles.
  const n = 317, P: number[] = [], I: number[] = [];
  P.push(0, 0, 20);
  for (let i = 1; i < n; i++) for (let j = 0; j < n; j++) { const th = Math.PI * i / n, ph = 2 * Math.PI * j / n, r = 20 + 2 * Math.sin(5 * th) * Math.cos(3 * ph); P.push(r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th)); }
  P.push(0, 0, -20);
  const at = (i: number, j: number) => i === 0 ? 0 : i === n ? 1 + (n - 1) * n : 1 + (i - 1) * n + (j % n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1); if (i > 0) I.push(a, b, d); if (i < n - 1) I.push(b, c, d); }
  const r = await write3mf({ title: 'bump', objects: [{ name: 'bump', positions: P, indices: I, material: 'PLA', color: '#888' }], items: [{ object: 0 }], uuid, date: DATE });
  assert.ok('bytes' in r);
  assert.ok(r.stats.triangles >= 200_000, String(r.stats.triangles)); assert.equal(r.stats.openEdges, 0); assert.equal(r.stats.repeatedEdges, 0);
  if (process.env.AM_PERF) console.log(`AM5 perf: ${r.stats.triangles} triangles, ${r.stats.vertices} vertices; model XML ${(r.stats.modelXmlBytes / 1e6).toFixed(2)} MB, 3MF ${(r.stats.bytes / 1e6).toFixed(2)} MB (${(100 * r.stats.bytes / r.stats.modelXmlBytes).toFixed(1)}%); ${(r.stats.duration * 1000).toFixed(0)} ms`);
  assert.ok(r.stats.duration < 5, `${r.stats.duration} s`);
  const m = readModel(readZip(r.bytes));
  assert.equal(m.objects[0].t.length / 3, r.stats.triangles);
  // Read back within the 32-bit float the coordinates were written at.
  for (let k = 0; k < 300; k++) { const v = (k * 7919) % (P.length / 3); for (let a = 0; a < 3; a++) assert.equal(Math.fround(m.objects[0].v[3 * v + a]), Math.fround(P[3 * v + a])); }
});



test('AM5 timing: public seconds keep unrounded elapsed time and leave the native archive unchanged', async t => {
  const doc = rectanglePart(20, 10, 5), model = threeMfModelOf(doc, [{ doc, bodies: bodiesOf(doc) }], 'timing box');
  assert.ok(typeof model !== 'string');
  seq = 0;
  let calls = 0;
  const clock = t.mock.method(performance, 'now', () => ++calls === 1 ? 0 : 250.4);
  let result;
  try {
    result = await write3mf({ ...model, uuid, date: DATE });
    assert.equal(calls, 2);
  } finally { clock.mock.restore(); }
  assert.ok('bytes' in result);
  assert.equal(result.stats.duration, 0.2504);
  assert.ok(!('ms' in result.stats));
  seq = 0;
  const again = await write3mf({ ...model, uuid, date: DATE });
  assert.ok('bytes' in again);
  assert.deepEqual(result.bytes, again.bytes);
  assert.deepEqual({ ...result.stats, duration: 0 }, { ...again.stats, duration: 0 });
});

test('#4478: write3mf rejects non-finite, Float32-overflow vertex coordinates and out-of-range triangle indices', async () => {
  const nonFinite = await write3mf({
    uuid: () => '00000000-0000-4000-8000-000000000001',
    title: 'nan_test',
    unit: 'mm',
    objects: [{
      name: 'nan_part',
      color: '#ff0000',
      positions: new Float64Array([NaN, Infinity, -Infinity, 10, 0, 0, 0, 10, 0]),
      indices: new Uint32Array([0, 1, 2]),
    }],
    items: [{ object: 0 }],
  });
  assert.ok('error' in nonFinite, 'expected structured error for NaN/Infinity coordinates');

  const f32Overflow = await write3mf({
    uuid: () => '00000000-0000-4000-8000-000000000002',
    title: 'overflow_test',
    unit: 'mm',
    objects: [{
      name: 'overflow_part',
      color: '#ff0000',
      positions: new Float64Array([1e40, 0, 0, 10, 0, 0, 0, 10, 0]),
      indices: new Uint32Array([0, 1, 2]),
    }],
    items: [{ object: 0 }],
  });
  assert.ok('error' in f32Overflow, 'expected structured error for Float32 overflow coordinates');

  const oobIndex = await write3mf({
    uuid: () => '00000000-0000-4000-8000-000000000003',
    title: 'oob_test',
    unit: 'mm',
    objects: [{
      name: 'oob_part',
      color: '#ff0000',
      positions: new Float64Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      indices: new Uint32Array([0, 1, 999]),
    }],
    items: [{ object: 0 }],
  });
  assert.ok('error' in oobIndex, 'expected structured error for out-of-range triangle index');
});

function boxBoundsFromTransformed(v: number[], m: number[] | null) {
  const pts = pointsOf(v, m);
  return {
    min: [0, 1, 2].map(a => Math.min(...pts.map(p => p[a]))) as [number, number, number],
    max: [0, 1, 2].map(a => Math.max(...pts.map(p => p[a]))) as [number, number, number],
  };
}

function xyGap(
  a: { min: readonly number[]; max: readonly number[] },
  b: { min: readonly number[]; max: readonly number[] },
): number {
  const dx = Math.max(b.min[0] - a.max[0], a.min[0] - b.max[0], 0);
  const dy = Math.max(b.min[1] - a.max[1], a.min[1] - b.max[1], 0);
  return Math.hypot(dx, dy);
}

test('multi-plate build-plate auto-layout (#4948): overlapping 6-part assembly packs with 0 overlaps & exact gaps, 12-part assembly splits deterministically across 2 plates with manifest, oversized/empty parts reported unplaceable, orientation/determinism/refusals verified', async () => {
  // 1. Overlapping 6-part assembly (all centered at [0,0] in authored coords) -> 1 plate, 0 overlaps, >= 5 mm gap, z=0 grounded
  const sixParts = Array.from({ length: 6 }, (_, i) => {
    const doc = rectanglePart(60 - i * 4, 40, 12);
    return { doc, bodies: bodiesOf(doc), name: `part_${i + 1}` };
  });
  const baseDoc: StudioDoc = { ...sixParts[0]!.doc, printer: 'fdm-256' };
  const sixExport = await exportMultiPlate3mf(baseDoc, sixParts, 'six-pack', {
    plateMarginMm: 5,
    uuid,
    date: DATE,
  });
  assert.ok(!('error' in sixExport), 'error' in sixExport ? sixExport.error : '');
  assert.equal(sixExport.manifest.plateCount, 1);
  assert.equal(sixExport.manifest.unplaceable.length, 0);
  assert.equal(sixExport.plates[0]!.partIds.length, 6);
  const z0 = readZip(sixExport.plates[0]!.bytes);
  assert.ok(z0.has('Metadata/plate-manifest.json'), '3MF archive must embed Metadata/plate-manifest.json');
  const embeddedManifest = JSON.parse(new TextDecoder().decode(z0.get('Metadata/plate-manifest.json')!));
  assert.deepEqual(embeddedManifest, sixExport.manifest);
  const m0 = readModel(z0);
  const placedBoxes = m0.items.map((item, idx) => {
    const obj = m0.objects.find(o => o.id === item.objectid)!;
    // Closed-form volume & outward signed orientation preserved for every part (det(R) === +1)
    const vol = volumeOf(obj.v, obj.t, item.transform);
    assert.ok(vol > 0, `Expected positive signed volume for item ${idx}, got ${vol}`);
    const b = boxBoundsFromTransformed(obj.v, item.transform);
    assert.ok(Math.abs(b.min[2]) < 1e-6, `Expected minZ=0, got ${b.min[2]}`);
    assert.ok(b.min[0] >= 5 - 1e-6 && b.max[0] <= 251 + 1e-6, `X out of bed margin: ${JSON.stringify(b)}`);
    assert.ok(b.min[1] >= 5 - 1e-6 && b.max[1] <= 251 + 1e-6, `Y out of bed margin: ${JSON.stringify(b)}`);
    assert.ok(b.max[2] <= 256 + 1e-6, `Z out of bed height: ${JSON.stringify(b)}`);
    return b;
  });
  for (let i = 0; i < placedBoxes.length; i++) {
    for (let j = i + 1; j < placedBoxes.length; j++) {
      const gap = xyGap(placedBoxes[i]!, placedBoxes[j]!);
      assert.ok(gap >= 5 - 1e-4, `Expected >= 5 mm gap between ${i} and ${j}, got ${gap}`);
    }
  }
  // Exact sum of closed-form volumes: sum_{i=0..5} (60 - 4i) * 40 * 12 = 144000 mm^3
  const sumVol = m0.items.reduce((acc, item) => {
    const obj = m0.objects.find(o => o.id === item.objectid)!;
    return acc + volumeOf(obj.v, obj.t, item.transform);
  }, 0);
  assert.ok(Math.abs(sumVol - 144000) < 1e-3, `Expected 144000 mm^3 total volume, got ${sumVol}`);

  // Single-plate auto-layout mode on threeMfModelOf returns plate 0 cleanly; preserve mode stays unchanged
  const autoSingle = threeMfModelOf(baseDoc, sixParts, 'six-pack', { plateMode: 'auto-layout', plateMarginMm: 5 });
  assert.ok(typeof autoSingle !== 'string');
  assert.equal(autoSingle.items.length, 6);
  const preserveDoc = threeMfModelOf(baseDoc, sixParts.slice(0, 1), 'single');
  assert.ok(typeof preserveDoc !== 'string');
  assert.equal(preserveDoc.items.length, 1);

  // 2. 12-part assembly exceeding 1 bed -> deterministic 2-plate split + manifest (including unnamed PartBodies dedup!)
  const twelveParts = Array.from({ length: 12 }, (_, i) => {
    const doc = rectanglePart(75, 55, 10);
    return { doc, bodies: bodiesOf(doc), name: `tile_${String(i + 1).padStart(2, '0')}` };
  });
  const bed200: readonly [number, number, number] = [200, 200, 180];
  seq = 0;
  const run1 = await exportMultiPlate3mf(baseDoc, twelveParts, 'twelve-tiles', {
    bedVolume: bed200,
    plateMarginMm: 5,
    uuid,
    date: DATE,
  });
  assert.ok(!('error' in run1), 'error' in run1 ? run1.error : '');
  assert.equal(run1.manifest.plateCount, 2);
  assert.equal(run1.manifest.unplaceable.length, 0);
  const allPlacedIds = run1.manifest.plates.flatMap(p => p.partIds).sort();
  assert.equal(allPlacedIds.length, 12);
  assert.equal(new Set(allPlacedIds).size, 12);
  for (const plate of run1.manifest.plates) {
    assert.ok(plate.utilizationPct > 0 && plate.utilizationPct <= 100);
    assert.equal(plate.partIds.length, plate.placements.length);
  }
  // Determinism check: identical bytes across repeated runs AND shuffled input order
  seq = 0;
  const run2 = await exportMultiPlate3mf(baseDoc, twelveParts, 'twelve-tiles', {
    bedVolume: bed200,
    plateMarginMm: 5,
    uuid,
    date: DATE,
  });
  assert.ok(!('error' in run2));
  assert.equal(run1.manifestJson, run2.manifestJson);
  assert.deepEqual(run1.plates[0]!.bytes, run2.plates[0]!.bytes);
  assert.deepEqual(run1.plates[1]!.bytes, run2.plates[1]!.bytes);

  const shuffled = [...twelveParts].reverse();
  const previewShuffled = threeMfModelsByPlateOf(baseDoc, shuffled, 'twelve-tiles', {
    bedVolume: bed200,
    plateMarginMm: 5,
  });
  assert.ok(typeof previewShuffled !== 'string');
  assert.equal(previewShuffled.manifestJson, run1.manifestJson, 'Shuffled inputs must yield byte-identical manifest');

  // Multi-plate refusal on single-file threeMfModelOf auto-layout mode (never silently drops plate 1)
  const spilledSingle = threeMfModelOf(baseDoc, twelveParts, 'twelve-tiles', {
    bedVolume: bed200,
    plateMarginMm: 5,
    plateMode: 'auto-layout',
  });
  assert.ok(typeof spilledSingle === 'string' && spilledSingle.includes('PRINT_MULTI_PLATE_REQUIRED'));

  // Unnamed duplicate PartBodies entries deduplicate cleanly without overwriting
  const unnamedTwo = [
    { doc: rectanglePart(30, 20, 10), bodies: bodiesOf(rectanglePart(30, 20, 10)) },
    { doc: rectanglePart(30, 20, 10), bodies: bodiesOf(rectanglePart(30, 20, 10)) },
  ];
  const unnamedPreview = threeMfModelsByPlateOf(baseDoc, unnamedTwo, 'unnamed', { bedVolume: bed200 });
  assert.ok(typeof unnamedPreview !== 'string');
  assert.equal(unnamedPreview.manifest.plates[0]!.partIds.length, 2);
  assert.equal(new Set(unnamedPreview.manifest.plates[0]!.partIds).size, 2);

  // Component mode preserves composite multi-material objects across plates,
  // respects plateMode: 'auto-layout' in threeMfModelOf (never bypassed by component early return),
  // and produces byte-identical manifest & .3mf bytes when uniquely named parts are shuffled.
  const compParts = sixParts.slice(0, 3);
  seq = 0;
  const compRes = await exportMultiPlate3mf(baseDoc, compParts, 'comp-pack', {
    objects: 'component',
    bedVolume: bed200,
    plateMarginMm: 5,
    uuid,
    date: DATE,
  });
  assert.ok(!('error' in compRes));
  assert.equal(compRes.manifest.plateCount, 1);
  assert.equal(compRes.plates[0]!.model.objectMode, 'component');
  assert.equal(compRes.plates[0]!.model.items.length, 3);

  seq = 0;
  const compResShuffled = await exportMultiPlate3mf(baseDoc, [...compParts].reverse(), 'comp-pack', {
    objects: 'component',
    bedVolume: bed200,
    plateMarginMm: 5,
    uuid,
    date: DATE,
  });
  assert.ok(!('error' in compResShuffled));
  assert.equal(compResShuffled.manifestJson, compRes.manifestJson, 'Shuffled component parts must yield identical manifest');
  assert.deepEqual(compResShuffled.plates[0]!.bytes, compRes.plates[0]!.bytes, 'Shuffled component parts must yield byte-identical 3MF');

  // Component-mode duplicate group names deduplicate cleanly (`~2`)
  const dupCompRes = threeMfModelsByPlateOf(
    baseDoc,
    [
      { doc: rectanglePart(30, 20, 10), bodies: bodiesOf(rectanglePart(30, 20, 10)), name: 'bracket' },
      { doc: rectanglePart(30, 20, 10), bodies: bodiesOf(rectanglePart(30, 20, 10)), name: 'bracket' },
    ],
    'dup-comp',
    { objects: 'component', bedVolume: bed200 },
  );
  assert.ok(typeof dupCompRes !== 'string');
  assert.deepEqual(dupCompRes.manifest.plates[0]!.partIds, ['bracket', 'bracket~2']);

  // threeMfModelOf with objects: 'component' AND plateMode: 'auto-layout' packs without overlap (never bypassed!)
  const compAutoSingle = threeMfModelOf(baseDoc, compParts, 'comp-pack', {
    objects: 'component',
    plateMode: 'auto-layout',
    bedVolume: bed200,
    plateMarginMm: 5,
  });
  assert.ok(typeof compAutoSingle !== 'string', typeof compAutoSingle === 'string' ? compAutoSingle : '');
  assert.equal(compAutoSingle.objectMode, 'component');
  assert.equal(compAutoSingle.items.length, 3);
  const compAutoBoxes = compAutoSingle.items.map(it => {
    const compObj = compAutoSingle.objects[it.object]!;
    assert.ok('components' in compObj && compObj.components);
    const meshObj = compAutoSingle.objects[compObj.components[0]!.object]!;
    assert.ok('positions' in meshObj && meshObj.positions);
    return boxBoundsFromTransformed(Array.from(meshObj.positions), it.transform ? [...it.transform] : null);
  });
  for (let i = 0; i < compAutoBoxes.length; i++) {
    for (let j = i + 1; j < compAutoBoxes.length; j++) {
      assert.ok(xyGap(compAutoBoxes[i]!, compAutoBoxes[j]!) >= 5 - 1e-4);
    }
  }
  const compAutoMultiRefusal = threeMfModelOf(baseDoc, twelveParts, 'twelve-comp', {
    objects: 'component',
    plateMode: 'auto-layout',
    bedVolume: bed200,
    plateMarginMm: 5,
  });
  assert.ok(typeof compAutoMultiRefusal === 'string' && compAutoMultiRefusal.includes('PRINT_MULTI_PLATE_REQUIRED'));

  // 3. Oversized (footprint, height, margin-only), empty geometry, and 90°-rotation + tilted printFace
  const okBox = bodiesOf(rectanglePart(10, 180, 10))[0]!.mesh.positions;
  const tooWide = bodiesOf(rectanglePart(220, 40, 10))[0]!.mesh.positions;
  const tooTall = bodiesOf(rectanglePart(20, 20, 210))[0]!.mesh.positions;
  const tooMargin = bodiesOf(rectanglePart(195, 30, 10))[0]!.mesh.positions;
  const layoutMixed = arrangeBuildPlates(
    [
      { id: 'rot_ok', positionBuffers: [okBox] },
      { id: 'wide_bad', positionBuffers: [tooWide] },
      { id: 'tall_bad', positionBuffers: [tooTall] },
      { id: 'margin_bad', positionBuffers: [tooMargin] },
      { id: 'empty_bad', positionBuffers: [] },
      { id: 'tilted_ok', positionBuffers: [bodiesOf(rectanglePart(30, 20, 10))[0]!.mesh.positions], printDirection: [1, 0, 0] },
    ],
    { bedVolume: bed200, marginMm: 5 },
  );
  assert.equal(layoutMixed.plateCount, 1);
  assert.deepEqual(layoutMixed.plates[0]!.partIds.slice().sort(), ['rot_ok', 'tilted_ok']);
  const tiltedPl = layoutMixed.plates[0]!.placements.find(p => p.id === 'tilted_ok')!;
  assert.ok(Math.abs(tiltedPl.sizeMm[2] - 30) < 1e-3, 'printDirection [1,0,0] stands 30 mm along +Z');
  assert.equal(tiltedPl.bounds.min[2], 0);
  // 90° Z-rotation helper test: 185 x 100 on 120 x 200 bed MUST rotate 90° to fit
  const rotLayout = arrangeBuildPlates(
    [{ id: 'long_bar', positionBuffers: [bodiesOf(rectanglePart(180, 80, 10))[0]!.mesh.positions] }],
    { bedVolume: [120, 200, 100], marginMm: 5 },
  );
  assert.equal(rotLayout.plateCount, 1);
  assert.equal(rotLayout.plates[0]!.placements[0]!.rotationZDeg, 90);
  assert.deepEqual(rotLayout.plates[0]!.placements[0]!.sizeMm, [80, 180, 10]);

  const reasonById = new Map(layoutMixed.unplaceable.map(u => [u.id, u.reason]));
  assert.equal(reasonById.get('wide_bad'), 'EXCEEDS_BED_FOOTPRINT');
  assert.equal(reasonById.get('tall_bad'), 'EXCEEDS_BED_HEIGHT');
  assert.equal(reasonById.get('margin_bad'), 'EXCEEDS_BED_WITH_MARGIN');
  assert.equal(reasonById.get('empty_bad'), 'EMPTY_GEOMETRY');
  assert.equal(layoutMixed.unplaceable.find(u => u.id === 'wide_bad')?.splitSuggested, true);

  // Oversized part also refused by single-file threeMfModelOf auto-layout mode
  const oversizedDoc = rectanglePart(300, 40, 10);
  const oversizedRefusal = threeMfModelOf(
    { ...oversizedDoc, printer: 'fdm-256' },
    [{ doc: oversizedDoc, bodies: bodiesOf(oversizedDoc), name: 'giant' }],
    'giant',
    { plateMode: 'auto-layout' },
  );
  assert.ok(typeof oversizedRefusal === 'string' && oversizedRefusal.includes('PRINT_BED_UNPLACEABLE'));

  // 4. Non-finite / negative / zero bed, margin, edgeMargin, coords, and direction refusals
  assert.throws(() => arrangeBuildPlates([], { bedVolume: [NaN, 200, 200] }), /bedVolume/);
  assert.throws(() => arrangeBuildPlates([], { bedVolume: [200, Infinity, 200] }), /bedVolume/);
  assert.throws(() => arrangeBuildPlates([], { bedVolume: [200, -10, 200] }), /bedVolume/);
  assert.throws(() => arrangeBuildPlates([], { bedVolume: [0, 200, 200] }), /bedVolume/);
  assert.throws(() => arrangeBuildPlates([], { bedVolume: [200, 200, 200], marginMm: -1 }), /marginMm/);
  assert.throws(() => arrangeBuildPlates([], { bedVolume: [200, 200, 200], marginMm: NaN }), /marginMm/);
  assert.throws(() => arrangeBuildPlates([], { bedVolume: [200, 200, 200], edgeMarginMm: 100 }), /edgeMarginMm/);
  assert.throws(
    () => arrangeBuildPlates([{ id: 'bad', positionBuffers: [new Float64Array([NaN, 0, 0])] }], { bedVolume: [200, 200, 200] }),
    /non-finite/,
  );
  assert.throws(
    () => arrangeBuildPlates([{ id: 'bad_dir', positionBuffers: [okBox], printDirection: [0, 0, 0] }], { bedVolume: [200, 200, 200] }),
    /printDirection/,
  );
});
