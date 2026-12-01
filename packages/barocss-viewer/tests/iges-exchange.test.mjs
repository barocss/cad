import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../../', import.meta.url);
const built = await build({
  stdin: {
    contents: `
export {
  Viewer,
  VIEWER_IGES_UNSUPPORTED,
  prepareViewerIgesDocument,
  exportViewerDocumentIges,
} from './packages/barocss-viewer/src/index.ts';
export {
  createCadDocument,
  compileCadModel,
  elevateSourceCurveDegree,
  evaluateCurve,
  evaluateSurface,
  exportIGES,
  IGESImportError,
  importIGES,
  transformNativeGeometryAffine,
  validateIGESImport,
} from '@barocss/cad';
`,
    resolveDir: root.pathname,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  plugins: [{
    name: 'own-source',
    setup(builder) {
      builder.onResolve({ filter: /^@barocss\// }, async ({ path }) => {
        const parts = path.split('/');
        const directory = new URL('packages/barocss-' + parts[1] + '/', root);
        const manifest = JSON.parse(await readFile(new URL('package.json', directory), 'utf8'));
        const entry = manifest.exports[parts.length === 2 ? '.' : './' + parts.slice(2).join('/')];
        return { path: new URL(typeof entry === 'string' ? entry : entry.import, directory).pathname };
      });
    },
  }],
});

const temp = await mkdtemp(tmpdir() + '/viewer-iges-exchange-');
let api;
try {
  await writeFile(temp + '/iges-exchange.mjs', built.outputFiles[0].contents);
  api = await import(pathToFileURL(temp + '/iges-exchange.mjs').href);
} finally {
  await rm(temp, { recursive: true });
}

globalThis.HTMLCanvasElement = class {
  width = 800;
  height = 480;
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 480 }; }
};

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');

const qualifiedCurve = {
  kind: 'curve',
  id: 'guide_rail_alpha_long',
  degree: 2,
  knots: [0, 0, 0, 1, 1, 1],
  controlPoints: [[10, 0, 0], [10, 10, 0], [0, 10, 0]],
  weights: [1, Math.SQRT1_2, 1],
};
const qualifiedSurface = {
  kind: 'surface',
  id: 'guide_rail_beta_long',
  degreeU: 1,
  degreeV: 1,
  knotsU: [2, 2, 5, 5],
  knotsV: [7, 7, 11, 11],
  controlPoints: [[[0, 0, 2], [0, 12, 4]], [[14, 0, 3], [14, 12, 8]]],
  weights: [[1, 2], [3, 4]],
};
const authoredModel = {
  name: 'qualified_exchange_850',
  version: 0,
  lengthUnit: 'mm',
  objects: [qualifiedCurve, qualifiedSurface],
};

function makeViewer() {
  const presenter = {
    drawings: [],
    disposed: 0,
    show(drawing) { this.drawings.push(structuredClone(drawing)); },
    setLighting() {},
    setSize() {},
    dispose() { this.disposed++; },
  };
  const viewer = new api.Viewer(new HTMLCanvasElement(), { mmToSceneUnit: 0.15, background: [0, 0, 0] }, presenter);
  return { viewer, presenter };
}

function docLoadOptions(bodyIds) {
  return {
    native: {
      sourceVersion: 0,
      countU: 6,
      countV: 6,
      unitsPerMillimeter: 1,
      nativeCapacity: { version: 1, maximumObjects: 16 },
      curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 },
    },
    basis: 'authored-xyz-matches-rhyup',
    bodyIds,
  };
}

