// run_script (A5.2, O10): a small TypeScript-like language for building a part in one call. Each command or feature
// call in it runs as the tool call it stands for (run_command, add_features, edit_feature, delete_feature) on a
// working copy, in order; one refusal and the script stops, nothing applied — the same all-or-nothing as apply_ops.
// It never makes geometry itself: everything goes through the feature tree, so undo, proposals and references work
// as for any other change. Our own lexer, parser and interpreter: no eval, no dependency.
//
//   const plate = box({ w: 100, d: 40, h: 10 })              // a command; values by the HUD's keys
//   hole(plate.top, { d: 6.6, x: 20, y: 12, pat: "row", pn: 4, pa: 20, pb: 0 })
//   for (const i of range(3)) { cylinder({ r: 2, h: 5, x: 30 + 20 * i, y: 30, z: 10 }) }
//   fillet([edge(plate.top, plate.side0)], { radius: 2 })     // faces by role, edges between two faces
//   const s = feature({ kind: "sketch", profile: "circle", center: [0, 0], radius: 5 })
//   feature({ kind: "extrude", sketch: s, height: 12 })        // a handle in feature JSON is its node index
//   edit(plate, { h: 12 })  remove(s)
//
// Statements: `const name = expr` (or `const a = 1, b = 2`), an expression, `for (const name of expr) { … }`, `if (expr) { … } else { … }`.
// Expressions: numbers, "strings", true/false, [arrays], { objects }, names, a.b, a[i], calls, + - * / %, comparisons,
// && || !, ( ). Built in: range(n) | range(a, b[, step]), min, max, abs, sqrt, round, floor, ceil, sin, cos, tan
// (degrees), PI; face({normal, pick?, on?, all?}), edge(a, b), body("b1"), ref(feature[, side]), node("f3" | index) (a
// feature there before the script), requirements([{id, source, hard?, check}]) (the part's requirements, as
// set_requirements takes them).
// A feature handle: `.top`, `.bottom`, `.cut`, `.side0` … (its faces by role), `.side(k)` or `.side("e3")`, `.face(role)`,
// `.id`, `.body` (the body it made, for commands that take bodies).
import { refusal } from '../engine/refusal';

export const SCRIPT_VERSION = 'barocss-cad-script-v1';
/** Limits: the source, the tool calls a script makes, the loop iterations, nesting. */
export const SCRIPT_LIMITS = { sourceChars: 20000, calls: 200, iterations: 2000, depth: 48, arrayItems: 1000 } as const;

export type ScriptErrorCode = 'SYNTAX' | 'UNKNOWN_NAME' | 'TYPE' | 'LIMIT' | 'REFUSED';
/** The codes a script refuses with. */
export const SCRIPT_CODES: readonly ScriptErrorCode[] = ['SYNTAX', 'UNKNOWN_NAME', 'TYPE', 'LIMIT', 'REFUSED'];
/** A script's refusal: "[CODE] line L:C: …", its line and column in `details`. */
export const scriptError = (code: ScriptErrorCode, message: string, line: number, col: number) => refusal(code, `line ${line}:${col}: ${message}`, { line, col });

// ---------------------------------------------------------------------------------------------------------
// Lexer

type TokenKind = 'num' | 'str' | 'name' | 'punct' | 'end';
interface Token { kind: TokenKind; text: string; value?: number | string; line: number; col: number }
const PUNCT = ['===', '!==', '==', '!=', '<=', '>=', '&&', '||', '(', ')', '[', ']', '{', '}', ',', '.', ':', ';', '=', '+', '-', '*', '/', '%', '<', '>', '!', '?'];
const KEYWORDS = new Set(['const', 'for', 'of', 'if', 'else', 'true', 'false', 'null', 'let', 'var', 'function', 'while', 'return']);

interface LexCursor {
  readonly source: string;
  i: number;
  line: number;
  col: number;
}

function advanceLexCursor(cur: LexCursor, n: number): void {
  for (let k = 0; k < n; k++) {
    if (cur.source[cur.i] === '\n') { cur.line++; cur.col = 1; }
    else cur.col++;
    cur.i++;
  }
}

export function lex(source: string): Token[] {
  if (source.length > SCRIPT_LIMITS.sourceChars) throw scriptError('LIMIT', `the script is ${source.length} characters (at most ${SCRIPT_LIMITS.sourceChars})`, 1, 1);
  const out: Token[] = [];
  const cur: LexCursor = { source, i: 0, line: 1, col: 1 };
  while (cur.i < source.length) {
    const c = source[cur.i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { advanceLexCursor(cur, 1); continue; }
    if (c === '/' && source[cur.i + 1] === '/') { while (cur.i < source.length && source[cur.i] !== '\n') advanceLexCursor(cur, 1); continue; }
    if (c === '/' && source[cur.i + 1] === '*') {
      const at = { line: cur.line, col: cur.col };
      advanceLexCursor(cur, 2);
      while (cur.i < source.length && !(source[cur.i] === '*' && source[cur.i + 1] === '/')) advanceLexCursor(cur, 1);
      if (cur.i >= source.length) throw scriptError('SYNTAX', 'a comment is not closed', at.line, at.col);
      advanceLexCursor(cur, 2);
      continue;
    }
    const at = { line: cur.line, col: cur.col };
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(source[cur.i + 1] ?? ''))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(cur.i))!;
      const numVal = Number(m[0]);
      if (!Number.isFinite(numVal)) throw scriptError('TYPE', `numeric literal "${m[0]}" is not a finite number`, at.line, at.col);
      out.push({ kind: 'num', text: m[0], value: numVal, ...at });
      advanceLexCursor(cur, m[0].length);
      continue;
    }
    if (c === '"' || c === "'") {
      let j = cur.i + 1, s = '';
      while (j < source.length && source[j] !== c) {
        if (source[j] === '\n') throw scriptError('SYNTAX', 'a string is not closed on its line', at.line, at.col);
        if (source[j] === '\\') { const e = source[j + 1]; s += e === 'n' ? '\n' : e === 't' ? '\t' : e; j += 2; continue; }
        s += source[j]; j++;
      }
      if (j >= source.length) throw scriptError('SYNTAX', 'a string is not closed', at.line, at.col);
      out.push({ kind: 'str', text: source.slice(cur.i, j + 1), value: s, ...at });
      advanceLexCursor(cur, j + 1 - cur.i);
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(source.slice(cur.i))!;
      out.push({ kind: 'name', text: m[0], ...at });
      advanceLexCursor(cur, m[0].length);
      continue;
    }
    const p = PUNCT.find(q => source.startsWith(q, cur.i));
    if (!p) throw scriptError('SYNTAX', `unexpected character "${c}"`, at.line, at.col);
    out.push({ kind: 'punct', text: p, ...at });
    advanceLexCursor(cur, p.length);
  }
  out.push({ kind: 'end', text: '', line: cur.line, col: cur.col });
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Parser

