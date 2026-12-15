// BaroCSS Code-CAD <-> StudioDoc compatibility module (#2192, #4064).
// Canonical standalone language package: `@barocss/cad-lang` (`packages/barocss-cad-lang`).
// Zero-eval recursive-descent lexer & parser with strict v1 header/unit validation, line/column diagnostics,
// symbolic parameter expressions, readable first-class feature builders, lossless fallback, and semantic/text diffing.
import {
  emptyDoc,
  type BodyRef,
  type Dim,
  type ModelNode,
  type StudioDoc,
} from '../doc/types';
import { featureId } from '../doc/ids';
import { syncParameterDrivenExpressions } from '../engine/parameterUsages';

export type CodeCadDocumentFieldsMode = 'preserve' | 'omit' | 'refuse';

export interface CodeCadEmitOptions {
  readonly includeHeader?: boolean;
  readonly documentFields?: CodeCadDocumentFieldsMode;
}

export type CodeCadErrorCode =
  | 'CODECAD_SYNTAX_ERROR'
  | 'CODECAD_UNSUPPORTED_VERSION'
  | 'CODECAD_UNSUPPORTED_UNIT'
  | 'CODECAD_INVALID_HEADER'
  | 'CODECAD_MISSING_HEADER'
  | 'CODECAD_UNSUPPORTED_DOC_FIELDS';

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
    if (details !== undefined) this.details = details;
  }
}

const HEADER_DIRECTIVE_RE = /^(\/\/\s*BaroCSS\s+Code-CAD\b)(.*)$/i;
const VERSION_TOKEN_RE = /^\s*v(\d+(?:\.\d+)*)\b(.*)$/i;
const UNITS_CLAUSE_RE = /^\s*\(\s*units\s*:\s*([A-Za-z0-9_/-]+)\s*\)\s*$/i;

function validateCodeCadHeaderCompat(source: string): void {
  const clean = source.startsWith('\uFEFF') ? source.slice(1) : source;
  const lines = clean.split(/\r?\n/);
  let foundLine: number | null = null;
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    let cursor = 0;
    if (inBlock) {
      const end = raw.indexOf('*/');
      if (end === -1) continue;
      inBlock = false;
      cursor = end + 2;
    }
    let reachedCode = false;
    while (cursor < raw.length) {
      while (cursor < raw.length && (raw[cursor] === ' ' || raw[cursor] === '\t' || raw[cursor] === '\r')) cursor++;
      if (cursor >= raw.length) break;
      if (raw[cursor] === '/' && raw[cursor + 1] === '*') {
        const end = raw.indexOf('*/', cursor + 2);
        if (end === -1) {
          inBlock = true;
          cursor = raw.length;
          break;
        }
        cursor = end + 2;
        continue;
      }
      if (raw[cursor] === '/' && raw[cursor + 1] === '/') break;
      reachedCode = true;
      break;
    }
    if (reachedCode) break;
    if (cursor >= raw.length) continue;
    const m = HEADER_DIRECTIVE_RE.exec(raw.slice(cursor).trimEnd());
    if (!m) continue;
    const indent = cursor;
    if (foundLine !== null) {
      throw new CodeCadSyntaxError(
        `Duplicate BaroCSS Code-CAD header directive (first declared at line ${foundLine})`,
        lineNo,
        indent + 1,
        'CODECAD_INVALID_HEADER',
        { firstHeaderLine: foundLine },
      );
    }
    const remainder = m[2];
    const remCol = indent + m[1].length + 1;
    const vm = VERSION_TOKEN_RE.exec(remainder);
    if (!vm) {
      throw new CodeCadSyntaxError(
        'Invalid BaroCSS Code-CAD header: expected version token "v1"',
        lineNo,
        remCol,
        'CODECAD_INVALID_HEADER',
      );
    }
    const rawVer = vm[1];
    const vCol = remCol + Math.max(0, remainder.search(/v/i));
    if (rawVer !== '1') {
      throw new CodeCadSyntaxError(
        `Unsupported BaroCSS Code-CAD version "v${rawVer}" (supported: v1)`,
        lineNo,
        vCol,
        'CODECAD_UNSUPPORTED_VERSION',
        { version: rawVer, supportedVersions: [1] },
      );
    }
    const afterVer = vm[2];
    if (afterVer.trim().length > 0) {
      const um = UNITS_CLAUSE_RE.exec(afterVer);
      const afterOff = remainder.length - afterVer.length;
      if (!um) {
        throw new CodeCadSyntaxError(
          `Invalid BaroCSS Code-CAD header clause "${afterVer.trim()}" (expected "(units: mm)")`,
          lineNo,
          remCol + afterOff + (afterVer.length - afterVer.trimStart().length),
          'CODECAD_INVALID_HEADER',
        );
      }
      if (um[1].toLowerCase() !== 'mm') {
        const uIdx = afterVer.toLowerCase().indexOf(um[1].toLowerCase(), afterVer.toLowerCase().indexOf(':'));
        throw new CodeCadSyntaxError(
          `Unsupported BaroCSS Code-CAD unit "${um[1]}" (supported: mm)`,
          lineNo,
          remCol + afterOff + Math.max(0, uIdx),
          'CODECAD_UNSUPPORTED_UNIT',
          { unit: um[1], supportedUnits: ['mm'] },
        );
      }
    }
    foundLine = lineNo;
  }
}

export interface CodeCadDiffReport {
  readonly identical: boolean;
  readonly addedParameters: readonly string[];
  readonly removedParameters: readonly string[];
  readonly changedParameters: readonly { readonly name: string; readonly before: number; readonly after: number }[];
  readonly addedNodes: readonly string[];
  readonly removedNodes: readonly string[];
  readonly changedNodes: readonly string[];
  readonly addedDocumentFields: readonly string[];
  readonly removedDocumentFields: readonly string[];
  readonly changedDocumentFields: readonly string[];
  readonly unifiedLines: readonly string[];
}

