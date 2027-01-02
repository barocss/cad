/**
 * Pure, zero-dependency BaroCAD expression AST & recursive-descent parser powered
 * by the single shared BaroCAD lexer (`parser/lexer.ts`).
 *
 * Eliminates the duplicate hand-rolled tokenizer previously embedded in `expr.ts`
 * and exposes immutable `ExprNode` trees for evaluation, static analysis, and
 * semantic linting with a bounded LRU parse cache.
 */
import { UNIT_SPECS } from '../exprDimensions.js';
import { LexError, tokenize, type Token } from './lexer.js';

export type ExprUnaryOp = '+' | '-' | '!';
export type ExprBinaryOp =
  | '||'
  | '&&'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '^';

export type ExprNode =
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'ident'; readonly name: string }
  | { readonly kind: 'unary'; readonly op: ExprUnaryOp; readonly operand: ExprNode }
  | { readonly kind: 'binary'; readonly op: ExprBinaryOp; readonly left: ExprNode; readonly right: ExprNode }
  | { readonly kind: 'ternary'; readonly cond: ExprNode; readonly whenTrue: ExprNode; readonly whenFalse: ExprNode }
  | { readonly kind: 'list'; readonly items: readonly ExprNode[] }
  | { readonly kind: 'index'; readonly target: ExprNode; readonly index: ExprNode }
  | { readonly kind: 'call'; readonly callee: string; readonly args: readonly ExprNode[] }
  | { readonly kind: 'unit'; readonly operand: ExprNode; readonly unit: string; readonly power?: ExprNode };

export interface ExprIdentifierRefs {
  readonly vars: ReadonlySet<string>;
  readonly calls: ReadonlySet<string>;
}

type ExprLexToken =
  | { readonly kind: 'num'; readonly value: number }
  | { readonly kind: 'id'; readonly value: string }
  | { readonly kind: 'op'; readonly value: string };

interface ExprParseState {
  readonly raw: string;
  readonly tokens: readonly ExprLexToken[];
  pos: number;
  depth: number;
}

const ALLOWED_EXPR_OPS: ReadonlySet<string> = new Set([
  '+', '-', '*', '/', '%', '^', '(', ')', ',', '?', ':', '<', '>', '!', '[', ']',
  '<=', '>=', '==', '!=', '&&', '||',
]);

const EXPR_AST_CACHE_MAX = 512;
const EXPR_AST_CACHE = new Map<string, ExprNode>();

