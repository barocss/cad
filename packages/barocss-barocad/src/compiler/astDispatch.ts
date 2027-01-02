/**
 * Lexer-backed O(1) statement head extractor & AST command dispatcher for BaroCAD compiler builders.
 *
 * Replaces hundreds of sequential `text.match(/^cmd\s+.../)` regular expressions with a single
 * tokenized `ParsedCommandHead` computed once per statement in `geometryScopeEmitter.ts` and
 * routed via `switch (head.verb)` / O(1) verb tables.
 */
import { LexError, tokenize, type Token } from '../parser/lexer.js';

const STRICT_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface ParsedCommandHead {
  /** Lowercased leading command verb (`box`, `fillet`, `split_line`, ...), or `''`. */
  readonly verb: string;
  /** Trimmed slice after the command verb (empty if bare verb). */
  readonly rest: string;
  /** First positional ASCII identifier after the verb (not followed by `=`), if present. */
  readonly id?: string;
  /** Raw slice after `<verb> <id>` (trimmed start only if needed by caller). */
  readonly afterId?: string;
  /** Trimmed slice after `<verb> <id>` when separated from `<id>` by leading whitespace and non-empty. */
  readonly afterIdSpaced?: string;
  /** Second positional ASCII identifier after `<verb> <id>` (not followed by `=`), if present. */
  readonly id2?: string;
  /** Raw slice after `<verb> <id> <id2>`. */
  readonly afterId2?: string;
}

function tokenOffset(src: string, tok: Token): number {
  if (tok.line === 1) return tok.col - 1;
  let line = 1;
  let i = 0;
  while (i < src.length && line < tok.line) {
    if (src[i] === '\r') {
      if (src[i + 1] === '\n') i++;
      line++;
    } else if (src[i] === '\n') {
      line++;
    }
    i++;
  }
  return i + tok.col - 1;
}

function tokenizeSafePrefix(text: string): readonly Token[] {
  try {
    return tokenize(text);
  } catch (err) {
    // Malformed token later on the line (unterminated string, illegal char like `;` / `@`):
    // lex the valid prefix before the error so the statement still dispatches to its real
    // command handler and reports the exact syntax/lexer error instead of "Unrecognized statement".
    if (err instanceof LexError) {
      const errOff = tokenOffset(text, { kind: 'eof', value: '', line: err.line, col: err.col });
      if (errOff > 0) {
        try {
          return tokenize(text.slice(0, errOff));
        } catch {
          return [];
        }
      }
    }
    return [];
  }
}

function isWhitespaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isWordBoundaryAfter(text: string, endOffset: number): boolean {
  if (endOffset >= text.length) return true;
  const ch = text[endOffset];
  return !((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch === '_');
}

function isWhitespaceBefore(text: string, startOffset: number): boolean {
  if (startOffset <= 0) return false;
  return isWhitespaceChar(text[startOffset - 1]);
}

/**
 * Extracts the tokenized command verb and up to two leading positional identifiers from a
 * single BaroCAD statement line without regex matching.
 */
export function parseCommandHead(text: string): ParsedCommandHead {
  const tokens = tokenizeSafePrefix(text);
  const t0 = tokens[0];
  if (!t0 || t0.kind !== 'ident') {
    return { verb: '', rest: '' };
  }
  const verbStart = tokenOffset(text, t0);
  const verbEnd = verbStart + t0.value.length;
  if (verbStart > 0 && text.slice(0, verbStart).trim().length > 0) {
    return { verb: '', rest: '' };
  }
  if (!isWordBoundaryAfter(text, verbEnd)) {
    return { verb: '', rest: '' };
  }
  // Expose `verb` on word boundary (matching `/^verb\b/i`); `rest` is non-empty only after whitespace.
  const verb = t0.value.toLowerCase();
  const hasSpaceAfterVerb = verbEnd < text.length && isWhitespaceChar(text[verbEnd]);
  const rest = hasSpaceAfterVerb ? text.slice(verbEnd).trim() : '';

  const t1 = tokens[1];
  if (
    !t1 ||
    t1.kind !== 'ident' ||
    !STRICT_IDENT_RE.test(t1.value) ||
    tokens[2]?.kind === 'eq'
  ) {
    return { verb, rest };
  }
  const idStart = tokenOffset(text, t1);
  const idEnd = idStart + t1.value.length;
  if (!isWhitespaceBefore(text, idStart) || !isWordBoundaryAfter(text, idEnd)) {
    return { verb, rest };
  }
  const id = t1.value;
  const afterId = text.slice(idEnd);
  const afterIdTrimmed = afterId.length > 0 && isWhitespaceChar(afterId[0]) ? afterId.trim() : '';
  const afterIdSpaced = afterIdTrimmed.length > 0 ? afterIdTrimmed : undefined;

  const t2 = tokens[2];
  if (
    !t2 ||
    t2.kind !== 'ident' ||
    !STRICT_IDENT_RE.test(t2.value) ||
    tokens[3]?.kind === 'eq'
  ) {
    return { verb, rest, id, afterId, ...(afterIdSpaced !== undefined ? { afterIdSpaced } : {}) };
  }
  const id2Start = tokenOffset(text, t2);
  const id2End = id2Start + t2.value.length;
  if (!isWhitespaceBefore(text, id2Start) || !isWordBoundaryAfter(text, id2End)) {
    return { verb, rest, id, afterId, ...(afterIdSpaced !== undefined ? { afterIdSpaced } : {}) };
  }
  return {
    verb,
    rest,
    id,
    afterId,
    ...(afterIdSpaced !== undefined ? { afterIdSpaced } : {}),
    id2: t2.value,
    afterId2: text.slice(id2End),
  };
}

/**
 * Extracts `from [<items>] <rest>` from the tail after `<verb> <id>` using lexer tokens.
 */
export function parseFromBracketListTail(
  afterId: string,
): { readonly listText: string; readonly rest: string } | null {
  const tokens = tokenizeSafePrefix(afterId);
  const t0 = tokens[0];
  const t1 = tokens[1];
  if (!t0 || t0.kind !== 'ident' || t0.value.toLowerCase() !== 'from' || !t1 || t1.kind !== 'lbracket') {
    return null;
  }
  const openOff = tokenOffset(afterId, t1);
  // Scan balanced brackets (respecting quoted strings) directly on `afterId` so non-ASCII or
  // malformed items inside `[...]` still route to the command's own identifier diagnostics.
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let closeOff = -1;
  for (let i = openOff; i < afterId.length; i++) {
    const ch = afterId[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        closeOff = i;
        break;
      }
    }
  }
  if (closeOff < 0) return null;
  return {
    listText: afterId.slice(openOff + 1, closeOff),
    rest: afterId.slice(closeOff + 1).trim(),
  };
}

/**
 * Extracts `<prep> <refId> <rest>` (e.g. `from sk1 depth=10`, `on xy at=[0,0,0]`)
 * from the slice immediately following `<verb> <id>`, using lexer tokens.
 */
export function parsePrepositionIdTail(
  afterId: string,
  prep: 'from' | 'on',
): { readonly refId: string; readonly rest: string } | null {
  if (!afterId.length || !isWhitespaceChar(afterId[0])) return null;
  const tokens = tokenizeSafePrefix(afterId);
  const t0 = tokens[0];
  const t1 = tokens[1];
  if (
    !t0 ||
    t0.kind !== 'ident' ||
    t0.value.toLowerCase() !== prep ||
    !t1 ||
    t1.kind !== 'ident' ||
    !STRICT_IDENT_RE.test(t1.value)
  ) {
    return null;
  }
  const refStart = tokenOffset(afterId, t1);
  const refEnd = refStart + t1.value.length;
  if (!isWhitespaceBefore(afterId, refStart) || !isWordBoundaryAfter(afterId, refEnd)) {
    return null;
  }
  return { refId: t1.value, rest: afterId.slice(refEnd) };
}

/**
 * Extracts a leading identifier that may contain hyphens (e.g. `material dark-steel ...`)
 * from `head.rest`, returning `{ name, rest }` or `null`.
 */
export function parseHyphenatedIdHead(
  rest: string,
): { readonly name: string; readonly rest: string } | null {
  if (!rest.length) return null;
  const ch0 = rest[0];
  if (!((ch0 >= 'A' && ch0 <= 'Z') || (ch0 >= 'a' && ch0 <= 'z') || ch0 === '_')) return null;
  let i = 1;
  while (i < rest.length) {
    const ch = rest[i];
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch === '_' || ch === '-') {
      i++;
    } else {
      break;
    }
  }
  if (rest[i - 1] === '-') return null;
  if (i < rest.length && !isWhitespaceChar(rest[i])) return null;
  return { name: rest.slice(0, i), rest: rest.slice(i) };
}

