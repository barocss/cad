import { encodeBinaryStl } from '@barocss/cad';
import { sanitizeExportFileStem } from '@barocss/cad/io';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, exportStudioStep, stlFor, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { meshToStl } from '@barocss/cad-model/engine/stl';
import { drawingInputs } from '@barocss/cad-model/drawing/inputs';
import { issueContext } from '@barocss/cad-model/drawing/issues';
import { buildSheets } from '@barocss/cad-model/drawing/sheetSet';
import { forSheet, sheetCount, sheetName } from '@barocss/cad-model/drawing/sheets';
import { readDrawing } from '@barocss/cad-model/drawing/types';
import { sheetDxf } from '@barocss/cad-model/io/dxf';
import { pdfMissing, sheetsPdf } from '@barocss/cad-model/io/pdf';
import { sheetSvg } from '@barocss/cad-model/io/svg';
import { basename, dirname, extname, join } from 'node:path';
import { encodeBodiesGlb } from './glb.ts';
import { CliRefusalError, toCliRefusal, writeAtomicBytes } from './refusal.ts';

export const EXPORT_FORMATS = ['step', 'stl', 'glb', 'svg', 'dxf', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface ExportOptions {
  format: ExportFormat;
  out: string;
  body?: string;
  sheet?: number;
  name?: string;
  timestamp?: string;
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

const DETERMINISTIC_STEP_TIMESTAMP = '1970-01-01T00:00:00Z';

function combineMeshesToStl(bodies: readonly BodyResult[], header: string): Uint8Array {
  const valid = bodies.filter(b => b.mesh.positions.length >= 9 && b.mesh.indices.length >= 3);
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

/** Exports an evaluated `StudioDoc` to STEP, STL, GLB, SVG, DXF, or PDF cleanly and atomically. */
export function exportDocument(doc: StudioDoc, options: ExportOptions): ExportResult {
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
    const step = exportStudioStep(doc, {
      name: docName,
      timestamp: options.timestamp ?? DETERMINISTIC_STEP_TIMESTAMP,
    });
    const written = writeAtomicBytes(safeOut, step.text);
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format,
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: {
        scope: step.scope,
        ...(step.omitted?.length ? { omitted: step.omitted } : {}),
      },
    };
  }

  if (format === 'stl') {
    const evaluated = evaluateDoc(doc, 0, 8, false);
    if (!evaluated.ok) {
      throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
    }
    if (evaluated.bodies.length === 0) {
      throw new CliRefusalError({ code: 'NO_BODY', message: 'There is no evaluated body to export to STL.' });
    }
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
      stlBytes = combineMeshesToStl(evaluated.bodies, `barocss-cad ${docName}`);
      bodyKeys = evaluated.bodies.map(b => b.key);
    }
    const triangleCount = stlBytes.byteLength >= 84
      ? new DataView(stlBytes.buffer, stlBytes.byteOffset, stlBytes.byteLength).getUint32(80, true)
      : 0;
    const written = writeAtomicBytes(safeOut, stlBytes);
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format,
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: { bodyKeys, triangles: triangleCount },
    };
  }

  if (format === 'glb') {
    const evaluated = evaluateDoc(doc, 0, 8, false);
    if (!evaluated.ok) {
      throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
    }
    const targetBodies = options.body
      ? evaluated.bodies.filter(b => b.key === options.body)
      : evaluated.bodies;
    if (options.body && targetBodies.length === 0) {
      throw new CliRefusalError({
        code: 'NO_BODY',
        message: `Body "${options.body}" not found. Available bodies: ${evaluated.bodies.map(b => b.key).join(', ')}.`,
      });
    }
    const glb = encodeBodiesGlb(targetBodies, doc, docName);
    const written = writeAtomicBytes(safeOut, glb);
    return {
      schema: 'barocss-cad-export',
      version: 1,
      ok: true,
      format,
      out: written.path,
      bytes: written.bytes,
      sha256: written.sha256,
      metadata: {
        bodyKeys: targetBodies.map(b => b.key),
        units: 'm',
      },
    };
  }

  // 2D drawing exports: svg | dxf | pdf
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
