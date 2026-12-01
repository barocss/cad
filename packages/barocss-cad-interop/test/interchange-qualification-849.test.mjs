import test from 'node:test';
import assert from 'node:assert/strict';
import { createCadDocument, importIGES, validateIGESImport } from '@barocss/cad';
import {
  INTERCHANGE_UNIT_SCALE,
  compareInterchangeReports,
  exportCadDocumentInterchange,
} from '../dist/interchange-report.js';

const SOURCE_TEXT = `@model interchange_849 { version:0; length-unit:mm;
  @surface #guide_profile_alpha { type:nurbs; degree-u:1; degree-v:1; knots-u:[0,0,1,1]; knots-v:[0,0,1,1]; control-points:[[[0,0,0],[0,40,0]],[[50.8,0,0],[50.8,40,12]]]; weights:[[1,1],[1,1]]; }
  @curve #guide_profile_beta { type:nurbs; degree:2; knots:[0,0,0,1,1,1]; control-points:[[0,0,0],[25.4,20,0],[50.8,0,0]]; weights:[1,0.7071067811865476,1]; }
  @surface #flange_surface_primary { type:nurbs; degree-u:1; degree-v:1; knots-u:[2,2,5,5]; knots-v:[7,7,11,11]; control-points:[[[0,0,15],[0,25.4,15]],[[25.4,0,15],[25.4,25.4,20]]]; weights:[[1,2],[3,4]]; }
}`;

function createQualifiedDocument() {
  return createCadDocument({
    schema: 'barocss-cad-document',
    version: 1,
    profile: 'direct-geometry',
    documentId: 'interchange_doc_849',
    revision: 7,
    units: { length: 'mm', angle: 'rad' },
    nativeFrame: 'authored-xyz-no-axis-conversion',
    assets: [{
      id: 'asset_primary',
      revision: 3,
      role: 'authored-native-source',
      sourceVersion: 0,
      sourceFrame: 'authored-xyz-no-axis-conversion',
      source: SOURCE_TEXT,
    }],
    bodies: [
      { id: 'body_alpha_panel', name: 'Alpha Panel', kind: 'direct-geometry-object', assetId: 'asset_primary', geometryId: 'guide_profile_alpha' },
      { id: 'body_beta_curve', name: 'Beta Guide Curve', kind: 'direct-geometry-object', assetId: 'asset_primary', geometryId: 'guide_profile_beta' },
      { id: 'body_flange_top', name: 'Flange Primary', kind: 'direct-geometry-object', assetId: 'asset_primary', geometryId: 'flange_surface_primary' },
    ],
    features: [],
    parameters: [],
    constraints: [],
    placements: [],
    derivedCaches: [],
  });
}

function parseGlbJson(glb) {
  const view = new DataView(glb);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  const jsonLength = view.getUint32(12, true);
  assert.equal(view.getUint32(16, true), 0x4e4f534a);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength)));
}

