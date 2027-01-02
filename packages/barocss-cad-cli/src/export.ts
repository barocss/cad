import {
  encodeBinaryStl,
  type Brep,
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
import { crc32 } from '@barocss/cad-projection/compression';
import {
  ArenaStudioRenderer,
  DEFAULT_STUDIO_PREVIEW_PALETTE,
  renderStudioPreviewRgba,
  renderStudioTurntableStripRgba,
  type StudioPreviewMesh,
  type StudioPreviewTheme,
} from '@barocss/cad-projection/studio-preview';
import {
  renderPdf,
  type SheetOrientation,
  type SheetSize,
  type SheetSizeName,
} from '@barocss/cad-projection/pdf';
import { solveDoc } from '@barocss/cad-model/assembly/edit';
import { cutDocOf } from '@barocss/cad-model/assembly/cuts';
import { tablesFor } from '@barocss/cad-model/assembly/faces';
import { BASE } from '@barocss/cad-model/assembly/mates';
import { jointTreeOf } from '@barocss/cad-model/robot';
import { exportUsd } from '@barocss/cad-model/robot/usd';
import { partsOf } from '@barocss/cad-model/robot/verbs';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, exportStudioStep, partBreps, stlFor, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { matMul, rotationMatrix, type Mat3 } from '@barocss/cad-model/engine/placement';
import { meshToStl } from '@barocss/cad-model/engine/stl';
import { resolveStudioBodyGlbMaterial } from '@barocss/cad-model/io/glbMaterial';
import { draftWarning, unconfirmed, unitAssumptions } from '@barocss/cad-agent/brief';
import { drawingInputs } from '@barocss/cad-drawing/issues';
import { issueContext } from '@barocss/cad-drawing/issues';
import { buildSheets } from '@barocss/cad-drawing/sheets';
import { forSheet, sheetCount, sheetName } from '@barocss/cad-drawing/sheets';
import { readDrawing } from '@barocss/cad-drawing/sheets';
import { sheetDxf } from '@barocss/cad-drawing/io';
import { pdfMissing, sheetsPdf } from '@barocss/cad-drawing/io';
import { sheetSvg } from '@barocss/cad-drawing/io';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { encodeBodiesGlbWithReport } from './glb.ts';
import { validateCliCollisionMode, type CliRobotCollisionMode } from './robotSim2Real.ts';
import { CliRefusalError, toCliRefusal, writeAtomicBytes } from './refusal.ts';

export const EXPORT_FORMATS = ['step', 'stl', 'glb', 'svg', 'dxf', 'pdf', 'png', 'turntable', 'usd'] as const;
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

export interface ExportPreEvaluated {
  readonly bodies: readonly BodyResult[];
  readonly breps?: readonly { readonly key: string; readonly brep: Brep }[];
}

export interface ExportOptions {
  format: ExportFormat;
  out: string;
  body?: string;
  sheet?: number;
  name?: string;
  timestamp?: string;
  /** Optional single-pass pre-evaluated bodies/breps to avoid redundant `evaluateDoc` calls (#4927). */
  preEvaluated?: ExportPreEvaluated;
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
  /** Optional collision proxy mode for USD robot export (`'box' | 'convex_hull' | 'multi_convex' | 'exact_mesh'`). */
  collisionMode?: CliRobotCollisionMode;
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
  /** Studio 3D PBR backdrop theme for `png` and `turntable` exports (`'dark' | 'light'`, default `'dark'`). */
  theme?: StudioPreviewTheme;
  /** Pixel width for `png` (default `1280`) or per-frame width for `turntable` (default `480` strip / `640` mp4). */
  width?: number;
  /** Pixel height for `png` (default `720`) or per-frame height for `turntable` (default `360` strip / `480` mp4). */
  height?: number;
  /** Supersampling anti-aliasing factor for `png` and `turntable` (`1` or `2`, default `2`). */
  ssaa?: 1 | 2;
  /** Frame count for `turntable` exports (`2..120`, default `8` for `.png` strip, `36` for `.mp4`). */
  frames?: number;
  /** Video frame rate when `turntable` output ends with `.mp4` (`1..60`, default `24`). */
  fps?: number;
  /** Radial assembly explode factor (`>= 0`, default `0`) for `png` and `turntable` exports. */
  explode?: number;
  /** Camera azimuth angle in degrees around Z-up axis for `png` and `turntable` exports. */
  azimuthDeg?: number;
  /** Camera elevation angle in degrees above XY plane for `png` and `turntable` exports. */
  elevationDeg?: number;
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
  if (!options.preEvaluated) {
    const evaluated = evaluateDoc(doc, 0, 8, false);
    if (!evaluated.ok) {
      throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
    }
  }
  const brepEntries = options.preEvaluated?.breps ?? partBreps(doc);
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

function combineMeshesToStl(bodies: readonly BodyResult[], header: string): {
  readonly bytes: Uint8Array;
  readonly bodyKeys: readonly string[];
  readonly bodyTriangleCounts: readonly number[];
} {
  const valid = bodies
    .filter(b => b.mesh.positions.length >= 9 && b.mesh.indices.length >= 3)
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  if (valid.length === 0) {
    throw new CliRefusalError({ code: 'NO_BODY', message: 'There is no evaluated mesh body to export to STL.' });
  }
  let totalPos = 0;
  let totalIdx = 0;
  const bodyTriangleCounts: number[] = [];
  for (const b of valid) {
    const triCount = Math.floor(b.mesh.indices.length / 3);
    totalPos += b.mesh.positions.length;
    totalIdx += triCount * 3;
    bodyTriangleCounts.push(triCount);
  }
  const positions = new Float64Array(totalPos);
  const indices = new Uint32Array(totalIdx);
  let posOffset = 0;
  let idxOffset = 0;
  for (let bIdx = 0; bIdx < valid.length; bIdx++) {
    const b = valid[bIdx];
    const p = b.mesh.positions;
    const idx = b.mesh.indices;
    const usedIdxLen = bodyTriangleCounts[bIdx] * 3;
    const vBase = posOffset / 3;
    positions.set(p, posOffset);
    for (let i = 0; i < usedIdxLen; i++) {
      indices[idxOffset + i] = vBase + idx[i];
    }
    posOffset += p.length;
    idxOffset += usedIdxLen;
  }
  return {
    bytes: encodeBinaryStl(positions, indices, header),
    bodyKeys: valid.map(b => b.key),
    bodyTriangleCounts,
  };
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

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodeRgbaToPngSync(rgba: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const raw = new Uint8Array(h * (1 + w * 3));
  const rowStride = 1 + w * 3;
  for (let y = 0; y < h; y++) {
    const rowBase = y * rowStride;
    raw[rowBase] = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const o = rowBase + 1 + x * 3;
      raw[o] = rgba[i];
      raw[o + 1] = rgba[i + 1];
      raw[o + 2] = rgba[i + 2];
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idat = new Uint8Array(deflateSync(raw, { level: 6 }));
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((acc, p) => acc + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function collectStudioPreviewMeshes(
  doc: StudioDoc,
  bodyFilter?: string,
): {
  readonly meshes: StudioPreviewMesh[];
  readonly bodyKeys: string[];
  readonly triangles: number;
} {
  let effectiveDoc = doc;
  if ((doc.instances?.length ?? 0) > 0 && (doc.mates?.length ?? 0) > 0) {
    try {
      const solved = solveDoc(doc);
      if (solved.doc) effectiveDoc = solved.doc;
    } catch {
      effectiveDoc = doc;
    }
  }

  const meshes: StudioPreviewMesh[] = [];
  const bodyKeys: string[] = [];
  const availableKeys: string[] = [];
  let totalTriangles = 0;
  let bodySeq = 0;

  const visitPart = (
    partDoc: StudioDoc,
    scope: string,
    parentR: Mat3,
    parentT: readonly [number, number, number],
  ): void => {
    if (partDoc.nodes.length > 0 || Boolean(partDoc.direct)) {
      const evaluated = evaluateDoc(partDoc, 0, 8, false);
      if (!evaluated.ok) {
        throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
      }
      const sortedBodies = [...evaluated.bodies].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      for (const body of sortedBodies) {
        const srcPos = body.mesh.positions;
        const srcIdx = body.mesh.indices;
        if (srcPos.length < 9 || srcIdx.length < 3) continue;
        const scopedKey = scope === 'base' ? body.key : `${scope}/${body.key}`;
        availableKeys.push(scopedKey);
        if (bodyFilter && body.key !== bodyFilter && scopedKey !== bodyFilter && scope !== bodyFilter) {
          continue;
        }
        const vCount = Math.floor(srcPos.length / 3);
        const outPos = new Float32Array(vCount * 3);
        for (let v = 0; v < vCount; v++) {
          const lx = srcPos[v * 3];
          const ly = srcPos[v * 3 + 1];
          const lz = srcPos[v * 3 + 2];
          outPos[v * 3] = parentR[0] * lx + parentR[1] * ly + parentR[2] * lz + parentT[0];
          outPos[v * 3 + 1] = parentR[3] * lx + parentR[4] * ly + parentR[5] * lz + parentT[1];
          outPos[v * 3 + 2] = parentR[6] * lx + parentR[7] * ly + parentR[8] * lz + parentT[2];
        }
        let outNorm: Float32Array | null = null;
        if (body.mesh.normals && body.mesh.normals.length >= vCount * 3) {
          const srcNorm = body.mesh.normals;
          outNorm = new Float32Array(vCount * 3);
          for (let v = 0; v < vCount; v++) {
            const nx = srcNorm[v * 3];
            const ny = srcNorm[v * 3 + 1];
            const nz = srcNorm[v * 3 + 2];
            outNorm[v * 3] = parentR[0] * nx + parentR[1] * ny + parentR[2] * nz;
            outNorm[v * 3 + 1] = parentR[3] * nx + parentR[4] * ny + parentR[5] * nz;
            outNorm[v * 3 + 2] = parentR[6] * nx + parentR[7] * ny + parentR[8] * nz;
          }
        }

        const resolvedMat = resolveStudioBodyGlbMaterial(partDoc, body);
        const pbr = resolvedMat.material.pbrMetallicRoughness;
        const usePaletteColor = resolvedMat.materialSource === 'fallback' || resolvedMat.materialSource === 'default-appearance';
        const paletteColor = DEFAULT_STUDIO_PREVIEW_PALETTE[bodySeq % DEFAULT_STUDIO_PREVIEW_PALETTE.length];
        const color: readonly [number, number, number] = usePaletteColor
          ? paletteColor
          : [
              pbr.baseColorFactor[0],
              pbr.baseColorFactor[1],
              pbr.baseColorFactor[2],
            ];
        bodySeq++;
        meshes.push({
          positions: outPos,
          indices: srcIdx,
          ...(outNorm ? { normals: outNorm } : {}),
          ...(body.mesh.faceOfVertex?.length ? { faceOfVertex: body.mesh.faceOfVertex } : {}),
          color,
          metallic: usePaletteColor ? 0.35 : pbr.metallicFactor,
          roughness: usePaletteColor ? 0.34 : Math.max(0.08, pbr.roughnessFactor),
          bodyId: bodySeq,
        });
        bodyKeys.push(scopedKey);
        totalTriangles += Math.floor(srcIdx.length / 3);
      }
    }

    for (const inst of partDoc.instances ?? []) {
      if (inst.hidden) continue;
      const localR = rotationMatrix(inst.rotation);
      const worldR = matMul(parentR, localR);
      const px = inst.position[0];
      const py = inst.position[1];
      const pz = inst.position[2];
      const worldT: readonly [number, number, number] = [
        parentT[0] + parentR[0] * px + parentR[1] * py + parentR[2] * pz,
        parentT[1] + parentR[3] * px + parentR[4] * py + parentR[5] * pz,
        parentT[2] + parentR[6] * px + parentR[7] * py + parentR[8] * pz,
      ];
      const childScope = scope === 'base' ? inst.id : `${scope}/${inst.id}`;
      visitPart(inst.doc, childScope, worldR, worldT);
    }
  };

  visitPart(effectiveDoc, 'base', IDENTITY_MAT3, [0, 0, 0]);

  if (meshes.length === 0) {
    throw new CliRefusalError({
      code: 'NO_BODY',
      message: bodyFilter
        ? `Body "${bodyFilter}" not found. Available bodies: ${availableKeys.join(', ') || '(none)'}.`
        : 'There is no evaluated 3D body to render.',
    });
  }
  return { meshes, bodyKeys, triangles: totalTriangles };
}

function validateStudioRenderOptions(options: ExportOptions): {
  readonly theme: StudioPreviewTheme;
  readonly ssaa: 1 | 2;
  readonly explode: number;
  readonly azimuthRad: number | undefined;
  readonly elevationRad: number | undefined;
} {
  const theme: StudioPreviewTheme = options.theme ?? 'dark';
  if (theme !== 'dark' && theme !== 'light') {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `Invalid theme "${String(options.theme)}". Expected "dark" or "light".`,
    });
  }
  const ssaa = options.ssaa ?? 2;
  if (ssaa !== 1 && ssaa !== 2) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `Invalid ssaa "${String(options.ssaa)}". Expected 1 or 2.`,
    });
  }
  const explode = options.explode ?? 0;
  if (typeof explode !== 'number' || !Number.isFinite(explode) || explode < 0) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `Invalid explode "${String(options.explode)}". Expected a non-negative finite number.`,
    });
  }
  if (options.azimuthDeg !== undefined && (typeof options.azimuthDeg !== 'number' || !Number.isFinite(options.azimuthDeg))) {
    throw new CliRefusalError({ code: 'VALUE', message: 'azimuthDeg must be a finite number.' });
  }
  if (options.elevationDeg !== undefined && (typeof options.elevationDeg !== 'number' || !Number.isFinite(options.elevationDeg))) {
    throw new CliRefusalError({ code: 'VALUE', message: 'elevationDeg must be a finite number.' });
  }
  return {
    theme,
    ssaa,
    explode,
    azimuthRad: options.azimuthDeg !== undefined ? (options.azimuthDeg * Math.PI) / 180 : undefined,
    elevationRad: options.elevationDeg !== undefined ? (options.elevationDeg * Math.PI) / 180 : undefined,
  };
}

