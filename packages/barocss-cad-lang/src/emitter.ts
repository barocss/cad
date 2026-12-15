// Deterministic emitter: StudioDoc -> BaroCSS Code-CAD (.codecad) source text.
import {
  featureId,
  type BodyRef,
  type Dim,
  type ModelNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import {
  IDENT_RE,
  extractDocumentMetadata,
  formatCanonicalJsonLiteral,
  type CodeCadDocumentFieldsMode,
} from './ast.js';
import { CodeCadSyntaxError, formatCodeCadHeader } from './format.js';

export interface CodeCadEmitOptions {
  /** Include the canonical `// BaroCSS Code-CAD v1 (units: mm)` header line (default: `true`). */
  readonly includeHeader?: boolean;
  /**
   * How to handle non-timeline document-level fields (`render`, `bodies`, `configurations`, `mates`,
   * `instances`, `drawing`, `requirements`, etc., #4119):
   * - `'preserve'` (default): emit a lossless deterministic `meta({ ... })` block when present.
   * - `'omit'`: omit document-level fields from emitted Code-CAD text.
   * - `'refuse'`: throw `CodeCadSyntaxError` (`CODECAD_UNSUPPORTED_DOC_FIELDS`) when any are present.
   */
  readonly documentFields?: CodeCadDocumentFieldsMode;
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

  return `const ${varName} = node(${formatPropsObject({ ...commonBase, ...raw }, varByIndex)})`;
}

/** Transpile a `StudioDoc` into deterministic, diff-friendly BaroCSS Code-CAD source text. */
export function studioDocToCodeCad(doc: StudioDoc, options: CodeCadEmitOptions = {}): string {
  const lines: string[] = [];
  if (options.includeHeader !== false) {
    lines.push(formatCodeCadHeader(doc.units));
  }

  const paramNames = Object.keys(doc.parameters);
  const exprs = doc.parameterExpressions ?? {};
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
