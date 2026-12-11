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
  assessDocumentPrintFacePlacement,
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
import type { BodyResult } from '../src/engine/evaluate';
import type { DisplayFace } from '../src/engine/mesh';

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

function applyThreeMfTransform(
  p: readonly [number, number, number],
  t: readonly number[] | null | undefined,
): [number, number, number] {
  if (!t) return [p[0], p[1], p[2]];
  assert.equal(t.length, 12);
  return [
    p[0] * t[0] + p[1] * t[3] + p[2] * t[6] + t[9],
    p[0] * t[1] + p[1] * t[4] + p[2] * t[7] + t[10],
    p[0] * t[2] + p[1] * t[5] + p[2] * t[8] + t[11],
  ];
}

function uniqueFaceVertices(body: BodyResult, face: DisplayFace): [number, number, number][] {
  const seen = new Set<string>();
  const out: [number, number, number][] = [];
  const pos = body.mesh.positions;
  const fov = body.mesh.faceOfVertex;
  for (let v = 0; v < fov.length; v++) {
    if (fov[v] !== face.index) continue;
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([x, y, z]);
  }
  assert.ok(out.length >= 3, `expected vertices for face ${face.name}`);
  return out;
}

function assertEmittedSelectedFaceOnBed(
  parsed: ReturnType<typeof parseThreeMf>,
  meshObj: ReturnType<typeof parseThreeMf>['objects'][number],
  childTransform: readonly number[] | null | undefined,
  itemTransform: readonly number[] | null | undefined,
  body: BodyResult,
  selectedFace: DisplayFace,
): void {
  const expectedLocal = uniqueFaceVertices(body, selectedFace);
  const emittedPts: [number, number, number][] = [];
  for (let i = 0; i < meshObj.vertices.length; i += 3) {
    emittedPts.push([meshObj.vertices[i], meshObj.vertices[i + 1], meshObj.vertices[i + 2]]);
  }
  for (const target of expectedLocal) {
    const match = emittedPts.find(
      p => Math.hypot(p[0] - target[0], p[1] - target[1], p[2] - target[2]) < 1e-4,
    );
    assert.ok(match, `expected emitted mesh ${meshObj.name} to retain selected face vertex (${target.join(', ')})`);
    const world = applyThreeMfTransform(applyThreeMfTransform(match, childTransform), itemTransform);
    assert.ok(
      Math.abs(world[2]) < 1e-5,
      `expected composed transform of selected face ${selectedFace.name} to seat on Z=0, got worldZ=${world[2]}`,
    );
  }
}

