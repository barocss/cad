import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import {
  brepFromPrismatic,
  brepFromTriangles,
  buildInterpolatingCurve,
  buildRationalRuledSurface,
  buildTranslationalSweepSurface,
  buildXYArc,
  buildZAxisRevolvedSurface,
  checkBrep,
  compileCadModel,
  decimateMesh,
  evaluateCadPart,
  exportStep,
  exportStl,
  extractSurfaceBoundary,
  extrudeCurve,
  facetBrepFromTriangles,
  finishBrepEdges,
  generalShell,
  importStep,
  loadCadPart,
  mergeBreps,
  prismaticFromProfile,
  readObj,
  readStl,
  saveCadPart,
  splitFacetBrep,
  tessellateBrep,
  transformBrep,
} from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, projectModel, renderPng, renderSvg, type ProjectionItem } from '../src/index.js';

const CAMERA = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] } as const;

function decodePng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at);
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const width = view.getUint32(16), height = view.getUint32(20);
  const rows = inflateSync(Buffer.concat(chunks));
  const stride = width * 3 + 1;
  assert.equal(rows.length, stride * height);
  let dark = 0;
  for (let y = 0; y < height; y++) {
    assert.equal(rows[y * stride], 0);
    for (let x = 0; x < width; x++) {
      const i = y * stride + 1 + 3 * x;
      if (rows[i] < 128 && rows[i + 1] < 128 && rows[i + 2] < 128) dark++;
    }
  }
  return { width, height, dark };
}

async function assertRenders(items: readonly ProjectionItem[], expectArcs = false) {
  for (const key of ['document', 'window', 'OffscreenCanvas']) assert.equal(key in globalThis, false);
  const single = projectGeometry(items, { camera: CAMERA, segmentsPerQuarter: 12 });
  assert.equal(single.complete, true);
  assert.ok(single.coverage.every(c => c.status === 'projected'));
  const svg = renderSvg(single, { width: 900, height: 700, padding: 40, hiddenLines: false });
  const png = decodePng(await renderPng(single, { width: 900, height: 700, padding: 40, hiddenLines: false }));
  assert.deepEqual([png.width, png.height], [900, 700]);
  assert.ok(png.dark > 0);
  assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
  if (expectArcs) assert.match(svg, / A 1 1 /);

  const four = projectGeometryFourViews(items, { segmentsPerQuarter: 12 });
  assert.equal(four.complete, true);
  assert.deepEqual(four.views.map(v => v.id), ['front', 'top', 'right', 'iso']);
  const pngFour = decodePng(await renderPng(four, { width: 1000, height: 1000, padding: 40, hiddenLines: false }));
  assert.deepEqual([pngFour.width, pngFour.height], [1000, 1000]);
  assert.ok(pngFour.dark > 0);
}

test('direct curve and surface builders + compileCadModel -> projectModel project cleanly', async () => {
  const arc = buildXYArc({ kind: 'circle', id: 'ring', center: [0, 0], radius: 20 });
  const interp = buildInterpolatingCurve(
    [
      { parameter: 0, pointMM: [0, 0, 0] },
      { parameter: 1, pointMM: [15, 10, 5] },
      { parameter: 2, pointMM: [30, 0, 15] },
      { parameter: 3, pointMM: [45, -10, 20] },
    ],
    { curveId: 'spline', degree: 3, maximumBasisEvaluations: 256, maximumEliminationSteps: 120 },
  );
  const extruded = extrudeCurve(arc.curve, { id: 'cyl-surf', vector: [0, 0, 25] });
  const boundary = extractSurfaceBoundary(extruded, { id: 'top-rim', boundary: 'v-max' });
  const meridian = buildInterpolatingCurve(
    [
      { parameter: 0, pointMM: [10, 0, 0] },
      { parameter: 1, pointMM: [16, 0, 12] },
      { parameter: 2, pointMM: [12, 0, 24] },
    ],
    { curveId: 'meridian', degree: 2, maximumBasisEvaluations: 256, maximumEliminationSteps: 120 },
  );
  const revolved = buildZAxisRevolvedSurface(meridian.curve, { surfaceId: 'vase-rev' });
  const upperArc = buildXYArc({ kind: 'quarter-arc', id: 'q0', center: [0, 0], radius: 15, quadrant: 0 });
  const shiftedArc = {
    ...upperArc.curve,
    id: 'q1',
    controlPoints: upperArc.curve.controlPoints.map(([x, y, z]) => [x, y, z + 18] as [number, number, number]),
  };
  const ruled = buildRationalRuledSurface(upperArc.curve, shiftedArc, { surfaceId: 'ruled-q' });
  const rail = buildInterpolatingCurve(
    [
      { parameter: 0, pointMM: [0, 0, 0] },
      { parameter: 1, pointMM: [0, 12, 8] },
      { parameter: 2, pointMM: [0, 24, 12] },
    ],
    { curveId: 'rail', degree: 2, maximumBasisEvaluations: 256, maximumEliminationSteps: 120 },
  );
  const swept = buildTranslationalSweepSurface(upperArc.curve, rail.curve, { surfaceId: 'swept-s', maximumObservations: 100 });

  await assertRenders([
    { id: 'arc', kind: 'curve', curve: arc.curve },
    { id: 'interp', kind: 'curve', curve: interp.curve },
    { id: 'boundary', kind: 'curve', curve: boundary },
    { id: 'extruded', kind: 'surface', surface: extruded },
    { id: 'revolved', kind: 'surface', surface: revolved.surface },
    { id: 'ruled', kind: 'surface', surface: ruled.surface },
    { id: 'swept', kind: 'surface', surface: swept.surface },
  ], true);

  const compiled = compileCadModel(arc.source, { sourceVersion: 0 });
  assert.equal(compiled.ok, true);
  if (compiled.ok) {
    const modelDoc = projectModel(compiled.model, { camera: CAMERA, segmentsPerQuarter: 12 });
    assert.equal(modelDoc.complete, true);
    const png = decodePng(await renderPng(modelDoc, { width: 320, height: 240, padding: 16 }));
    assert.ok(png.dark > 0);
  }
});

