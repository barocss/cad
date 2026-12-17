import {
  encodeBinaryStl,
  type ExportCrossValidationReport,
  type ExportCrossValidationTolerances,
} from '@barocss/cad';
import {
  DETERMINISTIC_STEP_TIMESTAMP,
  DEFAULT_MESH_EXPORT_VALIDATION_POLICY,
  buildExportDeterminismReport,
  sanitizeExportFileStem,
  validateBinaryStlMesh,
  validateGlbMesh,
  type ExportDeterminismReport,
  type MeshValidationMode,
  type MeshValidationReport,
} from '@barocss/cad/io';
import {
  projectBreps,
  projectFourViews,
  renderSvg,
  type ViewId,
} from '@barocss/cad-projection';
import {
  applyBreakView,
  type BreakGap,
  type BreakLineStyle,
  type BreakOrientation,
  type BreakViewOptions,
} from '@barocss/cad-projection/break-view';
import { exportDrawingDxf } from '@barocss/cad-projection/dxf';
import {
  renderPdf,
  type SheetOrientation,
  type SheetSize,
  type SheetSizeName,
} from '@barocss/cad-projection/pdf';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, exportStudioStep, partBreps, stlFor, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { meshToStl } from '@barocss/cad-model/engine/stl';
import { draftWarning, unconfirmed, unitAssumptions } from '@barocss/cad-model/chat/drafts';
import { drawingInputs } from '@barocss/cad-model/drawing/inputs';
import { issueContext } from '@barocss/cad-model/drawing/issues';
import { buildSheets } from '@barocss/cad-model/drawing/sheetSet';
import { forSheet, sheetCount, sheetName } from '@barocss/cad-model/drawing/sheets';
import { readDrawing } from '@barocss/cad-model/drawing/types';
import { sheetDxf } from '@barocss/cad-model/io/dxf';
import { pdfMissing, sheetsPdf } from '@barocss/cad-model/io/pdf';
import { sheetSvg } from '@barocss/cad-model/io/svg';
import { basename, dirname, extname, join } from 'node:path';
import { encodeBodiesGlbWithReport } from './glb.ts';
import { CliRefusalError, toCliRefusal, writeAtomicBytes } from './refusal.ts';

