import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync, crc32 as zlibCrc32 } from 'node:zlib';
import { readStl } from '@barocss/cad';
import { part } from '../src/api';
import { rectanglePart, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, stlFor } from '../src/engine/evaluate';
import { meshToNamedFaceAsciiStl } from '../src/engine/stl';
import { readStudioDoc } from '../src/engine/migrate';
import { withLook, lookKey } from '../src/app/bodies';
import {
  bodyPrintDirection,
  bodyPrintFace,
  isPlanarPrintFaceCandidate,
  printBedTransformOf,
  renderFallbackThreeMfThumbnail,
  resetPrintFace,
  setBodyPrintFace,
  threeMfModelOf,
  write3mf,
} from '../src/mfg';

let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}`;
const DATE = new Date(2026, 11, 2, 12, 0, 0);

function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && dv.getUint32(end, true) !== 0x06054b50) end--;
  assert.ok(end >= 0, 'no end of central directory');
  const count = dv.getUint16(end + 10, true);
  const out = new Map<string, Uint8Array>();
  let at = dv.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    assert.equal(dv.getUint32(at, true), 0x02014b50);
    const method = dv.getUint16(at + 10, true);
    const crc = dv.getUint32(at + 16, true);
    const csize = dv.getUint32(at + 20, true);
    const usize = dv.getUint32(at + 24, true);
    const nlen = dv.getUint16(at + 28, true);
    const xlen = dv.getUint16(at + 30, true);
    const clen = dv.getUint16(at + 32, true);
    const local = dv.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nlen));
    assert.equal(dv.getUint32(local, true), 0x04034b50);
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const body = bytes.subarray(start, start + csize);
    const data = method === 8 ? new Uint8Array(inflateRawSync(body)) : body;
    assert.equal(data.length, usize, name);
    assert.equal(zlibCrc32(data) >>> 0, crc, name);
    out.set(name, data);
    at += 46 + nlen + xlen + clen;
  }
  return out;
}

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
};

function parseThreeMf(entries: Map<string, Uint8Array>) {
  const xml = new TextDecoder().decode(entries.get('3D/3dmodel.model')!);
  const objects: {
    id: number;
    name: string;
    pid: string | null;
    pindex: string | null;
    vertices: number[];
    triangles: number[];
    triMaterials: (string | null)[];
    components: { objectid: number; transform: number[] | null }[];
  }[] = [];
  for (const m of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
    const vertices: number[] = [];
    const triangles: number[] = [];
    const triMaterials: (string | null)[] = [];
    const components: { objectid: number; transform: number[] | null }[] = [];
    for (const v of m[2].matchAll(/<vertex\b[^>]*\/>/g)) {
      vertices.push(+attr(v[0], 'x')!, +attr(v[0], 'y')!, +attr(v[0], 'z')!);
    }
    for (const t of m[2].matchAll(/<triangle\b[^>]*\/>/g)) {
      triangles.push(+attr(t[0], 'v1')!, +attr(t[0], 'v2')!, +attr(t[0], 'v3')!);
      triMaterials.push(attr(t[0], 'p1'));
    }
    for (const c of m[2].matchAll(/<component\b[^>]*\/>/g)) {
      components.push({
        objectid: +attr(c[0], 'objectid')!,
        transform: attr(c[0], 'transform')?.split(' ').map(Number) ?? null,
      });
    }
    objects.push({
      id: +attr(m[1], 'id')!,
      name: attr(m[1], 'name')!,
      pid: attr(m[1], 'pid'),
      pindex: attr(m[1], 'pindex'),
      vertices,
      triangles,
      triMaterials,
      components,
    });
  }
  const items = [...xml.matchAll(/<item\b[^>]*\/>/g)].map(x => ({
    objectid: +attr(x[0], 'objectid')!,
    partnumber: attr(x[0], 'partnumber'),
    transform: attr(x[0], 'transform')?.split(' ').map(Number) ?? null,
  }));
  const bases = [...xml.matchAll(/<base\b[^>]*\/>/g)].map(x => ({
    name: attr(x[0], 'name')!,
    color: attr(x[0], 'displaycolor')!,
  }));
  return { xml, objects, items, bases };
}

test('Print Face (Ctrl+B): planar face sets BodyLook.printFace and doc.print without mutating parametric nodes, validates on read, and resets cleanly', () => {
  const baseDoc = part('bracket')
    .box({ w: 30, d: 20, h: 8 })
    .hole(b => b.faces().facing('+z'), { d: 6, x: 15, y: 10 })
    .doc;
  const ev = evaluateDoc(baseDoc, 1);
  assert.ok(ev.ok);
  const body = ev.bodies[0];

  // Cylindrical hole bore must be refused as a non-planar candidate
  const curvedFace = body.mesh.faces.find(f => f.kind === 'curved')!;
  assert.equal(isPlanarPrintFaceCandidate(curvedFace), false);
  const refused = setBodyPrintFace(baseDoc, body, curvedFace);
  assert.ok('error' in refused);

  // Pick +X side planar face so normal=[1,0,0] faces down onto Z=0 (upward build direction=[-1,0,0])
  const targetFace = body.mesh.faces.find(f => f.kind === 'plane' && f.normal[0] > 0.99)!;
  assert.ok(isPlanarPrintFaceCandidate(targetFace));

  const updated = setBodyPrintFace(baseDoc, body, targetFace);
  assert.ok(!('error' in updated));
  assert.deepEqual(updated.doc.nodes, baseDoc.nodes, 'parametric feature tree must remain untouched');
  assert.deepEqual(updated.direction, [-1, 0, 0]);
  assert.deepEqual(bodyPrintFace(updated.doc, body), { face: targetFace.name, normal: [1, 0, 0] });
  assert.deepEqual(bodyPrintDirection(updated.doc, body), [-1, 0, 0]);

  // Document container/migration round-trip preserves valid printFace and refuses malformed printFace
  const ownerKey = lookKey(updated.doc.nodes, body);
  const readBack = readStudioDoc(JSON.stringify(updated.doc));
  assert.ok('doc' in readBack, 'error' in readBack ? readBack.error : '');
  assert.deepEqual(readBack.doc.bodies?.[ownerKey]?.printFace, { face: targetFace.name, normal: [1, 0, 0] });

  const invalidDoc = structuredClone(updated.doc);
  invalidDoc.bodies![ownerKey].printFace = { face: '', normal: [1, 0, 0] };
  const badName = readStudioDoc(JSON.stringify(invalidDoc));
  assert.ok('error' in badName && /printFace\.face/.test(badName.error));

  const zeroNormalDoc = structuredClone(updated.doc);
  zeroNormalDoc.bodies![ownerKey].printFace = { face: targetFace.name, normal: [0, 0, 0] };
  const badNormal = readStudioDoc(JSON.stringify(zeroNormalDoc));
  assert.ok('error' in badNormal && /printFace\.normal/.test(badNormal.error));

  // Oriented STL rests on Z=0 with X-extent (30mm) turned vertical along +Z
  const orientedStl = stlFor(updated.doc, body.key, { segmentsPerQuarter: 16, orientToBed: true });
  assert.ok(orientedStl);
  const view = new DataView(orientedStl.buffer, orientedStl.byteOffset, orientedStl.byteLength);
  const triCount = view.getUint32(80, true);
  let minZ = Infinity, maxZ = -Infinity;
  for (let t = 0; t < triCount; t++) {
    for (let v = 0; v < 3; v++) {
      const z = view.getFloat32(84 + t * 50 + 12 + v * 12 + 8, true);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
  }
  assert.ok(Math.abs(minZ) < 1e-5, `expected Z=0 bed contact, got minZ=${minZ}`);
  assert.ok(Math.abs(maxZ - 30) < 1e-4, `expected rotated height 30mm, got ${maxZ}`);

  // Reset clears printFace and doc.print without touching nodes
  const cleared = resetPrintFace(updated.doc, body);
  assert.equal(bodyPrintFace(cleared, body), undefined);
  assert.equal(cleared.print, undefined);
  assert.deepEqual(cleared.nodes, baseDoc.nodes);
});

test('Multi-material component 3MF (`objects: "component"`) with embedded PNG thumbnail and Print Face bed orientation', async () => {
  // Two-body document with different materials, body colours, and a painted face colour
  const rawDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 6 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [2, 2], max: [18, 8], plane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 4 },
    ],
    outputs: { b1: { node: 1, side: 'solid' }, b3: { node: 3, side: 'solid' } },
    nextId: 4,
  };
  const ev0 = evaluateDoc(rawDoc, 1);
  assert.ok(ev0.ok);
  assert.equal(ev0.bodies.length, 2);
  const [bodyA, bodyB] = ev0.bodies;
  const topA = bodyA.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const sideA = bodyA.mesh.faces.find(f => f.kind === 'plane' && f.normal[1] < -0.99)!;

  let doc = withLook(rawDoc, bodyA, { name: 'Housing', material: 'abs', color: '#c33', faces: { [sideA.name]: '#00ff00' } });
  doc = withLook(doc, bodyB, { name: 'Inlay', material: 'pla', color: '#3b82f6' });
  const oriented = setBodyPrintFace(doc, bodyA, topA);
  assert.ok(!('error' in oriented));
  doc = oriented.doc;

  const thumbnail = await renderFallbackThreeMfThumbnail(['#c33', '#3b82f6']);
  const model = threeMfModelOf(doc, [{ doc, bodies: ev0.bodies, name: 'TwoColorAssembly' }], 'TwoColorAssembly', {
    objects: 'component',
    thumbnail,
  });
  assert.ok(typeof model !== 'string', String(model));

  seq = 0;
  const written = await write3mf({ ...model, uuid, date: DATE });
  assert.ok('bytes' in written, 'error' in written ? written.error : '');

  const zip = readZip(written.bytes);
  assert.deepEqual([...zip.keys()], ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model', 'Metadata/thumbnail.png']);
  assert.deepEqual(zip.get('Metadata/thumbnail.png'), thumbnail);
  assert.match(new TextDecoder().decode(zip.get('[Content_Types].xml')!), /Extension="png" ContentType="image\/png"/);
  assert.match(new TextDecoder().decode(zip.get('_rels/.rels')!), /Target="\/Metadata\/thumbnail\.png"[^>]*metadata\/thumbnail/);

  const parsed = parseThreeMf(zip);
  // 2 child mesh objects + 1 composite component object = 3 objects, built via 1 composite item
  assert.equal(parsed.objects.length, 3);
  assert.equal(parsed.items.length, 1);
  const meshObjs = parsed.objects.filter(o => o.vertices.length > 0);
  const compObjs = parsed.objects.filter(o => o.components.length > 0);
  assert.equal(meshObjs.length, 2);
  assert.equal(compObjs.length, 1);
  assert.deepEqual(compObjs[0].components.map(c => c.objectid), meshObjs.map(o => o.id));
  assert.equal(parsed.items[0].objectid, compObjs[0].id);

  // Materials & face colours are preserved across child parts
  assert.ok(parsed.bases.some(b => b.name === 'ABS' && b.color === '#CC3333'));
  assert.ok(parsed.bases.some(b => b.name === 'PLA' && b.color === '#3B82F6'));
  assert.ok(parsed.bases.some(b => b.color === '#00FF00'));

  // Parent item transform turns +Z top face onto Z=0 bed (whole height 10mm lies inside Z in [0, 10])
  const transform = parsed.items[0].transform!;
  assert.ok(transform && transform.length === 12);
  let minZ = Infinity, maxZ = -Infinity;
  for (const mObj of meshObjs) {
    for (let i = 0; i < mObj.vertices.length; i += 3) {
      const z = mObj.vertices[i] * transform[2] + mObj.vertices[i + 1] * transform[5] + mObj.vertices[i + 2] * transform[8] + transform[11];
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
  }
  assert.ok(Math.abs(minZ) < 1e-6, `component minZ=${minZ}`);
  assert.ok(Math.abs(maxZ - 10) < 1e-6, `component maxZ=${maxZ}`);

  // Invalid thumbnail bytes must be refused
  const badThumb = await write3mf({ ...model, thumbnail: new Uint8Array([1, 2, 3, 4]) });
  assert.ok('error' in badThumb && /PNG/i.test(badThumb.error));
});

test('CFD named-face ASCII STL export via stlFor and meshToNamedFaceAsciiStl respects Print Face bed orientation', () => {
  const baseDoc = rectanglePart(20, 10, 5);
  const ev = evaluateDoc(baseDoc, 1);
  assert.ok(ev.ok);
  const body = ev.bodies[0];
  const plusX = body.mesh.faces.find(f => f.kind === 'plane' && f.normal[0] > 0.99)!;
  const oriented = setBodyPrintFace(baseDoc, body, plusX);
  assert.ok(!('error' in oriented));

  // Kernel B-rep path
  const asciiBytes = stlFor(oriented.doc, body.key, { format: 'ascii-named-faces', orientToBed: true, unitScale: 0.001 });
  assert.ok(asciiBytes);
  const text = new TextDecoder().decode(asciiBytes);
  const solidMatches = [...text.matchAll(/^solid\s+(\S+)$/gm)].map(m => m[1]);
  const endMatches = [...text.matchAll(/^endsolid\s+(\S+)$/gm)].map(m => m[1]);
  assert.deepEqual(solidMatches, endMatches);
  assert.ok(solidMatches.length >= 6);
  const parsed = readStl(asciiBytes);
  assert.ok(parsed.length / 9 >= 12);

  // Display mesh path produces matching oriented named-face blocks
  const transform = printBedTransformOf([body.mesh.positions], oriented.direction).affine12;
  const meshAscii = meshToNamedFaceAsciiStl(body.mesh, { transform });
  const meshText = new TextDecoder().decode(meshAscii);
  assert.ok([...meshText.matchAll(/^solid\s+(\S+)$/gm)].length === body.mesh.faces.length);
});
