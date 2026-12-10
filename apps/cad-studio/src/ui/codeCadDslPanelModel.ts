import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  CodeCadSyntaxError,
  codeCadToStudioDoc,
  diffCodeCadDocs,
  studioDocToCodeCad,
  type CodeCadDiffReport,
} from '@barocss/cad-model/engine';

export interface CodeCadParseOk {
  readonly ok: true;
  readonly doc: StudioDoc;
  readonly diff: CodeCadDiffReport;
}

export interface CodeCadParseFail {
  readonly ok: false;
  readonly message: string;
  readonly line: number | null;
  readonly column: number | null;
}

export type CodeCadParseResult = CodeCadParseOk | CodeCadParseFail;

export const CODE_CAD_TEMPLATE_SNIPPETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly source: string;
}[] = [
  {
    id: 'flange-plate',
    label: 'Parametric Plate',
    source: [
      '// BaroCSS Code-CAD DSL',
      'param L = 80',
      'param W = 48',
      'param T = 10',
      'param R = 6',
      '',
      'const sk = sketch.rectangle({ min: [0, 0], max: [L, W] })',
      'const pad = extrude(sk, { height: T })',
      'const bore = hole(pad, { center: [40, 24], radius: R })',
      'export Body = bore',
    ].join('\n'),
  },
  {
    id: 'stepped-boss',
    label: 'Cylindrical Boss',
    source: [
      '// BaroCSS Code-CAD DSL',
      'param R_BASE = 24',
      'param H_BASE = 12',
      'param R_HOLE = 8',
      '',
      'const sk = sketch.circle({ center: [0, 0], radius: R_BASE })',
      'const disc = extrude(sk, { height: H_BASE })',
      'const bore = hole(disc, { center: [0, 0], radius: R_HOLE })',
      'export Body = bore',
    ].join('\n'),
  },
] as const;

/** Transpile the active StudioDoc into readable Zoo KCL-inspired Code-CAD DSL source. */
export function emitStudioDocCodeCad(doc: StudioDoc): string {
  return studioDocToCodeCad(doc, { includeHeader: true });
}

/** Parse edited Code-CAD DSL text and compute its semantic diff against the current StudioDoc. */
export function parseAndDiffCodeCad(source: string, currentDoc: StudioDoc): CodeCadParseResult {
  try {
    const parsed = codeCadToStudioDoc(source);
    let baselineDoc = currentDoc;
    try {
      baselineDoc = codeCadToStudioDoc(emitStudioDocCodeCad(currentDoc));
    } catch {
      baselineDoc = currentDoc;
    }
    const diff = diffCodeCadDocs(baselineDoc, parsed);
    return { ok: true, doc: parsed, diff };
  } catch (err) {
    if (err instanceof CodeCadSyntaxError) {
      return {
        ok: false,
        message: err.message,
        line: err.line,
        column: err.column,
      };
    }
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      line: null,
      column: null,
    };
  }
}

/** Summarize semantic differences between current viewport doc and edited Code-CAD doc. */
export function summarizeCodeCadDiff(diff: CodeCadDiffReport): string {
  if (diff.identical) return 'In sync with viewport';
  const parts: string[] = [];
  const pCount = diff.addedParameters.length + diff.removedParameters.length + diff.changedParameters.length;
  const nCount = diff.addedNodes.length + diff.removedNodes.length + diff.changedNodes.length;
  if (pCount > 0) parts.push(`${pCount} param${pCount === 1 ? '' : 's'}`);
  if (nCount > 0) parts.push(`${nCount} feature${nCount === 1 ? '' : 's'}`);
  return parts.length > 0 ? `${parts.join(' · ')} changed` : 'Modified';
}
