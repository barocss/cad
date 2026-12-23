import {
  createCadDocument,
  exportIGES,
  importIGES,
  validateCadDocumentResult,
  validateIGESImport,
} from '@barocss/cad';
import type {
  CadDocumentResult,
  Curve,
  IGESExportReport,
  IGESImportReport,
  IGESImportResult,
  Model,
  Surface,
} from '@barocss/cad';
import { check } from './viewer-math.js';
import { denseArray, ownRecord } from './viewer-parse.js';

const IGES_LIMIT = 1024 * 1024;
const ASCII_ID = /^[A-Za-z_][A-Za-z0-9_-]{0,47}$/;
const PREFIX_ID = /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;

/** Features explicitly outside the bounded Curve126/Surface128 IGES exchange contract. */
export const VIEWER_IGES_UNSUPPORTED = Object.freeze([
  'trimmed-faces',
  'topology',
  'solid-models',
  'lost-writer-labels',
] as const);

export type ViewerIgesUnsupportedFeature = typeof VIEWER_IGES_UNSUPPORTED[number];

export interface ViewerIgesPrepareOptions {
  sourceId?: string;
  modelName?: string;
  idPrefix?: string;
  sourceSHA256?: string;
}

export interface ViewerIgesEntityMapping {
  directoryPointer: number;
  parameterPointer: number;
  entity: 126 | 128;
  label: string;
  labelField: string;
  nativeId: string;
  bodyId: string;
  labelMayBeTruncated: boolean;
}

export interface ViewerIgesOrigin {
  format: 'iges-5.3-126-128';
  sourceSHA256: string | null;
  mappings: { directoryPointer: number; nativeId: string; bodyId: string }[];
}

export interface ViewerIgesExchangeReport {
  schema: 'barocss-viewer-iges-exchange-report';
  version: 0;
  format: 'IGES 5.3 ASCII';
  originFormat: 'iges-5.3-126-128';
  documentId: string;
  sourceSHA256: string | null;
  lengthUnit: 'mm';
  modelScale: 1;
  entityCount: number;
  curveCount: number;
  surfaceCount: number;
  mappings: ViewerIgesEntityMapping[];
  importReport: IGESImportReport;
  losses: IGESImportReport['losses'] & {
    duplicateDirectoryLabelCount: number;
    truncatedDirectoryLabelCount: number;
  };
  unsupported: readonly ['trimmed-faces', 'topology', 'solid-models', 'lost-writer-labels'];
}

export interface ViewerIgesDocumentResult {
  document: CadDocumentResult;
  imported: IGESImportResult;
  origin: ViewerIgesOrigin;
  report: ViewerIgesExchangeReport;
}

export interface ViewerIgesDocumentExportResult {
  iges: string;
  report: IGESExportReport;
  selectedBodyIds: string[];
  mappings: { bodyId: string; assetId: string; geometryId: string; directoryPointer: number; entity: 126 | 128 | 144 }[];
}

function parsePrepareOptions(input?: ViewerIgesPrepareOptions): {
  sourceId: string;
  modelName: string;
  idPrefix: string;
  sourceSHA256: string | null;
} {
  if (input === undefined) {
    return { sourceId: 'iges_document', modelName: 'iges_model', idPrefix: 'iges', sourceSHA256: null };
  }
  check(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype,
    'Viewer IGES options must be plain own data');
  const allowed = ['sourceId', 'modelName', 'idPrefix', 'sourceSHA256'];
  const keys = Reflect.ownKeys(input);
  check(keys.every(key => typeof key === 'string' && allowed.includes(key)),
    'Viewer IGES options have unsupported fields');
  const data = ownRecord(input, keys as string[], 'Viewer IGES options');
  const sourceId = Object.hasOwn(data, 'sourceId') ? data.sourceId : 'iges_document';
  const modelName = Object.hasOwn(data, 'modelName') ? data.modelName : 'iges_model';
  const idPrefix = Object.hasOwn(data, 'idPrefix') ? data.idPrefix : 'iges';
  const sourceSHA256 = Object.hasOwn(data, 'sourceSHA256') ? data.sourceSHA256 : null;
  check(typeof sourceId === 'string' && ASCII_ID.test(sourceId),
    'Viewer IGES sourceId must be a bounded ASCII identifier (1..48)');
  check(typeof modelName === 'string' && ASCII_ID.test(modelName),
    'Viewer IGES modelName must be a bounded ASCII identifier (1..48)');
  check(typeof idPrefix === 'string' && PREFIX_ID.test(idPrefix),
    'Viewer IGES idPrefix must be a bounded ASCII identifier (1..32)');
  check(sourceSHA256 === null || (typeof sourceSHA256 === 'string' && SHA256_HEX.test(sourceSHA256)),
    'Viewer IGES sourceSHA256 must be a 64-character lowercase hex digest');
  return { sourceId, modelName, idPrefix, sourceSHA256 };
}