export const EXPORT_FORMATS = ['step', 'stl', 'glb', 'svg', 'dxf', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const DRAWING_EXPORT_FORMATS = ['svg', 'dxf', 'pdf'] as const;
export type DrawingExportFormat = (typeof DRAWING_EXPORT_FORMATS)[number];

export interface ExportBreakViewOptions extends BreakViewOptions {
  /** Target view id to apply the break to (default: `'front'` in multi-view, otherwise the projected view). */
  viewId?: string;
}

export type ExportVerifyMode = 'refuse' | 'warn';
export type { ExportDeterminismReport, MeshValidationMode, MeshValidationReport };

export interface ExportSkippedVerification {
  readonly schema: 'barocss-export-cross-validation';
  readonly version: 1;
  readonly format: 'step' | 'stl' | 'glb';
  readonly enabled: false;
  readonly ok: true;
  readonly status: 'skipped';
  readonly sourceRevision: string;
  readonly sha256: string;
}

export type ExportVerificationSummary = ExportCrossValidationReport | ExportSkippedVerification;

export interface ExportOptions {
  format: ExportFormat;
  out: string;
  body?: string;
  sheet?: number;
  name?: string;
  timestamp?: string;
  /** Re-import exported STEP and verify geometric invariants against the source B-reps (default: true). */
  verify?: boolean;
  /** Discrepancy handling for export self cross-validation ('refuse' | 'warn', default: 'refuse'). */
  verifyMode?: ExportVerifyMode;
  /** Optional custom quantitative tolerances for export self cross-validation. */
  verifyTolerances?: ExportCrossValidationTolerances;
  /**
   * Post-tessellation mesh validation policy for STL and GLB exports (`'refuse' | 'warn' | 'off'`).
   * Defaults to `'refuse'` for STL (3D printing) and `'warn'` for GLB (display visualization).
   */
  meshValidationMode?: MeshValidationMode;
  /** Optional ISO/ASME break view for `svg`, `dxf`, or `pdf` drawing exports (supports curved edges & multi-breaks). */
  breakView?: ExportBreakViewOptions;
  /** Single projection view id when exporting with `breakView` or `export_drawing`. Default: `'front'` when `breakView` is set, else `'iso'`. */
  view?: ViewId;
  /** Project 4-view orthographic + iso sheet instead of single view. */
  fourViews?: boolean;
  /** Sheet size for PDF/DXF exports (`'A4'`, `'A3'`, `'ANSI-B'`, etc.). Default: `'A4'`. */
  sheetSize?: SheetSize;
  /** Sheet orientation (`'landscape'` | `'portrait'`). Default: `'landscape'`. */
  orientation?: SheetOrientation;
  /** Include dashed hidden edges in drawing exports. Default: `true`. */
  hiddenLines?: boolean;
  /** Opt-in strict grounding mode: throws `GROUNDING_UNCONFIRMED` if any draft dimension is unconfirmed. */
  strictGrounding?: boolean;
}

export interface ExportResult {
  schema: 'barocss-cad-export';
  version: 1;
  ok: true;
  format: ExportFormat;
  out: string;
  bytes: number;
  sha256: string;
  metadata?: Record<string, unknown>;
}

const VALID_DRAWING_VIEWS = new Set<string>(['front', 'back', 'top', 'bottom', 'right', 'left', 'iso']);
const VALID_SHEET_SIZES = new Set<string>(['A4', 'A3', 'A2', 'A1', 'A0', 'ANSI-A', 'ANSI-B', 'ANSI-C', 'ANSI-D']);

/** Validates a raw break-view specification (from MCP or CLI `--break` JSON) into typed `ExportBreakViewOptions`. */
export function parseBreakViewOptions(raw: unknown): ExportBreakViewOptions {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new CliRefusalError({ code: 'VALUE', message: 'breakView must be an object.' });
  }
  const obj = raw as Record<string, unknown>;
  let orientation: BreakOrientation | undefined;
  if (obj.orientation !== undefined) {
    if (obj.orientation !== 'vertical' && obj.orientation !== 'horizontal') {
      throw new CliRefusalError({ code: 'VALUE', message: 'breakView.orientation must be "vertical" or "horizontal".' });
    }
    orientation = obj.orientation;
  }
  let style: BreakLineStyle | undefined;
  if (obj.style !== undefined) {
    if (obj.style !== 'zigzag' && obj.style !== 'curved' && obj.style !== 'straight') {
      throw new CliRefusalError({ code: 'VALUE', message: 'breakView.style must be "zigzag", "curved", or "straight".' });
    }
    style = obj.style;
  }
  let breaks: BreakGap[] | undefined;
  if (obj.breaks !== undefined) {
    if (!Array.isArray(obj.breaks) || obj.breaks.length === 0) {
      throw new CliRefusalError({ code: 'VALUE', message: 'breakView.breaks must be a non-empty array of { start, end, gap? }.' });
    }
    breaks = obj.breaks.map((entry, idx) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        throw new CliRefusalError({ code: 'VALUE', message: `breakView.breaks[${idx}] must be an object.` });
      }
      const rec = entry as Record<string, unknown>;
      if (typeof rec.start !== 'number' || !Number.isFinite(rec.start) || typeof rec.end !== 'number' || !Number.isFinite(rec.end) || rec.end <= rec.start) {
        throw new CliRefusalError({ code: 'VALUE', message: `breakView.breaks[${idx}] requires finite start < end.` });
      }
      if (rec.gap !== undefined && (typeof rec.gap !== 'number' || !Number.isFinite(rec.gap) || rec.gap < 0 || rec.gap >= rec.end - rec.start)) {
        throw new CliRefusalError({ code: 'VALUE', message: `breakView.breaks[${idx}].gap must satisfy 0 <= gap < (end - start).` });
      }
      return {
        start: rec.start,
        end: rec.end,
        ...(typeof rec.gap === 'number' ? { gap: rec.gap } : {}),
      };
    });
  }
  const hasStartEnd = obj.start !== undefined || obj.end !== undefined;
  if (hasStartEnd) {
    if (typeof obj.start !== 'number' || !Number.isFinite(obj.start) || typeof obj.end !== 'number' || !Number.isFinite(obj.end) || obj.end <= obj.start) {
      throw new CliRefusalError({ code: 'VALUE', message: 'breakView requires finite numeric start < end.' });
    }
  }
  if (!breaks && !hasStartEnd) {
    throw new CliRefusalError({ code: 'VALUE', message: 'breakView requires either start & end or a non-empty breaks array.' });
  }
  if (obj.gap !== undefined && (typeof obj.gap !== 'number' || !Number.isFinite(obj.gap) || obj.gap < 0)) {
    throw new CliRefusalError({ code: 'VALUE', message: 'breakView.gap must be a non-negative finite number.' });
  }
  if (obj.overhang !== undefined && (typeof obj.overhang !== 'number' || !Number.isFinite(obj.overhang) || obj.overhang < 0)) {
    throw new CliRefusalError({ code: 'VALUE', message: 'breakView.overhang must be a non-negative finite number.' });
  }
  if (obj.amplitude !== undefined && (typeof obj.amplitude !== 'number' || !Number.isFinite(obj.amplitude) || obj.amplitude < 0)) {
    throw new CliRefusalError({ code: 'VALUE', message: 'breakView.amplitude must be a non-negative finite number.' });
  }
  if (obj.viewId !== undefined && (typeof obj.viewId !== 'string' || !obj.viewId.trim())) {
    throw new CliRefusalError({ code: 'VALUE', message: 'breakView.viewId must be a non-empty string.' });
  }
  return {
    ...(orientation ? { orientation } : {}),
    ...(style ? { style } : {}),
    ...(breaks ? { breaks } : {}),
    ...(typeof obj.start === 'number' ? { start: obj.start } : {}),
    ...(typeof obj.end === 'number' ? { end: obj.end } : {}),
    ...(typeof obj.gap === 'number' ? { gap: obj.gap } : {}),
    ...(typeof obj.overhang === 'number' ? { overhang: obj.overhang } : {}),
    ...(typeof obj.amplitude === 'number' ? { amplitude: obj.amplitude } : {}),
    ...(typeof obj.showBreakLines === 'boolean' ? { showBreakLines: obj.showBreakLines } : {}),
    ...(typeof obj.viewId === 'string' && obj.viewId.trim() ? { viewId: obj.viewId.trim() } : {}),
  };
}

