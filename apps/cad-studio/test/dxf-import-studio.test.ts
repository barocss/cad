import test from 'node:test';
import assert from 'node:assert/strict';
import { writeDxf, type DxfDocument } from '@barocss/cad';
import { emptyDoc, withNode } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { isCadOpenableFile, isImportedFile } from '../src/files/importedFilePredicates';
import {
  buildDxfImportDoc,
  evaluateDxfImportPreview,
  parseDxfImportSource,
} from '../src/files/dxfImportModel';

function makeBracketPlateDxf(): Uint8Array {
  // 60 x 40 mm plate offset by (+100, +50) with two Ø8 mm holes on HOLES layer and an open guide line on GUIDE layer.
  const doc: DxfDocument = {
    units: 'mm',
    layers: [
      { name: 'OUTLINE', color: 7 },
      { name: 'HOLES', color: 3 },
      { name: 'GUIDE', color: 8 },
    ],
    entities: [
      {
        type: 'lwpolyline',
        layer: 'OUTLINE',
        closed: true,
        points: [
          [100, 50],
          [160, 50],
          [160, 90],
          [100, 90],
        ],
      },
      { type: 'circle', layer: 'HOLES', center: [115, 70], radius: 4 },
      { type: 'circle', layer: 'HOLES', center: [145, 70], radius: 4 },
      { type: 'line', layer: 'GUIDE', a: [95, 70], b: [165, 70] },
    ],
  };
  return writeDxf(doc, { version: 'AC1015' }).bytes;
}

test('isImportedFile and isCadOpenableFile recognize DXF and CAD formats while separating images', () => {
  assert.equal(isImportedFile('bracket.dxf'), true);
  assert.equal(isImportedFile('GASKET.DXF'), true);
  assert.equal(isCadOpenableFile('bracket.dxf'), true);
  assert.equal(isCadOpenableFile('part.bcad'), true);
  assert.equal(isCadOpenableFile('assembly.step'), true);
  assert.equal(isCadOpenableFile('photo.png'), false);
  assert.equal(isCadOpenableFile('reference.svg'), false);
});

test('DXF import discovers layers, filters profiles/holes, scales units, and builds SVG preview', () => {
  const bytes = makeBracketPlateDxf();
  const source = parseDxfImportSource(bytes, 'bracket-plate');

  assert.equal(source.versionLabel, '2000');
  assert.equal(source.detectedUnits, 'mm');
  assert.deepEqual(
    source.layers.map(l => l.name).sort(),
    ['GUIDE', 'HOLES', 'OUTLINE'],
  );

  // All layers selected: 1 outer contour, 2 holes, 1 open guide path, 70 x 40 mm total bounds (guide extends 5mm each side)
  const allPreview = evaluateDxfImportPreview(source, {
    unit: 'auto',
    selectedLayers: source.layers.map(l => l.name),
  });
  assert.equal(allPreview.profileCount, 1);
  assert.equal(allPreview.holeCount, 2);
  assert.equal(allPreview.openPathCount, 1);
  assert.equal(allPreview.outerSvgPaths.length, 1);
  assert.equal(allPreview.holeSvgPaths.length, 2);
  assert.equal(allPreview.openSvgPaths.length, 1);

  // Filter to OUTLINE + HOLES only: exact 60 x 40 mm plate with 2 holes and 0 open paths
  const platePreview = evaluateDxfImportPreview(source, {
    unit: 'auto',
    selectedLayers: ['OUTLINE', 'HOLES'],
  });
  assert.equal(platePreview.profileCount, 1);
  assert.equal(platePreview.holeCount, 2);
  assert.equal(platePreview.openPathCount, 0);
  assert.ok(Math.abs(platePreview.widthMM - 60) < 1e-4);
  assert.ok(Math.abs(platePreview.heightMM - 40) < 1e-4);

  // Filter to OUTLINE only: 0 holes
  const outlineOnly = evaluateDxfImportPreview(source, {
    unit: 'auto',
    selectedLayers: ['OUTLINE'],
  });
  assert.equal(outlineOnly.profileCount, 1);
  assert.equal(outlineOnly.holeCount, 0);

  // Unit override to inches scales 60 x 40 by 25.4
  const inchPreview = evaluateDxfImportPreview(source, {
    unit: 'in',
    selectedLayers: ['OUTLINE'],
  });
  assert.ok(Math.abs(inchPreview.widthMM - 60 * 25.4) < 1e-3);
  assert.ok(Math.abs(inchPreview.heightMM - 40 * 25.4) < 1e-3);

  // Open-path-only layer refuses buildDxfImportDoc with clear message
  const guideOnly = evaluateDxfImportPreview(source, {
    unit: 'auto',
    selectedLayers: ['GUIDE'],
  });
  assert.equal(guideOnly.profileCount, 0);
  assert.throws(
    () => buildDxfImportDoc(emptyDoc(), guideOnly, {
      plane: 'xy',
      outputMode: 'extrude',
      targetMode: 'new-part',
      extrudeHeightMM: 6,
      centerOnOrigin: true,
    }),
    /No closed sketch loops found/,
  );
});

