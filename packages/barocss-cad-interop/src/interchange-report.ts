import {
  encodeBinaryStl,
  encodeNamedFaceAsciiStl,
  exportIGES,
  validateCadDocumentResult,
} from '@barocss/cad';
import type {
  CadDocumentResult,
  Curve,
  IGESExportReport,
  Model,
  Surface,
} from '@barocss/cad';
import { prepareBaroCadDocumentPrimitiveNativeRefsV2 } from './document.js';
import type { BaroCadDocumentPrimitiveOptionsV2 } from './document.js';
import { exportBaroCadDocumentDisplayGlb } from './document-glb.js';
import type { BaroCadDocumentDisplayGlbReportV1 } from './document-glb.js';
import type { BaroCadParseOptions } from './native.js';

export type InterchangeFormat = 'step' | 'iges' | 'stl' | '3mf' | 'glb' | 'dxf';

export type InterchangeTargetScope =
  | 'body'
  | 'visible-roots'
  | 'all-roots'
  | 'assembly'
  | 'document'
  | 'direct-objects'
  | 'sketch-2d';

export type InterchangeLengthUnit = 'mm' | 'm' | 'in';

export type InterchangeFidelity =
  | 'exact-brep'
  | 'exact-nurbs-geometry'
  | 'approximated-mesh'
  | 'projected-2d';

export const INTERCHANGE_UNIT_SCALE: Readonly<Record<InterchangeLengthUnit, number>> = Object.freeze({
  mm: 1,
  m: 0.001,
  in: 1 / 25.4,
});

export interface InterchangeIdentityMapping {
  readonly sourceId: string;
  readonly exportedId: string;
  readonly preserved: boolean;
  readonly reason?: string;
}

export interface InterchangeSourceIdentity {
  readonly documentId?: string;
  readonly sourceRevision?: string;
  readonly selectedIds: readonly string[];
  readonly omittedIds: readonly string[];
  readonly mappings: readonly InterchangeIdentityMapping[];
}

export interface InterchangeExportReport {
  readonly schema: 'barocss-interchange-export-report';
  readonly version: 1;
  readonly format: InterchangeFormat;
  readonly targetScope: InterchangeTargetScope;
  readonly sourceLengthUnit: 'mm';
  readonly outputLengthUnit: InterchangeLengthUnit;
  readonly unitScaleFactor: number;
  readonly unitEmbedded: boolean;
  readonly fidelity: InterchangeFidelity;
  readonly sourceIdentity: InterchangeSourceIdentity;
  readonly preserved: readonly string[];
  readonly approximated: readonly string[];
  readonly losses: readonly string[];
  readonly warnings: readonly string[];
  readonly unsupported: readonly string[];
  readonly outputBytes: number;
  readonly receipt?: Record<string, unknown>;
}

export type CadDocumentInterchangeFormat = 'iges' | 'glb' | 'stl';

export interface CadDocumentInterchangeOptions {
  readonly format: CadDocumentInterchangeFormat;
  readonly bodyIds?: readonly string[];
  readonly outputUnit?: InterchangeLengthUnit;
  readonly native?: BaroCadParseOptions;
  readonly basis?: 'authored-xyz-matches-rhyup';
  /** Optional STL variant (`'binary'` default, or `'ascii-named-faces'` with one `solid <name>` block per surface entry). */
  readonly stlVariant?: 'binary' | 'ascii-named-faces';
}

export type CadDocumentInterchangeResult =
  | {
      readonly format: 'iges';
      readonly text: string;
      readonly bytes: Uint8Array;
      readonly igesReport: IGESExportReport;
      readonly report: InterchangeExportReport;
    }
  | {
      readonly format: 'glb';
      readonly glb: ArrayBuffer;
      readonly bytes: Uint8Array;
      readonly glbReport: BaroCadDocumentDisplayGlbReportV1;
      readonly report: InterchangeExportReport;
    }
  | {
      readonly format: 'stl';
      readonly bytes: Uint8Array;
      readonly report: InterchangeExportReport;
    };

export interface InterchangeComparisonRow {
  readonly format: InterchangeFormat;
  readonly targetScope: InterchangeTargetScope;
  readonly outputLengthUnit: InterchangeLengthUnit;
  readonly unitScaleFactor: number;
  readonly unitEmbedded: boolean;
  readonly fidelity: InterchangeFidelity;
  readonly selectedCount: number;
  readonly omittedCount: number;
  readonly truncatedOrMappedIdCount: number;
  readonly lossCount: number;
  readonly warningCount: number;
  readonly unsupportedCount: number;
  readonly outputBytes: number;
}

