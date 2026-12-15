// Batch Configuration Variant Exporter (`export-variants`) for CLI & MCP (#3872).
// Iterates selected configuration rows, evaluates geometry/physical metrics, exports step/stl/3mf/dxf/pdf/glb/svg
// with `{design}_{configName}_{rowId}.{ext}` templates, and writes deterministic `manifest.json` + `variants.csv`.
import { mkdirSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  DEFAULT_VARIANT_FILENAME_TEMPLATE,
  VARIANT_EXPORT_FORMATS,
  VARIANT_MANIFEST_SCHEMA,
  evaluateVariantRow,
  formatVariantFilename,
  formatVariantsCsv,
  sanitizeVariantToken,
  selectVariantRows,
  type VariantArtifactEntry,
  type VariantBatchManifest,
  type VariantExportFormat,
  type VariantFailedFeature,
  type VariantReportEntry,
} from '@barocss/cad-model/api/batchVariants';
import { threeMfModelOf } from '@barocss/cad-model/print/export3mf';
import { write3mf } from '@barocss/cad-model/print/threemf';
import {
  exportDocument,
  type ExportFormat,
  type ExportVerifyMode,
} from './export.ts';
import { CliRefusalError, writeAtomicBytes } from './refusal.ts';

const DETERMINISTIC_TIMESTAMP = '1970-01-01T00:00:00Z';
const DETERMINISTIC_DATE = new Date(DETERMINISTIC_TIMESTAMP);
const VALID_VARIANT_FORMAT_SET = new Set<string>(VARIANT_EXPORT_FORMATS);

export {
  DEFAULT_VARIANT_FILENAME_TEMPLATE,
  VARIANT_EXPORT_FORMATS,
  VARIANT_MANIFEST_SCHEMA,
  type VariantArtifactEntry,
  type VariantBatchManifest,
  type VariantExportFormat,
  type VariantFailedFeature,
  type VariantReportEntry,
};

export interface ExportVariantsOptions {
  /** Output directory where per-variant artifacts, `manifest.json`, and `variants.csv` are written. */
  readonly outDir: string;
  /** Formats to export for every selected variant (default: `['step']`). */
  readonly formats?: readonly VariantExportFormat[];
  /** Optional explicit list of configuration `rowId`, `id`, or `name` selectors. */
  readonly rowIds?: readonly string[];
  /** Optional case-insensitive substring filter over `rowId`, `id`, `name`, `partNumber`. */
  readonly filter?: string;
  /** Filename template (default: `'{design}_{configName}_{rowId}.{ext}'`). */
  readonly template?: string;
  /** Design stem for `{design}` token (default: derived from document title or `'part'`). */
  readonly design?: string;
  /** Stop immediately on the first failed variant (default: `false`). */
  readonly failFast?: boolean;
  /** Write `manifest.json` inside `outDir` (default: `true`). */
  readonly writeManifest?: boolean;
  /** Write `variants.csv` inside `outDir` (default: `true`). */
  readonly writeCsv?: boolean;
  /** Enable STEP self cross-validation (default: `true`). */
  readonly verify?: boolean;
  /** STEP verification mode (`'refuse' | 'warn'`, default: `'refuse'`). */
  readonly verifyMode?: ExportVerifyMode;
  /** Optional tessellation quality for evaluation (default: `8`). */
  readonly quality?: number;
}

export function parseVariantExportFormats(raw: readonly string[] | string | undefined): readonly VariantExportFormat[] {
  if (raw === undefined) return ['step'];
  const tokens = (Array.isArray(raw) ? raw : [raw])
    .flatMap(entry => String(entry).split(','))
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `export-variants requires at least one format (${VARIANT_EXPORT_FORMATS.join(', ')}).`,
    });
  }
  const unique: VariantExportFormat[] = [];
  const seen = new Set<string>();
  for (const fmt of tokens) {
    if (!VALID_VARIANT_FORMAT_SET.has(fmt)) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: `Unsupported variant export format '${fmt}'. Expected one of: ${VARIANT_EXPORT_FORMATS.join(', ')}.`,
      });
    }
    if (!seen.has(fmt)) {
      seen.add(fmt);
      unique.push(fmt as VariantExportFormat);
    }
  }
  return unique;
}