test('direct B-rep, facet split, STEP/STL/OBJ exchange, decimateMesh and save/load project cleanly', async () => {
  const solid = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0], end: [40, 0] },
      { kind: 'line', start: [40, 0], end: [40, 30] },
      { kind: 'line', start: [40, 30], end: [0, 30] },
      { kind: 'line', start: [0, 30], end: [0, 0] },
    ],
    height: 20,
    tag: 'box',
  });
  const solid2 = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0], end: [40, 0] },
      { kind: 'line', start: [40, 0], end: [40, 30] },
      { kind: 'line', start: [40, 30], end: [0, 30] },
      { kind: 'line', start: [0, 30], end: [0, 0] },
    ],
    height: 20,
    tag: 'box2',
  });
  const baseBrep = brepFromPrismatic(solid, { id: 'box' });
  const baseBrep2 = brepFromPrismatic(solid2, { id: 'box2' });
  const filleted = finishBrepEdges(baseBrep2, ['box2.side0|box2.top'], 3, 'fillet', 'fil');
  const shelled = generalShell(baseBrep, 2, new Set(['box.top']), 'sh');
  const shifted = transformBrep(filleted, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [55, 0, 0] });
  const merged = mergeBreps([shelled, shifted], { kind: 'direct', id: 'merged' });
  const mergedReport = checkBrep(merged, { strict: true });
  assert.equal(mergedReport.valid, true, mergedReport.issues.join('; '));

  // STEP round-trip
  const stepText = exportStep(baseBrep);
  const importedStep = importStep(stepText);
  assert.equal(checkBrep(importedStep, { strict: true }).valid, true);

  // Mesh / STL / OBJ / Facet split / Decimate
  const mesh = tessellateBrep(baseBrep, { segmentsPerQuarter: 8 });
  const facet = facetBrepFromTriangles(mesh.positions, mesh.indices, { id: 'fb' });
  const split = splitFacetBrep(facet, { normal: [0, 0, 1], offset: 10, at: 'cut' });
  assert.ok(split.below && split.above);
  const meshBrep = brepFromTriangles(mesh.positions, mesh.indices, { id: 'mb' });
  const decimated = decimateMesh(mesh.positions, mesh.indices, { targetTriangles: Math.max(4, Math.floor(mesh.indices.length / 6)) });

  const snap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
    ],
  });
  const reloaded = loadCadPart(saveCadPart(snap));
  const stlBytes = exportStl(snap.outputs[0]);
  const stlTriangles = readStl(stlBytes instanceof Uint8Array ? stlBytes : new TextEncoder().encode(stlBytes));
  const objParsed = readObj([
    'v 0 0 0', 'v 10 0 0', 'v 10 10 0', 'v 0 10 0',
    'v 0 0 10', 'v 10 0 10', 'v 10 10 10', 'v 0 10 10',
    'f 1 3 2', 'f 1 4 3', 'f 5 6 7', 'f 5 7 8',
    'f 1 2 6', 'f 1 6 5', 'f 2 3 7', 'f 2 7 6',
    'f 3 4 8', 'f 3 8 7', 'f 4 1 5', 'f 4 5 8',
  ].join('\n'));

  await assertRenders([
    { id: 'merged', kind: 'brep', brep: merged },
    { id: 'step', kind: 'brep', brep: importedStep },
    { id: 'split-below', kind: 'brep', brep: split.below },
    { id: 'split-above', kind: 'brep', brep: split.above },
    { id: 'mesh-brep', kind: 'brep', brep: meshBrep },
    { id: 'reloaded', kind: 'brep', brep: reloaded.outputs[0].brep },
    { id: 'decimated', kind: 'mesh', positions: decimated.positions, indices: decimated.indices },
    { id: 'stl-mesh', kind: 'mesh', positions: stlTriangles, indices: null },
    { id: 'obj-mesh', kind: 'mesh', positions: objParsed.positions, indices: objParsed.indices },
  ], true);
});