function makeHousingAndInlayDoc(): StudioDoc {
  return {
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

test('Multi-material component 3MF (`objects: "component"`) with embedded PNG thumbnail and exposed Print Face seats on Z=0', async () => {
  // Two-body document with different materials, body colours, and a painted face colour.
  // Housing spans Z=0..6 and Inlay spans Z=6..10, so Inlay's +Z face (topB at Z=10) is the exposed outer face.
  const rawDoc = makeHousingAndInlayDoc();
  const ev0 = evaluateDoc(rawDoc, 1);
  assert.ok(ev0.ok);
  assert.equal(ev0.bodies.length, 2);
  const [bodyA, bodyB] = ev0.bodies;
  const sideA = bodyA.mesh.faces.find(f => f.kind === 'plane' && f.normal[1] < -0.99)!;
  const topB = bodyB.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;

  let doc = withLook(rawDoc, bodyA, { name: 'Housing', material: 'abs', color: '#c33', faces: { [sideA.name]: '#00ff00' } });
  doc = withLook(doc, bodyB, { name: 'Inlay', material: 'pla', color: '#3b82f6' });
  const oriented = setBodyPrintFace(doc, bodyB, topB);
  assert.ok(!('error' in oriented));
  doc = oriented.doc;

  const placement = assessDocumentPrintFacePlacement(doc, ev0.bodies, { objects: 'component' });
  assert.equal(placement.status, 'seated');
  assert.equal(placement.seated, true);
  assert.equal(placement.clearanceGapMm, 0);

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

  // Composed child + build transform seats ALL selected-face vertices of Inlay topB at Z=0, while group spans Z in [0, 10]
  const itemTransform = parsed.items[0].transform!;
  assert.ok(itemTransform && itemTransform.length === 12);
  const inlayComp = compObjs[0].components[1];
  const inlayMeshObj = meshObjs.find(o => o.id === inlayComp.objectid)!;
  assertEmittedSelectedFaceOnBed(parsed, inlayMeshObj, inlayComp.transform, itemTransform, bodyB, topB);

  let minZ = Infinity, maxZ = -Infinity;
  for (const comp of compObjs[0].components) {
    const mObj = meshObjs.find(o => o.id === comp.objectid)!;
    for (let i = 0; i < mObj.vertices.length; i += 3) {
      const world = applyThreeMfTransform(
        applyThreeMfTransform([mObj.vertices[i], mObj.vertices[i + 1], mObj.vertices[i + 2]], comp.transform),
        itemTransform,
      );
      minZ = Math.min(minZ, world[2]);
      maxZ = Math.max(maxZ, world[2]);
    }
  }
  assert.ok(Math.abs(minZ) < 1e-6, `component minZ=${minZ}`);
  assert.ok(Math.abs(maxZ - 10) < 1e-6, `component maxZ=${maxZ}`);

  // Invalid thumbnail bytes must be refused
  const badThumb = await write3mf({ ...model, thumbnail: new Uint8Array([1, 2, 3, 4]) });
  assert.ok('error' in badThumb && /PNG/i.test(badThumb.error));
});

test('Issue #1393: grouped 3MF refuses when Housing Print Face is obstructed by Inlay (4 mm) while single-body & hidden-obstructor controls seat selected face at Z=0', async () => {
  const rawDoc = makeHousingAndInlayDoc();
  const evGroup = evaluateDoc(rawDoc, 1);
  assert.ok(evGroup.ok);
  const [housing, inlay] = evGroup.bodies;
  const housingTop = housing.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;

  let groupDoc = withLook(rawDoc, housing, { name: 'Housing', material: 'abs', color: '#c33' });
  groupDoc = withLook(groupDoc, inlay, { name: 'Inlay', material: 'pla', color: '#3b82f6' });
  const pickHousingTop = setBodyPrintFace(groupDoc, housing, housingTop);
  assert.ok(!('error' in pickHousingTop));
  groupDoc = pickHousingTop.doc;

  // 1) Grouped assessment detects obstruction without moving bodies relative to each other
  const obstructed = assessDocumentPrintFacePlacement(groupDoc, evGroup.bodies, { objects: 'component' });
  assert.equal(obstructed.status, 'obstructed');
  assert.equal(obstructed.seated, false);
  assert.equal(obstructed.code, 'PRINT_FACE_OBSTRUCTED');
  assert.ok(Math.abs(obstructed.clearanceGapMm - 4) < 1e-4);
  assert.equal(obstructed.obstructions.length, 1);
  assert.equal(obstructed.obstructions[0].bodyName, 'Inlay');
  assert.equal(obstructed.obstructions[0].selfObstruction, false);
  assert.ok(Math.abs(obstructed.obstructions[0].protrusionMm - 4) < 1e-4);

  // Component 3MF refuses instead of silently floating Housing top at Z=4
  const componentRefusal = threeMfModelOf(groupDoc, [{ doc: groupDoc, bodies: evGroup.bodies, name: 'TwoColorAssembly' }], 'TwoColorAssembly', { objects: 'component' });
  assert.equal(typeof componentRefusal, 'string');
  assert.match(String(componentRefusal), /\[PRINT_FACE_OBSTRUCTED\].*Housing.*Inlay.*4 mm/);

  // Shared-transform body mode (where doc.print couples both bodies into one build transform) also refuses
  const sharedBodyRefusal = threeMfModelOf(groupDoc, [{ doc: groupDoc, bodies: evGroup.bodies, name: 'TwoColorAssembly' }], 'TwoColorAssembly', { objects: 'body' });
  assert.equal(typeof sharedBodyRefusal, 'string');
  assert.match(String(sharedBodyRefusal), /\[PRINT_FACE_OBSTRUCTED\]/);

  // 2) Control A: Hiding the obstructing Inlay allows Housing's selected face to seat at Z=0
  const hiddenInlayDoc = withLook(groupDoc, inlay, { hidden: true });
  assert.equal(assessDocumentPrintFacePlacement(hiddenInlayDoc, evGroup.bodies, { objects: 'component' }).status, 'seated');
  const hiddenInlayModel = threeMfModelOf(hiddenInlayDoc, [{ doc: hiddenInlayDoc, bodies: evGroup.bodies, name: 'HousingOnlyVisible' }], 'HousingOnlyVisible', { objects: 'component' });
  assert.ok(typeof hiddenInlayModel !== 'string', String(hiddenInlayModel));
  seq = 0;
  const hiddenZipOut = await write3mf({ ...hiddenInlayModel, uuid, date: DATE });
  assert.ok('bytes' in hiddenZipOut);
  const parsedHidden = parseThreeMf(readZip(hiddenZipOut.bytes));
  const hiddenMeshes = parsedHidden.objects.filter(o => o.vertices.length > 0);
  const hiddenComp = parsedHidden.objects.find(o => o.components.length > 0)!;
  assert.equal(hiddenMeshes.length, 1);
  assertEmittedSelectedFaceOnBed(parsedHidden, hiddenMeshes[0], hiddenComp.components[0].transform, parsedHidden.items[0].transform, housing, housingTop);

  // 3) Control B: Standalone single-body Housing document with identical pick seats selected face at Z=0
  const soloRaw = rectanglePart(20, 10, 6);
  const evSolo = evaluateDoc(soloRaw, 1);
  assert.ok(evSolo.ok);
  const soloBody = evSolo.bodies[0];
  const soloTop = soloBody.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  let soloDoc = withLook(soloRaw, soloBody, { name: 'Housing', material: 'abs', color: '#c33' });
  const soloOriented = setBodyPrintFace(soloDoc, soloBody, soloTop);
  assert.ok(!('error' in soloOriented));
  soloDoc = soloOriented.doc;
  const soloModel = threeMfModelOf(soloDoc, [{ doc: soloDoc, bodies: evSolo.bodies, name: 'HousingSolo' }], 'HousingSolo', { objects: 'component' });
  assert.ok(typeof soloModel !== 'string', String(soloModel));
  seq = 0;
  const soloZipOut = await write3mf({ ...soloModel, uuid, date: DATE });
  assert.ok('bytes' in soloZipOut);
  const parsedSolo = parseThreeMf(readZip(soloZipOut.bytes));
  const soloMeshes = parsedSolo.objects.filter(o => o.vertices.length > 0);
  const soloComp = parsedSolo.objects.find(o => o.components.length > 0)!;
  assertEmittedSelectedFaceOnBed(parsedSolo, soloMeshes[0], soloComp.components[0].transform, parsedSolo.items[0].transform, soloBody, soloTop);

  // 4) Control C: Pure group orientation (doc.print only, NO look.printFace) succeeds as group orientation and does NOT claim face contact
  let groupOnlyDoc = resetPrintFace(groupDoc);
  groupOnlyDoc = { ...groupOnlyDoc, print: { direction: [0, 0, -1] } };
  const groupOnlyPlacement = assessDocumentPrintFacePlacement(groupOnlyDoc, evGroup.bodies, { objects: 'component' });
  assert.equal(groupOnlyPlacement.status, 'none');
  assert.equal(groupOnlyPlacement.seated, false);
  const groupOnlyModel = threeMfModelOf(groupOnlyDoc, [{ doc: groupOnlyDoc, bodies: evGroup.bodies, name: 'GroupOnly' }], 'GroupOnly', { objects: 'component' });
  assert.ok(typeof groupOnlyModel !== 'string', String(groupOnlyModel));

  // 5) Control D + Negative 2: Conflicting Print Faces (Housing +Z vs Inlay +X)
  // Refused in grouped `objects: 'component'`, allowed in independent `objects: 'body'` with both faces seated at Z=0
  const inlaySideX = inlay.mesh.faces.find(f => f.kind === 'plane' && f.normal[0] > 0.99)!;
  const conflictPick = setBodyPrintFace(groupDoc, inlay, inlaySideX);
  assert.ok(!('error' in conflictPick));
  const conflictDoc = conflictPick.doc;
  const conflictAssess = assessDocumentPrintFacePlacement(conflictDoc, evGroup.bodies, { objects: 'component' });
  assert.equal(conflictAssess.status, 'conflict');
  assert.equal(conflictAssess.code, 'PRINT_FACE_CONFLICT');
  const conflictRefusal = threeMfModelOf(conflictDoc, [{ doc: conflictDoc, bodies: evGroup.bodies, name: 'Conflict' }], 'Conflict', { objects: 'component' });
  assert.equal(typeof conflictRefusal, 'string');
  assert.match(String(conflictRefusal), /\[PRINT_FACE_CONFLICT\]/);

  // Independent bodies (`objects: 'body'`) preserve independent per-body seating on Z=0
  assert.equal(assessDocumentPrintFacePlacement(conflictDoc, evGroup.bodies, { objects: 'body' }).status, 'seated');
  const indepModel = threeMfModelOf(conflictDoc, [{ doc: conflictDoc, bodies: evGroup.bodies, name: 'Independent' }], 'Independent', { objects: 'body' });
  assert.ok(typeof indepModel !== 'string', String(indepModel));
  seq = 0;
  const indepZipOut = await write3mf({ ...indepModel, uuid, date: DATE });
  assert.ok('bytes' in indepZipOut);
  const parsedIndep = parseThreeMf(readZip(indepZipOut.bytes));
  assert.equal(parsedIndep.items.length, 2);
  const indepMeshes = parsedIndep.objects.filter(o => o.vertices.length > 0);
  const hItem = parsedIndep.items.find(it => it.objectid === indepMeshes[0].id)!;
  const iItem = parsedIndep.items.find(it => it.objectid === indepMeshes[1].id)!;
  assertEmittedSelectedFaceOnBed(parsedIndep, indepMeshes[0], null, hItem.transform, housing, housingTop);
  assertEmittedSelectedFaceOnBed(parsedIndep, indepMeshes[1], null, iItem.transform, inlay, inlaySideX);
});

test('Issue #1393: recessed/coplanar multi-body component 3MF seats on Z=0 while self-obstructed stepped body is refused', async () => {
  // Control E: recessed inner core (Z=1..5) does not protrude past Housing top (+Z at Z=6), so grouped export seats topA at Z=0
  const recessedRaw: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 6 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [4, 2], max: [16, 8], plane: { origin: [0, 0, 1], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 4 },
    ],
    outputs: { b1: { node: 1, side: 'solid' }, b3: { node: 3, side: 'solid' } },
    nextId: 4,
  };
  const evRecessed = evaluateDoc(recessedRaw, 1);
  assert.ok(evRecessed.ok);
  const [outerHousing, innerCore] = evRecessed.bodies;
  const outerTop = outerHousing.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  let recessedDoc = withLook(recessedRaw, outerHousing, { name: 'Housing', material: 'abs', color: '#c33' });
  recessedDoc = withLook(recessedDoc, innerCore, { name: 'Core', material: 'pla', color: '#3b82f6' });
  const orientedRecessed = setBodyPrintFace(recessedDoc, outerHousing, outerTop);
  assert.ok(!('error' in orientedRecessed));
  recessedDoc = orientedRecessed.doc;

  const recessedPlacement = assessDocumentPrintFacePlacement(recessedDoc, evRecessed.bodies, { objects: 'component' });
  assert.equal(recessedPlacement.status, 'seated');
  assert.equal(recessedPlacement.clearanceGapMm, 0);
  const recessedModel = threeMfModelOf(recessedDoc, [{ doc: recessedDoc, bodies: evRecessed.bodies, name: 'RecessedAssembly' }], 'RecessedAssembly', { objects: 'component' });
  assert.ok(typeof recessedModel !== 'string', String(recessedModel));
  seq = 0;
  const recessedZip = await write3mf({ ...recessedModel, uuid, date: DATE });
  assert.ok('bytes' in recessedZip);
  const parsedRecessed = parseThreeMf(readZip(recessedZip.bytes));
  const recessedMeshes = parsedRecessed.objects.filter(o => o.vertices.length > 0);
  const recessedComp = parsedRecessed.objects.find(o => o.components.length > 0)!;
  assertEmittedSelectedFaceOnBed(parsedRecessed, recessedMeshes[0], recessedComp.components[0].transform, parsedRecessed.items[0].transform, outerHousing, outerTop);

  // Negative 3: single stepped solid (union of 20x10x6 base + 8x6x4 boss on top -> boss top Z=10, step plateau Z=6)
  // Selecting the inner step plateau face at Z=6 is self-obstructed by the 4 mm boss.
  const steppedRaw: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 6 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [2, 2], max: [10, 8], plane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 4 },
      { id: 'n4', kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } },
    ],
    outputs: { b4: { node: 4, side: 'solid' } },
    nextId: 5,
  };
  const evStepped = evaluateDoc(steppedRaw, 1);
  assert.ok(evStepped.ok);
  assert.equal(evStepped.bodies.length, 1);
  const steppedBody = evStepped.bodies[0];
  const stepFace = steppedBody.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99 && Math.abs(f.centroid[2] - 6) < 0.05)!;
  let steppedDoc = withLook(steppedRaw, steppedBody, { name: 'SteppedBlock', material: 'abs', color: '#c33' });
  const pickStep = setBodyPrintFace(steppedDoc, steppedBody, stepFace);
  assert.ok(!('error' in pickStep));
  steppedDoc = pickStep.doc;

  const selfObstructed = assessDocumentPrintFacePlacement(steppedDoc, evStepped.bodies, { objects: 'component' });
  assert.equal(selfObstructed.status, 'obstructed');
  assert.equal(selfObstructed.code, 'PRINT_FACE_OBSTRUCTED');
  assert.ok(Math.abs(selfObstructed.clearanceGapMm - 4) < 1e-4);
  assert.equal(selfObstructed.obstructions[0].selfObstruction, true);

  const selfRefusal = threeMfModelOf(steppedDoc, [{ doc: steppedDoc, bodies: evStepped.bodies, name: 'SteppedBlock' }], 'SteppedBlock', { objects: 'component' });
  assert.equal(typeof selfRefusal, 'string');
  assert.match(String(selfRefusal), /\[PRINT_FACE_OBSTRUCTED\].*SteppedBlock.*4 mm/);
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