function editImportedSource(importedSource, importedModel, curveId, surfaceId) {
  const curve = importedModel.objects.find(o => o.kind === 'curve' && o.id === curveId);
  const surface = importedModel.objects.find(o => o.kind === 'surface' && o.id === surfaceId);
  assert.ok(curve && surface);

  // Genuine native edits directly on imported Source0: elevate Curve126 degree (2 -> 3) + affine move on Curve126 & Surface128.
  const elevated = api.elevateSourceCurveDegree({
    source: importedSource,
    sourceVersion: 0,
    curveId: curve.id,
    targetDegree: 3,
    maximumObservations: 128,
  });
  const movedCurve = api.transformNativeGeometryAffine(elevated.curve, [
    1, 0, 0, 4,
    0, 1, 0, -2,
    0, 0, 1, 3,
  ], { geometryId: `${curve.id}_edited`, maximumObservations: 16 }).geometry;
  const movedSurface = api.transformNativeGeometryAffine(surface, [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 6,
  ], { geometryId: `${surface.id}_edited`, maximumObservations: 16 }).geometry;
  const source = `@model iges_edited { version:0; length-unit:mm;\n`
    + `@curve #${curve.id} { type:nurbs; degree:${movedCurve.degree}; knots:${JSON.stringify(movedCurve.knots)}; control-points:${JSON.stringify(movedCurve.controlPoints)}; weights:${JSON.stringify(movedCurve.weights)}; }\n`
    + `@surface #${surface.id} { type:nurbs; degree-u:${movedSurface.degreeU}; degree-v:${movedSurface.degreeV}; knots-u:${JSON.stringify(movedSurface.knotsU)}; knots-v:${JSON.stringify(movedSurface.knotsV)}; control-points:${JSON.stringify(movedSurface.controlPoints)}; weights:${JSON.stringify(movedSurface.weights)}; }\n`
    + `}\n`;
  const compiled = api.compileCadModel(source, { sourceVersion: 0 });
  assert.equal(compiled.ok, true);
  return { source, movedCurve, movedSurface };
}