type Pos = { line: number; col: number };
export type Expr = Pos & (
  | { t: 'num'; v: number } | { t: 'str'; v: string } | { t: 'bool'; v: boolean } | { t: 'null' } | { t: 'name'; name: string }
  | { t: 'array'; items: Expr[] } | { t: 'object'; props: [string, Expr][] }
  | { t: 'member'; obj: Expr; prop: string } | { t: 'index'; obj: Expr; index: Expr } | { t: 'call'; callee: Expr; args: Expr[] }
  | { t: 'unary'; op: string; arg: Expr } | { t: 'binary'; op: string; left: Expr; right: Expr } | { t: 'cond'; test: Expr; then: Expr; else: Expr });
export type Stmt = Pos & (
  | { t: 'const'; name: string; init: Expr } | { t: 'consts'; decls: (Pos & { name: string; init: Expr })[] } | { t: 'expr'; expr: Expr }
  | { t: 'for'; name: string; iter: Expr; body: Stmt[] } | { t: 'if'; test: Expr; then: Stmt[]; else: Stmt[] });

const BINARY: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '===': 3, '!==': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };

interface ParseState {
  readonly tokens: Token[];
  k: number;
  depth: number;
}

function parsePeek(p: ParseState): Token { return p.tokens[p.k]; }
function parseNext(p: ParseState): Token { return p.tokens[p.k++]; }
function parseIs(p: ParseState, text: string): boolean {
  const t = parsePeek(p);
  return (t.kind === 'punct' || t.kind === 'name') && t.text === text;
}
function parseExpect(p: ParseState, text: string, what = `"${text}"`): Token {
  const t = parseNext(p);
  if (t.text !== text || (t.kind !== 'punct' && t.kind !== 'name')) {
    throw scriptError('SYNTAX', `${what} expected, found ${t.kind === 'end' ? 'the end' : `"${t.text}"`}`, t.line, t.col);
  }
  return t;
}
function parseDeeper(p: ParseState, t: Token): void {
  if (++p.depth > SCRIPT_LIMITS.depth) throw scriptError('LIMIT', `nested more than ${SCRIPT_LIMITS.depth} deep`, t.line, t.col);
}
function parseNameToken(p: ParseState, what: string): Token {
  const t = parseNext(p);
  if (t.kind !== 'name' || KEYWORDS.has(t.text)) {
    throw scriptError('SYNTAX', `${what} expected, found ${t.kind === 'end' ? 'the end' : `"${t.text}"`}`, t.line, t.col);
  }
  return t;
}
function parseSemi(p: ParseState): void {
  if (parseIs(p, ';')) parseNext(p);
}
function parseBlock(p: ParseState): Stmt[] {
  parseExpect(p, '{');
  const out: Stmt[] = [];
  while (!parseIs(p, '}')) {
    if (parsePeek(p).kind === 'end') throw scriptError('SYNTAX', '"}" expected, found the end', parsePeek(p).line, parsePeek(p).col);
    out.push(parseStatement(p));
  }
  parseNext(p);
  return out;
}
function parseStatement(p: ParseState): Stmt {
  const t = parsePeek(p);
  parseDeeper(p, t);
  try {
    if (t.kind === 'name' && (t.text === 'let' || t.text === 'var')) {
      throw scriptError('SYNTAX', `use const: names are set once (${t.text} is not part of the language)`, t.line, t.col);
    }
    if (t.kind === 'name' && (t.text === 'function' || t.text === 'while' || t.text === 'return')) {
      throw scriptError('SYNTAX', `"${t.text}" is not part of the language: use for (const … of range(n)) and calls`, t.line, t.col);
    }
    if (t.kind === 'name' && t.text === 'const') {
      // (`const a = 1, b = 2`: several names in one statement, set in order.)
      parseNext(p);
      const decls: (Pos & { name: string; init: Expr })[] = [];
      do {
        if (decls.length) parseNext(p);
        const n = parseNameToken(p, 'a name');
        parseExpect(p, '=');
        decls.push({ name: n.text, init: parseExpression(p), line: n.line, col: n.col });
      } while (parseIs(p, ','));
      parseSemi(p);
      return decls.length === 1
        ? { t: 'const', name: decls[0].name, init: decls[0].init, line: t.line, col: t.col }
        : { t: 'consts', decls, line: t.line, col: t.col };
    }
    if (t.kind === 'name' && t.text === 'for') {
      parseNext(p);
      parseExpect(p, '(');
      parseExpect(p, 'const');
      const n = parseNameToken(p, 'a name');
      parseExpect(p, 'of');
      const iter = parseExpression(p);
      parseExpect(p, ')');
      return { t: 'for', name: n.text, iter, body: parseBlock(p), line: t.line, col: t.col };
    }
    if (t.kind === 'name' && t.text === 'if') {
      parseNext(p);
      parseExpect(p, '(');
      const test = parseExpression(p);
      parseExpect(p, ')');
      const then = parseBlock(p);
      let otherwise: Stmt[] = [];
      if (parseIs(p, 'else')) {
        parseNext(p);
        otherwise = parseIs(p, 'if') ? [parseStatement(p)] : parseBlock(p);
      }
      return { t: 'if', test, then, else: otherwise, line: t.line, col: t.col };
    }
    const expr = parseExpression(p);
    if (parseIs(p, '=')) {
      const eq = parsePeek(p);
      const hint = expr.t === 'name'
        ? `use "const ${expr.name} = ..." — model scripts bind names once with const (no reassignment)`
        : 'assignment "=" is not supported; bind values with "const name = ..."';
      throw scriptError('SYNTAX', hint, eq.line, eq.col);
    }
    parseSemi(p);
    return { t: 'expr', expr, line: t.line, col: t.col };
  } finally {
    p.depth--;
  }
}
function parseExpression(p: ParseState): Expr {
  const e = parseBinary(p, 0);
  if (parseIs(p, '?')) {
    const q = parseNext(p);
    const a = parseExpression(p);
    parseExpect(p, ':');
    const b = parseExpression(p);
    return { t: 'cond', test: e, then: a, else: b, line: q.line, col: q.col };
  }
  return e;
}
function parseBinary(p: ParseState, min: number): Expr {
  let left = parseUnary(p);
  for (;;) {
    const t = parsePeek(p);
    const prec = t.kind === 'punct' ? BINARY[t.text] : undefined;
    if (prec === undefined || prec <= min) return left;
    parseNext(p);
    const right = parseBinary(p, prec);
    left = { t: 'binary', op: t.text, left, right, line: t.line, col: t.col };
  }
}
function parseUnary(p: ParseState): Expr {
  const t = parsePeek(p);
  if (t.kind === 'punct' && (t.text === '-' || t.text === '!' || t.text === '+')) {
    parseNext(p);
    parseDeeper(p, t);
    try { return { t: 'unary', op: t.text, arg: parseUnary(p), line: t.line, col: t.col }; }
    finally { p.depth--; }
  }
  return parsePostfix(p, parsePrimary(p));
}
function parsePostfix(p: ParseState, expr: Expr): Expr {
  let e = expr;
  for (;;) {
    const t = parsePeek(p);
    if (parseIs(p, '.')) {
      parseNext(p);
      const n = parseNext(p);
      if (n.kind !== 'name') throw scriptError('SYNTAX', 'a name expected after "."', n.line, n.col);
      e = { t: 'member', obj: e, prop: n.text, line: n.line, col: n.col };
      continue;
    }
    if (parseIs(p, '[')) {
      parseNext(p);
      const index = parseExpression(p);
      parseExpect(p, ']');
      e = { t: 'index', obj: e, index, line: t.line, col: t.col };
      continue;
    }
    if (parseIs(p, '(')) {
      parseNext(p);
      const args: Expr[] = [];
      while (!parseIs(p, ')')) {
        args.push(parseExpression(p));
        if (!parseIs(p, ')')) parseExpect(p, ',', '"," or ")"');
      }
      parseNext(p);
      e = { t: 'call', callee: e, args, line: t.line, col: t.col };
      continue;
    }
    return e;
  }
}
function parsePrimary(p: ParseState): Expr {
  const t = parseNext(p);
  parseDeeper(p, t);
  try {
    if (t.kind === 'num') return { t: 'num', v: t.value as number, line: t.line, col: t.col };
    if (t.kind === 'str') return { t: 'str', v: t.value as string, line: t.line, col: t.col };
    if (t.kind === 'name') {
      if (t.text === 'true' || t.text === 'false') return { t: 'bool', v: t.text === 'true', line: t.line, col: t.col };
      if (t.text === 'null') return { t: 'null', line: t.line, col: t.col };
      if (KEYWORDS.has(t.text)) throw scriptError('SYNTAX', `"${t.text}" cannot start an expression`, t.line, t.col);
      return { t: 'name', name: t.text, line: t.line, col: t.col };
    }
    if (t.text === '(') {
      const e = parseExpression(p);
      parseExpect(p, ')');
      return e;
    }
    if (t.text === '[') {
      const items: Expr[] = [];
      while (!parseIs(p, ']')) {
        items.push(parseExpression(p));
        if (!parseIs(p, ']')) parseExpect(p, ',', '"," or "]"');
      }
      parseNext(p);
      return { t: 'array', items, line: t.line, col: t.col };
    }
    if (t.text === '{') {
      const props: [string, Expr][] = [];
      while (!parseIs(p, '}')) {
        const key = parseNext(p);
        if (key.kind !== 'name' && key.kind !== 'str' && key.kind !== 'num') throw scriptError('SYNTAX', 'a property name expected', key.line, key.col);
        const name = key.kind === 'str' ? String(key.value) : key.text;
        // (A shorthand `{ w }` is `{ w: w }`.)
        if (parseIs(p, ',') || parseIs(p, '}')) {
          if (key.kind !== 'name') throw scriptError('SYNTAX', '":" expected', key.line, key.col);
          props.push([name, { t: 'name', name, line: key.line, col: key.col }]);
        } else {
          parseExpect(p, ':');
          props.push([name, parseExpression(p)]);
        }
        if (!parseIs(p, '}')) parseExpect(p, ',', '"," or "}"');
      }
      parseNext(p);
      return { t: 'object', props, line: t.line, col: t.col };
    }
    throw scriptError('SYNTAX', t.kind === 'end' ? 'the script ends too early' : `unexpected "${t.text}"`, t.line, t.col);
  } finally {
    p.depth--;
  }
}