export interface InterchangeComparisonMatrix {
  readonly schema: 'barocss-interchange-comparison';
  readonly version: 1;
  readonly documentId?: string;
  readonly sourceRevision?: string;
  readonly formats: readonly InterchangeFormat[];
  readonly rows: readonly InterchangeComparisonRow[];
}

const DEFAULT_NATIVE_OPTIONS: BaroCadParseOptions = Object.freeze({
  sourceVersion: 0,
  countU: 8,
  countV: 8,
  unitsPerMillimeter: 0.001,
  curveDisplay: Object.freeze({ chordToleranceMM: 0.1, maxSegments: 128, maxDepth: 16 }),
});

function validateOutputUnit(unit: unknown): InterchangeLengthUnit {
  if (unit === 'mm' || unit === 'm' || unit === 'in') return unit;
  throw new RangeError(`Unsupported interchange length unit "${String(unit)}"; supported units are mm, m, in`);
}

function validateRequestedBodyIds(
  document: CadDocumentResult['document'],
  bodyIds: readonly string[] | undefined,
): { selectedIds: string[]; omittedIds: string[] } {
  const allIds = document.bodies.map(body => body.id);
  if (bodyIds === undefined) {
    return { selectedIds: allIds, omittedIds: [] };
  }
  if (!Array.isArray(bodyIds) || bodyIds.length === 0) {
    throw new RangeError('Interchange export requires at least one bodyId when bodyIds is specified');
  }
  const seen = new Set<string>();
  const known = new Set(allIds);
  const selectedIds: string[] = [];
  for (const id of bodyIds) {
    if (typeof id !== 'string' || !known.has(id)) {
      throw new RangeError(`Selected bodyId "${String(id)}" does not exist in document "${document.documentId}"`);
    }
    if (seen.has(id)) {
      throw new RangeError(`Duplicate selected bodyId "${id}"`);
    }
    seen.add(id);
    selectedIds.push(id);
  }
  const omittedIds = allIds.filter(id => !seen.has(id));
  return { selectedIds, omittedIds };
}

function targetScopeOf(selectedCount: number, totalCount: number): InterchangeTargetScope {
  if (selectedCount === 1 && totalCount > 1) return 'body';
  if (selectedCount === totalCount) return 'document';
  return 'direct-objects';
}

/**
 * Execute an existing format-specific writer against an authoritative `CadDocumentResult`
 * with independent export-target selection, explicit unit handling, source-ID provenance,
 * and normalized capability/loss reporting without mutating the source document.
 */