// =====================================================================================================================
// 1. EMITTER: StudioDoc -> Code-CAD DSL
// =====================================================================================================================

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FORBIDDEN_DSL_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PARSE_DEPTH = 64;

export const CODECAD_CORE_DOC_FIELDS: ReadonlySet<string> = new Set([
  'format',
  'schema',
  'units',
  'nextId',
  'parameters',
  'parameterExpressions',
  'nodes',
  'outputs',
]);

export function extractDocumentMetadata(doc: StudioDoc): Record<string, unknown> {
  const raw = doc as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const keys = Object.keys(raw).sort();
  for (const k of keys) {
    if (CODECAD_CORE_DOC_FIELDS.has(k) || FORBIDDEN_DSL_KEYS.has(k)) continue;
    const val = raw[k];
    if (val !== undefined) out[k] = val;
  }
  return out;
}

export function listDocumentMetadataFields(doc: StudioDoc): readonly string[] {
  return Object.keys(extractDocumentMetadata(doc));
}

function formatCanonicalJsonLiteral(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(el => (el === undefined ? 'null' : formatCanonicalJsonLiteral(el))).join(', ')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter(k => !FORBIDDEN_DSL_KEYS.has(k) && obj[k] !== undefined)
      .sort();
    if (keys.length === 0) return '{}';
    return `{ ${keys.map(k => `${JSON.stringify(k)}: ${formatCanonicalJsonLiteral(obj[k])}`).join(', ')} }`;
  }
  return 'null';
}

function sanitizeVarName(raw: string | undefined, fallback: string, used: Set<string>): string {
  const base0 = (raw ?? fallback).replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  const base = base0 && /^[A-Za-z_]/.test(base0) ? base0 : fallback;
  let candidate = base;
  let k = 2;
  while (used.has(candidate) || ['param', 'const', 'export', 'meta', 'true', 'false', 'null'].includes(candidate)) {
    candidate = `${base}_${k++}`;
  }
  used.add(candidate);
  return candidate;
}

function formatDim(d: Dim): string {
  if (typeof d === 'number') return String(+d.toPrecision(12));
  if ('expr' in d) return d.expr;
  const s = d.scale ?? 1;
  const o = d.offset ?? 0;
  let out = d.parameter;
  if (Math.abs(s - 1) > 1e-12) out = `${+s.toPrecision(12)} * ${out}`;
  if (Math.abs(o) > 1e-12) out = o > 0 ? `${out} + ${+o.toPrecision(12)}` : `${out} - ${+Math.abs(o).toPrecision(12)}`;
  return out;
}

function formatValue(v: unknown, varByIndex: readonly string[]): string {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(+v.toPrecision(12));
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) {
    return `[${v.map(el => formatValue(el, varByIndex)).join(', ')}]`;
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    // Detect Dim objects cleanly
    if (typeof o.parameter === 'string' && Object.keys(o).every(k => k === 'parameter' || k === 'scale' || k === 'offset')) {
      return formatDim(o as unknown as Dim);
    }
    if (typeof o.expr === 'string' && Object.keys(o).length === 1) {
      return o.expr;
    }
    const entries = Object.entries(o)
      .filter(([, val]) => val !== undefined)
      .map(([k, val]) => `${IDENT_RE.test(k) ? k : JSON.stringify(k)}: ${formatValue(val, varByIndex)}`);
    return `{ ${entries.join(', ')} }`;
  }
  return 'null';
}

function formatBodyRef(ref: BodyRef, varByIndex: readonly string[]): string {
  const v = varByIndex[ref.node] ?? `n${ref.node}`;
  if (ref.side === 'solid') return v;
  if (ref.side === 'positive') return `${v}.positive`;
  if (ref.side === 'negative') return `${v}.negative`;
  return `${v}[${ref.side}]`;
}