export function parseVerifyTolerances(raw: unknown): ExportCrossValidationTolerances {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new CliRefusalError({ code: 'VALUE', message: 'verifyTolerances must be an object.' });
  }
  const obj = raw as Record<string, unknown>;
  const allowed = [
    'volumeRelTol',
    'volumeAbsTolMm3',
    'surfaceAreaRelTol',
    'surfaceAreaAbsTolMm2',
    'centroidAbsTolMm',
    'bboxAbsTolMm',
  ] as const;
  const out: Record<string, number> = {};
  for (const key of Object.keys(obj)) {
    if (!(allowed as readonly string[]).includes(key)) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: `Unknown verifyTolerances key "${key}". Expected one of: ${allowed.join(', ')}.`,
      });
    }
    const v = obj[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: `verifyTolerances.${key} must be a non-negative finite number.`,
      });
    }
    out[key] = v;
  }
  return out as ExportCrossValidationTolerances;
}

export function isValidDrawingView(value: string): value is ViewId {
  return VALID_DRAWING_VIEWS.has(value);
}

export function isValidSheetSizeName(value: string): value is SheetSizeName {
  return VALID_SHEET_SIZES.has(value);
}

function exportProjectedDrawing(
  doc: StudioDoc,
  format: DrawingExportFormat,
  safeOut: string,
  docName: string,
  options: ExportOptions,
): ExportResult {
  const evaluated = evaluateDoc(doc, 0, 8, false);
  if (!evaluated.ok) {
    throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
  }
  const brepEntries = partBreps(doc);
  const selectedEntries = options.body
    ? brepEntries.filter(b => b.key === options.body)
    : brepEntries;
  const breps = selectedEntries.map(b => b.brep);
  if (breps.length === 0) {
    throw new CliRefusalError({
      code: 'NO_BODY',
      message: options.body
        ? `Body "${options.body}" not found for drawing export.`
        : 'There is no evaluated solid body to project into a 2D drawing.',
    });
  }

  const fourViews = options.fourViews === true;
  const viewId: ViewId = options.view ?? (options.breakView ? 'front' : 'iso');
  const projected = fourViews
    ? projectFourViews(breps)
    : projectBreps(breps, { view: viewId });

  let finalDoc = projected;
  let breakMeta: Record<string, unknown> | undefined;
  if (options.breakView) {
    const validated = parseBreakViewOptions(options.breakView);
    const targetViewId = validated.viewId
      ?? (projected.views.find(v => v.id === 'front')?.id ?? projected.views[0].id);
    const targetIdx = projected.views.findIndex(v => v.id === targetViewId);
    if (targetIdx < 0) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: `Break view target "${targetViewId}" not found. Available views: ${projected.views.map(v => v.id).join(', ')}.`,
      });
    }
    const brokenView = applyBreakView(projected.views[targetIdx], validated);
    finalDoc = {
      ...projected,
      views: projected.views.map((v, i) => (i === targetIdx ? brokenView : v)),
    };
    breakMeta = {
      viewId: targetViewId,
      orientation: brokenView.orientation,
      style: brokenView.style,
      bands: brokenView.bands,
      totalCollapsedLength: brokenView.totalCollapsedLength,
    };
  }

  const includeHidden = options.hiddenLines !== false;
  if (format === 'svg') {
    const svg = renderSvg(finalDoc, {
      hiddenLines: includeHidden,
      semanticMetadata: true,
      viewLabels: true,
    });
    const written = writeAtomicBytes(safeOut, svg);
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format,
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: {
        views: finalDoc.views.map(v => v.id),
        hiddenLines: includeHidden,
        ...(breakMeta ? { breakView: breakMeta } : {}),
      },
    };
  }

  if (format === 'dxf') {
    const dxf = exportDrawingDxf(finalDoc, {
      sheet: options.sheetSize ?? 'A4',
      orientation: options.orientation ?? 'landscape',
      hiddenLines: includeHidden,
    });
    const written = writeAtomicBytes(safeOut, dxf.bytes);
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format,
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: {
        views: finalDoc.views.map(v => v.id),
        layerCounts: dxf.layerCounts,
        ...(breakMeta ? { breakView: breakMeta } : {}),
      },
    };
  }

  const pdf = renderPdf(
    {
      projection: finalDoc,
      titleBlock: { title: docName },
    },
    {
      sheet: options.sheetSize ?? 'A4',
      orientation: options.orientation ?? 'landscape',
      hiddenLines: includeHidden,
    },
  );
  const written = writeAtomicBytes(safeOut, pdf.bytes);
  return {
    schema: 'barocss-cad-export',
    version: 1,
    ok: true,
    format: 'pdf',
    out: written.path,
    bytes: written.bytes,
    sha256: written.sha256,
    metadata: {
      views: finalDoc.views.map(v => v.id),
      scaleLabel: pdf.layout.scaleLabel,
      scale: pdf.layout.scale,
      sheetSize: options.sheetSize ?? 'A4',
      orientation: options.orientation ?? 'landscape',
      ...(breakMeta ? { breakView: breakMeta } : {}),
    },
  };
}