export function exportCadDocumentInterchange(
  result: CadDocumentResult,
  options: CadDocumentInterchangeOptions,
): CadDocumentInterchangeResult {
  if (!options || typeof options !== 'object') {
    throw new TypeError('Interchange export options object is required');
  }
  validateCadDocumentResult(result);
  const owned = structuredClone(result);
  const { document, compiledAssets } = owned;
  const { selectedIds, omittedIds } = validateRequestedBodyIds(document, options.bodyIds);
  const targetScope = targetScopeOf(selectedIds.length, document.bodies.length);
  const sourceRevision = `${document.documentId}@r${document.revision}`;

  if (options.format === 'iges') {
    const outputUnit = options.outputUnit === undefined ? 'mm' : validateOutputUnit(options.outputUnit);
    if (outputUnit !== 'mm') {
      throw new RangeError(
        `IGES 5.3 export writes millimetres (mm) only; requested "${outputUnit}" is refused instead of mislabeling coordinates`,
      );
    }
    const objects: (Curve | Surface)[] = [];
    const selectedObjectIds: string[] = [];
    const seenGeometryIds = new Set<string>();
    const bodyByGeometryId = new Map<string, { bodyId: string; assetId: string; geometryId: string }>();

    for (const bodyId of selectedIds) {
      const body = document.bodies.find(entry => entry.id === bodyId)!;
      const compiled = compiledAssets.find(entry => entry.assetId === body.assetId);
      const geometry = compiled?.model.objects.find(entry => entry.id === body.geometryId);
      if (!geometry) {
        throw new RangeError(`Document body "${bodyId}" has no compiled native geometry "${body.geometryId}"`);
      }
      if (seenGeometryIds.has(geometry.id)) {
        throw new RangeError(
          `IGES export requires distinct native geometry IDs across selected bodies; duplicate "${geometry.id}"`,
        );
      }
      seenGeometryIds.add(geometry.id);
      objects.push(geometry);
      selectedObjectIds.push(geometry.id);
      bodyByGeometryId.set(geometry.id, { bodyId: body.id, assetId: body.assetId, geometryId: body.geometryId });
    }

    const model: Model = {
      name: document.documentId,
      version: 0,
      lengthUnit: 'mm',
      objects,
    };
    const { iges, report: igesReport } = exportIGES(model, selectedObjectIds);
    const bytes = new TextEncoder().encode(iges);

    const mappings: InterchangeIdentityMapping[] = igesReport.objects.map(entry => {
      const origin = bodyByGeometryId.get(entry.id);
      const sourceId = origin ? `${origin.bodyId}:${origin.geometryId}` : entry.id;
      const truncated = entry.directoryLabel !== entry.id;
      return {
        sourceId,
        exportedId: entry.directoryLabel,
        preserved: !truncated,
        ...(truncated
          ? { reason: `IGES 5.3 directory label truncated "${entry.id}" to 8 ASCII characters ("${entry.directoryLabel}")` }
          : {}),
      };
    });

    const warnings: string[] = [];
    const truncatedEntries = mappings.filter(entry => !entry.preserved);
    if (truncatedEntries.length > 0) {
      warnings.push(
        `${truncatedEntries.length} native ID(s) exceeded 8 ASCII characters and were truncated in IGES Directory labels`,
      );
    }
    const labelCounts = new Map<string, number>();
    for (const entry of igesReport.objects) {
      labelCounts.set(entry.directoryLabel, (labelCounts.get(entry.directoryLabel) ?? 0) + 1);
    }
    const collidedLabels = [...labelCounts.entries()].filter(([, count]) => count > 1).map(([label]) => label);
    if (collidedLabels.length > 0) {
      warnings.push(`Truncated IGES Directory labels collide on: ${collidedLabels.join(', ')}`);
    }

    const losses = [
      'original-native-source-text-not-embedded',
      'document-body-and-asset-wrappers-not-carried',
      ...(omittedIds.length > 0 ? ['unselected-bodies-omitted'] : []),
      ...(truncatedEntries.length > 0 ? ['full-native-ids-truncated-in-iges-directory'] : []),
    ];

    const report: InterchangeExportReport = {
      schema: 'barocss-interchange-export-report',
      version: 1,
      format: 'iges',
      targetScope,
      sourceLengthUnit: 'mm',
      outputLengthUnit: 'mm',
      unitScaleFactor: 1,
      unitEmbedded: true,
      fidelity: 'exact-nurbs-geometry',
      sourceIdentity: {
        documentId: document.documentId,
        sourceRevision,
        selectedIds,
        omittedIds,
        mappings,
      },
      preserved: [
        'nurbs-curve-126-coefficients-weights-knots-domain',
        'nurbs-surface-128-coefficients-weights-knots-domains',
        'millimetre-unit-declaration-in-global-section',
        'deterministic-ascii-80-col-records',
      ],
      approximated: [],
      losses,
      warnings,
      unsupported: [...igesReport.unsupported],
      outputBytes: bytes.byteLength,
      receipt: structuredClone(igesReport) as unknown as Record<string, unknown>,
    };

    return { format: 'iges', text: iges, bytes, igesReport, report };
  }

  if (options.format === 'glb') {
    const outputUnit = options.outputUnit === undefined ? 'm' : validateOutputUnit(options.outputUnit);
    if (outputUnit !== 'm') {
      throw new RangeError(
        `glTF 2.0 / GLB display export mandates metres (m); requested "${outputUnit}" is refused`,
      );
    }
    const glbOptions: BaroCadDocumentPrimitiveOptionsV2 = {
      native: options.native ?? DEFAULT_NATIVE_OPTIONS,
      basis: options.basis ?? 'authored-xyz-matches-rhyup',
      ...(options.bodyIds ? { bodyIds: [...selectedIds] } : {}),
    };
    const { glb, report: glbReport } = exportBaroCadDocumentDisplayGlb(owned, glbOptions);
    const bytes = new Uint8Array(glb);
    const mappings: InterchangeIdentityMapping[] = glbReport.mappings.map(entry => ({
      sourceId: `${entry.bodyId}:${entry.sourceGeometryId}`,
      exportedId: entry.derivedNodeName,
      preserved: true,
      reason: 'Full document, asset, body, and geometry IDs preserved in glTF extras.barocss',
    }));

    const report: InterchangeExportReport = {
      schema: 'barocss-interchange-export-report',
      version: 1,
      format: 'glb',
      targetScope,
      sourceLengthUnit: 'mm',
      outputLengthUnit: 'm',
      unitScaleFactor: INTERCHANGE_UNIT_SCALE.m,
      unitEmbedded: true,
      fidelity: 'approximated-mesh',
      sourceIdentity: {
        documentId: document.documentId,
        sourceRevision,
        selectedIds: glbReport.mappings.map(entry => entry.bodyId),
        omittedIds: [...glbReport.unselectedBodyIds],
        mappings,
      },
      preserved: [...glbReport.preserved],
      approximated: [...glbReport.approximated],
      losses: [...glbReport.omitted],
      warnings: [
        'Derived display mesh in Float32 metres; not a native editable CAD solid or manufacturing tolerance certificate',
      ],
      unsupported: [...glbReport.unsupported],
      outputBytes: bytes.byteLength,
      receipt: structuredClone(glbReport) as unknown as Record<string, unknown>,
    };

    return { format: 'glb', glb, bytes, glbReport, report };
  }

  if (options.format === 'stl') {
    const outputUnit = options.outputUnit === undefined ? 'mm' : validateOutputUnit(options.outputUnit);
    const scale = INTERCHANGE_UNIT_SCALE[outputUnit];
    const primitives = prepareBaroCadDocumentPrimitiveNativeRefsV2(owned, {
      native: options.native ?? DEFAULT_NATIVE_OPTIONS,
      basis: options.basis ?? 'authored-xyz-matches-rhyup',
      bodyIds: selectedIds,
    });

    const surfaceEntries = primitives.filter(
      (entry): entry is Extract<(typeof primitives)[number], { kind: 'surface' }> => entry.kind === 'surface',
    );
    const curveEntries = primitives.filter(entry => entry.kind === 'curve');

    if (surfaceEntries.length === 0) {
      throw new RangeError(
        'STL export requires at least one surface body; selected bodies contain curves only, which binary STL cannot represent',
      );
    }

    const stlVariant = options.stlVariant ?? 'binary';
    const mergedPositions: number[] = [];
    const mergedIndices: number[] = [];
    const namedGroups: { name: string; indices: number[] }[] = [];
    for (const entry of surfaceEntries) {
      const vertexOffset = mergedPositions.length / 3;
      const positions = entry.packet.positions;
      for (let i = 0; i < positions.length; i++) {
        mergedPositions.push(positions[i] * scale);
      }
      const indices = entry.packet.indices;
      const groupIndices: number[] = [];
      for (let i = 0; i < indices.length; i++) {
        const mapped = indices[i] + vertexOffset;
        mergedIndices.push(mapped);
        groupIndices.push(mapped);
      }
      namedGroups.push({ name: `${entry.binding.bodyId}_${entry.binding.geometryId}`, indices: groupIndices });
    }

    const header = `barocss ${document.documentId} r${document.revision} (${outputUnit})`;
    const bytes = stlVariant === 'ascii-named-faces'
      ? encodeNamedFaceAsciiStl(mergedPositions, namedGroups)
      : encodeBinaryStl(mergedPositions, mergedIndices, header);

    const omittedByKind = curveEntries.map(entry => entry.binding.bodyId);
    const allOmitted = [...omittedIds, ...omittedByKind];
    const mappings: InterchangeIdentityMapping[] = surfaceEntries.map((entry, idx) => ({
      sourceId: `${entry.binding.bodyId}:${entry.binding.geometryId}`,
      exportedId: stlVariant === 'ascii-named-faces' ? namedGroups[idx].name : header.slice(0, 80),
      preserved: stlVariant === 'ascii-named-faces',
      reason: stlVariant === 'ascii-named-faces'
        ? 'ASCII STL writes one named solid block per surface body'
        : 'Binary STL merges triangles without per-body or per-face source IDs',
    }));

    const losses = [
      'unit-metadata-not-embedded-in-stl',
      ...(stlVariant === 'ascii-named-faces' ? [] : ['per-body-and-face-source-ids-not-embedded']),
      'native-nurbs-knots-weights-control-points',
      'original-native-source-text',
      ...(omittedIds.length > 0 ? ['unselected-bodies-omitted'] : []),
      ...(omittedByKind.length > 0
        ? [`curve-bodies-omitted-by-stl:${omittedByKind.join(',')}`]
        : []),
    ];

    const warnings = [
      `${stlVariant === 'ascii-named-faces' ? 'ASCII' : 'Binary'} STL carries no unit metadata; downstream readers must interpret coordinates as ${outputUnit}`,
      ...(omittedByKind.length > 0
        ? [`${omittedByKind.length} selected curve body/bodies (${omittedByKind.join(', ')}) omitted because STL stores triangles only`]
        : []),
    ];

    const report: InterchangeExportReport = {
      schema: 'barocss-interchange-export-report',
      version: 1,
      format: 'stl',
      targetScope,
      sourceLengthUnit: 'mm',
      outputLengthUnit: outputUnit,
      unitScaleFactor: scale,
      unitEmbedded: false,
      fidelity: 'approximated-mesh',
      sourceIdentity: {
        documentId: document.documentId,
        sourceRevision,
        selectedIds: surfaceEntries.map(entry => entry.binding.bodyId),
        omittedIds: allOmitted,
        mappings,
      },
      preserved: [
        'triangulated-surface-outer-geometry-scaled-to-requested-unit',
        ...(stlVariant === 'ascii-named-faces' ? ['named-solid-per-surface'] : []),
      ],
      approximated: [
        'surface-tessellated-triangles',
        ...(stlVariant === 'ascii-named-faces' ? [`ascii-decimal-coordinates-${outputUnit}`] : [`positions-rounded-to-float32-${outputUnit}`]),
      ],
      losses,
      warnings,
      unsupported: [
        'curves-and-wireframe-entities',
        'embedded-unit-declaration',
        ...(stlVariant === 'ascii-named-faces' ? [] : ['per-body-source-identity']),
        'colors-materials-and-topology',
        'editable-native-nurbs-roundtrip',
      ],
      outputBytes: bytes.byteLength,
    };

    return { format: 'stl', bytes, report };
  }

  throw new RangeError(
    `Unsupported CadDocument interchange export format "${String(options.format)}"; supported formats are iges, glb, stl`,
  );
}