/**
 * Import a bounded IGES 5.3 ASCII file (Curve 126 / Surface 128, mm, scale 1) into a validated
 * Source0-backed CAD document for @barocss/viewer, preserving the full native import and loss report.
 */
export function prepareViewerIgesDocument(
  igesText: string,
  options?: ViewerIgesPrepareOptions,
): ViewerIgesDocumentResult {
  check(typeof igesText === 'string' && igesText.length > 0, 'Viewer IGES input text is required');
  check(igesText.length <= IGES_LIMIT, 'Viewer IGES input exceeds 1 MiB limit');
  for (let i = 0; i < igesText.length; i++) {
    check(igesText.charCodeAt(i) <= 0x7f, 'Viewer IGES input must be ASCII');
  }
  const parsed = parsePrepareOptions(options);
  const imported = importIGES(igesText, {
    sourceId: parsed.sourceId,
    modelName: parsed.modelName,
    idPrefix: parsed.idPrefix,
    maximumEntities: 16,
    maximumRecords: 8192,
  });
  const validatedReport = validateIGESImport(imported);
  const mappings: ViewerIgesEntityMapping[] = imported.entities.map(entity => ({
    directoryPointer: entity.directoryPointer,
    parameterPointer: entity.parameterPointer,
    entity: entity.entity,
    label: entity.label,
    labelField: entity.labelField,
    nativeId: entity.nativeId,
    bodyId: `iges_body_d${entity.directoryPointer}`,
    // IGES directory labels are fixed to 8 characters; any full 8-char or empty label cannot recover longer writer IDs.
    labelMayBeTruncated: entity.label.length === 0 || entity.label.length >= 8,
  }));
  const document = createCadDocument({
    schema: 'barocss-cad-document',
    version: 1,
    profile: 'direct-geometry',
    documentId: parsed.sourceId,
    revision: 0,
    units: { length: 'mm', angle: 'rad' },
    nativeFrame: 'authored-xyz-no-axis-conversion',
    assets: [{
      id: 'iges_asset',
      revision: 0,
      role: 'authored-native-source',
      sourceVersion: 0,
      sourceFrame: 'authored-xyz-no-axis-conversion',
      source: imported.source,
    }],
    bodies: mappings.map(value => ({
      id: value.bodyId,
      name: `IGES D${value.directoryPointer}`,
      kind: 'direct-geometry-object',
      assetId: 'iges_asset',
      geometryId: value.nativeId,
    })),
    features: [],
    parameters: [],
    constraints: [],
    placements: [],
    derivedCaches: [],
  });
  const truncatedDirectoryLabelCount = mappings.filter(entry => entry.labelMayBeTruncated).length;
  const report: ViewerIgesExchangeReport = {
    schema: 'barocss-viewer-iges-exchange-report',
    version: 0,
    format: 'IGES 5.3 ASCII',
    originFormat: 'iges-5.3-126-128',
    documentId: document.document.documentId,
    sourceSHA256: parsed.sourceSHA256,
    lengthUnit: 'mm',
    modelScale: 1,
    entityCount: validatedReport.entityCount,
    curveCount: validatedReport.curveCount,
    surfaceCount: validatedReport.surfaceCount,
    mappings,
    importReport: validatedReport,
    losses: {
      ...validatedReport.losses,
      duplicateDirectoryLabelCount: validatedReport.duplicateDirectoryLabelCount,
      truncatedDirectoryLabelCount,
    },
    unsupported: [...VIEWER_IGES_UNSUPPORTED] as ['trimmed-faces', 'topology', 'solid-models', 'lost-writer-labels'],
  };
  const origin: ViewerIgesOrigin = {
    format: 'iges-5.3-126-128',
    sourceSHA256: parsed.sourceSHA256,
    mappings: mappings.map(({ directoryPointer, nativeId, bodyId }) => ({ directoryPointer, nativeId, bodyId })),
  };
  return structuredClone({ document, imported, origin, report });
}