function formatPropsObject(obj: Record<string, unknown>, varByIndex: readonly string[]): string {
  const entries = Object.entries(obj)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${IDENT_RE.test(k) ? k : JSON.stringify(k)}: ${formatValue(v, varByIndex)}`);
  return `{ ${entries.join(', ')} }`;
}

function emitNodeStatement(node: ModelNode, index: number, varName: string, varByIndex: readonly string[]): string {
  const raw = node as unknown as Record<string, unknown>;
  const idVal = featureId([node], 0) === 'n0' && !raw.id ? `n${index}` : (raw.id as string | undefined);
  const commonBase = { ...(idVal ? { id: idVal } : {}), ...(typeof raw.name === 'string' ? { name: raw.name } : {}) };

  if (
    node.kind === 'sketch'
    && (node.profile === 'rectangle' || node.profile === 'circle' || node.profile === 'polygon' || node.profile === 'loop')
  ) {
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    delete rest.profile;
    return `const ${varName} = sketch.${node.profile}(${formatPropsObject({ ...commonBase, ...rest }, varByIndex)})`;
  }
  if (node.kind === 'extrude' || node.kind === 'revolve' || node.kind === 'sweep') {
    const skVar = varByIndex[node.sketch] ?? `n${node.sketch}`;
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    delete rest.sketch;
    return `const ${varName} = ${node.kind}(${skVar}, ${formatPropsObject({ ...commonBase, ...rest }, varByIndex)})`;
  }
  if (node.kind === 'loft') {
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    return `const ${varName} = loft(${formatPropsObject({ ...commonBase, ...rest }, varByIndex)})`;
  }
  if (
    node.kind === 'hole' || node.kind === 'fillet' || node.kind === 'chamfer' || node.kind === 'shell'
    || node.kind === 'draft' || node.kind === 'rib' || node.kind === 'split'
  ) {
    const pRef = formatBodyRef(node.parent, varByIndex);
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    delete rest.parent;
    return `const ${varName} = ${node.kind}(${pRef}, ${formatPropsObject({ ...commonBase, ...rest }, varByIndex)})`;
  }
  if (node.kind === 'linear-pattern' || node.kind === 'circular-pattern') {
    const pRef = formatBodyRef(node.parent, varByIndex);
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    delete rest.parent;
    const method = node.kind === 'linear-pattern' ? 'linear' : 'circular';
    return `const ${varName} = pattern.${method}(${pRef}, ${formatPropsObject({ ...commonBase, ...rest }, varByIndex)})`;
  }
  if (node.kind === 'union' || node.kind === 'intersect') {
    const aRef = formatBodyRef(node.left, varByIndex);
    const bRef = formatBodyRef(node.right, varByIndex);
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    delete rest.left;
    delete rest.right;
    const props = formatPropsObject({ ...commonBase, ...rest }, varByIndex);
    return `const ${varName} = boolean.${node.kind}(${aRef}, ${bRef}${props === '{  }' ? '' : `, ${props}`})`;
  }
  if (node.kind === 'difference') {
    const aRef = formatBodyRef(node.parent, varByIndex);
    const bRef = formatBodyRef(node.tool, varByIndex);
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    delete rest.parent;
    delete rest.tool;
    const props = formatPropsObject({ ...commonBase, ...rest }, varByIndex);
    return `const ${varName} = boolean.difference(${aRef}, ${bRef}${props === '{  }' ? '' : `, ${props}`})`;
  }
  if (node.kind === 'translate' || node.kind === 'rotate' || node.kind === 'mirror' || node.kind === 'scale') {
    const pRef = formatBodyRef(node.parent, varByIndex);
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    delete rest.parent;
    return `const ${varName} = ${node.kind}(${pRef}, ${formatPropsObject({ ...commonBase, ...rest }, varByIndex)})`;
  }
  if (node.kind === 'offset-plane') {
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    return `const ${varName} = offsetPlane(${formatPropsObject({ ...commonBase, ...rest }, varByIndex)})`;
  }
  if (node.kind === 'sheet-base') {
    const skVar = varByIndex[node.sketch] ?? `n${node.sketch}`;
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    delete rest.sketch;
    return `const ${varName} = sheet.base(${skVar}, ${formatPropsObject({ ...commonBase, ...rest }, varByIndex)})`;
  }
  if (node.kind === 'sheet-flange') {
    const pRef = formatBodyRef(node.parent, varByIndex);
    const rest: Record<string, unknown> = { ...raw };
    delete rest.kind;
    delete rest.parent;
    return `const ${varName} = sheet.flange(${pRef}, ${formatPropsObject({ ...commonBase, ...rest }, varByIndex)})`;
  }

  // Lossless generic fallback for any ModelNode kind
  return `const ${varName} = node(${formatPropsObject({ ...commonBase, ...raw }, varByIndex)})`;
}

/** Transpile a StudioDoc into clean, deterministic, diff-friendly BaroCSS Code-CAD source text. */
export function studioDocToCodeCad(doc: StudioDoc, options: CodeCadEmitOptions = {}): string {
  const lines: string[] = [];
  if (options.includeHeader !== false) {
    lines.push(`// BaroCSS Code-CAD v1 (units: ${doc.units})`);
  }

  const paramNames = Object.keys(doc.parameters);
  const exprs = doc.parameterExpressions ?? {};
  // Emit base numeric params first, then expression-driven params
  const baseParams = paramNames.filter(k => !Object.hasOwn(exprs, k));
  const exprParams = paramNames.filter(k => Object.hasOwn(exprs, k));
  if (baseParams.length > 0 || exprParams.length > 0) {
    for (const k of baseParams) {
      lines.push(`param ${k} = ${+doc.parameters[k].toPrecision(12)}`);
    }
    for (const k of exprParams) {
      lines.push(`param ${k} = ${exprs[k]}`);
    }
    lines.push('');
  }

  const usedVars = new Set<string>(paramNames);
  const varByIndex: string[] = [];
  for (let i = 0; i < doc.nodes.length; i++) {
    const n = doc.nodes[i] as unknown as Record<string, unknown>;
    const preferred = typeof n.name === 'string' && n.name.trim() ? n.name : (typeof n.id === 'string' ? n.id : `n${i}`);
    const v = sanitizeVarName(preferred, `n${i}`, usedVars);
    varByIndex.push(v);
    lines.push(emitNodeStatement(doc.nodes[i], i, v, varByIndex));
  }

  const outEntries = Object.entries(doc.outputs);
  if (outEntries.length > 0) {
    if (doc.nodes.length > 0) lines.push('');
    for (const [key, ref] of outEntries) {
      const kStr = IDENT_RE.test(key) ? key : JSON.stringify(key);
      lines.push(`export ${kStr} = ${formatBodyRef(ref, varByIndex)}`);
    }
  }

  const docMeta = extractDocumentMetadata(doc);
  const docMetaKeys = Object.keys(docMeta);
  if (docMetaKeys.length > 0) {
    const mode = options.documentFields ?? 'preserve';
    if (mode === 'refuse') {
      throw new CodeCadSyntaxError(
        `Document contains non-timeline document-level fields (${docMetaKeys.join(', ')}) while documentFields is "refuse"`,
        1,
        1,
        'CODECAD_UNSUPPORTED_DOC_FIELDS',
        { fields: docMetaKeys },
      );
    }
    if (mode === 'preserve') {
      if (lines.length > 0 && lines[lines.length - 1] !== '' && (doc.nodes.length > 0 || outEntries.length > 0)) {
        lines.push('');
      }
      lines.push(`meta(${formatCanonicalJsonLiteral(docMeta)})`);
    }
  }

  return `${lines.join('\n')}\n`;
}