function combineMeshesToStl(bodies: readonly BodyResult[], header: string): Uint8Array {
  const valid = bodies
    .filter(b => b.mesh.positions.length >= 9 && b.mesh.indices.length >= 3)
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  if (valid.length === 0) {
    throw new CliRefusalError({ code: 'NO_BODY', message: 'There is no evaluated mesh body to export to STL.' });
  }
  let totalPos = 0;
  let totalIdx = 0;
  for (const b of valid) {
    totalPos += b.mesh.positions.length;
    totalIdx += b.mesh.indices.length;
  }
  const positions = new Float64Array(totalPos);
  const indices = new Uint32Array(totalIdx);
  let posOffset = 0;
  let idxOffset = 0;
  for (const b of valid) {
    const p = b.mesh.positions;
    const idx = b.mesh.indices;
    const vBase = posOffset / 3;
    positions.set(p, posOffset);
    for (let i = 0; i < idx.length; i++) {
      indices[idxOffset + i] = vBase + idx[i];
    }
    posOffset += p.length;
    idxOffset += idx.length;
  }
  return encodeBinaryStl(positions, indices, header);
}

function sanitizeExportTargetPath(outPath: string): string {
  const dir = dirname(outPath);
  const ext = extname(outPath);
  const rawStem = basename(outPath, ext);
  const safeStem = sanitizeExportFileStem(rawStem);
  if (safeStem === rawStem) return outPath;
  return dir === '.' && !outPath.startsWith('./') && !outPath.startsWith('.\\')
    ? `${safeStem}${ext}`
    : join(dir, `${safeStem}${ext}`);
}