test('#850: Viewer IGES open preserves Curve126/Surface128 coefficients, Source0, loss report and review round-trip', () => {
  const exported = api.exportIGES(authoredModel, [qualifiedCurve.id, qualifiedSurface.id]);
  assert.equal(exported.report.geometryLoss, 'none');
  assert.equal(exported.report.geometryLossScope, 'selected-raw-curves-and-untrimmed-surfaces');
  assert.deepEqual(exported.report.unsupported, ['trimmed-faces', 'topology', 'solid-models']);

  const hash = sha256(exported.iges);
  const prepared = api.prepareViewerIgesDocument(exported.iges, {
    sourceId: 'iges_open_850',
    modelName: 'iges_open_model',
    idPrefix: 'iges',
    sourceSHA256: hash,
  });

  // Verify preserved import & loss report metadata and explicit unsupported list.
  assert.equal(prepared.report.schema, 'barocss-viewer-iges-exchange-report');
  assert.equal(prepared.report.format, 'IGES 5.3 ASCII');
  assert.equal(prepared.report.sourceSHA256, hash);
  assert.equal(prepared.report.entityCount, 2);
  assert.equal(prepared.report.curveCount, 1);
  assert.equal(prepared.report.surfaceCount, 1);
  assert.equal(prepared.report.losses.originalFullNativeIdsRecovered, false);
  assert.equal(prepared.report.losses.directoryLabelsMayBeTruncated, true);
  assert.equal(prepared.report.losses.originalFeaturesHistoryRecovered, false);
  assert.equal(prepared.report.losses.truncatedDirectoryLabelCount, 2);
  assert.equal(prepared.report.losses.duplicateDirectoryLabelCount, 1);
  assert.deepEqual(prepared.report.unsupported, [...api.VIEWER_IGES_UNSUPPORTED]);
  assert.deepEqual(prepared.report.unsupported, ['trimmed-faces', 'topology', 'solid-models', 'lost-writer-labels']);

  // Verify binary64 coefficient fidelity in the compiled Source0 asset.
  const importedObjects = prepared.document.compiledAssets[0].model.objects;
  assert.equal(importedObjects[0].kind, 'curve');
  assert.deepEqual(importedObjects[0].controlPoints, qualifiedCurve.controlPoints);
  assert.deepEqual(importedObjects[0].weights, qualifiedCurve.weights);
  assert.deepEqual(importedObjects[0].knots, qualifiedCurve.knots);
  assert.equal(importedObjects[1].kind, 'surface');
  assert.deepEqual(importedObjects[1].controlPoints, qualifiedSurface.controlPoints);
  assert.deepEqual(importedObjects[1].weights, qualifiedSurface.weights);
  assert.deepEqual(importedObjects[1].knotsU, qualifiedSurface.knotsU);
  assert.deepEqual(importedObjects[1].knotsV, qualifiedSurface.knotsV);

  // Open in @barocss/viewer, measure native points, project, and round-trip measured review.
  const { viewer } = makeViewer();
  viewer.loadDocument(prepared.document, docLoadOptions(['iges_body_d1', 'iges_body_d3']));
  const state = viewer.getState();
  assert.equal(state.status, 'ready');
  assert.equal(state.documentBodies.length, 2);
  assert.equal(state.curves.length, 1);
  assert.equal(state.surfaces.length, 1);

  const curveRef = state.curves[0];
  const surfaceRef = state.surfaces[0];
  const measured = viewer.measureNativePoints(
    { kind: 'curve', modelId: curveRef.modelId, curveId: curveRef.curveId, t: 0.5 },
    { kind: 'surface', modelId: surfaceRef.modelId, surfaceId: surfaceRef.surfaceId, u: 3.5, v: 9 },
  );
  const expectedCurvePoint = api.evaluateCurve(qualifiedCurve, 0.5);
  const expectedSurfacePoint = api.evaluateSurface(qualifiedSurface, 3.5, 9);
  assert.deepEqual(measured.first.pointMM, expectedCurvePoint);
  assert.deepEqual(measured.second.pointMM, expectedSurfacePoint);

  const projected = viewer.projectNativePoint({ kind: 'surface', modelId: surfaceRef.modelId, surfaceId: surfaceRef.surfaceId, u: 3.5, v: 9 });
  assert.ok(projected && Number.isFinite(projected.xCss) && Number.isFinite(projected.yCss));

  const review = viewer.captureReviewState();
  const measuredReview = {
    schema: 'barocss-viewer-measured-review',
    version: 1,
    review,
    measurement: {
      first: { kind: 'curve', modelId: curveRef.modelId, curveId: curveRef.curveId, t: 0.5 },
      second: { kind: 'surface', modelId: surfaceRef.modelId, surfaceId: surfaceRef.surfaceId, u: 3.5, v: 9 },
      distanceMM: measured.distanceMM,
      metric: 'straight-line',
      space: 'native-authored',
      certification: 'not-certified',
    },
  };
  viewer.orbit(0.3, 0.15);
  const restored = viewer.applyMeasuredReviewState(measuredReview);
  assert.equal(restored.distanceMM, measured.distanceMM);
  assert.deepEqual(viewer.captureReviewState(), review);
  viewer.dispose();
});