// =====================================================================================================================
// 2. LEXER & RECURSIVE-DESCENT PARSER: Code-CAD DSL -> StudioDoc (Zero eval!)
// =====================================================================================================================

type TokKind = 'ident' | 'number' | 'string' | 'punct' | 'eof';
interface Token {
  readonly kind: TokKind;
  readonly value: string;
  readonly line: number;
  readonly col: number;
}

function tokenize(src: string): Token[] {
  const toks: Token[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const n = src.length;

  const advance = () => {
    const ch = src[i++];
    if (ch === '\n') { line++; col = 1; } else col++;
    return ch;
  };

  while (i < n) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === ';') {
      advance();
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') advance();
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const startL = line, startC = col;
      advance(); advance();
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) advance();
      if (i >= n) throw new CodeCadSyntaxError('Unterminated block comment', startL, startC);
      advance(); advance();
      continue;
    }
    const startL = line, startC = col;
    if (ch === '"' || ch === "'") {
      const quote = advance();
      let str = '';
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\') {
          advance();
          if (i >= n) throw new CodeCadSyntaxError('Unterminated string escape', startL, startC);
          const esc = advance();
          if (esc === 'u') {
            if (i + 4 > n) throw new CodeCadSyntaxError('Invalid unicode escape sequence in string literal', startL, startC);
            const hex = src.slice(i, i + 4);
            if (!/^[0-9A-Fa-f]{4}$/.test(hex)) {
              throw new CodeCadSyntaxError(`Invalid unicode escape "\\u${hex}" in string literal`, startL, startC);
            }
            for (let k = 0; k < 4; k++) advance();
            str += String.fromCharCode(parseInt(hex, 16));
          } else {
            str +=
              esc === 'n' ? '\n'
              : esc === 't' ? '\t'
              : esc === 'r' ? '\r'
              : esc === 'b' ? '\b'
              : esc === 'f' ? '\f'
              : esc;
          }
        } else {
          str += advance();
        }
      }
      if (i >= n) throw new CodeCadSyntaxError('Unterminated string literal', startL, startC);
      advance();
      toks.push({ kind: 'string', value: str, line: startL, col: startC });
      continue;
    }
    if ((ch >= '0' && ch <= '9') || (ch === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      let num = '';
      while (i < n && ((src[i] >= '0' && src[i] <= '9') || src[i] === '.')) num += advance();
      if (i < n && (src[i] === 'e' || src[i] === 'E')) {
        num += advance();
        if (i < n && (src[i] === '+' || src[i] === '-')) num += advance();
        while (i < n && src[i] >= '0' && src[i] <= '9') num += advance();
      }
      toks.push({ kind: 'number', value: num, line: startL, col: startC });
      continue;
    }
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      let id = '';
      while (i < n && ((src[i] >= 'A' && src[i] <= 'Z') || (src[i] >= 'a' && src[i] <= 'z') || (src[i] >= '0' && src[i] <= '9') || src[i] === '_')) {
        id += advance();
      }
      toks.push({ kind: 'ident', value: id, line: startL, col: startC });
      continue;
    }
    if ('{}[](),:.=+-*/^'.includes(ch)) {
      toks.push({ kind: 'punct', value: advance(), line: startL, col: startC });
      continue;
    }
    throw new CodeCadSyntaxError(`Unexpected character "${ch}"`, startL, startC);
  }
  toks.push({ kind: 'eof', value: '', line, col });
  return toks;
}

interface RefValue {
  readonly __codeCadRef: true;
  readonly node: number;
  readonly side: BodyRef['side'];
}

function isRefValue(v: unknown): v is RefValue {
  return !!v && typeof v === 'object' && (v as RefValue).__codeCadRef === true;
}

function toBodyRef(v: unknown, ctx: string, tok: Token): BodyRef {
  if (isRefValue(v)) return { node: v.node, side: v.side };
  if (v && typeof v === 'object' && typeof (v as BodyRef).node === 'number') return v as BodyRef;
  throw new CodeCadSyntaxError(`${ctx} expected a body variable reference`, tok.line, tok.col);
}

function toNodeIndex(v: unknown, ctx: string, tok: Token): number {
  if (isRefValue(v)) return v.node;
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  throw new CodeCadSyntaxError(`${ctx} expected a sketch/node variable reference`, tok.line, tok.col);
}

/**
 * Compile BaroCSS Code-CAD source text into a live parametric StudioDoc (zero eval).
 * Throws `CodeCadSyntaxError` with exact `{ line, column }` diagnostics on invalid syntax or unknown references.
 */