export function parse(source: string): Stmt[] {
  const p: ParseState = { tokens: lex(source), k: 0, depth: 0 };
  const out: Stmt[] = [];
  while (parsePeek(p).kind !== 'end') out.push(parseStatement(p));
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Values and the interpreter

/** Handles: a feature the script made (or one there before, by id), a face, an edge, a body. */
export type Handle = { h: 'feature'; id: string } | { h: 'face'; sel: unknown } | { h: 'edge'; sel: unknown } | { h: 'body'; key: string };
export type Value = null | number | string | boolean | Value[] | { [k: string]: Value } | Handle | Builtin;
type Builtin = { fn: string; self?: Handle };
// (Handles and functions are told from a script's own objects by identity, not by their keys: `{h: 8}` is a value.)
const MADE = new WeakSet<object>();
const made = <T extends Handle | Builtin>(v: T): T => { MADE.add(v); return v; };
const isHandle = (v: unknown): v is Handle => typeof v === 'object' && v !== null && MADE.has(v) && 'h' in v;
const isFn = (v: unknown): v is Builtin => typeof v === 'object' && v !== null && MADE.has(v) && 'fn' in v;
const isPlainScriptObject = (v: Value): v is Record<string, Value> =>
  Boolean(v && typeof v === 'object' && !Array.isArray(v) && !isHandle(v) && !isFn(v));

/** Read-only geometry/analysis query builtins available inside `run_script` (#4792). */
export const SCRIPT_QUERY_NAMES = [
  'measure_distance',
  'measure_angle',
  'volume',
  'mass',
  'bbox',
  'requirements_check',
  'feature_props',
  'face_props',
] as const;
export type ScriptQueryName = (typeof SCRIPT_QUERY_NAMES)[number];
const SCRIPT_QUERY_SET: ReadonlySet<string> = new Set(SCRIPT_QUERY_NAMES);

/** Assembly-scope script calls blocked when `host.allowAssembly === false`. */
export const ASSEMBLY_SCRIPT_CALLS: ReadonlySet<string> = new Set([
  'add_part', 'place_part', 'add_mate', 'lock_part', 'pattern_part', 'cut_parts', 'add_assembly_step',
]);

/** What the interpreter needs from the studio: the commands' names, the feature tree and a tool call. */
export interface ScriptHost {
  commands: readonly string[];
  /** When `false`, assembly-scope script calls are refused with line numbers (default `true` for chat). */
  allowAssembly?: boolean;
  /** Node index of a feature id in the working part (−1: none). */
  indexOf(id: string): number;
  /** The feature id at a node index (null: none). */
  idAt(index: number): string | null;
  /** The body key of a feature's solid. */
  bodyOf(id: string): string;
  /** Runs one tool call on the working part; the new features' ids, optional created part id, or the refusal. */
  call(tool: string, args: Record<string, unknown>, meta?: { readonly line: number; readonly col: number }): Promise<{ ok: true; added: string[]; did: string; part?: string } | { ok: false; why: string }>;
  /** Evaluates a read-only geometry/analysis query and returns a number, boolean, or plain structured value (#4792). */
  query?(name: ScriptQueryName, args: readonly unknown[]): Promise<{ ok: true; value: Value } | { ok: false; why: string }>;
}
export interface ScriptRun {
  calls: { line: number; tool: string; did: string; features: string[] }[];
  names: Record<string, string>;
  queriesUsed: ScriptQueryName[];
}

/** Prototype-chain property names strictly forbidden in script objects and property lookups (#4792). */
const FORBIDDEN_PROPS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

const PURE: Record<string, (args: number[]) => number> = {
  min: a => Math.min(...a), max: a => Math.max(...a), abs: a => Math.abs(a[0]), sqrt: a => Math.sqrt(a[0]), round: a => Math.round(a[0]),
  floor: a => Math.floor(a[0]), ceil: a => Math.ceil(a[0]), sin: a => Math.sin(a[0] * Math.PI / 180), cos: a => Math.cos(a[0] * Math.PI / 180), tan: a => Math.tan(a[0] * Math.PI / 180),
};
const SPECIAL = new Set([
  'range', 'face', 'edge', 'body', 'ref', 'node', 'feature', 'edit', 'remove', 'requirements', 'brief',
  'set_parameters', 'add_part', 'place_part', 'add_mate', 'lock_part', 'pattern_part', 'cut_parts', 'add_assembly_step', 'set_material',
  ...SCRIPT_QUERY_NAMES,
]);

const COMMON_MISTAKE_HINTS: Readonly<Record<string, string>> = {
  propose: 'propose is an outer tool (call proposals.propose directly, or run commands directly inside model scripts)',
  accept_proposal: 'accept_proposal is an outer tool (call proposals.accept directly)',
  run_command: 'call commands directly by name inside model scripts (e.g. box({...}), fillet(...))',
  add_features: 'use feature({kind: ...}) inside model scripts',
  edit_feature: 'use edit(handle, {...}) inside model scripts',
  delete_feature: 'use remove(handle) inside model scripts',
  Math: 'call math helpers directly without Math. (sin, cos, tan, sqrt, abs, min, max, round, floor, ceil, PI)',
  set_color: 'use set_material({bodies: [...], color: "#rrggbb"}) to color bodies',
  color: 'use set_material({bodies: [...], color: "#rrggbb"}) to color bodies',
};

interface ScriptExecContext {
  readonly host: ScriptHost;
  readonly scopes: Map<string, Value>[];
  readonly run: ScriptRun;
  readonly seenQueries: Set<ScriptQueryName>;
  readonly commandOf: Map<string, string>;
  iterations: number;
  queryCalls: number;
}

function scriptFail(code: ScriptErrorCode, msg: string, at: Pos): never {
  throw scriptError(code, msg, at.line, at.col);
}
function scriptFinite(n: number, at: Pos, what: string): number {
  return Number.isFinite(n) ? n : scriptFail('TYPE', `${what} is not a finite number`, at);
}
function scriptCheckFiniteValue(v: Value, at: Pos, what: string): Value {
  if (typeof v === 'number') { if (!Number.isFinite(v)) scriptFail('TYPE', `${what} produced a non-finite number`, at); return v; }
  if (Array.isArray(v)) { for (const x of v) scriptCheckFiniteValue(x, at, what); return v; }
  if (v && typeof v === 'object' && !isHandle(v) && !isFn(v)) { for (const x of Object.values(v)) scriptCheckFiniteValue(x, at, what); }
  return v;
}
function scriptLookup(ctx: ScriptExecContext, name: string, at: Pos): Value {
  for (let s = ctx.scopes.length - 1; s >= 0; s--) if (ctx.scopes[s].has(name)) return ctx.scopes[s].get(name)!;
  if (name === 'PI') return Math.PI;
  if (hasOwn(PURE, name) || SPECIAL.has(name) || ctx.commandOf.has(name)) return made({ fn: name });
  if (hasOwn(COMMON_MISTAKE_HINTS, name)) return scriptFail('UNKNOWN_NAME', `"${name}" is not defined (hint: ${COMMON_MISTAKE_HINTS[name]})`, at);
  return scriptFail('UNKNOWN_NAME', `"${name}" is not defined${similar(name, [...ctx.commandOf.keys(), ...SPECIAL, ...Object.keys(PURE)])}`, at);
}
function scriptNum(v: Value, at: Pos, what: string): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : scriptFail('TYPE', `${what} must be a number`, at);
}
function scriptIndexOf(ctx: ScriptExecContext, id: string, at: Pos): number {
  const i = ctx.host.indexOf(id);
  return i >= 0 ? i : scriptFail('TYPE', `feature ${id} is no longer in the part`, at);
}
function scriptFaceSel(v: Value, at: Pos): unknown {
  if (typeof v === 'string') return v;
  if (isHandle(v) && v.h === 'face') return v.sel;
  return scriptFail('TYPE', 'a face: a feature\'s role (plate.top), face({…}) or a name', at);
}
/** A value as tool JSON: handles in feature JSON become node indices; functions and prototype keys refused. */
function scriptPlain(ctx: ScriptExecContext, v: Value, at: Pos): unknown {
  if (Array.isArray(v)) return v.map(x => scriptPlain(ctx, x, at));
  if (isFn(v) || typeof v === 'function') return scriptFail('TYPE', 'a function cannot be passed as a value', at);
  if (isHandle(v)) { if (v.h === 'feature') return scriptIndexOf(ctx, v.id, at); if (v.h === 'body') return v.key; return v.sel; }
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (FORBIDDEN_PROPS.has(k)) return scriptFail('TYPE', `property "${k}" is not allowed`, at);
      out[k] = scriptPlain(ctx, x, at);
    }
    return out;
  }
  if (typeof v === 'number' && !Number.isFinite(v)) return scriptFail('TYPE', 'a value is not a finite number', at);
  return v;
}
function scriptEntitySel(v: Value, at: Pos): unknown {
  if (typeof v === 'string') return v;
  if (isHandle(v) && (v.h === 'face' || v.h === 'edge')) return v.sel;
  return scriptFail('TYPE', 'an entity: a face (plate.top), edge(a, b), face({…}), or a name', at);
}
function scriptOptionalBodyTarget(ctx: ScriptExecContext, args: Value[], at: Expr & { t: 'call' }, fnName: string): string | null {
  if (args.length === 0) return null;
  if (args.length > 1) scriptFail('TYPE', `${fnName} takes at most one target (feature, body, or body key)`, at);
  const t = args[0];
  if (t === null) return null;
  if (typeof t === 'string') return t;
  if (isHandle(t) && t.h === 'body') return t.key;
  if (isHandle(t) && t.h === 'feature') { scriptIndexOf(ctx, t.id, at.args[0]); return ctx.host.bodyOf(t.id); }
  return scriptFail('TYPE', `${fnName} target must be a feature handle, body handle, or body key string`, at.args[0]);
}