function resolveMeshValidationMode(
  format: 'stl' | 'glb',
  raw: MeshValidationMode | undefined,
): MeshValidationMode {
  if (raw === undefined) return DEFAULT_MESH_EXPORT_VALIDATION_POLICY[format];
  if (raw !== 'refuse' && raw !== 'warn' && raw !== 'off') {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `Invalid meshValidationMode "${String(raw)}". Expected "refuse", "warn", or "off".`,
    });
  }
  return raw;
}

function enforceMeshValidationPolicy(report: MeshValidationReport, policy: MeshValidationMode): void {
  if (policy === 'refuse' && !report.ok) {
    const primary = report.issues[0];
    throw new CliRefusalError({
      code: primary?.code ?? 'MESH_VALIDATION_FAILED',
      message: primary?.message ?? `Exported ${report.format.toUpperCase()} mesh failed post-tessellation validation.`,
      details: {
        sha256: report.sha256,
        meshValidation: report,
      },
    });
  }
}

/** Builds canonical binary STL bytes for a `StudioDoc` (single body or sorted multi-body merge). */
export function buildDocumentStlBytes(
  doc: StudioDoc,
  options: { readonly body?: string; readonly name?: string } = {},
): {
  readonly bytes: Uint8Array;
  readonly bodyKeys: readonly string[];
  readonly triangles: number;
} {
  const evaluated = evaluateDoc(doc, 0, 8, false);
  if (!evaluated.ok) {
    throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
  }
  if (evaluated.bodies.length === 0) {
    throw new CliRefusalError({ code: 'NO_BODY', message: 'There is no evaluated body to export to STL.' });
  }
  const stlHeaderStem = sanitizeExportFileStem(options.name || doc.drawing?.title || 'part');
  let stlBytes: Uint8Array;
  let bodyKeys: string[];
  if (options.body) {
    const target = evaluated.bodies.find(b => b.key === options.body);
    if (!target) {
      throw new CliRefusalError({
        code: 'NO_BODY',
        message: `Body "${options.body}" not found. Available bodies: ${evaluated.bodies.map(b => b.key).join(', ')}.`,
      });
    }
    stlBytes = stlFor(doc, target.key) ?? meshToStl(target.mesh, target.key);
    bodyKeys = [target.key];
  } else if (evaluated.bodies.length === 1) {
    const target = evaluated.bodies[0];
    stlBytes = stlFor(doc, target.key) ?? meshToStl(target.mesh, target.key);
    bodyKeys = [target.key];
  } else {
    const sortedBodies = [...evaluated.bodies].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    stlBytes = combineMeshesToStl(sortedBodies, `barocss-cad ${stlHeaderStem}`);
    bodyKeys = sortedBodies.map(b => b.key);
  }
  const triangles = stlBytes.byteLength >= 84
    ? new DataView(stlBytes.buffer, stlBytes.byteOffset, stlBytes.byteLength).getUint32(80, true)
    : 0;
  return { bytes: stlBytes, bodyKeys, triangles };
}

/** Exports an evaluated `StudioDoc` to STEP, STL, GLB, SVG, DXF, or PDF cleanly and atomically. */
function withGroundingMetadata(
  result: ExportResult,
  unconfirmedKeys: readonly string[],
  groundingWarnings: readonly string[],
): ExportResult {
  if (groundingWarnings.length === 0) return result;
  return {
    ...result,
    metadata: {
      ...(result.metadata ?? {}),
      warnings: [...groundingWarnings],
      grounding: {
        unconfirmedCount: unconfirmedKeys.length,
        unconfirmedKeys: [...unconfirmedKeys],
        warnings: [...groundingWarnings],
      },
    },
  };
}