/**
 * Export explicitly selected (or all) Curve126/Surface128 bodies of a validated CAD document to IGES 5.3 ASCII,
 * retaining the explicit loss scope and unsupported feature list for fresh reopen round-trips.
 */
export function exportViewerDocumentIges(
  documentResult: CadDocumentResult,
  bodyIds?: readonly string[],
): ViewerIgesDocumentExportResult {
  validateCadDocumentResult(documentResult);
  const owned = structuredClone(documentResult);
  let selectedIds: string[];
  if (bodyIds === undefined) {
    selectedIds = owned.document.bodies.map(body => body.id);
  } else {
    check(Array.isArray(bodyIds) && bodyIds.length >= 1 && bodyIds.length <= 16,
      'Viewer IGES export requires 1..16 body IDs');
    selectedIds = denseArray(bodyIds, bodyIds.length, 'Viewer IGES export bodyIds').map(value => {
      check(typeof value === 'string' && ASCII_ID.test(value),
        'Viewer IGES export bodyIds must be bounded ASCII identifiers');
      return value;
    });
    check(new Set(selectedIds).size === selectedIds.length, 'Viewer IGES export bodyIds must be unique');
  }
  const objects: (Curve | Surface)[] = [];
  const selectedMeta: { bodyId: string; assetId: string; geometryId: string; exportId: string }[] = [];
  const usedExportIds = new Set<string>();
  for (const bodyId of selectedIds) {
    const body = owned.document.bodies.find(entry => entry.id === bodyId);
    check(body !== undefined, `Unknown document body ID for IGES export: ${bodyId}`);
    const asset = owned.compiledAssets.find(entry => entry.assetId === body.assetId);
    const geometry = asset?.model.objects.find(entry => entry.id === body.geometryId);
    check(geometry !== undefined && (geometry.kind === 'curve' || geometry.kind === 'surface'),
      `Body ${bodyId} has no supported Curve or Surface geometry for IGES export`);
    const exportId = usedExportIds.has(geometry.id) ? body.id : geometry.id;
    check(!usedExportIds.has(exportId), `Duplicate IGES export object ID: ${exportId}`);
    usedExportIds.add(exportId);
    objects.push({ ...geometry, id: exportId });
    selectedMeta.push({ bodyId: body.id, assetId: body.assetId, geometryId: body.geometryId, exportId });
  }
  const model: Model = {
    name: owned.document.documentId,
    version: 0,
    lengthUnit: 'mm',
    objects,
  };
  const exported = exportIGES(model, selectedMeta.map(entry => entry.exportId));
  const mappings = exported.report.objects.map((entry, index) => ({
    bodyId: selectedMeta[index].bodyId,
    assetId: selectedMeta[index].assetId,
    geometryId: selectedMeta[index].geometryId,
    directoryPointer: entry.directoryPointer,
    entity: entry.entity,
  }));
  return structuredClone({
    iges: exported.iges,
    report: exported.report,
    selectedBodyIds: selectedIds,
    mappings,
  });
}