async function scriptRunTool(ctx: ScriptExecContext, name: string, args: Record<string, unknown>, at: Pos): Promise<Value> {
  if (ctx.run.calls.length + ctx.queryCalls >= SCRIPT_LIMITS.calls) scriptFail('LIMIT', `more than ${SCRIPT_LIMITS.calls} commands and features in one script`, at);
  const r = await ctx.host.call(name, args, { line: at.line, col: at.col });
  if (!r.ok) return scriptFail('REFUSED', r.why, at);
  ctx.run.calls.push({ line: at.line, tool: name, did: r.did, features: r.added });
  if (typeof r.part === 'string' && r.part) return r.part;
  return r.added.length ? made({ h: 'feature', id: r.added[r.added.length - 1] }) : true;
}

async function scriptRunQuery(ctx: ScriptExecContext, name: ScriptQueryName, args: Value[], at: Expr & { t: 'call' }): Promise<Value> {
  if (ctx.run.calls.length + ctx.queryCalls >= SCRIPT_LIMITS.calls) {
    scriptFail('LIMIT', `more than ${SCRIPT_LIMITS.calls} commands and queries in one script`, at);
  }
  const queryFn = ctx.host.query;
  if (!queryFn) {
    return scriptFail('REFUSED', `read-only query "${name}" is not supported by this host`, at);
  }
  let queryArgs: unknown[];
  switch (name) {
    case 'measure_distance':
    case 'measure_angle': {
      if (args.length !== 2) scriptFail('TYPE', `${name} takes two faces or edges`, at);
      queryArgs = [scriptEntitySel(args[0], at.args[0]), scriptEntitySel(args[1], at.args[1])];
      break;
    }
    case 'volume':
    case 'mass':
    case 'bbox': {
      queryArgs = [scriptOptionalBodyTarget(ctx, args, at, name)];
      break;
    }
    case 'requirements_check': {
      if (args.length > 1) scriptFail('TYPE', 'requirements_check takes 0 or 1 optional target argument', at);
      queryArgs = [];
      break;
    }
    case 'feature_props': {
      if (args.length !== 1) scriptFail('TYPE', 'feature_props takes one feature handle, feature id, or node index', at);
      const target = args[0];
      if (isHandle(target) && target.h === 'feature') {
        scriptIndexOf(ctx, target.id, at.args[0]);
        queryArgs = [target.id];
      } else if (typeof target === 'string') {
        if (ctx.host.indexOf(target) < 0) scriptFail('REFUSED', `no feature "${target}" in the part`, at.args[0]);
        queryArgs = [target];
      } else if (typeof target === 'number' && Number.isInteger(target)) {
        const id = ctx.host.idAt(target);
        if (!id) scriptFail('REFUSED', `no feature at index ${target}`, at.args[0]);
        queryArgs = [id];
      } else {
        scriptFail('TYPE', 'feature_props takes a feature handle, feature id ("n1"), or node index', at.args[0]);
        queryArgs = [];
      }
      break;
    }
    case 'face_props': {
      if (args.length !== 1) scriptFail('TYPE', 'face_props takes one face handle or face name', at);
      queryArgs = [scriptFaceSel(args[0], at.args[0])];
      break;
    }
  }
  ctx.queryCalls++;
  if (!ctx.seenQueries.has(name)) {
    ctx.seenQueries.add(name);
    ctx.run.queriesUsed.push(name);
  }
  const res = await queryFn.call(ctx.host, name, queryArgs);
  if (!res.ok) return scriptFail('REFUSED', res.why, at);
  return scriptCheckFiniteValue(res.value, at, `${name}()`);
}