function tokenizeExpressionViaSharedLexer(raw: string): ExprLexToken[] {
  let rawTokens: Token[];
  try {
    rawTokens = tokenize(raw, { stripComments: false });
  } catch (err) {
    if (err instanceof LexError) {
      const chMatch = /Unexpected character "([^"]+)"/.exec(err.message);
      if (chMatch) {
        throw new Error(`Unexpected character "${chMatch[1]}" in expression "${raw}"`);
      }
      throw new Error(`Invalid expression "${raw}": ${err.message}`);
    }
    throw err;
  }

  const out: ExprLexToken[] = [];
  const end = rawTokens.length - 1; // exclude trailing 'eof'
  for (let i = 0; i < end; i++) {
    const tok = rawTokens[i];
    if (tok.kind === 'number') {
      const next = i + 1 < end ? rawTokens[i + 1] : undefined;
      const adjacentNext =
        next !== undefined && next.line === tok.line && next.col === tok.col + tok.value.length;
      if (adjacentNext && next.kind === 'number') {
        throw new Error(`Invalid number "${tok.value}${next.value}"`);
      }
      if (adjacentNext && next.kind === 'dot') {
        // Support trailing-decimal numeric literals (`1.`, `1. + 2`, `1.mm`, `1.e2`, `1.E-2`)
        // while keeping `lexer.ts` strict on `1.foo` member tokenization.
        if (tok.value.includes('.') || tok.value.includes('e') || tok.value.includes('E')) {
          throw new Error(`Invalid number "${tok.value}."`);
        }
        const afterDot = i + 2 < end ? rawTokens[i + 2] : undefined;
        const adjacentAfterDot =
          afterDot !== undefined && afterDot.line === next.line && afterDot.col === next.col + 1;
        if (adjacentAfterDot && afterDot.kind === 'dot') {
          throw new Error(`Invalid number "${tok.value}.."`);
        }
        if (adjacentAfterDot && afterDot.kind === 'ident') {
          const sciUnitMatch = /^([eE][0-9]+)([A-Za-z]+)?$/.exec(afterDot.value);
          if (sciUnitMatch && (!sciUnitMatch[2] || UNIT_SPECS.has(sciUnitMatch[2]))) {
            const rawSci = `${tok.value}.${sciUnitMatch[1]}`;
            const sciNum = Number(rawSci);
            if (!Number.isFinite(sciNum)) throw new Error(`Invalid number "${rawSci}"`);
            out.push({ kind: 'num', value: sciNum });
            if (sciUnitMatch[2]) out.push({ kind: 'id', value: sciUnitMatch[2] });
            i += 2;
            continue;
          }
          if (afterDot.value === 'e' || afterDot.value === 'E') {
            const signTok = i + 3 < end ? rawTokens[i + 3] : undefined;
            const expTok = i + 4 < end ? rawTokens[i + 4] : undefined;
            const adjSign =
              signTok !== undefined &&
              signTok.kind === 'op' &&
              (signTok.value === '+' || signTok.value === '-') &&
              signTok.line === afterDot.line &&
              signTok.col === afterDot.col + 1;
            const adjExp =
              adjSign &&
              expTok !== undefined &&
              expTok.kind === 'number' &&
              /^[0-9]+$/.test(expTok.value) &&
              expTok.line === signTok.line &&
              expTok.col === signTok.col + 1;
            if (!adjExp) {
              throw new Error(`Invalid number "${tok.value}.${afterDot.value}${adjSign ? signTok.value : ''}"`);
            }
            const rawSci = `${tok.value}.${afterDot.value}${signTok.value}${expTok.value}`;
            const sciNum = Number(rawSci);
            if (!Number.isFinite(sciNum)) throw new Error(`Invalid number "${rawSci}"`);
            out.push({ kind: 'num', value: sciNum });
            i += 4;
            continue;
          }
          if (!UNIT_SPECS.has(afterDot.value)) {
            throw new Error(`Invalid number "${tok.value}.${afterDot.value}"`);
          }
        }
        const num = Number(tok.value);
        if (!Number.isFinite(num)) throw new Error(`Invalid number "${tok.value}."`);
        out.push({ kind: 'num', value: num });
        i += 1; // consume trailing '.'
        continue;
      }
      if (adjacentNext && next.kind === 'ident' && !UNIT_SPECS.has(next.value)) {
        throw new Error(`Invalid number "${tok.value}${next.value}"`);
      }
      const num = Number(tok.value);
      if (!Number.isFinite(num)) {
        throw new Error(`Invalid number "${tok.value}"`);
      }
      out.push({ kind: 'num', value: num });
      continue;
    }

    if (tok.kind === 'ident') {
      if (tok.value.includes('$')) {
        throw new Error(`Unexpected character "$" in expression "${raw}"`);
      }
      out.push({ kind: 'id', value: tok.value });
      continue;
    }

    if (tok.kind === 'string') {
      throw new Error(`Unexpected character "\\"" in expression "${raw}"`);
    }

    if (
      tok.kind === 'lparen' ||
      tok.kind === 'rparen' ||
      tok.kind === 'lbracket' ||
      tok.kind === 'rbracket' ||
      tok.kind === 'comma' ||
      tok.kind === 'colon' ||
      (tok.kind === 'op' && ALLOWED_EXPR_OPS.has(tok.value))
    ) {
      out.push({ kind: 'op', value: tok.value });
      continue;
    }

    throw new Error(`Unexpected character "${tok.value}" in expression "${raw}"`);
  }
  return out;
}