export function codeCadToStudioDoc(source: string): StudioDoc {
  validateCodeCadHeaderCompat(source);
  const toks = tokenize(source);
  let pos = 0;
  const peek = (off = 0): Token => toks[Math.min(pos + off, toks.length - 1)];
  const next = (): Token => toks[pos++];
  const expectPunct = (ch: string): Token => {
    const t = peek();
    if (t.kind !== 'punct' || t.value !== ch) {
      throw new CodeCadSyntaxError(`Expected "${ch}", got "${t.value || t.kind}"`, t.line, t.col);
    }
    return next();
  };

  const doc = emptyDoc();
  const parameters: Record<string, number> = {};
  const parameterExpressions: Record<string, string> = {};
  const nodes: ModelNode[] = [];
  const outputs: Record<string, BodyRef> = {};
  const docMeta: Record<string, unknown> = {};
  const varMap = new Map<string, number>();
  let parseDepth = 0;

  // Parse an arithmetic expression into a canonical Dim (number | { parameter, scale?, offset? } | { expr })
  // or a plain RefValue if it's a node variable reference!
  const parseExpr = (): unknown => {
    const t = peek();
    if (t.kind === 'punct' && t.value === '{') return parseObject();
    if (t.kind === 'punct' && t.value === '[') return parseArray();
    if (t.kind === 'string') return next().value;
    if (t.kind === 'ident' && t.value === 'true') { next(); return true; }
    if (t.kind === 'ident' && t.value === 'false') { next(); return false; }
    if (t.kind === 'ident' && t.value === 'null') { next(); return null; }

    // Node variable reference (optionally followed by .positive / .negative / [k])
    if (t.kind === 'ident' && varMap.has(t.value)) {
      const nameTok = next();
      const nodeIdx = varMap.get(nameTok.value)!;
      let side: BodyRef['side'] = 'solid';
      if (peek().kind === 'punct' && peek().value === '.') {
        next();
        const prop = next();
        if (prop.kind === 'ident' && (prop.value === 'positive' || prop.value === 'negative' || prop.value === 'solid')) {
          side = prop.value;
        } else {
          throw new CodeCadSyntaxError(`Unknown body side ".${prop.value}"`, prop.line, prop.col);
        }
      } else if (peek().kind === 'punct' && peek().value === '[') {
        next();
        const idxTok = next();
        if (idxTok.kind !== 'number') throw new CodeCadSyntaxError('Expected numeric body part index', idxTok.line, idxTok.col);
        expectPunct(']');
        side = Number(idxTok.value) as unknown as BodyRef['side'];
      }
      return { __codeCadRef: true, node: nodeIdx, side } satisfies RefValue;
    }

    // Arithmetic / Dim expression
    return parseMathDimExpr();
  };

  const parseMathDimExpr = (): Dim => {
    const startIdx = pos;
    const rawTokens: Token[] = [];
    let parenDepth = 0;

    // Collect balanced math tokens until delimiter (`,`, `}`, `]`, `)`, or next statement keyword at depth 0)
    const isStop = (tok: Token): boolean => {
      if (tok.kind === 'eof') return true;
      if (parenDepth === 0 && tok.kind === 'punct' && (tok.value === ',' || tok.value === '}' || tok.value === ']' || tok.value === ')')) return true;
      if (parenDepth === 0 && tok.kind === 'ident' && (tok.value === 'param' || tok.value === 'const' || tok.value === 'export' || tok.value === 'meta')) return true;
      return false;
    };

    while (!isStop(peek())) {
      const tok = peek();
      if (tok.kind === 'punct' && tok.value === '(') {
        parenDepth++;
        if (parenDepth > MAX_PARSE_DEPTH) {
          throw new CodeCadSyntaxError(`Maximum parenthesis depth (${MAX_PARSE_DEPTH}) exceeded`, tok.line, tok.col);
        }
      } else if (tok.kind === 'punct' && tok.value === ')') {
        parenDepth--;
        if (parenDepth < 0) {
          throw new CodeCadSyntaxError('Unbalanced parentheses in expression', tok.line, tok.col);
        }
      }
      if (tok.kind === 'punct' && !'()+-*/^.,'.includes(tok.value)) break;
      if (tok.kind === 'string') break;
      rawTokens.push(next());
    }

    if (parenDepth !== 0) {
      const t = toks[startIdx];
      throw new CodeCadSyntaxError('Unbalanced parentheses in expression', t.line, t.col);
    }

    if (rawTokens.length === 0) {
      const t = toks[startIdx];
      throw new CodeCadSyntaxError(`Expected expression, got "${t.value || t.kind}"`, t.line, t.col);
    }

    // Fast path 1: single number or unary negative number
    if (rawTokens.length === 1 && rawTokens[0].kind === 'number') {
      return Number(rawTokens[0].value);
    }
    if (rawTokens.length === 2 && rawTokens[0].kind === 'punct' && rawTokens[0].value === '-' && rawTokens[1].kind === 'number') {
      return -Number(rawTokens[1].value);
    }
    // Fast path 2: single parameter identifier
    if (rawTokens.length === 1 && rawTokens[0].kind === 'ident') {
      const pName = rawTokens[0].value;
      if (!Object.hasOwn(parameters, pName)) {
        throw new CodeCadSyntaxError(`Unknown identifier "${pName}"`, rawTokens[0].line, rawTokens[0].col);
      }
      return { parameter: pName };
    }

    // General math expression -> `{ expr }` (evaluated safely via @barocss/cad expression engine!)
    const exprText = rawTokens.map(t => t.value).join(' ').replace(/\s*([()])\s*/g, '$1');
    return { expr: exprText };
  };

  const parseArray = (): unknown[] => {
    const open = expectPunct('[');
    if (++parseDepth > MAX_PARSE_DEPTH) {
      throw new CodeCadSyntaxError(`Maximum nesting depth (${MAX_PARSE_DEPTH}) exceeded`, open.line, open.col);
    }
    try {
      const items: unknown[] = [];
      while (!(peek().kind === 'punct' && peek().value === ']')) {
        items.push(parseExpr());
        if (peek().kind === 'punct' && peek().value === ',') {
          next();
        } else {
          break;
        }
      }
      expectPunct(']');
      return items;
    } finally {
      parseDepth--;
    }
  };

  const parseObject = (): Record<string, unknown> => {
    const open = expectPunct('{');
    if (++parseDepth > MAX_PARSE_DEPTH) {
      throw new CodeCadSyntaxError(`Maximum nesting depth (${MAX_PARSE_DEPTH}) exceeded`, open.line, open.col);
    }
    try {
      const obj: Record<string, unknown> = {};
      while (!(peek().kind === 'punct' && peek().value === '}')) {
        const kTok = next();
        if (kTok.kind !== 'ident' && kTok.kind !== 'string') {
          throw new CodeCadSyntaxError(`Expected object key, got "${kTok.value || kTok.kind}"`, kTok.line, kTok.col);
        }
        if (FORBIDDEN_DSL_KEYS.has(kTok.value)) {
          throw new CodeCadSyntaxError(`Forbidden property key "${kTok.value}"`, kTok.line, kTok.col);
        }
        expectPunct(':');
        obj[kTok.value] = parseExpr();
        if (peek().kind === 'punct' && peek().value === ',') {
          next();
        } else {
          break;
        }
      }
      expectPunct('}');
      return obj;
    } finally {
      parseDepth--;
    }
  };

  const parseJsonLiteral = (): unknown => {
    const t = peek();
    if (t.kind === 'punct' && t.value === '{') {
      const open = expectPunct('{');
      if (++parseDepth > MAX_PARSE_DEPTH) {
        throw new CodeCadSyntaxError(`Maximum nesting depth (${MAX_PARSE_DEPTH}) exceeded`, open.line, open.col);
      }
      try {
        const obj: Record<string, unknown> = {};
        while (!(peek().kind === 'punct' && peek().value === '}')) {
          const kTok = next();
          if (kTok.kind !== 'ident' && kTok.kind !== 'string') {
            throw new CodeCadSyntaxError(`Expected object key in meta(), got "${kTok.value || kTok.kind}"`, kTok.line, kTok.col);
          }
          if (FORBIDDEN_DSL_KEYS.has(kTok.value)) {
            throw new CodeCadSyntaxError(`Forbidden property key "${kTok.value}"`, kTok.line, kTok.col);
          }
          expectPunct(':');
          obj[kTok.value] = parseJsonLiteral();
          if (peek().kind === 'punct' && peek().value === ',') {
            next();
          } else {
            break;
          }
        }
        expectPunct('}');
        return obj;
      } finally {
        parseDepth--;
      }
    }
    if (t.kind === 'punct' && t.value === '[') {
      const open = expectPunct('[');
      if (++parseDepth > MAX_PARSE_DEPTH) {
        throw new CodeCadSyntaxError(`Maximum nesting depth (${MAX_PARSE_DEPTH}) exceeded`, open.line, open.col);
      }
      try {
        const items: unknown[] = [];
        while (!(peek().kind === 'punct' && peek().value === ']')) {
          items.push(parseJsonLiteral());
          if (peek().kind === 'punct' && peek().value === ',') {
            next();
          } else {
            break;
          }
        }
        expectPunct(']');
        return items;
      } finally {
        parseDepth--;
      }
    }
    if (t.kind === 'string') return next().value;
    if (t.kind === 'number') return Number(next().value);
    if (t.kind === 'punct' && (t.value === '-' || t.value === '+')) {
      const signTok = next();
      const numTok = next();
      if (numTok.kind !== 'number') {
        throw new CodeCadSyntaxError(`Expected number after "${signTok.value}" in meta()`, numTok.line, numTok.col);
      }
      const parsed = Number(numTok.value);
      return signTok.value === '-' ? -parsed : parsed;
    }
    if (t.kind === 'ident' && t.value === 'true') { next(); return true; }
    if (t.kind === 'ident' && t.value === 'false') { next(); return false; }
    if (t.kind === 'ident' && t.value === 'null') { next(); return null; }
    throw new CodeCadSyntaxError(`Expected JSON literal value in meta(), got "${t.value || t.kind}"`, t.line, t.col);
  };

  const parseCall = (): { readonly callee: string; readonly args: unknown[]; readonly tok: Token } => {
    const first = next();
    if (first.kind !== 'ident') {
      throw new CodeCadSyntaxError(`Expected builder call, got "${first.value || first.kind}"`, first.line, first.col);
    }
    if (++parseDepth > MAX_PARSE_DEPTH) {
      throw new CodeCadSyntaxError(`Maximum nesting depth (${MAX_PARSE_DEPTH}) exceeded`, first.line, first.col);
    }
    try {
      let callee = first.value;
      while (peek().kind === 'punct' && peek().value === '.') {
        next();
        const part = next();
        if (part.kind !== 'ident') throw new CodeCadSyntaxError('Expected method name after "."', part.line, part.col);
        callee += `.${part.value}`;
      }
      expectPunct('(');
      const args: unknown[] = [];
      while (!(peek().kind === 'punct' && peek().value === ')')) {
        args.push(parseExpr());
        if (peek().kind === 'punct' && peek().value === ',') {
          next();
        } else {
          break;
        }
      }
      expectPunct(')');
      return { callee, args, tok: first };
    } finally {
      parseDepth--;
    }
  };

  const compileCallToNode = (varName: string, call: { readonly callee: string; readonly args: unknown[]; readonly tok: Token }): ModelNode => {
    const { callee, args, tok } = call;
    const objArg = (idx: number): Record<string, unknown> => {
      const v = args[idx];
      if (v === undefined) return {};
      if (!v || typeof v !== 'object' || Array.isArray(v) || isRefValue(v)) {
        throw new CodeCadSyntaxError(`${callee} argument ${idx + 1} must be an options object`, tok.line, tok.col);
      }
      return v as Record<string, unknown>;
    };
    const withDefaultId = (o: Record<string, unknown>): Record<string, unknown> => ({
      id: typeof o.id === 'string' ? o.id : `n${nodes.length}`,
      ...(typeof o.name === 'string' ? { name: o.name } : { name: varName }),
      ...o,
    });

    if (
      callee === 'sketch.rectangle' || callee === 'sketch.circle'
      || callee === 'sketch.polygon' || callee === 'sketch.loop'
    ) {
      const profile = callee.slice('sketch.'.length);
      return { ...withDefaultId(objArg(0)), kind: 'sketch', profile } as unknown as ModelNode;
    }
    if (callee === 'extrude' || callee === 'revolve' || callee === 'sweep' || callee === 'sheet.base') {
      const kind = callee === 'sheet.base' ? 'sheet-base' : callee;
      const sketch = toNodeIndex(args[0], callee, tok);
      return { ...withDefaultId(objArg(1)), kind, sketch } as unknown as ModelNode;
    }
    if (callee === 'loft') {
      return { ...withDefaultId(objArg(0)), kind: 'loft' } as unknown as ModelNode;
    }
    if (
      callee === 'hole' || callee === 'fillet' || callee === 'chamfer' || callee === 'shell'
      || callee === 'draft' || callee === 'rib' || callee === 'split'
      || callee === 'translate' || callee === 'rotate' || callee === 'mirror' || callee === 'scale'
      || callee === 'sheet.flange'
      || callee === 'pattern.linear' || callee === 'pattern.circular'
    ) {
      const kind =
        callee === 'sheet.flange'
          ? 'sheet-flange'
          : callee === 'pattern.linear'
            ? 'linear-pattern'
            : callee === 'pattern.circular'
              ? 'circular-pattern'
              : callee;
      const parent = toBodyRef(args[0], callee, tok);
      return { ...withDefaultId(objArg(1)), kind, parent } as unknown as ModelNode;
    }
    if (callee === 'boolean.union' || callee === 'boolean.intersect') {
      const kind = callee.slice('boolean.'.length);
      const left = toBodyRef(args[0], callee, tok);
      const right = toBodyRef(args[1], callee, tok);
      return { ...withDefaultId(objArg(2)), kind, left, right } as unknown as ModelNode;
    }
    if (callee === 'boolean.difference') {
      const parent = toBodyRef(args[0], callee, tok);
      const tool = toBodyRef(args[1], callee, tok);
      return { ...withDefaultId(objArg(2)), kind: 'difference', parent, tool } as unknown as ModelNode;
    }
    if (callee === 'offsetPlane') {
      return { ...withDefaultId(objArg(0)), kind: 'offset-plane' } as unknown as ModelNode;
    }
    if (callee === 'node') {
      const raw = objArg(0);
      if (typeof raw.kind !== 'string') {
        throw new CodeCadSyntaxError('node({...}) requires a string "kind" property', tok.line, tok.col);
      }
      return { ...withDefaultId(raw) } as unknown as ModelNode;
    }
    throw new CodeCadSyntaxError(`Unknown Code-CAD builder "${callee}"`, tok.line, tok.col);
  };

  while (peek().kind !== 'eof') {
    const kw = next();
    if (kw.kind === 'ident' && kw.value === 'param') {
      const nameTok = next();
      if (nameTok.kind !== 'ident') {
        throw new CodeCadSyntaxError('Expected parameter identifier after "param"', nameTok.line, nameTok.col);
      }
      if (FORBIDDEN_DSL_KEYS.has(nameTok.value)) {
        throw new CodeCadSyntaxError(`Forbidden parameter name "${nameTok.value}"`, nameTok.line, nameTok.col);
      }
      expectPunct('=');
      const rhs = parseMathDimExpr();
      if (typeof rhs === 'number') {
        parameters[nameTok.value] = rhs;
      } else if ('parameter' in rhs) {
        parameterExpressions[nameTok.value] = rhs.parameter;
        parameters[nameTok.value] = parameters[rhs.parameter] ?? 0;
      } else {
        parameterExpressions[nameTok.value] = rhs.expr;
        parameters[nameTok.value] = 0;
      }
      continue;
    }

    if (kw.kind === 'ident' && kw.value === 'const') {
      const nameTok = next();
      if (nameTok.kind !== 'ident') {
        throw new CodeCadSyntaxError('Expected variable name after "const"', nameTok.line, nameTok.col);
      }
      expectPunct('=');
      const call = parseCall();
      const compiled = compileCallToNode(nameTok.value, call);
      const idx = nodes.length;
      nodes.push(compiled);
      varMap.set(nameTok.value, idx);
      continue;
    }

    if (kw.kind === 'ident' && kw.value === 'export') {
      const keyTok = next();
      if (keyTok.kind !== 'ident' && keyTok.kind !== 'string') {
        throw new CodeCadSyntaxError('Expected output key after "export"', keyTok.line, keyTok.col);
      }
      if (FORBIDDEN_DSL_KEYS.has(keyTok.value)) {
        throw new CodeCadSyntaxError(`Forbidden export key "${keyTok.value}"`, keyTok.line, keyTok.col);
      }
      expectPunct('=');
      const val = parseExpr();
      outputs[keyTok.value] = toBodyRef(val, `export ${keyTok.value}`, keyTok);
      continue;
    }

    if (kw.kind === 'ident' && kw.value === 'meta') {
      expectPunct('(');
      const argTok = peek();
      if (argTok.kind !== 'punct' || argTok.value !== '{') {
        throw new CodeCadSyntaxError('meta(...) expects a JSON object literal', argTok.line, argTok.col);
      }
      const parsedMeta = parseJsonLiteral() as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsedMeta)) {
        if (FORBIDDEN_DSL_KEYS.has(k)) {
          throw new CodeCadSyntaxError(`Forbidden property key "${k}"`, kw.line, kw.col);
        }
        if (CODECAD_CORE_DOC_FIELDS.has(k)) {
          throw new CodeCadSyntaxError(`meta({...}) cannot override core document field "${k}"`, kw.line, kw.col);
        }
        docMeta[k] = v;
      }
      expectPunct(')');
      continue;
    }

    throw new CodeCadSyntaxError(`Unexpected token "${kw.value}" (expected param, const, export, or meta)`, kw.line, kw.col);
  }

  let outDoc: StudioDoc = {
    ...doc,
    ...docMeta,
    parameters,
    ...(Object.keys(parameterExpressions).length > 0 ? { parameterExpressions } : {}),
    nodes,
    outputs,
    nextId: nodes.length,
  };
  if (Object.keys(parameterExpressions).length > 0) {
    outDoc = syncParameterDrivenExpressions(outDoc);
  }
  return outDoc;
}