/**
 * Extracts `[from] <targetId> <keyword> <rest>` for `mirror` (`across|plane= xy|xz|yz`)
 * and `pattern` (`linear|circular`) using lexer tokens.
 */
export function parseMirrorTail(
  afterId: string,
): { readonly targetId: string; readonly plane: 'xy' | 'xz' | 'yz'; readonly rest: string } | null {
  if (!afterId.length || !isWhitespaceChar(afterId[0])) return null;
  const tokens = tokenizeSafePrefix(afterId);
  let idx = 0;
  const t2Kw = tokens[2]?.kind === 'ident' ? tokens[2].value.toLowerCase() : '';
  if (
    tokens[0]?.kind === 'ident' &&
    tokens[0].value.toLowerCase() === 'from' &&
    tokens[1]?.kind === 'ident' &&
    (t2Kw === 'across' || (t2Kw === 'plane' && tokens[3]?.kind === 'eq'))
  ) {
    idx = 1;
  }
  const tTarget = tokens[idx];
  if (!tTarget || tTarget.kind !== 'ident' || !STRICT_IDENT_RE.test(tTarget.value)) return null;
  idx++;
  const tKw = tokens[idx];
  if (!tKw || tKw.kind !== 'ident') return null;
  const kwLower = tKw.value.toLowerCase();
  if (kwLower === 'across') {
    idx++;
  } else if (kwLower === 'plane' && tokens[idx + 1]?.kind === 'eq') {
    idx += 2;
  } else {
    return null;
  }
  const tPlane = tokens[idx];
  if (!tPlane || tPlane.kind !== 'ident') return null;
  const pLower = tPlane.value.toLowerCase();
  if (pLower !== 'xy' && pLower !== 'xz' && pLower !== 'yz') return null;
  const pStart = tokenOffset(afterId, tPlane);
  const pEnd = pStart + tPlane.value.length;
  if (!isWordBoundaryAfter(afterId, pEnd)) return null;
  return { targetId: tTarget.value, plane: pLower, rest: afterId.slice(pEnd) };
}

export function parsePatternTail(
  afterId: string,
): { readonly targetId: string; readonly mode: 'linear' | 'circular'; readonly rest: string } | null {
  if (!afterId.length || !isWhitespaceChar(afterId[0])) return null;
  const tokens = tokenizeSafePrefix(afterId);
  let idx = 0;
  const t2Mode = tokens[2]?.kind === 'ident' ? tokens[2].value.toLowerCase() : '';
  if (
    tokens[0]?.kind === 'ident' &&
    tokens[0].value.toLowerCase() === 'from' &&
    tokens[1]?.kind === 'ident' &&
    (t2Mode === 'linear' || t2Mode === 'circular')
  ) {
    idx = 1;
  }
  const tTarget = tokens[idx];
  if (!tTarget || tTarget.kind !== 'ident' || !STRICT_IDENT_RE.test(tTarget.value)) return null;
  idx++;
  const tMode = tokens[idx];
  if (!tMode || tMode.kind !== 'ident') return null;
  const mLower = tMode.value.toLowerCase();
  if (mLower !== 'linear' && mLower !== 'circular') return null;
  const mStart = tokenOffset(afterId, tMode);
  const mEnd = mStart + tMode.value.length;
  if (!isWhitespaceBefore(afterId, mStart) || !isWordBoundaryAfter(afterId, mEnd)) return null;
  return { targetId: tTarget.value, mode: mLower, rest: afterId.slice(mEnd) };
}

export function parseBooleanAsTail(
  afterId2: string,
): { readonly ok: true; readonly asId?: string } | { readonly ok: false } {
  const trimmed = afterId2.trim();
  if (!trimmed) return { ok: true };
  if (!isWhitespaceChar(afterId2[0])) return { ok: false };
  let tokens: readonly Token[];
  try {
    tokens = tokenize(trimmed);
  } catch {
    return { ok: false };
  }
  if (
    tokens.length === 3 &&
    tokens[0].kind === 'ident' &&
    tokens[0].value.toLowerCase() === 'as' &&
    tokens[1].kind === 'ident' &&
    STRICT_IDENT_RE.test(tokens[1].value) &&
    tokens[2].kind === 'eof'
  ) {
    return { ok: true, asId: tokens[1].value };
  }
  return { ok: false };
}