function parseExprTernary(st: ExprParseState): ExprNode {
  if (++st.depth > 64) throw new Error('Expression nesting too deep');
  const cond = parseExprOr(st);
  if (st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === '?') {
    st.pos++;
    const whenTrue = parseExprTernary(st);
    const colon = st.tokens[st.pos++];
    if (!colon || colon.kind !== 'op' || colon.value !== ':') {
      throw new Error(`Missing ":" in ternary expression "${st.raw}"`);
    }
    const whenFalse = parseExprTernary(st);
    st.depth--;
    return { kind: 'ternary', cond, whenTrue, whenFalse };
  }
  st.depth--;
  return cond;
}

function parseExprOr(st: ExprParseState): ExprNode {
  let left = parseExprAnd(st);
  while (st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === '||') {
    st.pos++;
    left = { kind: 'binary', op: '||', left, right: parseExprAnd(st) };
  }
  return left;
}

function parseExprAnd(st: ExprParseState): ExprNode {
  let left = parseExprEquality(st);
  while (st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === '&&') {
    st.pos++;
    left = { kind: 'binary', op: '&&', left, right: parseExprEquality(st) };
  }
  return left;
}

function parseExprEquality(st: ExprParseState): ExprNode {
  let left = parseExprComparison(st);
  while (
    st.tokens[st.pos]?.kind === 'op' &&
    (st.tokens[st.pos].value === '==' || st.tokens[st.pos].value === '!=')
  ) {
    const op = String(st.tokens[st.pos++].value) as '==' | '!=';
    left = { kind: 'binary', op, left, right: parseExprComparison(st) };
  }
  return left;
}

function parseExprComparison(st: ExprParseState): ExprNode {
  let left = parseExprAdd(st);
  while (
    st.tokens[st.pos]?.kind === 'op' &&
    (st.tokens[st.pos].value === '<' ||
      st.tokens[st.pos].value === '<=' ||
      st.tokens[st.pos].value === '>' ||
      st.tokens[st.pos].value === '>=')
  ) {
    const op = String(st.tokens[st.pos++].value) as '<' | '<=' | '>' | '>=';
    left = { kind: 'binary', op, left, right: parseExprAdd(st) };
  }
  return left;
}

function parseExprAdd(st: ExprParseState): ExprNode {
  let left = parseExprMul(st);
  while (
    st.tokens[st.pos]?.kind === 'op' &&
    (st.tokens[st.pos].value === '+' || st.tokens[st.pos].value === '-')
  ) {
    const op = String(st.tokens[st.pos++].value) as '+' | '-';
    left = { kind: 'binary', op, left, right: parseExprMul(st) };
  }
  return left;
}

function parseExprMul(st: ExprParseState): ExprNode {
  let left = parseExprUnary(st);
  while (
    st.tokens[st.pos]?.kind === 'op' &&
    (st.tokens[st.pos].value === '*' ||
      st.tokens[st.pos].value === '/' ||
      st.tokens[st.pos].value === '%')
  ) {
    const op = String(st.tokens[st.pos++].value) as '*' | '/' | '%';
    left = { kind: 'binary', op, left, right: parseExprUnary(st) };
  }
  return left;
}

function parseExprUnary(st: ExprParseState): ExprNode {
  const ops: ExprUnaryOp[] = [];
  while (
    st.tokens[st.pos]?.kind === 'op' &&
    (st.tokens[st.pos].value === '+' ||
      st.tokens[st.pos].value === '-' ||
      st.tokens[st.pos].value === '!')
  ) {
    if (ops.length + 1 > 64) throw new Error('Expression nesting too deep');
    ops.push(String(st.tokens[st.pos++].value) as ExprUnaryOp);
  }
  let cur = parseExprPow(st);
  for (let i = ops.length - 1; i >= 0; i--) {
    cur = { kind: 'unary', op: ops[i], operand: cur };
  }
  return cur;
}