// =====================================================================================================================
// 3. SEMANTIC & TEXT DIFF BETWEEN TWO DOCUMENTS
// =====================================================================================================================

const MAX_LCS_DIFF_CELLS = 1_000_000;

function computeBoundedUnifiedDiff(codeA: readonly string[], codeB: readonly string[]): string[] {
  const m = codeA.length;
  const n = codeB.length;
  let prefix = 0;
  const minLen = Math.min(m, n);
  while (prefix < minLen && codeA[prefix] === codeB[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < m - prefix
    && suffix < n - prefix
    && codeA[m - 1 - suffix] === codeB[n - 1 - suffix]
  ) {
    suffix++;
  }
  const unifiedLines: string[] = [];
  for (let p = 0; p < prefix; p++) unifiedLines.push(`  ${codeA[p]}`);

  const midM = m - prefix - suffix;
  const midN = n - prefix - suffix;
  if (midM === 0) {
    for (let j = 0; j < midN; j++) unifiedLines.push(`+ ${codeB[prefix + j]}`);
  } else if (midN === 0) {
    for (let i = 0; i < midM; i++) unifiedLines.push(`- ${codeA[prefix + i]}`);
  } else if ((midM + 1) * (midN + 1) <= MAX_LCS_DIFF_CELLS) {
    const stride = midN + 1;
    const dp = new Int32Array((midM + 1) * stride);
    for (let i = midM - 1; i >= 0; i--) {
      const aLine = codeA[prefix + i];
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      for (let j = midN - 1; j >= 0; j--) {
        if (aLine === codeB[prefix + j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < midM || j < midN) {
      if (i < midM && j < midN && codeA[prefix + i] === codeB[prefix + j]) {
        unifiedLines.push(`  ${codeA[prefix + i]}`);
        i++;
        j++;
      } else if (j < midN && (i === midM || dp[i * stride + j + 1] >= dp[(i + 1) * stride + j])) {
        unifiedLines.push(`+ ${codeB[prefix + j]}`);
        j++;
      } else {
        unifiedLines.push(`- ${codeA[prefix + i]}`);
        i++;
      }
    }
  } else {
    for (let i = 0; i < midM; i++) unifiedLines.push(`- ${codeA[prefix + i]}`);
    for (let j = 0; j < midN; j++) unifiedLines.push(`+ ${codeB[prefix + j]}`);
  }

  for (let s = suffix - 1; s >= 0; s--) unifiedLines.push(`  ${codeA[m - 1 - s]}`);
  return unifiedLines;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter(k => obj[k] !== undefined)
    .sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** Compute both a semantic parameter/feature diff and a readable unified Code-CAD text diff. */
export function diffCodeCadDocs(docA: StudioDoc, docB: StudioDoc): CodeCadDiffReport {
  const codeA = studioDocToCodeCad(docA, { includeHeader: false }).trimEnd().split('\n');
  const codeB = studioDocToCodeCad(docB, { includeHeader: false }).trimEnd().split('\n');

  const addedParameters: string[] = [];
  const removedParameters: string[] = [];
  const changedParameters: { readonly name: string; readonly before: number; readonly after: number }[] = [];

  for (const k of Object.keys(docB.parameters)) {
    if (!Object.hasOwn(docA.parameters, k)) addedParameters.push(k);
    else if (Math.abs(docA.parameters[k] - docB.parameters[k]) > 1e-12) {
      changedParameters.push({ name: k, before: docA.parameters[k], after: docB.parameters[k] });
    }
  }
  for (const k of Object.keys(docA.parameters)) {
    if (!Object.hasOwn(docB.parameters, k)) removedParameters.push(k);
  }

  const mapA = new Map(docA.nodes.map((n, i) => [featureId(docA.nodes, i), canonicalJson(n)]));
  const mapB = new Map(docB.nodes.map((n, i) => [featureId(docB.nodes, i), canonicalJson(n)]));
  const addedNodes: string[] = [];
  const removedNodes: string[] = [];
  const changedNodes: string[] = [];

  for (const [id, json] of mapB) {
    if (!mapA.has(id)) addedNodes.push(id);
    else if (mapA.get(id) !== json) changedNodes.push(id);
  }
  for (const id of mapA.keys()) {
    if (!mapB.has(id)) removedNodes.push(id);
  }

  const metaA = extractDocumentMetadata(docA);
  const metaB = extractDocumentMetadata(docB);
  const addedDocumentFields: string[] = [];
  const removedDocumentFields: string[] = [];
  const changedDocumentFields: string[] = [];

  for (const k of Object.keys(metaB)) {
    if (!Object.hasOwn(metaA, k)) addedDocumentFields.push(k);
    else if (canonicalJson(metaA[k]) !== canonicalJson(metaB[k])) changedDocumentFields.push(k);
  }
  for (const k of Object.keys(metaA)) {
    if (!Object.hasOwn(metaB, k)) removedDocumentFields.push(k);
  }

  const unifiedLines = computeBoundedUnifiedDiff(codeA, codeB);

  const identical =
    addedParameters.length === 0
    && removedParameters.length === 0
    && changedParameters.length === 0
    && addedNodes.length === 0
    && removedNodes.length === 0
    && changedNodes.length === 0
    && addedDocumentFields.length === 0
    && removedDocumentFields.length === 0
    && changedDocumentFields.length === 0
    && canonicalJson(docA.outputs) === canonicalJson(docB.outputs);

  return {
    identical,
    addedParameters,
    removedParameters,
    changedParameters,
    addedNodes,
    removedNodes,
    changedNodes,
    addedDocumentFields,
    removedDocumentFields,
    changedDocumentFields,
    unifiedLines,
  };
}
