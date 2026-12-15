// Agent-facing Code-CAD DSL transpilation, compilation, safe merge, and semantic diffing (#4065, #4064, #4119).
import {
  CODECAD_CORE_DOC_FIELDS,
  CODECAD_FILE_EXTENSION,
  CODECAD_FORMAT_SPEC,
  CODECAD_FORMAT_VERSION,
  CodeCadSyntaxError,
  codeCadToStudioDoc,
  diffCodeCadDocs,
  extractDocumentMetadata,
  formatCodeCadHeader,
  listDocumentMetadataFields,
  parseCodeCadHeader,
  studioDocToCodeCad,
  type CodeCadDiffReport,
  type CodeCadDocumentFieldsMode,
  type CodeCadEmitOptions,
  type CodeCadHeader,
  type CodeCadParseOptions,
} from '@barocss/cad-lang';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { sha256Text } from '@barocss/cad-model/util/digest';
import { toCliRefusal, type CliRefusal } from './refusal.ts';

export {
  CODECAD_CORE_DOC_FIELDS,
  CODECAD_FILE_EXTENSION,
  CODECAD_FORMAT_SPEC,
  CODECAD_FORMAT_VERSION,
  extractDocumentMetadata,
  formatCodeCadHeader,
  listDocumentMetadataFields,
  parseCodeCadHeader,
  type CodeCadDocumentFieldsMode,
  type CodeCadHeader,
  type CodeCadParseOptions,
};

/** Maximum allowed UTF-8 byte size for Code-CAD DSL source inputs (4 MiB safety cap). */
export const MAX_CODECAD_SOURCE_BYTES = 4 * 1024 * 1024;

export interface ExportCodeCadResult {
  readonly ok: true;
  readonly extension: typeof CODECAD_FILE_EXTENSION;
  readonly code: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly lineCount: number;
  readonly parameterCount: number;
  readonly nodeCount: number;
  readonly outputCount: number;
  readonly documentFieldsMode: CodeCadDocumentFieldsMode;
  readonly preservedDocumentFields: readonly string[];
  readonly omittedDocumentFields: readonly string[];
  readonly warnings: readonly string[];
}

export type CompileCodeCadResult =
  | {
      readonly ok: true;
      readonly doc: StudioDoc;
      readonly sha256: string;
      readonly bytes: number;
      readonly parameterCount: number;
      readonly nodeCount: number;
      readonly outputCount: number;
      readonly documentFields: readonly string[];
    }
  | {
      readonly ok: false;
      readonly refusal: CliRefusal;
    };

export interface CodeCadDiffCliReport extends CodeCadDiffReport {
  readonly schema: 'barocss-cad-codecad-diff';
  readonly version: 1;
  readonly ok: true;
  readonly unifiedDiff: string;
}

/** Build a structured refusal carrying exact `{ line, column }` diagnostics for a `CodeCadSyntaxError`. */
export function codeCadSyntaxRefusal(err: CodeCadSyntaxError): CliRefusal {
  return {
    code: err.code ?? 'CODECAD_SYNTAX_ERROR',
    message: err.message,
    hint: `Fix the Code-CAD DSL issue at line ${err.line}, column ${err.column} and retry (call skill_reference with topic "code-cad" for grammar & format contract).`,
    details: {
      line: err.line,
      column: err.column,
      ...(err.details ?? {}),
    },
  };
}

/** Transpile a `StudioDoc` into deterministic BaroCSS Code-CAD DSL source text with metadata & SHA-256 receipt. */
export function exportDocToCodeCad(
  doc: StudioDoc,
  options: CodeCadEmitOptions = {},
): ExportCodeCadResult {
  const documentFieldsMode: CodeCadDocumentFieldsMode = options.documentFields ?? 'preserve';
  const allMetaFields = listDocumentMetadataFields(doc);
  const code = studioDocToCodeCad(doc, { ...options, documentFields: documentFieldsMode });
  const bytes = Buffer.byteLength(code, 'utf8');
  const trimmedLines = code.endsWith('\n') ? code.slice(0, -1).split('\n') : code.split('\n');
  const lineCount = code.length === 0 ? 0 : trimmedLines.length;
  const preservedDocumentFields = documentFieldsMode === 'preserve' ? allMetaFields : [];
  const omittedDocumentFields = documentFieldsMode === 'omit' ? allMetaFields : [];
  const warnings = omittedDocumentFields.length > 0
    ? [
        `Omitted non-timeline document-level fields from Code-CAD export: ${omittedDocumentFields.join(', ')}. `
        + 'Re-export with documentFields: "preserve" (default) or apply with preserveMetadata: true to retain them.',
      ]
    : [];
  return {
    ok: true,
    extension: CODECAD_FILE_EXTENSION,
    code,
    sha256: sha256Text(code),
    bytes,
    lineCount,
    parameterCount: Object.keys(doc.parameters ?? {}).length,
    nodeCount: doc.nodes.length,
    outputCount: Object.keys(doc.outputs ?? {}).length,
    documentFieldsMode,
    preservedDocumentFields,
    omittedDocumentFields,
    warnings,
  };
}