async function scriptCall(ctx: ScriptExecContext, f: Builtin, initialArgs: Value[], at: Expr & { t: 'call' }): Promise<Value> {
  let args = initialArgs;
  const name = f.fn;
  if (f.self) {
    // A feature's face by role: .side(k) (by position) or .side("e3") (by the sketch edge's id); .face(role).
    const v = args[0];
    if (name === 'side') {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return made({ h: 'face', sel: { feature: (f.self as { id: string }).id, role: `side${v}` } });
      if (typeof v === 'string') return made({ h: 'face', sel: { feature: (f.self as { id: string }).id, role: `side[${v}]` } });
      return scriptFail('TYPE', '.side takes a position (0, 1, …) or a sketch edge id ("e3")', at);
    }
    if (typeof v !== 'string') return scriptFail('TYPE', '.face takes a role ("top", "cut", "side2", …)', at);
    return made({ h: 'face', sel: { feature: (f.self as { id: string }).id, role: v } });
  }
  if (hasOwn(PURE, name)) {
    if (!args.length) scriptFail('TYPE', `${name} takes a number`, at);
    return scriptFinite(PURE[name](args.map((a, i) => scriptNum(a, at.args[i], `${name}'s argument`))), at, `${name}()`);
  }
  if (SCRIPT_QUERY_SET.has(name)) {
    return scriptRunQuery(ctx, name as ScriptQueryName, args, at);
  }
  switch (name) {
    case 'range': {
      const n = args.map((a, i) => scriptNum(a, at.args[i], 'range\'s arguments'));
      const [a, b, s] = n.length === 1 ? [0, n[0], 1] : [n[0], n[1], n[2] ?? 1];
      if (!n.length || n.length > 3 || s === 0) return scriptFail('TYPE', 'range(n), range(a, b) or range(a, b, step) with a step not 0', at);
      const out: number[] = [];
      for (let x = a; s > 0 ? x < b - 1e-12 : x > b + 1e-12; x += s) {
        out.push(x);
        if (out.length > SCRIPT_LIMITS.arrayItems) scriptFail('LIMIT', `a range of more than ${SCRIPT_LIMITS.arrayItems}`, at);
      }
      return out;
    }
    case 'face': {
      const o = args[0];
      if (!o || typeof o !== 'object' || Array.isArray(o) || isHandle(o)) return scriptFail('TYPE', 'face takes {normal: [x, y, z], pick?: "max" | "min", on?: body key, all?: true}', at);
      return made({ h: 'face', sel: scriptPlain(ctx, o, at) });
    }
    case 'edge': {
      if (args.length !== 2) scriptFail('TYPE', 'edge takes two faces (the edge between them)', at);
      return made({ h: 'edge', sel: { between: args.map((a, i) => scriptFaceSel(a, at.args[i])) } });
    }
    case 'body': {
      if (typeof args[0] !== 'string') scriptFail('TYPE', 'body takes a body key ("b1")', at);
      return made({ h: 'body', key: args[0] as string });
    }
    case 'ref': {
      const h = args[0];
      if (!isHandle(h) || h.h !== 'feature') scriptFail('TYPE', 'ref takes a feature', at);
      const side = args[1] === undefined ? 'solid' : args[1];
      if (typeof side !== 'string') scriptFail('TYPE', 'ref\'s side is a string ("solid", "negative", …)', at);
      return { node: scriptIndexOf(ctx, (h as { id: string }).id, at), side };
    }
    case 'node': {
      const v = args[0];
      if (typeof v === 'string') { if (ctx.host.indexOf(v) < 0) scriptFail('TYPE', `no feature ${v} in the part`, at); return made({ h: 'feature', id: v }); }
      if (typeof v === 'number' && Number.isInteger(v)) { const id = ctx.host.idAt(v); return id ? made({ h: 'feature', id }) : scriptFail('TYPE', `no feature at index ${v}`, at); }
      return scriptFail('TYPE', 'node takes a feature id ("f3") or a node index', at);
    }
    case 'feature': {
      if ((args.length !== 1 && args.length !== 2) || !args[0] || typeof args[0] !== 'object' || Array.isArray(args[0]) || isHandle(args[0])) {
        scriptFail('TYPE', 'feature takes one feature node ({kind: …}, as add_features takes them)', at);
      }
      const toolArgs: Record<string, unknown> = { features: [scriptPlain(ctx, args[0], at)] };
      if (args.length === 2) {
        const opts = args[1];
        if (!opts || typeof opts !== 'object' || Array.isArray(opts) || isHandle(opts)) scriptFail('TYPE', 'feature options must be {part?}', at);
        const p = (opts as Record<string, Value>).part;
        if (p !== undefined) {
          if (typeof p !== 'string' || !p) scriptFail('TYPE', 'feature option part must be a non-empty string', at);
          toolArgs.part = p;
        }
      }
      return scriptRunTool(ctx, 'add_features', toolArgs, at);
    }
    case 'set_parameters':
    case 'add_part':
    case 'place_part':
    case 'add_mate':
    case 'lock_part':
    case 'pattern_part':
    case 'cut_parts':
    case 'add_assembly_step':
    case 'set_material': {
      if (ctx.host.allowAssembly === false && ASSEMBLY_SCRIPT_CALLS.has(name)) {
        scriptFail('REFUSED', `assembly scope commands ("${name}") are disabled for this run_script call`, at);
      }
      if (args.length !== 1 || !args[0] || typeof args[0] !== 'object' || Array.isArray(args[0]) || isHandle(args[0])) {
        scriptFail('TYPE', `${name} takes an argument object ({…})`, at);
      }
      return scriptRunTool(ctx, name, scriptPlain(ctx, args[0], at) as Record<string, unknown>, at);
    }
    case 'edit': {
      const h = args[0]; if (!isHandle(h) || h.h !== 'feature') scriptFail('TYPE', 'edit takes a feature and its new values', at);
      const values = args[1]; if (!values || typeof values !== 'object' || Array.isArray(values) || isHandle(values)) scriptFail('TYPE', 'edit takes {key: value} values', at);
      await scriptRunTool(ctx, 'edit_feature', { index: scriptIndexOf(ctx, (h as { id: string }).id, at), values: scriptPlain(ctx, values, at) }, at);
      return h;
    }
    case 'requirements': {
      // (The brief as checks, A5.4: set_requirements, so a script carries what it must meet and cad-cli --check runs it.)
      if (args.length !== 1 || !Array.isArray(args[0])) scriptFail('TYPE', 'requirements takes a list of {id, source, hard?, check}', at);
      await scriptRunTool(ctx, 'set_requirements', { requirements: scriptPlain(ctx, args[0], at) }, at);
      return true;
    }
    case 'brief': {
      // (The intent, A6.1: set_brief, so a script carries its purpose, process and material with their basis.)
      if (args.length !== 1 || !args[0] || typeof args[0] !== 'object' || Array.isArray(args[0]) || isHandle(args[0])) scriptFail('TYPE', 'brief takes {field: {value, basis, source?, why?}}', at);
      await scriptRunTool(ctx, 'set_brief', { fields: scriptPlain(ctx, args[0], at) }, at);
      return true;
    }
    case 'remove': {
      const h = args[0];
      if (!isHandle(h) || h.h !== 'feature') scriptFail('TYPE', 'remove takes a feature', at);
      await scriptRunTool(ctx, 'delete_feature', { index: scriptIndexOf(ctx, (h as { id: string }).id, at) }, at);
      return true;
    }
  }
  // A command: an optional selection (a face, edge or feature, or a list of them), optional values, and optional trailing {part}.
  const command = ctx.commandOf.get(name)!;
  let selection: Value | undefined, values: Value | undefined, partTarget: string | undefined;
  if (args.length >= 2 && isPlainScriptObject(args[args.length - 1]) && Object.keys(args[args.length - 1] as object).length === 1 && typeof (args[args.length - 1] as Record<string, Value>).part === 'string' && isPlainScriptObject(args[args.length - 2])) {
    partTarget = (args[args.length - 1] as Record<string, Value>).part as string;
    args = args.slice(0, -1);
  }
  const booleanBodyCommand = command === 'union' || command === 'difference' || command === 'intersect';
  const extraSelections: Value[] = [];
  for (const [i, a] of args.entries()) {
    if (isPlainScriptObject(a) && values === undefined && i === args.length - 1) values = a;
    else if (selection === undefined && (isHandle(a) || Array.isArray(a) || typeof a === 'string')) selection = a;
    else if (booleanBodyCommand && (isHandle(a) || Array.isArray(a) || typeof a === 'string')) extraSelections.push(a);
    else scriptFail('TYPE', `${name} takes a selection (faces, edges or features) and then {values}`, at.args[i]);
  }
  const out: Record<string, unknown> = { command, ...(partTarget ? { part: partTarget } : {}) };
  if (values) out.values = scriptPlain(ctx, values, at);
  if (selection !== undefined) {
    const faces: unknown[] = [], edges: unknown[] = [], bodies: string[] = [];
    const flat = [selection, ...extraSelections].flatMap(item => Array.isArray(item) ? item : [item]);
    for (const s of flat) {
      if (typeof s === 'string') {
        if (booleanBodyCommand && !s.includes('.') && !s.includes('|')) bodies.push(s);
        else (s.includes('|') ? edges : faces).push(s);
      }
      else if (isHandle(s) && s.h === 'face') faces.push(s.sel);
      else if (isHandle(s) && s.h === 'edge') edges.push(s.sel);
      else if (isHandle(s) && s.h === 'body') bodies.push(s.key);
      else if (isHandle(s) && s.h === 'feature') bodies.push(ctx.host.bodyOf(s.id));
      else scriptFail('TYPE', 'a selection holds faces, edges, bodies or features', at);
    }
    if (faces.length) out.faces = faces;
    if (edges.length) out.edges = edges;
    if (bodies.length) out.bodies = bodies;
  }
  return scriptRunTool(ctx, 'run_command', out, at);
}