function parseExprPow(st: ExprParseState): ExprNode {
  const base = parseExprPostfix(st);
  if (st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === '^') {
    st.pos++;
    if (++st.depth > 64) throw new Error('Expression nesting too deep');
    const right = parseExprUnary(st);
    st.depth--;
    return { kind: 'binary', op: '^', left: base, right };
  }
  return base;
}

function parseExprPostfix(st: ExprParseState): ExprNode {
  let cur = parseExprPrimary(st);
  while (st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === '[') {
    st.pos++;
    const index = parseExprTernary(st);
    const closeBracket = st.tokens[st.pos++];
    if (!closeBracket || closeBracket.kind !== 'op' || closeBracket.value !== ']') {
      throw new Error(`Missing closing "]" in list index expression "${st.raw}"`);
    }
    cur = { kind: 'index', target: cur, index };
  }

  const next = st.tokens[st.pos];
  if (
    next?.kind === 'id' &&
    UNIT_SPECS.has(next.value) &&
    !(st.tokens[st.pos + 1]?.kind === 'op' && st.tokens[st.pos + 1]?.value === '(')
  ) {
    const unit = String(st.tokens[st.pos++].value);
    // Compound unit powers such as `57.6 mm^2`, `10 cm^2`, `2 cm^3`, `10 mm^-1` bind `^`
    // to the unit itself (`cur * (1 <unit>)^exp`), whereas `(10 cm)^2` parenthesizes the
    // scalar+unit before `^` so `(10 cm)^2 = 10000` (#6710).
    if (st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === '^') {
      st.pos++;
      if (++st.depth > 64) throw new Error('Expression nesting too deep');
      const power = parseExprUnary(st);
      st.depth--;
      return { kind: 'unit', operand: cur, unit, power };
    }
    return { kind: 'unit', operand: cur, unit };
  }
  return cur;
}

function parseExprPrimary(st: ExprParseState): ExprNode {
  if (++st.depth > 64) throw new Error('Expression nesting too deep');
  const tok = st.tokens[st.pos];
  if (!tok) throw new Error(`Unexpected end of expression "${st.raw}"`);
  if (tok.kind === 'num') {
    st.pos++;
    st.depth--;
    return { kind: 'number', value: tok.value };
  }
  if (tok.kind === 'op' && tok.value === '[') {
    st.pos++;
    const items: ExprNode[] = [];
    if (!(st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === ']')) {
      items.push(parseExprTernary(st));
      while (st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === ',') {
        st.pos++;
        if (st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === ']') {
          throw new Error(`Unexpected trailing "," in list literal "${st.raw}"`);
        }
        items.push(parseExprTernary(st));
      }
    }
    const close = st.tokens[st.pos++];
    if (!close || close.kind !== 'op' || close.value !== ']') {
      throw new Error(`Missing closing "]" in list literal "${st.raw}"`);
    }
    if (items.length === 0) {
      throw new Error(`Empty list literal "[]" is not allowed in "${st.raw}"`);
    }
    st.depth--;
    return { kind: 'list', items };
  }
  if (tok.kind === 'op' && tok.value === '(') {
    st.pos++;
    const v = parseExprTernary(st);
    const close = st.tokens[st.pos++];
    if (!close || close.kind !== 'op' || close.value !== ')') {
      throw new Error(`Missing closing ")" in "${st.raw}"`);
    }
    st.depth--;
    return v;
  }
  if (tok.kind === 'id') {
    st.pos++;
    const name = tok.value;
    if (st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === '(') {
      st.pos++;
      const args: ExprNode[] = [];
      if (!(st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === ')')) {
        args.push(parseExprTernary(st));
        while (st.tokens[st.pos]?.kind === 'op' && st.tokens[st.pos].value === ',') {
          st.pos++;
          args.push(parseExprTernary(st));
        }
      }
      const close = st.tokens[st.pos++];
      if (!close || close.kind !== 'op' || close.value !== ')') {
        throw new Error(`Missing ")" after ${name}(...)`);
      }
      st.depth--;
      return { kind: 'call', callee: name, args };
    }
    st.depth--;
    return { kind: 'ident', name };
  }
  throw new Error(`Unexpected token "${tok.value}" in "${st.raw}"`);
}