function parseBinaryStlBounds(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = new TextDecoder('ascii').decode(bytes.subarray(0, 80)).replace(/\0+$/, '');
  const triangleCount = view.getUint32(80, true);
  assert.equal(bytes.byteLength, 84 + 50 * triangleCount);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < triangleCount; t++) {
    const base = 84 + t * 50;
    for (let v = 0; v < 3; v++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = view.getFloat32(base + 12 + v * 12 + axis * 4, true);
        assert.ok(Number.isFinite(value));
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
  }
  return { header, triangleCount, min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

test('XCHG-01 / XCHG-08: same native CadDocument exports to IGES, GLB and STL with independent target selection, unit propagation and unified loss reports', () => {
  const doc = createQualifiedDocument();
  const snapshot = JSON.stringify(doc);

  // 1. IGES full document export retains bounded IGES receipt, mm units, and flags 8-char directory label collision.
  const igesAll = exportCadDocumentInterchange(doc, { format: 'iges' });
  assert.equal(igesAll.format, 'iges');
  assert.equal(igesAll.report.targetScope, 'document');
  assert.equal(igesAll.report.sourceLengthUnit, 'mm');
  assert.equal(igesAll.report.outputLengthUnit, 'mm');
  assert.equal(igesAll.report.unitScaleFactor, 1);
  assert.equal(igesAll.report.unitEmbedded, true);
  assert.equal(igesAll.report.fidelity, 'exact-nurbs-geometry');
  assert.equal(igesAll.igesReport.geometryLossScope, 'selected-raw-curves-and-untrimmed-surfaces');
  assert.deepEqual(igesAll.igesReport.unsupported, ['trimmed-faces', 'topology', 'solid-models']);
  assert.equal(igesAll.igesReport.timestampPolicy, 'fixed-20000101.000000');
  assert.deepEqual(igesAll.report.receipt, igesAll.igesReport);
  assert.equal(igesAll.report.sourceIdentity.selectedIds.length, 3);
  assert.equal(igesAll.report.sourceIdentity.omittedIds.length, 0);
  // guide_profile_alpha and guide_profile_beta both truncate to "guide_pr".
  assert.ok(igesAll.report.warnings.some(w => w.includes('truncated')));
  assert.ok(igesAll.report.warnings.some(w => w.includes('guide_pr')));
  assert.ok(igesAll.text.includes('1.0,2,2HMM,'));

  // Independent IGES readback confirms exact entity count and preserved coefficients.
  const importedIges = importIGES(igesAll.text, {
    sourceId: 'check_849',
    modelName: 'check_849',
    idPrefix: 'rt',
    maximumEntities: 16,
    maximumRecords: 8192,
  });
  const validatedIges = validateIGESImport(importedIges);
  assert.equal(validatedIges.entityCount, 3);
  assert.equal(validatedIges.curveCount, 1);
  assert.equal(validatedIges.surfaceCount, 2);
  assert.equal(validatedIges.duplicateDirectoryLabelCount, 1);

  // 2. GLB single-body target selection exports ONLY body_alpha_panel in metres (0.001 m/mm) with full source IDs.
  const glbSingle = exportCadDocumentInterchange(doc, {
    format: 'glb',
    bodyIds: ['body_alpha_panel'],
    outputUnit: 'm',
  });
  assert.equal(glbSingle.format, 'glb');
  assert.equal(glbSingle.report.targetScope, 'body');
  assert.equal(glbSingle.report.outputLengthUnit, 'm');
  assert.equal(glbSingle.report.unitScaleFactor, 0.001);
  assert.equal(glbSingle.report.unitEmbedded, true);
  assert.equal(glbSingle.report.fidelity, 'approximated-mesh');
  assert.deepEqual(glbSingle.report.sourceIdentity.selectedIds, ['body_alpha_panel']);
  assert.deepEqual(glbSingle.report.sourceIdentity.omittedIds, ['body_beta_curve', 'body_flange_top']);
  assert.deepEqual(glbSingle.report.receipt, glbSingle.glbReport);

  const glbJson = parseGlbJson(glbSingle.glb);
  assert.equal(glbJson.nodes.length, 1);
  assert.equal(glbJson.nodes[0].name, 'barocad_body_alpha_panel');
  assert.equal(glbJson.nodes[0].extras.barocss.sourceGeometryId, 'guide_profile_alpha');
  assert.equal(glbJson.asset.extras.barocss.displayLengthUnit, 'm');
  const posAccessor = glbJson.accessors[glbJson.meshes[0].primitives[0].attributes.POSITION];
  assert.ok(Math.abs(posAccessor.max[0] - 0.0508) < 1e-6);
  assert.ok(Math.abs(posAccessor.max[1] - 0.04) < 1e-6);
  assert.ok(Math.abs(posAccessor.max[2] - 0.012) < 1e-6);

  // 3. STL exports across mm, m, and in with explicit curve omission & unitless warning.
  const stlMM = exportCadDocumentInterchange(doc, { format: 'stl', outputUnit: 'mm' });
  const stlM = exportCadDocumentInterchange(doc, { format: 'stl', outputUnit: 'm' });
  const stlIn = exportCadDocumentInterchange(doc, {
    format: 'stl',
    bodyIds: ['body_alpha_panel'],
    outputUnit: 'in',
  });

  assert.equal(stlMM.report.unitEmbedded, false);
  assert.equal(stlMM.report.outputLengthUnit, 'mm');
  assert.deepEqual(stlMM.report.sourceIdentity.selectedIds, ['body_alpha_panel', 'body_flange_top']);
  assert.deepEqual(stlMM.report.sourceIdentity.omittedIds, ['body_beta_curve']);
  assert.ok(stlMM.report.losses.some(l => l.includes('curve-bodies-omitted-by-stl:body_beta_curve')));
  assert.ok(stlMM.report.warnings.some(w => w.includes('no unit metadata')));

  const boundsMM = parseBinaryStlBounds(stlMM.bytes);
  const boundsM = parseBinaryStlBounds(stlM.bytes);
  const boundsIn = parseBinaryStlBounds(stlIn.bytes);
  assert.match(boundsMM.header, /\(mm\)$/);
  assert.match(boundsM.header, /\(m\)$/);
  assert.match(boundsIn.header, /\(in\)$/);
  assert.ok(Math.abs(boundsMM.size[0] - 50.8) < 1e-4);
  assert.ok(Math.abs(boundsM.size[0] - 0.0508) < 1e-6);
  // body_alpha_panel X extent is 50.8 mm == 2.000 inches exactly.
  assert.ok(Math.abs(boundsIn.size[0] - 2.0) < 1e-5);
  assert.ok(Math.abs(boundsIn.size[1] - 40 * INTERCHANGE_UNIT_SCALE.in) < 1e-5);
  assert.ok(Math.abs(boundsIn.size[2] - 12 * INTERCHANGE_UNIT_SCALE.in) < 1e-5);

  // 4. Cross-format comparison matrix compares all formats from the same native document.
  const comparison = compareInterchangeReports([igesAll.report, glbSingle.report, stlMM.report, stlIn.report]);
  assert.equal(comparison.schema, 'barocss-interchange-comparison');
  assert.equal(comparison.documentId, 'interchange_doc_849');
  assert.equal(comparison.sourceRevision, 'interchange_doc_849@r7');
  assert.deepEqual(comparison.formats, ['iges', 'glb', 'stl', 'stl']);
  assert.equal(comparison.rows[0].unitEmbedded, true);
  assert.equal(comparison.rows[1].unitEmbedded, true);
  assert.equal(comparison.rows[2].unitEmbedded, false);
  assert.equal(comparison.rows[0].truncatedOrMappedIdCount, 3);
  assert.equal(comparison.rows[1].truncatedOrMappedIdCount, 0);

  // Authoritative source document was never mutated.
  assert.equal(JSON.stringify(doc), snapshot);
});

test('XCHG-09: unsupported formats, unsupported units, curve-only STL, unknown bodyIds and corrupt documents are refused without mutating the accepted document', () => {
  const accepted = createQualifiedDocument();
  const snapshot = JSON.stringify(accepted);

  // Unsupported format
  assert.throws(
    () => exportCadDocumentInterchange(accepted, { format: 'obj' }),
    /Unsupported CadDocument interchange export format/,
  );

  // Unsupported unit for IGES (only mm) and GLB (only m)
  assert.throws(
    () => exportCadDocumentInterchange(accepted, { format: 'iges', outputUnit: 'in' }),
    /IGES 5\.3 export writes millimetres/,
  );
  assert.throws(
    () => exportCadDocumentInterchange(accepted, { format: 'glb', outputUnit: 'mm' }),
    /glTF 2\.0 \/ GLB display export mandates metres/,
  );
  assert.throws(
    () => exportCadDocumentInterchange(accepted, { format: 'stl', outputUnit: 'yd' }),
    /Unsupported interchange length unit/,
  );

  // Curve-only STL target refused cleanly
  assert.throws(
    () => exportCadDocumentInterchange(accepted, { format: 'stl', bodyIds: ['body_beta_curve'] }),
    /curves only/,
  );

  // Unknown or duplicate bodyIds refused
  assert.throws(
    () => exportCadDocumentInterchange(accepted, { format: 'iges', bodyIds: ['missing_body'] }),
    /does not exist/,
  );
  assert.throws(
    () => exportCadDocumentInterchange(accepted, { format: 'iges', bodyIds: ['body_alpha_panel', 'body_alpha_panel'] }),
    /Duplicate selected bodyId/,
  );

  // Tampered / corrupt CadDocumentResult refused
  const tampered = structuredClone(accepted);
  tampered.document.units.length = 'in';
  assert.throws(() => exportCadDocumentInterchange(tampered, { format: 'iges' }));

  // Cross-document comparison refused
  const otherDoc = createCadDocument({
    ...structuredClone(accepted.document),
    documentId: 'different_doc',
  });
  const r1 = exportCadDocumentInterchange(accepted, { format: 'iges' }).report;
  const r2 = exportCadDocumentInterchange(otherDoc, { format: 'iges' }).report;
  assert.throws(() => compareInterchangeReports([r1, r2]), /different documents/);

  // Accepted document remains completely unchanged after every refusal.
  assert.equal(JSON.stringify(accepted), snapshot);
});