export function exportDocument(doc: StudioDoc, options: ExportOptions): ExportResult {
  const openDraftDims = unconfirmed(doc);
  const draftWarn = draftWarning(doc);
  const groundingWarnings = [
    ...(draftWarn ? [draftWarn] : []),
    ...unitAssumptions(doc),
  ];
  const unconfirmedKeys = openDraftDims.map(d => d.key);
  if (options.strictGrounding === true && openDraftDims.length > 0) {
    throw new CliRefusalError({
      code: 'GROUNDING_UNCONFIRMED',
      message: draftWarn ?? 'Unconfirmed draft dimensions block strict export.',
      details: { unconfirmedKeys, warnings: groundingWarnings },
    });
  }
  return withGroundingMetadata(exportDocumentInner(doc, options), unconfirmedKeys, groundingWarnings);
}

function exportDocumentInner(doc: StudioDoc, options: ExportOptions): ExportResult {
  const format = options.format;
  const safeOut = sanitizeExportTargetPath(options.out);
  const docName = sanitizeExportFileStem(
    options.name || doc.drawing?.title || basename(safeOut, extname(safeOut)) || 'part',
  );

  if (format === 'step') {
    const evaluated = evaluateDoc(doc, 0, 8, false);
    if (!evaluated.ok) {
      throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
    }
    const verify = options.verify !== false;
    const verifyMode: ExportVerifyMode = options.verifyMode ?? 'refuse';
    if (verifyMode !== 'refuse' && verifyMode !== 'warn') {
      throw new CliRefusalError({
        code: 'VALUE',
        message: `Invalid verifyMode "${String(options.verifyMode)}". Expected "refuse" or "warn".`,
      });
    }
    const verifyTolerances = options.verifyTolerances !== undefined
      ? parseVerifyTolerances(options.verifyTolerances)
      : undefined;
    const stepTimestamp = options.timestamp ?? DETERMINISTIC_STEP_TIMESTAMP;
    const step = exportStudioStep(doc, {
      name: docName,
      timestamp: stepTimestamp,
      verify,
      verifyMode,
      ...(verifyTolerances ? { verifyTolerances } : {}),
    });
    if (verify && step.verification && !step.verification.ok && verifyMode !== 'warn') {
      const primary = step.verification.issues[0];
      throw new CliRefusalError({
        code: primary?.code ?? 'EXPORT_CROSS_VALIDATION_REIMPORT_FAILED',
        message: primary?.message ?? 'STEP export failed self cross-validation.',
        details: {
          sourceRevision: step.source,
          sha256: step.sha256,
          verification: step.verification,
        },
      });
    }
    const written = writeAtomicBytes(safeOut, step.text);
    const verification: ExportVerificationSummary = verify && step.verification
      ? step.verification
      : {
          schema: 'barocss-export-cross-validation',
          version: 1,
          format: 'step',
          enabled: false,
          ok: true,
          status: 'skipped',
          sourceRevision: step.source,
          sha256: written.sha256,
        };
    const determinism = buildExportDeterminismReport({
      format: 'step',
      bytes: written.bytes,
      sha256: written.sha256,
      pinnedParameters: {
        timestamp: stepTimestamp,
        timestampSource: options.timestamp !== undefined ? 'explicit' : 'pinned-default',
        floatZeroCanonicalized: true,
        entityOrdering: 'deterministic',
      },
    });
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format,
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: {
        sourceRevision: step.source,
        scope: step.scope,
        verification,
        determinism,
        ...(step.omitted?.length ? { omitted: step.omitted } : {}),
      },
    };
  }

  if (format === 'stl') {
    const meshPolicy = resolveMeshValidationMode('stl', options.meshValidationMode);
    const { bytes: stlBytes, bodyKeys, triangles: triangleCount } = buildDocumentStlBytes(doc, {
      ...(options.body ? { body: options.body } : {}),
      ...(options.name ? { name: options.name } : {}),
    });
    const meshValidation = validateBinaryStlMesh(stlBytes, { policy: meshPolicy });
    enforceMeshValidationPolicy(meshValidation, meshPolicy);
    const written = writeAtomicBytes(safeOut, stlBytes);
    const determinism = buildExportDeterminismReport({
      format: 'stl',
      bytes: written.bytes,
      sha256: written.sha256,
      pinnedParameters: {
        floatZeroCanonicalized: true,
        bodyOrder: 'sorted-by-key',
        headerTimestamp: false,
      },
    });
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format,
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: {
        bodyKeys,
        triangles: triangleCount,
        meshValidation,
        determinism,
      },
    };
  }

  if (format === 'glb') {
    const evaluated = evaluateDoc(doc, 0, 8, false);
    if (!evaluated.ok) {
      throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
    }
    const meshPolicy = resolveMeshValidationMode('glb', options.meshValidationMode);
    const targetBodies = options.body
      ? evaluated.bodies.filter(b => b.key === options.body)
      : evaluated.bodies;
    if (options.body && targetBodies.length === 0) {
      throw new CliRefusalError({
        code: 'NO_BODY',
        message: `Body "${options.body}" not found. Available bodies: ${evaluated.bodies.map(b => b.key).join(', ')}.`,
      });
    }
    const encoded = encodeBodiesGlbWithReport(targetBodies, doc, docName);
    const meshValidation = validateGlbMesh(encoded.glb, { policy: meshPolicy });
    enforceMeshValidationPolicy(meshValidation, meshPolicy);
    const written = writeAtomicBytes(safeOut, encoded.glb);
    const determinism = buildExportDeterminismReport({
      format: 'glb',
      bytes: written.bytes,
      sha256: written.sha256,
      pinnedParameters: {
        floatZeroCanonicalized: true,
        bodyOrder: 'sorted-by-key',
        jsonPaddingByte: '0x20',
        binPaddingByte: '0x00',
      },
    });
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format,
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: {
        bodyKeys: [...targetBodies].map(b => b.key).sort(),
        units: 'm',
        meshValidation,
        determinism,
        uvReport: encoded.uvReport,
        bodyReports: encoded.bodyReports,
        materials: encoded.materials,
      },
    };
  }

  // 2D drawing exports: svg | dxf | pdf
  if (
    options.breakView !== undefined
    || options.view !== undefined
    || options.fourViews !== undefined
    || options.sheetSize !== undefined
    || options.orientation !== undefined
  ) {
    return exportProjectedDrawing(doc, format, safeOut, docName, options);
  }
  const settings = readDrawing(doc.drawing);
  const inputs = drawingInputs(doc, settings);
  if (typeof inputs === 'string') {
    throw new CliRefusalError({
      code: 'DRAWING_EXPORT_FAILED',
      message: inputs,
    });
  }

  const totalSheets = sheetCount(settings);
  const sheetNumber = options.sheet ?? 1;
  if (!Number.isInteger(sheetNumber) || sheetNumber < 1 || sheetNumber > totalSheets) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `Sheet index ${String(options.sheet)} out of range (1..${totalSheets}).`,
    });
  }
  const sheetIdx = sheetNumber - 1;
  const title = settings.title ?? docName;

  if (format === 'svg') {
    const sheetSettings = forSheet(settings, sheetIdx);
    const ctx = issueContext({ ...inputs, settings: sheetSettings });
    const svg = sheetSvg(ctx.sheet, `${title}${totalSheets > 1 ? ` — ${sheetName(settings, sheetIdx)}` : ''}`);
    const written = writeAtomicBytes(safeOut, svg);
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format,
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: { sheet: sheetNumber, totalSheets, size: ctx.sheet.size },
    };
  }

  if (format === 'dxf') {
    const sheetSettings = forSheet(settings, sheetIdx);
    const ctx = issueContext({ ...inputs, settings: sheetSettings });
    const dxf = sheetDxf(ctx.sheet, ctx.layout);
    const written = writeAtomicBytes(safeOut, dxf.bytes);
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format,
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: { sheet: sheetNumber, totalSheets, report: dxf.report },
    };
  }

  // pdf (all sheets combined as a multi-page vector PDF)
  const built = buildSheets(inputs.views, settings, inputs.meta, inputs.sections);
  const sheets = built.map(b => b.sheet);
  const missingChars = [...new Set(sheets.flatMap(s => pdfMissing(s)))];
  const pdf = sheetsPdf(sheets, title);
  const written = writeAtomicBytes(safeOut, pdf);
  return {
    schema: 'barocss-cad-export',
    version: 1,
    ok: true,
    format: 'pdf',
    out: written.path,
    bytes: written.bytes,
    sha256: written.sha256,
    metadata: {
      pages: sheets.length,
      ...(missingChars.length ? { missingGlyphs: missingChars } : {}),
    },
  };
}