async function scriptEvaluate(ctx: ScriptExecContext, e: Expr): Promise<Value> {
  switch (e.t) {
    case 'num': return e.v;
    case 'str': return e.v;
    case 'bool': return e.v;
    case 'null': return null;
    case 'name': return scriptLookup(ctx, e.name, e);
    case 'array': {
      const out: Value[] = [];
      for (const x of e.items) out.push(await scriptEvaluate(ctx, x));
      if (out.length > SCRIPT_LIMITS.arrayItems) scriptFail('LIMIT', `a list of more than ${SCRIPT_LIMITS.arrayItems}`, e);
      return out;
    }
    case 'object': {
      const out = Object.create(null) as Record<string, Value>;
      for (const [k, x] of e.props) {
        if (FORBIDDEN_PROPS.has(k)) scriptFail('TYPE', `property "${k}" is not allowed`, x);
        out[k] = await scriptEvaluate(ctx, x);
      }
      return out;
    }
    case 'unary': {
      const v = await scriptEvaluate(ctx, e.arg);
      if (e.op === '!') return !truthy(v);
      const n = scriptNum(v, e.arg, `the operand of ${e.op}`);
      return e.op === '-' ? -n : n;
    }
    case 'binary': {
      if (e.op === '&&') { const l = await scriptEvaluate(ctx, e.left); return truthy(l) ? scriptEvaluate(ctx, e.right) : l; }
      if (e.op === '||') { const l = await scriptEvaluate(ctx, e.left); return truthy(l) ? l : scriptEvaluate(ctx, e.right); }
      const l = await scriptEvaluate(ctx, e.left), r = await scriptEvaluate(ctx, e.right);
      if (e.op === '==' || e.op === '===') return same(l, r);
      if (e.op === '!=' || e.op === '!==') return !same(l, r);
      if (e.op === '+' && (typeof l === 'string' || typeof r === 'string')) {
        if (isHandle(l) || isHandle(r) || typeof l === 'object' || typeof r === 'object' || typeof l === 'function' || typeof r === 'function') scriptFail('TYPE', '+ joins numbers or strings', e);
        return `${l as string}${r as string}`;
      }
      const a = scriptNum(l, e.left, `the left of ${e.op}`), b = scriptNum(r, e.right, `the right of ${e.op}`);
      switch (e.op) {
        case '+': return scriptFinite(a + b, e, 'the result of +');
        case '-': return scriptFinite(a - b, e, 'the result of -');
        case '*': return scriptFinite(a * b, e, 'the result of *');
        case '/': return b === 0 ? scriptFail('TYPE', 'division by zero', e) : scriptFinite(a / b, e, 'the result of /');
        case '%': return b === 0 ? scriptFail('TYPE', 'division by zero', e) : scriptFinite(a % b, e, 'the result of %');
        case '<': return a < b;
        case '>': return a > b;
        case '<=': return a <= b;
        case '>=': return a >= b;
      }
      return scriptFail('SYNTAX', `unknown operator ${e.op}`, e);
    }
    case 'cond': return truthy(await scriptEvaluate(ctx, e.test)) ? scriptEvaluate(ctx, e.then) : scriptEvaluate(ctx, e.else);
    case 'index': {
      const o = await scriptEvaluate(ctx, e.obj), i = await scriptEvaluate(ctx, e.index);
      if (Array.isArray(o)) {
        const n = scriptNum(i, e.index, 'an index');
        if (!Number.isInteger(n) || n < 0 || n >= o.length) scriptFail('TYPE', `index ${n} is outside the list (0–${o.length - 1})`, e.index);
        return o[n];
      }
      if (o && typeof o === 'object' && !isHandle(o) && !isFn(o) && typeof i === 'string') {
        if (FORBIDDEN_PROPS.has(i) || !hasOwn(o, i)) scriptFail('TYPE', `no property "${i}"`, e);
        return (o as Record<string, Value>)[i];
      }
      return scriptFail('TYPE', 'only lists and objects can be indexed', e);
    }
    case 'member': {
      const o = await scriptEvaluate(ctx, e.obj);
      if (isHandle(o) && o.h === 'feature') {
        if (e.prop === 'id') return o.id;
        if (e.prop === 'body') return made({ h: 'body', key: ctx.host.bodyOf(o.id) });
        if (e.prop === 'side' || e.prop === 'face') return made({ fn: e.prop, self: o });
        return made({ h: 'face', sel: { feature: o.id, role: e.prop } });
      }
      if (Array.isArray(o) && e.prop === 'length') return o.length;
      if (o && typeof o === 'object' && !isHandle(o) && !isFn(o) && !Array.isArray(o)) {
        if (FORBIDDEN_PROPS.has(e.prop) || !hasOwn(o, e.prop)) scriptFail('TYPE', `no property "${e.prop}"`, e);
        return (o as Record<string, Value>)[e.prop];
      }
      return scriptFail('TYPE', `"${e.prop}" of something that has none`, e);
    }
    case 'call': {
      const callee = await scriptEvaluate(ctx, e.callee);
      if (!isFn(callee)) return scriptFail('TYPE', 'only commands and built-in functions can be called', e.callee);
      const args: Value[] = [];
      for (const a of e.args) args.push(await scriptEvaluate(ctx, a));
      return scriptCall(ctx, callee, args, e);
    }
  }
}