function freezeExprTree(root: ExprNode): ExprNode {
  const stack: ExprNode[] = [root];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (Object.isFrozen(n)) continue;
    switch (n.kind) {
      case 'unary':
        stack.push(n.operand);
        break;
      case 'unit':
        stack.push(n.operand);
        if (n.power) stack.push(n.power);
        break;
      case 'binary':
        stack.push(n.left, n.right);
        break;
      case 'ternary':
        stack.push(n.cond, n.whenTrue, n.whenFalse);
        break;
      case 'list':
        Object.freeze(n.items);
        for (const item of n.items) stack.push(item);
        break;
      case 'index':
        stack.push(n.target, n.index);
        break;
      case 'call':
        Object.freeze(n.args);
        for (const arg of n.args) stack.push(arg);
        break;
      case 'number':
      case 'ident':
        break;
    }
    Object.freeze(n);
  }
  return root;
}

/**
 * Parses a BaroCAD expression string into a deeply frozen, immutable `ExprNode` AST using
 * the shared `parser/lexer.ts` tokenizer (with a bounded LRU cache for repeated formulas/loops).
 */
export function parseExpr(raw: string): ExprNode {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Empty expression');
  const cached = EXPR_AST_CACHE.get(trimmed);
  if (cached !== undefined) {
    EXPR_AST_CACHE.delete(trimmed);
    EXPR_AST_CACHE.set(trimmed, cached);
    return cached;
  }

  const tokens = tokenizeExpressionViaSharedLexer(trimmed);
  if (tokens.length === 0) throw new Error('Empty expression');
  const state: ExprParseState = { raw, tokens, pos: 0, depth: 0 };
  const root = freezeExprTree(parseExprTernary(state));
  if (state.pos < tokens.length) {
    throw new Error(`Unexpected trailing token "${tokens[state.pos].value}" in "${raw}"`);
  }

  if (EXPR_AST_CACHE.size >= EXPR_AST_CACHE_MAX) {
    const oldest = EXPR_AST_CACHE.keys().next().value;
    if (oldest !== undefined) EXPR_AST_CACHE.delete(oldest);
  }
  EXPR_AST_CACHE.set(trimmed, root);
  return root;
}

/**
 * Iteratively collects all referenced variable identifiers (including built-in constants
 * such as `PI`/`pi`, matching how `calls` includes built-in functions such as `sin`/`min`)
 * and function call names in an `ExprNode` tree without recursion stack risk.
 */
export function collectExprIdentifiers(node: ExprNode): ExprIdentifierRefs {
  const vars = new Set<string>();
  const calls = new Set<string>();
  const stack: ExprNode[] = [node];
  while (stack.length > 0) {
    const n = stack.pop()!;
    switch (n.kind) {
      case 'number':
        break;
      case 'ident':
        vars.add(n.name);
        break;
      case 'unary':
        stack.push(n.operand);
        break;
      case 'unit':
        stack.push(n.operand);
        if (n.power) stack.push(n.power);
        break;
      case 'binary':
        stack.push(n.right, n.left);
        break;
      case 'ternary':
        stack.push(n.whenFalse, n.whenTrue, n.cond);
        break;
      case 'list':
        for (let i = n.items.length - 1; i >= 0; i--) stack.push(n.items[i]);
        break;
      case 'index':
        stack.push(n.index, n.target);
        break;
      case 'call':
        calls.add(n.callee);
        for (let i = n.args.length - 1; i >= 0; i--) stack.push(n.args[i]);
        break;
    }
  }
  return { vars, calls };
}