/**
 * Compare normalized interchange reports produced from the same native source document.
 */
export function compareInterchangeReports(
  reports: readonly InterchangeExportReport[],
): InterchangeComparisonMatrix {
  if (!Array.isArray(reports) || reports.length === 0) {
    throw new RangeError('At least one interchange report is required for comparison');
  }
  const documentId = reports[0].sourceIdentity.documentId;
  const sourceRevision = reports[0].sourceIdentity.sourceRevision;

  for (const report of reports) {
    if (report.schema !== 'barocss-interchange-export-report' || report.version !== 1) {
      throw new RangeError('All entries must conform to barocss-interchange-export-report v1');
    }
    if (documentId !== undefined && report.sourceIdentity.documentId !== undefined && report.sourceIdentity.documentId !== documentId) {
      throw new RangeError(
        `Cannot compare interchange reports from different documents ("${documentId}" vs "${report.sourceIdentity.documentId}")`,
      );
    }
    if (sourceRevision !== undefined && report.sourceIdentity.sourceRevision !== undefined && report.sourceIdentity.sourceRevision !== sourceRevision) {
      throw new RangeError(
        `Cannot compare interchange reports from different source revisions ("${sourceRevision}" vs "${report.sourceIdentity.sourceRevision}")`,
      );
    }
  }

  const rows: InterchangeComparisonRow[] = reports.map(report => ({
    format: report.format,
    targetScope: report.targetScope,
    outputLengthUnit: report.outputLengthUnit,
    unitScaleFactor: report.unitScaleFactor,
    unitEmbedded: report.unitEmbedded,
    fidelity: report.fidelity,
    selectedCount: report.sourceIdentity.selectedIds.length,
    omittedCount: report.sourceIdentity.omittedIds.length,
    truncatedOrMappedIdCount: report.sourceIdentity.mappings.filter((m: InterchangeIdentityMapping) => !m.preserved).length,
    lossCount: report.losses.length,
    warningCount: report.warnings.length,
    unsupportedCount: report.unsupported.length,
    outputBytes: report.outputBytes,
  }));

  return {
    schema: 'barocss-interchange-comparison',
    version: 1,
    ...(documentId !== undefined ? { documentId } : {}),
    ...(sourceRevision !== undefined ? { sourceRevision } : {}),
    formats: reports.map(report => report.format),
    rows,
  };
}
