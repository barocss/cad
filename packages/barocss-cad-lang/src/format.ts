// Official BaroCSS Code-CAD (.codecad) file format contract, header validator, and structured syntax errors (#4064).

/** Canonical file extension for BaroCSS Code-CAD source files. */
export const CODECAD_FILE_EXTENSION = '.codecad' as const;

/** Canonical MIME / media type for BaroCSS Code-CAD UTF-8 source files. */
export const CODECAD_MEDIA_TYPE = 'text/x-barocss-codecad' as const;

/** Current BaroCSS Code-CAD language format major version. */
export const CODECAD_FORMAT_VERSION = 1 as const;

/** Versions accepted by this `@barocss/cad-lang` parser. */
export const SUPPORTED_CODECAD_VERSIONS = Object.freeze([1] as const);

/** Supported physical length units for BaroCSS Code-CAD v1. */
export type CodeCadUnit = 'mm';

/** Canonical default unit for BaroCSS Code-CAD v1 documents. */
export const CODECAD_DEFAULT_UNIT: CodeCadUnit = 'mm';

/** Units accepted by this `@barocss/cad-lang` parser. */
export const SUPPORTED_CODECAD_UNITS = Object.freeze(['mm'] as const satisfies readonly CodeCadUnit[]);

/** Machine-readable format descriptor for CLI/MCP/documentation registries. */
export const CODECAD_FORMAT_SPEC = Object.freeze({
  name: 'BaroCSS Code-CAD',
  packageName: '@barocss/cad-lang',
  extension: CODECAD_FILE_EXTENSION,
  mediaType: CODECAD_MEDIA_TYPE,
  version: CODECAD_FORMAT_VERSION,
  supportedVersions: SUPPORTED_CODECAD_VERSIONS,
  defaultUnit: CODECAD_DEFAULT_UNIT,
  supportedUnits: SUPPORTED_CODECAD_UNITS,
  headerExample: '// BaroCSS Code-CAD v1 (units: mm)',
  headerlessPolicy: 'defaults-to-v1-mm',
} as const);

/** Structured diagnostic codes emitted by `CodeCadSyntaxError`. */
export type CodeCadErrorCode =
  | 'CODECAD_SYNTAX_ERROR'
  | 'CODECAD_UNSUPPORTED_VERSION'
  | 'CODECAD_UNSUPPORTED_UNIT'
  | 'CODECAD_INVALID_HEADER'
  | 'CODECAD_MISSING_HEADER'
  | 'CODECAD_UNSUPPORTED_DOC_FIELDS';

/**
 * Structured parse/format error carrying exact 1-based `{ line, column }` location
 * and a stable machine-readable `code`.
 */