function makeDeterministicUuidGenerator(seed: string): () => string {
  let seq = 1;
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const prefix = hash.toString(16).padStart(8, '0');
  return () => {
    const n = (seq++).toString(16).padStart(12, '0');
    return `${prefix}-3872-4000-8000-${n}`;
  };
}

function ensureInsideDir(dirAbs: string, filename: string): string {
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `Unsafe output filename '${filename}' resolved from template.`,
    });
  }
  const target = resolve(dirAbs, filename);
  const rel = relative(dirAbs, target);
  const basePrefix = dirAbs.endsWith(sep) || dirAbs.endsWith('/') || dirAbs.endsWith('\\')
    ? dirAbs
    : `${dirAbs}${sep}`;
  if (
    target === dirAbs
    || !rel
    || rel.startsWith('..')
    || isAbsolute(rel)
    || !target.startsWith(basePrefix)
    || basename(target) !== filename
  ) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `Resolved output path '${target}' escapes output directory '${dirAbs}'.`,
    });
  }
  return target;
}

/**
 * Exports all (or filtered) configuration rows of `doc` into `options.outDir` across all requested formats
 * (`step`, `stl`, `3mf`, `dxf`, `pdf`, `glb`, `svg`) and writes deterministic `manifest.json` and `variants.csv`.
 */