test('#850: native edit on imported Source0 -> IGES re-export -> fresh Viewer reopen round-trip preserves coefficients and loss report', () => {
  const initialIges = api.exportIGES(authoredModel, [qualifiedCurve.id, qualifiedSurface.id]).iges;
  const opened = api.prepareViewerIgesDocument(initialIges, {
    sourceId: 'iges_stage1',
    modelName: 'iges_stage1',
    idPrefix: 'iges',
    sourceSHA256: sha256(initialIges),
  });

  // Load initial IGES into Viewer #1 and capture its pre-edit review state.
  const firstSession = makeViewer();
  firstSession.viewer.loadDocument(opened.document, docLoadOptions(['iges_body_d1', 'iges_body_d3']));
  const preEditReview = firstSession.viewer.captureReviewState();
  firstSession.viewer.dispose();

  // Apply native edits directly to the imported Source0 geometry (degree elevation + affine move).
  const edited = editImportedSource(opened.imported.source, opened.imported.model, 'iges_d1', 'iges_d3');
  const editedDoc = api.createCadDocument({
    schema: 'barocss-cad-document',
    version: 1,
    profile: 'direct-geometry',
    documentId: 'iges_stage1',
    revision: 1,
    units: { length: 'mm', angle: 'rad' },
    nativeFrame: 'authored-xyz-no-axis-conversion',
    assets: [{
      id: 'iges_asset',
      revision: 1,
      role: 'authored-native-source',
      sourceVersion: 0,
      sourceFrame: 'authored-xyz-no-axis-conversion',
      source: edited.source,
    }],
    bodies: [
      { id: 'iges_body_d1', name: 'IGES D1 (edited)', kind: 'direct-geometry-object', assetId: 'iges_asset', geometryId: 'iges_d1' },
      { id: 'iges_body_d3', name: 'IGES D3 (edited)', kind: 'direct-geometry-object', assetId: 'iges_asset', geometryId: 'iges_d3' },
    ],
    features: [],
    parameters: [],
    constraints: [],
    placements: [],
    derivedCaches: [],
  });

  // Export edited document back to IGES and verify export loss report.
  const reexported = api.exportViewerDocumentIges(editedDoc, ['iges_body_d1', 'iges_body_d3']);
  assert.notEqual(reexported.iges, initialIges);
  assert.equal(reexported.report.geometryLossScope, 'selected-raw-curves-and-untrimmed-surfaces');
  assert.deepEqual(reexported.report.unsupported, ['trimmed-faces', 'topology', 'solid-models']);
  assert.deepEqual(reexported.selectedBodyIds, ['iges_body_d1', 'iges_body_d3']);

  // Fresh reopen in a completely new Viewer session.
  const reopenedHash = sha256(reexported.iges);
  const reopened = api.prepareViewerIgesDocument(reexported.iges, {
    sourceId: `iges_${reopenedHash.slice(0, 32)}`,
    modelName: 'iges_reopened',
    idPrefix: 'iges',
    sourceSHA256: reopenedHash,
  });
  assert.equal(reopened.report.sourceSHA256, reopenedHash);
  assert.notEqual(reopened.report.sourceSHA256, opened.report.sourceSHA256);
  assert.equal(reopened.report.importReport.preservation.parsedCoefficientBits, true);
  assert.equal(reopened.report.importReport.quality.trimmedTopology, false);
  assert.equal(reopened.report.importReport.quality.solid, false);
  assert.deepEqual(reopened.report.unsupported, ['trimmed-faces', 'topology', 'solid-models', 'lost-writer-labels']);

  const freshSession = makeViewer();
  freshSession.viewer.loadDocument(reopened.document, docLoadOptions(['iges_body_d1', 'iges_body_d3']));
  const freshState = freshSession.viewer.getState();
  const reopenedModel = freshState.document.compiledAssets[0].model;
  assert.equal(reopenedModel.objects[0].degree, 3);
  assert.deepEqual(reopenedModel.objects[0].controlPoints, edited.movedCurve.controlPoints);
  assert.deepEqual(reopenedModel.objects[1].controlPoints, edited.movedSurface.controlPoints);

  const freshMeasure = freshSession.viewer.measureNativePoints(
    { kind: 'curve', modelId: freshState.curves[0].modelId, curveId: freshState.curves[0].curveId, t: 0.5 },
    { kind: 'surface', modelId: freshState.surfaces[0].modelId, surfaceId: freshState.surfaces[0].surfaceId, u: 3.5, v: 9 },
  );
  const expectedCurve = api.evaluateCurve(edited.movedCurve, 0.5);
  const expectedSurface = api.evaluateSurface(edited.movedSurface, 3.5, 9);
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(freshMeasure.first.pointMM[i] - expectedCurve[i]) < 1e-12);
    assert.ok(Math.abs(freshMeasure.second.pointMM[i] - expectedSurface[i]) < 1e-12);
  }

  // Pre-edit review must be refused on the fresh reopened document without mutating accepted state.
  const beforeRefusal = freshSession.viewer.getState();
  assert.throws(() => freshSession.viewer.applyReviewState(preEditReview), /identity, revision/);
  assert.deepEqual(freshSession.viewer.getState(), beforeRefusal);
  freshSession.viewer.dispose();
});