export class CodeCadSyntaxError extends Error {
  readonly code: CodeCadErrorCode;
  readonly line: number;
  readonly column: number;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    message: string,
    line: number,
    column: number,
    code: CodeCadErrorCode = 'CODECAD_SYNTAX_ERROR',
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(`Code-CAD syntax error at ${line}:${column}: ${message}`);
    this.name = 'CodeCadSyntaxError';
    this.code = code;
    this.line = line;
    this.column = column;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

/** Parsed header metadata returned by `parseCodeCadHeader`. */
export interface CodeCadHeader {
  readonly version: typeof CODECAD_FORMAT_VERSION;
  readonly units: CodeCadUnit;
  readonly hasHeader: boolean;
  readonly headerLine: number | null;
}

/** Options controlling header validation in `parseCodeCadHeader` and `codeCadToStudioDoc`. */
export interface ParseCodeCadHeaderOptions {
  /**
   * When `true`, reject files lacking an explicit `// BaroCSS Code-CAD v1 (units: mm)` header
   * with `CODECAD_MISSING_HEADER`. Defaults to `false` (headerless snippets default to v1 / mm).
   */
  readonly requireHeader?: boolean;
}

const HEADER_DIRECTIVE_RE = /^(\/\/\s*BaroCSS\s+Code-CAD\b)(.*)$/i;
const VERSION_TOKEN_RE = /^\s*v(\d+(?:\.\d+)*)\b(.*)$/i;
const UNITS_CLAUSE_RE = /^\s*\(\s*units\s*:\s*([A-Za-z0-9_/-]+)\s*\)\s*$/i;

/** Format the canonical BaroCSS Code-CAD v1 file header line. */
export function formatCodeCadHeader(units: CodeCadUnit = CODECAD_DEFAULT_UNIT): string {
  if (!(SUPPORTED_CODECAD_UNITS as readonly string[]).includes(units)) {
    throw new CodeCadSyntaxError(
      `Unsupported BaroCSS Code-CAD unit "${String(units)}" (supported: ${SUPPORTED_CODECAD_UNITS.join(', ')})`,
      1,
      1,
      'CODECAD_UNSUPPORTED_UNIT',
      { unit: String(units), supportedUnits: [...SUPPORTED_CODECAD_UNITS] },
    );
  }
  return `// BaroCSS Code-CAD v${CODECAD_FORMAT_VERSION} (units: ${units})`;
}

/**
 * Parse and validate the BaroCSS Code-CAD file header (`// BaroCSS Code-CAD v1 (units: mm)`).
 *
 * Contract:
 * - Scans leading blank lines and `//` comments before the first non-comment statement.
 * - If a `// BaroCSS Code-CAD ...` header directive is found:
 *   - Rejects missing/malformed version syntax (`CODECAD_INVALID_HEADER`).
 *   - Rejects unsupported versions such as `v2`, `v0`, or `v1.1` (`CODECAD_UNSUPPORTED_VERSION`).
 *   - Rejects unsupported units such as `(units: in)` (`CODECAD_UNSUPPORTED_UNIT`).
 *   - Rejects duplicate header directives (`CODECAD_INVALID_HEADER`).
 * - If no header directive is present:
 *   - When `options.requireHeader === true`, throws `CODECAD_MISSING_HEADER` at `1:1`.
 *   - Otherwise returns `{ version: 1, units: 'mm', hasHeader: false, headerLine: null }`.
 */
export function parseCodeCadHeader(
  source: string,
  options: ParseCodeCadHeaderOptions = {},
): CodeCadHeader {
  const clean = source.startsWith('\uFEFF') ? source.slice(1) : source;
  const lines = clean.split(/\r?\n/);

  let parsed: CodeCadHeader | null = null;
  let inBlockComment = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const lineNo = i + 1;
    let cursor = 0;

    if (inBlockComment) {
      const endIdx = rawLine.indexOf('*/');
      if (endIdx === -1) continue;
      inBlockComment = false;
      cursor = endIdx + 2;
    }

    // Consume any leading whitespace and single-line `/* ... */` comments on this line.
    let reachedCode = false;
    while (cursor < rawLine.length) {
      while (cursor < rawLine.length && (rawLine[cursor] === ' ' || rawLine[cursor] === '\t' || rawLine[cursor] === '\r')) {
        cursor++;
      }
      if (cursor >= rawLine.length) break;
      if (rawLine[cursor] === '/' && rawLine[cursor + 1] === '*') {
        const endIdx = rawLine.indexOf('*/', cursor + 2);
        if (endIdx === -1) {
          inBlockComment = true;
          cursor = rawLine.length;
          break;
        }
        cursor = endIdx + 2;
        continue;
      }
      if (rawLine[cursor] === '/' && rawLine[cursor + 1] === '/') {
        break;
      }
      reachedCode = true;
      break;
    }

    if (reachedCode) {
      // First statement reached; stop scanning for file headers.
      break;
    }
    if (cursor >= rawLine.length) continue;

    const commentSlice = rawLine.slice(cursor).trimEnd();
    const match = HEADER_DIRECTIVE_RE.exec(commentSlice);
    if (!match) continue;

    const indent = cursor;
    if (parsed !== null) {
      throw new CodeCadSyntaxError(
        `Duplicate BaroCSS Code-CAD header directive (first declared at line ${parsed.headerLine})`,
        lineNo,
        indent + 1,
        'CODECAD_INVALID_HEADER',
        { firstHeaderLine: parsed.headerLine },
      );
    }

    const prefix = match[1];
    const remainder = match[2];
    const remainderCol = indent + prefix.length + 1;

    const versionMatch = VERSION_TOKEN_RE.exec(remainder);
    if (!versionMatch) {
      throw new CodeCadSyntaxError(
        `Invalid BaroCSS Code-CAD header: expected version token "v${CODECAD_FORMAT_VERSION}" (e.g. "${CODECAD_FORMAT_SPEC.headerExample}")`,
        lineNo,
        remainderCol,
        'CODECAD_INVALID_HEADER',
        { expectedHeader: CODECAD_FORMAT_SPEC.headerExample },
      );
    }

    const rawVersion = versionMatch[1];
    const vOffset = remainder.search(/v/i);
    const versionCol = remainderCol + (vOffset >= 0 ? vOffset : 0);
    const isCanonicalInt = /^[1-9]\d*$/.test(rawVersion);
    const numericVersion = isCanonicalInt ? Number(rawVersion) : Number.NaN;
    if (!Number.isInteger(numericVersion) || !(SUPPORTED_CODECAD_VERSIONS as readonly number[]).includes(numericVersion)) {
      throw new CodeCadSyntaxError(
        `Unsupported BaroCSS Code-CAD version "v${rawVersion}" (supported: ${SUPPORTED_CODECAD_VERSIONS.map(v => `v${v}`).join(', ')})`,
        lineNo,
        versionCol,
        'CODECAD_UNSUPPORTED_VERSION',
        { version: rawVersion, supportedVersions: [...SUPPORTED_CODECAD_VERSIONS] },
      );
    }

    const afterVersion = versionMatch[2];
    const afterVersionOffset = remainder.length - afterVersion.length;
    let units: CodeCadUnit = CODECAD_DEFAULT_UNIT;

    if (afterVersion.trim().length > 0) {
      const unitsMatch = UNITS_CLAUSE_RE.exec(afterVersion);
      if (!unitsMatch) {
        const clauseLead = afterVersion.length - afterVersion.trimStart().length;
        throw new CodeCadSyntaxError(
          `Invalid BaroCSS Code-CAD header clause "${afterVersion.trim()}" (expected "(units: mm)")`,
          lineNo,
          remainderCol + afterVersionOffset + clauseLead,
          'CODECAD_INVALID_HEADER',
          { clause: afterVersion.trim(), expectedHeader: CODECAD_FORMAT_SPEC.headerExample },
        );
      }

      const rawUnit = unitsMatch[1].toLowerCase();
      const unitIdx = afterVersion.toLowerCase().indexOf(rawUnit, afterVersion.toLowerCase().indexOf(':'));
      const unitCol = remainderCol + afterVersionOffset + (unitIdx >= 0 ? unitIdx : 0);
      if (!(SUPPORTED_CODECAD_UNITS as readonly string[]).includes(rawUnit)) {
        throw new CodeCadSyntaxError(
          `Unsupported BaroCSS Code-CAD unit "${unitsMatch[1]}" (supported: ${SUPPORTED_CODECAD_UNITS.join(', ')})`,
          lineNo,
          unitCol,
          'CODECAD_UNSUPPORTED_UNIT',
          { unit: unitsMatch[1], supportedUnits: [...SUPPORTED_CODECAD_UNITS] },
        );
      }
      units = rawUnit as CodeCadUnit;
    }

    parsed = {
      version: CODECAD_FORMAT_VERSION,
      units,
      hasHeader: true,
      headerLine: lineNo,
    };
  }

  if (parsed) return parsed;

  if (options.requireHeader === true) {
    throw new CodeCadSyntaxError(
      `Missing BaroCSS Code-CAD header (expected "${CODECAD_FORMAT_SPEC.headerExample}")`,
      1,
      1,
      'CODECAD_MISSING_HEADER',
      { expectedHeader: CODECAD_FORMAT_SPEC.headerExample },
    );
  }

  return {
    version: CODECAD_FORMAT_VERSION,
    units: CODECAD_DEFAULT_UNIT,
    hasHeader: false,
    headerLine: null,
  };
}