export async function exportVariants(
  doc: StudioDoc,
  options: ExportVariantsOptions,
): Promise<VariantBatchManifest> {
  if (!options || typeof options.outDir !== 'string' || !options.outDir.trim()) {
    throw new CliRefusalError({ code: 'VALUE', message: 'export-variants requires a non-empty outDir.' });
  }
  if (options.rowIds !== undefined) {
    const cleanedRowIds = options.rowIds.map(s => (typeof s === 'string' ? s.trim() : '')).filter(Boolean);
    if (cleanedRowIds.length === 0) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: 'export-variants `rowIds` must contain at least one non-empty configuration selector.',
      });
    }
  }
  if (options.verifyMode !== undefined && options.verifyMode !== 'refuse' && options.verifyMode !== 'warn') {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `export-variants verifyMode must be "refuse" or "warn" (got ${JSON.stringify(options.verifyMode)}).`,
    });
  }
  const formats = parseVariantExportFormats(options.formats);
  const template = (options.template ?? DEFAULT_VARIANT_FILENAME_TEMPLATE).trim() || DEFAULT_VARIANT_FILENAME_TEMPLATE;
  const design = sanitizeVariantToken(
    options.design ?? doc.drawing?.title ?? 'part',
    'part',
  );
  const quality = options.quality ?? 8;
  if (!Number.isInteger(quality) || quality < 1 || quality > 64) {
    throw new CliRefusalError({ code: 'VALUE', message: `quality must be an integer in [1, 64] (got ${String(quality)}).` });
  }

  let rows;
  try {
    rows = selectVariantRows(doc, {
      ...(options.rowIds ? { rowIds: options.rowIds } : {}),
      ...(options.filter ? { filter: options.filter } : {}),
    });
  } catch (err) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: err instanceof Error ? err.message : String(err),
    });
  }

  if (rows.length === 0) {
    throw new CliRefusalError({
      code: 'NO_CONFIGURATIONS',
      message: 'No matching configuration rows found to export.',
    });
  }

  // Validate template syntax upfront before creating any files
  try {
    formatVariantFilename(template, {
      design,
      configName: rows[0].name,
      configId: rows[0].id,
      rowId: rows[0].rowId ?? rows[0].id,
      partNumber: rows[0].partNumber,
      ext: formats[0],
      index: 0,
    });
  } catch (err) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: err instanceof Error ? err.message : String(err),
    });
  }

  const outDirAbs = resolve(options.outDir);
  mkdirSync(outDirAbs, { recursive: true });

  const usedFilenames = new Set<string>();
  const variants: VariantReportEntry[] = [];
  let passedCount = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const evaluated = evaluateVariantRow(doc, row, quality);
    const failedFeatures: VariantFailedFeature[] = [...evaluated.metrics.failedFeatures];
    const artifacts: VariantArtifactEntry[] = [];
    let variantOk = evaluated.metrics.ok;

    if (variantOk) {
      for (const fmt of formats) {
        let filename = formatVariantFilename(template, {
          design,
          configName: evaluated.metrics.name,
          configId: evaluated.metrics.id,
          rowId: evaluated.metrics.rowId,
          partNumber: evaluated.metrics.partNumber,
          ext: fmt,
          index: i,
        });
        if (usedFilenames.has(filename.toLowerCase())) {
          const stem = filename.slice(0, -(fmt.length + 1));
          const safeRow = sanitizeVariantToken(evaluated.metrics.rowId, String(i + 1));
          let candidate = `${stem}_${safeRow}.${fmt}`;
          let dupSeq = 2;
          while (usedFilenames.has(candidate.toLowerCase())) {
            candidate = `${stem}_${safeRow}_${dupSeq++}.${fmt}`;
          }
          filename = candidate;
        }
        usedFilenames.add(filename.toLowerCase());
        const outPath = ensureInsideDir(outDirAbs, filename);

        try {
          if (fmt === '3mf') {
            const title = `${design}_${evaluated.metrics.name}`;
            const modelOrErr = threeMfModelOf(
              evaluated.doc,
              [{ doc: evaluated.doc, bodies: evaluated.bodies }],
              title,
            );
            if (typeof modelOrErr === 'string') {
              throw new CliRefusalError({ code: 'EXPORT_3MF_FAILED', message: modelOrErr });
            }
            const packed = await write3mf({
              ...modelOrErr,
              uuid: makeDeterministicUuidGenerator(`${design}:${evaluated.metrics.rowId}:${i}`),
              date: DETERMINISTIC_DATE,
            });
            if ('error' in packed) {
              throw new CliRefusalError({ code: 'EXPORT_3MF_FAILED', message: packed.error });
            }
            const written = writeAtomicBytes(outPath, packed.bytes);
            artifacts.push({
              format: '3mf',
              filename,
              path: written.path,
              bytes: written.bytes,
              sha256: written.sha256,
              metadata: {
                objects: packed.stats.objects,
                triangles: packed.stats.triangles,
                openEdges: packed.stats.openEdges,
              },
            });
          } else {
            const res = exportDocument(evaluated.doc, {
              format: fmt as ExportFormat,
              out: outPath,
              name: `${design}_${evaluated.metrics.name}`,
              timestamp: DETERMINISTIC_TIMESTAMP,
              verify: options.verify,
              verifyMode: options.verifyMode,
            });
            artifacts.push({
              format: fmt,
              filename,
              path: res.out,
              bytes: res.bytes,
              sha256: res.sha256,
              ...(res.metadata ? { metadata: res.metadata } : {}),
            });
          }
        } catch (err) {
          variantOk = false;
          const code = err instanceof CliRefusalError ? err.refusal.code : 'EXPORT_FAILED';
          const message = err instanceof CliRefusalError
            ? err.refusal.message
            : err instanceof Error
              ? err.message
              : String(err);
          failedFeatures.push({ code, message: `[${fmt}] ${message}` });
          if (options.failFast) break;
        }
      }
    }

    if (variantOk) passedCount++;
    variants.push({
      ...evaluated.metrics,
      ok: variantOk,
      status: variantOk ? 'passed' : 'failed',
      failedFeatures,
      artifacts,
    });

    if (!variantOk && options.failFast) break;
  }

  const manifestPath = options.writeManifest !== false ? join(outDirAbs, 'manifest.json') : undefined;
  const csvPath = options.writeCsv !== false ? join(outDirAbs, 'variants.csv') : undefined;

  const manifest: VariantBatchManifest = {
    schema: VARIANT_MANIFEST_SCHEMA,
    version: 1,
    design,
    formats,
    template,
    outDir: outDirAbs,
    ...(manifestPath ? { manifestPath } : {}),
    ...(csvPath ? { csvPath } : {}),
    totalCount: variants.length,
    passedCount,
    failedCount: variants.length - passedCount,
    allPassed: passedCount === variants.length,
    variants,
  };

  if (manifestPath) {
    writeAtomicBytes(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  if (csvPath) {
    writeAtomicBytes(csvPath, formatVariantsCsv(manifest));
  }

  return manifest;
}