test('#850: unsupported IGES entities, units, transforms, malformed options and bad exports are refused cleanly', () => {
  const validIges = api.exportIGES(authoredModel, [qualifiedCurve.id, qualifiedSurface.id]).iges;
  const prepared = api.prepareViewerIgesDocument(validIges);
  const { viewer, presenter } = makeViewer();
  viewer.loadDocument(prepared.document, docLoadOptions(['iges_body_d1', 'iges_body_d3']));
  const beforeState = viewer.getState();
  const beforeDrawings = presenter.drawings.length;

  // Non-ASCII and >1 MiB inputs refused before parser.
  assert.throws(() => api.prepareViewerIgesDocument('한글' + validIges), /ASCII/);
  assert.throws(() => api.prepareViewerIgesDocument('A'.repeat(1024 * 1024 + 1)), /1 MiB/);
  assert.throws(() => api.prepareViewerIgesDocument(''), /required/);

  // Getter/unsupported option fields refused without executing getters.
  let getterCalls = 0;
  const badOptions = Object.defineProperty({}, 'sourceId', {
    enumerable: true,
    get() { getterCalls++; return 'bad'; },
  });
  assert.throws(() => api.prepareViewerIgesDocument(validIges, badOptions), /must be data/);
  assert.equal(getterCalls, 0);
  assert.throws(() => api.prepareViewerIgesDocument(validIges, { extra: true }), /unsupported/);
  assert.throws(() => api.prepareViewerIgesDocument(validIges, { sourceSHA256: 'not-a-sha' }), /64-character/);

  // Entity 144 (trimmed surface) refused with IGESImportError UNSUPPORTED.
  const trimmedRows = validIges.split('\n');
  const dirIndex = trimmedRows.findIndex(row => row[72] === 'D');
  trimmedRows[dirIndex] = '     144' + trimmedRows[dirIndex].slice(8);
  trimmedRows[dirIndex + 1] = '     144' + trimmedRows[dirIndex + 1].slice(8);
  assert.throws(
    () => api.prepareViewerIgesDocument(trimmedRows.join('\n')),
    err => err instanceof api.IGESImportError && err.code === 'UNSUPPORTED',
  );

  // Non-zero directory transform pointer (field 7, cols 48..56) refused.
  const transformedRows = validIges.split('\n');
  transformedRows[dirIndex] = transformedRows[dirIndex].slice(0, 48) + '       1' + transformedRows[dirIndex].slice(56);
  assert.throws(
    () => api.prepareViewerIgesDocument(transformedRows.join('\n')),
    err => err instanceof api.IGESImportError && err.code === 'UNSUPPORTED',
  );

  // Non-mm units refused.
  assert.throws(
    () => api.prepareViewerIgesDocument(validIges.replace('2HMM', '2HIN')),
    err => err instanceof api.IGESImportError && err.code === 'UNSUPPORTED',
  );

  // exportViewerDocumentIges rejects empty, duplicate, and unknown body IDs.
  assert.throws(() => api.exportViewerDocumentIges(prepared.document, []), /1\.\.16/);
  assert.throws(() => api.exportViewerDocumentIges(prepared.document, ['iges_body_d1', 'iges_body_d1']), /unique/);
  assert.throws(() => api.exportViewerDocumentIges(prepared.document, ['missing_body']), /Unknown document body/);

  // Existing accepted Viewer state and presenter remain untouched.
  assert.deepEqual(viewer.getState(), beforeState);
  assert.equal(presenter.drawings.length, beforeDrawings);
  viewer.dispose();
});
