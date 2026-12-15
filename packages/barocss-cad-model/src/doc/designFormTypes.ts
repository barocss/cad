// Declarative JSON Design Form schema types persisted inside `.bcad` documents (#3889).

export type DesignFormFieldType =
  | 'length'
  | 'angle'
  | 'number'
  | 'enum'
  | 'boolean'
  | 'text'
  | 'selection';

export type DesignFormSelectionTargetKind = 'body' | 'face' | 'edge' | 'vertex' | 'sketch';

export type DesignFormFieldBinding =
  | { readonly kind: 'parameter'; readonly parameter: string }
  | { readonly kind: 'configuration' }
  | {
      readonly kind: 'pluginCommand';
      readonly commandId?: string;
      readonly pluginId?: string;
      readonly featureId?: string;
      readonly arg: string;
    };

export interface DesignFormEnumOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

export interface DesignFormFieldBase {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly required?: boolean;
  readonly readOnly?: boolean;
  readonly group?: string;
  readonly section?: string;
  /** Safe conditional visibility expression over form field IDs and document parameters. */
  readonly visibleWhen?: string;
  readonly binding: DesignFormFieldBinding;
}

export interface DesignFormNumericField extends DesignFormFieldBase {
  readonly type: 'length' | 'angle' | 'number';
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
  readonly defaultValue?: number;
}

export interface DesignFormEnumField extends DesignFormFieldBase {
  readonly type: 'enum';
  readonly options: readonly DesignFormEnumOption[];
  readonly defaultValue?: string;
}

export interface DesignFormBooleanField extends DesignFormFieldBase {
  readonly type: 'boolean';
  readonly defaultValue?: boolean;
}

export interface DesignFormTextField extends DesignFormFieldBase {
  readonly type: 'text';
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly defaultValue?: string;
}

export interface DesignFormSelectionField extends DesignFormFieldBase {
  readonly type: 'selection';
  readonly targetKind: DesignFormSelectionTargetKind;
  readonly multiple?: boolean;
  readonly minCount?: number;
  readonly maxCount?: number;
  readonly defaultValue?: string | readonly string[];
}

export type DesignFormField =
  | DesignFormNumericField
  | DesignFormEnumField
  | DesignFormBooleanField
  | DesignFormTextField
  | DesignFormSelectionField;

export interface DesignFormLayoutSection {
  readonly id: string;
  readonly kind: 'group' | 'section';
  readonly title: string;
  readonly description?: string;
  readonly collapsible?: boolean;
  readonly collapsed?: boolean;
  readonly visibleWhen?: string;
  readonly fields: readonly string[];
}

export interface DesignFormTarget {
  readonly kind: 'document' | 'plugin-feature';
  readonly pluginId?: string;
  readonly featureKind?: string;
  readonly featureId?: string;
  readonly commandId?: string;
}

export interface DesignFormDefinition {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly version: 1;
  readonly target?: DesignFormTarget;
  readonly layout?: readonly DesignFormLayoutSection[];
  readonly fields: readonly DesignFormField[];
}

export type DesignFormFieldValue = number | string | boolean | readonly string[];

// ---------------------------------------------------------------------------
// Safe Bounded Recursive-Descent `visibleWhen` Parser & Evaluator (zero eval)
// ---------------------------------------------------------------------------

export const MAX_VISIBLE_WHEN_LENGTH = 256;
export const MAX_VISIBLE_WHEN_TOKENS = 96;
export const MAX_VISIBLE_WHEN_DEPTH = 16;

type VwToken =
  | { readonly kind: 'num'; readonly value: number }
  | { readonly kind: 'str'; readonly value: string }
  | { readonly kind: 'bool'; readonly value: boolean }
  | { readonly kind: 'null' }
  | { readonly kind: 'id'; readonly name: string }
  | { readonly kind: 'op'; readonly op: '||' | '&&' | '==' | '!=' | '<=' | '>=' | '<' | '>' | '+' | '-' | '*' | '/' | '!' }
  | { readonly kind: 'lparen' }
  | { readonly kind: 'rparen' };

type VwAst =
  | { readonly kind: 'lit'; readonly value: number | string | boolean | null }
  | { readonly kind: 'id'; readonly name: string }
  | { readonly kind: 'unary'; readonly op: '!' | '-'; readonly arg: VwAst }
  | {
      readonly kind: 'bin';
      readonly op: '||' | '&&' | '==' | '!=' | '<=' | '>=' | '<' | '>' | '+' | '-' | '*' | '/';
      readonly left: VwAst;
      readonly right: VwAst;
    };