/** Builds canonical binary STL bytes for a `StudioDoc` (single body or sorted multi-body merge). */
export function buildDocumentStlBytes(
  doc: StudioDoc,
  options: { readonly body?: string; readonly name?: string; readonly preEvaluated?: ExportPreEvaluated } = {},
): {
  readonly bytes: Uint8Array;
  readonly bodyKeys: readonly string[];
  readonly triangles: number;
  readonly bodyTriangleCounts: readonly number[];
} {
  let bodies: readonly BodyResult[];
  if (options.preEvaluated) {
    bodies = options.preEvaluated.bodies;
  } else {
    const evaluated = evaluateDoc(doc, 0, 8, false);
    if (!evaluated.ok) {
      throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
    }
    bodies = evaluated.bodies;
  }
  if (bodies.length === 0) {
    throw new CliRefusalError({ code: 'NO_BODY', message: 'There is no evaluated body to export to STL.' });
  }
  const stlHeaderStem = sanitizeExportFileStem(options.name || doc.drawing?.title || 'part');
  let stlBytes: Uint8Array;
  let bodyKeys: readonly string[];
  let bodyTriangleCounts: readonly number[];
  if (options.body) {
    const target = bodies.find(b => b.key === options.body);
    if (!target) {
      throw new CliRefusalError({
        code: 'NO_BODY',
        message: `Body "${options.body}" not found. Available bodies: ${bodies.map(b => b.key).join(', ')}.`,
      });
    }
    stlBytes = options.preEvaluated ? meshToStl(target.mesh, target.key) : (stlFor(doc, target.key) ?? meshToStl(target.mesh, target.key));
    bodyKeys = [target.key];
    const triCount = stlBytes.byteLength >= 84
      ? new DataView(stlBytes.buffer, stlBytes.byteOffset, stlBytes.byteLength).getUint32(80, true)
      : 0;
    bodyTriangleCounts = triCount > 0 ? [triCount] : [];
  } else if (bodies.length === 1) {
    const target = bodies[0];
    stlBytes = options.preEvaluated ? meshToStl(target.mesh, target.key) : (stlFor(doc, target.key) ?? meshToStl(target.mesh, target.key));
    bodyKeys = [target.key];
    const triCount = stlBytes.byteLength >= 84
      ? new DataView(stlBytes.buffer, stlBytes.byteOffset, stlBytes.byteLength).getUint32(80, true)
      : 0;
    bodyTriangleCounts = triCount > 0 ? [triCount] : [];
  } else {
    const sortedBodies = [...bodies].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const combined = combineMeshesToStl(sortedBodies, `barocss-cad ${stlHeaderStem}`);
    stlBytes = combined.bytes;
    bodyKeys = combined.bodyKeys;
    bodyTriangleCounts = combined.bodyTriangleCounts;
  }
  const triangles = stlBytes.byteLength >= 84
    ? new DataView(stlBytes.buffer, stlBytes.byteOffset, stlBytes.byteLength).getUint32(80, true)
    : 0;
  return { bytes: stlBytes, bodyKeys, triangles, bodyTriangleCounts };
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
    if (!options.preEvaluated) {
      const evaluated = evaluateDoc(doc, 0, 8, false);
      if (!evaluated.ok) {
        throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
      }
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
    const { bytes: stlBytes, bodyKeys, triangles: triangleCount, bodyTriangleCounts } = buildDocumentStlBytes(doc, {
      ...(options.body ? { body: options.body } : {}),
      ...(options.name ? { name: options.name } : {}),
      ...(options.preEvaluated ? { preEvaluated: options.preEvaluated } : {}),
    });
    const meshValidation = validateBinaryStlMesh(stlBytes, {
      policy: meshPolicy,
      ...(bodyTriangleCounts.length > 1 ? { bodyTriangleCounts } : {}),
    });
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
    let glbBodies: readonly BodyResult[];
    if (options.preEvaluated) {
      glbBodies = options.preEvaluated.bodies;
    } else {
      const evaluated = evaluateDoc(doc, 0, 8, false);
      if (!evaluated.ok) {
        throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
      }
      glbBodies = evaluated.bodies;
    }
    const meshPolicy = resolveMeshValidationMode('glb', options.meshValidationMode);
    const targetBodies = options.body
      ? glbBodies.filter(b => b.key === options.body)
      : glbBodies;
    if (options.body && targetBodies.length === 0) {
      throw new CliRefusalError({
        code: 'NO_BODY',
        message: `Body "${options.body}" not found. Available bodies: ${glbBodies.map(b => b.key).join(', ')}.`,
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

  if (format === 'png') {
    const { theme, ssaa, explode, azimuthRad, elevationRad } = validateStudioRenderOptions(options);
    const width = options.width ?? 1280;
    const height = options.height ?? 720;
    if (!Number.isInteger(width) || width < 32 || width > 4096 || !Number.isInteger(height) || height < 32 || height > 4096) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: `Invalid dimensions ${String(width)}x${String(height)}. Expected integers in 32..4096.`,
      });
    }
    const collected = collectStudioPreviewMeshes(doc, options.body);
    const rendered = renderStudioPreviewRgba(collected.meshes, {
      width,
      height,
      ssaa,
      theme,
      explode,
      ...(azimuthRad !== undefined ? { azimuth: azimuthRad } : {}),
      ...(elevationRad !== undefined ? { elevation: elevationRad } : {}),
    });
    const pngBytes = encodeRgbaToPngSync(rendered.rgba, rendered.width, rendered.height);
    const written = writeAtomicBytes(safeOut, pngBytes);
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format: 'png',
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: {
        renderer: 'arena-studio-pbr-v1',
        width: rendered.width,
        height: rendered.height,
        ssaa,
        theme,
        explode,
        triangles: rendered.triangles,
        visiblePixels: rendered.visiblePixels,
        bodyKeys: collected.bodyKeys,
      },
    };
  }

  if (format === 'turntable') {
    const { theme, ssaa, explode, azimuthRad, elevationRad } = validateStudioRenderOptions(options);
    const isMp4 = extname(safeOut).toLowerCase() === '.mp4';
    const frames = options.frames ?? (isMp4 ? 36 : 8);
    if (!Number.isInteger(frames) || frames < 2 || frames > 120) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: `Invalid turntable frames "${String(options.frames)}". Expected an integer in 2..120.`,
      });
    }
    const frameWidth = options.width ?? (isMp4 ? 640 : 480);
    const frameHeight = options.height ?? (isMp4 ? 480 : 360);
    if (!Number.isInteger(frameWidth) || frameWidth < 32 || frameWidth > 4096 || !Number.isInteger(frameHeight) || frameHeight < 32 || frameHeight > 4096) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: `Invalid turntable frame dimensions ${String(frameWidth)}x${String(frameHeight)}. Expected integers in 32..4096.`,
      });
    }
    const collected = collectStudioPreviewMeshes(doc, options.body);

    if (isMp4) {
      // H.264 yuv420p requires even pixel dimensions
      const evenW = frameWidth & ~1;
      const evenH = frameHeight & ~1;
      const fps = options.fps ?? 24;
      if (!Number.isInteger(fps) || fps < 1 || fps > 60) {
        throw new CliRefusalError({ code: 'VALUE', message: 'Turntable fps must be an integer in 1..60.' });
      }
      const probe = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
      if (probe.error || probe.status !== 0) {
        throw new CliRefusalError({
          code: 'FFMPEG_UNAVAILABLE',
          message: 'ffmpeg is required on PATH when exporting --format turntable to an .mp4 file. Use a .png output path for zero-dependency contact-sheet output.',
        });
      }
      const renderer = new ArenaStudioRenderer(evenW, evenH, ssaa);
      const frameBytes = evenW * evenH * 4;
      const rawVideo = new Uint8Array(frames * frameBytes);
      const startAz = azimuthRad ?? -Math.PI * 0.28;
      for (let f = 0; f < frames; f++) {
        const az = startAz + (Math.PI * 2 * f) / frames;
        const frame = renderer.render(
          collected.meshes,
          {
            theme,
            azimuth: az,
            ...(elevationRad !== undefined ? { elevation: elevationRad } : {}),
            explode,
          },
          false,
        );
        rawVideo.set(
          new Uint8Array(frame.rgba.buffer, frame.rgba.byteOffset, frame.rgba.byteLength),
          f * frameBytes,
        );
      }
      const scratchDir = mkdtempSync(join(tmpdir(), 'barocss-turntable-'));
      const tmpMp4 = join(scratchDir, 'turntable.mp4');
      try {
        const enc = spawnSync(
          'ffmpeg',
          [
            '-y',
            '-f', 'rawvideo',
            '-pix_fmt', 'rgba',
            '-s', `${evenW}x${evenH}`,
            '-r', String(fps),
            '-i', 'pipe:0',
            '-an',
            '-c:v', 'libx264',
            '-pix_fmt', 'yuv420p',
            '-movflags', '+faststart',
            tmpMp4,
          ],
          { input: rawVideo, maxBuffer: 64 * 1024 * 1024 },
        );
        if (enc.error || enc.status !== 0) {
          throw new CliRefusalError({
            code: 'EXPORT_FAILED',
            message: `ffmpeg H.264 encoding failed: ${enc.stderr ? Buffer.from(enc.stderr).toString('utf8').slice(-400) : String(enc.error ?? enc.status)}`,
          });
        }
        const mp4Bytes = new Uint8Array(readFileSync(tmpMp4));
        const written = writeAtomicBytes(safeOut, mp4Bytes);
        return {
          schema: 'barocss-cad-export',
          version: 1,
          ok: true,
          format: 'turntable',
          out: written.path,
          bytes: written.bytes,
          sha256: written.sha256,
          metadata: {
            renderer: 'arena-studio-pbr-v1',
            container: 'mp4',
            width: evenW,
            height: evenH,
            frames,
            fps,
            ssaa,
            theme,
            explode,
            triangles: collected.triangles,
            bodyKeys: collected.bodyKeys,
          },
        };
      } finally {
        rmSync(scratchDir, { recursive: true, force: true });
      }
    }

    const strip = renderStudioTurntableStripRgba(collected.meshes, {
      width: frameWidth,
      height: frameHeight,
      frames,
      ssaa,
      theme,
      explode,
      ...(azimuthRad !== undefined ? { startAzimuth: azimuthRad } : {}),
      ...(elevationRad !== undefined ? { elevation: elevationRad } : {}),
    });
    const pngBytes = encodeRgbaToPngSync(strip.rgba, strip.width, strip.height);
    const written = writeAtomicBytes(safeOut, pngBytes);
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format: 'turntable',
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: {
        renderer: 'arena-studio-pbr-v1',
        container: 'png-contact-sheet',
        width: strip.width,
        height: strip.height,
        frameWidth: strip.frameWidth,
        frameHeight: strip.frameHeight,
        frames: strip.frames,
        columns: strip.columns,
        rows: strip.rows,
        ssaa,
        theme,
        explode,
        triangles: strip.triangles,
        bodyKeys: collected.bodyKeys,
      },
    };
  }

  if (format === 'usd') {
    const collisionMode = validateCliCollisionMode(options.collisionMode);
    const solved = solveDoc(doc);
    const baseEv = doc.nodes.length ? evaluateDoc(doc, 0, 8, false) : null;
    const baseBodies: readonly BodyResult[] = baseEv && baseEv.ok ? baseEv.bodies : [];
    const partsMap = new Map<string, readonly BodyResult[]>();
    for (const inst of solved.doc.instances ?? []) {
      const cut = cutDocOf(inst, solved.doc);
      const r = cut.nodes.length ? evaluateDoc(cut, 0, 8, false) : null;
      partsMap.set(inst.id, r && r.ok ? r.bodies : []);
    }
    const gearsOf = (bs: readonly BodyResult[]) => bs.flatMap(b => (b.gear ? [b.gear] : []));
    const gears = new Map([[BASE, gearsOf(baseBodies)]]);
    for (const inst of solved.doc.instances ?? []) {
      gears.set(inst.id, gearsOf(partsMap.get(inst.id) ?? []));
    }
    const baseHasSolid = baseBodies.length > 0 ? baseBodies.some(b => b.volume !== null && b.volume > 0) : undefined;
    const tree = jointTreeOf(
      solved.doc,
      { instances: solved.doc.instances ?? [], problems: solved.problems },
      tablesFor(solved.doc),
      p => gears.get(p) ?? [],
      { baseHasSolid },
    );
    const view = { doc, bodies: baseBodies, parts: partsMap };
    const usdRes = exportUsd(
      tree,
      partsOf(view),
      docName,
      [],
      collisionMode ? { collisionMode } : undefined,
    );
    if (!usdRes.ok) {
      throw new CliRefusalError({
        code: usdRes.refusals[0]?.code ?? 'ROBOT_USD_EXPORT_REFUSED',
        message: `USD export refused: ${usdRes.refusals.map(r => `[${r.code}] ${r.message}`).join(' ')}`,
      });
    }
    const written = writeAtomicBytes(safeOut, Buffer.from(usdRes.usda, 'utf8'));
    const collisionPrimCount = (usdRes.usda.match(/PhysicsCollisionAPI/g) ?? []).length;
    const multiConvexHullCount = (usdRes.usda.match(/def Mesh "collision_\d+"/g) ?? []).length;
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format: 'usd',
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: {
        collisionMode: collisionMode ?? 'convex_hull',
        linkCount: Object.keys(usdRes.names.links).length,
        jointCount: Object.keys(usdRes.names.joints).length,
        collisionPrimCount,
        multiConvexHullCount,
        notes: usdRes.notes,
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