/** Compile BaroCSS Code-CAD DSL text into a `StudioDoc` with structured `{ line, column }` syntax refusals. */
export function compileCodeCadSource(source: string): CompileCodeCadResult {
  if (typeof source !== 'string') {
    return {
      ok: false,
      refusal: {
        code: 'VALUE',
        message: 'Code-CAD `source` must be a UTF-8 string.',
      },
    };
  }
  const bytes = Buffer.byteLength(source, 'utf8');
  if (bytes > MAX_CODECAD_SOURCE_BYTES) {
    return {
      ok: false,
      refusal: {
        code: 'VALUE',
        message: `Code-CAD source exceeds maximum size limit (${bytes} > ${MAX_CODECAD_SOURCE_BYTES} bytes).`,
        details: { bytes, maxBytes: MAX_CODECAD_SOURCE_BYTES },
      },
    };
  }
  try {
    const doc = codeCadToStudioDoc(source);
    return {
      ok: true,
      doc,
      sha256: sha256Text(source),
      bytes,
      parameterCount: Object.keys(doc.parameters).length,
      nodeCount: doc.nodes.length,
      outputCount: Object.keys(doc.outputs).length,
      documentFields: listDocumentMetadataFields(doc),
    };
  } catch (err) {
    if (err instanceof CodeCadSyntaxError) {
      return { ok: false, refusal: codeCadSyntaxRefusal(err) };
    }
    return { ok: false, refusal: toCliRefusal(err, 'CODECAD_COMPILE_FAILED') };
  }
}

/**
 * Apply a compiled Code-CAD document onto an existing `StudioDoc`.
 * When `preserveMetadata` is true (default), retains non-timeline document fields (`render`, `bodies`,
 * `configurations`, `drawing`, `mates`, `instances`, `manufacturingSetups`, `publishedElements`, etc.)
 * from `baseDoc`, overlays any explicit document-level fields decoded from `meta({...})` on `compiledDoc`,
 * and replaces `parameters`, `parameterExpressions`, `nodes`, `outputs`, and `nextId`.
 */
export function mergeCodeCadIntoDoc(
  baseDoc: StudioDoc,
  compiledDoc: StudioDoc,
  preserveMetadata = true,
): StudioDoc {
  if (!preserveMetadata) return compiledDoc;
  const compiledMeta = extractDocumentMetadata(compiledDoc);
  const merged: StudioDoc = {
    ...baseDoc,
    ...compiledMeta,
    parameters: { ...compiledDoc.parameters },
    nodes: [...compiledDoc.nodes],
    outputs: { ...compiledDoc.outputs },
    nextId: compiledDoc.nextId,
  };
  if (compiledDoc.parameterExpressions && Object.keys(compiledDoc.parameterExpressions).length > 0) {
    merged.parameterExpressions = { ...compiledDoc.parameterExpressions };
  } else {
    delete merged.parameterExpressions;
  }
  return merged;
}

/** Return sorted names of document-level metadata fields present on `baseDoc` that are absent on `nextDoc`. */
export function computeDroppedDocumentFields(baseDoc: StudioDoc, nextDoc: StudioDoc): readonly string[] {
  const baseFields = listDocumentMetadataFields(baseDoc);
  if (baseFields.length === 0) return [];
  const nextSet = new Set(listDocumentMetadataFields(nextDoc));
  return baseFields.filter(f => !nextSet.has(f));
}

/** Compute semantic parameter/node diff and unified Code-CAD text diff between two documents. */
export function diffCodeCadDocuments(docA: StudioDoc, docB: StudioDoc): CodeCadDiffCliReport {
  const report = diffCodeCadDocs(docA, docB);
  return {
    schema: 'barocss-cad-codecad-diff',
    version: 1,
    ok: true,
    ...report,
    unifiedDiff: report.unifiedLines.join('\n'),
  };
}
