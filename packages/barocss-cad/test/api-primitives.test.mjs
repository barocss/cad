import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBoxBrep,
  createCylinderBrep,
  createExtrudedBrep,
  tessellateBrepToMeshData,
  exportBrepToStep,
  exportBrepToStl,
} from '../dist/api/index.js';
import { checkBrep, brepMassProperties } from '../dist/brep/index.js';
import { importStep } from '../dist/io/index.js';

const brepVolume = brep => brepMassProperties(brep, 1).volume;

test('createBoxBrep builds a strict manifold analytic box with exact volume and origin offset', () => {
  const box = createBoxBrep(40, 25, 10, { origin: [5, -10, 2], id: 'mount_plate' });
  const check = checkBrep(box, { strict: true });
  assert.equal(check.valid, true, `checkBrep failed: ${JSON.stringify(check.issues)}`);
  assert.equal(box.faces.length, 6);
  const vol = brepVolume(box);
  assert.ok(Math.abs(vol - 40 * 25 * 10) < 1e-6, `expected volume 10000, got ${vol}`);

  const mesh = tessellateBrepToMeshData(box, { key: 'mount_plate' });
  assert.equal(mesh.key, 'mount_plate');
  assert.ok(mesh.positions instanceof Float32Array && mesh.positions.length >= 24 * 3);
  assert.ok(mesh.normals instanceof Float32Array && mesh.normals.length === mesh.positions.length);
  assert.ok(mesh.indices instanceof Uint32Array && mesh.indices.length >= 12 * 3);
  assert.ok(mesh.lines && mesh.lines.length > 0);
});

test('createCylinderBrep builds a strict rational-NURBS cylinder with exact pi*r^2*h volume', () => {
  const radius = 12;
  const height = 30;
  const cyl = createCylinderBrep(radius, height, { center: [10, 20, 0], id: 'pin' });
  const check = checkBrep(cyl, { strict: true });
  assert.equal(check.valid, true, `checkBrep failed: ${JSON.stringify(check.issues)}`);
  const expectedVol = Math.PI * radius * radius * height;
  const vol = brepVolume(cyl);
  assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-6, `expected volume ${expectedVol}, got ${vol}`);
});

test('createExtrudedBrep supports holed profiles and roundtrips through exportBrepToStep and exportBrepToStl', () => {
  const plate = createExtrudedBrep({
    id: 'flange_plate',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [60, 0] },
      { kind: 'line', start: [60, 40] },
      { kind: 'line', start: [0, 40] },
    ],
    holes: [
      [
        { kind: 'arc', start: [38, 20], center: [30, 20], direction: 'ccw' },
        { kind: 'arc', start: [22, 20], center: [30, 20], direction: 'ccw' },
      ],
    ],
    height: 8,
  });

  const check = checkBrep(plate, { strict: true });
  assert.equal(check.valid, true, `checkBrep failed: ${JSON.stringify(check.issues)}`);
  const expectedVol = (60 * 40 - Math.PI * 8 * 8) * 8;
  assert.ok(Math.abs(brepVolume(plate) - expectedVol) / expectedVol < 1e-6);

  // STEP roundtrip
  const stepText = exportBrepToStep(plate);
  assert.match(stepText, /^ISO-10303-21;/);
  assert.match(stepText, /END-ISO-10303-21;/);
  const reimported = importStep(stepText);
  assert.ok(reimported && reimported.faces.length > 0);
  assert.ok(Math.abs(brepVolume(reimported) - expectedVol) / expectedVol < 1e-5);

  // Binary STL export
  const binStl = exportBrepToStl(plate, { name: 'flange_plate' });
  assert.ok(binStl instanceof Uint8Array);
  assert.ok(binStl.byteLength > 84);
  const triCount = new DataView(binStl.buffer, binStl.byteOffset, binStl.byteLength).getUint32(80, true);
  assert.equal(binStl.byteLength, 84 + triCount * 50);
  assert.ok(triCount >= 16);

  // Named-face ASCII STL export
  const asciiStl = exportBrepToStl(plate, { format: 'ascii-named-faces' });
  const asciiText = new TextDecoder().decode(asciiStl);
  assert.match(asciiText, /^solid /);
  assert.match(asciiText, /endsolid /);
});

test('createBoxBrep and createCylinderBrep reject invalid dimensions', () => {
  assert.throws(() => createBoxBrep(0, 10, 10), /positive/);
  assert.throws(() => createBoxBrep(10, -5, 10), /positive/);
  assert.throws(() => createCylinderBrep(Number.NaN, 10), /positive/);
  assert.throws(() => createCylinderBrep(5, 0), /positive/);
});
