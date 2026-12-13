import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { type Brep } from '@barocss/cad';
import { cylinderPart } from '../src/engine/doc';
import { partBreps } from '../src/engine/evaluate';
import {
  SLICER_3MF_CONTRACT,
  SLICER_TESSELLATION_PRESETS,
  exportSlicer3mf,
  resolveSlicerTessellationPreset,
  segmentsPerQuarterForTolerance,
  tessellateBrepForSlicer,
  verifyAndOrientManifoldMesh,
} from '../dist/mfg.js';

function makeCylinder(radius: number, height: number): Brep {
  const [body] = partBreps(cylinderPart(radius, height));
  assert.ok(body?.brep, 'Expected evaluated cylinder B-Rep');
  return body.brep;
}

function makeBoxMesh(x0: number, y0: number, z0: number, dx: number, dy: number, dz: number, invert = false) {
  const x1 = x0 + dx;
  const y1 = y0 + dy;
  const z1 = z0 + dz;
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  const raw = [
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    0, 4, 7, 0, 7, 3, // -X
    1, 2, 6, 1, 6, 5, // +X
  ];
  if (invert) {
    for (let i = 0; i < raw.length; i += 3) {
      const tmp = raw[i + 1];
      raw[i + 1] = raw[i + 2];
      raw[i + 2] = tmp;
    }
  }
  return { positions, indices: new Uint32Array(raw) };
}

function readModelXmlFromZip(zipBytes: Uint8Array): string {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let off = 0;
  const dec = new TextDecoder();
  while (off + 30 <= zipBytes.length && view.getUint32(off, true) === 0x04034b50) {
    const method = view.getUint16(off + 8, true);
    const compSize = view.getUint32(off + 18, true);
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const name = dec.decode(zipBytes.subarray(off + 30, off + 30 + nameLen));
    const dataStart = off + 30 + nameLen + extraLen;
    const payload = zipBytes.subarray(dataStart, dataStart + compSize);
    if (name === '3D/3dmodel.model') {
      const raw = method === 8 ? inflateRawSync(payload) : payload;
      return dec.decode(raw);
    }
    off = dataStart + compSize;
  }
  throw new Error('3D/3dmodel.model entry not found in 3MF archive');
}

test('#3482 (1): Coarse / Fine (0.01 mm) / Ultra-Smooth (0.002 mm) presets scale tessellation density monotonically', () => {
  assert.equal(SLICER_TESSELLATION_PRESETS.fine.chordToleranceMm, 0.01);
  assert.equal(SLICER_TESSELLATION_PRESETS['ultra-smooth'].chordToleranceMm, 0.002);

  const coarseN = segmentsPerQuarterForTolerance(resolveSlicerTessellationPreset('coarse'), 12);
  const fineN = segmentsPerQuarterForTolerance(resolveSlicerTessellationPreset('fine'), 12);
  const ultraN = segmentsPerQuarterForTolerance(resolveSlicerTessellationPreset('ultra-smooth'), 12);
  assert.ok(coarseN < fineN && fineN < ultraN, `Expected coarse(${coarseN}) < fine(${fineN}) < ultra(${ultraN})`);

  const cyl = makeCylinder(10, 25);
  const tCoarse = tessellateBrepForSlicer(cyl, 'coarse', 10);
  const tFine = tessellateBrepForSlicer(cyl, 'fine', 10);
  const tUltra = tessellateBrepForSlicer(cyl, 'ultra-smooth', 10);

  assert.ok(tCoarse.mesh.indices.length < tFine.mesh.indices.length);
  assert.ok(tFine.mesh.indices.length < tUltra.mesh.indices.length);
  assert.ok(tFine.estimatedChordErrorMm <= 0.01 + 1e-6, `Fine chord error ${tFine.estimatedChordErrorMm} must be <= 0.01 mm`);
  assert.ok(tUltra.estimatedChordErrorMm <= 0.002 + 1e-6, `Ultra-Smooth chord error ${tUltra.estimatedChordErrorMm} must be <= 0.002 mm`);
});

test('#3482 (2): verifyAndOrientManifoldMesh detects and auto-flips inward normals on inverted shells', () => {
  const inverted = makeBoxMesh(0, 0, 0, 20, 10, 5, true);
  const check = verifyAndOrientManifoldMesh(inverted.positions, inverted.indices);
  assert.equal(check.flippedInwardNormals, true);
  assert.equal(check.outwardNormalsVerified, true);
  assert.equal(check.watertightManifold, true);
  assert.equal(check.openEdges, 0);
  assert.equal(check.nonManifoldEdges, 0);
  assert.ok(Math.abs(check.signedVolumeMm3 - 1000) < 1e-3);
});

test('#3482 (3): exports multi-body .3mf with <model unit="millimeter">, outward manifold normals, and per-body names + RGB colors for AMS', async () => {
  const cyl = makeCylinder(8, 20);
  const baseBox = makeBoxMesh(-15, -15, 0, 30, 30, 6, true); // intentionally inverted to verify auto-fix

  let seq = 0;
  const res = await exportSlicer3mf(
    [
      { name: 'Housing Base', material: 'PLA Matte', color: '#E63946', amsSlot: 1, positions: baseBox.positions, indices: baseBox.indices },
      { name: 'Bearing Boss', material: 'PETG', color: '#2A9D8F', amsSlot: 2, brep: cyl, referenceRadiusMm: 8 },
    ],
    {
      title: 'AMS Dual-Color Enclosure',
      quality: 'fine',
      groupAsMultiMaterialComposite: true,
      strictManifold: true,
      uuid: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
      date: new Date('2026-12-13T00:00:00.000Z'),
    },
  );

  assert.ok(!('error' in res), `Expected valid multi-body 3MF export, got: ${'error' in res ? res.error : ''}`);
  assert.equal(res.contract, SLICER_3MF_CONTRACT);
  assert.equal(res.unit, 'millimeter');
  assert.equal(res.preset.name, 'fine');
  assert.equal(res.bodies.length, 2);
  assert.equal(res.allWatertightManifold, true);
  assert.equal(res.allOutwardNormalsVerified, true);
  assert.equal(res.bodies[0].flippedInwardNormals, true);
  assert.equal(res.bodies[0].color, '#E63946');
  assert.equal(res.bodies[1].color, '#2A9D8F');
  assert.equal(res.stats.openEdges, 0);
  assert.equal(res.stats.repeatedEdges, 0);

  const xml = readModelXmlFromZip(res.bytes);
  assert.ok(xml.includes('<model unit="millimeter"'), '3MF XML must declare millimeter units');
  assert.ok(xml.includes('name="Housing Base"'), 'Per-body name Housing Base must be preserved');
  assert.ok(xml.includes('name="Bearing Boss"'), 'Per-body name Bearing Boss must be preserved');
  assert.ok(xml.includes('displaycolor="#E63946"'), 'Per-body RGB color #E63946 must be preserved');
  assert.ok(xml.includes('displaycolor="#2A9D8F"'), 'Per-body RGB color #2A9D8F must be preserved');
  assert.ok(xml.includes('<components>'), 'Multi-body AMS export must group aligned bodies in <components>');

  // strictManifold refuses open (non-watertight) meshes with an explainable error.
  const openMesh = {
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
  const refused = await exportSlicer3mf(
    [{ name: 'Open Sheet', positions: openMesh.positions, indices: openMesh.indices }],
    { strictManifold: true },
  );
  assert.ok('error' in refused && refused.error.includes('not a watertight manifold'));
});