test('DXF import builds a kernel-valid StudioDoc that evaluates to an exact-volume 3D B-Rep solid', () => {
  const bytes = makeBracketPlateDxf();
  const source = parseDxfImportSource(bytes, 'bracket-plate');
  const preview = evaluateDxfImportPreview(source, {
    unit: 'auto',
    selectedLayers: ['OUTLINE', 'HOLES'],
  });

  // 1) Sketch + Auto-Extrude (6 mm) centered on XY origin
  const built = buildDxfImportDoc(emptyDoc(), preview, {
    plane: 'xy',
    outputMode: 'extrude',
    targetMode: 'new-part',
    extrudeHeightMM: 6,
    centerOnOrigin: true,
  });
  assert.equal(built.sketchNodeIndex, 0);
  assert.equal(built.extrudeNodeIndex, 1);
  assert.equal(built.doc.nodes.length, 2);

  const evalRes = evaluateDoc(built.doc, 1);
  assert.equal(evalRes.ok, true, evalRes.ok ? '' : evalRes.error.detail);
  assert.equal(evalRes.bodies.length, 1);
  const body = evalRes.bodies[0];
  const expectedVolume = (60 * 40 - 2 * Math.PI * 4 * 4) * 6;
  assert.ok(
    Math.abs((body.volume ?? 0) - expectedVolume) < expectedVolume * 0.01,
    `expected volume ~${expectedVolume.toFixed(1)}, got ${body.volume}`,
  );
  // Verify origin centering: X in [-30, 30], Y in [-20, 20], Z in [0, 6]
  assert.ok(Math.abs(body.mesh.bounds.min[0] - -30) < 0.05);
  assert.ok(Math.abs(body.mesh.bounds.max[0] - 30) < 0.05);
  assert.ok(Math.abs(body.mesh.bounds.min[1] - -20) < 0.05);
  assert.ok(Math.abs(body.mesh.bounds.max[1] - 20) < 0.05);
  assert.ok(Math.abs(body.mesh.bounds.max[2] - 6) < 0.05);

  // 2) Sketch-only mode on XZ plane appended to an existing doc
  const existing = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] });
  const sketchOnly = buildDxfImportDoc(existing, preview, {
    plane: 'xz',
    outputMode: 'sketch',
    targetMode: 'add-to-doc',
    extrudeHeightMM: 6,
    centerOnOrigin: false,
  });
  assert.equal(sketchOnly.sketchNodeIndex, 1);
  assert.equal(sketchOnly.extrudeNodeIndex, null);
  assert.equal(sketchOnly.doc.nodes.length, 2);
  const addedSketch = sketchOnly.doc.nodes[1];
  assert.equal(addedSketch.kind, 'sketch');
  assert.ok('plane' in addedSketch && addedSketch.plane !== undefined);

  // 3) Extrude on XZ plane evaluates cleanly through B-Rep kernel
  const xzExtrude = buildDxfImportDoc(emptyDoc(), preview, {
    plane: 'xz',
    outputMode: 'extrude',
    targetMode: 'new-part',
    extrudeHeightMM: 6,
    centerOnOrigin: true,
  });
  const xzRes = evaluateDoc(xzExtrude.doc, 2);
  assert.equal(xzRes.ok, true, xzRes.ok ? '' : xzRes.error.detail);
  assert.equal(xzRes.bodies.length, 1);
  assert.ok(Math.abs((xzRes.bodies[0].volume ?? 0) - expectedVolume) < expectedVolume * 0.01);
});