test('#1501 mixed Print Faces never silently center separate items on top of each other', async () => {
  const make = (x: number, sign: number, name: string) => {
    const raw: StudioDoc = {
      ...rectanglePart(20, 10, 4),
      nodes: [
        { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [x, 0], max: [x + 20, 10] },
        { id: 'n1', kind: 'extrude', sketch: 0, height: 4 },
      ],
    };
    const ev = evaluateDoc(raw, 0);
    assert.ok(ev.ok);
    const body = ev.bodies[0];
    const face = body.mesh.faces.find(f => f.kind === 'plane' && sign * f.normal[2] > 0.99);
    assert.ok(face);
    const picked = setBodyPrintFace(raw, body, face);
    assert.ok(!('error' in picked));
    return { doc: picked.doc, bodies: ev.bodies, name };
  };
  const a = make(0, -1, 'Print A');
  const b = make(40, 1, 'Print B');
  const bSame = make(40, -1, 'Print B');
  const bUnoriented = { ...bSame, doc: resetPrintFace(bSame.doc) };
  const printer = {
    id: 'test-bed-1501', label: 'Synthetic 256', process: 'fdm',
    buildVolume: [256, 256, 256] as const, layerHeight: 0.2, source: 'fixture',
  };
  const root = { ...rectanglePart(1, 1, 1), printer: printer.id };
  const original = JSON.stringify([a.doc, b.doc, bSame.doc, root]);

  for (const objects of ['body', 'component'] as const) {
    const mixed = threeMfModelOf(root, [a, b], 'Separate Parts', { objects, printers: [printer] });
    if (typeof mixed !== 'string') {
      const written = await write3mf({ ...mixed, uuid, date: DATE });
      assert.ok('bytes' in written);
      const emitted = parseThreeMf(readZip(written.bytes));
      assert.fail(`Exported ${emitted.items.length} items instead of refusing the overlapping mixed setup`);
    }
    assert.match(mixed, /PRINT_BED_LAYOUT_UNVERIFIED.*Print A.*Print B.*bounding boxes/i);
    for (const [selectedPrinter, second, expectedX] of [
      [true, bSame, [[98, 118], [138, 158]]],
      [false, b, [[0, 20], [40, 60]]],
      [true, bUnoriented, [[118, 138], [40, 60]]],
    ] as const) {
      const model = threeMfModelOf(selectedPrinter ? root : { ...root, printer: undefined }, [a, second],
        'Separate Parts', { objects, printers: [printer] });
      assert.ok(typeof model !== 'string', String(model));
      const written = await write3mf({ ...model, uuid, date: DATE });
      assert.ok('bytes' in written);
      const emitted = parseThreeMf(readZip(written.bytes));
      assert.equal(emitted.items.length, 2);
      for (const [i, item] of emitted.items.entries()) {
        const object = emitted.objects.find(o => o.id === item.objectid)!;
        const component = object.components[0];
        const mesh = component ? emitted.objects.find(o => o.id === component.objectid)! : object;
        const points: number[][] = [];
        for (let j = 0; j < mesh.vertices.length; j += 3) {
          const local = mesh.vertices.slice(j, j + 3) as [number, number, number];
          points.push(applyThreeMfTransform(applyThreeMfTransform(local, component?.transform), item.transform));
        }
        assert.deepEqual([Math.min(...points.map(p => p[0])), Math.max(...points.map(p => p[0]))], expectedX[i]);
        assert.deepEqual([Math.min(...points.map(p => p[2])), Math.max(...points.map(p => p[2]))], [0, 4]);
      }
    }
  }
  assert.equal(JSON.stringify([a.doc, b.doc, bSame.doc, root]), original);
});