function tokenizeVisibleWhen(src: string): VwToken[] | null {
  if (typeof src !== 'string') return null;
  const text = src.trim();
  if (!text || text.length > MAX_VISIBLE_WHEN_LENGTH) return null;

  const tokens: VwToken[] = [];
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (tokens.length >= MAX_VISIBLE_WHEN_TOKENS) return null;

    const two = text.slice(i, i + 2);
    if (two === '||' || two === '&&' || two === '==' || two === '!=' || two === '<=' || two === '>=') {
      tokens.push({ kind: 'op', op: two });
      i += 2;
      continue;
    }

    if (ch === '(') { tokens.push({ kind: 'lparen' }); i++; continue; }
    if (ch === ')') { tokens.push({ kind: 'rparen' }); i++; continue; }
    if (ch === '!' || ch === '<' || ch === '>' || ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ kind: 'op', op: ch });
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let out = '';
      let closed = false;
      while (i < n) {
        const c = text[i];
        if (c === '\\' && i + 1 < n) {
          out += text[i + 1];
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          closed = true;
          break;
        }
        out += c;
        i++;
      }
      if (!closed) return null;
      tokens.push({ kind: 'str', value: out });
      continue;
    }

    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < n && text[i + 1] >= '0' && text[i + 1] <= '9')) {
      const start = i;
      let hasDot = false;
      while (i < n && ((text[i] >= '0' && text[i] <= '9') || (!hasDot && text[i] === '.'))) {
        if (text[i] === '.') hasDot = true;
        i++;
      }
      if (i < n && (text[i] === 'e' || text[i] === 'E')) {
        i++;
        if (i < n && (text[i] === '+' || text[i] === '-')) i++;
        const expStart = i;
        while (i < n && text[i] >= '0' && text[i] <= '9') i++;
        if (i === expStart) return null;
      }
      const val = Number(text.slice(start, i));
      if (!Number.isFinite(val)) return null;
      tokens.push({ kind: 'num', value: val });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_.-]/.test(text[i])) i++;
      const word = text.slice(start, i);
      if (word === 'true') tokens.push({ kind: 'bool', value: true });
      else if (word === 'false') tokens.push({ kind: 'bool', value: false });
      else if (word === 'null') tokens.push({ kind: 'null' });
      else if (word === 'and') tokens.push({ kind: 'op', op: '&&' });
      else if (word === 'or') tokens.push({ kind: 'op', op: '||' });
      else if (word === 'not') tokens.push({ kind: 'op', op: '!' });
      else tokens.push({ kind: 'id', name: word });
      continue;
    }

    return null;
  }

  return tokens.length > 0 ? tokens : null;
}

function parseVisibleWhenAst(src: string): VwAst | null {
  const tokens = tokenizeVisibleWhen(src);
  if (!tokens) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseOr = (depth: number): VwAst | null => {
    if (depth > MAX_VISIBLE_WHEN_DEPTH) return null;
    let left = parseAnd(depth + 1);
    if (!left) return null;
    while (peek()?.kind === 'op' && (peek() as { op: string }).op === '||') {
      consume();
      const right = parseAnd(depth + 1);
      if (!right) return null;
      left = { kind: 'bin', op: '||', left, right };
    }
    return left;
  };

  const parseAnd = (depth: number): VwAst | null => {
    if (depth > MAX_VISIBLE_WHEN_DEPTH) return null;
    let left = parseEquality(depth + 1);
    if (!left) return null;
    while (peek()?.kind === 'op' && (peek() as { op: string }).op === '&&') {
      consume();
      const right = parseEquality(depth + 1);
      if (!right) return null;
      left = { kind: 'bin', op: '&&', left, right };
    }
    return left;
  };

  const parseEquality = (depth: number): VwAst | null => {
    if (depth > MAX_VISIBLE_WHEN_DEPTH) return null;
    let left = parseRelational(depth + 1);
    if (!left) return null;
    while (peek()?.kind === 'op' && ((peek() as { op: string }).op === '==' || (peek() as { op: string }).op === '!=')) {
      const op = (consume() as { kind: 'op'; op: '==' | '!=' }).op;
      const right = parseRelational(depth + 1);
      if (!right) return null;
      left = { kind: 'bin', op, left, right };
    }
    return left;
  };

  const parseRelational = (depth: number): VwAst | null => {
    if (depth > MAX_VISIBLE_WHEN_DEPTH) return null;
    let left = parseAdditive(depth + 1);
    if (!left) return null;
    while (
      peek()?.kind === 'op'
      && ((peek() as { op: string }).op === '<'
        || (peek() as { op: string }).op === '<='
        || (peek() as { op: string }).op === '>'
        || (peek() as { op: string }).op === '>=')
    ) {
      const op = (consume() as { kind: 'op'; op: '<' | '<=' | '>' | '>=' }).op;
      const right = parseAdditive(depth + 1);
      if (!right) return null;
      left = { kind: 'bin', op, left, right };
    }
    return left;
  };

  const parseAdditive = (depth: number): VwAst | null => {
    if (depth > MAX_VISIBLE_WHEN_DEPTH) return null;
    let left = parseMultiplicative(depth + 1);
    if (!left) return null;
    while (peek()?.kind === 'op' && ((peek() as { op: string }).op === '+' || (peek() as { op: string }).op === '-')) {
      const op = (consume() as { kind: 'op'; op: '+' | '-' }).op;
      const right = parseMultiplicative(depth + 1);
      if (!right) return null;
      left = { kind: 'bin', op, left, right };
    }
    return left;
  };

  const parseMultiplicative = (depth: number): VwAst | null => {
    if (depth > MAX_VISIBLE_WHEN_DEPTH) return null;
    let left = parseUnary(depth + 1);
    if (!left) return null;
    while (peek()?.kind === 'op' && ((peek() as { op: string }).op === '*' || (peek() as { op: string }).op === '/')) {
      const op = (consume() as { kind: 'op'; op: '*' | '/' }).op;
      const right = parseUnary(depth + 1);
      if (!right) return null;
      left = { kind: 'bin', op, left, right };
    }
    return left;
  };

  const parseUnary = (depth: number): VwAst | null => {
    if (depth > MAX_VISIBLE_WHEN_DEPTH) return null;
    const t = peek();
    if (t?.kind === 'op' && (t.op === '!' || t.op === '-')) {
      consume();
      const arg = parseUnary(depth + 1);
      return arg ? { kind: 'unary', op: t.op, arg } : null;
    }
    return parsePrimary(depth + 1);
  };

  const parsePrimary = (depth: number): VwAst | null => {
    if (depth > MAX_VISIBLE_WHEN_DEPTH) return null;
    const t = peek();
    if (!t) return null;
    if (t.kind === 'num' || t.kind === 'str' || t.kind === 'bool') {
      consume();
      return { kind: 'lit', value: t.value };
    }
    if (t.kind === 'null') {
      consume();
      return { kind: 'lit', value: null };
    }
    if (t.kind === 'id') {
      consume();
      return { kind: 'id', name: t.name };
    }
    if (t.kind === 'lparen') {
      consume();
      const inner = parseOr(depth + 1);
      if (!inner || peek()?.kind !== 'rparen') return null;
      consume();
      return inner;
    }
    return null;
  };

  const ast = parseOr(0);
  return ast && pos === tokens.length ? ast : null;
}

function toTruthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return Boolean(v);
}

function evalVisibleWhenAst(node: VwAst, scope: Readonly<Record<string, unknown>>): unknown {
  switch (node.kind) {
    case 'lit':
      return node.value;
    case 'id':
      return Object.hasOwn(scope, node.name) ? scope[node.name] : undefined;
    case 'unary': {
      const val = evalVisibleWhenAst(node.arg, scope);
      if (node.op === '!') return !toTruthy(val);
      return typeof val === 'number' && Number.isFinite(val) ? -val : NaN;
    }
    case 'bin': {
      if (node.op === '&&') return toTruthy(evalVisibleWhenAst(node.left, scope)) && toTruthy(evalVisibleWhenAst(node.right, scope));
      if (node.op === '||') return toTruthy(evalVisibleWhenAst(node.left, scope)) || toTruthy(evalVisibleWhenAst(node.right, scope));
      const l = evalVisibleWhenAst(node.left, scope);
      const r = evalVisibleWhenAst(node.right, scope);
      if (node.op === '==') return l === r;
      if (node.op === '!=') return l !== r;
      if (typeof l === 'number' && typeof r === 'number' && Number.isFinite(l) && Number.isFinite(r)) {
        switch (node.op) {
          case '<': return l < r;
          case '<=': return l <= r;
          case '>': return l > r;
          case '>=': return l >= r;
          case '+': return l + r;
          case '-': return l - r;
          case '*': return l * r;
          case '/': return r === 0 ? NaN : l / r;
        }
      }
      return false;
    }
  }
}

/** Whether `expr` is a valid, bounded `visibleWhen` conditional expression. */
export function isValidVisibleWhenExpr(expr: string): boolean {
  return parseVisibleWhenAst(expr) !== null;
}

/** Evaluate a `visibleWhen` expression against field/parameter values. Returns `false` on syntax error. */
export function evaluateVisibleWhen(
  expr: string | undefined,
  scope: Readonly<Record<string, unknown>>,
): boolean {
  if (expr === undefined) return true;
  const ast = parseVisibleWhenAst(expr);
  if (!ast) return false;
  return toTruthy(evalVisibleWhenAst(ast, scope));
}

/** Rewrite bare identifier occurrences outside string literals in a `visibleWhen` expression. */
export function rewriteVisibleWhenIdentifier(expr: string, from: string, to: string): string {
  let out = '';
  let i = 0;
  const n = expr.length;
  while (i < n) {
    const ch = expr[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i++;
      while (i < n) {
        if (expr[i] === '\\' && i + 1 < n) { i += 2; continue; }
        if (expr[i] === quote) { i++; break; }
        i++;
      }
      out += expr.slice(start, i);
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_.-]/.test(expr[i])) i++;
      const word = expr.slice(start, i);
      out += word === from ? to : word;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