async function scriptDeclare(ctx: ScriptExecContext, name: string, init: Expr, at: Pos): Promise<void> {
  const scope = ctx.scopes[ctx.scopes.length - 1];
  if (scope.has(name)) scriptFail('TYPE', `"${name}" is already set`, at);
  const v = await scriptEvaluate(ctx, init);
  scope.set(name, v);
  if (ctx.scopes.length === 1 && isHandle(v) && v.h === 'feature') ctx.run.names[name] = v.id;
}

async function scriptExec(ctx: ScriptExecContext, stmts: Stmt[]): Promise<void> {
  for (const s of stmts) {
    if (s.t === 'const') await scriptDeclare(ctx, s.name, s.init, s);
    else if (s.t === 'consts') for (const d of s.decls) await scriptDeclare(ctx, d.name, d.init, d);
    else if (s.t === 'expr') await scriptEvaluate(ctx, s.expr);
    else if (s.t === 'if') {
      const c = await scriptEvaluate(ctx, s.test);
      ctx.scopes.push(new Map());
      try { await scriptExec(ctx, truthy(c) ? s.then : s.else); }
      finally { ctx.scopes.pop(); }
    } else {
      const items = await scriptEvaluate(ctx, s.iter);
      if (!Array.isArray(items)) scriptFail('TYPE', 'for … of takes a list (range(n) makes one)', s.iter);
      for (const item of items as Value[]) {
        if (++ctx.iterations > SCRIPT_LIMITS.iterations) scriptFail('LIMIT', `more than ${SCRIPT_LIMITS.iterations} loop iterations`, s);
        ctx.scopes.push(new Map([[s.name, item]]));
        try { await scriptExec(ctx, s.body); }
        finally { ctx.scopes.pop(); }
      }
    }
  }
}

/** Runs a parsed script against the host. Throws a refusal (scriptError: typed, with its line) on the first problem. */
export async function runScript(program: Stmt[], host: ScriptHost): Promise<ScriptRun> {
  const ctx: ScriptExecContext = {
    host,
    scopes: [new Map()],
    run: { calls: [], names: {}, queriesUsed: [] },
    seenQueries: new Set<ScriptQueryName>(),
    commandOf: new Map(host.commands.map(c => [c.replace(/-/g, '_'), c])),
    iterations: 0,
    queryCalls: 0,
  };
  await scriptExec(ctx, program);
  return ctx.run;
}

const truthy = (v: Value) => v !== false && v !== 0 && v !== '' && v !== null;
const same = (a: Value, b: Value) => JSON.stringify(a) === JSON.stringify(b);
function similar(name: string, known: string[]): string {
  const near = known.filter(k => k.startsWith(name.slice(0, 3)) || name.startsWith(k.slice(0, 3))).slice(0, 4);
  return near.length ? ` (did you mean ${near.join(', ')}?)` : '';
}
