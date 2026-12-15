// Zero-eval recursive-descent parser: BaroCSS Code-CAD (.codecad) -> StudioDoc.
import {
  emptyDoc,
  type BodyRef,
  type Dim,
  type ModelNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { syncParameterDrivenExpressions } from '@barocss/cad-model/engine';
import {
  CODECAD_CORE_DOC_FIELDS,
  FORBIDDEN_DSL_KEYS,
  MAX_PARSE_DEPTH,
  isCodeCadRefValue,
  type CodeCadRefValue,
  type CodeCadToken,
} from './ast.js';
import {
  CodeCadSyntaxError,
  parseCodeCadHeader,
  type ParseCodeCadHeaderOptions,
} from './format.js';
import { tokenizeCodeCad } from './lexer.js';

export type CodeCadParseOptions = ParseCodeCadHeaderOptions;

function toBodyRef(v: unknown, ctx: string, tok: CodeCadToken): BodyRef {
  if (isCodeCadRefValue(v)) return { node: v.node, side: v.side };
  if (v && typeof v === 'object' && typeof (v as BodyRef).node === 'number') return v as BodyRef;
  throw new CodeCadSyntaxError(`${ctx} expected a body variable reference`, tok.line, tok.col);
}

function toNodeIndex(v: unknown, ctx: string, tok: CodeCadToken): number {
  if (isCodeCadRefValue(v)) return v.node;
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  throw new CodeCadSyntaxError(`${ctx} expected a sketch/node variable reference`, tok.line, tok.col);
}

/**
 * Compile BaroCSS Code-CAD source text into a live parametric `StudioDoc` (zero eval).
 *
 * Validates any `// BaroCSS Code-CAD ...` header directive before tokenizing statements
 * (`CODECAD_UNSUPPORTED_VERSION`, `CODECAD_UNSUPPORTED_UNIT`, `CODECAD_INVALID_HEADER`,
 * `CODECAD_MISSING_HEADER`) and throws `CodeCadSyntaxError` with exact `{ line, column }`
 * diagnostics on invalid syntax, unknown references, forbidden prototype keys, or nesting overflow.
 */
export function codeCadToStudioDoc(source: string, options: CodeCadParseOptions = {}): StudioDoc {
  const header = parseCodeCadHeader(source, options);
  const toks = tokenizeCodeCad(source);
  let pos = 0;
  const peek = (off = 0): CodeCadToken => toks[Math.min(pos + off, toks.length - 1)];
  const next = (): CodeCadToken => toks[pos++];
  const expectPunct = (ch: string): CodeCadToken => {
    const t = next();
    if (t.kind !== 'punct' || t.value !== ch) {
      throw new CodeCadSyntaxError(`Expected "${ch}", got "${t.value || t.kind}"`, t.line, t.col);
    }
    return t;
  };

  const doc = emptyDoc();
  const parameters: Record<string, number> = {};
  const parameterExpressions: Record<string, string> = {};
  const nodes: ModelNode[] = [];
  const outputs: Record<string, BodyRef> = {};
  const docMeta: Record<string, unknown> = {};
  const varMap = new Map<string, number>();
  let parseDepth = 0;

  const parseExpr = (): unknown => {
    const t = peek();
    if (t.kind === 'punct' && t.value === '{') return parseObject();
    if (t.kind === 'punct' && t.value === '[') return parseArray();
    if (t.kind === 'string') return next().value;
    if (t.kind === 'ident' && t.value === 'true') { next(); return true; }
    if (t.kind === 'ident' && t.value === 'false') { next(); return false; }
    if (t.kind === 'ident' && t.value === 'null') { next(); return null; }

    // Node variable reference (optionally followed by .positive / .negative / .solid / [k])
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
        if (idxTok.kind !== 'number') {
          throw new CodeCadSyntaxError('Expected numeric body part index', idxTok.line, idxTok.col);
        }
        expectPunct(']');
        side = Number(idxTok.value) as unknown as BodyRef['side'];
      }
      return { __codeCadRef: true, node: nodeIdx, side } satisfies CodeCadRefValue;
    }

    return parseMathDimExpr();
  };

  const parseMathDimExpr = (): Dim => {
    const startIdx = pos;
    const rawTokens: CodeCadToken[] = [];
    let parenDepth = 0;

    const isStop = (tok: CodeCadToken): boolean => {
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

    if (rawTokens.length === 1 && rawTokens[0].kind === 'number') {
      return Number(rawTokens[0].value);
    }
    if (rawTokens.length === 2 && rawTokens[0].kind === 'punct' && rawTokens[0].value === '-' && rawTokens[1].kind === 'number') {
      return -Number(rawTokens[1].value);
    }
    if (rawTokens.length === 1 && rawTokens[0].kind === 'ident') {
      const pName = rawTokens[0].value;
      if (!Object.hasOwn(parameters, pName)) {
        throw new CodeCadSyntaxError(`Unknown identifier "${pName}"`, rawTokens[0].line, rawTokens[0].col);
      }
      return { parameter: pName };
    }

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

  // Strict pure-JSON literal parser for `meta({...})` blocks: preserves raw objects/arrays/primitives
  // verbatim without `Dim`, parameter, or body-reference rewriting, while enforcing depth & key guards.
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

  const parseCall = (): { readonly callee: string; readonly args: unknown[]; readonly tok: CodeCadToken } => {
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

  const compileCallToNode = (
    varName: string,
    call: { readonly callee: string; readonly args: unknown[]; readonly tok: CodeCadToken },
  ): ModelNode => {
    const { callee, args, tok } = call;
    const objArg = (idx: number): Record<string, unknown> => {
      const v = args[idx];
      if (v === undefined) return {};
      if (!v || typeof v !== 'object' || Array.isArray(v) || isCodeCadRefValue(v)) {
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
    units: header.units,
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
